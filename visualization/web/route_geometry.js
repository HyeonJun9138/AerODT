// The shape of a route on the map, in numbers only: a corridor between two
// waypoints as a translucent ribbon, the round hub where corridors meet, and
// the arcs of that hub that are not covered by a corridor. Everything is
// worked out in local metres around the first node and answered as
// longitude/latitude/height triples, so the map converts with one call and
// the shapes can be tested without it.
//
// A junction is where the look is decided. Every corridor is cut back to the
// hub circle at each end instead of ending on a straight edge, and the hub is
// a flat disc at the node's height. A corridor edge then meets the circle at
// a tangent, so however many corridors meet, and at whatever angles, the
// junction reads as one rounded shape with no notch and no gap. Where two
// corridors leaving the same node overlap beyond the hub, the overlap is
// split along the bisector of their directions and each keeps its own side,
// so a translucent surface is never drawn twice over the same ground. The
// height between two nodes follows an ease curve that is level at both ends,
// so a corridor leaves a hub flat and arrives flat rather than meeting the
// disc at an angle.

const METRES_PER_DEGREE = 111320;
export const ACROSS_SAMPLES = 10;
export const HUB_SEGMENTS = 48;
const MIN_ALONG_SAMPLES = 6, MAX_ALONG_SAMPLES = 96, ALONG_STEP_M = 120;

export function degreesPerMetre(latitude) {
  const cosLat = Math.cos(latitude * Math.PI / 180) || 1e-9;
  return {east: 1 / (METRES_PER_DEGREE * cosLat), north: 1 / METRES_PER_DEGREE};
}

// Local east/north metres of `to` seen from `from`.
export function localVector(from, to) {
  const scale = degreesPerMetre(from.latitude);
  return {east: (to.longitude - from.longitude) / scale.east, north: (to.latitude - from.latitude) / scale.north};
}

export function distanceMetres(from, to) {const v = localVector(from, to); return Math.hypot(v.east, v.north);}

// Direction of travel from `from` towards `to`, radians counter-clockwise from east.
export function bearing(from, to) {const v = localVector(from, to); return Math.atan2(v.north, v.east);}

// The ease that carries the height between two levels: zero slope at both ends.
export function heightProfile(u) {const t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t);}

function toDegrees(origin, east, north, height) {
  const scale = degreesPerMetre(origin.latitude);
  return [origin.longitude + east * scale.east, origin.latitude + north * scale.north, height];
}

// How far into a corridor a lateral offset `s` is hidden by a hub of radius R:
// the corridor starts where its cross-line leaves the circle.
export function carveDepth(radius, s) {
  const inside = radius * radius - s * s;
  return inside > 0 ? Math.sqrt(inside) : 0;
}

// How far from a node a corridor row at lateral offset `s` (positive to the
// left of the leaving direction) is given up to the neighbouring corridor on
// that side. `neighbour` is {angle, halfWidth}: the angle between the two
// leaving directions (0..π) and the neighbour's half-width. The part of the
// row that lies inside the neighbour and on the neighbour's side of the
// bisector belongs to the neighbour; the row starts after it.
export function yieldDepth(s, neighbour) {
  if (!neighbour || !(s > 0) || !(neighbour.angle > 1e-6) || !(neighbour.angle < Math.PI - 1e-6)) return 0;
  const {angle, halfWidth} = neighbour;
  const bisector = s / Math.tan(angle / 2);                       // where the row crosses the bisector
  const exit = (s * Math.cos(angle) + halfWidth) / Math.sin(angle); // where the row leaves the neighbour
  return Math.max(0, Math.min(bisector, exit));
}

// For each corridor leaving a node, its nearest neighbour on either side:
// `mouths` are {angle (radians, any origin), halfWidth}; the answer is, per
// mouth, {left, right} as {angle (the turn between the two, 0..π), halfWidth}
// or null when nothing lies within a half turn on that side.
export function neighbourClips(mouths) {
  const TAU = 2 * Math.PI;
  return mouths.map(mouth => {
    let left = null, right = null;
    for (const other of mouths) {
      if (other === mouth) continue;
      const ccw = ((other.angle - mouth.angle) % TAU + TAU) % TAU;   // turn to the left
      if (ccw > 1e-9 && ccw < Math.PI && (!left || ccw < left.angle)) left = {angle: ccw, halfWidth: other.halfWidth};
      const cw = TAU - ccw;                                          // turn to the right
      if (cw > 1e-9 && cw < Math.PI && (!right || cw < right.angle)) right = {angle: cw, halfWidth: other.halfWidth};
    }
    return {left, right};
  });
}

// One corridor as both drawings of it below need it: how long it is and how much it climbs, where along it the ribbon
// begins and ends `s` metres beside the axis, the columns each end's cuts ask for, and the place of any point of it.
function corridorFrame(from, to, width, {fromHub, toHub, fromClip, toClip, hubSegments}) {
  const half = width / 2;
  const vector = localVector(from, to);
  const length = Math.hypot(vector.east, vector.north);
  if (!(length > 1e-6)) return null;
  const ux = vector.east / length, uy = vector.north / length;   // along
  const lx = -uy, ly = ux;                                       // lateral (left)
  // Hubs smaller than the corridor are not carved: the cut would lie inside the
  // corridor's own end and leave a step. A hub is normally at least half the
  // widest corridor at the node, so this only guards a degenerate input.
  const cutFrom = fromHub >= half ? fromHub : 0, cutTo = toHub >= half ? toHub : 0;
  const alongSamples = Math.max(MIN_ALONG_SAMPLES, Math.min(MAX_ALONG_SAMPLES, Math.ceil(length / ALONG_STEP_M)));
  const heading = Math.atan2(uy, ux);
  const near = {radius: cutFrom, heading, clip: fromClip, mirror: false}, far = {radius: cutTo, heading: heading + Math.PI, clip: toClip, mirror: true};
  const rise = to.height - from.height;
  // The level part of a corridor: between where the two hubs end.
  const levelStart = cutFrom, levelEnd = Math.max(levelStart + 1e-6, length - cutTo);
  // Leaving `from`, +s is its left; leaving `to` the other way, +s is its right.
  const start = s => Math.max(carveDepth(cutFrom, s), yieldDepth(s, fromClip?.left), yieldDepth(-s, fromClip?.right));
  const end = s => Math.max(length - Math.max(carveDepth(cutTo, s), yieldDepth(-s, toClip?.left), yieldDepth(s, toClip?.right)), start(s));
  return {length, rise, alongSamples, start, end,
    columns: (across, ends = 'both') => columnOffsets(width, across, ends === 'both' ? [near, far] : [ends === 'near' ? near : far], hubSegments),
    place: (along, s) => toDegrees(from, ux * along + lx * s, uy * along + ly * s,
      from.height + rise * heightProfile((along - levelStart) / (levelEnd - levelStart)))};
}

// The ribbon of one corridor. `from`/`to` are {longitude, latitude, height}
// with the hub radius each end is cut back to (`hubRadius`), `width` in metres.
// `fromClip`/`toClip` are the neighbours at each end ({left, right}, seen from
// that node looking along the corridor). Answers a grid of positions ([lon,
// lat, height] each), triangle indices, the two long edges as position lists,
// and the sample counts.
export function corridorMesh(from, to, width, {acrossSamples = ACROSS_SAMPLES, fromHub = 0, toHub = 0, fromClip = null, toClip = null, hubSegments = HUB_SEGMENTS} = {}) {
  const frame = corridorFrame(from, to, width, {fromHub, toHub, fromClip, toClip, hubSegments});
  if (!frame) return null;
  const {length, alongSamples, place} = frame, columns = frame.columns(acrossSamples), across = columns.length - 1;
  const starts = columns.map(frame.start), ends = columns.map(frame.end);
  const positions = [], edges = [[], []];
  for (let i = 0; i <= alongSamples; i++) {
    for (let j = 0; j <= across; j++) {
      const position = place(starts[j] + (ends[j] - starts[j]) * i / alongSamples, columns[j]);
      positions.push(position);
      if (j === 0) edges[0].push(position);
      if (j === across) edges[1].push(position);
    }
  }
  const stride = across + 1;
  const indices = [];
  for (let i = 0; i < alongSamples; i++) {
    for (let j = 0; j < across; j++) {
      const a = i * stride + j, b = a + 1, c = a + stride, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return {positions, indices, edges, alongSamples, acrossSamples: across, columns, length};
}

// The same surface with as few corners as it takes to draw it. The grid above is a corner every 120 m along and at
// some thirty places across, 600,000 triangles for a city's network, of which nearly all lie flat beside their
// neighbours: only the two ends are curved in plan (the hub's disc and the neighbours cut into them), and only a
// corridor that climbs is curved in height. So all the columns are kept from each end to where the last of them has
// begun, and between those two lines the ribbon has its edges and its middle, in rows as far apart as its climb and
// the curve of the Earth allow. Neighbouring rows share their corners, so there is no seam for the ground to show
// through. Answers {positions, indices, edge (-1 to 1 across), along (0 to 1, down the middle), middle, length}.
//
// How far the drawn surface may leave the climb (the profile bends at most 6 x rise / length^2), and how far apart
// rows may be on the level: a 1,500 m chord lies 4 cm under the curve of the Earth.
const CLIMB_ERROR_M = 0.25, LEVEL_STEP_M = 1500;
export function rowsFor(length, rise, most = MAX_ALONG_SAMPLES) {
  return Math.max(1, Math.min(most, Math.ceil(Math.max(length / LEVEL_STEP_M, Math.sqrt(0.75 * Math.abs(rise) / CLIMB_ERROR_M)))));
}
// Two neighbouring rows of a ribbon joined up. Each is its corners' numbers and how far across each lies; the
// shorter side of the two next steps is taken each time.
function joinRows(indices, a, across, b, acrossB) {
  let i = 0, j = 0;
  while (i < a.length - 1 || j < b.length - 1) {
    const stepA = i < a.length - 1 ? across[i + 1] : Infinity, stepB = j < b.length - 1 ? acrossB[j + 1] : Infinity;
    if (stepA < stepB) {indices.push(a[i], b[j], a[i + 1]); i++;}
    else {indices.push(a[i], b[j], b[j + 1]); j++;}
  }
}
export function corridorSurface(from, to, width, {fromHub = 0, toHub = 0, fromClip = null, toClip = null, hubSegments = HUB_SEGMENTS} = {}) {
  const frame = corridorFrame(from, to, width, {fromHub, toHub, fromClip, toClip, hubSegments});
  if (!frame) return null;
  const {length, rise, alongSamples, start, end, place} = frame, half = width / 2;
  const near = frame.columns(2, 'near'), far = frame.columns(2, 'far'), sides = [-half, 0, half];
  const opened = Math.max(...near.map(start)), closes = Math.min(...far.map(end)), span = closes - opened;
  const first = start(0), run = Math.max(end(0) - first, 1e-6);
  const positions = [], indices = [], edge = [], along = [];
  let previous = null, before = null;
  // One row of corners, one on each of `columns`, joined to the row before it. `at` answers how far along the corner
  // beside the axis by `s` lies, `share` how far along the whole row counts for the marks down the middle.
  const row = (columns, at, share) => {
    const numbers = columns.map(s => {
      const metres = at(s);
      positions.push(place(metres, s)); edge.push(s / half);
      along.push(share ?? Math.max(0, Math.min(1, (metres - first) / run)));
      return positions.length - 1;
    });
    if (previous) joinRows(indices, previous, before, numbers, columns);
    previous = numbers; before = columns;
  };
  if (!(span > half)) {
    // Too short to have a middle: every column all the way, as in the grid.
    const every = frame.columns(2), rows = Math.max(2, rowsFor(length, rise, alongSamples));
    for (let i = 0; i <= rows; i++) row(every, s => start(s) + (end(s) - start(s)) * i / rows, i / rows);
  } else {
    const step = length / rowsFor(length, rise, alongSamples);
    const mouth = Math.max(1, Math.ceil((opened - Math.min(...near.map(start))) / step)), between = Math.max(1, Math.ceil(span / step));
    const tail = Math.max(1, Math.ceil((Math.max(...far.map(end)) - closes) / step));
    for (let i = 0; i < mouth; i++) row(near, s => start(s) + (opened - start(s)) * i / mouth, i ? undefined : 0);
    row(near, () => opened);
    for (let i = 1; i < between; i++) row(sides, () => opened + span * i / between);
    row(far, () => closes);
    for (let i = 1; i <= tail; i++) row(far, s => closes + (end(s) - closes) * i / tail, i < tail ? undefined : 1);
  }
  return {positions, indices, edge, along, length, middle: place(first + run / 2, 0)};
}

// The lateral offsets a corridor is sampled at: evenly spaced columns plus,
// for each end, the offsets where its boundary changes shape, so the mesh
// edge is exact there instead of cutting a corner. Those are the hub's own
// polygon vertices inside the mouth (the mouth then coincides with the disc
// edge by edge), the point where the disc meets a neighbour's bisector
// (R·sin(θ/2)) and the neighbour's half-width, where the bisector hands over
// to the neighbour's edge. `ends` are {radius, heading, clip, mirror}: mirror
// flips left and right for the far end, which is walked the other way.
export function columnOffsets(width, acrossSamples, ends, hubSegments = HUB_SEGMENTS) {
  const half = width / 2;
  const offsets = new Set();
  for (let j = 0; j <= acrossSamples; j++) offsets.add(-half + width * j / acrossSamples);
  const add = s => {if (s > -half + 1e-6 && s < half - 1e-6) offsets.add(s);};
  for (const {radius, heading, clip, mirror} of ends) {
    if (radius > 0) {
      for (let k = 0; k < hubSegments; k++) {
        const angle = 2 * Math.PI * k / hubSegments - heading;
        if (Math.cos(angle) > 0) add(radius * Math.sin(angle) * (mirror ? -1 : 1));
      }
    }
    for (const [side, sign] of [['left', 1], ['right', -1]]) {
      const neighbour = clip?.[side];
      if (!neighbour) continue;
      const orientation = sign * (mirror ? -1 : 1);
      if (radius > 0) add(orientation * radius * Math.sin(neighbour.angle / 2));
      add(orientation * neighbour.halfWidth);
    }
  }
  const sorted = [...offsets].sort((a, b) => a - b);
  const merged = [];
  for (const s of sorted) if (!merged.length || s - merged[merged.length - 1] > 1e-6) merged.push(s);
  return merged;
}

// The centre line of a link as positions along the same ease profile, for a
// link drawn as a line rather than a corridor.
export function profilePositions(from, to, samples = null) {
  const length = distanceMetres(from, to);
  const count = samples ?? Math.max(MIN_ALONG_SAMPLES, Math.min(MAX_ALONG_SAMPLES, Math.ceil(length / ALONG_STEP_M)));
  const positions = [];
  for (let i = 0; i <= count; i++) {
    const u = i / count;
    positions.push([from.longitude + (to.longitude - from.longitude) * u, from.latitude + (to.latitude - from.latitude) * u,
      from.height + (to.height - from.height) * heightProfile(u)]);
  }
  return positions;
}

// A drawing aid for the sloping part of a terminal link. Widths are chosen
// for the map, never used for clearance, route planning or obstacle tests.
// Build from the pad outwards even on arrival. The first row seats on an
// arc of the column's crown, so multiple bearings can share the same rim: it
// has a corner every tenth of the way across, and the rows after it, which are
// all but straight, one every quarter.
export function terminalFan(pad, other, rimRadius) {
  const {east, north} = localVector(pad, other);
  const length = Math.hypot(east, north);
  if (!(rimRadius > 0 && length > 2 * rimRadius)) return null;
  const ux = east / length, uy = north / length;
  const throat = rimRadius * .78, mouth = Math.min(76, throat + length * .037);
  const rows = 2 * Math.ceil(Math.max(8, rowsFor(length, other.height - pad.height)) / 2);   // even: a row half way along
  const sides = across => Array.from({length: across + 1}, (_, j) => 2 * j / across - 1), arc = sides(10), after = sides(4);
  const positions = [], edge = [], along = [], indices = [], path = [[pad.longitude, pad.latitude, pad.height]];
  let previous = null;
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const half = throat + (mouth - throat) * t;
    const numbers = (i ? after : arc).map(side => {
      const lateral = side * half;
      const start = carveDepth(rimRadius, side * throat);
      const metres = start + (length - start) * t;
      const height = i === 0 ? pad.height : pad.height + (other.height - pad.height) * heightProfile(metres / length);
      const point = i === rows && side === 0 ? [other.longitude, other.latitude, other.height] :
        toDegrees(pad, ux * metres - uy * lateral, uy * metres + ux * lateral, height);
      if (side === 0) path.push(point);
      positions.push(point); edge.push(side); along.push(t);
      return positions.length - 1;
    });
    if (previous) joinRows(indices, previous, i > 1 ? after : arc, numbers, after);
    previous = numbers;
  }
  return {positions, indices, edge, along, path, length, middle: positions[(positions.length + arc.length - after.length) >> 1]};
}

// The flat disc at a node: a fan around the centre at the node's height.
export function hubMesh(centre, radius, segments = HUB_SEGMENTS) {
  const positions = [[centre.longitude, centre.latitude, centre.height]];
  for (let k = 0; k < segments; k++) {
    const angle = 2 * Math.PI * k / segments;
    positions.push(toDegrees(centre, radius * Math.cos(angle), radius * Math.sin(angle), centre.height));
  }
  const indices = [];
  for (let k = 1; k <= segments; k++) indices.push(0, k, k === segments ? 1 : k + 1);
  return {positions, indices};
}

// The hub radius at a node: half the widest corridor that meets it, or the
// given floor for a node with no corridor yet.
export function hubRadius(widths, floor = 0) {
  return Math.max(floor, ...widths.map(width => width / 2));
}

const TAU = 2 * Math.PI;
const wrap = angle => ((angle % TAU) + TAU) % TAU;

// The parts of a hub's rim not covered by a corridor mouth: `mouths` are
// {angle, halfWidth} for each corridor leaving the node. Each mouth hides the
// arc within asin(halfWidth / radius) of its direction. Answers arcs as
// [start, end] in radians going counter-clockwise, or one full turn when
// nothing meets the node.
export function hubArcs(radius, mouths) {
  const spans = mouths.filter(m => m.halfWidth > 0 && radius > 0).map(m => {
    const spread = Math.asin(Math.min(1, m.halfWidth / radius));
    return [wrap(m.angle - spread), 2 * spread];
  }).sort((a, b) => a[0] - b[0]);
  if (!spans.length) return [[0, TAU]];
  // Merge on the circle: sort by start, join overlaps, then the complement.
  const merged = [];
  for (const [start, span] of spans) {
    const end = start + span;
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + 1e-9) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  // A span past a full turn wraps onto the first one.
  if (merged.length > 1 && merged[merged.length - 1][1] >= TAU + merged[0][0]) {
    const last = merged.pop();
    merged[0][0] = last[0] - TAU;
    merged[0][1] = Math.max(merged[0][1], last[1] - TAU);
  }
  if (merged.length === 1 && merged[0][1] - merged[0][0] >= TAU - 1e-9) return [];
  const arcs = [];
  for (let k = 0; k < merged.length; k++) {
    const end = merged[k][1];
    const next = k + 1 < merged.length ? merged[k + 1][0] : merged[0][0] + TAU;
    if (next - end > 1e-6) arcs.push([wrap(end), wrap(end) + (next - end)]);   // start normalised to one turn
  }
  return arcs;
}

// Positions along the rim arcs of a hub, for drawing its free edge.
export function hubArcPositions(centre, radius, arcs, step = TAU / HUB_SEGMENTS) {
  return arcs.map(([start, end]) => {
    const count = Math.max(2, Math.ceil((end - start) / step) + 1);
    const points = [];
    for (let k = 0; k < count; k++) {
      const angle = start + (end - start) * k / (count - 1);
      points.push(toDegrees(centre, radius * Math.cos(angle), radius * Math.sin(angle), centre.height));
    }
    return points;
  });
}
