// Seoul's river buses on the Han and their eight piers (river_bus_track.js, river_bus_shader.js; the file they come from
// is made by tools/visual_assets/build_river_bus.py).
//
// All ships and piers as they look from afar are one draw. What is near is drawn once more in detail, and the far picture
// of it dissolves meanwhile; on a phone that is the nearest ship and the nearest pier alone. Everything is opaque and has
// a depth, so the air, the city's shade, the rain and the river's mirror treat it like anything else that stands there.
import {claimMapCredit} from './night_roads.js';
import {heldBack} from './parallel_shader_compile.js';
import {residentHeight} from './resident_terrain.js';
import {readRiverBus,shipAt} from './river_bus_track.js';
import {RIVER_BUS_ATTRIBUTES,RIVER_BUS_FRAGMENT,RIVER_BUS_SLOTS,RIVER_BUS_VERTEX} from './river_bus_shader.js';

export const RIVER_BUS_URL='/visual-assets/environment/river_bus/river_bus.bin';
// Metres: how high the eye may be, how near the river it has to come before anything is loaded, how far a ship is seen.
export const RIVER_BUS_SIGHT=Object.freeze({ceiling:3000,load:6000,far:5600});
// The metres within which a ship or a pier is drawn in detail and in a middle form, and how many of them at most.
export const RIVER_BUS_DETAIL=Object.freeze({
  desktop:{fine:210,middle:900,ships:2,piers:2},
  handheld:{fine:90,middle:420,ships:1,piers:1},
});
// However fast the operation is played, a ship sails no faster than this many times its own speed.
const FASTEST=8;
const SHIPS=8,WAKES=6,RIVER=[126.826,37.505,127.102,37.584];
const DEGREES=180/Math.PI,ALWAYS=128;
// Metres along the bank and towards the river: what the aerial photograph shows on the water there is not wanted.
// Towards the bank the river's drawn bed rises a little out of it, and the plane with it.
const PLAIN=[[-48,20,0],[44,20,0],[-48,-7,0],[44,-7,0],[-48,-40,1.7],[44,-40,1.7]],PLAIN_FACES=[0,2,1,1,2,3,2,4,3,3,4,5];
const smooth=(low,high,x)=>{const t=Math.max(0,Math.min(1,(x-low)/(high-low)));return t*t*(3-2*t);};

// The two far forms once for every ship and pier, each corner with the slot of its own.
export function farMesh(data){
  const parts=[];
  for(let k=0;k<SHIPS;k++)parts.push([data.meshes.ship0,k]);
  // A gangway has one form only: it is never left out (ALWAYS) when its pier is drawn in detail.
  data.piers.forEach((pier,k)=>{parts.push([data.meshes[pier.kind+'0'],SHIPS+k]);if(pier.ways)parts.push([data.meshes[pier.ways],SHIPS+k+ALWAYS]);});
  const corners=parts.reduce((n,[m])=>n+m.vertices,0),count=parts.reduce((n,[m])=>n+m.indices,0),quads=data.piers.length;
  const vertices=new Uint8Array((corners+quads*6)*16),indices=new Uint16Array(2*count+quads*12);
  let v=0,i=0;
  for(const [mesh,slot] of parts){
    vertices.set(data.vertices.subarray(mesh.vertex*16,(mesh.vertex+mesh.vertices)*16),v*16);
    for(let k=0;k<mesh.vertices;k++)vertices[(v+k)*16+15]=slot;
    for(let k=0;k<mesh.indices;k++)indices[i+k]=data.triangles[mesh.index+k]+v;
    v+=mesh.vertices;i+=mesh.indices;
  }
  const place=new Int16Array(vertices.buffer);
  for(let k=0;k<quads;k++){
    PLAIN.forEach((corner,j)=>{
      const at=(v+k*6+j)*16;
      corner.forEach((metres,axis)=>{place[at/2+axis]=Math.round(metres/data.unit);});
      vertices[at+10]=127;vertices[at+15]=SHIPS+k+ALWAYS;
    });
    PLAIN_FACES.forEach((j,m)=>{indices[i+k*12+m]=v+k*6+j;});
  }
  // Seen from under the water what is lowest is nearest: upside down everything is drawn from the top.
  const sunk=new Uint16Array(count);
  for(let k=0;k<count;k+=3)sunk.set(indices.subarray(count-3-k,count-k),k);
  indices.set(sunk,count+quads*12);
  return {vertices,indices,count,plain:quads*12};
}

class Thing{
  constructor(C,index,ship){
    Object.assign(this,{index,ship,shown:0,near:0,close:0,distance:Infinity,height:null,pose:{},speed:0,trim:0,heel:0,
      position:new C.Cartesian3(),ahead:new C.Cartesian3(),up:new C.Cartesian3(),sphere:new C.BoundingSphere(new C.Cartesian3(),ship?21:42)});
  }
}

export class RiverBuses{
  constructor(C,viewer,{handheld=false,enabled=()=>true,standing=()=>true,
    load=async()=>{const response=await fetch(RIVER_BUS_URL);if(!response.ok)throw new Error('river buses '+response.status);return readRiverBus(await response.arrayBuffer());}}={}){
    Object.assign(this,{C,viewer,scene:viewer.scene,handheld,enabled,standing,load});
    this.detail=handheld?RIVER_BUS_DETAIL.handheld:RIVER_BUS_DETAIL.desktop;
    this.ships=Array.from({length:SHIPS},(_,k)=>new Thing(C,k,true));this.piers=[];
    const four=()=>Array.from({length:RIVER_BUS_SLOTS},()=>new C.Cartesian4());
    this.places=four();this.aheads=four();this.rises=four();
    this.night=0;this.shown=0;this.batches=new Map();this.list=[];
    // The river part draws bow waves and wakes from these (nearest first); the objects stay, their numbers change.
    this.wakes=[];this.wakePool=Array.from({length:WAKES},()=>({position:new C.Cartesian3(),ahead:new C.Cartesian3(),speed:0,turn:0,length:0,beam:0,strength:0}));
    this.scene.aerodtWakes=this.wakes;
    // The water mask runs before the opaque hull, using the same program.
    // Let the first pass start that link too, or it blocks both draws.
    this.aerodtDeferredMask=true;
    this.scratch={place:new C.Cartographic(),east:new C.Cartesian3(),north:new C.Cartesian3(),left:new C.Cartesian3(),matrix:new C.Matrix4()};
    this.primitive=this.scene.primitives.add({update:frame=>this.draw(frame),isDestroyed:()=>Boolean(this.closed),destroy:()=>this.release()});
  }
  near(place){
    const [w,s,e,n]=RIVER,x=Math.max(0,w-place.longitude*DEGREES,place.longitude*DEGREES-e)*88300,y=Math.max(0,s-place.latitude*DEGREES,place.latitude*DEGREES-n)*110990;
    return place.height<RIVER_BUS_SIGHT.ceiling&&Math.hypot(x,y)<RIVER_BUS_SIGHT.load;
  }
  start(){
    this.starting=true;
    this.load().then(data=>{
      if(this.closed)return;
      this.data=data;
      this.piers=data.piers.map((pier,k)=>Object.assign(new Thing(this.C,k,false),{pier}));
      this.credit=claimMapCredit(this.C,this.scene);
      this.scene.requestRender?.();
    }).catch(()=>{this.failed=true;});
  }
  // `seconds` is the clock of the street traffic: it runs with the picture, faster or slower or not at all.
  update(now,seconds,{night=0}={}){
    if(this.closed||this.failed)return;
    const camera=this.viewer.camera,place=camera.positionCartographic;
    const wanted=Boolean(place)&&this.enabled()&&this.near(place);
    if(!this.data){if(wanted&&!this.starting)this.start();this.last=now;return;}
    const step=Math.max(0,Math.min(.25,(now-(this.last??now))/1000));
    this.last=now;this.night=night;
    this.shown=Math.max(0,Math.min(1,this.shown+(wanted&&this.standing()?step:-step)/.7));
    // They come in when the program that draws them is linked, not while it is.
    if(!this.linked&&this.shown>.02){if(this.far&&!heldBack(this.C,this.scene,this))this.linked=true;else this.shown=.02;}
    if(!this.shown){if(this.wakes.length)this.wakes.length=0;this.active=false;return;}
    this.active=true;
    // The ships begin where the hour of the day has them. From then on the picture's own clock leads, whatever its rate;
    // where it was set anew or the page slept, they go on from where they were.
    if(this.clock===undefined)this.clock=Date.now()/1000;
    else{
      const passed=seconds-this.seconds;
      this.clock+=passed>=0&&passed<Math.max(2,120*step)?Math.min(passed,FASTEST*step):Number.isFinite(seconds)?step:0;
    }
    if(Number.isFinite(seconds))this.seconds=seconds;
    for(const ship of this.ships)this.sail(ship,now,step);
    for(const pier of this.piers)this.stand(pier,now,step);
    this.choose(step);
    this.wake();
  }
  // The outlines nothing else may be raised on, and those of the piers with them. The same list for the same list, as the
  // one who asks looks for a change that way.
  cleared(rings){
    if(!this.data)return rings;
    if(rings!==this.ringsFrom||!this.rings){
      const [east,north]=this.data.origin,[mx,my]=this.data.metres;
      this.ringsFrom=rings;
      this.rings=[...rings??[],...this.data.piers.map(({x,y,heading,kind})=>{
        const [long,wide]=kind==='large'?[24,11]:[21,8],c=Math.cos(heading),s=Math.sin(heading);
        return [[-long,-wide],[long,-wide],[long,wide],[-long,wide]].map(([a,b])=>({longitude:east+(x+a*c-b*s)/mx,latitude:north+(y+a*s+b*c)/my}));
      })];
    }
    return this.rings;
  }
  // Where a thing is on the Earth: metres on the plane of the data and the height of the water the map draws there.
  settle(thing,x,y,level,heading,now,step){
    const {C,data,scratch}=this,{place,matrix}=scratch,[mx,my]=data.metres;
    place.longitude=(data.origin[0]+x/mx)/DEGREES;place.latitude=(data.origin[1]+y/my)/DEGREES;place.height=0;
    if(!(now<thing.asked)){
      // A deck of the photographed city is no ground, so this is the river's bed as it is drawn, level with the water.
      thing.asked=now+(thing.distance<900?400:1500)+37*thing.index;
      const drawn=residentHeight(C,this.scene.globe,place);
      thing.water=Number.isFinite(drawn)&&Math.abs(drawn-level)<1.6?drawn-level:thing.water??0;
    }
    if(thing.height===null||thing.jumped)thing.height=thing.water;
    else thing.height+=(thing.water-thing.height)*(1-Math.exp(-step/1.6));
    place.height=level+thing.height;
    C.Cartesian3.fromRadians(place.longitude,place.latitude,place.height,undefined,thing.position);
    C.Transforms.eastNorthUpToFixedFrame(thing.position,undefined,matrix);
    const c=Math.cos(heading),s=Math.sin(heading);
    thing.up.x=matrix[8];thing.up.y=matrix[9];thing.up.z=matrix[10];
    thing.ahead.x=c*matrix[0]+s*matrix[4];thing.ahead.y=c*matrix[1]+s*matrix[5];thing.ahead.z=c*matrix[2]+s*matrix[6];
    C.Cartesian3.clone(thing.position,thing.sphere.center);
    thing.distance=C.Cartesian3.distance(thing.position,this.viewer.camera.positionWC);
  }
  sail(ship,now,step){
    const pose=ship.pose,x=pose.x,y=pose.y;
    shipAt(this.data,ship.index,this.clock,pose);
    // Somewhere else all at once: it is gone from there and comes in where it is now.
    ship.jumped=x!==undefined&&Math.hypot(pose.x-x,pose.y-y)>Math.max(40,step*FASTEST*20);
    if(ship.jumped||x===undefined){ship.shown=0;ship.heel=0;ship.trim=0;}
    this.settle(ship,pose.x,pose.y,pose.level,pose.heading,now,step);
    ship.shown=Math.min(1,ship.shown+step/.8);
    // It leans out of a turn by a degree or two, and lifts its bow a little with the speed.
    const ease=1-Math.exp(-step/2.5);
    ship.heel+=(Math.max(-1,Math.min(1,pose.turn*pose.speed/.36))*.026-ship.heel)*ease;
    ship.trim+=(smooth(1.5,6.7,pose.speed)*.0105-ship.trim)*ease;
    const {up,ahead}=ship,{left}=this.scratch,C=this.C;
    C.Cartesian3.cross(up,ahead,left);
    ahead.x+=up.x*ship.trim;ahead.y+=up.y*ship.trim;ahead.z+=up.z*ship.trim;C.Cartesian3.normalize(ahead,ahead);
    // Turning to the right it leans to port: the mast goes to the left.
    up.x+=left.x*ship.heel;up.y+=left.y*ship.heel;up.z+=left.z*ship.heel;
    const lean=C.Cartesian3.dot(up,ahead);
    up.x-=ahead.x*lean;up.y-=ahead.y*lean;up.z-=ahead.z*lean;C.Cartesian3.normalize(up,up);
  }
  stand(pier,now,step){
    const {x,y,level,heading}=pier.pier;
    this.settle(pier,x,y,level,heading,now,step);
    pier.shown=Math.min(1,pier.shown+step/.8);
  }
  // Which few are near enough for detail. What is on its way in or out keeps its place until it has dissolved.
  choose(step){
    const {fine,middle,ships,piers}=this.detail;
    for(const [things,most] of [[this.ships,ships],[this.piers,piers]]){
      this.list.length=0;
      for(const thing of things)this.list.push(thing);
      this.list.sort((a,b)=>a.distance-b.distance);
      this.list.forEach((thing,k)=>{
        const held=thing.near>0?1.12:1,wanted=k<most&&thing.distance<middle*held;
        thing.near=Math.max(0,Math.min(1,thing.near+(wanted?step:-step)/.6));
        const close=thing.distance<fine*(thing.close?1.15:1);
        // The middle form gives way to the fine one as softly as the far one does to it.
        thing.close=thing.near>0?Math.max(0,Math.min(1,(thing.close??0)+(close?step:-step)/.6)):close?1:0;
      });
    }
  }
  wake(){
    const {C,wakes,wakePool,data}=this;
    this.list.length=0;
    for(const ship of this.ships)if(ship.shown>0&&ship.pose.speed>.05)this.list.push(ship);
    this.list.sort((a,b)=>a.distance-b.distance);
    wakes.length=Math.min(WAKES,this.list.length);
    for(let k=0;k<wakes.length;k++){
      const ship=this.list[k],wake=wakes[k]=wakePool[k];
      C.Cartesian3.multiplyByScalar(ship.ahead,-data.length/2,wake.position);
      C.Cartesian3.add(ship.position,wake.position,wake.position);
      C.Cartesian3.clone(ship.ahead,wake.ahead);
      wake.speed=ship.pose.speed;wake.turn=ship.pose.turn;wake.length=data.length;wake.beam=data.beam;
      wake.strength=ship.shown*this.shown*smooth(.4,4.5,ship.pose.speed);
    }
  }
  // Exercise the driver's first indexed draw before a flight over the Han.
  // This does not load the fleet, advance its clock or touch the wake field.
  prepareOverview(){
    if(this.closed||this.failed||this.program||!this.scene.aerodtCovered)return;
    try{
      const {make,command}=this.drawing(this.scene.context,1);
      this.trialArray=make(new Uint8Array(16),new Uint16Array(3));
      const blank=command(this.trialArray,3,0);
      // Slot zero with an empty visibility range is outside the clip volume.
      blank.draw.x=0;blank.part.y=0;
      blank.command.boundingVolume=undefined;blank.command.cull=false;
      this.trial={command:blank.command,left:32};
      this.scene.requestRender();
    }catch{this.endTrial();}
  }
  endTrial(){
    this.trialArray?.destroy();this.trialArray=null;this.trial=null;
  }
  prime(frame){
    if(!this.scene.aerodtCovered||this.active||this.failed||!this.trial.left){this.endTrial();return;}
    if(!frame.passes.render||frame.mode!==this.C.SceneMode.SCENE3D)return;
    const {command}=this.trial;
    const draw=frame.useLogDepth?command.derivedCommands?.logDepth?.command:command;
    if(draw?.shaderProgram?._program){this.endTrial();return;}
    this.trial.left--;
    frame.commandList.push(command);
    this.scene.requestRender();
  }
  drawing(context,unit){
    const C=this.C;
    const make=(vertices,indices)=>{
      const vertexBuffer=C.Buffer.createVertexBuffer({context,typedArray:vertices,usage:C.BufferUsage.STATIC_DRAW});
      const indexBuffer=C.Buffer.createIndexBuffer({context,typedArray:indices,usage:C.BufferUsage.STATIC_DRAW,indexDatatype:C.IndexDatatype.UNSIGNED_SHORT});
      const {SHORT,UNSIGNED_BYTE,BYTE}=C.ComponentDatatype;
      return new C.VertexArray({context,indexBuffer,attributes:[
        {index:0,vertexBuffer,componentsPerAttribute:4,componentDatatype:SHORT,normalize:false,offsetInBytes:0,strideInBytes:16},
        {index:1,vertexBuffer,componentsPerAttribute:4,componentDatatype:BYTE,normalize:true,offsetInBytes:8,strideInBytes:16},
        {index:2,vertexBuffer,componentsPerAttribute:4,componentDatatype:UNSIGNED_BYTE,normalize:true,offsetInBytes:12,strideInBytes:16}]});
    };
    this.program??=C.ShaderProgram.fromCache({context,attributeLocations:Object.fromEntries(RIVER_BUS_ATTRIBUTES.map((key,i)=>[key,i])),
      vertexShaderSource:new C.ShaderSource({sources:[RIVER_BUS_VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[RIVER_BUS_FRAGMENT]})});
    const command=(array,count,offset,state={depthTest:{enabled:true},depthMask:true})=>{
      const batch={draw:new C.Cartesian4(-1,0,0,unit),part:new C.Cartesian3(0,1,0)};
      batch.command=new C.DrawCommand({owner:this,vertexArray:array,shaderProgram:this.program,primitiveType:C.PrimitiveType.TRIANGLES,count,offset,
        pass:C.Pass.OPAQUE,boundingVolume:new C.BoundingSphere(new C.Cartesian3(),1),cull:true,occlude:false,
        renderState:C.RenderState.fromCache(state),
        uniformMap:{u_place:()=>this.places,u_ahead:()=>this.aheads,u_rise:()=>this.rises,u_draw:()=>batch.draw,u_part:()=>batch.part}});
      return batch;
    };
    return {make,command};
  }
  build(context){
    const C=this.C,data=this.data,far=farMesh(data);
    const {make,command}=this.drawing(context,data.unit);
    this.far=command(make(far.vertices,far.indices),far.count,0);
    // The same once more, upside down in the water; not on a phone, whose river mirrors nothing.
    if(!this.handheld){this.mirror=command(this.far.command.vertexArray,far.count,far.count+far.plain,{depthTest:{enabled:true},depthMask:false});this.mirror.part.z=1;}
    this.plain=command(this.far.command.vertexArray,far.plain,far.count,{depthTest:{enabled:true},depthMask:false,colorMask:{red:false,green:false,blue:false,alpha:true}});
    this.plain.part.z=2;
    // Straight after the ground: whatever stands in the water is drawn over it.
    this.plain.command.pass=C.Pass.TERRAIN_CLASSIFICATION;
    for(const {vertex,index,indices} of Object.values(data.meshes))for(let k=0;k<indices;k++)data.triangles[index+k]+=vertex;
    this.array=make(data.vertices,data.triangles);
    this.command=command;
    data.vertices=data.triangles=null;      // the card has them now
  }
  // One thing in one of its nearer forms: the command is made when it is first wanted.
  detailed(thing,form){
    const key=(thing.ship?'ship':thing.pier.kind)+form+':'+thing.index;
    let batch=this.batches.get(key);
    if(!batch){
      const mesh=this.data.meshes[(thing.ship?'ship':thing.pier.kind)+form];
      batch=this.command(this.array,mesh.indices,mesh.index);
      batch.command.boundingVolume=thing.sphere;
      batch.draw.x=this.slotOf(thing);
      this.batches.set(key,batch);
    }
    return batch;
  }
  slotOf(thing){return thing.ship?thing.index:SHIPS+thing.index;}
  draw(frame){
    if(this.trial)this.prime(frame);
    if(this.closed||this.failed||!this.active||!this.data||!frame.passes.render||frame.mode!==this.C.SceneMode.SCENE3D)return;
    try{if(!this.far)this.build(frame.context);}
    catch(error){this.failed=true;console.warn('river buses',error?.message);return;}
    const {C,far}=this,camera=frame.camera,eye=camera.positionWC,pixel=Math.tan((camera.frustum.fovy??1)/2)/Math.max(1,frame.context.drawingBufferHeight);
    let around=null,nearest=Infinity,beside=Infinity;
    for(const things of [this.ships,this.piers])for(const thing of things){
      const k=this.slotOf(thing),at=this.places[k],ahead=this.aheads[k],rise=this.rises[k];
      const distance=C.Cartesian3.distance(thing.position,eye);
      const shown=thing.height===null?0:this.shown*thing.shown*(1-smooth(.86,1,distance/RIVER_BUS_SIGHT.far));
      at.x=thing.position.x-eye.x;at.y=thing.position.y-eye.y;at.z=thing.position.z-eye.z;at.w=shown;
      ahead.x=thing.ahead.x;ahead.y=thing.ahead.y;ahead.z=thing.ahead.z;ahead.w=thing.near;
      rise.x=thing.up.x;rise.y=thing.up.y;rise.z=thing.up.z;rise.w=thing.ship?1:0;
      if(!shown||frame.cullingVolume.computeVisibility(thing.sphere)===C.Intersect.OUTSIDE)continue;
      around=around?C.BoundingSphere.union(around,thing.sphere,far.command.boundingVolume):C.BoundingSphere.clone(thing.sphere,far.command.boundingVolume);
      nearest=Math.min(nearest,distance);if(!thing.ship)beside=Math.min(beside,distance);
      if(!thing.near)continue;
      for(const [form,from,to] of [[2,0,thing.close],[1,thing.close,1]]){
        if(to<=from)continue;
        const batch=this.detailed(thing,form);
        this.lay(batch,pixel,from*thing.near,to*thing.near);
        frame.commandList.push(batch.command);
      }
    }
    if(!around)return;
    this.lay(far,pixel,0,1);
    frame.commandList.push(far.command);
    for(const [batch,near] of [[this.plain,beside<(this.handheld?700:1600)],[this.mirror,nearest<2400]]){
      if(!batch||!near)continue;
      C.BoundingSphere.clone(around,batch.command.boundingVolume);
      this.lay(batch,pixel,0,1);
      frame.commandList.push(batch.command);
    }
  }
  lay({draw,part},pixel,from,to){draw.y=this.night;draw.z=pixel;part.x=from;part.y=to;}
  release(){
    if(this.closed)return;
    this.closed=true;
    this.endTrial();
    this.program?.destroy();
    this.far?.command.vertexArray.destroy();this.array?.destroy();
    this.batches.clear();
  }
  destroy(){
    if(this.closed)return;
    this.credit?.();
    if(this.scene.aerodtWakes===this.wakes)this.scene.aerodtWakes=undefined;
    this.scene.primitives.remove(this.primitive);
    this.release();
  }
}
