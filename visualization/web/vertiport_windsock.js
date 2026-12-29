// The same open sleeve on the Cesium roof and in Cinema. The pole is part
// of the building. Only the swivel, bridle and fabric turn in the wind.
import {FULL_WIND_MPS, SOCK, sockSegments} from './drone_windsock.js';
import {DEFAULT_SCENE_LOOK, skyConditions} from './scene_look.js';
import {structureFragment, surfaceWeather} from './vertiport_materials.js';
import {displayOnly} from './display_only.js';

const SCALE = 1.2, BRIDLE = 0.5, SIDES = 24;
const STEP = SCALE * SOCK.length / SOCK.stripes;
const PREVIEW_WIND = skyConditions(DEFAULT_SCENE_LOOK).precipitation.wind;

// Six sections of a single skin. Both renderers keep their buffers and
// colours. The rings carry the centre (east, north, up) and radius.
export class Sleeve {
  constructor(Vector4, mount) {
    this.rings = Array.from({length: SOCK.stripes + 1}, () => new Vector4());
    this.uniforms = Object.fromEntries(this.rings.map((v, i) => ['u_sleeve' + i, v]));
    this.uniforms.u_cloth = new Vector4();
    this.phase = (mount[0] + mount[1] * .7) % 10;
  }

  update(seconds, velocity) {
    const [east, north] = Number.isFinite(velocity?.[0]) && Number.isFinite(velocity?.[1]) ? velocity : PREVIEW_WIND;
    if (!Number.isFinite(seconds)) return;
    const speed = Math.min(12, Math.hypot(east, north));
    const dt = seconds - this.last;
    if (dt === 0 && east === this.east && north === this.north) return;
    this.east = east; this.north = north;
    // Let the swivel take the short way through north. A seek or a new
    // still starts at the requested wind, without replaying a transition.
    const bearing = speed > .01 ? Math.atan2(east, north) : this.bearing ?? 0;
    if (dt > 0 && dt < 1) {
      const turn = bearing - this.bearing;
      this.bearing += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 5));
      this.speed += (speed - this.speed) * (1 - Math.exp(-dt * 4));
    } else {
      this.bearing = bearing;
      this.speed = speed;
    }
    this.last = seconds;
    const x = Math.sin(this.bearing), y = Math.cos(this.bearing);
    const time = seconds + this.phase;
    const segments = sockSegments(this.bearing * 180 / Math.PI - 180, this.speed, time);
    const cloth = this.uniforms.u_cloth;
    cloth.x = Math.max(0, 1 - this.speed / 4);
    cloth.y = Math.min(1, this.speed / FULL_WIND_MPS);
    cloth.z = Math.sin(8 * time);
    cloth.w = Math.cos(8 * time);
    const mouth = this.rings[0];
    mouth.x = x * BRIDLE; mouth.y = y * BRIDLE; mouth.z = 0; mouth.w = segments[0].r0 * SCALE;
    for (let i = 0; i < segments.length; i++) {
      const {start, end, r1} = segments[i], a = this.rings[i], b = this.rings[i + 1];
      let dx = end[1] - start[1], dy = end[0] - start[0];
      const dz = end[2] - start[2] + .045 * cloth.y * (i / (SOCK.stripes - 1)) ** 2 * Math.sin(8 * time - i);
      // A rigid hoop holds the mouth open. The first panel bends over
      // its lower edge, and the slack tail cannot curl back into the pole.
      const out = Math.max(0, (i === 0 ? .23 : 0) - dx * x - dy * y);
      dx += out * x; dy += out * y;
      const scale = STEP / Math.hypot(dx, dy, dz);
      b.x = a.x + dx * scale; b.y = a.y + dy * scale; b.z = a.z + dz * scale;
      b.w = r1 * SCALE;
    }
  }
}

// X indexes the stripe along the sleeve. Negative X is the rigid hardware
// behind the mouth in metres. Y and Z are fractions of the local radius.
export function sleeveMesh() {
  const positions = [], colors = [], indices = [];
  const rim = 0xaeb4b5;
  function strip(rows, sides, color, vertex) {
    const base = positions.length / 3;
    rows.forEach((x, i) => {
      for (let j = 0; j < sides; j++) {
        const [y, z, shade = 1] = vertex(x, 2 * Math.PI * j / sides);
        positions.push(x, y, z);
        for (const shift of [16, 8, 0]) colors.push(Math.round(((color >> shift) & 255) * shade));
        colors.push(255);
        if (!i) continue;
        const a = base + (i - 1) * sides + j, b = base + (i - 1) * sides + (j + 1) % sides;
        indices.push(a, b, a + sides, b, b + sides, a + sides);
      }
    });
  }
  // Four tension lines and a rolled metal lip. Both ends of the tube
  // stay open, including when looking straight into the wind.
  for (const [y, z] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
    strip([-BRIDLE, -.016], 6, rim, (x, a) => {
      const r = (BRIDLE + x) / (BRIDLE - .016);
      return [r * y + .026 * Math.cos(a), r * z + .026 * Math.sin(a)];
    });
  }
  strip([-.028, 0], SIDES, rim, (_, a) => [Math.cos(a), Math.sin(a)]);
  sockSegments(0, 0, 0).forEach(({color}, i) => {
    const rows = [0, .05, .28, .52, .76, .96, 1].map(t => i + t);
    strip(rows, SIDES, parseInt(color.slice(1), 16), (x, a) => {
      const seam = Number.isInteger(x) ? 1 : 0;
      const r = 1 + .014 * seam;
      return [r * Math.cos(a), r * Math.sin(a), 1 - .14 * seam];
    });
  });
  return {positions, colors, indices};
}

// A cubic between consecutive rings with common tangents at the stitches.
// The swivel supplies a stable lateral axis even when the tail is vertical.
export const SLEEVE_VERTEX = `
uniform vec4 u_sleeve0, u_sleeve1, u_sleeve2, u_sleeve3, u_sleeve4, u_sleeve5;
uniform vec4 u_cloth;
vec4 sleeveRing(int i) {
  if (i <= 0) return u_sleeve0;
  if (i == 1) return u_sleeve1;
  if (i == 2) return u_sleeve2;
  if (i == 3) return u_sleeve3;
  if (i == 4) return u_sleeve4;
  return u_sleeve5;
}
void bendSleeve(vec3 p, out vec3 point, out vec3 outward) {
  vec3 forward = normalize(u_sleeve0.xyz);
  vec3 side = vec3(-forward.y, forward.x, 0.);
  int i = clamp(int(p.x), 0, 4);
  float t = max(0., p.x - float(i));
  vec4 a = sleeveRing(i), b = sleeveRing(i + 1);
  vec3 start = i == 0 ? forward : normalize(b.xyz - sleeveRing(i - 1).xyz);
  vec3 end = normalize(sleeveRing(i + 2).xyz - a.xyz);
  vec3 axis = normalize(mix(start, end, t));
  vec3 up = normalize(cross(axis, side));
  side = cross(up, axis);
  // An empty sleeve folds flat. Creases travel towards the free edge
  // as the air fills it. The frame, bridle and sewn-on lip stay round.
  float loose = smoothstep(0., 1.1, p.x);
  float slack = u_cloth.x * loose;
  float wave = u_cloth.z * cos(3.*p.x) - u_cloth.w * sin(3.*p.x);
  float phase = 5.*atan(p.z, p.y) + 1.15*p.x + .65*u_cloth.y*wave;
  float depth = (.03 + .085*slack) * loose;
  vec2 stretch = vec2(1.+.32*slack, 1.-.59*slack);
  vec2 cloth = p.yz * stretch * (1. + depth*sin(phase) + .01*p.x*u_cloth.y*wave*loose);
  vec3 radial = side * cloth.x + up * cloth.y;
  vec3 centre = mix(a.xyz, b.xyz, t*t*(3.-2.*t))
    + ${STEP} * t*(1.-t) * ((1.-t)*start - t*end);
  point = centre + radial * mix(a.w, b.w, t) + min(0., p.x) * forward;
  vec2 n = (p.yz - 5.*depth*cos(phase)*vec2(-p.z, p.y)) / stretch;
  outward = normalize(side*n.x + up*n.y + axis * (p.x <= 0. ? 0. : (a.w - b.w) / ${STEP}));
}`;

const CESIUM_VERTEX = `${SLEEVE_VERTEX}
in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 color;
in float batchId;
out vec3 v_positionEC;
out vec3 v_normalEC;
out vec4 v_color;
void main() {
  vec3 local = position3DHigh + position3DLow;
  vec3 bent, outward;
  bendSleeve(local, bent, outward);
  vec4 point = czm_computePosition();
  point.xyz += bent - local;
  v_positionEC = (czm_modelViewRelativeToEye * point).xyz;
  v_normalEC = czm_normal * outward;
  v_color = color;
  gl_Position = czm_modelViewProjectionRelativeToEye * point;
}`;

// One draw per nearby roof. Follow the air's own clock, including a paused
// drone feed. In a design preview there is no atmosphere or flight clock.
export class RoofWindsock {
  constructor(C, scene, mount, fade) {
    Object.assign(this, {C, scene, mount, fade});
    this.offset = new C.Cartesian3(...mount);
  }

  place(matrix) {
    if (this.primitive) this.C.Matrix4.multiplyByTranslation(matrix, this.offset, this.primitive.modelMatrix);
  }

  appearance(lit) {
    const {C, scene, fade} = this;
    const appearance = new C.PerInstanceColorAppearance({
      closed: false, translucent: fade < 1, vertexShaderSource: CESIUM_VERTEX,
      ...(fade < 1 ? {} : {fragmentShaderSource: structureFragment({lit})}),
    });
    appearance.uniforms = {...this.sleeve.uniforms};
    if (lit && fade === 1) appearance.uniforms.u_vpClimate = surfaceWeather(C, scene);
    this.lit = lit;
    return appearance;
  }

  build(matrix, lit) {
    const {C, scene} = this;
    this.sleeve = new Sleeve(C.Cartesian4, this.mount);
    const {positions, colors, indices} = sleeveMesh();
    if (this.fade < 1) for (let i = 3; i < colors.length; i += 4) colors[i] = Math.round(this.fade * 255);
    const geometry = new C.Geometry({
      attributes: {
        position: new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.DOUBLE,
          componentsPerAttribute: 3, values: new Float64Array(positions)}),
        color: new C.GeometryAttribute({componentDatatype: C.ComponentDatatype.UNSIGNED_BYTE,
          componentsPerAttribute: 4, normalize: true, values: new Uint8Array(colors)}),
      },
      indices: new Uint16Array(indices), primitiveType: C.PrimitiveType.TRIANGLES,
      boundingSphere: new C.BoundingSphere(C.Cartesian3.ZERO, 3),
    });
    this.primitive = scene.primitives.add(displayOnly(new C.Primitive({
      geometryInstances: new C.GeometryInstance({geometry}), appearance: this.appearance(lit),
      modelMatrix: C.Matrix4.multiplyByTranslation(matrix, this.offset, new C.Matrix4()),
      asynchronous: false, allowPicking: false,
    })));
  }

  draw() {
    const {scene, C} = this;
    const visible = scene.mode === C.SceneMode.SCENE3D;
    this.primitive.show = visible;
    if (!visible) return;
    const sky = scene.aerodtAtmosphere;
    const clock = sky?.active || sky?.moving === false ? sky.values?.view?.z : undefined;
    const seconds = clock ?? performance.now() / 1000;
    const dt = seconds - this.sleeve.last;
    if (dt > 0 && dt < this.interval) return;
    this.sleeve.update(seconds, sky?.parameters?.precipitation?.wind);
  }

  show(visible, matrix, lit, away) {
    if (!visible) {
      this.removeDraw?.();
      this.removeDraw = null;
      if (this.primitive) this.primitive.show = false;
      return;
    }
    // Avoid running the cloth solver every frame for a few distant pixels.
    this.interval = away > 700 ? .25 : away > 250 ? .08 : 0;
    if (!this.primitive) this.build(matrix, lit);
    if (lit !== this.lit) this.primitive.appearance = this.appearance(lit);
    if (!this.removeDraw) {
      this.draw();
      this.removeDraw = this.scene.preRender.addEventListener(() => this.draw());
    }
  }

  destroy() {
    this.removeDraw?.();
    if (this.primitive) this.scene.primitives.remove(this.primitive);
  }
}
