import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {GearPose,gearInput,GROUND_PHASES} from '../../../../digital_twin/visualization/web/gear_pose.js';

// The few Cesium types gear_pose.js uses, column-major like Cesium.
class V3{constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}}
const C={
  Cartesian3:Object.assign(V3,{
    fromArray:a=>new V3(a[0],a[1],a[2]),
    normalize:(v,r)=>{const n=Math.hypot(v.x,v.y,v.z);r.x=v.x/n;r.y=v.y/n;r.z=v.z/n;return r;},
    add:(a,b,r)=>{r.x=a.x+b.x;r.y=a.y+b.y;r.z=a.z+b.z;return r;},
    multiplyByScalar:(a,s,r)=>{r.x=a.x*s;r.y=a.y*s;r.z=a.z*s;return r;}}),
  Quaternion:Object.assign(class{constructor(){this.axis=null;this.angle=0;}},{
    fromAxisAngle:(axis,angle,r)=>{r.axis={...axis};r.angle=angle;return r;}}),
  Matrix3:Object.assign(class extends Array{constructor(){super(9).fill(0);}},{
    fromQuaternion:(q,r)=>{const {x,y,z}=q.axis,c=Math.cos(q.angle),s=Math.sin(q.angle),t=1-c;
      const m=[t*x*x+c,t*x*y+s*z,t*x*z-s*y, t*x*y-s*z,t*y*y+c,t*y*z+s*x, t*x*z+s*y,t*y*z-s*x,t*z*z+c];
      m.forEach((v,i)=>r[i]=v);return r;},
    multiply:(a,b,r)=>{const o=[];for(let c=0;c<3;c++)for(let row=0;row<3;row++){let s=0;for(let k=0;k<3;k++)s+=a[k*3+row]*b[c*3+k];o[c*3+row]=s;}o.forEach((v,i)=>r[i]=v);return r;},
    multiplyByScalar:(a,s,r)=>{for(let i=0;i<9;i++)r[i]=a[i]*s;return r;}}),
  Matrix4:Object.assign(class extends Array{constructor(){super(16).fill(0);}},{
    clone:(m,r)=>{for(let i=0;i<16;i++)r[i]=m[i];return r;},
    getTranslation:(m,r)=>{r.x=m[12];r.y=m[13];r.z=m[14];return r;},
    getMatrix3:(m,r)=>{for(let c=0;c<3;c++)for(let row=0;row<3;row++)r[c*3+row]=m[c*4+row];return r;},
    fromRotationTranslation:(m3,t,r)=>{for(let c=0;c<3;c++){for(let row=0;row<3;row++)r[c*4+row]=m3[c*3+row];r[c*4+3]=0;}
      r[12]=t.x;r[13]=t.y;r[14]=t.z;r[15]=1;return r;}}),
};
const translation=(x,y,z,scale=1)=>{const m=new C.Matrix4();m[0]=m[5]=m[10]=scale;m[15]=1;m[12]=x;m[13]=y;m[14]=z;return m;};
const meta=JSON.parse(readFileSync(new URL('../../../../digital_twin/model_library/visual_assets/aircraft/civilian/kp2a/asset.json',import.meta.url)));
const spec=meta.flight_visual.landing_gear;
function fakeModel(){
  const nodes=new Map();
  const names=[...spec.legs.flatMap(l=>[l.piston,l.links?.upper,l.links?.lower,l.steer?.node,...l.wheels.map(w=>w.node)]),spec.light.on].filter(Boolean);
  for(const [i,name] of names.entries()){const rest=name===spec.light.on?translation(i,0,0,spec.light.collapsed_scale):translation(i,0,0);
    nodes.set(name,{originalMatrix:rest,matrix:rest});}
  return {getNode:name=>nodes.get(name),nodes};
}
const run=(gear,seconds,input)=>{let drop=0,first=true;for(let t=0;t<seconds;t+=1/60){drop=gear.update(1/60,{...input,touchdown:first&&input.touchdown});first=false;}return drop;};

test('the published KP-2A records an articulated gear the pose can drive', () => {
  assert.equal(spec.kind,'wheels');
  assert.deepEqual(spec.legs.map(l=>l.name).sort(),['main_L','main_R','nose']);
  for(const leg of spec.legs){
    assert.ok(leg.static>0 && leg.static<leg.max,leg.name);
    assert.ok(leg.links.table.length>=5 && leg.links.table.at(-1)[0]===leg.max);
  }
  const gear=new GearPose(C,spec,1.3602);assert.equal(gear.attach(fakeModel()),3);assert.deepEqual(gear.missing,[]);
});

test('on the ground the struts settle at their static stroke and the body is lowered by it', () => {
  const gear=new GearPose(C,spec,1.3602);gear.attach(fakeModel());
  const drop=run(gear,3,{wow:true,speed_mps:0});
  for(const leg of gear.legs)assert.ok(Math.abs(leg.c-leg.spec.static)<1e-4,leg.spec.name);
  assert.ok(drop>.015 && drop<.021,`drop ${drop}`);
  assert.ok(run(gear,3,{wow:false})<1e-6);                // airborne: hanging extended, body not lowered
});

test('a touchdown compresses past static, rebounds and settles; the stroke limit holds', () => {
  const gear=new GearPose(C,spec,1.3602);gear.attach(fakeModel());run(gear,1,{wow:false});
  let peak=0,low=Infinity;const main=gear.legs.find(l=>l.spec.name==='main_R');
  gear.update(1/60,{wow:true,touchdown:true,sink_mps:1.2});
  for(let t=0;t<1.2;t+=1/60){gear.update(1/60,{wow:true});peak=Math.max(peak,main.c);if(peak>main.spec.static*1.5)low=Math.min(low,main.c);}
  assert.ok(peak>main.spec.static*1.5 && peak<=main.spec.max+1e-9,`peak ${peak}`);
  assert.ok(low<main.spec.static,`rebound ${low}`);
  run(gear,3,{wow:true});assert.ok(Math.abs(main.c-main.spec.static)<1e-4);
});

test('wheels roll with the ground speed, the nose wheel steers into the turn, the light follows the input', () => {
  const model=fakeModel(),gear=new GearPose(C,spec,1.3602);gear.attach(model);
  run(gear,2,{wow:true,speed_mps:3,yaw_rate_rad_s:.3,light:true});
  const nose=gear.legs.find(l=>l.spec.steer);
  assert.ok(nose.steerAngle<-.1,'a right turn (heading increasing) turns the nose wheels to starboard: negative about the strut axis');
  for(const leg of gear.legs)for(const w of leg.wheels)assert.ok(Math.abs(w.rate-3/(w.radius*1.3602))<1e-9);
  assert.equal(model.getNode(spec.light.on).matrix[0],1);              // drawn at full size: on
  run(gear,1,{wow:false,light:false});
  assert.ok(Math.abs(model.getNode(spec.light.on).matrix[0]-spec.light.collapsed_scale)<1e-12);
  assert.ok(Math.abs(nose.steerAngle)<1e-9,'centred in the air');
});

test('weight on wheels comes from the phase on the ground, the height on take-off, and a stopped descent on landing', () => {
  const state={},at=(h,phase,dt=1/30)=>gearInput(state,{dt,phase,height_m:h,x:0,y:0,z:h,heading_rad:0});
  assert.ok(GROUND_PHASES.has('gate_out'));
  assert.equal(at(30,'gate_out').wow,true);
  assert.equal(at(30.03,'takeoff').wow,true);                    // still on the wheels: struts extending
  assert.equal(at(30.2,'takeoff').wow,false);
  for(let i=0,h=40;i<60;i++,h-=.02)at(h,'landing');              // descending at 0.6 m/s
  let first=null;for(let i=0;i<60;i++){const r=at(38.8,'landing');if(r.wow&&first===null)first=r;}
  assert.ok(first?.touchdown && first.sink_mps>.25,'touchdown with its sink rate once the descent stops');
});

test('a flight model\'s gear loads set each strut: unloaded as the rotors lift, more at a landing, within the stroke', () => {
  const gear=new GearPose(C,spec,1.3602);gear.attach(fakeModel());
  const leg=name=>gear.legs.find(l=>l.spec.name===name);
  run(gear,3,{wow:true,loads:{nose:1,main_R:1,main_L:1}});
  for(const l of gear.legs)assert.ok(Math.abs(l.c-l.spec.static)<1e-4,l.spec.name);
  const parked=run(gear,.01,{wow:true,loads:{nose:1,main_R:1,main_L:1}});
  // Spooling up: the struts run out while the wheels are still down, and the body rises with them.
  const light=run(gear,3,{wow:true,loads:{nose:.1,main_R:.1,main_L:.1}});
  for(const l of gear.legs)assert.ok(Math.abs(l.c-.1*l.spec.static)<1e-4,l.spec.name);
  assert.ok(light<parked*.15,`${light} of ${parked}`);
  // One side carrying more than the other, and a load past the stroke held at its end.
  run(gear,3,{wow:true,loads:{nose:.5,main_R:1.6,main_L:9}});
  assert.ok(Math.abs(leg('main_R').c-1.6*leg('main_R').spec.static)<1e-4);
  assert.equal(leg('main_L').c,leg('main_L').spec.max);
  assert.ok(Math.abs(leg('nose').c-.5*leg('nose').spec.static)<1e-4);
  // A leg without a load given carries its static share; off the ground none.
  run(gear,3,{wow:true,loads:{main_R:1}});
  assert.ok(Math.abs(leg('nose').c-leg('nose').spec.static)<1e-4);
  assert.ok(run(gear,3,{wow:false,loads:{nose:1,main_R:1,main_L:1}})<1e-6);
});

import {FlightLayer} from '../../../../digital_twin/visualization/web/flight_layer.js';

test('low-speed apron turns keep the light and steer while slow enough for passengers',()=>{
  const m=fakeModel(),s={},g=new GearPose(C,spec,1.8);g.attach(m);
  for(let i=0;i<32;i++){
    const input=gearInput(s,{dt:.04,phase:'gate_out',height_m:12,x:i*.014,y:0,z:12,heading_rad:i*.008});
    g.update(.04,input);
  }
  const nose=g.state.legs.find(l=>l.name==='nose');
  assert.ok(nose.steer_deg< -30,nose.steer_deg);
  assert.ok(g.state.light);
  const inPlace=gearInput(s,{dt:.04,phase:'gate_out',height_m:12,x:0,y:0,z:12,heading_rad:0,speed_mps:0});
  assert.equal(inPlace.speed_mps,0,'a measured stop supersedes residual display motion');
  assert.equal(inPlace.light,false);
});
test('recorded takeoff, taxi, turn, pause and seek apply the gear once to the same rig',()=>{
  const model={...fakeModel(),scale:1.36019685,ready:false};
  const layer=Object.assign(Object.create(FlightLayer.prototype),{C,model,clock:()=>0,gearSpec:spec});
  const pose=(time_s,stage,speed_mps=0,yaw_rate_deg_s=0,x=0,z=0)=>{
    layer.sample={stage,time_s,kind:stage.startsWith('gate')?'ground':'air',airborne:!stage.startsWith('gate'),
      heading_deg:17,position:{altitude_m:z},speed_mps,yaw_rate_deg_s};
    layer.updateGear({x,y:0,z});return layer.gear;
  };
  assert.ok(!pose(0,'gate_out'),'no node lookup while the glTF is loading');
  model.ready=true;
  const g=pose(0,'gate_out',.35,7);
  assert.ok(g.state.light&&g.state.wow);
  const nose=g.legs.find(l=>l.spec.steer),wheel=nose.wheels[0],scale=model.scale;
  assert.ok(layer.gearDropM>.021&&layer.gearDropM<.031,layer.gearDropM);       // 2.4 cm at the true size (2026-12-14)
  assert.ok(nose.steerAngle<-.5,'a paused turn still shows the nose angle');
  pose(.1,'gate_out',.35,7,.035);const angle=wheel.angle;
  assert.ok(Math.abs(angle+.035/(wheel.radius*scale))<1e-5);
  for(let i=0;i<9;i++)pose(.1,'gate_out',.35,7,.035);
  assert.equal(wheel.angle,angle);
  pose(26,'takeoff',2,0,0,9);
  assert.ok(!g.state.wow&&g.state.light);
  assert.equal(layer.gearDropM,0);
  assert.equal(nose.steerAngle,0);
  assert.equal(wheel.rate,0);
  pose(116,'cruise',44,0,300,170);assert.equal(g.state.light,false);
  pose(1,'gate_out',0,0,0,0);
  assert.ok(g.state.wow&&!g.state.light);
  assert.equal(wheel.angle,0);
  assert.equal(nose.c,nose.spec.static);
  assert.equal(model.getNode(spec.light.on).matrix[0],spec.light.collapsed_scale);
});

test('overhead switch positions, defaults and independent selected rig survive a stopped replay',()=>{
  const m=fakeModel(),n=fakeModel(),g=new GearPose(C,spec,1.8),h=new GearPose(C,spec,1.8);
  g.attach(m);h.attach(n);
  g.update(.02,{wow:true,light:true});
  h.update(.02,{wow:true,light:true});
  const bank=g.lamps;
  assert.deepEqual(bank.status(),{nav:true,strobe:true,ldg:false,taxi:true,auto:true,defog:true});
  assert.equal(bank.toggle('taxi'),true);
  assert.equal(bank.status().auto,false);
  assert.equal(bank.status().taxi,false);
  assert.equal(m.getNode(spec.light.on).matrix[0],spec.light.collapsed_scale);
  assert.equal(n.getNode(spec.light.on).matrix[0],1);
  for(const id of ['nav','strobe','ldg','defog'])assert.equal(bank.toggle(id),true);
  g.update(.1,{wow:false,light:false});
  assert.equal(m.getNode(spec.light.on).matrix[0],1);
  assert.deepEqual(bank.status(),{nav:false,strobe:false,ldg:true,taxi:false,auto:false,defog:false});
  assert.equal(bank.toggle('nonexistent'),false);
  bank.toggle('auto');
  assert.deepEqual(bank.status(),{nav:true,strobe:true,ldg:false,taxi:false,auto:true,defog:false});
  assert.equal(m.getNode(spec.light.on).matrix[0],spec.light.collapsed_scale);
  g.update(.1,{wow:false,light:true});
  assert.equal(bank.status().ldg,true);
  assert.equal(m.getNode(spec.light.on).matrix[0],1);
});
