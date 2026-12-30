// 운용 시나리오 viewer, the page (odt_scenario_studio.js): what it builds, the life of its scene and stage, how the
// person moves through the story (player, list, keys, a press on a satellite) and what the page shows of each build.
// The stage is a recording stand-in with the signatures of the build specification (section 9.1); the scene a
// stand-in of OrbitScene. The page writes no word of its own: every text it shows is one of the data module's.
// The two tests under "the whole viewer" put the real stage, overlay and director under the page instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {fakeCesium, fakeWidget, handClock} from './odt_fakes.mjs';
import {NAMES, SCENARIOS, SOFTWARE, TONES, WORDS, scenarioById, scenarioTexts}
  from '../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_data.js';
import {actingOf, atEnd, buildAt, buildCount, buildRest, buildStart, captionOf, cardOf, lastStory, legendOf}
  from '../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_model.js';
import {OdtScenarioStudio, loadStyle}
  from '../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_studio.js';

const folder = '../../../solutions/satellite/verification/ui/odt/scenario/';
const read = name => readFileSync(new URL(folder + name, import.meta.url), 'utf8');
const source = read('odt_scenario_studio.js'), css = read('odt_scenario_studio.css');
const TEXTS = new Set(scenarioTexts());
const n1 = scenarioById('n1'), n2 = scenarioById('n2'), a3 = scenarioById('a3');

// ---- stand-ins
// A stage that records what it is asked and keeps a story the way the real one does (spec 9.1): load sets the
// story, seekBuild and step move it, onBuild is told when the build changes.
function stageClass(log) {
  return class RecordingStage {
    constructor(C, widget, options) {
      Object.assign(this, {C, widget, options});
      this.calls = []; this.mode = 'pause'; this.at = 0; this.scenario = null; this.held = true; this.destroyed = false;
      log.stages.push(this);
      if (log.breakOpen) this.open = () => {throw new Error('no context');};
    }
    open() {this.calls.push(['open']); return this;}
    load(scenario, {build = 0, rest = false, playing = false} = {}) {
      this.calls.push(['load', scenario.id, {build, rest, playing}]);
      this.scenario = scenario; this.at = rest ? buildRest(build) : buildStart(build);
      this.mode = playing ? 'play' : 'pause'; this.held = true;
      this.options.onBuild({scenario, build});
    }
    get playing() {return this.mode !== 'pause';}
    get story() {return this.at;}
    get build() {return this.scenario ? buildAt(this.scenario, this.at) : 0;}
    get following() {return this.held;}
    move(story) {
      const before = this.build;
      this.at = story;
      if (this.build !== before) this.options.onBuild({scenario: this.scenario, build: this.build});
    }
    toggle() {
      this.calls.push(['toggle']);
      if (this.playing) this.mode = 'pause';
      else {if (atEnd(this.scenario, this.at)) this.move(0); this.mode = 'play';}
      this.options.onState({playing: this.playing, ended:false});
      return this.playing;
    }
    seekBuild(build) {
      this.calls.push(['seekBuild', build]);
      if (!(build >= 0 && build < buildCount(this.scenario))) return false;
      if (this.mode === 'pause') this.mode = 'step';
      this.move(buildStart(build));
      return true;
    }
    step(direction) {
      this.calls.push(['step', direction]);
      const target = this.build + direction;
      if (target < 0 || target >= buildCount(this.scenario)) return false;
      if (direction > 0) {if (this.mode === 'pause') this.mode = 'step'; this.move(buildStart(target));}
      else this.move(this.playing ? buildStart(target) : buildRest(target));
      return true;
    }
    // Play ran into the end (what the frame loop does).
    finish() {this.at = lastStory(this.scenario); this.mode = 'pause'; this.options.onState({playing:false, ended:true});}
    select(id) {this.calls.push(['select', id]);}
    setBox(box) {this.calls.push(['setBox', box]);}
    follow() {this.calls.push(['follow']); this.held = true; this.options.onView(true);}
    destroy() {this.destroyed = true; log.order.push('stage');}
  };
}

// Elements that take the focus as a browser's do: focus() makes one the document's activeElement (with the options it
// was given) unless it or a parent is hidden, contains() and closest() look along the parents. A node taken out of the
// page keeps the focus here (a browser would drop it to the body), so a test sees whether the page itself moved it.
function focusable(doc) {
  doc.activeElement = doc.body;
  doc.createElement = tag => {
    const node = new FakeElement(tag);
    node.focus = options => {
      for (let at = node; at; at = at.parent) if (at.hidden) return;
      doc.activeElement = node; node.focusedWith = options;
    };
    node.contains = other => {for (let at = other; at; at = at.parent) if (at === node) return true; return false;};
    node.closest = selector => {for (let at = node; at; at = at.parent) if (at.matches?.(selector)) return at; return null;};
    return node;
  };
  return doc;
}

// The page with its stand-ins. `gate` holds one of the loading steps ('scene', 'parts' or 'show') until release().
function page({cesium = true, width = 1600, theme = null, frame = false, gate = null, failShow = false, breakOpen = false,
  loadScene = null, loadParts = null, focus = false} = {}) {
  const events = [];
  class CustomEvent {constructor(type, init = {}) {this.type = type; this.detail = init.detail;}}
  const doc = {...fakeDocument, documentElement:{dataset: theme ? {theme} : {}}, defaultView:{CustomEvent},
    dispatchEvent: event => {events.push(event); return true;}};
  if (focus) focusable(doc);
  const host = new FakeElement('div');
  if (frame) host.studioFrame = {views: new FakeElement('div'), tools: new FakeElement('div'), scened:0, scene() {this.scened++;}};
  const log = {stages:[], scenes:[], order:[], loads:0, parts:0, breakOpen};
  let open = null;
  const held = value => gate ? new Promise(resolve => {open = () => resolve(value);}) : Promise.resolve(value);
  class Scene {
    constructor(C, container, options) {Object.assign(this, {C, container, options}); this.widget = null; this.closed = 0; log.scenes.push(this);}
    async show() {
      this.options.onStatus('loading');
      if (gate === 'show') await held();
      if (failShow) {this.options.onStatus('error'); return;}
      this.widget = {scene:{}}; this.options.onStatus('ready');
    }
    close() {this.closed++; this.widget = null; log.order.push('scene');}
  }
  const Stage = stageClass(log);
  const parts = {OdtScenarioStage: Stage, MODEL_URI:'/model.glb', loadVisualModel:null, handheld:() => false};
  const window = {innerWidth: width, ...(cesium ? {Cesium:{}} : {})};
  const s = new OdtScenarioStudio({document: doc, window, host, style: async () => {},
    loadScene: loadScene ?? (() => {log.loads++; return gate === 'scene' ? held({OrbitScene: Scene}) : Promise.resolve({OrbitScene: Scene});}),
    loadParts: loadParts ?? (() => {log.parts++; return gate === 'parts' ? held(parts) : Promise.resolve(parts);})});
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const kinds = type => events.filter(event => event.type === type).map(event => event.detail);
  const sounds = () => kinds('aerodt:sound-cue').map(detail => detail.kind);
  return {s, host, doc, log, settle, events, kinds, sounds, release: () => open?.(), Scene, Stage};
}
const key = (name, target = new FakeElement('div'), extra = {}) => ({key: name, target, prevented:false, preventDefault() {this.prevented = true;}, ...extra});
const states = nodes => nodes.map(node => node.getAttribute('data-state'));
const leafTexts = (node, skip = null) => [...node.walk()].filter(child => !child.children.length && child.textContent && !(skip && [...skip.walk(), skip].includes(child)))
  .map(child => child.textContent);
const panel = (s, id) => s.docked[id];
const title = (s, id) => panel(s, id).name.textContent;
const meta = (s, id) => panel(s, id).meta.textContent;
const steps = (s, id = s.scenario) => s.blocks.get(id).steps;
const lit = s => s.live.sw.filter(row => row.li.getAttribute('data-lit') === '').map(row => row.name);

// ---- building and the life of the scene
test('importing and constructing touch nothing', async () => {
  const {s, host, log, events, settle} = page();
  await settle();
  assert.deepEqual([host.children.length, log.loads, log.parts, log.scenes.length, log.stages.length, events.length], [0, 0, 0, 0, 0, 0]);
  assert.deepEqual([s.root, s.scene, s.stage, s.scenario, s.build], [null, null, null, 'n1', 0]);
});

test('start builds the root, three panels, eleven rows in two groups, the chosen one opened, and the bar chip', async () => {
  const {s, host, settle} = page({frame:true});
  assert.equal(await s.start(), s);
  assert.equal(typeof s.firstView?.then,'function','keep the cover through the first scenario scene');
  await settle();
  assert.equal(host.children.length, 1);
  const root = s.root;
  assert.deepEqual([root.className, root.getAttribute('role'), root.getAttribute('aria-label'), root.getAttribute('tabindex'), root.getAttribute('data-kind')],
    ['vs-root osc-root', 'region', '운용 시나리오', '-1', 'normal']);
  assert.equal(s.sceneBox.getAttribute('aria-label'), '운용 시나리오');
  assert.deepEqual(s.body.children.slice(0, 3).map(node => node.className), ['osc-scene', 'osc-layer', 'osc-stage']);
  // The panels: 시나리오 on the left, 위성 on the right, the player fixed at the foot with no button of its own.
  const floats = root.querySelectorAll('.adt-float');
  assert.deepEqual(floats.map(node => node.dataset.panel), ['scenario', 'satellite', 'player']);
  assert.deepEqual([title(s, 'scenario'), title(s, 'satellite'), meta(s, 'scenario')], ['시나리오', '위성', '11종']);
  assert.deepEqual([panel(s, 'scenario').dock, panel(s, 'satellite').dock, panel(s, 'player').dock, panel(s, 'player').fixed], ['left', 'right', 'bottom', true]);
  assert.equal(panel(s, 'player').panel.style['--adt-float-width'], '880px');
  assert.deepEqual(host.studioFrame.tools.querySelectorAll('.adt-float-toggle').map(node => node.textContent), ['시나리오', '위성']);
  assert.equal(host.studioFrame.scened, 1);
  // The bar: the chosen scenario's number as a chip in its group's tone, then its name.
  const [chip, name] = host.studioFrame.views.children;
  assert.deepEqual([chip.className, chip.getAttribute('data-tone'), chip.textContent, name.className, name.textContent],
    ['adt-chip', 'ok', '정상 1', 'adt-bar-meta', '기본 흐름']);
  // The list: the counted heads, one row a scenario, in data order, the chosen one pressed and opened.
  assert.deepEqual(root.querySelectorAll('.osc-group').map(node => node.textContent), ['정상 3종', '비정상 8종']);
  const rows = root.querySelectorAll('.osc-row');
  assert.deepEqual(rows.map(row => row.getAttribute('data-scenario')), SCENARIOS.map(scenario => scenario.id));
  assert.deepEqual(rows.map(row => row.getAttribute('aria-pressed')), SCENARIOS.map(scenario => String(scenario.id === 'n1')));
  assert.deepEqual(leafTexts(rows[3]), ['비정상 1', '위성 간 링크 단절', scenarioById('a1').card], 'no source column beside the name');
  assert.deepEqual(rows[3].children.map(node => node.className), ['adt-chip', 'osc-row__name', 'osc-row__card']);
  assert.deepEqual([rows[0].tagName, rows[0].getAttribute('data-sound'), rows[0].getAttribute('data-choice'), rows[3].children[0].getAttribute('data-tone')],
    ['BUTTON', 'ui.tab', '', 'caution']);
  assert.equal(root.querySelectorAll('.osc-open').length, 1);
  const open = s.live.items.get('n1').querySelector('.osc-open');
  assert.deepEqual([open.children[0].className, open.querySelector('.osc-source').textContent], ['osc-source', n1.source]);
  const rowsOfSteps = open.querySelectorAll('.osc-step');
  assert.equal(rowsOfSteps.length, 7);
  assert.deepEqual(rowsOfSteps.map(row => leafTexts(row)), [['상황'], ['1', '촬영, 선별', '위성 A'], ['2', '보호, 저장', '위성 A'], ['3', '사본 2개 배치', '위성 B, C, D'],
    ['4', '지상국 쪽으로 전달', '위성 B, C, D'], ['5', '지상 전송, 수신 확인', '지상국'], ['확인']]);
  assert.deepEqual(rowsOfSteps.map(row => [row.getAttribute('data-build'), row.getAttribute('data-sound'), row.getAttribute('data-sound-step')]),
    [0, 1, 2, 3, 4, 5, 6].map(build => [String(build), 'ui.step', String(build)]));
  assert.deepEqual(states(rowsOfSteps), ['current', 'todo', 'todo', 'todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(open.querySelectorAll('dt').map(node => node.textContent), ['관련 SW', 'DT에서 재현']);
  assert.deepEqual(open.querySelectorAll('dd').map(node => node.textContent), [n1.software, n1.twin]);
  assert.equal(open.querySelector('.osc-more'), null, 'no line of more when the data has none');
  // The player: the caption is its title, the marks one a build.
  assert.deepEqual([title(s, 'player'), meta(s, 'player')], [n1.situation.caption, '']);
  assert.deepEqual(s.live.markNodes.map(mark => leafTexts(mark)), [['상황'], ['1'], ['2'], ['3'], ['4'], ['5'], ['확인']]);
  assert.deepEqual(s.live.markNodes.map(mark => mark.getAttribute('title')), [WORDS.situation, ...n1.steps.map(step => step.title), WORDS.checks],
    'the two word marks carry their word, the numbers their step');
  assert.deepEqual([s.live.previous.getAttribute('title'), s.live.play.getAttribute('title'), s.live.next.getAttribute('title')], ['이전 단계', '재생', '다음 단계']);
  assert.deepEqual([s.live.previous.getAttribute('data-sound'), s.live.play.getAttribute('data-sound'), s.live.next.getAttribute('data-sound')], ['ui.step', 'none', 'ui.step']);
  assert.ok(s.live.play.className.includes('adt-btn--primary') && s.live.play.className.includes('adt-icon-btn'));
  // The node card: the satellite 상황 is about, its role as the panel's meta, the eight SW, none lit.
  assert.deepEqual([s.live.nodeName.textContent, meta(s, 'satellite')], ['위성 A', '촬영, 원본']);
  assert.deepEqual(s.live.sw.map(row => row.name), [...SOFTWARE]);
  assert.deepEqual(lit(s), []);
  assert.deepEqual(s.live.sw.filter(row => !row.note.hidden).map(row => [row.name, row.note.textContent]), [['이상 탐지 복구 AI', '상시 감시']]);
  // The legend: only what the scenario draws.
  assert.deepEqual(s.live.legend.children.map(item => leafTexts(item)), [['데이터'], ['원시 영상'], ['사본']]);
  assert.deepEqual(s.live.legend.children.map(item => [item.children[0].getAttribute('data-kind'), item.children[0].getAttribute('data-id')]),
    [['bead', 'data'], ['bead', 'raw'], ['bead', 'copy']]);
  assert.equal(s.live.legend.getAttribute('aria-label'), '범례');
  // Every word on the page is one of the data module's (the house's 시각화 tool aside), and every tooltip too.
  const anchor = s.spaceTools.anchor;
  const words = [...leafTexts(root, anchor), ...leafTexts(host.studioFrame.views)];
  assert.deepEqual(words.filter(text => !TEXTS.has(text) && !/^[0-9]+( \/ [0-9]+)?$/.test(text)), []);
  const tips = [root, ...root.walk()].filter(node => node !== anchor && ![...anchor.walk()].includes(node)).map(node => node.getAttribute('title')).filter(Boolean);
  assert.deepEqual(tips.filter(text => !TEXTS.has(text) && text !== '닫기'), [], 'a panel\'s close button is the house\'s own');
  s.destroy();
  assert.deepEqual([host.children.length, host.studioFrame.views.children.length, s.root], [0, 0, null]);
});

test('a panel opens by itself only on a window wide enough', async () => {
  const wide = page({width:1600}), middle = page({width:1200}), small = page({width:800});
  for (const one of [wide, middle, small]) await one.s.start();
  assert.deepEqual([wide, middle, small].map(({s}) => [panel(s, 'scenario').open, panel(s, 'satellite').open, panel(s, 'player').open]),
    [[true, true, true], [true, false, true], [false, false, true]]);
  for (const one of [wide, middle, small]) one.s.destroy();
});

test('activate twice opens one scene, and the scene and the stage live only while the page is up', async () => {
  const {s, doc, log, settle, kinds} = page();
  await s.start(); s.activate(); await settle();
  assert.deepEqual([log.loads, log.parts, log.scenes.length, log.stages.length], [1, 1, 1, 1]);
  const [scene] = log.scenes, [stage] = log.stages;
  assert.deepEqual([scene.container, scene.options.creditContainer, s.scene, s.stage], [s.sceneBox, s.creditBox, scene, stage]);
  assert.equal(stage.widget, scene.widget, 'the stage draws on the scene\'s own widget');
  assert.deepEqual([stage.options.document, stage.options.host, stage.options.loadModel, stage.options.handheld, stage.options.reduced()], [doc, s.layer, null, false, false]);
  assert.deepEqual(stage.calls.filter(call => call[0] !== 'setBox'), [['open'], ['load', 'n1', {build:0, rest:false, playing:false}]], 'it opens paused, on 상황');
  assert.deepEqual([s.live.sceneState.textContent, s.viewButton.hidden, s.spaceTools.anchor.hidden, s.live.legend.hidden, s.live.play.disabled],
    ['', false, false, false, false]);
  assert.equal(s.viewButton.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(kinds('aerodt-credits').map(detail => [detail.owner, detail.shown, detail.ion, detail.nodes[0]]), [['odt_scenario', true, true, s.creditBox]]);
  assert.equal(s.root.getAttribute('data-narrow'), null, 'with a stage and no box measured the card stands on the globe');
  // Left: the stage goes first, then the scene; nothing is kept.
  s.choose('a3'); s.seek(3);
  s.deactivate(); s.deactivate();
  assert.deepEqual(log.order, ['stage', 'scene']);
  assert.deepEqual([stage.destroyed, scene.closed >= 1, s.scene, s.stage, s.active], [true, true, null, null, false]);
  assert.deepEqual(kinds('aerodt-credits').at(-1), {owner:'odt_scenario', shown:false});
  assert.deepEqual([s.live.sceneState.textContent, s.viewButton.hidden, s.root.getAttribute('data-narrow')], ['', true, '']);
  const told = stage.calls.length;
  // Back: a new scene and stage, the same scenario and build, paused at its last frame.
  s.activate(); await settle();
  assert.deepEqual([log.scenes.length, log.stages.length], [2, 2]);
  assert.deepEqual(log.stages[1].calls.find(call => call[0] === 'load'), ['load', 'a3', {build:3, rest:true, playing:false}]);
  // The new page is driven: the new stage hears it, the old one nothing.
  s.choose('n2'); s.seek(2); s.toggle(); s.next(); s.pick('B'); s.follow();
  assert.deepEqual(['load', 'seekBuild', 'toggle', 'step', 'select', 'follow'].filter(name => !log.stages[1].calls.some(call => call[0] === name)), []);
  assert.equal(stage.calls.length, told, 'the old stage is told nothing more');
  s.destroy();
  assert.deepEqual(log.order, ['stage', 'scene', 'stage', 'scene']);
});

test('leaving while the scene is still loading leaves no scene and no stage behind', async () => {
  for (const gate of ['scene', 'parts', 'show']) {
    const {s, log, settle, release} = page({gate});
    await s.start(); await settle();
    s.deactivate(); release(); await settle(); await settle();
    assert.equal(log.stages.length, 0, gate);
    assert.equal(s.scene, null, gate); assert.equal(s.stage, null, gate);
    assert.ok(log.scenes.every(scene => scene.closed >= 1), `${gate}: a scene made before leaving is closed`);
    // Coming back opens one afresh.
    s.activate(); await settle(); release(); await settle(); await settle();
    assert.equal(log.stages.length, 1, gate);
    s.destroy();
  }
});

test('a stage that speaks after it was let go is not heard', async () => {
  const {s, log, settle} = page();
  await s.start(); await settle();
  const [old] = log.stages;
  s.deactivate(); s.activate(); await settle();
  old.options.onBuild({scenario: n1, build:5});
  old.options.onSelect('C');
  assert.deepEqual([s.build, s.clicked, s.live.nodeName.textContent], [0, null, '위성 A']);
  s.destroy();
});

test('without the engine the page says so and keeps a story of its own', async () => {
  const {s, log, settle} = page({cesium:false});
  await s.start(); await settle();
  assert.deepEqual([log.loads, log.parts, s.scene, s.stage], [0, 0, null, null]);
  assert.equal(s.live.sceneState.textContent, '지도 엔진 미준비');
  assert.deepEqual([s.viewButton.hidden, s.spaceTools.anchor.hidden, s.live.legend.hidden, s.live.play.disabled], [true, true, true, true]);
  assert.equal(s.root.getAttribute('data-narrow'), '', 'the story is told in the player');
  s.live.next.click();
  assert.deepEqual([s.build, title(s, 'player'), meta(s, 'player')], [1, n1.steps[0].caption, '1 / 5']);
  assert.deepEqual([s.live.story.head.textContent, s.live.story.body.textContent], [n1.steps[0].title, n1.steps[0].detail]);
  s.live.next.click();
  assert.deepEqual([title(s, 'player'), meta(s, 'player')], [n1.steps[1].caption, '2 / 5']);
  s.live.previous.click();
  assert.equal(title(s, 'player'), n1.steps[0].caption);
  s.live.markNodes[6].click();
  assert.deepEqual([s.build, title(s, 'player'), meta(s, 'player')], [6, '확인', '']);
  assert.deepEqual(leafTexts(s.live.story.rows), [...n1.checks]);
  assert.equal(s.live.story.body.hidden, true);
  steps(s)[5].click();
  assert.deepEqual([s.build, s.live.nodeName.textContent], [5, '위성 D']);
  s.key(key('ArrowRight'));
  assert.equal(s.build, 6);
  // Past 확인 the next scenario, before 상황 the one before on its 확인.
  s.live.next.click();
  assert.deepEqual([s.scenario, s.build, title(s, 'player')], ['n2', 0, n2.situation.caption]);
  s.live.previous.click();
  assert.deepEqual([s.scenario, s.build], ['n1', 6]);
  s.live.play.click();
  assert.deepEqual([s.scenario, s.build], ['n1', 6], 'play does nothing');
  s.destroy();
});

test('a scene that cannot be opened is said so and no stage is made', async () => {
  const thrown = page({loadScene: async () => {throw new Error('404');}});
  await thrown.s.start(); await thrown.settle();
  assert.equal(await thrown.s.firstView,false);
  assert.equal(thrown.s.live.sceneState.textContent, '운용 시나리오 열기 실패');
  assert.deepEqual([thrown.s.scene, thrown.s.stage, thrown.s.root.getAttribute('data-narrow')], [null, null, '']);
  thrown.s.live.next.click();
  assert.equal(thrown.s.build, 1, 'and the page still moves through the story');
  thrown.s.destroy();
  const parts = page({loadParts: async () => {throw new Error('404');}});
  await parts.s.start(); await parts.settle();
  assert.equal(parts.s.live.sceneState.textContent, '운용 시나리오 열기 실패');
  assert.equal(parts.log.scenes.length, 0);
  parts.s.destroy();
  const broken = page({breakOpen:true});
  await broken.s.start(); await broken.settle();
  assert.equal(broken.s.live.sceneState.textContent, '운용 시나리오 열기 실패');
  assert.deepEqual([broken.log.stages[0].destroyed, broken.log.scenes[0].closed >= 1, broken.s.scene, broken.s.stage], [true, true, null, null]);
  broken.s.destroy();
  const dark = page({failShow:true});
  await dark.s.start(); await dark.settle();
  assert.deepEqual([dark.s.live.sceneState.textContent, dark.log.stages.length, dark.s.live.play.disabled], ['운용 시나리오 표시 실패', 0, true]);
  dark.s.destroy();
});

// ---- the person and the stage
test('the player plays and pauses, steps, and crosses into the next and the previous scenario', async () => {
  const {s, log, settle, sounds} = page();
  await s.start(); await settle();
  const [stage] = log.stages;
  const asked = () => stage.calls.filter(call => call[0] !== 'setBox');
  stage.calls.length = 0;
  s.live.play.click();
  assert.deepEqual(asked(), [['toggle']]);
  assert.deepEqual([s.live.play.getAttribute('title'), s.live.play.getAttribute('aria-label'), s.live.play.getAttribute('data-icon')], ['일시정지', '일시정지', 'pause']);
  s.live.play.click();
  assert.deepEqual([s.live.play.getAttribute('title'), s.live.play.getAttribute('data-icon')], ['재생', 'start']);
  assert.deepEqual(sounds().slice(-2), ['ui.on', 'ui.off']);
  stage.calls.length = 0;
  s.live.next.click();
  assert.deepEqual(asked(), [['step', 1]]);
  assert.deepEqual([s.build, title(s, 'player'), meta(s, 'player')], [1, n1.steps[0].caption, '1 / 5']);
  assert.deepEqual([s.live.previous.getAttribute('data-sound-step'), s.live.next.getAttribute('data-sound-step')], ['0', '2']);
  stage.calls.length = 0;
  s.live.markNodes[6].click();
  assert.deepEqual(asked(), [['seekBuild', 6]]);
  // The build plays once and stops on its last frame (what the frame loop does).
  stage.mode = 'pause';
  stage.calls.length = 0;
  s.live.next.click();
  assert.deepEqual(asked(), [['step', 1], ['load', 'n2', {build:0, rest:false, playing:false}]], 'at 확인 the next scenario, from 상황');
  assert.deepEqual([s.scenario, s.build, s.root.getAttribute('data-kind')], ['n2', 0, 'normal']);
  stage.calls.length = 0;
  s.live.previous.click();
  assert.deepEqual(asked(), [['step', -1], ['load', 'n1', {build:6, rest:true, playing:false}]], 'at 상황 the one before, at the rest of its last build');
  assert.deepEqual([s.scenario, s.build, title(s, 'player')], ['n1', 6, '확인']);
  // At the very ends there is nowhere to go.
  s.choose('n1'); stage.calls.length = 0;
  s.live.previous.click();
  assert.deepEqual([asked(), s.scenario], [[['step', -1]], 'n1']);
  s.choose('a8', {build:6, rest:true}); stage.calls.length = 0;
  s.live.next.click();
  assert.deepEqual([asked(), s.scenario], [[['step', 1]], 'a8']);
  s.destroy();
});

test('a row and a step row choose; the chosen scenario plays on if it was playing', async () => {
  const {s, log, settle, host} = page({frame:true});
  await s.start(); await settle();
  const [stage] = log.stages;
  const rows = s.root.querySelectorAll('.osc-row');
  stage.calls.length = 0;
  rows[5].click();
  assert.deepEqual(stage.calls.filter(call => call[0] === 'load'), [['load', 'a3', {build:0, rest:false, playing:false}]]);
  assert.deepEqual(rows.map(row => row.getAttribute('aria-pressed')).indexOf('true'), 5);
  assert.deepEqual([s.root.getAttribute('data-kind'), host.studioFrame.views.children[0].textContent, host.studioFrame.views.children[0].getAttribute('data-tone'),
    host.studioFrame.views.children[1].textContent], ['abnormal', '비정상 3', 'caution', '노드 장애']);
  // The block of a3 is built and shown, n1's is kept and hidden.
  assert.deepEqual([s.blocks.get('a3').node.hidden, s.blocks.get('n1').node.hidden, steps(s, 'a3').length], [false, true, 7]);
  assert.deepEqual(s.live.legend.children.map(item => leafTexts(item)), legendOf(a3).map(entry => [entry.text]));
  assert.ok(s.live.legend.children.length >= 2);
  assert.equal(s.live.markNodes.length, 7);
  stage.calls.length = 0;
  steps(s, 'a3')[2].click();
  assert.deepEqual(stage.calls, [['seekBuild', 2]]);
  // The chosen row pressed again (it is lit, a press with no effect, and silent) keeps the person's place.
  stage.calls.length = 0;
  rows[5].click();
  assert.deepEqual([stage.calls, s.scenario, s.build, stage.build, rows[5].getAttribute('aria-pressed'), s.blocks.get('a3').node.hidden],
    [[], 'a3', 2, 2, 'true', false]);
  stage.mode = 'pause';
  s.live.play.click();
  assert.equal(stage.playing, true);
  rows[0].click();
  assert.deepEqual(stage.calls.filter(call => call[0] === 'load').at(-1), ['load', 'n1', {build:0, rest:false, playing:true}]);
  rows[1].click();
  const n1Block = s.blocks.get('n1');
  assert.equal(s.blocks.get('n2').node.hidden, false);
  rows[0].click();
  assert.equal(s.blocks.get('n1'), n1Block, 'a block is built once and kept');
  s.destroy();
});

test('each build is painted: caption and count, marks and step rows, the story and the node card', async () => {
  const {s, log, settle} = page();
  await s.start(); await settle();
  const [stage] = log.stages;
  const brought = [];
  steps(s)[3].scrollIntoView = how => brought.push(how);
  stage.options.onBuild({scenario: n1, build:3});
  assert.deepEqual([s.build, title(s, 'player'), meta(s, 'player')], [3, n1.steps[2].caption, '3 / 5']);
  assert.deepEqual(states(s.live.markNodes), ['done', 'done', 'done', 'current', 'todo', 'todo', 'todo']);
  assert.deepEqual(states(steps(s)), ['done', 'done', 'done', 'current', 'todo', 'todo', 'todo']);
  assert.deepEqual(s.live.markNodes.map(mark => mark.getAttribute('aria-current')), [null, null, null, 'step', null, null, null]);
  assert.deepEqual(brought, [{block:'nearest'}], 'the current step is brought into sight');
  assert.deepEqual([s.live.story.head.textContent, s.live.story.body.textContent], [n1.steps[2].title, n1.steps[2].detail]);
  assert.deepEqual([s.live.nodeName.textContent, meta(s, 'satellite'), lit(s)], ['위성 A', '촬영, 원본', []]);
  // While the story plays the build changes inside the globe's frame: the scroll, which lays the page out, waits until
  // that frame has run, once, and only for the build still on screen. No timer is left behind.
  stage.mode = 'play';
  const later = [];
  steps(s)[4].scrollIntoView = how => later.push([4, how]);
  steps(s)[5].scrollIntoView = how => later.push([5, how]);
  stage.options.onBuild({scenario: n1, build:4});
  stage.options.onBuild({scenario: n1, build:5});
  assert.deepEqual(later, [], 'nothing is laid out inside the frame');
  await Promise.resolve();
  assert.deepEqual(later, [[5, {block:'nearest'}]]);
  await settle();
  assert.deepEqual(later, [[5, {block:'nearest'}]], 'one scroll, nothing after');
  stage.mode = 'pause';
  // The rows a step lights on the satellite it is about, with their tooltip; 상시 감시 on the watcher otherwise.
  const litOf = build => {stage.options.onBuild({scenario: n1, build}); return lit(s);};
  assert.deepEqual([1, 2, 3, 4, 5].map(litOf), [['영상 선별 AI'], ['보안 SW', '데이터 분산 저장 SW'], [], ['데이터 전달 SW'], []]);
  stage.options.onBuild({scenario: n1, build:2});
  assert.deepEqual(s.live.sw.filter(row => row.li.getAttribute('data-lit') === '').map(row => row.li.getAttribute('title')), ['이번 단계 동작', '이번 단계 동작']);
  assert.deepEqual(s.live.sw.filter(row => row.li.getAttribute('title') === null).length, 6);
  stage.options.onBuild({scenario: n1, build:5});
  assert.deepEqual([s.live.nodeName.textContent, meta(s, 'satellite')], ['위성 D', '지상국 교신']);
  // A label first, then the chips, in the overlay's chip look.
  s.choose('a3'); stage.options.onBuild({scenario: a3, build:3});
  assert.deepEqual(s.live.nodeChips.children.map(chip => [chip.className, chip.getAttribute('data-type'), chip.textContent]),
    [['osc-chip', 'fault', '저장 모듈 이상'], ['osc-chip', 'bad', '사본 1 못 씀']]);
  stage.options.onBuild({scenario: a3, build:6});
  assert.deepEqual(leafTexts(s.live.story.rows), [...a3.checks]);
  assert.deepEqual([title(s, 'player'), meta(s, 'player'), s.live.story.head.textContent], ['확인', '', '확인']);
  s.destroy();
});

test('the mark of the current build fills as the story runs; the others are drawn by the sheet', async () => {
  const {s, log, settle} = page();
  await s.start(); await settle();
  const [stage] = log.stages;
  stage.seekBuild(2);
  stage.at = buildStart(2) + 4; stage.options.onStory(stage.at);
  assert.equal(s.live.fills[2].style.transform, 'scaleX(0.500)');
  stage.options.onStory(buildStart(3) + 1);
  assert.equal(s.live.fills[2].style.transform, 'scaleX(0.500)', 'a story of another build waits for its onBuild');
  stage.move(buildStart(3) + 2);
  assert.deepEqual([s.live.fills[2].style.transform, s.live.fills[3].style.transform], ['', 'scaleX(0.250)']);
  s.destroy();
});

test('play that ran into the end says so once and offers to play from the start', async () => {
  const {s, log, settle, sounds} = page();
  await s.start(); await settle();
  const [stage] = log.stages;
  s.live.play.click();
  stage.finish();
  assert.deepEqual([s.live.play.getAttribute('title'), s.live.play.getAttribute('data-icon'), sounds().at(-1)], ['처음부터 재생', 'start', 'ntf.end']);
  assert.equal(sounds().filter(kind => kind === 'ntf.end').length, 1);
  stage.step(-1);
  assert.equal(s.live.play.getAttribute('title'), '재생', 'stepped back from the end, it plays on from there');
  s.destroy();
});

test('a satellite pressed shows its node card until the next build; anything else lets it go', async () => {
  const {s, log, settle, sounds} = page({width:1200});
  await s.start(); await settle();
  const [stage] = log.stages;
  assert.equal(panel(s, 'satellite').open, false);
  stage.calls.length = 0;
  stage.options.onSelect('B');
  assert.deepEqual([s.clicked, stage.calls, panel(s, 'satellite').open], ['B', [['select', 'B']], true]);
  assert.deepEqual([s.live.nodeName.textContent, meta(s, 'satellite'), sounds().at(-1)], ['위성 B', '사본 1, 중계', 'ui.pick']);
  assert.equal(sounds().filter(kind => kind === 'ui.open').length, 0, 'the pick is the one sound');
  stage.calls.length = 0;
  stage.options.onBuild({scenario: n1, build:1});
  assert.deepEqual([s.clicked, stage.calls, s.live.nodeName.textContent], [null, [['select', null]], '위성 A'], 'the next build forgets it');
  s.pick('C');
  assert.equal(s.live.nodeName.textContent, '위성 C');
  stage.calls.length = 0;
  s.pick(null);
  assert.deepEqual([s.clicked, stage.calls, s.live.nodeName.textContent], [null, [['select', null]], '위성 A']);
  for (const other of ['X', 'G', 'T', 'AB', undefined]) {s.pick('D'); s.pick(other); assert.equal(s.clicked, null, String(other));}
  log.scenes[0].options.onPick('D');
  assert.equal(s.clicked, 'D', 'a press on the globe\'s own body is the same');
  s.destroy();
});

test('the view button gives the camera back to the director and shows who holds it', async () => {
  const {s, log, settle} = page();
  await s.start(); await settle();
  const [stage] = log.stages;
  stage.options.onView(false);
  assert.equal(s.viewButton.getAttribute('aria-pressed'), 'false');
  assert.deepEqual([s.viewButton.getAttribute('aria-label'), s.viewButton.getAttribute('title')], ['군집 추적 시점', '군집 추적 시점']);
  s.viewButton.onclick();
  assert.deepEqual([stage.calls.at(-1), s.viewButton.getAttribute('aria-pressed')], [['follow'], 'true']);
  s.destroy();
});

test('keys: Space plays, the arrows step, the page keys change the scenario, Home goes back; not in a field', async () => {
  const {s, log, settle, kinds} = page();
  await s.start(); await settle();
  const [stage] = log.stages;
  const asked = () => stage.calls.filter(call => call[0] !== 'setBox');
  const press = (name, target, extra) => {const event = key(name, target, extra); s.root.onkeydown(event); return event;};
  const cues = () => kinds('aerodt:sound-cue');
  stage.calls.length = 0;
  assert.equal(press(' ').prevented, true);
  assert.deepEqual(asked(), [['toggle']]);
  press(' ');
  stage.calls.length = 0;
  press('ArrowRight');
  assert.deepEqual([asked(), cues().at(-1)], [[['step', 1]], {index:1, kind:'ui.step'}]);
  press('ArrowRight', new FakeElement('button'));
  assert.equal(s.build, 2, 'an arrow on a button still steps');
  press('ArrowLeft');
  assert.deepEqual([asked().at(-1), s.build], [['step', -1], 1]);
  press('Home');
  assert.deepEqual([asked().at(-1), s.build, cues().at(-1)], [['seekBuild', 0], 0, {index:0, kind:'ui.step'}]);
  // A stepped build still running out is not playing on: the next scenario opens paused.
  assert.equal(stage.mode, 'step');
  press('PageDown');
  assert.deepEqual([asked().at(-1), cues().at(-1).kind], [['load', 'n2', {build:0, rest:false, playing:false}], 'ui.tab']);
  press('PageUp');
  assert.deepEqual(asked().at(-1), ['load', 'n1', {build:0, rest:false, playing:false}]);
  stage.calls.length = 0;
  const before = cues().length;
  for (const tag of ['input', 'select', 'textarea']) assert.equal(press('ArrowRight', new FakeElement(tag)).prevented, false, tag);
  for (const tag of ['button', 'a']) {assert.equal(press(' ', new FakeElement(tag)).prevented, false, tag); assert.equal(press('Enter', new FakeElement(tag)).prevented, false, tag);}
  assert.equal(press('ArrowRight', undefined, {defaultPrevented:true}).prevented, false, 'a key another control took');
  assert.equal(press('ArrowRight', undefined, {ctrlKey:true}).prevented, false);
  assert.equal(press('a').prevented, false);
  assert.deepEqual([asked(), cues().length], [[], before]);
  s.destroy();
});

test('a change of scenario keeps the focus in the page: on the mark of the same build, so the keys go on', async () => {
  const {s, doc, log, settle} = page({focus:true});
  await s.start(); await settle();
  const [stage] = log.stages;
  assert.equal(doc.activeElement, s.root, 'the page takes the focus when it opens');
  const press = name => {const event = key(name, doc.activeElement); s.root.onkeydown(event); return event;};
  // 확인 pressed in the player (the press focuses it), its build run out, then 다음 단계 by key: the next scenario
  // opens on 상황 with new marks, and the focus is on its 상황 mark.
  const checks = s.live.markNodes[6];
  checks.focus(); checks.click();
  stage.mode = 'pause';
  assert.equal(press('ArrowRight').prevented, true);
  assert.equal(s.scenario, 'n2');
  assert.ok(!s.live.marks.children.includes(checks), 'the mark that held the focus is gone');
  assert.deepEqual([doc.activeElement, doc.activeElement.getAttribute('data-build'), doc.activeElement.focusedWith], [s.live.markNodes[0], '0', {preventScroll:true}]);
  // The keys go on from there.
  press('ArrowRight');
  assert.equal(s.build, 1);
  // A step row of the list focused, then the page key: n2's steps are hidden, the focus goes to n3's 상황 mark.
  steps(s, 'n2')[3].focus();
  press('PageDown');
  assert.deepEqual([s.scenario, s.blocks.get('n2').node.hidden, doc.activeElement], ['n3', true, s.live.markNodes[0]]);
  // Before 상황 the scenario before, on its 확인: the focus goes to that mark.
  press('ArrowLeft');
  assert.deepEqual([s.scenario, s.build, doc.activeElement, doc.activeElement.getAttribute('data-build')],
    ['n2', buildCount(n2) - 1, s.live.markNodes.at(-1), String(buildCount(n2) - 1)]);
  // The stage moving to another scenario by itself: the mark of the build it reports.
  stage.options.onBuild({scenario: a3, build:3});
  assert.deepEqual([s.scenario, s.build, doc.activeElement], ['a3', 3, s.live.markNodes[3]]);
  // The same scenario again with the focus on one of its own steps: the steps stay, and so does the focus.
  const own = steps(s, 'a3')[2];
  own.focus();
  s.choose('a3', {build:2});
  assert.equal(doc.activeElement, own);
  // A focus anywhere else is left where it is.
  s.live.play.focus();
  press('PageDown');
  assert.deepEqual([s.scenario, doc.activeElement], ['a4', s.live.play]);
  // With the player put away (a phone's sheet shows one panel), the marks cannot take the focus: the page does.
  steps(s, 'a4')[1].focus();
  panel(s, 'player').panel.hidden = true;
  press('PageDown');
  assert.deepEqual([s.scenario, doc.activeElement], ['a5', s.root]);
  panel(s, 'player').panel.hidden = false;
  press('PageDown');
  assert.equal(s.scenario, 'a6', 'and the keys go on');
  s.destroy();
});

test('keys inside the 시각화 sheet are the sheet\'s: the story behind it does not move', async () => {
  const {s, log, settle, sounds} = page({focus:true});
  await s.start(); await settle();
  const [stage] = log.stages;
  const sheet = s.spaceTools.panel;
  s.spaceTools.button.click();
  assert.deepEqual([sheet.getAttribute('role'), sheet.hidden, s.root.contains(sheet)], ['dialog', false, true], 'the sheet is open, inside the page');
  const inside = [sheet, ...[...sheet.walk()].filter(node => node.tagName === 'BUTTON')];
  assert.ok(inside.length >= 3, 'its close key and its sun choices');
  stage.calls.length = 0;
  const heard = sounds().length;
  for (const target of inside) for (const name of ['PageDown', 'PageUp', 'Home', 'ArrowRight', 'ArrowLeft', ' ']) {
    const event = key(name, target);
    s.root.onkeydown(event);
    assert.equal(event.prevented, false, `${name} on ${target.tagName}`);
  }
  assert.deepEqual([stage.calls.filter(call => call[0] !== 'setBox'), s.scenario, s.build, sounds().length], [[], 'n1', 0, heard]);
  // The same keys on the page's own keys still drive the player.
  const event = key('PageDown', s.live.next);
  s.root.onkeydown(event);
  assert.deepEqual([event.prevented, s.scenario], [true, 'n2']);
  s.destroy();
});

test('a change of theme repaints the colours and builds nothing twice', async () => {
  const {s, doc, log, host, settle} = page();
  await s.start(); await settle();
  const style = s.root.style;
  assert.deepEqual([style['--osc-original'], style['--osc-ask']], [TONES.dom.dark.original, TONES.dom.dark.ask]);
  for (const [name, value] of Object.entries(TONES.canvas)) assert.equal(style[`--osc-c-${name}`], value, name);
  doc.documentElement.dataset.theme = 'light';
  s.activate(); await settle();
  assert.deepEqual([style['--osc-original'], style['--osc-ask']], ['#8a4a06', '#7a3fc8']);
  assert.deepEqual([host.children.length, log.scenes.length, log.stages.length, s.root.querySelectorAll('.osc-row').length], [1, 1, 1, 11]);
  doc.documentElement.dataset.theme = 'dark';
  s.activate();
  assert.equal(style['--osc-original'], TONES.dom.dark.original);
  s.destroy();
});

test('layout gives the stage what the panels leave of it, and the story leaves the globe when that is too little', async () => {
  const {s, doc, log, settle} = page();
  await s.start(); await settle();
  const [stage] = log.stages;
  let box = {left:0, top:0, right:1400, bottom:800, width:1400, height:800};
  s.sceneBox.getBoundingClientRect = () => box;
  panel(s, 'scenario').panel.getBoundingClientRect = () => ({left:12, right:336, top:56, bottom:788, width:324, height:732});
  panel(s, 'satellite').panel.getBoundingClientRect = () => ({left:1080, right:1388, top:12, bottom:400, width:308, height:388});
  panel(s, 'player').panel.getBoundingClientRect = () => ({left:400, right:1060, top:668, bottom:788, width:660, height:120});
  stage.calls.length = 0;
  s.layout();
  assert.deepEqual(stage.calls, [['setBox', {width:1400, height:800, insets:{left:348, right:332, top:52, bottom:144}, narrow:false}]]);
  assert.equal(s.root.getAttribute('data-narrow'), null);
  // The right panel put away: the room it leaves is the stage's; a narrow scene is narrow.
  s.panels.set('satellite', false);
  assert.deepEqual(stage.calls.at(-1)[1].insets, {left:348, right:0, top:52, bottom:144});
  box = {left:0, top:0, right:800, bottom:800, width:800, height:800};
  s.layout();
  assert.deepEqual([stage.calls.at(-1)[1].narrow, s.root.getAttribute('data-narrow')], [true, '']);
  // The edge across is 500 px of free stage: 500 keeps the story card on the globe, 499 is narrow.
  box = {left:0, top:0, right:848, bottom:800, width:848, height:800};
  s.layout();
  assert.deepEqual([stage.calls.at(-1)[1].insets, stage.calls.at(-1)[1].narrow, s.root.getAttribute('data-narrow')],
    [{left:348, right:0, top:52, bottom:144}, false, null], '500 px free');
  box = {left:0, top:0, right:847, bottom:800, width:847, height:800};
  s.layout();
  assert.deepEqual([stage.calls.at(-1)[1].narrow, s.root.getAttribute('data-narrow')], [true, ''], '499 px free');
  // Up and down it is 360 px: 360 keeps it, 359 is narrow.
  box = {left:0, top:0, right:1400, bottom:800, width:1400, height:800};
  panel(s, 'player').panel.getBoundingClientRect = () => ({left:400, right:1060, top:424, bottom:788, width:660, height:364});
  s.layout();
  assert.deepEqual([stage.calls.at(-1)[1].insets.bottom, stage.calls.at(-1)[1].narrow], [388, false], '360 px free');
  panel(s, 'player').panel.getBoundingClientRect = () => ({left:400, right:1060, top:423, bottom:788, width:660, height:365});
  s.layout();
  assert.deepEqual([stage.calls.at(-1)[1].insets.bottom, stage.calls.at(-1)[1].narrow], [389, true], '359 px free');
  box = {left:0, top:0, right:1400, bottom:520, width:1400, height:520};
  panel(s, 'player').panel.getBoundingClientRect = () => ({left:400, right:1060, top:390, bottom:508, width:660, height:118});
  s.layout();
  assert.equal(stage.calls.at(-1)[1].narrow, true, 'too little height above the player');
  box = {left:0, top:0, right:1400, bottom:800, width:1400, height:800};
  panel(s, 'player').panel.getBoundingClientRect = () => ({left:400, right:1060, top:668, bottom:788, width:660, height:120});
  s.layout();
  assert.deepEqual([stage.calls.at(-1)[1].narrow, s.root.getAttribute('data-narrow')], [false, null]);
  // A phone held upright: the sheet is under the scene box, nothing covers it at the sides.
  doc.defaultView.matchMedia = () => ({matches:true});
  s.layout();
  assert.deepEqual(stage.calls.at(-1)[1], {width:1400, height:800, insets:{left:0, right:0, top:52, bottom:0}, narrow:true});
  s.destroy();
});

test('the scene box and the sheet are watched while the page lives', async () => {
  const observers = [];
  class Observer {constructor(callback) {this.callback = callback; this.watched = []; this.gone = false; observers.push(this);}
    observe(node) {this.watched.push(node);} disconnect() {this.gone = true;}}
  const {s, log, settle} = page();
  s.window.ResizeObserver = Observer;
  await s.start(); await settle();
  assert.equal(observers.length, 2);
  const [sheet, box] = observers;
  assert.deepEqual([sheet.watched, box.watched], [[s.panels.root], [s.sceneBox, panel(s, 'player').panel]]);
  s.sceneBox.getBoundingClientRect = () => ({left:0, top:0, right:1400, bottom:800, width:1400, height:800});
  const [stage] = log.stages;
  stage.calls.length = 0;
  box.callback();
  assert.equal(stage.calls[0][0], 'setBox');
  sheet.callback();
  assert.equal(s.body.style['--osc-sheet'], '0px');
  s.destroy();
  assert.deepEqual(observers.map(observer => observer.gone), [true, true]);
});

test('the two sheets are added once each and the page waits for them', async () => {
  const head = new FakeElement('head');
  const doc = {...fakeDocument, head};
  let done = false;
  const ready = loadStyle(doc).then(() => {done = true;});
  const links = head.children;
  assert.deepEqual(links.map(link => [link.tagName, link.rel, link.getAttribute('data-odt-scenario-style')]), [['LINK', 'stylesheet', 'page'], ['LINK', 'stylesheet', 'overlay']]);
  assert.match(links[0].href, /\/odt_scenario_studio\.css$/); assert.match(links[1].href, /\/odt_scenario_overlay\.css$/);
  await Promise.resolve();
  assert.equal(done, false);
  links[0].onload(); links[1].onerror();
  await ready;
  assert.equal(done, true);
  await loadStyle(doc);
  assert.equal(head.children.length, 2);
  await loadStyle(fakeDocument);
});

// ---- the whole viewer
// The page with the real stage, overlay, director, model and data, on the stand-in engine of odt_fakes.mjs (the one
// the stage's own test uses) and a stand-in of OrbitScene whose show() makes that widget. The render loop and the
// wall clock are turned by hand. These two tests hold the packages together where they meet: what the page hands the
// stage, what the stage tells the page, and what the overlay shows of the same build.
async function wholePage() {
  const {OdtScenarioStage, MODEL_URI} = await import('../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_stage.js');
  const C = fakeCesium(), clock = handClock(), events = [], order = [], models = [];
  class CustomEvent {constructor(type, init = {}) {this.type = type; this.detail = init.detail;}}
  const doc = {...fakeDocument, documentElement:{dataset:{}}, defaultView:{CustomEvent},
    dispatchEvent: event => {events.push(event); return true;}};
  const host = new FakeElement('div'), engine = {widget: null};
  class Scene {
    constructor(_C, container, options) {Object.assign(this, {container, options}); this.widget = null;}
    async show() {this.options.onStatus('loading'); this.widget = engine.widget = fakeWidget(C); this.options.onStatus('ready');}
    close() {order.push('scene'); this.widget = null;}
  }
  // The real stage, told the hand clock instead of the wall clock.
  class Stage extends OdtScenarioStage {
    constructor(_C, widget, options) {super(_C, widget, {...options, now: clock.now});}
    destroy() {order.push('stage'); super.destroy();}
  }
  const loadVisualModel = (_C, asset, id) => {
    const model = {id, uri: asset.uri, show:false, destroy() {}};
    models.push(model);
    return Promise.resolve(model);
  };
  const window = {innerWidth:1600, Cesium:C, matchMedia: () => ({matches:false})};
  const s = new OdtScenarioStudio({document: doc, window, host, style: async () => {},
    loadScene: async () => ({OrbitScene: Scene}),
    loadParts: async () => ({OdtScenarioStage: Stage, MODEL_URI, loadVisualModel, handheld: () => false})});
  const settle = async () => {for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));};
  await s.start(); await settle();
  const pass = (ms = 33) => {clock.advance(ms); return engine.widget.pass();};
  const sounds = () => events.filter(event => event.type === 'aerodt:sound-cue').map(event => event.detail.kind);
  return {s, engine, pass, settle, sounds, models, order, MODEL_URI};
}
// The words of an element and everything under it that is not hidden.
function shownTexts(node, hidden = false, out = []) {
  const off = hidden || node.hidden;
  if (!node.children.length && node.textContent && !off) out.push(node.textContent);
  for (const child of node.children) shownTexts(child, off, out);
  return out;
}

test('the whole viewer: the page plays the real stage, overlay and director through all eleven scenarios, every part on the same build', async () => {
  const {s, engine, pass, sounds, models, MODEL_URI} = await wholePage();
  const stage = s.stage, overlay = stage.overlay;
  // The stage stands on the scene's widget, its overlay in the page's layer; the four models were asked for.
  assert.deepEqual([stage.widget, overlay.host, s.status, s.viewButton.getAttribute('aria-pressed')], [engine.widget, s.layer, '', 'true']);
  assert.deepEqual([models.map(model => model.id), models.every(model => model.uri === MODEL_URI)], [['A', 'B', 'C', 'D'], true]);
  pass();
  const added = engine.widget.scene.primitives.added.length, wrong = [];
  const differ = (what, got, want) => {if (got !== want && wrong.length < 20) wrong.push(`${what}: ${got} against ${want}`);};
  for (const scenario of SCENARIOS) {
    assert.equal(s.scenario, scenario.id);
    s.toggle();
    for (let guard = 0; stage.playing && guard < 3000; guard++) {
      pass();
      const build = stage.build, at = `${scenario.id} ${build}`;
      differ(`${at} page build`, s.build, build);
      differ(`${at} caption`, title(s, 'player'), captionOf(scenario, build).text);
      differ(`${at} current mark`, s.live.markNodes[build].getAttribute('data-state'), 'current');
      differ(`${at} node card`, s.live.nodeName.textContent, NAMES[actingOf(scenario, build)]);
      // What the overlay shows is the data module's, and the story card stands only beside its anchor.
      for (const text of shownTexts(overlay.root)) if (/[가-힣]/.test(text)) differ(`${at} overlay word ${text}`, TEXTS.has(text), true);
      const card = stage.display.card;
      for (const item of overlay.nodes) {
        if (item.card && !item.cell.node.hidden) differ(`${at} card at ${item.id}`, !item.card.cell.node.hidden, Boolean(card && card.anchor === item.id));
      }
      differ(`${at} 미확인 노드`, overlay.nodes.find(item => item.id === 'X').cell.node.hidden, scenario.id !== 'a7');
    }
    assert.deepEqual([stage.playing, stage.story, s.live.play.getAttribute('title')], [false, lastStory(scenario), WORDS.replay], scenario.id);
    // 다음 단계 at 확인 opens the next scenario on 상황, paused.
    assert.equal(s.next(), scenario !== SCENARIOS.at(-1), scenario.id);
  }
  assert.deepEqual(wrong, []);
  assert.equal(sounds().filter(kind => kind === 'ntf.end').length, SCENARIOS.length, 'the end is heard once a scenario');
  assert.equal(engine.widget.scene.primitives.added.length, added, 'nothing is added to the scene while the stories play');
  s.destroy();
  assert.deepEqual([engine.widget.scene.preUpdate.count, engine.widget.scene.postRender.count], [0, 0]);
});

test('the whole viewer: a plate pressed reaches the node card and the ring, a drag of the globe gives the camera away, and leaving keeps the build', async () => {
  const {s, engine, pass, settle, order} = await wholePage();
  const stage = s.stage, overlay = stage.overlay;
  pass();
  // A plate on the globe: the page's node card turns to it and the stage rings it, until the next build.
  const c = overlay.nodes.find(item => item.id === 'C');
  c.plate.node.click();
  pass();
  assert.deepEqual([s.clicked, s.live.nodeName.textContent, stage.selected, c.plate.node.getAttribute('aria-pressed'), c.selected.node.hidden, s.panels.isOpen('satellite')],
    ['C', '위성 C', 'C', 'true', false, true]);
  assert.equal(s.next(), true);
  for (let guard = 0; stage.playing && guard < 400; guard++) pass();
  assert.deepEqual([s.build, stage.build, stage.story, s.clicked, stage.selected, s.live.nodeName.textContent, c.selected.node.hidden],
    [1, 1, buildRest(1), null, null, NAMES[actingOf(n1, 1)], true]);
  // A body picked on the globe does the same; a press on nothing lets it go.
  s.scene.options.onPick('B');
  assert.deepEqual([s.clicked, stage.selected], ['B', 'B']);
  s.scene.options.onPick(null);
  assert.deepEqual([s.clicked, stage.selected], [null, null]);
  // The person drags the globe and takes the camera; the view button gives it back to the director.
  engine.widget.canvas.dispatch('pointerdown', {type:'pointerdown', clientX:200, clientY:200});
  engine.widget.canvas.dispatch('pointermove', {type:'pointermove', clientX:230, clientY:200});
  assert.deepEqual([stage.following, s.viewButton.getAttribute('aria-pressed')], [false, 'false']);
  s.viewButton.click();
  assert.deepEqual([stage.following, s.viewButton.getAttribute('aria-pressed')], [true, 'true']);
  // 이전 단계 at 상황 opens the scenario before on its 확인, at rest.
  s.choose('a1');
  assert.equal(s.previous(), true);
  assert.deepEqual([s.scenario, s.build, stage.scenario.id, stage.story, stage.playing], ['n3', buildCount(scenarioById('n3')) - 1, 'n3', buildRest(5), false]);
  // Leaving destroys the stage before the scene and takes the overlay away; coming back shows the same build, paused.
  s.choose('a2', {build:3});
  pass();
  const widget = engine.widget;
  s.deactivate();
  assert.deepEqual([order, widget.scene.preUpdate.count, widget.scene.postRender.count, s.layer.children.length], [['stage', 'scene'], 0, 0, 0]);
  s.activate(); await settle();
  pass();
  assert.notEqual(engine.widget, widget);
  assert.deepEqual([s.scenario, s.build, s.stage.scenario.id, s.stage.build, s.stage.story, s.stage.playing], ['a2', 3, 'a2', 3, buildRest(3), false]);
  s.destroy();
});

// ---- the source and the sheet
test('the page loads the globe when wanted, imports nothing of another domain and keeps no store, clock or window', () => {
  assert.match(source, /import\('\/visualization\/orbit_scene\.js'\)/);
  assert.match(source, /import\('\.\/odt_scenario_stage\.js'\)/);
  assert.doesNotMatch(source, /\/uam\//);
  assert.doesNotMatch(source, /localStorage|sessionStorage|setInterval|setTimeout|requestAnimationFrame|fetch\(/);
  // The stage's own open() is its life cycle (spec 11.1); no window, dialog, pop-over or new tab is ever opened.
  assert.doesNotMatch(source.replace(/\bstage\.open\(\)/g, ''), /\.open\(/);
  assert.doesNotMatch(source, /showModal\(|popover|_blank|innerHTML/);
  const middleDot = String.fromCharCode(0xb7);
  assert.ok(!source.includes(middleDot) && !css.includes(middleDot), 'no middle dot');
  assert.ok(!source.includes('\r') && !css.includes('\r'), 'LF line endings');
  assert.ok(source.charCodeAt(0) !== 0xfeff && css.charCodeAt(0) !== 0xfeff, 'no BOM');
  // Its own Korean is one name for a screen reader; every word on screen is the data module's.
  const code = source.split('\n').map(line => line.replace(/\/\/.*$/, '')).join('\n');
  const korean = [...code.matchAll(/'([^'\n]*[가-힣][^'\n]*)'/g)].map(match => match[1]);
  assert.deepEqual(korean, ['범례']);
  // Icons only by name, all present in the shell's set.
  const icons = [...source.matchAll(/iconNode\(this\.document, '([a-z_]+)'/g)].map(match => match[1]);
  const named = [...source.matchAll(/iconButton\('([a-z_]+)'/g)].map(match => match[1]);
  const shell = readFileSync(new URL('../../../platform/web/shell/icons.js', import.meta.url), 'utf8');
  for (const name of [...icons, ...named, 'start', 'pause', 'list', 'satellite']) assert.match(shell, new RegExp(`\\b${name}:'`), name);
});

test('the sheet is the design system\'s tokens, scoped to the page, with motion only where it is wanted', () => {
  const sheet = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(sheet, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour of its own');
  assert.doesNotMatch(sheet, /animation|@keyframes|text-shadow|background-clip:text|gradient/);
  const eased = sheet.indexOf('@media(prefers-reduced-motion:no-preference){'), end = sheet.indexOf('}\n}', eased);
  assert.ok(eased > 0 && end > eased);
  assert.equal(sheet.slice(0, eased).includes('transition'), false);
  assert.equal(sheet.slice(end).includes('transition'), false, 'it eases only where motion is wanted');
  const used = new Set([...sheet.matchAll(/var\((--adt-[a-z0-9-]+)/g)].map(match => match[1]));
  const tokens = readFileSync(new URL('../../../platform/web/design_system/tokens.css', import.meta.url), 'utf8');
  assert.deepEqual([...used].filter(token => !tokens.includes(`${token}:`)), [], 'every token it names exists');
  for (const token of ['--adt-color-surface-float', '--adt-radius-panel', '--adt-radius-control', '--adt-color-focus', '--adt-blur', '--adt-color-track',
    '--adt-color-accent-soft', '--adt-color-surface-raised-hover']) assert.ok(used.has(token), token);
  // Type from the scale only (nothing under 11 px), radii from the four tokens only.
  for (const [, value] of sheet.matchAll(/font-size:([^;}]+)/g)) assert.match(value, /^var\(--adt-text-[a-z]+\)$/, value);
  for (const [, value] of sheet.matchAll(/border-radius:([^;}]+)/g)) assert.match(value, /^var\(--adt-radius-(tag|control|panel|pill)\)$/, value);
  // Every rule is the page's own: each selector names .osc-root.
  const selectors = [...sheet.matchAll(/([^{}]+)\{[^{}]*\}/g)].map(match => match[1].trim()).filter(text => !text.startsWith('@'));
  assert.ok(selectors.length > 60);
  assert.deepEqual(selectors.flatMap(text => text.split(/,(?![^()]*\))/)).map(text => text.trim().replace(/^@media[^{]*\{/, '').trim())
    .filter(text => text && !text.includes('.osc-root')), []);
  // The parts the build specification names.
  for (const rule of [/\.osc-root\{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden/,
    /\.osc-root:focus\{outline:none\}/, /\.osc-root :focus-visible\{outline:2px solid var\(--adt-color-focus\)/,
    /\.osc-root \.osc-body\{position:relative;flex:1;min-height:0/, /\.osc-root :is\(\.osc-scene,\.osc-layer\)\{position:absolute;inset:0\}/,
    /\.osc-root \.osc-layer\{pointer-events:none;z-index:10\}/, /\.osc-root \.osc-scene-state:empty\{display:none\}/,
    /\.osc-root \.osc-row\[aria-pressed=true\]\{background:var\(--adt-color-surface-raised-hover\);box-shadow:inset 2px 0 0 var\(--adt-color-accent\)\}/,
    /\.osc-root \.osc-mark__fill\{position:absolute;inset:0;transform-origin:left/, /\.osc-root \.osc-player__story\{display:none\}/,
    /\.osc-root\[data-narrow\] \.osc-player__story\{display:grid/, /\.osc-root \.osc-sw li\[data-lit\]/,
    /@media \(max-width:640px\)\{\n  \.osc-root \.osc-body:has\(>\.adt-docks \.adt-float:not\(\[hidden\]\)\) :is\(\.osc-scene,\.osc-layer\)\{bottom:calc\(var\(--osc-sheet,/,
    /html\[lang=en\] \.osc-root :is\(\.osc-step__lane,\.osc-step__title,\.osc-row__card,\.osc-sw__name\)\{white-space:normal;overflow-wrap:anywhere\}/])
    assert.match(sheet, rule);
  const rule = selector => sheet.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`))?.[1] ?? null;
  // A scenario's name is never cut: no source column beside it, and it wraps in both languages.
  assert.match(rule('.osc-root .osc-row'), /grid-template-columns:auto minmax\(0,1fr\);grid-template-areas:"no name" "card card";/);
  assert.match(rule('.osc-root .osc-row__name'), /white-space:normal;word-break:keep-all;overflow-wrap:anywhere/);
  assert.doesNotMatch(rule('.osc-root .osc-row__name'), /ellipsis|nowrap|overflow:hidden/);
  assert.doesNotMatch(sheet + source, /osc-row__source/);
  // The source line of the open block is body text, not a small grey note.
  assert.match(rule('.osc-root .osc-source'), /^font-size:var\(--adt-text-small\);color:var\(--adt-color-text-1\);/);
  // On a phone the marks take their own line under the three keys, each as wide as its word.
  const phone = sheet.slice(sheet.indexOf('@media (max-width:640px){'));
  for (const one of [/\n  \.osc-root \.osc-player__row\{flex-wrap:wrap\}/, /\n  \.osc-root \.osc-marks\{flex:1 0 100%;margin-left:0\}/,
    /\n  \.osc-root \.osc-mark\{flex:1 1 auto;height:44px\}/]) assert.match(phone, one);
  // On the light pill the legend's keys carry a dark halo of a token that holds 3:1 on white; the canvas colours stay.
  assert.match(sheet, /\n:root\[data-theme="light"\] \.osc-root \.osc-legend__mark\{filter:drop-shadow\(0 0 1px var\(--adt-color-text-2\)\) drop-shadow\(0 0 1px var\(--adt-color-text-2\)\)\}/);
  const light = tokens.slice(tokens.indexOf(':root[data-theme="light"]'));
  const halo = light.match(/--adt-color-text-2:#([0-9a-f]{6});/i)[1];
  const lum = hex => [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at], 0);
  assert.ok(1.05 / (lum(halo) + 0.05) >= 3, `#${halo} on white`);
  // The legend's marks in the canvas colours the page sets.
  for (const id of ['raw', 'copy', 'alert', 'forged']) assert.match(sheet, new RegExp(`\\[data-id=${id}\\]\\{background:var\\(--osc-c-${id}\\)`), id);
  assert.match(sheet, /\[data-kind=bead\]\{[^}]*background:var\(--osc-c-data\)/);
  assert.match(sheet, /\[data-id=unused\]\{[^}]*var\(--osc-c-link\)/);
});

test('every word the page can show is in the data module, and the counted head of the list is its own', () => {
  assert.ok(TEXTS.has('11종') && TEXTS.has('정상 3종') && TEXTS.has('비정상 8종'));
  for (const word of [WORDS.page, WORDS.list, WORDS.satellite, WORDS.player, WORDS.play, WORDS.pause, WORDS.replay, WORDS.previous, WORDS.next,
    WORDS.follow, WORDS.onboard, WORDS.watching, WORDS.acting, WORDS.software, WORDS.twin, ...Object.values(WORDS.status).filter(Boolean)]) assert.ok(TEXTS.has(word), word);
  for (const scenario of SCENARIOS) for (let build = 0; build < buildCount(scenario); build++) {
    const caption = captionOf(scenario, build), card = cardOf(scenario, build);
    for (const text of [caption.text, card.head, card.body, ...card.rows].filter(Boolean)) assert.ok(TEXTS.has(text), `${scenario.id} ${build} ${text}`);
  }
});
