import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CARRIER_FADE_MS,SkidCarrier,carrierOnDuty} from '../../../visualization/web/skid_carrier.js';

const settle=()=>new Promise(resolve=>setImmediate(resolve));
function event() {
  const heard=new Set();
  return {heard,addEventListener(fn){heard.add(fn);return ()=>heard.delete(fn);},raise(){for(const fn of [...heard])fn();}};
}
// The matrices are of no interest here: who has a model, since when, and how much of it is seen.
function map() {
  class Point {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}static fromElements(x,y,z,out){return Object.assign(out??new Point(),{x,y,z});}}
  class Matrix {static clone(from,to){return to??new Matrix();}static multiplyByPoint(m,p){return p;}static multiplyByTranslation(m,v,out){return out;}
    static multiplyByScale(m,s,out){return out;}static multiplyByMatrix3(m,r,out){return out;}}
  class Part {constructor(options){Object.assign(this,options);}}
  const models=[],C={Cartesian3:Point,Matrix4:Matrix,Cartesian2:class {},HeadingPitchRoll:class {},Ellipsoid:{WGS84:{}},
    Matrix3:class {static fromRotationZ(a,out){return out;}},Transforms:{eastNorthUpToFixedFrame(){},headingPitchRollToFixedFrame(){}},
    Math:{toRadians:d=>d*Math.PI/180},DistanceDisplayCondition:class {},NearFarScalar:class {},ShadowMode:{DISABLED:0},Axis:{X:0,Y:1},
    Color:{},PointPrimitiveCollection:class {add(p){return p;}},UniformType:{FLOAT:'float'},
    CustomShader:class extends Part {setUniform(name,value){this.uniforms[name].value=value;}destroy(){this.destroyed=true;}},
    Model:{fromGltfAsync:async options=>{const model=new Part({...options,ready:false,readyEvent:event(),
      getNode:()=>({originalMatrix:new Matrix()}),destroy(){this.destroyed=true;}});models.push(model);return model;}}};
  const drawn=new Set(),scene={camera:{positionWC:new Point()},frameState:{frameNumber:0},preRender:event(),requestRender(){},
    primitives:{add(p){drawn.add(p);return p;},remove(p){drawn.delete(p);p.destroy?.();}}};
  const frame=async(...units)=>{scene.frameState.frameNumber++;for(const [unit,at,pose,kind='parked'] of units)unit.update(pose,new Point(at),null,1,null,kind);
    scene.preRender.raise();await settle();};
  const finish=model=>{model.ready=true;model.readyEvent.raise();};
  return {C,scene,models,drawn,frame,finish};
}
const stands={phase:'parked',north_m:0,east_m:0,grip:0,lift_m:0,heading_deg:0,travel_m:0};
const parked=id=>({...stands,equipment:id});
const drives=id=>({...stands,phase:'approach',equipment:id});

test('the carriers of a deck are prepared one at a time, the nearest first',async()=>{
  const {C,scene,models,drawn,frame,finish}=map();
  const far=new SkidCarrier(C,scene),near=new SkidCarrier(C,scene),middle=new SkidCarrier(C,scene);
  const all=[[far,90,parked('F')],[near,10,parked('N')],[middle,50,parked('M')]];
  assert.equal(models.length,0);
  await frame(...all);await frame(...all);
  assert.equal(models.length,1);assert.equal(near.model,models[0]);
  await frame(...all);await frame(...all);
  assert.equal(models.length,1,'45 draw commands are built in the frame it becomes ready: the next waits for that');
  finish(models[0]);await frame(...all);await frame(...all);
  assert.equal(models.length,2);assert.equal(middle.model,models[1]);
  middle.destroy();await frame(all[0],all[1]);await frame(all[0],all[1]);
  assert.equal(far.model,models[2],'one taken away while it is prepared does not hold up the line');
  finish(models[2]);far.destroy();near.destroy();
  assert.deepEqual([...drawn].filter(p=>p.modelMatrix),[]);assert.ok(models.every(m=>m.destroyed&&m.customShader.destroyed));
});

test('a carrier that cannot be loaded is not asked for in every frame, and the others get their turn',async t=>{
  t.mock.method(console,'warn',()=>{});
  const {C,scene,models,frame}=map(),make=C.Model.fromGltfAsync;let failures=0;
  C.Model.fromGltfAsync=async options=>{if(!failures++)throw new Error('no line');return make(options);};
  const near=new SkidCarrier(C,scene),far=new SkidCarrier(C,scene),all=[[near,10,parked('N')],[far,90,parked('F')]];
  for(let i=0;i<6;i++)await frame(...all);
  assert.equal(failures,2);assert.equal(near.model,undefined);assert.equal(far.model,models[0]);
});

test('a new carrier comes in within a quarter of a second, without a second set of draw commands',async t=>{
  let now=1000;t.mock.method(performance,'now',()=>now);
  const {C,scene,models,frame,finish}=map(),unit=new SkidCarrier(C,scene),one=[unit,10,parked('N')];
  await frame(one);await frame(one);
  assert.equal(models[0].incrementallyLoadTextures,false);
  assert.equal(models[0].color,undefined);
  const seen=()=>models[0].customShader.uniforms.u_shown.value;
  assert.equal(seen(),0);
  finish(models[0]);await frame(one);assert.equal(seen(),0);
  now+=CARRIER_FADE_MS/2;await frame(one);assert.equal(seen(),.5);
  assert.equal(unit.lights.show,false,'its lamps do not hang in the air');
  now+=CARRIER_FADE_MS;await frame(one);assert.equal(seen(),1);
  assert.equal(unit.lights.show,true,'on without being asked to draw once more');
  assert.equal(scene.preRender.heard.size,0,'nothing is left running');
  // Sixteen steps, each pixel once: the raster covers evenly and ends with the whole carrier.
  const source=readFileSync(new URL('../../../visualization/web/skid_carrier.js',import.meta.url),'utf8');
  const order=source.match(/mat4 order=mat4\(([^)]+)\)/)[1].split(',').map(Number);
  assert.deepEqual([...order].sort((a,b)=>a-b),Array.from({length:16},(_,i)=>i));
});

test('the unit that sets off and comes home keeps its model: it is never missing and never drawn twice',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {C,scene,models,drawn,frame,finish}=map(),home=new SkidCarrier(C,scene);
  await frame([home,10,parked('K1')]);await frame([home,10,parked('K1')]);
  finish(models[0]);await frame([home,10,parked('K1')]);
  const moving=new SkidCarrier(C,scene);
  assert.equal(carrierOnDuty(scene,'K1'),false);
  await frame([moving,12,drives('K1'),'kp2a_skid']);
  assert.equal(moving.model,models[0]);assert.equal(home.model,null);assert.equal(models[0].show,true);
  assert.equal(carrierOnDuty(scene,'K1'),true,'the layer of the parked units leaves it alone');
  home.destroy();assert.ok(!models[0].destroyed);
  moving.leave();
  assert.ok(models[0].show&&!models[0].destroyed,'it stands until the other layer is asked again');
  assert.equal(carrierOnDuty(scene,'K1'),false);
  const back=new SkidCarrier(C,scene);await frame([back,14,parked('K1')]);
  assert.equal(back.model,models[0]);
  t.mock.timers.tick(5000);assert.ok(!models[0].destroyed);
  assert.equal(models.length,1);
  back.destroy();assert.ok(models[0].destroyed);
  assert.deepEqual([...drawn].filter(p=>p===models[0]),[]);
});

test('a unit that sets off while it is still coming in goes on from where it is',async t=>{
  let now=1000;t.mock.method(performance,'now',()=>now);
  const {C,scene,models,frame,finish}=map(),home=new SkidCarrier(C,scene),moving=new SkidCarrier(C,scene);
  await frame([home,10,parked('K1')]);await frame([home,10,parked('K1')]);
  finish(models[0]);await frame([home,10,parked('K1')]);
  now+=CARRIER_FADE_MS/2;await frame([home,10,parked('K1')]);
  await frame([moving,10,drives('K1'),'kp2a_skid']);home.destroy();
  const seen=()=>models[0].customShader.uniforms.u_shown.value;
  assert.equal(seen(),.5);assert.equal(scene.preRender.heard.size,1);assert.equal(moving.lights.show,false);
  now+=CARRIER_FADE_MS/2;scene.preRender.raise();
  assert.equal(seen(),1);assert.equal(moving.lights.show,true);assert.equal(scene.preRender.heard.size,0);
});

test('a unit that leaves and is not taken over is gone in a moment, and one not yet drawn at once',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {C,scene,models,frame,finish}=map(),one=new SkidCarrier(C,scene),two=new SkidCarrier(C,scene);
  await frame([one,10,drives('K1'),'kp2a_skid']);await frame([one,10,drives('K1'),'kp2a_skid']);
  finish(models[0]);
  one.leave();assert.ok(!models[0].destroyed);
  t.mock.timers.tick(500);assert.ok(models[0].destroyed);
  await frame([two,10,drives('K2'),'kp2a_skid']);await frame([two,10,drives('K2'),'kp2a_skid']);
  two.leave();assert.ok(models[1].destroyed);
});

test('a parked unit goes on being drawn while its moving twin has no model yet',async()=>{
  const {C,scene,models,frame,finish}=map(),home=new SkidCarrier(C,scene),moving=new SkidCarrier(C,scene);
  await frame([home,10,parked('K1')]);await frame([home,10,parked('K1')]);      // on its way
  await frame([moving,10,drives('K1'),'kp2a_skid'],[home,10,parked('K1')]);
  await frame([moving,10,drives('K1'),'kp2a_skid'],[home,10,parked('K1')]);
  assert.equal(models.length,1,'one download for the one unit');
  assert.equal(carrierOnDuty(scene,'K1'),false);assert.equal(home.model,models[0]);
  finish(models[0]);await frame([moving,10,drives('K1'),'kp2a_skid']);
  assert.equal(moving.model,models[0]);assert.equal(carrierOnDuty(scene,'K1'),true);
});
