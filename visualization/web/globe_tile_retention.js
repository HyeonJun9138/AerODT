// Cesium selects a more detailed terrain tile before its WebGL shader is
// linked. Parallel compilation keeps the frame moving, but skipping that draw
// exposes the sky for a frame. Keep the last actually drawable ancestor under
// the new children until every child shader in that area is ready instead.
//
// The adapter is deliberately limited to the opaque globe path in Cesium
// 1.143. Its provider internals are checked at installation; if they differ,
// the normal Cesium selection path remains in force. No tile is held back from
// loading and no shader is linked synchronously by this adapter.
//
// A stand-in covers its whole rectangle, so every selected tile under it is
// taken out of the frame with the pending one. That is right for a parent one
// or two levels up. It is wrong for the far ancestor kept as the last resort:
// one pending tile at the horizon brought in a level 4 tile (all of Korea in
// one flat colour) and with it hid every finished tile of the city in front of
// the camera, for as long as any tile under it was still linking (1.5 s of
// grey ground while zooming in on Yeouido, 2026-12-09). So a stand-in is only
// used where the finished ground it would hide is at most `maxHiddenLevels`
// finer than itself; otherwise that one pending tile waits for its own program
// (Cesium's ordinary path) and the rest of the picture stays as it is.

function outsideShadowFrustum(command,eye,far){
  const sphere=command.boundingVolume,c=sphere?.center;
  if(!eye||!c||!Number.isFinite(far))return false;
  const dx=c.x-eye.x,dy=c.y-eye.y,dz=c.z-eye.z,r=far+sphere.radius;
  return dx*dx+dy*dy+dz*dz>r*r;
}

// The aircraft shadow is local. Compiling the shadow derivative of every
// satellite tile at sunrise both stalls the camera and removes the entire
// terrain while those derivatives are pending (even the parents use them).
// Keep the ordinary program resident and make only the shadow optional.
function terrainShadow(scene,frame,parallel,gl){
  const sun=scene.shadowMap,state=frame.shadowState;
  if(!(sun?.enabled||state?.lightShadowsEnabled)||!sun||!Array.isArray(frame.afterRender)||
      !parallel.warm||!Number.isFinite(frame.frameNumber))return null;
  const lights=state?.lightShadowMaps;
  if(lights?.length&&(lights.length!==1||lights[0]!==sun))return null;
  const active=sun.enabled&&state?.lightShadowsEnabled,eye=scene.camera?.positionWC;
  const ordinary=[],ready=new Map();
  const unlit=command=>{
    command.receiveShadows=false;
    if(!ordinary.length)frame.afterRender.push(()=>{
      for(const draw of ordinary)draw.receiveShadows=true;
    });
    ordinary.push(command);
  };
  return {
    select(command){
      // Cesium gathers the current shadow maps after primitive update.
      // Ignore the previous frame's shadow flag when the light changes.
      if(command.receiveShadows&&(!active||outsideShadowFrustum(command,eye,sun.maximumDistance)))unlit(command);
    },
    available(command,base,lit){
      const shader=lit.shaderProgram??lit._shaderProgram;
      if((base.shaderProgram??base._shaderProgram)?._program){
        if(shader?._program)return true;
        if(!ready.has(shader))ready.set(shader,parallel.warm(gl,shader,frame.frameNumber));
        if(ready.get(shader))return true;
      }
      unlit(command);
      return false;
    }
  };
}

export function retainGlobeTiles(scene, parallelCompile, {maxFallbacks = 32, maxHiddenLevels = 3} = {}) {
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
    pendingWithoutCandidateFrames: 0, pendingWithUnreadyParentFrames: 0, refusedCoarseFrames: 0, coarsestFallbackGap: 0};
  let lastDecision = null;
  let lastDrawn = new Set();
  let drawnFallbacks = null;
  let activeCommands = null;
  let auxiliaryDepth = 0;

  provider.endUpdate = function (frameState) {
    const selected = this._quadtree?._tilesToRender;
    if (auxiliaryDepth) {
      activeCommands = null;
      return originalEnd.call(this, frameState);
    }
    drawnFallbacks = null;
    if (!frameState?.passes?.render || frameState.globeTranslucencyState?.translucent ||
        !Array.isArray(selected) || !Array.isArray(frameState.commandList)) {
      activeCommands = null;
      lastDrawn.clear();
      return originalEnd.call(this, frameState);
    }

    const selectedSet = new Set(selected);
    const start = frameState.commandList.length;
    originalEnd.call(this, frameState);
    const end = frameState.commandList.length;
    // Cesium executes the log-depth/HDR/shadow derivative, not necessarily the
    // provider's base command. Build those derivatives at the same scene
    // boundary Cesium uses later and preflight the program that will draw.
    const readyPrograms = new Map();
    let stagedPrograms;
    const shadow=terrainShadow(scene,frameState,parallelCompile,gl);
    const canDraw = (command, refinements=false) => {
      shadow?.select(command);
      scene.updateDerivedCommands?.(command);
      let render = command;
      if (frameState.useLogDepth && render.derivedCommands?.logDepth?.command)
        render = render.derivedCommands.logDepth.command;
      if (scene._hdr && render.derivedCommands?.hdr?.command)
        render = render.derivedCommands.hdr.command;
      if (frameState.shadowState?.lightShadowsEnabled && render.receiveShadows) {
        const lit=render.derivedCommands?.shadows?.receiveCommand;
        if(lit&&(!shadow||shadow.available(command,render,lit)))render=lit;
      }
      const shader = render.shaderProgram ?? render._shaderProgram;
      if(refinements&&shader&&!shader._program&&parallelCompile.warm&&Number.isFinite(frameState.frameNumber)){
        // A parent already covers these children. Budget the driver's final
        // native links too, before giving that ground to a group of siblings.
        for(let p=command.owner?.parent;p;p=p.parent)if(lastDrawn.has(p)){
          stagedPrograms??=new Map();
          if(!stagedPrograms.has(shader))stagedPrograms.set(shader,parallelCompile.warm(gl,shader,frameState.frameNumber));
          return stagedPrograms.get(shader);
        }
      }
      if (!readyPrograms.has(shader)) readyPrograms.set(shader, parallelCompile.prepare(gl, shader));
      return readyPrograms.get(shader);
    };
    const readyTiles = new Set(), blocked = new Set();
    for (let i=start;i<end;i++) {
      const command=frameState.commandList[i], tile=command.owner;
      if (!selectedSet.has(tile)||blocked.has(tile)) continue;
      if (canDraw(command,true)) readyTiles.add(tile);
      else {blocked.add(tile);readyTiles.delete(tile);}
    }
    if (readyTiles.size === selectedSet.size) {
      activeCommands = null;
      lastDrawn = readyTiles;
      return;
    }

    const choices = new Map(), candidates = new Set();
    // Do not create extra terrain commands on the common ready path. Only a
    // pending shader triggers the coarse-parent search and second small pass.
    for (const tile of selected) {
      if (readyTiles.has(tile)) continue;
      let previous, photo, coarse;
      for (let parent = tile.parent; parent; parent = parent.parent) {
        const data = parent.data;
        if (!data?.imagery || selectedSet.has(parent)) continue;
        if (!previous && lastDrawn.has(parent)) previous = parent;
        if (!(data.vertexArray || data.fill?.vertexArray)) continue;
        if (!photo && data.imagery.some(entry => {
          const image = entry.readyImagery;
          const texture = entry.useWebMercatorT ? image?.textureWebMercator : image?.texture;
          return texture?.width > 1 && image.imageryLayer?.show !== false && image.imageryLayer?.alpha !== 0;
        })) photo = parent;
        if (!coarse && parent.level <= Math.max(0, tile.level - 8)) coarse = parent;
        if (previous && photo && coarse) break;
      }
      // One bounded preparation pass. A nearby photo may already use a linked
      // shader. A previously shown or coarse mesh remains its backup.
      const parents = [...new Set([previous, photo, coarse].filter(Boolean))].sort((a,b) => b.level - a.level);
      const available = [];
      for (const parent of parents) {
        if (!candidates.has(parent) && candidates.size >= maxFallbacks) continue;
        candidates.add(parent);
        available.push(parent);
      }
      if (available.length) choices.set(tile, available);
    }
    if (!candidates.size) {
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
      for (const parent of candidates) this.showTileThisFrame(parent, frameState);
      originalEnd.call(this, frameState);
    } finally {
      this._tilesToRenderByTextureCount = savedBuckets;
      this._hasLoadedTilesThisFrame = savedLoaded;
      this._hasFillTilesThisFrame = savedFill;
    }
    const selectedDraws = frameState.commandList.slice(start,end);
    const parentDraws = frameState.commandList.slice(end);
    const parentCommands = new Map();
    for (const command of parentDraws) {
      if (!parentCommands.has(command.owner)) parentCommands.set(command.owner, []);
      parentCommands.get(command.owner).push(command);
    }
    // The finest finished tile under each candidate: what using it would take out of the picture.
    const finest = new Map();
    for (const tile of readyTiles) {
      for (let p = tile.parent; p; p = p.parent) {
        if (candidates.has(p) && !(finest.get(p) >= tile.level)) finest.set(p, tile.level);
      }
    }
    const fallback = new Set(), prepared = new Map(), refused = new Set();
    for (const parents of choices.values()) {
      for (const parent of parents) {
        if (!prepared.has(parent)) {
          const commands = parentCommands.get(parent);
          prepared.set(parent, Boolean(commands?.length && commands.every(command=>canDraw(command))));
        }
        if (!prepared.get(parent)) continue;
        // Far coarser than finished ground it would cover: leave that ground alone (see the top of this file).
        if ((finest.get(parent) ?? -1) - parent.level > maxHiddenLevels) {refused.add(parent); continue;}
        fallback.add(parent); break;
      }
    }
    if (refused.size) counters.refusedCoarseFrames++;
    if (selected.some(tile => !readyTiles.has(tile)) && !fallback.size) {
      counters.pendingWithoutFallbackFrames++;
      counters.pendingWithUnreadyParentFrames++;
    }
    // A parent covers its entire rectangle. Drawing even an already-linked
    // sibling/descendant through it creates overlapping depth and imagery.
    function coveredByFallback(tile) {
      for (let p = tile.parent; p; p = p.parent) if (fallback.has(p)) return true;
      return false;
    }
    const hidden = new Set();
    if (fallback.size) {
      for (const parent of fallback) if (coveredByFallback(parent)) fallback.delete(parent);
      for (const tile of selected) if (coveredByFallback(tile)) hidden.add(tile);
      drawnFallbacks = fallback;
      counters.fallbackFrames++;
      counters.substitutedTiles += hidden.size;
      for (const parent of fallback) {
        this._quadtree._tileReplacementQueue?.markTileRendered?.(parent);
        counters.coarsestFallbackGap = Math.max(counters.coarsestFallbackGap, (finest.get(parent) ?? parent.level) - parent.level);
      }
    }
    // What this frame decided, for a check from outside (levels only).
    lastDecision = {frame: frameState.frameNumber, fallback: [...fallback].map(tile => tile.level),
      refused: [...refused].map(tile => tile.level),
      waiting: selected.filter(tile => !readyTiles.has(tile) && !hidden.has(tile)).map(tile => tile.level)};
    // Only commands emitted by this endUpdate are touched. The same list is
    // also used by the immediate pick pass, filtered in updateForPick below.
    const visible = selectedDraws.filter(command => !hidden.has(command.owner))
      .concat(parentDraws.filter(command => fallback.has(command.owner)));
    frameState.commandList.splice(start, selectedDraws.length + parentDraws.length, ...visible);
    activeCommands = new Set(visible);
    lastDrawn = new Set([...readyTiles].filter(tile => !hidden.has(tile)));
    for (const parent of fallback) lastDrawn.add(parent);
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
    lastDecision: () => lastDecision,
    isDrawingFallback: tile => drawnFallbacks?.has(tile) ?? false,
    pauseForAuxiliary() {
      auxiliaryDepth++;
      let resumed = false;
      return () => {if (!resumed) {auxiliaryDepth--; resumed = true;}};
    },
    release() {
      if (provider.endUpdate === wrappedEnd) provider.endUpdate = originalEnd;
      if (provider.updateForPick === wrappedPick) provider.updateForPick = originalPick;
      delete provider.aerodtGlobeTileRetention;
      lastDrawn.clear(); drawnFallbacks = null; activeCommands = null;
    },
  };
  const wrappedEnd = provider.endUpdate, wrappedPick = provider.updateForPick;
  provider.aerodtGlobeTileRetention = handle;
  return handle;
}
