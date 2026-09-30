// Cesium selects a more detailed terrain tile before its WebGL shader is
// linked. Parallel compilation keeps the frame moving, but skipping that draw
// exposes the sky for a frame. Keep the last actually drawable ancestor under
// the new children until every child shader in that area is ready instead.
//
// The adapter is deliberately limited to the opaque globe path in Cesium
// 1.143. Its provider internals are checked at installation; if they differ,
// the normal Cesium selection path remains in force. No tile is held back from
// loading and no shader is linked synchronously by this adapter.
export function retainGlobeTiles(scene, parallelCompile, {maxFallbacks = 32} = {}) {
  const provider = scene?.globe?._surface?._tileProvider;
  const quadtree = provider?._quadtree;
  const gl = scene?.context?._gl;
  if (!provider || !quadtree || !gl?.getExtension?.('KHR_parallel_shader_compile') || !parallelCompile?.prepare ||
      !Array.isArray(quadtree._tilesToRender) ||
      !Array.isArray(provider._tilesToRenderByTextureCount) ||
      !Array.isArray(provider._drawCommands) ||
      typeof provider.showTileThisFrame !== 'function' ||
      typeof provider.endUpdate !== 'function' ||
      typeof provider.updateForPick !== 'function') return null;
  if (provider.aerodtGlobeTileRetention) return provider.aerodtGlobeTileRetention;

  const originalEnd = provider.endUpdate;
  const originalPick = provider.updateForPick;
  const counters = {fallbackFrames: 0, substitutedTiles: 0, pendingWithoutFallbackFrames: 0,
    pendingWithoutCandidateFrames: 0, pendingWithUnreadyParentFrames: 0};
  let lastDrawn = new Set();
  let activeCommands = null;
  let auxiliaryDepth = 0;

  provider.endUpdate = function (frameState) {
    const selected = this._quadtree?._tilesToRender;
    if (auxiliaryDepth) {
      activeCommands = null;
      return originalEnd.call(this, frameState);
    }
    if (!frameState?.passes?.render || frameState.globeTranslucencyState?.translucent ||
        !Array.isArray(selected) || !Array.isArray(frameState.commandList)) {
      activeCommands = null;
      lastDrawn.clear();
      return originalEnd.call(this, frameState);
    }

    const selectedSet = new Set(selected);
    const start = frameState.commandList.length;
    originalEnd.call(this, frameState);
    const selectedDraws = frameState.commandList.slice(start);
    // Cesium executes the log-depth/HDR/shadow derivative, not necessarily the
    // provider's base command. Build those derivatives at the same scene
    // boundary Cesium uses later and preflight the program that will draw.
    const readyPrograms = new Map();
    const canDraw = command => {
      scene.updateDerivedCommands?.(command);
      let render = command;
      if (frameState.useLogDepth && render.derivedCommands?.logDepth?.command)
        render = render.derivedCommands.logDepth.command;
      if (scene._hdr && render.derivedCommands?.hdr?.command)
        render = render.derivedCommands.hdr.command;
      if (frameState.shadowState?.lightShadowsEnabled && render.receiveShadows &&
          render.derivedCommands?.shadows?.receiveCommand)
        render = render.derivedCommands.shadows.receiveCommand;
      const shader = render.shaderProgram ?? render._shaderProgram;
      if (!readyPrograms.has(shader)) readyPrograms.set(shader, parallelCompile.prepare(gl, shader));
      return readyPrograms.get(shader);
    };
    const selectedCommands = new Map();
    for (const command of selectedDraws) {
      if (selectedSet.has(command.owner)) {
        if (!selectedCommands.has(command.owner)) selectedCommands.set(command.owner, []);
        selectedCommands.get(command.owner).push(command);
      }
    }
    const readyTiles = new Set();
    for (const tile of selected) {
      const commands = selectedCommands.get(tile);
      if (commands?.length && commands.every(canDraw)) readyTiles.add(tile);
    }
    if (readyTiles.size === selectedSet.size) {
      activeCommands = null;
      lastDrawn = readyTiles;
      return;
    }

    const descendants = new Map();
    // Do not create extra terrain commands on the common ready path. Only a
    // pending shader triggers the coarse-parent search and second small pass.
    for (const tile of selected) {
      let candidate = null;
      for (let parent = tile.parent; parent; parent = parent.parent) {
        if (lastDrawn.has(parent) && parent.data?.imagery) {candidate = parent; break;}
      }
      if (!candidate && !lastDrawn.has(tile)) {
        const targetLevel = Math.max(0, tile.level - 8);
        for (let parent = tile.parent; parent; parent = parent.parent) {
          if (parent.level <= targetLevel && parent.data?.imagery &&
              (parent.data.vertexArray || parent.data.fill?.vertexArray)) {
            candidate = parent;
            break;
          }
        }
      }
      if (candidate && !selectedSet.has(candidate) &&
          (descendants.has(candidate) || descendants.size < maxFallbacks)) {
        if (!descendants.has(candidate)) descendants.set(candidate, []);
        descendants.get(candidate).push(tile);
      }
    }
    const needed = [...descendants].filter(([, children]) => children.some(child => !readyTiles.has(child)));
    if (!needed.length) {
      counters.pendingWithoutFallbackFrames++;
      counters.pendingWithoutCandidateFrames++;
      activeCommands = null;
      lastDrawn = readyTiles;
      return;
    }
    // Cesium's provider only exposes command creation through endUpdate.
    // Re-run it for the few fallback parents, with the selected-tile buckets
    // temporarily out of sight; otherwise every selected child would be
    // rebuilt a second time. Restore the provider's frame state afterward.
    const savedBuckets = this._tilesToRenderByTextureCount;
    const savedLoaded = this._hasLoadedTilesThisFrame;
    const savedFill = this._hasFillTilesThisFrame;
    this._tilesToRenderByTextureCount = [];
    this._hasLoadedTilesThisFrame = false;
    this._hasFillTilesThisFrame = false;
    try {
      for (const [parent] of needed) this.showTileThisFrame(parent, frameState);
      originalEnd.call(this, frameState);
    } finally {
      this._tilesToRenderByTextureCount = savedBuckets;
      this._hasLoadedTilesThisFrame = savedLoaded;
      this._hasFillTilesThisFrame = savedFill;
    }
    const parentDraws = frameState.commandList.slice(start + selectedDraws.length);
    const parentCommands = new Map();
    for (const command of parentDraws) {
      if (!parentCommands.has(command.owner)) parentCommands.set(command.owner, []);
      parentCommands.get(command.owner).push(command);
    }
    const fallback = new Set();
    const carry = new Set();
    for (const [parent] of needed) {
      const commands = parentCommands.get(parent);
      if (commands?.length && commands.every(canDraw)) fallback.add(parent);
      else carry.add(parent); // A just-changing parent shader may finish next frame.
    }
    if (selected.some(tile => !readyTiles.has(tile)) && !fallback.size) {
      counters.pendingWithoutFallbackFrames++;
      if (carry.size) counters.pendingWithUnreadyParentFrames++;
    }
    if (fallback.size) {
      counters.fallbackFrames++;
      for (const parent of fallback) {
        counters.substitutedTiles += descendants.get(parent).length;
        this._quadtree._tileReplacementQueue?.markTileRendered?.(parent);
      }
    }
    const hidden = new Set();
    for (const parent of fallback) for (const child of descendants.get(parent)) hidden.add(child);
    // Only commands emitted by this endUpdate are touched. The same list is
    // also used by the immediate pick pass, filtered in updateForPick below.
    const visible = [...selectedDraws, ...parentDraws].filter(command =>
      !hidden.has(command.owner) &&
      (!descendants.has(command.owner) || fallback.has(command.owner)));
    frameState.commandList.splice(start, selectedDraws.length + parentDraws.length, ...visible);
    activeCommands = new Set(visible);
    lastDrawn = new Set([...readyTiles].filter(tile => !hidden.has(tile)));
    for (const parent of fallback) lastDrawn.add(parent);
    for (const parent of carry) lastDrawn.add(parent);
  };

  provider.updateForPick = function (frameState) {
    const start = frameState.commandList.length;
    originalPick.call(this, frameState);
    if (!activeCommands || frameState.globeTranslucencyState?.translucent) return;
    const added = frameState.commandList.slice(start).filter(command => activeCommands.has(command));
    frameState.commandList.splice(start, frameState.commandList.length - start, ...added);
  };

  const handle = {
    stats: () => ({...counters}),
    pauseForAuxiliary() {
      auxiliaryDepth++;
      let resumed = false;
      return () => {if (!resumed) {auxiliaryDepth--; resumed = true;}};
    },
    release() {
      if (provider.endUpdate === wrappedEnd) provider.endUpdate = originalEnd;
      if (provider.updateForPick === wrappedPick) provider.updateForPick = originalPick;
      delete provider.aerodtGlobeTileRetention;
      lastDrawn.clear(); activeCommands = null;
    },
  };
  const wrappedEnd = provider.endUpdate, wrappedPick = provider.updateForPick;
  provider.aerodtGlobeTileRetention = handle;
  return handle;
}
