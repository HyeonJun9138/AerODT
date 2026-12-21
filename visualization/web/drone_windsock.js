// The wind at a drone field, and the windsock that shows it: five stripes, orange and white,
// that fill out and stand away from the pole as the wind rises (a standard sock is fully out at
// about fifteen knots, a stripe for each three) and swing and flutter about the mean.
// Presentation of the wind a flight is flown in; nothing here changes that wind.

export const FULL_WIND_MPS = 7.7;
export const SOCK = Object.freeze({pole: 5.4, length: 1.9, mouth: .23, tail: .09, stripes: 5});
const COLORS = ['#ff6b1a', '#f3f1ea'];
// Wind settings a flight can be started with (m/s at about ten metres).
export const WIND_SPEEDS = Object.freeze({
  calm: {mps: 0, label: '무풍', label_en: 'Calm'},
  light: {mps: 3, label: '약한 바람', label_en: 'Light'},
  moderate: {mps: 6, label: '보통 바람', label_en: 'Moderate'},
  strong: {mps: 9, label: '강한 바람', label_en: 'Strong'},
});
export const COMPASS = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
export const COMPASS_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const rad = deg => deg * Math.PI / 180;

// The air's velocity (north, east, down) for a wind blowing from `fromDeg` at `speed`.
export function windVector(fromDeg, speed) {
  const s = Number.isFinite(speed) ? Math.max(0, speed) : 0, a = rad(Number.isFinite(fromDeg) ? fromDeg : 0);
  return [-s * Math.cos(a), -s * Math.sin(a), 0];
}

export function compassName(fromDeg, language = 'ko') {
  const index = Math.round((((fromDeg % 360) + 360) % 360) / 45) % 8;
  return (language === 'en' ? COMPASS_EN : COMPASS)[index];
}

// How far the sock stands out from hanging straight down, in degrees: 0 hanging, 90 level.
export function sockLift(speed) {
  return 6 + 84 * Math.pow(clamp((Number.isFinite(speed) ? speed : 0) / FULL_WIND_MPS, 0, 1), .75);
}

// The pole between the ground its foot stands on and the sock. The field is flown on a flat frame,
// but the map's ground is not flat: where it lies `drop` metres below the frame the pole is that
// much longer, so the sock stays at its height above the field and the foot is on the ground
// instead of in the air (seen from the pilot's eye, a foot in the air is a foot in the river behind).
// Returns the pole's length and how far above the frame its middle is.
const DROP_LIMITS = [-3, 30];
export function poleSpan(drop) {
  const below = clamp(Number.isFinite(drop) ? drop : 0, ...DROP_LIMITS);
  const length = Math.max(1, SOCK.pole + below);
  return {length, centre_up_m: SOCK.pole - length / 2};
}

// The stripes as segments from the mouth at the pole top, in metres north, east and up of it.
// Light wind lets the tail sag below the mouth's line; gusty air swings it about the mean.
export function sockSegments(fromDeg, speed, seconds) {
  const s = Math.max(0, Number.isFinite(speed) ? speed : 0);
  const lift = sockLift(s), slack = 1 - clamp(s / FULL_WIND_MPS, 0, 1);
  const swing = s > .3 ? 3 + .9 * s : 1.2, flutter = s > .3 ? 1.5 + .5 * s : .6;
  const t = Number.isFinite(seconds) ? seconds : 0;
  const downwind = (Number.isFinite(fromDeg) ? fromDeg : 0) + 180;
  const step = SOCK.length / SOCK.stripes;
  let point = [0, 0, 0];
  const out = [];
  for (let i = 0; i < SOCK.stripes; i++) {
    const bearing = downwind + swing * Math.sin(1.3 * t + .5 * i) + flutter * Math.sin(7.1 * t + 1.9 * i);
    const elevation = -(90 - lift) - slack * 7 * i + flutter * .8 * Math.sin(5.3 * t + 2.3 * i);
    const e = rad(elevation), b = rad(bearing);
    const d = [Math.cos(e) * Math.cos(b), Math.cos(e) * Math.sin(b), Math.sin(e)];
    const next = [point[0] + d[0] * step, point[1] + d[1] * step, point[2] + d[2] * step];
    const r0 = SOCK.mouth + (SOCK.tail - SOCK.mouth) * i / SOCK.stripes;
    const r1 = SOCK.mouth + (SOCK.tail - SOCK.mouth) * (i + 1) / SOCK.stripes;
    // A slack sock is not a full cone: its stripes narrow as the air that fills them drops.
    const fill = .55 + .45 * clamp(s / 4, 0, 1);
    out.push({start: point, end: next, r0: r0 * (i ? fill : 1), r1: r1 * fill, color: COLORS[i % 2]});
    point = next;
  }
  return out;
}

// Each stripe keeps its cylinder in GPU memory. The two end radii bend the cloth
// into the measured taper. Wind changes only these uniforms and the local pose.
const STRIPE_LENGTH = SOCK.length / SOCK.stripes * 1.02;
const STRIPE_VERTEX = `in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 normal;
in vec4 color;
in float batchId;
uniform vec2 u_endRadii;
out vec3 v_positionEC;
out vec3 v_normalEC;
out vec4 v_color;
void main() {
  vec3 local = position3DHigh + position3DLow;
  float radius = local.z > 0.0 ? u_endRadii.y : u_endRadii.x;
  vec4 point = czm_computePosition();
  point.xy += local.xy * (radius - 1.0);
  vec3 outward = normal;
  if (abs(normal.z) < 0.5) outward.z = (u_endRadii.x - u_endRadii.y) / ${STRIPE_LENGTH};
  v_positionEC = (czm_modelViewRelativeToEye * point).xyz;
  v_normalEC = czm_normal * normalize(outward);
  v_color = color;
  gl_Position = czm_modelViewProjectionRelativeToEye * point;
}`;

function stripePrimitive(C, viewer, segment) {
  const appearance = new C.PerInstanceColorAppearance({closed: true, translucent: false, vertexShaderSource: STRIPE_VERTEX});
  appearance.uniforms = {u_endRadii: new C.Cartesian2(segment.r0, segment.r1)};
  return viewer.scene.primitives.add(new C.Primitive({
    geometryInstances: new C.GeometryInstance({
      geometry: new C.CylinderGeometry({length: STRIPE_LENGTH, topRadius: 1, bottomRadius: 1,
        slices: 32, vertexFormat: C.PerInstanceColorAppearance.VERTEX_FORMAT}),
      attributes: {color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(segment.color))},
    }),
    appearance, asynchronous: false, allowPicking: false,
    modelMatrix: C.Matrix4.clone(C.Matrix4.IDENTITY),
  }));
}

export class Windsock {
  constructor(C, viewer, toWorld, {north_m: north = 0, east_m: east = 0, ground = null} = {}) {
    Object.assign(this, {C, viewer, north, east, toWorld, ground});
    this.span = poleSpan(0);
    this.groundAt = -Infinity;
    this.wind = {from_deg: 0, speed_mps: 0};
    this.top = toWorld(north, east, SOCK.pole);
    this.frame = C.Transforms.eastNorthUpToFixedFrame(this.top);
    this.pole = viewer.entities.add({position: toWorld(north, east, this.span.centre_up_m),
      cylinder: {length: this.span.length, topRadius: .035, bottomRadius: .05, material: C.Color.fromCssColorString('#9aa1a3')}});
    this.cap = viewer.entities.add({position: toWorld(north, east, SOCK.pole + .05),
      cylinder: {length: .1, topRadius: .06, bottomRadius: .06, material: C.Color.fromCssColorString('#5d6467')}});
    this.mid = new C.Cartesian3();
    this.rotation = new C.Quaternion();
    this.local = new C.Matrix4();
    const hanging = sockSegments(0, 0, 0);
    this.stripes = hanging.map(segment => stripePrimitive(C, viewer, segment));
    this.poseStripes(hanging);
  }

  poseStripes(segments) {
    const {C, mid, rotation, local, frame} = this;
    for (const [i, segment] of segments.entries()) {
      const {start, end, r0, r1} = segment;
      // The local axes are east, north, up. Turn the cylinder's +Z toward its tail.
      const dx = end[1] - start[1], dy = end[0] - start[0], dz = end[2] - start[2];
      const horizontal = Math.hypot(dx, dy), half = Math.atan2(horizontal, dz) / 2;
      const sin = Math.sin(half);
      rotation.x = horizontal ? -dy * sin / horizontal : sin;
      rotation.y = horizontal ? dx * sin / horizontal : 0;
      rotation.z = 0; rotation.w = Math.cos(half);
      mid.x = (start[1] + end[1]) / 2; mid.y = (start[0] + end[0]) / 2; mid.z = (start[2] + end[2]) / 2;
      C.Matrix4.fromTranslationQuaternionRotationScale(mid, rotation, C.Cartesian3.ONE, local);
      const stripe = this.stripes[i], radii = stripe.appearance.uniforms.u_endRadii;
      C.Matrix4.multiplyTransformation(frame, local, stripe.modelMatrix);
      radii.x = r0; radii.y = r1;
    }
  }

  update(seconds, wind = this.wind) {
    this.wind = wind;
    // Terrain may refine under the foot, or the flight may move its field datum.
    const {C, north, east} = this;
    const top = this.toWorld(north, east, SOCK.pole);
    const moved = !C.Cartesian3.equals(top, this.top);
    if (moved) {
      this.top = top;
      C.Transforms.eastNorthUpToFixedFrame(top, undefined, this.frame);
      this.cap.position = this.toWorld(north, east, SOCK.pole + .05);
    }
    const before = this.span;
    if (this.ground && (moved || Math.abs(seconds - this.groundAt) >= .5)) {
      this.groundAt = seconds;
      const drop = this.ground();
      if (Number.isFinite(drop)) {
        const span = poleSpan(drop);
        if (Math.abs(span.length - before.length) > .02) this.span = span;
      }
    }
    if (before !== this.span || moved) {
      this.pole.position = this.toWorld(north, east, this.span.centre_up_m);
      this.pole.cylinder.length = this.span.length;
    }
    this.poseStripes(sockSegments(wind?.from_deg ?? 0, wind?.speed_mps ?? 0, seconds));
  }

  destroy() {
    for (const stripe of this.stripes.splice(0)) this.viewer.scene.primitives.remove(stripe);
    this.viewer.entities.remove(this.pole);
    this.viewer.entities.remove(this.cap);
  }
}
