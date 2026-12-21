// The vertical phase over a FATO, drawn as a column of light.
//
// It used to be a cylinder entity: one flat tint from deck to hover point with
// a hard ring at each end, which reads as a tinted glass tube standing on the
// deck. A column of air is not an object. It is strongest where it leaves the
// deck and thins as it climbs; its sides show mostly where they are seen edge
// on; and the two things worth a line are where it starts and where the hover
// point is. So every column here is a wall that fades upward and brightens
// towards its silhouette, a fine band at its foot, and a band and a flat halo
// at the hover height. The wall opens into a crown there. Its radius is
// shared with the approach and departure fans (route_geometry.js).
//
// All the columns of a network are one primitive and one draw, where each used
// to be an entity of its own. The colour of a column is its FATO's role, as it
// always was; how far away it is still drawn is read where each pixel is, as
// the corridors do it, so a column beside the camera is whole while one on the
// horizon is gone.

export const COLUMN_SLICES = 40;
// The band at the foot and at the hover height, and how much of the radius the
// halo at the hover height takes.
export const COLUMN_BAND_M = 0.45, HALO_SHARE = 0.15;
// What `st.t` says about a vertex: 0 at the foot of the wall to 1 at its top,
// and this for a band or the halo, which are drawn solid.
export const SOLID_T = 2, CROWN_T = 3;
// `st.s` says whose column it is, so one material carries all three colours.
export const ROLE_S = {takeoff: 0, landing: 0.5, both: 1};

// One column in local metres (east, north, up) around its foot.
export function columnMesh(radius, height, role = 'both', slices = COLUMN_SLICES, rimRadius = radius, lower = null) {
  const positions = [], normals = [], st = [], indices = [];
  const s = ROLE_S[role] ?? ROLE_S.both;
  const lift = Math.max(0.1, height);
  const band = Math.min(COLUMN_BAND_M, lift * 0.25);
  const ring = (r, z, t, normal, code = s, slope = 0) => {
    const first = positions.length / 3;
    for (let k = 0; k <= slices; k++) {
      const angle = k / slices * Math.PI * 2, x = Math.cos(angle), y = Math.sin(angle);
      positions.push(x * r, y * r, z);
      const scale = 1 / Math.hypot(1, slope);
      normals.push(...(normal ?? [x * scale, y * scale, slope ? -slope * scale : 0]));
      st.push(code, t);
    }
    return first;
  };
  const join = (low, high) => {
    for (let k = 0; k < slices; k++) indices.push(low + k, low + k + 1, high + k + 1, low + k, high + k + 1, high + k);
  };
  const flare = Math.max(0, rimRadius - radius);
  const rim = radius + flare, crown = flare ? CROWN_T : SOLID_T;
  const lip = (z, code) => {
    const depth = Math.min(band, z * .25);
    join(ring(rim, z - depth, crown, null, code), ring(rim, z, crown, null, code));
    join(ring(rim * (1 - HALO_SHARE), z, crown, [0, 0, 1], code), ring(rim, z, crown, [0, 0, 1], code));
  };
  // Shared shaft. A second hover height gets a collar, never a second
  // translucent wall laid over the first.
  const neck = flare ? Math.max(.55 * lift, lower?.height ?? 0) : lift;
  const foot = ring(radius, 0, 0);
  let previous = ring(radius, neck, neck / lift);
  join(foot, previous);
  if (flare && neck < lift) {
    for (let i = 1; i <= 6; i++) {
      const u = i / 6, z = neck + (lift - neck) * u;
      const next = ring(radius + flare * u * u, z, z / lift, null, s, 2 * flare * u / (lift - neck));
      join(previous, next);
      previous = next;
    }
  }
  join(ring(radius, 0.04, SOLID_T), ring(radius, 0.04 + band, SOLID_T));
  lip(lift, s);
  if (lower?.height > 0 && lower.height < lift) {
    const z = lower.height, code = ROLE_S[lower.role];
    join(ring(radius, z * .72, .72, null, code), ring(rim, z, 1, null, code));
    lip(z, code);
  }
  return {positions, normals, st, indices, triangles: indices.length / 3};
}

export const COLUMN_MATERIAL = 'AeroDTFatoColumn';
// `strength` is the layer's own fade (arrival, the quiet background mode);
// `reach` how far from the eye a column is still drawn.
const SOURCE = `czm_material czm_getMaterial(czm_materialInput materialInput) {
  czm_material material = czm_getDefaultMaterial(materialInput);
  float role = materialInput.st.s, t = materialInput.st.t;
  vec4 tint = role < 0.25 ? takeoff : role < 0.75 ? landing : both;
  // The deck end carries its pad lights' colour, the crown its flight path's.
  vec4 path = role < 0.25 ? departure : role < 0.75 ? arrival : both;
  float blend = t > 1.5 ? step(2.5, t) : smoothstep(0.42, 1.0, t);
  tint = mix(tint, path, blend);
  vec3 n = normalize(materialInput.normalEC);
  vec3 toEye = normalize(materialInput.positionToEyeEC);
  // A tube of air shows where it is looked along, not where it is looked through.
  float rim = pow(1.0 - abs(dot(n, toEye)), 2.5);
  float solid = step(1.5, t);
  float rise = clamp(t, 0.0, 1.0);
  float wall = mix(0.08, 0.024, smoothstep(0.0, 0.65, rise)) + rim * 0.31;
  float pixel = max(fwidth(t), 0.0001);
  float waist = 1.0 - smoothstep(pixel * 0.35, pixel * 1.3, abs(t - 0.55));
  wall += 0.24 * waist * (1.0 - smoothstep(0.025, 0.06, pixel)) + 0.14 * pow(rise, 6.0);
  // gl_FragCoord.w is one over how far in front of the eye this pixel is.
  float away = 1.0 / gl_FragCoord.w;
  // Keep the perimeter visible, but let the airframe and pavement read
  // through the centre when the pilot is inside or alongside the column.
  wall *= mix(0.13 + 0.38 * rim, 1.0, smoothstep(35.0, 240.0, away));
  float keep = 1.0 - smoothstep(reach * 0.72, reach, away);
  material.diffuse = mix(tint.rgb, vec3(1.0), solid * 0.14 + 0.12 * rim);
  material.alpha = mix(wall, 0.80, solid) * tint.a * strength * keep;
  return material;
}`;

// Whether this Cesium can draw them. Where it cannot, the layer keeps the
// cylinder it always drew.
export function columnsReady(C) {
  return typeof C?.Material === 'function' && Boolean(C.MaterialAppearance?.MaterialSupport?.TEXTURED)
    && Boolean(C.Transforms?.eastNorthUpToFixedFrame) && typeof C.Matrix4?.multiplyByPoint === 'function'
    && typeof C.Matrix4?.multiplyByPointAsVector === 'function' && typeof C.Primitive === 'function';
}

export class FatoColumns {
  constructor(C, scene, {colors, radius = 10, rimRadius = radius, strength = 1} = {}) {
    Object.assign(this, {C, scene, colors, radius, rimRadius, strength});
    this.primitive = null; this.visible = true; this.reach = 260000; this.quiet = 1; this.count = 0;
  }
  uniforms() {
    const C = this.C, of = css => C.Color.fromCssColorString(css);
    return {takeoff: of(this.colors.takeoff), landing: of(this.colors.landing), both: of(this.colors.both),
      departure: of(this.departure ?? this.colors.takeoff), arrival: of(this.arrival ?? this.colors.landing),
      strength: this.strength * this.quiet, reach: this.reach};
  }
  // The map shows exactly these: [{id, longitude, latitude, base, height, role}],
  // `base` the deck and `height` the hover point, both absolute. `range` is the
  // distance display attribute every instance of the network carries.
  show(columns, {range = {}, departure, arrival} = {}) {
    this.departure = departure; this.arrival = arrival;
    const C = this.C, previous = this.primitive;
    this.primitive = null; this.count = 0;
    const instances = [];
    for (const column of columns ?? []) {
      const mesh = columnMesh(this.radius, column.height - column.base, column.role,
        COLUMN_SLICES, this.rimRadius, column.lower);
      const frame = C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(column.longitude, column.latitude, column.base));
      const count = mesh.positions.length / 3;
      const positions = new Float64Array(count * 3), normals = new Float32Array(count * 3);
      const point = new C.Cartesian3(), moved = new C.Cartesian3();
      for (let index = 0; index < count; index++) {
        point.x = mesh.positions[3 * index]; point.y = mesh.positions[3 * index + 1]; point.z = mesh.positions[3 * index + 2];
        C.Matrix4.multiplyByPoint(frame, point, moved);
        positions[3 * index] = moved.x; positions[3 * index + 1] = moved.y; positions[3 * index + 2] = moved.z;
        point.x = mesh.normals[3 * index]; point.y = mesh.normals[3 * index + 1]; point.z = mesh.normals[3 * index + 2];
        C.Matrix4.multiplyByPointAsVector(frame, point, moved);
        normals[3 * index] = moved.x; normals[3 * index + 1] = moved.y; normals[3 * index + 2] = moved.z;
      }
      const attribute = (values, size, datatype) => new C.GeometryAttribute({componentDatatype: datatype, componentsPerAttribute: size, values});
      instances.push(new C.GeometryInstance({
        // The name a pick comes back with: the layer reads `hub:<node>` as that node.
        id: `hub:${column.id}`,
        geometry: new C.Geometry({
          attributes: {position: attribute(positions, 3, C.ComponentDatatype.DOUBLE),
            normal: attribute(normals, 3, C.ComponentDatatype.FLOAT),
            st: attribute(new Float32Array(mesh.st), 2, C.ComponentDatatype.FLOAT)},
          indices: new Uint16Array(mesh.indices), primitiveType: C.PrimitiveType.TRIANGLES,
          boundingSphere: C.BoundingSphere.fromVertices(positions)}),
        attributes: {...range}}));
    }
    if (instances.length) {
      // Cesium clones a cached fabric for the next material of the same type,
      // so the colours are written after it is made rather than trusted to it.
      const material = new C.Material({translucent: true, fabric: {type: COLUMN_MATERIAL, uniforms: this.uniforms(), source: SOURCE}});
      Object.assign(material.uniforms, this.uniforms());
      this.primitive = this.scene.primitives.add(new C.Primitive({geometryInstances: instances, asynchronous: false, allowPicking: true,
        appearance: new C.MaterialAppearance({material, translucent: true, closed: false, flat: true, faceForward: true,
          materialSupport: C.MaterialAppearance.MaterialSupport.TEXTURED}),
        show: this.visible}));
      this.primitive.aerodtRoute = true;
      this.count = instances.length;
    }
    if (previous) this.scene.primitives.remove(previous);
    return this.count;
  }
  write() {
    const uniforms = this.primitive?.appearance?.material?.uniforms;
    if (!uniforms) return false;
    const strength = this.strength * this.quiet;
    if (uniforms.strength === strength && uniforms.reach === this.reach) return false;
    uniforms.strength = strength; uniforms.reach = this.reach;
    return true;
  }
  // 0 to 1: the fade the rest of the network arrives with.
  setStrength(strength) {
    const next = Math.max(0, Math.min(1, Number(strength)));
    if (!Number.isFinite(next) || next === this.strength) return false;
    this.strength = next;
    return this.write();
  }
  // How much of itself the network keeps while another tool owns the map.
  setQuiet(share) {
    const next = Number.isFinite(share) ? share : 1;
    if (next === this.quiet) return false;
    this.quiet = next;
    return this.write();
  }
  setReach(reach) {
    if (!Number.isFinite(reach) || reach <= 0 || Math.abs(reach - this.reach) <= this.reach * 0.01) return false;
    this.reach = reach;
    return this.write();
  }
  setVisible(visible) {this.visible = Boolean(visible); if (this.primitive) this.primitive.show = this.visible;}
  clear() {if (this.primitive) this.scene.primitives.remove(this.primitive); this.primitive = null; this.count = 0;}
  destroy() {this.clear();}
}
