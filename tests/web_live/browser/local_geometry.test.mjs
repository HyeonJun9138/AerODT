import test from 'node:test';
import assert from 'node:assert/strict';
import {isLocal, keepLocalGeometryWhole, LOCAL_REACH_M} from '../../../visualization/web/local_geometry.js';

const sphere = (x, y, z, radius) => ({center: {x, y, z}, radius});
function engine() {
  const calls = {split: 0, project: 0};
  class GeometryAttribute {constructor(options) {Object.assign(this, options);}}
  return {calls, GeometryAttribute, ComponentDatatype: {DOUBLE: 5130}, GeometryPipeline: {
    splitLongitude(instance) {calls.split++; return {...instance, westHemisphereGeometry: instance.geometry, eastHemisphereGeometry: instance.geometry, geometry: undefined};},
    // As in the engine: a corner at the centre of the Earth has no longitude, and the projection reads one.
    projectTo2D(geometry, name, name3D, name2D) {
      calls.project++;
      const {values} = geometry.attributes[name];
      for (let k = 0; k < values.length; k += 3) if (!values[k] && !values[k + 1] && !values[k + 2]) throw new TypeError('longitude of undefined');
      geometry.attributes[name3D] = geometry.attributes[name]; geometry.attributes[name2D] = {values: new Float64Array(values.length).fill(7)};
      delete geometry.attributes[name];
      return geometry;
    }}};
}

test('a building in its own metres is told from a shape on the Earth', () => {
  assert.equal(isLocal(sphere(0, 0, 12, 60)), true);
  assert.equal(isLocal(sphere(0, 0, 0, LOCAL_REACH_M - 1)), true);
  assert.equal(isLocal(sphere(-3047000, 4044000, 3861000, 60)), false, 'Jamsil');
  assert.equal(isLocal(sphere(0, 0, 0, 6378137)), false, 'the Earth itself');
  assert.equal(isLocal(undefined), false);
});

test('a local shape keeps its triangles and is not looked for on the flat map', () => {
  const C = engine(), whole = {...C.GeometryPipeline};
  assert.equal(keepLocalGeometryWhole(C), true);
  assert.equal(keepLocalGeometryWhole(C), true);
  // One corner stands exactly in the middle, as the foot of a mast does.
  const values = new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), normal = {values: new Float32Array(9)};
  const instance = {geometry: {boundingSphere: sphere(3, 3, 0, 8), attributes: {position: {values}, normal}}};
  assert.equal(C.GeometryPipeline.splitLongitude(instance), instance);
  const made = C.GeometryPipeline.projectTo2D(instance.geometry, 'position', 'position3D', 'position2D', {});
  assert.equal(made, instance.geometry);
  assert.deepEqual(Object.keys(made.attributes).sort(), ['normal', 'position2D', 'position3D']);
  assert.equal(made.attributes.position3D.values, values, 'the corners themselves');
  assert.deepEqual(made.attributes.position2D, new C.GeometryAttribute({componentDatatype: 5130, componentsPerAttribute: 3, values: new Float64Array(9)}));
  assert.deepEqual(C.calls, {split: 0, project: 0});
  assert.notEqual(C.GeometryPipeline.splitLongitude, whole.splitLongitude);
});

test('a shape on the Earth goes the engine\'s way', () => {
  const C = engine();
  keepLocalGeometryWhole(C);
  const geometry = {boundingSphere: sphere(-3047000, 4044000, 3861000, 60), attributes: {position: {values: new Float64Array([-3047000, 4044000, 3861000])}}};
  assert.ok(C.GeometryPipeline.splitLongitude({geometry}).westHemisphereGeometry);
  C.GeometryPipeline.projectTo2D(geometry, 'position', 'position3D', 'position2D', {});
  assert.deepEqual([...geometry.attributes.position2D.values], [7, 7, 7]);
  assert.deepEqual(C.calls, {split: 1, project: 1});
  // Shapes that come without a sphere (already halves of something) are the engine's too.
  C.GeometryPipeline.splitLongitude({westHemisphereGeometry: geometry});
  assert.equal(C.calls.split, 2);
});

test('an engine without the two steps is left alone', () => {
  assert.equal(keepLocalGeometryWhole(undefined), false);
  const pipeline = {splitLongitude: x => x}, before = pipeline.splitLongitude;
  assert.equal(keepLocalGeometryWhole({GeometryPipeline: pipeline}), false);
  assert.equal(pipeline.splitLongitude, before);
});
