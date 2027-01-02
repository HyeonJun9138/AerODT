import test from 'node:test';
import assert from 'node:assert/strict';
import {DUST_QUADS,RotorDust,blowOf,washOf,shaftShare} from '../../../visualization/web/rotor_dust.js';
import {FlightAirflow} from '../../../visualization/web/flight_airflow.js';
import {lookParameters} from '../../../visualization/web/scene_look.js';

const look=(weather='clear',season='summer')=>lookParameters({weather,season,quality:'high'});

// A deck at the equator, 20 m over the ellipsoid, 60 m square: up is x, east y, north z.
function rig({handheld=false,height=2,away=20,spin=1}={}){
  class Cartesian3{constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static multiplyByScalar(v,s,out){out.x=v.x*s;out.y=v.y*s;out.z=v.z*s;}static add(a,b,out){out.x=a.x+b.x;out.y=a.y+b.y;out.z=a.z+b.z;}}
  const deck={ready:true,show:true},origin={x:6378157,y:0,z:0};
  const decks=new Map([['VP',{deck,turn:{cos:1,sin:0},painted:{origin_m:[-30,-30],width_m:60,depth_m:60},worldToDeck:'deck'}]]);
  let made=0,gone=0;
  const C={SceneMode:{SCENE3D:3},Cartesian3,BoundingSphere:class{constructor(center){this.center=center;}},
    Matrix4:{getTranslation:(m,out)=>Object.assign(out,{x:m[12],y:m[13],z:m[14]}),
      multiplyByPoint:(_,p,out)=>Object.assign(out,{x:p.y-origin.y,y:p.z-origin.z,z:p.x-origin.x})},
    Pass:{TRANSLUCENT:9},PrimitiveType:{TRIANGLES:4},BlendingState:{},BufferUsage:{},ComponentDatatype:{},RenderState:{fromCache:s=>s},ShaderSource:class{constructor(o){Object.assign(this,o);}},
    Buffer:{createVertexBuffer:()=>{made++;return {};}},VertexArray:class{destroy(){gone++;}},ShaderProgram:{fromCache:o=>({...o,destroy:()=>gone++})},
    DrawCommand:class{constructor(o){Object.assign(this,o);}}};
  const values={view:{x:0,y:0},weather:{x:0,y:0},east:{x:0,y:1,z:0},north:{x:0,y:0,z:1},hazeHorizon:{}};
  const camera={positionWC:{x:origin.x+8,y:-away,z:0},directionWC:{x:0,y:1,z:0},positionCartographic:{longitude:0,latitude:0,height:28}};
  const scene={camera,aerodtAtmosphere:{values},primitives:{add:p=>p,remove:p=>p.destroy()}};
  const model={show:true,ready:true,boundingSphere:{radius:8},modelMatrix:[1,0,0,0,0,1,0,0,0,0,1,0,origin.x+height,0,0,1],
    customShader:{uniforms:{u_rotorExposure:{value:{x:spin,y:spin,z:spin,w:spin}}}}};
  const dust=new RotorDust(C,scene,handheld);
  const draw=(render=true)=>{const frame={passes:{render},mode:3,camera,commandList:[]};dust.primitive?.update(frame);return frame.commandList;};
  const blow=(pictures,options={},p=look(),from=0)=>{for(let i=from;i<from+pictures;i++)dust.update({model},decks,p,1000+i*40,options);return from+pictures;};
  return {C,scene,decks,model,dust,draw,blow,made:()=>made,gone:()=>gone};
}

test('dust comes up gently under turning rotors close over a dry deck',()=>{
  const {dust,draw,blow}=rig();
  blow(2);const first=dust.force;
  blow(60,{},look(),2);
  assert.ok(first<.2&&dust.force>.5);
  const [command]=draw();
  assert.equal(command.count,DUST_QUADS*6);assert.equal(command.offset,0);
  assert.ok(command.renderState.depthTest.enabled&&!command.renderState.depthMask);
  // The floor lies two metres under the gear, wherever the eye is.
  assert.ok(Math.abs(dust.under.z-(-8))<1e-9&&Math.abs(dust.under.x-20)<1e-9);
  assert.deepEqual(draw(),[],'a second eye draws none');
});

test('nothing in cruise, over open ground, with rotors at rest, far away or where motion is not wanted',()=>{
  for(const [name,options,p,step] of [['high',{height:30}],['far',{away:200}],['still rotors',{spin:.1}],
    ['reduced motion',{},look(),{still:true}]]){
    const {dust,draw,blow,made}=rig(options);
    blow(40,step,p);
    assert.equal(draw().length,0,name);assert.equal(made(),0,name);assert.equal(dust.force,0,name);
  }
  const {dust,decks,blow}=rig();decks.clear();blow(40);
  assert.equal(dust.force,0,'away from the decks');
});

test('rain raises mist and snow raises powder, out of the same draw, and one turns into the other',()=>{
  const {dust,draw,blow,made}=rig();
  let i=blow(50);
  const u=draw()[0].uniformMap;
  assert.deepEqual({...u.u_fallen()},{x:0,y:0});
  i=blow(20,{},look('rain'),i);assert.equal(draw().length,1);
  assert.ok(u.u_fallen().x>.9&&u.u_fallen().y===0);
  i=blow(20,{},look('snow'),i);assert.equal(draw().length,1);
  assert.ok(u.u_fallen().y>.9&&u.u_fallen().x===0);
  blow(1,{},look(),i);assert.deepEqual({...u.u_fallen()},{x:0,y:0});
  assert.ok(dust.force>.5);assert.equal(made(),1);
});

test('the air is white in the light of the hour: no colour of soil is written into it, and nothing else flies',()=>{
  const {draw,blow}=rig();
  let i=blow(50);
  const [command]=draw(),u=command.uniformMap,noon={...u.u_sky()},shader=command.shaderProgram.fragmentShaderSource.sources.join('');
  assert.deepEqual([noon.x,noon.y,noon.z],[...look().tones.horizon].slice(0,3));
  const night=lookParameters({weather:'clear',time:'night',quality:'high'});
  blow(1,{},night,i);assert.ok(draw().length);
  assert.ok(Math.max(u.u_sky().x,u.u_sky().y,u.u_sky().z)<Math.max(noon.x,noon.y,noon.z),'darker at night');
  // Every fixed colour of the shader would be three different numbers.
  for(const [,r,g,b] of shader.matchAll(/vec3\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/g))
    assert.ok(r===g&&g===b,`a colour of its own: ${r}, ${g}, ${b}`);
  assert.doesNotMatch(shader+command.shaderProgram.vertexShaderSource.sources.join(''),/leaf|petal|soil_colour/);
});

test('it is weaker while the aircraft stands on its gear, stands still with the flight, and goes when the rotors stop',()=>{
  assert.ok(washOf(1,true)<.5*washOf(1,false));
  assert.equal(washOf(undefined,false),0);
  const {dust,blow,model}=rig();
  let i=blow(60);const clock=dust.clock,force=dust.force;
  i=blow(20,{held:true},look(),i);
  assert.equal(dust.clock,clock);assert.equal(dust.force,force);
  model.customShader.uniforms.u_rotorExposure.value={x:0,y:0,z:0,w:0};
  blow(1,{},look(),i);
  assert.equal(dust.force,0);
});

test('an idle aircraft does not scan the decks for a plume that cannot exist',()=>{
  const {C,blow,draw}=rig({spin:0});
  let reads=0;
  const get=C.Matrix4.getTranslation;
  C.Matrix4.getTranslation=(m,out)=>{reads++;return get(m,out);};
  blow(30,{standing:true});
  assert.equal(reads,0);assert.deepEqual(draw(),[]);
});

test('touchdown stops emitting grains and lets only the suspended dust drift out',()=>{
  const {dust,model,blow,draw,made}=rig({height:.1});
  let i=blow(55);
  const first=draw()[0],force=dust.force;
  model.customShader.uniforms.u_rotorExposure.value={x:0,y:0,z:0,w:0};
  i=blow(1,{standing:true},look(),i);
  assert.equal(draw()[0],first);
  assert.ok(dust.force<force&&dust.force>.8*force);
  const elapsed=first.uniformMap.u_settling();
  assert.ok(elapsed>0);
  i=blow(8,{standing:true,held:true},look(),i);
  assert.equal(first.uniformMap.u_settling(),elapsed);
  i=blow(9,{standing:true},look(),i);
  assert.ok(first.uniformMap.u_settling()>.3&&dust.force>0&&dust.force<force*.5);
  i=blow(34,{standing:true},look(),i);
  assert.equal(dust.force,0);assert.deepEqual(draw(),[]);assert.equal(made(),1);
  model.customShader.uniforms.u_rotorExposure.value.x=1;
  i=blow(18,{},look(),i);assert.equal(draw()[0].uniformMap.u_settling(),0);
  model.customShader.uniforms.u_rotorExposure.value.x=0;
  blow(60,{standing:true},look('rain'),i);
  assert.equal(dust.force,0);assert.deepEqual(draw(),[]);
});

test('a type without blur meshes blows as well: the speed is read from its blades',()=>{
  const {dust,decks,model}=rig();
  model.customShader=undefined;
  const rotors={angle:0},run=(pictures,rate,from)=>{for(let i=from;i<from+pictures;i++){
    rotors.angle=(rotors.angle+rate*.04)%(2*Math.PI);dust.update({model,rotors},decks,look(),1000+i*40);}return from+pictures;};
  let i=run(80,75,0);
  assert.ok(dust.force>.5,'at flight speed');
  i=run(80,6,i);
  assert.ok(dust.force<.05,'idling on the deck');
  dust.rest();run(30,0,i);
  assert.equal(dust.force,0);
});

test('a phone and a lean display draw a handful, out of the same buffer',()=>{
  const phone=rig({handheld:true});phone.blow(60);
  assert.equal(phone.draw()[0].count,64*6);
  const {dust,draw,blow,made,gone}=rig();
  let i=blow(60);draw();i=blow(1,{lean:true},look(),i);
  const [command]=draw();
  assert.equal(command.count,64*6);assert.ok(64<DUST_QUADS/4);assert.ok(command.offset+command.count<=DUST_QUADS*6);
  assert.equal(made(),1);
  dust.destroy();assert.equal(gone(),2);
});

test('a busy flight keeps all four fans with a fading outer budget in the same draw',()=>{
  const {draw,blow,made}=rig();
  let i=blow(40,{detail:1});
  const cmd=draw()[0];
  assert.equal(cmd.count,6*DUST_QUADS);
  i=blow(1,{detail:.46},look(),i);
  draw();
  const mid=cmd.count;
  assert.ok(mid>6*96&&mid<6*DUST_QUADS);
  i=blow(1,{detail:0},look(),i);draw();
  assert.equal(cmd.count,6*96);
  assert.equal(made(),1);
});

test('dust starts at the downwash on the pavement and narrows as rotors tilt out of lift',()=>{
  const {blow,draw,made,dust}=rig();
  const disks=[{east:3,north:-4,r:1.4,visibility:1,driftE:4,driftN:-2},null,
    {east:-4,north:3,r:1.3,visibility:.4,driftE:4,driftN:-2},null];
  let i=blow(30,{disks});
  const [command]=draw(),u=command.uniformMap;
  assert.equal(typeof u.u_jets,'function');
  assert.deepEqual(u.u_jets()[0],{x:3,y:-4,z:1.4,w:1});
  assert.deepEqual(u.u_jets()[2],{x:-4,y:3,z:1.3,w:.4});
  assert.equal(u.u_jets()[1].w,0);
  const vertex=command.shaderProgram.vertexShaderSource.sources.join('');
  assert.match(vertex,/at\.xy\s*\+=\s*jet\.xy\s*\+\s*way\s*\*\s*\(\s*jet\.z/,'each fan spreads from its own rotor footprint');
  assert.ok(u.u_blow().z>0&&u.u_blow().w<0);
  assert.ok(command.count>64*6);
  assert.equal('u_leaf' in u,false,'seasonal debris never enters the airfield draw');
  const jet=u.u_jets()[0];
  i=blow(1,{disks},look('clear','autumn'),i);
  assert.equal(draw()[0].uniformMap.u_jets()[0],jet,'reuse the uniform and the buffer in every season');
  assert.equal(made(),1);
  blow(1,{disks:[null,null,null,null]},look(),i);
  assert.equal(draw().length,0);assert.equal(dust.force,0);
});

test('a field with its own measured ground height can lift fine dust without a vertiport',()=>{
  const {blow,decks,draw,dust}=rig();
  decks.clear();
  let i=blow(50,{fieldHeight:1.5});
  assert.equal(draw().length,1);
  assert.equal(dust.under.z,-7.5);
  i=blow(1,{fieldHeight:1.5},look('rain'),i);assert.equal(draw().length,1,'the wet ground of a field as well');
  i=blow(1,{fieldHeight:25},look(),i);assert.equal(draw().length,0);
  i=blow(1,{fieldHeight:NaN},look(),i);assert.equal(draw().length,0);
  i=blow(10,{fieldHeight:4},look(),i);assert.ok(dust.force>0);
  blow(1,{},look(),i);assert.equal(draw().length,0);
});

test('dust settles before the aircraft leaves the deck and another model cannot inherit the plume',()=>{
  const {model,dust,decks,blow,draw}=rig();
  const i=blow(60);assert.ok(dust.force>.65);draw();
  const ground=model.modelMatrix[12]-2;
  model.modelMatrix[12]=ground+7.95;
  blow(1,{},look(),i);assert.equal(draw().length,0);
  model.modelMatrix[12]=ground+2;
  const j=blow(40,{},look(),i+1);draw();
  dust.update({model:{...model}},decks,look(),1000+j*40);
  assert.equal(draw().length,0);
});

test('measured RPM drives the speed, density and reach of the plume even with fully blurred blades',()=>{
  const {dust,blow,draw}=rig({spin:1});
  const state={rotor_radps:0},disks=[{east:0,north:0,visibility:1,r:1.17}];
  let i=blow(40,{shaft:shaftShare(state,null,disks)});
  assert.equal(dust.force,0);
  let prev=0,clock=0,step=0;
  for(const speed of [37,52,70,96]){
    state.rotor_radps=speed;
    const shaft=shaftShare(state,null,disks);
    i=blow(50,{shaft},look(),i);
    const lift=draw()[0].uniformMap.u_lift();
    assert.ok(Math.abs(lift.z-shaft)<.01);
    assert.ok(dust.force>prev&&dust.clock-clock>step);
    prev=dust.force;step=dust.clock-clock;clock=dust.clock;
  }
  assert.equal(shaftShare({rotors_rpm:[350,600,590,10]},{hover_rpm:1200},disks),.5);
  assert.equal(shaftShare({rotor_radps:0},null,[null,{radps:50,r:1.17}]),.5,'a fresh pilot observation beats a stale map value');
  assert.equal(shaftShare({},null,null),null);
});

test('the air follows the thrust of a measured shaft, on its gear as in the hover, and nothing is left at rest',()=>{
  assert.equal(blowOf(0),0);assert.equal(blowOf(.1),0);assert.equal(blowOf(null),0);assert.equal(blowOf(1),1);
  const half=blowOf(.5),most=blowOf(.9);
  assert.ok(half>.2&&half<.3&&most>.85,'a quarter of the thrust at half the speed');
  const disks=[{east:0,north:0,visibility:1,r:1.17}],of=(shaft,standing)=>{const {dust,blow}=rig({height:.2});blow(90,{shaft,standing,disks});return dust.force;};
  assert.ok(Math.abs(of(.9,true)-of(.9,false))<1e-9,'the run-up on the pad is not held back');
  assert.ok(of(.9,true)>2.5*of(.5,true));
});

test('a small rotor blows a small ring and a large aircraft a wide one',()=>{
  const size=(n,r)=>{const {draw,blow}=rig();
    blow(40,{disks:Array.from({length:n},(_,i)=>({east:i,north:0,visibility:1,r}))});return draw()[0].uniformMap.u_lift().w;};
  const drone=size(4,.13),kp2a=size(4,1.17),joby=size(6,1.45);
  assert.ok(drone<.15&&Math.abs(kp2a-1)<.01&&joby>1.4&&joby<=1.7);
  // While its rotors stop being drawn the size of an aircraft stays what it was.
  const {dust,blow}=rig(),disks=[{east:0,north:0,visibility:1,r:1.17}];
  const i=blow(20,{disks}),was=dust.lift.w;blow(1,{disks:[{...disks[0],visibility:0}]},look(),i);
  assert.equal(dust.lift.w,was);
});

test('wide airframes keep all working footprints, loose ground thickens the plume only off a paved deck',()=>{
  const {blow,draw,decks}=rig(),disks=Array.from({length:18},(_,i)=>({visibility:i>14?.98:0,east:i,north:0,r:.9}));
  let i=blow(35,{disks,loose:true});
  const u=draw()[0].uniformMap;
  assert.equal(u.u_lift().x,18);
  assert.equal(u.u_lift().y,0);
  assert.equal(u.u_jets()[17].x,17);
  assert.equal(u.u_jets()[17].w,.98);
  assert.equal(u.u_jets()[0].w,0);
  i=blow(2,{disks,lean:true},look(),i);
  assert.equal(draw()[0].count,64*6,'an 18-rotor type keeps all of them in the low detail pass');
  decks.clear();
  i=blow(8,{disks,fieldHeight:2,loose:true},look(),i);
  assert.equal(draw()[0].uniformMap.u_lift().y,1);
  blow(8,{disks,fieldHeight:2,loose:false},look(),i);
  assert.equal(draw()[0].uniformMap.u_lift().y,0);
});

test('the airflow of a flight carries it, also while the aircraft hovers',()=>{
  const {C,scene,decks,model}=rig(),flow=new FlightAirflow(C,scene);
  const p=look();
  for(let i=0;i<60;i++)flow.present({kind:'vertical',airborne:true,speed_mps:0,heading_deg:0},p,1000+i*40,{source:'a',seconds:i*.04,rig:{model},decks});
  assert.ok(flow.dust.force>.5&&!flow.primitive,'dust, and no mist in clear air');
  flow.rest();
  assert.equal(flow.dust.force,0);
});
