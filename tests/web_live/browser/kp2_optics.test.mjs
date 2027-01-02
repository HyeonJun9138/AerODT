import test from 'node:test';
import assert from 'node:assert/strict';
import {airframeUniforms, updateAircraftLight, applyPanelState}
  from '../../../visualization/web/kp2_optics.js';

class Vec4{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}}
const C={Cartesian4:Vec4, UniformType:{VEC4:4}};
test('light, time and precipitation follow the current scene while each aircraft owns its panel',()=>{
  const scene={}, other={}, a=airframeUniforms(C,scene),b=airframeUniforms(C,scene),c=airframeUniforms(C,other);
  assert.equal(a.u_kp2Sky.value,b.u_kp2Sky.value);
  assert.notEqual(a.u_kp2Sky.value,c.u_kp2Sky.value);
  assert.notEqual(a.u_kp2Panel.value,b.u_kp2Panel.value);
  assert.notEqual(a.u_kp2Flow.value,b.u_kp2Flow.value);
  assert.deepEqual(a.u_kp2Flow.value,new Vec4(0,-1,0,1));
  const weather={rain:.87,snow:.04};
  updateAircraftLight(C,scene,{tones:{daylight:.31},precipitation:weather},12.45);
  assert.deepEqual(b.u_kp2Sky.value,new Vec4(.31,.87,.04,12.45));
  assert.deepEqual(c.u_kp2Sky.value,new Vec4(1,0,0,0));
  updateAircraftLight(C,scene,null,0);
  assert.deepEqual(b.u_kp2Sky.value,new Vec4(1,0,0,0));
  updateAircraftLight(C,other,{tones:{daylight:1.8},precipitation:{rain:-4,snow:NaN}},NaN);
  assert.deepEqual(c.u_kp2Sky.value,new Vec4(1,0,0,0));
});
test('the wet laminate samples only the opaque view while the rain is drawn into a separate target',async()=>{
  const {bindPaneView,kp2FinishFunction}=await import('../../../visualization/web/kp2_optics.js');
  const {SceneAtmosphere}=await import('../../../visualization/web/atmosphere_pass.js');
  const none={},street={},state={pass:3},context={uniformState:state,defaultTexture:none};
  const oit={_opaqueTexture:street,_translucentMRTSupport:true,_accumulationTexture:{},_revealageTexture:{}};
  const scene={context,_environmentState:{useOIT:true},_view:{oit}},shader={uniformMap:{}};
  scene.aerodtAtmosphere=Object.assign(Object.create(SceneAtmosphere.prototype),{C:{Pass:{TRANSLUCENT:5}},scene,active:true});
  const weather={x:1,y:.8,z:0},flow={w:1};
  shader.uniforms={u_kp2Sky:{value:weather},u_kp2Flow:{value:flow}};
  bindPaneView(shader,scene);
  const read=shader.uniformMap.u_kp2Outside;
  assert.equal(read(),none,'the opaque pass must never sample its own colour target');
  state.pass=5;
  assert.equal(read(),street);
  weather.y=0;
  assert.equal(read(),none,'no scene binding on dry glass');
  weather.z=.6;
  assert.equal(read(),street,'wet snow also refracts');
  flow.w=0;
  assert.equal(read(),none,'the light path takes no refraction samples');
  flow.w=1;
  const next={};
  oit._opaqueTexture=next;
  assert.equal(read(),next,'a resize replaces the view');
  scene.highDynamicRange=true;
  assert.equal(read(),none);
  scene.highDynamicRange=false;
  oit._translucentMRTSupport=false;oit._translucentMultipassSupport=true;
  assert.equal(read(),next);
  oit._opaqueTexture={isDestroyed:()=>true};
  assert.equal(read(),none);
  oit._opaqueTexture=street;
  scene._environmentState.useOIT=false;
  assert.equal(read(),none);
  assert.match(kp2FinishFunction,/textureLod\(u_kp2Outside/);
});

test('warning and dimmer controls reach only the active shader without changing the rotor material',()=>{
  const uniforms=airframeUniforms(C,{}), shader={uniforms}, model={customShader:shader};
  assert.equal(applyPanelState(model,{brightness:.27,warning:true,caution:false,inside:true}),true);
  assert.deepEqual(uniforms.u_kp2Panel.value,new Vec4(.27,1,0,1));
  assert.equal(model.customShader,shader);
  assert.equal(applyPanelState(model,{brightness:.27,warning:true,inside:true}),false);
  applyPanelState(model);
  assert.deepEqual(uniforms.u_kp2Panel.value,new Vec4(1,0,0,0));
  assert.equal(applyPanelState({customShader:{}}),false);
  assert.equal(applyPanelState({isDestroyed:()=>true,customShader:shader}),false);
});

test('a flying KP2A automatically lights in rain, snow or darkness, and respects the pilot and the gate',async()=>{
  const {OverheadLights,AirframeLamps}=await import('../../../visualization/web/airframe_lighting.js');
  const uniforms=airframeUniforms(C,{}),wx=uniforms.u_kp2Sky.value;
  const model={ready:true,show:true,scale:1,modelMatrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],customShader:{uniforms}};
  const gear={light:{on:false}};
  const lights=gear.lamps=new OverheadLights(model,true,on=>{gear.light.on=on;});
  const rig={gear,model,gearSpec:{light:{on:'KP2A_gear_taxi_light_on'}}};
  const camera={positionWC:{x:15,y:0,z:5}};
  lights.observe({wow:false,light:false});
  assert.equal(gear.light.on,false);
  for(const [x,y,z] of [[1,.7,0],[1,0,.8],[.05,0,0]]){
    Object.assign(wx,{x,y,z});lights.animate();
    assert.equal(gear.light.on,true);
    assert.ok(lights.status().ldg&&!lights.status().taxi);
    const beam=new AirframeLamps(C);
    beam.update(rig,camera,x,10,{rain:y,snow:z});
    assert.ok(beam.eye.w>.3 && beam.nose.w>1);
    lights.toggle('ldg');lights.observe({wow:false,light:false});
    assert.equal(gear.light.on,false);
    lights.toggle('auto');assert.equal(gear.light.on,true);
    lights.observe({wow:true,light:false});assert.equal(gear.light.on,false);
    lights.observe({wow:true,light:true});assert.equal(lights.status().taxi,true);
    Object.assign(wx,{x:1,y:0,z:0});lights.observe({wow:false,light:false});
    assert.equal(gear.light.on,false);
  }
});

test('wet windscreen sweeps, responds to precipitation and parks without snapping back',async()=>{
  const {OverheadLights}=await import('../../../visualization/web/airframe_lighting.js');
  const u=airframeUniforms(C,{}),m={customShader:{uniforms:u}};
  const lamps=new OverheadLights(m,false,()=>{}),wx=u.u_kp2Sky.value;
  const w=u.u_kp2Wipe.value;
  lamps.animate(0);assert.deepEqual(w,new Vec4(1,0,0,0));
  wx.y=.8;
  for(let i=1;i<=16;i++)lamps.animate(25*i);
  assert.ok(w.x<.95 && w.y>.3 && w.z>0 && w.w>0);
  const t=w.z;wx.y=0;lamps.animate(425);assert.ok(w.z>t);
  for(let i=18;i<115;i++)lamps.animate(i*25);
  assert.deepEqual(w,new Vec4(1,0,0,0));
  wx.z=.65;lamps.animate(2900);assert.ok(w.z>0);
  assert.deepEqual(airframeUniforms(C,{}).u_kp2Wipe.value,new Vec4(1,0,0,0));
});

test('a wet fleet keeps wiping on visible detailed aircraft when selection changes or telemetry sleeps',async()=>{
  const {OverheadLights,updateAirframeLights}=await import('../../../visualization/web/airframe_lighting.js');
  const scene={requestRender(){this.requests++;},requests:0};
  const make=()=>{
    const model={ready:true,show:true,customShader:{uniforms:airframeUniforms(C,scene)}};
    return {entity:{kind:'uam'},model,gear:{lamps:new OverheadLights(model,false,()=>{})}};
  };
  const a=make(),b=make(),hidden=make(),gone=make();
  hidden.model.show=false;gone.model.isDestroyed=()=>true;
  const globe={viewer:{scene},is2D:()=>false,flightLayer:a,sceneAtmosphere:{active:true},
    entityScene:{residentModels:new Set([b,hidden,gone])}};
  updateAircraftLight(C,scene,{precipitation:{snow:.8}},1);
  updateAirframeLights(globe,a,0);updateAirframeLights(globe,b,100);
  const phase=rig=>rig.model.customShader.uniforms.u_kp2Wipe.value.z;
  assert.ok(phase(a)>0&&phase(a)===phase(b));
  assert.equal(phase(hidden),0);assert.equal(phase(gone),0);
  assert.ok(scene.requests>0);
  updateAircraftLight(C,scene,null,2);
  for(let i=2;i<24;i++)updateAirframeLights(globe,b,100*i);
  assert.equal(phase(a)+phase(b),0);
});

test('one sill-mounted wiper crosses the horizon and returns to park without reversing the film',async()=>{
  const {KP2_WIPER:k,WindscreenWiper}=await import('../../../visualization/web/airframe_lighting.js');
  const {kp2FinishFunction,overheadVertexShader}=await import('../../../visualization/web/kp2_optics.js');
  const motion=new WindscreenWiper(),pose=new Vec4(1,0,0,0);
  const dt=.125/(.48+.58*.8);
  for(let i=1;i<=8;i++){
    motion.step(.8,dt,pose);
    // Transform the parked tip, then independently recover the last hit
    // from the angle as the optical shader does for each droplet.
    const y=k.outer*Math.cos(k.park),z=k.outer*Math.sin(k.park);
    const dy=pose.x*y+pose.y*z,dz=pose.x*z-pose.y*y;
    const angle=Math.atan2(dz,dy);
    assert.ok(Math.abs(angle-k.park*Math.cos(i*Math.PI/4))<1e-8);
    assert.ok(k.sill+dy<1.45);
    if(i===2||i===6)assert.ok(k.sill+dy>1.42);
    const hit=Math.acos(Math.max(-1,Math.min(1,angle/k.park)))/(2*Math.PI);
    assert.ok(Math.abs(hit-Math.min(i/8,1-i/8))<1.e-7);
  }
  assert.ok(kp2FinishFunction.includes('theta/'+k.park));
  assert.ok(overheadVertexShader.includes('vec2('+k.sill+','+k.centre+')'));
});

test('rain occupies the glass in millimetres and attaches anew behind each blade passage',async()=>{
  const {kp2PaneFunction}=await import('../../../visualization/web/kp2_optics.js');
  assert.match(kp2PaneFunction,/kp2PaneMm/);
  assert.match(kp2PaneFunction,/kp2Catch/);
  assert.match(kp2PaneFunction,/kp2Run/);
  assert.match(kp2PaneFunction,/gridAxes\*dir/);
  assert.match(kp2PaneFunction,/tipAge/);
  assert.match(kp2PaneFunction,/sinceBlade/);
  assert.doesNotMatch(kp2PaneFunction,/float ring=|radius\*94\.|vec2\(51\.,32\.\)/);
  // A photograph in the cinema uses the five-argument overload without a flight scene.
  assert.match(kp2PaneFunction,/vec4 kp2PaneDrops\(vec2 uv,float paneZ,float wet,float time,vec4 wipe\)/);
  assert.doesNotMatch(kp2PaneFunction,/u_kp2Outside|czm_/);
});

test('outer-pane beads have clear cores, an optical rim and a short draining trail only at close range',async()=>{
  const {kp2FinishFunction}=await import('../../../visualization/web/kp2_optics.js');
  assert.match(kp2FinishFunction,/wet>.001 && outside && dist2<45\./);
  assert.match(kp2FinishFunction,/beadRim/);
  // The outer laminate is a back face from the seat. Its original clearcoat
  // normal gives zero transmission to the colour of every droplet.
  assert.match(kp2FinishFunction,/if\(dot\(view,n\)<0\.\)n=-n;[^]*?#ifdef USE_CLEARCOAT\s+m\.clearcoatNormal=n;\s+#endif/);
  assert.match(kp2FinishFunction,/runoff/);
  assert.match(kp2FinishFunction,/u_kp2Flow/);
  assert.match(kp2FinishFunction,/kp2Impact/);
  assert.match(kp2FinishFunction,/kp2Sweep/);
  assert.doesNotMatch(kp2FinishFunction,/m\.alpha\+=mask\*\.36/);
});

test('the opaque KP-2C receives mould visibility and hardware light without compiling a second cabin',async()=>{
  const {kp2FinishFunction,kp2cFinishFunction}=await import('../../../visualization/web/kp2_optics.js');
  assert.equal(typeof kp2cFinishFunction,'string');
  assert.doesNotMatch(kp2cFinishFunction,/kp2PaneDrops|kp2Bend|u_kp2Outside|u_kp2Panel|u_cabinLight/);
  for(const code of [kp2cFinishFunction,kp2FinishFunction]){
    assert.equal(code.match(/vec3 kp2Environment\(/g)?.length,1);
    assert.match(code,/void applyKp2Finish\(/);
  }
  assert.match(kp2cFinishFunction,/tag\.y\s*\+\s*3\./);
  assert.doesNotMatch(kp2cFinishFunction,/\.alpha\s*=/);
});

test('an auto landing light eases onto the apron and out at the gate without leaving light on another rig',async()=>{
  const {AirframeLamps}=await import('../../../visualization/web/airframe_lighting.js');
  const lamps=new AirframeLamps(C),camera={positionWC:{x:-30,y:1,z:4}};
  const model={ready:true,show:true,scale:1,modelMatrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]};
  const rig={model,gearSpec:{light:{on:'KP2A_gear_taxi_light_on'}},gear:{light:{on:true},lamps:{lockLanding:false,lockTaxi:false}}};
  const sample=ms=>{lamps.update(rig,camera,0,ms);return lamps.nose.w;};
  const bank=new Vec4(1,1,1,0);
  model.customShader={uniforms:{u_kp2Lamps:{value:bank}}};
  assert.equal(sample(0),1);
  rig.gear.light.on=false;
  bank.z=0;
  sample(16);
  assert.equal(lamps.bank.z,1,'the pool must keep its landing shape while it fades');
  const fade=[31,62,93,124,155,186,217,248,279,310,341,372,403,434,465].map(sample);
  assert.ok(fade[0]>.88&&fade.at(-1)===0);
  for(let i=1;i<fade.length;i++)assert.ok(fade[i]<=fade[i-1]&&fade[i-1]-fade[i]<.15);
  assert.equal(lamps.bank.x,1);
  rig.gear.light.on=true;
  assert.ok(sample(496)<.15);
  assert.ok(sample(648)>.3);
  rig.gear.light.on=false;
  rig.model={...model};
  assert.equal(sample(660),0);
  rig.gear.light.on=true;rig.gear.lamps.lockTaxi=true;
  assert.equal(sample(690),1,'do not delay a manual switch');
  lamps.update(null,camera,0,720);
  assert.equal(lamps.nose.w,0);
});

test('physical overhead levers move continuously, condensation stays on that pane and demists over time',async()=>{
  const {OverheadLights}=await import('../../../visualization/web/airframe_lighting.js');
  const uniforms=airframeUniforms(C,{}),model={customShader:{uniforms}},light=new OverheadLights(model,true,()=>{});
  const bank=uniforms.u_kp2Lamps.value,heat=uniforms.u_kp2Demist.value,wx=uniforms.u_kp2Sky.value;
  assert.deepEqual(bank,new Vec4(1,1,0,0));
  light.observe({wow:false,light:false});
  light.toggle('nav');
  light.animate(light.started+66);
  assert.ok(bank.x>.4&&bank.x<.6);
  light.animate(light.started+176);
  assert.equal(bank.x,0);
  light.observe({wow:true,light:true});
  assert.equal(bank.w,1,'the taxi lamp can still follow the flight');
  light.toggle('defog');
  const t=light.started;
  light.animate(t+185);assert.equal(heat.x,0);
  for(let i=1;i<80;i++)light.animate(t+200+i*100);
  assert.equal(heat.y,0,'dry weather');
  wx.y=.84;
  for(let i=81;i<161;i++)light.animate(t+200+i*100);
  assert.ok(heat.y>.47&&heat.y<=.85);
  light.toggle('defog');
  for(let i=161;i<215;i++)light.animate(t+200+i*100);
  assert.equal(heat.x,1);assert.ok(heat.y<.06);
  const other=airframeUniforms(C,{});
  assert.equal(other.u_kp2Demist.value.y,0);
  assert.equal(other.u_kp2Lamps.value.x,1);
});

test('stopped overhead controls animate on the viewed aircraft even with no atmosphere pass',async()=>{
 const {OverheadLights,updateAirframeLights}=await import('../../../visualization/web/airframe_lighting.js');
 const uniform=airframeUniforms(C,{});
 const model={ready:true,show:true,customShader:{uniforms:uniform}};
 const lamps=new OverheadLights(model,true,()=>{});
 let frames=0;
 const globe={cockpit:{active:true,single:true,model},viewer:{scene:{requestRender(){frames++;}},camera:{}},
  flightLayer:{model,gear:{lamps}},is2D:()=>false};
 const wrong={model:{ready:true},gear:{lamps:{animate(){assert.fail('another aircraft');}}}};
 lamps.toggle('nav');
 updateAirframeLights(globe,wrong,lamps.started+60);
 assert.equal(frames,1);assert.ok(uniform.u_kp2Lamps.value.x<.7);
 updateAirframeLights(globe,wrong,lamps.started+200);
 assert.equal(uniform.u_kp2Lamps.value.x,0);assert.equal(frames,1);
 const viewed=[];
 globe.items=new Map([['B',globe.flightLayer]]);
 globe.cockpit={active:true,model,entityId:'B',single:false};
 globe.sceneAtmosphere={active:true,airframeLamps:{update:rig=>viewed.push(rig)}};
 updateAirframeLights(globe,wrong,1000);
 globe.sceneAtmosphere.active=false;
 updateAirframeLights(globe,wrong,1010);
 assert.deepEqual(viewed,[globe.flightLayer,null]);
});

test('roof fan and temperature selectors change only their own film and ease toward detents',async()=>{
  const {OverheadLights}=await import('../../../visualization/web/airframe_lighting.js');
  function pair(){
    const u=airframeUniforms(C,{}),model={customShader:{uniforms:u}};
    const bank=new OverheadLights(model,true,()=>assert.fail('must not drive lights'));
    u.u_kp2Sky.value.y=.94;
    return [bank,u.u_kp2Demist.value];
  }
  const [a,heat]=pair(),[b,cold]=pair();
  assert.deepEqual(a.climate(),{fan:2,temperature:22});
  assert.equal(a.adjust('nav',1),false);
  assert.equal(a.adjust('fan',Infinity),false);
  assert.equal(a.adjust('temperature',0),false);
  for(let i=0;i<9;i++){
    a.adjust('fan',1);b.adjust('fan',-1);
    a.adjust('temperature',1);b.adjust('temperature',-1);
  }
  assert.deepEqual(a.climate(),{fan:4,temperature:28});
  assert.deepEqual(b.climate(),{fan:0,temperature:16});
  a.animate(a.started+60);
  assert.ok(heat.z>.5&&heat.z<1&&heat.w>.5&&heat.w<1);
  const t=Math.max(a.started,b.started);
  heat.y=cold.y=.93;
  for(let i=2;i<22;i++){a.animate(t+i*100);b.animate(t+i*100);}
  assert.equal(heat.z,1);assert.equal(heat.w,1);
  assert.equal(cold.z,0);assert.equal(cold.w,0);
  assert.ok(heat.y<cold.y*.5);
  a.drive=b.drive=()=>{};
  a.toggle('defog');b.toggle('defog');
  for(let i=22;i<112;i++){a.animate(t+i*100);b.animate(t+i*100);}
  assert.ok(heat.y>0&&heat.y<cold.y);
  assert.equal(a.adjust('fan'),true);
  assert.equal(a.climate().fan,0);
  assert.equal(a.status().defog,false);
});

test('pilot hands follow just the model owning live inceptors and release it on replay, reconnect or replacement',async()=>{
  const {updatePilotHands}=await import('../../../visualization/web/kp2_optics.js');
  const {stickAngles}=await import('../../../visualization/web/cockpit_stick.js');
  const {leverAngle}=await import('../../../visualization/web/cockpit_throttle.js');
  const model=()=>({customShader:{uniforms:airframeUniforms(C,{})}});
  const one=model(),other=model(),preview=model(),grip=m=>m.customShader.uniforms.u_kp2Hands.value;
  const signals={entity_id:'scenario:KP',active:true,roll:.4,pitch:-.55,yaw:.76,throttle:.65};
  const {roll,pitch,yaw}=stickAngles(signals);
  const driven=new Vec4(Math.sin(pitch),Math.sin(roll),Math.sin(yaw),Math.sin(leverAngle(.65))),rest=new Vec4();
  const flightLayer={model:preview,sample:{manual:true}}, item={model:one};
  let manual=null,input=signals;
  const scene={items:new Map([['scenario:KP',item]]),entityScene:{manualSample:i=>i===item?manual:null},
    flightLayer,cockpit:{readControls:()=>input},selected:'scenario:another'};
  updatePilotHands(scene);
  assert.deepEqual(grip(one),rest);
  manual={manual:true};updatePilotHands(scene);
  assert.deepEqual(grip(one),driven);assert.deepEqual(grip(preview),rest);
  one.isDestroyed=()=>true;item.model=other;updatePilotHands(scene);
  assert.deepEqual(grip(one),rest);assert.deepEqual(grip(other),driven);
  input={...signals,entity_id:'preview:selected-flight'};updatePilotHands(scene);
  assert.deepEqual(grip(preview),driven);assert.deepEqual(grip(other),rest);
  flightLayer.sample={manual:false};updatePilotHands(scene);assert.deepEqual(grip(preview),rest);
  flightLayer.sample.manual=true;
  input={entity_id:'preview:selected-flight',active:true,roll:NaN,yaw:Infinity,throttle:NaN};
  updatePilotHands(scene);
  assert.ok(Object.values(grip(preview)).every(x=>x===0));
  input=signals;updatePilotHands(scene);assert.deepEqual(grip(other),driven);
  input=null;updatePilotHands(scene);assert.deepEqual(grip(other),rest);
});

test('the flight room moves the hands of its own aircraft through the same pose',async()=>{
  const {poseHands}=await import('../../../visualization/web/kp2_optics.js');
  const model={customShader:{uniforms:airframeUniforms(C,{})}},grip=model.customShader.uniforms.u_kp2Hands.value;
  poseHands(model,{pitch:-1,roll:.5,yaw:0,throttle:1});
  assert.ok(grip.x!==0&&grip.y!==0&&grip.w!==0);assert.ok(grip.z===0);
  poseHands(model,null);assert.ok(Object.values(grip).every(x=>x===0));
  poseHands({},{pitch:1});poseHands(null,{pitch:1});
});

test('aircraft weather is shared by exterior, rotor and cockpit rigs in just their own scene',async()=>{
  const {entityRotorExposure}=await import('../../../visualization/web/rotor_spin.js');
  const {loadVisualModel}=await import('../../../visualization/web/visual_asset_loader.js');
  const scene={},other={},cx={...C,Axis:{},CustomShader:class{
    constructor(options){Object.assign(this,options);}
    destroy(){this.destroyed=true;}
  },Model:{fromGltfAsync:async()=>({})}};
  const asset={uri:'plane.glb',flight:true};
  const load=(target,chosen=asset)=>loadVisualModel(cx,chosen,'test',null,1000,1,{scene:target});
  const a=await load(scene),b=await load(scene),c=await load(other),building=await load(scene,{uri:'building.glb'});
  const rotors={nodes:[{name:'shaft',blade_node:'blade',blur_node:'blur',exposure_channel:0}]};
  const rig=entityRotorExposure(cx,rotors,{scene});
  const sky=shader=>shader.uniforms.u_aircraftWeather.value;
  assert.ok(a.customShader);
  assert.equal(a.customShader.fragmentShaderText,b.customShader.fragmentShaderText);
  assert.equal(sky(a.customShader),sky(b.customShader));
  assert.notEqual(a.customShader.uniforms.u_snowCover.value,b.customShader.uniforms.u_snowCover.value);
  assert.equal(building.customShader,undefined);
  assert.notEqual(a.customShader,c.customShader);
  assert.equal(sky(rig.shader),sky(a.customShader));
  assert.equal(sky(rig.shader),airframeUniforms(cx,scene).u_aircraftWeather.value);
  assert.equal(rig.shader.uniforms.u_kp2Sky,undefined,'generic paint still receives the daylight-dependent fill');
  updateAircraftLight(cx,scene,{tones:{daylight:.47},precipitation:{rain:.68,snow:.17},overcast:.81},3);
  assert.deepEqual(sky(rig.shader),new Vec4(.47,.68,.17,.81));
  assert.deepEqual(sky(c.customShader),new Vec4(1,0,0,0));
  rig.destroy();
  assert.ok(!a.customShader.destroyed);
  updateAircraftLight(cx,scene,null,0);
  assert.deepEqual(sky(a.customShader),new Vec4(1,0,0,0));
});
