// How the river is seen to run (water_surface.js) and what a ship leaves in it (water_wakes.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {RUN_PACE, RUN_SMALLEST_M, WATER_SURFACE_GLSL, WATER_WAYS} from '../../../visualization/web/water_surface.js';
import {ShipWakes, WAKES, WATER_WAKE_GLSL} from '../../../visualization/web/water_wakes.js';
import {STREET_GLSL} from '../../../visualization/web/night_street_shader.js';
import {atmosphereShader} from '../../../visualization/web/atmosphere_pass.js';

const motion = WATER_SURFACE_GLSL.slice(WATER_SURFACE_GLSL.indexOf('void waterMotion('), WATER_SURFACE_GLSL.indexOf('float waterStir('));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

test('at every height the streaks go by at a few pixels a second, the finest with the true current', () => {
  assert.ok(RUN_SMALLEST_M * RUN_PACE > .8 && RUN_SMALLEST_M * RUN_PACE < 1.3, 'the finest run a metre a second');
  const widen = Number(motion.match(/log2\(line\*([\d.]+)\)/)[1]);
  for (const pixel of [.3, .6, 1, 2, 4, 8]) {
    // The size that carries most of the picture there: metres one repeat covers, and what it runs in a second.
    const size = clamp(Math.log2(pixel * widen), 0, 6), repeat = RUN_SMALLEST_M * 2 ** size, speed = repeat * RUN_PACE / pixel;
    assert.ok(speed > 3.4 && speed < 10, `${speed.toFixed(1)} pixels a second where one covers ${pixel} m`);
  }
  // Beside a bank a finer size is taken, and a finer size runs slower.
  assert.match(motion, /-1\.1\*exp\(-max\(0\.,here\.x\)/);
});

test('a pattern runs straight on for ever: no phase that starts again, and downstream only', () => {
  // Rings of rain do begin again, each in its own cell; the current must not.
  assert.doesNotMatch(motion.slice(0, motion.indexOf('if(u_weather.z')), /fract\(/);
  const run = WATER_SURFACE_GLSL.slice(WATER_SURFACE_GLSL.indexOf('vec2 waterRun('), WATER_SURFACE_GLSL.indexOf('vec2 waterDrift='));
  assert.match(run, /q\.x-=time\*repeatM\*/, 'along its heading');
  assert.doesNotMatch(run, /q\.y[+-]=[^;]*time/);
  assert.match(motion, /atan\(here\.z,here\.y\)/, 'the heading is the current of the map');
  assert.ok(180 / WATER_WAYS < 12, 'no pixel lies further off its own current than that');
  // On still water nothing is drawn out along a current.
  assert.match(motion, /runs=smoothstep\(\.05,/);
  assert.match(WATER_SURFACE_GLSL, /if\(shown>0\.\)\{/);
  assert.match(motion, /time=u_view\.z\*u_streetMotion/, 'stands still with the traffic');
});

test('what stands before the water is not mirrored in it and keeps no black rim', () => {
  const mirror = WATER_SURFACE_GLSL.slice(WATER_SURFACE_GLSL.indexOf('vec3 waterMirror('), WATER_SURFACE_GLSL.indexOf('vec3 openWater('));
  assert.equal((mirror.match(/there>start/g) ?? []).length, 2);
  const pass = atmosphereShader({streets: true});
  assert.ok(pass.indexOf('color=rimBeforeWater(') > 0 && pass.indexOf('color=rimBeforeWater(') < pass.indexOf('color=openWater('));
  assert.match(STREET_GLSL, /basin\*=calm\*/, 'a town beside a river is no basin of the sea');
});

const C = {Cartesian4: class { constructor(x = 0, y = 0, z = 0, w = 0) { Object.assign(this, {x, y, z, w}); } }};
const east = {x: 1, y: 0, z: 0}, north = {x: 0, y: 1, z: 0}, offset = (p, out) => { out.x = p.x; out.y = p.y; };
const ship = (over = {}) => ({position: {x: 0, y: 0, z: 0}, ahead: {x: 0, y: 1, z: 0}, speed: 6, turn: 0, length: 35, beam: 9.5, strength: 1, ...over});

test('no ships, no wakes; a ship is told by its stern, heading, speed and size, and fades with its strength', () => {
  const scene = {}, wakes = new ShipWakes(C, scene);
  assert.equal(wakes.values.length, 2 * WAKES);
  wakes.update(0, offset, east, north);
  assert.equal(wakes.count, 0);
  scene.aerodtWakes = [ship({position: {x: 120, y: -40, z: 3}, strength: .5}), ship({strength: 0}), null, ship({speed: NaN})];
  wakes.update(16, offset, east, north);
  assert.equal(wakes.count, 1);
  const [at, body] = wakes.values;
  assert.deepEqual([at.x, at.y, at.z, at.w], [120, -40, 0, .5]);
  assert.deepEqual([body.y, body.z, body.w], [6, 35, 9.5]);
  scene.aerodtWakes = Array.from({length: 9}, () => ship());
  wakes.update(32, offset, east, north);
  assert.equal(wakes.count, WAKES, 'never more than there is room for');
  scene.aerodtWakes = undefined;
  wakes.update(48, offset, east, north);
  assert.ok(wakes.values.every((v, i) => i % 2 || v.z === 0 && v.w === 0));
});

test('the wake lies where the ship has been: a turn bends it, and a rudder put over does not swing it', () => {
  const scene = {aerodtWakes: [ship()]}, wakes = new ShipWakes(C, scene), boat = scene.aerodtWakes[0];
  let heading = 0, x = 0, y = 0;
  const sail = (seconds, turn) => {
    const bends = [];
    for (let k = 0; k < seconds * 10; k++) {
      heading += turn * .1; x += .6 * Math.sin(heading); y += .6 * Math.cos(heading);
      boat.position = {x, y, z: 0}; boat.ahead = {x: Math.sin(heading), y: Math.cos(heading), z: 0}; boat.turn = turn;
      wakes.update(sail.at = (sail.at ?? 0) + 100, offset, east, north);
      bends.push(wakes.values[1].x);
    }
    return bends;
  };
  sail(40, 0);
  assert.ok(Math.abs(wakes.values[1].x) < 1e-6, 'straight behind a straight course');
  const bends = sail(60, .02), steps = bends.slice(1).map((b, i) => Math.abs(b - bends[i]));
  assert.ok(Math.max(...steps) < 4e-4, `a step of ${Math.max(...steps)} from one picture to the next`);
  assert.ok(Math.abs(bends.at(-1) - .02 / 6) < 2e-4, 'after a while the circle it sails, to the right');
  // The clock is set, the ship stands somewhere else: nothing is drawn between the two places.
  x += 3000; sail(.1, 0);
  assert.ok(Math.abs(wakes.values[1].x) < 1e-6);
});

test('pixels far from every ship pay for a distance and no more', () => {
  const loop = WATER_WAKE_GLSL.slice(WATER_WAKE_GLSL.indexOf('for(int i=0'));
  assert.ok(loop.indexOf('continue;') < loop.indexOf('atan('));
  assert.ok(loop.indexOf('continue;') < loop.indexOf('detailAt('));
  assert.match(motion, /if\(pixel<9\.&&dot\(u_wakes\[0\]\.zw,u_wakes\[0\]\.zw\)>0\.\)/);
});
