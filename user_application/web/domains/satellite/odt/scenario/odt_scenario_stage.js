// 운용 시나리오 viewer, the stage: everything the story draws on the globe, and the story's one clock.
//
// The stage stands on the widget of an OrbitScene (orbit_scene.js) and draws into it with primitives of its own: the
// two orbit planes, the ground rings, the links in their states, the beams, the A2A arcs, the satellites' points and
// models, and the beads. Everything is made once in open() and only shown, hidden, moved and recoloured afterwards;
// nothing is created or removed while the story plays. What stands on the globe in HTML (plates, chips, pills, the
// story card, tags) is the overlay's (odt_scenario_overlay.js); where the camera looks is the director's
// (odt_scenario_camera.js). The stage tells both what a moment holds and where it stands.
//
// Story time is the only state of the story. Every control is an assignment to it (load, seekBuild, step) or to the
// mode (play, pause), and everything drawn is a pure function of (scenario, story) through sceneAt of the model. The
// clock is the scene's preUpdate, raised on every paced pass of the widget (at most thirty a second, none while the
// tab is hidden): it moves the story by the wall time since the pass before (at most 0.1 s) and draws only when the
// story moved, something asked for a frame, or the camera is still easing. A paused still page asks for no frame.
// The overlay is placed in postRender, that is only after a frame was really drawn, and also after the frames the
// person makes by turning the globe.
//
// Positions: the orbit model (odt_orbit.js) gives Earth-fixed metres as plain arrays; they are copied into kept
// engine vectors here. The places stand on the ground (height 0) for the overlay; what the canvas draws at a place
// (its ring, the end of a beam, a bead that arrives there) stands GROUND.lift_m higher, so that it does not fight the
// ground for depth.
import {PASS, ORBITS, PLACES, LINKS, PLANES, TONES, SATELLITES} from './odt_scenario_data.js';
import {sceneAt, advance, buildAt, buildStart, buildRest, buildCount, insideBuild, orbitSeconds, atEnd, TIMING}
  from './odt_scenario_model.js';
import {orbitOf, earthFixedState, ringPoints} from './odt_orbit.js';
import {OdtScenarioOverlay} from './odt_scenario_overlay.js';
import {OdtScenarioCamera} from './odt_scenario_camera.js';

const DRAG_PX = 6;                        // a press that moves this far is a drag of the globe
export const MODEL_URI = '/visual-assets/procedural/spacecraft/satellites/generic_satellite/model.glb';
// The plane's name stands on its orbit this far behind its first satellite (A, C).
export const PLANE_LABEL_LAG_DEG = 4.4;

const ROGUE = 'X';                                     // 미확인 노드: a point of its own colour, never a model
const NODE_IDS = [...SATELLITES, ROGUE];
const PLACE_IDS = ['G', 'G2', 'T'];
const LINK_IDS = Object.keys(LINKS);
const MARK_IDS = [...NODE_IDS, ...PLACE_IDS];          // what can ring with an arrival
const EARTH_RADIUS_M = 6378137;                        // the sphere of odt_orbit.js
const RAD = Math.PI / 180;
// The body as a sign: a model of a 16 m satellite drawn at least this many pixels, and never scaled past this.
const MODEL = Object.freeze({pixels: 56, maximumScale: 40000});
const RING_POINTS = Object.freeze({desk: 181, handheld: 121});
const RING_RELAY_S = 2;                                // the orbit rings are laid again after this much orbit time
const GROUND = Object.freeze({points: 48, target_m: 30e3, station_m: 20e3, lift_m: 4000});
const ARC = Object.freeze({points: 9, lift: 0.12});    // an A2A arc: its middle lifted outward by this share of the chord
const POOL = Object.freeze({beads: 3, flow: 6, calls: 3});
const PARTIAL = 1e-3;                                  // a partial line shorter than this share of its segment is not drawn

// The looks of the canvas (build specification, section 8). Colours are TONES.canvas, the same in both themes.
const LINE = Object.freeze({
  normal: {width: 1.5, tone: 'link', alpha: 0.55},
  route: {width: 9, tone: 'data', alpha: 1},
  forged: {width: 2, tone: 'forged', alpha: 1},
  planned: {width: 2, tone: 'data', alpha: 1, dashLength: 14},
  cut: {width: 2, tone: 'alert', alpha: 1, dashLength: 8},
  unused: {width: 1.5, tone: 'link', alpha: 0.45, dashLength: 5},
  arc: {width: 1.5, tone: 'ask', alpha: 1, dashLength: 10},
  plane: {width: 1.2, tone: 'plane', alpha: 0.45, dashLength: 12},
  target: {width: 1.5, tone: 'raw', alpha: 0.7},
  station: {width: 1.5, tone: 'link', alpha: 0.8}});
const GLOW = Object.freeze({glowPower: 0.25, taperPower: 1});      // taper 1: the same width end to end
const BEAM = Object.freeze({glow_px: 14, glow_alpha: 0.35, core_px: 1, core_alpha: 0.8, dash_px: 2});
const BEAM_DASH = Object.freeze({ask: 10, alert: 8});               // uplink, failed contact
const TARGET_ACTIVE_PX = 2.5;
const DOT = Object.freeze({body: 10, rim: 2, bead: 12, flow: 4, flow_alpha: 0.9, call: 6});

// a + (b - a) * k into `out`; engine vectors and plain {x, y, z} alike.
function mix(a, b, k, out) {
  out.x = a.x + (b.x - a.x) * k;
  out.y = a.y + (b.y - a.y) * k;
  out.z = a.z + (b.z - a.z) * k;
  return out;
}
// A point `s` of the way along an A2A arc from `a` to `b`: on the chord, lifted away from the Earth's centre by a
// parabola whose top is ARC.lift of the chord. The arcs stand off the link lines, so a call never reads as a link.
function arcPoint(a, b, s, out) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, chord = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, mz = (a.z + b.z) / 2, size = Math.sqrt(mx * mx + my * my + mz * mz) || 1;
  const lift = ARC.lift * chord * 4 * s * (1 - s) / size;
  out.x = a.x + dx * s + mx * lift;
  out.y = a.y + dy * s + my * lift;
  out.z = a.z + dz * s + mz * lift;
  return out;
}
const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

export class OdtScenarioStage {
  constructor(C, widget, {document, host, loadModel = null, handheld = false, reduced = () => false,
    now = () => globalThis.performance.now(),
    onBuild = () => {}, onStory = () => {}, onState = () => {}, onSelect = () => {}, onView = () => {},
    makeOverlay = options => new OdtScenarioOverlay(options),
    makeCamera = (engine, view, options) => new OdtScenarioCamera(engine, view, options)} = {}) {
    Object.assign(this, {C, widget, document, host, loadModel, handheld: Boolean(handheld), reduced, now,
      onBuild, onStory, onState, onSelect, onView, makeOverlay, makeCamera});
    this.opened = false;
    this.closed = false;
    this.scene = null;
    this.scenario = null;
    this.present = new Set();       // the nodes of the scenario
    this.held = new Set();          // the places of the scenario
    this.storyValue = 0;
    this.mode = 'pause';            // 'play' | 'step' | 'pause'
    this.selected = null;
    this.box = null;
    this.free = null;
    this.dirty = false;
    this.easing = false;
    this.display = null;
    this.drawnStory = NaN;
    this.shownSignature = null;
    this.shownSelected = null;
    this.reportedBuild = null;
    this.reportedStory = NaN;
    this.reportedAt = -Infinity;
    this.ringT = null;
    this.last = 0;
    this.removers = [];
    this.models = [];
    this.occluder = null;
  }

  // ---------------------------------------------------------------------------------------------- open

  // Everything of the build specification's section 9.2, the overlay, the director and the listeners. Returns this.
  open() {
    if (this.opened || this.closed) return this;
    this.opened = true;
    const C = this.C, widget = this.widget, scene = this.scene = widget.scene;
    this.looks = this.makeLooks();
    this.still = scene.primitives.add(new C.PolylineCollection());
    this.moving = scene.primitives.add(new C.PolylineCollection());
    this.dots = scene.primitives.add(new C.PointPrimitiveCollection());
    this.makePlaces();
    this.makeRings();
    this.makeLinks();
    this.makeBodies();
    this.makeBeads();
    this.tint = new C.Color();
    this.rim = new C.Color();
    this.screen = new C.Cartesian2();
    this.centre = [0, 0, 0];
    this.subject = [0, 0, 0];
    this.frame = {nodes: {}, places: {}, planes: {}, tags: [], pulses: {}, wave: null, free: null};
    this.placeMarks = Object.fromEntries(PLACE_IDS.map(id => [id, {x: 0, y: 0}]));
    this.wave = {id: null, p: 0};
    this.tagSpots = Array.from({length: POOL.beads}, () => ({world: new C.Cartesian3(), mark: {x: 0, y: 0}}));
    // The scene's sun follows the story: the clock stands at the pass from the first frame on.
    this.epoch = C.JulianDate.fromIso8601(PASS.epoch_utc);
    this.clockTime = C.JulianDate.clone(this.epoch);
    if (widget.clock) widget.clock.currentTime = this.clockTime;
    this.overlay = this.makeOverlay({document: this.document, host: this.host, onPress: id => {if (!this.closed) this.onSelect(id);}});
    this.overlay?.mount?.();
    this.camera = this.makeCamera(C, widget, {now: this.now, reduced: this.reduced});
    if (this.box) this.camera?.setBox?.(this.box);
    this.removers.push(scene.preUpdate.addEventListener(() => this.tick()), scene.postRender.addEventListener(() => this.place()));
    // The person takes the camera by dragging or turning the wheel on the globe itself, not on a plate.
    // A press that only picks a satellite leaves the director in charge. A press stays armed until the lift: every
    // move of a drag past DRAG_PX lets go, so a drag held on while the director takes the camera back (another
    // scenario chosen by a key) gives it to the person again. A move with no button down is no drag.
    this.canvas = widget.canvas ?? null;
    this.letGo = () => this.release();
    this.pressAt = null;
    this.onPress = event => {this.pressAt = {x: event?.clientX ?? 0, y: event?.clientY ?? 0};};
    this.onDrag = event => {
      if (!this.pressAt) return;
      if (event?.buttons === 0) {
        this.pressAt = null;
        return;
      }
      if (Math.hypot((event?.clientX ?? 0) - this.pressAt.x, (event?.clientY ?? 0) - this.pressAt.y) < DRAG_PX) return;
      this.release();
    };
    this.onLift = () => {this.pressAt = null;};
    this.canvasListeners = [['pointerdown', this.onPress], ['pointermove', this.onDrag], ['pointerup', this.onLift],
      ['pointercancel', this.onLift], ['wheel', this.letGo]];
    for (const [type, listener] of this.canvasListeners) this.canvas?.addEventListener?.(type, listener, {passive: true});
    this.last = this.now();
    this.loadModels();
    return this;
  }

  // Every colour and width the canvas uses, made once.
  makeLooks() {
    const C = this.C, made = new Map();
    const colour = (tone, alpha = 1) => {
      const key = tone + ':' + alpha;
      if (!made.has(key)) made.set(key, C.Color.fromCssColorString(TONES.canvas[tone]).withAlpha(alpha));
      return made.get(key);
    };
    const look = (key, {width, tone, alpha, dashLength}) => ({key, width, color: colour(tone, alpha), dashLength});
    const looks = {colour};
    for (const [key, value] of Object.entries(LINE)) looks[key] = look(key, value);
    looks.beamGlow = {}; looks.beamCore = {}; looks.beamDash = {};
    for (const tone of Object.keys(TONES.canvas)) {
      looks.beamGlow[tone] = look('glow:' + tone, {width: BEAM.glow_px, tone, alpha: BEAM.glow_alpha});
      // The imaging beam keeps its own colour in the core; the data beams have a white one.
      looks.beamCore[tone] = tone === 'raw' ? look('core:raw', {width: BEAM.core_px, tone, alpha: 1})
        : look('core:' + tone, {width: BEAM.core_px, tone: 'white', alpha: BEAM.core_alpha});
      looks.beamDash[tone] = look('dash:' + tone, {width: BEAM.dash_px, tone, alpha: 1, dashLength: BEAM_DASH[tone] ?? LINE.cut.dashLength});
    }
    // Beads: a kind's colour with a white rim, the forged one with its dark rim.
    const bead = (kind, size, rimTone) => ({key: 'bead:' + kind + ':' + size, size, color: colour(kind), rim: colour(rimTone), rimWidth: DOT.rim});
    looks.bead = {};
    for (const kind of ['data', 'raw', 'copy', 'alert', 'forged']) looks.bead[kind] = bead(kind, DOT.bead, kind === 'forged' ? 'forged_rim' : 'white');
    looks.flow = {
      data: {key: 'flow:data', size: DOT.flow, color: colour('white', DOT.flow_alpha), rim: colour('white', 0), rimWidth: 0},
      forged: {key: 'flow:forged', size: DOT.flow, color: colour('forged', 1), rim: colour('forged', 0), rimWidth: 0}};
    looks.call = {key: 'call', size: DOT.call, color: colour('ask'), rim: colour('ask', 0), rimWidth: 0};
    return looks;
  }

  // A polyline made once with its own material and kept end points; it starts hidden.
  line(collection, type, look, count = 2) {
    const C = this.C;
    const uniforms = {color: look.color};
    if (type === 'PolylineDash') uniforms.dashLength = look.dashLength;
    if (type === 'PolylineGlow') Object.assign(uniforms, GLOW);
    // Distinct points from the start: a line whose points change in number makes the collection rebuild.
    const ends = Array.from({length: count}, (_, index) => new C.Cartesian3(EARTH_RADIUS_M, index, 0));
    const line = collection.add({positions: ends, width: look.width, material: C.Material.fromType(type, uniforms), show: false});
    return {line, ends, on: false, key: look.key};
  }

  // Where each place stands: on the ground for the overlay and the camera, a little up for what the canvas draws.
  makePlaces() {
    const C = this.C;
    this.ground = {};
    this.lifted = {};
    this.groundArray = {};
    for (const id of PLACE_IDS) {
      const place = PLACES[id];
      const ground = this.ground[id] = C.Cartesian3.fromDegrees(place.longitude, place.latitude, 0);
      this.lifted[id] = C.Cartesian3.fromDegrees(place.longitude, place.latitude, GROUND.lift_m);
      this.groundArray[id] = [ground.x, ground.y, ground.z];
    }
  }

  // The two orbit rings (re-laid as the Earth turns under them) and the rings round the places.
  makeRings() {
    const C = this.C, count = this.handheld ? RING_POINTS.handheld : RING_POINTS.desk;
    this.planeRings = PLANES.map((plane, index) => ({id: plane.id, orbit: orbitOf(ORBITS[plane.satellites[0]]),
      ...this.line(this.still, index === 0 ? 'Color' : 'PolylineDash', this.looks.plane, count)}));
    this.groundRings = {};
    for (const id of PLACE_IDS) {
      const place = PLACES[id], target = place.kind === 'target';
      const ring = this.groundRings[id] = this.line(this.still, 'Color', target ? this.looks.target : this.looks.station, GROUND.points + 1);
      // A circle of that radius round the place, on the sphere, a little over the ground; laid once.
      const lat = place.latitude * RAD, lon = place.longitude * RAD, reach = (target ? GROUND.target_m : GROUND.station_m) / EARTH_RADIUS_M;
      ring.ends.forEach((end, index) => {
        const bearing = 2 * Math.PI * index / GROUND.points;
        const across = Math.asin(Math.sin(lat) * Math.cos(reach) + Math.cos(lat) * Math.sin(reach) * Math.cos(bearing));
        const along = lon + Math.atan2(Math.sin(bearing) * Math.sin(reach) * Math.cos(lat), Math.cos(reach) - Math.sin(lat) * Math.sin(across));
        const point = C.Cartesian3.fromDegrees(along / RAD, across / RAD, GROUND.lift_m);
        end.x = point.x; end.y = point.y; end.z = point.z;
      });
      ring.line.positions = ring.ends;
      ring.width = ring.line.width;
    }
    this.planeLabels = PLANES.map(plane => {
      const first = ORBITS[plane.satellites[0]];
      return {id: plane.id, orbit: orbitOf({...first, phase_deg: first.phase_deg - PLANE_LABEL_LAG_DEG}),
        state: {position: [0, 0, 0], velocity: [0, 0, 0]}, world: new C.Cartesian3(), mark: {x: 0, y: 0}};
    });
  }

  // A link has four lines, one a look family: solid, dash, the second half of a cut, glow. Then the beam's three
  // lines and the three A2A arcs.
  makeLinks() {
    const looks = this.looks;
    this.links = {};
    for (const id of LINK_IDS) {
      this.links[id] = {solid: this.line(this.moving, 'Color', looks.normal), dash: this.line(this.moving, 'PolylineDash', looks.planned),
        dash2: this.line(this.moving, 'PolylineDash', looks.cut), glow: this.line(this.moving, 'PolylineGlow', looks.route)};
    }
    this.beam = {glow: this.line(this.moving, 'PolylineGlow', looks.beamGlow.data), core: this.line(this.moving, 'Color', looks.beamCore.data),
      dash: this.line(this.moving, 'PolylineDash', looks.beamDash.ask)};
    this.arcs = Array.from({length: POOL.calls}, () => this.line(this.moving, 'PolylineDash', looks.arc, ARC.points));
  }

  // One point a node, carrying the node's id: the picker of OrbitScene reports a press on it as that id.
  makeBodies() {
    const C = this.C, colour = this.looks.colour;
    this.bodies = NODE_IDS.map(id => {
      const rogue = id === ROGUE;
      const point = this.dots.add({id, show: false, position: new C.Cartesian3(EARTH_RADIUS_M, 0, 0), pixelSize: DOT.body,
        color: colour(rogue ? 'forged' : 'white'), outlineColor: colour(rogue ? 'forged_rim' : 'data'), outlineWidth: DOT.rim});
      return {id, rogue, orbit: orbitOf(ORBITS[id]), state: {position: [0, 0, 0], velocity: [0, 0, 0]},
        world: new C.Cartesian3(), heading: new C.Cartesian3(), rotation: new C.Matrix3(), matrix: new C.Matrix4(),
        point, on: false, model: null, mark: {x: 0, y: 0}};
    });
    this.bodyOf = Object.fromEntries(this.bodies.map(body => [body.id, body]));
  }

  // The data beads, the flow beads of a carrying link and the A2A beads. They carry no id: nothing but a body is picked.
  makeBeads() {
    const C = this.C;
    const dot = look => ({point: this.dots.add({show: false, position: new C.Cartesian3(EARTH_RADIUS_M, 0, 0), pixelSize: look.size,
      color: look.color, outlineColor: look.rim, outlineWidth: look.rimWidth}), world: new C.Cartesian3(), on: false, key: look.key, alpha: 1});
    this.beads = Array.from({length: POOL.beads}, () => dot(this.looks.bead.data));
    this.flows = Array.from({length: POOL.flow}, () => dot(this.looks.flow.data));
    this.callDots = Array.from({length: POOL.calls}, () => dot(this.looks.call));
  }

  // The models of A to D, asked for once. Each arrives when it will; until then, and when it never does, the point
  // is the body. A handheld draws points only.
  loadModels() {
    if (typeof this.loadModel !== 'function' || this.handheld) return;
    for (const body of this.bodies) {
      if (body.rogue) continue;
      this.move(body, 0);
      let pending;
      try {
        pending = Promise.resolve(this.loadModel(body.id, this.matrixOf(body)));
      } catch {
        continue;
      }
      pending.then(model => this.arrive(body, model), () => {/* a model that fails or times out is let go: the point stays */});
    }
  }

  arrive(body, model) {
    if (!model) return;
    if (this.closed || this.widget?.isDestroyed?.()) {
      try {model.destroy?.();} catch {/* already gone with its scene */}
      return;
    }
    try {
      this.scene.primitives.add(model);
      model.minimumPixelSize = MODEL.pixels;
      model.maximumScale = MODEL.maximumScale;
      model.show = this.present.has(body.id);
      if (model.show) model.modelMatrix = this.matrixOf(body);
    } catch {
      return;
    }
    body.model = model;
    this.models.push(model);
    this.dirty = true;
    this.requestRender();
  }

  // ------------------------------------------------------------------------------------------ controls

  // A scenario at a build: its start, or its last frame with `rest`; paused unless `playing`. The selection is
  // cleared and the director takes the camera.
  load(scenario, {build = 0, rest = false, playing = false} = {}) {
    if (this.closed || !scenario || !Array.isArray(scenario.steps)) return false;
    const count = buildCount(scenario), whole = Math.max(0, Math.min(count - 1, Math.floor(finite(build))));
    const wasPlaying = this.playing, wasFollowing = this.following;
    this.scenario = scenario;
    this.present = new Set(scenario.nodes ?? []);
    this.held = new Set(scenario.places ?? []);
    this.storyValue = rest ? buildRest(whole) : buildStart(whole);
    this.mode = playing ? 'play' : 'pause';
    this.selected = null;
    this.display = null;
    this.drawnStory = NaN;
    this.shownSignature = null;
    this.ringT = null;
    this.reportedStory = NaN;
    this.reportedAt = -Infinity;
    this.camera?.take?.();
    if (!wasFollowing && this.following) this.onView(true);
    if (this.playing !== wasPlaying) this.onState({playing: this.playing, ended: false});
    this.reportedBuild = whole;
    this.onBuild({scenario, build: whole});
    this.touch();
    return true;
  }

  // At the end the story starts again from 0.
  play() {
    if (this.closed || !this.scenario) return;
    const was = this.playing;
    if (atEnd(this.scenario, this.storyValue)) this.storyValue = 0;
    this.mode = 'play';
    if (!was) this.onState({playing: true, ended: false});
    this.touch();
  }

  pause() {
    if (this.closed || !this.scenario) return;
    const was = this.playing;
    this.mode = 'pause';
    if (was) this.onState({playing: false, ended: false});
    this.reportStory(true);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
    return this.playing;
  }

  // The start of a build. Paused, the build plays once and stops on its last frame; with motion reduced it is shown
  // at its last frame at once and the story stays paused. False when the scenario has no such build.
  seekBuild(build) {
    if (this.closed || !this.scenario) return false;
    if (!Number.isInteger(build) || build < 0 || build >= buildCount(this.scenario)) return false;
    const was = this.playing;
    if (this.mode === 'pause' && this.reduced()) this.storyValue = buildRest(build);
    else {
      this.storyValue = buildStart(build);
      if (this.mode === 'pause') this.mode = 'step';
    }
    if (this.playing !== was) this.onState({playing: this.playing, ended: false});
    this.touch();
    return true;
  }

  // +1: the next build (false at 확인). -1 while playing: back to the start of this build, or of the build before
  // within the first second of it; paused: the last frame of the build before. False below build 0.
  step(direction) {
    if (this.closed || !this.scenario) return false;
    const build = this.build;
    if (direction > 0) return build + 1 < buildCount(this.scenario) ? this.seekBuild(build + 1) : false;
    if (!(direction < 0)) return false;
    if (this.playing) {
      if (insideBuild(this.scenario, this.storyValue) > TIMING.back_s) this.storyValue = buildStart(build);
      else if (build > 0) this.storyValue = buildStart(build - 1);
      else return false;
    } else {
      if (build < 1) return false;
      this.storyValue = buildRest(build - 1);
    }
    this.touch();
    return true;
  }

  // The satellite the person chose ('A' to 'D'), or null; anything else clears it.
  select(id) {
    if (this.closed) return;
    const next = SATELLITES.includes(id) ? id : null;
    if (next === this.selected) return;
    this.selected = next;
    this.touch();
  }

  // The stage in CSS px and what covers it: {width, height, insets:{left, right, top, bottom}, narrow}.
  setBox(box) {
    if (this.closed) return;
    const width = finite(box?.width), height = finite(box?.height);
    if (!(width > 0) || !(height > 0)) return;
    const insets = box.insets ?? {};
    const kept = {width, height, insets: {left: finite(insets.left), right: finite(insets.right), top: finite(insets.top),
      bottom: finite(insets.bottom)}, narrow: box.narrow === true};
    this.box = kept;
    // The edges of the free part as coordinates of the stage, as the overlay reads them.
    this.free = {left: kept.insets.left, top: kept.insets.top, right: width - kept.insets.right, bottom: height - kept.insets.bottom};
    this.camera?.setBox?.(kept);
    this.touch();
  }

  // The director takes the camera back.
  follow() {
    if (this.closed || !this.camera) return;
    const was = this.following;
    this.camera.take?.();
    if (!was && this.following) this.onView(true);
    this.touch();
  }

  get playing() {return this.mode === 'play' || this.mode === 'step';}
  get story() {return this.storyValue;}
  get build() {return this.scenario ? buildAt(this.scenario, this.storyValue) : 0;}
  get following() {return Boolean(this.camera?.following);}

  // A press or a wheel turn on the globe: the camera is the person's.
  release() {
    if (this.closed || !this.camera) return;
    const was = this.following;
    this.camera.release?.();
    if (was) this.onView(false);
  }

  // Something changed that the next pass must draw.
  touch() {
    if (this.closed) return;
    this.dirty = true;
    this.syncBuild();
    this.requestRender();
  }

  requestRender() {
    if (this.closed || !this.scene || this.widget?.isDestroyed?.()) return;
    this.scene.requestRender();
  }

  syncBuild() {
    if (!this.scenario) return;
    const build = this.build;
    if (build === this.reportedBuild) return;
    this.reportedBuild = build;
    this.onBuild({scenario: this.scenario, build});
  }

  // The story to the page: at most ten times a second while it plays, at once otherwise.
  reportStory(force = false) {
    const story = this.storyValue;
    if (!this.scenario || story === this.reportedStory) return;
    const now = this.now();
    if (!force && this.playing && now - this.reportedAt < TIMING.story_report_s * 1000) return;
    this.reportedStory = story;
    this.reportedAt = now;
    this.onStory(story);
  }

  // ------------------------------------------------------------------------------------------ the clock

  // The scene's preUpdate: the only clock of the page.
  tick() {
    if (this.closed) return;
    const now = this.now(), elapsed = Math.min(Math.max(0, (now - this.last) / 1000), TIMING.clock_step_max_s);
    this.last = now;
    if (!this.scenario || !this.opened) return;
    if (this.mode !== 'pause') {
      const was = this.playing, next = advance(this.scenario, this.storyValue, elapsed, this.mode);
      this.storyValue = next.story;
      this.mode = next.mode;
      if (this.playing !== was) this.onState({playing: this.playing, ended: next.ended});
    }
    if (this.storyValue !== this.drawnStory || this.dirty || this.easing) {
      // Cleared first: a control the page calls back from inside the draw asks for the next one.
      this.dirty = false;
      this.easing = this.draw();
      this.requestRender();
    }
  }

  // One moment of the story into the primitives, the director and the overlay. True while the camera still eases.
  draw() {
    const scenario = this.scenario, story = this.storyValue;
    const display = this.display = sceneAt(scenario, story, {reduced: Boolean(this.reduced())});
    const t = orbitSeconds(scenario, story);
    this.drawBodies(t);
    this.drawLinks(display);
    this.drawBeam(display);
    this.drawCall(display);
    this.drawBeads(display);
    this.drawRings(display, t);
    const clock = this.widget.clock;
    if (clock) clock.currentTime = this.C.JulianDate.addSeconds(this.epoch, t, this.clockTime);
    const easing = Boolean(this.camera?.update?.({centre: this.centreOf(), subject: this.subjectOf(display.shot.subject),
      shot: display.shot.kind}));
    if (display.signature !== this.shownSignature || this.selected !== this.shownSelected) {
      this.shownSignature = display.signature;
      this.shownSelected = this.selected;
      this.overlay?.show?.(display, {selected: this.selected});
    }
    this.drawnStory = story;
    this.syncBuild();
    this.reportStory(false);
    return easing;
  }

  // ------------------------------------------------------------------------------------- drawing parts

  move(body, t) {
    earthFixedState(body.orbit, PASS.epoch_unix_s, t, body.state);
    const position = body.state.position;
    body.world.x = position[0];
    body.world.y = position[1];
    body.world.z = position[2];
  }

  // The model's frame: +X along the flight, +Z away from the Earth.
  matrixOf(body) {
    const C = this.C, velocity = body.state.velocity, speed = Math.hypot(velocity[0], velocity[1], velocity[2]) || 1;
    body.heading.x = velocity[0] / speed;
    body.heading.y = velocity[1] / speed;
    body.heading.z = velocity[2] / speed;
    C.Transforms.rotationMatrixFromPositionVelocity(body.world, body.heading, C.Ellipsoid.WGS84, body.rotation);
    return C.Matrix4.fromRotationTranslation(body.rotation, body.world, body.matrix);
  }

  drawBodies(t) {
    for (const body of this.bodies) {
      const present = this.present.has(body.id);
      if (present) {
        this.move(body, t);
        body.point.position = body.world;
      }
      if (body.on !== present) {
        body.on = present;
        body.point.show = present;
      }
      const model = body.model;
      if (model) {
        if (model.show !== present) model.show = present;
        if (present) model.modelMatrix = this.matrixOf(body);
      }
    }
    for (const label of this.planeLabels) {
      earthFixedState(label.orbit, PASS.epoch_unix_s, t, label.state);
      const position = label.state.position;
      label.world.x = position[0];
      label.world.y = position[1];
      label.world.z = position[2];
    }
  }

  // Where the canvas draws an id: a node where it flies, a place a little over the ground.
  drawnAt(id) {
    return this.bodyOf[id]?.world ?? this.lifted[id] ?? null;
  }

  // Where the overlay marks an id: a node where it flies, a place on the ground.
  markedAt(id) {
    return this.bodyOf[id]?.world ?? this.ground[id] ?? null;
  }

  // A line shown with a look from share `from` to share `to` of the segment a to b, or hidden (look null). Its width
  // and material are written only when the look changes; its two end points every time it is drawn.
  paint(slot, look, a, b, from = 0, to = 1) {
    const on = Boolean(look && a && b) && to - from > PARTIAL;
    if (slot.on !== on) {
      slot.on = on;
      slot.line.show = on;
    }
    if (!on) return;
    this.dress(slot, look);
    mix(a, b, from, slot.ends[0]);
    mix(a, b, to, slot.ends[1]);
    slot.line.positions = slot.ends;
  }

  dress(slot, look) {
    if (slot.key === look.key) return;
    slot.key = look.key;
    slot.line.width = look.width;
    const uniforms = slot.line.material.uniforms;
    uniforms.color = look.color;
    if (look.dashLength !== undefined) uniforms.dashLength = look.dashLength;
  }

  drawLinks(display) {
    const looks = this.looks;
    for (const id of LINK_IDS) {
      const set = this.links[id];
      let entry = null;
      for (const link of display.links) if (link.id === id) {entry = link; break;}
      let state = entry ? entry.state : 'hidden';
      // A carrying link of the rogue node is a plain grey line: it is no route of the formation.
      if (state === 'route' && entry.tone === 'forged') state = 'forged';
      const look = looks[state] ?? null;
      const a = entry ? this.drawnAt(entry.from) : null, b = entry ? this.drawnAt(entry.to) : null;
      this.paint(set.solid, state === 'normal' || state === 'forged' ? look : null, a, b);
      this.paint(set.glow, state === 'route' ? look : null, a, b);
      if (state === 'planned') this.paint(set.dash, look, a, b, 0, entry.grow);
      else if (state === 'cut') this.paint(set.dash, look, a, b, 0, 0.5 - entry.gap / 2);
      else this.paint(set.dash, state === 'unused' ? look : null, a, b);
      this.paint(set.dash2, state === 'cut' ? look : null, a, b, 0.5 + (entry?.gap ?? 0) / 2, 1);
    }
  }

  // At most one beam a build: a glow with a core, or a dashed line; drawn from its sender up to `grow`.
  drawBeam(display) {
    const looks = this.looks, beam = display.beams[0] ?? null;
    const a = beam ? this.drawnAt(beam.from) : null, b = beam ? this.drawnAt(beam.to) : null, grow = beam ? beam.grow : 0;
    const glow = beam?.look === 'glow', dash = beam?.look === 'dash';
    this.paint(this.beam.glow, glow ? looks.beamGlow[beam.tone] : null, a, b, 0, grow);
    this.paint(this.beam.core, glow ? looks.beamCore[beam.tone] : null, a, b, 0, grow);
    this.paint(this.beam.dash, dash ? looks.beamDash[beam.tone] : null, a, b, 0, grow);
  }

  // The A2A call: one arc a receiver, and a small bead running out along each.
  drawCall(display) {
    const call = display.call;
    const from = call ? this.drawnAt(call.from) : null;
    this.arcs.forEach((arc, index) => {
      const target = call && call.arcs ? this.drawnAt(call.to[index]) : null;
      const on = Boolean(from && target);
      if (arc.on !== on) {
        arc.on = on;
        arc.line.show = on;
      }
      if (!on) return;
      this.dress(arc, this.looks.arc);
      const last = arc.ends.length - 1;
      arc.ends.forEach((end, k) => arcPoint(from, target, k / last, end));
      arc.line.positions = arc.ends;
    });
    this.callDots.forEach((dot, index) => {
      const bead = call?.beads?.[index] ?? null;
      const target = bead && call.to.indexOf(bead.to) >= 0 ? this.drawnAt(bead.to) : null;
      const on = Boolean(from && target);
      if (on) arcPoint(from, target, bead.along, dot.world);
      this.paintDot(dot, on ? this.looks.call : null);
    });
  }

  // The data beads of the build and the flow beads of each carrying link.
  drawBeads(display) {
    const looks = this.looks;
    this.beads.forEach((dot, index) => {
      const token = display.tokens[index] ?? null;
      const a = token ? this.drawnAt(token.from) : null, b = token ? this.drawnAt(token.to) : null;
      const on = Boolean(a && b);
      if (on) mix(a, b, token.along, dot.world);
      this.paintDot(dot, on ? looks.bead[token.kind] ?? looks.bead.data : null, token?.alpha ?? 1);
    });
    this.flows.forEach((dot, index) => {
      const flow = display.flow[index] ?? null;
      const a = flow ? this.drawnAt(flow.from) : null, b = flow ? this.drawnAt(flow.to) : null;
      const on = Boolean(a && b);
      if (on) mix(a, b, flow.along, dot.world);
      this.paintDot(dot, on ? looks.flow[flow.tone] ?? looks.flow.data : null);
    });
  }

  // A point shown with a look at `alpha` of its colours, or hidden (look null). Colours are written only when the look
  // or the alpha changes (a fading bead), the position every time it is drawn.
  paintDot(dot, look, alpha = 1) {
    const on = Boolean(look);
    if (dot.on !== on) {
      dot.on = on;
      dot.point.show = on;
    }
    if (!on) return;
    if (dot.key !== look.key || dot.alpha !== alpha) {
      const C = this.C;
      dot.key = look.key;
      dot.alpha = alpha;
      dot.point.pixelSize = look.size;
      C.Color.clone(look.color, this.tint);
      this.tint.alpha = look.color.alpha * alpha;
      dot.point.color = this.tint;
      C.Color.clone(look.rim, this.rim);
      this.rim.alpha = look.rim.alpha * alpha;
      dot.point.outlineColor = this.rim;
      dot.point.outlineWidth = look.rimWidth;
    }
    dot.point.position = dot.world;
  }

  // The orbit rings, laid again every RING_RELAY_S of orbit time and after a load; the rings of the places the
  // scenario has, the imaging area's drawn wider while its beam is on.
  drawRings(display, t) {
    if (this.ringT === null || Math.abs(t - this.ringT) >= RING_RELAY_S) {
      this.ringT = t;
      for (const ring of this.planeRings) {
        const points = ringPoints(ring.orbit, PASS.epoch_unix_s, t, ring.ends.length);
        ring.ends.forEach((end, index) => {
          end.x = points[index][0];
          end.y = points[index][1];
          end.z = points[index][2];
        });
        ring.line.positions = ring.ends;
      }
    }
    for (const ring of this.planeRings) {
      if (!ring.on) {
        ring.on = true;
        ring.line.show = true;
      }
    }
    for (const id of PLACE_IDS) {
      const ring = this.groundRings[id], on = this.held.has(id);
      if (ring.on !== on) {
        ring.on = on;
        ring.line.show = on;
      }
      if (!on || PLACES[id].kind !== 'target') continue;
      let active = false;
      for (const place of display.places) if (place.id === id) active = place.active;
      const width = active ? TARGET_ACTIVE_PX : LINE.target.width;
      if (ring.width !== width) {
        ring.width = width;
        ring.line.width = width;
      }
    }
  }

  // The middle of A, B, C and D, for the director.
  centreOf() {
    const centre = this.centre;
    centre[0] = centre[1] = centre[2] = 0;
    let count = 0;
    for (const id of SATELLITES) {
      if (!this.present.has(id)) continue;
      const position = this.bodyOf[id].state.position;
      centre[0] += position[0]; centre[1] += position[1]; centre[2] += position[2];
      count += 1;
    }
    if (!count) return null;
    centre[0] /= count; centre[1] /= count; centre[2] /= count;
    return centre;
  }

  // The middle of what a near shot leans to (nodes and places), or null.
  subjectOf(ids) {
    const subject = this.subject;
    subject[0] = subject[1] = subject[2] = 0;
    let count = 0;
    for (const id of ids ?? []) {
      const position = this.bodyOf[id] && this.present.has(id) ? this.bodyOf[id].state.position : this.groundArray[id];
      if (!position) continue;
      subject[0] += position[0]; subject[1] += position[1]; subject[2] += position[2];
      count += 1;
    }
    if (!count) return null;
    subject[0] /= count; subject[1] /= count; subject[2] /= count;
    return subject;
  }

  // ------------------------------------------------------------------------------------- the overlay

  // The scene's postRender: where every HTML thing stands in the frame just drawn. A point behind the Earth, or one
  // the engine cannot put on the screen, is null and its item hides. No layout is read here: the stage's size and
  // its free part came with setBox.
  place() {
    if (this.closed || !this.display || !this.overlay) return;
    const C = this.C, scene = this.scene, camera = scene?.camera, display = this.display, frame = this.frame;
    if (!camera?.positionWC) return;
    if (!this.occluder) this.occluder = new C.EllipsoidalOccluder(C.Ellipsoid.WGS84, camera.positionWC);
    this.occluder.cameraPosition = camera.positionWC;
    for (const body of this.bodies) frame.nodes[body.id] = this.present.has(body.id) ? this.project(body.world, body.mark) : null;
    for (const id of PLACE_IDS) frame.places[id] = this.held.has(id) ? this.project(this.ground[id], this.placeMarks[id]) : null;
    for (const label of this.planeLabels) frame.planes[label.id] = this.project(label.world, label.mark);
    const tags = display.tags, count = Math.min(tags.length, this.tagSpots.length);
    frame.tags.length = count;
    for (let index = 0; index < count; index += 1) {
      const tag = tags[index], spot = this.tagSpots[index], a = this.markedAt(tag.from), b = this.markedAt(tag.to);
      frame.tags[index] = a && b ? this.project(mix(a, b, tag.along, spot.world), spot.mark) : null;
    }
    for (const id of MARK_IDS) frame.pulses[id] = null;
    for (const node of display.nodes) frame.pulses[node.id] = node.pulse;
    for (const item of display.places) frame.pulses[item.id] = item.pulse;
    const call = display.call;
    if (call && typeof call.wave === 'number') {
      this.wave.id = call.from;
      this.wave.p = call.wave;
      frame.wave = this.wave;
    } else frame.wave = null;
    frame.free = this.free;
    this.overlay.place(frame);
  }

  project(world, out) {
    if (!this.occluder.isPointVisible(world)) return null;
    const screen = this.C.SceneTransforms.worldToWindowCoordinates(this.scene, world, this.screen);
    if (!screen || !Number.isFinite(screen.x) || !Number.isFinite(screen.y)) return null;
    out.x = screen.x;
    out.y = screen.y;
    return out;
  }

  // ---------------------------------------------------------------------------------------- destroy

  // Called by the page BEFORE the scene closes (closing loses the WebGL context).
  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.mode = 'pause';
    for (const remove of this.removers.splice(0)) {
      try {remove();} catch {/* a listener of a scene already gone */}
    }
    for (const [type, listener] of this.canvasListeners ?? []) this.canvas?.removeEventListener?.(type, listener, {passive: true});
    this.canvasListeners = [];
    this.camera?.destroy?.();
    const widget = this.widget;
    if (this.opened && widget && !widget.isDestroyed?.()) {
      const primitives = this.scene?.primitives;
      for (const primitive of [this.still, this.moving, this.dots, ...this.models]) {
        if (!primitive) continue;
        try {primitives?.remove(primitive);} catch {/* already removed */}
      }
    }
    this.models = [];
    for (const body of this.bodies ?? []) body.model = null;
    this.overlay?.destroy?.();
    this.display = null;
  }
}
