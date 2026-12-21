import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SATELLITE_CUT,SATELLITE_FRAMING,satelliteGlideMs,satellitePitch,satelliteRange,travelHeading}
  from '../../../../digital_twin/visualization/web/satellite_framing.js';

const root=new URL('../../../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');
const R=6371000,DEG=Math.PI/180;

test('a pressed satellite is framed a few times its size away, a dot from further off', () => {
  assert.equal(satelliteRange(30),150);
  assert.equal(satelliteRange(16),80);
  assert.equal(satelliteRange(4),SATELLITE_FRAMING.least);
  assert.equal(satelliteRange(0),SATELLITE_FRAMING.unsized);
});

test('the horizon stands above the middle of the picture at every height', () => {
  for(const height of [400e3,550e3,1200e3,8000e3]){
    const dip=Math.acos(R/(R+height)),pitch=satellitePitch(height,R);
    // Looking below the horizon, by the set margin unless the clamp holds it off straight down.
    assert.ok(-pitch>dip||pitch===SATELLITE_FRAMING.pitch[0],`${height}`);
    assert.ok(pitch>=SATELLITE_FRAMING.pitch[0]&&pitch<=SATELLITE_FRAMING.pitch[1]);
  }
  assert.ok(Math.abs(satellitePitch(469e3,R)-(-(Math.acos(R/(R+469e3))+6*DEG)))<1e-12);
  // A geostationary satellite looks down at the Earth, never straight down.
  assert.equal(satellitePitch(35786e3,R),SATELLITE_FRAMING.pitch[0]);
  assert.ok(Number.isFinite(satellitePitch(undefined)));
});

test('the travel heading is clockwise from north at the satellite', () => {
  const at={x:R,y:0,z:0};
  assert.ok(Math.abs(travelHeading({x:R,y:-10,z:0},at)-90*DEG)<1e-9);   // eastward
  assert.ok(Math.abs(travelHeading({x:R,y:0,z:-10},at))<1e-9);          // northward
  assert.ok(Math.abs(Math.abs(travelHeading({x:R,y:10,z:0},at))-Math.PI/2)<1e-9);
  // At 45 degrees north on the 90 degree meridian, a move along +z (and a little -y) still reads as north.
  const lat=45*DEG,p={x:0,y:R*Math.cos(lat),z:R*Math.sin(lat)};
  const before={x:0,y:p.y+10*Math.sin(lat),z:p.z-10*Math.cos(lat)};
  assert.ok(Math.abs(travelHeading(before,p))<1e-9);
  assert.ok(Number.isNaN(travelHeading(at,at)));
  assert.ok(Number.isNaN(travelHeading(null,at)));
});

test('a press from close by glides, briefly; from far off it is a cut', () => {
  assert.ok(satelliteGlideMs(600,150)<=SATELLITE_CUT.glideMs);
  assert.ok(satelliteGlideMs(150*SATELLITE_CUT.farTimes,150)<=SATELLITE_CUT.glideMs);
  assert.ok(satelliteGlideMs(3.5e7,150)<=SATELLITE_CUT.glideMs);
  const [least,most]=SATELLITE_CUT.bounds;
  assert.ok(least>=60&&most<=900&&SATELLITE_CUT.fadeMs<=400&&SATELLITE_CUT.pushMs<=1200);
});

test('the main map takes a pressed satellite its own way: a still, a short ease-in, no loading card', () => {
  const globe=read('digital_twin/visualization/web/globe.js');
  assert.match(globe,/if\(item\.entity\.kind==='satellite'&&!this\.is2D\(\)&&!departure\)\{this\.focusSatellite\(item,now,track\);return;\}/);
  const own=globe.slice(globe.indexOf('  focusSatellite(item,now,track) {'),globe.indexOf('  // Land a running approach now'));
  assert.match(own,/const far=distance>range\*SATELLITE_CUT\.farTimes;/);
  assert.match(own,/this\.holdPicture\(item,\{bounds:SATELLITE_CUT\.bounds,fadeMs:SATELLITE_CUT\.fadeMs,report:false,/);
  assert.match(own,/underPicture:cut,travel:cut\?0:/);
  assert.match(own,/duration:cut\?SATELLITE_CUT\.pushMs:satelliteGlideMs\(distance,range\)/);
  assert.doesNotMatch(own,/flyTo|approachDuration/);
  // The ease-in waits under the still and starts as it fades.
  assert.match(globe,/if\(approach\.underPicture\)\{if\(this\.heldPicture\)step=0;else approach\.underPicture=false;\}/);
  // No loading card for a satellite's still, and none taken down for it either.
  assert.match(globe,/if\(report\)this\.reportDestination\(\{phase:'watch-aircraft'\}\);/);
  assert.match(globe,/if\(held\.report!==false\)this\.reportDestination\(\{phase:'ready'\}\);/);
});

test('the satellite map goes back to the whole Earth under the same short fade', () => {
  const workspace=read('user_application/web/domains/satellite/workspace.js'),app=read('user_application/web/app.js');
  assert.match(workspace,/export function earthView\(globe,\{dissolve=false\}=\{\}\)/);
  assert.match(workspace,/if\(dissolve\)globe\.holdPicture\?\.\(null,\{bounds:\[100,600\],fadeMs:320,report:false,/);
  assert.match(app,/if\(activeDomain==='satellite'\)earthView\(globe,\{dissolve:true\}\);else globe\.reset\(\);/);
});
