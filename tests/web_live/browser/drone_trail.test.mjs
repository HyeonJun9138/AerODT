import test from 'node:test';
import assert from 'node:assert/strict';
import {DroneTrail} from '../../../visualization/web/drone_trail.js';
import {FLOWN} from '../../../visualization/web/path_styles.js';

function rig() {
  const layers = new Set();
  const primitives = {
    add(p) { layers.add(p); return p; },
    remove(p) { assert.ok(layers.delete(p)); },
  };
  const C = {
    Cartesian3: {distance: (a,b) => Math.hypot(a.x-b.x, a.y-b.y)},
    Color: {BLACK: {withAlpha: alpha => ({css: '#000', alpha})}, fromCssColorString: css => ({withAlpha: alpha => ({css, alpha})})},
    Material: {fromType: (type, params) => ({type, ...params})},
    PolylineCollection: class {
      add(params) { return {show: true, ...params}; }
    },
  };
  const trail = new DroneTrail(C, {primitives});
  let time = 0;
  const draw = (x, y = 0, visible = true, state = {}) =>
    trail.update({x, y}, {time_s: time += .04, grounded: false, ...state}, visible);
  const points = () => [trail.history, trail.head].flatMap(line => line?.show ? line.positions : []);
  return {trail, draw, points, layers};
}

test('the tip of the path follows even centimetre steps, with no duplicate points while hovering or paused', () => {
  const {trail, draw, points} = rig();
  draw(0);
  assert.deepEqual(points(), []);
  for (let i=1; i<=125; i++) {
    draw(i / 100);
    assert.deepEqual(points(), [{x:0,y:0}, {x:i/100,y:0}]);
  }
  draw(1.25, .01);
  const line = trail.head.positions;
  for (let i=0; i<30; i++) draw(1.25, .01, true, {paused: i>10});
  assert.equal(trail.head.positions, line);
  assert.deepEqual(points(), [{x:0,y:0}, {x:1.25,y:0}, {x:1.25,y:.01}]);
  draw(1.25, 0);
  assert.deepEqual(points(), [{x:0,y:0}, {x:1.25,y:0}]);
});

test('only the short end changes each frame, sharing a vertex with bounded history on each handoff', () => {
  const {trail, draw, points} = rig();
  for (let i=0; i<1100; i++) {
    draw(1.25*i);
    const fixed = trail.history?.positions;
    assert.equal(points().at(-1)?.x, i ? 1.25*i : undefined);
    draw(1.25*i+.3);
    assert.equal(trail.history?.positions, fixed);
    assert.equal(points().at(-1).x, 1.25*i+.3);
    if (trail.history?.show) assert.deepEqual(fixed.at(-1), trail.head.positions[0]);
    assert.ok(trail.head.positions.length <= 17);
    assert.ok(new Set(points()).size <= FLOWN.points);
    if (i) assert.equal(points()[0].x, 0, 'the whole flight stays in sight');
  }
  assert.ok(points().length > FLOWN.points / 2);
  assert.deepEqual([trail.head.width, trail.head.material.color.css], [FLOWN.width, FLOWN.color], 'drawn as on the map');
});

test('hidden cameras collect the path and show a continuous trail on return, including after a pause', () => {
  const {trail, draw, points} = rig();
  draw(0); draw(1);
  for (let i=1; i<=35; i++) draw(i*1.3, 0, false);
  assert.deepEqual(points(), []);
  draw(35*1.3, 0, true, {paused: true});
  assert.equal(points().at(-1).x, 35*1.3);
  assert.deepEqual(trail.history.positions.at(-1), trail.head.positions[0]);
  draw(35*1.3, 0, false); draw(35*1.3);
  assert.equal(points()[0].x, 0);
});

test('taxi, a new takeoff, seeking back and resetting the site cannot join unrelated flight paths', () => {
  const {trail, draw, points, layers} = rig();
  draw(0); draw(2);
  draw(2.1, 0, true, {grounded:true});
  draw(100, 0, true, {grounded:true});
  assert.ok(points().at(-1).x < 3);
  draw(102); draw(102.5);
  assert.deepEqual(points().map(p => p.x), [102,102.5]);
  draw(0, 0, true, {time_s:0});
  assert.deepEqual(points(), []);
  draw(.5);
  assert.deepEqual(points().map(p => p.x), [0,.5]);
  trail.clear();
  assert.deepEqual(points(), []);
  trail.destroy();
  assert.equal(layers.size, 0);
});
