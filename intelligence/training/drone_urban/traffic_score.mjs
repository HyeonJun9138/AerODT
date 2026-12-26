// Scores what the reality view's map drew (`traffic_replay.mjs`) against the simulator's own objects recorded on
// the same flight: how many of the nearby objects are on the map, how many drawn objects are real, how often one
// object changes its drawn identity, how far and how unsteadily it is drawn, whether it faces its true way, and
// whether drawn bodies lie in one another where the true ones do not.
//
//   node intelligence/training/drone_urban/traffic_score.mjs --recording <camera.jsonl> --drawn <drawn.jsonl> [--output <scores.json>] [--range 35]
//     [--contacts <pairs.jsonl>] [--ghosts <ghosts.jsonl>] [--switches <switches.jsonl>]
//
// --switches writes every change of an object's drawn identity: how long the old drawing had been away, how old the
// new one is, and what became of the old one (`gone`, drawn for another object, or drawn for nothing).
// --contacts writes every drawn pair that lies in one another while the true pair lies apart, or of which one
// is of nothing, one line each. --ghosts writes every drawing of nothing at every paint, with the true object
// nearest to it.
// Several flights are scored as one when both lists are given with commas, in the same order.
// Every figure is taken at the paints, against the truth interpolated to the time the map says it shows.
// `error_now_m` is the same drawing against the truth at the moment of the paint itself: what an operator
// comparing the map with the street would see.
// A heading is scored for its error and for how it holds: `unsteady_deg` is what is left of the heading error
// after its own half-second average is taken away, `wander_dps` how far the drawn heading turns in a second
// that the true one does not, each also for the paints where the object is going, slow or standing, and turning.
// --headings writes the drawn and the true heading of every paired object at every paint, one line each.
import fs from 'node:fs';
import readline from 'node:readline';
import {pathToFileURL} from 'node:url';
import {leastCostAssignment as assign} from '../../../visualization/web/least_cost_assignment.js';

const LABEL = {person: 1, car: 2, bird: 3, bicycle: 9, scooter: 10, van: 11, bus: 12, drone: 13, child: 15, parked: 2};
// Which drawn classes may stand for which true ones, and how far apart they may be drawn and still be the same object.
const FAMILY = new Map([[2, 'vehicle'], [11, 'vehicle'], [12, 'vehicle'], [1, 'people'], [15, 'people'], [9, 'people'], [10, 'people'], [3, 'bird'], [13, 'drone']]);
const GATE = {vehicle: 4, people: 1.5, bird: 4, drone: 4};
// An object keeps the drawing it was paired with only while that drawing stays this close; beyond it the pairing is made afresh.
const HOLD = {vehicle: 2.5, people: 1.0, bird: 3, drone: 3};
const GROUP = {car: 'vehicle', van: 'vehicle', bus: 'vehicle', parked: 'parked', person: 'person', child: 'person', bicycle: 'rider', scooter: 'rider', bird: 'bird', drone: 'drone'};
const HEADED = new Set(['vehicle', 'parked', 'rider', 'person']);
const SHOWN = .3, WINDOW = 15, SEPARATOR = '|';
// The ground a body covers, [length, width] in metres: the map's own models (camera_vehicle_fit.js, traffic_fusion.js).
const FOOT = new Map([[2, [4.91, 2.10]], [11, [5.95, 2.46]], [12, [12.40, 2.89]], [1, [.45, .52]], [15, [.37, .39]], [9, [1.94, .68]], [10, [1.25, .58]]]);
// A drawn pair counts as lying in one another from this depth [m]; a true pair lying apart by less is not asked.
const DEEP = .05, PAIR = {vehicle: 'v', people: 'p'};
// How two bodies lie to one another: positive is the depth they share, negative the clear ground between them
// (exact where they face one another squarely, a lower bound across a corner).
function shared(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  let least = Infinity;
  for (const body of [a, b]) {
    const fx = Math.sin(body.heading), fz = -Math.cos(body.heading);
    for (const [ux, uz] of [[fx, fz], [-fz, fx]]) {
      let reach = 0;
      for (const other of [a, b]) {
        const ox = Math.sin(other.heading), oz = -Math.cos(other.heading);
        reach += .5 * other.length * Math.abs(ux * ox + uz * oz) + .5 * other.width * Math.abs(-ux * oz + uz * ox);
      }
      least = Math.min(least, reach - Math.abs(dx * ux + dz * uz));
    }
  }
  return least;
}
// A body drawn without a heading is asked for a square of its narrower side only.
const footprint = (label, x, z, heading) => {
  const [length, width] = FOOT.get(label), side = Math.min(length, width);
  return heading == null ? {x, z, heading: 0, length: side, width: side} : {x, z, heading: heading * Math.PI / 180, length, width};
};
const turn = (from, to) => ((to - from + 540) % 360) - 180;
const quantile = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null;
const round = (value, digits = 2) => value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));

// The tallies of one or several flights.
export class TrafficScore {
  constructor(range = 35) {
    this.range = range; this.groups = {}; this.families = {};
    this.totals = {paints: 0, drawn: 0, drawnMatched: 0, ghosts: 0, lag: 0};
    this.contact = {paints: 0, false: 0, ghost: 0, real: 0, by: {}, depths: [], gaps: [], near: 0, touching: 0};
  }
  group(name) {
    return this.groups[name] ??= {truth: 0, matched: 0, switches: 0, breaks: 0, wrongClass: 0, errors: [], nowErrors: [], steps: [], residual: 0, residualCount: 0,
      jitter: 0, jitterCount: 0, headed: 0, axisOnly: 0, headingErrors: [], flips: 0, ids: new Map(), turns: {}};
  }
  // How a heading holds, for the paints of one state of the true object (all, going, slow, turning).
  turns(g, state) {return g.turns[state] ??= {errors: [], residual: 0, residualCount: 0, wander: 0, paints: 0};}
  // One stretch of heading errors of one drawing, followed the short way round from paint to paint.
  closeHeading(run, g) {
    const h = run.h, states = run.hs;
    run.h = []; run.hs = [];
    if (!h || h.length < 2) return;
    const half = Math.floor(WINDOW / 2);
    for (let i = 0; i < h.length; i++) {
      for (const state of ['all', states[i]]) {
        const t = this.turns(g, state);
        if (i) {t.wander += Math.abs(h[i] - h[i - 1]); t.paints++;}
        if (h.length >= 20 && i >= half && i < h.length - half) {
          let mean = 0;
          for (let k = i - half; k <= i + half; k++) mean += h[k];
          t.residual += (h[i] - mean / WINDOW) ** 2; t.residualCount++;
        }
      }
    }
  }
  family(name) {return this.families[name] ??= {drawn: 0, matched: 0};}
  // Unsteadiness: what is left of the drawing error after its own half-second average is taken away.
  close(run, g) {
    this.closeHeading(run, g);
    if (run.e.length < 20) return;
    const half = Math.floor(WINDOW / 2);
    for (let i = half; i < run.e.length - half; i++) {
      let mx = 0, mz = 0;
      for (let k = i - half; k <= i + half; k++) {mx += run.e[k][0]; mz += run.e[k][1];}
      g.residual += (run.e[i][0] - mx / WINDOW) ** 2 + (run.e[i][1] - mz / WINDOW) ** 2;
      g.residualCount++;
    }
    // Jitter: how much the drawing error bends from one paint to the next (its second difference).
    for (let i = 1; i < run.e.length - 1; i++) {
      g.jitter += (run.e[i + 1][0] - 2 * run.e[i][0] + run.e[i - 1][0]) ** 2 + (run.e[i + 1][1] - 2 * run.e[i][1] + run.e[i - 1][1]) ** 2;
      g.jitterCount++;
    }
  }
  async flight(recording, drawnFile, name) {
    // The simulator's objects on each exposure: [id, kind, east, south, height, heading].
    const truth = [];
    for await (const line of readline.createInterface({input: fs.createReadStream(recording)})) {
      const row = JSON.parse(line);
      if (!row.detections || !row.pose || !row.objects) continue;
      const own = row.truthPose ? [row.truthPose.east_m, -row.truthPose.north_m] : row.own;
      truth.push({time: row.pose.time_s, own, objects: new Map(row.objects.map(o => [o[0], o]))});
    }
    if (!truth.length) throw new Error('the recording carries no truth: ' + recording);
    const lookup = () => {let cursor = 0; return time => {
      while (cursor + 1 < truth.length && truth[cursor + 1].time <= time) cursor++;
      while (cursor > 0 && truth[cursor].time > time) cursor--;
      const a = truth[cursor], b = truth[cursor + 1];
      if (time < a.time - .05 || !b && time > a.time + .05) return null;
      const f = b && b.time > a.time ? Math.max(0, Math.min(1, (time - a.time) / (b.time - a.time))) : 0;
      const mix = (x, y) => x + f * (y - x);
      const objects = [], span = b ? b.time - a.time : 0;
      for (const [id, p] of a.objects) {
        const q = b?.objects.get(id) ?? p;
        objects.push({id, kind: p[1], x: mix(p[2], q[2]), z: mix(p[3], q[3]), y: mix(p[4], q[4]), heading: p[5] + f * turn(p[5], q[5]),
          // How fast it goes and turns between the two exposures round this moment.
          speed: span > 0 ? Math.hypot(q[2] - p[2], q[3] - p[3]) / span : 0, turning: span > 0 ? turn(p[5], q[5]) / span : 0});
      }
      return {own: b ? [mix(a.own[0], b.own[0]), mix(a.own[1], b.own[1])] : a.own, objects};
    };};
    const truthAt = lookup(), truthNow = lookup();
    const kinds = new Map();
    for (const row of truth) for (const [id, o] of row.objects) kinds.set(id, o[1]);
    const last = new Map();      // truth id -> {key, time, matchedNow}
    const born = new Map();      // drawn key -> the paint it was first drawn at (for --switches)
    const series = new Map();    // truth id and drawn key -> the run of errors being gathered
    const {totals, range, contact} = this;
    for await (const line of readline.createInterface({input: fs.createReadStream(drawnFile)})) {
      const frame = JSON.parse(line), showing = frame.t, now = truthAt(showing);
      if (!now) continue;
      const present = new Map((truthNow(frame.wall)?.objects ?? []).map(o => [o.id, o]));
      totals.paints++;
      totals.lag += frame.wall - showing;
      const [ox, oz] = now.own;
      const near = now.objects.map(o => ({...o, range: Math.hypot(o.x - ox, o.z - oz), family: FAMILY.get(LABEL[o.kind])})).filter(o => o.family && o.range <= range + 10);
      const shown = frame.items.filter(i => FAMILY.has(i[1]) && i[6] >= SHOWN)
        .map(i => ({key: i[0], label: i[1], x: i[2], z: i[4], heading: i[5], boxed: i[7], family: FAMILY.get(i[1]), range: Math.hypot(i[2] - ox, i[4] - oz)}));
      if (this.switches) for (const item of shown) if (!born.has(item.key)) born.set(item.key, frame.t);
      const pairOf = new Map(), taken = new Set();
      for (const familyName of Object.keys(GATE)) {
        const objects = near.filter(o => o.family === familyName), items = shown.filter(i => i.family === familyName);
        // An object keeps the drawing it had while that drawing is still within reach; the rest are paired at least cost.
        for (const o of objects) {
          const before = last.get(o.id), item = before && items.find(i => i.key === before.key && !taken.has(i.key));
          if (item && Math.hypot(item.x - o.x, item.z - o.z) <= HOLD[familyName]) {pairOf.set(o.id, item); taken.add(item.key);}
        }
        const freeObjects = objects.filter(o => !pairOf.has(o.id)), freeItems = items.filter(i => !taken.has(i.key));
        const costs = freeObjects.map(o => freeItems.map(i => {const d = Math.hypot(i.x - o.x, i.z - o.z); return d <= GATE[familyName] ? d : Infinity;}));
        for (const [r, c] of assign(costs)) {pairOf.set(freeObjects[r].id, freeItems[c]); taken.add(freeItems[c].key);}
      }
      const insideTruth = new Set(near.filter(o => o.range <= range).map(o => o.id));
      const matchedKeys = new Map([...pairOf].map(([id, item]) => [item.key, id]));
      // Bodies drawn in one another. Each drawn body on the ground, with the true object it stands for.
      const truthOf = new Map(near.map(o => [o.id, o]));
      const bodies = shown.filter(item => PAIR[item.family] && item.range <= range + 10).map(item => {
        const o = truthOf.get(matchedKeys.get(item.key));
        return {item, drawn: footprint(item.label, item.x, item.z, item.heading), truth: o && footprint(LABEL[o.kind], o.x, o.z, o.heading), inside: item.range <= range};
      });
      let lying = false;
      for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        if (!a.inside && !b.inside || Math.hypot(a.drawn.x - b.drawn.x, a.drawn.z - b.drawn.z) > .5 * (a.drawn.length + b.drawn.length) + 6) continue;
        const depth = shared(a.drawn, b.drawn), apart = a.truth && b.truth ? -shared(a.truth, b.truth) : null;
        const both = a.item.family === 'vehicle' && b.item.family === 'vehicle';
        // Two vehicles truly within five metres of one another: how far off the ground drawn between them is.
        if (both && apart != null && apart > 0 && apart < 5) {contact.near++; contact.gaps.push(-depth - apart); if (depth > -DEEP) contact.touching++;}
        if (depth < DEEP) continue;
        const told = body => {
          const o = truthOf.get(matchedKeys.get(body.item.key));
          return {key: body.item.key, label: body.item.label, x: body.item.x, z: body.item.z, heading: body.item.heading, range: round(body.item.range, 1),
            ...(o ? {id: o.id, kind: o.kind, truth: [round(o.x), round(o.z), round(o.heading, 1)]} : {})};
        };
        if (apart == null) {contact.ghost++; this.contacts?.push({flight: name, t: frame.t, depth: round(depth), apart: null, pair: [a, b].map(told)});}
        else if (apart < .02) contact.real++;
        else {
          const kind = [PAIR[a.item.family], PAIR[b.item.family]].sort().reverse().join('');
          contact.false++; contact.by[kind] = (contact.by[kind] ?? 0) + 1; contact.depths.push(depth); lying = true;
          this.contacts?.push({flight: name, t: frame.t, depth: round(depth), apart: round(apart), pair: [a, b].map(told)});
        }
      }
      if (lying) contact.paints++;
      for (const item of shown) {
        const id = matchedKeys.get(item.key);
        if (id != null && !insideTruth.has(id)) continue;          // stands for an object beyond the scored range
        if (id == null && item.range > range) continue;
        totals.drawn++; this.family(item.family).drawn++;
        if (id != null) {totals.drawnMatched++; this.family(item.family).matched++;} else {
          totals.ghosts++;
          if (this.ghosts) {
            let nearest = null, least = Infinity;
            for (const o of now.objects) {const d = Math.hypot(o.x - item.x, o.z - item.z); if (d < least) {least = d; nearest = o;}}
            this.ghosts.push({flight: name, t: frame.t, key: item.key, label: item.label, range: round(item.range, 1), x: item.x, z: item.z,
              nearest: nearest && {id: nearest.id, kind: nearest.kind, apart: round(least), drawn: matchedKeys.size && [...pairOf].some(([oid]) => oid === nearest.id)}});
          }
        }
      }
      for (const o of near) {
        if (o.range > range) continue;
        const g = this.group(GROUP[o.kind]), item = pairOf.get(o.id), before = last.get(o.id);
        g.truth++;
        if (!item) {
          if (before?.matchedNow) {g.breaks++; before.matchedNow = false;}
          continue;
        }
        g.matched++;
        const whole = name + SEPARATOR + o.id;
        g.ids.set(whole, (g.ids.get(whole) ?? new Set()).add(item.key));
        if (before && before.key !== item.key && frame.t - before.time <= 3) {
          g.switches++;
          if (this.switches) {
            // What became of the drawing the object had: gone, drawn for another object, or drawn for nothing.
            const old = shown.find(i => i.key === before.key), other = old && matchedKeys.get(old.key);
            this.switches.push({flight: name, t: round(frame.t), id: o.id, kind: o.kind, range: round(o.range, 1), speed: round(o.speed, 1),
              from: before.key, to: item.key, gap_s: round(frame.t - before.time), to_age_s: round(frame.t - (born.get(item.key) ?? frame.t)),
              from_now: !old ? 'gone' : other != null ? 'other' : 'nothing', ...(old ? {from_apart_m: round(Math.hypot(old.x - o.x, old.z - o.z), 1)} : {}),
              ...(other != null ? {other_kind: kinds.get(other), other_apart_m: round(Math.hypot(truthOf.get(other).x - o.x, truthOf.get(other).z - o.z), 1)} : {})});
          }
        }
        last.set(o.id, {key: item.key, time: frame.t, matchedNow: true});
        if (item.label !== LABEL[o.kind]) g.wrongClass++;
        const e = [item.x - o.x, item.z - o.z];
        g.errors.push(Math.hypot(...e));
        const on = present.get(o.id);
        if (on) g.nowErrors.push(Math.hypot(item.x - on.x, item.z - on.z));
        const tag = o.id + SEPARATOR + item.key;
        let run = series.get(tag);
        if (!run || frame.t - run.time > .1) {if (run) this.close(run, g); run = {e: [], h: [], hs: [], time: frame.t, heading: null, kind: o.kind}; series.set(tag, run);}
        if (run.e.length) g.steps.push(Math.hypot(e[0] - run.e.at(-1)[0], e[1] - run.e.at(-1)[1]));
        run.e.push(e); run.time = frame.t;
        if (HEADED.has(GROUP[o.kind])) {
          if (item.heading == null) {this.closeHeading(run, g); run.heading = null;}
          else {
            // A box shows only its long axis; a model shows which end leads.
            const signed = item.boxed ? ((turn(o.heading, item.heading) + 270) % 180) - 90 : turn(o.heading, item.heading);
            const error = Math.abs(signed);
            if (item.boxed) g.axisOnly++; else g.headed++;
            g.headingErrors.push(error);
            if (run.heading != null && Math.abs(error - run.heading) > 90) g.flips++;
            run.heading = error;
            // Going, slow or standing, or turning: by the true object's own motion.
            const people = FAMILY.get(LABEL[o.kind]) === 'people';
            const state = Math.abs(o.turning) >= 8 ? 'turning' : o.speed >= (people ? .6 : 1.5) ? 'going' : 'slow';
            this.turns(g, 'all').errors.push(error); this.turns(g, state).errors.push(error);
            const period = item.boxed ? 180 : 360;
            let step = run.h.length ? signed - run.signed : 0;
            step = ((step % period) + period + period / 2) % period - period / 2;
            // Turned round from one paint to the next: counted as a flip above, and the stretch begins again.
            if (Math.abs(step) > period / 4) this.closeHeading(run, g);
            run.h.push(run.h.length ? run.h.at(-1) + step : signed); run.hs.push(state); run.signed = signed;
            this.headings?.push({flight: name, t: frame.t, id: o.id, kind: o.kind, key: item.key, range: round(o.range, 1), speed: round(o.speed), turning: round(o.turning, 1),
              truth: round(o.heading, 1), drawn: item.heading, error: round(signed, 1), boxed: item.boxed ? 1 : 0, state});
          }
        }
      }
    }
    for (const run of series.values()) this.close(run, this.group(GROUP[run.kind]));
  }
  report() {
    const {totals, contact} = this;
    const depths = contact.depths.sort((a, b) => a - b), gaps = contact.gaps.map(Math.abs).sort((a, b) => a - b);
    const report = {range_m: this.range, paints: totals.paints, display_lag_s: round(totals.lag / Math.max(1, totals.paints), 3),
      precision: round(totals.drawnMatched / Math.max(1, totals.drawn), 3), ghosts_per_paint: round(totals.ghosts / Math.max(1, totals.paints), 2),
      // Drawn bodies lying in one another: pairs whose true objects lie apart (`false`, by kind: vv two vehicles,
      // vp a vehicle and a person or rider, pp two of those), pairs with something that is not there (`ghost`),
      // and for vehicles truly within five metres the error of the ground drawn between them.
      contact: {paints_with_false_overlap: round(contact.paints / Math.max(1, totals.paints), 3),
        false_overlaps_per_paint: round(contact.false / Math.max(1, totals.paints), 3), by: Object.fromEntries(Object.entries(contact.by).map(([kind, n]) => [kind, round(n / Math.max(1, totals.paints), 3)])),
        ghost_overlaps_per_paint: round(contact.ghost / Math.max(1, totals.paints), 3), true_overlaps_per_paint: round(contact.real / Math.max(1, totals.paints), 3),
        depth_cm: {median: round(100 * (quantile(depths, .5) ?? NaN), 0), p95: round(100 * (quantile(depths, .95) ?? NaN), 0)},
        near_vehicle_pairs_per_paint: round(contact.near / Math.max(1, totals.paints), 2), drawn_touching: round(contact.touching / Math.max(1, contact.near), 3),
        gap_error_m: {median: round(quantile(gaps, .5)), p90: round(quantile(gaps, .9))}},
      drawn_by_family: Object.fromEntries(Object.entries(this.families).map(([name, f]) => [name, {drawn: f.drawn, real: round(f.matched / Math.max(1, f.drawn), 3)}])),
      groups: {}};
    for (const [name, g] of Object.entries(this.groups)) {
      const errors = g.errors.sort((a, b) => a - b), steps = g.steps.sort((a, b) => a - b), headings = g.headingErrors.sort((a, b) => a - b);
      const nowErrors = g.nowErrors.sort((a, b) => a - b);
      const seconds = g.matched / 30;
      report.groups[name] = {
        truth: g.truth, shown: round(g.matched / Math.max(1, g.truth), 3),
        identity_switches: g.switches, switches_per_minute: round(60 * g.switches / Math.max(1e-9, seconds), 2), breaks: g.breaks,
        identities_per_object: round([...g.ids.values()].reduce((sum, ids) => sum + ids.size, 0) / Math.max(1, g.ids.size), 2),
        wrong_class: round(g.wrongClass / Math.max(1, g.matched), 3),
        error_m: {median: round(quantile(errors, .5)), p95: round(quantile(errors, .95))},
        error_now_m: {median: round(quantile(nowErrors, .5)), p95: round(quantile(nowErrors, .95))},
        unsteady_cm: round(100 * Math.sqrt(g.residual / Math.max(1, g.residualCount)), 1),
        jitter_cm: round(100 * Math.sqrt(g.jitter / Math.max(1, g.jitterCount)), 2),
        step_cm_p95: round(100 * (quantile(steps, .95) ?? NaN), 1),
        ...(HEADED.has(name) ? {heading: {with_nose: round(g.headed / Math.max(1, g.matched), 3), axis_only: round(g.axisOnly / Math.max(1, g.matched), 3),
          median_deg: round(quantile(headings, .5), 1), p90_deg: round(quantile(headings, .9), 1),
          over_30: round(headings.filter(h => h > 30).length / Math.max(1, headings.length), 3),
          reversed: round(headings.filter(h => h > 150).length / Math.max(1, headings.length), 3),
          flips_per_minute: round(60 * g.flips / Math.max(1e-9, seconds), 2),
          ...Object.fromEntries(Object.entries(g.turns).map(([state, t]) => {
            const sorted = t.errors.sort((a, b) => a - b);
            const figures = {paints: sorted.length, median_deg: round(quantile(sorted, .5), 1), p90_deg: round(quantile(sorted, .9), 1),
              over_15: round(sorted.filter(h => h > 15).length / Math.max(1, sorted.length), 3),
              unsteady_deg: round(Math.sqrt(t.residual / Math.max(1, t.residualCount)), 2), wander_dps: round(30 * t.wander / Math.max(1, t.paints), 1)};
            return state === 'all' ? [['unsteady_deg', figures.unsteady_deg], ['wander_dps', figures.wander_dps], ['over_15', figures.over_15]] : [[state, figures]];
          }).flat())}} : {}),
      };
    }
    return report;
  }
}

export function summary(title, report) {
  const line = (name, g) => `${name.padEnd(8)} shown ${String(g.shown).padEnd(6)} switches/min ${String(g.switches_per_minute).padEnd(7)} ids/object ${String(g.identities_per_object).padEnd(6)}` +
    ` wrong class ${String(g.wrong_class).padEnd(6)} error ${g.error_m.median}/${g.error_m.p95} m  now ${g.error_now_m.median}/${g.error_now_m.p95} m  unsteady ${g.unsteady_cm} cm  jitter ${g.jitter_cm} cm  step p95 ${g.step_cm_p95} cm` +
    (g.heading ? `  heading med ${g.heading.median_deg} p90 ${g.heading.p90_deg} >30 ${g.heading.over_30} reversed ${g.heading.reversed} flips/min ${g.heading.flips_per_minute}` +
      ` unsteady ${g.heading.unsteady_deg} deg wander ${g.heading.wander_dps} deg/s` : '');
  const c = report.contact;
  const rows = [`${title}: ${report.paints} paints, lag ${report.display_lag_s} s, precision ${report.precision}, ghosts/paint ${report.ghosts_per_paint}`,
    `  contact  false overlaps/paint ${c.false_overlaps_per_paint} (${Object.entries(c.by).map(([kind, n]) => kind + ' ' + n).join(', ')}) in ${c.paints_with_false_overlap} of paints, depth ${c.depth_cm.median}/${c.depth_cm.p95} cm,` +
    ` with ghosts ${c.ghost_overlaps_per_paint}, true ${c.true_overlaps_per_paint}; near vehicle pairs drawn touching ${c.drawn_touching}, gap error ${c.gap_error_m.median}/${c.gap_error_m.p90} m`];
  for (const name of ['vehicle', 'parked', 'person', 'rider', 'bird', 'drone']) if (report.groups[name]) rows.push('  ' + line(name, report.groups[name]));
  return rows.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = {range: '35'};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i] ?? true;
  if (!args.recording || !args.drawn) throw new Error('usage: traffic_score.mjs --recording <camera.jsonl> --drawn <drawn.jsonl> [--output <scores.json>] [--range 35] [--headings <file>]');
  const recordings = String(args.recording).split(','), drawnFiles = String(args.drawn).split(',');
  if (recordings.length !== drawnFiles.length) throw new Error('as many drawn files as recordings are needed');
  const score = new TrafficScore(Number(args.range));
  if (args.contacts) score.contacts = [];
  if (args.ghosts) score.ghosts = [];
  if (args.headings) score.headings = [];
  if (args.switches) score.switches = [];
  for (const [index, recording] of recordings.entries()) await score.flight(recording, drawnFiles[index], String(index));
  if (args.switches) fs.writeFileSync(String(args.switches), score.switches.map(row => JSON.stringify(row) + String.fromCharCode(10)).join(''));
  if (args.headings) fs.writeFileSync(String(args.headings), score.headings.map(row => JSON.stringify(row) + String.fromCharCode(10)).join(''));
  if (args.contacts) fs.writeFileSync(String(args.contacts), score.contacts.map(row => JSON.stringify(row) + String.fromCharCode(10)).join(''));
  if (args.ghosts) fs.writeFileSync(String(args.ghosts), score.ghosts.map(row => JSON.stringify(row) + String.fromCharCode(10)).join(''));
  const report = {recordings, drawn: drawnFiles, ...score.report()};
  if (args.output) fs.writeFileSync(args.output, JSON.stringify(report, null, 1) + '\n');
  console.log(summary(drawnFiles.join(', '), report));
}
