import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {WHOLE_AIR, airIsWhole, dissolve, holdUntil, keepStill} from '../../../visualization/web/held_picture.js';

// A view whose canvas can be copied, and a page that keeps what is laid over it.
function view({broken = false, width = 2000} = {}) {
  const laid = [], after = new Set(), drawn = [];
  const element = () => ({style: {}, setAttribute() {}, getContext: () => ({drawImage: (...at) => drawn.push(at)}), remove() {laid.splice(laid.indexOf(this), 1);}});
  const scene = {renders: 0, render() {if (broken) throw new Error('lost'); this.renders++;}, postRender: {addEventListener(fn) {after.add(fn); return () => after.delete(fn);}}};
  return {laid, drawn, after, frame: () => [...after].forEach(fn => fn()),
    viewer: {scene, canvas: {width, height: 1000, ownerDocument: {createElement: element}}, container: {append: part => laid.push(part)}}};
}

test('a still is the picture as it stands, no larger than asked for, and nothing where none can be taken', () => {
  const one = view(), still = keepStill(one.viewer, {maxWidth: 1000, fadeMs: 420});
  assert.deepEqual([still.width, still.height, one.laid.length, one.viewer.scene.renders], [1000, 500, 1, 1]);
  assert.match(still.style.transition, /420ms/);
  assert.equal(still.style.pointerEvents, 'none', 'the hand goes through it');
  assert.equal(keepStill(view({broken: true}).viewer), null);
  assert.equal(keepStill(view({width: 0}).viewer), null);
  assert.equal(keepStill({canvas: null}), null);
});

test('it goes once what is behind it is whole, and not while it is not', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const one = view(), air = {stage: {ready: false}};
  const end = holdUntil(one.viewer, airIsWhole(() => air), {most: 60000});
  one.frame(); one.frame();
  assert.equal(one.laid[0].style.opacity, '1');
  air.stage.ready = true;
  one.frame();
  assert.equal(one.laid[0].style.opacity, '1', 'one picture may be the first of a program that is not in yet');
  one.frame();
  assert.equal(one.laid[0].style.opacity, '0');
  assert.equal(one.after.size, 0, 'nobody watches any more');
  t.mock.timers.tick(WHOLE_AIR.fadeMs + 60);
  assert.equal(one.laid.length, 0);
  end(true);
});

test('it never stays over a view that does not get whole, and goes at once when the page is left', () => {
  const late = view();
  holdUntil(late.viewer, () => false, {most: -1});
  late.frame();
  assert.equal(late.laid[0].style.opacity, '0');
  const left = view(), end = holdUntil(left.viewer, () => false);
  end(true);
  assert.equal(left.laid.length + left.after.size, 0);
  assert.equal(holdUntil(view({broken: true}).viewer, () => true), null);
  dissolve([], 0, true);
});

test('the map and the flight rooms cut to the whole air in the same way', () => {
  const read = path => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
  assert.match(read('visualization/web/globe.js'), /this\.holdPicture\(null,\{\.\.\.WHOLE_AIR,report:false,[^\n]*arrived:airIsWhole\(\(\)=>this\.sceneAtmosphere\)\}\);/);
  const scene = read('solutions/aam/flight_simulation/ui/drone_scene.js'), own = scene.slice(scene.indexOf('  dissolveAir(index) {'), scene.indexOf('  worldPage(index) {'));
  assert.match(own, /holdUntil\(viewer, airIsWhole\(\(\) => this\.sky\.atmospheres\[index\]\)/);
  // Never in the seat and never while somebody flies: the view would stand still for a moment.
  assert.match(own, /this\.view === 'pilot' \|\|\s+state && !state\.grounded && !state\.paused\) return;/);
  assert.match(scene, /air\.beforeWhole = \(\) => this\.dissolveAir\(index\);/);
});
