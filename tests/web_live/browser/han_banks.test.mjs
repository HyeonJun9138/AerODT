// The Han's shoreline as the studio's still picture reads it (visualization/web/han_banks.js). The live map has
// a map of all open water, water_field.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bankOffset,decodeBanks} from '../../../visualization/web/han_banks.js';
import {siteFrame} from '../../../visualization/web/skyline_mesh.js';

const url=new URL('../../../models/visual_assets/environment/street_lights/han_banks.bin',import.meta.url);
const file=readFileSync(url);
const buffer=file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength);
const point=(x,y,h)=>{const [a,b,c]=siteFrame(x,y,h).point;return {x:a,y:b,z:c};};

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
