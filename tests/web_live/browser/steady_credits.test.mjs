// The attribution plate must not rewrite itself every frame: not while tiles of different sources come and go,
// and not while two viewers hand the same credits to their two displays.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CREDIT_HOLD_MS, steadyCredits} from '../../../visualization/web/steady_credits.js';

// A Cesium Credit: its own element, an id taken from its text and a static clone.
class FakeCredit {
  constructor(html) {this.html = html; this.id = html; this.element = {owner: null};}
  static clone(credit) {return new FakeCredit(credit.html);}
}
// Cesium's display: each frame starts empty, lists credits by how many times they were asked for, and puts a
// credit's one element into its own container (taking it from any other display that held it).
function fakeDisplay(name = 'display') {
  return {
    name, counts: new Map(), shown: [],
    beginFrame() {this.counts = new Map();},
    addCreditToNextFrame(credit) {this.counts.set(credit, (this.counts.get(credit) ?? 0) + 1);},
    endFrame() {
      this.shown = [...this.counts].sort((a, b) => b[1] - a[1]).map(([credit]) => credit);
      for (const credit of this.shown) if (credit.element) credit.element.owner = this.name;
    },
  };
}
let ion, osm, vworld;
test.beforeEach(() => {ion = new FakeCredit('ion'); osm = new FakeCredit('osm'); vworld = new FakeCredit('vworld');});
function render(display, asked) {
  display.beginFrame();
  for (const credit of asked) display.addCreditToNextFrame(credit);
  display.endFrame();
  return display.shown.map(credit => credit.id);
}

test('without the wrapper the credits blink and reorder with the tiles that ask for them', () => {
  const display = fakeDisplay();
  const shown = [[vworld], [vworld, ion], [osm, vworld, vworld], [ion, ion, vworld]].map(asked => render(display, asked).join(','));
  assert.deepEqual(shown, ['vworld', 'vworld,ion', 'vworld,osm', 'ion,vworld']);
});

test('a credit stays through the frames in which no tile asks for it, in the same order, however often it is asked', () => {
  const display = fakeDisplay();
  let time = 0;
  steadyCredits(display, {now: () => time});
  const frames = [[vworld], [vworld, ion, osm], [vworld], [osm, ion, ion, ion, vworld, vworld], [vworld], [vworld, ion]];
  const shown = frames.map(asked => {time += 16; return render(display, asked).join(',');});
  assert.equal(shown[0], 'vworld');
  assert.deepEqual(shown.slice(1), Array(5).fill('vworld,ion,osm'), 'first seen order, whatever the counts');
});

test('a credit that no frame asks for goes after the hold, and one that returns starts its hold again', () => {
  const display = fakeDisplay();
  let time = 0;
  steadyCredits(display, {holdMs: 1000, now: () => time});
  render(display, [vworld, ion]);
  time = 900;
  assert.deepEqual(render(display, [vworld]), ['vworld', 'ion'], 'inside the hold');
  time = 1000;
  render(display, [vworld, ion]);
  time = 1900;
  assert.deepEqual(render(display, [vworld]), ['vworld', 'ion'], 'seen again at 1000, so held until 2000');
  time = 2001;
  assert.deepEqual(render(display, [vworld]), ['vworld'], 'gone once a whole hold has passed without it');
  time = 2002;
  assert.deepEqual(render(display, [vworld]), ['vworld'], 'and it stays gone');
});

test('two displays sharing credits each keep their own copy, so neither takes the other\'s element', () => {
  const ground = fakeDisplay('ground'), onboard = fakeDisplay('onboard');
  steadyCredits(ground);
  steadyCredits(onboard);
  const owners = [];
  for (let frame = 0; frame < 6; frame++) {
    render(ground, [vworld, ion]);
    render(onboard, [ion, osm]);
    owners.push(ground.shown.map(credit => credit.element.owner).join(','), onboard.shown.map(credit => credit.element.owner).join(','));
  }
  assert.ok(owners.every((owner, index) => owner.split(',').every(name => name === (index % 2 ? 'onboard' : 'ground'))),
    'every element on a display is that display\'s own: ' + owners.join(' | '));
  assert.ok(![vworld, ion, osm].some(credit => credit.element.owner), 'the shared originals are never placed');
  const first = ground.shown[0];
  render(ground, [vworld, ion]);
  assert.equal(ground.shown[0], first, 'a display keeps handing the same copy, so its element does not move');
  assert.notEqual(ground.shown[1], onboard.shown[0], 'but the two displays do not share one');
});

test('the default hold is a few seconds and the display is put back on release', () => {
  assert.ok(CREDIT_HOLD_MS >= 1500 && CREDIT_HOLD_MS <= 6000);
  const display = fakeDisplay();
  const {addCreditToNextFrame, beginFrame} = display;
  const release = steadyCredits(display);
  assert.equal(steadyCredits(display), release, 'a display is wrapped once');
  assert.notEqual(display.addCreditToNextFrame, addCreditToNextFrame);
  release();
  assert.equal(display.addCreditToNextFrame, addCreditToNextFrame);
  assert.equal(display.beginFrame, beginFrame);
  assert.equal(display.steadyCreditsRelease, undefined);
});

test('a missing or foreign display is left alone, and a credit without clone is passed on as it is', () => {
  for (const display of [undefined, null, {}, {beginFrame() {}}]) assert.equal(typeof steadyCredits(display), 'function');
  const display = fakeDisplay();
  steadyCredits(display);
  const plain = {id: 'plain'};
  render(display, [plain]);
  assert.equal(display.shown[0], plain);
});

test('every drone viewer, ground and onboard, steadies its credits', () => {
  const source = readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js', import.meta.url), 'utf8');
  assert.match(source, /import \{steadyCredits\} from '\/visualization\/steady_credits\.js'/);
  const create = source.slice(source.indexOf('createViewer(host, credits, capture)'));
  assert.match(create.slice(0, create.indexOf('return viewer;')), /steadyCredits\(scene\.frameState\.creditDisplay\)/,
    'createViewer builds both viewers');
});

test('the main map steadies its credits before anything is asked of its scene', () => {
  const source = readFileSync(new URL('../../../visualization/web/globe.js', import.meta.url), 'utf8');
  assert.match(source, /import \{steadyCredits\} from '\.\/steady_credits\.js'/);
  const made = source.slice(source.indexOf('this.viewer = new C.Viewer('));
  assert.match(made.slice(0, made.indexOf('prepareTranslucency(C,v.scene)')), /steadyCredits\(v\.scene\.frameState\.creditDisplay\)/);
});

test('a held list hands the display the same credits in every frame, so it has nothing to write', () => {
  // Cesium compares what it shows with what the frame asked for, credit by credit, and writes the difference.
  const display = fakeDisplay();
  let time = 0, written = 0, before = [];
  const end = display.endFrame;
  display.endFrame = function() {
    end.call(this);
    if (this.shown.length !== before.length || this.shown.some((credit, index) => credit !== before[index])) written++;
    before = this.shown;
  };
  const turn = [[vworld], [vworld, ion, osm], [ion, ion, vworld], [osm, osm, osm, vworld], [vworld, vworld, ion], [vworld]];
  const run = () => {written = 0; for (let k = 0; k < 60; k++) {time += 33; render(display, turn[k % turn.length]);} return written;};
  const loose = run(), release = steadyCredits(display, {now: () => time});
  run();
  assert.equal(run(), 0, 'a second round of the same turn');
  assert.ok(loose > 40, `written ${loose} times in 60 frames without it`);
  release();
});
