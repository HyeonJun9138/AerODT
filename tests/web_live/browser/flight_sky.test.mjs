import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {FlightSky,brightStars,starExposure,starRim} from '../../../visualization/web/flight_sky.js';
import {atmosphereShader} from '../../../visualization/web/atmosphere_pass.js';
import {lookParameters} from '../../../visualization/web/scene_look.js';
import {loadStarCatalog} from '../../../visualization/web/star_field.js';
const file=new URL('../../../visualization/web/bright_star_catalog.json',import.meta.url);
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
  assert.equal(field.aerodtStars,true,'the pass that hides the engine\'s sky knows them by this');
  assert.equal(scene.skyAtmosphere.show,true,'which is that pass\'s to hide (atmosphere_pass.js coverSky)');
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
test('above the air of the city the stars reach down to the edge of the Earth, and no deck hides them',()=>{
  const city=starRim(300),airliner=starRim(26000),orbit=starRim(320000);
  assert.deepEqual([city.free,city.from,city.to],[0,.035,.49]);
  assert.equal(airliner.free,1);assert.ok(airliner.from<-.05&&airliner.to<.1&&orbit.from<airliner.from);
  // From the ground up without a step.
  for(let h=0,last=starRim(0);h<20000;h+=100){const now=starRim(h);assert.ok(Math.abs(now.from-last.from)<.01&&Math.abs(now.to-last.to)<.02,`${h} m`);last=now;}
  const {sky}=harness();
  sky.apply(look('night','cloudy'),true,300);assert.equal(sky.climate.y,0);
  sky.apply(look('night','cloudy'),true,26000);assert.equal(sky.climate.y,1);assert.equal(sky.climate.x,0);
  sky.apply(look('noon'),true,26000);assert.equal(sky.climate.y,0);
  sky.clear();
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
test('every viewer has the same sky. The high ice, then the clouds cover the discs and the stars, then glass',()=>{
  for(const streets of [false,true]){
    const text=atmosphereShader({streets}),main=text.slice(text.lastIndexOf('void main('));
    const draw=main.indexOf('sky=flightSky('),ice=main.indexOf('sky=mix(sky,iceColor(),seen.b)'),cloud=main.indexOf('sky=mix(sky,cloud,seen.a*(1.-.66*distanceVeil))');
    assert.ok(draw>0&&draw<ice&&ice<cloud);
    assert.ok(cloud<main.indexOf('color=foreground.rgb'));
    assert.match(text,/textureLod\(u_lunarMap,uv,0\.\)/);
    assert.match(text,/czm_projection\[1\]\[1\]/);
  }
});
