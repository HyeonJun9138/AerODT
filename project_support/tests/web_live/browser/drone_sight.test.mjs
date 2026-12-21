// The naked-eye sight of a drone from the pilot's place, and the windsock that shows the wind.
import test from 'node:test';
import assert from 'node:assert/strict';
import {angularSize, apparentContrast, dotReach, sightAnalysis, sightLevel, sunAngle}
  from '../../../../digital_twin/visualization/web/drone_sight.js';
import {compassName, sockLift, sockSegments, windVector, SOCK}
  from '../../../../digital_twin/visualization/web/drone_windsock.js';
import {lookParameters} from '../../../../digital_twin/visualization/web/scene_look.js';

const eye = {north_m: 0, east_m: 0, height_m: 1.6};
const clear = lookParameters({style: 'realistic', time: 'noon', weather: 'clear'});
const haze = lookParameters({style: 'realistic', time: 'noon', weather: 'haze'});

test('a drone looks smaller the farther it flies, and is lost far out', () => {
  assert.ok(Math.abs(angularSize(.35, 100) - 12.03) < .05, 'a 35 cm drone at 100 m is about 12 arcmin');
  const at = range => sightAnalysis({eye, drone: {north_m: range, east_m: 0, altitude_m: 40}, sizeM: .35, parameters: clear});
  assert.equal(at(40).level, 'clear');
  assert.equal(at(150).level, 'dot');
  assert.equal(at(4000).level, 'lost');
  let last = Infinity;
  for (const range of [30, 80, 200, 500, 1200]) {
    const index = at(range).index;
    assert.ok(index < last, `the index falls with range (${range} m)`);
    last = index;
  }
  assert.ok(at(150).vlos && !at(4000).vlos);
});

test('haze, the sun behind the drone and the ground behind it all make it harder to see', () => {
  const drone = {north_m: 300, east_m: 0, altitude_m: 60};
  const base = sightAnalysis({eye, drone, sizeM: .5, parameters: clear});
  assert.equal(base.background, 'sky');
  assert.ok(sightAnalysis({eye, drone, sizeM: .5, parameters: haze}).index < base.index, 'haze takes contrast');
  const intoSun = {...clear, sun: {azimuth: 0, elevation: Math.atan2(58.4, 300) * 180 / Math.PI}};
  const glare = sightAnalysis({eye, drone, sizeM: .5, parameters: intoSun});
  assert.equal(glare.glare, 'strong');
  assert.ok(glare.index < base.index * .2);
  const low = sightAnalysis({eye, drone: {north_m: 300, east_m: 0, altitude_m: 3}, sizeM: .5, parameters: clear});
  assert.equal(low.background, 'ground', 'below the far bank the drone stands against the ground');
  assert.ok(low.reasons.includes('ground'));
  const hidden = sightAnalysis({eye, drone, sizeM: .5, parameters: clear, blocked: true});
  assert.equal(hidden.level, 'lost');
  assert.equal(hidden.vlos, false);
  assert.ok(apparentContrast(.32, .5, 'ground') < apparentContrast(.32, .5, 'sky'));
});

test('bearing, elevation and the sun angle are measured from the eye', () => {
  const sight = sightAnalysis({eye, drone: {north_m: 0, east_m: 100, altitude_m: 101.6}, sizeM: .4, parameters: clear});
  assert.ok(Math.abs(sight.bearing_deg - 90) < 1e-9);
  assert.ok(Math.abs(sight.elevation_deg - 45) < 1e-9);
  assert.ok(Math.abs(sunAngle([1, 0, 0], {azimuth: 0, elevation: 0})) < 1e-9);
  assert.ok(Math.abs(sunAngle([0, 1, 0], {azimuth: 0, elevation: 0}) - 90) < 1e-9);
  assert.equal(sightLevel(100, 30), 'clear');
  assert.equal(sightLevel(100, 5), 'dot', 'bright but tiny is a dot, not a shape');
  assert.equal(sightLevel(.1), 'lost');
});

test('a larger airframe stays in sight farther out', () => {
  const small = dotReach({sizeM: .3, parameters: clear});
  const large = dotReach({sizeM: 1.0, parameters: clear});
  assert.ok(small > 200 && small < 1500, `a 30 cm drone stays a dot to about ${Math.round(small)} m`);
  assert.ok(large > small * 2);
});

test('the windsock hangs in calm air, stands out in a fresh wind and points downwind', () => {
  assert.ok(sockLift(0) < 10);
  assert.ok(sockLift(7.7) > 89.9);
  assert.ok(sockLift(3) > sockLift(1));
  const [north, east] = windVector(270, 5);
  assert.ok(Math.abs(north) < 1e-9 && Math.abs(east - 5) < 1e-9, 'a west wind blows toward the east');
  const out = sockSegments(270, 7.7, 0);
  assert.equal(out.length, SOCK.stripes);
  const tail = out.at(-1).end;
  assert.ok(tail[1] > 1.5, 'the tail lies east of a west wind');
  assert.ok(Math.abs(tail[2]) < .6, 'and nearly level in a full wind');
  const calm = sockSegments(270, 0, 0).at(-1).end;
  assert.ok(calm[2] < -1.5, 'in calm air it hangs');
  assert.equal(compassName(270), '서');
  assert.equal(compassName(44, 'en'), 'NE');
});
