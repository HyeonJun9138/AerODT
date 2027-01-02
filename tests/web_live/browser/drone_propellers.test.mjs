import assert from 'node:assert/strict';
import {test} from 'node:test';
import {advancePropeller, DronePropellers, PracticePropellers} from '../../../solutions/aam/flight_simulation/ui/drone_propellers.js';
import {interpolateFlight} from '../../../solutions/aam/flight_simulation/ui/drone_controls.js';
import {entityRotorExposure, rotorExposure, rotorExposureShader} from '../../../visualization/web/rotor_spin.js';
import {overheadVertexShader} from '../../../visualization/web/kp2_optics.js';

test('a time discontinuity or incomplete packet cannot permanently poison all four shaft phases',()=>{
  const rig=Object.assign(Object.create(DronePropellers.prototype),{
    parts:[0,1,2,3].map(channel=>({channel,phase:0,turn:1,rpm:1050})),
    weights:[{},{}],uniformNames:['a','b'],shader:{setUniform(){}},
  });
  const rpm=[1050,1050,1050,1050];
  rig.advance(rpm,NaN,false);
  rig.advance(rpm,.03,false,NaN);
  rig.advance(rpm,.03,false);
  assert.ok(rig.parts.every(p=>Number.isFinite(p.phase)&&p.phase>0));
  rig.advance([undefined,0,1200,null],.04,false);
  assert.equal(rig.parts[0].rpm,1050);
  assert.ok(rig.parts[1].rpm<1050 && rig.parts[2].rpm>1050);
  assert.equal(rig.parts[3].rpm,1050);
  for(let i=0;i<60;i++)rig.advance([], .04,false);
  assert.ok(rig.parts.every(p=>p.rpm===0));
  rig.advance(rpm,.04,false);assert.ok(rig.parts.every(p=>p.rpm>0));
});

test('briefly missing AAM actuator packets retain the last identified shafts only during active flight',()=>{
  const frames=[],model={},spin={attach(){},advance(...a){frames.push(a);},detach(){}};
  const drive=new PracticePropellers(spin,()=>model,{});
  const observation=Object.freeze({airframe:'vtol-front-tiltrotor',rotors:{}});
  drive.advance([1000],.02,false,1,{actuator_observation:observation});
  drive.advance([1000],.08,false,1,{grounded:false});
  assert.equal(frames.at(-1)[4],observation);
  drive.advance([0],.03,false,1,{grounded:false});
  assert.equal(frames.at(-1)[4],undefined);
  drive.advance([900],.02,false,1,{actuator_observation:observation});
  drive.advance([900],.31,false,1,{grounded:false});
  assert.equal(frames.at(-1)[4],undefined);
  drive.advance([900],.02,false,1,{actuator_observation:observation});
  drive.reset();drive.advance([900],.03,false,1,{grounded:false});
  assert.equal(frames.at(-1)[4],undefined);
});

test('a telemetry jump spools through partial blade exposure in both directions', () => {
  let frame = advancePropeller(0, 0, 1 / 30);
  assert.deepEqual(frame, {rpm: 0, advance: 0, exposure: 0});
  const rising = Array.from({length: 16}, () => (frame = advancePropeller(frame.rpm, 2600, 1 / 30)));
  assert.ok(rising[0].exposure > 0 && rising[0].exposure < .5);
  assert.ok(rising.filter(value => value.exposure > 0 && value.exposure < 1).length >= 3);
  assert.equal(rising.at(-1).exposure, 1);
  const falling = Array.from({length: 120}, () => (frame = advancePropeller(frame.rpm, 0, 1 / 30)));
  assert.ok(falling.filter(value => value.exposure > 0 && value.exposure < 1).length >= 3);
  assert.deepEqual(falling.at(-1), {rpm: 0, advance: 0, exposure: 0});
});

test('even a delayed frame cannot advance by half the spacing of five blades', () => {
  const worst = advancePropeller(8000, 8000, 2);
  assert.ok(worst.advance > 0 && worst.advance < Math.PI / 5);
  assert.equal(worst.exposure, 1);
});

test('the exposure ramp depends on elapsed time across display refresh rates', () => {
  const endAt = rate => {
    let frame = {rpm: 0};
    for (let i = 0; i < rate / 5; i++) frame = advancePropeller(frame.rpm, 1550, 1 / rate);
    return frame.exposure;
  };
  assert.ok(Math.abs(endAt(30) - endAt(60)) < 1e-10);
});

test('VDT resolves two or five blade passages at 1× and 8×, including missed frames', () => {
  const optics = bladeCount => ({bladeCount, exposure: rotorExposure});
  assert.equal(rotorExposure(90, 2), rotorExposure(36, 5));
  assert.ok(rotorExposure(90, 5) > rotorExposure(90, 2));
  for (const blades of [2, 5]) {
    const vdt = optics(blades);
    const spool = (hz, speed) => {
      let rpm = 0;
      for (let i = 0; i < hz / 4; i++) rpm = advancePropeller(rpm, 1000, 1 / hz, vdt, speed).rpm;
      return rpm;
    };
    for (const speed of [1, 8]) {
      assert.ok(Math.abs(spool(16, speed) - spool(120, speed)) < 1e-9);
      const frame = advancePropeller(7000, 7000, .3, vdt, speed);
      assert.ok(frame.advance > 0 && frame.advance < Math.PI / blades);
    }
    assert.ok(spool(60, 8) > spool(60, 1));
  }
});

test('a late KP-2A exterior attaches the four Operations sweeps at their shafts and freezes on pause', () => {
  class Vec {constructor(x=0,y=0,z=0,w=0) {Object.assign(this,{x,y,z,w});}}
  class Shader {
    constructor(options) {Object.assign(this, options);}
    setUniform(name, value) {this.uniforms[name].value = {...value};}
    destroy() {this.destroyed = true;}
  }
  const C = {Cartesian2: Vec, Cartesian3: Vec, Cartesian4: Vec, Quaternion: class {},
    CallbackProperty: class {}, CustomShader: Shader, UniformType: {VEC4: 4, VEC2: 2, FLOAT: 1}};
  const names = ['FL', 'FR', 'RL', 'RR'];
  const rig = new DronePropellers(C, names.map((node,i) => ({node,axis:[0,1,0],turn:[-1,1,1,-1][i]})),
    {bladeCount: 5, exposure: rotorExposure, shader: rotorExposureShader, vertexShader: overheadVertexShader});
  const speeds = [950, 1300, 80, 0];
  rig.advance(speeds, 1, false);
  assert.equal(rig.weights[0].x, 0, 'solid blades stay visible before the sweep geometry arrives');
  const specs = names.map((name,i) => ({name,blur_node: name+'-sweep', exposure_channel: i}));
  const nodes = new Map(specs.map(spec => [spec.blur_node, {show:true}]));
  const identity = {};
  assert.equal(rig.attachSweeps({getNode: name => nodes.get(name)}, specs.toReversed(), identity), 4);
  assert.equal(rig.shader.fragmentShaderText, rotorExposureShader);
  assert.equal(rig.shader.vertexShaderText, overheadVertexShader);
  assert.match(rig.shader.vertexShaderText,/u_kp2Wipe/);
  assert.deepEqual([...nodes.values()].map(n => n.show), [true,true,true,false]);
  assert.ok([...nodes.values()].every(n => n.matrix === identity));
  assert.deepEqual(rig.parts.map(p => Math.sign(p.phase)), [-1,1,1,0]);
  const {x,y,z,w} = rig.shader.uniforms.u_rotorExposure.value;
  assert.ok(y > x && x > z && z > w && w === 0);
  const phases = rig.parts.map(p => p.phase);
  rig.advance([0,0,0,0], .5, true, 8);
  assert.deepEqual(rig.parts.map(p => p.phase), phases);
  for (let i=0; i<30; i++) rig.advance([0,0,0,0], 1/30, false, 8);
  assert.ok([...nodes.values()].every(n => !n.show));
  const stopped = rig.parts.map(p => p.phase);
  rig.advance([0,0,0,0], .5, false);
  assert.deepEqual(rig.parts.map(p => p.phase), stopped);
  rig.reset();
  assert.ok(rig.parts.every(p => p.phase === 0));
  rig.destroy();
  assert.ok(rig.shader.destroyed);
});

test('AAM uses its authored rig once per ready aircraft, stops on pause and releases it when switching', () => {
  let model = null;
  const scene = {}, calls = [];
  const spin = {
    attach(...args) { calls.push(['attach', ...args]); },
    advance(...args) { calls.push(['advance', ...args]); },
    detach() { calls.push(['detach']); },
  };
  const drive = new PracticePropellers(spin, () => model, scene);
  drive.advance([1200, 600], .04, false);
  assert.equal(calls.length, 0);
  model = {ready:true};
  drive.advance([1200, 600], .04, false);
  assert.deepEqual(calls[0], ['attach', model, {scene}]);
  assert.equal(calls[1][0], 'advance');
  assert.equal(calls[1][1], .04);
  assert.ok(Math.abs(calls[1][2] - Math.PI * 30) < 1e-6);
  drive.advance([1200, 600], .04, true);
  assert.equal(calls.length, 2);
  drive.reset();
  assert.equal(calls.at(-1)[2], 0);
  drive.destroy();
  assert.deepEqual(calls.at(-1), ['detach']);
});

test('a parked AAM practice KP-2A uses the weather shader before its first rotor spin',async()=>{
  const {WindscreenWiper}=await import('../../../visualization/web/airframe_lighting.js');
  const scene={},sky={y:0,z:.8},wipe={x:1,y:0,z:0,w:0};
  const model={customShader:{uniforms:{u_kp2Sky:{value:sky},u_kp2Wipe:{value:wipe}}}};
  const spin={attach(loaded,options){assert.equal(loaded,model);assert.ok(options.prepareExposure);},advance(){}};
  const drive=new PracticePropellers(spin,()=>model,scene,new WindscreenWiper());
  drive.advance([], .1, false);
  assert.ok(wipe.z>0);
  sky.y=.7;sky.z=0;
  const before=wipe.z;
  drive.advance([], .1, false);
  assert.ok(wipe.z>before);
  const stopped=wipe.z;
  drive.advance([], .1, true);
  assert.ok(wipe.z>stopped,'precipitation continues when the rotor is still');
});

test('practice preserves the KP2A cockpit shader across entity updates and releases only its own shader',()=>{
  const shader={uniforms:{u_kp2Panel:{value:{x:1,w:0}}}};
  let held;
  const graphics={
    get customShader(){return held;},
    set customShader(value){held=value?{getValue:()=>value}:undefined;}
  };
  const model={id:{model:graphics}};
  const spin={attach(m){m.customShader=shader;},detach(){model.customShader=undefined;},advance(){}};
  const drive=new PracticePropellers(spin,()=>model,{}, {follow(){}});
  drive.advance([],0,true);
  model.customShader=graphics.customShader?.getValue();
  assert.equal(model.customShader,shader);
  drive.destroy();
  assert.equal(graphics.customShader,undefined);
  drive.advance([],0,true);
  const other={};
  graphics.customShader=other;
  drive.destroy();
  assert.equal(graphics.customShader.getValue(),other);
});

test('the airframe\'s own switches take the wiper over from the practice rig',()=>{
  let steps=0;
  const drive=new PracticePropellers({attach(){},advance(){},detach(){}},()=>({}),{}, {follow(){steps++;}});
  drive.advance([],.1,false);assert.equal(steps,1);
  drive.yieldWiper();drive.advance([],.1,false);assert.equal(steps,1);
});

test('the exposure of a practice aircraft lives in the shader its entity wears, beside the caller\'s own look',()=>{
  class Holder {constructor(){Object.assign(this,{x:0,y:0,z:0,w:0});}}
  const C={UniformType:{VEC4:'vec4',MAT4:'mat4',FLOAT:'float'},Cartesian4:Holder,Matrix4:class {},CustomShader:class {
    constructor(options){Object.assign(this,options);this.gone=false;}
    setUniform(name,value){this.uniforms[name].value=value;}
    destroy(){this.gone=true;}
  }};
  const nodes=n=>Array.from({length:n},(_,i)=>({name:'r'+i,blur_node:'b'+i,blade_node:'k'+i,exposure_channel:i}));
  assert.equal(entityRotorExposure(C,{nodes:[{name:'r0'}]}),null,'solid blades need no shader');
  for(const n of [4,6]){
    const exposure=entityRotorExposure(C,{nodes:nodes(n)},{dress:text=>'glass '+text,uniforms:{u_seat:{type:'float',value:0}}});
    const {shader}=exposure;
    assert.match(shader.fragmentShaderText,/^glass /);
    assert.deepEqual(Object.keys(shader.uniforms),['u_seat','u_rotorExposure',...(n>4?['u_rotorExposureWide']:[])]);
    let worn=null;
    const model={};
    const drive=new PracticePropellers({attach(m){assert.equal(m,model);worn=m;},advance(){},detach(){}},()=>model,{},null,exposure);
    assert.equal(drive.shader,shader,'given to the entity before there is a model');
    drive.advance([],.1,false);assert.equal(worn,model);
    drive.detach();assert.equal(drive.shader,shader);assert.equal(shader.gone,false,'the next model wears it too');
    drive.destroy();assert.equal(shader.gone,true);
  }
});

test('AAM practice passes both immutable rotor observations to the same pose used by operations', () => {
  const sample = (time, left, right) => Object.freeze({physics_time_s:time, airframe:'vtol-front-tiltrotor',
    rotors:{Prop_FL_actuator:{speed_radps:left}, Prop_FR_actuator:{speed_radps:right}}});
  const a = sample(.044, 70, 50), b = sample(.084, 20, 80);
  const model = {}, frames = [];
  const drive = new PracticePropellers({
    attach() {}, advance(...args) { frames.push(args); }, detach() {},
  }, () => model, {});
  const pose = interpolateFlight({actuator_observation:a}, {actuator_observation:b}, .25);
  drive.advance([500, 600], .02, false, 4, pose);
  assert.deepEqual(frames[0], [.08, 0, 0, true, a, b, .25]);
  assert.equal(frames[0][4], a);
  drive.advance([500, 600], .02, true, 4, pose);
  assert.equal(frames.length, 1);
  drive.advance([0, 0], .02, false, 1, {actuator_observation:b});
  assert.equal(frames[1][4], b);
  assert.equal(frames[1][5], undefined);
});

test('only the test aircraft evaluates varnish and grain on its rotating wooden blades',async()=>{
  const {airframeUniforms,kp2cFinishFunction}=await import('../../../visualization/web/kp2_optics.js');
  const {rotorShutterFunction}=await import('../../../visualization/web/rotor_spin.js');
  class Vec {}
  const C={Cartesian2:Vec,Cartesian3:Vec,Cartesian4:Vec,Quaternion:Vec,
    CustomShader:class{constructor(spec){Object.assign(this,spec);} setUniform(k,v){this.uniforms[k].value=v;}},
    CallbackProperty:Vec,UniformType:{VEC2:2,VEC4:4}};
  const parts=[{node:'FL',axis:[0,0,1],turn:-1}];
  const flight=new DronePropellers(C,parts,{airframeUniforms:airframeUniforms(C,{}),
    finishFunction:kp2cFinishFunction,shutterFunction:rotorShutterFunction,bladeCount:2,exposure:rotorExposure});
  const plain=new DronePropellers(C,parts);
  assert.match(flight.shader.fragmentShaderText,/kp2Wood\(fsInput,material,exposure\)/);
  assert.doesNotMatch(plain.shader.fragmentShaderText,/kp2Wood|u_kp2Sky/);
  flight.advance([1800],.2,false);
  assert.ok(flight.weights[0].x>0);
});

test('a shared wet exterior leaves the small drone spool and exposure calculation intact',async()=>{
  const {aircraftWeatherUniforms,withAircraftFinish}=await import('../../../visualization/web/aircraft_finish.js');
  class Vec {}
  const C={Cartesian2:Vec,Cartesian3:Vec,Cartesian4:Vec,Quaternion:Vec,CallbackProperty:Vec,UniformType:{VEC2:2,VEC4:4},
    CustomShader:class{constructor(spec){Object.assign(this,spec);} setUniform(k,v){this.uniforms[k].value=v;}}};
  const scene={},parts=[{node:'FL',axis:[0,0,1],turn:-1}];
  const standard=new DronePropellers(C,parts);
  const wet=new DronePropellers(C,parts,undefined,{uniforms:aircraftWeatherUniforms(C,scene),
    dress:source=>withAircraftFinish(source,{shell:true})});
  assert.equal(wet.shader.uniforms.u_aircraftWeather?.value,aircraftWeatherUniforms(C,scene).u_aircraftWeather.value);
  assert.match(wet.shader.fragmentShaderText,/aircraftSurface/);
  for(const rpm of [1800,800,0,undefined]){
    for(const drive of [standard,wet])drive.advance([rpm],.02,false);
    assert.deepEqual(wet.parts,standard.parts);
    assert.deepEqual(wet.weights,standard.weights);
  }
});
