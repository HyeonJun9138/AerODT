import test from 'node:test';
import assert from 'node:assert/strict';
import {DUST_QUADS,RotorDust,washOf} from '../../../visualization/web/rotor_dust.js';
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
    Pass:{TRANSLUCENT:9},PrimitiveType:{TRIANGLES:4},BlendingState:{},BufferUsage:{},ComponentDatatype:{},RenderState:{fromCache:s=>s},ShaderSource:class{},
    Buffer:{createVertexBuffer:()=>{made++;return {};}},VertexArray:class{destroy(){gone++;}},ShaderProgram:{fromCache:()=>({destroy:()=>gone++})},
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

test('no dust in cruise, over open ground, with rotors at rest, in rain, far away or where motion is not wanted',()=>{
  for(const [name,options,p,step] of [['high',{height:30}],['far',{away:200}],['still rotors',{spin:.1}],
    ['rain',{},look('rain')],['snow',{},look('snow')],['reduced motion',{},look(),{still:true}]]){
    const {dust,draw,blow,made}=rig(options);
    blow(40,step,p);
    assert.equal(draw().length,0,name);assert.equal(made(),0,name);assert.equal(dust.force,0,name);
  }
  const {dust,decks,blow}=rig();decks.clear();blow(40);
  assert.equal(dust.force,0,'away from the decks');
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
  assert.equal(phone.draw()[0].count,12*6);
  const {dust,draw,blow,made,gone}=rig();
  let i=blow(60);draw();i=blow(1,{lean:true},look(),i);
  const [command]=draw();
  assert.equal(command.count,8*6);assert.ok(command.offset+command.count<=DUST_QUADS*6);
  assert.equal(made(),1);
  dust.destroy();assert.equal(gone(),2);
});

test('the airflow of a flight carries it, also while the aircraft hovers',()=>{
  const {C,scene,decks,model}=rig(),flow=new FlightAirflow(C,scene);
  const p=look();
  for(let i=0;i<60;i++)flow.present({kind:'vertical',airborne:true,speed_mps:0,heading_deg:0},p,1000+i*40,{source:'a',seconds:i*.04,rig:{model},decks});
  assert.ok(flow.dust.force>.5&&!flow.primitive,'dust, and no mist in clear air');
  flow.rest();
  assert.equal(flow.dust.force,0);
});
