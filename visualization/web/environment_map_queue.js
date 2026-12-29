// Each scene's environment-map work stays in its own scene.
//
// Cesium lights a model or a tileset from a small picture of its surroundings that it works out on
// the graphics card, a few steps a frame (DynamicEnvironmentMapManager). Steps that do not fit a
// frame wait in one list for the whole page (`_nextFrameCommandQueue`, Cesium 1.143), and whichever
// scene draws next takes them. A page with one scene never notices. The drone studio has two (the
// pilot's view and the drone's camera), each with its own WebGL context: a step made for one was run
// in the other, on textures that belong to another context, and the browser refused every call of
// it. Measured 2026-11-22 each time the studio opened: 74 to 202 complaints in the console
// ("framebufferTexture2D: object does not belong to this context", "drawElements: no valid shader
// program in use", "Framebuffer is incomplete"), 74 textures attached in the wrong context, all of
// them the pilot view's attached in the camera's. The step is counted as done all the same, so what
// it should have drawn is never drawn.
//
// Here each waiting step remembers the scene it was made in, and a scene is offered only its own.
// Cesium's two functions are wrapped, not replaced: what they do with the steps they are given is
// theirs. If Cesium no longer has them the page is left as it is.
export function keepEnvironmentMapWorkInItsScene(C) {
  const manager = C?.DynamicEnvironmentMapManager;
  if (!manager || typeof manager._queueCommand !== 'function' || typeof manager._updateCommandQueue !== 'function' ||
      !Array.isArray(manager._nextFrameCommandQueue)) return null;
  if (manager.aerodtSceneQueues) return manager.aerodtSceneQueues;
  const queue = manager._queueCommand, update = manager._updateCommandQueue;
  const home = new WeakMap();
  const stats = {held: 0};
  manager._queueCommand = (command, frameState) => {
    if (command && typeof command === 'object' && frameState?.context) home.set(command, frameState.context);
    return queue(command, frameState);
  };
  manager._updateCommandQueue = frameState => {
    const context = frameState?.context, waiting = manager._nextFrameCommandQueue;
    // What was cancelled, or belongs to something that is gone, goes to Cesium, which drops it: its scene may never draw again.
    const elsewhere = context ? waiting.filter(command => home.has(command) && home.get(command) !== context &&
      !command.canceled && !command.owner?.isDestroyed?.()) : [];
    if (!elsewhere.length) return update(frameState);
    // Only this scene's steps are offered to it; the others wait behind what it leaves.
    const own = waiting.filter(command => !elsewhere.includes(command));
    waiting.length = 0;
    waiting.push(...own);
    try {
      return update(frameState);
    } finally {
      manager._nextFrameCommandQueue.push(...elsewhere);
      stats.held += elsewhere.length;
    }
  };
  const kept = {
    stats() {return {...stats};},
    // Cesium's own functions again.
    release() {
      manager._queueCommand = queue;
      manager._updateCommandQueue = update;
      delete manager.aerodtSceneQueues;
    },
  };
  manager.aerodtSceneQueues = kept;
  return kept;
}
