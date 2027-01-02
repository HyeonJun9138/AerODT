// The Library viewer's moving parts added 2026-11-25: people who walk aboard and off (boarding_walk.js), and the
// operations map's own landing gear and control surface rigs driving a three.js model through rig_math.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {boardingPath,walkAt,BoardingWalk,WALK_MPS,RELEASE_GAP_S,STAND_OFF_M,STAIR_RUN_M,TREADS} from '../../../solutions/cinema/studio/ui/boarding_walk.js';
import {RIG_MATH,rigModel} from '../../../solutions/cinema/studio/ui/rig_math.js';
import {POSE_SETTINGS,DEFAULT_SETTINGS,addStageGround,showRotorBlades} from '../../../solutions/cinema/studio/ui/stage_looks.js';
import {GearPose} from '../../../visualization/web/gear_pose.js';
import {ControlSurfacePose} from '../../../visualization/web/control_surface_pose.js';
import {RotorLinkage,linkEndpoints} from '../../../visualization/web/rotor_linkage.js';

const index=JSON.parse(readFileSync(new URL('../../../models/visual_assets/gallery_index.json',import.meta.url)));
const kp2a=index.assets.find(asset=>asset.id==='kp2a');

async function movieStage(){
  const hook=registerHooks({resolve(id,ctx,next){
    return next(id.startsWith('/visualization/')?new URL('../../../visualization/web/'+id.slice(15),import.meta.url).href:id,ctx);
  }});
  const {ModelStage}=await import('../../../solutions/cinema/studio/ui/model_stage.js').finally(()=>hook.deregister());
  return ModelStage;
}

test('only the chosen shaft freezes and the effect follows its world pivot until cleared',async()=>{
  const T=await import('../../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js');
  const {MotorEffect}=await import('../../../solutions/cinema/studio/ui/motor_effect.js');
  const ModelStage=await movieStage();
  const scene=new T.Scene(),pivot=new T.Group(),effect=new MotorEffect(T,scene);
  scene.add(pivot);
  const spin=Array.from({length:4},(_,i)=>{
    const node=new T.Group();node.position.set(i,1,3);pivot.add(node);
    return {node,axis:'y',turn:1,home:node.quaternion.clone(),exposure:{update(speed){this.speed=speed;}}};
  });
  const stage={parts:{THREE:T},motorEffect:effect,spin,spinSpeed:48};
  assert.equal(POSE_SETTINGS.fault,'off');
  effect.select(spin,{fault:'stop',motor:2},.25);
  ModelStage.prototype.turnRotors.call(stage,1);
  assert.deepEqual(spin.map(p=>p.exposure.speed),[48,48,0,48]);
  assert.ok(Math.abs(spin[2].node.rotation.y-.25)<1e-6);
  for(const fault of ['smoke','fire','arc']){
    effect.select(spin,{fault,motor:2},1.5);pivot.rotation.x+=.3;effect.pose(6);
    assert.equal(effect.angle,.25);
    assert.ok(effect.group.position.equals(spin[2].node.getWorldPosition(new T.Vector3())));
    assert.equal(effect.arc.visible,fault==='arc');
    assert.equal(effect.lamp.intensity>0,fault!=='smoke');
  }
  effect.select(spin,{fault:'arc',motor:0},1.4);
  ModelStage.prototype.turnRotors.call(stage,2);
  assert.deepEqual(spin.map(p=>p.exposure.speed),[0,48,48,48]);
  effect.select(spin,POSE_SETTINGS,2);
  assert.equal(effect.group.visible,false);
  ModelStage.prototype.turnRotors.call(stage,2.1);
  assert.ok(spin.every(p=>p.exposure.speed===48));
  effect.dispose();assert.deepEqual(scene.children,[pivot]);
});

test('motor numbers keep the airframe quadrants when a four-rotor model turns',async()=>{
  const T=await import('../../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js');
  const {motorLabels}=await import('../../../solutions/cinema/studio/ui/motor_effect.js');
  const table=new T.Group();table.rotation.y=1.76;
  const parts=[[3,2],[-1,-2],[-1,2],[3,-2]].map(([x,z])=>{
    const node=new T.Group();node.position.set(x,2,z);table.add(node);return {node};
  });
  assert.deepEqual(motorLabels(parts,table,90),['1 (전방 우)','2 (후방 좌)','3 (후방 우)','4 (전방 좌)']);
  assert.deepEqual(motorLabels(parts.slice(0,2),table,90),['1','2']);
});

test('road lights respect city axes, ground elevations, bridge height and the vertiport footprint',async()=>{
  const T=await import('../../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js');
  const {roadLights}=await import('../../../solutions/cinema/studio/ui/city_lighting.js');
  const map={longitude:127,latitude:37,cols:1,rows:1,offsets:[0,4],points:[
    2048+(2048<<12),2150+(2050<<12),2050+(2150<<12)+(4<<24),2300+(2500<<12)]};
  const lamps=roadLights(T,map,{frame:{ne:()=>[0,0]},elevation:x=>x>220?null:3},100);
  assert.deepEqual([...lamps.geometry.attributes.position.array],[102,11,-2,2,20,-102]);
});

test('the same screen follows both kinds of precipitation, manual speeds and return to park',async()=>{
  const hook=registerHooks({resolve(id,ctx,next){
    const path=id.replace(/^\/visualization\//,'../../../visualization/web/');
    return next(path===id?id:new URL(path,import.meta.url).href,ctx);
  }});
  const {Windscreen}=await import('../../../solutions/cinema/studio/ui/airframe_motion.js').finally(()=>hook.deregister());
  const {WindscreenWiper}=await import('../../../visualization/web/airframe_lighting.js');
  const {Float32BufferAttribute:Attr}=await import('../../../data/workspace/environment/visual_assets/node_modules/three/build/three.module.js');
  const make=()=>new Windscreen({attributes:{position:new Attr([2.5,1.2,.37],3),normal:new Attr([1,0,0],3),
    uv1:new Attr([-28,2.4],2),uv:new Attr([.4,.5],2)}},new WindscreenWiper());
  assert.equal(DEFAULT_SETTINGS.wiper,'auto');
  assert.equal(POSE_SETTINGS.wiper,'auto');
  for(const landscape of ['city','apron','clouds','studio']){
    for(const weather of ['rain','snow','clear','broken','cloudy','fog']){
      const screen=make(),settings={...DEFAULT_SETTINGS,landscape,weather};
      const wet=landscape!=='studio'&&['rain','snow'].includes(weather);
      screen.update(.15,settings);
      assert.equal(screen.pose.z>0,wet,landscape+' / '+weather);
      assert.equal(screen.position.getZ(0)<.36,wet);
      assert.equal(screen.film.x>0,wet);
      if(!wet)continue;
      const pose=screen.pose.z;
      screen.update(.02,{...settings,weather:'clear'});
      assert.ok(screen.pose.z>pose,'complete the stroke');
      for(let i=0;i<32;i++)screen.update(.08,{...settings,weather:'clear'});
      assert.deepEqual(screen.pose,{x:1,y:0,z:0,w:0});
      assert.equal(screen.film.x,0);
    }
  }
  const phase=wiper=>{const s=make();s.update(.12,{...DEFAULT_SETTINGS,weather:'rain',landscape:'city',wiper});return s.pose.z;};
  assert.equal(phase('off'),0);
  assert.ok(phase('low')<phase('auto')&&phase('auto')<phase('high'));
  // By itself it wipes a downpour faster than a drizzle, and the glass is wetter.
  const glass=amount=>{const s=make();s.update(.12,{...DEFAULT_SETTINGS,weather:'rain',landscape:'city',amount});return s;};
  assert.ok(glass(1).pose.z<glass(60).pose.z&&glass(1).film.x<glass(60).film.x);
  const shot=make(),snow={...DEFAULT_SETTINGS,landscape:'city',weather:'snow'};
  shot.update(.1,snow);
  const before=shot.snapshot(),edge=shot.position.getZ(0);
  for(let i=0;i<24;i++)shot.update(1/24,snow);
  assert.notEqual(shot.position.getZ(0),edge);
  shot.restore(before);
  assert.deepEqual(shot.snapshot(),before);
  assert.equal(shot.position.getZ(0),edge);
});

test('the floor and its overlays draw behind even the farthest transparent model parts',()=>{
  const ground=['floor','shadow','grid','reflection'].map(name=>({name,renderOrder:0}));
  let attached;
  addStageGround({add:(...meshes)=>{attached=meshes;}},...ground);
  assert.deepEqual(attached,ground);
  const order=[-9,...ground.map(mesh=>mesh.renderOrder),0];
  assert.ok(order.every((n,i)=>!i||n>order[i-1]),'sky, floor, shadow, grid, reflection, model');
});

test('all KP2A blades and their tips write depth in the gallery without changing the shared flight materials',()=>{
  const material={transparent:true,depthWrite:false,opacity:1,clone(){return {...this};}};
  const glass={...material,opacity:.35};
  for(const id of ['kp2a','kp2a_skid']){
    const rotors=index.assets.find(asset=>asset.id===id).spin.nodes;
    const solid=new Map();
    assert.equal(rotors.length,4);
    for(const {blur} of rotors){
      const disc={visible:true},blade={isMesh:true,material},tips={isMesh:true,material:[material,glass]};
      const nodes=new Map([[blur,disc],[blur.replace(/_motion_blur$/,'_blades'),{traverse:visit=>[blade,tips].forEach(visit)}]]);
      showRotorBlades({getObjectByName:key=>nodes.get(key)},blur,solid);
      assert.equal(disc.visible,false);
      assert.equal(blade.material.transparent,false);
      assert.equal(blade.material.depthWrite,true);
      assert.equal(tips.material[0],blade.material);
      assert.equal(tips.material[1],glass);
    }
    assert.equal(solid.size,1);
    assert.equal(material.transparent,true);
    assert.equal(material.depthWrite,false);
  }
  assert.doesNotThrow(()=>showRotorBlades({getObjectByName:()=>undefined},'absent',new Map()));
});

test('the index says how the flown airframes move their gear and surfaces and how people get aboard',()=>{
  const motion=kp2a.motion;
  assert.equal(motion.gear.kind,'wheels');assert.deepEqual(motion.gear.legs.map(leg=>leg.name).sort(),['main_L','main_R','nose']);
  assert.equal(motion.surfaces.length,4);
  for(const surface of motion.surfaces)assert.deepEqual(Object.keys(surface).sort(),['axis','limit_deg','mix','name']);
  assert.equal(motion.boarding.seats.length,motion.occupants.nodes.length,'a way to every seat');
  assert.equal(motion.boarding.door.length,3);assert.ok(motion.boarding.door[2]>1,'the sill is above the ground');
  assert.equal(index.assets.find(asset=>asset.id==='kp2a_skid').motion.gear.kind,'skid');
  assert.ok(index.assets.filter(asset=>/^aerodt_person_\d+$/.test(asset.id)).length>=4,'figures to walk aboard as');
  // every pose setting has a default, and none of them is remembered between models
  for(const key of Object.keys(POSE_SETTINGS))assert.equal(DEFAULT_SETTINGS[key],POSE_SETTINGS[key],key);
  assert.equal(POSE_SETTINGS.ground,true,'an airframe stands on its wheels until told otherwise');
});

test('a passenger walks from beside the aircraft up the stair, through the hatch and along the cabin to their own seat',()=>{
  const spec=kp2a.motion.boarding,[doorForward,doorRight,sill]=spec.door;
  for(const side of [1,-1])spec.seats.forEach((seat,index)=>{
    const walk=boardingPath(spec,index,side);
    assert.deepEqual(walk.path[0],[doorForward,0,side*(doorRight+STAND_OFF_M)],'starts on the ground beside the aircraft');
    assert.deepEqual(walk.path[2],[doorForward,sill,side*doorRight],'the sill');
    assert.ok(Math.abs(walk.sill-(STAND_OFF_M-STAIR_RUN_M)-Math.hypot(STAIR_RUN_M,sill))<1e-9);
    assert.deepEqual(walk.path.at(-1),[seat[0],spec.floor_m,seat[1]],'ends at their own seat, whichever door they used');
    assert.ok(walk.marks.every((mark,i)=>i===0||mark>walk.marks[i-1]));
  });
  const walk=boardingPath(spec,0,1);
  let at=walkAt(walk,0);
  assert.equal(at.posture,0);assert.ok(Math.abs(at.heading-Math.PI)<1e-9,'walking in from starboard: toward the aircraft');
  at=walkAt(walk,walk.sill-STAIR_RUN_M*.5);
  assert.ok(at.point[1]>0&&at.point[1]<=sill,'on a tread');
  assert.ok(Math.abs(at.point[1]*TREADS/sill-Math.round(at.point[1]*TREADS/sill))<1e-9,'feet on treads, not on the slope');
  assert.ok(at.posture>0&&at.posture<1,'ducking for the hatch');
  at=walkAt(walk,walk.length);
  assert.equal(at.posture,1);assert.deepEqual(at.point.map(v=>+v.toFixed(6)),walk.path.at(-1).map(v=>+v.toFixed(6)));
  assert.ok(Math.abs(walkAt(boardingPath(spec,0,-1),0).heading)<1e-9,'from port they face the other way');
});

// A stand-in for the three.js parts the walk touches.
function fakeParts(){
  class Object3D{constructor(){this.children=[];this.visible=true;this.userData={};
    this.position={x:0,y:0,z:0,set(x,y,z){this.x=x;this.y=y;this.z=z;}};this.rotation={y:0,set(x,y,z){this.y=y;}};
    this.scale={x:1,y:1,z:1,set(x,y,z){this.x=x;this.y=y;this.z=z;},setScalar(s){this.x=this.y=this.z=s;}};}
    add(child){this.children.push(child);}remove(child){this.children=this.children.filter(item=>item!==child);}
    traverse(visit){visit(this);for(const child of this.children)child.traverse(visit);}}
  const THREE={Group:Object3D,Mesh:class extends Object3D{constructor(geometry,material){super();this.isMesh=true;this.geometry=geometry;this.material=material;}},
    Box3:class{setFromObject(){this.min={y:0};this.max={y:1.7};return this;}},
    AnimationMixer:class{constructor(){this.time=0;}clipAction(){return {play(){}};}update(dt){this.time+=dt;}},
    BoxGeometry:class{dispose(){}},MeshStandardMaterial:class{dispose(){}}};
  const GLTFLoader=class{load(uri,done){queueMicrotask(()=>done({scene:new Object3D(),animations:[{name:'idle'},{name:'walk'}]}));}};
  return {THREE,GLTFLoader};
}

test('people are released one after another, the seated count follows the walks, and getting off is the walk reversed',async()=>{
  const parts=fakeParts(),holder=new parts.THREE.Group(),spec=kp2a.motion.boarding;
  const walk=new BoardingWalk(parts,holder,{scale:1.3602,groundY:0,forward:[1,0,0],right:[0,0,1]},spec,['a','b','c','d'],{side:1,sides:[1,-1],count:4});
  assert.equal(walk.update(.1),0,'nobody is asked aboard');
  walk.face(-1);assert.equal(walk.side,-1,'the door on the side being looked at');
  walk.set(true);assert.equal(walk.update(.1),0,'the figures are on their way: nobody seated yet');
  await walk.loading;
  assert.equal(walk.ready,true);assert.equal(walk.stair.children.length,TREADS);
  const longest=Math.max(...walk.walks.map(item=>item.length)),whole=3*RELEASE_GAP_S+longest/WALK_MPS;
  let seated=[],shownAtOnce=0;
  for(let t=0;t<whole+1;t+=.1){
    seated.push(walk.update(.1));shownAtOnce=Math.max(shownAtOnce,walk.walkers.filter(w=>w.body.visible).length);
    if(walk.busy)assert.equal(walk.stair.visible,true);
  }
  assert.ok(seated.every((count,i)=>i===0||count>=seated[i-1]),'the count only rises while boarding');
  assert.equal(seated.at(-1),4);assert.equal(walk.busy,false);assert.equal(walk.stair.visible,false);
  assert.ok(shownAtOnce>=2,'they follow one another: more than one is on the way at once');
  assert.ok(seated.indexOf(1)>walk.walks[0].length/WALK_MPS/.1-2,'the first is seated when their walk is done, not before');
  walk.face(1);assert.equal(walk.side,1);
  walk.set(false);
  const first=walk.update(.1);
  assert.equal(first,3,'the first leaves their seat at once');
  const body=walk.walkers[0].body,unit=body.userData.unit;
  assert.ok(body.visible&&body.scale.y<unit&&body.scale.x<unit,'inside the cabin: stooped and turned');
  for(let t=0;t<whole+1;t+=.1)seated.push(walk.update(.1));
  assert.equal(seated.at(-1),0);assert.equal(walk.walkers.filter(w=>w.body.visible).length,0);
  walk.dispose();assert.equal(holder.children.length,0);
});

test('the map\'s gear and surface rigs move a three.js model through the adapter',()=>{
  // three's Object3D, as far as the adapter uses it: a column-major matrix that decomposes into position and scale.
  const made=new Map();
  const object=name=>{if(!made.has(name)){const node={name,matrix:{elements:[1,0,0,0, 0,1,0,0, 0,0,1,0, made.size,0,0,1],
      fromArray(m){this.elements=Array.from(m);return this;},
      decompose(position,quaternion,scale){const e=this.elements;position.x=e[12];position.y=e[13];position.z=e[14];scale.x=Math.hypot(e[0],e[1],e[2]);quaternion.set=true;}},
    position:{x:0,y:0,z:0},quaternion:{},scale:{x:1},updateMatrix(){}};made.set(name,node);}return made.get(name);};
  const gearSpec=kp2a.motion.gear;
  const light=object(gearSpec.light.on);light.matrix.elements[0]=light.matrix.elements[5]=light.matrix.elements[10]=gearSpec.light.collapsed_scale;
  const root={getObjectByName:name=>name==='missing'?undefined:object(name)};
  const model=rigModel(root);
  assert.equal(model.getNode('missing'),null);
  assert.equal(model.getNode('anything'),model.getNode('anything'),'one wrapper a node');
  const gear=new GearPose(RIG_MATH,gearSpec,1.3602);
  assert.equal(gear.attach(model),3);assert.deepEqual(gear.missing,[]);
  let drop=0;for(let t=0;t<3;t+=1/60)drop=gear.update(1/60,{wow:true,speed_mps:3,yaw_rate_rad_s:.3,light:true});
  assert.ok(drop>.015&&drop<.021,`the body is lowered by the static stroke: ${drop}`);
  const piston=object(gearSpec.legs[0].piston),rest=[...made.keys()].indexOf(gearSpec.legs[0].piston);
  assert.ok(Math.hypot(piston.position.x-rest,piston.position.y,piston.position.z)>.015,'the piston has slid up its strut');
  assert.ok(Math.abs(light.scale.x-1)<1e-9,'the taxi light is drawn at full size');
  for(let t=0;t<2;t+=1/60)gear.update(1/60,{wow:false,light:false});
  assert.ok(Math.abs(light.scale.x-gearSpec.light.collapsed_scale)<1e-12);
  const surfaces=new ControlSurfacePose(RIG_MATH,{source:'native_actuator_with_visual_yaw',nodes:kp2a.motion.surfaces});
  assert.equal(surfaces.attach(model),4);
  surfaces.update({control_surface_deg:[-10,10,0,0]});
  const angles=surfaces.parts.map(part=>+(part.angle*180/Math.PI).toFixed(1));
  assert.equal(angles[0],10,'a roll command turns the roll surface');assert.ok(object(kp2a.motion.surfaces[0].name).quaternion.set);
});

test('the tilt actuators follow the nacelles, and every rotor turns about its own shaft (2026-11-25)',()=>{
  // The viewer tilted the KP-2's nacelles and left their actuators where they were authored: the index did not carry
  // the links. It does now, and the map's own linkage poses them through the adapter.
  for(const id of ['kp2a','kp2a_skid']){
    const links=index.assets.find(asset=>asset.id===id).motion.links;
    assert.equal(links.length,4,id);
    for(const link of links)assert.deepEqual(Object.keys(link).sort(),['barrel_node','fixed','id','moving_at_cruise','piston_node','pivot','rod_length','style','tilt_sign']);
  }
  const links=kp2a.motion.links,made=new Map();
  const object=name=>{if(!made.has(name))made.set(name,{name,matrix:{elements:[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1],fromArray(m){this.elements=Array.from(m);return this;},
    decompose(position){const e=this.elements;position.x=e[12];position.y=e[13];position.z=e[14];}},position:{x:0,y:0,z:0},quaternion:{},scale:{},updateMatrix(){}});return made.get(name);};
  const linkage=new RotorLinkage(RIG_MATH,links);
  assert.equal(linkage.attach(rigModel({getObjectByName:object})),4);
  const span=tilt=>{linkage.pose(tilt);return links.map(link=>{const body=object(link.barrel_node).position,rod=object(link.piston_node).position,e=linkEndpoints(link,tilt);
    assert.ok(Math.hypot(body.x-e.fixed[0],body.y-e.fixed[1],body.z-e.fixed[2])<1e-12,'the body stays on its trunnion');
    assert.ok(Math.hypot(rod.x-e.moving[0],rod.y-e.moving[1],rod.z-e.moving[2])<1e-12,'the rod eye is on the horn pin');
    const horn=Math.hypot(...link.moving_at_cruise.map((v,i)=>v-link.pivot[i]));
    assert.ok(Math.abs(Math.hypot(rod.x-link.pivot[0],rod.y-link.pivot[1],rod.z-link.pivot[2])-horn)<1e-9,'which goes round the tilt axis');
    return Math.hypot(rod.x-body.x,rod.y-body.y,rod.z-body.z);});};
  const up=span(0),half=span(Math.PI/4),cruise=span(Math.PI/2);
  for(let i=0;i<4;i++)assert.ok(up[i]>half[i]+.05&&half[i]>cruise[i]+.05,`the actuator shortens as the nacelle comes down: ${up[i]} ${half[i]} ${cruise[i]}`);
  // the stage hands the tilt it shows to the linkage, and the linkage is the map's
  const stage=readFileSync(new URL('../../../solutions/cinema/studio/ui/model_stage.js',import.meta.url),'utf8');
  const motion=readFileSync(new URL('../../../solutions/cinema/studio/ui/airframe_motion.js',import.meta.url),'utf8');
  assert.match(stage,/this\.extra\?\.tilt\(this\.pose\.tilt\);/);
  assert.match(motion,/import \{RotorLinkage\} from '\/visualization\/rotor_linkage\.js';/);
  assert.match(motion,/new RotorLinkage\(RIG_MATH,motion\.links\)/);
  // A tiltrotor's lifting rotors turn about Y and its pulling ones about Z. The viewer turned them all about the
  // first axis it was given, so the KP-2 Mini's rear rotors tumbled end over end.
  const axes=id=>index.assets.find(asset=>asset.id===id).spin.nodes.map(node=>node.axis);
  assert.deepEqual(axes('drone_kp2_mini'),['z','z','y','y']);
  assert.deepEqual(axes('drone_vtol_pusher'),['y','y','y','y','z']);
  assert.ok(axes('x_57').every(axis=>axis==='x'));
  assert.match(stage,/axis:part\.axis\?\?entry\.spin\.axis\?\?'y'/);
});

test('a model that is not flown still tilts as its own record says (2026-11-25)',()=>{
  // The index gave tilt hinges to flown models alone, so the KP-2 Mini and NASA's tiltrotors had no tilt control.
  const turned=(vector,axis,degrees)=>{const [a,b]={x:[1,2],y:[2,0],z:[0,1]}[axis],c=Math.cos(degrees*Math.PI/180),s=Math.sin(degrees*Math.PI/180),out=[...vector];
    out[a]=c*vector[a]-s*vector[b];out[b]=s*vector[a]+c*vector[b];return out;};
  const mini=index.assets.find(asset=>asset.id==='drone_kp2_mini');
  assert.deepEqual(Object.keys(mini.motion),['tilt','gear'],'the hinges, the wheels that roll and steer since 2026-12-30, and nothing a flown model alone has');
  assert.deepEqual(mini.motion.tilt.map(hinge=>hinge.node),['DRONE_TILT_FL','DRONE_TILT_FR']);
  // Its front rotors are authored pulling along the nose (+Z, the axis they turn about). The stage turns each hinge by
  // tilt*sign + offset: straight up at nought, the authored pose at ninety.
  const front=mini.spin.nodes.filter(node=>/_F[LR]$/.test(node.node));
  assert.deepEqual(front.map(node=>node.axis),['z','z']);
  for(const hinge of mini.motion.tilt){
    const shaft=tilt=>turned([0,0,1],hinge.axis,tilt*hinge.sign+hinge.offset_deg);
    assert.ok(Math.hypot(shaft(0)[0],shaft(0)[1]-1,shaft(0)[2])<1e-12,'lifting: the shaft stands up');
    assert.ok(Math.hypot(shaft(90)[0],shaft(90)[1],shaft(90)[2]-1)<1e-12,'pulling: the shaft lies along the nose');
    assert.ok(shaft(45)[1]>.7&&shaft(45)[2]>.7,'and comes forward between');
  }
  // the record the map's catalogue reads says the same
  const record=JSON.parse(readFileSync(new URL('../../../models/visual_assets/aircraft/civilian/drone_kp2_mini/asset.json',import.meta.url)));
  assert.deepEqual(record.rotors.tilt.nodes.map(node=>[node.name,node.axis,node.sign,node.offset_deg]),mini.motion.tilt.map(hinge=>[hinge.node,hinge.axis,hinge.sign,hinge.offset_deg]));
  for(const [id,count] of [['nasa_multi_tiltrotor',6],['nasa_tiltduct_cross',6],['nasa_tiltduct_direct',6],['nasa_tiltwing',3]]){
    const asset=index.assets.find(entry=>entry.id===id);
    assert.equal(asset.motion.tilt.length,count,id);
    const own=JSON.parse(readFileSync(new URL(`../../../models/visual_assets/aircraft/civilian/${id}/asset.json`,import.meta.url)));
    assert.deepEqual(asset.motion.tilt.map(hinge=>[hinge.node,hinge.axis,hinge.sign,hinge.offset_deg]),own.rotors.tilt.nodes.map(node=>[node.name,node.axis,node.sign,node.offset_deg]),id);
    // with a flight model of their own since 2026-12-29 they show their seats, move their control surfaces and their landing gear, and still no doors
    assert.deepEqual(Object.keys(asset.motion).filter(key=>key!=='links').sort(),['gear','occupants','surfaces','tilt','views'],id);
    assert.deepEqual(asset.motion.gear,own.flight_visual.landing_gear,id);
    assert.deepEqual(asset.motion.surfaces,own.flight_visual.rotors.control_surfaces.nodes,id);
  }
  // a flown model's hinges still come from the model it is flown as
  assert.equal(kp2a.motion.tilt.length,2);assert.ok(kp2a.motion.links.length===4);
});

// An encoder can fail before its first frame or while the browser drains a full queue.
for(const mode of ['complete','preabort','configure','encode','backpressure','async-error','abort-flush']){
  test('the movie gives back every VideoFrame and its encoder on '+mode,async()=>{
    const ModelStage=await movieStage();
    const controller=new AbortController(),timestamps=[];
    let opened=0,released=0,closed=0,waits=0,draws=0,finalized=0,encoder;
    class VideoEncoder{
      static async isConfigSupported(){return {supported:true};}
      constructor({error}){encoder=this;this.error=error;this.encodeQueueSize=['backpressure','async-error'].includes(mode)?6:0;}
      configure(){if(mode==='configure')throw Error(mode);}
      encode(frame){if(mode==='encode')throw Error(mode);timestamps.push(frame.timestamp);}
      async flush(){if(mode==='abort-flush')controller.abort();}
      close(){closed++;}
    }
    class VideoFrame{
      constructor(canvas,{timestamp}){opened++;this.timestamp=timestamp;}
      close(){released++;}
    }
    const loadMuxer=async()=>({Muxer:class{constructor({target}){this.target=target;} finalize(){finalized++;}},
      ArrayBufferTarget:class{buffer=new ArrayBuffer(0);}});
    const stage={window:{VideoEncoder,VideoFrame},takeover:fn=>fn({turn:0,effectTime:0}),camera:{},resize(){},
      spin:[],rig:{rpm:0},settings:{rpm:0},motorEffect:{},scenery:{visible:false},ground:{settle(){}},
      turntable:{rotation:{}},sample(){},present(){draws++;},async nextFrame(){
        if(++waits===1){
          if(mode==='backpressure')controller.abort();
          if(mode==='async-error')encoder.error(Error(mode));
        }
        // Bound a broken implementation so the test also terminates on the old loop.
        if(waits===4)encoder.encodeQueueSize=0;
      }};
    if(mode==='preabort')controller.abort();
    const movie=ModelStage.prototype.record.call(stage,{width:640,height:360,seconds:1,fps:3,samples:1,signal:controller.signal,loadMuxer});
    if(mode==='complete'){
      assert.equal((await movie).type,'video/mp4');
      assert.deepEqual(timestamps,[0,333333,666667]);
    }else{
      const cancelled=mode.includes('abort')||mode==='backpressure';
      await assert.rejects(movie,cancelled?{name:'AbortError'}:{message:mode});
    }
    assert.equal(released,opened);
    assert.equal(closed,Number(Boolean(encoder)));
    assert.equal(finalized,Number(mode==='complete'));
    if(mode==='preabort')assert.equal(draws,0);
    if(mode==='backpressure'||mode==='async-error')assert.deepEqual([draws,waits],[1,1]);
  });
}

test('cancelling a movie does not wait for another display refresh when the window is hidden',async()=>{
  const ModelStage=await movieStage();
  const pending=new Map(),controller=new AbortController();
  const window={requestAnimationFrame(fn){pending.set(1,fn);return 1;},cancelAnimationFrame:id=>pending.delete(id)};
  const wait=ModelStage.prototype.nextFrame.call({window},controller.signal).then(()=>null,error=>error.name);
  controller.abort();
  assert.equal(await Promise.race([wait,new Promise(resolve=>setImmediate(()=>resolve('still waiting')))]),'AbortError');
  assert.equal(pending.size,0);
});

test('a cached flight rig changes paint and exterior glazing without reworking its cabin, rotor or wiper shader',async()=>{
  const {aircraftFinish}=await import('../../../visualization/web/aircraft_finish.js');
  const material=(name,more={})=>({name,isMeshStandardMaterial:true,opacity:1,...more});
  const body=material('Compact exterior'),pane=material('NASA_Glazing',{transparent:true,opacity:.23});
  const stay=[material('ck_panel'),material('Joby | Cabin-facing glazing'),material('VoloCity | Carbon rotor blade',{clearcoat:1}),
    material('Port light'),material('MI_Glass_Windshield_Tinted',{onBeforeCompile(){}})];
  const saved=stay.map(m=>m.onBeforeCompile);
  let walks=0;
  const root={traverse(visit){walks++;visit({isMesh:true,material:[body,pane,...stay]});visit({isMesh:true,material:body});}};
  const change=aircraftFinish(root);
  const sample=m=>{
    const shader={uniforms:{},fragmentShader:'#include <lights_physical_fragment>'};
    m.onBeforeCompile(shader);
    assert.match(shader.fragmentShader,/aircraftFilm\(/);
    return shader.uniforms.u_aircraftWeather.value;
  };
  const initial=body.onBeforeCompile,v=sample(body);
  assert.equal(sample(pane),v);
  assert.ok(change({rain:.6,snow:.12,overcast:.8}));
  assert.equal(v.y,.6);assert.equal(v.z,.12);assert.equal(v.w,.8);
  assert.equal(change({rain:.6,snow:.12,overcast:.8}),false);
  assert.equal(walks,1);
  assert.equal(aircraftFinish(root),change);
  assert.equal(body.onBeforeCompile,initial);assert.equal(pane.opacity,.23);
  assert.deepEqual(stay.map(m=>m.onBeforeCompile),saved);
  assert.ok(change({}));assert.equal(v.y+v.z+v.w,0);
});

test('outdoor Cinema weather dries on entering a studio or capturing a cutout',async()=>{
  const hook=registerHooks({resolve:(id,ctx,next)=>next(id.startsWith('/visualization/')
    ?new URL('../../../visualization/web/'+id.slice(15),import.meta.url).href:id,ctx)});
  const {AirframeMotion}=await import('../../../solutions/cinema/studio/ui/airframe_motion.js').finally(()=>hook.deregister());
  const material={isMeshStandardMaterial:true,name:'Airliner body'};
  const root={position:{y:0},traverse:visit=>visit({isMesh:true,material})};
  const rig=new AirframeMotion(root,{},1,true);
  const shader={uniforms:{},fragmentShader:'#include <lights_physical_fragment>'};
  material.onBeforeCompile(shader);
  const v=shader.uniforms.u_aircraftWeather.value;
  const rain={background:'look',landscape:'city',weather:'rain'};
  assert.ok(rig.update(0,rain));assert.ok(v.y>0);
  assert.equal(rig.update(.1,rain),false);
  for(const dry of [{landscape:'studio'},{background:'transparent'}]){
    assert.ok(rig.update(0,{...rain,...dry}));assert.equal(v.y+v.z+v.w,0);
    assert.ok(rig.update(0,rain));
  }
  assert.ok(rig.update(0,{...rain,weather:'snow'}));
  assert.ok(v.z>0);assert.equal(v.y,0);
});
