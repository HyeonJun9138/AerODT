// Drops a model node matrix assignment that changes nothing.
//
// ModelVisualizer re-applies every entity's nodeTransformations on every frame,
// changed or not: it builds the matrix and assigns ModelNode.matrix, and that
// assignment marks the node and the model's animation state dirty. The next
// Model.update then walks the node's subtree again (a fresh Matrix4 per node),
// rewrites each primitive's draw-command matrix, and every one of those draw
// commands recomputes its bounding volume and derived commands. The vertiport
// facility models (charging cabinets and boarding pavilions: one node scaled
// to each site, 264 of them across the network) never move. Over an 18 s
// cockpit turn at 3440x1271 (2026-09-23) that re-application was 3.2 ms of
// every frame and a sixth of all the garbage the page made.
//
// An assignment of the value a node already holds, to a node already under
// user control, is dropped: its transform, userAnimated and every matrix
// derived from them would come out bit-identical. Any other assignment (a new
// value, the first one, or undefined restoring the original) goes through
// unchanged, so rotor spin and control surfaces animate exactly as before.
// ModelNode's accessor is not configurable, so each node handed out by
// Model.getNode gets its own. Display only; revalidate against the Cesium
// source when upgrading.
export function skipUnchangedNodeMatrices(C) {
  const model = C?.Model?.prototype;
  const descriptor = C?.ModelNode?.prototype && Object.getOwnPropertyDescriptor(C.ModelNode.prototype, 'matrix');
  if (!model || typeof model.getNode !== 'function' || !descriptor?.get || !descriptor?.set || !C.Matrix4?.equals) return null;
  if (model.aerodtUnchangedNodes) return model.aerodtUnchangedNodes;
  const stats = {skipped: 0, applied: 0};
  // Read once: a read through the Cesium namespace is a getter call (33 ns).
  const equals = C.Matrix4.equals;
  const {get, set} = descriptor;
  const matrix = {
    configurable: true,
    get,
    set(value) {
      const runtime = this._runtimeNode;
      if (value !== undefined && value !== null && runtime?.userAnimated === true && equals(runtime.transform, value)) {
        stats.skipped++;
        return;
      }
      stats.applied++;
      set.call(this, value);
    },
  };
  const getNode = model.getNode;
  model.getNode = function (name) {
    const node = getNode.call(this, name);
    if (node && !Object.hasOwn(node, 'matrix')) Object.defineProperty(node, 'matrix', matrix);
    return node;
  };
  const handle = {
    stats() {return {...stats};},
    // Nodes already handed out keep their (equivalent) accessor.
    release() {
      if (model.getNode !== getNode) model.getNode = getNode;
      delete model.aerodtUnchangedNodes;
    },
  };
  model.aerodtUnchangedNodes = handle;
  return handle;
}
