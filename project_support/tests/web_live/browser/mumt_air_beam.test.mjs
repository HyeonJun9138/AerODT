// The EW beam stays on its aircraft: the wedge is drawn each frame from the carrier as drawn
// toward what it jams as drawn (mumt_air_layer.js beamFan / beamWedge, 2026-11-20 user report).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {beamFan,bearingDeg,distanceM} from '../../../../digital_twin/visualization/web/mumt_air_layer.js';

const point=([lon,lat])=>({latitude:lat,longitude:lon});

test('the wedge starts at the aircraft and opens toward the site, just past it',()=>{
  const from={lat:38.0,lon:127.0,alt:6000},aim={lat:38.1,lon:127.1,alt:300};
  const fan=beamFan(from,aim,{half:3,bearing:0,reach:25000});
  assert.deepEqual(fan[0],[127.0,38.0,6000],'the apex is where the carrier is drawn');
  const middle=fan[3],toward=bearingDeg(point(fan[0]),point(middle)),want=bearingDeg(point(fan[0]),{latitude:38.1,longitude:127.1});
  assert.ok(Math.abs(toward-want)<.05,'the centre line points at the site, not the stale status bearing');
  const reach=distanceM(point(fan[0]),point(middle)),gap=distanceM(point(fan[0]),{latitude:38.1,longitude:127.1});
  assert.ok(Math.abs(reach-gap*1.08)<5,'it ends just past the site');
  assert.equal(middle[2],300,'and comes down to the site');
  const edges=[fan[1],fan[5]].map(corner=>bearingDeg(point(fan[0]),point(corner)));
  assert.ok(Math.abs(((edges[1]-edges[0]+540)%360)-180-6)<.05,'the beam is as wide as the status says');
});

test('as the aircraft flies on, the wedge moves with it',()=>{
  const aim={lat:38.1,lon:127.1,alt:300};
  const a=beamFan({lat:38.0,lon:127.0,alt:6000},aim),b=beamFan({lat:38.0,lon:127.02,alt:6000},aim);
  assert.notDeepEqual(a[0],b[0]);
  assert.equal(b[0][0],127.02);
});

test('without a target on the map the status bearing and reach stand; without either, nothing',()=>{
  const fan=beamFan({lat:38,lon:127,alt:5000},null,{half:2,bearing:90,reach:10000});
  assert.ok(Math.abs(bearingDeg(point(fan[0]),point(fan[3]))-90)<.05);
  assert.ok(Math.abs(distanceM(point(fan[0]),point(fan[3]))-10000)<5);
  assert.equal(beamFan({lat:38,lon:127,alt:5000},null,{bearing:null}),null);
  assert.equal(beamFan(null,null),null);
});

test('the layer draws the wedge through beamWedge every frame',()=>{
  const layer=readFileSync(new URL('../../../../digital_twin/visualization/web/mumt_air_layer.js',import.meta.url),'utf8');
  assert.match(layer,/hierarchy:new C\.CallbackProperty\(\(\)=>this\.beamWedge\(thing\),false\)/);
  assert.match(layer,/beamWedge\(thing\)\{[\s\S]{0,400}this\.aircraft\.get\(j\.carrier\)/);
  assert.doesNotMatch(layer,/cache\.wedge=new C\.PolygonHierarchy\(\[C\.Cartesian3\.fromDegrees\(j\.longitude,j\.latitude/);
});
