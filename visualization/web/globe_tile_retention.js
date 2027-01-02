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
//
// Where a photograph fades in over another one (vworld_imagery.js marks such a
// layer `aerodtComing`), every tile needs a program with more pictures at one
// blow, and so does every ancestor: nothing was left to stand in, and half of
// the ground was sky for as long as the link took. Such a tile stands in for
// itself. It is drawn without that layer, or with a breath of it where it has
// just gone, by the program it had until then.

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

// Turns the layers that fade in or out off where they show and on, unseen, where they do not. Returns how to turn them back.
import {PICTURE_STEPS} from './ground_programs.js';

const FAINT = .004;
function turnFading(layers) {
  const were = [];
  for (let i = 0; i < (layers?.length ?? 0); i++) {
    const layer = layers.get(i);
    if (layer?.aerodtComing && layer.show) were.push([layer, layer.alpha]);
  }
  for (const [layer, alpha] of were) layer.alpha = alpha > 0 ? 0 : FAINT;
  return were.length ? {seen: were.some(([, alpha]) => alpha > .5), back: () => {for (const [layer, alpha] of were) layer.alpha = alpha;}} : null;
}

// A close tile can have two different photographs of exactly the same
// ground. During a link the one above can stand on its own only if opaque
// national imagery covers the whole tile. Full-width bands in the same
// projection suffice. Coastlines, partial coverage and error pixels keep
// the world image. Never detach any of Cesium's tile references.
function coveredWorld(tile) {
  if(!(tile.level>=14))return;
  let world;
  const bands=[];
  for(const entry of tile.data?.imagery??[]){
    const image=entry.readyImagery, layer=image?.imageryLayer;
    if(!layer?.show||layer.alpha!==1)continue;
    if(layer.aerodtRole==='world_imagery')world=layer;
    if(layer.aerodtRole!=='vworld'||!layer.aerodtPhoto||!layer.aerodtComing||
        !entry.useWebMercatorT||!(image.textureWebMercator?.width>1)||!(image.level>=tile.level))continue;
    const r=entry.textureCoordinateRectangle;
    if(r?.x<=0&&r.z>=1)bands.push(r);
  }
  if(!world||!bands.length)return;
  let top=0;
  for(const r of bands.sort((a,b)=>a.y-b.y)){
    if(r.y>top)return;
    top=Math.max(top,r.w);
    if(top>=1)return world;
  }
}

// The overview and the first low-altitude photographs use the same material,
// with different vertex layouts and day texture counts. Reuse only the exact
// unrolled blend emitted by Cesium 1.143 for this scene. Never change a live
// shader: if its structure differs, let Cesium build all variants as usual.
function imageryLayers(fs,count,next) {
  const src=fs.sources?.at(-1), sample='color = sampleAndBlend(';
  if(!src||!fs.clone||!fs.defines.includes('APPLY_SATURATION'))return;
  const start=src.indexOf(sample),second=src.indexOf(sample,start+sample.length);
  if(start<0||second<=start)return;
  const row=src.slice(start,second),stop=start+count*row.length;
  const rows=n=>Array.from({length:n},(_,i)=>row.replaceAll('[0]','['+i+']')).join('');
  if(!row.includes('u_dayTextures[0]')||!src.startsWith(rows(count),start)||
     !src.startsWith('return color;',stop))return;
  const layers=fs.clone();
  if(layers.defines===fs.defines||layers.sources===fs.sources)return;
  layers.defines[1]='TEXTURE_UNITS '+next;
  layers.sources[layers.sources.length-1]=src.slice(0,start)+rows(next)+src.slice(stop);
  return layers;
}

function prepareTerrain(C, scene, parallel, gl) {
  if(!C?.VERSION?.startsWith?.('1.143.')||!C.ShaderProgram?.fromCache||
      !C.DrawCommand?.shallowClone||!scene.updateDerivedCommands)return null;
  const held=[], remaining=new Set(['TEXTURE_UNITS 3']);
  const pending=[];
  let variants,attempted=false,lastFrame;
  function variant(command,frame,vs,fs,packed){
    let layout=command.shaderProgram._attributeLocations;
    if(packed){
      const source=vs.clone();
      if(source.defines===vs.defines)return;
      source.defines[1]='QUANTIZATION_BITS12';
      vs=source;
      layout={compressed0:0,compressed1:1,geodeticSurfaceNormal:2};
    }
    const shader=C.ShaderProgram.fromCache({context:scene.context,vertexShaderSource:vs,
      fragmentShaderSource:fs,attributeLocations:layout});
    if(!shader)return;
    held.push(shader);
    let copy=C.DrawCommand.shallowClone(command);
    copy.shaderProgram=shader;
    copy.receiveShadows=copy.castShadows=false;
    scene.updateDerivedCommands(copy);
    if(frame.useLogDepth)copy=copy.derivedCommands?.logDepth?.command??copy;
    if(scene._hdr)copy=copy.derivedCommands?.hdr?.command??copy;
    return copy.shaderProgram;
  }
  function finishOverview(){variants=null;pending.length=0;}
  return {
    prepareOverview(){
      if(attempted||!parallel.warm||C.VERSION!=='1.143.0')return;
      attempted=true;
      // An uncompressed parent, then the compressed photo tiles seen on
      // the descent. The smallest has priority on every overview.
      const [,...more]=PICTURE_STEPS;
      variants=[[more[0],false],...more.map(n=>[n,true])];
    },
    finishOverview,
    offer(command,frame){
      if((!remaining.size&&!variants)||!(scene.camera?.positionCartographic?.height>5000))return;
      const base=command.shaderProgram,vs=base?.vertexShaderSource,fs=base?.fragmentShaderSource;
      const key=fs?.defines?.[1],layout=base?._attributeLocations;
      // The orbital atmosphere drops out before the first close-up. Keep
      // the warm-up slots for the versions actually used on the way down.
      if(key!=='TEXTURE_UNITS '+PICTURE_STEPS[0]||vs?.defines?.[0]!=='APPLY_MATERIAL'||
          vs.defines[1]!==''||vs.defines.includes('GROUND_ATMOSPHERE')||!vs.clone||
          layout?.position3DAndHeight!==0||layout.textureCoordAndEncodedNormals!==1||
          layout.geodeticSurfaceNormal!==2)return;
      try{
        if(remaining.delete(key)){
          const program=variant(command,frame,vs,fs,true);
          if(program)parallel.prepare(gl,program,frame.frameNumber);
        }
        // Only while the initial loading screen is up. At most one new
        // source per frame, two in flight, sharing the global ground limit.
        if(!variants||!scene.aerodtCovered||lastFrame===frame.frameNumber)return;
        lastFrame=frame.frameNumber;
        if(variants.length&&pending.length<2){
          const [units,packed]=variants.shift();
          const layers=imageryLayers(fs,PICTURE_STEPS[0],units);
          const program=layers&&variant(command,frame,vs,layers,packed);
          if(!program){finishOverview();return;}
          pending.push(program);
        }
        for(let i=0;i<pending.length;){
          if(parallel.warm(gl,pending[i],lastFrame))pending.splice(i,1);
          else i++;
        }
        if(!variants.length&&!pending.length)finishOverview();
      }catch{
        // Optional preparation cannot interrupt the real surface pass.
        remaining.clear();finishOverview();
      }
    },
    release(){
      finishOverview();
      for(const shader of held)if(!shader.isDestroyed?.())shader.destroy();
      held.length=0;
    }
  };
}

export function retainGlobeTiles(scene, parallelCompile, {maxFallbacks = 32, maxHiddenLevels = 3, C} = {}) {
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
  const terrain=prepareTerrain(C,scene,parallelCompile,gl);
  const originalPick = provider.updateForPick;
  const counters = {fallbackFrames: 0, plainFrames: 0, substitutedTiles: 0, pendingWithoutFallbackFrames: 0,
    pendingWithoutCandidateFrames: 0, pendingWithUnreadyParentFrames: 0, refusedCoarseFrames: 0, coarsestFallbackGap: 0};
  let lastDecision = null;
  // Selected tiles of the last frame that wait for their own program, and those of them nothing stands in for.
  let late = 0, bare = 0;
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
    late = bare = 0;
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
          if(!stagedPrograms.has(shader))stagedPrograms.set(shader,parallelCompile.warm(gl,shader,frameState.frameNumber,0,false,!scene.aerodtCovered));
          return stagedPrograms.get(shader);
        }
      }
      if (!readyPrograms.has(shader)) {
        readyPrograms.set(shader, parallelCompile.prepare(gl, shader, frameState.frameNumber));
        if(refinements)terrain?.offer(command,frameState);
      }
      return readyPrograms.get(shader);
    };
    const readyTiles = new Set(), blocked = new Set();
    for (let i=start;i<end;i++) {
      const command=frameState.commandList[i], tile=command.owner;
      if (!selectedSet.has(tile)||blocked.has(tile)) continue;
      if (canDraw(command,true)) readyTiles.add(tile);
      else {blocked.add(tile);readyTiles.delete(tile);}
    }
    late = bare = selectedSet.size - readyTiles.size;
    if (readyTiles.size === selectedSet.size) {
      activeCommands = null;
      lastDrawn = readyTiles;
      return;
    }

    // Cesium's provider only exposes command creation through endUpdate.
    // Re-run it for the few tiles in question, with the selected-tile buckets
    // temporarily out of sight; otherwise every selected child would be
    // rebuilt a second time. Restore the provider's frame state afterward.
    const drawsOf = tiles => {
      const savedBuckets = this._tilesToRenderByTextureCount;
      const savedLoaded = this._hasLoadedTilesThisFrame;
      const savedFill = this._hasFillTilesThisFrame;
      const from = frameState.commandList.length;
      this._tilesToRenderByTextureCount = [];
      this._hasLoadedTilesThisFrame = false;
      this._hasFillTilesThisFrame = false;
      try {
        for (const tile of tiles) this.showTileThisFrame(tile, frameState);
        originalEnd.call(this, frameState);
      } finally {
        this._tilesToRenderByTextureCount = savedBuckets;
        this._hasLoadedTilesThisFrame = savedLoaded;
        this._hasFillTilesThisFrame = savedFill;
      }
      const draws = new Map();
      for (const command of frameState.commandList.splice(from)) {
        if (!draws.has(command.owner)) draws.set(command.owner, []);
        draws.get(command.owner).push(command);
      }
      return draws;
    };
    // Tiles as they were before the layer that is fading: those of them whose program for that is there.
    let turned = null;
    const inFront=new Set();
    const before = (tiles,selected=false) => {
      const drawable = new Map();
      const prepare = group => {
        for (const [tile, commands] of drawsOf(group)) {
          if (commands.every(command => canDraw(command))) drawable.set(tile, commands);
        }
      };
      if(tiles.length){
        const close=[];
        let world;
        for(const tile of tiles){
          const under=coveredWorld(tile);
          if(under&&(!world||world===under)){world=under;close.push(tile);}
        }
        if(world){
          world.alpha=0;
          try{prepare(close);}finally{world.alpha=1;}
          if(selected)for(const tile of drawable.keys())inFront.add(tile);
          tiles=tiles.filter(tile=>!drawable.has(tile));
        }
      }
      turned = tiles.length ? turnFading(this._imageryLayers) : null;
      if (!turned) return drawable;
      const streets = new Map();
      try {
        const count=drawable.size;
        prepare(tiles);
        // A cut from the overview can bring the street paint and fine imagery together. In that case even
        // the previous composition is new to the driver. Try the photograph already on this terrain by itself
        // before falling back to coarser terrain. No requests, no changes to other imagery or the tile cache.
        if (turned.seen && drawable.size-count < tiles.length) {
          const bare = [];
          for (const tile of tiles) {
            if (drawable.has(tile)) continue;
            let photo = false, paint = false;
            for (const entry of tile.data?.imagery ?? []) {
              const image = entry.readyImagery, layer = image?.imageryLayer;
              if (!layer?.show || !layer.alpha) continue;
              if (layer.aerodtRole === 'surroundings') {paint = true; streets.set(layer, layer.alpha);}
              if (layer.aerodtRole === 'world_imagery' && (entry.useWebMercatorT ? image.textureWebMercator : image.texture)?.width > 1) photo = true;
            }
            if (photo && paint) bare.push(tile);
          }
          if (bare.length) {
            for (const layer of streets.keys()) layer.alpha = 0;
            prepare(bare);
          }
        }
      } finally {
        for (const [layer, alpha] of streets) layer.alpha = alpha;
        turned.back();
      }
      return drawable;
    };
    const plain = before(selected.filter(tile => !readyTiles.has(tile)),true);
    // As long as it can hardly be seen nobody misses it. Later a parent that has it comes first.
    const alone = turned && !turned.seen ? new Set(plain.keys()) : inFront;
    const choices = new Map(), candidates = new Set();
    // Do not create extra terrain commands on the common ready path. Only a
    // pending shader triggers the coarse-parent search and second small pass.
    for (const tile of selected) {
      if (readyTiles.has(tile) || alone.has(tile)) continue;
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
    if (!candidates.size && !plain.size) {
      counters.pendingWithoutFallbackFrames++;
      counters.pendingWithoutCandidateFrames++;
      activeCommands = null;
      lastDrawn = readyTiles;
      return;
    }
    const parentCommands = candidates.size ? drawsOf(candidates) : new Map();
    // A tile that is new to the picture has never been drawn without that layer, but the ground it comes from has.
    const older = before([...candidates].filter(parent => !parentCommands.get(parent)?.every(command => canDraw(command))));
    for (const [parent, commands] of older) parentCommands.set(parent, commands);
    const selectedDraws = frameState.commandList.slice(start,end);
    // Protect complete tiles, including the close ones already showing their entire front photograph.
    const finest = new Map();
    for (const tile of [...readyTiles, ...alone]) {
      for (let p = tile.parent; p; p = p.parent) {
        if (candidates.has(p) && !(finest.get(p) >= tile.level)) finest.set(p, tile.level);
      }
    }
    const fallback = new Set(), prepared = new Map(), refused = new Set();
    for (const [tile,parents] of choices) {
      for (const parent of parents) {
        if (!prepared.has(parent)) {
          const commands = parentCommands.get(parent);
          prepared.set(parent, Boolean(commands?.length && commands.every(command=>canDraw(command))));
        }
        if (!prepared.get(parent)) continue;
        // Far coarser than finished ground it would cover: leave that ground alone (see the top of this file).
        // A provisional image also beats a distant parent (level 18 vs 11 in Jamsil).
        // A sibling with no image at all may still need that parent to avoid a hole.
        if ((finest.get(parent) ?? -1) - parent.level > maxHiddenLevels ||
            plain.has(tile) && tile.level - parent.level > maxHiddenLevels) {refused.add(parent); continue;}
        fallback.add(parent); break;
      }
    }
    if (refused.size) counters.refusedCoarseFrames++;
    if (!fallback.size && selected.some(tile => !readyTiles.has(tile) && !plain.has(tile))) {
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
    // The rest of the pending tiles stand in for themselves where they can.
    for (const tile of plain.keys()) if (hidden.has(tile)) plain.delete(tile);
    if (plain.size) counters.plainFrames++;
    // What this frame decided, for a check from outside (levels only).
    lastDecision = {frame: frameState.frameNumber, fallback: [...fallback].map(tile => tile.level),
      refused: [...refused].map(tile => tile.level), plain: plain.size + [...fallback].filter(tile => older.has(tile)).length,
      waiting: selected.filter(tile => !readyTiles.has(tile) && !hidden.has(tile) && !plain.has(tile)).map(tile => tile.level)};
    // Only commands emitted by this endUpdate are touched. The same list is
    // also used by the immediate pick pass, filtered in updateForPick below.
    const visible = selectedDraws.filter(command => !hidden.has(command.owner) && !plain.has(command.owner));
    for (const commands of plain.values()) visible.push(...commands);
    for (const parent of fallback) visible.push(...parentCommands.get(parent));
    frameState.commandList.splice(start, selectedDraws.length, ...visible);
    activeCommands = new Set(visible);
    lastDrawn = new Set([...readyTiles, ...plain.keys()].filter(tile => !hidden.has(tile)));
    for (const parent of fallback) lastDrawn.add(parent);
    bare = lastDecision.waiting.length;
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
    prepareOverview: () => terrain?.prepareOverview(),
    finishOverview: () => terrain?.finishOverview(),
    lastDecision: () => lastDecision,
    late: () => late,
    bare: () => bare,
    isDrawingFallback: tile => drawnFallbacks?.has(tile) ?? false,
    // Whether the picture before this one still had tiles drawn without the layer that is fading, or not at all.
    leaning: () => Boolean((lastDecision?.plain || lastDecision?.waiting.length) && (lastDecision.frame ?? 0) >= (scene.frameState?.frameNumber ?? 0) - 2),
    pauseForAuxiliary() {
      auxiliaryDepth++;
      let resumed = false;
      return () => {if (!resumed) {auxiliaryDepth--; resumed = true;}};
    },
    release() {
      terrain?.release();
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
