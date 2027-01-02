import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EntityScene} from '../../../visualization/web/entity_scene.js';
import {aircraftFinish} from '../../../visualization/web/aircraft_finish.js';
import {snowSeeds} from '../../../visualization/web/snow_spray.js';
import {triangulateSnow,rotorInfluence} from '../../../visualization/web/snow_depth.js';
import {snowProfiles} from '../../../visualization/web/snow_profiles.js';
import {rotorSites} from '../../../visualization/web/snow_sources.js';
import test from 'node:test';
import {SnowCover, showSnow} from '../../../visualization/web/aircraft_snow.js';

const snow={precipitation:{rain:0,snow:.72,wind:[0,0]},look:{station:{temperature_c:-5}}};
const cold={precipitation:{rain:0,snow:0},look:{station:{temperature_c:-5}}};
const rain={precipitation:{rain:1,snow:0},look:{station:{temperature_c:8}}};
const idle={grounded:true,rotor_radps:0};
const dry=cover=>[cover.sheltered,cover.exposed,cover.water,cover.burst];

test('snow settles over time on parked aircraft, with independent histories even on the same apron',()=>{
  const a={},b={},shader=()=>({uniforms:{u_snowCover:{value:{}}}});
  const one=shader(),two=shader();
  showSnow(a,one,0,snow,idle);
  assert.equal(a.snowCover.sheltered,0);
  showSnow(a,one,10,snow,idle);
  const thin=a.snowCover.sheltered;
  assert.ok(thin>.03&&thin<.5);
  showSnow(a,one,80,snow,idle);
  assert.ok(a.snowCover.sheltered>thin&&a.snowCover.sheltered<1);
  showSnow(b,two,80,snow,idle);
  assert.equal(b.snowCover.sheltered,0);
  const kept=dry(a.snowCover);
  showSnow(a,two,80,snow,idle);
  assert.deepEqual(two.uniforms.u_snowCover.value,one.uniforms.u_snowCover.value);
  showSnow(a,two,90,snow,{...idle,paused:true});
  assert.deepEqual(dry(a.snowCover),kept);
  showSnow(a,two,2,snow,idle);
  assert.equal(a.snowCover.sheltered,0);
});

test('a rotor first clears the exposed panels and airspeed takes the remainder, even in falling snow',()=>{
  const a=new SnowCover();
  a.step(70,snow,idle);
  const before=a.sheltered;
  a.step(.45,snow,{grounded:true,rotors_rpm:[1200,1200,1200,1200]});
  assert.ok(a.sheltered<before && a.exposed<a.sheltered*.75);
  assert.ok(a.burst>0);
  a.step(4,snow,{speed_mps:43,airborne:true,rotor_radps:0});
  assert.ok(a.exposed<.01&&a.sheltered<.02);
  a.step(3,snow,{speed_mps:43,airborne:true,rotor_radps:0});
  assert.ok(a.burst<.01);
  a.step(20,snow,idle);
  assert.ok(a.sheltered>.08);
});

test('snow outlasts a shower, rain melts it into a wet film and does not throw flakes',()=>{
  const a=new SnowCover();a.step(90,snow,idle);
  const full=a.sheltered;
  a.step(4,cold,idle);assert.ok(a.sheltered>full*.97);
  a.step(9,rain,idle);assert.ok(a.sheltered<full*.45);assert.ok(a.water>.08);assert.equal(a.burst,0);
  a.step(240,{rain:0,snow:0,temperature_c:22},idle);
  assert.ok(a.sheltered<.001&&a.water<.01);
});

test('same simulation time gives the same coating at different playback and frame rates',()=>{
  const run=n=>{
    const a=new SnowCover();
    for(let i=0;i<n;i++)a.step(60/n,snow,idle);
    for(let i=0;i<n;i++)a.step(2/n,snow,{airspeed_mps:12,rotor_radps:68});
    return [a.exposed,a.sheltered];
  };
  const fast=run(10),slow=run(1800);
  for(let i=0;i<fast.length;i++)assert.ok(Math.abs(fast[i]-slow[i])<1e-7);
});

test('gusts remove snow without allowing a parked or paused dry aircraft to spawn a plume',()=>{
  const a=new SnowCover(),gust={...cold,precipitation:{wind:[19,1]}};
  a.step(2,gust,idle);assert.equal(a.burst,0);
  a.step(70,snow,idle);const full=a.exposed;
  a.step(1,gust,idle);assert.ok(a.exposed<full);assert.ok(a.burst>0);
  const kept=dry(a);
  a.step(1,snow,{paused:true});assert.deepEqual(dry(a),kept);
  a.step(NaN,snow,idle);assert.deepEqual(dry(a),kept);
});

test('no frozen plume after a jump through takeoff or a backward seek',()=>{
  const owner={};
  showSnow(owner,null,0,snow,idle);
  const cap=showSnow(owner,null,80,snow,idle);
  showSnow(owner,null,80.5,snow,{speed_mps:28});
  assert.ok(cap.burst>0&&cap.visible);
  showSnow(owner,null,90,snow,{speed_mps:42});
  assert.equal(cap.burst,0);
  assert.equal(cap.visible,false);
  showSnow(owner,null,180,snow,idle);
  assert.ok(cap.visible);
  showSnow(owner,null,0,cold,idle);
  assert.ok(!cap.visible && !owner.snowCover.visible);
});

test('one warm skip and many short frames leave the same meltwater',()=>{
  const wet=n=>{
    const c=new SnowCover();
    for(let i=0;i<n;i++)c.step(60/n,snow,idle);
    for(let i=0;i<n;i++)c.step(9/n,rain,idle);
    return c.water;
  };
  assert.ok(Math.abs(wet(1)-wet(300))<1e-6);
});

test('recorded and synthetic traffic use independent clocks, fallbacks and near/far coats',()=>{
  const ctx={viewer:{scene:{aerodtAtmosphere:{shown:snow}}},samples:{renderTime:()=>NaN}};
  const parked={entity_id:'a',state_time:3,kind:'uam',flight_phase:'parked',monitor_replay:true};
  const a={entity:parked,lod:'billboard',billboard:{layer:{}}};
  const b={entity:{...parked,entity_id:'b',flight_phase:'cruise'},lod:'hidden'};
  for(const item of [a,b])EntityScene.prototype.updateCoating.call(ctx,item);
  for(const item of [a,b]){item.entity.state_time=60;EntityScene.prototype.updateCoating.call(ctx,item);}
  assert.equal(a.billboard.snowCover,a.snowCover);
  assert.ok(a.snowCover.mean>.5);
  assert.equal(b.snowCover.mean,0);
  a.lod='model';
  const value={};
  a.model={customShader:{uniforms:{u_snowCover:{value}}}};
  EntityScene.prototype.updateCoating.call(ctx,a);
  assert.equal(value.x,a.snowCover.sheltered);
  ctx.manualSample=()=>({time_s:61,rotors_rpm:[1320,1320]});
  EntityScene.prototype.updateCoating.call(ctx,a);
  assert.ok(a.snowCover.burst>0&&value.y<value.x);
});

test('studio and cutout hide the coating without losing outdoor history',()=>{
  const paint={name:'Airliner body',isMeshStandardMaterial:true};
  const finish=aircraftFinish({traverse:visit=>visit({isMesh:true,material:paint})});
  const shader={vertexShader:'#include <begin_vertex>',fragmentShader:'#include <lights_physical_fragment>',uniforms:{}};
  paint.onBeforeCompile(shader);
  assert.match(shader.vertexShader,/v_aircraftMC = position/);
  const layer=shader.uniforms.u_snowCover.value;
  finish({snow:1},50,{rpm:0,ground:true});
  const x=layer.x;
  assert.ok(x>.5);
  finish({studio:true},50,{rpm:1});
  assert.equal(layer.x,0);
  finish({snow:1},0);
  assert.equal(layer.x,x);
  finish({snow:1},.5,{rpm:.9,ground:false});
  assert.ok(layer.y<layer.x && finish.cover.burst>0);
});

test('air-relative flow clears a fixed wing without a rotor and tilted drives retain less downwash',()=>{
  const cover=new SnowCover();
  cover.step(30,snow,idle);
  cover.step(.1,snow,{rotors_rpm:[1250],vdt:{tilt_from_vertical_deg:[90,90]}});
  assert.ok(cover.wash<.5);
  cover.step(.1,cold,{rotors_rpm:[1250],tilt_deg:0});
  assert.equal(cover.wash,1);
  cover.step(5,cold,{velocity_ecef_mps:[-40,15,1]});
  assert.equal(cover.mean,0);
  cover.step(5,snow,{north_m:0,east_m:1});
  cover.step(.25,snow,{north_m:0,east_m:10});
  assert.ok(cover.burst>0);
});

test('all gallery aircraft have sampled roofs with valid triangles and fewer mobile particles',()=>{
  const entries=JSON.parse(readFileSync(new URL('../../../models/visual_assets/gallery_index.json',import.meta.url))).assets;
  const aircraft=entries.filter(e=>e.category.startsWith('aircraft/')&&e.group!=='facility');
  assert.deepEqual(Object.keys(snowProfiles).sort(),aircraft.map(e=>e.id).sort());
  for(const {id} of aircraft){
    const mesh=triangulateSnow(snowProfiles[id],rotorSites[id]);
    assert.ok(mesh.indices.length>0&&mesh.indices.length%3===0,id);
    assert.ok(mesh.indices.every(i=>i<mesh.vertices.length/4),id);
    assert.ok(mesh.vertices.every(Number.isFinite));
    assert.ok(mesh.reach.every(x=>x>=0&&x<=1));
    assert.ok(mesh.height>0&&mesh.height<=.034);
    const all=snowSeeds(id,false),small=snowSeeds(id,true);
    assert.ok(small.length<all.length&&all.length<=48*7*4);
    assert.deepEqual(small,all.slice(0,small.length));
  }
  assert.equal(rotorSites.kp2a.length,4);
  assert.equal(rotorSites.volocity.length,18);
  assert.equal(snowSeeds('missing',false),null);
});

test('a canopy gap, an abrupt wall or a row wrap never joins two patches',()=>{
  const {indices}=triangulateSnow({n:6,ox:0,oz:0,step:.1,strips:[
    [0,100,100],[3,100,100,100],[6,100,100],[9,100,100,100],[12,4000,4000]]});
  assert.equal(indices.length,18);
  assert.ok(indices.every(i=>i<10));
  assert.equal(rotorInfluence(0,0,[[0,0,500]]),1);
  assert.equal(rotorInfluence(3,0,[[0,0,500]]),0);
});

test('fixed wings shed snow in forward flight without a fictitious lifting disk at the gate',()=>{
  for(const id of ['amvlab_a320','x_57','drone_high_wing']){
    const cap=new SnowCover(id);
    cap.step(70,snow,idle);
    const before=cap.mean;
    cap.step(1,cold,{grounded:true,rpm:1});
    assert.ok(cap.mean>.99*before,id);
    assert.equal(cap.burst,0,id);
    cap.step(.5,cold,{airborne:true,ground_speed_mps:40});
    assert.ok(cap.burst>0,id);
  }
});
