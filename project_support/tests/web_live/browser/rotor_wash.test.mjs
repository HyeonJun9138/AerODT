import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sceneAir, diskWash, washPoint} from '../../../../digital_twin/visualization/web/rotor_wash.js';

const rotor = {hub_body_m:[.45, .4, -.05], hub_agl_m:.45, radius_m:.2, thrust_n:30, ground_gain:1.01};
const sample = {time_s:4, heading_deg:90, roll_deg:0, pitch_deg:0, north_mps:0, east_mps:0,
  vdt:{drives:[rotor], wind:{ned_mps:[0, 5, 0], from_deg:270, speed_mps:5},
       aero:{rho_kg_m3:1.225}, tilt_from_vertical_deg:[0,0]}};

test('actual wind and simulation time drive the scene even in pause and fast replay', () => {
  const calm = {speed_mps:0, from_deg:0};
  assert.deepEqual(sceneAir(sample, calm, 8000), {seconds:4, wind:sample.vdt.wind});
  assert.deepEqual(sceneAir({...sample,paused:true}, calm, 12000), sceneAir(sample, calm, 8000));
  assert.deepEqual(sceneAir({}, calm, 2000), {seconds:2, wind:calm});
});

test('a rotor projects its own footprint and the gust advects the wake downwind', () => {
  const disk = diskWash(sample, 0);
  assert.ok(Math.abs(disk.north + .4) < 1e-8 && disk.east > .45);
  const a = washPoint(disk, 0, .1), b = washPoint(disk, 0, .8);
  assert.ok(b[0] > a[0] && b[1] > a[1]);
  assert.ok(disk.speed > 0);
  assert.equal(diskWash({...sample,vdt:{...sample.vdt, tilt_from_vertical_deg:[0,90]}}, 0), null);
  for (const changes of [{hub_agl_m:7}, {thrust_n:0}, {thrust_n:NaN}, {radius_m:0}, {hub_body_m:null}]) {
    assert.equal(diskWash({...sample, vdt:{...sample.vdt,drives:[{...rotor,...changes}]}},0),null);
  }
  assert.equal(diskWash({}, 0), null);
});
