// Replays a recorded six-lens flight through the reality view's own tracking and drawing code, without a browser,
// and writes what the map would have drawn at each paint. The recording is a `camera.jsonl` written by a browser
// drive with its detector rows saved: one line per exposure with the receiver's pose, the map anchor and the
// rows the detector answered. `traffic_score.mjs` compares the output with the simulator's objects on those lines.
//
//   node ai_eng/drone_urban/traffic_replay.mjs --recording <camera.jsonl> --output <drawn.jsonl> [--pipeline legacy|fusion]
//     [--model <folder>] [--every <n>] [--clock live|behind]
//
// Arrival and paint times are a fixed pattern (below), so two pipelines are judged on the same display clock.
// The detector's thresholds are read from the newest installed model, or from the model folder that is named.
// --every n hands the pipeline every n-th exposure only: the same flight as a slower camera loop would have seen it.
// --clock: `live` draws the present moment, carried on from the newest exposures (the fused tracks' way, and their
// default); `behind` draws a moment a reserve behind the newest exposure (the earlier way, and the legacy default).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {registerHooks} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const web = pathToFileURL(path.join(root, 'digital_twin/visualization/web') + path.sep);
const browser = pathToFileURL(path.join(root, 'communication/browser') + path.sep);
const three = pathToFileURL(path.join(root, 'project_support/environment/visual_assets/node_modules/three') + path.sep);
// The browser's import map and server routes, as files.
registerHooks({resolve(name, context, next) {
  if (name === 'three') return next(new URL('build/three.module.js', three).href, context);
  if (name.startsWith('three/addons/')) return next(new URL('examples/jsm/' + name.slice(13), three).href, context);
  if (name.startsWith('/visualization/')) return next(new URL(name.slice(15), web).href, context);
  if (name.startsWith('/communication/')) return next(new URL(name.slice(15), browser).href, context);
  return next(name, context);
}});

function options(argv) {
  const found = {pipeline: 'legacy'};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) found[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') ? true : argv[++i] ?? true;
  if (!found.recording || !found.output) throw new Error('usage: traffic_replay.mjs --recording <camera.jsonl> --output <drawn.jsonl> [--pipeline legacy|fusion]');
  return found;
}
const args = options(process.argv.slice(2));
const get = name => import(new URL(name, web));
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

const T = await import('three');
const {wideTrafficObjects} = await get('camera_wide_traffic.js');
const {assignTrackCosts} = await get('camera_scene_tracks.js');
const {trafficStreetSegments, trafficTreeSites, trafficBuildingFaces} = await get('camera_traffic_streets.js');
const {wallHides} = await get('camera_motion_estimate.js');
const {vehicleShapes} = await get('camera_vehicle_fit.js');
const {DroneStreetScene} = await get('drone_street_scene.js');
const {StreetTrackFilter, refineStreetFrame, bracket, ExposureClock} = await get('drone_street_motion.js');

const models = fs.readdirSync(path.join(root, 'digital_twin/model_library/detection_models'))
  .filter(name => /^wide_traffic_v\d+$/.test(name)).sort((a, b) => Number(b.split('_v')[1]) - Number(a.split('_v')[1]));
const config = args.model ? JSON.parse(fs.readFileSync(path.join(path.resolve(String(args.model)), 'wide_traffic.json'), 'utf8'))
  : read(`digital_twin/model_library/detection_models/${models[0]}/wide_traffic.json`);
const rig = read('digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json').models.camera.reality_cameras;
const site = read('data/simulation/drone/konkuk_campus.json');
const thresholds = Object.fromEntries(config.labels.map((label, i) => [label, config.thresholds[i]]));
const rad = Math.PI / 180;

// The scene with everything that needs a canvas left out: its own `objects`, `fit` and `present` place the nodes.
function drawingScene() {
  const sizes = new Map([[1, [.52, 1.7, .45]], [3, [.55, .18, .32]], [4, [4, 6, 4]], [8, [.4, 5, .4]], [9, [.68, 1.68, 1.94]],
    [10, [.58, 1.77, 1.25]], [13, [.75, .25, .75]], [14, [.3, .64, .8]], [15, [.39, 1.14, .37]],
    ...[...vehicleShapes].map(([label, shape]) => [label, [shape.width, shape.height, shape.length]])]);
  const assets = new Map([...sizes].map(([label, [x, y, z]]) => {
    const model = new T.Group(); model.add(new T.Group());
    return [label, {model, size: new T.Vector3(x, y, z)}];
  }));
  const part = () => new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial());
  return Object.assign(Object.create(DroneStreetScene.prototype), {
    items: new Map(), vehiclePresentation: new Map(), trackRings: new Map(), assets, layer: new T.Group(),
    walls: {observe() {}, layer: {visible: true}}, meshBatches: {part() {}}, showMotion: false,
    noseTemplate: part(), axisTemplate: part(), travelTemplate: part(),
    draw() {}, position() {}, loadSymbol() {}, trail() {}, travelVector() {},
  });
}

// What a pipeline answers for one exposure: the tracks the panel would hand to the scene.
async function pipeline(name) {
  if (name === 'legacy') {
    const {WideTrafficTracks} = await get('camera_traffic_tracks.js');
    let id = 1;
    const tracker = new WideTrafficTracks(assignTrackCosts, () => id++), filter = new StreetTrackFilter();
    return {
      observe(objects, pose, roads, hidden, trees) {return filter.observe(tracker.update(objects, pose, roads, hidden, trees), pose, hidden);},
      refine: refineStreetFrame,
    };
  }
  if (name === 'fusion') {
    const {TrafficFusion} = await get('traffic_fusion.js');
    const tracker = new TrafficFusion(null, config.tracking);
    return {observe(objects, pose, roads, hidden, trees) {return tracker.update(objects, pose, roads, hidden, trees);}, refine: null};
  }
  throw new Error('unknown pipeline ' + name);
}

const chain = await pipeline(args.pipeline);
const scene = drawingScene(), clock = new ExposureClock({live: (args.clock ?? (args.pipeline === 'fusion' ? 'live' : 'behind')) === 'live'}), exposures = [];
const sink = fs.createWriteStream(args.output);
const write = async row => {if (!sink.write(JSON.stringify(row) + '\n')) await new Promise(ok => sink.once('drain', ok));};

// When an exposure taken at simulator time t is ready for the map, in seconds on the same clock: capture,
// upload, inference and commit take about a tenth of a second, and every four seconds a few arrive late together.
const arrival = t => t + .095 + .03 * Math.sin(12.9898 * t) ** 2 + (t % 4 < .28 ? .24 - t % 4 : 0);
const round = (value, digits = 3) => value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));

function drawn() {
  const items = [];
  for (const [key, item] of scene.items) {
    const t = item.track, vehicle = vehicleShapes.has(t.label), p = item.node.position;
    if (!item.node.visible) continue;
    // A vehicle without its model is a plain box: it shows a length axis at most, never a nose.
    const boxed = vehicle && item.axis?.visible !== false && !item.model?.visible;
    const turned = (Math.PI - item.node.rotation.y) / rad + (vehicle && item.reversed ? 180 : 0);
    // A figure on the map always faces some way, also while the tracker has not said which: what is drawn is scored.
    const headed = vehicle ? [t.viewAxisDeg, t.viewHeadingDeg, t.bodyHeadingDeg, t.axisDeg, t.headingDeg].some(Number.isFinite) : true;
    items.push([String(key), t.label, round(p.x), round(p.y), round(p.z), headed ? round(((turned % 360) + 360) % 360, 1) : null,
      round(item.alpha ?? 1, 2), boxed ? 1 : 0, t.age > 0 ? 1 : 0]);
  }
  return items;
}

async function paint(wall) {
  const time = clock.advance(1000 * wall, null, wall, null);
  if (time == null || !exposures.length) return;
  const {a, b, f} = bracket(exposures, time);
  scene.present(a, b, f, time, exposures);
  const pose = scene.presentedPose;
  await write({t: round(time, 4), wall: round(wall, 4), own: [round(pose.east_m), round(-pose.north_m)], items: drawn()});
}

function receive(frame, wall) {
  if (chain.refine) {
    const before = exposures.at(-2), middle = exposures.at(-1);
    // An endpoint already used for a visible interpolation stays as it was drawn (street_panel.js).
    if (before && middle && (scene.presentedTime ?? -Infinity) <= before.time_s) chain.refine(before, middle, frame);
  }
  exposures.push(frame);
  while (exposures.length > 2 && exposures[1].time_s < frame.time_s - 3) exposures.shift();
  clock.receive(frame.time_s, 1000 * wall);
}

let roads, trees, walls, nextPaint = null, lastArrival = -Infinity, count = 0, shown = 0, taken = 0;
const every = Math.max(1, Math.round(Number(args.every ?? 1)));
const started = Date.now();
for await (const line of readline.createInterface({input: fs.createReadStream(args.recording)})) {
  const {pose: recorded, anchor, detections} = JSON.parse(line);
  if (!detections || !recorded || taken++ % every) continue;
  const pose = {...recorded, rig};
  roads ??= trafficStreetSegments(site.paths, anchor);
  trees ??= trafficTreeSites([...site.trees, ...site.observation_trees], anchor);
  walls ??= trafficBuildingFaces(site.buildings, anchor);
  const eye = [pose.east_m, pose.height_m, -pose.north_m];
  const hidden = p => walls.some(w => wallHides(eye, p, w.start, w.end, w.height));
  const tracks = chain.observe(wideTrafficObjects(detections, pose, thresholds), pose, roads, hidden, trees);
  const frame = {time_s: pose.time_s, pose, anchor, tracks, byKey: new Map(tracks.map(t => [t.mapKey ?? t.id, t]))};
  frame.observed = frame.byKey;
  const wall = lastArrival = Math.max(lastArrival + 1e-4, arrival(pose.time_s));
  nextPaint ??= wall;
  // Thirty paints a second on the wall clock, each seeing only what had arrived by then.
  while (nextPaint < wall) {await paint(nextPaint); nextPaint += 1 / 30; shown++;}
  receive(frame, wall);
  count++;
}
for (let i = 0; i < 20; i++) {await paint(nextPaint); nextPaint += 1 / 30; shown++;}
sink.end();
await new Promise(ok => sink.on('finish', ok));
console.error(`${args.pipeline}: ${count} exposures, ${shown} paints, ${((Date.now() - started) / 1000).toFixed(1)} s`);
