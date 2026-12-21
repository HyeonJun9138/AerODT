// 운용 시나리오 viewer, the stage (odt_scenario_stage.js): the primitives made once, the frame loop on the scene's
// preUpdate and postRender, the story controls, what each state of a link, a beam, a call and a bead looks like on the
// canvas, the models, the camera handed to the person and back, and the clean-up (build specification, sections 8, 9
// and 14). The engine is the stand-in of odt_fakes.mjs, turned pass by pass with a hand clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeCesium, fakeWidget, handClock} from './odt_fakes.mjs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';

const folder = new URL('../../../solutions/satellite/verification/ui/odt/scenario/', import.meta.url);
const source = readFileSync(new URL('odt_scenario_stage.js', folder), 'utf8');
const {PASS, ORBITS, PLACES, TONES, SCENARIOS, scenarioById} = await import(new URL('./odt_scenario_data.js', folder).href);
const {buildRest, buildStart, lastStory, orbitSeconds, TIMING} = await import(new URL('./odt_scenario_model.js', folder).href);
const {orbitOf, earthFixedState} = await import(new URL('./odt_orbit.js', folder).href);
const {OdtScenarioStage, MODEL_URI, PLANE_LABEL_LAG_DEG} = await import(new URL('odt_scenario_stage.js', folder).href);
const {rangeFor} = await import(new URL('./odt_scenario_camera.js', folder).href);

const scenario = id => scenarioById(id);
const LINK_ORDER = ['AB', 'CD', 'AC', 'BD', 'XB'];
const LIFT_M = 4000;                       // what the canvas draws at a place stands this far over the ground
const EARTH_RADIUS_M = 6378137;

// ---- the overlay and the director, recorded
function recordingOverlay(options) {
  return {options, mounted: 0, shows: [], places: [], destroyed: 0,
    mount() {this.mounted += 1; return this;},
    show(display, {selected = null} = {}) {this.shows.push({build: display.build, signature: display.signature, selected});},
    // The stage hands the same objects every frame: a copy of what this frame said.
    place(frame) {this.places.push(JSON.parse(JSON.stringify(frame)));},
    destroy() {this.destroyed += 1;}};
}
function recordingDirector() {
  return {following: false, takes: 0, releases: 0, boxes: [], updates: 0, destroyed: false, easing: false,
    take() {this.following = true; this.takes += 1;},
    release() {this.following = false; this.releases += 1;},
    setBox(box) {this.boxes.push(box);},
    update() {this.updates += 1; return this.easing;},
    destroy() {this.destroyed = true; this.following = false;}};
}

// A stage on a stand-in widget. `overlay` and `camera` are 'fake' (recorded) or 'real' (the house modules).
function rig({overlay = 'fake', camera = 'real', loadModel = null, handheld = false, destroyed = false, document = fakeDocument} = {}) {
  const C = fakeCesium(), widget = fakeWidget(C, {destroyed}), clock = handClock();
  const told = {build: [], story: [], state: [], select: [], view: []};
  const made = {overlays: [], directors: []};
  const r = {C, widget, clock, told, made, reduced: false, host: new FakeElement('div')};
  const options = {document, host: r.host, loadModel, handheld, reduced: () => r.reduced, now: clock.now,
    onBuild: event => told.build.push(event), onStory: story => told.story.push(story), onState: event => told.state.push(event),
    onSelect: id => told.select.push(id), onView: following => told.view.push(following)};
  if (overlay === 'fake') options.makeOverlay = given => {const item = recordingOverlay(given); made.overlays.push(item); return item;};
  if (camera === 'fake') options.makeCamera = () => {const item = recordingDirector(); made.directors.push(item); return item;};
  r.stage = new OdtScenarioStage(C, widget, options);
  return r;
}
// Passes of the render loop that move the hand clock by `seconds` in all, at most `stepMs` each.
function run(r, seconds, stepMs = 100) {
  let left = Math.round(seconds * 1000);
  while (left > 0) {
    const step = Math.min(stepMs, left);
    r.clock.advance(step);
    r.widget.pass();
    left -= step;
  }
}
// The story stood at one moment, drawn by one pass (the drawing tests look at exact times).
function at(r, story) {
  r.stage.storyValue = story;
  r.stage.touch();
  r.widget.pass();
}
const collections = r => {
  const [still, moving, dots] = r.widget.scene.primitives.added;
  return {still, moving, dots};
};
// Every write the stage made to the engine: drawn properties, the clock and the camera.
function writes(r) {
  let sum = r.widget.clock.writes + r.widget.scene.camera.calls.length;
  for (const collection of Object.values(collections(r))) {
    for (const record of collection.records) for (const count of Object.values(record.writes)) sum += count;
  }
  return sum;
}
const position = (id, item, story) => {
  const {position: p} = earthFixedState(orbitOf(ORBITS[id]), PASS.epoch_unix_s, orbitSeconds(item, story));
  return {x: p[0], y: p[1], z: p[2]};
};
const mixed = (a, b, k) => ({x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k});
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const near = (a, b, metres, message) => assert.ok(gap(a, b) < metres, `${message}: ${gap(a, b).toFixed(3)} m off`);
const lifted = (C, id) => C.Cartesian3.fromDegrees(PLACES[id].longitude, PLACES[id].latitude, LIFT_M);
const shownLines = set => Object.entries(set).filter(([, slot]) => slot.line.show).map(([name]) => name).sort();
const flush = () => new Promise(resolve => setImmediate(resolve));

// ---------------------------------------------------------------------------------------- open, once

test('open adds two scene listeners and the primitives of section 9.2, and a whole scenario played adds nothing', () => {
  const r = rig();
  assert.equal(r.widget.scene.primitives.added.length, 0, 'construction touches nothing');
  assert.equal(r.stage.open(), r.stage, 'open answers the stage');
  assert.equal(r.widget.scene.preUpdate.count, 1);
  assert.equal(r.widget.scene.postRender.count, 1);
  const {still, moving, dots} = collections(r);
  assert.deepEqual(r.widget.scene.primitives.added.map(item => item.constructor.name), ['PolylineCollection', 'PolylineCollection', 'PointPrimitiveCollection']);
  assert.equal(still.length, 5, 'two orbit rings and the rings of G, G2, T');
  assert.equal(moving.length, 26, '20 link lines, 3 beam lines, 3 A2A arcs');
  assert.deepEqual(moving.records.slice(0, 20).map(record => record.material.type),
    LINK_ORDER.flatMap(() => ['Color', 'PolylineDash', 'PolylineDash', 'PolylineGlow']), 'four lines a link: solid, dash, second half, glow');
  assert.deepEqual(moving.records.slice(20).map(record => record.material.type),
    ['PolylineGlow', 'Color', 'PolylineDash', 'PolylineDash', 'PolylineDash', 'PolylineDash']);
  assert.deepEqual(still.records.map(record => record.material.type), ['Color', 'PolylineDash', 'Color', 'Color', 'Color'], 'plane 2 is dashed');
  assert.equal(still.records[0].positions.length, 181);
  assert.equal(dots.length, 17, '5 bodies, 3 beads, 6 flow beads, 3 A2A beads');
  assert.deepEqual(dots.records.filter(record => record.id !== undefined).map(record => record.id), ['A', 'B', 'C', 'D', 'X'],
    'only the five bodies carry an id, so only a body is picked');
  for (const record of [...still.records, ...moving.records, ...dots.records]) assert.equal(record.show, false, 'everything starts hidden');
  r.stage.open();
  assert.equal(r.widget.scene.preUpdate.count, 1, 'a second open makes nothing again');

  const counts = () => [r.widget.scene.primitives.added.length, still.adds, moving.adds, dots.adds];
  const before = counts();
  for (const item of SCENARIOS) {
    r.stage.load(item, {playing: true});
    run(r, lastStory(item) + 1);
    assert.equal(r.stage.playing, false, `${item.id} plays to its end`);
  }
  assert.deepEqual(counts(), before, 'nothing created or removed while eleven scenarios played');
  assert.equal(r.widget.scene.primitives.removed.length, 0);
});

test('a page opened paused draws while the director eases in, then asks for no frame and writes nothing', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'));
  run(r, 3);                                               // the director's entrance from the whole Earth is 2.4 s
  const camera = r.widget.scene.camera, last = camera.calls.filter(call => call.name === 'lookAt').at(-1);
  assert.ok(camera.looks >= 10, `the camera eased in over several frames, not cut (${camera.looks} poses)`);
  assert.ok(r.widget.scene.frames >= camera.looks, `a frame drawn for each pose (${r.widget.scene.frames})`);
  assert.ok(Math.abs(last.range - rangeFor('wide', {width: 1400, height: 800})) < 1,
    `the ease ends on the wide shot (${(last.range / 1000).toFixed(0)} km)`);
  const height = Math.hypot(camera.positionWC.x, camera.positionWC.y, camera.positionWC.z) - EARTH_RADIUS_M;
  assert.ok(height < 6000e3, `down from the whole Earth at 24,000 km (${(height / 1000).toFixed(0)} km)`);
  const requests = r.widget.scene.requests, frames = r.widget.scene.frames, written = writes(r), looks = r.widget.scene.camera.looks;
  run(r, 2);
  assert.equal(r.widget.scene.requests, requests, 'no frame asked for');
  assert.equal(r.widget.scene.frames, frames, 'no frame drawn');
  assert.equal(writes(r), written, 'no property written');
  assert.equal(r.widget.scene.camera.looks, looks, 'the camera left as it stands');
  assert.equal(r.stage.story, 0);
});

test('load and then one pass asks for one frame, shows the overlay once and tells the build once', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'));
  assert.deepEqual(r.told.build.map(event => [event.scenario.id, event.build]), [['n1', 0]], 'the build is told by the load itself');
  const requests = r.widget.scene.requests;
  r.widget.scene.preUpdate.raiseEvent(r.widget.scene, null);
  assert.equal(r.widget.scene.requests - requests, 1, 'one frame asked for in the pass');
  assert.equal(r.made.overlays[0].shows.length, 1);
  assert.equal(r.told.build.length, 1);
  assert.equal(r.made.overlays[0].mounted, 1, 'the overlay is mounted once, in open');
  assert.equal(r.made.overlays[0].shows[0].build, 0);
});

test('a load at a build stands at its start, or at its last frame with rest, and clears the selection', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'), {build: 3});
  assert.equal(r.stage.story, buildStart(3));
  r.stage.select('B');
  r.stage.load(scenario('a2'), {build: 6, rest: true});
  assert.equal(r.stage.story, buildRest(6));
  assert.equal(r.stage.build, 6);
  assert.equal(r.stage.selected, null);
  r.stage.load(scenario('n3'), {build: 40});
  assert.equal(r.stage.build, 5, 'a build past the end is read as the last');
  assert.equal(r.stage.load(null), false);
});

// ------------------------------------------------------------------------------------ the story clock

test('play moves the story by the hand clock, a long gap counts as 0.1 s, and the end pauses with ended', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('a4');
  r.stage.load(item);
  r.widget.pass();
  r.stage.play();
  assert.deepEqual(r.told.state, [{playing: true, ended: false}]);
  r.clock.advance(50);
  r.widget.pass();
  assert.ok(Math.abs(r.stage.story - 0.05) < 1e-9, `story ${r.stage.story}`);
  r.clock.advance(5000);
  r.widget.pass();
  assert.ok(Math.abs(r.stage.story - 0.15) < 1e-9, 'a tab put away and back moves the story by 0.1 s only');
  run(r, 60);
  assert.equal(r.stage.story, lastStory(item));
  assert.equal(r.stage.playing, false);
  assert.deepEqual(r.told.state.at(-1), {playing: false, ended: true});
  assert.equal(r.told.state.length, 2);
  run(r, 1);
  assert.equal(r.stage.story, lastStory(item), 'the story stays at its end');
  r.stage.play();
  assert.equal(r.stage.story, 0, 'play at the end starts again');
  assert.deepEqual(r.told.state.at(-1), {playing: true, ended: false});
  assert.equal(r.told.build.at(-1).build, 0, 'and the build 0 is told');
});

test('the build is told as play crosses into the next one, and the story at most ten times a second', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'), {playing: true});
  r.told.story.length = 0;
  run(r, 9, 1000 / 30);
  assert.deepEqual(r.told.build.map(event => event.build), [0, 1]);
  // At 30 passes a second a 0.1 s gate lets every third or fourth one through: never more than ten a second.
  assert.ok(r.told.story.length <= 91 && r.told.story.length >= 60, `${r.told.story.length} reports in 9 s`);
  const gaps = r.told.story.slice(1).map((story, index) => story - r.told.story[index]);
  assert.ok(gaps.every(step => step >= TIMING.story_report_s - 1e-9), 'at least 0.1 s of story between two reports');
  r.stage.pause();
  assert.equal(r.told.story.at(-1), r.stage.story, 'a pause tells where the story stopped');
});

test('seekBuild while paused plays that build once and stops on its last frame', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'));
  r.widget.pass();
  assert.equal(r.stage.seekBuild(2), true);
  assert.equal(r.stage.story, buildStart(2));
  assert.equal(r.stage.playing, true);
  assert.deepEqual(r.told.state, [{playing: true, ended: false}]);
  assert.equal(r.told.build.at(-1).build, 2, 'the build is told at once');
  run(r, 9);
  assert.equal(r.stage.story, buildRest(2));
  assert.equal(r.stage.playing, false);
  assert.deepEqual(r.told.state.at(-1), {playing: false, ended: false});
  assert.equal(r.stage.build, 2);
  assert.equal(r.stage.seekBuild(7), false, 'n1 has builds 0 to 6');
  assert.equal(r.stage.seekBuild(1.5), false);
  assert.equal(r.stage.seekBuild(-1), false);
});

test('a mark or the next step pressed while playing keeps playing on into the builds after', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'), {playing: true});
  r.widget.pass();
  run(r, 1);
  assert.equal(r.stage.step(1), true);
  assert.equal(r.stage.story, buildStart(1));
  assert.equal(r.stage.mode, 'play', 'still playing, not this build once');
  run(r, buildRest(1) - buildStart(1) + 1);
  assert.equal(r.stage.mode, 'play', 'on past the end of the build');
  assert.equal(r.stage.build, 2);
  assert.equal(r.stage.seekBuild(3), true);
  assert.equal(r.stage.story, buildStart(3));
  assert.equal(r.stage.mode, 'play');
  run(r, buildRest(3) - buildStart(3) + 1);
  assert.equal(r.stage.mode, 'play');
  assert.equal(r.stage.build, 4);
  assert.deepEqual(r.told.state, [{playing: true, ended: false}], 'no change of state told');
});

test('seekBuild with motion reduced shows the last frame of the build at once and stays paused', () => {
  const r = rig();
  r.reduced = true;
  r.stage.open();
  r.stage.load(scenario('n1'));
  r.stage.seekBuild(4);
  assert.equal(r.stage.story, buildRest(4));
  assert.equal(r.stage.playing, false);
  assert.equal(r.told.state.length, 0);
});

test('step back while paused lands on the last frame of the build before, and step forward at 확인 answers false', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('n1');
  r.stage.load(item, {build: 3});
  assert.equal(r.stage.step(-1), true);
  assert.equal(r.stage.story, buildRest(2));
  assert.equal(r.stage.playing, false);
  r.stage.load(item, {build: 6, rest: true});
  assert.equal(r.stage.step(1), false, 'no build after 확인');
  assert.equal(r.stage.story, buildRest(6));
  assert.equal(r.stage.step(-1), true);
  assert.equal(r.stage.story, buildRest(5));
  r.stage.load(item);
  assert.equal(r.stage.step(-1), false, 'no build before 상황');
  assert.equal(r.stage.step(1), true);
  assert.equal(r.stage.story, buildStart(1));
  assert.equal(r.stage.playing, true, 'paused, the next build plays once');
});

test('step back while playing goes to the start of this build, or of the one before in its first second', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'), {build: 2, playing: true});
  r.widget.pass();
  run(r, 0.5);
  assert.equal(r.stage.step(-1), true);
  assert.equal(r.stage.story, buildStart(1));
  run(r, 2);
  assert.equal(r.stage.step(-1), true);
  assert.equal(r.stage.story, buildStart(1), 'two seconds in: the start of the same build');
  assert.equal(r.stage.playing, true);
  r.stage.load(scenario('n1'), {playing: true});
  r.widget.pass();
  run(r, 0.5);
  assert.equal(r.stage.step(-1), false, 'in the first second of 상황 there is nothing before');
});

// ------------------------------------------------------------------------------------ the picture

test('a cut link shows its two dashed halves with the gap open in the middle and hides its other lines', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('a1');
  r.stage.load(item, {build: 1, rest: true});
  r.widget.pass();
  const ab = r.stage.links.AB;
  assert.deepEqual(shownLines(ab), ['dash', 'dash2']);
  for (const half of [ab.dash, ab.dash2]) {
    assert.equal(half.line.material.uniforms.color.hex, TONES.canvas.alert);
    assert.equal(half.line.material.uniforms.dashLength, 8);
    assert.equal(half.line.width, 2);
  }
  const story = buildRest(1), a = position('A', item, story), b = position('B', item, story);
  near(ab.dash.line.positions[0], a, 1, 'the first half starts at A');
  near(ab.dash.line.positions[1], mixed(a, b, 0.5 - TIMING.cut_gap / 2), 1, 'and stops short of the middle');
  near(ab.dash2.line.positions[0], mixed(a, b, 0.5 + TIMING.cut_gap / 2), 1, 'the second half starts past the gap');
  near(ab.dash2.line.positions[1], b, 1, 'and ends at B');
  // As the cut happens the gap opens from nothing. The engine draws only what is handed to the setter: each half is
  // handed its new ends once in the frame.
  const handed = [ab.dash.line.writes.positions, ab.dash2.line.writes.positions];
  at(r, buildStart(1) + TIMING.event_s + 0.2);
  assert.deepEqual([ab.dash.line.writes.positions, ab.dash2.line.writes.positions], handed.map(count => count + 1));
  near(ab.dash.line.positions[1], mixed(position('A', item, r.stage.story), position('B', item, r.stage.story), 0.5 - 0.09 / 2), 1, 'half open at 0.2 s');
});

test('a route link shows the glow and three flow beads, and a normal link a thin solid line', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('n1');
  r.stage.load(item, {build: 3, rest: true});
  r.widget.pass();
  for (const id of ['AB', 'AC']) {
    const set = r.stage.links[id];
    assert.deepEqual(shownLines(set), ['glow'], `${id} carries`);
    assert.equal(set.glow.line.width, 9);
    assert.equal(set.glow.line.material.uniforms.color.hex, TONES.canvas.data);
    assert.equal(set.glow.line.material.uniforms.glowPower, 0.25);
    assert.equal(set.glow.line.material.uniforms.taperPower, 1, 'no taper');
  }
  for (const id of ['CD', 'BD']) {
    const set = r.stage.links[id];
    assert.deepEqual(shownLines(set), ['solid'], `${id} is quiet`);
    assert.equal(set.solid.line.width, 1.5);
    assert.equal(set.solid.line.material.uniforms.color.alpha, 0.55);
  }
  const flows = r.stage.flows.filter(dot => dot.point.show);
  assert.equal(flows.length, 6, 'three beads on each carrying link');
  const story = buildRest(3), a = position('A', item, story), b = position('B', item, story), c = position('C', item, story);
  for (const dot of flows) {
    assert.equal(dot.point.pixelSize, 4);
    assert.equal(dot.point.color.hex, '#ffffff');
    assert.equal(dot.point.color.alpha, 0.9);
    const onAB = gap(dot.point.position, a) + gap(dot.point.position, b) - gap(a, b), onAC = gap(dot.point.position, a) + gap(dot.point.position, c) - gap(a, c);
    assert.ok(Math.min(onAB, onAC) < 1, 'a flow bead runs on its link');
  }
});

test('the rogue link is hidden outside 비정상 7, and in it a plain grey line with grey beads', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'), {build: 3, rest: true});
  r.widget.pass();
  assert.deepEqual(shownLines(r.stage.links.XB), []);
  assert.equal(r.stage.bodyOf.X.point.show, false, 'no unknown node in 정상 1');
  r.stage.load(scenario('a7'), {build: 1, rest: true});
  r.widget.pass();
  const xb = r.stage.links.XB;
  assert.deepEqual(shownLines(xb), ['solid']);
  assert.equal(xb.solid.line.width, 2);
  assert.equal(xb.solid.line.material.uniforms.color.hex, TONES.canvas.forged);
  const flows = r.stage.flows.filter(dot => dot.point.show);
  assert.equal(flows.length, 3);
  for (const dot of flows) assert.equal(dot.point.color.hex, TONES.canvas.forged);
  const x = r.stage.bodyOf.X.point;
  assert.equal(x.show, true);
  assert.equal(x.color.hex, TONES.canvas.forged);
  assert.equal(x.outlineColor.hex, TONES.canvas.forged_rim);
  r.stage.load(scenario('a7'), {build: 3, rest: true});
  r.widget.pass();
  assert.deepEqual(shownLines(xb), ['dash', 'dash2'], 'blocked: the line parts');
});

test('a planned route draws on leg after leg, and an unused link is a fine dash', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('a1');
  r.stage.load(item);
  at(r, buildStart(3) + 0.9);
  const ac = r.stage.links.AC, cd = r.stage.links.CD;
  assert.deepEqual(shownLines(ac), ['dash']);
  assert.equal(ac.dash.line.material.uniforms.dashLength, 14);
  const story = r.stage.story, a = position('A', item, story), c = position('C', item, story);
  near(ac.dash.line.positions[1], mixed(a, c, 0.5), 1, 'A to C half drawn at 0.9 s');
  assert.equal(cd.dash.line.show, false, 'C to D waits for the leg before');
  at(r, buildStart(3) + 1.5);
  assert.equal(cd.dash.line.show, true);
  r.stage.load(scenario('a3'), {build: 5, rest: true});
  r.widget.pass();
  for (const id of ['AB', 'BD']) {
    const dash = r.stage.links[id].dash.line;
    assert.equal(dash.show, true, `${id} not in use`);
    assert.equal(dash.material.uniforms.dashLength, 5);
    assert.equal(dash.material.uniforms.color.hex, TONES.canvas.link);
    assert.equal(dash.material.uniforms.color.alpha, 0.45);
    assert.equal(dash.width, 1.5);
  }
});

test('a beam grows from its sender, the failed contact is a red dash, and the imaging area ring widens while imaged', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('n1');
  r.stage.load(item);
  r.widget.pass();
  const ring = r.stage.groundRings.T.line;
  assert.equal(ring.width, 1.5);
  at(r, buildStart(1) + TIMING.event_s + 0.25);
  const {glow, core, dash} = r.stage.beam;
  assert.equal(glow.line.show, true);
  assert.equal(core.line.show, true);
  assert.equal(dash.line.show, false);
  assert.equal(glow.line.width, 14);
  assert.equal(glow.line.material.uniforms.color.hex, TONES.canvas.raw);
  assert.equal(glow.line.material.uniforms.color.alpha, 0.35);
  assert.equal(core.line.width, 1);
  assert.equal(core.line.material.uniforms.color.hex, TONES.canvas.raw);
  const a = position('A', item, r.stage.story);
  near(glow.line.positions[0], a, 1, 'from the satellite');
  near(glow.line.positions[1], mixed(a, lifted(r.C, 'T'), 0.5), 1, 'half way down at 0.25 s');
  assert.equal(ring.width, 2.5, 'the area is being imaged');
  r.stage.load(item, {build: 5, rest: true});
  r.widget.pass();
  assert.equal(core.line.material.uniforms.color.hex, '#ffffff', 'a data beam has a white core');
  assert.equal(core.line.material.uniforms.color.alpha, 0.8);
  assert.equal(ring.width, 1.5);

  const failed = scenario('a2');
  r.stage.load(failed);
  at(r, buildStart(1) + TIMING.event_s + 0.5);
  assert.equal(dash.line.show, true);
  assert.equal(glow.line.show, false);
  assert.equal(dash.line.material.uniforms.color.hex, TONES.canvas.alert);
  assert.equal(dash.line.material.uniforms.dashLength, 8);
  const d = position('D', failed, r.stage.story);
  near(dash.line.positions[1], mixed(d, lifted(r.C, 'G'), 0.6), 1, 'the first try reaches 60 %');
  at(r, buildRest(1));
  near(dash.line.positions[1], mixed(position('D', failed, r.stage.story), lifted(r.C, 'G'), 0.35), 1, 'then a stub of 35 %');
  r.stage.load(scenario('n3'), {build: 1, rest: true});
  r.widget.pass();
  assert.equal(dash.line.material.uniforms.color.hex, TONES.canvas.ask, 'the request goes up as a purple dash');
  assert.equal(dash.line.material.uniforms.dashLength, 10);
  near(dash.line.positions[0], lifted(r.C, 'G'), 1, 'from the station up');
});

test('an A2A call draws one lifted arc of nine points and one small bead a receiver', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('a3');
  r.stage.load(item);
  at(r, buildStart(3) + TIMING.event_s + 0.5);
  const arcs = r.stage.arcs.filter(arc => arc.line.show);
  assert.equal(arcs.length, 3, 'to A, C and D');
  const story = r.stage.story, b = position('B', item, story);
  ['A', 'C', 'D'].forEach((id, index) => {
    const points = arcs[index].line.positions, end = position(id, item, story);
    assert.equal(points.length, 9);
    near(points[0], b, 1, 'from the sender');
    near(points[8], end, 1, `to ${id}`);
    const chord = gap(b, end), middle = mixed(b, end, 0.5);
    const lift = Math.hypot(points[4].x, points[4].y, points[4].z) - Math.hypot(middle.x, middle.y, middle.z);
    assert.ok(Math.abs(lift - 0.12 * chord) < 1, `the middle lifted 12 % of the chord (${(lift / chord).toFixed(4)})`);
    assert.equal(arcs[index].line.material.uniforms.dashLength, 10);
    assert.equal(arcs[index].line.width, 1.5);
  });
  const beads = r.stage.callDots.filter(dot => dot.point.show);
  assert.equal(beads.length, 3, 'one bead each, leaving a breath apart');
  for (const dot of beads) {
    assert.equal(dot.point.pixelSize, 6);
    assert.equal(dot.point.color.hex, TONES.canvas.ask);
  }
  at(r, buildRest(3));
  assert.equal(r.stage.callDots.filter(dot => dot.point.show).length, 0, 'all arrived');
  assert.equal(r.stage.arcs.filter(arc => arc.line.show).length, 3, 'the arcs stay through the build');
  r.stage.load(item, {build: 4, rest: true});
  r.widget.pass();
  assert.equal(r.stage.arcs.filter(arc => arc.line.show).length, 0);
});

test('a data bead runs in its kind colour with a white rim, stands at the end, then fades out', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('n1');
  r.stage.load(item);
  at(r, buildStart(1) + 2.2);
  const bead = r.stage.beads[0].point;
  assert.equal(bead.show, true);
  assert.equal(bead.pixelSize, 12);
  assert.equal(bead.color.hex, TONES.canvas.raw);
  assert.equal(bead.outlineColor.hex, '#ffffff');
  assert.equal(bead.outlineWidth, 2);
  const story = r.stage.story;
  near(bead.position, mixed(lifted(r.C, 'T'), position('A', item, story), 0.5), 1, 'half way up at 2.2 s');
  at(r, buildStart(1) + 3.0 + TIMING.token_rest_s + TIMING.token_fade_s / 2);
  assert.ok(Math.abs(bead.color.alpha - 0.5) < 1e-6, `fading: alpha ${bead.color.alpha}`);
  assert.ok(Math.abs(bead.outlineColor.alpha - 0.5) < 1e-6);
  at(r, buildStart(1) + 4.5);
  assert.equal(bead.show, false, 'gone after its rest and fade');
  r.stage.load(scenario('a7'), {build: 1});
  at(r, buildStart(1) + 2.2);
  assert.equal(bead.color.hex, TONES.canvas.forged);
  assert.equal(bead.outlineColor.hex, TONES.canvas.forged_rim);
});

test('the satellites are white points with a blue rim at their orbit positions, and the ground rings are the scenario places', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('n1');
  r.stage.load(item, {build: 2, rest: true});
  r.widget.pass();
  for (const id of ['A', 'B', 'C', 'D']) {
    const point = r.stage.bodyOf[id].point;
    assert.equal(point.show, true);
    assert.equal(point.pixelSize, 10);
    assert.equal(point.color.hex, '#ffffff');
    assert.equal(point.outlineColor.hex, TONES.canvas.data);
    near(point.position, position(id, item, buildRest(2)), 0.01, `${id} where the orbit puts it`);
  }
  const rings = r.stage.groundRings;
  assert.deepEqual(['G', 'G2', 'T'].filter(id => rings[id].line.show), ['G', 'T']);
  assert.equal(rings.T.line.material.uniforms.color.hex, TONES.canvas.raw);
  assert.equal(rings.T.line.material.uniforms.color.alpha, 0.7);
  assert.equal(rings.G.line.material.uniforms.color.alpha, 0.8);
  assert.equal(rings.G.line.positions.length, 49);
  const centre = r.C.Cartesian3.fromDegrees(PLACES.T.longitude, PLACES.T.latitude, LIFT_M);
  for (const point of rings.T.line.positions) assert.ok(Math.abs(gap(point, centre) - 30e3) < 100, 'a 30 km ring round the area');
  r.stage.load(scenario('a2'));
  r.widget.pass();
  assert.deepEqual(['G', 'G2', 'T'].filter(id => rings[id].line.show), ['G', 'G2']);
});

test('the orbit rings are laid again only after two seconds of orbit time, and the scene clock follows the story', () => {
  const r = rig();
  r.stage.open();
  const item = scenario('n1');
  assert.equal(r.widget.clock.currentTime.seconds, PASS.epoch_unix_s, 'the clock stands at the pass from the start');
  r.stage.load(item, {playing: true});
  r.widget.pass();
  const ring = r.stage.planeRings[0].line, laid = ring.writes.positions;
  assert.equal(ring.show, true);
  assert.equal(r.widget.clock.currentTime.seconds, PASS.epoch_unix_s + item.start_s);
  run(r, 1.9);
  assert.equal(ring.writes.positions, laid, 'still the same ring');
  run(r, 0.2);
  assert.equal(ring.writes.positions, laid + 1, 'laid again');
  assert.ok(Math.abs(r.widget.clock.currentTime.seconds - (PASS.epoch_unix_s + orbitSeconds(item, r.stage.story))) < 1e-9);
  const plane2 = r.stage.planeRings[1].line;
  assert.equal(plane2.material.uniforms.dashLength, 12);
  assert.equal(plane2.width, 1.2);
  assert.equal(plane2.material.uniforms.color.alpha, 0.45);
});

// ----------------------------------------------------------------------------------------- the models

test('a model that arrives is added and shown as a sign of 56 px, turned along the flight', async () => {
  const asked = [];
  const models = {};
  const loadModel = (id, matrix) => {
    asked.push([id, matrix.constructor.name]);
    const model = models[id] = {id, show: false, minimumPixelSize: 0, maximumScale: 1, modelMatrix: null, destroyed: false, destroy() {this.destroyed = true;}};
    return Promise.resolve(model);
  };
  const r = rig({loadModel});
  r.stage.open();
  assert.deepEqual(asked, [['A', 'Matrix4'], ['B', 'Matrix4'], ['C', 'Matrix4'], ['D', 'Matrix4']], 'A to D, never the unknown node');
  const item = scenario('n1');
  r.stage.load(item);
  await flush();
  for (const id of ['A', 'B', 'C', 'D']) {
    const model = models[id];
    assert.ok(r.widget.scene.primitives.contains(model), `${id} added`);
    assert.equal(model.show, true);
    assert.equal(model.minimumPixelSize, 56);
    assert.equal(model.maximumScale, 40000);
  }
  r.widget.pass();
  const matrix = models.A.modelMatrix, place = position('A', item, 0);
  assert.ok(Math.abs(Math.hypot(matrix[0], matrix[1], matrix[2]) - 1) < 1e-9, 'its x axis is a unit vector');
  const {velocity} = earthFixedState(orbitOf(ORBITS.A), PASS.epoch_unix_s, orbitSeconds(item, 0));
  const speed = Math.hypot(...velocity);
  assert.ok(Math.abs(matrix[0] * velocity[0] / speed + matrix[1] * velocity[1] / speed + matrix[2] * velocity[2] / speed - 1) < 1e-9, 'along the flight');
  near({x: matrix[12], y: matrix[13], z: matrix[14]}, place, 0.01, 'where the satellite is');
  assert.equal(r.stage.bodyOf.A.point.show, true, 'the point stays under the model');
  assert.equal(MODEL_URI, '/visual-assets/procedural/spacecraft/satellites/generic_satellite/model.glb');
});

test('a model that fails leaves the point, one that arrives after destroy is destroyed, and a handheld asks for none', async () => {
  const failing = rig({loadModel: () => Promise.reject(new Error('model timeout'))});
  failing.stage.open();
  failing.stage.load(scenario('n1'));
  await flush();
  failing.widget.pass();
  assert.equal(failing.widget.scene.primitives.added.length, 3, 'no model added');
  assert.equal(failing.stage.bodyOf.A.point.show, true, 'the point is the body');

  let arrive;
  const late = {destroyed: false, destroy() {this.destroyed = true;}};
  const slow = rig({loadModel: id => (id === 'A' ? new Promise(resolve => {arrive = resolve;}) : new Promise(() => {}))});
  slow.stage.open();
  slow.stage.load(scenario('n1'));
  slow.stage.destroy();
  arrive(late);
  await flush();
  assert.equal(late.destroyed, true);
  assert.ok(!slow.widget.scene.primitives.added.includes(late));

  let calls = 0;
  const phone = rig({loadModel: () => {calls += 1; return Promise.resolve({});}, handheld: true});
  phone.stage.open();
  assert.equal(calls, 0);
  assert.equal(phone.stage.planeRings[0].line.positions.length, 121, 'lighter rings on a handheld');
});

// ------------------------------------------------------------------------------------------ the camera

test('a drag or a wheel turn on the globe gives the camera to the person, and follow takes it back', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'), {playing: true});
  assert.equal(r.stage.following, true);
  assert.deepEqual(r.told.view, [true]);
  run(r, 0.5);
  const canvas = r.widget.canvas;
  canvas.dispatch('pointerdown', {type: 'pointerdown', clientX: 100, clientY: 100});
  canvas.dispatch('pointermove', {type: 'pointermove', clientX: 103, clientY: 102});
  canvas.dispatch('pointerup', {type: 'pointerup', clientX: 103, clientY: 102});
  assert.equal(r.stage.following, true, 'a press that only picks keeps the director');
  canvas.dispatch('pointerdown', {type: 'pointerdown', clientX: 100, clientY: 100});
  canvas.dispatch('pointermove', {type: 'pointermove', clientX: 112, clientY: 100});
  assert.equal(r.stage.following, false);
  assert.deepEqual(r.told.view, [true, false]);
  const looks = r.widget.scene.camera.looks;
  run(r, 2);
  assert.equal(r.widget.scene.camera.looks, looks, 'playing on, the director writes nothing');
  canvas.dispatch('wheel');
  assert.deepEqual(r.told.view, [true, false], 'told once');
  r.stage.seekBuild(3);
  r.stage.select('C');
  assert.equal(r.stage.following, false, 'stepping and selecting do not take the camera back');
  r.stage.follow();
  assert.equal(r.stage.following, true);
  assert.deepEqual(r.told.view, [true, false, true]);
  run(r, 0.2);
  assert.ok(r.widget.scene.camera.looks > looks, 'the director writes again');
  r.widget.canvas.dispatch('wheel');
  assert.equal(r.stage.following, false);
  assert.deepEqual(r.told.view, [true, false, true, false]);
  r.stage.load(scenario('n2'));
  assert.equal(r.stage.following, true, 'another scenario takes it back');
});

test('a drag held on while the director takes the camera back gives it to the person again', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'), {playing: true});
  run(r, 0.5);
  const canvas = r.widget.canvas, camera = r.widget.scene.camera;
  const move = (x, more = {}) => canvas.dispatch('pointermove', {type: 'pointermove', clientX: x, clientY: 100, ...more});
  canvas.dispatch('pointerdown', {type: 'pointerdown', clientX: 100, clientY: 100});
  move(130);
  assert.equal(r.stage.following, false, 'the drag takes the camera');
  r.stage.load(scenario('n2'), {playing: true});         // a key (PageDown) with the button still held
  assert.equal(r.stage.following, true, 'another scenario takes it back');
  assert.deepEqual(r.told.view, [true, false, true]);
  const looks = camera.looks;
  move(160);
  assert.equal(r.stage.following, false, 'the same drag going on gives it to the person again');
  assert.deepEqual(r.told.view, [true, false, true, false]);
  for (let x = 170; x <= 460; x += 10) {
    move(x);
    run(r, 1 / 30, 1000 / 30);
  }
  assert.equal(camera.looks, looks, 'the globe follows the hand: the director writes nothing');
  assert.deepEqual(r.told.view, [true, false, true, false], 'told once');
  canvas.dispatch('pointerup', {type: 'pointerup', clientX: 460, clientY: 100});
  r.stage.follow();
  move(700);
  assert.equal(r.stage.following, true, 'a move after the lift is no drag');
  canvas.dispatch('pointerdown', {type: 'pointerdown', clientX: 100, clientY: 100});
  move(300, {buttons: 0});
  move(400, {buttons: 1});
  assert.equal(r.stage.following, true, 'nor a move with no button down, a lift the page did not see');
  assert.deepEqual(r.told.view, [true, false, true, false, true]);
});

test('the director gets the formation centre, the subject of a near shot and the box', () => {
  const r = rig({camera: 'fake'});
  r.stage.open();
  const director = r.made.directors[0], updates = [];
  director.update = argument => {updates.push(JSON.parse(JSON.stringify(argument))); return false;};
  const box = {width: 1400, height: 800, insets: {left: 348, right: 0, top: 52, bottom: 132}, narrow: false};
  r.stage.setBox(box);
  assert.deepEqual(director.boxes.at(-1), box);
  const item = scenario('n1');
  r.stage.load(item, {build: 1, rest: true});
  r.widget.pass();
  const story = buildRest(1), mean = ids => {
    const points = ids.map(id => position(id, item, story));
    return ['x', 'y', 'z'].map(axis => points.reduce((sum, point) => sum + point[axis], 0) / points.length);
  };
  const last = updates.at(-1);
  assert.equal(last.shot, 'near');
  const centre = mean(['A', 'B', 'C', 'D']);
  near({x: last.centre[0], y: last.centre[1], z: last.centre[2]}, {x: centre[0], y: centre[1], z: centre[2]}, 0.01, 'the middle of the four');
  const ground = r.C.Cartesian3.fromDegrees(PLACES.T.longitude, PLACES.T.latitude, 0), a = position('A', item, story);
  near({x: last.subject[0], y: last.subject[1], z: last.subject[2]}, mixed(a, ground, 0.5), 0.01, 'between A and the imaging area');
  r.stage.load(item, {build: 0});
  r.widget.pass();
  assert.equal(updates.at(-1).shot, 'wide');
  assert.equal(updates.at(-1).subject, null);
  assert.equal(director.takes, 2, 'each load takes the camera');
});

// ----------------------------------------------------------------------------------------- the overlay

test('the overlay is placed only from postRender, with null for a node the occluder hides', () => {
  const r = rig({camera: 'fake'});
  r.stage.open();
  const overlay = r.made.overlays[0], item = scenario('n1');
  r.stage.setBox({width: 1400, height: 800, insets: {left: 348, right: 0, top: 52, bottom: 132}});
  r.stage.load(item, {build: 2, rest: true});
  r.widget.scene.preUpdate.raiseEvent(r.widget.scene, null);
  assert.equal(overlay.shows.length, 1, 'the words of the moment are shown in the draw');
  assert.equal(overlay.places.length, 0, 'but nothing is placed before a frame is drawn');
  const b = position('B', item, buildRest(2));
  r.C.occluded = point => gap(point, b) < 1;
  r.widget.scene.postRender.raiseEvent(r.widget.scene, null);
  assert.equal(overlay.places.length, 1);
  const frame = overlay.places[0];
  assert.equal(frame.nodes.B, null, 'behind the Earth');
  assert.equal(frame.nodes.X, null, 'not in this scenario');
  const a = r.C.project(position('A', item, buildRest(2)), {x: 0, y: 0});
  assert.ok(Math.abs(frame.nodes.A.x - a.x) < 1e-6 && Math.abs(frame.nodes.A.y - a.y) < 1e-6, 'A where the engine puts it');
  assert.ok(frame.places.G && frame.places.T, 'the ground marks of 정상 1');
  assert.equal(frame.places.G2, null);
  const lag = earthFixedState(orbitOf({...ORBITS.A, phase_deg: ORBITS.A.phase_deg - PLANE_LABEL_LAG_DEG}), PASS.epoch_unix_s, orbitSeconds(item, buildRest(2)));
  const name = r.C.project({x: lag.position[0], y: lag.position[1], z: lag.position[2]}, {x: 0, y: 0});
  assert.ok(Math.abs(frame.planes.P1.x - name.x) < 1e-6, 'the plane name stands 4.4 deg behind A on its orbit');
  assert.ok(frame.planes.P2);
  assert.deepEqual(frame.free, {left: 348, top: 52, right: 1400, bottom: 668}, 'the free part as edges of the stage');
  assert.equal(frame.wave, null);
  assert.equal(r.C.made.occluders, 1, 'one occluder');
  const occluder = r.stage.occluder, aims = occluder.aims, home = r.widget.scene.camera.positionWC;
  near(occluder.cameraPosition, home, 1e-6, 'aimed from the camera of the frame');
  // The camera moves (the director eases in, or the person turns the globe): the next frame is seen from there.
  const eye = r.C.Cartesian3.fromDegrees(128, 30, 4e6);
  r.widget.scene.camera.positionWC = eye;
  r.C.occluded = (point, from) => gap(point, b) < 1 && gap(from, home) < 1;
  r.widget.scene.postRender.raiseEvent(r.widget.scene, null);
  assert.equal(r.C.made.occluders, 1, 'still one occluder');
  assert.equal(occluder.aims, aims + 1, 'aimed again for the frame');
  near(occluder.cameraPosition, eye, 1e-6, 'from where the camera stands now');
  assert.ok(overlay.places.at(-1).nodes.B, 'B, hidden from the old place, is seen from the new one');
});

test('a point the engine cannot put on the screen is null in the frame, and the others are still placed', () => {
  const r = rig({camera: 'fake'});
  r.stage.open();
  const overlay = r.made.overlays[0], item = scenario('n1'), story = buildRest(2);
  r.stage.load(item, {build: 2, rest: true});
  r.widget.scene.preUpdate.raiseEvent(r.widget.scene, null);
  // The engine answers undefined for a point behind the camera that the Earth does not hide.
  const chart = r.C.project, a = position('A', item, story);
  r.C.project = (world, result) => (gap(world, a) < 1 ? undefined : chart(world, result));
  assert.doesNotThrow(() => r.widget.scene.postRender.raiseEvent(r.widget.scene, null));
  assert.equal(overlay.places.length, 1);
  const frame = overlay.places[0];
  assert.equal(frame.nodes.A, null, 'behind the camera');
  for (const id of ['B', 'C', 'D']) assert.ok(Number.isFinite(frame.nodes[id]?.x) && Number.isFinite(frame.nodes[id]?.y), `${id} placed`);
  assert.ok(frame.places.G && frame.places.T && frame.planes.P1 && frame.planes.P2, 'the ground marks and the plane names placed');
});

test('the frame carries the tags at their points, the arrival rings and the wave of a call', () => {
  const r = rig({camera: 'fake'});
  r.stage.open();
  const overlay = r.made.overlays[0], item = scenario('a3');
  r.stage.load(item);
  at(r, buildStart(3) + TIMING.event_s + 0.4);
  const frame = overlay.places.at(-1);
  assert.ok(frame.wave && frame.wave.id === 'B' && Math.abs(frame.wave.p - 0.5) < 1e-6, 'the sender rings out');
  r.stage.load(scenario('a1'), {build: 1, rest: true});
  r.widget.pass();
  const cut = overlay.places.at(-1);
  assert.equal(cut.tags.length, 1, 'the word in the gap');
  const story = buildRest(1), middle = mixed(position('A', scenario('a1'), story), position('B', scenario('a1'), story), 0.5);
  const spot = r.C.project(middle, {x: 0, y: 0});
  assert.ok(Math.abs(cut.tags[0].x - spot.x) < 1e-6 && Math.abs(cut.tags[0].y - spot.y) < 1e-6);
  r.stage.load(scenario('n1'));
  at(r, buildStart(1) + 3.2);
  assert.ok(Math.abs(overlay.places.at(-1).pulses.A - 0.4) < 1e-6, 'A rings as the bead arrives');
  assert.equal(overlay.places.at(-1).pulses.B, null);
});

test('a selection shows the overlay again with it, and a plate pressed is told to the page', () => {
  const r = rig();
  r.stage.open();
  const overlay = r.made.overlays[0];
  r.stage.load(scenario('n1'), {build: 2, rest: true});
  r.widget.pass();
  const shows = overlay.shows.length;
  r.stage.select('B');
  r.widget.pass();
  assert.equal(overlay.shows.length, shows + 1);
  assert.equal(overlay.shows.at(-1).selected, 'B');
  r.widget.pass();
  assert.equal(overlay.shows.length, shows + 1, 'not again while nothing changed');
  r.stage.select('X');
  r.widget.pass();
  assert.equal(overlay.shows.at(-1).selected, null, 'only a satellite is selected');
  overlay.options.onPress('C');
  assert.deepEqual(r.told.select, ['C']);
});

test('with the real overlay the plates stand on the satellites and a plate pressed reaches the page', () => {
  const r = rig({overlay: 'real'});
  r.stage.open();
  r.stage.setBox({width: 1400, height: 800, insets: {left: 0, right: 0, top: 52, bottom: 132}});
  r.stage.load(scenario('n1'), {build: 1, rest: true});
  r.widget.pass();
  const root = r.host.children[0];
  assert.equal(root.className, 'osc-overlay');
  const nodes = root.querySelectorAll('.osc-node');
  assert.equal(nodes.length, 5);
  const a = nodes.find(node => node.getAttribute('data-node') === 'A');
  assert.equal(a.hidden, false);
  assert.match(a.style.transform, /^translate3d\(-?[0-9.]+px,-?[0-9.]+px,0\)$/);
  assert.equal(nodes.find(node => node.getAttribute('data-node') === 'X').hidden, true);
  a.querySelector('button').click();
  assert.deepEqual(r.told.select, ['A']);
});

// ------------------------------------------------------------------------------------------ destroy

test('destroy removes both listeners, the canvas listeners, the collections, the models and the overlay', async () => {
  const model = {show: false, destroyed: false, destroy() {this.destroyed = true;}};
  const r = rig({loadModel: id => (id === 'A' ? Promise.resolve(model) : Promise.reject(new Error('none')))});
  r.stage.open();
  r.stage.load(scenario('n1'), {playing: true});
  await flush();
  run(r, 0.3);
  assert.equal(r.widget.canvas.count('pointerdown'), 1);
  assert.equal(r.widget.canvas.count('wheel'), 1);
  const {still, moving, dots} = collections(r);
  r.stage.destroy();
  assert.equal(r.widget.scene.preUpdate.count, 0);
  assert.equal(r.widget.scene.postRender.count, 0);
  assert.equal(r.widget.canvas.count('pointerdown'), 0);
  assert.equal(r.widget.canvas.count('wheel'), 0);
  for (const item of [still, moving, dots, model]) assert.ok(r.widget.scene.primitives.removed.includes(item));
  assert.equal(r.made.overlays[0].destroyed, 1);
  const requests = r.widget.scene.requests;
  r.stage.play();
  r.stage.seekBuild(2);
  r.stage.select('A');
  r.widget.scene.preUpdate.raiseEvent(r.widget.scene, null);
  assert.equal(r.widget.scene.requests, requests, 'a closed stage asks for nothing');
  r.stage.destroy();
  assert.equal(r.made.overlays[0].destroyed, 1, 'twice is once');
});

test('nothing is touched on a widget that is already destroyed', () => {
  const r = rig();
  r.stage.open();
  r.stage.load(scenario('n1'));
  r.widget.pass();
  const requests = r.widget.scene.requests;
  r.widget.destroyed = true;
  r.stage.destroy();
  assert.equal(r.widget.scene.primitives.removed.length, 0);
  assert.equal(r.widget.scene.requests, requests);
  assert.equal(r.made.overlays[0].destroyed, 1, 'its own HTML still goes');
});

// ------------------------------------------------------------------------------------------ source

test('the source keeps the house rules: one clock, no storage, no network, no other domain, no middle dot', () => {
  for (const pattern of [/requestAnimationFrame/, /setInterval/, /setTimeout/, /targetFrameRate/, /flyTo/, /fetch\(/, /localStorage/,
    /sessionStorage/, /innerHTML/, /\/uam\//, new RegExp(String.fromCharCode(0xb7)), /\.setFrame\(/, /\.plot\(/, /\.string\(/,
    /window\.open/]) {
    assert.doesNotMatch(source, pattern, String(pattern));
  }
  assert.deepEqual([...source.matchAll(/from '([^']+)'/g)].map(match => match[1]).sort(),
    ['./odt_orbit.js', './odt_scenario_camera.js', './odt_scenario_data.js', './odt_scenario_model.js', './odt_scenario_overlay.js'],
    'the four packages it stands on and nothing else');
  assert.doesNotMatch(source, /import\(/, 'no dynamic import');
  assert.ok(!source.includes('\r'), 'LF line endings');
  assert.notEqual(source.charCodeAt(0), 0xfeff, 'no BOM');
  assert.match(source, /scene\.preUpdate\.addEventListener/);
  assert.match(source, /scene\.postRender\.addEventListener/);
  assert.equal(PLANE_LABEL_LAG_DEG, 4.4);
});
