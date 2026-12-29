import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseLamps,rasterLamps,streetPatch,FRONT} from '../../../visualization/web/night_road_raster.js';
import {beaconPlaces,beaconMesh,BEACON_FROM_M} from '../../../visualization/web/tower_beacons.js';
import {STREET_GLSL} from '../../../visualization/web/night_street_shader.js';

const data=async path=>{const b=await readFile(new URL('../../../models/visual_assets/environment/'+path,import.meta.url));
  return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);};
const light=pixels=>{let n=0;for(let i=0;i<pixels.length;i+=4)n+=(pixels[i]/255)**2+(pixels[i+1]/255)**2;return n/(pixels.length/4);};

test('the lights beside the streets add to those of the streets, and without them the streets stay as they are',async()=>{
  const streets=parseLamps(await data('street_lights/capital.bin')),beside=parseLamps(await data('night_lights/capital.bin'));
  assert.deepEqual([streets.cols,streets.rows,streets.longitude,streets.latitude],[beside.cols,beside.rows,beside.longitude,beside.latitude]);
  const patch=streetPatch('district',0,0),alone=rasterLamps(streets,patch),both=rasterLamps(streets,patch,null,beside);
  assert.deepEqual(rasterLamps(streets,patch,null,null),alone);
  assert.ok(light(both)>1.15*light(alone),'courts, parks and shops carry light of their own');
  assert.ok(both.every((v,i)=>v>=alone[i]));
});
test('neither a shop front nor a high mast stands in the street as a lamp post',async()=>{
  const streets=parseLamps(await data('street_lights/capital.bin')),beside=parseLamps(await data('night_lights/capital.bin'));
  const posts=[],all=[];
  rasterLamps(streets,streetPatch('near',0,0),posts);
  rasterLamps(streets,streetPatch('near',0,0),all,beside);
  assert.ok(all.length>=posts.length);
  for(let i=2;i<all.length;i+=3)assert.ok(all[i]<FRONT);
  for(let i=posts.length+2;i<all.length;i+=3)assert.notEqual(all[i]&3,3);
});
test('high towers carry a red lamp on two opposite corners, lower ones none',()=>{
  const row=(h,style='home')=>[7,127,37.55,h,40,20,30,style,0];
  const data={region:'capital',sites:[row(BEACON_FROM_M-1),row(200),row(236,'namsan')]};
  const places=beaconPlaces(data);
  assert.equal(places.length,2);
  assert.ok(Math.abs(Math.hypot(...[0,1,2].map(i=>places[0][i]-places[1][i]))-Math.hypot(37.6,17.6))<.01);
  const mesh=beaconMesh(places);
  assert.equal(mesh.indices.length,12);assert.equal(Math.max(...mesh.indices),7);assert.equal(mesh.positions.length,24);
});
test('the lamps of the city are amber and white, never blue, and walls and crowns take their light by height',()=>{
  const value=name=>new RegExp(name+'=vec3\\(([\\d.,]+)\\)').exec(STREET_GLSL)[1].split(',').map(Number);
  for(const name of ['AMBER','WHITE']){const [r,g,b]=value(name);assert.ok(r>g&&g>b);}
  assert.match(STREET_GLSL,/standingAt\(delta\)/);
  assert.match(STREET_GLSL,/upright/);assert.match(STREET_GLSL,/crown/);
});
