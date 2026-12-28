// 실시간 모니터링 on a phone (2026-12-17, the operator's iPhone): names set at the screen's resolution over a
// coarse map, the far mark turned along the real heading and drawn round, a mark that thins out over its model,
// and a watched aircraft whose only model is its full rig keeping it instead of loading it over and over.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniDocument} from './shell_dom.mjs';
import {headingAxis, iconRotation, paintIcon} from '../../../visualization/web/entity_icon.js';
import {NameplateCollection, PLATE_HEIGHT, PLATE_PADDING, UNDER_COPY_ALPHA} from '../../../visualization/web/entity_nameplates.js';

const web = new URL('../../../visualization/web/', import.meta.url);
const read = name => readFileSync(new URL(name, web), 'utf8');

test('the far mark points along the heading over the ground, in the world', () => {
  const close = (a, b) => Math.abs(a - b) < 1e-9;
  // On the equator at the prime meridian: up is +x, east is +y, north is +z.
  const place = {x: 6378137, y: 0, z: 0};
  const north = headingAxis(place, 0), east = headingAxis(place, 90), south = headingAxis(place, 180);
  assert.ok(close(north.x, 0) && close(north.y, 0) && close(north.z, 1));
  assert.ok(close(east.x, 0) && close(east.y, 1) && close(east.z, 0));
  assert.ok(close(south.z, -1));
  // Over Seoul the axis lies in the ground plane (square to up) and is one long, whatever the heading.
  const seoul = {x: -3046000, y: 4043000, z: 3862000}, length = Math.hypot(seoul.x, seoul.y, seoul.z);
  for (const heading of [0, 37, 208, 311]) {
    const axis = headingAxis(seoul, heading);
    assert.ok(Math.abs(Math.hypot(axis.x, axis.y, axis.z) - 1) < 1e-9);
    assert.ok(Math.abs((axis.x * seoul.x + axis.y * seoul.y + axis.z * seoul.z) / length) < 1e-9);
  }
  assert.ok(headingAxis(seoul, 0).z > 0, 'north climbs the Earth\'s axis');
  // The scene turns the mark in the world in the 3D view and on the screen only on the flat map.
  const scene = read('entity_scene.js');
  assert.match(scene, /this\.viewer\.scene\.mode===this\.C\.SceneMode\?\.SCENE3D && turns\(kind\) && Number\.isFinite\(heading\)/);
  assert.match(scene, /item\.billboard\.alignedAxis=axis;item\.billboard\.rotation=0;item\.billboardAligned=true;/);
  assert.match(scene, /item\.billboard\.alignedAxis=this\.C\.Cartesian3\.ZERO;item\.billboardAligned=false;/);
  assert.equal(iconRotation('uam', 90), -Math.PI / 2, 'the flat map keeps the turn on the screen');
});

test('the UAM mark is a drop drawn with curves, round at the tail and pointed at the nose', () => {
  const ops = [];
  const context = new Proxy({}, {get: (_, name) => typeof name === 'string' && !['fillStyle', 'strokeStyle', 'lineWidth', 'lineJoin'].includes(name)
    ? (...args) => ops.push([name, ...args]) : undefined, set: () => true});
  paintIcon('uam', '#ffffff', (width, height) => ({width, height, getContext: () => context}));
  const curves = ops.filter(([name]) => name === 'bezierCurveTo');
  assert.equal(curves.length, 4);
  assert.equal(ops.filter(([name]) => name === 'lineTo').length, 0, 'no straight edge is left on it');
  const start = ops.find(([name]) => name === 'moveTo'), end = curves.at(-1);
  assert.deepEqual([end[5], end[6]], [start[1], start[2]], 'the outline closes on its nose');
  assert.ok(start[2] < 8, 'the nose is at the top of the picture');
  // The other kinds keep their corners; a context without curves still gets a mark.
  const plain = [];
  const basic = {clearRect() {}, beginPath() {}, moveTo(...a) {plain.push(['moveTo', ...a]);}, lineTo(...a) {plain.push(['lineTo', ...a]);},
    closePath() {}, fill() {}, stroke() {}};
  paintIcon('uam', '#ffffff', (width, height) => ({width, height, getContext: () => basic}));
  assert.equal(plain.filter(([name]) => name === 'lineTo').length, 4);
});

class Billboards {
  values = []; show = true;
  add(item) {this.values.push(item); return item;}
  remove(item) {this.values = this.values.filter(value => value !== item);}
}
const white = alpha => ({alpha, withAlpha: next => white(next)});

test('on a phone the names are also set over the map at the screen\'s resolution, where the scene draws them', () => {
  const document = miniDocument();
  document.defaultView = {devicePixelRatio: 2};
  const host = document.createElement('div');
  document.body.append(host);
  let frame = null;
  const scene = {postRender: {addEventListener: listener => {frame = listener; return () => {frame = null;};}}};
  const at = {x: 300.3, y: 200.6};
  const C = {BillboardCollection: Billboards, Cartesian2: class {constructor(x = 0, y = 0) {Object.assign(this, {x, y});}},
    Color: {WHITE: white(1)}, SceneTransforms: {worldToWindowCoordinates: (_scene, position) => position.behind ? undefined : at}};
  const plates = new NameplateCollection(C, {scene, document, overlay: host});
  const layer = host.querySelector('.aerodt-nameplates');
  assert.ok(layer && frame, 'a layer over the map, placed in the frame that drew the scene');
  assert.ok(document.getElementById('aerodt-nameplate-style'));
  const plate = plates.add({id: 'A', position: {x: 1}, text: 'UAM0043\n항로 비행', pixelOffset: new C.Cartesian2(10, -10)});
  const copy = layer.querySelector('.aerodt-nameplate');
  assert.equal(copy.querySelector('.aerodt-nameplate__name').textContent, 'UAM0043');
  assert.equal(copy.querySelector('.aerodt-nameplate__status').textContent, '항로 비행');
  // The copy is as wide as the scene believes the plate to be, so the names are laid out as before.
  const {width} = plates.measure('UAM0043\n항로 비행');
  const widths = ['name', 'status'].map(part => parseFloat(copy.querySelector('.aerodt-nameplate__' + part).style.width));
  assert.equal(widths[0] + widths[1], width);
  assert.equal(copy.style.display, 'none', 'not shown before it has been placed');
  frame();
  // Left and bottom where the drawn plate has them (the text origin less its padding), on whole device pixels.
  const x = Math.round((at.x + 10 - PLATE_PADDING.x) * 2) / 2, y = Math.round((at.y - 10 + PLATE_PADDING.y - PLATE_HEIGHT) * 2) / 2;
  assert.equal(copy.style.transform, `translate3d(${x}px,${y}px,0)`);
  assert.equal(copy.style.display, '');
  // The drawn plate stays under it for the pick, all but unseen; its fade is the copy's opacity.
  assert.ok(plate.parts.every(part => part.color.alpha === UNDER_COPY_ALPHA));
  plate.fillColor = white(.5); frame();
  assert.equal(copy.style.opacity, '0.5');
  assert.ok(plate.parts.every(part => Math.abs(part.color.alpha - .5 * UNDER_COPY_ALPHA) < 1e-9));
  // Selected, hidden, behind the camera.
  plate.marked = true; assert.equal(copy.getAttribute('data-marked'), 'true');
  plate.show = false; frame(); assert.equal(copy.style.display, 'none');
  plate.show = true; plate.position = {behind: true}; frame(); assert.equal(copy.style.display, 'none');
  plate.position = {x: 1}; frame(); assert.equal(copy.style.display, '');
  // A still of the map carries the names as they stood; the live ones go on following the scene.
  const still = plates.still();
  assert.ok(still && still !== layer && still.querySelector('.aerodt-nameplate'));
  assert.equal(still.style.zIndex, '2');
  plates.remove(plate);
  assert.equal(layer.querySelector('.aerodt-nameplate'), null);
  plates.destroy();
  assert.equal(host.querySelector('.aerodt-nameplates'), null);
  assert.equal(frame, null);
  // Without an overlay (a desktop) nothing of this exists and the drawn plate is whole.
  const drawn = new NameplateCollection(C, {document: null});
  const whole = drawn.add({id: 'B', text: 'UAM0001\n순항'});
  assert.equal(drawn.layer, null);
  assert.ok(whole.parts.every(part => part.color.alpha === 1));
  assert.match(read('entity_scene.js'), /overlay:handheld\(\)\?viewer\.container\?\?null:null/);
});

test('a watched aircraft whose only model is its full rig keeps it, and a mark thins out over the model', () => {
  const scene = read('entity_scene.js'), globe = read('globe.js');
  // The lean page gave back every full rig under the watched size, the air taxi's too, which has no exterior to go
  // back to: it was loaded and thrown away on alternate scans and its name jumped between two places.
  assert.match(scene, /hasLighterModel\(item\) \{return Boolean\(this\.visualOf\(item,\{distant:true\}\)\?\.distant\);\}/);
  assert.match(scene, /!this\.destinationItems\?\.has\(item\)&&now>=\(item\.modelHeldUntil\?\?0\)&&this\.hasLighterModel\(item\)\)\{/);
  // The mark is not cut away when its model comes in.
  assert.match(scene, /const GLYPH_DISSOLVE_MS = 320;/);
  assert.match(scene, /else if\(glyph\.show && modelVisible && item\.glyphFade===undefined && this\.C\.Color\)\{/);
  assert.match(scene, /glyph\.show=wantsGlyph \|\| item\.glyphFade!==undefined;/);
  assert.match(scene, /if\(item\.glyphFade===undefined\)item\.billboard\.color=marked\?colour:this\.C\.Color\.WHITE;/);
  // The held picture of a far pick carries the names with it and lets them go with it.
  assert.match(globe, /names=\[this\.entityScene\.layers\?\.uam\?\.labels,this\.flightLayer\?\.names\]\.map\(plates=>plates\?\.still\?\.\(\)\)\.filter\(Boolean\);/);
  assert.match(globe, /const parts=\[held\.still,\.\.\.held\.names\?\?\[\]\];\s*if\(immediate\)\{for\(const part of parts\)part\.remove\(\);return;\}/);
});
