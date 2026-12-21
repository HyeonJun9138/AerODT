// Measures what one exposure's detections are worth before any tracking: for a recorded flight, each observation
// the map would receive (`wideTrafficObjects`) is paired with the simulator's object it stands for, and the errors
// are tallied along and across the camera ray, by class, range and how many lenses saw it. The same pass counts
// what was missed, what was seen that is not there, which class was answered, and how far the detector's nose
// and body-axis answers lie from the true heading. The tracker's measurement noise is set from these figures.
//
//   node ai_eng/drone_urban/traffic_observation_audit.mjs --recording <camera.jsonl>[,<camera.jsonl>...] [--output <audit.json>]
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {leastCostAssignment as assign} from '../../digital_twin/visualization/web/least_cost_assignment.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const web = pathToFileURL(path.join(root, 'digital_twin/visualization/web') + path.sep);
const get = name => import(new URL(name, web));
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const {wideTrafficObjects} = await get('camera_wide_traffic.js');

const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i] ?? true;
if (!args.recording) throw new Error('usage: traffic_observation_audit.mjs --recording <camera.jsonl>[,...] [--output <audit.json>]');

const models = fs.readdirSync(path.join(root, 'digital_twin/model_library/detection_models'))
  .filter(name => /^wide_traffic_v\d+$/.test(name)).sort((a, b) => Number(b.split('_v')[1]) - Number(a.split('_v')[1]));
// The thresholds of the newest installed detector, or of the model folder named with --model.
const config = args.model ? JSON.parse(fs.readFileSync(path.join(path.resolve(String(args.model)), 'wide_traffic.json'), 'utf8'))
  : read(`digital_twin/model_library/detection_models/${models[0]}/wide_traffic.json`);
const rig = read('digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json').models.camera.reality_cameras;
const thresholds = Object.fromEntries(config.labels.map((label, i) => [label, config.thresholds[i]]));

const LABEL = {person: 1, car: 2, bird: 3, bicycle: 9, scooter: 10, van: 11, bus: 12, drone: 13, child: 15, parked: 2};
const FAMILY = new Map([[2, 'vehicle'], [11, 'vehicle'], [12, 'vehicle'], [1, 'people'], [15, 'people'], [9, 'people'], [10, 'people'], [3, 'bird'], [13, 'drone']]);
const GATE = {vehicle: 7, people: 3.5, bird: 6, drone: 6};
const rad = Math.PI / 180;
const turn = (from, to) => ((to - from + 540) % 360) - 180;
const bin = range => range < 10 ? '00-10' : range < 20 ? '10-20' : range < 30 ? '20-30' : range < 45 ? '30-45' : '45+';
const stats = {};
const tally = (name, key) => (stats[name] ??= {})[key] ??= {n: 0, radial: 0, radial2: 0, cross: 0, cross2: 0, up: 0, up2: 0, values: []};
const count = (name, key, by = 1) => {(stats[name] ??= {})[key] = ((stats[name] ??= {})[key] ?? 0) + by;};

for (const recording of String(args.recording).split(',')) {
  for await (const line of readline.createInterface({input: fs.createReadStream(recording)})) {
    const row = JSON.parse(line);
    if (!row.detections || !row.pose || !row.objects) continue;
    const pose = {...row.pose, rig};
    const heading = pose.heading_deg * rad, c = Math.cos(heading), s = Math.sin(heading);
    const eye = [pose.east_m, pose.height_m, -pose.north_m];
    const world = ([x, y, z]) => [eye[0] + c * x - s * z, eye[1] + y, eye[2] + s * x + c * z];
    const own = [row.truthPose.east_m, -row.truthPose.north_m];
    const seen = wideTrafficObjects(row.detections, pose, thresholds).filter(o => FAMILY.has(o.label)).map(o => {
      const p = world(o.p), crop = o.detectorCrop, origin = world(crop.origin);
      return {o, p, label: o.label, family: FAMILY.get(o.label), weak: o.weak, lenses: o.cameras.size, clipped: crop.clipped, q: o.q,
        ray: [p[0] - origin[0], p[2] - origin[2]], range: Math.hypot(p[0] - own[0], p[2] - own[1]),
        nose: Number.isFinite(crop.noseYaw) ? (Math.PI - crop.noseYaw + heading) / rad : null, noseStrength: crop.noseStrength,
        axis: Number.isFinite(crop.axisYaw) ? (Math.PI - crop.axisYaw + heading) / rad : null, axisStrength: crop.axisStrength};
    });
    const truth = row.objects.map(([id, kind, x, z, y, facing]) => ({id, kind, x, z, y, facing, family: FAMILY.get(LABEL[kind]), range: Math.hypot(x - own[0], z - own[1])}))
      .filter(o => o.family && o.range <= 60);
    for (const family of Object.keys(GATE)) {
      const objects = truth.filter(o => o.family === family), items = seen.filter(i => i.family === family);
      const costs = objects.map(o => items.map(i => {const d = Math.hypot(i.p[0] - o.x, i.p[2] - o.z); return d <= GATE[family] ? d : Infinity;}));
      const pairs = assign(costs), matchedObjects = new Set(), matchedItems = new Set();
      for (const [r, k] of pairs) {
        const o = objects[r], i = items[k];
        matchedObjects.add(r); matchedItems.add(k);
        const length = Math.hypot(...i.ray) || 1, ux = i.ray[0] / length, uz = i.ray[1] / length;
        const ex = i.p[0] - o.x, ez = i.p[2] - o.z, radial = ex * ux + ez * uz, cross = -ex * uz + ez * ux;
        const strength = i.weak ? 'weak' : 'strong';
        for (const key of [`${o.kind} ${bin(o.range)}`, `${o.kind} all`, `${family} ${bin(o.range)} lenses=${Math.min(2, i.lenses)}`, `${family} ${strength}`,
          `${family} ${i.clipped ? 'clipped' : 'whole'}`]) {
          const t = tally('error', key);
          t.n++; t.radial += radial; t.radial2 += radial * radial; t.cross += cross; t.cross2 += cross * cross;
          (t.rays ??= []).push(Math.abs(radial)); (t.crosses ??= []).push(Math.abs(cross));
          if (family === 'bird' || family === 'drone') {const up = i.p[1] - o.y; t.up += up; t.up2 += up * up;}
        }
        if (family === 'vehicle') {
          // The same error along and across the true body: a long vehicle seen in part is placed along itself.
          const facing = o.facing * rad, fx = Math.sin(facing), fz = -Math.cos(facing);
          const forward = ex * fx + ez * fz, side = -ex * fz + ez * fx;
          for (const key of [`${o.kind} ${i.clipped ? 'clipped' : 'whole'} ${bin(o.range)}`, `${o.kind} ${i.clipped ? 'clipped' : 'whole'}`,
            `${o.kind} ${i.label === LABEL[o.kind] ? 'right class' : 'other class'}`, `${o.kind} ${strength}`]) {
            const t = tally('body', key);
            t.n++; t.radial += forward; t.radial2 += forward * forward; t.cross += side; t.cross2 += side * side;
            t.values.push(Math.abs(forward)); (t.sides ??= []).push(Math.abs(side));
          }
        }
        count('answered ' + o.kind, i.label);
        if (family === 'vehicle' || o.kind === 'bicycle' || o.kind === 'scooter') {
          if (i.nose != null) tally('nose', `${o.kind} strength ${i.noseStrength >= .8 ? '.8+' : i.noseStrength >= .65 ? '.65' : '.52'}`).values.push(Math.abs(turn(o.facing, i.nose)));
          if (i.axis != null) tally('axis', `${o.kind} strength ${i.axisStrength >= .8 ? '.8+' : i.axisStrength >= .5 ? '.5' : '.3'}`).values.push(Math.abs(((turn(o.facing, i.axis) + 270) % 180) - 90));
        }
      }
      for (const [r, o] of objects.entries()) if (o.range <= 45) {count('truth ' + o.kind, bin(o.range)); if (matchedObjects.has(r)) count('seen ' + o.kind, bin(o.range));}
      for (const [k, i] of items.entries()) if (i.range <= 45) {
        const key = `${i.label} ${i.weak ? 'weak' : 'strong'}`;
        count('answers', key); if (!matchedItems.has(k)) count('false answers', key);
      }
    }
  }
}

const round = (value, digits = 2) => Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
const report = {recordings: String(args.recording).split(','), model: args.model ? String(args.model) : models[0], error: {}, body: {}, seen: {}, false_answers: {}, answered: {}, nose: {}, axis: {}};
for (const [key, t] of Object.entries(stats.error ?? {}).sort()) {
  const mean = x => x / t.n, deviation = (sum, squares) => Math.sqrt(Math.max(0, squares / t.n - (sum / t.n) ** 2));
  // The usual spread (1.48 times the median absolute error) beside the full one: the full one carries the strays.
  const usual = values => round(1.48 * values.sort((a, b) => a - b)[Math.floor(values.length / 2)]);
  report.error[key] = {n: t.n, radial_bias: round(mean(t.radial)), radial_sigma: round(deviation(t.radial, t.radial2)), radial_usual: usual(t.rays),
    cross_bias: round(mean(t.cross)), cross_sigma: round(deviation(t.cross, t.cross2)), cross_usual: usual(t.crosses),
    ...(t.up2 ? {up_bias: round(mean(t.up)), up_sigma: round(deviation(t.up, t.up2))} : {})};
}
report.body = {};
for (const [key, t] of Object.entries(stats.body ?? {}).sort()) {
  const deviation = (sum, squares) => Math.sqrt(Math.max(0, squares / t.n - (sum / t.n) ** 2));
  const middle = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  // The usual spread (1.48 times the median absolute error) beside the full one shows how heavy the tails are.
  report.body[key] = {n: t.n, forward_bias: round(t.radial / t.n), forward_sigma: round(deviation(t.radial, t.radial2)), forward_usual: round(1.48 * middle(t.values)),
    side_bias: round(t.cross / t.n), side_sigma: round(deviation(t.cross, t.cross2)), side_usual: round(1.48 * middle(t.sides))};
}
for (const [name, bins] of Object.entries(stats)) {
  if (name.startsWith('truth ')) {
    const kind = name.slice(6), seen = stats['seen ' + kind] ?? {};
    report.seen[kind] = Object.fromEntries(Object.entries(bins).sort().map(([range, total]) => [range, `${seen[range] ?? 0}/${total} ${round((seen[range] ?? 0) / total)}`]));
  }
  if (name.startsWith('answered ')) report.answered[name.slice(9)] = bins;
}
for (const [key, total] of Object.entries(stats.answers ?? {}).sort()) report.false_answers[key] = `${stats['false answers']?.[key] ?? 0}/${total} ${round((stats['false answers']?.[key] ?? 0) / total)}`;
for (const kind of ['nose', 'axis']) for (const [key, t] of Object.entries(stats[kind] ?? {}).sort()) {
  const sorted = t.values.sort((a, b) => a - b), at = q => round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))], 1);
  report[kind][key] = {n: sorted.length, median: at(.5), p80: at(.8), p95: at(.95), over_90: round(sorted.filter(v => v > 90).length / sorted.length, 3)};
}
if (args.output) fs.writeFileSync(args.output, JSON.stringify(report, null, 1) + '\n');
console.log(JSON.stringify(report, null, 1));
