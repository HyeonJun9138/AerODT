// The road users round the drone, one steady estimate each, from the six-lens detections of every exposure.
//
// One exposure gives, for each detected object, a ground position that is good across the camera ray and poor
// along it, a class answer that is sometimes the neighbouring class, and for a vehicle the direction of its body.
// A track here is one object followed through those exposures by one filter:
//   - position and velocity: constant-velocity Kalman filters whose measurement noise is the measured error of
//     the detections (below), long along the ray and short across it. A moving object is either going steadily
//     or speeding up, braking or turning, and each is a filter of its own: one that expects next to no
//     acceleration (and far less across the heading than along it) and one that expects a lot. After every
//     exposure each is believed in proportion to how well it foretold the detection, and what is drawn is their
//     blend. So a steady object is drawn steadily and one that brakes or turns is followed at once;
//   - standing: when the later half of the last seconds' detections lie where the earlier half did, the object
//     stands. It is then drawn at one resting place that every further detection refines a little, and does
//     not creep, until the newest detections lie clearly to one side of it: then it has set off. Vehicles
//     standing side by side, nearer to one another than they are long, stand across the line that joins them;
//   - heading: for a vehicle the detector's body axis, the street it is on and its course when it moves, joined
//     on the half circle; which end leads is decided separately by its motion, the detector's nose answers and
//     the side of the street it is on, and changes only on clear evidence. Others face the way they move;
//   - class: every answer is weighed by how often each true class gives that answer, so a bicycle that is often
//     answered "pedestrian" is still a bicycle, and a track keeps its class until another leads clearly;
//   - the road: a vehicle travelling along a mapped two-way street is expected in its lane and to move along
//     it. Where the lane lies is learned from the vehicles seen on that street (until enough have been seen,
//     the middle of their side of it). A single camera places a far vehicle well in direction and poorly in
//     distance; the street settles the distance wherever the camera looks across it;
//   - identity: detections are paired with tracks by least total distance in units of their joint uncertainty.
//     A second detection of an object already followed (the same patch of one image answered twice, another
//     lens's view of it, a point on a vehicle's body) is that object, never a new one. A track is shown after a
//     few agreeing detections and stays through as many missed exposures as its class is usually missed at
//     that range. After that it is no longer drawn, but it is remembered for a few seconds, so an object that
//     comes back from behind something is the same object;
//   - traffic that hides traffic: seen from a low aircraft a bus hides whatever is behind it for seconds. An
//     object that is not detected while a followed vehicle stands in its sight line has not gone: it is kept,
//     carried on by its own motion, and its missed exposures do not count against it. While it is only carried
//     on it is drawn fainter, so the map shows what is seen and what is inferred;
//   - the ground: two bodies do not share it. Where two estimates lie in one another each is moved off the
//     other, the surer one less. Two tracks that have each been detected steadily for seconds are two objects
//     and are moved as far as it takes. One that is new, or detected only now and then, is moved by no more
//     than its own uncertainty allows; where that is not enough it is not there, or not where it is thought,
//     and is not drawn until the ground is clear again.
// Nothing downstream corrects a track again: the map draws what this answers.
//
// Measured on recorded flights (intelligence/training/drone_urban/traffic_observation_audit.mjs, wide_traffic_v6, 2,212 exposures):
// the usual position error of a car is 0.36 m along its body and 0.16 m across under 10 m, 0.93 and 0.22 m at 20
// to 30 m, 1.6 and 0.4 m at 30 to 45 m; a bus centre is 1.3 to 1.9 m along and about 0.5 m across; an answer
// of another vehicle class is 2 to 3 m off. A person is 0.35 m along the ray and 0.29 m across under 10 m and
// about 1.0 and 0.8 m at 30 to 45 m. The body axis is within 10 degrees four times in five when its strength is
// 0.8 or more. The nose answer is wrong by a half turn for 2 to 3 percent of buses and vans and about 20
// percent of cars. Answered classes are in ANSWERS.
import {leastCostAssignment} from './least_cost_assignment.js';
import {vehicleShapes} from './camera_vehicle_fit.js';
import {streetTangent, walkingTangent} from './camera_traffic_streets.js';

const TAU = 2 * Math.PI, rad = Math.PI / 180;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const wrap = angle => ((angle + Math.PI) % TAU + TAU) % TAU - Math.PI;
// The turn from one axis to another, as the nearer of the two ways (an axis has no front).
const halfTurn = (from, to) => ((to - from + Math.PI / 2) % Math.PI + Math.PI) % Math.PI - Math.PI / 2;
const degrees = angle => ((angle / rad) % 360 + 360) % 360;

const body = label => {const {length, width, height} = vehicleShapes.get(label); return {length, width, height};};
// Each class: its family (classes that are mistaken for one another are followed together), its body, the
// acceleration it shows along and across its heading [m/s^2] while going steadily and while manoeuvring, for a
// vehicle the acceleration across its heading in a turn, whether it can stand, its fastest speed, and for a
// vehicle its wheelbase.
const CLASSES = new Map([
  [2, {family: 'vehicle', shape: body(2), steady: [.25, .06], agile: [2.2, .4], turn: 3.0, stands: true, fastest: 25, wheelbase: 2.8}],
  [11, {family: 'vehicle', shape: body(11), steady: [.25, .06], agile: [2.2, .4], turn: 2.4, stands: true, fastest: 22, wheelbase: 3.6}],
  [12, {family: 'vehicle', shape: body(12), steady: [.2, .05], agile: [1.8, .3], turn: 1.6, stands: true, fastest: 20, wheelbase: 6.2}],
  [1, {family: 'people', shape: {length: .45, width: .52, height: 1.70}, steady: [.2, .2], agile: [1.2, 1.2], stands: true, fastest: 4.5}],
  [15, {family: 'people', shape: {length: .37, width: .39, height: 1.14}, steady: [.2, .2], agile: [1.2, 1.2], stands: true, fastest: 4.5}],
  [9, {family: 'people', shape: {length: 1.94, width: .68, height: 1.68}, steady: [.3, .15], agile: [1.8, .8], stands: true, fastest: 13}],
  [10, {family: 'people', shape: {length: 1.25, width: .58, height: 1.77}, steady: [.3, .15], agile: [1.8, .8], stands: true, fastest: 10}],
  [3, {family: 'bird', shape: {length: .32, width: .55, height: .18}, steady: [2, 2], agile: [8, 8], stands: false, fastest: 23, air: true}],
  [13, {family: 'drone', shape: {length: .75, width: .75, height: .25}, steady: [.8, .8], agile: [3, 3], stands: false, fastest: 23, air: true}],
]);
// What a map told of an object needs of its class to draw it (the reality view's recognition_link.js): its family,
// its body and whether it flies.
export const trafficClass = label => {
  const kind = CLASSES.get(label);
  return kind ? {family: kind.family, shape: kind.shape, air: Boolean(kind.air)} : null;
};
// How often a moving object changes its way of moving, per second: steady to agile, and back.
const CHANGES = [[0, .2], [1.2, 0]];
const STEADY = 0, AGILE = 1;
// Standing. An object stands when the later half of the last seconds' detections lie no farther from the
// earlier half than `slack` metres and `share` of one detection's spread in that direction. It has set off
// when the newest detections lie `step` metres and `spreads` of that spread to one side of where it stood, and
// is then given a pace of `pace` [m/s] that way at most. `count`: the resting place of a vehicle that has only
// stopped is never taken to be surer than this many detections of the present kind, so that it keeps following
// them a little. A parked vehicle's is not held back: every detection counts by its own accuracy, the near
// views far more than the far ones, so the place settles as the aircraft comes near and does not wander off
// again as it leaves.
// `loose`: how far [m] beyond its own uncertainty a detection of a standing object may lie and still be its own.
const STANDS = {
  vehicle: {slack: .15, share: .4, step: .6, spreads: 1.3, pace: 1.5, count: 150, loose: .35},
  // A parked vehicle: one that the detector calls parked and that has not been seen travelling (a vehicle
  // that stopped on its way is sometimes called parked too, and sets off like any other). Its
  // detections wander a metre or two as the viewpoint changes and jump when it passes from one lens to the
  // next (measured), so it stands unless it clearly travels, and has left only when the detections are well
  // away from where it stood.
  parked: {slack: .9, share: .8, step: 2.0, spreads: 2.5, pace: 1.5, count: Infinity, loose: .8},
  people: {slack: .1, share: .2, step: .4, spreads: 1.1, pace: 1.2, count: 60, loose: .35},
};
// How a family is followed. `reach`: no pairing beyond this distance [m]. `sigma(range)`: [along, across] the ray
// [m]. `hits`: agreeing detections before a track is shown. `seen`: the share of exposures in which an object
// of the family is detected, under 10, 20, 30, 45 m and beyond (measured). `sure`: the running detection score
// at which a track is drawn, and under which it is no longer drawn (measured: under them most tracks are of
// nothing). `memory`: seconds a track that is no
// longer drawn is still remembered. `rest`: seconds a standing track is drawn after its last detection.
// `same`: closer than this, two tracks are one object.
const FAMILIES = {
  vehicle: {reach: 6.5, sigma: range => [.25 + .033 * range, .14 + .006 * range], hits: 3, sure: [.34, .28], seen: [.98, .98, .96, .92, .7], memory: 4, rest: 8, same: 1.6},
  people: {reach: 2.6, sigma: range => [.22 + .024 * range, .20 + .014 * range], hits: 3, sure: [.42, .34], seen: [.98, .92, .62, .36, .2], memory: 2.5, rest: 1.5, same: .45},
  bird: {reach: 7, sigma: range => [2.2 + .03 * range, 1.2 + .03 * range], hits: 3, sure: [.5, .42], seen: [.49, .23, .08, .03, .02], memory: 1, rest: 0, same: 1.2, up: 1.15},
  drone: {reach: 6, sigma: range => [1.0 + .06 * range, .15 + .02 * range], hits: 5, sure: [.4, .32], seen: [.98, .98, .83, .55, .3], memory: 1.5, rest: 0, same: 1.0, up: 1.3},
};
// A vehicle on a two-way street is expected this share of the half width to the right of the centre line, within
// this spread [m], and with this little speed across the street [m/s]. Where the vehicles of a street and
// direction are actually detected is learned from established tracks nearer than `near` metres, whose detections
// lie within `reach` metres of the expected lane, and used once `count` detections have been taken; the mean
// follows the last `memory` of them.
const LANE = {offset: .5, sigma: .35, drift: .25, near: 25, reach: 1.2, count: 60, memory: 400};
// A long body seen in part is placed along itself: this share of its length is added along its axis.
const ALONG_BODY = new Map([[12, .12], [11, .06], [2, .08]]);
// How often each true class (row) is answered as each class (column) by the detector.
const ANSWERS = {
  vehicle: {2: {2: .92, 11: .052, 12: .027}, 11: {2: .073, 11: .894, 12: .033}, 12: {2: .081, 11: .047, 12: .872}},
  people: {1: {1: .86, 9: .056, 10: .053, 15: .032}, 15: {1: .33, 9: .06, 10: .05, 15: .56},
    9: {1: .44, 9: .41, 10: .12, 15: .03}, 10: {1: .64, 9: .16, 10: .19, 15: .015}},
};
// What was measured above belongs to the detector it was measured on, wide_traffic_v6. A detector that brings
// its own figures in its registry (`tracking`) is followed with those instead: for a family `sure`, `seen` and
// `noise` ([[along the ray at 0 m, per metre of range], [across, per metre]]), and `answers` as ANSWERS.
// One detector serves a page at a time, so the figures are set for the page when a tracker is made.
const MEASURED = {families: Object.fromEntries(Object.entries(FAMILIES).map(([name, {sure, seen, sigma}]) => [name, {sure, seen, sigma}])), answers: {...ANSWERS}};
// How far the detector's body axis usually lies from the true one [degrees] when its strength is 0.8 or more,
// 0.5 or more, and less (`axis_deg` in a detector's own figures).
const AXIS_DEG = [9, 20, 34];
// The figures are per exposure, and were measured with an exposure every 0.08 s or so (`interval_s` in a
// detector's own figures). A miss, a false answer or a wrong class lasts a time, not a number of exposures: a
// camera loop that runs faster sees each of them more often (measured on one flight at 12.5 and at 25 exposures
// a second: 3.0 and 5.1 objects drawn where nothing is, and 3.1 with what follows). So whatever is counted in
// exposures is counted `tempo` times over when the loop runs `tempo` times faster than it was measured at, and
// stands for about the same length of time again: the agreeing detections before a track is shown, the missed
// ones before it is given up, how fast its running score follows the answers, what one answer counts for a
// class, and the newest detections that say whether a standing object has set off. A loop less than a sixth
// faster than the measured one, or slower, is followed with the figures as they were measured.
let INTERVAL_S = .08;
function calibrate(tracking) {
  INTERVAL_S = tracking?.interval_s ?? .08;
  AXIS_DEG.splice(0, 3, ...(tracking?.axis_deg ?? [9, 20, 34]));
  for (const [name, family] of Object.entries(FAMILIES)) {
    const measured = MEASURED.families[name], own = tracking?.families?.[name];
    family.sure = own?.sure ?? measured.sure;
    family.seen = own?.seen ?? measured.seen;
    family.sigma = own?.noise ? range => own.noise.map(([near, perMetre]) => near + perMetre * range) : measured.sigma;
  }
  for (const name of Object.keys(ANSWERS)) ANSWERS[name] = tracking?.answers?.[name] ?? MEASURED.answers[name];
}
// The ground between bodies. `clear`: what is left between two bodies that are moved apart [m]. `floor`: no
// place is taken to be surer than this [m]; `body`: the share of a vehicle's length by which its centre is
// unsure along itself (the detector's centre moves along a long body with the view). `rate`, `hits`: a track
// detected in that share of the last second's exposures and that often altogether is established: its object
// is there. A track that is not is moved by `spreads` of its own spread in a direction at most (and may always
// be moved `least` metres), someone on foot or on two wheels who lies in a vehicle by `aside`. `deep`: bodies
// left in one another by more than this [m] are in conflict. `settle`: seconds the ground must have been clear
// before a body left out of the drawing is drawn again. `pace`: a body is moved to its place no faster than
// this [m/s], so that a neighbour that comes or goes does not make it jump (measured on one flight: moved at
// once, a vehicle's drawing bends 1.8 cm from one paint to the next, at this pace 1.3 cm, without this step
// 0.8 cm; slower paces and an eased move were no steadier and left more bodies in one another).
const GROUND = {clear: .06, floor: .12, body: .06, rate: .75, hits: 25, spreads: 2, least: .25, aside: {spreads: 4, least: .7}, deep: .08, settle: .5, pace: 3};
// Hidden behind traffic, a track that had been followed for `hits` detections and was detected in `rate` of the
// exposures before it was hidden is kept this many seconds. Unseen there for `after` seconds it is drawn fainter
// by `veil`, eased over `ease` seconds.
const SCREEN = {vehicle: 5, people: 4, hits: 20, rate: .5, after: .4, veil: .4, ease: .25};
// A class is given up for another only when the other leads by this much (natural log of the odds).
const CLASS_LEAD = 2.0;
const TREE_MEMORY_S = 17, GATE = 16, FADE_IN_S = .25, FADE_OUT_S = .3;
// Where someone on foot or on two wheels faces. Nothing in a picture six lenses wide says which way a figure a
// few pixels tall is turned, so it is told by how the figure moves: a belief over the whole circle, `bins`
// directions of it, to which every detection's velocity speaks for as much as it is worth. What a track's
// velocity is worth was measured against the simulator's own (2026-12-11, wide_traffic_v8, going walkers): its
// error along the line of sight is two to four times the error across it and three times what the filter
// claims, 0.2 m/s within ten metres and 1.4 m/s, a walker's whole speed, beyond thirty-six; beyond thirty metres
// one track in ten has its walker going the wrong way. `along` and `across` are that error [m/s] as it grows
// with the range (a + b * range^2 and a + b * range), added to the filter's own spread, `wheels` how much larger
// it is for a rider. So a far walker's course says little and a near one's nearly everything.
// Successive velocities of one track say the same thing once in `memory` seconds near by, and for longer the
// farther off it is (a wrong velocity of a far track lasts for seconds): memory[0] * (1 + (range / memory[1])^2).
// Between exposures the belief spreads by as far as such a figure turns in a second (`turn` [degrees]: going
// steadily, manoeuvring) and a `leak` of it a second goes back to what is known without any evidence: on a
// mapped way, that `way[0]` of the walkers on it go along it, one way or the other, within `way[1]` degrees.
// Which way round is the lobe of the belief (`lobe` degrees to each side) that holds the most. Until one lobe
// holds `settled` of the belief the likeliest is drawn as it changes; after that another way is drawn only when
// a lobe at least `apart` degrees off holds `lead` times as much. Either change is drawn at once: the figure
// has not turned, it was thought wrong. Inside its lobe the heading follows the course as a filter of its own,
// each course weighed by how sure its direction is (`fine`: no course wider than this [degrees] is heard, and
// without one the heading goes to the middle of the lobe in about this many seconds).
// Which of the two ways along a way is learned on the flight itself, as the lanes are: people keep to a side.
// Every figure whose heading is settled (`side.sure` of the belief in its lobe), seen nearer than `side.near`
// metres and going, counts once for the side of the way it is on (more than `side.clear` metres off its line)
// and the way it goes; a new figure on that side starts with the share of them that went each way, which a
// first few do not settle (one counted either way to begin with, and never surer than `side.most`).
const FACING = {bins: 72, along: [.1, 8e-4], across: [.08, .0105], wheels: 1.3, memory: [.4, 20], turn: [22, 70], leak: .04, way: [.6, 22],
  lobe: 40, known: .26, early: 1.02, settled: .5, apart: 50, lead: 2.5, fine: [30, 1.5],
  side: {clear: .3, sure: .8, near: 20, most: .95}};
// The detector's clear axis answers lying to one side of the heading, answer after answer, by more than
// `aside` degrees: the body has turned, or never lay as thought. After `answers` of them over `time` seconds the
// heading closes on where they lie on average (their mean over about `mean` seconds) in about `close` seconds,
// faster than the wheels would turn it (measured on the shuttle bus turning thirty to forty metres off: the
// answers lay within 0 to 30 degrees of the true axis while the heading, held by its own sureness, was 50 to 75
// degrees behind for seconds). Counted in time as well as in answers, so a camera loop twice as fast is told the same.
const AXIS_LAG = {aside: 15, answers: 3, time: .12, mean: .1, close: .3, near: 4};
const facingPriors = new Map();
// The belief before any evidence: on a mapped way, along it, `withLine` of it the way's own way round.
function facingPrior(way, withLine = .5) {
  const n = FACING.bins, step = TAU / n;
  const at = way ? ((Math.round(way.bearing / step) % n) + n) % n : -1, share = Math.round(20 * withLine);
  const key = at < 0 ? -1 : 32 * at + share;
  let prior = facingPriors.get(key);
  if (!prior) {
    prior = new Float64Array(n).fill(1 / n);
    if (way) {
      const [along, spread] = FACING.way, lobes = new Float64Array(n);
      let total = 0;
      for (let k = 0; k < n; k++) {
        const off = wrap((k - at) * step);
        lobes[k] = share / 20 * Math.exp(-.5 * (off / (spread * rad)) ** 2) + (1 - share / 20) * Math.exp(-.5 * (wrap(off + Math.PI) / (spread * rad)) ** 2);
        total += lobes[k];
      }
      for (let k = 0; k < n; k++) prior[k] = (1 - along) / n + along * lobes[k] / total;
    }
    facingPriors.set(key, prior);
  }
  return prior;
}

function cameraFrame(pose) {
  const heading = pose.heading_deg * rad, c = Math.cos(heading), s = Math.sin(heading);
  const eye = [pose.east_m, pose.height_m, -pose.north_m];
  return {
    heading, eye,
    world: ([x, y, z]) => [eye[0] + c * x - s * z, eye[1] + y, eye[2] + s * x + c * z],
    local: ([x, y, z]) => [c * (x - eye[0]) + s * (z - eye[2]), y - eye[1], -s * (x - eye[0]) + c * (z - eye[2])],
  };
}

// One detection as a measurement: where, how sure in which direction, and what it says about class and heading.
function measurement(object, frame) {
  const kind = CLASSES.get(object.label);
  if (!kind) return null;
  const family = FAMILIES[kind.family], crop = object.detectorCrop;
  const p = frame.world(object.p), origin = frame.world(crop.origin);
  if (!p.every(Number.isFinite)) return null;
  let ux = p[0] - origin[0], uz = p[2] - origin[2];
  const reach = Math.hypot(ux, uz) || 1;
  ux /= reach; uz /= reach;
  const range = Math.hypot(p[0] - frame.eye[0], p[2] - frame.eye[2]);
  let [along, across] = family.sigma(range);
  const lenses = object.cameras?.size ?? 1, clipped = Boolean(crop.clipped);
  // Someone cut off by the edge of a lens's image is placed by the part that shows: a metre out as often as not
  // (measured: half of all second tracks beside a person came from such views, while the next lens showed the
  // whole figure). Such a view says little about where, and never that someone new is there.
  const edge = clipped && lenses === 1 && kind.family === 'people';
  const scale = (lenses > 1 ? .7 : 1) * (object.weak ? 1.6 : 1) * (edge ? 3 : clipped ? 1.3 : 1);
  along *= scale; across *= scale;
  const extra = along * along - across * across;
  // The body's direction: the strongest lens speaks for the axis and for the nose.
  let axis = null, axisStrength = 0, nose = null, noseStrength = 0;
  for (const view of object.detectorCrops ?? [crop]) {
    if (Number.isFinite(view.axisYaw) && view.axisStrength > axisStrength) {axis = Math.PI - view.axisYaw + frame.heading; axisStrength = view.axisStrength;}
    if (Number.isFinite(view.noseYaw) && view.noseStrength > noseStrength) {nose = Math.PI - view.noseYaw + frame.heading; noseStrength = view.noseStrength;}
  }
  return {object, label: object.label, family: kind.family, x: p[0], y: p[1], z: p[2], ray: [ux, uz], range, weak: Boolean(object.weak), q: object.q, lenses, clipped, edge,
    r: [across * across + extra * ux * ux, extra * ux * uz, across * across + extra * uz * uz],
    up: family.up ? (family.up * (object.weak ? 1.5 : 1)) ** 2 : 0, axis, axisStrength, nose, noseStrength, parked: Boolean(crop.parking)};
}

function overlap(a, b) {
  const width = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), height = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return width * height / Math.max(1e-6, Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1])));
}
// Two detections of one exposure: true when one lens shows them on the same patch (one object answered twice),
// false when one lens shows them apart (two objects), null when no lens shows both (the images cannot tell).
function sameView(a, b) {
  let apart = false;
  for (const p of a.object.detectorCrops ?? [a.object.detectorCrop]) for (const q of b.object.detectorCrops ?? [b.object.detectorCrop]) {
    if (p.cam !== q.cam) continue;
    if (overlap(p.box, q.box) > .35) return true;
    apart = true;
  }
  return apart ? false : null;
}

// Whether a ground point lies on a track's body (a vehicle's rectangle with `margin` metres round it), or within `near` of its centre.
function inside(track, x, z, near, margin = .3) {
  const dx = x - track.x[0], dz = z - track.x[1];
  if (Math.hypot(dx, dz) < near) return true;
  if (track.family !== 'vehicle' || !track.headingKnown) return false;
  const shape = track.kind.shape, sx = Math.sin(track.heading), sz = -Math.cos(track.heading);
  return Math.abs(dx * sx + dz * sz) < .5 * shape.length + margin && Math.abs(-dx * sz + dz * sx) < .5 * shape.width + .8 * margin;
}

// The ground a track's body covers: half its length and width along its heading. A body whose heading is not
// known is taken as a square of its narrower side.
function ground(track) {
  const {length, width} = track.kind.shape;
  if (track.headingKnown) return {half: [.5 * length, .5 * width], fx: Math.sin(track.heading), fz: -Math.cos(track.heading)};
  const side = .5 * Math.min(length, width);
  return {half: [side, side], fx: 0, fz: -1};
}
const extent = (body, ux, uz) => body.half[0] * Math.abs(ux * body.fx + uz * body.fz) + body.half[1] * Math.abs(-ux * body.fz + uz * body.fx);
// How deep two bodies lie in one another (negative: the clear ground between them), and the direction from the
// first to the second in which they part soonest.
function lying(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  let depth = Infinity, nx = 0, nz = 0;
  for (const body of [a.shape, b.shape]) for (const [ux, uz] of [[body.fx, body.fz], [-body.fz, body.fx]]) {
    const along = dx * ux + dz * uz, shared = extent(a.shape, ux, uz) + extent(b.shape, ux, uz) - Math.abs(along);
    if (shared < depth) {depth = shared; const sign = along < 0 ? -1 : 1; nx = sign * ux; nz = sign * uz;}
  }
  return {depth, nx, nz};
}
// Whether a vehicle's body stands in the sight line from the camera to a point [east, up, south].
function screens(vehicle, eye, point) {
  const {length, width, height} = vehicle.kind.shape, fx = Math.sin(vehicle.heading), fz = -Math.cos(vehicle.heading);
  const local = p => [(p[0] - vehicle.x[0]) * fx + (p[2] - vehicle.x[1]) * fz, p[1] - .5 * height, -(p[0] - vehicle.x[0]) * fz + (p[2] - vehicle.x[1]) * fx];
  const from = local(eye), to = local(point), half = [.5 * length, .5 * height, .5 * width];
  // The stretch of the line that lies inside the body, short of the point itself.
  let enter = 0, leave = .97;
  for (let k = 0; k < 3; k++) {
    const step = to[k] - from[k];
    if (Math.abs(step) < 1e-9) {if (Math.abs(from[k]) > half[k]) return false; continue;}
    const one = (-half[k] - from[k]) / step, other = (half[k] - from[k]) / step;
    enter = Math.max(enter, Math.min(one, other)); leave = Math.min(leave, Math.max(one, other));
    if (enter >= leave) return false;
  }
  return true;
}

// One of a track's filters: its state [east, south, east speed, south speed], its 4 by 4 covariance, and how far it is believed.
function carried(model, dt, forward, side, sx, sz) {
  const {x, P} = model;
  x[0] += dt * x[2]; x[1] += dt * x[3];
  // P <- F P F' + Q, with the acceleration noise long along the heading
  for (let i = 0; i < 2; i++) for (let j = 0; j < 4; j++) P[4 * i + j] += dt * P[4 * (i + 2) + j];
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) P[4 * i + j] += dt * P[4 * i + j + 2];
  const extra = forward * forward - side * side;
  const a = [side * side + extra * sx * sx, extra * sx * sz, side * side + extra * sz * sz];
  const d2 = dt * dt, d3 = d2 * dt / 2, d4 = d2 * d2 / 4;
  P[0] += d4 * a[0]; P[1] += d4 * a[1]; P[4] += d4 * a[1]; P[5] += d4 * a[2];
  P[2] += d3 * a[0]; P[3] += d3 * a[1]; P[6] += d3 * a[1]; P[7] += d3 * a[2];
  P[8] += d3 * a[0]; P[12] += d3 * a[1]; P[9] += d3 * a[1]; P[13] += d3 * a[2];
  P[10] += d2 * a[0]; P[11] += d2 * a[1]; P[14] += d2 * a[1]; P[15] += d2 * a[2];
}
// The filter corrected by a ground position with noise [xx, xz, zz]; answers how likely that position was to it.
function corrected(model, zx, zz, r) {
  const {x, P} = model, dx = zx - x[0], dz = zz - x[1];
  const a = P[0] + r[0], b = P[1] + r[1], d = P[5] + r[2], det = a * d - b * b;
  const K = new Float64Array(8);
  for (let i = 0; i < 4; i++) {
    const px = P[4 * i], pz = P[4 * i + 1];
    K[2 * i] = (px * d - pz * b) / det; K[2 * i + 1] = (pz * a - px * b) / det;
  }
  for (let i = 0; i < 4; i++) x[i] += K[2 * i] * dx + K[2 * i + 1] * dz;
  const top = P.slice(0, 4), next = P.slice(4, 8);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) P[4 * i + j] -= K[2 * i] * top[j] + K[2 * i + 1] * next[j];
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) P[4 * i + j] = P[4 * j + i] = .5 * (P[4 * i + j] + P[4 * j + i]);
  const far = (d * dx * dx - 2 * b * dx * dz + a * dz * dz) / det;
  return Math.exp(-.5 * Math.min(far, 18)) / (TAU * Math.sqrt(det));
}

// One detection as a reading of where an object is, kept a little while for the question whether it stands.
const sample = (time, m, r) => ({time, x: m.x, z: m.z, r});
// The mean place, time and noise of some readings.
function mean(rows) {
  let x = 0, z = 0, at = 0, xx = 0, xz = 0, zz = 0;
  for (const row of rows) {x += row.x; z += row.z; at += row.time; xx += row.r[0]; xz += row.r[1]; zz += row.r[2];}
  const n = rows.length;
  return {x: x / n, z: z / n, time: at / n, r: [xx / n, xz / n, zz / n]};
}
// How far the step (dx, dz) reaches, in units of the spread [xx, xz, zz] in its own direction.
function reach(dx, dz, [xx, xz, zz]) {
  const det = xx * zz - xz * xz;
  return det > 0 ? Math.sqrt(Math.max(0, zz * dx * dx - 2 * xz * dx * dz + xx * dz * dz) / det) : Infinity;
}

class Track {
  // `tempo`: how many times faster the camera loop runs than the figures were measured at (INTERVAL_S).
  constructor(m, time, id, tempo = 1) {
    const kind = CLASSES.get(m.label);
    this.serial = id; this.id = null; this.family = m.family; this.label = m.label; this.tempo = tempo;
    this.born = this.seen = this.time = time;
    this.hits = 1; this.confirmed = false; this.drawn = false; this.shownAt = null; this.misses = 0; this.lostAt = null;
    this.x = new Float64Array(4); this.P = new Float64Array(16);
    this.still = false; this.rest = null; this.recent = [sample(time, m, m.r)]; this.strides = []; this.rowAt = null;
    this.cruised = 0; this.travelled = false; this.stoodAt = null;
    // Position as sure as the first detection; velocity unknown within the class's speed.
    this.move([m.x, m.z, 0, 0], m.r, (Math.min(kind.fastest, 12) / 2) ** 2, .6);
    this.y = m.y; this.vy = 0; this.yy = m.up || .05; this.vv = 4;
    this.heading = 0; this.headingKnown = false; this.headingVariance = Math.PI ** 2; this.lead = 0; this.turnBudget = Math.PI;
    this.noseRange = Infinity;
    this.swing = 0; this.swings = 0; this.away = 0; this.turning = false; this.tailFirst = 0;
    this.axisSwing = 0; this.axisSwings = 0; this.axisAside = 0;
    this.votes = new Map(); this.confidence = m.q; this.parking = m.parked ? .6 : 0; this.parked = m.parked; this.last = m; this.range = m.range;
    this.offRoad = false;
    this.aboutFace = 0;
    // The belief of where a walker or a rider faces (FACING), and when the drawn heading was last put another way
    // round at once: the map does not turn the body through the angle between.
    this.facing = null; this.turned = time; this.settled = false; this.sided = false;
    // The share of the last second's exposures in which it was detected; whether traffic hides it now; how far
    // it is drawn from its own estimate so as to lie in no other body; whether it is left out of the drawing
    // because it lies in one, and since when the ground has been clear.
    this.rate = .5; this.screened = false; this.veil = 0; this.shift = [0, 0]; this.placed = false; this.crowded = false; this.clearSince = null;
    this.vote(m);
  }
  get kind() {return CLASSES.get(this.label);}
  // Parked: the detector says so, or the vehicle is where no carriageway is mapped (a bay, a forecourt). A
  // detector that answers a parked car as any other car leaves the second as the only sign.
  get aside() {return this.parked || this.offRoad;}
  // On the road, or seen travelling: what turns, and shows its nose by going. A vehicle standing aside does
  // neither, and its detections wander enough to look like both.
  get mover() {return !this.aside || this.travelled;}
  // How this object comes to a stand and sets off again (STANDS).
  get stands() {return this.family === 'vehicle' && this.aside && !this.travelled ? STANDS.parked : STANDS[this.family];}
  get speed() {return Math.hypot(this.x[2], this.x[3]);}

  // Both moving filters begun at one state: position spread [xx, xz, zz], speed spread, and the steady one's share.
  move(state, spread, speed, steady) {
    const begin = share => ({share, x: Float64Array.from(state),
      P: Float64Array.of(spread[0], spread[1], 0, 0, spread[1], spread[2], 0, 0, 0, 0, speed, 0, 0, 0, 0, speed)});
    this.models = [begin(steady), begin(1 - steady)];
    this.blend();
  }
  // What is drawn: the resting place of a standing object, otherwise the filters' states weighed by how far
  // each is believed, with their spread.
  blend() {
    const {x, P, models} = this;
    x.fill(0); P.fill(0);
    if (this.still) {
      const [xx, xz, zz] = this.rest.P;
      x[0] = this.rest.x; x[1] = this.rest.z; P[0] = xx; P[1] = P[4] = xz; P[5] = zz;
      return;
    }
    for (const model of models) for (let i = 0; i < 4; i++) x[i] += model.share * model.x[i];
    for (const model of models) for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      P[4 * i + j] += model.share * (model.P[4 * i + j] + (model.x[i] - x[i]) * (model.x[j] - x[j]));
    }
  }

  // The filters carried to `time`. Before that each takes over a part of the other's estimate, in proportion to
  // how often an object changes from that way of moving to its own. A standing object stays where it is.
  predict(time) {
    const dt = time - this.time;
    if (!(dt > 0)) return;
    this.time = time;
    const kind = this.kind;
    if (!this.still) {
      const {models} = this;
      const change = (i, j) => Math.min(.45, CHANGES[i][j] * dt);
      const mixed = models.map((model, j) => {
        const other = models[1 - j], kept = model.share * (1 - change(j, 1 - j)), taken = other.share * change(1 - j, j);
        const share = kept + taken, a = kept / share, b = taken / share;
        const x = new Float64Array(4), P = new Float64Array(16);
        for (let k = 0; k < 4; k++) x[k] = a * model.x[k] + b * other.x[k];
        for (let k = 0; k < 4; k++) for (let l = 0; l < 4; l++) {
          P[4 * k + l] = a * (model.P[4 * k + l] + (model.x[k] - x[k]) * (model.x[l] - x[l])) + b * (other.P[4 * k + l] + (other.x[k] - x[k]) * (other.x[l] - x[l]));
        }
        return {share, x, P};
      });
      const known = this.headingKnown && this.speed > .8, sx = Math.sin(this.heading), sz = -Math.cos(this.heading);
      for (const [j, model] of mixed.entries()) {
        let [forward, side] = j === STEADY ? kind.steady : kind.agile;
        if (!known) side = forward = .6 * forward + .4 * side;
        // Round a bend the acceleration is across the heading, and far more than a lane change shows.
        else if (j === AGILE && kind.turn && this.mover) side = kind.turn;
        carried(model, dt, forward, side, sx, sz);
      }
      this.models = mixed;
      this.blend();
    }
    if (kind.air) {this.y += dt * this.vy; this.yy += dt * dt * this.vv + dt ** 4; this.vv += 4 * dt * dt;}
    // A heading is less sure the longer it goes unseen, and faster so while the object moves.
    const drift = (this.still ? .01 : this.family === 'vehicle' ? .12 + .04 * this.speed : 1.2) * dt;
    this.headingVariance = Math.min(Math.PI ** 2, this.headingVariance + drift * drift);
  }

  // The measurement noise of a detection as this track takes it: an answer of another class, or a long body
  // seen in part, says less about where the centre is.
  noise(m) {
    let [xx, xz, zz] = m.r;
    if (m.label !== this.label) {xx *= 4; xz *= 4; zz *= 4;}
    const share = this.family === 'vehicle' && this.headingKnown ? (ALONG_BODY.get(this.label) ?? 0) * (m.clipped ? 2 : 1) : 0;
    if (share) {
      const more = (share * this.kind.shape.length) ** 2, sx = Math.sin(this.heading), sz = -Math.cos(this.heading);
      xx += more * sx * sx; xz += more * sx * sz; zz += more * sz * sz;
    }
    return [xx, xz, zz];
  }
  // How far a detection lies from a state with spread P in units of their joint uncertainty, squared.
  distance(m, r = this.noise(m), state = this) {
    const {x, P} = state, dx = m.x - x[0], dz = m.z - x[1];
    // A standing object may just have set off.
    const slack = state === this && this.still ? this.stands.loose ** 2 : 0;
    const a = P[0] + r[0] + slack, b = P[1] + r[1], d = P[5] + r[2] + slack, det = a * d - b * b;
    return det > 0 ? (d * dx * dx - 2 * b * dx * dz + a * dz * dz) / det : Infinity;
  }

  correct(m, time) {
    let r = this.noise(m);
    this.recent.push(sample(time, m, r));
    while (this.recent.length > 64 * this.tempo || time - this.recent[0].time > 4) this.recent.shift();
    if (this.still) this.settle(m, r, time);
    else {
      // A detection that not even a hard manoeuvre explains is believed less, in proportion. (One that only the
      // steady filter fails to explain is no stray: the object is speeding up, braking or turning.)
      const far = this.distance(m, r, this.models[AGILE]);
      if (far > 9) r = r.map(value => value * far / 9);
      let total = 0;
      for (const model of this.models) {model.share *= corrected(model, m.x, m.z, r); total += model.share;}
      for (const model of this.models) {
        model.share = Math.max(.002, model.share / total);
        const fastest = this.kind.fastest, speed = Math.hypot(model.x[2], model.x[3]);
        if (speed > fastest) {model.x[2] *= fastest / speed; model.x[3] *= fastest / speed;}
      }
      total = this.models[0].share + this.models[1].share;
      for (const model of this.models) model.share /= total;
      this.blend();
      // Travelling: a second at a pace no wandering detection of a standing vehicle shows.
      if (this.speed > 2.5 && this.P[10] + this.P[15] < 1) this.cruised += Math.min(.2, time - this.seen);
      if (this.cruised > 1) this.travelled = true;
      this.pause(time);
    }
    this.blend();
    if (this.kind.air && m.up) {
      const gain = this.yy / (this.yy + m.up);
      this.y += gain * (m.y - this.y); this.yy *= 1 - gain;
    }
    if (this.lostAt != null) {this.lostAt = null; this.shownAt = time;}
    this.seen = time; this.hits++; this.misses = 0; this.last = m; this.range = m.range;
    // The running score and the parked answer follow the detections as fast in time at any tempo.
    const follow = share => this.tempo === 1 ? share : 1 - (1 - share) ** (1 / this.tempo);
    this.confidence += follow(.2) * (m.q - this.confidence);
    // One exposure in five of a parked car comes without the parked answer: the state changes only on a clear run.
    this.parking += follow(.15) * ((m.parked ? 1 : 0) - this.parking);
    if (this.parking > .6) this.parked = true; else if (this.parking < .25) this.parked = false;
    this.vote(m);
  }

  // Comes to a stand: the detections of the later half of the last two seconds lie where those of the earlier
  // half did, as nearly as one detection's spread in that direction allows.
  pause(time) {
    const rule = this.stands, seen = this.recent;
    if (!rule || time - this.born < 1.4 || seen.length < 8 || time - seen[0].time < 1.2 || this.speed > 1.5) return;
    const half = seen.length >> 1, early = mean(seen.slice(0, half)), late = mean(seen.slice(half));
    const dx = late.x - early.x, dz = late.z - early.z, moved = Math.hypot(dx, dz);
    if (late.time - early.time < .5 || (moved - rule.slack) * reach(dx, dz, late.r) > rule.share * moved) return;
    // Not while the newest detections lie away from the rest: it has just set off.
    const all = mean(seen), newest = mean(seen.slice(-Math.round(6 * this.tempo))), ox = newest.x - all.x, oz = newest.z - all.z;
    if (Math.hypot(ox, oz) > rule.step && reach(ox, oz, newest.r) > rule.spreads) return;
    this.still = true; this.strides = []; this.stoodAt = time;
    this.rest = {x: all.x, z: all.z, P: all.r.map(value => value / 60)};
  }
  // A standing object's resting place takes each detection as one more reading of it; the newest ones lying
  // clearly to one side of it mean that it has set off.
  settle(m, r, time) {
    const rule = this.stands, rest = this.rest, strides = this.strides;
    strides.push({time, x: m.x - rest.x, z: m.z - rest.z, r});
    while (strides.length > Math.round(6 * this.tempo) || time - strides[0].time > 1.2) strides.shift();
    const now = mean(strides), shift = Math.hypot(now.x, now.z);
    if (strides.length >= Math.round(3 * this.tempo) && time - strides[0].time >= .12 && shift > rule.step && reach(now.x, now.z, now.r) > rule.spreads) {
      // It sets off from where the newest detections lie and is followed as a manoeuvre. If they lie farther
      // and farther that way it is given that pace; if they only lie elsewhere (the view of it changed) none.
      const half = strides.length >> 1, early = mean(strides.slice(0, half)), late = mean(strides.slice(half));
      const gained = ((late.x - early.x) * now.x + (late.z - early.z) * now.z) / shift;
      const pace = clamp(gained / Math.max(.04, late.time - early.time), 0, rule.pace) / shift;
      this.still = false; this.rest = null; this.strides = [];
      this.move([rest.x + now.x, rest.z + now.z, pace * now.x, pace * now.z], now.r.map(value => .5 * value), 2 * rule.pace ** 2, .2);
      return;
    }
    // A vehicle that has stood long where the detector calls it parked is parked, wherever it came from.
    if (this.travelled && this.aside && time - this.stoodAt > 15) {this.travelled = false; this.cruised = 0;}
    // A standing vehicle is seen from one side and then from another, and the detector's centre moves along the
    // body with the view (measured: up to a metre on a car). All detections from one viewpoint share that error,
    // so each says less about the resting place than its own scatter suggests.
    if (this.family === 'vehicle') {
      const shared = (.07 * this.kind.shape.length) ** 2, sx = Math.sin(this.heading), sz = -Math.cos(this.heading);
      r = this.headingKnown ? [r[0] + shared * sx * sx, r[1] + shared * sx * sz, r[2] + shared * sz * sz] : [r[0] + .5 * shared, r[1], r[2] + .5 * shared];
    }
    let [xx, xz, zz] = rest.P;
    const least = 1 / (rule.count * this.tempo), known = (xx + zz) / (r[0] + r[2]);
    if (known < least) {xx += (least - known) * r[0]; xz += (least - known) * r[1]; zz += (least - known) * r[2];}
    const a = xx + r[0], b = xz + r[1], d = zz + r[2], det = a * d - b * b;
    const k00 = (xx * d - xz * b) / det, k01 = (xz * a - xx * b) / det, k10 = (xz * d - zz * b) / det, k11 = (zz * a - xz * b) / det;
    const dx = m.x - rest.x, dz = m.z - rest.z;
    rest.x += k00 * dx + k01 * dz; rest.z += k10 * dx + k11 * dz;
    rest.P = [xx - k00 * xx - k01 * xz, xz - k00 * xz - k01 * zz, zz - k10 * xz - k11 * zz];
  }

  // One reading of a single number that is a straight-line function of the state (value = h . state), taken by
  // both moving filters.
  observe(h, value, variance) {
    for (const model of this.models) {
      const {x, P} = model, ph = new Float64Array(4);
      let expected = 0, s = variance;
      for (let i = 0; i < 4; i++) {expected += h[i] * x[i]; for (let k = 0; k < 4; k++) ph[i] += P[4 * i + k] * h[k];}
      for (let i = 0; i < 4; i++) s += h[i] * ph[i];
      const innovation = value - expected;
      for (let i = 0; i < 4; i++) x[i] += ph[i] * innovation / s;
      for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) P[4 * i + k] -= ph[i] * ph[k] / s;
    }
    this.blend();
  }
  // The street under a travelling vehicle: it keeps to its lane and moves along the way.
  // `lanes` is what has been learned of where the lanes lie, `m` the detection just used (null in an exposure
  // that missed the track).
  lane(street, lanes, m) {
    if (this.family !== 'vehicle' || this.still || this.turning || !street || street.junction || !street.divided || !this.headingKnown) return;
    if (Math.abs(street.across) > street.half + .6 || Math.abs(halfTurn(this.heading, street.bearing)) > 30 * rad) return;
    const [nx, nz] = street.normal, base = nx * street.centre[0] + nz * street.centre[1];
    // `across` grows to the left of the way's own direction: a vehicle travelling with the way is on its right.
    const withWay = this.speed > 1.2 ? Math.cos(Math.atan2(this.x[2], -this.x[3]) - street.bearing) > 0 : Math.cos(this.heading - street.bearing) > 0;
    const middle = (withWay ? -1 : 1) * LANE.offset * street.half, key = street.road + (withWay ? '>' : '<');
    let lane = lanes.get(key);
    if (m && this.confirmed && this.hits >= 25 * this.tempo && this.speed > 1.5 && m.range < LANE.near && m.label === this.label) {
      const seen = nx * m.x + nz * m.z - base;
      if (Math.abs(seen - (lane?.offset ?? middle)) < LANE.reach) {
        lane ??= {offset: middle, count: 0};
        lane.count++; lane.offset += (seen - lane.offset) / Math.min(lane.count, LANE.memory);
        lanes.set(key, lane);
      }
    }
    const expected = lane && lane.count >= LANE.count ? lane.offset : middle;
    this.observe([nx, nz, 0, 0], base + expected, LANE.sigma ** 2);
    this.observe([0, 0, nx, nz], 0, LANE.drift ** 2);
  }

  // Standing side by side with other vehicles along the line `row`: it stands across that line, whichever
  // end leads.
  abreast(row, time) {
    const across = row + Math.PI / 2;
    if (!this.headingKnown) {this.heading = wrap(across); this.headingKnown = true;}
    else {
      // Squared to the row at once the first time; after that it follows the row line no faster than a slow turn,
      // because the line itself settles as the vehicles' places do.
      const off = halfTurn(this.heading, across), most = this.rowAt == null ? Math.PI : 12 * rad * Math.max(0, time - this.rowAt);
      this.heading = wrap(this.heading + clamp(off, -most, most));
    }
    this.headingVariance = (8 * rad) ** 2; this.rowAt = time;
  }

  // Every answer counts for the classes that tend to give it, and for as much in a second at any tempo.
  vote(m) {
    const table = ANSWERS[this.family];
    if (!table) return;
    const weight = (m.weak ? .4 : clamp(m.q / .5, .5, 1.5)) / this.tempo;
    let best = this.label, top = -Infinity;
    for (const [label, answers] of Object.entries(table)) {
      const key = Number(label);
      let value = (this.votes.get(key) ?? 0) + weight * Math.log(answers[m.label] ?? .01);
      // A rider keeps up a speed no walker does.
      if (this.family === 'people' && (key === 9 || key === 10) && this.speed > 2.8 && this.hits > 6 * this.tempo) value += .12 / this.tempo;
      this.votes.set(key, value);
      if (value > top) {top = value; best = key;}
    }
    // Kept relative to the likeliest class, and never so far behind that later answers cannot bring a class back.
    for (const [key, value] of this.votes) this.votes.set(key, Math.max(-8, value - top));
    if (best !== this.label && -(this.votes.get(this.label) ?? -Infinity) >= CLASS_LEAD) this.label = best;
  }

  // Where a walker or a rider faces (FACING). `m` is the detection just used (null in an exposure that missed
  // the track), `eye` the camera's place, `way` the walking way the figure is on.
  believe(m, eye, way, dt, sides) {
    const n = FACING.bins, step = TAU / n;
    // The side of the way it is on, and what the figures seen on that side before it did.
    const side = way && sides && Math.abs(way.across) > FACING.side.clear ? way.road + (way.across > 0 ? '<' : '>') + (this.label === 9 || this.label === 10 ? 'r' : 'w') : null;
    const went = side ? sides.get(side) : null;
    const base = facingPrior(way, went ? clamp((went.with + 1) / (went.with + went.against + 2), 1 - FACING.side.most, FACING.side.most) : .5);
    let p = this.facing ??= Float64Array.from(base), course = null;
    if (dt > 0) {
      const turns = FACING.turn[0] + (FACING.turn[1] - FACING.turn[0]) * (this.still ? 0 : this.models[AGILE].share);
      const wander = Math.max(.35, turns * rad * Math.sqrt(dt) / step), reach = Math.ceil(3 * wander);
      const back = Math.min(.5, FACING.leak * dt), next = new Float64Array(n);
      let sum = 0;
      const kernel = Array.from({length: 2 * reach + 1}, (_, j) => {const w = Math.exp(-.5 * ((j - reach) / wander) ** 2); sum += w; return w;});
      for (let k = 0; k < n; k++) {
        let value = 0;
        for (let j = -reach; j <= reach; j++) value += kernel[j + reach] * p[((k - j) % n + n) % n];
        next[k] = (1 - back) * value / sum + back * base[k];
      }
      p = this.facing = next;
    }
    if (m && !this.still) {
      // This detection's velocity, with the spread it really has: wide along the line of sight, narrow across.
      const dx = this.x[0] - eye[0], dz = this.x[1] - eye[2], range = Math.hypot(dx, dz) || 1, rx = dx / range, rz = dz / range;
      const more = this.label === 9 || this.label === 10 ? FACING.wheels : 1;
      const along = more * (FACING.along[0] + FACING.along[1] * range * range), across = more * (FACING.across[0] + FACING.across[1] * range);
      const a = this.P[10] + along * along * rx * rx + across * across * rz * rz;
      const b = this.P[11] + (along * along - across * across) * rx * rz;
      const c = this.P[15] + along * along * rz * rz + across * across * rx * rx;
      const det = a * c - b * b;
      const span = dt > 0 ? dt : INTERVAL_S / this.tempo, memory = FACING.memory[0] * (1 + (range / FACING.memory[1]) ** 2);
      if (det > 0) {
        const ix = (c * this.x[2] - b * this.x[3]) / det, iz = (a * this.x[3] - b * this.x[2]) / det;
        const weight = Math.min(1, span / memory);
        let total = 0;
        for (let k = 0; k < n; k++) {
          // Going this way at whatever speed fits best, against standing.
          const ux = Math.sin(k * step), uz = -Math.cos(k * step), told = ux * ix + uz * iz;
          if (told > 0) p[k] *= Math.exp(weight * Math.min(30, .5 * told * told * det / (c * ux * ux - 2 * b * ux * uz + a * uz * uz)));
          total += p[k];
        }
        for (let k = 0; k < n; k++) p[k] /= total;
      }
      // The course itself, and how sure its direction is: the spread across it against the speed.
      const speed = this.speed;
      if (speed > .25) {
        const px = -this.x[3] / speed, pz = this.x[2] / speed;
        course = {angle: Math.atan2(this.x[2], -this.x[3]), spread: Math.atan2(Math.sqrt(Math.max(0, a * px * px + 2 * b * px * pz + c * pz * pz)), speed), memory, span};
      }
    }
    const lobe = centre => {
      const span = Math.round(FACING.lobe * rad / step), at = Math.round(centre / step);
      let mass = 0, east = 0, north = 0;
      for (let j = -span; j <= span; j++) {const k = ((at + j) % n + n) % n; mass += p[k]; east += p[k] * Math.sin(k * step); north += p[k] * Math.cos(k * step);}
      return {mass, angle: Math.atan2(east, north)};
    };
    let top = 0;
    for (let k = 1; k < n; k++) if (p[k] > p[top]) top = k;
    const best = lobe(top * step);
    let mine = this.headingKnown ? lobe(this.heading) : null;
    if (!mine) {
      if (best.mass < FACING.known) return;
      mine = best; this.heading = best.angle; this.headingKnown = true; this.turned = this.time; this.headingVariance = (FACING.lobe * rad) ** 2;
    } else if (Math.abs(wrap(best.angle - this.heading)) > FACING.apart * rad && best.mass > (this.settled ? FACING.lead : FACING.early) * mine.mass) {
      mine = best; this.heading = best.angle; this.turned = this.time; this.headingVariance = (FACING.lobe * rad) ** 2; this.settled = false;
    }
    if (mine.mass >= FACING.settled) this.settled = true;
    // Inside the lobe: the course, as far as its direction is sure; without one, the middle of the lobe.
    const [widest, home] = FACING.fine;
    if (dt > 0) this.headingVariance += (FACING.turn[0] * rad) ** 2 * dt;
    const told = course && course.spread < widest * rad && Math.abs(wrap(course.angle - mine.angle)) < FACING.lobe * rad ? course : null;
    if (told) {
      const gain = this.headingVariance / (this.headingVariance + told.spread ** 2 * Math.max(1, told.memory / told.span));
      this.heading = wrap(this.heading + gain * wrap(told.angle - this.heading));
      this.headingVariance = Math.max((1.5 * rad) ** 2, (1 - gain) * this.headingVariance);
    } else if (dt > 0) this.heading = wrap(this.heading + Math.min(1, dt / home) * wrap(mine.angle - this.heading));
    // Never outside the lobe it is believed in.
    this.heading = wrap(mine.angle + clamp(wrap(this.heading - mine.angle), -FACING.lobe * rad, FACING.lobe * rad));
    // Counted once for its side of the way, when it is near and sure.
    if (side && !this.sided && m && told && mine.mass >= FACING.side.sure && m.range < FACING.side.near && Math.abs(Math.cos(this.heading - way.bearing)) > .7) {
      const tally = sides.get(side) ?? {with: 0, against: 0};
      tally[Math.cos(this.heading - way.bearing) > 0 ? 'with' : 'against']++;
      sides.set(side, tally); this.sided = true;
    }
  }

  // Heading, once an exposure. `m` is the detection just used (null in an exposure that missed the track),
  // `street` the mapped way under it, `first` its very first exposure, `eye` the camera's place, `walk` the
  // walking way under someone on foot or on two wheels.
  face(m, street, dt, first, eye = null, walk = null, sides = null) {
    const vehicle = this.family === 'vehicle', speed = this.speed;
    const course = Math.atan2(this.x[2], -this.x[3]);
    if (this.family === 'people' && eye) {this.believe(m, eye, walk, dt, sides); return;}
    if (!vehicle) {
      // Walkers, riders and fliers face the way they go, and keep facing it when they stop. The course of a new
      // track is poor for its first second, and a course that points the other way must last before it is believed.
      const unsure = Math.sqrt(.5 * (this.P[10] + this.P[15])), people = this.family === 'people';
      if (speed > (people ? .6 : 1.0) && unsure < .35 * speed && !this.still && this.time - this.born > (people ? .8 : .3)) {
        const off = wrap(course - this.heading);
        if (!this.headingKnown) {this.heading = course; this.headingKnown = true;}
        else if (Math.abs(off) > 2.1 && (this.aboutFace += dt) < .5) return;
        else this.heading = wrap(this.heading + clamp(dt / .6, 0, 1) * off);
        if (Math.abs(off) <= 2.1) this.aboutFace = 0;
      }
      return;
    }
    const join = (axis, sigma) => {
      // One more reading of the axis, weighed against what is known.
      const variance = sigma * sigma;
      if (!this.headingKnown) {this.heading = axis; this.headingKnown = true; this.headingVariance = variance; return;}
      const gain = this.headingVariance / (this.headingVariance + variance);
      const step = clamp(gain * halfTurn(this.heading, axis), -this.turnBudget, this.turnBudget);
      this.turnBudget -= Math.abs(step);
      this.heading = wrap(this.heading + step);
      this.headingVariance = Math.max((1.5 * rad) ** 2, (1 - gain) * this.headingVariance);
    };
    // In a row of standing vehicles the row says how it stands. Of a parked vehicle the detector's fainter
    // answers are as often wrong as right (measured), so only the clear ones count.
    const inRow = this.still && this.rowAt != null && this.time - this.rowAt < .5;
    // Turning. A vehicle goes nose first, so where its course goes its body follows. Going straight, the
    // heading is held by many agreeing readings and gives way to a new one only slowly; in a turn that leaves
    // the body drawn the old way while it moves round the bend, a bus at the end of its road tail first. So
    // when the course lies to one side of the heading exposure after exposure, the vehicle is turning: the
    // heading is then no surer than that difference, the street it is leaving is not asked, and of the
    // detector's fainter axis answers only one that agrees with the course (measured: in a tight turn they can
    // be a quarter turn out for seconds). Its strong answers stay within some twenty degrees in a turn too
    // (measured), and lead the course there, so they are always heard.
    const steady = speed > 1.5 && !this.still && this.headingKnown ? Math.sqrt(.5 * (this.P[10] + this.P[15])) : Infinity;
    if (steady < .45 * speed) {
      const off = halfTurn(this.heading, course), aside = Math.abs(off) > 5 * rad;
      this.swings = aside && off * this.swing >= 0 ? this.swings + 1 : aside ? 1 : 0;
      this.swing += .35 * (off - this.swing);
    } else {this.swing *= .7; this.swings = 0;}
    // On a street the lane holds the course to the street, so there the first sign is the detector's: clear
    // answers a good way off the street's direction, to one side, exposure after exposure. They only lift the
    // lane and the street; the heading still follows the course.
    const clear = m && m.label === this.label ? (m.axis != null && m.axisStrength >= .5 ? m.axis : m.nose != null && m.noseStrength >= .65 ? m.nose : null) : null;
    if (!street || this.still) this.away = 0;
    else if (clear != null) {
      const off = halfTurn(street.bearing, clear);
      this.away = Math.abs(off) > 20 * rad ? (off * this.away > 0 ? this.away + Math.sign(off) : Math.sign(off)) : 0;
    }
    this.turning = this.mover && (this.swings >= 3 && Math.abs(this.swing) > 9 * rad || Math.abs(this.away) >= 3);
    if (this.turning) this.headingVariance = Math.max(this.headingVariance, this.swing * this.swing);
    // The detector's clear answers lying to one side of the heading, answer after answer (AXIS_LAG).
    if (m && m.axis != null && m.axisStrength >= .5 && m.label === this.label && this.headingKnown && !this.still && !inRow) {
      const off = halfTurn(this.heading, m.axis), aside = Math.abs(off) > AXIS_LAG.aside * rad;
      // Counted as time as well as answers, so that a faster or a slower camera loop is told the same thing.
      const same = aside && off * this.axisSwing >= 0;
      this.axisSwings = same ? this.axisSwings + 1 : aside ? 1 : 0;
      this.axisAside = same ? this.axisAside + dt : 0;
      this.axisSwing += (1 - Math.exp(-(dt > 0 ? dt : INTERVAL_S / this.tempo) / AXIS_LAG.mean)) * (off - this.axisSwing);
    } else if (this.still) {this.axisSwing = 0; this.axisSwings = 0; this.axisAside = 0;}
    // Once the answers have led the heading away it follows them until they lie on it again (`near` degrees),
    // so a body in a long turn is followed round evenly, not in catches.
    const clearAnswer = m && m.axis != null && m.axisStrength >= .5 && m.label === this.label;
    if (clearAnswer) this.answeredAt = this.time;
    const lagging = this.axisSwings >= AXIS_LAG.answers && this.axisAside >= AXIS_LAG.time && Math.abs(this.axisSwing) > AXIS_LAG.aside * rad;
    this.following = !this.still && (lagging || Boolean(this.following) && Math.abs(this.axisSwing) > AXIS_LAG.near * rad && this.time - (this.answeredAt ?? -Infinity) < .5);
    if (this.following && dt > 0) {
      // The heading closes on where the answers lie on average, not on each answer: steadily, and no later.
      const step = this.axisSwing * Math.min(1, dt / AXIS_LAG.close);
      this.heading = wrap(this.heading + step); this.axisSwing -= step; this.laggedAt = this.time;
    }
    // A body turns no faster than its wheels allow.
    this.turnBudget = dt > 0 ? (Math.min(1.4, speed * (this.turning ? 1 : .7) / this.kind.wheelbase) + (this.turning ? .35 : .2)) * dt : Math.PI;
    if (m && m.axis != null && m.axisStrength >= (m.parked ? .5 : .3) && m.label === this.label && !inRow
        && !(this.turning && m.axisStrength < .8 && Math.abs(halfTurn(course, m.axis)) > 40 * rad)) {
      join(m.axis, AXIS_DEG[m.axisStrength >= .8 ? 0 : m.axisStrength >= .5 ? 1 : 2] * rad * (m.parked ? 1.6 : 1) * (this.still ? 1.5 : 1));
    }
    const along = street && !street.junction && Math.abs(street.across) <= street.half + .4;
    // A vehicle on a street lies along it unless it is seen turned away from it.
    if (along && !this.still && !this.turning && (!this.headingKnown || Math.abs(halfTurn(this.heading, street.bearing)) < 32 * rad)) join(street.bearing, 6 * rad);
    // A vehicle whose course is clear shows which end leads by travelling. (A parked car's first detections
    // wander, and for a second or so that can look like a course.)
    const travelling = this.mover && speed > 1.8 && steady < .3 * speed && this.time - this.born > 1.2;
    if (speed > 1.2 && !this.still) {
      const unsure = Math.sqrt(.5 * (this.P[10] + this.P[15]));
      join(course, Math.max(4 * rad, Math.atan2(unsure, speed)));
      // Which end leads: a vehicle travels nose first.
      this.lead += Math.sign(Math.cos(course - this.heading)) * Math.min(1.2, .8 * speed * Math.max(dt, .03));
    }
    // Travelling tail first for a moment, it is facing the other way: nothing on a road backs up at this pace.
    // Not in a turn, nor while the heading is closing on the detector's answers: the course of a body that
    // turns comes round after the body, and for a second or two the two can lie more than a quarter turn apart.
    const settling = this.turning || this.time - (this.laggedAt ?? -Infinity) < 1.5;
    this.tailFirst = travelling && !settling && Math.cos(course - this.heading) < -.5 ? this.tailFirst + dt : 0;
    if (this.tailFirst > .4) {this.lead = -8; this.tailFirst = 0;}
    // The detector's nose answer speaks for a vehicle that stands or creeps. Of one that travels it is not
    // asked: its clear answers can be the wrong way round for seconds on end (measured), and each of them
    // used to count for more than a second of travel.
    if (m && m.nose != null && m.noseStrength >= .52 && m.label === this.label && !travelling) {
      const sure = this.label === 2 ? (m.noseStrength >= .8 ? .9 : .5) : (m.noseStrength >= .8 ? 2.4 : m.noseStrength >= .65 ? 1.2 : .4);
      const agrees = Math.cos(m.nose - this.heading) > 0;
      // A standing vehicle does not turn round: of its nose the nearest look decides. An answer against the
      // nose counts only from about as near as the nearest answer that was for it.
      if (agrees) this.noseRange = Math.min(this.noseRange, m.range);
      if (agrees || !this.still || m.range <= 1.3 * this.noseRange) this.lead += (agrees ? 1 : -1) * sure;
    }
    if (first && street && street.divided && Math.abs(street.across) > .5) {
      // Right-hand traffic: left of the way's own direction, a vehicle travels against it.
      const expected = street.across > 0 ? street.bearing + Math.PI : street.bearing;
      this.lead += .8 * Math.sign(Math.cos(expected - this.heading));
    }
    this.lead = clamp(this.lead, -8, 8);
    // A first guess takes the likelier end at once; after that the nose turns round only on clear evidence, and a
    // standing vehicle's on clearer evidence still.
    if (this.lead < (first ? 0 : this.still ? -5 : -2.5)) {
      this.heading = wrap(this.heading + Math.PI); this.lead = first ? -this.lead : this.still ? 2.5 : 1;
      this.noseRange = m?.range ?? Infinity; this.turned = this.time;
    }
  }
}

export class TrafficFusion {
  // `nextId()` hands out identities shared with the other trackers of the view. A track takes one when it is first
  // shown, so the numbers an operator reads stay small; until then it is known by a serial of its own.
  // `tracking` is the installed detector's own measured figures, when its registry carries them (see `calibrate`).
  constructor(nextId = null, tracking = null) {
    calibrate(tracking);
    let own = 1;
    this.nextId = nextId ?? (() => own++);
    this.serial = 0;
    this.tracks = []; this.trees = new Map(); this.overlaps = new Map(); this.time = null;
    // Where the lanes of each street lie, learned from the vehicles seen on it (LANE), by street and direction.
    this.lanes = new Map();
    // Which way the people on each side of each way went (FACING.side), by way, side and whether on wheels.
    this.sides = new Map();
    // The usual time between exposures lately, and how many times faster that is than the figures were measured at.
    this.interval = INTERVAL_S; this.exposures = 0; this.tempo = 1;
  }

  // One exposure: `objects` are the detections as located by `wideTrafficObjects`, `pose` the receiver's pose,
  // `streets` the mapped ways, `hidden(point)` whether a wall stands between the camera and a point, `trees` the
  // mapped trees. Answers the tracks to draw.
  update(objects, pose, streets = [], hidden = null, trees = []) {
    const time = pose.time_s, frame = cameraFrame(pose);
    const dt = this.time == null ? 0 : Math.max(0, time - this.time);
    this.time = time;
    if (dt > 0) {
      // The mean of the last forty intervals or so; a pause in the stream counts as half a second at most.
      this.interval += (Math.min(dt, .5) - this.interval) / clamp(++this.exposures, 8, 40);
      const faster = INTERVAL_S / this.interval;
      this.tempo = faster < 7 / 6 ? 1 : Math.min(faster, 4);
    }
    const seen = objects.map(object => measurement(object, frame)).filter(Boolean);
    for (const track of this.tracks) {track.tempo = this.tempo; track.predict(time);}
    for (const family of Object.keys(FAMILIES)) this.pair(family, this.tracks.filter(t => t.family === family), seen.filter(m => m.family === family), time);
    const street = track => track.family === 'vehicle' && streets.length ? streetTangent(streets, track.x[0], track.x[1], true, true) : null;
    const walk = track => track.family === 'people' && streets.length ? walkingTangent(streets, track.x[0], track.x[1]) : null;
    this.screen(time, frame);
    const follow = .1 / this.tempo;
    for (const track of this.tracks) {
      // The street and the course keep speaking for a vehicle's heading between its detections.
      const hit = track.seen === time, first = hit && track.hits === 1, way = street(track);
      track.offRoad = track.family === 'vehicle' && streets.length > 0 && !way;
      track.face(hit ? track.last : null, way, first ? 0 : dt, first, frame.eye, walk(track), this.sides);
      track.lane(way, this.lanes, hit ? track.last : null);
      // An exposure in which traffic hides it is no miss.
      if (!hit && !track.screened) track.misses++;
      if (hit || !track.screened) track.rate += follow * ((hit ? 1 : 0) - track.rate);
    }
    this.rows(time);
    this.confirm(time);
    this.merge(time, frame);
    this.retire(time, frame, hidden);
    this.observeTrees(objects, frame, trees, time);
    return this.visible(time, frame, hidden, dt);
  }

  pair(family, tracks, seen, time) {
    const rule = FAMILIES[family];
    // A detection that lies on the body of a vehicle already shown is of that vehicle, whatever class it answers.
    const bodies = family === 'vehicle' ? tracks.filter(track => track.confirmed && track.headingKnown && time - track.seen <= 1) : [];
    const onBody = seen.map(m => bodies.filter(track => inside(track, m.x, m.z, 0, .2)));
    const costs = tracks.map(track => seen.map((m, column) => {
      if (onBody[column].length && !onBody[column].includes(track)) return Infinity;
      if (Math.hypot(m.x - track.x[0], m.z - track.x[1]) > rule.reach * (track.label === 12 ? 1.3 : 1)) return Infinity;
      // A weak answer, or a figure cut off by the edge of an image, may keep a shown track going; it never supports an unshown one.
      if ((m.weak || m.edge) && !track.confirmed) return Infinity;
      const distance = track.distance(m);
      if (!(distance < GATE)) return Infinity;
      return distance + (m.label === track.label ? 0 : 1.5) + (track.confirmed ? 0 : 1) + (m.weak ? 1 : 0) + (m.edge ? 2 : 0);
    }));
    const taken = new Set();
    for (const [row, column] of leastCostAssignment(costs)) {tracks[row].correct(seen[column], time); taken.add(column);}
    // What is left over is a second answer for an object already followed, or something new. A point on the
    // body of a shown track that was seen lately is that object again, however it was answered.
    const spare = seen.filter((m, index) => !taken.has(index)).sort((a, b) => b.q - a.q), born = [];
    const recent = family === 'vehicle' ? 1.0 : .25;
    const again = (track, m) => {
      if (track.confirmed && time - track.seen <= recent && inside(track, m.x, m.z, rule.same, .5)) return true;
      if (track.seen !== time) return false;
      // The same patch of one image answered twice, or another lens's view of what was just paired, right beside it.
      const view = sameView(m, track.last);
      return view === true || view === null && Math.hypot(m.x - track.x[0], m.z - track.x[1]) < 2 * rule.same && track.distance(m) < 6;
    };
    for (const m of spare) {
      const owner = tracks.find(track => again(track, m));
      if (owner) {if (sameView(m, owner.last) !== false) owner.vote(m); continue;}
      if (m.weak || m.edge) continue;
      if (born.some(other => Math.hypot(m.x - other.x, m.z - other.z) < rule.same || sameView(m, other) === true)) continue;
      born.push(m);
      this.tracks.push(new Track(m, time, ++this.serial, this.tempo));
    }
  }

  // Hidden behind traffic: not detected in this exposure, with a followed vehicle's body in the sight line to
  // both the middle and the top of it.
  screen(time, frame) {
    const vehicles = this.tracks.filter(track => track.family === 'vehicle' && track.confirmed && track.headingKnown && track.lostAt == null
      && track.confidence >= FAMILIES.vehicle.sure[1]);
    for (const track of this.tracks) {
      track.screened = false;
      if (track.seen === time || !track.confirmed || track.kind.air || !vehicles.length) continue;
      const height = track.kind.shape.height, x = track.x[0], z = track.x[1];
      const behind = up => vehicles.some(vehicle => vehicle !== track && screens(vehicle, frame.eye, [x, up, z]));
      track.screened = behind(.5 * height) && behind(.9 * height);
    }
  }

  // Vehicles standing side by side, nearer to one another than they are long, cannot lie along the line that
  // joins them: they stand across it, as in a row of parking bays or at a stop line.
  rows(time) {
    const standing = this.tracks.filter(track => track.family === 'vehicle' && track.confirmed && track.still && track.lostAt == null);
    const beside = (a, b) => {
      const apart = Math.hypot(a.x[0] - b.x[0], a.x[1] - b.x[1]);
      return apart > 1.9 && apart < .85 * Math.min(a.kind.shape.length, b.kind.shape.length);
    };
    const grouped = new Set();
    for (const first of standing) {
      if (grouped.has(first)) continue;
      const group = [first];
      grouped.add(first);
      for (let i = 0; i < group.length; i++) for (const other of standing) {
        if (!grouped.has(other) && beside(group[i], other)) {group.push(other); grouped.add(other);}
      }
      if (group.length < 2) continue;
      // The row line: the direction in which its vehicles are spread the most.
      let east = 0, south = 0, xx = 0, xz = 0, zz = 0;
      for (const track of group) {east += track.x[0] / group.length; south += track.x[1] / group.length;}
      for (const track of group) {const dx = track.x[0] - east, dz = track.x[1] - south; xx += dx * dx; xz += dx * dz; zz += dz * dz;}
      const line = .5 * Math.atan2(2 * xz, xx - zz), ux = Math.cos(line), uz = Math.sin(line);
      // A row goes on past an empty bay: a vehicle standing on the row line a bay or two farther is in the row.
      for (const other of standing) {
        if (grouped.has(other)) continue;
        const dx = other.x[0] - east, dz = other.x[1] - south;
        if (Math.abs(-dx * uz + dz * ux) < 1.5 && group.some(track => Math.hypot(track.x[0] - other.x[0], track.x[1] - other.x[1]) < 6.5)) {group.push(other); grouped.add(other);}
      }
      const row = Math.atan2(ux, -uz);
      for (const track of group) track.abreast(row, time);
    }
  }

  confirm(time) {
    for (const track of this.tracks) {
      if (track.confirmed) continue;
      const needed = Math.round(FAMILIES[track.family].hits * this.tempo);
      const quick = track.hits >= Math.round(2 * this.tempo) && track.confidence >= .6 && track.last.lenses > 1;
      if ((track.hits >= needed || quick) && time - track.born >= .06) {track.confirmed = true; track.shownAt = time; track.id = this.nextId();}
    }
  }

  // Two tracks on one spot are one object: the older shown one keeps its identity and takes the other's answers.
  merge(time, frame) {
    const gone = new Set(), tracks = this.tracks;
    // A flier is placed along its ray by its apparent size alone: the direction is good, the distance poor.
    const sight = track => {
      const dx = track.x[0] - frame.eye[0], dy = track.y - frame.eye[1], dz = track.x[1] - frame.eye[2], range = Math.hypot(dx, dy, dz) || 1;
      return {range, ray: [dx / range, dy / range, dz / range]};
    };
    for (let i = 0; i < tracks.length; i++) for (let j = i + 1; j < tracks.length; j++) {
      const a = tracks[i], b = tracks[j];
      if (a.family !== b.family || gone.has(a) || gone.has(b) || !a.confirmed && !b.confirmed) continue;
      const keep = a.confirmed !== b.confirmed ? (a.confirmed ? a : b) : a.born <= b.born ? a : b, drop = keep === a ? b : a;
      const dx = drop.x[0] - keep.x[0], dz = drop.x[1] - keep.x[1], apart = Math.hypot(dx, dz);
      let same = apart < FAMILIES[a.family].same;
      if (!same && a.family === 'vehicle' && keep.headingKnown) {
        // Two vehicle bodies cannot share ground.
        const sx = Math.sin(keep.heading), sz = -Math.cos(keep.heading), one = keep.kind.shape, other = drop.kind.shape;
        same = Math.abs(dx * sx + dz * sz) < .3 * (one.length + other.length) && Math.abs(-dx * sz + dz * sx) < .35 * (one.width + other.width);
      }
      if (!same && a.family === 'people' && apart < 1.3 && Math.hypot(drop.x[2] - keep.x[2], drop.x[3] - keep.x[3]) < .8 &&
          (Math.min(keep.speed, drop.speed) > 2.2 || [9, 10].includes(keep.label) || [9, 10].includes(drop.label))) {
        // A rider is often answered twice, as the rider and as what is ridden, a step apart and moving as one.
        same = true;
      }
      if (!same && a.kind.air) {
        // Two fliers in one direction at about one distance are one flier answered twice.
        const one = sight(keep), other = sight(drop), cosine = one.ray[0] * other.ray[0] + one.ray[1] * other.ray[1] + one.ray[2] * other.ray[2];
        same = cosine > Math.cos(3.5 * rad) && Math.abs(one.range - other.range) < Math.max(4, .35 * Math.min(one.range, other.range));
      }
      const key = a.serial < b.serial ? `${a.serial}/${b.serial}` : `${b.serial}/${a.serial}`;
      // Two people tracks both detected in this exposure on one patch of one image, a step apart at most: one
      // person answered twice. (Two vehicles on one patch are one behind the other.)
      if (!same && a.family === 'people' && a.seen === time && b.seen === time && apart < 2 * FAMILIES.people.same && sameView(a.last, b.last) === true) same = true;
      // Two people tracks that have begun to count as one go on counting until they are clearly apart again.
      if (!same && a.family === 'people' && this.overlaps.has(key) && apart < 1.5 * FAMILIES.people.same) same = true;
      if (!same) {this.overlaps.delete(key); continue;}
      const since = this.overlaps.get(key) ?? time;
      this.overlaps.set(key, since);
      if (drop.confirmed && time - since < .45) continue;
      for (const [label, value] of drop.votes) keep.votes.set(label, Math.max(-8, (keep.votes.get(label) ?? 0) + .25 * value));
      if (drop.seen > keep.seen) {keep.seen = drop.seen; keep.last = drop.last; keep.misses = 0;}
      gone.add(drop); this.overlaps.delete(key);
    }
    if (gone.size) this.tracks = tracks.filter(t => !gone.has(t));
  }

  // The share of exposures in which an object of a track's family is detected at its range (measured).
  expected(track, frame) {
    const range = Math.hypot(track.x[0] - frame.eye[0], track.x[1] - frame.eye[2]);
    return FAMILIES[track.family].seen[range < 10 ? 0 : range < 20 ? 1 : range < 30 ? 2 : range < 45 ? 3 : 4];
  }
  // How long a shown track stays drawn without a detection: as many exposures as its class is usually missed at
  // its range (one in twenty tracks would be dropped too soon), a few seconds if it stands. Hidden by a wall, it
  // is not expected to be seen at all.
  patience(track, frame, hidden) {
    const rule = FAMILIES[track.family], point = [track.x[0], track.y, track.x[1]];
    const range = Math.hypot(point[0] - frame.eye[0], point[2] - frame.eye[2]);
    const rate = rule.seen[range < 10 ? 0 : range < 20 ? 1 : range < 30 ? 2 : range < 45 ? 3 : 4];
    const misses = Math.round(clamp(Math.ceil(Math.log(.05) / Math.log(1 - Math.min(.97, rate))), 2, 14) * this.tempo);
    const concealed = Boolean(hidden?.(point));
    // Behind traffic an established track is kept for seconds: what hides it moves on.
    const screened = track.screened && track.hits >= SCREEN.hits * this.tempo && track.rate >= SCREEN.rate && track.confidence >= rule.sure[1] ? SCREEN[track.family] ?? 0 : 0;
    const hold = Math.max(track.still && track.hits >= 10 * this.tempo ? rule.rest : concealed ? 1.2 : 0, screened);
    return {misses, hold: Math.max(hold, .25), concealed};
  }
  retire(time, frame, hidden) {
    this.tracks = this.tracks.filter(track => {
      const silent = time - track.seen;
      if (!track.confirmed) return silent <= .5;
      if (track.lostAt == null) {
        const {misses, hold} = this.patience(track, frame, hidden);
        if (silent > hold && track.misses > misses || silent > Math.max(hold, 1.5)) track.lostAt = time;
      }
      return track.lostAt == null || time - track.lostAt <= FAMILIES[track.family].memory;
    });
  }

  // A mapped tree is shown once it has been seen twice, and stays while it keeps being seen.
  observeTrees(objects, frame, trees, time) {
    if (!trees?.length) return;
    for (const object of objects) {
      if (object.label !== 4 || object.weak) continue;
      const p = frame.world(object.p), reach = Math.min(6, 2.2 + .07 * object.range);
      let best = null, least = reach;
      for (const site of trees) {
        const d = Math.hypot(site.world[0] - p[0], site.world[2] - p[2]);
        if (d < least) {least = d; best = site;}
      }
      if (!best) continue;
      const entry = this.trees.get(best.key) ?? {site: best, hits: 0, first: time, seen: null, q: object.q, id: this.nextId()};
      if (entry.seen !== time) entry.hits++;
      entry.seen = time; entry.q += .2 * (object.q - entry.q); entry.object = object;
      this.trees.set(best.key, entry);
    }
    for (const [key, entry] of this.trees) if (time - entry.seen > (entry.hits >= 2 ? TREE_MEMORY_S : 1)) this.trees.delete(key);
  }

  // Bodies do not share ground (GROUND). `shown` are the ground objects that would be drawn in this exposure.
  // Each is given the place nearest its own estimate that lies in no other body, the surer one moved less; a
  // body that cannot be given one is left out of the drawing until the ground has been clear for a while.
  arrange(shown, time, dt) {
    const floor = GROUND.floor ** 2;
    // Established: its object is there. A vehicle that has settled where it is parked is; a track that is given
    // up, or hidden behind traffic and only carried on, is not.
    const settled = track => track.family === 'vehicle' && track.still && track.aside && track.hits >= 20 * this.tempo;
    const established = track => track.lostAt == null && (settled(track) || !track.screened && track.rate >= GROUND.rate && track.hits >= GROUND.hits * this.tempo);
    const body = track => {
      const shape = ground(track), {P} = track;
      const along = track.family === 'vehicle' && track.headingKnown ? (GROUND.body * track.kind.shape.length) ** 2 : 0;
      const spread = (nx, nz) => P[0] * nx * nx + 2 * P[1] * nx * nz + P[5] * nz * nz + floor + along * (nx * shape.fx + nz * shape.fz) ** 2;
      return {track, shape, spread, sure: established(track), x: track.x[0], z: track.x[1], reach: Math.hypot(...shape.half),
        // How much farther it may be moved in a direction: so many of its spreads that way, less what it has been moved already.
        room(nx, nz, rule) {return Math.max(rule.least, rule.spreads * Math.sqrt(spread(nx, nz))) - ((this.x - track.x[0]) * nx + (this.z - track.x[1]) * nz);}};
    };
    // What stands behind a track: how regularly it is detected, how long it has been followed, how sure the detector is of it.
    const support = track => track.lostAt != null ? -1 : settled(track) ? 3
      : track.rate + (track.seen === time ? .15 : 0) + .5 * Math.min(1, (time - track.born) / 6) + .2 * track.confidence;
    // Of two bodies that cannot both be drawn the established one stays; of two that are, or are not, a vehicle
    // before someone on foot, and otherwise the better founded.
    const yields = (a, b) => a.sure !== b.sure ? (a.sure ? b : a) : a.sure && a.track.family !== b.track.family ? (a.track.family === 'people' ? a : b)
      : support(a.track) < support(b.track) ? a : b;
    const settle = bodies => {
      for (let sweep = 0; sweep < 10; sweep++) {
        let moved = false;
        for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
          const a = bodies[i], b = bodies[j];
          if (Math.hypot(b.x - a.x, b.z - a.z) > a.reach + b.reach + GROUND.clear) continue;
          const {depth, nx, nz} = lying(a, b), need = depth + GROUND.clear;
          if (need <= 1e-3) continue;
          // Two established bodies are moved as far as it takes. Otherwise each by what its rule allows.
          const both = a.sure && b.sure, mixed = a.track.family !== b.track.family;
          const rule = one => mixed && one.track.family === 'people' ? GROUND.aside : GROUND;
          const va = a.spread(nx, nz), vb = b.spread(nx, nz);
          const ra = both ? Infinity : Math.max(0, a.room(-nx, -nz, rule(a))), rb = both ? Infinity : Math.max(0, b.room(nx, nz, rule(b)));
          let ma = need * va / (va + vb), mb = need - ma;
          if (ma > ra) {mb += ma - ra; ma = ra;}
          if (mb > rb) {ma = Math.min(ra, ma + mb - rb); mb = rb;}
          if (ma + mb < 1e-3) continue;
          a.x -= ma * nx; a.z -= ma * nz; b.x += mb * nx; b.z += mb * nz; moved = true;
        }
        if (!moved) break;
      }
    };
    let bodies = shown.filter(track => !track.crowded).map(body);
    for (let round = 0; round < 8; round++) {
      for (const one of bodies) {one.x = one.track.x[0]; one.z = one.track.x[1];}
      settle(bodies);
      const out = new Set();
      for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        if (out.has(a) || out.has(b) || a.sure && b.sure || Math.hypot(b.x - a.x, b.z - a.z) > a.reach + b.reach) continue;
        if (lying(a, b).depth > GROUND.deep) out.add(yields(a, b));
      }
      if (!out.size) break;
      for (const {track} of out) {track.crowded = true; track.clearSince = null; track.shift = [0, 0]; track.placed = false;}
      bodies = bodies.filter(one => !out.has(one));
    }
    // Moved to its place at a pace; put there at once when it is first drawn.
    const most = dt > 0 ? GROUND.pace * dt : Infinity;
    for (const one of bodies) {
      const {track} = one, dx = one.x - track.x[0] - track.shift[0], dz = one.z - track.x[1] - track.shift[1], far = Math.hypot(dx, dz);
      const share = track.placed && far > most ? most / far : 1;
      track.shift = [track.shift[0] + share * dx, track.shift[1] + share * dz];
      track.placed = true;
    }
    // A body left out comes back when it has become established, or when for a while it has lain in no drawn
    // body by more than it may itself be moved.
    for (const track of shown) {
      if (!track.crowded) continue;
      const own = body(track);
      const free = own.sure || !bodies.some(other => {
        if (Math.hypot(other.x - own.x, other.z - own.z) > own.reach + other.reach) return false;
        const {depth, nx, nz} = lying(own, other);
        return depth > GROUND.deep && depth + GROUND.clear > own.room(-nx, -nz, own.track.family !== other.track.family && own.track.family === 'people' ? GROUND.aside : GROUND);
      });
      if (!free) track.clearSince = null;
      else if (track.clearSince == null && !own.sure) track.clearSince = time;
      else if (own.sure || time - track.clearSince >= GROUND.settle) {track.crowded = false; track.clearSince = null;}
    }
  }

  visible(time, frame, hidden, dt = 0) {
    const rows = [], shown = [];
    for (const track of this.tracks) {
      if (!track.confirmed) continue;
      // Drawn once its detections have been sure enough, and until they are clearly not. A vehicle that the
      // detector calls parked and that has stood in one place is there however low its score (measured: none
      // of those tracks was of nothing).
      // Someone walking steadily is shown a little sooner (measured: fewer of those tracks are of nothing).
      const [show, hide] = FAMILIES[track.family].sure;
      const settled = track.family === 'vehicle' && track.still && track.aside;
      const walking = track.family === 'people' && !track.still && track.hits >= 12 * this.tempo && track.speed > .7 && track.speed < 1.8;
      if (!settled && (track.drawn ? track.confidence < hide : track.confidence < show - (walking ? .06 : 0))) {track.drawn = false; track.crowded = false; continue;}
      // Detected far less often than an object there would be, and not hidden by anything: it is a track that
      // lives on what passes by (measured: a walker's stale track is given every tenth detection of the people
      // who walk past it, and was drawn for as long as they kept coming).
      // (Measured on one flight: asked at every range it leaves out one true walker in fifty beyond 20 m, where a
      // walker is missed as often as not, and one drawing of nothing in six; asked within 20 m only, a third of that.)
      if (track.family === 'people') {
        const usual = this.expected(track, frame), sparse = !track.screened && time - track.born > 1.5 && track.rate < (track.sparse ? .6 : .45) * usual;
        track.sparse = sparse && !hidden?.([track.x[0], track.y, track.x[1]]);
        if (track.sparse) {track.drawn = false; track.crowded = false; continue;}
      }
      // A track that is given up, or is only remembered, takes no ground.
      if (track.lostAt != null && time - track.lostAt > FADE_OUT_S) continue;
      shown.push(track);
    }
    this.arrange(shown.filter(track => !track.kind.air), time, dt);
    for (const track of shown) {
      if (track.crowded) {track.drawn = false; continue;}
      if (!track.drawn) {track.drawn = true; track.shownAt = Math.max(track.shownAt, time - .5 * FADE_IN_S);}
      // A few missed exposures are the detector's ordinary misses: the object is still seen.
      const kind = track.kind, silent = time - track.seen, stale = silent > .3;
      // Missed exposures do not show. A track that is given up leaves quickly and is then only remembered.
      const leaving = track.lostAt == null ? 0 : clamp((time - track.lostAt) / FADE_OUT_S, 0, 1);
      const arriving = clamp((time - track.shownAt) / FADE_IN_S, 0, 1);
      track.veil += (dt > 0 ? 1 - Math.exp(-dt / SCREEN.ease) : 1) * ((track.screened && silent > SCREEN.after ? 1 : 0) - track.veil);
      const alpha = (.35 + .65 * arriving) * (1 - leaving) * (1 - SCREEN.veil * track.veil);
      if (alpha < .02) continue;
      const concealed = false, hold = .25;
      const world = [track.x[0] + track.shift[0], kind.air ? track.y : kind.shape.height / 2, track.x[1] + track.shift[1]];
      const moving = !track.still && track.speed > (track.family === 'vehicle' ? .45 : .3);
      // The velocity the map carries the object on by: the estimate, held back by as much as it is unsure (a
      // track a few detections old has a speed that is mostly noise).
      const pace = track.speed ** 2, sure = pace / (pace + .5 * (track.P[10] + track.P[15]) + 1e-9);
      const velocity = track.still ? [0, 0, 0] : [sure * track.x[2], kind.air ? track.vy : 0, sure * track.x[3]];
      const vehicle = track.family === 'vehicle', facing = track.headingKnown ? degrees(track.heading) : null;
      const last = track.last, crop = last.object.detectorCrop;
      const sigma = Math.sqrt(Math.max(track.P[0], track.P[5]));
      rows.push({
        id: track.id, label: track.label, world, bodyWorld: vehicle ? world : null, p: frame.local(world),
        age: stale ? silent : 0, seen: track.seen, hits: track.hits, q: track.confidence, trackConfidence: track.confidence,
        cameras: [...(last.object.cameras ?? [])], instance: true, groundContact: !kind.air, positionKind: 'wide_rgb',
        interval_m: last.object.interval_m, imageRegion: silent === 0 ? {cam: crop.cam, box: crop.box, detector: crop.detector} : null,
        dimensions: kind.shape, shapeKind: vehicle ? 'vehicle' : 'wide_rgb',
        headingDeg: facing, viewHeadingDeg: facing, headingSince: track.turned, axisDeg: vehicle && facing != null ? facing % 180 : null,
        bodyHeadingDeg: vehicle ? facing : null, bodyObservedAt: vehicle && facing != null ? track.seen : null,
        bodySource: vehicle && facing != null ? (moving ? 'rgb_road_motion' : 'rgb') : null, axisSource: vehicle ? 'kinematics' : null,
        courseDeg: moving ? degrees(Math.atan2(track.x[2], -track.x[3])) : null, speed: track.still ? 0 : track.speed,
        motion: moving ? 'moving' : 'stationary', velocity, positionSigma: sigma,
        kinematic: true, fused: true, displayAlpha: alpha, coasting: stale, remembered: false,
        occludedByBuilding: silent > hold && concealed, occludedByTraffic: track.screened, rangeRate: 0,
        ...(vehicle ? {laneIntent: 'unknown', travelDirection: null} : {}),
      });
    }
    for (const entry of this.trees.values()) {
      if (entry.hits < 2) continue;
      const silent = time - entry.seen, site = entry.site, object = entry.object;
      const alpha = 1 - clamp((silent - .7 * TREE_MEMORY_S) / (.3 * TREE_MEMORY_S), 0, 1);
      rows.push({
        id: entry.id, label: 4, mapKey: site.key, siteNE: site.siteNE, displayId: Number(site.key.slice(5)) + 1,
        world: site.world, bodyWorld: null, p: frame.local(site.world), age: silent, seen: entry.seen, hits: entry.hits, q: entry.q,
        trackConfidence: entry.q, cameras: [...(object.cameras ?? [])], instance: true, groundContact: true, positionKind: 'wide_rgb',
        interval_m: object.interval_m, imageRegion: null, dimensions: {...object.measurement.dimensions, height: site.height},
        shapeKind: 'wide_rgb', headingDeg: null, axisDeg: null, bodyHeadingDeg: null, courseDeg: null, speed: 0, motion: 'stationary',
        velocity: [0, 0, 0], positionSigma: 0, kinematic: true, fused: true, displayAlpha: alpha, coasting: false, remembered: silent > 0,
      });
    }
    return rows;
  }
}
