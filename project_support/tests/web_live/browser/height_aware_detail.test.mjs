import test from 'node:test';
import assert from 'node:assert/strict';
import {detailFactor, shapeTileDetail, tileRelief, VWORLD_DETAIL_SHAPE} from '../../../../digital_twin/visualization/web/height_aware_detail.js';

// Cesium 1.143's error, as it computes it: raw error less the horizon allowance.
function cesium() {
  const SceneMode = {SCENE3D: 3, SCENE2D: 2};
  class Cesium3DTile {
    constructor({tileset, region, geometricError = 40, distance}) {
      Object.assign(this, {_tileset: tileset, geometricError, _distanceToCamera: distance, _header: {boundingVolume: {region}}, parent: null});
    }
    getScreenSpaceError(frameState, useParent, fraction = 1) {
      const raw = this.geometricError * frameState.context.drawingBufferHeight * fraction / (this._distanceToCamera * frameState.camera.frustum.sseDenominator);
      return (raw - frameState.dynamic) / frameState.pixelRatio;
    }
  }
  return {C: {Cesium3DTile, SceneMode}};
}
const frame = (mode = 3) => ({mode, dynamic: 6, pixelRatio: 1, context: {drawingBufferHeight: 1200}, camera: {frustum: {sseDenominator: 1}}});
const region = height => [0, 0, 1e-4, 1e-4, 30, 30 + height];

test('far away, tiles holding towers count more of their error and low-rise tiles less; near tiles as before', () => {
  const shape = VWORLD_DETAIL_SHAPE;
  assert.equal(detailFactor(shape, 800, 200), 1, 'near the camera nothing changes');
  assert.equal(detailFactor(shape, 5000, 200), shape.tallFactor);
  assert.equal(detailFactor(shape, 5000, 10), shape.lowFactor);
  const middle = detailFactor(shape, 2350, 57.5);
  assert.ok(middle > shape.lowFactor && middle < shape.tallFactor);
  assert.equal(detailFactor(shape, 5000, NaN), 1, 'no region: judged as before');
  assert.equal(tileRelief({_header: {boundingVolume: {region: region(120)}}}), 120);
});

test('the weighting applies to the raw error of shaped tilesets only, in 3D only', () => {
  const {C} = cesium(), handle = shapeTileDetail(C);
  assert.ok(handle); assert.equal(shapeTileDetail(C), handle, 'installed once');
  const shaped = {aerodtDetailShape: VWORLD_DETAIL_SHAPE}, plain = {};
  const tower = new C.Cesium3DTile({tileset: shaped, region: region(200), distance: 6000});
  const lowRise = new C.Cesium3DTile({tileset: shaped, region: region(12), distance: 6000});
  const other = new C.Cesium3DTile({tileset: plain, region: region(200), distance: 6000});
  const raw = 40 * 1200 / 6000;
  assert.equal(tower.getScreenSpaceError(frame(), false), raw - 6 + (VWORLD_DETAIL_SHAPE.tallFactor - 1) * raw);
  assert.equal(lowRise.getScreenSpaceError(frame(), false), raw - 6 + (VWORLD_DETAIL_SHAPE.lowFactor - 1) * raw);
  assert.equal(other.getScreenSpaceError(frame(), false), raw - 6, 'a tileset without a shape is Cesium\'s own');
  assert.equal(tower.getScreenSpaceError(frame(2), false), raw - 6, 'not in 2D');
  const near = new C.Cesium3DTile({tileset: shaped, region: region(200), distance: 600});
  assert.equal(near.getScreenSpaceError(frame(), false), 40 * 1200 / 600 - 6);
  assert.ok(handle.stats().shaped >= 2);
  handle.release();
  assert.equal(tower.getScreenSpaceError(frame(), false), raw - 6, 'released');
});
