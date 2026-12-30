import test from 'node:test';
import assert from 'node:assert/strict';
import {FlightAirflow, airTravel, flightMist, airPatches} from '../../../visualization/web/flight_airflow.js';
import {lookParameters} from '../../../visualization/web/scene_look.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';

const place = {longitude:0, latitude:0, height:120};
const air = weather => lookParameters({weather, quality:'high'});
const flying = {north_mps:15, east_mps:0, climb_mps:0, grounded:false};

test('air travel projects the same movement from field, replay and fleet, including a crosswind', () => {
  // At (0,0), ECEF axes are up, east and north.
  for (const state of [flying, {speed_mps:15,heading_deg:0}, {velocity_ned_mps:[15,0,0]},
                        {velocity_ecef_mps:[0,0,15]}]) {
    const v = {};
    const speed = airTravel(state, place, [4,0], v);
    assert.equal(speed,15);
    assert.ok(Math.abs(v.y + 4/Math.hypot(15,4)) < 1e-10);
    assert.ok(Math.abs(v.z - 15/Math.hypot(15,4)) < 1e-10);
  }
  assert.equal(airTravel(flying, place, {from_deg:180,speed_mps:5}, {}),10);
  assert.equal(airTravel(flying, place, {ned_mps:[5,0,0]}, {}),10);
  for (const state of [{}, {north_mps:0,east_mps:0,climb_mps:30}, {velocity_ecef_mps:[1,Infinity,0]}])
    assert.equal(airTravel(state, place, [10,18], {}),0);
});

test('rain follows the model nose, bank and relative air even at a standstill, never a turn of the eye',()=>{
  const {flow,counts}=rig(),p=air('rain'),pane={x:0,y:-1,z:0,w:1};
  // At the equator pointing north, the columns are forward (Z), port (-Y), up (X).
  const matrix=[0,0,1,0,0,-1,0,0,1,0,0,0,6378137,0,0,1];
  const model={show:true,modelMatrix:matrix,customShader:{uniforms:{u_kp2Flow:{value:pane}}}};
  const show=(state,wind,lean=false)=>flow.present(state,p,1000,{rig:{model},source:'one',seconds:1,range:0,wind,cockpit:true,lean});
  const parked={grounded:true,velocity_ned_mps:[0,0,0]};
  show(parked,[7,0]);
  assert.ok(pane.x>.35&&pane.y<-.75&&pane.z===0);
  const side=pane.x;
  flow.scene.camera.directionWC={x:0,y:1,z:0};show(parked,{from_deg:270,speed_mps:7});
  assert.ok(Math.abs(pane.x-side)<1e-9);
  show(parked,{ned_mps:[0,-7,0]});assert.ok(Math.abs(pane.x+side)<1e-9);
  for(const state of [{velocity_ned_mps:[60,0,0]},{velocity_ecef_mps:[0,0,60]},
                      {north_mps:60,east_mps:0},{speed_mps:60,heading_deg:0}]){
    show(state,[0,0]);
    assert.ok(pane.y>.5&&pane.z>.8&&Math.abs(pane.x)<1e-8,'headwind carries the rain up the forward pane');
  }
  const fast=pane.y;
  show({velocity_ned_mps:[60,0,-8]},[0,0],true);assert.ok(pane.y<fast&&pane.w===0,'a climb opposes the upward run');
  show({velocity_ned_mps:[NaN,Infinity,0]},[0,0]);assert.ok(Object.values(pane).every(Number.isFinite));
  matrix.splice(4,3,.6,-.8,0);matrix.splice(8,3,.8,.6,0);
  show(parked,[0,0]);assert.ok(pane.x>.35&&pane.y<0,'gravity pulls toward the low side');
  flow.rest();assert.deepEqual(pane,{x:0,y:-1,z:0,w:1});
  assert.equal(counts().uploads,0,'no second weather mesh for the glass');
});

test('short recoveries between busy pictures cannot flash the wet detail back on',()=>{
  const {flow}=rig(),pane={};
  const model={show:true,modelMatrix:[0,0,1,0,0,-1,0,0,1,0,0,0,0,0,0,1],customShader:{uniforms:{u_kp2Flow:{value:pane}}}};
  const wet=air('rain'),steps=[];
  const update=(now,underPressure=false)=>{
    flow.present({grounded:true},wet,now,{rig:{model},source:'one',seconds:1,wind:[5,0],underPressure,cockpit:true});
    steps.push(pane.w);
  };
  update(0);assert.equal(pane.w,1);
  for(let i=1;i<=20;i++)update(i*40,i%2===1);
  assert.ok(steps[1]>0&&steps[1]<1);
  assert.ok(steps.every((value,i)=>i===0||value<=steps[i-1]));
  assert.equal(pane.w,0);
  for(let i=21;i<=30;i++)update(i*40);
  assert.equal(pane.w,0);
  for(let i=31;i<=56;i++)update(i*40);
  assert.ok(steps[39]>0&&steps[39]<1);
  assert.equal(pane.w,1);
  assert.deepEqual([pane.x,pane.y,pane.z],[5/11,-1,0]);
  flow.rest();update(3000,true);assert.equal(pane.w,0);
});

test('mist uses visibility and falls away above the haze and the cloud deck', () => {
  const fog = air('fog'), haze = air('haze'), clear = air('clear');
  assert.equal(flightMist(clear,120),0);
  assert.ok(flightMist(fog,120)>flightMist(haze,120) && flightMist(haze,120)>0);
  assert.ok(flightMist(fog,5000)<.05);
  const cloud = air('cloudy');
  assert.ok(flightMist(cloud,cloud.cloud.base+100)>.75);
});

test('only thick air is torn into patches: fog, rain and a cloud deck, never clear air or plain haze', () => {
  const patches = (weather,height) => airPatches(flightMist(air(weather),height),0);
  for (const weather of ['clear','fair','haze','cloudy']) assert.equal(patches(weather,120),0,weather);
  // Rain leaves the view some kilometres (12/30): its patches are a little thinner than those of fog and snow.
  for (const [weather,least] of [['fog',.8],['snow',.8],['rain',.7]]) assert.ok(patches(weather,120)>least,weather);
  assert.ok(patches('cloudy',air('cloudy').cloud.base+200)>.6);
  assert.ok(airPatches(1,1)<airPatches(1,0),'the drops themselves are what is seen in rain');
});

function rig(handheld=false) {
  let destroyed=0, uploads=0, attached=0;
  class Cartesian3 {
    static multiplyByScalar(v,s,out) { out.z=v.z*s; }
    static add(a,b,out) { out.z=a.z+b.z; }
  }
  const values = {view:{x:0,y:0},weather:{x:0,y:0},east:{x:0,y:1,z:0},north:{x:0,y:0,z:1},hazeHorizon:{}};
  const scene = {aerodtAtmosphere:{values},
    camera:{positionCartographic:place, positionWC:{z:20}, directionWC:{x:0,y:0,z:1}},
    primitives:{
      add(p) { attached++; assert.equal(p.isDestroyed(),false);return p; },
      remove(p) { p.destroy(); assert.equal(p.isDestroyed(),true); }
    }};
  const C = {
    SceneMode:{SCENE3D:3}, Cartesian3, BoundingSphere:class { constructor(center){this.center=center;} },
    DrawCommand:class { constructor(options) { Object.assign(this,options); } },
    Pass:{TRANSLUCENT:8}, PrimitiveType:{TRIANGLES:4}, BlendingState:{ALPHA_BLEND:{}},
    RenderState:{fromCache:state=>state}, BufferUsage:{STATIC_DRAW:1}, ComponentDatatype:{FLOAT:1},
    VertexArray:class {destroy(){destroyed++;}}, ShaderSource:class {},
    ShaderProgram:{fromCache:()=>({destroy:()=>destroyed++})},
    Buffer:{createVertexBuffer:({typedArray})=>{uploads++; assert.equal(typedArray.byteLength,1728);}}
  };
  const flow = new FlightAirflow(C,scene,handheld);
  const draw = (render=true,mode=3) => {
    const frame = {passes:{render},mode,commandList:[],camera:scene.camera};
    flow.primitive?.update(frame);
    return frame.commandList;
  };
  const step = (seconds,state=flying,opts={},p=air('fog')) =>
    flow.present(state,p,1000*seconds,{wind:[0,0],seconds,source:'flight',...opts});
  return {flow,draw,step,values,counts:()=>({destroyed,uploads,attached})};
}

test('resting, taxi, pause, remote map and reduced motion spend no draw commands', () => {
  const {flow,step,draw,counts} = rig();
  for (const state of [{grounded:true},{airborne:false},{kind:'ground'},{kind:'vertical'},{paused:true},
                       {stale:true},{north_mps:1},{north_mps:0,climb_mps:12}]) {
    for (const t of [0,.05,.1]) {step(t,{...flying,...state}); assert.deepEqual(draw(),[]);}
  }
  for (const t of [0,.05,.1]) step(t,flying,{range:185});
  flow.motion={matches:true};
  for (const t of [0,.05,.1]) step(t);
  flow.motion={matches:false};
  for (const weather of ['clear','fair','haze']) for (const t of [0,.05,.1]) step(t,flying,{},air(weather));
  assert.deepEqual(counts(),{destroyed:0,uploads:0,attached:0});
  step(.2,{...flying,paused:true});step(.2);step(.25);
  assert.equal(draw().length,1);
  step(.3,{...flying,paused:true});
  assert.equal(draw().length,0);
  assert.equal(flow.travel.w,0);
});

test('one static buffer across device budgets, no duplicate draw for picking or the shared sensor', () => {
  for (const phone of [true,false]) {
    const {flow,step,draw,counts}=rig(phone);
    step(0);step(.05);
    assert.deepEqual(draw(false),[]);
    const [cmd]=draw();
    assert.equal(cmd.count,6*(phone?10:24));
    assert.ok(cmd.renderState.depthTest.enabled && !cmd.renderState.depthMask);
    assert.equal(cmd.boundingVolume.center.z,24);
    assert.deepEqual(draw(),[]);
    step(.1,flying,{lean:true});
    assert.equal(draw()[0].count,8*6);
    step(.15,flying,{},lookParameters({weather:'fog',quality:'low'}));
    assert.equal(draw()[0].count,8*6);
    step(.2);
    assert.equal(draw()[0],cmd);
    step(.25);
    assert.deepEqual(draw(true,2),[]);
    flow.destroy();flow.destroy();
    assert.deepEqual(counts(),{destroyed:2,uploads:1,attached:1});
  }
});

test('mist shows more with travel, less in rain and inside the cabin, and never races through a seek', () => {
  function observe(speed, weather='fog', cockpit=false) {
    const {flow,step}=rig();
    for(let i=0;i<20;i++)step(i*.04,{...flying,north_mps:speed},{cockpit},air(weather));
    return flow;
  }
  const slow=observe(8), cruise=observe(35);
  assert.ok(cruise.travel.w > slow.travel.w && cruise.scatter.x > slow.scatter.x);
  assert.ok(observe(35,'rain').scatter.y < cruise.scatter.y);
  assert.ok(observe(35,'snow').scatter.y < cruise.scatter.y);
  assert.equal(observe(35,'clear').scatter.y,0);
  assert.ok(observe(35,'fog',true).scatter.x < cruise.scatter.x);
  const {flow,step,draw}=rig();
  step(1);step(1.05);
  const phase=flow.travel.w;
  step(1.1,flying,{seconds:1.05});assert.equal(flow.travel.w,phase);
  step(1.25,flying,{seconds:1.05});assert.equal(draw().length,0);
  for(const options of [{seconds:63},{seconds:.15},{source:'second'}]){
    step(1.3,flying,options);
    assert.equal(flow.travel.w,0);assert.equal(draw().length,0);
  }
});

test('the patches hang in the world: the box follows the eye, what stands in it does not', () => {
  const {flow,step,values}=rig();
  // Where a patch stands from the eye, as the vertex shader puts it.
  const span=112, stands=seed=>{
    const at=seed*span-flow.field.x-flow.ahead.x+span/2;
    return at-span*Math.floor(at/span)-span/2+flow.ahead.x;
  };
  step(0);step(.05);
  const before=[.1,.35,.6].map(stands);
  values.view.x=3;step(.1);
  assert.ok(before.every((x,i)=>Math.abs(x-3-stands([.1,.35,.6][i]))<1e-9),'passed by exactly as far as the eye went');
  // Turning the eye moves the box, not the patches both boxes hold.
  const looked=[.1,.35,.6].map(stands);
  flow.scene.camera.directionWC={x:0,y:.6,z:.8};step(.15);
  assert.ok(flow.ahead.x>20&&Math.abs(Math.hypot(flow.ahead.x,flow.ahead.y)-38)<1e-9,'a level view of the way ahead');
  const kept=[.1,.35,.6].map(stands).filter((x,i)=>Math.abs(x-looked[i])<1e-9);
  assert.ok(kept.length>=2);
  // The wind of the clouds and the rain carries them.
  values.weather.x=5;const calm=stands(.35);step(.2);
  const drift=calm-stands(.35);
  assert.ok(Math.abs(drift-5)<1e-9||Math.abs(drift+span-5)<1e-9);
});

test('the pane uses the current seat and the rain on screen during a weather or aircraft change',()=>{
  const current={model:{},entity:{kind:'uam',entity_id:'pilot'}},previous={model:{},entity:{kind:'uam',entity_id:'old'}};
  const shown=air('rain'),frames=[];
  const globe={airflow:{present:(state,p,now,{rig,disks})=>frames.push([state,p,rig,disks])},
    items:new Map([['old',previous],['pilot',current]]),selected:'old',cockpit:{active:true,entityId:'pilot',model:current.model},
    sceneAtmosphere:{active:true,parameters:air('clear'),shown,lampFocus:previous},is2D:()=>false,
    entityScene:{samples:{clockRate:1,renderTime:()=>2}}};
  const disks=[{r:1}];
  LiveGlobe.prototype.flightAir.call(globe,100,false,disks);
  assert.deepEqual(frames[0],[current.entity,shown,current,disks]);
  globe.sceneAtmosphere.active=false;
  LiveGlobe.prototype.flightAir.call(globe,120,false);
  assert.equal(frames[1][2],null);
});

test('map air follows the selected UAM or the single flight clock, never the rest of the fleet', () => {
  const {flow,draw}=rig();
  let time=0;
  const sample = {speed_mps:35,heading_deg:0,kind:'air',airborne:true};
  const entity = {entity_id:'one',kind:'uam',velocity_ecef_mps:[0,0,35]};
  const samples = {clockRate:1,renderTime:id=>{assert.equal(id,'one');return time;}};
  const globe = {airflow:flow,items:new Map([['one',{entity}]]),selected:'one',range:()=>32,
    sceneAtmosphere:{parameters:air('fog')},entityScene:{samples},is2D:()=>false};
  const visible = () => {
    for (let i=0;i<3;i++) {
      time+=.04;sample.time_s=time;
      LiveGlobe.prototype.flightAir.call(globe,time*1000,false);
    }
    return draw().length;
  };
  assert.equal(visible(),0);
  globe.tracking=true;assert.equal(visible(),1);
  samples.clockRate=0;assert.equal(visible(),0);
  samples.clockRate=1;entity.kind='satellite';assert.equal(visible(),0);
  entity.kind='uam';globe.tracking=false;globe.cockpit={active:true,single:false};
  assert.equal(visible(),1);
  globe.cockpit.single=true;globe.flightLayer={sample};assert.equal(visible(),1);
  globe.cockpit.camera={turning:true};visible();
  assert.equal(globe.worldState.flight.navigating,true,'a pilot looking around uses the display clock');
  globe.cockpit.camera.turning=false;visible();assert.equal(globe.worldState.flight.navigating,false);
  globe.heldPicture=true;globe.cockpit.camera.turning=true;visible();
  assert.equal(globe.worldState.flight.navigating,false);globe.heldPicture=false;
  globe.cockpit.active=false;globe.followedFlightSample=sample;
  assert.equal(visible(),0);
  globe.flightAnchor={};assert.equal(visible(),1);
  for(const key of ['approach','resting','carrierTarget','exteriorPullback','recorder']){
    globe[key]=true;assert.equal(visible(),0,key);globe[key]=false;
  }
  globe.is2D=()=>true;assert.equal(visible(),0);
});
