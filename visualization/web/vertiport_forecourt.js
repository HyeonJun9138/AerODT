// What lies round the foot of a vertiport, inside the ground the map keeps clear for it: the pavement, the kerb and the
// drop-off lane before the doors with its taxis and its shuttle, planting along the sides, the yard at the service
// door, and where the ground falls away what carries all of it: a low wall, or planted terraces one above the other, with
// a railing on top, a stair and a lift down to the street, or a ramp for the lane.
//
// The ground is seldom level round a deck, and where it is highest it is level with the doors. So the edge of the plot
// is asked for its ground place by place (`rim`): the pavement simply runs out onto the street where the two meet, the
// lane opens there, and only the low side has a wall. Without a `rim` all of it falls by `drop`.
//
// The layout knows its own outline and nothing of the streets round it, so nothing here reaches past the three metres
// the map clears (NET, TOWER and PLOT all stay inside them). Everything is set by two measures: `s`, metres along the
// foot of the wall from the middle of the doors, anticlockwise, and `o`, metres out from the wall. A forecourt that
// follows a round building is the same code as one before a straight wall.

import {STREET} from './vertiport_street_data.js';
import {NEAR, offer, place} from './vertiport_kit.js';

offer(STREET);

// How far past the deck's outline the paving ends, and how much of it there has to be for a lane.
export const PLOT_OUT_M = 2.75, LANE_FROM_M = 5.4;
const RISE = 0.18, ROAD = 0.05, KERB = 0.15, EDGE = 0.35, MARK = 0.03;
// A drop of the ground this deep is a wall somebody could fall off: it gets a railing, and the lane a ramp.
export const RAISED_FROM_M = 1.3;
const RAMP_SLOPE = 0.09, RAMP_STEEPEST = 0.14;
// Up to here the lane or the pavement just slopes out onto the street; from here on the edge has a rail, and from here
// on planted terraces instead of one wall.
const STREET_M = 0.8, RAIL_FROM_M = 0.7, TERRACE_FROM_M = 2.2;
// A stair goes down no further than this: two storeys and a half. Its steps, its landings and the lift beside it.
const STAIR_MOST_M = 13, RISER = 0.165, TREAD = 0.3, FLIGHT = 12, LANDING = 1.4, LIFT_M = 2.3;

export const FORECOURT_COLOURS = {
  plaza: '#a5a399', plazaBand: '#85857e', asphalt: '#514f50', marking: '#e9e9e2', tactile: '#d3ab45', lawn: '#6b7a50',
  plinthWall: '#a39c8d', plinthCap: '#c9c5b8', sedge: '#7b8a52', heath: '#5d7050', tread: '#b4b1a6', liftGlass: '#4f6f78', void: '#262d31', guard: '#bfe1ea', rail: '#aab3b6', post: '#6d777b',
  carGlass: '#33474f', tyre: '#24282a', tail: '#a92d28', signBoard: '#2b3539', signBlue: '#24688a', reveal: '#424e53',
  cap: '#a1b0b4', mullion: '#c2cacc', slot: '#4f6f78', coreTrim: '#ad715a', mast: '#6f7a7f', skin: '#cf9f82', hair: '#2d2521', clothShoe: '#2b2d30',
  carPaint1: '#d9dcdd', carPaint2: '#4a545c', carPaint3: '#a9b0b4', carPaint4: '#d58a35', carPaint5: '#34566e',
  clothTop1: '#6f8794', clothTop2: '#b9b2a4', clothTop3: '#4b5a50', clothTop4: '#8c5148', clothTop5: '#d8d7d1', clothTop6: '#3a4353',
  clothLeg1: '#39424c', clothLeg2: '#5f5a50', clothLeg3: '#262b33',
};

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (low, value, high) => Math.min(high, Math.max(low, value));

// The foot of the wall as a road: a place for every (s, o), and the way out of the building there.
export class Frontage {
  constructor(ring, entrance, push) {
    this.ring = ring; this.push = push; this.rings = new Map([[0, ring]]);
    this.walked = [0];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      this.walked.push(this.walked[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    this.length = this.walked.at(-1);
    this.start = 0; this.start = this.locate(entrance.centre);
  }
  // Where along the wall a point lies.
  locate([x, y]) {
    let best = Infinity, at = 0;
    for (let i = 0; i < this.ring.length; i++) {
      const [ax, ay] = this.ring[i], [bx, by] = this.ring[(i + 1) % this.ring.length], l = this.walked[i + 1] - this.walked[i];
      if (!(l > 0)) continue;
      const t = clamp(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / (l * l), 1);
      const away = Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y);
      if (away < best) {best = away; at = this.walked[i] + t * l;}
    }
    let s = at - this.start;
    if (s > this.length / 2) s -= this.length; else if (s <= -this.length / 2) s += this.length;
    return s;
  }
  edge(s) {
    const at = ((s + this.start) % this.length + this.length) % this.length;
    let i = 0, end = this.ring.length - 1;
    while (i < end) {const middle = (i + end) >> 1; if (this.walked[middle + 1] <= at) i = middle + 1; else end = middle;}
    return [i, (at - this.walked[i]) / (this.walked[i + 1] - this.walked[i] || 1)];
  }
  at(s, o) {
    const key = Math.round(o * 1000);
    if (!this.rings.has(key)) this.rings.set(key, this.push(this.ring, key / 1000));
    const ring = this.rings.get(key), [i, t] = this.edge(s), a = ring[i], b = ring[(i + 1) % ring.length];
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
  }
  out(s) {
    const a = this.at(s, 0), b = this.at(s, 1), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  }
  // From s0 to s1 in steps that end on every corner of the wall and are never longer than `step`.
  stops(s0, s1, step = 9) {
    const all = [s0];
    for (let turn = -1; turn <= 1; turn++) {
      const from = turn * this.length - this.start;
      if (from + this.length <= s0 || from >= s1) continue;
      for (let i = 0; i < this.ring.length; i++) {
        const s = this.walked[i] + from;
        if (s > s0 + .02 && s < s1 - .02) all.push(s);
      }
    }
    all.sort((a, b) => a - b); all.push(s1);
    return all.flatMap((a, k) => {
      if (k === all.length - 1) return [a];
      const n = Math.max(1, Math.ceil((all[k + 1] - a) / step - 1e-6));
      return Array.from({length: n}, (_, i) => a + (all[k + 1] - a) * i / n);
    });
  }
  // How far the wall runs straight on either side of the doors; a round one is straight enough for `most`.
  straight(most) {
    const first = this.out(0), bend = s => {const [x, y] = this.out(s); return x * first[0] + y * first[1];};
    const round = this.ring.length > 40;
    let half = 0;
    while (half < most && (round || (bend(half + 1) > .999 && bend(-half - 1) > .999))) half++;
    return half;
  }
}

// The fall of the ground along the edge of the plot, from the heights measured there: [east, north, metres below the
// doors], in any order.
function fallsBy(path, rim, drop) {
  const places = (rim ?? []).filter(place => Number.isFinite(place[2])).map(([x, y, below]) => [path.locate([x, y]), Math.max(0, below)]).sort((a, b) => a[0] - b[0]);
  if (places.length < 4) return () => Math.max(0, drop);
  const half = path.length / 2, first = places[0], last = places.at(-1);
  const ring = [[last[0] - path.length, last[1]], ...places, [first[0] + path.length, first[1]]];
  return s => {
    const at = ((s + half) % path.length + path.length) % path.length - half;
    let i = 0, end = ring.length - 2;
    while (i < end) {const middle = (i + end) >> 1; if (ring[middle + 1][0] <= at) i = middle + 1; else end = middle;}
    const [a, b] = [ring[i], ring[i + 1]];
    return lerp(a[1], b[1], clamp(0, (at - a[0]) / (b[0] - a[0] || 1), 1));
  };
}
const inRing = ([x, y], ring) => {
  let yes = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) yes = !yes;
  }
  return yes;
};
// The stretches of the plot a neighbouring building stands on, and how far out the ground is still ours there.
function takenBy(path, taken, W) {
  const ranges = [], rings = (taken ?? []).filter(ring => ring?.length >= 3);
  if (!rings.length) return ranges;
  const half = path.length / 2;
  for (let s = -half + .5; s < half; s += 1) {
    let edge = W;
    for (let o = .4; o <= W + .4 && edge === W; o += .3) if (rings.some(ring => inRing(path.at(s, o), ring))) edge = Math.max(.8, Math.round((o - .7) * 10) / 10);
    if (edge === W) continue;
    const last = ranges.at(-1);
    if (last && s - last.to <= 3) {last.to = s + .5; last.edge = Math.min(last.edge, edge);} else ranges.push({from: s - 1.5, to: s + .5, edge});
  }
  for (const range of ranges) range.to += 1;
  return ranges;
}
// Where a stair goes down to the street, clear of the towers and the yard: along the edge of the plot in one run, or
// there and back where that is too long, to the place within reach where the ground is highest. Its lift stands at its foot.
function stairDown(run, fall, W) {
  let best = null;
  const longOf = steps => steps * TREAD + Math.max(0, Math.ceil(steps / FLIGHT) - 1) * LANDING;
  for (const turning of [false, true]) {
    const depth = turning ? 3.45 : 2.1;
    if (W - depth < 2.1) continue;
    for (const way of [-1, 1]) for (let top = -run[0] + 3; top <= run[1] - 3; top += 1) {
      let foot = top, down = 0, steps = 0, long = 0;
      for (let k = 0; k < 5; k++) {
        down = fall(foot + way * (turning ? -.9 : .9)) + RISE; steps = Math.ceil(down / RISER);
        long = longOf(turning ? Math.ceil(steps / 2) : steps); foot = turning ? top : top + way * long;
      }
      if (down > STAIR_MOST_M || steps < 8) continue;
      // Straight: landing, steps, foot, lift. There and back: lift and foot beside the landing, steps, the turn.
      const ends = turning ? [top - way * (1.8 + LIFT_M + .1), top + way * (long + LANDING)] : [top - way * 1.6, foot + way * (1.8 + LIFT_M + .1)];
      const from = Math.min(...ends), to = Math.max(...ends);
      if (from < -run[0] + 1 || to > run[1] - 1) continue;
      const score = down + .06 * Math.abs(top) + (from < 7 && to > -7 ? 1.2 : 0) + (turning ? .5 : 0);
      if (!best || score < best.score) best = {score, turning, depth, way, top, foot, down, steps, long, from, to};
    }
  }
  return best;
}

/** The forecourt of one building. `into` answers a colour group ({quad(a, b, c, d, normal)}), `drop` is how far the
 * ground falls below the doors within the plot, `rim` how far it does at places along the edge [east, north, metres],
 * `taken` the outlines of neighbouring buildings that stand on it, `width` how far the paving reaches from the wall, `towers` the places
 * the lift towers stand, `service` the way in at the back. */
export const forecourt = (...given) => {
  const steps = forecourtSteps(...given);
  for (;;) {const {done, value} = steps.next(); if (done) return value;}
};
// The same in steps, so that a map somebody is turning gets a frame between them.
export function* forecourtSteps(into, path, {width, drop = 0, rim = null, taken = null, landscape = true, service = null, towers = [], entranceWidth = 12, lean = false} = {}) {
  const near = name => into(name + NEAR);
  const half = path.length / 2, W = width;
  const home = s => ((s + half) % path.length + path.length) % path.length - half;
  // How far the ground at the edge of the plot lies below the doors, at one place along it.
  const fall = fallsBy(path, rim, drop);
  // Where a neighbour stands on the plot, and how much of it that leaves.
  const beside = takenBy(path, taken, W);
  // The stretches the edge is made in (below), and through them how far out the level ground reaches at one place.
  let sections = [], cuts = [];
  const edgeAt = s => {
    if (!sections.length) return W;
    const at = home(s);
    let i = 0, end = sections.length - 1;
    while (i < end) {const middle = (i + end) >> 1; if (sections[middle].to <= at) i = middle + 1; else end = middle;}
    return sections[i].edge;
  };
  const stopsOf = (s0, s1, step) => {
    const all = path.stops(s0, s1, step), more = [];
    for (const cut of cuts) for (let turn = -1; turn <= 1; turn++) {const c = cut + turn * path.length; if (c > s0 + .02 && c < s1 - .02) more.push(c);}
    return more.length ? [...all, ...more].sort((a, b) => a - b).filter((v, i, list) => !i || v - list[i - 1] > .015 || i === list.length - 1) : all;
  };
  const lamps = [];
  // How much lamplight reaches a place on the ground, for the vertex that stands there.
  const lit = ([x, y], base = 0) => 1 + Math.min(.85, lamps.reduce((sum, [lx, ly, power, reach]) => sum + power * Math.exp(-((x - lx) ** 2 + (y - ly) ** 2) / (reach * reach)), base));
  const point = (s, o, z) => {const [x, y] = path.at(s, o); return [x, y, z];};
  const shaded = (mesh, corners, normal, lengths) => {
    const base = corners.map((c, i) => mesh.vertex(c, normal.map(v => v * lengths[i])))[0];
    mesh.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  // Ground between two distances from the wall. `shade` darkens its inner and outer edge. It ends where the level ground
  // does, unless it is itself part of what lies below (`below`).
  const strip = (mesh, s0, s1, o0, o1, z, {step = 9, shade = [1, 1], glow = true, below = false} = {}) => {
    const stops = stopsOf(s0, s1, step), up = s => (typeof z === 'function' ? z(s) : z);
    for (let k = 0; k + 1 < stops.length; k++) {
      const [a, b] = [stops[k], stops[k + 1]], o = below ? o1 : Math.min(o1, edgeAt((a + b) / 2));
      if (o - o0 < .02) continue;
      const c = [point(a, o0, up(a)), point(a, o, up(a)), point(b, o, up(b)), point(b, o0, up(b))];
      shaded(mesh, c, [0, 0, 1], c.map((p, i) => {const dark = shade[i === 1 || i === 2 ? 1 : 0]; return dark < 1 ? dark : glow ? lit(p) : 1;}));
    }
  };
  // An upright face at one distance from the wall, looking out of the building or (`back`) at it.
  const wall = (mesh, s0, s1, o, low, high, {back = false, step = 9, lights = [1, 1], below = false} = {}) => {
    const stops = stopsOf(s0, s1, step), at = (z, s) => (typeof z === 'function' ? z(s) : z);
    for (let k = 0; k + 1 < stops.length; k++) {
      if (!below && o > edgeAt((stops[k] + stops[k + 1]) / 2) + .01) continue;
      const [a, b] = back ? [stops[k + 1], stops[k]] : [stops[k], stops[k + 1]], [nx, ny] = path.out((a + b) / 2), way = back ? -1 : 1;
      shaded(mesh, [point(a, o, at(low, a)), point(b, o, at(low, b)), point(b, o, at(high, b)), point(a, o, at(high, a))], [nx * way, ny * way, 0],
        [lights[0], lights[0], lights[1], lights[1]]);
    }
  };
  const bar = (mesh, s0, s1, o0, o1, low, high, options) => {
    const top = s => (typeof high === 'function' ? high(s) : high);
    strip(mesh, s0, s1, o0, o1, top, options); wall(mesh, s0, s1, o1, low, high, options); wall(mesh, s0, s1, o0, low, high, {...options, back: true});
  };
  const post = (mesh, s, o, size, low, high) => {
    const [nx, ny] = path.out(s), [x, y] = path.at(s, o), h = size / 2, tx = -ny, ty = nx;
    const c = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([a, b]) => [x + tx * a * h + nx * b * h, y + ty * a * h + ny * b * h]);
    for (let k = 0; k < 4; k++) {
      const p = c[k], q = c[(k + 1) % 4], n = [[nx, ny], [tx, ty], [-nx, -ny], [-tx, -ty]][k];
      mesh.quad([...p, low], [...q, low], [...q, high], [...p, high], [...n, 0]);
    }
  };
  // A solid standing in the plot: its top and its four sides.
  const solid = (mesh, s0, s1, o0, o1, low, high) => {
    const [a, b, c, d] = [[s0, o1], [s1, o1], [s1, o0], [s0, o0]].map(([s, o]) => path.at(s, o)), n = path.out((s0 + s1) / 2), t = [-n[1], n[0]];
    mesh.quad([...a, low], [...b, low], [...b, high], [...a, high], [...n, 0]);
    mesh.quad([...b, low], [...c, low], [...c, high], [...b, high], [...t, 0]);
    mesh.quad([...c, low], [...d, low], [...d, high], [...c, high], [-n[0], -n[1], 0]);
    mesh.quad([...d, low], [...a, low], [...a, high], [...d, high], [-t[0], -t[1], 0]);
    mesh.quad([...a, high], [...b, high], [...c, high], [...d, high], [0, 0, 1]);
  };
  const FACES = {out: ([x, y]) => [x, y], in: ([x, y]) => [-x, -y], along: ([x, y]) => [-y, x], back: ([x, y]) => [y, -x]};
  const put = (name, s, o, {face = 'out', turn = 0, z = RISE, colours = null, ...shape} = {}) => {
    if (o > edgeAt(s) - .3) return;
    const way = FACES[face](path.out(s)), c = Math.cos(turn), d = Math.sin(turn);
    place(near, name, {at: point(s, o, z), out: [way[0] * c - way[1] * d, way[0] * d + way[1] * c], ...shape,
      rename: part => (part === 'glass' && colours ? 'carGlass' : colours?.[part] ?? part)});
  };

  // ---- where everything goes
  const blocked = towers.map(tower => path.locate(tower)), clearOf = (s, reach) => blocked.every(t => {
    const gap = Math.abs(s - t); return Math.min(gap, path.length - gap) > reach;
  });
  const back = service ? path.locate(service.centre) : null;
  const inYard = (s, more = 0) => {
    if (back === null) return false;
    const gap = Math.abs(s - back); return Math.min(gap, path.length - gap) < 13 + more;
  };
  const besides = (s, more = 0) => beside.some(({from, to}) => {const at = home(s); return at > from - more && at < to + more;});
  const free = way => {let l = 0; while (l < half - 6 && clearOf(way * l, 5.2) && !inYard(way * l, 2) && !besides(way * l, 1.5)) l += 1; return l;};
  const run = [free(-1), free(1)];                       // clear ground each way from the doors
  const side = W >= 9.5 ? 4.6 : 2.7, wide = W - EDGE - side - KERB;
  const bay = wide >= 5.2 ? 2.4 : 0, laneOut = side + KERB + (bay ? bay + 3.2 : Math.min(wide, 3.6));
  const laneIn = side + KERB;
  const front = path.straight(34);
  const most = Math.floor(Math.min(front - 3, run[0] - 2, run[1] - 2, 32));
  // How the lane before the doors gets out at one end: straight onto the street where the ground there is level with
  // it, down a ramp round the corner as far as the wall is clear, or not at all. The lane gives up some of its length
  // where that opens an end.
  const endOf = (way, H) => {
    if (fall(way * (H - 2)) <= STREET_M && fall(way * (H - 5)) <= STREET_M + .3) return {way, street: true};
    const room = run[way > 0 ? 1 : 0] - H - 1;
    for (let length = 4; length <= room; length += 1) {
      const slope = (fall(way * (H + length)) + .1) / length;
      if (slope <= RAMP_SLOPE || slope <= RAMP_STEEPEST && length + 1 > room) return {way, slope, length};
    }
    return null;
  };
  const endsFrom = H => [-1, 1].map(way => endOf(way, H)).filter(Boolean);
  let H = most, ends = endsFrom(most);
  for (let h = most - 1; ends.length < 2 && h >= 16; h--) {const more = endsFrom(h); if (more.length > ends.length) {ends = more; H = h;}}
  const lane = W >= LANE_FROM_M && wide >= 2.4 && H >= 16 && ends.length > 0;
  const ramps = lane ? ends.filter(end => end.slope) : [], streets = lane ? ends.filter(end => end.street) : [];
  const opens = way => streets.some(end => end.way === way);
  const isRamp = s => ramps.some(r => home(s) * r.way > H && home(s) * r.way < H + r.length);
  const apron = Math.min(H + 2, front + 2);

  // ---- the edge of the plot, stretch by stretch
  const stair = lane || fall(0) < RAISED_FROM_M ? null : stairDown(run, fall, W);
  const isLane = s => lane && Math.abs(home(s)) <= H;
  cuts = [...towers.length ? blocked.flatMap(t => [t - 3.9, t + 3.9]) : [], ...beside.flatMap(({from, to}) => [from, to]), ...(stair ? [stair.from, stair.to] : []),
    ...(back === null ? [] : [back - 13, back + 13]), ...ramps.flatMap(r => [r.way * H, r.way * (H + r.length)]), -apron, apron, ...(lane ? [-H, H] : []),
    ...streets.map(r => r.way * (H - 7))].map(home);
  {
    const stops = stopsOf(-half, half, 6);
    const list = [];
    let most = 0;
    for (let k = 0; k + 1 < stops.length; k++) {
      const from = stops[k], to = stops[k + 1], m = (from + to) / 2, f = Math.max(fall(from), fall(m), fall(to)), next = beside.find(range => m > range.from && m < range.to);
      const one = {from, to, m, fall: f, edge: W, tiers: [], kind: 'wall'};
      most = Math.max(most, f);
      if (next) Object.assign(one, {kind: 'beside', edge: next.edge});
      else if (stair && m > stair.from && m < stair.to) Object.assign(one, {kind: 'stair', edge: W - stair.depth});
      else if (isRamp(m)) one.kind = 'ramp';
      else if (streets.some(r => m * r.way > H - 7 && m * r.way < H)) one.kind = 'mouth';
      else if (!clearOf(m, 3.8)) one.kind = 'tower';
      else if (!isLane(m) && !inYard(m) && f >= TERRACE_FROM_M) {
        const depth = Math.min(W - (Math.abs(m) < apron ? 3.2 : 2.3), 3.6), n = Math.min(f < 3.6 ? 1 : f < 7 ? 2 : 3, Math.floor(depth / .95));
        if (n > 0) {
          one.kind = 'terrace'; one.edge = W - depth;
          const level = (fall(from) + fall(m) + fall(to)) / 3;
          for (let i = 1; i <= n; i++) one.tiers.push({from: one.edge + depth * (i - 1) / n, to: one.edge + depth * i / n, z: -Math.max(i * .9, Math.round(level * i / (n + 1) * 2) / 2)});
        }
      }
      list.push(one);
    }
    sections = list; sections.most = most;
  }
  const raised = sections.most > RAISED_FROM_M;
  // How high a stretch stands at one distance from the wall.
  const heightOf = (one, o) => (o < one.edge ? RISE : one.tiers.find(tier => o < tier.to)?.z ?? -one.fall);

  // ---- light
  for (const s of [-3.4, 0, 3.4]) lamps.push([...path.at(s, 2), .95, 4.2]);
  const lampsAt = [];
  for (let s = 12; s <= Math.min(front + 4, 44); s += 14) for (const way of [-1, 1]) if (clearOf(way * s, 5)) lampsAt.push(way * s);
  const lampOut = s => (lane ? side - .3 : Math.min(edgeAt(s) - .55, W - .9, 3.4));
  for (const s of lampsAt) lamps.push([...path.at(s, lampOut(s) + (lane ? .8 : -.8)), 1.1, 4.6]);
  if (back !== null) for (const way of [-1, 1]) lamps.push([...path.at(back + way * 5, 2.4), .8, 4.5]);

  // ---- the pavement before the doors, in a pattern of slabs
  const paved = lane ? side : W - EDGE;
  // Where people walk and stand there: this side of a stair, and of the terraces.
  const reach = lane ? side : Math.min(W - EDGE, ...sections.filter(one => one.to > -apron && one.from < apron).map(one => one.edge));
  const cells = Math.round(2 * apron / 3);
  for (let k = 0; k < cells; k++) {
    const a = -apron + 2 * apron * k / cells, b = a + 2 * apron / cells;
    for (let o = 0; o < paved - .01; o += paved / Math.ceil(paved / 2.4)) {
      const next = o + paved / Math.ceil(paved / 2.4), shade = o === 0 ? [.62, 1] : [1, 1];
      strip(into('plaza'), a, b - .36, o, next, RISE, {shade}); strip(into('plazaBand'), b - .36, b, o, next, RISE, {shade});
    }
  }
  // Tactile paving: a line along the kerb with a branch to the doors.
  const guide = into('tactile' + NEAR);
  strip(guide, -apron + 3, apron - 3, reach - .75, reach - .45, RISE + .012);
  strip(guide, -.3, .3, .5, reach - .75, RISE + .012);

  // ---- the rest of the way round
  const sides = [];
  let open = null;
  for (let s = apron; s < path.length - apron + .01; s += 1) {
    const at = s > half ? s - path.length : s, keep = !inYard(at) && clearOf(at, 4.4) && s < path.length - apron - .5;
    if (keep && open === null) open = s;
    if (!keep && open !== null) {if (s - 1 - open > 3) sides.push([open, s - 1]); open = null;}
  }
  strip(into('plaza'), apron, path.length - apron, 0, Math.min(2.2, W - EDGE), RISE, {shade: [.62, 1]});
  const inRamp = s => ramps.some(r => home(s) * r.way >= H - .5 && home(s) * r.way <= H + r.length + 1);
  const terraced = s => edgeAt(s) < W;
  const bed = [2.2, W - EDGE];
  if (bed[1] - bed[0] > .4) {
    for (const [a, b] of [[apron, path.length - apron]]) {
      const stops = stopsOf(a, b, 3);
      for (let k = 0; k + 1 < stops.length; k++) {
        const m = (stops[k] + stops[k + 1]) / 2;
        if (inRamp(m)) continue;
        const at = m > half ? m - path.length : m, planted = landscape && !inYard(at) && clearOf(at, 4.4);
        strip(into(inYard(at) ? 'asphalt' : planted ? 'lawn' : 'plaza'), stops[k], stops[k + 1], ...bed, planted ? RISE + .05 : RISE);
      }
    }
  }

  yield;

  // ---- the lane
  const mouth = 7;
  const level = s => {
    const way = Math.sign(s), along = Math.abs(s), r = ramps.find(end => end.way === way);
    if (along > H) return r ? ROAD - (r.slope * Math.min(along - H, r.length)) : ROAD;
    // Out onto the street: the last few metres go down to it.
    return opens(way) && along > H - mouth ? lerp(ROAD, Math.min(ROAD, .05 - fall(way * (H - 1))), (along - H + mouth) / mouth) : ROAD;
  };
  if (lane) {
    const reaches = way => {const r = ramps.find(end => end.way === way); return way * (r ? H + r.length : H);};
    const road = into('asphalt'), [from, to] = [-1, 1].map(way => way * (H - (opens(way) ? mouth : 0)));
    strip(road, reaches(-1), reaches(1), laneIn, laneOut, level, {step: 3});
    strip(into('curb'), -apron, apron, side, laneIn, RISE); wall(into('curb'), -apron, apron, laneIn, s => level(s) - .1, RISE, {step: 3});
    const mark = near('marking');
    // Where an end meets the street the lane opens out over the whole plot; between the ends it has a kerb and a strip
    // of paving, and a rail where the ground is lower.
    for (const {way} of streets) strip(road, Math.min(way * H, way * (H - mouth)), Math.max(way * H, way * (H - mouth)), laneOut, W, level, {step: 3});
    strip(into('plaza'), from, to, laneOut + KERB, W - .001, RISE); strip(into('curb'), from, to, laneOut, laneOut + KERB, RISE);
    wall(into('curb'), from, to, laneOut, ROAD - .1, RISE, {back: true});
    for (const way of [-1, 1]) {
      if (opens(way)) solid(into('curb'), Math.min(way * (H - mouth), way * (H - mouth) - way * .15), Math.max(way * (H - mouth), way * (H - mouth) - way * .15), laneOut, W, -.6, RISE);
      if (ramps.some(r => r.way === way)) continue;
      const a = Math.min(way * H, way * apron), b = Math.max(way * H, way * apron);
      if (b - a > .1) {strip(into('plaza'), a, b, laneIn, W, RISE); solid(into('curb'), way > 0 ? a : b - .15, way > 0 ? a + .15 : b, laneIn, opens(way) ? W - .01 : laneOut, -.6 - (opens(way) ? fall(way * H) : 0), RISE + .002);}
    }
    for (const r of ramps) {
      // Down the ramp: the pavement's edge above it, and a parapet that goes down with it.
      const [a, b] = r.way > 0 ? [H, H + r.length] : [-H - r.length, -H], foot = s => level(s) - .1;
      wall(into('plinthWall'), a, b, laneIn, foot, RISE + .02, {step: 3, lights: [.8, 1]});
      strip(into('plinthCap'), a, b, side - .1, laneIn, RISE + .02, {step: 3});
      bar(into('plinthWall'), a, b, laneOut, W, s => level(s) - .6, s => level(s) + .85, {step: 3});
      strip(into('plaza'), a, b, 2.2, side - .1, RISE);
      rail(a, b, side - .02);
    }
    // Markings: the stopping bay, the crossing before the doors, the way the lane runs.
    if (bay) for (let s = -H + mouth; s < H - mouth; s += 2.4) if (Math.abs(s) > 4) strip(mark, s, s + 1.2, laneIn + bay - .06, laneIn + bay + .06, ROAD + MARK);
    const bars = Math.floor((laneOut - laneIn - .3) / .9);
    for (let k = 0; k < bars; k++) strip(mark, -2.2, 2.2, laneIn + .35 + k * .9, laneIn + .80 + k * .9, ROAD + MARK);
    const drive = bay ? laneIn + bay + 1.6 : (laneIn + laneOut) / 2;
    for (const s of ends.length > 1 ? [H - mouth - 3, 8, -H + mouth + 3] : [8]) if (Math.abs(s) > 5 && Math.abs(s) < H) {
      strip(mark, s, s + 1.5, drive - .08, drive + .08, ROAD + MARK);
      const m = mark, z = ROAD + MARK, tip = point(s - 1.1, drive, z), l = point(s, drive - .34, z), r = point(s, drive + .34, z);
      m.quad(tip, r, point(s, drive, z), l, [0, 0, 1]);
    }
    // What stands at the kerb: a rank of taxis on one side of the doors, the shuttle at its shelter on the other.
    const stop = bay ? laneIn + bay / 2 : laneIn + 1.15, cars = [];
    const rank = [[-8.2, 'taxi', 'carPaint4'], [-13.9, 'taxi', 'carPaint1'], [-19.6, 'taxi', 'carPaint4'], [-25.3, 'car', 'carPaint2']];
    for (const [s, kind, paint] of rank) if (-s < H - 3.4) cars.push([s, kind, paint, stop]);
    if (H > 20) cars.push([13.2, 'shuttle', 'carPaint1', stop + .02]);
    if (bay && H > 24) cars.push([-2.5 + H - mouth, 'car', 'carPaint5', drive]);
    for (const [s, kind, paint, o] of cars) put(kind, s, o, {face: 'back', z: ROAD, colours: {carPaint: paint}});
    if (!lean) for (const s of [H > 20 ? 14.6 : 9]) if (side > 2.2) put('shelter', s, side - 1.35, {});
  }

  yield;

  // ---- the edge of the plot
  function rail(a, b, o) {
    const panes = Math.max(1, Math.round((b - a) / 1.9));
    wall(into('guard'), a, b, o, RISE + .10, RISE + 1.02);
    bar(near('rail'), a, b, o - .035, o + .035, RISE + 1.03, RISE + 1.10, {glow: false});
    for (let k = 0; k <= panes; k++) post(near('post'), a + (b - a) * k / panes, o, .05, RISE, RISE + 1.03);
  }
  // A handrail along a line that goes down: [s, height of the floor there].
  function handrail(line, o) {
    const mesh = near('rail');
    for (let k = 1; k < line.length; k++) {
      const [[a, low], [b, high]] = line[k - 1][0] < line[k][0] ? [line[k - 1], line[k]] : [line[k], line[k - 1]], up = s => lerp(low, high, (s - a) / (b - a || 1));
      if (b - a < .05) continue;
      for (const [z, thick] of [[1.0, .05], [.55, .03]]) bar(mesh, a, b, o - thick / 2, o + thick / 2, s => up(s) + z - thick, s => up(s) + z, {below: true, glow: false});
      const n = Math.max(1, Math.round((b - a) / 1.5));
      for (let i = 0; i <= n; i++) {const s = lerp(a, b, i / n); post(near('post'), s, o, .045, up(s) - .02, up(s) + .97);}
    }
  }
  // A shrub: a lump with a ragged outline, darker towards the ground.
  function shrub(mesh, s, o, z, wide, deepness, tall, seed, hang = 0) {
    const [nx, ny] = path.out(s), [x, y] = path.at(s, o), rows = [[-hang, .82, .45], [tall * .42, 1, .8], [tall * .84, .62, 1]], base = mesh.positions.length / 3, around = 8;
    for (const [up, r, light] of rows) for (let k = 0; k < around; k++) {
      const angle = (k + (up > 0 ? .5 : 0)) / around * Math.PI * 2, chance = Math.abs(Math.sin(seed * 7.1 + k * 2.7 + up * 5)), ragged = r * (.78 + .32 * chance), shine = light * (.80 + .30 * chance);
      const a = Math.cos(angle) * ragged * wide, b = Math.sin(angle) * ragged * deepness, long = Math.hypot(Math.cos(angle), Math.sin(angle), up > 0 ? .7 : 0);
      mesh.vertex([x - ny * a + nx * b, y + nx * a + ny * b, z + up * (.80 + .30 * Math.sin(seed + k * 1.9))],
        [(-ny * Math.cos(angle) + nx * Math.sin(angle)) / long * shine, (nx * Math.cos(angle) + ny * Math.sin(angle)) / long * shine, (up > 0 ? .7 : 0) / long * shine]);
    }
    const top = mesh.vertex([x, y, z + tall], [0, 0, 1]);
    for (let row = 0; row < 2; row++) for (let k = 0; k < around; k++) {
      const a = base + row * around + k, b = base + row * around + (k + 1) % around;
      mesh.indices.push(a, b + around, b, a, a + around, b + around);
    }
    for (let k = 0; k < around; k++) mesh.indices.push(base + 2 * around + (k + 1) % around, base + 2 * around + k, top);
  }
  const stone = into('plinthWall'), cap = into('plinthCap');
  // One retaining wall with its coping.
  const retain = (a, b, o, low, high) => {
    wall(stone, a, b, o, low, high - .1, {below: true, step: 6});
    bar(cap, a, b, o - .3, o + .06, high - .12, high + .04, {below: true, step: 6, glow: false});
  };
  const last = sections.length - 1;
  sections.forEach((one, k) => {
    const {from, to, m, kind, edge, tiers} = one, deep = -one.fall - 2.4;
    if (kind === 'ramp') {wall(stone, from, to, W, deep, s => level(s) - .5, {below: true, step: 3}); return;}
    if (kind === 'mouth') {wall(stone, from, to, W, deep, level, {below: true, step: 3}); return;}
    if (kind === 'terrace') {
      retain(from, to, edge, tiers[0].z - .3, RISE);
      tiers.forEach((tier, i) => {
        strip(into('lawn'), from, to, tier.from, tier.to - .28, tier.z, {below: true, step: 6, shade: [.6, 1]});
        retain(from, to, tier.to, i + 1 < tiers.length ? tiers[i + 1].z - .3 : deep, tier.z + .12);
        if (lean) return;
        const wide = tier.to - tier.from - .3, bushes = Math.max(1, Math.round((to - from) / 1.75));
        for (let b = 0; b < bushes; b++) {
          const seed = Math.round(m) * 1.7 + i * 5.3 + b * 2.9, s = lerp(from, to, (b + .5) / bushes) + .3 * Math.sin(seed), pick = Math.abs(Math.sin(seed * 1.3));
          shrub(near(pick < .5 ? 'foliage' : pick < .8 ? 'foliageTop' : pick < .92 ? 'sedge' : 'heath'), s, lerp(tier.from, tier.to, .42 + .1 * Math.sin(seed * 2.2)), tier.z - .02,
            .72 + .3 * pick, Math.min(wide * .52, .85), .55 + .5 * Math.abs(Math.sin(seed * .7)), seed);
          // What grows over the coping and hangs down the wall under it.
          if (b % 2 === (k + i) % 2) shrub(near(pick < .5 ? 'foliageTop' : 'foliage'), s + .8, tier.to - .15, tier.z + .16, .55 + .25 * pick, .22, .2, seed + 1, .5 + .7 * pick);
        }
        if (i === tiers.length - 1 && k % 3 === 1 && wide > .7) growOn(m, Math.min((tier.from + tier.to) / 2, W - 1.15), tier.z, k);
      });
    } else if (kind !== 'stair') {
      wall(stone, from, to, edge, deep, RISE - .1, {below: true, step: 6});
      bar(cap, from, to, edge - EDGE, edge + (edge < W ? 0 : .06), RISE - .16, RISE + .04, {below: true, step: 6, glow: false});
      if (one.fall > RAISED_FROM_M && kind === 'wall') post(stone, from, W - .06, .42, deep, RISE - .16);
    } else wall(stone, from, to, edge, deep, RISE, {below: true, step: 6});
    // Between stretches that stand at different heights: a wall across.
    const next = sections[k < last ? k + 1 : 0];
    if (kind !== 'terrace' && next.kind !== 'terrace' || next.kind === 'stair' || kind === 'stair') return;
    const marks = [...new Set([edge, next.edge, ...tiers.map(tier => tier.to), ...next.tiers.map(tier => tier.to), W])].sort((a, b) => a - b).filter(o => o >= Math.min(edge, next.edge));
    for (let i = 1; i < marks.length; i++) {
      const middle = (marks[i - 1] + marks[i]) / 2, here = heightOf(one, middle), there = heightOf(next, middle), high = Math.max(here, there);
      if (Math.abs(here - there) < .05) continue;
      solid(stone, to - .16, to + .16, marks[i - 1] - .02, Math.min(marks[i], W), Math.min(here, there) - .6, high + (high > -.1 ? .02 : .34));
    }
  });
  function growOn(s, o, z, k) {
    const [nx, ny] = path.out(s), c = Math.cos(k * 1.7), d = Math.sin(k * 1.7);
    place(near, 'plaza_tree', {at: point(s, o, z), out: [nx * c - ny * d, nx * d + ny * c], scale: [.72, .7 + .05 * (k % 4), .72]});
  }
  // The rail, wherever there is something to fall off and no tower stands there.
  {
    const rails = [];
    for (const one of sections) {
      const on = one.kind === 'stair' ? null : !['ramp', 'mouth', 'tower', 'beside'].includes(one.kind) && (one.tiers.length > 0 || one.fall > RAIL_FROM_M), run = rails.at(-1), o = one.edge - .16;
      if (!on) continue;
      if (run && run.to === one.from && Math.abs(run.o - o) < .01) run.to = one.to; else rails.push({from: one.from, to: one.to, o});
    }
    for (const {from, to, o} of rails) rail(from, to, o);
    // Across, where the pavement gets narrower.
    sections.forEach((one, k) => {
      const next = sections[k < last ? k + 1 : 0], wide = Math.max(one.edge, next.edge), slim = Math.min(one.edge, next.edge);
      if (wide - slim < .3 || one.kind === 'stair' || next.kind === 'stair' || ![one, next].some(q => q.tiers.length)) return;
      const at = one.to + (one.edge < next.edge ? .1 : -.1);
      solid(near('rail'), at - .03, at + .03, slim - .16, wide - .16, RISE + 1.03, RISE + 1.10);
      solid(into('plinthCap'), at - .1, at + .1, slim - .16, wide, RISE - .1, RISE + .28);
      for (const o of [slim - .16, (slim + wide) / 2 - .16, wide - .16]) post(near('post'), at, o, .05, RISE, RISE + 1.03);
    });
  }
  if (stair) {
    const {turning, way, top, foot, steps, long, depth} = stair, inner = W - depth, street = RISE - steps * RISER, deep = -fall(foot) - 3, tread = into('tread');
    const lanes = turning ? [[inner + .04, inner + 1.62], [inner + 1.78, W - .1]] : [[inner + .04, W - .1]];
    // A step in the light of the lamps set in the wall beside it.
    const step = (a, b, [o0, o1], z) => {
      const first = tread.normals.length;
      solid(tread, Math.min(a, b), Math.max(a, b), o0, o1, z - .46, z);
      for (let k = first; k < tread.normals.length; k++) tread.normals[k] *= 1.18;
    };
    const block = (mesh, a, b, [o0, o1], z, low = deep) => solid(mesh, Math.min(a, b), Math.max(a, b), o0, o1, low, z);
    // A landing: paving on the same stone as the wall behind.
    const landing = (a, b, band, z) => {block(stone, a, b, [band[0], band[1] - .02], z - .16); block(tread, a, b, band, z, z - .16);};
    // One run of steps with its landings; answers the line its handrails follow.
    const flight = (s, z, dir, count, band) => {
      const line = [[s, z]];
      for (let n = 0; n < count; n++) {
        z -= RISER; step(s, s + dir * TREAD, band, z); s += dir * TREAD;
        if ((n + 1) % FLIGHT === 0 && n + 1 < count) {line.push([s, z]); step(s, s + dir * LANDING, band, z); s += dir * LANDING; line.push([s, z]);}
      }
      line.push([s, z]);
      // What carries it.
      for (let k = 1; k < line.length; k++) {
        const [[a, low], [b, high]] = line[k - 1][0] < line[k][0] ? [line[k - 1], line[k]] : [line[k], line[k - 1]];
        for (let at = a + .9; band === lanes[0] && at < b; at += 1.8) solid(into('lamp'), at - .13, at + .13, band[0] - .06, band[0] - .01, lerp(low, high, (at - a) / (b - a)) + .30, lerp(low, high, (at - a) / (b - a)) + .38);
        if (b - a > .02) bar(stone, a, b, band[0], band[1] - .03, () => deep, at => lerp(low, high, (at - a) / (b - a)) - .28, {below: true, step: 6});
      }
      return {line, s, z};
    };
    const tactile = near('tactile');
    const warn = (s, z, [o0, o1]) => strip(tactile, Math.min(s, s + .35), Math.max(s, s + .35), o0 + .1, o1 - .1, z + .012, {below: true});
    landing(top - way * 1.6, top, lanes[0], RISE); warn(top - (way > 0 ? .45 : -.1), RISE, lanes[0]);
    let end;
    if (turning) {
      const first = Math.ceil(steps / 2), down = flight(top, RISE, way, first, lanes[0]);
      landing(down.s, down.s + way * LANDING, [lanes[0][0], lanes[1][1]], down.z);
      end = flight(down.s, down.z, -way, steps - first, lanes[1]);
      for (const o of [lanes[0][1] - .04, lanes[1][0] + .04]) handrail(o < lanes[1][0] ? down.line : end.line, o);
      handrail(end.line, lanes[1][1] - .06);
      const turn = down.s + way * (LANDING - .06);
      handrail([[down.s, down.z], [turn, down.z]], lanes[1][1] - .06);
      for (const o of [lanes[0][0] + .1, (lanes[0][1] + lanes[1][0]) / 2, lanes[1][1] - .06]) post(near('post'), turn, o, .045, down.z, down.z + 1);
      solid(near('rail'), turn - .03, turn + .03, lanes[0][0], lanes[1][1] - .04, down.z + .95, down.z + 1);
      handrail([[top - way * 1.6, RISE], [top, RISE]], lanes[0][1] - .04);
    } else {
      end = flight(top, RISE, way, steps, lanes[0]);
      handrail([[top - way * 1.6, RISE], ...end.line], lanes[0][1] - .06);
      handrail(end.line, lanes[0][0] + .06);
    }
    // The foot of it on the street, and the lift: a glazed shaft that opens to the stair's foot below and to the pavement above.
    const out = turning ? -way : way, band = [inner + .04, W - .1], ground = turning ? lanes[1] : band, near0 = end.s + out * 1.8, far = near0 + out * LIFT_M;
    block(into('plaza'), end.s, near0, ground, street); warn(end.s + (out > 0 ? .1 : -.45), street, ground);
    if (turning) wall(stone, Math.min(end.s, near0), Math.max(end.s, near0), ground[0], street, RISE, {below: true});
    const [a, b] = [Math.min(near0, far), Math.max(near0, far)], up = RISE + 3.1, glass = into('liftGlass'), steel = into('steel');
    solid(stone, a, b, band[0], band[1], deep, street + .02);
    solid(glass, a + .1, b - .1, band[0] + .1, band[1] - .1, street, up);
    for (const s of [a + .07, b - .07]) for (const o of [band[0] + .07, band[1] - .07]) post(steel, s, o, .14, street, up);
    for (let z = street + 2.6; z < up; z += 2.6) solid(steel, a + .06, b - .06, band[0] + .06, band[1] - .06, z, z + .12);
    // Lit from top to bottom, so that it is found at night.
    for (const s of [a + .2, b - .2]) solid(into('lamp'), s - .035, s + .035, band[1] - .10, band[1] - .07, street + .1, up - .1);
    solid(into('cap'), a - .12, b + .12, band[0] - .12, band[1], up, up + .16);
    // Its doors: towards the stair's foot, and onto the pavement.
    const face = out > 0 ? a + .06 : b - .06, m = (band[0] + band[1]) / 2, centre = (a + b) / 2;
    solid(near('steel'), face - .05, face + .05, m - .62, m + .62, street + .02, street + 2.25);
    solid(near('carGlass'), face - .07, face + .07, m - .5, m + .5, street + .1, street + 2.1);
    solid(near('steel'), centre - .62, centre + .62, band[0] + .02, band[0] + .12, RISE, RISE + 2.25);
    solid(near('carGlass'), centre - .5, centre + .5, band[0], band[0] + .12, RISE + .08, RISE + 2.1);
    solid(near('signBlue'), centre - .3, centre + .3, band[0] - .02, band[0] + .1, RISE + 2.38, RISE + 2.86);
    // The pavement's rail along both, open at the landing and before the lift.
    const open = [[Math.min(top, top - way * 1.6), Math.max(top, top - way * 1.6)], [centre - .75, centre + .75]].sort((p, q) => p[0] - q[0]);
    let from = stair.from;
    for (const [p, q] of [...open, [stair.to, stair.to]]) {if (p - from > .25) rail(from, p, inner - .06); from = Math.max(from, q);}
    if (long > 0 && !turning) put('totem', top - way * 2.6, Math.max(1.2, inner - .8), {face: 'along', turn: 0});
  }

  yield;

  // ---- planting along the sides and lamps
  if (landscape) for (const [a, b] of sides) {
    let from = null;
    for (let s = a; s <= b + 1; s += 1) {
      const on = s <= b && !inRamp(s) && !inRamp(s + 1) && !terraced(s) && !terraced(s + 1);
      if (on && from === null) from = s;
      if (!on && from !== null) {if (s - 1 - from > 3) hedge(from, s - 1); from = null;}
    }
  }
  function hedge(a, b) {
    const out = W - EDGE - .3, deepHedge = Math.min(.9, W - EDGE - 2.7);
    if (deepHedge < .4) return;
    const z = RISE + .05, body = into('foliage'), top = into('foliageTop');
    wall(body, a, b, out, z, z + .55, {lights: [.55, .95]}); wall(body, a, b, out - deepHedge, z, z + .55, {back: true, lights: [.5, .9]});
    strip(top, a, b, out - deepHedge, out, z + .55, {glow: false});
    if (lean || W < 5) return;
    const count = Math.floor((b - a) / (W > 9 ? 11 : 14));
    for (let k = 0; k < count; k++) {
      const s = a + (b - a) * (k + .5) / count;
      put('plaza_tree', s, clamp(1.4, W - 1.9, W - 2.2), {turn: k * 1.7, z: RISE + .04, scale: [1, .88 + .06 * (k % 3), 1]});
    }
  }
  for (const s of lampsAt) put('street_lamp', s, lampOut(s), {face: lane ? 'out' : 'in'});
  const told = {lane, raised, ramps: ramps.length, streets: streets.length, half: H, stair: stair ? {steps: stair.steps, down: stair.down, at: stair.foot} : null,
    terraces: sections.filter(one => one.tiers.length).length, beside: beside.length};
  if (lean) return told;

  yield;

  // ---- what stands and who waits before the doors
  const doors = entranceWidth / 2, stand = Math.min(reach - 1, 2.0);
  const who = (name, s, o, face, turn, top, leg) => put(name, s, o, {face, turn, colours: {clothTop: `clothTop${top}`, clothLeg: `clothLeg${leg}`}});
  put('totem', -doors - 1.2 - (landscape ? 7.2 : 0), reach - .55, {face: 'along', turn: .5});
  if (front > 24) put('bikes', -Math.min(front - 3, 27), 1.0, {colours: {carPaint: 'carPaint5'}});
  if (front > 27) put('bikes', -Math.min(front - 3, 27) - 3.6, 1.0, {colours: {carPaint: 'carPaint4'}});
  who('person_a', -4.4, stand, 'out', .5, 6, 1); who('person_b', -5.2, stand + .25, 'out', -1.2, 2, 2);
  who('person_d', 1.6, stand - .4, 'in', .15, 4, 3); who('person_e', -1.1, stand + .5, 'out', .1, 1, 2); who('person_c', 5.1, stand + .1, 'along', .4, 5, 1);
  put('suitcase', -4.9, stand - .15, {turn: .4, colours: {carPaint: 'carPaint2'}}); put('suitcase', 5.5, stand + .3, {turn: 1.3, colours: {carPaint: 'carPaint5'}});
  if (lane && H > 20) {
    who('person_f', 13.9, side - 1.72, 'out', 0, 3, 2); who('person_f', 14.6, side - 1.72, 'out', .1, 5, 3);
    who('person_b', 16.9, side - .9, 'back', .3, 1, 1); who('person_a', 11.2, side - 1.0, 'along', -.5, 2, 3);
    who('person_e', -9.6, side - .8, 'along', 0, 5, 1); who('person_c', -16.2, side - .8, 'out', .6, 3, 2);
  } else {
    who('person_e', -10.5, stand, 'along', 0, 5, 1); who('person_a', 12.4, stand, 'back', .3, 2, 3);
  }

  // ---- the yard behind: plant, a van at the dock, what is painted before it
  if (back !== null && W - EDGE > 3) {
    const mark = near('marking'), z = RISE + .02, far = W - EDGE - .3;
    for (const [a, b] of [[-3.4, -3.25], [3.25, 3.4]]) strip(mark, back + a, back + b, 2.4, far, z);
    for (let k = 0; k < 5; k++) strip(near('tactile'), back - 3 + k * 1.35, back - 2.6 + k * 1.35, far - .5, far, z);
    for (const k of [0, 1, 2]) put('plant_unit', back + 7 + k * 2.6, 1.15, {z: RISE});
    if (W > 7.4) put('shuttle', back - 8.6, 3.4, {face: 'back', colours: {carPaint: 'carPaint3'}});
    else put('car', back - 7.4, 3.4, {face: 'back', colours: {carPaint: 'carPaint3'}});
    put('tower_door', back - 6.2, .06, {z: RISE - .02, colours: {slot: 'carGlass', mullion: 'steel'}}); put('louvre', back + 9.6, .06, {z: RISE + 2.6});
    who('person_c', back - 4.4, 2.6, 'along', .5, 6, 3);
  }
  return told;
}
