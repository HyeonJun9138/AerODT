// Stand-ins for the parts of CesiumJS 1.143 that the 운용 시나리오 stage (odt_scenario_stage.js) uses, a widget whose
// render loop is turned by hand, and a hand-turned clock. Not a test.
//
//   fakeCesium()   Cartesian3, Cartesian2, Color, Material.fromType, PolylineCollection and PointPrimitiveCollection
//                  (add returns a plain record that counts every write of its drawn properties), JulianDate,
//                  SceneTransforms, EllipsoidalOccluder, Ellipsoid, Transforms, Matrix3, Matrix4, HeadingPitchRange.
//                  `C.occluded(point, eye)` says what the occluder hides seen from `eye`, the camera position it was
//                  last aimed from, and `C.project(point, result)` where a point lands on the screen (undefined, as
//                  the engine answers for a point behind the camera); a test may replace either.
//   fakeWidget()   a scene with preUpdate and postRender events that are raised by hand and count their listeners,
//                  primitives that record add and remove, a requestRender counter, a camera, a clock, a canvas with
//                  listeners, isDestroyed(). `widget.pass()` is one paced pass of the render loop: preUpdate, then
//                  postRender when a frame was asked for (requestRenderMode).
//   handClock()    now() in milliseconds, moved by advance(ms).
const EARTH_RADIUS_M = 6378137;
const RAD = Math.PI / 180;

class Cartesian3 {
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  static fromDegrees(longitude, latitude, height = 0) {
    const radius = EARTH_RADIUS_M + height, lat = latitude * RAD, lon = longitude * RAD;
    return new Cartesian3(radius * Math.cos(lat) * Math.cos(lon), radius * Math.cos(lat) * Math.sin(lon), radius * Math.sin(lat));
  }
  static fromArray(values) {
    return new Cartesian3(values[0], values[1], values[2]);
  }
  static clone(value, result = new Cartesian3()) {
    result.x = value.x;
    result.y = value.y;
    result.z = value.z;
    return result;
  }
}

class Cartesian2 {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }
}

class Color {
  constructor(red = 1, green = 1, blue = 1, alpha = 1, hex = null) {
    Object.assign(this, {red, green, blue, alpha, hex});
  }
  static fromCssColorString(css) {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(css);
    if (!match) throw new Error(`not a colour: ${css}`);
    return new Color(parseInt(match[1], 16) / 255, parseInt(match[2], 16) / 255, parseInt(match[3], 16) / 255, 1, css.toLowerCase());
  }
  static clone(value, result = new Color()) {
    Object.assign(result, {red: value.red, green: value.green, blue: value.blue, alpha: value.alpha, hex: value.hex});
    return result;
  }
  withAlpha(alpha) {
    return new Color(this.red, this.green, this.blue, alpha, this.hex);
  }
}
Color.WHITE = Object.freeze(new Color(1, 1, 1, 1, '#ffffff'));

class Matrix3 {
  constructor() {
    for (let index = 0; index < 9; index += 1) this[index] = 0;
  }
}

class Matrix4 {
  constructor() {
    for (let index = 0; index < 16; index += 1) this[index] = 0;
  }
  // Column-major, as the engine's: the three columns of the rotation, then the translation.
  static fromRotationTranslation(rotation, translation, result = new Matrix4()) {
    for (let column = 0; column < 3; column += 1) {
      for (let row = 0; row < 3; row += 1) result[column * 4 + row] = rotation[column * 3 + row];
      result[column * 4 + 3] = 0;
    }
    result[12] = translation.x;
    result[13] = translation.y;
    result[14] = translation.z;
    result[15] = 1;
    return result;
  }
  static clone(value, result = new Matrix4()) {
    for (let index = 0; index < 16; index += 1) result[index] = value[index];
    return result;
  }
}
Matrix4.IDENTITY = Object.freeze(Object.assign(new Matrix4(), {0: 1, 5: 1, 10: 1, 15: 1}));

class HeadingPitchRange {
  constructor(heading = 0, pitch = 0, range = 0) {
    Object.assign(this, {heading, pitch, range});
  }
}

class JulianDate {
  constructor(seconds = 0) {
    this.seconds = seconds;
  }
  static fromIso8601(text) {
    const milliseconds = Date.parse(text);
    if (!Number.isFinite(milliseconds)) throw new Error(`not a time: ${text}`);
    return new JulianDate(milliseconds / 1000);
  }
  static clone(value, result = new JulianDate()) {
    result.seconds = value.seconds;
    return result;
  }
  static addSeconds(value, seconds, result = new JulianDate()) {
    result.seconds = value.seconds + seconds;
    return result;
  }
}

const unit = vector => {
  const size = Math.hypot(vector.x, vector.y, vector.z) || 1;
  return new Cartesian3(vector.x / size, vector.y / size, vector.z / size);
};
const cross = (a, b) => new Cartesian3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);

// A copy of what a property is set to, as the engine draws it: a point's position and colours are copied (the
// engine clones them), and a polyline's positions array point by point. The engine keeps the array, but only its
// setter marks the line for drawing again: what is drawn is the points as they stood when last handed in, and a
// change made to the array in place afterwards is not drawn until it is handed in again.
function kept(value) {
  if (value instanceof Cartesian3) return Cartesian3.clone(value);
  if (value instanceof Color) return Color.clone(value);
  if (Array.isArray(value)) return value.map(point => (point instanceof Cartesian3 ? Cartesian3.clone(point) : point));
  return value;
}

// A drawn thing whose listed properties count their writes. Everything else of the options is kept as it came.
function drawnRecord(kind, fields, options, owner) {
  const values = {}, writes = {};
  const item = {kind, writes, collection: owner};
  for (const field of fields) {
    writes[field] = 0;
    Object.defineProperty(item, field, {enumerable: true, get: () => values[field], set: value => {
      writes[field] += 1;
      values[field] = kept(value);
    }});
  }
  for (const [key, value] of Object.entries(options ?? {})) {
    if (fields.includes(key)) values[key] = kept(value);
    else item[key] = value;
  }
  return item;
}

const POLYLINE_FIELDS = ['positions', 'show', 'width'];
const POINT_FIELDS = ['position', 'show', 'color', 'outlineColor', 'pixelSize', 'outlineWidth'];

export function fakeCesium() {
  const C = {made: {occluders: 0, projections: 0, rotations: 0}};
  class PolylineCollection {
    constructor() {
      this.records = [];
      this.adds = 0;
    }
    add(options = {}) {
      this.adds += 1;
      const record = drawnRecord('polyline', POLYLINE_FIELDS, {show: true, width: 1, positions: [], ...options}, this);
      this.records.push(record);
      return record;
    }
    get length() {return this.records.length;}
    get(index) {return this.records[index];}
  }
  class PointPrimitiveCollection {
    constructor() {
      this.records = [];
      this.adds = 0;
    }
    add(options = {}) {
      this.adds += 1;
      const record = drawnRecord('point', POINT_FIELDS, {show: true, pixelSize: 10, outlineWidth: 0, ...options}, this);
      this.records.push(record);
      return record;
    }
    get length() {return this.records.length;}
    get(index) {return this.records[index];}
  }
  // As the engine's: the camera position is copied when it is set (`aims` counts the sets, the constructor's too),
  // and what is visible is answered from the position last set, never from where the camera stands now.
  class EllipsoidalOccluder {
    constructor(ellipsoid, cameraPosition) {
      C.made.occluders += 1;
      this.ellipsoid = ellipsoid;
      this.aims = 0;
      this.eye = null;
      this.cameraPosition = cameraPosition;
    }
    get cameraPosition() {return this.eye;}
    set cameraPosition(value) {
      this.aims += 1;
      this.eye = Cartesian3.clone(value);
    }
    isPointVisible(point) {
      return !C.occluded(point, this.eye);
    }
  }
  Object.assign(C, {
    Cartesian3, Cartesian2, Color, Matrix3, Matrix4, HeadingPitchRange, JulianDate, PolylineCollection, PointPrimitiveCollection,
    EllipsoidalOccluder,
    Ellipsoid: {WGS84: Object.freeze({name: 'WGS84'})},
    Material: {fromType: (type, uniforms = {}) => ({type, uniforms: {...uniforms}})},
    SceneTransforms: {worldToWindowCoordinates: (scene, world, result) => {
      C.made.projections += 1;
      return C.project(world, result);
    }},
    // The engine's frame of a body: x the velocity as handed in (the engine does not normalise it), z up, y across.
    Transforms: {rotationMatrixFromPositionVelocity: (position, velocity, ellipsoid, result = new Matrix3()) => {
      C.made.rotations += 1;
      const normal = unit(position);
      let right = cross(velocity, normal);
      if (Math.hypot(right.x, right.y, right.z) < 1e-6) right = new Cartesian3(1, 0, 0);
      const up = unit(cross(right, velocity));
      right = unit(cross(velocity, up));
      right = new Cartesian3(-right.x, -right.y, -right.z);
      [velocity.x, velocity.y, velocity.z, right.x, right.y, right.z, up.x, up.y, up.z].forEach((value, index) => {result[index] = value;});
      return result;
    }},
    occluded: () => false,
    // A flat chart round Korea: 120 px a degree, 127.4 E, 36 N at (700, 400).
    project: (world, result = new Cartesian2()) => {
      const radius = Math.hypot(world.x, world.y, world.z);
      result.x = 700 + (Math.atan2(world.y, world.x) / RAD - 127.4) * 120;
      result.y = 400 - (Math.asin(world.z / radius) / RAD - 36) * 120;
      return result;
    }});
  return C;
}

// An event of the engine: addEventListener answers the function that removes the listener again.
function fakeEvent() {
  const listeners = [];
  return {
    listeners,
    get count() {return listeners.length;},
    addEventListener(listener) {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    raiseEvent(...args) {
      for (const listener of [...listeners]) listener(...args);
    }};
}

// The engine's camera as far as the director reads and writes it. It starts where OrbitScene.home() puts it
// (24,000 km over 127 E, 22 N, looking straight down); lookAt stands it `range` over its target, looking down.
export function fakeCamera(C) {
  const home = C.Cartesian3.fromDegrees(127, 22, 2.4e7);
  const camera = {calls: [], heading: 0, pitch: -Math.PI / 2, positionWC: home, directionWC: unit(new C.Cartesian3(-home.x, -home.y, -home.z)),
    lookAt(target, offset) {
      camera.calls.push({name: 'lookAt', target: C.Cartesian3.clone(target), heading: offset.heading, pitch: offset.pitch, range: offset.range});
      const up = unit(target);
      camera.positionWC = new C.Cartesian3(target.x + up.x * offset.range, target.y + up.y * offset.range, target.z + up.z * offset.range);
      camera.directionWC = new C.Cartesian3(-up.x, -up.y, -up.z);
      camera.heading = offset.heading;
      camera.pitch = offset.pitch;
    },
    lookAtTransform(matrix) {
      camera.calls.push({name: 'lookAtTransform', matrix});
    },
    get looks() {return camera.calls.filter(call => call.name === 'lookAt').length;}};
  return camera;
}

export function fakeWidget(C, {destroyed = false, width = 1400, height = 800} = {}) {
  const primitives = {list: [], added: [], removed: [],
    add(primitive) {
      primitives.added.push(primitive);
      primitives.list.push(primitive);
      return primitive;
    },
    remove(primitive) {
      primitives.removed.push(primitive);
      const at = primitives.list.indexOf(primitive);
      if (at < 0) return false;
      primitives.list.splice(at, 1);
      return true;
    },
    contains: primitive => primitives.list.includes(primitive)};
  const scene = {preUpdate: fakeEvent(), postRender: fakeEvent(), primitives, camera: fakeCamera(C), requests: 0, requested: false, frames: 0,
    requestRender() {
      scene.requests += 1;
      scene.requested = true;
    }};
  let currentTime = null;
  const clock = {writes: 0,
    get currentTime() {return currentTime;},
    set currentTime(value) {
      clock.writes += 1;
      currentTime = value;
    }};
  const listeners = {};
  const canvas = {clientWidth: width, clientHeight: height, listeners,
    addEventListener(type, listener) {(listeners[type] ??= []).push(listener);},
    removeEventListener(type, listener) {
      const list = listeners[type] ?? [];
      const at = list.indexOf(listener);
      if (at >= 0) list.splice(at, 1);
    },
    count: type => (listeners[type] ?? []).length,
    dispatch(type, event = {type}) {for (const listener of [...(listeners[type] ?? [])]) listener(event);}};
  const widget = {scene, camera: scene.camera, clock, canvas, destroyed,
    isDestroyed: () => widget.destroyed,
    // One paced pass of the render loop in requestRenderMode: preUpdate always, a frame (and postRender) only when one
    // was asked for, before or during preUpdate. Answers whether a frame was drawn.
    pass(time = null) {
      scene.preUpdate.raiseEvent(scene, time);
      if (!scene.requested) return false;
      scene.requested = false;
      scene.frames += 1;
      scene.postRender.raiseEvent(scene, time);
      return true;
    }};
  return widget;
}

export function handClock(start = 1000) {
  const clock = {time: start, now: () => clock.time,
    advance(ms) {
      clock.time += ms;
      return clock.time;
    }};
  return clock;
}
