// The aircraft's shadow on the drone field: its own outline, read from its model file, carried along
// the light to the ground (digital_twin/visualization/web/drone_shadow.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SHADOW_LIGHT, SHADOW_MASK, castOnGround, ellipseMask, glbParts, maskFromGlb, planformMask, shadowLight, softness, sweptDisc,
  thickened} from '../../../../digital_twin/visualization/web/drone_shadow.js';

const read = path => readFileSync(new URL('../../../../' + path, import.meta.url), 'utf8');
const near = (actual, expected, within = 1e-6, note = '') => assert.ok(Math.abs(actual - expected) <= within, `${note} ${actual} is not ${expected}`);
const nearAll = (actual, expected, within = 1e-6, note = '') => expected.forEach((value, k) => near(actual[k], value, within, `${note}[${k}]`));

// A binary glTF with the given scene and one buffer.
function glb(json, bin) {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.length / 4) * 4, binLength = Math.ceil(bin.byteLength / 4) * 4;
  const out = new ArrayBuffer(12 + 8 + jsonLength + 8 + binLength), view = new DataView(out), bytes = new Uint8Array(out);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.byteLength, true);
  view.setUint32(12, jsonLength, true); view.setUint32(16, 0x4e4f534a, true);
  bytes.fill(0x20, 20, 20 + jsonLength); bytes.set(text, 20);
  view.setUint32(20 + jsonLength, binLength, true); view.setUint32(24 + jsonLength, 0x004e4942, true);
  bytes.set(new Uint8Array(bin), 28 + jsonLength);
  return out;
}

// An aircraft of two parts: an airframe that is a flat slab 1 m long (nose-ward, +Z) and 0.5 m across
// (+X) with a spike of a nose, 0.1 m above the origin, and a rotor: a blade 0.2 m each way from a hub
// out on the left, turning about +Y.
function aircraft({required} = {}) {
  const slab = [-.25, .1, -.5, .25, .1, -.5, .25, .1, .5, -.25, .1, .5, 0, .1, .8];
  const blade = [-.2, 0, -.02, .2, 0, -.02, .2, 0, .02, -.2, 0, .02];
  const indices = [0, 1, 2, 0, 2, 3, 3, 2, 4, 0, 1, 2, 0, 2, 3];
  const bin = new ArrayBuffer(slab.length * 4 + blade.length * 4 + indices.length * 2 + 2), view = new DataView(bin);
  slab.forEach((value, k) => view.setFloat32(k * 4, value, true));
  blade.forEach((value, k) => view.setFloat32(60 + k * 4, value, true));
  indices.forEach((value, k) => view.setUint16(108 + k * 2, value, true));
  return glb({
    asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0]}], ...(required ? {extensionsRequired: required} : {}),
    nodes: [{name: 'AIRCRAFT', children: [1, 2]}, {name: 'Airframe', mesh: 0}, {name: 'ROTOR_L', mesh: 1, translation: [.6, .2, .3]}],
    meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 2}]}, {primitives: [{attributes: {POSITION: 1}, indices: 3}]}],
    accessors: [{bufferView: 0, componentType: 5126, count: 5, type: 'VEC3'}, {bufferView: 1, componentType: 5126, count: 4, type: 'VEC3'},
      {bufferView: 2, componentType: 5123, count: 9, type: 'SCALAR'}, {bufferView: 2, byteOffset: 18, componentType: 5123, count: 6, type: 'SCALAR'}],
    bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 60}, {buffer: 0, byteOffset: 60, byteLength: 48}, {buffer: 0, byteOffset: 108, byteLength: 30}],
    buffers: [{byteLength: bin.byteLength}],
  }, bin);
}

test('a model file is read into triangles in its own space, the named parts apart from the airframe', () => {
  const {solid, parts} = glbParts(aircraft(), {named: ['ROTOR_L']});
  assert.equal(solid.length, 3 * 9, 'three triangles of airframe');
  nearAll(solid.slice(0, 9), [-.25, .1, -.5, .25, .1, -.5, .25, .1, .5], 1e-6, 'first triangle');
  nearAll(solid.slice(24, 27), [0, .1, .8], 1e-6, 'the nose');
  const rotor = parts.get('ROTOR_L');
  assert.equal(rotor.triangles.length, 2 * 9);
  nearAll(rotor.origin, [.6, .2, .3]);
  nearAll(rotor.triangles.slice(0, 3), [.4, .2, .28], 1e-6, 'where its node puts it');
  // Nothing named: everything is airframe.
  assert.equal(glbParts(aircraft()).solid.length, 5 * 9);
  // A part in another pose than it was modelled in: turned in its own frame, about its own origin.
  const turned = glbParts(aircraft(), {named: ['ROTOR_L'], turns: {ROTOR_L: {axis: [0, 0, 1], deg: 90}}}).parts.get('ROTOR_L');
  nearAll(turned.triangles.slice(0, 3), [.6, 0, .28], 1e-6, 'the blade now stands up and down');
  nearAll(turned.origin, [.6, .2, .3]);
});

test('a file this reader does not follow is refused, not half read', () => {
  assert.throws(() => glbParts(new ArrayBuffer(64)), /not a binary glTF/);
  assert.throws(() => glbParts(aircraft({required: ['KHR_draco_mesh_compression']})), /KHR_draco_mesh_compression/);
  const cut = aircraft().slice(0, 300);
  assert.throws(() => glbParts(cut));
});

test('the outline is the aircraft from straight above: nose across the picture, left wing up it, clear all round', () => {
  const {solid} = glbParts(aircraft(), {named: ['ROTOR_L']});
  const mask = planformMask(solid), {size, pixels} = mask;
  assert.equal(size, SHADOW_MASK.size);
  assert.equal(pixels.length, size * size * 4);
  // 1.3 m from tail to nose spike, and that is the longer way: the picture leaves a fifth clear each side.
  near(mask.extentM, 1.3 / (1 - 2 * SHADOW_MASK.pad), 1e-6);
  nearAll(mask.centreM, [.15, 0], 1e-6, 'the middle of tail to nose, on the centre line');
  near(mask.heightM, .1, 1e-6, 'the height its points are at');
  const red = (s, t) => pixels[((size - 1 - Math.floor(t * size)) * size + Math.floor(s * size)) * 4];
  const place = (forward, left) => [(forward - mask.centreM[0]) / mask.extentM + .5, (left - mask.centreM[1]) / mask.extentM + .5];
  assert.equal(red(...place(0, 0)), 255, 'the slab');
  assert.equal(red(...place(.7, 0)), 255, 'the nose spike');
  assert.equal(red(...place(-.7, 0)), 0, 'and no spike behind the tail');
  assert.equal(red(...place(.45, .2)), 255, 'out to the edge on the left');
  assert.equal(red(...place(.45, .3)), 0, 'and no further');
  assert.equal(red(...place(.7, .12)), 0, 'beside the spike is clear');
  // Clear all round: the outline keeps out of the outer sixth of the picture, its first softer copy
  // out of the outer eighth, and even the softest has faded to nothing before the picture's edge
  // (where the rectangle ends).
  const clear = [size / 6, size / 8, 2];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const from = Math.min(x, y, size - 1 - x, size - 1 - y);
    for (let copy = 0; copy < 3; copy++) if (from < clear[copy]) assert.equal(pixels[(y * size + x) * 4 + copy], 0, `clear at ${x},${y} copy ${copy}`);
  }
  assert.ok(3 * Math.round(SHADOW_MASK.softer[1] * size) <= SHADOW_MASK.pad * size, 'the widest smoothing reaches no further than the clear margin');
  // The softer copies are the same shade spread wider: as much of it in all, less at the middle.
  const total = copy => {let sum = 0; for (let k = copy; k < pixels.length; k += 4) sum += pixels[k]; return sum;};
  near(total(1) / total(0), 1, .01);
  near(total(2) / total(0), 1, .01);
  const edge = copy => pixels[((size - 1 - Math.floor(place(.45, .25)[1] * size)) * size + Math.floor(place(.45, .25)[0] * size)) * 4 + copy];
  assert.ok(edge(1) > 0 && edge(1) < 255 && edge(2) > 0 && edge(2) < 255, 'grey across the edge');
  assert.ok(mask.softerM[0] > 0 && mask.softerM[1] > 2 * mask.softerM[0], 'each softer copy stands for a wider edge');
  near(mask.softerM[1], 4 * Math.round(SHADOW_MASK.softer[1] * size) * mask.extentM / size, 1e-9);
  assert.ok(pixels.every((value, k) => k % 4 !== 3 || value === 255), 'opaque: a canvas would spoil colours stored under less');
  assert.equal(planformMask([]), null, 'nothing to draw');
});

test('a propeller is the faint disc it sweeps, wherever its axis points', () => {
  const {solid, parts} = glbParts(aircraft(), {named: ['ROTOR_L']});
  const disc = sweptDisc(parts.get('ROTOR_L'), [0, 1, 0]);
  nearAll(disc.centre, [.6, .2, .3]);
  nearAll(disc.axis, [0, 1, 0]);
  near(disc.radius, Math.hypot(.2, .02), 1e-6, 'out to the blade tip');
  const mask = planformMask(solid, [disc]), {size, pixels} = mask;
  const red = (forward, left) => pixels[((size - 1 - Math.floor(((left - mask.centreM[1]) / mask.extentM + .5) * size)) * size +
    Math.floor(((forward - mask.centreM[0]) / mask.extentM + .5) * size)) * 4];
  assert.equal(red(.3, .6), Math.round(SHADOW_MASK.discWeight * 255), 'at the hub');
  assert.equal(red(.3 + .15, .6), Math.round(SHADOW_MASK.discWeight * 255), 'where no blade is: the disc all round');
  assert.equal(red(.3 + .25, .6), 0, 'and nothing past the tips');
  assert.equal(red(0, 0), 255, 'the airframe is solid over it');
  const bare = planformMask(solid);
  assert.ok(mask.centreM[1] > bare.centreM[1] && mask.extentM >= bare.extentM, 'the picture moves over to hold the disc');
  // A propeller facing forward sweeps a disc seen edge on from above: nothing to add but its width.
  const upright = sweptDisc(parts.get('ROTOR_L'), [0, 0, 1]);
  near(upright.radius, .2, 1e-6);
  assert.equal(sweptDisc(null, [0, 1, 0]), null);
  assert.equal(sweptDisc(parts.get('ROTOR_L'), [0, 0, 0]), null);
  // And all of it from the file in one go, as the scene asks for it.
  const whole = maskFromGlb(aircraft(), {propellers: [{node: 'ROTOR_L', axis: [0, 1, 0]}]});
  assert.deepEqual(whole.pixels, mask.pixels);
});

test('an aircraft whose file cannot be read still has a soft shadow of its size', () => {
  const mask = ellipseMask(.8);
  assert.ok(mask.extentM > .8 && mask.extentM < 2);
  assert.equal(mask.pixels[(SHADOW_MASK.size / 2 * SHADOW_MASK.size + SHADOW_MASK.size / 2) * 4], 255);
  assert.ok(ellipseMask(undefined).extentM > 0 && ellipseMask(NaN).extentM > 0);
});

test('the light is the scene\'s: where it comes from, how much of it is direct, how dark its shadow', () => {
  const clear = shadowLight({light: {vector: [-.83, -.39, .41]}, cloud: {shadow: .34}, tones: {daylight: 1}});
  near(Math.hypot(...clear.vector), 1);
  nearAll(clear.vector, [-.83, -.39, .41].map(value => value / Math.hypot(.83, .39, .41)), 1e-9);
  assert.equal(clear.direct, 1);
  near(clear.darkness, SHADOW_LIGHT.faint + SHADOW_LIGHT.dark);
  assert.equal(clear.radius, SHADOW_LIGHT.sunRadius);
  // Under cloud: fainter, softer, and more nearly underneath.
  const cloudy = shadowLight({light: {vector: [-.83, -.39, .41]}, cloud: {shadow: .34 * .15}, tones: {daylight: 1}});
  near(cloudy.direct, .15);
  assert.ok(cloudy.darkness < clear.darkness / 2 && cloudy.darkness >= SHADOW_LIGHT.faint);
  assert.ok(cloudy.radius > 10 * clear.radius);
  assert.ok(cloudy.vector[2] > .9 && cloudy.vector[2] < 1, 'nearly overhead');
  assert.ok(cloudy.vector[0] < 0 && cloudy.vector[1] < 0, 'still leaning the sun\'s way');
  near(Math.hypot(...cloudy.vector), 1);
  // After dark what light there is casts a faint one.
  const night = shadowLight({light: {vector: [.5, .4, .79]}, cloud: {shadow: .34}, tones: {daylight: 0}});
  assert.ok(night.darkness < clear.darkness * .6 && night.darkness > SHADOW_LIGHT.faint);
  // Nothing to go on: an afternoon's sun.
  for (const bad of [undefined, {}, {light: {vector: [0, 0, 0]}}, {light: {vector: ['a', 1, 2]}}]) {
    const light = shadowLight(bad);
    near(Math.hypot(...light.vector), 1);
    assert.ok(light.vector[2] > .3 && light.darkness > .3, JSON.stringify(bad));
  }
});

const level = {forward: [0, 1, 0], left: [-1, 0, 0]};
const flatGround = {point: [0, 0, 0], normal: [0, 0, 1]};
const sunAt = (bearingDeg, heightDeg) => {
  const a = bearingDeg * Math.PI / 180, e = heightDeg * Math.PI / 180;
  return [Math.cos(e) * Math.sin(a), Math.cos(e) * Math.cos(a), Math.sin(e)];
};

test('a level aircraft\'s outline falls unchanged, as far off as its height and the sun\'s say', () => {
  // Ten metres up, the sun 45 degrees high in the south: the shadow is ten metres to the north.
  const cast = castOnGround({at: [3, 4, 10], ...level}, sunAt(180, 45), flatGround);
  nearAll(cast.centre, [3, 14, 0]);
  nearAll(cast.forward, [0, 1, 0]);
  nearAll(cast.left, [-1, 0, 0]);
  near(cast.distance, 10 * Math.SQRT2, 1e-9, 'how far the light goes from aircraft to ground');
  // A low sun in the west carries it far to the east.
  const low = castOnGround({at: [0, 0, 10], ...level}, sunAt(270, 10), flatGround);
  nearAll(low.centre, [10 / Math.tan(10 * Math.PI / 180), 0, 0], 1e-6);
  nearAll(low.forward, [0, 1, 0]);
  // On its wheels the shadow is under it.
  nearAll(castOnGround({at: [1, 2, 0], ...level}, sunAt(180, 45), flatGround).centre, [1, 2, 0]);
  near(castOnGround({at: [1, 2, 0], ...level}, sunAt(180, 45), flatGround).distance, 0);
});

test('a banked or pitched aircraft casts a sheared outline, wider facing the sun and narrower turned from it', () => {
  const sun = sunAt(180, 45), tilt = 30 * Math.PI / 180;
  const area = cast => Math.hypot(cast.forward[1] * cast.left[2] - cast.forward[2] * cast.left[1],
    cast.forward[2] * cast.left[0] - cast.forward[0] * cast.left[2], cast.forward[0] * cast.left[1] - cast.forward[1] * cast.left[0]);
  // Nose to the north. Pitched up 30 degrees its top turns toward a sun in the south; pitched down, from it.
  const up = castOnGround({at: [0, 0, 10], forward: [0, Math.cos(tilt), Math.sin(tilt)], left: [-1, 0, 0]}, sun, flatGround);
  const down = castOnGround({at: [0, 0, 10], forward: [0, Math.cos(tilt), -Math.sin(tilt)], left: [-1, 0, 0]}, sun, flatGround);
  // A flat thing's shadow is as large as it shows itself to the light, over how squarely the light meets the ground.
  near(area(up), Math.sin((45 + 30) * Math.PI / 180) / Math.sin(45 * Math.PI / 180), 1e-9);
  near(area(down), Math.sin((45 - 30) * Math.PI / 180) / Math.sin(45 * Math.PI / 180), 1e-9);
  nearAll(up.left, [-1, 0, 0], 1e-9, 'the wings, square to the light\'s way, as long as they are');
  nearAll(up.centre, down.centre, 1e-9, 'where it falls is the aircraft\'s place, not its attitude');
  // Everything it casts lies in the ground.
  for (const cast of [up, down]) {near(cast.forward[2], 0); near(cast.left[2], 0);}
});

test('edge on to the light the shadow keeps the airframe\'s own depth instead of thinning to a line', () => {
  // Nose to the north, pitched down 45 degrees, the sun 45 degrees high in the south: the light runs along the figure.
  const tilt = -45 * Math.PI / 180, sun = sunAt(180, 45);
  const edgeOn = castOnGround({at: [0, 0, 10], forward: [0, Math.cos(tilt), Math.sin(tilt)], left: [-1, 0, 0]}, sun, flatGround);
  const narrow = Math.hypot(...edgeOn.forward), wide = Math.hypot(...edgeOn.left);
  near(wide, 1, 1e-9, 'across the light it is as wide as ever');
  near(narrow, SHADOW_LIGHT.thin / Math.sin(45 * Math.PI / 180), 1e-9, 'along it, the airframe\'s depth drawn out by the light\'s slant');
  // The same from a hair to either side of edge on: no line, and no jump in size.
  for (const off of [-.5, .5]) {
    const t = (-45 + off) * Math.PI / 180;
    const cast = castOnGround({at: [0, 0, 10], forward: [0, Math.cos(t), Math.sin(t)], left: [-1, 0, 0]}, sun, flatGround);
    near(Math.hypot(...cast.forward), narrow, 1e-9, `at ${off}`);
  }
  // And nothing is changed while it is wider than that anyway.
  const open = castOnGround({at: [0, 0, 10], ...level}, sun, flatGround);
  nearAll(open.forward, [0, 1, 0]);
});

test('the narrow stretch of a flat map is held up, and nothing else of it is touched', () => {
  // Wide enough already: as it was.
  assert.deepEqual(thickened(1, 0, 0, 1, .2), [1, 0, 0, 1]);
  assert.deepEqual(thickened(.3, -2, 1.5, .4, .2), [.3, -2, 1.5, .4]);
  // A stretch of 2 one way and .01 the other, turned: the .01 becomes the least asked for.
  const turn = (angle, sx, sy, other) => {
    const c = Math.cos(angle), s = Math.sin(angle), co = Math.cos(other), so = Math.sin(other);
    return [sx * c * co - sy * s * so, -sx * c * so - sy * s * co, sx * s * co + sy * c * so, -sx * s * so + sy * c * co];
  };
  nearAll(thickened(...turn(.7, 2, .01, -.4), .3), turn(.7, 2, .3, -.4), 1e-9);
  nearAll(thickened(...turn(-2.1, 2, 0, 1.3), .3), turn(-2.1, 2, .3, 1.3), 1e-9, 'a line');
  // Folded over the other way it stays folded: only its thinness is taken away.
  nearAll(thickened(...turn(.7, 2, -.01, -.4), .3), turn(.7, 2, -.3, -.4), 1e-9);
  // Never made wider than its wider stretch.
  nearAll(thickened(...turn(.2, .1, .01, .5), .3), turn(.2, .1, .1, .5), 1e-9);
});

test('on sloping ground the shadow lies in the slope, and there is none without light from above it', () => {
  // Ground rising to the east at 1 in 5.
  const length = Math.hypot(.2, 1), ground = {point: [0, 0, 2], normal: [-.2 / length, 0, 1 / length]};
  const cast = castOnGround({at: [0, 0, 12], ...level}, sunAt(270, 30), ground);
  const off = k => (cast.centre[0] - 0) * ground.normal[0] + (cast.centre[1] - 0) * ground.normal[1] + (cast.centre[2] - 2) * ground.normal[2] + k;
  near(off(0), 0, 1e-9, 'the shadow is on the ground');
  near(cast.centre[2], 2 + .2 * cast.centre[0], 1e-9, 'which is higher the further east it falls');
  assert.ok(cast.centre[0] > 0 && cast.centre[0] < 10 / Math.tan(30 * Math.PI / 180), 'and so nearer than on the level');
  for (const side of [cast.forward, cast.left]) near(side[0] * ground.normal[0] + side[1] * ground.normal[1] + side[2] * ground.normal[2], 0, 1e-9, 'its sides lie in the slope');
  // The sun down, or along the ground: nothing.
  assert.equal(castOnGround({at: [0, 0, 10], ...level}, sunAt(270, -5), flatGround), null);
  assert.equal(castOnGround({at: [0, 0, 10], ...level}, sunAt(270, 1), flatGround), null);
  // An aircraft well under the ground it is asked about has no shadow on it; a hair under, one on it.
  assert.equal(castOnGround({at: [0, 0, -3], ...level}, sunAt(180, 45), flatGround), null);
  nearAll(castOnGround({at: [5, 5, -.05], ...level}, sunAt(180, 45), flatGround).centre, [5, 5, 0]);
});

test('the edge is as wide as the sun\'s disc makes it over the light\'s way: sharp low down, gone high up', () => {
  const mask = {softerM: [.1, .3]}, sun = {radius: SHADOW_LIGHT.sunRadius};
  const edge = distance => distance * SHADOW_LIGHT.sunRadius * 2;
  assert.deepEqual(softness(0, mask, sun), {level: SHADOW_LIGHT.sharpest, gain: 1}, 'on the ground: all but hard');
  const low = softness(5, mask, sun);
  near(low.level, edge(5) / .1, 1e-9);
  assert.equal(low.gain, 1);
  near(softness(.1 / edge(1), mask, sun).level, 1, 1e-9, 'the first softer copy where the edge is its width');
  const middle = softness(20, mask, sun);
  assert.ok(middle.level > 1 && middle.level < 2 && middle.gain === 1);
  near(softness(.3 / edge(1), mask, sun).level, 2, 1e-9);
  // Wider than the softest copy shows: the same shade over more ground, fainter by the square.
  const high = softness(2 * .3 / edge(1), mask, sun);
  assert.equal(high.level, 2);
  near(high.gain, .25, 1e-9);
  assert.ok(softness(150, mask, sun).gain < .06, 'a small drone at 150 m casts nothing to see');
  // Levels never go back as the aircraft climbs.
  let last = 0;
  for (let metres = 0; metres <= 200; metres += 2) {
    const {level, gain} = softness(metres, mask, sun);
    assert.ok(level >= last - 1e-12 && gain <= 1);
    last = level;
  }
  // Under cloud the same height is far softer.
  assert.ok(softness(2, mask, {radius: SHADOW_LIGHT.sunRadius + SHADOW_LIGHT.cloudRadius}).level > softness(2, mask, sun).level + .5);
});

test('the scene draws it in both pictures as one rectangle each, and has no shadow maps', () => {
  const scene = read('user_application/web/domains/drone/drone_scene.js');
  assert.match(scene, /this\.shadows = \[this\.map, this\.feed\]\.map\(viewer => new AircraftShadow\(C, viewer\)\);/);
  assert.doesNotMatch(scene, /ellipse:/, 'the one ellipse for every aircraft is gone');
  assert.match(scene, /shouldAnimate: false, shadows: false,/, 'the viewers still draw no shadow maps');
  assert.match(scene, /shadows: C\.ShadowMode\.DISABLED/, 'nor does the aircraft\'s model');
  // The outline is read once for each aircraft, with a stand-in until it is.
  const choose = scene.slice(scene.indexOf('  chooseShadow(model) {'), scene.indexOf('  shadowPlane(east, north) {'));
  // (each exterior of an aircraft has its own outline: the KP-2A's wheels and skid, 2026-12-03)
  assert.match(choose, /const shape = model\.exterior \? model\.id \+ ':' \+ model\.exterior : model\.id, known = this\.shadowMasks\.get\(shape\);\s+if \(known\) \{use\(known\); return;\}/);
  assert.match(choose, /use\(ellipseMask\(model\.span_m\)\);/);
  assert.match(choose, /maskFromGlb\(buffer, \{propellers: model\.propellers, turns\}\)/);
  assert.match(choose, /if \(this\.closed \|\| this\.model !== model\) return;/, 'a file that arrives late is not put on another aircraft');
  // Read once per shape however many ask, this aircraft and the others of a 동시 접속 비행 (2026-12-17, shadowMaskFor):
  // a file that cannot be had answers nothing, and the stand-in stays.
  assert.match(choose, /if \(mask && !signal\.aborted && !this\.closed && this\.model === model\) use\(mask\);/);
  assert.match(choose, /\.catch\(\(\) => null\)/, 'a file that cannot be had leaves the stand-in');
  assert.match(choose, /if \(this\.shadowLoads\.has\(shape\)\) return this\.shadowLoads\.get\(shape\);/, 'one read per shape');
  assert.match(scene, /silhouetteSize: 0, runAnimations: false, shadows: C\.ShadowMode\.DISABLED\},\s+\}\);\s+this\.chooseShadow\(model\);/);
  // Every frame: cast once from the aircraft's attitude, then shown in each picture once its camera is set.
  const render = scene.slice(scene.indexOf('  render(state, time, feedVisible'), scene.indexOf('  measureSight(state, time) {'));
  assert.match(render, /this\.droneOrientation = [^\n]+\n\s+this\.castShadow\(state, angles\);/);
  assert.match(render, /else this\.monitorCamera\(state, time\);\s+this\.showShadow\(0\);[^}]*map\.render\(\);/);
  assert.match(render, /else this\.feedCamera\(state\);\s+this\.showShadow\(1\);[^}]*feed\.render\(\);/);
  assert.match(scene, /cameraCanvas\(state = this\.pose\) \{\s+this\.feedCamera\(state\);[^}]*this\.showShadow\(1\);[^}]*this\.feed\.render\(\);/, 'a photograph has it too');
  // The light is the look's, and the ground is asked about again every frame.
  assert.match(scene, /this\.shadowLight = shadowLight\(parameters\);/);
  const cast = scene.slice(scene.indexOf('  castShadow(state, angles) {'), scene.indexOf('  showShadow(index) {'));
  assert.match(cast, /C\.Matrix3\.fromHeadingPitchRoll\(angles, this\.shadowBody\)/, 'the attitude the model itself is turned by');
  assert.match(cast, /const \[east, north\] = cast \? cast\.centre : figure\.at;\s+onto = plane\(this\.shadowPlane\(east, north\)\);/,
    'ground that answers wrong for a moment, or an aircraft set down elsewhere, does not leave it without a shadow for good');
  assert.match(scene, /if \(this\.shadowShown && !this\.warmingField\) shadow\.place\(this\.shadowMatrix, this\.shadowLevel, this\.shadowDarkness\);\s+else shadow\.hide\(\);/);
  assert.match(scene, /for \(const shadow of this\.shadows\) shadow\.destroy\(\);/);
});

test('the rectangle is one small primitive: never culled by a sphere its shear would break, nor projected flat', () => {
  const source = read('digital_twin/visualization/web/drone_shadow.js');
  assert.match(source, /asynchronous: false, allowPicking: false, allow3DOnly: true, cull: false, show: false, compressVertices: false,/);
  assert.match(source, /depthTest: \{enabled: true\}, depthMask: false/, 'hidden by what stands in front of it, and hides nothing');
  assert.match(source, /new C\.Material\(\{translucent: true, fabric: \{type: TYPE, source: SOURCE,/, 'made by its fabric, not asked for by a name the release build may not know');
  assert.match(source, /this\.material\.uniforms\.outline = canvas;/);
  assert.doesNotMatch(source, /scene\.render\(|pickFromRay|shadowMap/, 'nothing that draws the scene again');
  // The module is one of the drone field's.
  const spec = JSON.parse(read('user_application/solutions/modules/drone_sim.module.json'));
  assert.ok(spec.owns.includes('digital_twin/visualization/web/drone_shadow.js'));
  assert.ok(spec.owns.includes('project_support/tests/web_live/browser/drone_shadow.test.mjs'));
});

test('contact shade follows the lowest gear triangles only and releases smoothly on takeoff',async()=>{
 const {contactMask,contactGain}=await import('../../../../digital_twin/visualization/web/drone_shadow.js');
 const tri=(x,y,z)=>[x,y,z,x+.2,y,z,x,y,z+.1];
 const gear=[...tri(0,.001,1),...tri(1,.002,2)];
 const a=contactMask(gear),b=contactMask([...gear,...tri(15,2,8)]);
 assert.deepEqual(a.centreM,b.centreM);assert.ok(a.extentM>1&&a.extentM<3);
 assert.equal(contactMask([]),null);
 assert.equal(contactGain(0),1);assert.equal(contactGain(.9),0);
 for(let i=0;i<300;i++){
   const d=contactGain(i/100)-contactGain((i+1)/100);
   assert.ok(d>=0&&d<.04);
 }
 const night=shadowLight({light:{vector:[.1,0,.8],direct:0},cloud:{shadow:.34},tones:{daylight:0}});
 assert.equal(night.direct,0);
});

test('shadow rasterization streams indexed corners while preserving full-resolution planform and contact masks',async()=>{
  const {contactMask}=await import('../../../../digital_twin/visualization/web/drone_shadow.js');
  const turns={ROTOR_L:{axis:[0,1,0],deg:93}};
  const rotor={node:'ROTOR_L',axis:[0,1,0]};
  const {solid,parts}=glbParts(aircraft(),{named:[rotor.node],turns});
  const reference=planformMask(solid,[sweptDisc(parts.get(rotor.node),rotor.axis)]);
  reference.contact=contactMask(solid);
  const scanned=maskFromGlb(aircraft(),{propellers:[rotor],turns},{...SHADOW_MASK,contacts:true});
  assert.deepEqual(scanned,reference);
  const source=read('digital_twin/visualization/web/drone_shadow.js');
  assert.doesNotMatch(source.slice(source.indexOf('export function maskFromGlb'),source.indexOf('export const SHADOW_LIGHT')),
     /\bglbParts\(buffer/,'the hot path must not allocate 9 JS numbers per triangle');
});

test('flight-room fan and gear masks stay isolated from the renderer and survive returning to the room',async()=>{
 const {prepareFlightShadow}=await import('../../../../digital_twin/visualization/web/drone_shadow.js');
 const workers=[];
 class Job {
   constructor(path,options){
     assert.match(path.href,/drone_shadow_worker\.js$/);assert.equal(options.type,'module');
     workers.push(this);
   }
   postMessage(message){this.data=message;}
   terminate(){this.stopped=true;}
 }
 const vehicle={url:'/visual-assets/mini.glb?v=1',propellers:[],turns:{}};
 const wait=new AbortController();
 const flight=prepareFlightShadow(vehicle,wait.signal,Job);
 assert.deepEqual(workers[0].data,vehicle);
 const result=maskFromGlb(aircraft(),{},{...SHADOW_MASK,contacts:true});
 workers[0].onmessage({data:result});
 const first=await flight;
 assert.deepEqual(first,result);
 assert.equal(workers[0].stopped,true);
 first.extentM*=.83;first.contact.extentM*=.83;
 const repeat=await prepareFlightShadow(vehicle,wait.signal,Job);
 assert.deepEqual(repeat,result,'scale stays local to the selected model');
 assert.equal(workers.length,1);
 const cancelled=prepareFlightShadow({...vehicle,url:vehicle.url+'a'},wait.signal,Job);
 wait.abort();assert.equal(await cancelled,null);
 assert.equal(workers[1].stopped,true);
 const cold=prepareFlightShadow({...vehicle,url:vehicle.url+'a'},new AbortController().signal,Job);
 workers[2].onerror({preventDefault(){}});
 assert.equal(await cold,null);
 assert.equal(workers[2].stopped,true);
 assert.equal(await prepareFlightShadow({...vehicle,url:vehicle.url+'b'},null,class{constructor(){throw new Error('disabled');}}),null);
 assert.equal(await prepareFlightShadow(vehicle,wait.signal,Job),null);
});
