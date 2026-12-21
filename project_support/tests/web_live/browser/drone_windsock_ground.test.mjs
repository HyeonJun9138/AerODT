// The windsock's pole stands on the ground the map draws, not on the field's flat frame
// (digital_twin/visualization/web/drone_windsock.js). Where the ground is lower than the frame a
// foot left at frame height hangs in the air, and from the pilot's eye lines up with the river.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SOCK, Windsock, poleSpan, sockSegments} from '../../../../digital_twin/visualization/web/drone_windsock.js';

test('the pole reaches down to lower ground and the sock stays at its height above the field', () => {
  const flat = poleSpan(0);
  assert.equal(flat.length, SOCK.pole);
  assert.equal(flat.centre_up_m, SOCK.pole / 2);
  for (const drop of [.5, 3.2, 8]) {
    const span = poleSpan(drop);
    assert.ok(Math.abs(span.length - (SOCK.pole + drop)) < 1e-9, String(drop));
    assert.ok(Math.abs(span.centre_up_m + span.length / 2 - SOCK.pole) < 1e-9, 'the top is where the sock is');
    assert.ok(Math.abs(span.centre_up_m - span.length / 2 + drop) < 1e-9, 'the foot is on the ground');
  }
  // Ground above the frame shortens it, but a pole is always a pole; nonsense is flat ground.
  assert.ok(Math.abs(poleSpan(-1).length - (SOCK.pole - 1)) < 1e-9);
  assert.ok(poleSpan(-50).length >= 1 && poleSpan(500).length <= SOCK.pole + 30);
  for (const bad of [undefined, null, NaN, 'low']) assert.equal(poleSpan(bad).length, SOCK.pole, String(bad));
});

function world() {
  class Options {constructor(options) {Object.assign(this, options);}}
  class Cartesian3 {
    static equals(a, b) {return a.x === b.x && a.y === b.y && a.z === b.z;}
    constructor(x = 0, y = 0, z = 0) {Object.assign(this, {x, y, z});}
  }
  class Matrix4 {
    static clone() {return new Matrix4();}
    static fromTranslationQuaternionRotationScale(mid, rotation, scale, out) {Object.assign(out, {mid: {...mid}, rotation: {...rotation}});}
    static multiplyTransformation(frame, local, out) {Object.assign(out, local, {frame: {...frame}});}
  }
  const collection = () => {
    const items = [];
    return {items, add(value) {items.push(value); return value;}, remove(value) {items.splice(items.indexOf(value), 1);}};
  };
  const C = {Cartesian3, Cartesian2: Cartesian3, Quaternion: class {}, Matrix4,
    Transforms: {eastNorthUpToFixedFrame: (top, ellipsoid, out = {}) => Object.assign(out, top)},
    Color: {fromCssColorString: css => css}, ColorGeometryInstanceAttribute: {fromColor: color => color},
    PerInstanceColorAppearance: Options, CylinderGeometry: Options, GeometryInstance: Options, Primitive: Options};
  return {C, viewer: {entities: collection(), scene: {primitives: collection()}}};
}

test('the pole follows newly available terrain and a change of field datum', () => {
  const {C, viewer} = world();
  let drop, asked = 0, datum = 0;
  const sock = new Windsock(C, viewer, (n, e, u) => new C.Cartesian3(e, n, u + datum),
    {north_m: 40, east_m: -20, ground: () => {asked++; return drop;}});
  const [pole, cap] = viewer.entities.items;
  sock.update(0);
  assert.equal(asked, 1);
  assert.equal(pole.cylinder.length, SOCK.pole, 'flat until the ground is known');
  drop = 3.2;
  sock.update(.2);
  assert.equal(asked, 1);
  sock.update(.6);
  assert.equal(asked, 2);
  assert.equal(pole.cylinder.length, SOCK.pole + drop);
  assert.equal(pole.position.z, SOCK.pole - (SOCK.pole + drop) / 2);
  assert.equal(cap.position.z, SOCK.pole + .05);
  datum = 14;
  sock.update(.65);
  assert.equal(asked, 3);
  assert.ok(Math.abs(pole.position.z - (datum + SOCK.pole - (SOCK.pole + drop) / 2)) < 1e-9);
  assert.ok(Math.abs(cap.position.z - (datum + SOCK.pole + .05)) < 1e-9);
  assert.equal(sock.stripes[0].modelMatrix.frame.z, datum + SOCK.pole);
  sock.destroy();
  assert.equal(viewer.entities.items.length, 0);
  assert.equal(viewer.scene.primitives.items.length, 0);
});

test('wind and flutter move the same five cloth meshes and keep their two end radii', () => {
  const {C, viewer} = world();
  const sock = new Windsock(C, viewer, (n, e, u) => new C.Cartesian3(e, n, u));
  const meshes = [...sock.stripes];
  for (const [from, speed, t] of [[0, 0, 1], [270, 9, 2], [140, 1.7, 3], [80, 4, 4]]) {
    sock.update(t, {from_deg: from, speed_mps: speed});
    const segments = sockSegments(from, speed, t);
    segments.forEach(({start, end, r0, r1}, i) => {
      const stripe = sock.stripes[i], {mid, rotation: q} = stripe.modelMatrix;
      assert.equal(stripe, meshes[i]);
      assert.deepEqual([stripe.appearance.uniforms.u_endRadii.x, stripe.appearance.uniforms.u_endRadii.y], [r0, r1]);
      const axis = [2*q.w*q.y, -2*q.w*q.x, 1-2*(q.x*q.x+q.y*q.y)];
      for (const [j, k, v] of [[0, 1, mid.x], [1, 0, mid.y], [2, 2, mid.z]]) {
        assert.ok(Math.abs(v + axis[j]*SOCK.length/SOCK.stripes/2 - end[k]) < 1e-9);
        assert.ok(Math.abs(v - axis[j]*SOCK.length/SOCK.stripes/2 - start[k]) < 1e-9);
      }
    });
  }
  assert.equal(sock.pole.cylinder.length, SOCK.pole);
  assert.equal(viewer.scene.primitives.items.length, SOCK.stripes);
});

test('the scene tells the windsock how far the drawn ground is below the field frame, per viewer', () => {
  const scene = readFileSync(new URL('../../../../user_application/web/domains/drone/drone_scene.js', import.meta.url), 'utf8');
  assert.match(scene, /ground: \(\) => this\.groundDrop\(viewer, north_m, east_m\)/);
  assert.match(scene, /groundDrop\(viewer, north, east\) \{\s*if \(!this\.terrain\) return 0;/);
  assert.match(scene, /return Number\.isFinite\(height\) \? this\.groundHeight - height : undefined;/);
});
