// Compiles new WebGL programs beside the frame instead of inside it.
//
// Cesium links a program lazily, in the draw that first uses it, and reads
// LINK_STATUS straight away. On Chrome/ANGLE (Direct3D) that read waits for
// the whole compile: 0.1-0.6 s per program measured while turning the camera
// over the V-World city at cockpit height (the frame stalls; the manual
// uplink and every other display stall with it), 2.4-3.0 s for a heavy mask
// shader in isolation. With KHR_parallel_shader_compile the same program can
// be linked in the background and its completion polled for 0.1 ms.
//
// So a draw whose program is not linked yet starts that background link (the
// exact sources and attribute bindings Cesium will use) and is skipped. Once
// the background link has completed, the draw goes ahead and Cesium's own link
// finds the result in ANGLE's program cache: 16-19 ms measured instead of
// 2.4-3.0 s, also after the background program is deleted. The object shows
// up a few frames later; the frame does not stop. Globe tile selection uses
// prepare() to retain a coarse tile while a finer tile's program is pending.
//
// Only scene geometry passes are deferred (globe, 3D tiles, opaque and
// translucent geometry). Compute work, overlays and post-processing keep
// Cesium's own path (ComputeEngine never goes through DrawCommand.execute).
// Without the extension nothing is patched. Display only.
export function compileShadersInParallel(C, {now = () => performance.now()} = {}) {
  const proto = C?.DrawCommand?.prototype;
  if (!proto || typeof proto.execute !== 'function') return null;
  if (proto.aerodtParallelCompile) return proto.aerodtParallelCompile;
  const pass = C.Pass ?? {};
  const deferredPasses = new Set([pass.GLOBE, pass.CESIUM_3D_TILE, pass.OPAQUE, pass.TRANSLUCENT].filter(Number.isFinite));
  // Per WebGL context (the map and the airframe camera each have one).
  const contexts = new WeakMap();
  const stats = {deferredDraws: 0, started: 0, completed: 0, abandoned: 0, longestMs: 0};
  const stateOf = gl => {
    let state = contexts.get(gl);
    if (state === undefined) {
      const ext = gl?.getExtension?.('KHR_parallel_shader_compile') ?? null;
      state = ext ? {ext, pending: new Map()} : null;
      contexts.set(gl, state);
    }
    return state;
  };
  // True when Cesium may link now (already linked, background link done, or a
  // program this cannot mirror); false while the background link runs.
  const ready = (gl, state, shader, consume = true) => {
    let entry = state.pending.get(shader);
    if (!entry) {
      const vs = shader._vertexShaderText, fs = shader._fragmentShaderText;
      if (typeof vs !== 'string' || typeof fs !== 'string') return true;
      const vertex = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(vertex, vs); gl.compileShader(vertex);
      const fragment = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fragment, fs); gl.compileShader(fragment);
      const program = gl.createProgram();
      gl.attachShader(program, vertex); gl.attachShader(program, fragment);
      const locations = shader._attributeLocations;
      if (locations) for (const name in locations) if (Object.hasOwn(locations, name)) gl.bindAttribLocation(program, locations[name], name);
      gl.linkProgram(program);
      gl.deleteShader(vertex); gl.deleteShader(fragment);
      entry = {program, started: now()};
      state.pending.set(shader, entry);
      stats.started++;
      return false;
    }
    if (!gl.getProgramParameter(entry.program, state.ext.COMPLETION_STATUS_KHR)) return false;
    if (!consume) return true;
    // Done: the cache now holds it. The background copy is no longer needed.
    state.pending.delete(shader);
    gl.deleteProgram(entry.program);
    const ms = now() - entry.started;
    stats.completed++; stats.longestMs = Math.max(stats.longestMs, ms);
    return true;
  };
  const original = proto.execute;
  proto.execute = function (context, passState) {
    const shader = this._shaderProgram, gl = context?._gl;
    if (shader && !shader._program && gl && deferredPasses.has(this.pass)) {
      const state = stateOf(gl);
      if (state && !ready(gl, state, shader)) {stats.deferredDraws++; return undefined;}
    }
    return original.call(this, context, passState);
  };
  const handle = {
    stats() {return {...stats};},
    // Tile selection may ask whether this shader can draw before Cesium runs
    // its command. Keep a finished background program until execute consumes
    // it; deleting it here would start the same link again on that draw.
    prepare(gl, shader) {
      if (!gl || !shader || shader._program) return true;
      const state = stateOf(gl);
      return !state || ready(gl, state, shader, false);
    },
    // Programs whose Cesium owner went away while their background link ran.
    sweep(gl) {
      const state = contexts.get(gl);
      if (!state) return 0;
      let dropped = 0;
      for (const [shader, entry] of state.pending) {
        if (shader.isDestroyed?.()) {state.pending.delete(shader); gl.deleteProgram(entry.program); dropped++;}
      }
      stats.abandoned += dropped;
      return dropped;
    },
    release() {
      if (proto.execute !== original) proto.execute = original;
      delete proto.aerodtParallelCompile;
    },
  };
  proto.aerodtParallelCompile = handle;
  return handle;
}
