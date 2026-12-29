import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseBatchMaterials} from '../../../visualization/web/material_release.js';

function engine() {
  class Texture {}
  class Batch {
    constructor(material) {this.material = material; this.gone = 0;}
    destroy() {assert.equal(this.material.destroyed, 0, 'the primitive goes before its material'); this.gone++;}
  }
  class StaticGeometryPerMaterialBatch {
    constructor() {this._items = [];}
    add(time, updater) {this._items.push(new Batch(updater.material));}
    removeAllPrimitives() {for (const item of this._items) item.destroy(); this._items.length = 0;}
  }
  const material = uniforms => ({uniforms, destroyed: 0, isDestroyed() {return this.destroyed > 0;}, destroy() {this.destroyed++;}});
  return {C: {Texture, StaticGeometryPerMaterialBatch}, material};
}

test('the material of a batch goes with the batch, a lent texture stays', () => {
  const {C, material} = engine(), add = C.StaticGeometryPerMaterialBatch.prototype.add;
  assert.equal(releaseBatchMaterials(C), true);
  assert.equal(releaseBatchMaterials(C), false, 'once for a page');
  const painted = material({image: {}}), lent = material({image: new C.Texture()}), batches = new C.StaticGeometryPerMaterialBatch();
  batches.add(0, {material: painted}); batches.add(0, {material: lent});
  assert.equal(C.StaticGeometryPerMaterialBatch.prototype.add, add);
  const [first] = batches._items;
  batches.removeAllPrimitives();
  assert.deepEqual([first.gone, painted.destroyed, lent.destroyed], [1, 1, 0]);
});

test('an engine without such batches is left alone', () => {
  assert.equal(releaseBatchMaterials({}), false);
});
