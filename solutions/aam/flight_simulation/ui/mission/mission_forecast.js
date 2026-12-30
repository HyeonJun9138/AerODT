// What a planned flight will be: how far, how long, how much of its battery, and how high it is on the way.
// The plan itself (POST /api/simulation/plans/preview) times every leg as distance over the speed of its profile. An
// aircraft also gathers speed, turns its rotors and slows down in turns, and takes about four tenths longer. So the stages
// in the air take the times this program's own flight models needed for them: every pair of vertiports was flown once with
// each of them (flown_times.json, tools/measure_flight_times.py). A pair whose route was changed since is timed by a rule
// fitted to those flights. The energy is the same as the flight's own: the power of each stage over its time.
import {roundCorners} from '../../../../../platform/web/flight_plan.js';

export const AIR_STAGES = ['takeoff', 'climb', 'cruise', 'descent', 'landing'];
const finite = Number.isFinite, degrees = 180 / Math.PI;
const heading = ([ax, ay], [bx, by]) => Math.atan2((bx - ax) * Math.cos(ay / degrees), by - ay);
const between = (a, b) => Math.abs((b - a + 3 * Math.PI) % (2 * Math.PI) - Math.PI) * degrees;
function corners(path = []) {
  const points = path.filter((point, i) => !i || Math.hypot((point[0] - path[i - 1][0]) * 88500, (point[1] - path[i - 1][1]) * 111200) > 5);
  return points.slice(1).map((point, i) => heading(points[i], point));
}
// What the times of a route follow: its lengths, its turns, and the heights it climbs and sinks through.
export function routeShape(plan) {
  const leg = stage => plan.legs.find(one => one.stage === stage), path = stage => leg(stage)?.path ?? [];
  if (!AIR_STAGES.every(stage => path(stage).length > 1)) return null;
  const climb = corners(path('climb')), cruise = corners(path('cruise')), descent = corners(path('descent')), turns = cruise.slice(1).map((next, i) => between(cruise[i], next));
  if (!climb.length || !cruise.length || !descent.length) return null;
  const top = path('cruise')[0][2];
  return {d: leg('cruise').distance_m, dc: leg('climb').distance_m, dd: leg('descent').distance_m, turn: turns.reduce((sum, value) => sum + value, 0), n: turns.length,
    first: between(climb.at(-1), cruise[0]), last: between(cruise.at(-1), descent[0]), hc: top - path('climb')[0][2], hd: top - path('descent').at(-1)[2],
    hu: path('takeoff').at(-1)[2] - path('takeoff')[0][2], hl: path('landing')[0][2] - path('landing').at(-1)[2]};
}
// Seconds of each stage in the air, or null where nothing is known of the flight model.
export function flownTimes(plan, dynamics, table) {
  const model = table?.models?.[dynamics];
  if (!model) return null;
  const pair = plan.departure?.vertiport + ' ' + plan.arrival?.vertiport, shape = routeShape(plan), known = model.pairs[pair];
  if (!shape) return null;
  if (known && Math.abs(known[0] - shape.d) < Math.max(20, shape.d * .002)) return AIR_STAGES.map((_, i) => known[i + 1]);
  return AIR_STAGES.map(stage => Math.max(8, Object.entries(model.rule[stage]).reduce((sum, [name, value]) => sum + value * (name === 'c' ? 1 : shape[name]), 0)));
}

// {distance_m, stages: [{stage, start, duration}], height: [[t, m]], duration_s, energy_kwh, battery_pct}. Without a measured
// flight model the last three are null and the time axis is only the plan's own proportion. `fromPad`: the flight begins and
// ends on a FATO (flight_span.js), so the ways on the ground are not part of it; their small share of the battery is, as in
// the flight's own record.
export function forecastOf(plan, {dynamics = null, table = null, power = null, capacity_kwh = null, fromPad = false} = {}) {
  const all = (plan?.legs ?? []).filter(leg => leg.stage !== 'charge' && leg.duration_s > 0), legs = all.filter(leg => !fromPad || leg.kind !== 'ground'), times = legs.length ? flownTimes(plan, dynamics, table) : null;
  const decks = {[plan?.departure?.datum]: plan?.departure?.deck_height_m, [plan?.arrival?.datum]: plan?.arrival?.deck_height_m};
  const stages = [], height = [];
  let end = 0, energy = 0;
  for (const leg of all) if (!legs.includes(leg)) energy += (power?.[leg.stage] ?? NaN) * leg.duration_s / 3600;
  for (const leg of legs) {
    const duration = times?.[AIR_STAGES.indexOf(leg.stage)] ?? leg.duration_s, start = end;
    end += duration;
    if (stages.at(-1)?.stage === leg.stage) stages.at(-1).duration += duration; else stages.push({stage: leg.stage, start, duration});
    energy += (power?.[leg.stage] ?? NaN) * duration / 3600;
    const path = leg.path ?? [], marks = [0];
    for (let i = 1; i < path.length; i++) marks.push(marks[i - 1] + Math.hypot((path[i][0] - path[i - 1][0]) * Math.cos(path[i][1] / degrees), path[i][1] - path[i - 1][1]));
    for (const i of leg.kind === 'ground' ? [0, path.length - 1] : path.keys()) {
      if (!path[i]) continue;
      const share = leg.kind === 'ground' || !(marks.at(-1) > 0) ? i / Math.max(1, path.length - 1) : marks[i] / marks.at(-1);
      height.push([start + share * duration, Number(path[i][2]) + (Number(decks[path[i][3]]) || 0)]);
    }
  }
  const known = Boolean(times) && finite(energy) && capacity_kwh > 0, cruise = legs.find(leg => leg.stage === 'cruise');
  return {distance_m: legs.reduce((sum, leg) => sum + (leg.kind === 'ground' ? 0 : leg.distance_m || 0), 0), stages, height, span: end, cruise_m: cruise?.path?.[0]?.[2] ?? null,
    duration_s: known ? end : null, energy_kwh: known ? energy : null,
    battery_pct: known ? Math.max(0, (plan.request?.battery_start_pct ?? 100) - energy / capacity_kwh * 100) : null};
}
// The way over the ground, along the curves that are flown.
export function wayOf(plan) {
  const points = [];
  for (const leg of roundCorners(plan)?.legs ?? []) if (leg.stage !== 'charge') for (const [lon, lat] of leg.path ?? []) {
    if (finite(lon) && finite(lat) && (lon !== points.at(-1)?.[0] || lat !== points.at(-1)?.[1])) points.push([lon, lat]);
  }
  return points;
}
// Where the aircraft is at a share of the graph: the point of its own stage at the same share of the stage's length.
export function at(plan, forecast, seconds) {
  const stage = forecast.stages.findLast(one => one.start <= seconds) ?? forecast.stages[0], leg = plan.legs.find(one => one.stage === stage?.stage), path = leg?.path ?? [];
  const share = stage ? Math.min(1, Math.max(0, (seconds - stage.start) / stage.duration)) : 0, marks = [0];
  for (let i = 1; i < path.length; i++) marks.push(marks[i - 1] + Math.hypot((path[i][0] - path[i - 1][0]) * .79, path[i][1] - path[i - 1][1]));
  const far = marks.at(-1) * share, i = Math.max(1, marks.findIndex(mark => mark >= far)), rate = marks[i] > marks[i - 1] ? (far - marks[i - 1]) / (marks[i] - marks[i - 1]) : 0;
  let height = forecast.height[0]?.[1] ?? 0;
  for (let k = 1; k < forecast.height.length; k++) {
    const [t0, h0] = forecast.height[k - 1], [t1, h1] = forecast.height[k];
    if (seconds >= t0 && seconds <= t1) {height = t1 > t0 ? h0 + (h1 - h0) * (seconds - t0) / (t1 - t0) : h1; break;}
  }
  return {stage: stage?.stage, height, point: path[i] ? [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * rate, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * rate] : path[0]?.slice(0, 2) ?? null};
}
