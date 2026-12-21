// The flame at a jet's nozzles and the blur where a propeller turns (digital_twin/visualization/web/propulsion_effects.js):
// how hard the aircraft looks to be working, the shapes, how the library's records are read, and what the
// effects do from frame to frame with a stand-in for Cesium. The look itself was checked in real Cesium.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DISPLAY,FLAME_MESH,PropulsionEffects,attachPropulsionEffects,cleanRecord,discMesh,exhaustLook,flameMesh,
  plumeMatrix,plumeRadius,plumeSize,propulsionRecord} from '../../../../digital_twin/visualization/web/propulsion_effects.js';

const read=path=>readFileSync(new URL(`../../../../${path}`,import.meta.url),'utf8');
const library=new URL('../../../../digital_twin/model_library/visual_assets/aircraft/military/',import.meta.url);
const asset=id=>JSON.parse(readFileSync(new URL(`${id}/asset.json`,library),'utf8'));

test('a faster, climbing or accelerating aircraft shows a bigger flame, and a slow one still shows a little',()=>{
  const level=speed=>exhaustLook({speed});
  assert.deepEqual(level(10),{dry:0,burner:0},'not under power');
  assert.ok(level(60).dry>0&&level(60).burner===0,'slow: a faint plume, no burner');
  for(let speed=60;speed<300;speed+=20){
    assert.ok(level(speed+20).dry>=level(speed).dry&&level(speed+20).burner>=level(speed).burner,`monotonic at ${speed}`);
  }
  assert.ok(level(230).burner>.5,'about the scenarios\' cruise: the burner is lit');
  assert.ok(level(300).burner===1&&level(300).dry===1);
  assert.ok(exhaustLook({speed:190,pitch:15}).burner>level(190).burner,'climbing');
  assert.ok(exhaustLook({speed:190,accel:6}).burner>level(190).burner,'speeding up');
  assert.equal(exhaustLook({speed:190,pitch:-30,accel:-9}).burner,level(190).burner,'descending or slowing adds nothing');
  for(const speed of [NaN,undefined,-5,1e9]){const look=exhaustLook({speed});assert.ok(look.dry>=0&&look.dry<=1&&look.burner>=0&&look.burner<=1);}
});

test('the plume grows with the burner, and a turbofan has no burner plume',()=>{
  const cold=plumeSize({dry:.12,burner:0}),hot=plumeSize({dry:1,burner:1});
  assert.ok(hot.length>cold.length*2.5&&hot.length<12,'a few diameters to a few metres more, not a runway');
  assert.ok(hot.widen>cold.widen);
  assert.equal(plumeSize({dry:1,burner:1},'turbofan').widen,1);
  assert.ok(plumeSize({dry:1,burner:1},'turbofan').length<hot.length/2);
});

test('the flame mesh is two closed-ring cones along -X, length 1 and nozzle radius 1, with sound indices',()=>{
  const m=flameMesh(),{around,along}=FLAME_MESH,per=(around+1)*(along+1);
  assert.equal(m.vertexCount,2*per);
  assert.equal(m.indices.length,2*along*around*6);
  for(const index of m.indices)assert.ok(index<m.vertexCount);
  for(let v=0;v<m.vertexCount;v++){
    const x=m.positions[v*3],y=m.positions[v*3+1],z=m.positions[v*3+2],r=Math.hypot(y,z);
    assert.ok(x<=0&&x>=-1,'only aft of the nozzle');
    assert.ok(r<=1.4,'never wider than a little more than the nozzle');
    assert.ok(!(x===0&&y===0&&z===0),'Cesium cannot project a vertex at the origin');
    assert.ok(Math.abs(Math.hypot(m.normals[v*3],m.normals[v*3+1],m.normals[v*3+2])-1)<1e-4,'unit normals');
    const [s,around2]=[m.st[v*2],m.st[v*2+1]],shell=around2>=2?1:0;
    assert.ok(s>=0&&s<=1&&around2>=0&&around2<3,'texture coordinates carry how far along and which shell');
    if(shell===0&&s===0)assert.ok(Math.abs(r-1)<1e-9,'the outer shell starts at the nozzle\'s own radius');
  }
  // The outer shell is the whole length, the hot core a shorter and thinner one inside it.
  let outerEnd=0,coreEnd=0;
  for(let v=0;v<m.vertexCount;v++){const aft=-m.positions[v*3];if(m.st[v*2+1]>=2)coreEnd=Math.max(coreEnd,aft);else outerEnd=Math.max(outerEnd,aft);}
  assert.ok(Math.abs(outerEnd-1)<1e-9&&Math.abs(coreEnd-FLAME_MESH.core.length)<1e-9);
  assert.equal(plumeRadius(0),1);assert.equal(plumeRadius(1),0);assert.ok(plumeRadius(.5)<1&&plumeRadius(.5)>0);
});

test('the propeller disc is a ring from the hub out in the Y-Z plane with no vertex at the centre',()=>{
  const m=discMesh();
  for(const index of m.indices)assert.ok(index<m.vertexCount);
  for(let v=0;v<m.vertexCount;v++){
    const x=m.positions[v*3],r=Math.hypot(m.positions[v*3+1],m.positions[v*3+2]);
    assert.equal(x,0);assert.ok(r>=.15&&r<=1+1e-9,'between the hub and the blade tip');
    assert.ok(Math.abs(m.st[v*2]-r)<1e-6,'the first texture coordinate is the share of the radius');
  }
});

test('a plume matrix lays the unit plume along the gas, from the exit, at the length and width given',()=>{
  const out=new Array(16).fill(0);
  plumeMatrix(out,[-6.85,-.837,.62],[-1,0,0],6,.4);
  // The unit plume's (-1, 0, 0) is its far end: 6 m aft of the exit.
  const aft=[-out[0]+out[12],-out[1]+out[13],-out[2]+out[14]];
  assert.ok(Math.abs(aft[0]-(-6.85-6))<1e-9&&Math.abs(aft[1]-(-.837))<1e-9&&Math.abs(aft[2]-.62)<1e-9);
  // Width: the other two columns are the radius long and square to the axis and each other.
  const u=[out[4],out[5],out[6]],v=[out[8],out[9],out[10]],dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  assert.ok(Math.abs(Math.hypot(...u)-.4)<1e-9&&Math.abs(Math.hypot(...v)-.4)<1e-9);
  assert.ok(Math.abs(dot(u,v))<1e-9&&Math.abs(u[0])<1e-9&&Math.abs(v[0])<1e-9);
  assert.equal(out[15],1);
  // Any direction, including straight up (where "up" cannot name the sideways).
  for(const direction of [[0,1,0],[0,0,-1],[.3,.5,-.8]]){
    plumeMatrix(out,[0,0,0],direction,2,1);
    const norm=Math.hypot(...direction),axis=direction.map(c=>c/norm);
    assert.ok(Math.abs(-out[0]/2-axis[0])<1e-9&&Math.abs(-out[1]/2-axis[1])<1e-9&&Math.abs(-out[2]/2-axis[2])<1e-9);
  }
});

test('a record keeps what names a place and a size and drops the rest',()=>{
  const clean=cleanRecord({flames:[{node:'a',exit:[1,2,3],radius_m:.4,kind:'turbofan'},{node:'b',exit:[1,2],radius_m:.4},
    {node:'c',exit:[1,2,3],radius_m:0},{node:'d',exit:[1,2,3],radius_m:.4,direction:[0,1,0]}],
  discs:[{node:'p',center:[0,0,0],radius_m:.2},{node:'q',center:'x',radius_m:.2}]});
  assert.deepEqual(clean.flames.map(f=>f.node),['a','d']);
  assert.equal(clean.flames[0].kind,'turbofan');assert.deepEqual(clean.flames[0].direction,[-1,0,0]);
  assert.equal(clean.flames[1].kind,'afterburner');assert.deepEqual(clean.flames[1].direction,[0,1,0]);
  assert.deepEqual(clean.discs.map(d=>d.node),['p']);
  assert.deepEqual(cleanRecord(null),{flames:[],discs:[]});
});

test('the record is read from the asset.json beside the model, once',async()=>{
  const calls=[];
  const fetch=async url=>{calls.push(url);return {ok:true,json:async()=>({propulsion_effects:{flames:[{node:'n'}]}})};};
  const first=await propulsionRecord('/x/one/model.glb',fetch),second=await propulsionRecord('/x/one/model.glb?v=2',fetch);
  assert.deepEqual(first,{flames:[{node:'n'}]});assert.deepEqual(calls,['/x/one/asset.json']);
  assert.notEqual(second,undefined);
  assert.equal(await propulsionRecord('/x/two/model.glb',async()=>({ok:false})),null);
  assert.equal(await propulsionRecord('/x/three/model.glb',async()=>{throw new Error('offline');}),null);
  assert.equal(await propulsionRecord('/x/four/model.glb',async()=>({ok:true,json:async()=>({title:'no record'})})),null);
});

test('the library records a flame at each KF-21 nozzle and a disc where the drone and the jammer pods turn',()=>{
  const kf=asset('kf21_like').propulsion_effects;
  assert.equal(kf.flames.length,2);
  const [left,right]=kf.flames;
  assert.equal(left.node,'nozzle_left');assert.equal(right.node,'nozzle_right');
  assert.equal(left.kind,'afterburner');assert.deepEqual(left.direction,[-1,0,0]);
  assert.ok(left.exit[0]<-6&&left.exit[2]<0&&right.exit[2]===-left.exit[2],'aft, one each side');
  assert.ok(left.radius_m>.3&&left.radius_m<.6);
  assert.equal(kf.discs,undefined);
  assert.equal(asset('swarm_drone').propulsion_effects.discs.length,1);
  assert.equal(asset('ew_uav_like').propulsion_effects.discs.length,2);
  assert.equal(asset('lowus_like').propulsion_effects,undefined);
  assert.equal(asset('rq4_global_hawk').propulsion_effects,undefined);
});

// ---- the effects frame to frame, with just enough Cesium ---------------------------------------------
// Column-major 4x4 matrices as Cesium keeps them.
const identity=()=>[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const times=(a,b,out=[])=>{const r=[];for(let c=0;c<4;c++)for(let row=0;row<4;row++){let s=0;for(let k=0;k<4;k++)s+=a[k*4+row]*b[c*4+k];r[c*4+row]=s;}r.forEach((v,i)=>{out[i]=v;});return out;};
function fakeCesium(){
  class Cartesian3{constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}
    static fromElements(x,y,z,out){Object.assign(out,{x,y,z});return out;}}
  class Matrix4{constructor(...v){const rows=v.length?v:identity();const m=v.length?[0,1,2,3].flatMap(c=>[0,1,2,3].map(r=>rows[r*4+c])):rows;return m;}
    static clone(m,out=[]){m.forEach((v,i)=>{out[i]=v;});return out;}
    static multiply(a,b,out){return times(a,b,out);}
    static multiplyByUniformScale(m,s,out){const r=[...m];for(let i=0;i<12;i++)r[i]=m[i]*s;r.forEach((v,i)=>{out[i]=v;});return out;}
    static getTranslation(m,out){Object.assign(out,{x:m[12],y:m[13],z:m[14]});return out;}
    static multiplyByPoint(m,p,out){Object.assign(out,{x:m[0]*p.x+m[4]*p.y+m[8]*p.z+m[12],y:m[1]*p.x+m[5]*p.y+m[9]*p.z+m[13],z:m[2]*p.x+m[6]*p.y+m[10]*p.z+m[14]});return out;}}
  Matrix4.IDENTITY=identity();
  class Color{constructor(red=1,green=1,blue=1,alpha=1){Object.assign(this,{red,green,blue,alpha});}}
  const plain=name=>class{constructor(options={}){Object.assign(this,options);this.kind=name;}};
  class BoundingSphere{constructor(center=new Cartesian3(),radius=1){Object.assign(this,{center,radius});}static fromVertices(){return new BoundingSphere();}}
  class Material{constructor(options){this.uniforms={...options.fabric.uniforms};this.type=options.fabric.type;}}
  class Primitive{constructor(options){Object.assign(this,options);}}
  class BillboardCollection{constructor(){this.items=[];}add(options){const item={...options};this.items.push(item);return item;}}
  return {Cartesian3,Matrix4,Color,BoundingSphere,Material,Primitive,BillboardCollection,
    Geometry:plain('geometry'),GeometryAttribute:plain('attribute'),GeometryInstance:plain('instance'),
    MaterialAppearance:Object.assign(plain('appearance'),{MaterialSupport:{TEXTURED:{}}}),
    ComponentDatatype:{DOUBLE:1,FLOAT:2},PrimitiveType:{TRIANGLES:3},BlendingState:{ADDITIVE_BLEND:'add',ALPHA_BLEND:'alpha'}};
}
class Collection{
  constructor(){this.list=[];}
  add(item){this.list.push(item);return item;}
  remove(item){const at=this.list.indexOf(item);if(at<0)return false;this.list.splice(at,1);return true;}
}
function rig(record){
  const C=fakeCesium(),collection=new Collection();
  globalThis.document??={createElement:()=>({width:0,height:0,getContext:()=>({createRadialGradient:()=>({addColorStop(){}}),fillRect(){}})})};
  const model={modelMatrix:[1,0,0,0,0,1,0,0,0,0,1,0,100,200,300,1],computedScale:1,show:true};
  const scene={camera:{positionWC:new C.Cartesian3(100,200,340),getPixelSize:()=>.05},drawingBufferWidth:1000,drawingBufferHeight:700};
  const fx=new PropulsionEffects(C,scene,model,record,collection);
  return {C,collection,model,scene,fx};
}
const JET={flames:[{node:'nozzle_left',exit:[-6.85,-.837,-.62],direction:[-1,0,0],radius_m:.435,kind:'afterburner'},
  {node:'nozzle_right',exit:[-6.85,-.837,.62],direction:[-1,0,0],radius_m:.435,kind:'afterburner'}]};
const PROP={discs:[{node:'propeller',center:[-.73,.02,0],axis:[-1,0,0],radius_m:.16}]};
const run=(fx,seconds,work,state)=>{for(let t=0;t<seconds;t+=1/30)fx.update(1/30,work,state);};

test('a jet under power lights both flames, and a slow, dead, hidden or far one lights none',()=>{
  const {fx,model,scene,collection}=rig(JET);
  assert.equal(fx.size,2);assert.equal(collection.list.length,3,'two primitives and one billboard collection');
  assert.ok(fx.flames.every(f=>f.primitive.show===false),'nothing before the first frame');
  run(fx,2,{speed:240,pitch:0},{alive:true,playing:true});
  assert.ok(fx.flames.every(f=>f.primitive.show===true&&f.glow.show===true));
  assert.ok(fx.burner>.6&&fx.dry>.6,'spooled up');
  const [left,right]=fx.flames,at=f=>[f.primitive.modelMatrix[12],f.primitive.modelMatrix[13],f.primitive.modelMatrix[14]];
  // Each flame starts at its nozzle: the model is at (100,200,300) and the glTF's (x,y,z) is Cesium's (x,-z,y).
  assert.ok(Math.abs(at(left)[0]-(100-6.85))<1e-9&&Math.abs(at(left)[1]-(200+.62))<1e-9&&Math.abs(at(left)[2]-(300-.837))<1e-9);
  assert.ok(Math.abs(at(right)[1]-(200-.62))<1e-9,'starboard is to the right of a nose along +X, which is -Y');
  assert.ok(left.material.uniforms.burner>.6&&left.material.uniforms.dry>.6);
  // The plume is longer than the nozzle is wide, and stretches aft.
  assert.ok(left.primitive.modelMatrix[0]>3,'its length column, +X, so that the unit plume\'s -X reaches aft');

  fx.update(1/30,{speed:240},{alive:true,playing:true,show:false});
  assert.ok(fx.flames.every(f=>!f.primitive.show&&!f.glow.show),'its model is not drawn');
  model.show=false;fx.update(1/30,{speed:240},{alive:true,playing:true});
  assert.ok(fx.flames.every(f=>!f.primitive.show));
  model.show=true;fx.update(1/30,{speed:240},{alive:true,playing:true});
  assert.ok(fx.flames.every(f=>f.primitive.show));
  scene.camera.positionWC=new fx.C.Cartesian3(100,200,300+DISPLAY.flameNearM+10);
  fx.update(1/30,{speed:240},{alive:true,playing:true});
  assert.ok(fx.flames.every(f=>!f.primitive.show&&f.glow.show),'too far for the mesh, near enough for the glow');
  scene.camera.positionWC=new fx.C.Cartesian3(100,200,300+DISPLAY.glowNearM+10);
  fx.update(1/30,{speed:240},{alive:true,playing:true});
  assert.ok(fx.flames.every(f=>!f.glow.show));
  scene.camera.positionWC=new fx.C.Cartesian3(100,200,340);
  run(fx,3,{speed:240},{alive:false,playing:true});
  assert.ok(fx.flames.every(f=>!f.primitive.show&&!f.glow.show),'a downed aircraft has no flame');
  run(fx,3,{speed:5},{alive:true,playing:true});
  assert.ok(fx.flames.every(f=>!f.primitive.show),'standing still');
});

test('the flame grows over a fraction of a second, not in one frame, and shrinks as the aircraft slows',()=>{
  const {fx}=rig(JET);
  fx.update(1/30,{speed:300},{alive:true,playing:true});
  assert.ok(fx.burner<.2,'not at once');
  run(fx,.5,{speed:300},{alive:true,playing:true});
  assert.ok(fx.burner>.5);
  run(fx,3,{speed:300},{alive:true,playing:true});
  const full=fx.flames[0].primitive.modelMatrix[0];
  run(fx,4,{speed:120},{alive:true,playing:true});
  assert.ok(fx.flames[0].primitive.modelMatrix[0]<full/2);
});

test('playing the run faster does not make the aircraft look like it is speeding up',()=>{
  const gain=rate=>{const {fx}=rig(JET);
    // 1 m/s more every run-second, whatever the frame rate and playback rate.
    let speed=200;for(let t=0;t<4;t+=1/30){speed+=rate/30;fx.update(1/30,{speed},{alive:true,playing:true,rate});}return fx.accel;};
  assert.ok(Math.abs(gain(1)-gain(30))<.5,`${gain(1)} vs ${gain(30)}`);
  assert.ok(Math.abs(gain(1)-1)<.3);
  const {fx}=rig(JET);
  fx.update(1/30,{speed:200},{alive:true,playing:false,rate:5});fx.update(1/30,{speed:260},{alive:true,playing:false,rate:5});
  assert.equal(fx.accel,0,'a paused run gains nothing');
});

test('a propeller blur fades in while the run plays and out when it stops',()=>{
  const {fx}=rig(PROP);
  assert.equal(fx.size,1);assert.equal(fx.collection.list.length,1,'a disc has no glow');
  fx.update(1/30,{speed:50},{alive:true,playing:false});
  assert.equal(fx.discs[0].primitive.show,false,'standing still: no blur');
  run(fx,2,{speed:50},{alive:true,playing:true});
  assert.equal(fx.discs[0].primitive.show,true);
  assert.ok(fx.discs[0].material.uniforms.opacity>.3*DISPLAY.discAlpha);
  assert.ok(fx.discs[0].material.uniforms.opacity<=DISPLAY.discAlpha+1e-9);
  run(fx,3,{speed:50},{alive:true,playing:false});
  assert.equal(fx.discs[0].primitive.show,false);
  run(fx,2,{speed:50},{alive:true,playing:true});run(fx,3,{speed:50},{alive:false,playing:true});
  assert.equal(fx.discs[0].primitive.show,false,'a downed aircraft\'s propeller is still');
});

test('the effects follow the scale Cesium draws the model at',()=>{
  const {fx,model}=rig(JET);
  run(fx,2,{speed:240},{alive:true,playing:true});
  const near=fx.flames[0].primitive.modelMatrix[0];
  model.computedScale=7;run(fx,.2,{speed:240},{alive:true,playing:true});
  assert.ok(Math.abs(fx.flames[0].primitive.modelMatrix[0]/near-7)<.5,'the plume is seven times longer when the jet is drawn seven times bigger');
  assert.ok(Math.abs(fx.flames[0].primitive.modelMatrix[12]-(100+(-6.85)*7))<1e-6,'and the nozzle is where the bigger jet\'s nozzle is');
});

test('destroying the effects takes every primitive back out, and nothing throws after',()=>{
  const {fx,collection}=rig({...JET,...PROP});
  assert.equal(collection.list.length,4);
  fx.destroy();assert.equal(collection.list.length,0);assert.equal(fx.isDestroyed(),true);
  fx.destroy();fx.update(1/30,{speed:240},{alive:true,playing:true});
  const {fx:other,collection:mine}=rig(JET);mine.isDestroyed=()=>true;
  assert.doesNotThrow(()=>other.destroy(),'a layer that is already gone');
});

test('attaching waits for the model, ignores an asset with no record and builds nothing it cannot draw',async()=>{
  const C=fakeCesium(),scene={camera:{positionWC:new C.Cartesian3()}};
  globalThis.document??={createElement:()=>({getContext:()=>({createRadialGradient:()=>({addColorStop(){}}),fillRect(){}})})};
  const made=[];
  const fetch=record=>async()=>({ok:true,json:async()=>({propulsion_effects:record})});
  let listener=null;
  const model={ready:false,modelMatrix:identity(),readyEvent:{addEventListener:f=>{listener=f;}}};
  await attachPropulsionEffects(C,scene,model,'/a/one/model.glb',effects=>made.push(effects),fetch(JET),new Collection());
  assert.equal(made.length,0,'the model is not ready');
  model.ready=true;listener();
  assert.equal(made.length,1);assert.equal(made[0].size,2);
  await attachPropulsionEffects(C,scene,{ready:true,modelMatrix:identity()},'/a/two/model.glb',effects=>made.push(effects),async()=>({ok:false}),new Collection());
  await attachPropulsionEffects(C,scene,{ready:true,modelMatrix:identity()},'/a/three/model.glb',effects=>made.push(effects),fetch({flames:[{node:'x'}]}),new Collection());
  assert.equal(made.length,1);
  const gone={ready:true,isDestroyed:()=>true,modelMatrix:identity()};
  await attachPropulsionEffects(C,scene,gone,'/a/four/model.glb',effects=>made.push(effects),fetch(JET),new Collection());
  assert.equal(made.length,1,'a model destroyed while its record loaded');
});

test('FighterSim gives each aircraft its effects once the model is in, updates them every frame and drops them with it',()=>{
  const air=read('digital_twin/visualization/web/mumt_air_layer.js');
  assert.match(air,/import \{attachPropulsionEffects\} from '\.\/propulsion_effects\.js';/);
  assert.match(air,/attachPropulsionEffects\(C,this\.scene\.viewer\.scene,model,spec\.uri,effects=>\{\s*if\(item\.model===model&&!this\.closed\)item\.effects=effects;else effects\.destroy\(\);\},undefined,this\.primitives\);/);
  assert.match(air,/item\.effects\?\.update\(dt,\{speed:t\.speed,pitch:s\.pitch\},\{alive:item\.alive,playing:this\.playing,rate:this\.speed,show:item\.model\?\.show!==false\}\);/);
  assert.match(air,/item\.effects\?\.destroy\(\);item\.effects=null;\s*\n\s*if\(item\.model\)this\.primitives\.remove\(item\.model\);/);
});
