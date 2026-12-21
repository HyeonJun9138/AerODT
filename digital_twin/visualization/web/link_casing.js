// The darker line a link is drawn over, so it keeps an edge whatever is under
// it: a bare stroke of orange is lost on a sunlit roof and glares on dark water,
// and the same stroke with a fine dark edge reads the same over both.
//
// The casing is the link's own path drawn again, a pixel or so wider on each
// side. Two lines along one path are at one depth, and which of them wins a
// pixel is then decided by rounding: drawn as a second entity, the casing
// showed through the link in dashes. So every casing vertex is set back from
// the eye along its own line of sight, by a share of its distance too small to
// see as a shift and far larger than the rounding. It lands on the same pixel,
// always behind the link.
//
// All the casings of a network are one primitive. A casing is only shown while
// its link is at full strength: it is opaque, so beside a link that is fading
// in or out it would be a dark line with nothing on it.

// How far back a casing vertex is set, as a share of its distance from the eye.
export const CASING_SETBACK = 0.0008;

// The engine's polyline shader with every position it reads set back, after the
// functions it calls (`common`, which the engine's own appearance puts in front
// of it the same way). Null when the shader is not the one this was written
// against, and then there is no casing.
export function casingVertexShader(source, common, setback = CASING_SETBACK) {
  if (typeof source !== 'string' || typeof common !== 'string') return null;
  const reads = ['vec4 p = czm_computePosition();', 'vec4 prev = czm_computePrevPosition();', 'vec4 next = czm_computeNextPosition();'];
  if (!reads.every(read => source.split(read).length === 2)) return null;
  const scale = (1 + setback).toFixed(4);
  const moved = reads.reduce((text, read) => {
    const name = read.slice(5, read.indexOf(' ='));
    // Relative to the eye, so a scale is a step straight away from it.
    return text.replace(read, `${read}\n    ${name}.xyz *= ${scale};`);
  }, source);
  return `${common}\n${moved}`;
}

export function casingReady(C) {
  return typeof C?.PolylineGeometry === 'function' && Boolean(C.PolylineColorAppearance?.VERTEX_FORMAT)
    && typeof C.Primitive === 'function' && casingVertexShader(C._shadersPolylineColorAppearanceVS, C._shadersPolylineCommon) !== null;
}

export class LinkCasings {
  constructor(C, scene) {
    Object.assign(this, {C, scene});
    this.primitive = null; this.visible = true;
    // What each casing should look like, kept apart from what has been written:
    // an attribute can only be written once the primitive has been through a frame.
    this.wanted = new Map(); this.written = new Map();
  }
  // The map shows exactly these: [{id, positions (world), css, shown}].
  show(lines, {width, range = {}} = {}) {
    const C = this.C, previous = this.primitive;
    this.primitive = null; this.wanted = new Map(); this.written = new Map();
    const instances = [];
    for (const line of lines ?? []) {
      if (!(line.positions?.length >= 2)) continue;
      this.wanted.set(line.id, {css: line.css, shown: line.shown !== false, strong: line.strong !== false});
      instances.push(new C.GeometryInstance({id: `link:${line.id}`,
        geometry: new C.PolylineGeometry({positions: line.positions, width, vertexFormat: C.PolylineColorAppearance.VERTEX_FORMAT,
          arcType: C.ArcType?.NONE}),
        attributes: {color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(line.css)),
          // Hidden until its link says it is at full strength.
          show: new C.ShowGeometryInstanceAttribute(false), ...range}}));
    }
    if (instances.length) {
      this.primitive = this.scene.primitives.add(new C.Primitive({geometryInstances: instances, asynchronous: false, allowPicking: true,
        appearance: new C.PolylineColorAppearance({translucent: false,
          vertexShaderSource: casingVertexShader(C._shadersPolylineColorAppearanceVS, C._shadersPolylineCommon)}),
        show: this.visible}));
      this.primitive.aerodtRoute = true;
    }
    if (previous) this.scene.primitives.remove(previous);
    return instances.length;
  }
  // Write what is wanted and not yet written. Answers whether anything changed.
  flush() {
    const primitive = this.primitive;
    if (!primitive || primitive.ready === false || !primitive.getGeometryInstanceAttributes) return false;
    const C = this.C;
    let changed = false;
    for (const [id, want] of this.wanted) {
      const have = this.written.get(id), show = want.shown && want.strong;
      if (have && have.css === want.css && have.show === show) continue;
      const attributes = primitive.getGeometryInstanceAttributes(`link:${id}`);
      if (!attributes) continue;
      if (!have || have.css !== want.css) {
        attributes.color = C.ColorGeometryInstanceAttribute.toValue(C.Color.fromCssColorString(want.css), attributes.color);
      }
      if (!have || have.show !== show) attributes.show = C.ShowGeometryInstanceAttribute.toValue(show, attributes.show);
      this.written.set(id, {css: want.css, show});
      changed = true;
    }
    return changed;
  }
  set(id, changes) {
    const want = this.wanted.get(id);
    if (!want) return false;
    let changed = false;
    for (const [key, value] of Object.entries(changes)) if (want[key] !== value) {want[key] = value; changed = true;}
    return changed && this.flush();
  }
  // The colour of one casing, and whether its link is a kind that has one.
  style(id, css, shown = true) {return this.set(id, {css, shown});}
  // Whether its link is at full strength right now.
  setStrong(id, strong) {return this.set(id, {strong: Boolean(strong)});}
  setVisible(visible) {this.visible = Boolean(visible); if (this.primitive) this.primitive.show = this.visible;}
  clear() {
    if (this.primitive) this.scene.primitives.remove(this.primitive);
    this.primitive = null; this.wanted = new Map(); this.written = new Map();
  }
  destroy() {this.clear();}
}
