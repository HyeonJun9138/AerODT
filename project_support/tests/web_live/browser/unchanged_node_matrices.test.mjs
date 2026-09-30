import test from 'node:test';
import assert from 'node:assert/strict';
import {skipUnchangedNodeMatrices} from '../../../../digital_twin/visualization/web/unchanged_node_matrices.js';

// A stand-in for the pieces of Cesium 1.143 involved: ModelRuntimeNode's
// transform accessor (clone + dirty flag), ModelNode's non-configurable matrix
// accessor (userAnimated, the model's animation-dirty flag, undefined restores
// the original) and Model.getNode handing out one ModelNode per name.
function cesium() {
  class Matrix4 extends Array {
    constructor(...values) {super(16); this.fill(0); values.forEach((v, i) => {this[i] = v;});}
    static clone(m, result = new Matrix4()) {for (let i = 0; i < 16; i++) result[i] = m[i]; return result;}
    static equals(a, b) {return a === b || (!!a && !!b && a.every((v, i) => v === b[i]));}
  }
  class ModelRuntimeNode {
    constructor(transform) {this.originalTransform = Matrix4.clone(transform); this._transform = Matrix4.clone(transform); this._transformDirty = false; this.userAnimated = false;}
    get transform() {return this._transform;}
    set transform(value) {this._transformDirty = true; this._transform = Matrix4.clone(value, this._transform);}
  }
  function ModelNode(model, runtimeNode) {this._model = model; this._runtimeNode = runtimeNode;}
  Object.defineProperties(ModelNode.prototype, {
    matrix: {
      get() {return this._runtimeNode.transform;},
      set(value) {
        if (value !== undefined && value !== null) {
          this._runtimeNode.transform = value; this._runtimeNode.userAnimated = true; this._model._userAnimationDirty = true;
        } else {
          this._runtimeNode.transform = this.originalMatrix; this._runtimeNode.userAnimated = false;
        }
      },
    },
    originalMatrix: {get() {return this._runtimeNode.originalTransform;}},
  });
  class Model {
    constructor() {this._userAnimationDirty = false; this._nodesByName = {Facility: new ModelNode(this, new ModelRuntimeNode(new Matrix4(1, 0, 0, 0, 0, 1)))};}
    getNode(name) {return this._nodesByName[name];}
  }
  return {Matrix4, ModelNode, Model};
}
const state = (model, node) => ({matrix: [...node.matrix], userAnimated: node._runtimeNode.userAnimated});

test('a re-applied node transformation that changes nothing marks nothing dirty', () => {
  const C = cesium(), handle = skipUnchangedNodeMatrices(C);
  assert.ok(handle); assert.equal(skipUnchangedNodeMatrices(C), handle, 'installed once');
  const model = new C.Model(), node = model.getNode('Facility'), scale = new C.Matrix4(2, 0, 0, 0, 0, 3);
  node.matrix = scale;
  assert.equal(node._runtimeNode._transformDirty, true, 'the first assignment is applied');
  assert.equal(model._userAnimationDirty, true);
  // What Model.update does with the flags.
  node._runtimeNode._transformDirty = false; model._userAnimationDirty = false;
  for (let frame = 0; frame < 100; frame++) node.matrix = new C.Matrix4(2, 0, 0, 0, 0, 3);
  assert.equal(node._runtimeNode._transformDirty, false, 'the same scale every frame: no subtree walk');
  assert.equal(model._userAnimationDirty, false);
  assert.deepEqual(handle.stats(), {skipped: 100, applied: 1});
  node.matrix = new C.Matrix4(2, 0, 0, 0, 0, 3.5);
  assert.equal(node._runtimeNode._transformDirty, true, 'a changed value is applied');
  assert.equal(node.matrix[5], 3.5);
});

test('every assignment leaves the node exactly as Cesium would, including the first and undefined', () => {
  const reference = cesium(), patched = cesium();
  skipUnchangedNodeMatrices(patched);
  const a = new reference.Model(), b = new patched.Model();
  const na = a.getNode('Facility'), nb = b.getNode('Facility');
  assert.ok(Object.hasOwn(nb, 'matrix') && !Object.hasOwn(na, 'matrix'));
  const values = [
    null, undefined,
    [1, 0, 0, 0, 0, 1], // equal to the original, but not yet user-animated: must be applied
    [1, 0, 0, 0, 0, 1], [2, 0, 0, 0, 0, 1], [2, 0, 0, 0, 0, 1], undefined, [2, 0, 0, 0, 0, 1], [2, 0, 0, 0, 0, 1],
  ];
  for (const value of values) {
    na.matrix = value && new reference.Matrix4(...value);
    nb.matrix = value && new patched.Matrix4(...value);
    assert.deepEqual(state(b, nb), state(a, na), `after ${JSON.stringify(value)}`);
  }
  assert.equal(nb._runtimeNode.userAnimated, true);
});

test('release returns getNode to Cesium', () => {
  const C = cesium(), original = C.Model.prototype.getNode, handle = skipUnchangedNodeMatrices(C);
  assert.notEqual(C.Model.prototype.getNode, original);
  handle.release();
  assert.equal(C.Model.prototype.getNode, original);
  assert.equal(C.Model.prototype.aerodtUnchangedNodes, undefined);
});
