// Preparation of an invisible spare cockpit. The visible aircraft keeps its
// own model. Do not change a camera, a material or the number of primitives.
//
// Cesium 1.143 resolves the very same glTF URL for every view of a buffer.
// Cache one relative name during this synchronous loader call only. Never
// retain a URL on the scene, or across a change of the document base.
function loadBuffers(resolve, model, update, frame) {
  const original = resolve?._implementation;
  if (typeof original !== 'function' || !Object.getOwnPropertyDescriptor(resolve, '_implementation')?.writable)
    return update.call(model, frame);
  let last, base, value;
  function lookup(url, from, page) {
    if (from != null || typeof url !== 'string' || page !== globalThis.document || !page)
      return original.apply(this, arguments);
    const root = page.baseURI;
    if (typeof root !== 'string') return original.apply(this, arguments);
    if (last === url && base === root) return value;
    value = original.apply(this, arguments);
    last = url;
    base = root;
    return value;
  }
  resolve._implementation = lookup;
  try {
    return update.call(model, frame);
  } finally {
    if (resolve._implementation === lookup) resolve._implementation = original;
  }
}

// Model.update installs its graph and updates imagery before constructing
// the first commands. Intercept only these two instances, never a prototype.
// The last callback it appends after command creation is the ready signal.
function firstBuild(C, model, update, frame) {
  const imagery = model._modelImagery;
  const prepare = imagery?.update;
  const canHook = (object, key) => Object.isExtensible(object) && !Object.hasOwn(object, key) &&
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(object) ?? {}, key)?.writable;
  const queue = frame.afterRender;
  if (!Array.isArray(queue) || !Object.isExtensible(queue) || !C.SceneMode || frame.mode !== C.SceneMode.SCENE3D ||
      typeof prepare !== 'function' || !canHook(imagery, 'update')) {
    loadBuffers(C.getAbsoluteUri, model, update, frame);
    return;
  }
  let graph, job, build;
  function capture(resources, state) {
    const nodes = graph._runtimeNodes;
    if (job || state !== frame || !Array.isArray(nodes) || nodes.length < 32 ||
        !Array.isArray(resources?.nodeRenderResources)) return build.call(this, resources, state);
    job = {graph, resources, build, next: 0, after: queue.length, frame: frame.frameNumber,
      context: state.context, mode: state.mode, scene3DOnly: state.scene3DOnly};
  }
  function prepareImages() {
    const result = prepare.apply(this, arguments);
    const current = model._sceneGraph;
    if (!graph && current?._model === model && typeof current.createDrawCommands === 'function' &&
        canHook(current, 'createDrawCommands')) {
      graph = current;
      build = graph.createDrawCommands;
      graph.createDrawCommands = capture;
    }
    return result;
  }
  imagery.update = prepareImages;
  try {
    loadBuffers(C.getAbsoluteUri, model, update, frame);
  } finally {
    if (imagery.update === prepareImages) delete imagery.update;
    if (graph?.createDrawCommands === capture) delete graph.createDrawCommands;
  }
  if (!job) return;
  // A different sequence must still finish synchronously with the original
  // callbacks untouched. No polling or editing of the model's ready flag.
  if (queue.length !== job.after + 1 || typeof queue[job.after] !== 'function' ||
      !model._drawCommandsBuilt || model.ready || job.graph !== model._sceneGraph) {
    build.call(job.graph, job.resources, frame);
    return;
  }
  job.finish = queue.pop();
  return job;
}

// createDrawCommands in this revision pairs runtime nodes and their render
// resources by index. Pass it matching subarrays, with the original objects,
// in order. Model destruction still owns every vertex array and program.
function advance(job, now) {
  const nodes = job.graph._runtimeNodes;
  const stop = now() + 4;
  const state = {context: job.context, mode: job.mode, scene3DOnly: job.scene3DOnly};
  do {
    const start = job.next;
    let count = 0;
    while (job.next < nodes.length && count < 18) {
      count += nodes[job.next++]?.runtimePrimitives?.length ?? 0;
    }
    const graph = Object.create(job.graph), resources = Object.create(job.resources);
    graph._runtimeNodes = nodes.slice(start, job.next);
    resources.nodeRenderResources = job.resources.nodeRenderResources.slice(start, job.next);
    job.build.call(graph, resources, state);
  } while (job.next < nodes.length && now() < stop);
  return job.next === nodes.length;
}

export function prepareSpareCabin(C, scene, model, update, reserved, now) {
  if (C?.VERSION !== '1.143.0' || !reserved || model.ready) return update;
  let job, signalled;
  return function load(frame) {
    if (model.ready) return update.call(model, frame);
    if (signalled !== undefined && signalled === frame.frameNumber && model._drawCommandsBuilt) return;
    // A reset before admission invalidates the first graph. Cesium owns
    // its partial resources and rebuilds them on its next normal update.
    if (job && (!model._drawCommandsBuilt || model._sceneGraph !== job.graph)) job = undefined;
    if (job) {
      if (frame.passes.pick || !frame.passes.render || frame.frameNumber === job.frame) return;
      job.frame = frame.frameNumber;
      if (advance(job, now)) {
        const {graph, finish} = job;
        frame.afterRender.push(() => {
          if (!model.isDestroyed?.() && model._sceneGraph === graph && model._drawCommandsBuilt && !model.ready)
            return finish();
        });
        signalled = frame.frameNumber;
        job = undefined;
      }
      scene.requestRender?.();
      return;
    }
    if (model._drawCommandsBuilt || frame.passes.pick || !frame.passes.render ||
        !Number.isFinite(frame.frameNumber) || !reserved()) return update.call(model, frame);
    job = firstBuild(C, model, update, frame);
    if (job) scene.requestRender?.();
  };
}
