// The entry scenes (platform/web/shell/scenes): one living picture from the sign-in over the start and home to the page it opens.
import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {installMotion} from '../../../platform/web/design_system/motion.js';
import {clockScene, glideOver, landScene, leaveScene, moveScene, sceneNode, sceneOf, wakeScene} from '../../../platform/web/shell/scenes/scene.js';

const folder = new URL('../../../platform/web/shell/scenes/', import.meta.url);
const read = name => readFileSync(browserResourceFile('/static/' + name), 'utf8').replace(/\r\n/g, '\n');
const page = read('index.html'), signIn = read('hosting/login.html'), css = read('shell/scenes/scene.css');

// A scene as the names of its parts, one inside the other.
const shape = node => node.className + (node.children.length ? `(${node.children.map(shape).join(',')})` : '');
function written(html) {
  const found = [];
  for (const start of html.matchAll(/<span class="scene"/g)) {
    const open = []; let text = '';
    for (const [tag, close, name, rest] of html.slice(start.index).matchAll(/<(\/?)(span|img|i)\b([^>]*)>/g)) {
      if (close) { text += open.pop() ? ')' : ''; if (!open.length) break; continue; }
      const part = rest.match(/class="([^"]+)"/)[1];
      if (text && !text.endsWith('(')) text += ',';
      text += part;
      if (name === 'img') continue;
      const empty = new RegExp(`^${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</${name}>`).test(html.slice(start.index + html.slice(start.index).indexOf(tag)));
      if (!empty) text += '(';
      open.push(!empty);
    }
    found.push(text);
  }
  return found;
}

test('a scene has one shape: made by the module, and written out in the first page and the sign-in', () => {
  const made = shape(sceneNode(fakeDocument, 'seoul'));
  assert.deepEqual(written(page), [made, made], 'the start and the map loading');
  assert.deepEqual(written(signIn), [made]);
  for (const html of [page, signIn]) for (const [, source] of html.matchAll(/class="scene__(?:plate|picture)"[^>]*src="([^"]+)"/g)) assert.match(source, /^\/static\/shell\/scenes\/seoul(?:_craft)?\.webp$/);
  const scene = sceneNode(fakeDocument, 'satellite', {bare: true});
  assert.equal(scene.getAttribute('aria-hidden'), 'true'); assert.equal(scene.dataset.bare, '');
  assert.match(scene.querySelector('.scene__plate').src, /\/satellite\.webp$/); assert.match(scene.querySelector('.scene__picture').src, /\/satellite_craft\.webp$/);
});

test('the scene written into a page is woken by the same few lines in both first pages', () => {
  const lines = text => text.match(/function wakeFirstScene\(scene\)\{[\s\S]*?\n\}/)[0];
  assert.equal(lines(page), lines(read('shell/scenes/first_scene.js')));
  assert.match(signIn, /<script src="\/static\/shell\/scenes\/first_scene\.js[^"]*"><\/script>/);
  const head = signIn.slice(0, signIn.indexOf('</head>')), script = signIn.indexOf('first_scene.js"></script>');
  assert.match(head, /<link rel="expect" href="#access" blocking="render">/, 'the first paint waits for the form');
  assert.ok(script > 0 && script < signIn.indexOf('id="access"'), 'and the scene is awake before it');
  assert.match(lines(page), /aerodt\.scene\.clock\.v1/);
});

test('every field has its scene, with its two pictures, light enough for the first page', () => {
  assert.deepEqual(['uam', 'satellite', 'cinema'].map(sceneOf), [{name: 'seoul', own: true}, {name: 'satellite', own: true}, {name: 'cinema', own: true}]);
  assert.deepEqual(sceneOf('flight_lab'), {name: 'seoul', own: false}, 'a room without a scene stands its own picture before the sky');
  const size = name => statSync(new URL(name, folder)).size;
  for (const name of ['seoul', 'satellite', 'cinema']) assert.ok(size(`${name}.webp`) + size(`${name}_craft.webp`) < 420_000, name);
  const used = [...css.matchAll(/url\("?\.\/([a-z_]+\.webp)"?\)/g)].map(found => found[1]);
  for (const name of new Set(used)) assert.ok(size(name) > 0, name);
  const pictures = readdirSync(folder).filter(name => name.endsWith('.webp'));
  assert.ok(pictures.reduce((sum, name) => sum + size(name), 0) < 1_600_000);
  // None lies there unused.
  assert.deepEqual(pictures.filter(name => !used.includes(name) && !/^(?:seoul|satellite|cinema)(?:_craft)?\.webp$/.test(name)), []);
});

test('only what the compositor moves by itself moves, and nothing on a still screen', () => {
  const frames = [...css.matchAll(/@keyframes [a-z-]+\{((?:[^{}]*\{[^}]*\})*)[^{}]*\}/g)];
  assert.ok(frames.length > 4);
  for (const [whole, body] of frames) for (const [, name] of body.matchAll(/[{;]\s*([a-z-]+):/g)) assert.ok(['transform', 'translate', 'scale', 'rotate', 'opacity'].includes(name), `${name} in ${whole.slice(0, 40)}`);
  const start = css.indexOf('@media(prefers-reduced-motion:no-preference)');
  assert.ok(start > 0);
  const still = css.slice(0, start).replace(/@keyframes [a-z-]+\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g, '');
  // Outside it only the promise that a scene is seen after five seconds, whatever became of the script that wakes it.
  assert.deepEqual([...still.matchAll(/[{;\s]animation:([^;}]+)/g)].map(found => found[1].split(' ')[0]), ['scene-whole', 'none']);
});

// Nodes that know where they are and keep what they were told to do.
function stage({reduce = false} = {}) {
  const moves = [];
  const window = {matchMedia: () => ({matches: reduce}), getComputedStyle: () => ({borderTopLeftRadius: '24px'}), sessionStorage: new Map()};
  const document = {defaultView: window};
  const place = (node, left, top, width, height) => Object.assign(node, {ownerDocument: document, getBoundingClientRect: () => ({left, top, width, height, right: left + width, bottom: top + height}),
    animate(frames, options) { moves.push({node, frames, options}); return {finished: Promise.resolve(), cancel() { this.cancelled = true; }}; }});
  const cover = place(new FakeElement('div'), 0, 0, 1600, 900), card = place(new FakeElement('button'), 20, 80, 500, 800);
  for (const [root, boxes] of [[cover, [[0, 0, 1600, 900], [500, 200, 700, 430], [60, 700, 300, 50]]], [card, [[20, 80, 500, 800], [60, 300, 420, 258], [50, 780, 120, 40]]]]) {
    const parts = ['scene__ground', 'scene__craft', root === cover ? 'domain-arrival__name' : 'home-card__name'].map((name, at) => { const node = place(new FakeElement('span'), ...boxes[at]); node.className = name; return node; });
    root.append(...parts);
  }
  return {cover, card, moves, document, window};
}

test('a card opens over the whole screen: ground and craft travel from where they stood, out of the card\'s own outline', async () => {
  const {cover, card, moves} = stage();
  assert.equal(await moveScene({cover, panel: card}), true);
  const craft = moves.find(move => move.node.className === 'scene__craft');
  assert.match(craft.frames[0].transform, /^translate\(-580px,14px\) scale\(0\.6\)$/); assert.equal(craft.frames[1].transform, 'none');
  const outline = moves.find(move => move.node === cover && move.frames[0].clipPath);
  assert.equal(outline.frames[0].clipPath, 'inset(80px 1080px 20px 20px round 24px)'); assert.match(outline.frames.at(-1).clipPath, /^inset\(0px 0px 0px 0px/);
  assert.ok(moves.some(move => move.node.className === 'domain-arrival__name'), 'its name goes with it');
});

test('the start closes into its card the same way back, above home, and is gone afterwards', async () => {
  const {cover, card, moves} = stage();
  let shown = 0;
  cover.showPopover = () => { shown++; assert.equal(cover.dataset.landing, ''); };
  assert.equal(await landScene(cover, card), false, 'only once it is leaving');
  cover.dataset.phase = 'leaving';
  assert.equal(await landScene(cover, card), true);
  assert.equal(shown, 1); assert.equal(cover.hidden, true); assert.equal(cover.dataset.landing, undefined); assert.equal(cover.getAttribute('popover'), null);
  const craft = moves.find(move => move.node.className === 'scene__craft');
  assert.equal(craft.frames[0].transform, 'none'); assert.match(craft.frames[1].transform, /^translate/);
});

test('on a still screen nothing moves and the caller is told so', async () => {
  const {cover, card, moves} = stage({reduce: true});
  cover.dataset.phase = 'leaving'; cover.showPopover = () => assert.fail('no landing');
  assert.equal(await moveScene({cover, panel: card}), false); assert.equal(await landScene(cover, card), false); assert.equal(await leaveScene(cover), false);
  assert.equal(moves.length, 0);
});

test('every scene of a visit runs on one clock, and shows its pictures together', async () => {
  const kept = new Map([['aerodt.scene.clock.v1', String(Date.now() - 5000)]]);
  const window = {sessionStorage: {getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value)}};
  const scene = Object.assign(sceneNode(fakeDocument, 'seoul'), {ownerDocument: {defaultView: window}});
  clockScene(scene);
  const clock = Number.parseFloat(scene.style['--clock']);
  assert.ok(clock <= -5000 && clock > -5600, String(clock));
  let settle; const late = new Promise(resolve => { settle = resolve; });
  const [plate, craft] = scene.querySelectorAll('img');
  plate.decode = () => Promise.resolve(); craft.decode = () => late;
  const ready = wakeScene(scene);
  await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(scene.dataset.ready, undefined, 'not the ground alone');
  settle(); await ready; assert.equal(scene.dataset.ready, 'now');
});

test('the start waits for the glide from the sign-in, and for nothing else that moves', async () => {
  let settle, over = false;
  const glide = {effect: {pseudoElement: '::view-transition-group(entry-craft)'}, finished: new Promise(resolve => { settle = resolve; })};
  const endless = {effect: {pseudoElement: null}, finished: new Promise(() => {})};
  const waiting = glideOver({getAnimations: () => [endless, glide]}).then(() => { over = true; });
  await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(over, false);
  settle(); await waiting; assert.equal(over, true);
  await glideOver({getAnimations: () => [endless]}); await glideOver({}); await glideOver(null);
});

test('the sign-in and the start name the same two parts, so that the browser carries one into the other', () => {
  const named = text => [...text.matchAll(/view-transition-name:\s*(entry-[a-z]+)/g)].map(found => found[1]).filter(name => !['entry-form', 'entry-masthead'].includes(name)).sort();
  assert.deepEqual(named(read('loading.css')), ['entry-craft', 'entry-scene']);
  assert.deepEqual(named(read('hosting/account.css')), ['entry-craft', 'entry-scene']);
  assert.match(read('hosting/account.css'), /:root\[data-carried\] \.entry>\.masthead \{ animation:none; \}/, 'the mark and its button stay where they are');
  assert.match(read('shell/scenes/first_scene.js'), /pagereveal[^\n]*dataset\.carried/);
  for (const text of [read('loading.css'), read('hosting/account.css')]) assert.match(text, /@view-transition\s*\{\s*navigation:\s*auto;?\s*\}/);
});

// The first script of a page, asked by a browser whose system says `still` and whose person chose `choice`.
function firstScript({still, choice = null}) {
  const [moving, calm] = ['(prefers-reduced-motion:no-preference)', '(max-width:640px) and (prefers-reduced-motion: reduce)'].map(mediaText => ({mediaText}));
  const window = {}, styles = {}, scene = {querySelectorAll: () => [], style: {setProperty: (name, value) => { styles[name] = value; }}, dataset: {}};
  const wake = new Function('globalThis', 'document', 'matchMedia', 'localStorage', 'sessionStorage', 'getComputedStyle', `${read('shell/scenes/first_scene.js').match(/function wakeFirstScene\(scene\)\{[\s\S]*?\n\}/)[0]}\nreturn wakeFirstScene;`);
  wake(window, {styleSheets: [{get cssRules() { throw new Error('another origin'); }}, {cssRules: [{media: moving, cssRules: [{media: calm}]}, {}]}]}, () => ({matches: still}), {getItem: () => choice}, {getItem: () => null, setItem() {}}, () => ({viewTransitionName: 'entry-scene'}))(scene);
  return {moving, calm, window, styles};
}

test('the first page moves as the person chose from its first paint, whatever the system says', () => {
  const {moving, calm, styles} = firstScript({still: true});
  assert.equal(moving.mediaText, '(min-width:0px)', 'a remote desktop switches the animations of its system off');
  assert.equal(calm.mediaText, '(max-width:640px) and (not (min-width:0px))');
  assert.equal(styles['--clock'], '0ms');
  assert.equal(firstScript({still: true, choice: 'system'}).moving.mediaText, '(prefers-reduced-motion:no-preference)');
  assert.equal(firstScript({still: false}).moving.mediaText, '(prefers-reduced-motion:no-preference)', 'the browser says so itself');
  assert.equal(firstScript({still: false, choice: 'reduced'}).moving.mediaText, '(not (min-width:0px))');
});

test('the motion setting takes over the words the first script found', () => {
  const {moving, calm, window} = firstScript({still: true}), document = {styleSheets: [{cssRules: [{media: moving}, {media: calm}]}], documentElement: {dataset: {}}};
  const motion = installMotion({window: Object.assign(window, {matchMedia: () => ({matches: true})}), document, storage: {getItem: () => null, setItem() {}, removeItem() {}}});
  motion.set('reduced', {remember: false});
  assert.equal(moving.mediaText, '(not (min-width:0px))');
  motion.set('system', {remember: false});
  assert.deepEqual([moving.mediaText, calm.mediaText], ['(prefers-reduced-motion:no-preference)', '(max-width:640px) and (prefers-reduced-motion: reduce)']);
});
