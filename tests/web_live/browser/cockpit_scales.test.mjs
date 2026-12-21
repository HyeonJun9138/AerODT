// The arithmetic behind the primary flight display: units, where tape marks fall, the pointer
// fractions, the velocity split into track and flight path, and the course deviation bar.
import test from 'node:test';
import assert from 'node:assert/strict';
import {UNIT_SETS, unitSet, tapeMarks, vsiFraction, formatSpeed, formatAltitude, formatVertical, localVelocity, courseDeviation, angleDelta, FLIGHT_PATH_MIN_MPS}
  from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_scales.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('two unit sets, aviation by default, each with a tape scale that lays labels the same distance apart', () => {
  assert.equal(unitSet().id, 'aviation');assert.equal(unitSet('nonsense').id, 'aviation');assert.equal(unitSet('si').id, 'si');
  for (const set of Object.values(UNIT_SETS)) {
    const spacing = key => set[key].labelStep / set[key].tickStep;
    assert.ok(spacing('speed') >= 2 && spacing('altitude') >= 2, 'labels carry more than one tick');
    // A label every 32 to 40 pixels on both tapes, in both unit sets.
    near(set.speed.labelStep * set.speed.px, 32);near(set.altitude.labelStep * set.altitude.px, 40);
  }
});

test('conversions and formatting; unknown is a dash, never zero', () => {
  assert.equal(formatSpeed(55, 'aviation'), '107');assert.equal(formatSpeed(55, 'si'), '55.0');assert.equal(formatSpeed(NaN, 'si'), '—');assert.equal(formatSpeed(undefined), '—');
  assert.equal(formatAltitude(457.2, 'aviation'), '1500');assert.equal(formatAltitude(120, 'si'), '120');assert.equal(formatAltitude(null), '—');
  assert.equal(formatVertical(2.5, 'aviation'), '+490');assert.equal(formatVertical(-2.5, 'aviation'), '−490');assert.equal(formatVertical(0.01, 'aviation'), '0');
  assert.equal(formatVertical(2.54, 'si'), '+2.5');assert.equal(formatVertical(-0.04, 'si'), '0.0');assert.equal(formatVertical(undefined, 'si'), '—');
});

test('a tape\'s marks slide with the value, labelled every labelStep, and fill the tape', () => {
  const spec = {tickStep: 5, labelStep: 10, px: 3.2, half: 128};
  const marks = tapeMarks(107, spec);
  assert.ok(marks.length >= 2 * 128 / 3.2 / 5 - 1 && marks.length <= 2 * 128 / 3.2 / 5 + 1);
  for (const mark of marks) {assert.equal(mark.label, mark.n % 10 === 0);near(mark.offset, (107 - mark.n) * 3.2);assert.ok(Math.abs(mark.offset) <= 128 + 1e-9);}
  // Nothing when there is no value, or a tape that cannot be laid.
  assert.deepEqual(tapeMarks(NaN, spec), []);assert.deepEqual(tapeMarks(100, {...spec, px: 0}), []);
  // A mark above the value is above the centre (negative offset), below is below.
  assert.ok(marks.find(m => m.n === 110).offset < 0 && marks.find(m => m.n === 100).offset > 0);
  // Fractional steps are exact.
  assert.ok(tapeMarks(1.2, {tickStep: 2.5, labelStep: 5, px: 6.4, half: 100}).every(m => Number.isInteger(m.n / 2.5)));
});

test('the vertical speed pointer is clamped to the scale', () => {
  assert.equal(vsiFraction(1000, 2000), 0.5);assert.equal(vsiFraction(9999, 2000), 1);assert.equal(vsiFraction(-9999, 2000), -1);
  assert.equal(vsiFraction(NaN, 2000), null);assert.equal(vsiFraction(100, 0), null);
});

test('local velocity: track and flight path from the earth-fixed vector, with a floor on flight path', () => {
  // At the equator on the prime meridian, east is +y, north is +z and up is +x.
  const east = localVelocity([0, 50, 0], 0, 0);
  near(east.east, 50);near(east.north, 0);near(east.up, 0);near(east.track, 90);near(east.flightPath, 0);
  const north = localVelocity([0, 0, 40], 0, 0);near(north.track, 0);
  const climbing = localVelocity([5, 0, 30], 0, 0);near(climbing.up, 5);near(climbing.flightPath, Math.atan2(5, 30) * 180 / Math.PI, 1e-9);
  // Hovering, or nearly: a track is unknown and so is a flight path angle.
  const hover = localVelocity([2, 0.2, 0.2], 0, 0);assert.equal(hover.track, null);assert.equal(hover.flightPath, null);
  const slow = localVelocity([4, 0, FLIGHT_PATH_MIN_MPS - 1], 0, 0);assert.notEqual(slow.track, null);assert.equal(slow.flightPath, null);
  // Elsewhere on the globe the same speed is still the same speed.
  const away = localVelocity([-10, 20, 30], 37.5, 127);near(Math.hypot(away.ground, away.up), Math.hypot(-10, 20, 30), 1e-9);
  assert.equal(localVelocity([1, 2], 0, 0), null);assert.equal(localVelocity([1, 2, NaN], 0, 0), null);assert.equal(localVelocity([1, 2, 3], undefined, 0), null);
});

test('course deviation: course relative to the heading, and the bar on the side the course lies', () => {
  // XTK positive means the aircraft is right of the line, so the bar (the line) is to the left.
  const right = courseDeviation({course: 100, crossTrackM: 100}, 90, 250);
  near(right.course, 10);near(right.offset, -0.4);
  const left = courseDeviation({course: 80, crossTrackM: -125}, 90, 250);near(left.course, -10);near(left.offset, 0.5);
  assert.equal(courseDeviation({course: 0, crossTrackM: 9999}, 0, 250).offset, -1, 'pinned at full scale');
  assert.equal(angleDelta(350, 10), -20);assert.equal(angleDelta(10, 350), 20);
  assert.equal(courseDeviation(null, 90, 250), null);assert.equal(courseDeviation({course: 1, crossTrackM: 1}, NaN, 250), null);assert.equal(courseDeviation({course: NaN, crossTrackM: 1}, 90, 250), null);
});
