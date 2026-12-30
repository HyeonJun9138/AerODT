// People walking aboard and off again (2026-11-25): each passenger walks from beside the aircraft to the foot of the
// stair, up it, through the hatch and along the cabin to their own seat, where the model's seated figure takes over;
// getting off is the same walk the other way. The way in is the airframe's own record (gallery_index.json
// `motion.boarding`, from asset.json `cockpit.ground_door`): the numbers the operations map walks people by
// (passenger_boarding.py), at the same pace and spacing. Only what is drawn: nobody is counted here.
export const WALK_MPS=1.15,RELEASE_GAP_S=3.9,STAND_OFF_M=6.5,STAIR_RUN_M=1.3,TREADS=5,PERSON_M=1.75;
// The stair stands a little ahead of the walking line, clear of the undercarriage behind the hatch (as on the map).
export const STAIR_FORWARD_M=.111;
const SHOULDER_SHARE=.924/2.7;      // a figure's width over its height (passenger_boarding.js passageMatrix)

// The walk of seat `index`, as points [forward, up, right] in drawn metres from the aircraft's origin on the ground,
// with the distance walked to each and the distance at which the feet reach the sill.
export function boardingPath(spec,index,side=1){
  const [doorForward,doorRight,sill]=spec.door,floor=spec.floor_m??sill;
  const points=[spec.walk_from??[doorForward,0,side*(doorRight+STAND_OFF_M)],[doorForward,0,side*(doorRight+STAIR_RUN_M)],[doorForward,sill,side*doorRight]];
  for(const [x,outboard,height] of spec.entry??[])points.push([x,height,side*outboard]);
  const aisle=points.at(-1)[0],[seatForward,seatRight]=spec.seats[index];
  points.push([aisle,floor,0],[seatForward,floor,0],[seatForward,floor,seatRight]);
  const path=[points[0]],marks=[0];
  for(const point of points.slice(1)){
    const last=path.at(-1),step=Math.hypot(point[0]-last[0],point[1]-last[1],point[2]-last[2]);
    if(step<1e-6)continue;
    path.push(point);marks.push(marks.at(-1)+step);
  }
  return {path,marks,sill:marks[2],length:marks.at(-1)};
}

// Where somebody is `metres` along a walk: the point, the way they face (radians about up, from +right toward
// +forward... as atan2(forward step, right step)), and how far they have ducked for the hatch (0 standing, 1 inside).
export function walkAt(walk,metres){
  const {path,marks}=walk,at=Math.max(0,Math.min(walk.length,metres));
  let i=1;while(i<marks.length-1&&marks[i]<at)i++;
  const a=path[i-1],b=path[i],span=marks[i]-marks[i-1],f=span>0?(at-marks[i-1])/span:0;
  const point=[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f,a[2]+(b[2]-a[2])*f];
  // On the stair the feet stand on treads, not on the slope.
  if(i===2){const tread=Math.min(TREADS,Math.floor(f*TREADS)+1);point[1]=b[1]*tread/TREADS;}
  return {point,heading:Math.atan2(b[0]-a[0],b[2]-a[2]),posture:Math.max(0,Math.min(1,1+at-walk.sill))};
}

export class BoardingWalk{
  // parts: the stage's three.js parts; holder: the scaled group the model's root stands in; frame: {scale, groundY,
  // forward: [x,y,z] and right: [x,y,z] of the aircraft in the root's axes}; spec: motion.boarding; people: figure URIs.
  // `sides`: which sides have a door (1 starboard, -1 port); the walk uses `side` and can be turned to another (face).
  constructor(parts,holder,frame,spec,people,{side=1,sides=[side],count=spec.seats.length}={}){
    Object.assign(this,{parts,holder,frame,spec,side,sides});
    this.count=Math.min(count,spec.seats.length);this.uris=people.slice(0,this.count);
    this.walks=Array.from({length:this.count},(_,index)=>boardingPath(spec,index,side));
    this.group=new parts.THREE.Group();this.group.name='BoardingWalk';holder.add(this.group);
    this.walkers=[];this.loading=null;this.ready=false;this.failed=false;this.disposed=false;
    this.aboard=false;this.clock=0;this.target=false;this.seated=0;this.stair=null;
  }
  // The figures are fetched the first time anybody is asked aboard.
  load(){
    this.loading??=Promise.all(this.uris.map((uri,index)=>new Promise((resolve,reject)=>new this.parts.GLTFLoader().load(uri,resolve,undefined,reject))
      .then(gltf=>this.adopt(gltf,index)))).then(()=>{if(!this.disposed){this.ready=this.walkers.filter(Boolean).length===this.count;this.failed=!this.ready;this.clock=0;this.buildStair();}})
      .catch(()=>{this.ready=false;this.failed=true;});
    return this.loading;
  }
  adopt(gltf,index){
    if(this.disposed)return;
    const {THREE}=this.parts,figure=gltf.scene;
    const box=new THREE.Box3().setFromObject(figure),tall=(box.max.y-box.min.y)||PERSON_M;
    // Not everybody is the same height (as on the decks: 1.62-1.82 m).
    const height=PERSON_M+((index*7)%11-5)*.02;
    const body=new THREE.Group();body.add(figure);figure.position.y=-box.min.y;
    body.visible=false;body.userData={height,unit:height/tall/this.frame.scale};
    figure.traverse(node=>{if(node.isMesh){node.castShadow=true;node.receiveShadow=true;node.frustumCulled=false;}});
    const mixer=new THREE.AnimationMixer(figure),clip=gltf.animations.find(item=>item.name==='walk')??gltf.animations[0]??null;
    const action=clip?mixer.clipAction(clip):null;action?.play();
    this.group.add(body);this.walkers[index]={body,mixer,action,progress:null};
  }
  // The stair the hatch folds out: treads from the sill down to the ground, shown while people come and go.
  buildStair(){
    const {THREE}=this.parts,[forward,right,sill]=this.spec.door;
    if(!(sill>0)||this.stair)return;
    const material=new THREE.MeshStandardMaterial({color:0x707f86,roughness:.6,metalness:.35});
    this.stair=new THREE.Group();this.stair.visible=false;
    for(let i=0;i<TREADS;i++){
      const height=sill*(1-i/TREADS),depth=STAIR_RUN_M/TREADS;
      const tread=new THREE.Mesh(new THREE.BoxGeometry(.52,height,depth+.01),material);
      tread.castShadow=true;tread.receiveShadow=true;
      this.place(tread,[forward+STAIR_FORWARD_M,height/2,this.side*(right+(i+.5)*depth)],0,1/this.frame.scale);
      this.stair.add(tread);
    }
    this.group.add(this.stair);
  }
  // A point [forward, up, right] in drawn metres to the holder's own units, and a heading to its turn about up.
  place(object,[forward,up,right],heading,unit){
    const {frame}=this,s=1/frame.scale,f=frame.forward,r=frame.right;
    object.position.set((f[0]*forward+r[0]*right)*s,frame.groundY+up*s,(f[2]*forward+r[2]*right)*s);
    // The figures face +Z; `heading` is measured from the aircraft's right toward its nose.
    const ahead=[r[0]*Math.cos(heading)+f[0]*Math.sin(heading),r[2]*Math.cos(heading)+f[2]*Math.sin(heading)];
    object.rotation.set(0,Math.atan2(ahead[0],ahead[1]),0);
    object.scale.setScalar(unit);
  }
  // Use the door on this side, if the airframe has one there and nobody is on the way.
  face(side){
    if(side===this.side||!this.sides.includes(side)||this.busy)return;
    this.side=side;this.walks=this.walks.map((_,index)=>boardingPath(this.spec,index,side));
    if(this.stair){this.group.remove(this.stair);this.stair.traverse(node=>{if(node.isMesh){node.geometry.dispose();node.material.dispose();}});this.stair=null;if(this.ready)this.buildStair();}
  }
  // Ask everybody aboard (true) or off (false). The walks start from wherever the last ones ended.
  set(aboard){
    if(aboard===this.target)return;
    this.target=aboard;this.clock=0;
    if(aboard)void this.load();
  }
  get busy(){return this.ready&&this.target!==this.aboard;}
  // The aircraft moves off: whoever is still on the way is where he was going, and the steps are gone.
  finish(aboard){
    this.set(aboard);this.aboard=aboard;this.seated=aboard?this.count:0;
  }
  // dt seconds on. Returns how many are in their seats (a count the stage shows the model's seated figures by), or
  // null when the figures could not be fetched (the stage then seats people in turn, as it did before).
  update(dt){
    if(!this.ready)return this.failed?null:this.seated;
    if(this.target===this.aboard){for(const walker of this.walkers)walker.body.visible=false;if(this.stair)this.stair.visible=false;return this.seated;}
    this.clock+=dt;
    let seated=0,walking=false;
    this.walkers.forEach((walker,index)=>{
      const walk=this.walks[index],since=this.clock-index*RELEASE_GAP_S,metres=since*WALK_MPS;
      if(this.target){                                   // boarding: seated once the walk is done
        if(metres>=walk.length){walker.body.visible=false;seated++;return;}
        if(since<0){walker.body.visible=false;return;}
        this.pose(walker,walk,metres,dt,false);walking=true;
      }else{                                             // getting off: in the seat until released
        if(since<0){walker.body.visible=false;seated++;return;}
        if(metres>=walk.length){walker.body.visible=false;return;}
        this.pose(walker,walk,walk.length-metres,dt,true);walking=true;
      }
    });
    if(this.stair)this.stair.visible=true;
    this.seated=seated;
    if(!walking){this.aboard=this.target;if(this.stair)this.stair.visible=false;}
    return seated;
  }
  pose(walker,walk,metres,dt,reversed){
    const at=walkAt(walk,metres),{height,unit}=walker.body.userData,spec=this.spec;
    this.place(walker.body,at.point,reversed?at.heading+Math.PI:at.heading,unit);
    // Through the hatch and in the cabin people stoop and turn their shoulders (walk_height_m, walk_width_m).
    const low=spec.walk_height_m?Math.min(1,spec.walk_height_m/height):1,narrow=spec.walk_width_m?Math.min(1,spec.walk_width_m/(height*SHOULDER_SHARE)):1;
    walker.body.scale.set(unit*(1+at.posture*(narrow-1)),unit*(1+at.posture*(low-1)),unit);
    walker.body.visible=true;walker.mixer.update(dt);
  }
  dispose(){
    this.disposed=true;this.holder.remove(this.group);
    this.group.traverse(node=>{if(node.isMesh){node.geometry?.dispose();for(const material of [].concat(node.material??[])){
      for(const value of Object.values(material))if(value?.isTexture)value.dispose();material.dispose();}}});
    this.walkers=[];
  }
}
