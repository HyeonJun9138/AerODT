// The studio floor's soft shadow is gathered into the floor's own picture (2026-12-17, ground_shadow.js): turning the
// view never starts it again, a pose that keeps changing shows the light's middle and a resting one one gathering, and
// the picture covers the shadow's farthest tip under a low sun.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {GroundShadow,GROUND_BUDGET} from '../../../../user_application/web/library/model_gallery/ground_shadow.js';

const T=await import('../../../../project_support/environment/visual_assets/node_modules/three/build/three.module.js');
const DEG=Math.PI/180;

// A renderer that only counts what it is asked to draw.
function renderer(){
  const calls={renders:[],clears:0};
  return {calls,autoClear:true,target:null,shadowMap:{autoUpdate:true,needsUpdate:false},
    getRenderTarget(){return this.target;},setRenderTarget(target){this.target=target;},
    getClearColor(color){return color.set(0x123456);},getClearAlpha(){return 1;},setClearColor(){},clear(){calls.clears+=1;},
    render(scene,camera){calls.renders.push({camera,target:this.target,shadows:this.shadowMap.autoUpdate});}};
}
function stage({elevation=9,softness=.5,height=3.5,radius=6.6}={}){
  const sun=new T.Vector3(Math.cos(elevation*DEG)*Math.sin(100*DEG),Math.sin(elevation*DEG),Math.cos(elevation*DEG)*Math.cos(100*DEG));
  const lightHome=sun.clone().multiplyScalar(radius*4.5);
  return {model:{},sun,radius,modelSize:new T.Vector3(10,height,9),settings:{softness},lightHome,
    lightAt(index,target){return target.copy(this.lightHome).add(new T.Vector3(index*.001,0,0));}};
}
function ground(budget={size:2048,samples:16,perFrame:4}){
  const scene=new T.Scene(),light=new T.DirectionalLight();scene.add(light,light.target);
  const r=renderer(),g=new GroundShadow(T,r,scene,light,budget);
  g.setReach(6.6*42);return {g,r,scene,light};
}

test('a pose that changes once keeps the last floor until one whole gathering is done',()=>{
  const {g,r}=ground(),s=stage();
  // nothing shown yet: the light's middle at once, then the gathering
  let f=g.frame(s);
  assert.deepEqual(f,{changed:true,busy:true});assert.equal(g.counts.quick,1);assert.ok(g.shown>=0);
  for(let i=0;i<4;i++)f=g.frame(s);
  assert.equal(f.changed,true);assert.equal(f.busy,false);assert.equal(g.counts.gatherings,1);
  // one change (a slider clicked): the finished floor stays on while the next one gathers, four light positions a frame
  const shown=g.shown,map=g.mesh.material.uniforms.map.value;
  g.stale();f=g.frame(s);
  assert.equal(f.changed,false);assert.equal(f.busy,true);assert.equal(g.shown,shown);assert.equal(g.mesh.material.uniforms.map.value,map);
  const before=g.counts.samples;
  for(let i=0;i<3;i++){f=g.frame(s);assert.equal(f.changed,false);}
  f=g.frame(s);
  assert.equal(f.changed,true);assert.equal(g.counts.samples-before,16);assert.notEqual(g.shown,shown);assert.equal(g.counts.quick,1);
  // each light position draws the light's shadow on the ordinary layer, then the floor plane with that shadow as it is
  const pairs=r.calls.renders.slice(-2);
  assert.equal(pairs[0].shadows,true);assert.equal(pairs[0].camera,g.casters);
  assert.equal(pairs[1].shadows,false);assert.equal(pairs[1].camera,g.camera);
  assert.equal(r.shadowMap.autoUpdate,true);assert.equal(r.autoClear,true);assert.equal(r.target,null);
});

test('while the pose keeps changing the floor shows the light\'s middle each frame and gathers once it rests',()=>{
  const {g}=ground(),s=stage();
  for(let i=0;i<5;i++)g.frame(s);
  const done=g.counts.gatherings;
  g.stale();g.frame(s);
  for(let i=0;i<10;i++){g.stale();const f=g.frame(s);assert.deepEqual(f,{changed:true,busy:true});}
  assert.equal(g.counts.gatherings,done);assert.equal(g.counts.quick,11);
  let f;for(let i=0;i<4;i++)f=g.frame(s);
  assert.equal(f.changed,true);assert.equal(g.counts.gatherings,done+1);
});

test('a hidden floor gathers nothing, a new model shows none of the last one\'s shadow, a still finishes it at once',()=>{
  const {g}=ground(),s=stage();
  for(let i=0;i<5;i++)g.frame(s);
  g.mesh.visible=false;g.stale();
  assert.deepEqual(g.frame(s),{changed:false,busy:false});
  g.mesh.visible=true;
  g.reset();assert.equal(g.shown,-1);assert.equal(g.mesh.material.uniforms.map.value,null);
  const before=g.counts.samples;
  g.settle(s);assert.equal(g.counts.samples-before,16);assert.ok(g.shown>=0);assert.ok(g.mesh.material.uniforms.map.value);
  // finished and unchanged: a still does not gather it again
  g.settle(s);assert.equal(g.counts.samples-before,16);
  // a film frame gathers over its own motion
  const poses=[];g.settle(s,{samples:8,pose:(index,count)=>poses.push([index,count])});
  assert.deepEqual(poses.map(p=>p[0]),[0,1,2,3,4,5,6,7]);assert.ok(poses.every(p=>p[1]===8));
});

test('under the sunset light the picture reaches past the shadow\'s farthest tip and no finer than the budget',()=>{
  const {g}=ground({...GROUND_BUDGET.desktop}),s=stage({elevation:9,softness:.5,height:3.5,radius:6.6});
  g.settle(s);
  const m=g.mesh.matrix,across=new T.Vector3().setFromMatrixColumn(m,0),along=new T.Vector3().setFromMatrixColumn(m,1);
  const centre=new T.Vector3().setFromMatrixPosition(m),target=g.targets[g.shown];
  // the shadow runs away from the light; the far edge is past height / tan(lowest edge of the light)
  const away=new T.Vector3(-s.sun.x,0,-s.sun.z).normalize();
  assert.ok(along.clone().normalize().dot(away)>.999);
  const far=centre.dot(away)+along.length()/2,low=9*DEG-Math.atan(.11*.5);
  assert.ok(far>=3.5/Math.tan(low),`${far} < ${3.5/Math.tan(low)}`);
  // behind the model and to both sides there is room for the model itself
  assert.ok(centre.dot(away)-along.length()/2<=-s.radius);assert.ok(across.length()/2>=s.radius);
  // the floor's face is up and the picture keeps the budget's longest side
  assert.ok(new T.Vector3().crossVectors(across,along).y>0);
  assert.ok(Math.max(target.width,target.height)<=GROUND_BUDGET.desktop.size+32);
  // the bake camera sees exactly that rectangle from above
  assert.ok(Math.abs(g.camera.top-along.length()/2)<1e-9&&Math.abs(g.camera.right-across.length()/2)<1e-9);
  assert.equal(g.camera.layers.mask,1<<7);assert.equal(g.plane.layers.mask,1<<7);
});

test('the stage gathers the floor again for anything but the eye moving',async()=>{
  const hook=registerHooks({resolve(id,ctx,next){
    return next(id.startsWith('/visualization/')?new URL('../../../../digital_twin/visualization/web/'+id.slice(15),import.meta.url).href:id,ctx);
  }});
  const {ModelStage}=await import('../../../../user_application/web/library/model_gallery/model_stage.js').finally(()=>hook.deregister());
  let stale=0;
  const stage=Object.create(ModelStage.prototype);stage.ground={stale(){stale+=1;}};
  stage.dirty=true;assert.equal(stage.dirty,true);assert.equal(stale,1);
  stage.dirty=false;stage.viewMoved();assert.equal(stage.dirty,true);assert.equal(stale,1);
});
