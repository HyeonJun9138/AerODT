import test from 'node:test';
import assert from 'node:assert/strict';
import {UamPredictionComparison} from '../../../../digital_twin/visualization/web/uam_prediction_comparison.js';

class Collection {
  values = [];
  add(item) {this.values.push(item); return item;}
  remove(item) {this.values = this.values.filter(value => value !== item);}
}

const color = value => ({value, withAlpha(alpha) {return {...this, alpha};}});
const C = {
  PolylineCollection: Collection,
  LabelCollection: Collection,
  Cartesian2: class {constructor(x, y) {Object.assign(this, {x, y});}},
  Cartesian3: {fromArray: row => ({x: row[0], y: row[1], z: row[2]})},
  Color: {fromCssColorString: color, BLACK: color('black'), TRANSPARENT: color('transparent')},
  Material: {fromType: (type, uniforms) => ({type, uniforms})},
};

function readyComparison() {
  const points = [[100, 1000, 0, 0], [105, 1005, 1, 0], [110, 1010, 2, 0]];
  return {predictions: [{model_id: 'uam_route_mlp_short', status: 'ready', path: {points}}]};
}

function countWrites(item, key, {clone = false} = {}) {
  let value = clone ? {...item[key]} : item[key], writes = 0;
  Object.defineProperty(item, key, {configurable: true, get: () => value,
    set(next) {value = clone ? {...next} : next; writes++;}});
  return () => writes;
}

test('settled comparison reuses line geometry on paused frames and trims it once per advancing frame', () => {
  const scene = {primitives: new Collection()};
  const comparison = new UamPredictionComparison(C, {scene}, new Collection(),
    points => points.map(row => C.Cartesian3.fromArray(row.slice(1))));
  const envelope = readyComparison();
  const anchor = {position: [1000, 0, 0], displayPosition: [1000, 0, 0]};
  comparison.replace(envelope, 0, 100, anchor);
  const record = comparison.records.get('uam_route_mlp_short');
  const writes = record.current.map(line => countWrites(line, 'positions'));
  const labelWrites = countWrites(record.label, 'position', {clone: true});

  comparison.update(envelope, 400, 100, anchor);
  assert.deepEqual(writes.map(read => read()), [0, 0], 'paused time must not re-upload identical geometry');
  assert.equal(labelWrites(), 0, 'the unchanged endpoint needs no label write');

  comparison.update(envelope, 416, 101, anchor);
  assert.deepEqual(writes.map(read => read()), [1, 1], 'one trim requires one write to each visible line');
  assert.equal(record.current[0].positions[0].x, 1001);
  assert.equal(labelWrites(), 0, 'the future endpoint is unchanged by trimming');
  comparison.destroy();
});
