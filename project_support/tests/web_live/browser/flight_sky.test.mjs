import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {FlightSky,brightStars,starExposure} from '../../../../digital_twin/visualization/web/flight_sky.js';
import {atmosphereShader} from '../../../../digital_twin/visualization/web/atmosphere_pass.js';
import {lookParameters} from '../../../../digital_twin/visualization/web/scene_look.js';
import {loadStarCatalog} from '../../../../digital_twin/visualization/web/star_field.js';
const file=new URL('../../../../digital_twin/visualization/web/bright_star_catalog.json',import.meta.url);
const load=()=>loadStarCatalog(async()=>({ok:true,json:async()=>JSON.parse(readFileSync(file,'utf8'))}));
const look=(time='night',weather='clear')=>lookParameters({time,weather,style:'realistic'});
const flush=()=>new Promise(r=>setImmediate(r));

test('flight uses the bright subset of the packaged sky. Unit directions, magnitude and colour are retained',async()=>{
  const cat=await load(),selected=brightStars(cat.vertices);
  assert.ok(selected.length/5>530&&selected.length/5<1500);
  assert.deepEqual(selected.slice(0,5),cat.vertices.slice(0,5));
  for(let i=0;i<selected.length;i+=5){
    assert.ok(Math.abs(Math.hypot(...selected.slice(i,i+3))-1)<.00001);
    assert.ok(selected[i+3]<=4.61);
    assert.ok(Number.isFinite(selected[i+4]));
  }
  assert.ok(starExposure(look())>starExposure(look('night','haze')));
  for(const t of ['sunset','morning','noon','afternoon'])assert.equal(starExposure(look(t)),0);
  for(const w of ['fog','rain','snow','cloudy'])assert.equal(starExposure(look('night',w)),0);
});

function harness(){
  const home={original:true},events=[],scene={skyBox:home,skyAtmosphere:{show:true},context:{defaultTexture:{}},requestRender(){events.push('render');}};
  const requests=[];
  const promise=name=>new Promise((ok,fail)=>requests.push({name,ok,fail}));
  const C={Cartesian4:class{}};
  const sky=new FlightSky(C,scene,{loadStars:()=>promise('stars'),loadMoon:()=>promise('moon'),
    createStars:()=>({destroy(){events.push('release light');}}),
    createMoon:()=>({name:'surface',destroy(){events.push('release surface');}})});
  const at=(p=look(),enabled=true)=>sky.apply(p,enabled);
  return {home,events,scene,sky,requests,at};
}
test('night shares one set of resources and restores the previous scene owner when the look changes',async()=>{
  const {home,scene,events,requests,sky,at}=harness();
  at(look('noon'));at(look('night','snow'));at(look(),false);await flush();
  assert.equal(requests.length,0);
  at();at();await flush();
  assert.equal(scene.skyBox,home);
  assert.equal(requests.length,2);
  requests.forEach(p=>p.ok({}));await flush();at();
  const field=scene.skyBox;
  assert.notEqual(field,home);
  assert.equal(scene.skyAtmosphere.show,false);
  assert.equal(sky.uniforms.u_lunarMap().name,'surface');
  at(look('noon'));assert.equal(scene.skyBox,home);assert.equal(scene.skyAtmosphere.show,true);
  at();assert.equal(scene.skyBox,field);
  at(look('night','fog'));assert.equal(scene.skyBox,home);
  at();at(look(),false);assert.equal(scene.skyBox,home);
  assert.equal(requests.length,2);
  sky.clear();sky.clear();assert.equal(scene.skyBox,home);
  assert.equal(events.filter(s=>s.startsWith('release')).length,2);
  assert.equal(sky.uniforms.u_lunarMap(),scene.context.defaultTexture);
});
test('no stale request can replace another viewer or resurrect a texture after teardown',async()=>{
  const {home,scene,events,requests,sky,at}=harness();
  at();await flush();sky.clear();
  const closed=[];
  requests.forEach(r=>r.ok({close:()=>closed.push(r.name)}));await flush();
  assert.deepEqual(closed,['moon']);assert.equal(scene.skyBox,home);
  assert.equal(events.filter(s=>s.startsWith('release')).length,0);
  at();await flush();requests.slice(2).forEach(r=>r.fail(new Error('absent')));await flush();
  at();await flush();assert.equal(requests.length,4);
  assert.equal(scene.skyBox,home);assert.equal(sky.uniforms.u_lunarMap(),scene.context.defaultTexture);
  sky.clear();at();await flush();requests.slice(4).forEach(p=>p.ok({}));await flush();at();
  const other={};
  scene.skyBox=other;scene.skyAtmosphere.show=false;
  sky.clear();assert.equal(scene.skyBox,other);assert.equal(scene.skyAtmosphere.show,false);
});
test('only the operations sky contains the celestial optics. The cloud and atmosphere cover the discs, then glass',()=>{
  const main=atmosphereShader({streets:true});
  const draw=main.indexOf('sky=flightSky(');
  assert.ok(draw>0&&draw<main.indexOf('sky=mix(sky,cloud,cover)'));
  assert.ok(main.indexOf('sky=mix(sky,cloud,cover)')<main.indexOf('color=foreground.rgb'));
  assert.match(main,/texture\(u_lunarMap/);
  assert.match(main,/czm_projection\[1\]\[1\]/);
  assert.doesNotMatch(atmosphereShader(),/u_lunarMap|vec3 flightSky\(/);
});
