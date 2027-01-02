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
// the background link completes, Cesium reflects that same native program on
// 1.143. Other versions retain their own link using the warm ANGLE cache.
// Globe tile selection uses prepare() to keep a coarse tile while a finer
// tile's program is pending. Resolve at most one geometry program a frame.
// The globe's own draws are not held: its tile selection has already kept a coarser tile for exactly as long as
// prepare() said the finer one's program was not ready, and would show a hole if the draw were then put off.
// A program is never kept waiting more than six frames: what it draws is missing until it is linked.
//
// Only scene geometry passes are deferred (globe, 3D tiles, opaque and
// translucent geometry) and their opt-in decorative masks. Compute work, overlays and post-processing keep
// Cesium's own path (ComputeEngine never goes through DrawCommand.execute).
// Without the extension nothing is patched. Display only.
// The Cesium 1.143 getter owns attribute and uniform discovery. Let it
// discover the completed program, without asking ANGLE for a second link.
// The facade is local to that one getter. Never patch a WebGL prototype
// or the context used by other scenes. Uniforms may retain this facade,
// so cache native, bound methods on it and retain no ShaderProgram here.
function reflectionContext(gl) {
  const skip = () => {};
  const native = new Proxy(Object.create(null), {
    get(_, name) {
      const value = gl[name];
      const field = typeof value === 'function' ? value.bind(gl) : value;
      Object.defineProperty(facade, name, {value: field});
      return field;
    },
  });
  const facade = Object.assign(Object.create(native), {
    entry: null,
    createShader: type => type === gl.VERTEX_SHADER ? facade.entry.vertex : facade.entry.fragment,
    createProgram: () => facade.entry.program,
    shaderSource: skip, compileShader: skip, attachShader: skip, bindAttribLocation: skip,
    linkProgram: skip, deleteShader: skip,
    // The pending entry owns deletion on failure. An adopted program is
    // deleted by Cesium after its real _gl is restored.
    deleteProgram: program => {if (program !== facade.entry?.program) gl.deleteProgram(program);},
  });
  return facade;
}

function useCompletedProgram(C, gl, state, shader, entry) {
  if (typeof C.VERSION !== 'string' || !C.VERSION.startsWith('1.143.') ||
      shader._gl !== gl || shader._program || !('vertexAttributes' in shader) ||
      shader._vertexShaderText !== entry.vs || shader._fragmentShaderText !== entry.fs) return;
  const current = shader._attributeLocations ?? {};
  const names = Object.keys(entry.layout);
  if (Object.keys(current).length !== names.length || names.some(k => current[k] !== entry.layout[k])) return;
  const facade = state.reflector ??= reflectionContext(gl);
  if (facade.entry) return;
  forgetFirstLook(shader);
  facade.entry = entry;
  try {
    shader._gl = facade;
    void shader.vertexAttributes;
  } finally {
    shader._gl = gl;
    facade.entry = null;
  }
}

// Cesium 1.143 links the plain program of every new Primitive the moment it makes it. Its check that the shape has the
// attributes the program asks for (validateShaderMatching) compares nothing in the release build, but it still reads
// `vertexAttributes`, and that getter links and waits. The draw mostly uses another program made from this one (for
// logarithmic depth, or the two passes of glass), so the wait is for nothing: 46 ms of one frame on a fast desktop,
// 80 ms on an office computer, when the far skyline first came up (measured 2026-12-28), and the same again for the
// first base, deck and corridor on a phone, which has no warm-up.
//
// So the first look at a program that has just been made is answered without linking, that one time. If the program is
// drawn after all, it is linked beside the frame like every other.
const unasked = new WeakSet();   // programs whose first look is still to come
function forgetFirstLook(shader) {
  if (unasked.delete(shader)) delete shader.vertexAttributes;
}
function leaveUnlinked(C, stateOf) {
  const Program = C.ShaderProgram, replace = Program?.replaceCache;
  if (typeof C.VERSION !== 'string' || !C.VERSION.startsWith('1.143.') || typeof replace !== 'function') return () => {};
  Program.replaceCache = function (options) {
    const shader = replace.apply(this, arguments);
    if (shader && !shader._program && Object.isExtensible(shader) && !Object.hasOwn(shader, 'vertexAttributes') && stateOf(shader._gl)) {
      Object.defineProperty(shader, 'vertexAttributes', {configurable: true, get() {forgetFirstLook(shader); return {};}});
      unasked.add(shader);
    }
    return shader;
  };
  return () => {Program.replaceCache = replace;};
}

// A program that nobody waits for, as of houses and trees that fade in, is left to the graphics driver for half as long as
// its link took once that is reported complete: the driver does its own half of the translation then (see firstDraws),
// and the first draw waits for what is left of it. Of a program that took 4.4 s that was 0.3 s of a standing picture.
const LONG_LINK_MS = 300, LONGEST_PATIENCE_MS = 2500;
const LONGEST_TURN_FRAMES = 6;   // how many frames a finished program may wait for its turn to be linked

// The first draw of a program waits until the graphics driver has done its own half of the translation, on the thread that
// puts the frames on the screen. The driver begins when the program is linked and works at a low priority: when the last
// program of a detailed aircraft reports complete, many still stand in the driver's queue. Drawn together in one frame they
// held the picture for 4 to 12 s, on built-in graphics with eight slow processors (2026-12-29).
//
// Nothing tells when the driver is through. The programs are left to it for half as long as their links took, which says how
// busy this computer is. Then every program is drawn once before the aircraft appears, clipped to one pixel in the corner,
// and a fence says how long that frame took. The first fence goes with a frame that has none of them: its answer is what
// this screen needs anyway at this moment, and a slow computer is not taken for a busy driver. Then one program is drawn,
// and two at once while the answers stay about as quick: with more the one that catches up with the driver waits for all of
// them. A late answer means that the driver is still busy: it is left alone for twice the delay, and it begins again. One
// batch a frame, one aircraft after the other.
class FirstDraw {
  constructor(program, kind) {this.program = program; this.kind = kind;}
}
const drawnOnce = new WeakMap();   // program -> the kinds of draw it has been tried in, by any aircraft
const MOST_FIRST_DRAWS = 2, QUICK_ANSWER_MS = 40, LATE_ANSWER_MS = 100, LONGEST_REST_MS = 5000, LONGEST_LEAVE_MS = 10000;
const LONG_FRAME_MS = 250;   // a frame without any that takes longer may be the driver's doing too: the shortest of three counts
const AWAY_FRAMES = 4;       // nobody has looked for so many frames: other views of the scene may lie between two
// A new scissor for every draw: it is switched off after each, and the engine leaves out one it takes to be on already.
function inTheCorner(passState) {
  return Object.assign(Object.create(Object.getPrototypeOf(passState)), passState,
    {scissorTest: {enabled: true, rectangle: {x: 0, y: 0, width: 1, height: 1}}});
}

// The engine leaves out what is not in view. A copy stands in front of the camera, wherever its aircraft is: one that is kept
// ready for a selection would otherwise be drawn for the first time, all at once, when the camera has reached it.
function straightAhead(C, camera) {
  const at = C.Cartesian3.multiplyByScalar(camera.directionWC, 1000, new C.Cartesian3());
  return new C.BoundingSphere(C.Cartesian3.add(camera.positionWC, at, at), 1);
}

const paces = new WeakMap();   // WebGL context -> the answer that is awaited, by whom, and how long this screen takes anyway
function readAnswer(gl, pace, time, frameNumber) {
  const missed = frameNumber > pace.looked + AWAY_FRAMES;   // it came while nobody looked: says nothing
  pace.looked = frameNumber;
  if (pace.sent === undefined || !missed && pace.fence && gl.getSyncParameter(pace.fence, gl.SYNC_STATUS) !== gl.SIGNALED) return;
  const {by} = pace, took = time - pace.sent, extra = took - pace.ordinary;
  if (pace.fence) gl.deleteSync(pace.fence);
  pace.fence = pace.sent = undefined;
  if (missed) by.count = 0;
  else if (!pace.tried) {
    by.empty.push(took);
    if (took <= LONG_FRAME_MS || by.empty.length === 3) {pace.ordinary = Math.min(...by.empty); by.empty = []; by.count = 1;}
  } else if (extra > Math.max(LATE_ANSWER_MS, pace.ordinary)) {
    pace.restUntil = time + Math.min(LONGEST_REST_MS, 2 * extra); by.count = 0;
  } else if (extra <= Math.max(QUICK_ANSWER_MS, pace.ordinary / 2)) by.count = MOST_FIRST_DRAWS;
}
function firstDraws(C, gl, now) {
  const asked = [new Set(), new Set(), new Set(), new Set()];
  const me = {count: 0, empty: []};   // how many at once (0: the frame without any), and what frames without any took
  if (!paces.has(gl)) paces.set(gl, {restUntil: 0});
  const pace = paces.get(gl);
  let stage, since, seen, leftUntil = 0;   // when the links under way began, and until when their programs are left to the driver
  const enter = lit => {if (stage !== lit) {stage = lit; since = undefined; me.count = 0;}};
  return {
    // Not every program is there yet, and `translating` those under way: how far the driver is with them nobody knows.
    linked(lit, translating) {
      enter(lit); me.count = 0;
      const time = now();
      if (time - seen > LONGEST_REST_MS) since = undefined;   // nobody drew it in between
      seen = time;
      if (!translating) return;   // finished ones that wait for their turn say nothing about this computer
      since ??= time; leftUntil = time + Math.min(LONGEST_LEAVE_MS, (time - since) / 2);
    },
    // Copies of the draws to try in this frame, none while it has to wait, null once every program had its turn.
    next(frame, start, lit) {
      const time = now(), left = [], list = frame.commandList, {frameNumber} = frame;
      readAnswer(gl, pace, time, frameNumber);
      enter(lit);
      let room = Math.max(1, me.count);
      for (let i = start; i < list.length && room > 0; i++) {
        const draw = list[i], program = draw.shaderProgram;
        if (!program || draw.pass !== C.Pass.OPAQUE && draw.pass !== C.Pass.TRANSLUCENT) continue;
        const translucent = draw.pass === C.Pass.TRANSLUCENT, kind = (translucent ? 1 : 0) + (lit ? 2 : 0);
        if (asked[kind].has(program) || drawnOnce.get(program) >> kind & 1 || left.some(l => l.program === program && l.kind === kind)) continue;
        if (translucent && room < 2 && left.length) continue;   // the engine draws it with two programs
        left.push({draw, program, kind}); room -= translucent ? 2 : 1;
      }
      const awaited = pace.sent !== undefined;
      if (!left.length) return awaited && pace.by === me ? [] : null;
      if (awaited || pace.frame === frameNumber || time < Math.max(pace.restUntil, leftUntil)) return [];
      since = undefined;
      pace.by = me; pace.frame = frameNumber; pace.tried = me.count;
      const here = me.count ? straightAhead(C, frame.camera) : null;
      return !me.count ? [] : left.map(({draw, program, kind}) => {
        asked[kind].add(program);
        const copy = C.DrawCommand.shallowClone(draw);
        copy.owner = new FirstDraw(program, kind); copy.boundingVolume = here; copy.occlude = false;
        return copy;
      });
    },
    // After the aircraft's own draws have been taken out of the frame.
    draw(frame, copies) {
      if (pace.by !== me || pace.frame !== frame.frameNumber) return;
      frame.commandList.push(...copies);
      frame.afterRender.push(() => {pace.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); pace.sent = now();});
    },
  };
}

// A single KP-2 can enqueue 49 expensive pixel programs in one frame.
// ANGLE's compiler then occupies every CPU worker, starving even unrelated
// frame and GC work. Bound *unfinished* material links per context. A camera
// turn can stop asking about a shader, so poll those links too when full.
//
// Seven suits a computer with many processors. Where seven take them all, the graphics driver's own compiler, which
// runs at a low priority, gets none, and the first draw of a finished program waits for it on the thread that puts the
// frames on the screen. A quarter of the processors at most: with half of them taken a computer of eight still had none
// left for the threads that show the pictures, and the screen stood still although the page was idle.
const MAX_MATERIAL_LINKS = 7;
function materialLinks(gl, processors) {
  if (!(processors > 0) || !direct3D11(gl)) return MAX_MATERIAL_LINKS;
  return Math.max(2, Math.min(MAX_MATERIAL_LINKS, processors >> 2));
}
// Behind a loading screen there is no stop to be seen in the scene, but there is one in the loading screen: with seven
// at a time and every program of the ground at once, a computer of eight processors had none left for the threads that show
// it, and its moving picture stood for up to half a second (2027-01-03). Half of the processors: twice what the open scene
// takes, and still some for the page.
function coveredLinks(gl, processors) {
  if (!(processors > 0) || !direct3D11(gl)) return MAX_MATERIAL_LINKS;
  return Math.max(2, Math.min(MAX_MATERIAL_LINKS, processors >> 1));
}
// Both of them together and every other program, the city's and the small ones, take as many processors as there are programs
// on the way. The browser's graphics process, which translates them, is given the processor before the page's own threads,
// and the one that moves the loading screen is among those: with six to eight of eight processors taken the aircraft on it
// stood still 61 times in 33 s, for up to half a second (2027-01-03). Three processors stay free, whatever there is to do.
const COVERED_MOST = 12;
const coveredProcessors = processors => processors > 0 ? Math.max(2, Math.min(COVERED_MOST, processors - 3)) : 5;
// The ground needs a program for every number of pictures on a tile, with shadows and without: some twenty in the first
// minute, each of them seconds of work. Asked for all at once they held every core of the computer, and nothing moved on
// the screen for up to ten seconds although neither the page nor the graphics card had anything to do. Where something
// already stands in their place they come a few at a time; a tile with nothing under it does not wait for its turn.
const MAX_GROUND_LINKS = 3;
const groundLinks = processors => processors > 0 ? Math.max(1, Math.min(MAX_GROUND_LINKS, processors >> 3)) : 2;
// Behind a loading screen nothing stands in their place, so more of them may come at once.
const coveredGrounds = (gl, processors) => processors > 0 && direct3D11(gl) ? Math.max(2, Math.ceil(processors * 3 / 8)) : Infinity;
// D3D11 can wait for the city's fragment translation on the GPU thread when
// compile and link arrive together. Even an unrelated KHR query then waits
// behind it. Submit the two sources first, and link on a later warm pass.
// The sky and the first geometry use their ordinary immediate submission.
const CITY_SOURCE_HEAD_START_MS=160;
function submitLink(gl,entry){
  gl.linkProgram(entry.program);
  gl.deleteShader(entry.vertex);gl.deleteShader(entry.fragment);
  entry.linkAt=undefined;
}
// Several hundred tiles can use one program. Asking ANGLE about it at each
// draw costs a driver round-trip and can reveal just the last tiles of a row.
// A new frame gets a fresh answer. Standalone preheating can retry before
// the first draw, e.g. while loading a static view with no advancing clock.
function linkReady(gl,state,entry,frame,drawing=true){
  if(entry.finished)return true;
  if(Number.isFinite(frame)&&entry.polledFrame===frame){
    if(drawing)entry.waitedFrame=frame;
    if(entry.waitedFrame===frame)return false;
  }
  if(gl.getProgramParameter(entry.program,state.ext.COMPLETION_STATUS_KHR)){
    entry.finished=true;
    return true;
  }
  entry.polledFrame=frame;
  if(drawing)entry.waitedFrame=frame;
  return false;
}
function availableSlot(state, gl, frame, links, kind) {
  const entries = state[kind];
  if (entries.size < links) return true;
  if (Number.isFinite(frame) && state.inspected[kind] === frame) return false;
  state.inspected[kind] = frame;
  for (const entry of entries) {
    if (linkReady(gl,state,entry,frame)) entries.delete(entry);
  }
  return entries.size < links;
}

export function compileShadersInParallel(C, {now = () => performance.now(), processors = globalThis.navigator?.hardwareConcurrency} = {}) {
  const proto = C?.DrawCommand?.prototype;
  if (!proto || typeof proto.execute !== 'function') return null;
  if (proto.aerodtParallelCompile) return proto.aerodtParallelCompile;
  const pass = C.Pass ?? {};
  const deferredPasses = new Set([pass.GLOBE, pass.CESIUM_3D_TILE, pass.OPAQUE, pass.TRANSLUCENT].filter(Number.isFinite));
  // Per WebGL context (the map and the airframe camera each have one).
  const contexts = new WeakMap();
  const stats = {deferredDraws: 0, started: 0, completed: 0, abandoned: 0, reused: 0, longestMs: 0, spreadDraws: 0};
  const stateOf = gl => {
    let state = contexts.get(gl);
    if (state === undefined) {
      const ext = gl?.getExtension?.('KHR_parallel_shader_compile') ?? null;
      state = ext ? {ext, pending: new Map(), retired:new Set(), materials:new Set(), grounds:new Set(), covered:false, inspected:{}, links:materialLinks(gl, processors), deferred:0} : null;
      contexts.set(gl, state);
    }
    return state;
  };
  // The programs of every view on the page that are still on their way.
  const underway = new Set();
  const roomForOneMore = (state, frame) => {
    const most = coveredProcessors(processors);
    if (underway.size < most) return true;
    if (Number.isFinite(frame) && state.inspected.underway === frame) return false;
    state.inspected.underway = frame;
    for (const entry of underway) {
      if (entry.linkAt !== undefined) {   // its two halves are being translated, and whoever asked may never come back
        if (now() >= entry.linkAt) submitLink(entry.gl, entry);
      } else if (linkReady(entry.gl, entry.state, entry, entry.state === state ? frame : undefined)) underway.delete(entry);
    }
    return underway.size < most;
  };
  // True when Cesium may link now (already linked, background link done, or a
  // program this cannot mirror); false while the background link runs.
  const ready = (gl, state, shader, consume = true, frame, links = state.links, drawing = true, grounds = 0) => {
    let entry = state.pending.get(shader);
    if (!entry) {
      const vs = shader._vertexShaderText, fs = shader._fragmentShaderText;
      if (typeof vs !== 'string' || typeof fs !== 'string') return true;
      const material=fs.length>26000 && fs.includes('#define LIGHTING_PBR');
      const ground=!material && fs.includes('vec4 aerodtGround(');
      if (state.covered && !roomForOneMore(state,frame)) return false;
      if (material && !availableSlot(state,gl,frame,links,'materials')) return false;
      if (ground && grounds && !availableSlot(state,gl,frame,grounds,'grounds')) return false;
      const vertex = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(vertex, vs); gl.compileShader(vertex);
      const fragment = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fragment, fs); gl.compileShader(fragment);
      const program = gl.createProgram();
      gl.attachShader(program, vertex); gl.attachShader(program, fragment);
      const locations = shader._attributeLocations;
      if (locations) for (const name in locations) if (Object.hasOwn(locations, name)) gl.bindAttribLocation(program, locations[name], name);
      entry = {gl, state, program, vertex, fragment, vs, fs, layout:{...locations}, started: now()};
      if(!drawing&&!material&&!ground&&fs.includes('#define CITY_NIGHT')&&direct3D11(gl)){
        entry.linkAt=entry.started+CITY_SOURCE_HEAD_START_MS;
        gl.flush();
      }else submitLink(gl,entry);
      state.pending.set(shader, entry);
      if (material) state.materials.add(entry);
      if (ground) state.grounds.add(entry);
      underway.add(entry);
      stats.started++;
      return false;
    }
    if(entry.linkAt!==undefined){
      if(now()>=entry.linkAt)submitLink(gl,entry);
      return false;
    }
    if (!linkReady(gl,state,entry,frame,drawing)) return false;
    state.materials.delete(entry);state.grounds.delete(entry);underway.delete(entry);
    if (!consume) return true;
    // Either transfer ownership to the Cesium program or release the background copy.
    state.pending.delete(shader);
    try {
      useCompletedProgram(C, gl, state, shader, entry);
    } finally {
      if (shader._program === entry.program) {
        // deleteShader only marked the two stages for deletion while
        // attached. Reflection has finished, so retain the executable alone.
        gl.detachShader?.(entry.program, entry.vertex);
        gl.detachShader?.(entry.program, entry.fragment);
        stats.reused++;
      } else gl.deleteProgram(entry.program);
    }
    const ms = now() - entry.started;
    stats.completed++; stats.longestMs = Math.max(stats.longestMs, ms);
    return true;
  };
  const resting = entry => {
    if (!entry) return false;
    const time = now(), took = (entry.readyAt ??= time) - entry.started;
    return took > LONG_LINK_MS && time - entry.readyAt < Math.min(LONGEST_PATIENCE_MS, took / 2);
  };
  // Whose draws were put off, and in which frame the last one was (heldBack).
  const held = new WeakMap();
  const putOff = (command, frame) => {
    if (frame !== undefined && command.owner && typeof command.owner === 'object') held.set(command.owner, frame);
  };
  const linkAgain = leaveUnlinked(C, stateOf);
  const original = proto.execute;
  proto.execute = function (context, passState) {
    const shader = this._shaderProgram, gl = context?._gl;
    if (shader && !shader._program && gl && (deferredPasses.has(this.pass) ||
        (this.pass !== undefined && this.pass === pass.TERRAIN_CLASSIFICATION && this.owner?.aerodtDeferredMask))) {
      const state = stateOf(gl);
      if (state) {
        const frame = context.uniformState?.frameState?.frameNumber;
        if (!ready(gl, state, shader, false, frame)) {state.deferred++;stats.deferredDraws++; putOff(this, frame); return undefined;}
        // One of Cesium's own links a frame, outside the globe pass (see above).
        if (this.pass !== pass.GLOBE && frame !== undefined) {
          // ...but none waits more than a few frames for its turn: what it draws is missing until then.
          const entry = state.pending.get(shader);
          if (this.owner?.aerodtPatient && resting(entry)) {state.deferred++;stats.spreadDraws++; putOff(this, frame); return undefined;}
          if (entry) entry.readyFrame ??= frame;
          if (state.linkedFrame === frame && !(entry && frame - entry.readyFrame >= LONGEST_TURN_FRAMES)) {state.deferred++;stats.spreadDraws++; putOff(this, frame); return undefined;}
          state.linkedFrame = frame;
        }
        ready(gl, state, shader);
      }
    }
    const trial = this.owner;
    if (!passState || !(trial instanceof FirstDraw)) return original.call(this, context, passState);
    drawnOnce.set(trial.program, drawnOnce.get(trial.program) | 1 << trial.kind);
    const drawn = original.call(this, context, inTheCorner(passState));
    gl.disable(gl.SCISSOR_TEST);   // the engine may copy the whole picture next (its samples resolved), and would copy one pixel
    return drawn;
  };
  const handle = {
    stats() {return {...stats};},
    deferred(gl) {return contexts.get(gl)?.deferred??0;},
    // Whether a loading screen stands in front of this view: it has to go on moving (coveredProcessors).
    cover(gl,covered) {const state=stateOf(gl);if(state)state.covered=Boolean(covered)&&direct3D11(gl);},
    heldBack(owner, frame) {
      const last = held.get(owner);
      return last !== undefined && frame - last <= 1;
    },
    // One reflection a frame, or as many as fit into the context's shared time budget.
    // `covered`: a loading screen stands in front, which has to go on moving. `patient`: something else is shown until then.
    warm(gl,shader,frame,spendMs=0,covered=spendMs>0,patient=false){
      if(!shader||shader._program)return true;
      const state=stateOf(gl);
      if(!state)return true;
      const again=state.linkedFrame===frame;
      if(!ready(gl,state,shader,false,frame,covered?coveredLinks(gl,processors):undefined,false,covered?coveredGrounds(gl,processors):groundLinks(processors))||again&&!(state.linkedMs<spendMs)||patient&&resting(state.pending.get(shader)))return false;
      const began=now();
      ready(gl,state,shader);
      forgetFirstLook(shader);
      // Cesium's public getter initializes and reflects the native program.
      // Share the native link slot with geometry already on screen.
      void shader.vertexAttributes;
      state.linkedMs=(again?state.linkedMs:0)+now()-began;
      state.linkedFrame=frame;
      return true;
    },
    // Whether a large program is still being linked, for whatever it is.
    translating(gl,frame) {
      const state=contexts.get(gl);
      if(state)for(const entry of state.materials)if(!linkReady(gl,state,entry,frame))return true;
      return false;
    },
    // Tile selection may ask whether this shader can draw before Cesium runs
    // its command. Keep a finished background program until execute consumes
    // it; deleting it here would start the same link again on that draw.
    prepare(gl, shader, frame) {
      if (!gl || !shader || shader._program) return true;
      const state = stateOf(gl);
      return !state || ready(gl, state, shader, false, frame);
    },
    // Programs whose Cesium owner went away while their background link ran.
    sweep(gl) {
      const state = contexts.get(gl);
      if (!state) return 0;
      let dropped = 0;
      for (const [shader, entry] of state.pending) {
        if (shader._program || shader.isDestroyed?.()) {
          state.pending.delete(shader); state.materials.delete(entry); state.grounds.delete(entry); underway.delete(entry);
          // After a cut the old far-city tile can go away mid-link. On ANGLE
          // deleting that program stalls the GPU command queue until the link
          // finishes, even if deleteProgram itself returns immediately. Retain
          // only the native handle, never the shader or the discarded tile.
          if(entry.linkAt!==undefined){
            gl.deleteShader(entry.vertex);gl.deleteShader(entry.fragment);
            gl.deleteProgram(entry.program);
          }else if (entry.finished) gl.deleteProgram(entry.program);
          else state.retired.add(entry.program);
          dropped++;
        }
      }
      if (state.retired.size && gl.isContextLost?.()) state.retired.clear();
      for (const program of state.retired) {
        if (!gl.getProgramParameter(program, state.ext.COMPLETION_STATUS_KHR)) continue;
        state.retired.delete(program);
        gl.deleteProgram(program);
      }
      stats.abandoned += dropped;
      return dropped;
    },
    release() {
      if (proto.execute !== original) proto.execute = original;
      linkAgain();
      delete proto.aerodtParallelCompile;
    },
  };
  proto.aerodtParallelCompile = handle;
  return handle;
}

// Whether this shape was left out of the last frame because its program is still being linked. `primitive.ready` only
// says that its geometry is there: whoever fades one thing out as this comes in has to ask this as well.
export function heldBack(C, scene, primitive) {
  const compiler = C?.DrawCommand?.prototype?.aerodtParallelCompile;
  return Boolean(primitive && compiler?.heldBack?.(primitive, scene?.frameState?.frameNumber));
}

// Acquire the exact ShaderCache entry Cesium uses to draw a full-screen
// pass. No speculative draws, framebuffer changes or writes to its command.
// The caller owns one extra reference until the real pass can take over.
export function prelinkViewport(C,scene,source){
  const compiler=C.DrawCommand?.prototype?.aerodtParallelCompile;
  const context=scene.context,gl=context?._gl;
  if(!compiler?.warm||!context?.createViewportQuadCommand||!Number.isFinite(scene.frameState?.frameNumber)||
      !gl?.getExtension?.('KHR_parallel_shader_compile'))return null;
  const shader=context.createViewportQuadCommand(source).shaderProgram;
  return shader?ownLink(compiler,scene,gl,shader):null;
}

function ownLink(compiler,scene,gl,shader){
  return {
    warm:(spendMs=0)=>compiler.warm(gl,shader,scene.frameState.frameNumber,spendMs),
    release(){if(!shader.isDestroyed?.())shader.destroy();},
  };
}

// Cesium 1.143's DynamicEnvironmentMapManager uses the viewport quad
// for radiance and diffuse irradiance, then a distinct positions-only
// vertex layout for the specular convolution. Prime these exact programs
// as the field loads. Compute passes themselves always execute in full.
// With `hold` they stay until the answer is called: a page that keeps no unused programs (memory_class.js) would
// otherwise throw each away in the frame after it was linked.
export function prelinkEnvironment(C,scene,{hold=false}={}){
  const context=scene.context,gl=context?._gl;
  const compiler=C.DrawCommand?.prototype?.aerodtParallelCompile;
  if(!compiler?.warm||!C.ShaderSource||!C.ShaderProgram?.fromCache||
      !Number.isFinite(scene.frameState?.frameNumber)||!scene.preUpdate?.addEventListener||
      !gl?.getExtension?.('KHR_parallel_shader_compile'))return null;
  const pending=new Set();
  const quad=source=>{
    const link=prelinkViewport(C,scene,source);
    if(link)pending.add(link);
  };
  if(C._shadersComputeIrradianceFS)
    quad(new C.ShaderSource({sources:[C._shadersComputeIrradianceFS]}));
  if(C._shadersAtmosphereCommon&&C._shadersComputeRadianceMapFS)
    quad(new C.ShaderSource({sources:[C._shadersAtmosphereCommon,C._shadersComputeRadianceMapFS]}));
  if(C._shadersBrdfLutGeneratorFS)quad(C._shadersBrdfLutGeneratorFS);
  if(C._shadersConvolveSpecularMapVS&&C._shadersConvolveSpecularMapFS){
    const shader=C.ShaderProgram.fromCache({context,vertexShaderSource:C._shadersConvolveSpecularMapVS,
      fragmentShaderSource:C._shadersConvolveSpecularMapFS,attributeLocations:{positions:0}});
    if(shader)pending.add(ownLink(compiler,scene,gl,shader));
  }
  if(!pending.size)return null;
  let stop,failed=false;
  const held=[];
  const advance=()=>{
    for(const link of pending){
      // Nothing needs them yet, so none may stop a frame: one that fails is left to the pass that uses it.
      let keep=hold;
      try{if(!link.warm())continue;}catch{keep=false;failed=true;}
      pending.delete(link);
      if(keep)held.push(link);else link.release();
    }
    if(!pending.size){stop?.();stop=null;}
  };
  advance();
  if(!pending.size&&!held.length)return null;
  if(pending.size)stop=scene.preUpdate.addEventListener(advance);
  const dispose=()=>{
    stop?.();stop=null;
    for(const link of [...pending,...held.splice(0)])link.release();
    pending.clear();
  };
  dispose.pending=()=>pending.size!==0;
  dispose.failed=()=>failed;
  return dispose;
}

// One of them fills a table for the light on models. The engine does that in the first frame of a map, and that frame waited
// half a second for the program, with the loading screen standing still (2027-01-03). The first model's own programs take
// longer, so the table is filled when its program is there; whatever looks at it before finds an even picture. `links` is
// what prelinkEnvironment gave.
export function fillTableLater(C,scene,links){
  const table=scene?._brdfLutGenerator,fill=table?.update,context=scene?.context;
  if(!C?.VERSION?.startsWith?.('1.143.')||typeof fill!=='function'||!links?.pending?.()||!context?.defaultTexture||
      table._colorTexture||Object.hasOwn(table,'colorTexture'))return false;
  Object.defineProperty(table,'colorTexture',{configurable:true,get(){return this._colorTexture??context.defaultTexture;}});
  table.update=function(frame){
    if(!this._colorTexture&&links.pending())return;
    delete table.update;delete table.colorTexture;
    fill.call(this,frame);
  };
  return true;
}

// Three of them wait for the graphics driver at their first draw like any other program (see firstDraws), and Cesium reads
// their result back, so the page waits too: on a slow computer map and page stood still for 0.4 to 4 s just after an
// aircraft had been picked, when its surroundings were worked out for the first time (2026-12-29). So they run once for
// nobody, where Cesium's own manager runs them, while the loading screen still covers the map. `links` is what
// prelinkEnvironment gave.
export function rehearseEnvironment(C,scene,links){
  if(!C.DynamicEnvironmentMapManager||!scene.primitives?.add||!direct3D11(scene.context?._gl))return false;
  const probe=new C.DynamicEnvironmentMapManager();
  let covered=false,read=false,over=false;
  const once=scene.primitives.add({
    update(frame){
      if(over||!frame.passes.render||!covered&&!scene.aerodtCovered)return;
      covered=true;
      const done=read&&!probe._irradianceTextureDirty&&!probe._sphericalHarmonicCoefficientsDirty;
      if(scene.aerodtCovered&&!done&&!links?.failed()){
        if(links?.pending()||frame.mode!==C.SceneMode.SCENE3D)return;   // a flat map that is drawn in two halves loses such steps
        probe.position??=C.Cartesian3.clone(scene.camera.positionWC);
        probe.update(frame);
        read||=probe._irradianceTextureDirty===true;   // the last of the draws; its result is read in one of the next frames
        return;
      }
      over=true;frame.afterRender.push(()=>{scene.primitives.remove(once);});
    },
    isDestroyed:()=>false,
    destroy(){probe.destroy();},
  });
  return true;
}

// Asked once per context: the browser fetches the name from its graphics process, and the page waits for it.
const direct3D = new WeakMap();
export function direct3D11(gl) {
  if(!gl) return false;
  if(!direct3D.has(gl)) {
    const info=gl.getExtension?.('WEBGL_debug_renderer_info');
    direct3D.set(gl,Boolean(info && /Direct3D11/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))));
  }
  return direct3D.get(gl);
}

// In ANGLE/D3D11, KHR completion covers the default single target. The
// first MRT draw compiles a second pixel executable synchronously on the GPU
// thread. Four glass/rotor variants alone stalled KP-2 entry by over 1 s.
// Cesium already has an equivalent weighted two-pass OIT path. Select it
// before any framebuffer is allocated. Both attachments and MSAA survive.
export function prepareTranslucency(C, scene) {
  const view=scene._view, original=view?.oit, context=scene.context;
  const cache=context?.shaderCache, gl=context?._gl;
  if(!C.VERSION?.startsWith?.('1.143.') || !context?.webgl2 || !original?._translucentMRTSupport ||
      original._opaqueFBO || original._accumulationTexture || typeof original.destroy!=='function' ||
      typeof cache?.createDerivedShaderProgram!=='function') return false;
  if(!direct3D11(gl)) return false;
  const {colorBufferFloat,depthTexture,floatBlend}=context;
  const layers=new original.constructor({colorBufferFloat,depthTexture,floatBlend,drawBuffers:false});
  if(!layers._translucentMultipassSupport) {layers.destroy();return false;}
  // 1.143 ShaderSource omits the WebGL2 output declaration if it finds
  // czm_out_FragColor. Multipass uses both that temporary and a real output.
  // Touch only its two new derived sources in this context.
  const create=cache.createDerivedShaderProgram;
  cache.createDerivedShaderProgram=function(base,kind,options){
    if(kind==='translucentMultipass'||kind==='alphaMultipass'){
      const parts=options.fragmentShaderSource.sources;
      if(!parts.some(s=>/\bout\s+vec4\s+out_FragColor\s*;/.test(s)))
        parts.unshift('layout (location=0) out vec4 out_FragColor;');
    }
    return create.apply(this,arguments);
  };
  view.oit=layers;
  original.destroy();
  return true;
}

// The same holds for a target without any colour side, and Cesium's sun shadow map is one: every program was translated
// a second time at its first draw into it, on the one thread that also puts finished frames on the screen. That thread
// then waits behind whatever is being compiled beside the frame, and a detailed aircraft brings large programs of its
// own and of the ground around it. On a visitor's computer the picture stood still for 1 to 2.5 s while an aircraft was
// being followed (2026-12-29). In a test with 24 large programs under way on built-in graphics, seven of eight runs had
// such a draw that waited 4 to 10 s, in whatever order they came; with a colour side none waited 0.1 s.
//
// So the shadow map gets a colour side as well, of the smallest kind. Nothing is written to it (the casters' own colour
// mask is off) and nothing reads it: the shadow comes from the same depth texture, to the last bit. It costs a quarter
// of what the depth side takes. Cesium destroys it together with the other when the size changes.
export function prepareShadowTarget(C, scene) {
  const shadow=scene.shadowMap, context=scene.context, gl=context?._gl;
  if(!C.VERSION?.startsWith?.('1.143.') || !context?.webgl2 || typeof shadow?.update!=='function' ||
      !shadow._passes?.length || !C.Framebuffer || !C.Texture || !direct3D11(gl)) return false;
  const update=shadow.update;
  shadow.update=function(frame) {
    update.call(this,frame);
    const target=this._passes[0].framebuffer;
    if(!target || this._colorAttachment || !this._usesDepthTexture || this._isPointLight) return;
    const {width,height}=this._depthAttachment;
    const colour=new C.Texture({context,width,height,pixelFormat:C.PixelFormat.RED,
      pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,sampler:C.Sampler.NEAREST});
    const both=new C.Framebuffer({context,colorTextures:[colour],depthStencilTexture:this._depthAttachment,destroyAttachments:false});
    if(both.status!==gl.FRAMEBUFFER_COMPLETE) {
      both.destroy();colour.destroy();
      shadow.update=update;
      return;
    }
    for(const pass of this._passes) pass.framebuffer=pass.passState.framebuffer=both;
    target.destroy();
    this._colorAttachment=colour;
  };
  return true;
}

function withholdGeometry(C,list,start){
  let kept=start;
  for(let i=start;i<list.length;i++){
    const pass=list[i].pass;
    if(pass!==C.Pass.OPAQUE&&pass!==C.Pass.TRANSLUCENT)list[kept++]=list[i];
  }
  list.length=kept;
}

function awaitingReflections(C,model,list,start,elapsed,waitMs=1500){
  const probe=model.environmentMapManager;
  if(!probe||probe.enabled===false||elapsed>=waitMs)return false;
  for(let i=start;i<list.length;i++){
    if(list[i].pass!==C.Pass.OPAQUE)continue;
    const source=list[i].shaderProgram?._fragmentShaderText;
    return source?.includes('#define CUSTOM_SPHERICAL_HARMONICS')&&!source.includes('#define SPECULAR_IBL');
  }
  return false;
}

// A local lighting probe changes the entire first batch of aircraft materials
// after just a few frames. Let its compute commands run behind the loading
// screen before asking the driver to compile the visible materials.
export function stageReflections(C,model,complete,now=()=>performance.now(),pending){
  const update=model.update;
  let started,waiting;
  model.update=function(frame){
    const list=frame.commandList,start=list.length;
    const loaded=this.ready;
    if(loaded&&pending?.()){
      const time=now();
      waiting??=time;
      if(time-waiting<1700)return;
    }
    update.call(this,frame);
    if(!loaded)return;
    if(!this.ready||!frame.passes.render)return;
    const time=now();
    started??=time;
    if(awaitingReflections(C,this,list,start,time-started)){
      withholdGeometry(C,list,start);
      return;
    }
    this.update=update;
    complete();
  };
}

const sunlightReady=new WeakMap();
export function airframeShadowWeight(model,time=performance.now()){
  const at=sunlightReady.get(model);
  if(at===undefined)return 1;
  const t=Math.max(0,Math.min(1,(time-at)/380));
  if(t===1)sunlightReady.delete(model);
  return t*t*(3-2*t);
}

// ANGLE's first depth-only target can still need a different D3D pixel
// executable after the normal program reports completion. Introduce those
// in small batches while the local sun shadow has zero contrast. These are
// the real draws in Cesium's own depth pass, with the current model pose.
function casterProgram(draw){
  return draw.derivedCommands?.shadows?.castCommands?.[0]?.shaderProgram;
}

function primeDepth(C,list,start,primed){
  let budget=5;
  for(let i=start;i<list.length;i++){
    const draw=list[i];
    if(!draw.castShadows)continue;
    const shader=casterProgram(draw);
    if(!shader||primed.has(shader))continue;
    const cost=draw.pass===C.Pass.TRANSLUCENT?5:1;
    if(budget<cost)return false;
    budget-=cost;
    primed.add(shader);
  }
  return true;
}

// Warm the ordinary material first, including both glass passes. On 1.143
// the shadow variant alone has no draw fallback when the sun disappears,
// a cockpit changes quality or the camera pulls back. Let the same frame's
// ordinary draw carry its normal pose and uniforms until *all* receivers
// can change together. The shadow map and other primitives are untouched.
function deferSun(C,frame,start,primed,unlit){
  const receivers=[],casters=[];
  const list=frame.commandList;
  for(let i=start;i<list.length;i++){
    const draw=list[i];
    if(draw.pass!==C.Pass.OPAQUE&&draw.pass!==C.Pass.TRANSLUCENT)continue;
    // Toggling flags on a live command invalidates its pick, depth and OIT
    // variants twice per frame. Keep one unlit command during the wait.
    // Only command metadata is copied. The pose, geometry and uniforms are
    // the model's, and Cesium derives each pass in the actual frame.
    if(unlit&&draw instanceof C.DrawCommand&&typeof draw.dirty==='boolean'&&
       (draw.receiveShadows||draw.castShadows)){
      let copy=unlit.get(draw);
      if(!copy||draw.dirty){
        copy=C.DrawCommand.shallowClone(draw,copy);
        copy.receiveShadows=false;
        unlit.set(draw,copy);
      }
      copy.castShadows=Boolean(draw.castShadows&&primed?.has(casterProgram(draw)));
      list[i]=copy;
      continue;
    }
    if(draw.receiveShadows){receivers.push(draw);draw.receiveShadows=false;}
    if(draw.castShadows&&!primed?.has(casterProgram(draw))){casters.push(draw);draw.castShadows=false;}
  }
  if(receivers.length||casters.length)frame.afterRender.push(()=>{
    for(const draw of receivers)draw.receiveShadows=true;
    for(const draw of casters)draw.castShadows=true;
  });
}

function collectParts(model,update,frame,transparentParts){
  const hidden=transparentParts?.();
  if(!hidden?.length){update.call(model,frame);return;}
  // A stopped propeller has no visible sweep. Its zero-alpha material
  // still needs both transparency passes when the shaft starts moving.
  try{
    for(const node of hidden)node.show=true;
    update.call(model,frame);
  }finally{
    for(const node of hidden)node.show=false;
  }
}

// The overview has no ground shadows. A first close-up would spend an entire
// frame expanding GLSL for the same airframe's cast, receive and glass passes.
// Derive those sources once per material in the opening rig's existing batches.
// Cesium caches them on the real base program. No draw or light is installed.
function openingShadowVariants(C,scene){
  const light=scene.shadowMap;
  if(!C.VERSION?.startsWith?.('1.143.')||!C.DrawCommand?.shallowClone||!scene.aerodtCovered||
     !light||light.enabled||!scene._frameState?.shadowState||!scene._view)return;
  const seen=new Map(),sun=Object.create(light,{softShadows:{value:true}});
  const frame=Object.create(scene._frameState);
  const view=Object.create(scene,{_frameState:{value:frame}});
  const maps=[sun];
  let failed=false;
  return draw=>{
    if(failed||!scene.aerodtCovered||light.enabled||!draw.shaderProgram||!draw.receiveShadows&&!draw.castShadows)return;
    const kind=1<<((draw.pass===C.Pass.TRANSLUCENT?4:0)+(draw.castShadows?2:0)+(draw.receiveShadows?1:0));
    const mask=seen.get(draw.shaderProgram)??0;
    if(mask&kind)return;
    seen.set(draw.shaderProgram,mask|kind);
    try{
      frame.shadowState={...scene._frameState.shadowState,shadowsEnabled:true,lightShadowsEnabled:true,
        shadowMaps:maps,lightShadowMaps:maps};
      const copy=C.DrawCommand.shallowClone(draw);
      scene.updateDerivedCommands.call(view,copy);
    }catch{failed=true;} // An unsupported derivative is built normally on selection.
  };
}

// Stage the whole airframe in the main context. The low-detail exterior or glyph
// remains visible until all material programs for this view can draw together.
export function stageAirframe(C,scene,model,complete,{now=()=>performance.now(),transparentParts,reflectionWaitMs,spendMs,aside=false,onMaterials,busySelection,prepareSun=false,temporaryExterior,seatBudget}={}){
  const compiler=C?.DrawCommand?.prototype.aerodtParallelCompile,gl=scene?.context?._gl;
  if(!compiler?.warm||!gl?.getExtension?.('KHR_parallel_shader_compile')||typeof model.update!=='function')return false;
  const update=model.update,programs=new Set();
  const prepareLight=prepareSun&&openingShadowVariants(C,scene);
  let unlit;
  // Not where a person waits for it in front of a loading screen: nothing moves there, and it lifts the sooner. Nobody waits
  // for an aircraft that is only kept ready (`aside`).
  const trial=!(spendMs>0)&&C.VERSION?.startsWith?.('1.143.')&&gl.fenceSync&&direct3D11(gl)?firstDraws(C,gl,now):null;
  let firstFrame,lastVisit,through=0,visible=false,receivers=false,primed,lastReady,lastTotal;
  model.update=function(frame){
    const list=frame.commandList,start=list.length;
    const staging=frame.passes.render&&!frame.passes.pick&&this.ready&&
      (!visible||frame.shadowState?.lightShadowsEnabled);
    collectParts(this,update,frame,staging?transparentParts:null);
    if(frame.passes.pick){unlit=undefined;if(!visible)list.length=start;return;}
    if(!frame.passes.render||list.length===start||!this.ready)return;
    const at=now();
    firstFrame??=at;
    // A return to a resident model can invalidate every derived command
    // (new shadow map, new eye). An unfinished lighting pass must reacquire
    // its budget after the gap instead of replaying the whole old prefix.
    if(visible&&frame.frameNumber-lastVisit>1){
      unlit=undefined;
      if(scene.aerodtCovered)through=0;
    }
    lastVisit=frame.frameNumber;
    const sunlight=frame.shadowState?.lightShadowsEnabled;
    const covered=scene.aerodtCovered===true;
    const loadingCut=covered&&at-firstFrame<1100;
    const dual=C.VERSION?.startsWith?.('1.143.')&&Array.isArray(frame.afterRender);
    // The interim body already draws. A quick second pick can discard it
    // before any of its many shadow programs have been used. Let the final
    // model go first, but never postpone a pass we have already started.
    if(visible&&sunlight&&dual&&covered&&!through&&at-firstFrame<3000&&temporaryExterior?.()){
      if(C.DrawCommand.shallowClone)unlit??=new WeakMap();
      deferSun(C,frame,start,primed,unlit);
      scene.requestRender();
      return;
    }
    if(visible&&!sunlight){
      unlit=undefined;
      // Cesium updates shadowState *after* collecting primitives. On
      // sunrise the light can already be on while this flag is stale.
      if(scene.shadowMap?.enabled&&frame.afterRender)deferSun(C,frame,start);
      return;
    }
    if(!visible&&awaitingReflections(C,this,list,start,at-firstFrame,reflectionWaitMs)){
      withholdGeometry(C,list,start);scene.requestRender();return;
    }
    // Deriving pick, depth, lit and transparent variants also does significant
    // JS work. Keep warming previous batches while building the next one.
    if(dual&&!visible){
      for(let i=start;!receivers&&i<list.length;i++){
        const d=list[i];
        receivers=(d.pass===C.Pass.OPAQUE||d.pass===C.Pass.TRANSLUCENT)&&Boolean(d.receiveShadows||d.castShadows);
      }
      if(sunlight||scene.shadowMap?.enabled)deferSun(C,frame,start);
    }
    programs.clear();
    // A ready cabin still has to derive the pick, shadow and OIT variants
    // at the actual eye. Share the first second with the new neighbourhood.
    // Resume ordinary staging on takeover, on a warm map or at the deadline.
    const share=loadingCut&&!visible&&busySelection?.();
    const buildMs=share?2:covered&&!visible&&!aside?9:5;
    const batch=share?8:32;
    let next=false,admitted=0;
    for(let i=start;i<list.length;i++){
      let draw=list[i];
      if(draw.pass!==C.Pass.OPAQUE&&draw.pass!==C.Pass.TRANSLUCENT)continue;
      // Revisit the whole prefix on every pass. Model commands may be
      // replaced when the light or camera changes, even mid-load.
      if(i-start>=through){
        if(admitted&&(admitted>=batch||now()-at>=buildMs)){next=true;break;}
        through=i-start+1;
        admitted++;
      }
      // Cesium clears dirty inside updateDerivedCommands. Invalidate the
      // unlit copy before losing a replaced material, transform or buffer.
      if(unlit&&draw.dirty)unlit.delete(draw);
      scene.updateDerivedCommands(draw);
      if(prepareLight)prepareLight(draw);
      if(sunlight&&draw.castShadows){
        const casts=draw.derivedCommands?.shadows?.castCommands;
        if(casts)for(const cast of casts)if(cast?.shaderProgram)programs.add(cast.shaderProgram);
      }
      // Scene.executeCommand resolves log depth before it selects the pick
      // program. Stage the pair this camera can use. Recheck on every
      // frame in case the camera changes while the materials are loading.
      if(frame.useLogDepth)draw=draw.derivedCommands?.logDepth?.command??draw;
      const pick=draw.derivedCommands?.picking?.pickCommand;
      if(pick)programs.add(pick.shaderProgram);
      if(scene._hdr)draw=draw.derivedCommands?.hdr?.command??draw;
      const shadows=frame.shadowState?.lightShadowsEnabled&&draw.receiveShadows;
      const oit=draw.derivedCommands?.oit;
      if(oit){
        const set=shadows&&oit.shadows?oit.shadows:oit;
        if(set.translucentCommand)programs.add(set.translucentCommand.shaderProgram);
        if(set.alphaCommand)programs.add(set.alphaCommand.shaderProgram);
        if(set.translucentCommand)continue;
      }
      if(shadows)draw=draw.derivedCommands?.shadows?.receiveCommand??draw;
      programs.add(draw.shaderProgram);
    }
    if(!programs.size)return;
    // Share a short reflection budget across the context while a loading
    // cover hides the first pose. Restore normal pacing as soon as it lifts,
    // including for a late shadow pass or an aircraft staged in reserve.
    const budget=spendMs??(share?2:covered&&!visible&&!aside?6:0);
    // A followed cabin can reflect several *completed* programs without
    // increasing concurrent link slots or bypassing the normal ready check.
    const spend=!budget&&!covered&&!visible&&seatBudget?seatBudget():budget;
    let readyCount=0;
    for(const program of programs)if(compiler.warm(gl,program,frame.frameNumber,spend,budget>0||covered))readyCount++;
    let ready=!next&&readyCount===programs.size;
    // During discovery the count is real but its denominator is not
    // known yet. Batch those updates while keeping the bar at this step.
    if(onMaterials&&!visible&&(next?readyCount>=(lastReady??0)+4:lastReady!==readyCount||lastTotal!==programs.size)){
      lastReady=readyCount;lastTotal=next?undefined:programs.size;
      onMaterials(readyCount,lastTotal);
    }
    if(!ready)trial?.linked(visible,compiler.translating(gl,frame.frameNumber));
    const tries=ready&&trial&&dual&&(aside||!scene.aerodtCovered)?trial.next(frame,start,visible):null;
    if(tries)ready=false;
    if(ready&&visible&&scene.shadowMap?.enabled&&scene.shadowMap.darkness>=.999){
      primed??=new Set();
      ready=primeDepth(C,list,start,primed);
    }
    if(!ready){
      if(visible){
        if(dual&&C.DrawCommand.shallowClone)unlit??=new WeakMap();
        deferSun(C,frame,start,primed,unlit);
      }
      else withholdGeometry(C,list,start);
      if(tries)trial.draw(frame,tries);
      scene.requestRender();return;
    }
    if(receivers)sunlightReady.set(this,visible?now():Infinity);
    if(visible||!receivers)this.update=update;
    if(!visible){
      visible=true;through=0;programs.clear();
      // A replacement is promoted between frames; its old exterior draws this frame.
      if(complete()===false)list.length=start;
    }
    scene.requestRender();
  };
  return true;
}
