import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {HanBanks,bankOffset,decodeBanks} from '../../../visualization/web/han_banks.js';
import {siteFrame} from '../../../visualization/web/skyline_mesh.js';
import {HAN_CENTRES_M,RIVER_LIGHT_GLSL} from '../../../visualization/web/river_surface.js';
import {STREET_GLSL} from '../../../visualization/web/night_street_shader.js';

const url=new URL('../../../models/visual_assets/environment/street_lights/han_banks.bin',import.meta.url);
const file=readFileSync(url);
const buffer=file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength);
const point=(x,y,h)=>{const [a,b,c]=siteFrame(x,y,h).point;return {x:a,y:b,z:c};};
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('the westward current bends along the mapped Han, including the islands and bends near Jamsil',()=>{
  const raw=decodeBanks(buffer),centres=[];
  // Across each 250 m section, omit the bank fringe to follow the channel.
  for(let km=-19;km<=19;km++){
    let sum=0,count=0;
    for(let i=-10;i<10;i++)for(let y=0;y<1280;y++){
      if(raw[y*3072+1536+80*km+i]<=185)continue;
      count++;sum+=y;
    }
    assert.ok(count>0);
    centres.push(Math.round((sum/count-640)*12.5));
  }
  assert.deepEqual(HAN_CENTRES_M,centres);
  assert.match(RIVER_LIGHT_GLSL,/if\(flowingHan>\.001&&pixel<14\.\)/);
  assert.match(RIVER_LIGHT_GLSL,/vec2\(position\.x\+time\*\.74,position\.y-bend\.x\)/);
  assert.match(RIVER_LIGHT_GLSL,/rough=clamp\(rough\+reach/);
});

test('the channel behind Bamseom remains open even where the coarse flat-water survey has no support',()=>{
  const raw=decodeBanks(buffer),p={};
  // A camera over Yeouido at 300 m. Each point had a valid ground sample,
  // green=0 and no visible structure. The high-resolution mask says water.
  for(const [lon,lat] of [[126.92602,37.54344],[126.92685,37.54253],[126.92897,37.54164],[126.92984,37.54115]]){
    bankOffset(point(lon,lat,0),p);
    assert.equal(raw[Math.floor(p.y/12.5+640)*3072+Math.floor(p.x/12.5+1536)],255);
  }
  const gate=STREET_GLSL.slice(STREET_GLSL.indexOf('if(told.g<.015)'),STREET_GLSL.indexOf('float wet=bankCoverage'));
  assert.match(gate,/u_bankEye.z<=0\.\|\|ground< -999\.\|\|altitude>33\.5/);
  assert.match(gate,/above=altitude-min\(ground,28\.3\);/);
  assert.match(gate,/if\(above>5\.2\)return/);
});

test('the display mask adds the northbound Tancheon below the elevated roads at Jamsil',()=>{
  const file=readFileSync(new URL('seoul_banks.bin',url));
  const pixels=decodeBanks(file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength)),p={};
  const cell=(lon,lat)=>{
    bankOffset(point(lon,lat,0),p);
    return pixels[Math.floor(p.y/12.5+640)*3072+Math.floor(p.x/12.5+1536)];
  };
  assert.ok(cell(127.06835,37.51222)>180);
  assert.ok(cell(127.06794,37.51435)>180);
  assert.ok(cell(127.06951,37.51389)<100);
  assert.match(RIVER_LIGHT_GLSL,/if\(tancheonArm>\.5\)/);
  assert.match(RIVER_LIGHT_GLSL,/-dot\(reachM,current\)\+time\*\.56/);
});

test('the compressed bank has a fixed maximum, verifies its payload, and agrees with the WGS84 tangent frame',()=>{
  const raw=decodeBanks(buffer);
  assert.equal(raw.length,3072*1280);
  const here={};
  const sample=(x,y)=>{
    bankOffset(point(x,y,0),here);
    return raw[Math.floor(here.y/12.5+640)*3072+Math.floor(here.x/12.5+1536)];
  };
  assert.ok(sample(126.928,37.534)>200);
  assert.ok(sample(126.924,37.524)<4);
  assert.ok(sample(126.97,37.5178)<46);
  assert.ok(sample(127.09,37.524)>228);
  bankOffset(point(127,37.56,390),here);assert.ok(Math.hypot(here.x,here.y)<.00001);
  assert.throws(()=>decodeBanks(buffer.slice(0,10)));
  assert.throws(()=>decodeBanks(buffer.slice(0,-2)));
  for(const i of [0,6,17,32,56,buffer.byteLength-1]){
    const bad=buffer.slice();new Uint8Array(bad)[i]^=17;
    assert.throws(()=>decodeBanks(bad));
  }
});

function harness(){
  const calls=[],loaded=[],credits=new Set(),disposed=[];
  const C={Cartesian3:class{constructor(){this.x=this.y=this.z=0;}},Credit:class{constructor(txt){this.html=txt;}}};
  const scene={camera:{positionWC:point(126.929,37.534,211)},requestRender(){},context:{defaultTexture:{}},
    frameState:{creditDisplay:{addStaticCredit:c=>credits.add(c),removeStaticCredit:c=>credits.delete(c)}}};
  const banks=new HanBanks(C,scene,{
    load:signal=>new Promise((resolve,reject)=>calls.push({signal,resolve,reject})),
    create:pixels=>{loaded.push(pixels.length);return {destroy(){disposed.push(1);}};},
  });
  return {scene,banks,credits,calls,loaded,disposed};
}

test('the shoreline follows the drawn eye even after an orbit changes the pre-update pose',()=>{
  const {scene,banks}=harness();
  banks.update(10,false);
  scene.camera.positionWC=point(127.01,37.52,81);
  const expected={z:0};
  bankOffset(scene.camera.positionWC,expected);
  assert.deepEqual({...banks.uniforms.u_bankEye()},expected);
});

test('one texture is shared across day and night. A stale survey never replaces the active map',async()=>{
  const {scene,banks,credits,calls,loaded,disposed}=harness();
  banks.update(0,false);assert.equal(calls.length,0);
  banks.update(60,true);banks.update(88,true);assert.equal(calls.length,1);
  calls[0].resolve(buffer);await flush();
  banks.update(150,true);banks.update(976,true);
  assert.deepEqual(loaded,[3072*1280]);assert.equal(credits.size,1);
  assert.equal(banks.uniforms.u_bankEye().z,1);
  const image=banks.uniforms.u_bankDistances();
  scene.camera.positionWC=point(127.09,37.524,230);banks.update(1000,true);
  assert.equal(banks.uniforms.u_bankDistances(),image);assert.equal(calls.length,1);
  scene.camera.positionWC=point(129.2,35.5,110);banks.update(1200,true);
  assert.equal(banks.uniforms.u_bankEye().z,0);
  assert.equal(banks.uniforms.u_bankDistances(),scene.context.defaultTexture);
  assert.equal(credits.size,0);assert.equal(disposed.length,1);
  scene.camera.positionWC=point(127,37.525,375);banks.update(1500,true);
  banks.clear();calls[1].resolve(buffer);await flush();banks.clear();
  assert.ok(calls[1].signal.aborted);assert.equal(disposed.length,1);
  assert.equal(loaded.length,1);
});
test('an unreadable or truncated shore mask keeps the original river with no request loop',async()=>{
  const {banks,calls,credits}=harness();
  banks.update(0,true);calls[0].resolve(buffer.slice(0,37));await flush();
  for(let i=0;i<100;i++)banks.update(10+i*10,true);
  assert.equal(calls.length,1);assert.equal(credits.size,0);assert.equal(banks.uniforms.u_bankEye().z,0);
  banks.clear();
});
