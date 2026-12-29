// The views of an aircraft on the map that are neither its seat nor the chase camera (flight_views.js):
//
//   top     straight down from above, north up; the wheel sets the height
//   fpv     the aircraft's own forward camera, where the camera window has it (airframe_camera.js)
//   ground  the eye of a person standing on the deck of the nearest vertiport, turning after the aircraft; a glass
//           is raised as it flies away, so it stays more than a dot
//
// The chase camera goes on under all three: at the beginning of a frame it gets its own pose back, takes its step as
// on any frame, and only then is the camera stood where the view stands. Going back to 추적 is therefore no move at
// all, and nothing of the chase (its spring, the operator's own distance and side) has to know of these views.
import {airframeCameraPose} from './airframe_camera.js';
import {onboardMount} from './watch_lens.js';

export const WATCH_VIEWS = Object.freeze(['fpv', 'ground', 'top']);
export const WATCH = Object.freeze({
  over: 9, low_m: 40, high_m: 4000,      // the overhead height: so many lengths of the aircraft, and its limits (overLimits)
  eye_m: 1.7, inside_m: 3,               // a standing eye, this far in from the deck's edge
  share: .06, near_deg: 4.5, far_s: .3,  // the glass keeps the aircraft this share of the picture's height
  near_touch_deg: 20, wide_deg: 100,     // a phone's nearest (a narrow lens loads finer ground), and the widest by hand
  wheel: .0012, ease_s: .12, ahead_m: 100,
});
const clamp = (value, low, high) => Math.min(high, Math.max(low, value)), RAD = Math.PI / 180;

// The height of the eye above an aircraft `size` metres long: at the first look, and within its limits. The nearest goes by
// the size too, so that a small drone is no dot. `eased`: one picture's step from the height shown to the one asked for.
export const overLimits = size => ({low: Math.min(WATCH.low_m, 4 * Math.max(.2, size)), high: WATCH.high_m});
export const overHeight = (size, asked = size * WATCH.over) => clamp(asked, overLimits(size).low, WATCH.high_m);
export const overEased = (shown, asked, seconds) => asked + (shown - asked) * Math.exp(-seconds / WATCH.ease_s);
// The angle (radians) of the glass for an aircraft `size` metres long, `distance` metres away: never wider than the
// scene's own lens, never narrower than a glass a person holds.
export function glassAngle(size, distance, widest, nearest = WATCH.near_deg) {
  const seen = 2 * Math.atan2(Math.max(1, size) / 2, Math.max(1, distance));
  return clamp(seen / WATCH.share, Math.min(widest, nearest * RAD), widest);
}
// The glass of the standing eye (육안) of an air taxi, on the map and in the flight room: it closes in as the aircraft
// flies away, and the wheel, two fingers and the buttons make it closer or wider than that. `shown`: radians.
export class Glass {
  constructor({touch = false} = {}) {this.nearest = touch ? WATCH.near_touch_deg : WATCH.near_deg; this.forget();}
  forget() {this.hand = 1; this.shown = NaN;}
  turn(factor) {if (factor > 0) this.hand *= factor;}
  reset() {this.hand = 1;}
  step(size, distance, lens, seconds) {
    const own = glassAngle(size, distance, lens, this.nearest);
    const asked = clamp(own * this.hand, this.nearest * RAD, WATCH.wide_deg * RAD);
    this.hand = asked / own;
    this.shown = Number.isFinite(this.shown) ? asked + (this.shown - asked) * Math.exp(-seconds / WATCH.far_s) : asked;
    return this.shown;
  }
  // For the row 화각 of the menu (flight_views.js viewChoices); a step is 5 % of the angle, 0 the glass as it comes.
  get row() {return Number.isFinite(this.shown) ? {value: this.shown / RAD, min: this.nearest, max: WATCH.wide_deg} : null;}
  steps(n) {if (n) this.turn(1.15 ** n); else this.reset();}
}

// Where a person stands on a deck: at the middle of one of its edges, a few metres in, clear of the pads and stands,
// and of those the one nearest to `near` ([x, y] in the deck's own frame).
export function deckStand(layout, near = [0, 0]) {
  const corners = layout?.platform?.outline_m?.length > 2 ? layout.platform.outline_m : layout?.platform?.corners_m;
  if (!(corners?.length > 2)) return null;
  const count = corners.length, middle = [0, 1].map(axis => corners.reduce((sum, corner) => sum + corner[axis], 0) / count);
  const pads = [...(layout.fatos ?? []), ...(layout.gates ?? [])].filter(pad => pad?.center_m);
  let best = null;
  for (let i = 0; i < count; i++) {
    const a = corners[i], b = corners[(i + 1) % count], edge = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const reach = Math.hypot(middle[0] - edge[0], middle[1] - edge[1]) || 1, inward = Math.min(.5, WATCH.inside_m / reach);
    const at = edge.map((value, axis) => value + (middle[axis] - value) * inward);
    const clear = pads.reduce((least, pad) => Math.min(least,
      Math.hypot(pad.center_m[0] - at[0], pad.center_m[1] - at[1]) - (Number(pad.radius_m) || 6)), Infinity);
    const worth = Math.min(4, clear) - .02 * Math.hypot(near[0] - at[0], near[1] - at[1]);
    if (!best || worth > best.worth) best = {at, worth};
  }
  return best.at;
}

export class WatchView {
  constructor(globe) {this.globe = globe; this.view = null; this.kept = null; this.size = 12; this.height = NaN; this.stand = null; this.at = null;
    this.glass = new Glass({touch: Boolean(globe.handheld)});}
  // The aircraft in the middle: the one flight of the map, or the selected one of many.
  target(now) {
    const g = this.globe, layer = g.flightLayer;
    if (g.tracking) {
      const item = g.items.get(g.selected);
      if (item?.entity.kind !== 'uam') return null;
      g.entityScene.refreshPosition(item, now);
      const asset = g.entityScene.assets.get(item.assetId);
      return {key: g.selected, matrix: g.entityScene.matrix(item), centre: g.fleetTarget(item), profile: asset?.cockpit,
        radius: item.model?.ready ? item.model.boundingSphere?.radius : null, size: g.entityScene.sizeOf?.(item.assetId, true) ?? 12};
    }
    if (!g.flightAnchor || !layer?.sample?.position) return null;
    const model = layer.model?.ready ? layer.model : null, asset = layer.asset?.();
    return {key: 'single-flight', matrix: model?.modelMatrix, centre: g.singleFlightCentre(), profile: asset?.cockpit,
      radius: model?.boundingSphere?.radius, size: asset?.flight_visual?.size_m ?? asset?.size_m ?? 12};
  }
  // The views this aircraft has now. Its own camera needs its model, a standing eye a deck on the map.
  has(view) {
    const g = this.globe, target = !g.is2D() && this.target(g.frameClock?.time ?? performance.now());
    if (!target) return false;
    return view === 'top' || (view === 'fpv' ? Boolean(target.matrix) : Boolean(g.vertiportLayer?.records?.size));
  }
  show(view) {
    if (!WATCH_VIEWS.includes(view)) return this.end();
    if (view !== this.view) {this.stand = null; this.at = null; this.glass.forget();}
    if (view === 'top' && this.view !== 'top') {this.height = NaN; this.shown = NaN;}
    // On its way to a single flight: this view takes over from where that move ends.
    if (this.globe.exteriorPullback?.ride) this.globe.exteriorPullback.ride.duration = 0;
    this.view = view;
    this.globe.cameraGlide?.reset();
    this.globe.viewer.scene.requestRender?.();
    return true;
  }
  end() {
    this.restore();
    this.view = null; this.stand = null; this.at = null;
    this.globe.viewer?.scene?.requestRender?.();
    return true;
  }
  // The wheel, the buttons beside the map and the slider: how high the eye above is, or how wide the glass.
  zoom(factor) {
    if (this.view === 'top' && factor > 0) this.setHeight((this.height || WATCH.low_m) * factor);
    else if (this.view === 'ground') this.glass.turn(factor);
    this.globe.viewer.scene.requestRender?.();
  }
  setHeight(height) {if (this.view === 'top' && Number.isFinite(height)) this.height = overHeight(this.size, height);}
  // The Home key: the height of the first look again, and the glass as it comes.
  home() {
    if (this.view === 'ground') this.glass.reset();
    if (this.view === 'top' && this.size > 0) {this.height = overHeight(this.size); this.globe.viewer.scene.requestRender?.();}
  }
  // The chase camera gets the pose it was left with.
  restore() {
    const kept = this.kept;
    if (!kept) return;
    this.kept = null;
    const camera = this.globe.viewer.camera;
    this.globe.viewer.scene.screenSpaceCameraController.enableInputs = kept.inputs;
    camera.frustum.fov = kept.fov;
    camera.lookAtTransform(kept.transform, kept.position);
  }
  // The deck nearest to the aircraft and the place to stand on it. A deck is kept until another is clearly nearer.
  eye(centre) {
    const g = this.globe, C = g.C, layer = g.vertiportLayer;
    const far = record => {
      const {longitude, latitude} = record.layout.frame;
      return C.Cartesian3.distance(C.Cartesian3.fromDegrees(longitude, latitude, 0, undefined, this.scratch ??= new C.Cartesian3()), centre);
    };
    let best = this.stand && layer.records.has(this.stand.id) ? {id: this.stand.id, distance: far(layer.records.get(this.stand.id)) * .8} : null;
    for (const [id, record] of layer.records) {
      if (!record?.layout || !Number.isFinite(layer.deckTop(id))) continue;
      const distance = far(record);
      if (Number.isFinite(distance) && !(distance >= (best?.distance ?? Infinity))) best = {id, distance};
    }
    if (!best) return null;
    if (this.stand?.id !== best.id) {
      const {layout} = layer.records.get(best.id), place = deckStand(layout, g.deckLocal(layout, centre));
      if (!place) return null;
      this.stand = {id: best.id, eye: g.deckPoint(layout, place, layer.deckTop(best.id) + WATCH.eye_m)};
    }
    return this.stand.eye;
  }
  // The chase camera has taken its step: its pose is kept, and the camera stands where this view stands.
  step(now) {
    if (!this.view) return false;
    const g = this.globe, C = g.C, camera = g.viewer.camera;
    if (g.cockpit?.active || g.is2D() || g.approach || g.exteriorPullback || camera._currentFlight) return false;
    const target = this.target(now);
    if (!target?.centre) return false;
    const seconds = this.at === null ? 0 : clamp((now - this.at) / 1000, 0, .1); this.at = now;
    const controller = g.viewer.scene.screenSpaceCameraController, widest = camera.frustum.fov;
    const keep = () => {
      this.kept = {transform: C.Matrix4.clone(camera.transform), position: C.Cartesian3.clone(camera.position), fov: widest, inputs: controller.enableInputs};
      controller.enableInputs = false;
    };
    if (this.view === 'top') {
      this.size = target.size;
      if (!(this.height > 0)) this.shown = this.height = overHeight(target.size);
      this.shown = overEased(this.shown, this.height, seconds);
      keep();
      camera.lookAt(target.centre, new C.Cartesian3(0, 0, this.shown));
      return true;
    }
    if (this.view === 'fpv') {
      const pose = airframeCameraPose(target.matrix, target.profile ?? {forward: [1, 0, 0], up: [0, 1, 0]}, 'front', target.radius);
      if (!pose) return false;
      keep();
      const mount = onboardMount(target.profile);
      if (mount) camera.frustum.fov = mount.hfov_deg * Math.PI / 180;
      const [x, z] = [pose.direction, pose.up], y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
      const at = pose.position.map((value, axis) => value + x[axis] * WATCH.ahead_m);
      camera.lookAtTransform(new C.Matrix4(x[0], y[0], z[0], at[0], x[1], y[1], z[1], at[1], x[2], y[2], z[2], at[2], 0, 0, 0, 1),
        new C.Cartesian3(-WATCH.ahead_m, 0, 0));
      return true;
    }
    const eye = this.eye(target.centre);
    if (!eye) return false;
    const frame = C.Transforms.eastNorthUpToFixedFrame(target.centre);
    const offset = C.Matrix4.multiplyByPoint(C.Matrix4.inverseTransformation(frame, new C.Matrix4()), eye, new C.Cartesian3());
    const angle = this.glass.step(target.size, C.Cartesian3.magnitude(offset), widest, seconds);
    keep();
    camera.frustum.fov = angle;
    camera.lookAtTransform(frame, offset);
    return true;
  }
}
