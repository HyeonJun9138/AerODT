// Measures what the map's tracker should expect of one detector and writes it as the `tracking` block of that
// detector's registry (wide_traffic.json), from flights answered by it (flight_detections.py or a recording):
//   - seen: the share of exposures in which an object of each family is detected, under 10, 20, 30, 45 m and beyond;
//   - noise: the detections' usual error along and across the camera ray as a line in range;
//   - answers: how often each true class is answered as each class;
//   - axis_deg: how far a vehicle's body axis answer usually lies from the true axis, by the answer's strength;
//   - sure: the running scores at which the map begins to draw a followed track and under which it stops: where
//     four tracks in five, and every second one, are real objects (three and two in five for fliers);
//   - interval_s: the mean time between the exposures all of this was measured on. The tracker counts in
//     exposures, and counts more of them when the camera loop runs faster than this.
// The first four come from traffic_observation_audit.mjs; the last two from following the flights here.
//
//   node ai_eng/drone_urban/traffic_tracking_figures.mjs --recording <camera.jsonl>[,...] --model <folder> [--output <tracking.json>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {leastCostAssignment as assign} from '../../digital_twin/visualization/web/least_cost_assignment.js';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../..');
const web = pathToFileURL(path.join(root, 'digital_twin/visualization/web') + path.sep);
const get = name => import(new URL(name, web));
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i] ?? true;
if (!args.recording || !args.model) throw new Error('usage: traffic_tracking_figures.mjs --recording <camera.jsonl>[,...] --model <folder> [--output <tracking.json>]');

const {wideTrafficObjects} = await get('camera_wide_traffic.js');
const {trafficStreetSegments, trafficTreeSites, trafficBuildingFaces} = await get('camera_traffic_streets.js');
const {wallHides} = await get('camera_motion_estimate.js');
const {TrafficFusion} = await get('traffic_fusion.js');
const config = JSON.parse(fs.readFileSync(path.join(path.resolve(String(args.model)), 'wide_traffic.json'), 'utf8'));
const rig = read('digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json').models.camera.reality_cameras;
const site = read('data/simulation/drone/konkuk_campus.json');
const thresholds = Object.fromEntries(config.labels.map((label, i) => [label, config.thresholds[i]]));
const LABEL = {person: 1, car: 2, bird: 3, bicycle: 9, scooter: 10, van: 11, bus: 12, drone: 13, child: 15, parked: 2};
const FAMILY = new Map([[2, 'vehicle'], [11, 'vehicle'], [12, 'vehicle'], [1, 'people'], [15, 'people'], [9, 'people'], [10, 'people'], [3, 'bird'], [13, 'drone']]);
const KINDS = {vehicle: ['car', 'van', 'bus'], people: ['person', 'child', 'bicycle', 'scooter'], bird: ['bird'], drone: ['drone']};
// A flier's range is poor: a track of a real bird can lie well off it along the ray.
const GATE = {vehicle: 5, people: 2.5, bird: 7, drone: 5};
const BANDS = ['00-10', '10-20', '20-30', '30-45', '45+'], MIDDLE = [6, 15, 25, 37, 52];
const round = (value, digits = 3) => Number(value.toFixed(digits));

// 1. What single exposures are worth.
const scratch = path.join(os.tmpdir(), `traffic-audit-${process.pid}.json`);
const audit = spawnSync(process.execPath, [path.join(here, 'traffic_observation_audit.mjs'), '--recording', String(args.recording),
  '--model', path.resolve(String(args.model)), '--output', scratch], {cwd: root, encoding: 'utf8', maxBuffer: 1 << 28});
if (audit.status !== 0) throw new Error('the observation audit failed: ' + audit.stderr);
const measured = JSON.parse(fs.readFileSync(scratch, 'utf8'));
fs.rmSync(scratch);

const families = {};
for (const [family, kinds] of Object.entries(KINDS)) {
  const seen = BANDS.map(band => {
    let hit = 0, all = 0;
    for (const kind of kinds) {
      const cell = measured.seen[kind]?.[band];
      if (cell) {const [found, total] = cell.split(' ')[0].split('/').map(Number); hit += found; all += total;}
    }
    return all >= 30 ? hit / all : null;
  });
  // A band with too few objects takes the rate of the nearer one, never a higher rate than it.
  for (let i = 0; i < seen.length; i++) seen[i] = seen[i] ?? (i ? seen[i - 1] : .5);
  for (let i = 1; i < seen.length; i++) seen[i] = Math.min(seen[i], seen[i - 1]);
  // The error of the family's plainest class, as the least-squares line through its range bands.
  const line = key => {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    BANDS.forEach((band, i) => {
      const cell = measured.error[`${kinds[0]} ${band}`];
      if (!cell || cell.n < 30) return;
      const w = cell.n, x = MIDDLE[i], y = cell[key];
      n += w; sx += w * x; sy += w * y; sxx += w * x * x; sxy += w * x * y;
    });
    if (!n) return null;
    const spread = n * sxx - sx * sx;
    const slope = spread > 0 ? Math.max(0, (n * sxy - sx * sy) / spread) : 0;
    return [round(Math.max(.05, (sy - slope * sx) / n)), round(slope, 4)];
  };
  families[family] = {seen: seen.map(value => round(Math.min(.98, value), 2)), noise: [line('radial_usual'), line('cross_usual')]};
  if (families[family].noise.some(row => !row)) delete families[family].noise;
}
const answers = {};
for (const family of ['vehicle', 'people']) {
  answers[family] = {};
  for (const kind of KINDS[family]) {
    const counts = measured.answered[kind] ?? {}, own = LABEL[kind];
    const inside = Object.entries(counts).filter(([label]) => FAMILY.get(Number(label)) === family);
    const total = inside.reduce((sum, [, n]) => sum + n, 0);
    if (total < 50) continue;
    answers[family][own] = Object.fromEntries(inside.map(([label, n]) => [label, round(Math.max(.01, n / total))]));
  }
}

// Four body axis answers in five lie within 1.28 spreads: over cars, vans and buses, at strength 0.8 and more,
// 0.5 and more, and less.
const axis = ['.8+', '.5', '.3'].map(level => {
  let weight = 0, sum = 0;
  for (const kind of KINDS.vehicle) {
    const cell = measured.axis[`${kind} strength ${level}`];
    if (cell?.n >= 30) {weight += cell.n; sum += cell.n * cell.p80;}
  }
  return weight ? round(Math.max(4, sum / weight / 1.28), 1) : null;
});
// The exposures' own pace: flight time over the number of intervals, a pause in a recording left out.
let spans = 0, intervals = 0;
for (const recording of String(args.recording).split(',')) {
  let before = null;
  for await (const line of readline.createInterface({input: fs.createReadStream(recording)})) {
    const row = JSON.parse(line);
    if (!row.detections || !row.pose || !row.objects) continue;
    const gap = before == null ? null : row.pose.time_s - before;
    if (gap > 0 && gap < .5) {spans += gap; intervals++;}
    before = row.pose.time_s;
  }
}
if (!intervals) throw new Error('the recordings hold no exposures with their objects');
const own = {interval_s: round(spans / intervals), families, answers, ...(axis.every(Boolean) ? {axis_deg: axis} : {})};

// 2. How often a followed track at each running score is a real object.
const real = {};      // family -> score bin -> [real, not]
for (const recording of String(args.recording).split(',')) {
  const tracker = new TrafficFusion(null, own);
  let roads, trees, walls;
  for await (const line of readline.createInterface({input: fs.createReadStream(recording)})) {
    const row = JSON.parse(line);
    if (!row.detections || !row.pose || !row.objects) continue;
    const pose = {...row.pose, rig};
    roads ??= trafficStreetSegments(site.paths, row.anchor);
    trees ??= trafficTreeSites([...site.trees, ...site.observation_trees], row.anchor);
    walls ??= trafficBuildingFaces(site.buildings, row.anchor);
    const eye = [pose.east_m, pose.height_m, -pose.north_m];
    const hidden = p => walls.some(w => wallHides(eye, p, w.start, w.end, w.height));
    tracker.update(wideTrafficObjects(row.detections, pose, thresholds), pose, roads, hidden, trees);
    const own = row.truthPose ? [row.truthPose.east_m, -row.truthPose.north_m] : row.own;
    for (const family of Object.keys(GATE)) {
      const truth = row.objects.filter(o => FAMILY.get(LABEL[o[1]]) === family && Math.hypot(o[2] - own[0], o[3] - own[1]) < 70);
      // A vehicle standing off the carriageway is drawn whatever its score: it is not what the score gates decide.
      const tracks = tracker.tracks.filter(k => k.confirmed && k.family === family && k.lostAt == null && !(k.still && k.aside));
      const costs = truth.map(o => tracks.map(k => {const d = Math.hypot(k.x[0] - o[2], k.x[1] - o[3]); return d <= GATE[family] ? d : Infinity;}));
      const matched = new Set(assign(costs).map(([, c]) => c));
      for (const [c, k] of tracks.entries()) {
        if (Math.hypot(k.x[0] - own[0], k.x[1] - own[1]) > 35) continue;
        const bin = Math.min(49, Math.floor(k.confidence / .02));
        ((real[family] ??= [])[bin] ??= [0, 0])[matched.has(c) ? 0 : 1]++;
      }
    }
  }
}
// A track is drawn from the score at which four tracks in five are real objects and no longer drawn under the
// score at which every second one is. A flier's place along the ray is poor, so a real one is often counted as
// nothing here: three in five and two in five are asked of them.
const TRUST = {vehicle: [.8, .5], people: [.8, .5], bird: [.6, .4], drone: [.6, .4]};
const shares = {};
for (const [family, bins] of Object.entries(real)) {
  // Each score with its neighbours on either side, so that one thin bin does not decide.
  const share = bin => {
    let good = 0, bad = 0;
    for (let k = bin - 1; k <= bin + 1; k++) {good += bins[k]?.[0] ?? 0; bad += bins[k]?.[1] ?? 0;}
    return good + bad < 60 ? null : good / (good + bad);
  };
  const [show, hide] = TRUST[family].map(wanted => {
    let top = 0;
    for (let bin = 0; bin < 50; bin++) {const value = share(bin); if (value != null && value < wanted) top = .02 * (bin + 1);}
    return top;
  });
  shares[family] = {};
  for (let bin = 0; bin < 50; bin++) {
    const [good, bad] = bins[bin] ?? [0, 0];
    if (good + bad >= 40) shares[family][round(.02 * bin, 2)] = `${good}/${good + bad} ${round(good / (good + bad), 2)}`;
  }
  // Scores under the detector's lowest threshold never reach a track; none is asked to be surer than this.
  const floor = Math.min(...config.labels.map((label, i) => FAMILY.get(label) === family ? (config.tracking_thresholds ?? config.thresholds)[i] : Infinity));
  const under = Math.min(.8, Math.max(hide, floor));
  families[family].sure = [round(Math.min(under + .1, Math.max(under + .04, show)), 2), round(under, 2)];
}

const result = {tracking: {measured_on: String(args.recording).split(',').map(file => path.relative(root, path.resolve(file)).replaceAll('\\', '/')), ...own},
  real_share_by_running_score: shares};
if (args.output) fs.writeFileSync(String(args.output), JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify(result.tracking, null, 1));
