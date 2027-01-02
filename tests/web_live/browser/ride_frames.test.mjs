// The move to an aircraft in the map's real frames (globe.js frame), with what comes in between: another aircraft that is
// being followed, a flight nobody follows, a hill, a hand, a button. All of these went wrong on 2026-12-29 while every
// part had passed its own tests (ride_in.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {OUTSIDE} from '../../../visualization/web/chase_follow.js';
import {between, minus, rideWorld, size, wrap} from './ride_world.mjs';

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} against ${b}`);
const press = w => w.as(() => {w.globe.flyToFlight(w.sample); w.globe.followFlight(w.sample);});
// Behind the flight and 15° up, or as the free way frames it, with the aircraft in the middle of the picture's width.
const arrived = (w, style = 'heading') => {
  const s = w.stands();
  assert.equal(w.globe.travelling, false); near(w.seen().across, 0, .3); near(s.range, 24.5, 1);
  if (style === 'heading') {near(wrap(s.round - 180), 0, .3); near(s.up, 15, .3);}
};

// Project the hull through the same camera the frame presents, including the mouse glide.
function pixels(w, at) {
  const {above, across} = w.seen(at), focal = w.globe.viewer.canvas.clientHeight / (2 * Math.tan(w.camera.frustum.fovy / 2));
  return [focal * Math.tan(across * Math.PI / 180), -focal * Math.tan(above * Math.PI / 180)];
}
function pickBesideCard(style, side, far = false) {
  const w = rideWorld({style, heading: 35, eye: {x: 0, y: far ? -5000 : -70, z: 322}}), {globe} = w;
  const item = w.add('UAM1', w.at);
  globe.setFollowCover(36, 120, side / 900);
  w.as(() => globe.select('UAM1', {focus: true}));
  for (let i = 0; globe.approach && i < 400; i++) w.frame();
  assert.ok(globe.tracking);
  return {w, item};
}

test('the last picture of a fleet pick already centres the hull between the open panels', () => {
  for (const style of ['heading', 'free']) for (const side of [-372, 340]) for (const far of [false, true]) {
    const {w, item} = pickBesideCard(style, side, far);
    const start = pixels(w, item.position);
    near(start[0], side / 2, .2);
    near(start[1], -42, .2);
    for (let k = 0; k < 70; k++) {
      w.frame();
      const [x, y] = pixels(w, item.position);
      near(x, start[0], .2); near(y, start[1], .2);
    }
  }
});

test('fast mouse orbits turn around the hull, including the buffered part of a turn beside a card', () => {
  for (const style of ['heading', 'free']) for (const side of [-372, 340]) {
    const {w, item} = pickBesideCard(style, side), {globe, camera} = w;
    for (let k = 0; k < 180; k++) w.frame();
    const range = w.stands(item.position).range;
    const errors = [0, 0, 0];
    globe.cameraDrag = {moved: true};
    for (let k = 0; k < 120; k++) {
      globe.cameraGlide.restore(camera);
      const a = (k < 60 ? 1 : -1) * .105, c = Math.cos(a), s = Math.sin(a);
      const {x, y, z} = camera.position;
      camera.lookAtTransform(camera.transform, {x: x*c + y*s, y: y*c - x*s, z});
      globe.cameraSteered = true;
      w.frame();
      const [px, py] = pixels(w, item.position);
      errors[0] = Math.max(errors[0], Math.abs(px - side/2));
      errors[1] = Math.max(errors[1], Math.abs(py + 42));
      errors[2] = Math.max(errors[2], Math.abs(w.stands(item.position).range - range));
    }
    assert.ok(errors[0] < .3 && errors[1] < .3 && errors[2] < .001, 'drift in px, px, m: ' + errors.join(', '));
  }
});

test('a strip measured after the first paint lands with the selection even on a short move', () => {
  const w = rideWorld({eye: {x: 0, y: -28, z: 309}}), {globe} = w;
  const item = w.add('UAM1', w.at);
  w.as(() => globe.select('UAM1', {focus: true}));
  w.frame(); w.frame();
  globe.setFollowCover(36, 120, -372 / 900);
  for (let k = 0; globe.approach && k < 300; k++) w.frame();
  const [x, y] = pixels(w, item.position);
  near(x, -186, .2); near(y, -42, .2);
});

test('a reduced-motion orbit also stays on the aircraft when a panel is beside it', () => {
  const {w, item} = pickBesideCard('free', -372), {globe, camera} = w;
  globe.reducedMotion = true;
  for (let k = 0; k < 4; k++) w.frame();
  const range = w.stands(item.position).range;
  for (let k = 0; k < 24; k++) {
    const {x,y,z} = camera.position;
    camera.lookAtTransform(camera.transform,{x:y,y:-x,z});
    w.frame();
    near(w.stands(item.position).range, range, .001);
  }
});

test('a selected aircraft with no known heading uses the same panel framing on arrival', () => {
  const w = rideWorld(), {globe} = w;
  const item = w.add('UAM1', w.at, {orientation_source: 'none'});
  globe.setFollowCover(36, 120, -372/900);
  w.as(() => globe.select('UAM1', {focus: true}));
  for (let k=0; globe.approach && k<300; k++) w.frame();
  const [x, y] = pixels(w, item.position);
  near(x, -186, .2); near(y, -42, .2);
  w.frame();
  near(pixels(w, item.position)[0], x, .2);
});

test('a sample delivered between frames keeps the buffered orbit in a single flight', () => {
  const w=rideWorld(), {globe,camera}=w;
  globe.flightLayer.sample=w.sample;
  press(w);
  for(let i=0;i<250;i++) w.frame();
  globe.cameraDrag={moved:true};
  const range=w.stands().range;
  for(let i=0;i<30;i++) {
    w.play(0);
    const restored=globe.cameraGlide.restore(camera);
    if(i>0) assert.ok(restored, 'the live sample did not replace a pending turn with a shifted pivot');
    const {x,y,z}=camera.position;
    camera.lookAtTransform(camera.transform,{x:x*Math.cos(.1)+y*Math.sin(.1), y:y*Math.cos(.1)-x*Math.sin(.1),z});
    globe.cameraSteered=true;
    w.frame();
    near(w.stands().range,range,.001);
  }
});

test('a flight that is pressed while another aircraft is followed, or on the way to one, is gone to at once', () => {
  for (const style of ['heading', 'free']) for (const halfway of [false, true]) for (const playing of [false, true]) {
    const w = rideWorld({style}); w.add('LIVE1', {x: 2200, y: 1500, z: 500}, {source: 'live'});
    w.globe.flightLayer.sample = w.sample;
    w.as(() => w.globe.select('LIVE1', {focus: true}));
    for (let k = 0; halfway ? k < 40 : w.globe.approach && k < 400; k += 1) w.frame();
    assert.equal(Boolean(w.globe.approach), halfway);
    press(w);
    const from = w.stands().range;
    for (let k = 0; k < 400; k += 1) {if (playing) w.play(); w.frame(); assert.ok(w.stands().range <= from + 5, `${w.stands().range} m off, from ${from}`);}
    arrived(w, style); assert.equal(w.globe.tracking, false); assert.equal(w.globe.selected, 'LIVE1', 'its card stays');
  }
});

test('a hand stops the way to a flight that nobody follows, and the aircraft still glides to its place', () => {
  for (const style of ['heading', 'free']) for (const hand of ['wheel', 'press']) {
    const w = rideWorld({style, heading: 20, eye: {x: 700, y: 900, z: 500}}), {globe} = w;
    w.camera.aim({x: -.35, y: -.9, z: -.12}); globe.flightLayer.sample = w.sample;
    w.as(() => globe.flyToFlight(w.sample));
    for (let k = 0; k < 45; k += 1) w.frame();
    w.as(() => {if (hand === 'wheel') globe.settleRide(); else {globe.cancelExteriorPullback(); w.chase.handTaken(); globe.motion.cancel();}});
    w.frame(); assert.ok(w.seen().across > 10, 'the aircraft is aside when the hand comes');
    let most = 0, before = {...w.camera.directionWC};
    for (let k = 0; k < 220; k += 1) {w.frame(); most = Math.max(most, between(w.camera.directionWC, before)); before = {...w.camera.directionWC};}
    near(w.seen().across, 0, .05); assert.ok(most < 3, `${most} degrees between two pictures`);
    if (hand === 'wheel' && style === 'heading') near(wrap(w.stands().round - 180), 0, .2);
    w.play(); w.frame(); assert.ok(between(w.camera.directionWC, before) < 1, 'played on, the view stays');
  }
});

test('the way leads over a hill, and stays twenty metres above it', () => {
  for (const style of ['heading', 'free']) for (const high of [120, 200, 320]) {
    const ground = p => high * Math.exp(-(p.longitude ** 2 + (p.latitude - 1400) ** 2) / (2 * 350 ** 2));
    const w = rideWorld({style, ground, heading: 180, eye: {x: 0, y: 3200, z: 160}}); w.at.z = 40; w.globe.flightLayer.sample = w.sample;
    press(w);
    for (let k = 0; k < 300; k += 1) {
      w.play(0); w.frame(); const p = w.camera.positionCartographic;
      assert.ok(p.height >= ground(p) + 19.99, `${(p.height - ground(p)).toFixed(1)} m over a hill of ${high}`);
    }
    assert.equal(w.globe.travelling, false);
  }
});

test('Home on the way to a flight changes nothing: the move ends in that very framing', () => {
  // Played on, and paused, when it is only looked for and nobody hands a sample over.
  for (const style of ['heading', 'free']) for (const played of [true, false]) for (const when of [3, 30, 90, 140]) {
    const w = rideWorld({style, heading: 20, eye: {x: 700, y: 900, z: 500}}); w.camera.aim({x: -.45, y: -.85, z: -.2});
    w.globe.flightLayer.sample = w.sample; if (played) press(w); else w.as(() => w.globe.flyToFlight(w.sample));
    let before = {...w.camera.directionWC}, most = 0;
    for (let k = 0; k < 420; k += 1) {
      if (k === when) assert.equal(w.as(() => w.globe.resetLook()), true);
      if (played) w.play();
      w.frame(); most = Math.max(most, between(w.camera.directionWC, before)); before = {...w.camera.directionWC};
    }
    assert.ok(most < 3, `${most} degrees between two pictures`); arrived(w, style);
  }
});

test('out of the seat, the other way of following is taken up without a jump', () => {
  for (const single of [true, false]) for (const style of ['heading', 'free']) for (const when of [6, 20, 40, 48]) {
    const w = rideWorld({style, heading: 70, eye: {x: 1, y: 2, z: 301}}), {globe} = w, item = single ? null : w.add('UAM7', {x: 0, y: 0, z: 300});
    if (single) globe.flightLayer.sample = w.sample; else globe.selected = 'UAM7';
    w.as(() => globe.leaveCabinForTracking(item, single ? w.sample : null, {x: 30, y: 40, z: 20}, false, true));
    let before = {...w.camera.directionWC}, most = 0;
    for (let k = 0; k < 260; k += 1) {
      if (k === when) w.as(() => globe.setFollowStyle(style === 'heading' ? 'free' : 'heading'));
      w.frame(); most = Math.max(most, between(w.camera.directionWC, before)); before = {...w.camera.directionWC};
    }
    // Let go of the heading nothing turns. Held to it, the camera comes round behind the aircraft.
    assert.ok(most < (style === 'heading' ? 1 : 4), `${single ? 'flight' : 'fleet'}, ${style}, ${when}: ${most} degrees between two pictures`); assert.equal(globe.exteriorPullback, null);
  }
});

test('another flight on the map is seen from behind from its first picture, and the same one again as it was left', () => {
  const w = rideWorld({heading: 40}), {globe} = w, first = {}, second = {};
  const show = plan => w.as(() => {globe.showFlightPlan(plan); globe.moveFlight(w.sample); globe.followFlight(w.sample, {reset: true});});
  show(first); w.frame(); near(wrap(w.stands().round - 180), 0, .2);
  const {x, y, z} = w.camera.transform.at; w.camera.lookAt({x, y, z}, {x: 0, y: 1500, z: 900}); w.chase.handTaken();
  for (let k = 0; k < 30; k += 1) {w.play(); w.frame();}
  const left = w.stands(); assert.ok(left.range > 1000);
  show(first); w.frame(); near(w.stands().range, left.range, 1); near(wrap(w.stands().round - left.round), 0, .5);
  w.sample.time_s = 0; w.sample.heading_deg = 200; show(second); w.frame(); arrived(w);
});

test('the glide to a flight that is flown by hand ends in the place it is then followed from', async () => {
  for (const nose of [0, 120]) for (const low of [0, 292]) {        // on a tower, and on a deck near the ground
    const w = rideWorld({heading: nose, ground: () => low, eye: {x: 1100, y: 1900, z: 1000}}); w.sample.manual = true; w.globe.flightLayer.sample = w.sample;
    const glide = w.as(() => w.globe.flyToFlightSmoothly(w.sample)), [flight] = w.camera.flights;
    assert.ok(flight.duration >= 1.4 && flight.duration <= 3.4);
    w.camera.setView(flight); flight.complete(); assert.equal(await glide, true);
    const eye = w.camera.positionWC, view = {...w.camera.directionWC};
    assert.ok(w.camera.positionCartographic.height >= low + OUTSIDE.floor_m - .01);
    w.as(() => w.globe.flyToFlight(w.sample));
    for (let k = 0; k < 200; k += 1) {w.frame(); assert.ok(between(w.camera.directionWC, view) < .05 && size(minus(w.camera.positionWC, eye)) < .05, 'nothing moves once more');}
    near(wrap(w.stands().round - 180), 0, .1);
  }
});

test('the view from above that is asked for on the way comes with the next picture', () => {
  const w = rideWorld({eye: {x: 700, y: 900, z: 500}}); w.globe.flightLayer.sample = w.sample; press(w);
  w.globe.singleFlightCentre = () => ({x: w.at.x, y: w.at.y, z: w.at.z + 6371000});
  for (let k = 0; k < 20; k += 1) {w.play(); w.frame();}
  w.as(() => w.globe.watchView.show('top')); w.play(); w.frame();
  near(w.stands().up, 90, 1);
});

test('a model that comes late, or after a second press, moves the aircraft gently in the picture', () => {
  // The middle of the hull stands 1.6 m over the contact point: 3.7 degrees as seen from the end of the way.
  const fly = (arrives, {twice = false, style = 'heading'} = {}) => {
    const w = rideWorld({style, eye: {x: 500, y: 700, z: 500}}), {globe} = w, item = w.add('UAM1', {x: 0, y: 0, z: 300}); let hull = arrives === 0, before = null, most = 0;
    globe.fleetTarget = (it, progress = 1) => (hull ? Object.assign(Object.create(Object.getPrototypeOf(it.position)), it.position, {z: it.position.z + 1.6 * progress}) : it.position);
    const look = () => {const {above} = w.seen(item.position); if (before !== null) most = Math.max(most, Math.abs(above - before)); before = above;};
    w.as(() => globe.select('UAM1', {focus: true})); const frames = Math.ceil(globe.approach.duration / 16);
    if (twice) {for (let k = 0; k < 8; k += 1) {w.frame(); look();} w.as(() => globe.settleApproach()); w.frame(); look(); w.as(() => globe.select('UAM1', {focus: true}));}
    for (let k = 0; k < frames * 2 + 60; k += 1) {if (arrives && k >= frames * arrives) hull = true; w.frame(); look();}
    assert.ok(globe.tracking); near(w.seen().across, 0, .1);
    return {most, ends: before};
  };
  for (const style of ['heading', 'free']) {
    const usual = fly(0, {style});
    for (const arrives of [.5, .8, .9, .95, .99, 1, 1.02]) for (const twice of [false, true]) {
      const seen = fly(arrives, {twice, style});
      assert.ok(seen.most < Math.max(usual.most, .3) + .7, `${style}, at ${arrives}${twice ? ' after two presses' : ''}: ${seen.most.toFixed(2)} degrees, ${usual.most.toFixed(2)} otherwise`);
      near(seen.ends, usual.ends, .05);
    }
  }
});
