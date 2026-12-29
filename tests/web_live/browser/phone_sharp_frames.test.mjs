// A phone that is drawn sharp has to find its frames somewhere other than its pixels (2026-12-17, the owner on an
// iPhone: "고화질 기준으로 휴대폰 최적화 20fps 나오게"). What a phone-like page spent on following one aircraft in live
// monitoring besides drawing: the routes' line batches built again for every step of a fade, a notice that blinked,
// a strip that wrote two of its lines twice a report, and an AirTaxi with no exterior of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, statSync} from 'node:fs';
import {RouteGeometryFade} from '../../../visualization/web/route_geometry_fade.js';

const root = new URL('../../../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');

// Cesium's own two classes are stood in for: a colour material, and a property whose value may change.
class ColorMaterialProperty {
  constructor(color) {this.changes = 0; this.held = color;}
  get color() {return this.held;}
  set color(value) {this.held = value; this.changes++;}
}
class CallbackProperty {
  constructor(callback, isConstant) {this.callback = callback; this.isConstant = isConstant;}
  getValue(time, result) {return this.callback(time, result);}
}
const C = {SceneMode: {SCENE2D: 2}, Cartesian3: {distance: (a, b) => Math.abs(a.x - b.x)}, CallbackProperty, ColorMaterialProperty,
  Color: {clone: (c, result) => result ? Object.assign(result, c) : {...c}}};
const colour = alpha => ({red: 0, green: 1, blue: 1, alpha});

test('a line fading is recoloured in place: its batch is handed one changing colour and never a new constant', () => {
  const fade = new RouteGeometryFade(C), material = new ColorMaterialProperty(colour(1));
  fade.tint(material, 'color', .25, 0, true);
  const live = material.color;
  assert.ok(live instanceof CallbackProperty && live.isConstant === false, 'Cesium reads a colour that says it may change every frame');
  assert.equal(material.changes, 1, 'handed over once');
  assert.equal(live.getValue(0).alpha, .25);
  for (const alpha of [.5, .75, 1, .4, 0]) {
    fade.tint(material, 'color', alpha, 0, true);
    assert.equal(material.color, live); assert.equal(live.getValue(0).alpha, alpha);
  }
  assert.equal(material.changes, 1, 'no step of the fade hands Cesium anything: nothing is built again');
  // The result object Cesium passes is filled, not replaced.
  const scratch = {};
  assert.equal(live.getValue(0, scratch), scratch); assert.equal(scratch.green, 1);
  // A colour the layer gives since (a hover, a selection) is the new full strength, faded as far as the line is.
  material.color = {red: 1, green: 0, blue: 0, alpha: .8};
  fade.tint(material, 'color', .5, 0, true);
  assert.notEqual(material.color, live);
  assert.deepEqual(material.color.getValue(0), {red: 1, green: 0, blue: 0, alpha: .4});
  fade.tint(material, 'color', 1, 0, true);
  assert.equal(material.color.getValue(0).alpha, .8);
  // A waypoint's own colours, and anything that is not a colour material (a dashed line), keep the plain way.
  const point = {color: colour(1)};
  fade.tint(point, 'color', .5, 0);
  assert.equal(point.color.alpha, .5);
  const dashed = {color: colour(.6), dashLength: 16};
  fade.tint(dashed, 'color', .5, 0, true);
  assert.equal(dashed.color.alpha, .3);
  // The pass asks for it for lines and solids, not for points.
  assert.match(read('visualization/web/route_geometry_fade.js'),
    /if\(g\.material\?\.color\)this\.tint\(g\.material,'color',alpha,time,g!==e\.point\);/);
});

test('what the monitoring waits for is said in the clock once it has lasted, and written only when it changes', () => {
  const watch = read('solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.js');
  const after = Number(watch.match(/export const NOTICE_AFTER_MS=(\d+);/)?.[1]);
  assert.ok(after >= 400 && after <= 1500, 'long enough for a slice that is a moment late, short enough to be news');
  assert.match(watch, /if\(!waiting\)this\.noticeSince=null;\n\s+else this\.noticeSince\?\?=now;/);
  assert.match(watch, /this\.waiting=waiting&&now-this\.noticeSince>=NOTICE_AFTER_MS\?waiting:'';/);
  // Nothing of it lies over the map: the clock's own tag says it (app.js paintClock).
  assert.doesNotMatch(watch, /w\.notice/);
  const app = read('platform/web/app.js');
  assert.match(app, /if\(\(clock\.dataset\.waiting\?\?''\)!==waiting\)/);
  assert.match(app, /new DestinationLoading\(\{document,host:\$\('clock'\)\}\)/);
});

test('the strip writes each of its route lines once a report, with what it will show', () => {
  const strip = read('platform/web/aircraft_dashboard.js');
  const paint = strip.slice(strip.indexOf('  paintMission() {'), strip.indexOf('  paintMission() {') + 4200);
  assert.equal(paint.match(/text\(this\.timing,/g).length, 1);
  assert.equal(paint.match(/text\(this\.eta,/g).length, 1);
  assert.match(paint, /text\(this\.timing, replayed \|\| byHand \? '' : overview\.timing\);/);
  assert.match(paint, /const replayed=Boolean\(this\.entity\?\.monitor_replay\)/);
});

test('the AirTaxi has an exterior of its own: paint, glass and turning blades on the rig\'s moving nodes, a fraction of its draws', () => {
  const folder = 'models/visual_assets/aircraft/civilian/projectairsim_airtaxi/';
  const flight = JSON.parse(read(folder + 'asset.json')).flight_visual;
  assert.equal(flight.distant_path, 'flight_projectairsim_airtaxi_exterior_lod_model.glb');
  assert.equal(flight.distant_articulated, true);
  const file = new URL(folder + flight.distant_path, root), bytes = readFileSync(file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), flight.distant_sha256);
  assert.equal(statSync(file).size, flight.distant_bytes);
  assert.equal(flight.exterior_lod.source_sha256, flight.sha256, 'derived from the rig the record describes');
  assert.ok(flight.distant_bytes < flight.bytes / 3);
  // The GLB's JSON chunk.
  assert.equal(bytes.toString('latin1', 0, 4), 'glTF');
  const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  assert.deepEqual(gltf.materials.map(m => m.name).sort(), ['AirTaxi_Blade', 'AirTaxi_Glass', 'AirTaxi_Paint', 'AirTaxi_Rotor_sweep']);
  const names = new Set(gltf.nodes.map(n => n.name));
  for (const name of [...flight.rotors.nodes.map(n => n.name), ...flight.rotors.tilt.nodes, 'Ground_door_right', 'Ground_door_left'])
    assert.ok(names.has(name), name);
  const draws = gltf.nodes.reduce((sum, node) => sum + (node.mesh === undefined ? 0 : gltf.meshes[node.mesh].primitives.length), 0);
  assert.ok(draws <= 20, `draws ${draws}`);
  assert.ok(gltf.images.length <= 5);
});
