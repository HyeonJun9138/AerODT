// The ground a flight field keeps for itself in the world round it (world_layers.js): where nothing is planted or raised, and
// where no road of the map is painted across a strip. Nothing here is asked by the flight.

// No tree within this many metres of a pad's middle or of the edge of a strip: the room for a landing.
export const CLEAR = Object.freeze({pad: 13, strip: 14});
const M_PER_DEG = 111320;

const spot = (latitude, longitude, north, east) => ({latitude: latitude + north / M_PER_DEG,
  longitude: longitude + east / (M_PER_DEG * Math.cos(latitude * Math.PI / 180))});
// The ground a field keeps free, as rings of places like the outlines of the decks.
export function fieldClearings(field) {
  const rings = (field?.pads ?? []).map(({at, radius_m: radius = 2.6}) => Array.from({length: 12}, (_, k) => {
    const a = k * Math.PI / 6, r = Math.max(CLEAR.pad, radius + 8);
    return spot(at[0], at[1], Math.cos(a) * r, Math.sin(a) * r);
  }));
  const strip = field?.runway;
  if (strip?.start && strip?.end) {
    const [a, b] = [strip.start, strip.end], north = (b[0] - a[0]) * M_PER_DEG, east = (b[1] - a[1]) * M_PER_DEG * Math.cos(a[0] * Math.PI / 180);
    const long = Math.hypot(north, east) || 1, n = north / long, e = east / long, side = (strip.width_m ?? 30) / 2 + CLEAR.strip, end = 2 * CLEAR.strip;
    rings.push([[a, -end, side], [b, end, side], [b, end, -side], [a, -end, -side]].map(([at, along, off]) =>
      spot(at[0], at[1], n * along - e * off, e * along + n * off)));
  }
  return rings;
}

// The field's own paint, runway and pads in one upright rectangle on the ground: no road of the map is drawn across it
// (night_street_shader.js). Nothing for a place without a runway: a pad alone lies on the lawn or the square as it is.
export function ownField(C, field) {
  const strip = field?.runway;
  if (!strip?.start || !strip?.end) return null;
  const [a, b] = [strip.start, strip.end], lat = (a[0] + b[0]) / 2, lon = (a[1] + b[1]) / 2, east1 = M_PER_DEG * Math.cos(lat * Math.PI / 180);
  const from = at => [(at[1] - lon) * east1, (at[0] - lat) * M_PER_DEG], [e, n] = from(b), half = Math.hypot(e, n) || 1, u = [e / half, n / half];
  let [low, high, far] = [-(strip.width_m ?? 30) / 2 - .5, (strip.width_m ?? 30) / 2 + .5, half + 1];
  for (const {at, radius_m: radius = 2.6} of field.pads ?? []) {
    const [x, y] = from(at), side = x * u[1] - y * u[0], r = radius + 1.5;
    low = Math.min(low, side - r); high = Math.max(high, side + r); far = Math.max(far, Math.abs(x * u[0] + y * u[1]) + r);
  }
  const mid = (low + high) / 2, frame = C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(lon, lat, 0));
  const turn = (x, y, w) => { const v = C.Matrix4.multiplyByPointAsVector(frame, new C.Cartesian3(x, y, 0), new C.Cartesian3()); return new C.Cartesian4(v.x, v.y, v.z, w); };
  return {along: turn(u[0], u[1], far), side: turn(u[1], -u[0], (high - low) / 2),
    middle: C.Matrix4.multiplyByPoint(frame, new C.Cartesian3(u[1] * mid, -u[0] * mid, 0), new C.Cartesian3())};
}
