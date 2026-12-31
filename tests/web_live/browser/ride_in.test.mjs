// The way to an aircraft that the camera then rides with, and out of its cabin again (approach_path.js rideView,
// chase_follow.js seat and take, globe.js rideIn): one move that ends as the follow camera stands. On 2026-12-29 the
// view zoomed in on a pressed aircraft first and swung round behind it once more after arriving.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ridePose, rideView, sightPast, turnDuration} from '../../../visualization/web/approach_path.js';
import {CHASE, OUTSIDE, ChaseFollow, liftFor, lookLift, lookTilt, placeOffset} from '../../../visualization/web/chase_follow.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';
import {CameraRangeMotion} from '../../../visualization/web/camera_motion.js';

const DEG = Math.PI / 180, wrap = degrees => degrees - 360 * Math.round(degrees / 360);
const size = v => Math.hypot(v.x, v.y, v.z), dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const minus = (a, b) => ({x: a.x - b.x, y: a.y - b.y, z: a.z - b.z});
const unit = v => {const n = size(v); return {x: v.x / n, y: v.y / n, z: v.z / n};};
const cross = (a, b) => ({x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x});
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} against ${b}`);
const same = (a, b, eps = 1e-6) => {for (const k of ['x', 'y', 'z']) near(a[k], b[k], eps);};
const headingOf = d => Math.atan2(d.x, d.y) / DEG, pitchOf = d => Math.asin(Math.max(-1, Math.min(1, d.z))) / DEG;
// A level camera at `offset` from the aircraft that looks along `heading` and `pitch`, in degrees.
const looking = (heading, pitch) => {
  const s = Math.sin(heading * DEG), c = Math.cos(heading * DEG), k = Math.cos(pitch * DEG), h = Math.sin(pitch * DEG);
  return {direction: {x: s * k, y: c * k, z: h}, up: {x: -s * h, y: -c * h, z: k}};
};
// Where the aircraft (at the origin) is in the picture: degrees to the right of the middle and over it.
const inPicture = ({offset, direction, up}) => {
  const to = unit({x: -offset.x, y: -offset.y, z: -offset.z}), right = cross(direction, up);
  return {across: Math.atan2(dot(to, right), dot(to, direction)) / DEG, above: Math.atan2(dot(to, up), dot(to, direction)) / DEG};
};

test('the move begins with the very view the operator has, whatever it looks at and however it is tilted', () => {
  const rolled = view => {
    const right = cross(view.direction, view.up), k = Math.cos(.2), s = Math.sin(.2);
    return {direction: view.direction, up: {x: view.up.x * k + right.x * s, y: view.up.y * k + right.y * s, z: view.up.z * k + right.z * s}};
  };
  for (const [offset, view] of [
    [{x: 900, y: -400, z: 700}, looking(200, -60)],                         // it stands far off to the side
    [{x: 0, y: 0, z: 9000}, {direction: {x: 0, y: 0, z: -1}, up: {x: 0, y: 1, z: 0}}], // from straight above
    [{x: 60, y: 30, z: 20}, rolled(looking(250, -20))],
  ]) {
    const pose = ridePose(rideView(offset, view.direction, view.up), {range: 30, turn: 2, pitch: -.2, above: -.1}, 0);
    same(pose.offset, offset); same(pose.direction, view.direction); same(pose.up, view.up);
  }
});

test('the picture turns once, the short way round, while the aircraft comes nearer and crosses it in a straight line', () => {
  const offset = {x: 700, y: 900, z: 500}, start = rideView(offset, ...Object.values(looking(215, -20)));
  const end = {range: 24, turn: -150 * DEG, pitch: -11 * DEG, above: -4 * DEG}, first = inPicture({offset, ...looking(215, -20)});
  let before = null, turned = 0;
  for (let k = 0; k <= 50; k += 1) {
    const t = k / 50, pose = ridePose(start, end, t), seen = inPicture(pose);
    near(size(pose.offset), size(offset) * (24 / size(offset)) ** t, 1e-6);
    near(size(pose.direction), 1); near(dot(pose.direction, pose.up), 0);
    near(cross(pose.direction, pose.up).z, 0, 1e-9);            // the horizon is level all the way
    near(pitchOf(pose.direction), -20 + 9 * t, 1e-6);
    near(seen.across, first.across * (1 - t), .4);
    near(seen.above, first.above * (1 - t) - 4 * t, .4);
    if (before) {const step = wrap(headingOf(pose.direction) - headingOf(before.direction)); near(step, -3, 1e-6); turned += step;}
    before = pose;
  }
  near(turned, -150, 1e-6);
  near(inPicture(before).above, -4);
  near(inPicture(before).across, 0);
});

test('a longer turn takes longer, up to three seconds for half way round', () => {
  assert.ok(turnDuration(20) < 1200 && turnDuration(90) > turnDuration(40));
  assert.ok(turnDuration(180) >= 3000 && turnDuration(180) <= 3200 && turnDuration(-180) === turnDuration(180));
  assert.ok(Number.isFinite(turnDuration(NaN)));
});

test('the follow camera names its place behind an aircraft still being flown to, and rides on from there without a move of its own', () => {
  const chase = new ChaseFollow(), aircraft = {x: 5000, y: 300, z: 200}, up = {x: 0, y: 0, z: 1}, fovy = 40 * DEG;
  chase.setStyle('heading');
  let now = 0, heading = 350, seat;
  for (let k = 0; k < 120; k += 1) {now += 16; heading += .2; seat = chase.seat({heading, now, key: 'UAM7'});}
  assert.equal(seat.elevation, CHASE.elevation_deg);
  assert.ok(seat.heading > 366 && seat.heading < heading, `a little behind a turn, and counting on past 360: ${seat.heading}`);
  const offset = placeOffset(seat.heading + 180, seat.elevation, 40), lift = lookLift(offset, fovy, CHASE.below);
  near(lift, liftFor(offset, lookTilt(15 * DEG, fovy, CHASE.below)));
  const origin = {...aircraft, z: aircraft.z + lift}, held = {...offset, z: offset.z - lift};
  chase.take({key: 'UAM7', now, origin, lift});
  for (let k = 0; k < 90; k += 1) {
    now += 16;
    const move = chase.step({offset: held, origin, anchor: aircraft, up, heading, now, key: 'UAM7', fovy, height: 900});
    Object.assign(origin, move.aim);
    const eye = {x: origin.x + held.x - aircraft.x, y: origin.y + held.y - aircraft.y, z: origin.z + held.z - aircraft.z};
    near(wrap(Math.atan2(eye.x, eye.y) / DEG - 180 - chase.spring.value), 0, 1e-6);   // on the spring, with nothing eased in
    near(size(eye), 40, 1e-6); near(Math.asin(eye.z / 40) / DEG, 15, 1e-6);
    near(origin.z - aircraft.z, lift, 1e-6);
  }
  chase.setStyle('free');
  assert.equal(chase.seat({heading, now, key: 'UAM7'}), null, 'the free way has no place behind it');
  chase.setStyle('heading');
  assert.equal(chase.seat({heading: NaN, now, key: 'UAM8'}), null, 'nor has an aircraft whose heading is not known');
});

// A flat world with the world's own axes in every frame: a frame is its origin alone.
class Cartesian3 {
  constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}
  static clone(a, r = new Cartesian3()) {return Object.assign(r, {x: a.x, y: a.y, z: a.z});}
  static add(a, b, r) {return Object.assign(r, {x: a.x + b.x, y: a.y + b.y, z: a.z + b.z});}
  static subtract(a, b, r) {return Object.assign(r, minus(a, b));}
  static multiplyByScalar(a, k, r) {return Object.assign(r, {x: a.x * k, y: a.y * k, z: a.z * k});}
  static magnitude(a) {return size(a);}
  static distance(a, b) {return size(minus(a, b));}
  static fromDegrees(x, y, z) {return new Cartesian3(x, y, z);}
}
class Matrix4 {
  constructor() {this.at = {x: 0, y: 0, z: 0};}
  get 12() {return this.at.x;} get 13() {return this.at.y;} get 14() {return this.at.z;}
  static multiplyByPoint(m, p, r) {return Object.assign(r, {x: p.x + m.at.x, y: p.y + m.at.y, z: p.z + m.at.z});}
  static multiplyByPointAsVector(m, p, r) {return Object.assign(r, {x: p.x, y: p.y, z: p.z});}
  static inverseTransformation(m, r) {r.at = {x: -m.at.x, y: -m.at.y, z: -m.at.z}; return r;}
  static equals(a, b) {return a === b;}
}
Matrix4.IDENTITY = new Matrix4();

function world({eye = {x: 600, y: 900, z: 700}, style = 'heading', heading = 0, is2D = false} = {}) {
  const C = {Cartesian3, Matrix4, Ellipsoid: {WGS84: {geodeticSurfaceNormal: (p, r = {}) => Object.assign(r, {x: 0, y: 0, z: 1})}},
    Cartographic: class {static fromCartesian(p, e, r = {}) {return Object.assign(r, {longitude: p.x, latitude: p.y, height: p.z});}},
    Transforms: {eastNorthUpToFixedFrame: (p, e, r = new Matrix4()) => {r.at = {x: p.x, y: p.y, z: p.z}; return r;}},
    Math: {toRadians: d => d * DEG, toDegrees: r => r / DEG}, HeadingPitchRange: class {}};
  const aircraft = {x: 0, y: 0, z: 300};
  // As the engine's camera: `position` is measured from the frame it is in.
  const camera = {frustum: {fovy: 40 * DEG}, transform: Matrix4.IDENTITY, position: {...eye}, cancelFlight() {},
    get heading() {return Math.atan2(this.directionWC.x, this.directionWC.y);}, get pitch() {return Math.asin(this.directionWC.z);},
    get positionWC() {const o = this.transform.at; return {x: this.position.x + o.x, y: this.position.y + o.y, z: this.position.z + o.z};},
    get positionCartographic() {const p = this.positionWC; return {longitude: p.x, latitude: p.y, height: p.z};},
    lookAtTransform(m, offset) {const p = this.positionWC; this.transform = m; const o = m.at; this.place(offset ?? minus(p, o), Boolean(offset));},
    place(p, aimed) {this.position = {...p}; if (aimed) this.aim({x: -p.x, y: -p.y, z: -p.z});},
    aim(d) {const g = unit(d), right = unit(cross(g, {x: 0, y: 0, z: 1})); this.directionWC = g; this.upWC = cross(right, g);},
    lookAt(target, offset) {const m = new Matrix4(); m.at = {x: target.x, y: target.y, z: target.z}; this.transform = m; this.place(offset, true);},
    setView({destination, orientation}) {this.transform = Matrix4.IDENTITY; this.position = {...destination};
      this.directionWC = {...orientation.direction}; this.upWC = {...orientation.up};}};
  camera.aim(minus(aircraft, eye));
  const globe = Object.create(LiveGlobe.prototype), chase = new ChaseFollow(); chase.setStyle(style);
  const controller = {minimumZoomDistance: 1}, cues = [];
  const entity = {entity_id: 'UAM7', kind: 'uam', source: 'scenario', orientation_source: 'attitude', heading_deg: heading};
  const item = {entity, position: new Cartesian3(aircraft.x, aircraft.y, aircraft.z)};
  Object.assign(globe, {C, chase, scratch: new Cartesian3(), selected: 'UAM7', items: new Map([['UAM7', item]]), sceneMode: is2D ? '2d' : '3d',
    viewer: {camera, canvas: {clientHeight: 900, style: {}}, scene: {globe: {getHeight: () => 0}, screenSpaceCameraController: controller, requestRender() {}}},
    motion: new CameraRangeMotion({now: () => 0}), entityScene: {operationsView: true, refreshPosition() {}, sizeOf: () => 10, assets: new Map()},
    trajectory: {show() {}, clear() {}, follow() {return false;}}, onSelect() {}, onView() {}, onHover() {}, frameClock: {time: 0},
    flightLayer: {asset: () => ({size_m: 10}), sample: null}, cue: name => cues.push(name)});
  globe.refreshDetails = () => {}; globe.applyDetail = () => {};
  const from = () => minus(camera.positionWC, globe.flightLayer.sample ? globe.flightLayer.sample.position3 : item.position);
  // Which way round the aircraft the camera stands from its nose, and how high.
  const stands = () => {
    const c = from(), nose = globe.flightLayer.sample?.heading_deg ?? entity.heading_deg;
    return {round: wrap(Math.atan2(c.x, c.y) / DEG - nose), up: Math.asin(c.z / size(c)) / DEG, range: size(c)};
  };
  return {globe, camera, chase, item, entity, controller, cues, stands, from};
}

test('a pressed aircraft of the fleet is reached from behind in one move, while it flies on and turns', () => {
  const w = world({heading: 30});
  w.globe.focus(true, 0);
  assert.ok(w.globe.approach.ride, 'the view is taken along');
  assert.ok(w.globe.approach.duration >= turnDuration(140), 'as long as that turn needs');
  let now = 0, yaw = headingOf(w.camera.directionWC), turned = [];
  const duration = w.globe.approach.duration;
  while (w.globe.approach && now < 6000) {
    now += 16; w.item.position.y += .8; w.item.position.x += .3; w.entity.heading_deg += .05;
    w.globe.stepApproach(now);
    const next = headingOf(w.camera.directionWC); turned.push(wrap(next - yaw)); yaw = next;
  }
  assert.ok(now >= duration && now < duration + 40, `${now} ms for ${duration} ms`);
  assert.ok(w.globe.tracking);
  const s = w.stands();
  assert.ok(Math.abs(wrap(s.round - 180)) < 2, `behind it: ${s.round.toFixed(2)}`); near(s.up, CHASE.elevation_deg, .01);
  const ways = turned.filter(d => Math.abs(d) > .01);
  assert.ok(ways.every(d => d > 0) || ways.every(d => d < 0), 'one turn, never back');
  assert.ok(Math.max(...turned.map(Math.abs)) < 2.4, `no swing: ${Math.max(...turned.map(Math.abs)).toFixed(2)}° a frame at most`);
  // From here the follow camera has nothing of its own left to do.
  let before = w.stands().round;
  follow(w, 60, now, () => {
    const round = w.stands().round;
    assert.ok(Math.abs(wrap(round - before)) < .2, 'nothing turns after the arrival'); before = round;
    near(inPicture({offset: w.from(), direction: w.camera.directionWC, up: w.camera.upWC}).above, 0, .01);
  });
});

test('a line of sight that looks down steeply still has a place to turn round while the aircraft is in the picture', () => {
  // An upright phone sees 27 degrees below its middle. Looking 48 to 60 degrees down, the aircraft low in the picture.
  for (const down of [20, 40, 48, 54, 58, 60, 75]) for (const low of [-27, -10, 0, 10, 27]) {
    const direction = looking(0, -down).direction, to = looking(0, -down + low).direction, offset = {x: -500 * to.x, y: -500 * to.y, z: -500 * to.z};
    const past = sightPast(offset, direction); assert.ok(past, `${down} down, ${low}`);
    const seen = unit(minus(past, offset)); near(seen.x, direction.x, 1e-9); near(seen.y, direction.y, 1e-9); near(seen.z, direction.z, 1e-9);
  }
  assert.equal(sightPast({x: 0, y: -500, z: 0}, {x: 0, y: -1, z: 0}), null, 'behind the camera there is none');
});

test('in the free way the bearing the operator had is kept', () => {
  const w = world({style: 'free', eye: {x: 300, y: 0, z: 500}});
  w.globe.operationsView = true; w.item.entity.source = 'live';   // no framing of its own from a heading
  w.globe.focus(true, 0);
  assert.equal(w.globe.approach.ride.behind, false);
  const yaw = headingOf(w.camera.directionWC); let now = 0;
  while (w.globe.approach && now < 6000) {now += 16; w.globe.stepApproach(now); near(wrap(headingOf(w.camera.directionWC) - yaw), 0, 1e-6);}
  near(wrap(w.stands().round - 90), 0, .01);
});

// The follow camera's own frames after a move, as globe.js frame() steps it.
function follow(w, frames, now, each = () => {}) {
  const {camera, globe, item, entity} = w;
  for (let k = 0; k < frames; k += 1) {
    now += 16;
    const offset = {...camera.position};
    camera.lookAt(globe.chaseAim(item.position, offset, entity.heading_deg, now, globe.selected), offset); each(k);
  }
  return now;
}
const between = (a, b) => Math.acos(Math.min(1, dot(a, b))) / DEG;

test('a hand on the way stops the move without a jump, and the aircraft glides from where it stood to its place in the picture', () => {
  for (const style of ['heading', 'free']) {
    const w = world({heading: 0, style, eye: {x: 700, y: 900, z: 500}});
    w.camera.aim(looking(200, -10).direction); Object.assign(w.camera, {directionWC: looking(200, -10).direction, upWC: looking(200, -10).up});
    w.globe.focus(true, 0); let now = 0;
    while (now < 700) {now += 16; w.globe.stepApproach(now);}
    const eye = {...w.camera.positionWC}, view = {...w.camera.directionWC};
    w.globe.settleApproach();
    assert.equal(w.globe.approach, null); assert.ok(w.globe.tracking);
    same(w.camera.positionWC, eye, 1e-6); assert.ok(between(w.camera.directionWC, view) < 1e-3, 'the picture stands still');
    const off = between(unit(minus(w.item.position, eye)), view); assert.ok(off > 5, `the aircraft is still aside: ${off.toFixed(1)}`);
    let before = view, most = 0, first = 0;
    now = follow(w, 70, now, k => {
      const step = between(w.camera.directionWC, before); most = Math.max(most, step); if (!k) first = step; before = {...w.camera.directionWC};
      same(w.camera.positionWC, eye, 1e-6);                     // only the view turns, the camera stays
    });
    assert.ok(first < most / 5 && most < off / 15, `eased: ${first.toFixed(3)}, ${most.toFixed(2)} of ${off.toFixed(1)} degrees`);
    const seen = inPicture({offset: w.from(), direction: w.camera.directionWC, up: w.camera.upWC});
    near(seen.across, 0, 1e-6);
    near(seen.above, 0, .02);
    assert.equal(w.chase.aside, null);
  }
});

test('the fleet card can open beside either wing and close without moving the eye off its orbit',()=>{
  for(const [height,width,top,bottom,side] of [[748,1540,0,80,372],[341,852,133,80,372],[762,390,130,346,0],[700,1500,0,68,-350]]){
    const w=world({heading:31}),{globe,camera}=w;
    globe.viewer.canvas.clientHeight=height;
    camera.frustum.aspectRatio=width/height;
    camera.frustum.fovy=2*Math.atan(.59/Math.max(1,width/height));
    globe.focus(true,0);
    let now=0;
    while(globe.approach&&now<6000){now+=16;globe.stepApproach(now);}
    const eye={...camera.positionWC},focal=height/(2*Math.tan(camera.frustum.fovy/2));
    const seen=()=>{
      const to=unit(minus(w.item.position,camera.positionWC)),forward=camera.directionWC;
      const scale=focal/dot(to,forward);
      return [scale*dot(to,cross(forward,camera.upWC)),-scale*dot(to,camera.upWC)];
    };
    let last=seen()[0];
    for(const panel of [true,false]){
      globe.setFollowCover(top,bottom,panel?-side/height:0);
      now=follow(w,150,now,()=>{
        const [x]=seen();
        same(camera.positionWC,eye,1e-5);
        same(globe.followOffset(),w.from(),1e-5);
        assert.ok(Math.abs(x-last)<24,'no cut when a panel changes');
        last=x;
      });
      near(last,panel?-side/2:0,.3);
      near(seen()[1],(top-bottom)/2,.3);
      w.entity.heading_deg+=75;
      now=follow(w,140,now);
      near(seen()[0],last,.3);
      Object.assign(eye,camera.positionWC);
      w.chase.leap();now=follow(w,1,now);Object.assign(eye,camera.positionWC);
    }
  }
});

test('a view button and the ground are measured from the aircraft while it still glides to its place', () => {
  for (const style of ['heading', 'free']) {
    const stopped = () => {
      const w = world({heading: 30, style, eye: {x: 700, y: 900, z: 500}}); Object.assign(w.globe.entityScene, {operationsView: true});
      Object.assign(w.camera, {directionWC: looking(200, -10).direction, upWC: looking(200, -10).up});
      w.globe.keepAboveGround = () => {};
      w.globe.focus(true, 0); let now = 0;
      while (now < 560) {now += 16; w.globe.stepApproach(now);}
      w.globe.settleApproach(); return {w, now: follow(w, 6, now)};
    };
    const {w, now} = stopped();
    assert.ok(size(w.chase.aside.now) > 5, 'still on its way');
    same(w.globe.followOffset(new Cartesian3()), w.from(), 1e-6);
    const range = w.stands().range, up = w.stands().up;
    assert.equal(w.globe.viewAircraftFrom('side'), true);
    // Eased round to the side, as far off and as high as it stood, while the glide ends.
    follow(w, 200, now); assert.equal(w.chase.aside, null);
    const at = w.stands(); near(at.up, up, .5); near(at.range, range, 1e-3); near(Math.abs(wrap(at.round)), 90, 1);
    // Raised over the ground it keeps the picture: the frame is not put back onto the aircraft in one step.
    const v = stopped().w; delete v.globe.keepAboveGround;
    const view = {...v.camera.directionWC}, eye = {...v.camera.positionWC};
    v.globe.viewer.scene.globe.getHeight = () => eye.z - .7; v.globe.keepAboveGround();
    near(v.camera.positionWC.z, eye.z + 1, 1e-6); assert.ok(between(v.camera.directionWC, view) < .2);
  }
});

test('the wheel on the way changes how far off the camera stands, and it still comes in behind', () => {
  const w = world({heading: 0}); w.globe.focus(true, 0); let now = 0;
  while (now < 900) {now += 16; w.globe.stepApproach(now);}
  w.globe.settleRide();
  assert.equal(w.globe.approach, null);
  const {range} = w.stands();
  follow(w, 180, now);
  near(wrap(w.stands().round - 180), 0, .01); near(w.stands().up, CHASE.elevation_deg, .01); near(w.stands().range, range, 1e-6);
  // A single flight, and a zoom button: half as far again from the distance reached, and behind it.
  const v = world({heading: 0}), {sample} = flight(v), moved = [];
  v.globe.motion.moveTo = (from, to) => moved.push([from, to]); v.globe.destinationPreparation = {cancel() {}};
  v.globe.flyToFlight(sample);
  for (now = 0; now < 900;) {now += 16; v.globe.frameClock.time = now; v.globe.followFlight(sample, {now});}
  v.globe.zoom(1.5);
  assert.equal(v.globe.travelling, false); assert.ok(v.chase.settle, 'coming in behind goes on');
  near(moved[0][1] / moved[0][0], 1.5, 1e-9); near(moved[0][0], v.globe.range(), 1e-6);
});

test('the aircraft at another time of its day: the view is round with it in the same frame, as after a page left for a while', () => {
  for (const way of ['leap', 'gap']) {
    const w = world({heading: 0}); w.globe.focus(true, 0); let now = 0;
    while (w.globe.approach && now < 5000) {now += 16; w.globe.stepApproach(now);}
    now = follow(w, 30, now);
    const before = w.stands();
    w.entity.heading_deg = 130;
    if (way === 'leap') w.chase.leap(); else now += 4000;
    now = follow(w, 1, now);
    const s = w.stands();
    near(wrap(s.round - 180), 0, .02); near(s.range, before.range, 1e-6); near(s.up, before.up, 1e-6);
    follow(w, 30, now); near(wrap(w.stands().round - 180), 0, .02);
  }
  // What tells: the day's clock put back or begun anew. Another aircraft, or a day that runs on, leaps nowhere.
  const w = world(); let leaps = 0; w.chase.leap = () => {leaps += 1;}; const at = new Cartesian3(1, 2, 3);
  const samples = w.globe.entityScene.samples = {epoch: 1};
  const next = (key, time) => w.globe.springTarget(at, key, time, 30, time);
  next('A', 10); next('A', 20); next('B', 30); next('A', 40); assert.equal(leaps, 0);
  samples.epoch = 2; next('A', 50); assert.equal(leaps, 1);
  next('A', 45); assert.equal(leaps, 2);
});

test('a flight that is followed from its start stands behind from the first picture; its slider keeps the view and Home eases back', () => {
  const w = world({heading: 0}), {at, sample} = flight(w, {heading: 40}); let now = 16; w.globe.frameClock.time = now;
  const step = (options = {}) => {now += 16; w.globe.frameClock.time = now; w.globe.followFlight(sample, {now, ...options});};
  w.globe.followFlight(sample, {reset: true, now});
  near(wrap(w.stands().round - 180), 0, .01); near(w.stands().up, CHASE.elevation_deg, .01); assert.equal(w.chase.settle, null);
  const seen = inPicture({offset: w.from(), direction: w.camera.directionWC, up: w.camera.upWC});
  near(seen.above, -lookTilt(15 * DEG, 40 * DEG, CHASE.below) / DEG, .01);
  for (let k = 0; k < 20; k += 1) step();
  const first = w.stands();
  // The slider: elsewhere, another heading, the same place in the picture at once.
  at.y += 4000; sample.heading_deg = 200; step({reset: true});
  near(wrap(w.stands().round - 180), 0, .01); near(w.stands().range, first.range, .05); assert.equal(w.chase.settle, null);
  near(inPicture({offset: w.from(), direction: w.camera.directionWC, up: w.camera.upWC}).above, seen.above, .01);
  // Turned by hand and further off, then Home: one eased move to where it began.
  const away = placeOffset(200 + 90, 40, first.range * 3), moved = [];
  w.camera.lookAt(new Cartesian3(at.x, at.y, at.z), away); w.chase.handTaken(); step();
  w.globe.motion.moveTo = (from, to) => moved.push([from, to]);
  assert.equal(w.globe.resetLook(), true);
  near(moved[0][1], first.range, .5);
  let most = 0, last = w.stands().round;
  for (let k = 0; k < 180; k += 1) {step(); const s = w.stands(); most = Math.max(most, Math.abs(wrap(s.round - last))); last = s.round;}
  near(wrap(w.stands().round - 180), 0, .01); near(w.stands().up, CHASE.elevation_deg, .01); assert.ok(most < 3, `eased: ${most.toFixed(1)} degrees`);
});

test('the middle of the hull is taken over gently when the model arrives after the camera', () => {
  const w = world(), {item} = w; let hull = false;
  w.globe.fleetTarget = () => (hull ? new Cartesian3(1, 1, 1) : item.position);
  assert.equal(w.globe.hullShare(item, 0), 1); assert.equal(w.globe.hullShare(item, 1000), 1);
  hull = true;
  assert.equal(w.globe.hullShare(item, 2000), 0);
  const half = w.globe.hullShare(item, 2150); near(half, .5, 1e-9);
  assert.equal(w.globe.hullShare(item, 2300), 1);
  const v = world(); v.globe.fleetTarget = () => new Cartesian3(1, 1, 1);
  assert.equal(v.globe.hullShare(v.item, 0), 1, 'one that was there already is centred as it is');
});

test('the second press of a double click goes on with what the first one began, a later one lets go', () => {
  // On the map the pointer that goes down holds the ride up first. In a list, or at its end, there is nothing to take up.
  for (const [after, goesOn, held, late = 0] of [[250, true, true], [900, false, true], [250, true, false], [900, false, false], [430, true, true, 100]]) {
    const w = world(); let now = 0, rides = 0; w.globe.motion = new CameraRangeMotion({now: () => now});
    Object.assign(w.globe.entityScene, {applyVisibility() {}, setHovered() {}});
    w.globe.selected = null; w.globe.select('UAM7', {focus: true});
    assert.ok(w.globe.approach.ride);
    while (now < after) {now += 10; w.globe.stepApproach(now);}
    const view = {...w.camera.directionWC}, {focus} = w.globe; w.globe.focus = (...args) => {rides += 1; focus.apply(w.globe, args);};
    if (held) w.globe.settleApproach();                          // the pointer goes down on it
    const asked = now; now += late;
    w.globe.select('UAM7', late ? {focus: true, asked} : {focus: true});   // and comes up again
    assert.equal(Boolean(w.globe.approach), goesOn, `${after} ms`); assert.equal(w.globe.selected, 'UAM7');
    assert.equal(rides, goesOn && held ? 1 : 0);
    if (goesOn) assert.ok(between(w.camera.directionWC, view) < 1e-3, 'on from the very same picture');
    else assert.equal(w.globe.tracking, false);
  }
});

test('a model that comes in on the way is centred with the arrival, also after a second press', () => {
  const w = world(); let now = 0, hull = false; w.globe.motion = new CameraRangeMotion({now: () => now});
  Object.assign(w.globe.entityScene, {applyVisibility() {}, setHovered() {}});
  w.globe.fleetTarget = () => (hull ? new Cartesian3(w.item.position.x, w.item.position.y, w.item.position.z + 1.6) : w.item.position);
  const go = until => {while (now < until) {now += 16; w.globe.stepApproach(now);}};
  w.globe.selected = null; w.globe.select('UAM7', {focus: true}); go(120);
  w.globe.settleApproach(); assert.equal(w.globe.hullShare(w.item, now), 1);   // one picture of following without a model
  now += 16; w.globe.select('UAM7', {focus: true}); go(400); hull = true; go(5000);
  assert.ok(w.globe.tracking); assert.equal(w.globe.hullShare(w.item, now), 1);
});

test('the strip at the foot of the picture opens or folds on the way without the picture jumping', () => {
  for (const when of [.3, .7, .97]) for (const [from, to] of [[60, 220], [220, 60]]) {
    const w = world({heading: 30}); w.chase.cover = {top: 0, bottom: from}; w.globe.focus(true, 0);
    let now = 0, before = null, most = 0; const {duration} = w.globe.approach, step = 1000 / 60;
    const look = () => {const next = {...w.camera.directionWC}; if (before) most = Math.max(most, between(next, before)); before = next;};
    while (w.globe.approach && now < 6000) {now += step; if (now > duration * when) w.chase.cover = {top: 0, bottom: to}; w.globe.stepApproach(now); look();}
    const quiet = world({heading: 30}); quiet.chase.cover = {top: 0, bottom: from}; quiet.globe.focus(true, 0);
    let usual = 0, at = null; for (let t = 0; quiet.globe.approach && t < 6000;) {t += step; quiet.globe.stepApproach(t); if (at) usual = Math.max(usual, between(quiet.camera.directionWC, at)); at = {...quiet.camera.directionWC};}
    follow(w, 90, now, look);
    assert.ok(most < usual + .8, `${when}, ${from} to ${to} px: ${most.toFixed(2)} degrees against ${usual.toFixed(2)}`);
    near(w.stands().up, CHASE.elevation_deg, .05);
  }
});

function flight(w, {heading = 0} = {}) {
  const at = {x: 0, y: 0, z: 300};
  const sample = {heading_deg: heading, time_s: 0, get position3() {return at;}, position: {get longitude() {return at.x;}, get latitude() {return at.y;}, get altitude_m() {return at.z;}}};
  w.globe.flightLayer.sample = sample;
  return {at, sample};
}

test('a pressed single flight is reached the same way, whether it is followed already or not', () => {
  for (const followed of [true, false]) {
    const w = world({heading: 0}), {at, sample} = flight(w, {heading: 20});
    w.globe.flyToFlight(sample);
    const {ride} = w.globe.exteriorPullback;
    assert.ok(w.globe.travelling && ride.behind); assert.deepEqual(w.cues, ['trn.fly']);
    assert.equal(w.globe.followCameraHeight(), null, 'the height keys wait for the arrival');
    let now = 0, yaw = headingOf(w.camera.directionWC); const turned = [];
    while (w.globe.exteriorPullback && now < 6000) {
      now += 16; w.globe.frameClock.time = now; at.y += .7; sample.heading_deg += .03;
      if (followed) w.globe.followFlight(sample, {now}); else w.globe.stepExteriorPullback(now);
      const next = headingOf(w.camera.directionWC); turned.push(wrap(next - yaw)); yaw = next;
    }
    assert.ok(now >= ride.duration && now < ride.duration + 60);
    const s = w.stands();
    assert.ok(Math.abs(wrap(s.round - 180)) < 1.5, `behind it: ${s.round.toFixed(2)}`); near(s.up, CHASE.elevation_deg, .01);
    const ways = turned.filter(d => Math.abs(d) > .01);
    assert.ok(ways.every(d => d > 0) || ways.every(d => d < 0), 'one turn, never back');
    assert.equal(w.globe.travelling, false);
    const before = w.stands();
    for (let k = 0; k < 40; k += 1) {now += 16; w.globe.frameClock.time = now; at.y += .7; w.globe.followFlight(sample, {now});}
    near(wrap(w.stands().round - before.round), 0, 1); near(w.stands().range, before.range, 1);
  }
});

test('from the seat of a single flight the outside view is a cut, and letting go of the flight ends the move', () => {
  const w = world({eye: {x: 1, y: 1, z: 302}}), {sample} = flight(w);
  w.globe.flyToFlight(sample);
  assert.equal(w.globe.exteriorPullback, null, 'the way out would lead through the aircraft');
  near(Math.abs(w.stands().round), 180, .01);
  const v = world(), other = flight(v);
  let cleared = 0; v.globe.clearPreload = () => {cleared += 1;};
  v.globe.flyToFlight(other.sample);
  v.globe.stepExteriorPullback(400);
  v.globe.dropPullback();
  assert.equal(v.globe.travelling, false); assert.equal(cleared, 1, 'nothing is fetched ahead for it any more');
});

test('leaving the cabin goes out behind the aircraft, where the follow camera then stands', () => {
  for (const single of [false, true]) {
    const w = world({eye: {x: 1, y: 2, z: 301}, heading: 70});
    const flown = single ? flight(w, {heading: 70}) : null;
    w.globe.keepAboveGround = () => {};
    w.globe.leaveCabinForTracking(single ? null : w.item, flown?.sample ?? null, new Cartesian3(30, 40, 20), false);
    assert.ok(w.globe.exteriorPullback.behind);
    let now = w.globe.exteriorPullback.started, last = 0;
    for (let k = 0; k < 60 && w.globe.exteriorPullback; k += 1) {
      now += 16; w.globe.stepExteriorPullback(now, k * 16);
      const s = w.stands();
      near(wrap(s.round - 180), 0, .5); near(s.up, CHASE.elevation_deg, .01);
      assert.ok(s.range >= last - 1e-6, 'further out every frame'); last = s.range;
    }
    assert.equal(w.globe.exteriorPullback, null);
    assert.equal(w.chase.settle, null, 'nothing left to turn');
    // A fleet pick is centred. Single flight keeps its own forward view.
    near(w.chase.lift, single ? liftFor(w.from(), lookTilt(15 * DEG, 40 * DEG, CHASE.below)) : 0, .2);
  }
});
