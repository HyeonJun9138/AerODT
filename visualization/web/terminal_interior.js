// The storey under a deck as a finished room: floor, ceiling, glass, stairs, screening, shops, seats and signs.
//
// The plan is the server's and stays the only plan: `interiorPlacements` reads `layout.terminal` and says which part of
// the kit (terminal_kit.js) stands where, `walkWorld()` is handed the few solids this adds, and `TerminalInterior`
// copies the parts into one buffer. The whole floor is two draw commands, one opaque and one of glass, whatever stands
// on it. A part has a second, plain form for a person across the hall; which form is drawn is only a choice of indices,
// made again when the camera has walked a few metres.
//
// The light is worked out here as well. A room under a slab takes nothing from the scene's one sun: it has rows of
// lamps at a known pitch, daylight that fades from the glass, and the dark a thing leaves on the floor beside it. The
// last two are one small picture of the plan (`floorMap`), the first is arithmetic.

import {CORNER_BYTES} from './terminal_kit.js';
import {lampRuns} from './terminal_shell.js';
import {BOARD_H, BOARD_W} from './terminal_board.js';
import {surfaceWeather} from './vertiport_materials.js';

const CEILING_M = 3.4, LAMP_PITCH_M = 9, MAP = 512;
export const FINISH_FLOOR = 11, FINISH_CEILING = 12, FINISH_PAINT = 0, FINISH_WOOD = 4;
// How near a part must be to be drawn in full, and beyond what distance a small one is left out. The rest keep the
// first figure.
const NEAR_M = 20;
const REACH = {street_core: 34, stair_core: 26, column: 24, security_lane: 26, flight_board: 40, restroom: 14, curtain_bay: 16, vending: 32};
const GONE_M = {bin: 45, queue_rail: 55, fire_cabinet: 45, vending: 90, table_set: 80, podium: 90};
// The hole the escalators come up through, in the street core's own frame [x0, x1, z0, z1].
const WELL = [-2.95, .65, -2.95, 1.55];
const KIND_NAME = {mart: '마트', shop: '상점', cafe: '카페', restaurant: '식당', toilet: '화장실'};
const KIND_COLOUR = {mart: '#58b987', shop: '#e8b552', cafe: '#d98f5f', restaurant: '#d8695b', toilet: '#6d9bd8'};

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const unit = v => {const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l];};
const mean = ring => ring.reduce((s, p) => [s[0] + p[0] / ring.length, s[1] + p[1] / ring.length], [0, 0]);
// To the right of somebody who looks at a front that faces `f`.
const rightOf = f => [-f[1], f[0]];
const area = ring => ring.reduce((s, p, i) => {const q = ring[(i + 1) % ring.length]; return s + p[0] * q[1] - q[0] * p[1];}, 0) / 2;
const turned = ring => (area(ring) < 0 ? [...ring].reverse() : ring);
const box = (at, f, width, depth) => {
  const r = rightOf(f);
  return [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => add(add(at, r, a * width / 2), f, b * depth / 2));
};

function toEdge(point, ring) {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], d = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * d[0] + (point[1] - a[1]) * d[1]) / (dot(d, d) || 1)));
    best = Math.min(best, Math.hypot(point[0] - a[0] - t * d[0], point[1] - a[1] - t * d[1]));
  }
  return best;
}
const within = (point, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};
/** How far apart two convex rings are along the best line between them; negative while they overlap. */
export function ringGap(first, second) {
  let gap = -Infinity;
  for (const [ring, other] of [[first, second], [second, first]]) {
    const wound = turned(ring);
    for (let i = 0; i < wound.length; i++) {
      const a = wound[i], b = wound[(i + 1) % wound.length], n = unit([b[1] - a[1], a[0] - b[0]]);
      gap = Math.max(gap, Math.min(...other.map(p => dot(n, [p[0] - a[0], p[1] - a[1]]))));
    }
  }
  return gap;
}
/** The part of a convex ring on the inner side of a line through `at` with outward normal `n`. */
function cut(ring, at, n) {
  const out = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length], a = dot(n, [p[0] - at[0], p[1] - at[1]]), b = dot(n, [q[0] - at[0], q[1] - at[1]]);
    if (a <= 0) out.push(p);
    if ((a < 0 && b > 0) || (a > 0 && b < 0)) out.push(add(p, [q[0] - p[0], q[1] - p[1]], a / (a - b)));
  });
  return out;
}

/** The plan with every shop open towards the floor. The plan stands them against the walls and names the wall as their
 * front, so read as written a shop would sell to the glass 30 cm away. */
export function concourse(terminal) {
  const plan = terminal?.plan, ring = terminal?.outline_m;
  if (!plan || !Array.isArray(ring) || !plan.units?.length) return plan;
  return {...plan, units: plan.units.map(shop => {
    const f = shop.facing_m, depth = shop.size_m?.[1] ?? 10;
    if (!f) return shop;
    const room = way => toEdge(add(shop.center_m, f, way * depth / 2), ring);
    return room(-1) > room(1) ? {...shop, facing_m: [-f[0], -f[1]]} : shop;
  })};
}

// A pitch that divides a length into whole parts near `size`.
const share = (length, size) => {const count = Math.max(1, Math.round(length / size)); return {count, step: length / count, scale: length / count / size};};

const placed = new WeakMap();
/** Which part stands where on this floor, in the layout's own metres.
 *
 * `items`: {part, at, face, wide?, sign?}; `blocks`: rings a walker cannot enter beyond the plan's own;
 * `signs`: what each sign says; `well`: the opening the street core comes up through.
 */
export function interiorPlacements(layout) {
  const terminal = layout?.terminal;
  if (!Array.isArray(terminal?.outline_m) || terminal.outline_m.length < 3 || !terminal.plan) return null;
  if (placed.has(terminal)) return placed.get(terminal);
  const ring = turned(terminal.outline_m), plan = concourse(terminal);
  const items = [], blocks = [], signs = [], taken = [];
  const put = (part, at, face, more = {}) => {items.push({part, at, face, ...more}); return items.at(-1);};
  const sign = (key, look) => {
    const known = signs.findIndex(s => s.key === key);
    return known >= 0 ? known : signs.push({key, ...look}) - 1;
  };
  const free = (shape, margin) => shape.every(p => within(p, ring))
    && taken.every(other => ringGap(shape, other.ring) > margin + (other.margin ?? 0));
  const solid = shape => {blocks.push(shape); taken.push({ring: shape});};

  // The building's own axes: along its longest wall, as the lamps run.
  let along = [1, 0], longest = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (l > longest) {longest = l; along = unit([q[0] - p[0], q[1] - p[1]]);}
  });
  const across = [-along[1], along[0]], middle = mean(ring);
  for (const block of plan.blocks_m ?? []) if (block.length > 2) taken.push({ring: block});

  // The glass wall: whole bays between corners, a post at every joint.
  const shops = plan.units ?? [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length], d = [q[0] - p[0], q[1] - p[1]], length = Math.hypot(d[0], d[1]);
    if (length < .2) return;
    const way = unit(d), inward = [-way[1], way[0]], {count, step, scale} = share(length, 3);
    for (let k = 0; k < count; k++) {
      const at = add(p, way, (k + .5) * step);
      const hidden = shops.some(shop => within(add(at, inward, 1.2), shop.outline_m));
      put('curtain_bay', at, inward, {wide: scale, plain: hidden});
    }
  });

  // The stairs and lifts of the gates.
  for (const core of terminal.cores ?? []) {
    if (!Array.isArray(core?.center_m)) continue;
    const landing = core.landing_m ?? add(core.center_m, [0, 1], 3.8);
    const f = unit([landing[0] - core.center_m[0], landing[1] - core.center_m[1]]), r = rightOf(f);
    const gate = core.gate ?? core.id;
    put('stair_core', core.center_m, f, {sign: sign(`core:${gate}`, {plate: gate, text: '탑승구', arrow: '↑', wide: 6.4})});
    put('lift_doors', add(add(core.center_m, r, -.6), f, 1.615), f, {slide: 4});
    taken.push({ring: box(core.center_m, f, 2.7, 3.7)}, {ring: box(add(core.center_m, f, 3.2), f, 2.4, 2.8)});
    for (const side of [1, -1]) {                            // the gate's desk stands beside its portal
      const at = add(add(core.center_m, r, side * 2.35), f, 1.5), foot = box(at, f, 1.4, .7);
      if (!free(foot, .5)) continue;
      put('podium', at, f, {sign: sign(`desk:${gate}`, {plate: gate, wide: 1.6})});
      solid(foot);
      break;
    }
  }

  // The hall people come up into from the street, check in and go through screening.
  const hall = plan.entry;
  let well = null;
  if (hall?.core_m && hall.facing_m) {
    const f = unit(hall.facing_m), r = rightOf(f), spot = (u, v) => add(add(hall.center_m, r, u), f, v);
    put('street_core', hall.core_m, f);
    well = [[1, 3], [0, 3], [0, 2], [1, 2]].map(([a, b]) => add(add(hall.core_m, r, WELL[a]), f, WELL[b]));
    taken.push({ring: hall.outline_m});
    put('hanging_sign', add(hall.core_m, f, 3.9), f, {sign: sign('street', {plate: '↓', text: '1층 출입구', more: 'Street', wide: 8.4})});
    const coreAt = dot([hall.core_m[0] - hall.center_m[0], hall.core_m[1] - hall.center_m[1]], r);
    // Counters on the longer side of the core, machines on the other.
    const side = coreAt > 0 ? -1 : 1, half = (hall.size_m?.[0] ?? 34) / 2, back = (hall.size_m?.[1] ?? 20) / 2;
    const from = coreAt + side * 5.4, inHall = shape => shape.every(p => within(p, ring))
      && !(plan.blocks_m ?? []).some(b => b.length > 2 && ringGap(shape, b) < .2);
    let counters = 0;
    for (let k = 0; k < 5; k++) {
      const u = from + side * k * 1.9, at = spot(u, 1.9 - back), foot = box(add(at, f, .1), f, 1.9, 1.7);
      if (Math.abs(u) > half - 1 || !inHall(foot)) break;
      counters += 1;
      put('checkin', at, f, {sign: sign(`checkin:${counters}`, {plate: String(counters), text: '탑승 수속', wide: 3.7})});
      solid(foot);
    }
    for (let k = 0; k + 1 < counters; k += 2) {
      const at = spot(from + side * (k * 1.9 + .95), 5.6 - back), foot = box(at, r, 1.7, .3);
      if (inHall(foot)) {put('queue_rail', at, r); solid(foot);}
    }
    for (let k = 0; k < 4; k++) {
      const u = coreAt - side * (5.2 + k * 1.15), at = spot(u, 2.6 - back), foot = box(at, f, .7, .7);
      if (Math.abs(u) > half - .6 || !inHall(foot)) break;
      put('kiosk', at, f); solid(foot);
    }
    for (const u of [half - 1.3, 1.3 - half]) {
      const at = spot(u, .5), foot = box(at, f, 1, 1);
      if (inHall(foot)) {put('tree', at, f); solid(foot);}
    }
    const lanes = plan.security?.lanes ?? [], out = [-f[0], -f[1]];
    // Return glazing joins the ends of the security line to the public entrance.
    if (lanes.length && hall.size_m) {
      const line = dot(f, add(lanes[0].center_m, hall.center_m, -1));
      for (const s of [-1, 1]) {
        const run = share(line + back, 1.5);
        for (let i = 0; i < run.count; i++)
          put('screen_bay', spot(half * s, (i + .5) * run.step - back), [r[0] * -s, r[1] * -s], {wide: run.scale});
      }
      const run = share(half * 2, 1.5);
      for (let i = 0; i < run.count; i++) put('screen_bay', spot((i + .5) * run.step - half, -back), f, {wide: run.scale});
    }
    for (const [index, lane] of lanes.entries()) {
      put('security_lane', add(lane.center_m, f, 1.0), out);
      put('egate', add(lane.center_m, f, -2.3), out, {slide: Math.min(index + 1, 3)});
    }
    for (const run of plan.security?.runs_m ?? []) {
      if (run.length < 2) continue;
      const d = [run[1][0] - run[0][0], run[1][1] - run[0][1]], length = Math.hypot(d[0], d[1]), {count, step, scale} = share(length, 1.5);
      if (length < .5) continue;
      const way = dot(d, rightOf(out)) > 0 ? 1 : -1, start = way > 0 ? run[0] : run[1], go = unit([d[0] * way, d[1] * way]);
      for (let k = 0; k < count; k++) put('screen_bay', add(start, go, (k + .5) * step), out, {wide: scale});
    }
    if (lanes.length) {
      const at = add(mean(lanes.map(l => l.center_m)), f, -4.1);
      put('hanging_sign', at, out, {sign: sign('screening', {plate: '✓', text: '보안 검색', more: 'Security', wide: 8.4})});
      taken.push({ring: box(add(at, f, 8.5), f, 7, 5)});
    }
  }

  // Where each gate's passengers sit, under a timber ceiling.
  const rafts = [];
  const raft = (at, f, count) => {
    for (let k = 0; k < count; k++) {
      const c = add(at, rightOf(f), (k - (count - 1) / 2) * 3), foot = box(c, f, 3, 3);
      if (!foot.every(p => within(p, ring)) || shops.some(s => ringGap(foot, s.outline_m) < .2)
        || rafts.some(other => ringGap(foot, other) < -.05) || (terminal.cores ?? []).some(core => ringGap(foot, box(core.center_m, unit([core.landing_m[0] - core.center_m[0],
          core.landing_m[1] - core.center_m[1]]), 2.7, 3.7)) < .1)) continue;
      rafts.push(foot);
      put('ceiling_raft', c, f);
    }
  };
  const row = seats => put('lounge_seats', mean(seats.seats_m), seats.facing_m, {wide: (seats.seats_m.length * .66) / 3.3 * 1.046});
  for (const lounge of plan.lounges ?? []) {
    const f = lounge.rows?.[0]?.facing_m ?? [0, 1];
    for (const seats of lounge.rows ?? []) if (seats.seats_m?.length) row(seats);
    raft(lounge.center_m, f, 1);
    put('hanging_sign', add(lounge.center_m, f, -1.9), [-f[0], -f[1]],
      {sign: sign(`gate:${lounge.gate}`, {plate: lounge.gate, text: '탑승 대기', wide: 8.4})});
    taken.push({ring: box(add(lounge.center_m, f, -1.9), f, 4.4, 1.6)});
  }
  for (const [index, bench] of (plan.rest ?? []).entries()) {
    const f = bench.rows?.[0]?.facing_m ?? [0, 1], r = rightOf(f);
    for (const seats of bench.rows ?? []) if (seats.seats_m?.length) row(seats);
    raft(bench.center_m, f, 1);
    for (const side of [1, -1]) {
      const at = add(bench.center_m, r, side * 2.3), foot = box(at, f, .95, .95);
      if (free(foot, 1.1 - .55)) {put('tree', at, side > 0 ? f : r); solid(foot);}
      if (index % 2) break;
    }
  }

  // Shops, places to eat and the toilets.
  for (const shop of shops) {
    const f = unit(shop.facing_m), r = rightOf(f), [w, d] = shop.size_m ?? [9, 10];
    const spot = (u, v) => add(add(shop.center_m, r, u), f, v), left = [-r[0], -r[1]];
    const lining = (at, face, length) => {
      const {count, step, scale} = share(length, 3), go = rightOf(face);
      for (let k = 0; k < count; k++) put('wall_panel', add(at, go, (k - (count - 1) / 2) * step), face, {wide: scale});
    };
    lining(spot(0, .1 - d / 2), f, w);
    lining(spot(.1 - w / 2, 0), r, d);
    lining(spot(w / 2 - .1, 0), left, d);
    const front = share(w, 3), door = Math.floor(front.count / 2);
    if (shop.kind === 'toilet') {
      put('restroom', spot(0, d / 2 - 2.05), f);
      const rest = (w - 5) / 2;
      for (const s of [-1, 1]) lining(spot(s * (2.5 + rest / 2), d / 2 - .25), f, rest);
    } else for (let k = 0; k < front.count; k++)
      put(k === door ? 'shopfront_open' : 'shopfront_bay', spot((k - (front.count - 1) / 2) * front.step, d / 2 - .08), f, {wide: front.scale});
    for (let k = 0; k < front.count; k++) put('fascia_bay', spot((k - (front.count - 1) / 2) * front.step, d / 2 - .14), f, {wide: front.scale});
    put('shop_sign', spot(0, d / 2 - .14), f, {sign: sign(`shop:${shop.id}`, {text: shop.name ?? KIND_NAME[shop.kind] ?? shop.kind,
      bar: KIND_COLOUR[shop.kind] ?? '#e8b552', wide: 9.9})});
    if (shop.kind === 'mart' || shop.kind === 'shop') {
      const n = Math.max(1, Math.floor((w - .4) / 4.3));
      for (let k = 0; k < n; k++) put('shop', spot((k - (n - 1) / 2) * 4.3, 1.8 - d / 2), f);
      for (const s of [-1, 1]) put('planter', spot(s * (w / 2 - .6), 2.4), s > 0 ? left : r);
    } else if (shop.kind === 'cafe' || shop.kind === 'restaurant') {
      for (const s of w > 12 ? [-1.6, 1.6] : [0]) {
        put('cafe_counter', spot(s, -1.9), f);
        put('back_bar', spot(s * .95, .26 - d / 2), f, {plainBeyond: 14});
      }
      for (const u of w > 12 ? [-5.6, -3.3, 3.3, 5.6] : [-3.1, 3.1]) for (const v of [.7, 3.2]) put('table_set', spot(u, v), f);
    }
    // On the outside of its flank walls: a fire point, and somewhere to buy a drink.
    for (const s of [-1, 1]) {
      const face = s > 0 ? r : left, at = v => spot(s * (w / 2 + .02), v);
      put('fire_cabinet', at(d / 2 - 1.1), face);
      const machine = add(at(d / 2 - 2.5), face, .5), foot = box(machine, face, 1.1, .9);
      if (s < 0 && free(foot, -.01)) {put('vending', machine, face); solid(foot);}
      const bin = add(at(d / 2 - 3.7), face, .3), bins = box(bin, face, .6, .5);
      if (s < 0 && free(bins, -.01)) {put('bin', bin, face); solid(bins);}
    }
  }

  const board = plan.board;
  if (board?.center_m && board.facing_m) {
    put('flight_board', board.center_m, unit(board.facing_m), {board: true});
    taken.push({ring: box(add(board.center_m, unit(board.facing_m), 2), unit(board.facing_m), 7.4, 3.6)});
  }

  // What the plan leaves empty along the glass: planting, and a bar with sockets to stand at.
  let turn = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length], d = [q[0] - p[0], q[1] - p[1]], length = Math.hypot(d[0], d[1]);
    const way = unit(d), inward = [-way[1], way[0]], spaces = Math.floor((length - 3) / 5);
    for (let k = 0; k < Math.max(length > 3.5 ? 1 : 0, spaces); k++) {
      const s = length / 2 + (k - (Math.max(1, spaces) - 1) / 2) * 5;
      const bar = turn % 3 === 1, at = add(add(p, way, s), inward, bar ? .75 : .72);
      const foot = bar ? box(add(at, inward, .3), inward, 2.4, 1.2) : box(at, inward, 2.05, .56);
      if (!free(foot, .9)) continue;
      put(bar ? 'charging_bar' : 'planter', at, inward);
      solid(foot);
      turn += 1;
    }
  });
  // Columns, on the building's own grid, wherever nobody has to walk.
  const reach = Math.max(...ring.map(p => Math.hypot(p[0] - middle[0], p[1] - middle[1])));
  for (let a = -Math.ceil(reach / 12); a <= reach / 12; a++) for (let b = -Math.ceil(reach / 12); b <= reach / 12; b++) {
    const at = add(add(middle, along, (a + .5) * 12), across, (b + .5) * 12), foot = box(at, along, .85, .85);
    if (within(at, ring) && toEdge(at, ring) > 2.5 && free(foot, 1.3)) {put('column', at, along); solid(foot);}
  }
  // The light lines, in three-metre fittings, and between them what a ceiling carries.
  const runs = lampRuns(terminal.outline_m);
  const inShop = at => shops.findIndex(s => within(at, s.outline_m));
  for (const [a, b] of runs) {
    const d = [b[0] - a[0], b[1] - a[1]], length = Math.hypot(d[0], d[1]), way = unit(d), count = Math.floor(length / 3);
    for (let k = 0; k < count; k++) {
      const at = add(a, way, (k + .5) * length / count), ends = [add(at, way, -1.6), add(at, way, 1.6)];
      if (inShop(ends[0]) !== inShop(ends[1]) || rafts.some(r => r.length && within(at, r))) continue;
      if (hall?.core_outline_m && within(at, hall.core_outline_m)) continue;
      put('luminaire', at, [-way[1], way[0]]);
    }
    for (let s = 4.5; s < length; s += 9) {
      const at = add(add(a, way, s), [-way[1], way[0]], LAMP_PITCH_M / 2), foot = box(at, along, 2.8, .7);
      if (foot.every(p => within(p, ring)) && inShop(foot[0]) === inShop(foot[2]) && !rafts.some(r => ringGap(foot, r) < 0)
        && !(terminal.cores ?? []).some(c => Math.hypot(at[0] - c.center_m[0], at[1] - c.center_m[1]) < 3.4)) put('ceiling_services', at, [-way[1], way[0]]);
    }
  }
  const plan3 = {items, blocks, signs, well, ring, along, across, middle, rafts, shops: shops.map(s => s.outline_m),
    shade: [...taken.filter(t => t.ring !== hall?.outline_m).map(t => t.ring)], solids: [...(plan.blocks_m ?? []).filter(b => b.length > 2), ...blocks,
      ...(terminal.cores ?? []).filter(c => c.landing_m).map(c => box(c.center_m, unit([c.landing_m[0] - c.center_m[0], c.landing_m[1] - c.center_m[1]]), 2.6, 3.6))]};
  placed.set(terminal, plan3);
  return plan3;
}

/** What a walker cannot walk through beyond the plan's own blocks, or nothing where there is no interior. */
export function interiorBlocks(layout) {
  try {return interiorPlacements(layout)?.blocks ?? [];} catch {return [];}
}

/** A picture of the floor: how much light things leave on it, how much day reaches it, and where the lamps are seen.
 * Answers {data, size, low, span}: four bytes a cell, row by row from the south-west corner. */
export function floorMap(plan, size = MAP) {
  const {ring, solids, shops} = plan, xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 4;
  const low = [(Math.max(...xs) + Math.min(...xs) - span) / 2, (Math.max(...ys) + Math.min(...ys) - span) / 2];
  const data = new Uint8Array(size * size * 4), cell = span / size, coarse = 64, day = new Float32Array((coarse + 1) ** 2);
  for (let j = 0; j <= coarse; j++) for (let i = 0; i <= coarse; i++) {
    const p = [low[0] + i * span / coarse, low[1] + j * span / coarse];
    day[j * (coarse + 1) + i] = within(p, ring) ? Math.exp(-toEdge(p, ring) / 7.5) : 1;
  }
  for (let j = 0, k = 0; j < size; j++) for (let i = 0; i < size; i++, k += 4) {
    const u = (i + .5) / size * coarse, v = (j + .5) / size * coarse, a = Math.floor(u), b = Math.floor(v), s = u - a, t = v - b, q = b * (coarse + 1) + a;
    data[k] = 255;
    data[k + 1] = 255 * ((day[q] * (1 - s) + day[q + 1] * s) * (1 - t) + (day[q + coarse + 1] * (1 - s) + day[q + coarse + 2] * s) * t);
    data[k + 3] = 255;
  }
  const paint = (shape, margin, each) => {
    const wound = turned(shape), px = wound.map(p => p[0]), py = wound.map(p => p[1]);
    const normals = wound.map((p, i) => {const q = wound[(i + 1) % wound.length]; return unit([q[1] - p[1], p[0] - q[0]]);});
    const from = (v, l) => Math.max(0, Math.floor((v - margin - l) / cell)), to = (v, l) => Math.min(size - 1, Math.ceil((v + margin - l) / cell));
    for (let j = from(Math.min(...py), low[1]); j <= to(Math.max(...py), low[1]); j++) for (let i = from(Math.min(...px), low[0]); i <= to(Math.max(...px), low[0]); i++) {
      const x = low[0] + (i + .5) * cell, y = low[1] + (j + .5) * cell;
      let away = -Infinity;
      for (let e = 0; e < wound.length; e++) away = Math.max(away, (x - wound[e][0]) * normals[e][0] + (y - wound[e][1]) * normals[e][1]);
      if (away < margin) each((j * size + i) * 4, away);
    }
  };
  // Fading over the last metres, so the edge of the ceiling in a polished floor is soft and not a row of cells.
  paint(ring, 0, (k, away) => {data[k + 2] = 255 * Math.min(1, -away / 3);});
  for (const shop of shops) paint(shop, 0, k => {data[k + 1] *= .3;});
  for (const shape of solids) {
    if (shops.some(s => s[0][0] === shape[0][0] && s[0][1] === shape[0][1])) {          // a shop: dark only along its walls
      paint(shape, 1, (k, away) => {data[k] = Math.min(data[k], 255 * (.62 + .38 * Math.min(1, Math.abs(away) / 1)));});
    } else paint(shape, .8, (k, away) => {
      const lit = away < 0 ? .58 : 1 - .42 * (1 - away / .8) ** 2;
      data[k] = Math.min(data[k], 255 * lit);
    });
  }
  return {data, size, low, span};
}

// One CPU image per viewer. Daylight intensity, signs, doors and contact shadows stay live.
const lastFloor = new WeakMap();
export function staticFloor(scene, plan) {
  const key = JSON.stringify([plan.ring, plan.solids, plan.shops]), last = lastFloor.get(scene);
  if (last?.key === key) return last.map;
  const map = floorMap(plan);
  lastFloor.set(scene, {key, map});
  return map;
}

// Signs: 512 by 64 cells on one picture beside the departures board, whatever their shape on the wall.
const ATLAS_W = 2048, ATLAS_H = 1024, SIGN_W = 512, SIGN_H = 64;
const BOARD_AT = [0, 0, BOARD_W, BOARD_H];
export function signCell(index) {
  const right = 2 * Math.floor(ATLAS_H / SIGN_H);
  const k = index < right ? index : index - right, x = (index < right ? 1024 : 0) + (k % 2) * SIGN_W;
  const y = (index < right ? 0 : BOARD_H) + Math.floor(k / 2) * SIGN_H;
  return y + SIGN_H <= ATLAS_H ? [x, y, SIGN_W, SIGN_H] : signCell(0);
}
export function paintSign(ink, look, [x, y, w, h] = [0, 0, SIGN_W, SIGN_H]) {
  const natural = h * (look.wide ?? 8);
  ink.save();
  ink.beginPath(); ink.rect(x, y, w, h); ink.clip();
  ink.translate(x, y); ink.scale(w / natural, 1);
  ink.fillStyle = '#1c2329'; ink.fillRect(0, 0, natural, h);
  ink.textBaseline = 'middle'; ink.textAlign = 'left';
  let at = 14;
  if (look.bar) {ink.fillStyle = look.bar; ink.fillRect(0, 0, natural, 5);}
  if (look.plate) {
    ink.font = 'bold 38px sans-serif';
    const wide = Math.max(46, ink.measureText(look.plate).width + 20);
    if (!look.text) at = (natural - wide) / 2;
    ink.fillStyle = '#f2c230'; ink.fillRect(at, 9, wide, 46);
    ink.fillStyle = '#15191d'; ink.textAlign = 'center'; ink.fillText(look.plate, at + wide / 2, 33); ink.textAlign = 'left';
    at += wide + 16;
  }
  if (look.text) {
    const room = natural - at - 14 - (look.arrow ? 44 : 0);
    ink.font = 'bold 36px sans-serif'; ink.fillStyle = '#f4f6f7';
    const wide = ink.measureText(look.text).width;
    if (look.bar) {ink.textAlign = 'center'; ink.fillText(look.text, natural / 2, 36, natural - 30); ink.textAlign = 'left';}
    else ink.fillText(look.text, at, 33, room);
    if (look.more && wide + 40 < room) {ink.font = '27px sans-serif'; ink.fillStyle = '#b9c3ca'; ink.fillText(look.more, at + wide + 20, 34, room - wide - 20);}
    if (look.arrow) {ink.font = 'bold 40px sans-serif'; ink.fillStyle = '#f2c230'; ink.fillText(look.arrow, natural - 44, 33);}
  }
  ink.restore();
}

// ---- one buffer ----

/** Corner and index room a list of parts needs. */
function tally(kit, items) {
  const sum = {solid: [0, 0], clear: [0, 0]};
  for (const item of items) for (const name of [item.part, `${item.part}__far`]) {
    const part = kit.modules.get(name);
    if (!part) {if (name === item.part) throw Error(`Terminal kit has no ${name}`); continue;}
    for (const kind of ['solid', 'clear']) if (part[kind]) {sum[kind][0] += part[kind].count; sum[kind][1] += part[kind].faceCount;}
  }
  return sum;
}

/** Copy the parts of a floor into one array of corners, handing the page back every few milliseconds.
 *
 * Answers {solid, clear}, each with `corners` (bytes), `faces` and `pieces`: [x, y, radius, reach, gone, near first,
 * near count, far first, far count] for each part.
 */
export async function assemble(kit, plan, {rest = () => new Promise(done => setTimeout(done)), slice = 6,
  now = () => performance.now(), cancelled, onProgress} = {}) {
  const need = tally(kit, plan.items), made = {};
  const shell = shellParts(plan);
  need.solid[0] += shell.corners.length; need.solid[1] += shell.faces.length;
  for (const kind of ['solid', 'clear']) {
    const corners = new ArrayBuffer(need[kind][0] * CORNER_BYTES);
    made[kind] = {corners, place: new Float32Array(corners), signed: new Int8Array(corners), byte: new Uint8Array(corners),
      short: new Uint16Array(corners), faces: new Uint32Array(need[kind][1]), pieces: [], at: 0, first: 0, low: 0, high: 0};
  }
  const copy = (item, part, kind) => {
    const from = part?.[kind], into = made[kind];
    if (!from) return [0, 0];
    into.low = Math.min(into.low, part.low[1]);
    into.high = Math.max(into.high, part.high[1]);
    const [fx, fy] = item.face, rx = -fy, ry = fx, wide = item.wide ?? 1, [ex, ey] = item.at;
    const cell = item.board ? BOARD_AT : item.sign !== undefined ? signCell(item.sign) : null;
    for (let k = 0; k < from.count; k++) {
      const s = (from.first + k) * 6, d = (into.at + k) * 6, sb = s * 4, db = d * 4;
      const x = kit.place[s] * wide, z = kit.place[s + 2], nx = kit.signed[sb + 12], ny = kit.signed[sb + 13], nz = kit.signed[sb + 14];
      into.place[d] = ex + x * rx + z * fx; into.place[d + 1] = ey + x * ry + z * fy; into.place[d + 2] = kit.place[s + 1];
      into.signed[db + 12] = nx * rx + nz * fx; into.signed[db + 13] = nx * ry + nz * fy; into.signed[db + 14] = ny; into.signed[db + 15] = kit.signed[sb + 15];
      into.byte[db + 16] = kit.byte[sb + 16]; into.byte[db + 17] = kit.byte[sb + 17]; into.byte[db + 18] = kit.byte[sb + 18]; into.byte[db + 19] = kit.byte[sb + 19];
      // An unused pair of texture coordinates carries the travel of each retracting leaf.
      // Keep the entire moving floor in the same two draws, including on a phone.
      if (item.slide && (item.part === 'lift_doors' || kind === 'clear')) {
        const travel = Math.sign(x) * Math.max(0, (item.slide === 4 ? .482 : .453) - Math.abs(x)) * .955;
        into.byte[db + 19] += 32 * item.slide;
        into.short[db / 2 + 10] = (travel * rx + .5) * 65535;
        into.short[db / 2 + 11] = (travel * ry + .5) * 65535;
      } else if (cell) {
        const u = kit.short[sb / 2 + 10] / 65535, v = kit.short[sb / 2 + 11] / 65535;
        into.short[db / 2 + 10] = (cell[0] + 1.5 + u * (cell[2] - 3)) / ATLAS_W * 65535;
        into.short[db / 2 + 11] = (cell[1] + 1.5 + v * (cell[3] - 3)) / ATLAS_H * 65535;
      }
    }
    const first = into.first;
    for (let k = 0; k < from.faceCount; k++) into.faces[first + k] = kit.faces[from.faceFirst + k] + into.at;
    into.at += from.count; into.first += from.faceCount;
    return [first, from.faceCount];
  };
  let until = now() + slice, count = 0;
  for (const item of plan.items) {
    const near = kit.modules.get(item.part), far = kit.modules.get(`${item.part}__far`);
    const other = far ?? near;
    const radius = Math.hypot(Math.max(-near.low[0], near.high[0], -other.low[0], other.high[0]) * (item.wide ?? 1),
      Math.max(-near.low[2], near.high[2], -other.low[2], other.high[2]));
    for (const kind of ['solid', 'clear']) {
      const a = copy(item, near, kind), b = copy(item, far, kind);
      const plain = far ? b : a;
      if (a[1] || b[1]) made[kind].pieces.push(item.at[0], item.at[1], radius, item.plain ? -1e6 : item.plainBeyond ?? REACH[item.part] ?? NEAR_M,
        GONE_M[item.part] ?? 1e6, a[0], a[1], plain[0], plain[1]);
    }
    if (++count === plan.items.length || now() > until) {
      onProgress?.(count, plan.items.length);
      await rest();
      if (cancelled?.()) return null;
      until = now() + slice;
    }
  }
  // The floor, the ceiling and the edges of both, always drawn.
  const into = made.solid, first = into.first;
  shell.corners.forEach(([p, n, colour, finish], k) => {
    const d = (into.at + k) * 6, b = d * 4;
    into.place.set(p, d);
    into.signed.set([n[0] * 127, n[1] * 127, n[2] * 127, 127], b + 12);
    into.byte.set([...colour, finish], b + 16);
  });
  shell.faces.forEach((v, k) => {into.faces[first + k] = v + into.at;});
  into.at += shell.corners.length; into.first += shell.faces.length;
  into.pieces.push(plan.middle[0], plan.middle[1], 1e6, 1e6, 1e7, first, shell.faces.length, first, shell.faces.length);
  return made;
}

// Keep the two index buffers across short steps and small turns. A perspective
// side plane passes through the eye. For other projections keep distance LOD alone.
const STEP_M = 3, TURN = .14;
export function roomView(eye, frame, matrix, previous) {
  const at = frame.camera?.positionWC, sides = frame.cullingVolume?.planes;
  let perspective = !!at && sides?.length >= 4;
  let same = previous && Math.hypot(eye.x-previous.x, eye.y-previous.y, eye.z-previous.z) <= STEP_M;
  for (let i = 0; perspective && i < 4; i++) {
    const p = sides[i], before = previous?.planes?.[i];
    perspective = p && Math.abs(p.x*at.x + p.y*at.y + p.z*at.z + p.w) < .02 &&
      Math.abs(p.x*p.x + p.y*p.y + p.z*p.z - 1) < .0001;
    if (perspective && (!before || Math.hypot(before.x-p.x, before.y-p.y, before.z-p.z) > TURN)) same = false;
  }
  if (same && !!previous.planes === !!perspective) return previous;
  const planes = perspective ? sides.slice(0,4).map(({x,y,z}) => {
    const dotColumn = i => x*matrix[i] + y*matrix[i+1] + z*matrix[i+2];
    return {x,y,z,east:dotColumn(0),north:dotColumn(4),up:dotColumn(8)};
  }) : null;
  return {x:eye.x, y:eye.y, z:eye.z, planes};
}

function outsideView({planes,z}, dx, dy, radius, range, part) {
  // Bound every point of either mesh, plus a sliding door's travel. Even
  // between index updates a changed plane can move by STEP_M + TURN * distance.
  const bottom = part.low - z, top = part.high - z;
  const reach = radius + .55;
  const margin = reach + STEP_M + .03 + TURN * (range + reach + Math.max(Math.abs(bottom), Math.abs(top)));
  for (const p of planes) {
    if (dx*p.east + dy*p.north + (p.up > 0 ? top : bottom)*p.up < -margin) return true;
  }
  return false;
}

/** The indices to draw for somebody standing at (x, y); answers how many. */
export function choose(made, x, y, out, scale = 1, view) {
  let count = 0;
  const {pieces, faces} = made;
  for (let k = 0; k < pieces.length; k += 9) {
    const dx = pieces[k]-x, dy = pieces[k+1]-y, radius = pieces[k+2], range = Math.hypot(dx, dy);
    const away = range - radius;
    if (away > pieces[k + 4] * scale) continue;
    if (view?.planes && outsideView(view, dx, dy, radius, range, made)) continue;
    const j = away < pieces[k + 3] * scale ? k + 5 : k + 7, first = pieces[j], many = pieces[j + 1];
    out.set(faces.subarray(first, first + many), count);
    count += many;
  }
  return count;
}

/** Floor, ceiling and slab edges. The floor leaves out the well of the escalators. */
export function shellParts({ring, well, shops}) {
  const corners = [], faces = [];
  const flat = (shape, z, up, colour, finish) => {
    if (shape.length < 3) return;
    const from = corners.length;
    for (const p of shape) corners.push([[p[0], p[1], z], [0, 0, up], colour, finish]);
    for (let i = 1; i + 1 < shape.length; i++) faces.push(...(up > 0 ? [from, from + i, from + i + 1] : [from, from + i + 1, from + i]));
  };
  const floor = [176, 175, 170], wood = [176, 142, 104];
  if (well) {
    const hole = turned(well);
    let left = ring;
    hole.forEach((p, i) => {
      const q = hole[(i + 1) % 4], n = unit([q[1] - p[1], p[0] - q[0]]);
      flat(cut(left, p, [-n[0], -n[1]]), 0, 1, floor, FINISH_FLOOR);
      left = cut(left, p, n);
    });
  } else flat(ring, 0, 1, floor, FINISH_FLOOR);
  for (const shop of shops) flat(turned(shop), .012, 1, wood, FINISH_WOOD);
  flat(ring, CEILING_M, -1, [226, 228, 227], FINISH_CEILING);
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length], n = unit([q[1] - p[1], p[0] - q[0]]);
    for (const [low, high] of [[-.45, 0], [CEILING_M, CEILING_M + .75]]) {
      const from = corners.length, a = add(p, n, .06), b = add(q, n, .06);
      for (const [s, z] of [[a, low], [b, low], [b, high], [a, high]]) corners.push([[s[0], s[1], z], [n[0], n[1], 0], [196, 201, 203], FINISH_PAINT]);
      faces.push(from, from + 1, from + 2, from, from + 2, from + 3);
    }
  });
  return {corners, faces};
}

const VERTEX = `
in vec3 position;
in vec4 normalShade;
in vec4 paint;
in vec2 sheet;
out vec3 v_place;
out vec3 v_normal;
out vec3 v_eye;
out vec4 v_paint;
out vec2 v_sheet;
uniform vec3 u_gates;
uniform vec3 u_lift;
void main() {
  v_place = position;
  float material = floor(paint.a * 255. + .5);
  if (material >= 32.) {
    float drive = floor(material / 32.);
    float openWidth = drive < 1.5 ? u_gates.x : drive < 2.5 ? u_gates.y : drive < 3.5 ? u_gates.z :
      u_lift.z * (1. - step(1., distance(position.xy, u_lift.xy)));
    v_place.xy += (sheet - .5) * openWidth;
    material = mod(material, 32.);
  }
  v_normal = normalShade.xyz;
  v_eye = (czm_inverseModelView * vec4(0., 0., 0., 1.)).xyz;
  v_paint = vec4(paint.rgb, material + clamp(normalShade.w, 0., .99));
  v_sheet = sheet;
  gl_Position = czm_projection * (czm_modelView * vec4(v_place, 1.));
  czm_vertexLogDepth();
}`;

// Local metres throughout: z is up from the floor. `u_line` is the way the lamps run and where the first line is.
const FRAGMENT = `
in vec3 v_place;
in vec3 v_normal;
in vec3 v_eye;
in vec4 v_paint;
in vec2 v_sheet;
uniform sampler2D u_atlas;
uniform sampler2D u_floor;
uniform sampler2D u_contact;
uniform vec3 u_patch;
uniform vec4 u_frame;   // south-west corner of the floor picture, its span
uniform vec3 u_line;
uniform vec4 u_climate;
vec4 plan(vec2 at) {return texture(u_floor, clamp((at - u_frame.xy) / u_frame.z, .001, .999));}
float toLine(vec2 at) {return abs(mod(dot(at, vec2(-u_line.y, u_line.x)) - u_line.z + 4.5, 9.) - 4.5);}
float noise(vec2 p) {return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);}
// What a mirror sees in this room along a ray: lit lines on a pale ceiling, day through the glass, the floor.
vec3 room(vec3 from, vec3 ray, float blur, vec3 sky) {
  if (ray.z > .015) {
    float t = (3.36 - from.z) / ray.z;
    vec2 at = from.xy + ray.xy * t;
    float inside = plan(at).b, soft = .06 + blur * t;
    float line = .075 / soft * exp(-pow(max(0., toLine(at) - .05) / soft, 2.));
    return mix(sky, vec3(.55, .555, .55) + vec3(3.2, 3.1, 2.85) * min(line, 1.), smoothstep(.0, .9, inside));
  }
  return mix(vec3(.42, .42, .41), sky, .15);
}
void main() {
  float code = floor(v_paint.a), shade = fract(v_paint.a) / .99;
  vec3 n = normalize(v_normal), ray = normalize(v_place - v_eye);
  if (dot(n, ray) > 0.) n = -n;
  float power = clamp(max(max(czm_lightColorHdr.r, czm_lightColorHdr.g), czm_lightColorHdr.b) * .5, 0., 1.);
  float day = smoothstep(.30, .85, power) * (.35 + .65 * clamp(u_climate.x, 0., 1.));
  // Beside a wall, not in it: the picture is too coarse to tell the two sides of one apart.
  vec4 here = plan(v_place.xy + n.xy * .5);
  vec3 sky = mix(vec3(.05, .06, .085), vec3(.72, .82, .94), day);
  float pool = exp(-pow(toLine(v_place.xy) / 2.6, 2.));
  float facing = n.z * .5 + .5;
  vec3 light = vec3(1., .97, .925) * (mix(.60, .80, facing) + .17 * pool * mix(.55, 1., facing))
    + vec3(.90, .97, 1.08) * here.g * day * mix(.30, .34, facing);
  float grime = mix(.55, 1., shade);
  vec3 paint = v_paint.rgb, colour = paint * light * grime;
  float away = length(v_place - v_eye);
  float fresnel = pow(1. - clamp(-dot(ray, n), 0., 1.), 5.);
  vec3 mirrored = reflect(ray, n);
  float alpha = 1.;
  if (code < 8.5) {
    float metal = code == 2. ? .34 : code == 3. ? .62 : 0.;
    float gloss = code == 8. ? .10 : code == 5. ? .06 : code == 0. ? .035 : 0.;
    if (code == 4.) {
      vec2 grain = abs(n.z) > .7 ? vec2(dot(v_place.xy, u_line.xy), dot(v_place.xy, vec2(-u_line.y, u_line.x))) : vec2(v_place.z, v_place.x + v_place.y);
      colour *= .93 + .10 * noise(floor(vec2(grain.x * .7, grain.y * 38.))) * exp(-away * .12);
      gloss = .03;
    }
    if (metal > 0.) {
      vec3 reflection = room(v_place, mirrored, .22, sky);
      float rail = smoothstep(.0, .35, abs(mirrored.z));
      float strip = 1. - smoothstep(.01, .10, abs(mirrored.z - .13));
      colour = mix(colour, (reflection * mix(.46, 1.05, rail) + .24 * strip)
        * (paint * .75 + .25) * grime, metal);
    }
    colour *= mix(.78, 1., smoothstep(0., .26, v_place.z));
    if (gloss > 0.) colour += room(v_place, mirrored, .10, sky) * (gloss + .35 * fresnel * step(.05, gloss)) * grime;
  } else if (code < 9.5) {
    colour = paint * 1.18 * mix(.72, 1., smoothstep(.0, .35, max(paint.r, max(paint.g, paint.b))));
  } else if (code < 10.5) {
    colour = texture(u_atlas, vec2(v_sheet.x, 1. - v_sheet.y)).rgb * 1.08;
  } else if (code < 11.5) {
    // Porcelain, 1.2 by .6 m: a joint thinner than a pixel fades into the mean instead of shimmering.
    vec2 q = vec2(dot(v_place.xy, u_line.xy), dot(v_place.xy, vec2(-u_line.y, u_line.x))) / vec2(1.2, .6);
    q.x += .5 * mod(floor(q.y), 2.);
    vec2 wide = max(fwidth(q), vec2(1e-5)), edge = min(fract(q), 1. - fract(q));
    vec2 joint = vec2(.0025, .005);
    vec2 seen = clamp((joint + wide * .5 - edge) / wide, 0., 1.) * min(vec2(1.), 2. * joint / wide + .15);
    float tone = noise(floor(q)) - .5;
    float fade = 1. - smoothstep(.15, .6, max(wide.x, wide.y));
    colour = paint * (1. + .045 * tone * fade) * light * mix(.42, 1., here.r);
    colour *= 1. - .34 * max(seen.x, seen.y) * fade;
    colour += room(v_place, mirrored, .055, sky) * (.105 + .25 * fresnel) * mix(.45, 1., here.r);
    vec2 uv = (v_place.xy - u_patch.xy) * u_patch.z;
    colour *= 1. - .52 * texture(u_contact, uv).r;
  } else if (code < 12.5) {
    vec2 q = vec2(dot(v_place.xy, u_line.xy) / 3., (dot(v_place.xy, vec2(-u_line.y, u_line.x)) - u_line.z) / 1.5 + .5);
    vec2 wide = max(fwidth(q), vec2(1e-5)), edge = min(fract(q), 1. - fract(q)), joint = vec2(.0025, .005);
    vec2 seen = clamp((joint + wide * .5 - edge) / wide, 0., 1.) * min(vec2(1.), 2. * joint / wide + .1);
    float fade = 1. - smoothstep(.15, .6, max(wide.x, wide.y));
    colour = paint * (vec3(.70, .69, .67) + vec3(.25, .24, .215) * exp(-toLine(v_place.xy) * .75) + vec3(.9, .97, 1.08) * .16 * here.g * day);
    colour *= (1. - .30 * max(seen.x, seen.y) * fade) * (1. + .02 * (noise(floor(q)) - .5));
  } else if (code < 14.5) {
    colour = paint * light * mix(.45, 1.08, shade) * mix(.86, 1.12, abs(n.z));
  } else {
    float frost = step(16.5, code);
    vec3 seen = room(v_place, mirrored, .02, sky);
    colour = mix(mix(sky * .5 + .05, seen, .75), vec3(.90, .93, .93) * light, frost);
    alpha = mix(.045 + .58 * fresnel + .045 * (1. - day), .48, frost);
  }
  // The brightest fifth is rolled off, so a pale floor beside the glass keeps its joints.
  vec3 over = max(colour - .74, vec3(0.));
  colour = min(colour, vec3(.74)) + .24 * (1. - exp(-over / .30));
  out_FragColor = vec4(czm_gammaCorrect(max(colour, vec3(0.))), alpha);
  czm_writeLogDepth();
}`;

/** The interior of one port, drawn. Add it to the scene's primitives; it draws nothing until it is ready. */
// A small patch of the floor below the nearby people. Both feet and their diffuse
// penumbra live in a single decal sampled by the existing porcelain draw. Snap the
// patch, not the people, to 16 cm cells so it stays stationary as the camera turns.
export class FloorContacts {
  constructor() {
    this.size=128;
    this.data=new Uint8Array(this.size*this.size*4);
    this.source={width:this.size,height:this.size,arrayBufferView:this.data};
    this.stamp=[];
  }
  mark(eye,people) {
    const step=6.25,n=this.size;
    const x0=Math.round(eye[0]*step)-n/2,y0=Math.round(eye[1]*step)-n/2;
    const stamp=[];
    for(const person of people){
      if(person.seated)continue;
      const x=person.at[0]*step-x0,y=person.at[1]*step-y0;
      const near=Math.min(x,y,n-x,n-y);
      if(near<=3)continue;
      stamp.push(x,y,Math.min(1,(near-3)/12));
    }
    if(!stamp.length&&!this.stamp.length)return;
    if(this.x===x0&&this.y===y0&&stamp.length===this.stamp.length&&stamp.every((v,i)=>v===this.stamp[i]))return;
    this.dirty=true;this.stamp=stamp;this.x=x0;this.y=y0;
    this.data.fill(0);
    for(let k=0;k<stamp.length;k+=3) {
      const x=stamp[k],y=stamp[k+1],strength=stamp[k+2];
      for(let j=Math.max(1,Math.floor(y-5));j<=Math.min(n-2,y+5);j++){
        for(let i=Math.max(1,Math.floor(x-5));i<=Math.min(n-2,x+5);i++){
          const d2=(i+.5-x)**2+(j+.5-y)**2;
          const tone=255*strength*(.58*Math.exp(-d2/1.6)+.42*Math.exp(-d2/8.2));
          const at=(j*n+i)*4;
          this.data[at]=Math.max(this.data[at],Math.round(tone));
        }
      }
    }
  }
}

export class TerminalInterior {
  constructor(C, scene, {layout, floor, kit, createCanvas, near = 1, onReady}) {
    Object.assign(this, {C, scene, near, onReady});
    const frame = layout.frame;
    this.plan = interiorPlacements(layout);
    if (!this.plan) throw Error('No terminal plan');
    this.show = true; this.ready = false; this.commands = [];
    this.modelMatrix = C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(frame.longitude, frame.latitude, floor));
    this.toLocal = C.Matrix4.inverseTransformation(this.modelMatrix, new C.Matrix4());
    this.canvas = createCanvas(ATLAS_W, ATLAS_H);
    this.canvas.width = ATLAS_W; this.canvas.height = ATLAS_H;
    this.paintSigns();
    this.climate = surfaceWeather(C, scene);
    this.contacts = new FloorContacts();
    this.screenDoors = new C.Cartesian3(); this.liftDoor = new C.Cartesian3();
    void this.prepare(kit);
  }
  async prepare(kit) {
    try {
      // Kit decoded. Reserve the last part for the floor and the first draw.
      this.progress = .1;
      const made = await assemble(kit, this.plan, {cancelled: () => this.gone,
        onProgress: (count, total) => {this.progress = .1 + .8 * count / total;}});
      if (this.gone || !made) return;
      this.map = staticFloor(this.scene, this.plan);
      this.progress = .95;
      this.made = made;
      this.scene.requestRender?.();
    } catch (error) {this.failed = true; console.warn('Terminal interior unavailable', error);}
  }
  paintSigns() {
    const ink = this.canvas.getContext('2d');
    if (!ink) return;
    ink.fillStyle = '#0b1418'; ink.fillRect(0, 0, ATLAS_W, ATLAS_H);
    this.plan.signs.forEach((look, index) => paintSign(ink, look, signCell(index)));
    this.fresh = true;
  }
  /** Put the schedule on the board and the flight on each gate's sign. */
  tell(board, gates = new Map()) {
    const ink = this.canvas.getContext('2d');
    if (!ink) return;
    if (board) ink.drawImage(board, 0, 0, BOARD_W, BOARD_H);
    this.plan.signs.forEach((look, index) => {
      if (!look.key.startsWith('gate:')) return;
      const gate = look.key.slice(5), said = gates.get(gate);
      paintSign(ink, {...look, text: said ? said.replace(`${gate} `, '') : look.text}, signCell(index));
    });
    this.fresh = true;
    this.scene.requestRender?.();
  }
  upload(context) {
    const {C, made, map} = this, own = this.own = [];
    const keep = thing => {own.push(thing); return thing;};
    const sampler = mip => new C.Sampler({wrapS: C.TextureWrap.CLAMP_TO_EDGE, wrapT: C.TextureWrap.CLAMP_TO_EDGE,
      minificationFilter: mip ? C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR : C.TextureMinificationFilter.LINEAR,
      magnificationFilter: C.TextureMagnificationFilter.LINEAR, maximumAnisotropy: mip ? 4 : 1});
    this.atlas = keep(new C.Texture({context, source: this.canvas, pixelFormat: C.PixelFormat.RGBA, sampler: sampler(true)}));
    this.atlas.generateMipmap(); this.fresh = false;
    this.floorTexture = keep(new C.Texture({context, width: map.size, height: map.size, pixelFormat: C.PixelFormat.RGBA,
      pixelDatatype: C.PixelDatatype.UNSIGNED_BYTE, source: {width: map.size, height: map.size, arrayBufferView: map.data}, flipY: false, sampler: sampler(false)}));
    this.contactTexture = keep(new C.Texture({context, source: this.contacts.source, flipY: false,
      pixelFormat: C.PixelFormat.RGBA, pixelDatatype: C.PixelDatatype.UNSIGNED_BYTE, sampler: sampler(false)}));
    this.patch = new C.Cartesian3();
    const program = keep(C.ShaderProgram.fromCache({context, attributeLocations: {position: 0, normalShade: 1, paint: 2, sheet: 3},
      vertexShaderSource: new C.ShaderSource({sources: [VERTEX]}), fragmentShaderSource: new C.ShaderSource({sources: [FRAGMENT]})}));
    const {along, across, middle, ring} = this.plan;
    const frame = new C.Cartesian4(map.low[0], map.low[1], map.span, 0), line = new C.Cartesian3(along[0], along[1], dot(middle, across));
    const uniformMap = {u_atlas: () => this.atlas, u_floor: () => this.floorTexture, u_frame: () => frame, u_line: () => line, u_climate: () => this.climate,
      u_contact: () => this.contactTexture, u_patch: () => this.patch,
      u_gates: () => this.screenDoors, u_lift: () => this.liftDoor};
    const centre = C.Matrix4.multiplyByPoint(this.modelMatrix, new C.Cartesian3(middle[0], middle[1], 0), new C.Cartesian3());
    const bounds = new C.BoundingSphere(centre, 6 + Math.max(...ring.map(p => Math.hypot(p[0] - middle[0], p[1] - middle[1]))));
    for (const kind of ['solid', 'clear']) {
      const part = made[kind];
      if (!part.at) continue;
      let most = 0;
      for (let k = 0; k < part.pieces.length; k += 9) most += Math.max(part.pieces[k + 6], part.pieces[k + 8]);
      part.chosen = new Uint32Array(most);
      const corners = C.Buffer.createVertexBuffer({context, typedArray: new Uint8Array(part.corners), usage: C.BufferUsage.STATIC_DRAW});
      const faces = C.Buffer.createIndexBuffer({context, sizeInBytes: most * 4, usage: C.BufferUsage.DYNAMIC_DRAW, indexDatatype: C.IndexDatatype.UNSIGNED_INT});
      const attribute = (index, count, type, offset, normalize) => ({index, vertexBuffer: corners, componentsPerAttribute: count,
        componentDatatype: type, normalize, offsetInBytes: offset, strideInBytes: CORNER_BYTES});
      const array = keep(new C.VertexArray({context, indexBuffer: faces, attributes: [attribute(0, 3, C.ComponentDatatype.FLOAT, 0, false),
        attribute(1, 4, C.ComponentDatatype.BYTE, 12, true), attribute(2, 4, C.ComponentDatatype.UNSIGNED_BYTE, 16, true),
        attribute(3, 2, C.ComponentDatatype.UNSIGNED_SHORT, 20, true)]}));
      const clear = kind === 'clear';
      const command = new C.DrawCommand({owner: this, vertexArray: array, shaderProgram: program, uniformMap, modelMatrix: this.modelMatrix,
        boundingVolume: bounds, primitiveType: C.PrimitiveType.TRIANGLES, count: 0, pass: clear ? C.Pass.TRANSLUCENT : C.Pass.OPAQUE,
        renderState: C.RenderState.fromCache({cull: {enabled: !clear, face: C.CullFace.BACK}, depthTest: {enabled: true}, depthMask: !clear,
          ...(clear ? {blending: C.BlendingState.ALPHA_BLEND} : {})})});
      this.commands.push({command, part, faces});
      part.corners = part.place = part.signed = part.byte = part.short = null;        // on the card now
    }
  }
  update(frameState) {
    if (!this.show || this.gone || this.failed || !this.made || !frameState.passes.render) return;
    if (frameState.mode !== undefined && this.C.SceneMode && frameState.mode !== this.C.SceneMode.SCENE3D) return;
    try {
      if (!this.commands.length) this.upload(frameState.context);
      if (this.contacts.dirty) {
        const {source,x,y,size}=this.contacts;
        this.contactTexture.copyFrom({source});
        this.C.Cartesian3.fromElements(x/6.25,y/6.25,6.25/size,this.patch);
        this.contacts.dirty=false;
      }
      if (this.fresh) {this.atlas.copyFrom({source: this.canvas}); this.atlas.generateMipmap(); this.fresh = false;}
      const eye = this.C.Matrix4.multiplyByPoint(this.toLocal, frameState.camera.positionWC, this.eye ??= new this.C.Cartesian3());
      const view = roomView(eye, frameState, this.modelMatrix, this.stood);
      if (view !== this.stood) {
        this.stood = view;
        for (const {command, part, faces} of this.commands) {
          command.count = choose(part, eye.x, eye.y, part.chosen, this.near, view);
          if (command.count) faces.copyFromArrayView(part.chosen.subarray(0, command.count), 0);
        }
      }
    } catch (error) {this.failed = true; console.warn('Terminal interior not drawn', error); return;}
    for (const {command} of this.commands) if (command.count) frameState.commandList.push(command);
    if (!this.ready) {this.ready = true; const tell = this.onReady; frameState.afterRender?.push?.(() => {tell?.(); return true;});}
  }
  isDestroyed() {return Boolean(this.gone);}
  destroy() {
    this.gone = true;
    for (const thing of this.own ?? []) thing.destroy?.();
    this.own = this.commands = []; this.made = this.map = null;
    return undefined;
  }
}
