import {browserResourceFile} from './web_resource_paths.mjs';
// VehicleTwin's flight simulation page (flight_sim_studio.js): the choice of mode, the steps and their one main
// action, the manual flight behind the full-screen loading, a flight test's setup and its run, and the small
// functions the pictures and graphs are drawn with.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement} from './fake_dom.mjs';

const web = name => browserResourceFile('/static/'+name);
const read = name => readFileSync(web(name), 'utf8');
const {FlightSimStudio} = await import(web('domains/uam/vehicle_vdt/flight_sim_studio.js').href);
const {TestSetup} = await import(web('domains/uam/vehicle_vdt/test_setup.js').href);
const {profileGeometry, drawProfile} = await import(web('domains/uam/vehicle_vdt/profile_diagram.js').href);
const {niceTicks} = await import(web('domains/uam/vehicle_vdt/series_plot.js').href);
const {graphCsv, comparisonCsv, fullTestFile} = await import(web('domains/uam/vehicle_vdt/result_exports.js').href);
const {duration, number, API} = await import(web('domains/uam/vehicle_vdt/ui_kit.js').href);
const {ICON_NAMES} = await import(web('shell/icons.js').href);

class Element extends FakeElement {
  matches(selector) {
    const match = selector.match(/^([a-z][a-z0-9]*)?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:=(.+))?\])?$/i);
    if (!match || selector.startsWith('#')) return super.matches(selector);
    const [, tag, classes, attribute, value] = match;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    const own = (this.attributes.class ?? '').split(/\s+/);
    if (classes && !classes.split('.').filter(Boolean).every(name => own.includes(name))) return false;
    if (attribute) return value === undefined ? attribute in this.attributes : this.attributes[attribute] === value.replace(/^"|"$/g, '');
    return Boolean(tag || classes);
  }
  addEventListener() {}
  removeEventListener() {}
  prepend(...nodes) {
    const fresh = nodes.filter(node => node && typeof node !== 'string');
    for (const node of fresh) {node.remove(); node.parent = this;}
    this.children.unshift(...fresh);
  }
  focus() {}
  showModal() {this.open = true;}
  close() {this.open = false; this.onclose?.();}
}

const PLAN = {transition_altitude_m: 50, hover_s: 6, height_shape: 'hold', height_change_m: 10, method: 'auto', pace: 'normal',
  cruise_altitude_m: 300, cruise_speed_mps: null, return_method: 'auto', arrival_altitude_m: 30};
const named = (...ids) => ids.map(id => ({id, name: id}));
const catalog = {
  models: [{id: 'kp2a_v04', name: 'KP-2A', preview_url: '/plane.jpg', controller: {gains: {damping: .95}, limits: {altitude_hold_gain_per_s: .65}}}],
  kfds_available: false,
  site: {vertiports: [{id: 'VP002', name: '잠실', role: 'origin'}, {id: 'VP004', name: '용산', role: 'destination'}, {id: 'VP001', name: '여의도', role: 'other'}],
    route: {length_m: 10468}},
  test: {
    plan: {transition_altitudes_m: [30, 50, 100], cruise_altitudes_m: [100, 300], arrival_altitudes_m: [30, 50], height_changes_m: [5, 10],
      hover_times_s: [3, 6], height_shapes: named('hold', 'climb', 'bump'), paces: named('slow', 'normal', 'fast'), methods: named('auto', 'pitch'),
      return_methods: named('auto', 'path'), cruise_speeds_mps: {kp2a_v04: [53, 59, 65]},
      presets: [{id: 'T5', name: 'T5', tip: '', reverse_tip: '', levels: ['low','low','low'], plan: {departure_procedure:'T5'}}], default: PLAN},
    wind: {kinds: named('steady', 'turbulence'), intensities: named('light', 'moderate'), speeds_mps: [0, 6],
      default: {speed_mps: 0, from_deg: 270, kind: 'steady', intensity: 'moderate', seed: 0}},
    record: {columns: [], groups: [], stages: [{id: 'route_cruise', name: '순항'}], metric_groups: []},
  },
};
const model = {model: 'kp2a_v04', package: '1.0.0', name: 'KP-2A', fields: {mass: {value: 10}, area: {label: '날개 면적', value: 1, unit: 'm²'}},
  files: {airframe: 'plane.xml', motor: 'motor.xml', propeller: 'prop.xml', battery: 'battery.xml'}, sensors: [], span_m: 2, chord_m: .2,
  aerodb: {name: 'KP-2A', coefficients: {CL: {rows: [], columns: [], values: [[.4]]}}}, equipment: {}, inverter: 'inv', inertia_kg_m2: {}};

function page(answers = {}) {
  const asked = [], timers = [];
  const document = {createElement: tag => new Element(tag), head: new Element('head'), activeElement: null, createTextNode: text => text};
  const reply = (path, init) => {
    asked.push([init?.method ?? 'GET', path, init?.body ? JSON.parse(init.body) : undefined]);
    const key = (init?.method ?? 'GET') + ' ' + path.replace(/\?.*$/, '');
    if (key in answers) return typeof answers[key] === 'function' ? answers[key]() : answers[key];
    if (path === '/config') return catalog;
    if (path.startsWith('/models/')) return model;
    if (path === '/preview') return {aero_name: 'KP-2A', revision: 'a'.repeat(64)};
    if (path === '/tests') return {tests: []};
    if (path.startsWith('/controllers')) return {controllers: [], options: null};
    throw new Error('unexpected request ' + key);
  };
  const window = {
    fetch: async (url, init) => {const data = reply(url.replace(API, ''), init); return {ok: true, status: 200, json: async () => data};},
    AbortController, URL, localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    setTimeout: fn => {timers.push(fn); return timers.length;}, clearTimeout() {},
  };
  const host = new Element('div');
  const frame = host.studioFrame = {views: new Element('div'), tools: new Element('div'), scene() {}};
  const loading = {said: [], show(text,options) {this.said.push(['show', text]);this.options=options;}, say(text) {this.said.push(['say', text]);}, hide() {this.said.push(['hide']);}};
  return {document, window, host, frame, loading, asked, timers};
}
const words = node => node.querySelectorAll('button').map(button => button.textContent);
const settle = () => new Promise(resolve => setImmediate(resolve));
// The fake keeps data attributes apart from the others: a choice is found by its key.
const choice = (root, key) => [...root.walk()].find(node => node.dataset.key === key) ?? null;

test('the simulation opens on the choice of mode and keeps the model desk under its steps and one main action', async () => {
  const {document, window, host, frame, loading, asked} = page();
  const studio = await new FlightSimStudio({document, window, host, loading, openFlight: async () => null}).start();
  assert.equal(studio.view, 'mode');
  assert.equal(studio.root.dataset.view, 'mode');
  assert.equal(studio.root.getAttribute('aria-label'), '비행 시뮬레이션', 'read aloud under the name it has in the side bar');
  assert.deepEqual(studio.pane.querySelectorAll('button.fs-mode').map(card => card.dataset.mode), ['manual', 'auto']);
  // One frame: the steps beside the page's name, the actions at the bar's end; nothing of either in the page.
  assert.deepEqual(frame.views.children, [studio.steps]);
  assert.deepEqual(frame.tools.children, [studio.actions]);
  assert.deepEqual(studio.actions.children, []);
  assert.equal(studio.modelHost.querySelector('.vdt-card'), null, 'no hidden model editor on the mode page');
  assert.equal(asked.some(([,path]) => path === '/preview' || path.startsWith('/controllers')), false);
  // The tests have one place, 검증 비행 of 설계: their card leads there.
  const heard = [];
  Object.assign(window, {sessionStorage: {setItem() {}}, CustomEvent: class {constructor(type, init) {Object.assign(this, {type}, init);}},
    dispatchEvent(event) {heard.push(event.detail); return false;}});
  studio.pane.querySelectorAll('button.fs-mode')[1].click();
  assert.deepEqual([heard, studio.view], [[{target: 'test', id: 'KP2A'}], 'mode']);
  studio.pane.querySelector('button.fs-mode').click();
  assert.equal(studio.view, 'model');
  assert.deepEqual([studio.modelHost.hidden, studio.pane.hidden], [false, true]);
  assert.deepEqual(words(studio.actions), ['비행 화면 열기']);
  assert.deepEqual(studio.steps.querySelectorAll('.fs-step__word').map(node => node.textContent), ['자유 비행', '기체 설정', '비행']);
  assert.equal(studio.steps.querySelector('button[aria-current=step]').textContent, '2기체 설정');
  // The aircraft stays visible while one component is inspected. Inactive sections need neither plots nor queries.
  const overview=studio.modelHost.querySelector('.vdt-overview');
  assert.ok(overview);assert.equal(studio.models.section,'overview');
  assert.match(overview.textContent,/기본 설정/);
  assert.equal(overview.querySelectorAll('button.vdt-overview__entry').length,7);
  assert.equal(studio.models.plot,null);
  assert.equal(asked.some(([,path])=>path==='/preview'||path.startsWith('/controllers')),false);
  overview.querySelector('.vdt-overview__entry').click();
  assert.equal(studio.models.section,'aero');
  const sections = studio.modelHost.querySelectorAll('.vdt-section');
  assert.deepEqual(sections.map(b => b.dataset.section), ['aero', 'airframe', 'motor', 'propeller', 'battery', 'dynamics', 'controller']);
  const aircraft = studio.modelHost.querySelector('.vdt-aircraft');
  const open = button => {
    button.click();
    assert.equal(studio.modelHost.querySelector('.vdt-aircraft'), aircraft);
    assert.equal(studio.modelHost.querySelectorAll('section.vdt-card').length, 1);
    assert.equal(studio.modelHost.querySelector('section.vdt-card').dataset.section, button.dataset.section);
    assert.deepEqual(sections.filter(b => b.getAttribute('aria-pressed') === 'true'), [button]);
    return studio.modelHost.querySelector('.vdt-section-title').textContent;
  };
  assert.deepEqual(sections.slice(0, 6).map(open), ['공력', '질량 특성', '모터와 인버터', '프로펠러', '배터리', '비행 동역학 및 센서']);
  // The aircraft is chosen from the ones shown, and the store names the package's own configuration as the one in use.
  assert.deepEqual(studio.modelHost.querySelector('.vdt-pick').querySelectorAll('button').map(button => [button.textContent, button.attributes['aria-pressed']]), [['KP-2A', 'true']]);
  assert.deepEqual(studio.modelHost.querySelectorAll('.vdt-lib__pick').map(row => [row.textContent, row.attributes['aria-pressed']]), [['기본 설정', 'true']]);
  // The flight model's loop carries module names in its boxes and the data on its arrows.
  assert.deepEqual(studio.modelHost.querySelectorAll('.vdt-loop__box').map(box => box.textContent), ['제어기', '구동기', '6자유도 강체 적분', '힘과 모멘트']);
  assert.equal(studio.modelHost.querySelectorAll('.vdt-loop__words').length, 4);
  assert.equal(asked.some(([,path]) => path.startsWith('/controllers')), false);
  assert.equal(open(sections[6]), '제어기');
  await settle();
  assert.equal(asked.filter(([,path]) => path.startsWith('/controllers')).length, 1);
  // Back at the first step the other way is chosen: five steps, and the next one is the main action.
  studio.steps.querySelector('button.fs-step').click();
  assert.equal(studio.view, 'mode');
  studio.choose('auto');
  assert.deepEqual(studio.steps.querySelectorAll('.fs-step__word').map(node => node.textContent), ['조건별 시험', '기체 설정', '시험 조건', '실행', '결과']);
  assert.deepEqual(words(studio.actions), ['시험 조건']);
  studio.destroy();
  assert.deepEqual([frame.views.children.length, frame.tools.children.length], [0, 0]);
});

test('an auto plan changes the selected phase and condition without rebuilding the sidebar or rechecking the model', async () => {
  const {document, window, host, asked} = page();
  const studio = await new FlightSimStudio({document, window, host}).start();
  studio.choose('auto'); studio.show('test');
  await settle();
  const setup = studio.testSetup, rows = studio.pane.querySelector('.fs-conditions');
  const controller = studio.pane.querySelector('select[aria-label="제어기"]');
  const first = asked.length;
  assert.equal(setup.activePart, 'cruise');
  const parts = () => studio.pane.querySelectorAll('.fs-part');
  const tabs = () => studio.pane.querySelectorAll('.fs-phase');
  for (let i = 0; i < 5; i++) {
    tabs()[i].click();
    assert.deepEqual(parts().map(part => !part.hidden), [0,1,2,3,4].map(j => j === i));
    assert.equal(tabs()[i].getAttribute('aria-pressed'), 'true');
  }
  choice(studio.pane, 'arrival_altitude_m').querySelector('.fs-many').click();
  assert.equal(parts()[4].hidden, false);
  const wind = studio.pane.querySelector('.fs-wind-switch');
  wind.click();
  assert.equal(studio.pane.querySelector('.fs-test__wind').hidden, false);
  const change = choice(studio.pane, 'wind.kind').querySelector('select');
  change.value = 'turbulence'; change.onchange();
  assert.ok(choice(studio.pane, 'wind.intensity'));
  assert.equal(studio.pane.querySelector('.fs-conditions'), rows);
  setup.addButton.click();
  assert.equal(studio.pane.querySelector('select[aria-label="제어기"]'),controller);
  await settle();
  assert.equal(first, asked.length);
  studio.destroy();
});

test('a flight begun in 비행 시뮬레이션 goes straight into the room with the kept configurations at hand', async () => {
  const cfg = {...catalog, models: [{...catalog.models[0], exteriors: [{exterior: 'wheels', name: 'KP2A'}, {exterior: 'skid', name: 'KP2A-SKID'}]}]};
  const {document, window, host, loading} = page({'GET /config': cfg});
  let given, configure = 'not asked', fail = false;
  const studio = await new FlightSimStudio({document, window, host, loading, openFlight: async (stage, prepared, onConfigure) => {
    given = prepared; configure = onConfigure;
    return {prepare: async () => {if (fail) throw new Error('load failed');}, destroy() {}};
  }}).start();
  studio.models.setups = () => [{name: '', setup: {model: 'kp2a_v04'}}, {name: '경량', setup: {model: 'kp2a_v04', mass_kg: 9}}];
  assert.ok(studio.configureFlight({mode: 'manual', id: 'kp2a_v04', exterior: 'skid', start: true}));
  // No page of settings in between, and none to go back to from the menu of the room.
  assert.equal(studio.view, 'ready');
  assert.equal(studio.pane.querySelectorAll('.fs-step').length, 0);
  await settle(); await settle();
  assert.equal(studio.view, 'flight');
  assert.equal(configure, null);
  assert.deepEqual([given.exterior, given.setups.map(row => row.name), given.setupName, typeof given.preview], ['skid', ['', '경량'], '', 'function']);
  // What failed can be opened again from the page that stands there.
  studio.leaveFlight(); studio.show('ready'); fail = true;
  await studio.startManual();
  assert.deepEqual([studio.view, studio.models.status.textContent], ['ready', 'load failed']);
  assert.deepEqual(words(studio.actions).at(-1), '비행 화면 열기');
  studio.destroy();
});

test('late controller data cannot replace the newer selection or wake a suspended tuning', async () => {
  const delayed = Promise.withResolvers();
  let calls = 0;
  const options = {segments:[{id:'hover', name:'호버'}], winds:[{id:'calm', name:'무풍'}], efforts:[{id:'standard', name:'표준', evaluations:7}],
    default:{segments:['hover'], winds:['calm'], effort:'standard'}};
  const {document, window, host, timers} = page({
    'GET /controllers': () => ++calls === 1 ? delayed.promise : {controllers:[{id:'second', name:'Current'}], options},
    'POST /controllers/tune': {id:'job'},
    'GET /controllers/tune/job': {status:'running', progress:0},
  });
  const studio = await new FlightSimStudio({document, window, host}).start();
  studio.choose('manual');
  const panel = studio.controllerPanel;
  const old = panel.load();
  await settle();
  const next = await panel.load();
  assert.equal(next[0].id, 'second');
  delayed.resolve({controllers:[{id:'first', name:'Stale'}]});
  await old;
  assert.equal(panel.list[0].id, 'second');
  // The tuning stands on the page itself, beside the gains. Nothing is asked in a window over it.
  const card = panel.tuning();
  assert.equal(card.tagName, 'SECTION');
  let resume;
  document.hidden = true;
  document.addEventListener = (_, callback) => {resume = callback;};
  await panel.tune({});
  assert.equal(timers.length, 0);
  document.hidden = false;
  await resume();
  assert.equal(timers.length, 1);
  studio.deactivate();
  await timers[0]();
  assert.equal(timers.length, 1);
  studio.destroy();
});

test('a tuning goes on while the page is away and is found again on the way back, also from another desk of the tab', async () => {
  const options = {segments:[{id:'hover', name:'호버'}], winds:[{id:'calm', name:'무풍'}], efforts:[{id:'standard', name:'표준'}],
    default:{segments:['hover'], winds:['calm'], effort:'standard'}};
  let now = {status:'running', stage:'search', stage_name:'탐색', generation:1, generations:5, share:.3};
  const begun = Promise.withResolvers();
  const {document, window, host, asked, timers} = page({
    'GET /controllers': {controllers:[{id:'C1', name:'시험', score:{improvement_pct:12}}], options},
    'POST /controllers/tune': () => begun.promise, 'GET /controllers/tune/job': () => now, 'POST /controllers/tune/job/stop': {},
  });
  const kept = new Map();
  window.sessionStorage = {getItem:key => kept.get(key) ?? null, setItem:(key, value) => kept.set(key, value), removeItem:key => kept.delete(key)};
  const desk = async () => {
    const studio = await new FlightSimStudio({document, window, host}).start();
    studio.choose('manual'); await studio.controllerPanel.load();
    return studio;
  };
  const studio = await desk(), card = desk => desk.controllerPanel.tuning().textContent;
  assert.match(card(studio), /튜닝 시작/);
  // Left before the server has answered, and again while it tunes.
  const pressed = studio.controllerPanel.tune({});
  studio.deactivate(); begun.resolve({id:'job'}); await pressed;
  for (const _ of [1, 2]) {
    studio.activate(); card(studio); await settle();
    assert.match(card(studio), /제어기 튜닝 중.*2 \/ 5세대/);
    studio.deactivate();
  }
  studio.activate();
  [...studio.controllerPanel.tuning().walk()].find(node => node.tagName === 'BUTTON' && node.textContent === '중단').click(); await settle();
  assert.ok(asked.some(([method, path]) => method === 'POST' && path === '/controllers/tune/job/stop'));
  studio.destroy();
  const next = await desk();
  assert.match(card(next), /제어기 튜닝 중/);
  now = {status:'done', name:'시험 튜닝', controller:'C1'};
  next.deactivate(); next.activate(); card(next); await settle(); await settle();
  assert.match(card(next), /시험 튜닝.*이 제어기 사용/, 'what it found while nobody looked');
  assert.deepEqual([kept.size, asked.filter(([method]) => method === 'POST').map(([, path]) => path).filter(path => path.endsWith('/tune'))], [0, ['/controllers/tune']]);
  next.destroy();
});

test('one controller is chosen for an aircraft, whichever of the two open desks it was chosen on', async () => {
  const kept = new Map(), localStorage = {getItem:key => kept.get(key) ?? null, setItem:(key, value) => kept.set(key, value), removeItem:key => kept.delete(key)};
  const desk = async () => {
    const {document, window, host} = page({'GET /controllers': {controllers:[{id:'C1', name:'첫째', matches:true}, {id:'C2', name:'둘째', matches:true}], options:null}});
    return new FlightSimStudio({document, window:Object.assign(window, {localStorage}), host}).start();
  };
  const design = await desk(), room = await desk();
  assert.deepEqual([design.controllerFor(), room.controllerFor()], [null, null]);
  design.useController('kp2a_v04', 'C1');
  assert.equal(room.controllerFor(), 'C1');
  // 시험 조건 chooses it for the flights by hand as well.
  room.choose('auto'); room.show('test'); await settle(); await settle();
  const select = [...room.pane.walk()].find(node => node.tagName === 'SELECT' && node.getAttribute('aria-label') === '제어기');
  assert.equal(select.value, 'C1');
  select.value = 'C2'; select.onchange();
  assert.equal(design.controllerFor(), 'C2');
  room.useController('kp2a_v04', null);
  assert.equal(design.controllerFor(), null);
  design.destroy(); room.destroy();
});

test('a donor AeroDB keeps the airframe until the pilot chooses the other aircraft', async () => {
  // Any second aircraft the desk offers (kp2c_v21 itself is retired from the list, single_flight_aircraft.js).
  const small = 'kp2b_v23';
  const models = [{...catalog.models[0], test_destinations: ['VP004']},
    {...catalog.models[0], id: small, name: 'KP-2C', test_destinations: ['VP009', 'VP017', 'VP004']}];
  const routes = Object.fromEntries([['VP004', '용산', 13359], ['VP009', '성수', 4205], ['VP017', '수서', 3637]]
    .map(([destination, destination_name, length_m]) => [destination, {origin_name: '잠실', destination_name, length_m, via: []}]));
  const range = {name: 'KP-2C 절전 비행', plan: {transition_altitude_m: 30, cruise_speed_mps: 20}};
  const plan = {...catalog.test.plan, cruise_speeds_mps: {...catalog.test.plan.cruise_speeds_mps, [small]: [20, 22, 24]},
    model_presets: {[small]: [range]}};
  const {document, window, host, loading} = page({
    'GET /config': {...catalog, models, test: {...catalog.test, plan, routes}},
    ['GET /models/' + small]: {...model, model: small, name: 'KP-2C', aerodb: {...model.aerodb, name: 'KP-2C'}},
  });
  const studio = await new FlightSimStudio({document, window, host, loading, openFlight: async () => null}).start();
  studio.choose('auto');
  studio.modelHost.querySelector('.vdt-overview__entry').click();
  assert.equal(studio.models.section,'aero');
  await studio.models.swapDb(small);
  assert.equal(studio.model, 'kp2a_v04');
  assert.equal(studio.models.setup.aero, small);
  studio.show('test');
  assert.ok(!words(studio.pane).includes(range.name));
  assert.equal(studio.testSetup.request().destination, 'VP004');
  studio.show('model');
  studio.modelHost.querySelectorAll('button').find(button => button.textContent === 'KP-2C 기체로 전환').click();
  assert.equal(studio.model, small);
  studio.show('test');
  const setup = studio.testSetup;
  assert.equal(setup.request().destination, 'VP009');
  assert.equal(setup.routeNames.destination, '성수');
  const duration = setup.flightSeconds(setup.selected);
  const picker = studio.pane.querySelector('select[aria-label="시험 목적지"]');
  picker.value = 'VP017'; picker.onchange();
  assert.equal(setup.request().destination, 'VP017');
  assert.equal(setup.routeNames.destination, '수서');
  assert.ok(setup.flightSeconds(setup.selected) < duration);
  studio.testSetup.wind.speed_mps = 6;
  studio.pane.querySelectorAll('button').find(button => button.textContent === range.name).click();
  const condition = studio.testSetup.request().conditions[0];
  assert.equal(condition.plan.transition_altitude_m, 30);
  assert.equal(condition.plan.cruise_speed_mps, 20);
  assert.equal(condition.wind.speed_mps, 6);
  assert.equal(setup.request().destination, 'VP017', 'applying an altitude and speed preset keeps the chosen destination');
  studio.destroy();
});

test('the manual flight opens behind the full-screen loading and the page comes back when it fails or is left', async () => {
  const {document, window, host, frame, loading} = page();
  let started, ready, destroyed = 0, given, configure;
  const studio = await new FlightSimStudio({document, window, host, loading, openFlight: async (stage, prepared, onConfigure) => {
    configure=onConfigure;
    given = prepared;
    stage.studioFrame.views.append(new Element('nav'));
    stage.studioFrame.tools.append(new Element('aside'));
    return {prepare(progress) {progress(.95); started.resolve(); return ready.promise;}, destroy() {destroyed++;}};
  }}).start();
  studio.choose('manual');
  for (const fail of [true, false]) {
    started = Promise.withResolvers(); ready = Promise.withResolvers();
    loading.said.length = 0;
    const entry = studio.startManual();
    assert.equal(loading.said[0]?.[0],'show','show loading before the preview request settles');
    await started.promise;
    assert.deepEqual(loading.said, [['show', '비행 시뮬레이션 준비 중…'], ['say', '비행 시뮬레이션 준비 중… 95%']]);
    assert.equal(studio.actions.querySelector('button').disabled, true, 'no second start while one is opening');
    assert.equal(frame.tools.querySelector('aside'), null, 'the flight keeps its bar to itself until it is in');
    assert.deepEqual(Object.keys(given).sort(), ['catalog', 'controller', 'flightUrl', 'receipt', 'setup']);
    assert.equal(given.flightUrl, API + '/flight');
    if (fail) ready.reject(new Error('load failed')); else ready.resolve();
    await entry;
    assert.deepEqual(loading.said.at(-1), ['hide']);
    if (fail) {
      assert.equal(studio.models.status.textContent, 'load failed');
      assert.equal(studio.view, 'model');
    } else {
      assert.equal(studio.view, 'flight');
      assert.equal(studio.root.hidden, true);
      assert.ok(frame.tools.querySelector('aside') && frame.views.querySelector('nav'));
      // Only the frame carries a back arrow. Setup is an explicit aircraft menu action.
      assert.deepEqual(words(studio.steps), []);
      assert.deepEqual(studio.actions.children, []);
      configure();
      assert.equal(studio.view, 'model');
    }
    assert.equal(studio.root.hidden, false);
    assert.equal(frame.tools.querySelector('aside'), null);
    assert.equal(studio.actions.querySelector('button').disabled, false);
  }
  assert.equal(destroyed, 2);
  // Leaving the page while Cesium is still preparing must dispose the scene and unlock the desk.
  started = Promise.withResolvers(); ready = Promise.withResolvers();
  const pending = studio.startManual();
  await started.promise;
  studio.deactivate();
  assert.equal(studio.stage, null);
  assert.equal(destroyed, 3);
  studio.activate();
  ready.resolve();
  await pending;
  assert.equal(studio.view, 'model');
  assert.equal(studio.models.content.inert, false);
  assert.equal(studio.actions.querySelector('button').disabled, false);
  studio.destroy();
});

test('a hidden test pauses its status requests and an old response cannot replace the current screen', async () => {
  const first = Promise.withResolvers(), id = 'T20261203-000000-0000';
  const running = {id, status:'running', name:'시험', cases:[], progress:{share:.5, done:0, total:1, stages:{}}};
  let requests = 0;
  const {document, window, host, timers} = page({['GET /tests/' + id]: () => ++requests === 1 ? first.promise : running});
  const events = new Map();
  document.addEventListener = (type, handler) => events.set(type, handler);
  document.removeEventListener = type => events.delete(type);
  const studio = await new FlightSimStudio({document, window, host}).start();
  studio.choose('auto');
  studio.testId = id;
  studio.show('run');
  studio.poll();
  await settle();
  const {signal} = studio.pollRequest;
  function hide(hidden) {
    document.hidden = hidden;
    events.get('visibilitychange')();
  }
  hide(true);
  assert.equal(signal.aborted, true);
  first.resolve({...running, status:'done'});
  await settle();
  assert.equal(studio.view, 'run');
  assert.equal(requests, 1);
  hide(false);
  await settle();
  assert.equal(requests, 2);
  assert.equal(timers.length, 1);
  hide(true);
  await timers[0]();
  assert.equal(requests, 2);
  studio.destroy();
  assert.equal(events.has('visibilitychange'), false);
});

test('a flight test counts every combination, asks the server for what was set up and follows it to its results', async () => {
  const cases = [0, 1].map(index => ({index, label: '조건 ' + index, status: index === 0 ? 'running' : 'pending'}));
  let polls = 0;
  const {document, window, host, loading, asked, timers} = page({
    'POST /tests': {id: 'T20261203-000000-0000', mode: 'data', status: 'running', cases, name: '시험'},
    'GET /tests/T20261203-000000-0000': () => polls++ === 0
      ? {id: 'T20261203-000000-0000', name: '시험', status: 'running', cases, progress: {share: .5, done: 0, total: 2, eta_s: 95, stages: {0: 'route_cruise'}}}
      : {id: 'T20261203-000000-0000', name: '시험', status: 'done', model: 'kp2a_v04', receipt: {aero_name: 'KP-2A'}, controller: null, vary: {},
        cases: cases.map(item => ({...item, status: 'done', outcome: 'passed', metrics: {}}))},
  });
  const studio = await new FlightSimStudio({document, window, host, loading, openFlight: async () => null}).start();
  studio.choose('auto');
  studio.show('test');
  const setup = studio.testSetup;
  assert.equal(setup.plan.cruise_speed_mps, 59, "the aircraft's own cruise speed to begin with");
  assert.equal(setup.total(), 1);
  assert.equal(studio.testMeta.textContent, '시험 1건', 'some seconds of calculation are not announced');
  assert.deepEqual(words(studio.actions), ['시험 시작']);
  // The route is named from the site; the plan's parts stand under the profile.
  assert.deepEqual(studio.pane.querySelectorAll('.fs-part').map(part => part.querySelector('h3').textContent), ['수직 이륙', '순항 전환', '순항', '착륙 전환', '수직 착륙']);
  assert.equal(studio.pane.querySelector('.fs-route').textContent, '잠실용산10.5 km');
  assert.equal(choice(studio.pane, 'height_change_m'), null, 'no amount to choose while the height is held');
  // A choice switched to several values multiplies the cases; so do the repeats.
  setup.vary.set('height_shape', ['hold', 'bump']);
  setup.vary.set('wind.speed_mps', [0, 6]);
  setup.selected.repeats = 3;
  setup.repaint();
  assert.equal(setup.total(), 12);
  assert.match(studio.testMeta.textContent, /^시험 12건/);
  assert.ok(choice(studio.pane, 'height_change_m'));
  assert.equal(choice(studio.pane, 'height_shape').dataset.several, 'true');
  const body = setup.request();
  assert.deepEqual(body.conditions[0].vary, {height_shape: ['hold', 'bump'], 'wind.speed_mps': [0, 6]});
  assert.deepEqual([body.conditions[0].repeats, body.mode, body.conditions[0].plan.cruise_speed_mps, body.powertrain], [3, 'data', 59, 'python']);
  // A named conversion changes only the departure procedure, even in a repeated wind/pace test.
  setup.vary.set('pace', ['slow', 'fast']);
  const procedure = choice(studio.pane, 'departure_procedure').querySelector('select');
  procedure.value = 'T5'; procedure.onchange();
  assert.deepEqual([setup.plan.departure_procedure, setup.plan.pace, setup.vary.has('pace'), setup.vary.has('height_shape')],
    ['T5', 'normal', true, true]);
  await studio.startTest();
  const sent = asked.find(([method, path]) => method === 'POST' && path === '/tests')[2];
  assert.deepEqual([sent.model, sent.controller, sent.conditions[0].repeats, sent.setup.model], ['kp2a_v04', null, 3, 'kp2a_v04']);
  assert.equal(studio.view, 'run');
  await settle();
  assert.equal(studio.pane.querySelector('.adt-loader__label').textContent, '시험, 0 / 2건 완료');
  assert.equal(studio.pane.querySelector('.fs-run__eta').textContent, '남은 시간 약 1분 35초');
  assert.deepEqual(studio.pane.querySelectorAll('.fs-run__state').map(node => node.textContent), ['순항', '대기']);
  assert.deepEqual(words(studio.actions), ['중단']);
  // The next look finds it finished: the results take the page.
  timers.at(-1)();
  await settle(); await settle();
  assert.equal(studio.view, 'results');
  assert.deepEqual(words(studio.actions), ['새 시험']);
  studio.destroy();
});

test('test conditions can be edited, repeated and removed independently', async () => {
  const {document, window, host} = page();
  const studio = await new FlightSimStudio({document, window, host}).start();
  studio.choose('auto'); studio.show('test');
  const setup = studio.testSetup;
  const rows = () => studio.pane.querySelectorAll('.fs-condition');
  const first = setup.selected;
  first.vary.set('hover_s', [3, 6]);
  setup.addButton.click();
  const second = setup.selected;
  assert.notEqual(first.vary.get('hover_s'), second.vary.get('hover_s'));
  const change = (node, value) => {node.value = value; node.onchange();};
  change(choice(studio.pane, 'cruise_altitude_m').querySelector('select'), '100');
  change(rows()[1].querySelector('input'), '3');
  change(rows()[0].querySelector('input'), '2');
  rows()[0].querySelector('button').click();
  assert.equal(setup.plan.cruise_altitude_m, 300);
  assert.equal(studio.pane.querySelectorAll('.fs-condition__pick')[0].getAttribute('aria-pressed'), 'true');
  assert.deepEqual(setup.request().conditions.map(row => [row.plan.cruise_altitude_m, row.repeats]), [[300, 2], [100, 3]]);
  assert.equal(setup.total(), 10);
  studio.show('model'); studio.show('test');
  assert.equal(setup.total(), 10);
  first.vary.set('wind.speed_mps', [0, 6]); first.vary.set('height_shape', ['hold', 'climb', 'bump']);
  change(rows()[0].querySelector('input'), '99');
  assert.equal(studio.startButton.disabled, true);
  setup.rowNodes.get(first).remove.click();
  assert.equal(setup.total(), 6);
  assert.equal(studio.startButton.disabled, false);
  setup.rowNodes.get(second).remove.click();
  assert.equal(setup.total(), 0); assert.equal(studio.startButton.disabled, true);
  setup.addButton.click();
  assert.equal(setup.total(), 1); assert.equal(studio.startButton.disabled, false);
  studio.destroy();
});

test('completed execution can be revisited from any automatic step without starting, stopping or polling a flight', async () => {
  const record = {id:'saved', name:'저장 시험', status:'done', model:'kp2a_v04', receipt:{aero_name:'KP-2A'},
    cases:[{index:0, label:'기록 1',status:'done',outcome:'passed',metrics:{}}]};
  const {document,window,host,timers,asked} = page({'GET /tests/saved':record});
  const studio = await new FlightSimStudio({document,window,host}).start();
  studio.mode = 'auto'; studio.testId = 'saved'; studio.show('results');
  await settle();
  const visit = index => {const step = studio.steps.querySelectorAll('.fs-step')[index]; assert.equal(step.disabled,false); step.click();};
  const timerCount = timers.length;
  for (const id of [3,1,3,2,4,0,3]) {
    visit(id); await settle();
    assert.equal(studio.view,['mode','model','test','run','results'][id]);
    if (id === 3) {
      assert.equal(studio.pane.querySelector('.fs-results'),null);
      assert.equal(studio.pane.querySelector('.fs-run__state').textContent,'통과');
      assert.equal(studio.pane.querySelector('.fs-meter').getAttribute('aria-valuenow'),'100');
      assert.deepEqual(words(studio.actions),['결과 보기']);
    }
  }
  assert.equal(timers.length,timerCount);
  assert.equal(asked.filter(([method,path]) => method === 'POST' && path.startsWith('/tests')).length,0);
  studio.destroy();
});

test('typed heights and speeds reach the plan and sweeps, and invalid drafts block the batch across rows and tabs', async () => {
  const modelRanges = {cruise_altitude_m:[15,700], transition_altitude_m:[15,700], arrival_altitude_m:[15,700],
    height_change_m:[0,685], hover_s:[0,3600], cruise_speed_mps:[42,71]};
  const plan = {...catalog.test.plan, numeric_ranges:{kp2a_v04:modelRanges}};
  const {document,window,host} = page({'GET /config':{...catalog,test:{...catalog.test,plan}}});
  const studio = await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto'); studio.show('test');
  const setup = studio.testSetup, field = key => choice(studio.pane,key);
  const input = (key,value) => {const n=field(key).querySelector('input');n.value=value;n.oninput();return n;};
  input('transition_altitude_m','47.5'); input('cruise_altitude_m','237.5'); input('cruise_speed_mps','57.25');
  input('arrival_altitude_m','35.5'); input('hover_s','4.5');
  studio.show('model'); setup.modelChanged(); studio.show('test');
  assert.equal(field('cruise_speed_mps').querySelector('input').value,'57.25');
  assert.ok(field('cruise_speed_mps').querySelector('datalist'));
  const first=setup.selected;
  field('cruise_speed_mps').querySelector('.fs-many').click();
  input('cruise_speed_mps','57.25, 60.75');
  assert.deepEqual(setup.request().conditions[0].vary.cruise_speed_mps,[57.25,60.75]);
  field('cruise_speed_mps').querySelectorAll('.fs-chip').find(b=>b.dataset.value==='59').click();
  assert.deepEqual(first.vary.get('cruise_speed_mps'),[57.25,60.75,59]);
  setup.addButton.click();
  for (const wrong of ['', '57,', '57, 57.0', '0x38', '72', 'Infinity', Array.from({length:13},(_,i)=>43+i).join(',')]) {
    assert.equal(input('cruise_speed_mps',wrong).getAttribute('aria-invalid'),'true');
    assert.equal(setup.canStart(),false);
  }
  input('cruise_speed_mps','70, 80');
  const second=setup.selected;
  setup.rowNodes.get(first).name.parent.click();
  assert.equal(studio.startButton.disabled,true);
  studio.show('model'); studio.show('test');
  setup.rowNodes.get(second).name.parent.click();
  assert.equal(field('cruise_speed_mps').querySelector('input').value,'70, 80');
  input('cruise_speed_mps','58.25');
  assert.equal(setup.canStart(),true);
  const sent=setup.request().conditions[1];
  assert.deepEqual([sent.plan.transition_altitude_m,sent.plan.cruise_altitude_m,sent.plan.cruise_speed_mps,sent.plan.arrival_altitude_m,sent.plan.hover_s],
    [47.5,237.5,58.25,35.5,4.5]);
  studio.destroy();
});

test('each condition card exposes its wind, cruise and procedures, including every value of a sweep', async () => {
  const wind = {...catalog.test.wind, speeds_mps: [0, 6, 15],
    kinds: [{id: 'steady', name: '일정풍'}, {id: 'turbulence', name: '난류'}],
    intensities: [{id: 'moderate', name: '보통'}, {id: 'severe', name: '강함'}]};
  const {document, window, host} = page({'GET /config': {...catalog, test: {...catalog.test, wind}}});
  const studio = await new FlightSimStudio({document, window, host}).start();
  studio.choose('auto'); studio.show('test');
  const setup = studio.testSetup;
  const cards = () => studio.pane.querySelectorAll('.fs-condition');
  const textIn = (row, selector) => cards()[row].querySelector(selector).textContent;
  const change = (key, value) => {
    const select = choice(studio.pane, key).querySelector('select');
    select.value = String(value); select.onchange();
  };
  assert.equal(textIn(0, '.fs-condition__speed'), '0');
  assert.match(textIn(0, '.fs-condition__wind'), /0 m\/s무풍/);
  assert.match(textIn(0, '.fs-condition__cruise'), /고도300 m속도59 m\/s/);
  assert.match(textIn(0, '.fs-condition__procedure'), /출발직접 설정도착출발의 역순/);
  setup.addButton.click();
  studio.pane.querySelector('.fs-conditions').scrollTop = 130;
  change('wind.kind', 'turbulence');
  assert.equal(studio.pane.querySelector('.fs-conditions').scrollTop, 130);
  assert.match(textIn(1, '.fs-condition__wind'), /평균 풍속0 m\/s난류/);
  assert.doesNotMatch(textIn(1, '.fs-condition__wind'), /무풍/);
  change('wind.speed_mps', 15); change('wind.intensity', 'severe');
  change('departure_procedure', 'T5');
  assert.equal(textIn(1, '.fs-condition__procedure'), '비행 전환출발T5도착T5 역순');
  change('arrival_procedure', 'T5');
  change('hover_s', 3);
  const seed = studio.pane.querySelector('.fs-test__wind').querySelector('input');
  seed.valueAsNumber = 12; seed.onchange();
  const addValues = (key, values) => {
    choice(studio.pane, key).querySelector('.fs-many').click();
    for (const value of values) choice(studio.pane, key).querySelectorAll('.fs-chip').find(chip => chip.dataset.value === String(value)).click();
  };
  addValues('wind.speed_mps', [0, 6]);
  addValues('wind.from_deg', [315]);
  assert.equal(textIn(1, '.fs-condition__speed'), '0, 6, 15');
  assert.deepEqual(cards()[1].querySelectorAll('.fs-condition__tag').map(tag => tag.textContent), ['서풍 270°', '북서풍 315°', '난류']);
  assert.equal(textIn(1, '.fs-condition__turbulence'), '난류 세기 강함난수 번호 12');
  assert.equal(textIn(1, '.fs-condition__count'), '6개 조합');
  assert.equal(textIn(1, '.fs-condition__procedure'), '비행 전환출발T5도착T5');
  assert.equal(textIn(1, '.fs-condition__settings'), '정지 비행 시간3 초');
  for (const card of cards()) assert.equal(card.querySelector('.fs-condition__pick').getAttribute('aria-describedby'),
    card.querySelector('.fs-condition__summary').id);
  cards()[0].querySelector('.fs-condition__pick').click();
  assert.match(textIn(0, '.fs-condition__wind'), /무풍/);
  assert.equal(textIn(1, '.fs-condition__speed'), '0, 6, 15');
  assert.deepEqual(setup.request().conditions[1].vary, {'wind.speed_mps': [0, 6, 15], 'wind.from_deg': [270, 315]});
  studio.destroy();
});

test('small route diagrams keep real level coordinates and separate the altitude labels',()=>{
  const document={createElement:tag=>new FakeElement(tag)};
  const presets=[{id:'T4',levels:['low','rotor','cruise']},{id:'T3',levels:['cruise','cruise','below']}];
  const plan={...PLAN,departure_procedure:'T4',arrival_procedure:'T4',height_change_m:10};
  for(const width of [204,280,418,713,1000]){
    const root=drawProfile(document,plan,{presets,width,onSpan:()=>{}});
    const [left,top,w,h]=root.getAttribute('viewBox').split(' ').map(Number);
    assert.deepEqual([left,top,w],[0,0,width]);assert.ok(h>=175);
    const ticks=root.querySelectorAll('.fs-prof__tick'),grid=root.querySelectorAll('.fs-prof__grid');
    assert.deepEqual(ticks.map(t=>t.textContent),['30 m','50 m','290 m','300 m']);
    const labels=ticks.map(t=>Number(t.getAttribute('y')));
    for(let i=1;i<labels.length;i++)assert.ok(labels[i-1]-labels[i]>=16);
    assert.equal(grid.length,4);assert.equal(new Set(grid.map(g=>g.getAttribute('d'))).size,4);
    assert.ok(grid.every(g=>g.getAttribute('fill')==='none'),'bent leader lines must not fill across the plot');
    assert.deepEqual(root.querySelectorAll('.fs-prof__hit').map(hit=>hit.getAttribute('data-span')),
      ['takeoff','conversion','cruise','return','arrival']);
    assert.equal(root.getAttribute('role'),'img');
    assert.match(root.querySelector('title').textContent,/순항 전환 T4.*순항 300 m.*착륙 전환 T4/);
  }
  // A desk with room to spare gives the picture its height; a low one does not squeeze it.
  const high=height=>Number(drawProfile(document,plan,{presets,width:942,height,onSpan:()=>{}}).getAttribute('viewBox').split(' ')[3]);
  assert.deepEqual([high(undefined),high(410),high(100)],[292,410,292]);
  let shown,least;
  TestSetup.prototype.drawRoute.call({kit:{document},plan,options:{presets},figureWidth:942,figureHeight:410,
    figure:{style:{setProperty:(_name,value)=>{least=value;}},replaceChildren:picture=>{shown=picture;}}});
  assert.deepEqual([shown.getAttribute('viewBox'),least],['0 0 942 410','292px']);
});

test('the profile is drawn from the plan, and the graphs and times are worded one way', () => {
  const plan = {...PLAN, cruise_speed_mps: 59};
  const level = profileGeometry(plan), heights = points => points.map(([, height]) => height);
  assert.deepEqual(level.spans.map(span => span.id), ['takeoff', 'conversion', 'cruise', 'return', 'arrival']);
  assert.equal(Math.max(...heights(level.points)), 300);
  assert.equal(level.afterConversion, 50);
  assert.deepEqual([level.points[0], level.points.at(-1)].map(([, height]) => height), [0, 0]);
  const bump = profileGeometry({...plan, height_shape: 'bump', height_change_m: 20});
  assert.equal(bump.afterConversion, 50);
  assert.ok(Math.max(...heights(bump.points.slice(3, 28))) > 69.9, 'highest in the middle of the conversion');
  assert.equal(profileGeometry({...plan, height_shape: 'descend', height_change_m: 20}).afterConversion, 30);
  assert.deepEqual(niceTicks(0, 300), [0, 100, 200, 300]);
  assert.deepEqual(niceTicks(-4.4, 11.8), [0, 5, 10]);
  assert.deepEqual(niceTicks(5, 5).length > 1, true);
  const tiny = niceTicks(1,1+Number.EPSILON);
  assert.ok(tiny.length >= 2 && tiny.length < 10 && tiny.every(Number.isFinite));
  assert.deepEqual(niceTicks(-Number.MAX_VALUE, Number.MAX_VALUE),[-Number.MAX_VALUE,Number.MAX_VALUE]);
  assert.deepEqual([duration(20), duration(95), duration(3600 + 120), duration(NaN)], ['20초', '1분 35초', '1시간 2분', '']);
  assert.deepEqual([number(352.46, 1), number(null), number(1234.5, 0)], ['352.5', '—', '1,235']);
});

test('the delivery uses its own aerodynamics and switching back keeps the selected JSBSim trim', () => {
  const setup = new TestSetup({studio:{model:'kp2a_v04', catalog}});
  setup.aeroSetup = 'flight_trim';
  setup.powertrain = 'vdt_dynamic';
  assert.equal(setup.request().aero_setup, 'source');
  setup.powertrain = 'kfds';
  assert.equal(setup.request().aero_setup, 'flight_trim');
});

test('test setup describes each climb and descent and keeps the catalogue identifiers intact',()=>{
  const presets = Array.from({length:5},(_,i)=>({id:'T'+(i+1),name:'천이',reverse_name:'역천이'}));
  presets.push({id:'other',name:'새 출발',reverse_name:'새 도착'});
  const plan={...catalog.test.plan,presets};
  const setup=new TestSetup({studio:{model:'kp2a_v04',catalog:{...catalog,test:{...catalog.test,plan}}}});
  const out=setup.choices('departure_procedure'),back=setup.choices('arrival_procedure');
  assert.deepEqual(out.map(p=>p.id),[...presets.map(p=>p.id),'custom']);
  assert.deepEqual(back.map(p=>p.id),['mirror',...out.map(p=>p.id)]);
  for(const p of [...out,...back])assert.doesNotMatch(p.name,/천이|호버/);
  assert.match(out[1].name,/T2.*상승/);assert.match(out[2].name,/T3.*하강/);
  assert.match(back[2].name,/T2.*상승.*하강/);assert.match(back[3].name,/T3.*하강.*상승/);
  assert.equal(out[5].name,'새 출발');assert.equal(back[6].name,'새 도착');
  assert.equal(presets[0].name,'천이');
});

test('procedure pairs keep their heights, modes and condition when the aircraft changes', () => {
  const presets = [
    {id:'T2', levels:['cruise','cruise','above']}, {id:'T3', levels:['cruise','cruise','below']},
    {id:'T4', levels:['low','rotor','cruise']}, {id:'T5', levels:['low','low','low']},
  ];
  const plan = {...catalog.test.plan, presets, cruise_altitude_by_model_m:{kp2a_v04:300,kp2c_v21:150},
    cruise_speeds_mps:{kp2a_v04:[53,59],kp2c_v21:[20,22]}};
  const studio = {model:'kp2a_v04', catalog:{...catalog, test:{...catalog.test,plan}}};
  const setup = new TestSetup({studio});
  setup.write('departure_procedure','T2'); setup.write('arrival_procedure','T4'); setup.write('height_change_m',30);
  const diagram = () => profileGeometry(setup.plan,presets);
  assert.deepEqual(diagram().out,{id:'T2',hover:300,rotorEnd:300,wingEntry:330});
  assert.deepEqual(diagram().back,{id:'T4',hover:30,rotorEnd:270,wingEntry:300});
  assert.equal(diagram().reverse.at(-1)[1],270);
  studio.model = 'kp2c_v21'; setup.modelChanged();
  assert.equal(setup.plan.cruise_altitude_m,150);
  assert.deepEqual(diagram().out,{id:'T2',hover:150,rotorEnd:150,wingEntry:180});
  setup.addCondition(); setup.write('cruise_altitude_m',450);
  setup.write('arrival_procedure','mirror'); setup.write('departure_procedure','T3');
  assert.deepEqual(diagram().reverse.map(p=>p[1]).filter((n,i)=>i===0||i===24),[420,450]);
  studio.model = 'kp2a_v04'; setup.modelChanged();
  assert.equal(setup.rows[0].plan.cruise_altitude_m,300);
  assert.equal(setup.plan.cruise_altitude_m,450);
});

test('the model desk sorts a table by its shape, names both axes and cuts a portrait out of a flat backdrop', async () => {
  const {coefficientFamilies, symbolParts, curveAxes} = await import(web('domains/uam/vehicle_vdt/model_studio.js').href);
  const {plotRange} = await import(web('domains/uam/vehicle_vdt/coefficient_plot.js').href);
  const {backdropOf, cutBackdrop, coveredBox} = await import(web('domains/uam/vehicle_vdt/aircraft_portrait.js').href);
  const table = {rows: [-4, 0, 4], columns: [-5, 0, 5], values: [[0, .1, 0], [.3, .4, .3], [.7, .8, .7]]};
  const line = {rows: [-20, 0, 20], columns: [], values: [[-.1], [0], [.1]]};
  const number = {rows: [], columns: [], values: [[5.2]]};
  assert.deepEqual(coefficientFamilies({CL: table, Cm_lrv: line, CLq: number, Cmq: number}), {static: ['CL'], surface: ['Cm_lrv'], rate: ['CLq', 'Cmq']});
  assert.deepEqual(['CL', 'Cl', 'CL_lrv', 'CLq', 'C_THRUST', 'V_oc', 'other'].map(symbolParts),
    [['C', 'L'], ['C', 'l'], ['C', 'L'], ['C', 'Lq'], ['C', 'T'], ['V', 'oc'], ['other', '']]);
  assert.deepEqual(curveAxes('aero', 'CL', table), {x: '받음각 α (°)', y: '양력계수 CL', xMark: 'α', xUnit: '°', yMark: 'CL'});
  assert.equal(curveAxes('aero', 'Cm_lrv', line).x, '왼쪽 V꼬리 변위 (°)');
  assert.deepEqual([curveAxes('propeller', 'C_THRUST', table).x, curveAxes('propeller', 'C_THRUST', table).y], ['전진비 J', '추력계수 CT']);
  assert.equal(curveAxes('battery', 'V_oc', line).y, '개방회로 전압 [V]');
  // The height axis is the whole table's, an edit beyond it included.
  const [low, high] = plotRange(table, {'0,0': -1});
  assert.ok(low < -1 && high > .8);

  // A 20 x 12 picture: a flat grey ground, a white aircraft of 4 x 2 in it, one half-covered pixel at its edge.
  const width = 20, height = 12, grey = [119, 132, 140], data = new Uint8ClampedArray(width * height * 4);
  const put = (x, y, [r, g, b]) => data.set([r, g, b, 255], (y * width + x) * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(x, y, grey);
  for (let y = 3; y < 5; y++) for (let x = 4; x < 8; x++) put(x, y, [250, 250, 250]);
  put(8, 3, grey.map(channel => Math.round((channel + 250) / 2)));
  assert.deepEqual(backdropOf(data, width, height), grey);
  assert.equal(cutBackdrop(data, width, height, grey), width * height - 9);
  const alpha = (x, y) => data[(y * width + x) * 4 + 3];
  assert.deepEqual([alpha(0, 0), alpha(5, 3), alpha(12, 9)], [0, 255, 0]);
  assert.ok(alpha(8, 3) > 100 && alpha(8, 3) < 160, 'the half-covered pixel keeps half its cover');
  assert.deepEqual([...data.slice((3 * width + 8) * 4, (3 * width + 8) * 4 + 3)], [250, 250, 250], 'and takes the aircraft\'s own colour');
  assert.deepEqual(coveredBox(data, width, height), {x: 4, y: 3, width: 5, height: 2});
  // Transparent corners are a picture already cut; corners that disagree are no flat ground.
  const clear = new Uint8ClampedArray(width * height * 4);
  assert.equal(backdropOf(clear, width, height), 'clear');
  put(0, 0, [10, 200, 30]);
  assert.equal(backdropOf(data, width, height), null);
});

test('graph CSV follows the visible curves, case clocks, command overlays and the current shared span', async () => {
  const columns = new Map([['time_s', {unit: 's'}], ['track_m', {unit: 'm'}], ['east_m', {unit: 'm'}], ['north_m', {unit: 'm'}]]);
  const record = (time, track) => ({series: id => id === 'time_s' ? time : track});
  const a = record([0, 1, 2], [0, 12, 23]), b = record([0, .75, 1.5], [0, 10, 21]);
  const curve = (source, caseNumber, channel, values, hidden = false) => ({record: source, caseNumber, channel, x: source.series('track_m'), y: values, hidden});
  const plot = {x: 'track_m', curves: [curve(a, 1, 'pitch_deg', [0, 2.12345678, 3]), curve(a, 1, 'target_deg', [0, 4, 5]),
    curve(b, 2, 'pitch_deg', [0, null, 5]), curve(a, 1, 'roll_deg', [0, 9, 8], true)]};
  const map = {x: 'east_m', curves: [{...curve(a, 1, 'north_m', [2, 3, 4]), x: [4, 5, 6]}], route: [[10, 11], [20, 21]]};
  const file = graphCsv([plot, map], 'track_m', [10, 12], columns);
  assert.deepEqual([...new Uint8Array(await file.slice(0, 3).arrayBuffer())], [239, 187, 191]);
  assert.deepEqual((await file.text()).trimEnd().split('\r\n'), [
    'case,source,time_s [s],track_m [m],pitch_deg,target_deg,east_m [m],north_m [m]',
    '1,flight,1,12,2.12345678,4,5,3', '2,flight,0.75,10,,,,',
    ',planned_route,,,,,11,10', ',planned_route,,,,,21,20']);
  const metric = await comparisonCsv([{index: 1, outcome: 'failed', label: '바람, "서"', metrics: {err: 2.0001}}], 'err', 'm').text();
  assert.match(metric, /2,"바람, ""서""",failed,2\.0001\r\n/);
});

test('whole-test downloads retain original records, heterogeneous columns, failed flights and unflown conditions', async () => {
  const id = 'T20261204-000000-0000';
  const cases = [{status: 'done', outcome: 'passed'}, {status: 'done', outcome: 'failed'}, {status: 'pending'}]
    .map((item, index) => ({...item, index, repeat: index, label: '회차 ' + index}));
  const test = {id, cases, conditions: [{name: '서풍, "약"'}], receipt: {revision: '123'}};
  const raw = [{columns: ['time_s', 'altitude_m'], rows: [[0, 0], [1, 2.3456789]],
    stages: [{id: 'climb', start_s: 0}, {id: 'conversion', start_s: 1}], metrics: [{id: 'example', value: null}]},
    {columns: ['legacy', 'time_s'], rows: [[-5.5, 0]], stages: [], failure: 'stopped'}];
  const definition = {columns: [{id: 'time_s', unit: 's'}, {id: 'altitude_m', unit: 'm'}]};
  const asked = [];
  const window = {fetch: async path => {
    asked.push(path);
    const value = path.endsWith(id) ? test : raw[Number(path.split('/').at(-1))];
    return value ? Response.json(value) : new Response(null, {status: 404});
  }};
  const write = format => fullTestFile(window, id, definition, format, new AbortController().signal, () => {});
  const all = JSON.parse(await (await write('json')).text());
  assert.deepEqual(all.test, test); assert.deepEqual(all.record_definition, definition);
  assert.deepEqual(all.records, {0: raw[0], 1: raw[1]});
  assert.equal(asked.length, 4); // independent of the selected case and visible plots
  const csv = (await (await write('csv')).text()).trimEnd().split('\r\n');
  assert.equal(csv[0], 'case,condition,repeat,label,status,outcome,failure,stage,time_s [s],altitude_m [m],legacy');
  assert.equal(csv[2], '1,"서풍, ""약""",1,회차 0,done,passed,,conversion,1,2.3456789,');
  assert.equal(csv[3], '2,"서풍, ""약""",2,회차 1,done,failed,,,0,,-5.5');
  assert.equal(csv[4], '3,"서풍, ""약""",3,회차 2,pending,,,,,,');
  cases[2].status = 'done';
  await assert.rejects(write('json'), /3번.*404/);
  const control = new AbortController();
  await assert.rejects(fullTestFile(window, id, definition, 'csv', control.signal, () => control.abort()), {name: 'AbortError'});
});

test('the pages keep the frame, the line icons and the plain wording of the rest', () => {
  const files = ['flight_sim_studio.js', 'test_setup.js', 'test_results.js', 'controller_panel.js', 'profile_diagram.js', 'ui_kit.js', 'model_studio.js',
    'dynamics_loop.js', 'aircraft_portrait.js', 'coefficient_plot.js', 'flight_analysis.js', 'analysis_plot.js'];
  const sources = Object.fromEntries(files.map(name => [name, read('domains/uam/vehicle_vdt/' + name)]));
  const studio = sources['flight_sim_studio.js'];
  assert.match(studio, /if \(frame\?\.views && frame\?\.tools\) \{frame\.views\.append\(this\.steps\); frame\.tools\.append\(this\.actions\);\}/);
  for (const [name, source] of Object.entries(sources)) {
    assert.doesNotMatch(source, /this\.el\('h1'|kit\.el\('h1'/, name);
    assert.deepEqual(source.split('\n').filter(line => line.includes('·') && !line.includes('kg·m')), [], name + ' uses no middle dot');
    const icons = [...source.matchAll(/icon: '([a-z_]+)'|kit\.icon\('([a-z_]+)'|kit\.heading\('([a-z_]+)'|\['[a-z]+','([a-z_]+)','/g)].map(match => match[1] ?? match[2] ?? match[3] ?? match[4]);
    for (const icon of icons) assert.ok(ICON_NAMES.includes(icon), `${name}: ${icon}`);
  }
  // The flight is opened by the page and nowhere said to be a room.
  assert.doesNotMatch(Object.values(sources).join(''), /비행실/);
  assert.match(read('app.js'), /vehicle_vdt:\(\)=>import\('\.\.\/\.\.\/solutions\/aam\/aircraft_analysis\/ui\/vehicle_vdt\/flight_sim_studio\.js'\)/);
  const css = read('domains/uam/vehicle_vdt/flight_sim.css');
  const motion = css.indexOf('@media (prefers-reduced-motion: no-preference)');
  assert.ok(motion > 0);
  assert.doesNotMatch(css.slice(0, motion), /transition:|animation:/, 'movement only where it is wanted');
});

test('a temporary GET failure recovers the same job, with bounded backoff and no repeat POST',async()=>{
  const {document,window,host}=page();
  const studio=await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto');studio.testId='T-retry';studio.show('run');
  const calls=[],later=[];let failing=true;
  window.setTimeout=(fn,delay)=>{later.push({fn,delay});return later.length};
  window.fetch=async (url,init)=>{
    calls.push([url,init.method]);
    if(failing)throw Error('temporary');
    return {ok:true,status:200,json:async()=>({id:'T-retry',name:'A',status:'running',cases:[]})};
  };
  studio.poll();await settle();
  for(const ms of [1000,2000,4000,8000]){
    assert.equal(later[0]?.delay,ms);
    await later.shift().fn();
  }
  assert.equal(later.length,0);
  assert.match(studio.status.textContent,/T-retry/);
  failing=false;
  studio.actions.querySelectorAll('button').find(b=>b.textContent.includes('다시 조회')).click();
  await settle();
  assert.equal(later[0].delay,700);
  assert.equal(calls.length,6);
  assert.ok(calls.every(([url,method])=>url.endsWith('/tests/T-retry')&&method==='GET'));
  studio.deactivate();
  await later[0].fn();assert.equal(calls.length,6);
  studio.destroy();
});

test('a terminal status response stops automatic retries and offers a way back',async()=>{
  const {document,window,host,timers}=page();
  const studio=await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto');studio.testId='gone';studio.show('run');
  window.fetch=async()=>({status:404,ok:false,json:async()=>({})});
  const start=timers.length;studio.poll();await settle();
  assert.equal(timers.length,start);assert.match(studio.status.textContent,/시험 없음/);
  assert.match(studio.actions.textContent,/시험 목록/);
  studio.destroy();
});

test('the seventh chosen case leads the visible comparison, figures and CSV, and stopped cases are rerunnable',async()=>{
  const cases=Array.from({length:11},(_,index)=>({index,label:'condition'+index,status:'done',outcome:'passed'}));
  Object.assign(cases[7],{failure:'stopped',outcome:'failed'});
  Object.assign(cases[8],{status:'error',outcome:'failed'});
  Object.assign(cases[9],{status:'pending',outcome:null});
  Object.assign(cases[10],{outcome:'failed'});
  const {document,window,host}=page({'GET /tests/job':{id:'job',name:'job',cases,model:'kp2a_v04',receipt:{},status:'done'}});
  const studio=await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto');studio.testId='job';studio.show('results');await settle();
  const r=studio.results;
  assert.match(r.root.textContent,/중단 1/);
  assert.match(r.root.textContent,/실패 1/);assert.match(r.root.textContent,/계산 오류 1/);assert.match(r.root.textContent,/미실행 1/);
  assert.match(r.root.textContent,/남은 시험 3건 계산/);
  r.compared=new Set([0,1,2,3,4,5]);r.paint();
  r.root.querySelector('.fs-cases').scrollTop=157;
  const otherTick=r.root.querySelectorAll('.fs-case__tick')[6];
  r.root.querySelectorAll('.fs-case')[6].onkeydown({target:otherTick,key:' ',preventDefault(){assert.fail('Checkbox Space must not select its row');}});
  assert.equal(r.selected,0);
  r.root.querySelectorAll('.fs-case')[6].click();
  assert.equal(r.root.querySelector('.fs-cases').scrollTop,157);
  assert.deepEqual([...r.compared],[6,0,1,2,3,4]);assert.equal(r.selected,6);
  let csv;r.kit.download=url=>csv=url;
  r.root.querySelectorAll('button').find(b=>b.textContent.includes('선택 시험 CSV')).click();
  assert.ok(csv.endsWith('/tests/job/cases/6/csv'));
  studio.destroy();
});

test('case reads share one request and cannot leak from a prior test',async()=>{
  const {document,window,host}=page({'GET /tests/job':{id:'job',name:'test',cases:[],receipt:{},status:'done'}});
  const studio=await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto');studio.testId='job';studio.show('results');await settle();
  const r=studio.results,wait=Promise.withResolvers();let calls=0;
  window.fetch=async()=>{calls++;return {ok:true,json:()=>wait.promise}};
  const a=r.record(3),b=r.record(3);
  assert.equal(calls,1);
  r.leave();
  wait.resolve({columns:['time_s'],rows:[[1]]});await Promise.allSettled([a,b]);
  assert.equal(r.records.size,0);studio.destroy();
});

test('result cache is bounded and a late delete or compute cannot change the new view',async()=>{
  const {document,window,host}=page({'GET /tests/job':{id:'job',name:'test',cases:[],receipt:{},status:'done'}});
  const studio=await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto');studio.testId='job';studio.show('results');await settle();
  const r=studio.results;
  window.fetch=async()=>Response.json({columns:['time_s'],rows:[[1]]});
  for(let n=0;n<14;++n)await r.record(n);
  assert.equal(r.records.size,12);assert.ok(!r.records.has(0));assert.equal(r.cacheBytes,12*80);
  const next=Promise.withResolvers();window.fetch=()=>next.promise;window.confirm=()=>assert.fail('no window of the browser');
  let asked;r.ask=async(anchor,{text,answers})=>{asked=[text,...answers.map(([word])=>word)];return 0;};
  const result=r.remove(r.root);await settle();
  assert.deepEqual(asked,['시험과 기록 0건 영구 삭제','삭제','취소']);
  studio.testId='another';studio.show('run');
  next.resolve(new Response(null,{status:204}));await result;
  assert.equal(studio.testId,'another'); assert.equal(studio.view,'run');
  let posts=0;
  const compute=Promise.withResolvers(); window.fetch=()=>{posts++;return compute.promise;};
  const pending=studio.computeRest();
  studio.testId='third';studio.show('run');
  compute.resolve(new Response(null,{status:204}));await pending;
  assert.equal(posts,1);studio.destroy();
});


test('the draft compares physical values without touching the source and revives the other aircraft unmodified',async()=>{
  const second='kp2b_v23';
  const env=page({'GET /config':{...catalog,models:[catalog.models[0],{id:second,name:'KP-2C'}]},
    ['GET /models/'+second]:{...model,model:second,name:'KP-2C'}});
  const studio=await new FlightSimStudio(env).start();
  studio.choose('manual');
  const desk=studio.models;
  desk.setup.values.area=1.25;
  desk.render();
  const diff=()=>desk.root.querySelector('.vdt-diff')?.textContent??'';
  assert.match(diff(),/날개 면적.*1 m².*1.25 m²/);
  assert.match(diff(),/검증 전/);
  await desk.preview(desk.setup);
  assert.match(diff(),/검증 완료/);
  desk.selectAircraft(second);
  assert.equal(desk.pristine,true);
  desk.selectAircraft(model.model);
  assert.equal(desk.setup.values.area,1.25);
  assert.equal(desk.base.fields.area.value,1);
  desk.root.querySelector('.vdt-undo-changes').click();
  assert.equal(desk.pristine,true);
  assert.equal(diff(),'');
  studio.destroy();
});
test('manual flight stays covered until ready and cancelling preserves the setup through late readiness',async()=>{
  const wait=Promise.withResolvers(), entered=Promise.withResolvers();
  let closed=0;
  const env=page();
  const studio=await new FlightSimStudio({...env,openFlight:async()=>({
    prepare(progress,available){available?.();entered.resolve();return wait.promise;},
    destroy(){closed++;}
  })}).start();
  studio.choose('manual');
  const opening=studio.startManual();
  await entered.promise;
  assert.equal(studio.view,'model');
  assert.equal(studio.stage.inert,true);
  assert.equal(studio.steps.inert,true);
  assert.equal(studio.root.hidden,false);
  assert.equal(env.loading.said.some(([event])=>event==='hide'),false);
  const selected=studio.models.setup.model;
  env.loading.options.cancel();
  assert.equal(studio.busy,false);
  assert.equal(studio.models.setup.model,selected);
  assert.equal(env.loading.said.at(-1)[0],'hide');
  wait.resolve();await opening;
  assert.deepEqual([studio.view,closed,studio.stage],['model',1,null]);
  studio.destroy();
});

test('cancelling a change to a named configuration restores the loaded copy, and a refusal keeps the edit',async()=>{
  const env=page();
  const studio=await new FlightSimStudio(env).start();studio.choose('manual');
  const desk=studio.models;
  await desk.applyFile({...desk.setup,values:{area:1.2}},'base copy');
  desk.setup.values.area=1.4; desk.changed();
  desk.preview=async()=>{throw Error('invalid model');};
  await studio.startManual();
  assert.equal(studio.view,'model');
  assert.equal(desk.setup.values.area,1.4);
  assert.match(desk.status.textContent,/invalid model/);
  desk.root.querySelector('.vdt-undo-changes').click();
  assert.deepEqual([desk.savedName,desk.setup.values.area],['base copy',1.2]);
  studio.destroy();
});

test('whoever stands around the desk hears when its set-up is changed, kept and opened',async()=>{
  const heard=[];let desk=null;
  const studio=await new FlightSimStudio({...page(),onView:()=>{if(desk)heard.push(desk.edited?'edited':desk.savedName||'default');}}).start();
  studio.choose('manual');desk=studio.models;
  const last=()=>heard.at(-1);
  desk.setup.values.area=1.4;desk.changed();
  assert.equal(last(),'edited','the bar offers to save it');
  await desk.keep('wide wing');
  assert.equal(last(),'wide wing');
  desk.setup.values.area=1.5;desk.changed();
  assert.equal(last(),'edited');
  desk.root.querySelector('.vdt-undo-changes').click();
  assert.equal(last(),'wide wing');
  await desk.applyFile({...desk.setup,values:{}},'');
  assert.equal(last(),'default');
  studio.destroy();
});

test('KP-2 test history filters all returned checks and pages locally without starting a simulation',async()=>{
  const tests=Array.from({length:11},(_,i)=>({id:'id-'+i,name:'시험 '+i,status:i===3?'stopped':i===1?'running':'done',
    passed:1,failed:i%2===0?1:0,created_at:'2026-12-09T00:00:00Z',cases:i%2===0?2:1,aero_name:'Aero '+i,model:i===10?'kp2c':'kp2a_v04'}));
  const {document,window,host,loading,asked}=page({'GET /tests':{tests}});
  const studio=await new FlightSimStudio({document,window,host,loading,openFlight:async()=>null}).start();
  studio.openHistory();await settle();
  const list=()=>studio.recent.querySelectorAll('button.fs-recent__row');
  assert.equal(list().length,8);
  studio.recent.querySelector('button.fs-recent__more').click();
  assert.equal(list().length,11);
  const search=studio.recent.querySelector('input'),status=studio.recent.querySelector('select');
  search.value='KP-2C';search.oninput();
  assert.equal(list().length,1);assert.match(list()[0].textContent,/시험 10/);
  search.value='';search.oninput();
  for(const [filter,total] of [['failed',6],['passed',3],['stopped',1],['running',1]]){
    status.value=filter;status.onchange();assert.equal(list().length,total,filter);
  }
  assert.equal(asked.filter(([,path])=>path==='/tests').length,1);
  assert.equal(asked.some(([method])=>method!=='GET'),false);
  studio.destroy();
});

test('cancelling the loading screen during preview does not create a scene or discard inputs', async()=>{
  const env=page(), preview=Promise.withResolvers();
  let mounted=0;
  const studio=await new FlightSimStudio({...env,openFlight:async()=>{mounted++;}}).start();
  studio.choose('manual');
  studio.models.preview=()=>preview.promise;
  const opening=studio.startManual();
  assert.equal(typeof env.loading.options?.cancel,'function');
  env.loading.options.cancel();
  preview.resolve({});await opening;
  assert.equal(mounted,0);
  assert.equal(studio.view,'model');
  assert.equal(studio.models.busy,false);
  assert.equal(studio.steps.inert,false);
  studio.destroy();
});

test('one test opens on its saved figures, without an empty comparison pane or a full record read',async()=>{
  const definitions=[
    {id:'flight_time_s',group:'total',name:'비행 시간',unit:'s',decimals:1},
    {id:'pad_error_m',group:'total',name:'착륙 위치 오차',unit:'m',decimals:2},
    {id:'building_clearance_m',group:'total',name:'건물 최소 이격',unit:'m',decimals:1},
  ];
  const mock={...catalog,test:{...catalog.test,record:{...catalog.test.record,metrics:definitions,
    metric_groups:[{id:'total',name:'전체'}]}}};
  const one={id:'first',name:'first',status:'done',receipt:{aero_name:'KP-2A'},model:'kp2a_v04',cases:[
    {index:0,label:'잠실 출발',status:'done',outcome:'passed',metrics:{flight_time_s:83.7,pad_error_m:0,building_clearance_m:null}}
  ]};
  const {document,window,host,asked}=page({'GET /config':mock,'GET /tests/first':one});
  const studio=await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto');studio.testId='first';studio.show('results');await settle();
  const r=studio.results;
  assert.equal(r.root.querySelector('.fs-cases'),null);
  assert.equal(r.root.querySelectorAll('.fs-case__tick').length,0);
  assert.ok(!words(r.root).includes('조건 비교'));
  assert.match(r.root.textContent,/잠실 출발/);
  assert.ok(r.root.querySelector('details.fs-files'));
  assert.match(r.root.querySelector('.fs-highlights').textContent,/83\.7/);
  assert.match(r.root.querySelector('.fs-highlights').textContent,/0\.00/);
  assert.doesNotMatch(r.root.querySelector('.fs-figures').textContent,/건물 최소 이격/,'a quantity without a value is no row');
  assert.equal(asked.filter(([,path])=>path.includes('/cases/')).length,0);
  r.tab='graphs';r.paint();await settle();
  assert.equal(asked.filter(([,path])=>path.includes('/cases/')).length,1);
  assert.match(r.root.textContent,/기록 불러오기 실패/);
  studio.destroy();
});
test('old recordings fall back to their own fields and do not leave a blank results view',async()=>{
  const cases=[0,1].map(index=>({index,label:'조건'+index,status:'done',outcome:'passed',metrics:{archived:6}}));
  const one={name:'old',id:'old',status:'done',receipt:{},cases};
  const {document,window,host,asked}=page({'GET /tests/old':one,
    'GET /tests/old/cases/0':{columns:[],rows:[],metrics:[{id:'archived',group:'total',name:'기록값',unit:'m',value:6,decimals:1}]}});
  const studio=await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto');studio.testId='old';studio.show('results');await settle();
  const r=studio.results;
  r.metricGroups=[{id:'total',name:'전체'}];r.paint();await settle();
  assert.match(r.root.textContent,/기록값6\.0/);
  assert.ok(words(r.root).includes('조건 비교'));
  r.prefer(1);r.paint();await settle();
  assert.match(r.root.textContent,/기록 불러오기 실패/);
  assert.ok(r.root.querySelector('.fs-retry'));
  assert.equal(asked.filter(([,path])=>path.includes('/cases/')).length,2);
  studio.destroy();
});
test('the compact step picker offers the very same destinations as the full steps',async()=>{
  const {document,window,host}=page(),studio=await new FlightSimStudio({document,window,host}).start();
  assert.deepEqual(studio.pane.querySelectorAll('.fs-mode').map(b=>b.querySelector('strong').textContent),
    ['자유 비행','조건별 시험']);
  studio.choose('auto');await settle();
  const jump=studio.steps.querySelector('select.fs-jump');
  assert.equal(jump.value,'model');
  assert.deepEqual(jump.children.map(option=>[option.value,option.disabled]),
    [['mode',false],['model',false],['test',true],['run',true],['results',true]]);
  jump.value='run';jump.onchange();assert.equal(studio.view,'model');
  jump.value='mode';jump.onchange();assert.equal(studio.view,'mode');
  studio.destroy();
});

test('the chart and flight phase selectors follow zoom and do not offer unflown phases',async()=>{
  const {FlightAnalysis}=await import(web('domains/uam/vehicle_vdt/flight_analysis.js').href);
  const {Kit}=await import(web('domains/uam/vehicle_vdt/ui_kit.js').href);
  const {document,window}=page(),kit=new Kit(document),view=kit.el('div');
  const a=new FlightAnalysis({kit,window,columns:new Map(),groups:[],stageNames:{climb:'상승',conversion:'천이'}});
  a.layout=()=>[];
  const primary={stages:[{id:'climb',start_s:0,end_s:10},{id:'conversion',start_s:10,end_s:30}]};
  a.render(view,{records:[primary],cases:[0],selected:0,readout:kit.el('span'),testId:'test'});
  const sheet=view.querySelector('.fs-an__topics')?.querySelector('select');
  assert.equal(sheet.value,'overview');assert.equal(sheet.children.length,11);
  sheet.value='conversion';sheet.onchange();
  assert.equal(a.state.sheet,'conversion');
  assert.equal(a.stageSelect.value,'conversion');
  assert.deepEqual(a.stageSelect.children.map(node=>node.value),['all','climb','conversion','custom']);
  a.stageSelect.value='climb';a.stageSelect.onchange();assert.deepEqual(a.link.view,[0,12]);
  a.link.zoom([2,8]);assert.equal(a.stageSelect.value,'custom');
  a.stageSelect.value='all';a.stageSelect.onchange();assert.equal(a.link.view,null);
  a.clear();
});
test('the case just stopped can finish saving after the flight window closes',async()=>{
  const {TestResults}=await import(web('domains/uam/vehicle_vdt/test_results.js').href);
  let reads=0;
  const {window,timers}=page({'GET /tests/wind':()=>({route:{},cases:[
    {index:0,status:++reads===1?'pending':'done',wind_change_count:reads===1?0:1},{index:1,status:'pending'}]})});
  const result=Object.assign(Object.create(TestResults.prototype),{
    window,root:{},testId:'wind',readControl:new AbortController(),compared:new Set(),analysis:{},paint(){},
  });
  const read=result.load(0);
  await settle();
  assert.equal(timers.length,1);
  timers.shift()();
  await read;
  assert.equal(reads,2);
  assert.equal(result.selected,0);
  assert.equal(result.test.cases[0].wind_change_count,1);
  assert.equal(result.test.cases[1].status,'pending');
});

test('comparison shows what actually varied and differences from the first available measurement',async()=>{
  const {conditionNotes,measurementChange}=await import(web('domains/uam/vehicle_vdt/test_results.js').href);
  const trials=[0,3,6].map((speed_mps,index)=>({index,wind:{speed_mps,from_deg:270},plan:{cruise_altitude_m:150}}));
  assert.deepEqual(conditionNotes(trials),['무풍','풍속 3 m/s','풍속 6 m/s']);
  trials[2].plan.cruise_altitude_m=200;
  assert.equal(conditionNotes(trials,true)[2],'Wind 6 m/s, Cruise 200 m');
  assert.deepEqual(conditionNotes([{index:1},{index:3}]),['','']);
  trials[0].wind_change_count=2;
  assert.equal(conditionNotes(trials)[0],'무풍, 순항 고도 150 m, 비행 중 바람 변경 2회');
  assert.equal(conditionNotes(trials,true)[0],'Calm, Cruise 150 m, Wind changed 2 times');
  assert.equal(measurementChange(300.3,284.6,1,'s'),'+15.7 s');
  assert.equal(measurementChange(0,.01,2,'m'),'-0.01 m');
  assert.equal(measurementChange(0,0,2,'m'),'0.00 m');
  assert.equal(measurementChange(null,0,2,'m'),'—');
  assert.equal(measurementChange(12,null,2,'m'),'—');
});
test('English chart labels use the recorded name where browser translation cannot reach',async()=>{
  const {FlightAnalysis}=await import(web('domains/uam/vehicle_vdt/flight_analysis.js').href);
  const {Kit}=await import(web('domains/uam/vehicle_vdt/ui_kit.js').href);
  const {document,window}=page();document.documentElement={lang:'en'};
  const a=new FlightAnalysis({kit:new Kit(document),window,columns:new Map([
    ['time_s',{name:'시간',name_en:'Time',unit:'s'}],['old',{name:'legacy'}]
  ])});
  assert.equal(a.axisLabel('time_s'),'Time (s)');
  assert.equal(a.name('old'),'legacy');
  document.documentElement.lang='ko';
  assert.equal(a.name('time_s'),'시간');
});

test('a compact English comparison keeps headers, values, reference and units together, including on canvas',async()=>{
  const cases=[284.6,300.3].map((time,index)=>({index,label:'Trial '+(index+1),status:'done',outcome:'passed',metrics:{flight_time_s:time}}));
  const {document,window,host}=page({'GET /tests/job':{id:'job',name:'case pair',cases,model:'kp2a_v04',receipt:{},status:'done'}});
  document.documentElement={lang:'en'};
  const studio=await new FlightSimStudio({document,window,host}).start();
  studio.choose('auto');studio.testId='job';studio.show('results');await settle();
  const r=studio.results,labels=[];
  Object.assign(window,{getComputedStyle:()=>({getPropertyValue:()=>''}),requestAnimationFrame:fn=>{fn();return 0;}});
  const make=document.createElement;
  document.createElement=tag=>{
    const el=make(tag);
    if(tag==='canvas')Object.assign(el,{ownerDocument:{defaultView:window},clientWidth:320,clientHeight:240,
      getContext:()=>new Proxy({fillText:word=>labels.push(word)},{get:(ctx,k)=>ctx[k]??(()=>{})})});
    return el;
  };
  r.metricInfo=new Map([['flight_time_s',{id:'flight_time_s',name:'비행 시간',name_en:'Flight time',decimals:1,unit:'s'}]]);
  r.tab='compare';r.paint();
  const table=r.root.querySelector('.fs-figtable--cases');
  const row=table.querySelector('tbody').children[1];
  assert.equal(row.children[3].dataset.label,'Flight time [s]');
  assert.equal(row.children[4].dataset.label,'Change vs. #1');
  assert.equal(row.children[4].textContent,'+15.7 s');
  assert.ok(labels.includes('Test number'));
  assert.equal(r.root.querySelector('canvas').getAttribute('aria-label'),'Flight time [s] by test');
  studio.destroy();
});
test('chart tick labels preserve half steps at small scales and integers at large ones',async()=>{
  const {format}=await import(web('domains/uam/vehicle_vdt/series_plot.js').href);
  assert.equal(format(.0025,.0025),'0.0025');
  assert.equal(format(2.5,2.5),'2.5');
  assert.equal(format(100,25),'100');
});

test('an on-screen test covers the configuration check and Escape keeps the edited conditions before submission',async()=>{
  const env=page(), preview=Promise.withResolvers();let mounted=0;
  const studio=await new FlightSimStudio({...env,openFlight:async()=>{mounted++;}}).start();
  studio.choose('auto');studio.show('test');
  const setup=studio.testSetup;
  setup.mode='visual';setup.name='Wind trial';setup.selected.repeats=3;
  studio.models.preview=()=>preview.promise;
  const opening=studio.startTest();
  assert.equal(env.loading.said[0]?.[0],'show');
  assert.equal(env.loading.options?.visual,true);
  assert.equal(typeof env.loading.options?.cancel,'function');
  env.loading.options.cancel();
  preview.resolve({});await opening;
  assert.ok(!env.asked.some(([method,path])=>method==='POST'&&path==='/tests'));
  assert.equal(mounted,0);assert.equal(studio.view,'test');assert.equal(studio.testSetup,setup);
  assert.equal(studio.testSetup.name,'Wind trial');assert.equal(studio.testSetup.total(),3);
  assert.equal(studio.models.busy,false);assert.equal(studio.pane.inert,false);
  studio.destroy();
});

test('test creation failure frees the cover and a cancellation after creation never launches a late scene',async()=>{
  const test={id:'saved',mode:'visual',cases:[{index:0,label:'case'}]};
  for(const fail of [true,false]){
    const env=page({'POST /tests':()=>{if(fail)throw new Error('Could not create');return test;}});
    const ready=Promise.withResolvers();let started=0,disposed=0;
    const studio=await new FlightSimStudio({...env,openFlight:async()=>({prepare:()=>ready.promise,
      beginTest:()=>started++,destroy:()=>disposed++})}).start();
    studio.choose('auto');studio.show('test');studio.testSetup.mode='visual';
    const opening=studio.startTest();await settle();
    assert.equal(env.loading.said.filter(([e])=>e==='show').length,1);
    if(!fail){
      assert.equal(studio.testId,test.id);
      env.loading.options.cancel();ready.resolve();
    }
    await opening;
    assert.equal(env.loading.said.at(-1)[0],'hide');
    assert.equal(started,0);assert.equal(disposed,fail?0:1);assert.equal(studio.view,'test');
    assert.equal(studio.models.busy,false);
    assert.match(studio.status.textContent,fail?/Could not create/:/비행 화면 열기 취소, 시험 목록에 저장됨/);
    studio.destroy();
  }
});

test('the aircraft menu returns a visual test to its conditions and ignores a stale action', async () => {
  const env=page();
  let configure,closed=0;
  const studio=await new FlightSimStudio({...env,openFlight:async (_host,_prepared,onConfigure)=>{
    configure=onConfigure;
    return {prepare:async()=>{},destroy:()=>closed++};
  }}).start();
  studio.choose('auto');studio.show('test');
  const setup=studio.testSetup;
  await studio.enterFlight({test:{id:'preview'},setup:studio.models.setup});
  assert.equal(studio.view,'flight');
  configure();
  assert.equal(studio.view,'test');
  assert.equal(studio.testSetup,setup);
  assert.equal(closed,1);
  studio.show('model');configure();
  assert.equal(studio.view,'model');
  studio.destroy();
});

test('the selected KP2A appearance reaches the cover and flight without changing the physical draft', async () => {
  const {document, window, host, loading}=page();
  let drawn,configure;
  const studio=await new FlightSimStudio({document,window,host,loading,openFlight:async (_,prepared,onConfigure)=>{
    configure=onConfigure;
    drawn=prepared;
    return {prepare: async()=>{},destroy(){}};
  }}).start();
  const desk=studio.models;
  const catalog={...desk.catalog,models:[{...desk.catalog.models[0],exteriors:[
    {exterior:'wheels',name:'KP2A',preview_url:'/wheel.webp'},
    {exterior:'skid',name:'KP2A-SKID',preview_url:'/skid.webp'},
  ]}]};
  desk.catalog=studio.catalog=catalog;
  studio.choose('manual');
  const draft=desk.setup, buttons=studio.modelHost.querySelector('.vdt-pick').querySelectorAll('button');
  assert.deepEqual(buttons.map(b=>b.textContent),['KP2A','KP2A-SKID']);
  buttons[1].click();
  assert.equal(desk.setup,draft);
  assert.equal(desk.aircraft.preview_url,'/skid.webp');
  assert.match(studio.modelHost.querySelector('.vdt-overview').textContent,/KP2A-SKID \/ 기본 설정/);
  await studio.startManual();
  assert.equal(loading.options.model,'KP2A-SKID');
  assert.equal(drawn.exterior,'skid');
  assert.equal(drawn.setup.model,'kp2a_v04');
  assert.ok(!('exterior' in drawn.setup));
  configure('wheels');
  assert.equal(studio.view,'model');
  assert.equal(desk.aircraft.preview_url,'/wheel.webp');
  assert.equal(desk.setup,draft);
  studio.destroy();
});

test('opening from the map selects the requested exterior and workflow before any flight or test starts',async()=>{
  const cfg={...catalog,models:[{...catalog.models[0],exteriors:[{exterior:'wheels',name:'KP2A'},{exterior:'skid',name:'KP2A-SKID'}]}]};
  const {document,window,host,asked}=page({'GET /config':cfg});
  const studio=await new FlightSimStudio({document,window,host}).start();
  assert.equal(studio.configureFlight({mode:'manual',id:'kp2a_v04',exterior:'skid'}),true);
  assert.equal(studio.view,'model');assert.equal(studio.mode,'manual');assert.equal(studio.modelName,'KP2A-SKID');
  studio.deactivate();studio.activate();
  assert.equal(studio.configureFlight({mode:'auto',id:'kp2a_v04',exterior:'wheels'}),true);
  assert.equal(studio.view,'model');assert.equal(studio.mode,'auto');assert.equal(studio.modelName,'KP2A');
  assert.equal(studio.configureFlight({mode:'auto',id:'gone'}),false);
  assert.equal(studio.configureFlight({mode:'manual',id:'kp2a_v04',exterior:'gone'}),false);
  assert.equal(studio.configureFlight({mode:'plan',id:'kp2a_v04',exterior:'wheels'}),false,'계획 비행 has its own page');
  assert.equal(studio.modelName,'KP2A');
  assert.equal(asked.filter(([method])=>method!=='GET').length,0);
  studio.destroy();
});

test('in 설계 a new test begins with its conditions: the aircraft stands in the steps before',async()=>{
  for(const key of ['flight_design','vehicle_vdt']){
    const {document,window,host}=page();
    host.studioFrame.key=key;
    const studio=await new FlightSimStudio({document,window,host}).start();
    await settle();studio.openHistory();
    studio.pane.querySelectorAll('button').find(node=>node.textContent==='새 시험').click();
    assert.deepEqual([studio.mode,studio.view],['auto',key==='flight_design'?'test':'model']);
    studio.destroy();
  }
});

test('the home results entry opens the saved test list directly, without starting a new test',async()=>{
  const {document,window,host,asked}=page();
  const studio=await new FlightSimStudio({document,window,host}).start();
  await settle();studio.openHistory();
  assert.equal(studio.pane.querySelectorAll('.fs-mode').length,0);
  assert.match(studio.pane.textContent,/저장된 시험 없음/);
  studio.tests=[{id:'sample',name:'wind demo',model:'kp2a_v04',created_at:'2026-12-13',aero_name:'test',status:'done',cases:1,passed:1,failed:0}];
  studio.paintRecent();
  assert.equal(studio.pane.querySelectorAll('.fs-recent__row').length,1);
  assert.ok(studio.configureFlight({mode:'manual',id:'kp2a_v04'}));
  assert.equal(studio.view,'model');
  assert.equal(asked.filter(([method])=>method!=='GET').length,0);
  studio.destroy();
});

test('a failed test catalogue offers a retry instead of an empty or endlessly loading results screen',async()=>{
  let down=true;
  const {document,window,host}=page({'GET /tests':()=>{if(down)throw Error('offline');return {tests:[]};}});
  const studio=await new FlightSimStudio({document,window,host}).start();
  await settle();studio.openHistory();
  assert.ok(words(studio.recent).includes('다시 불러오기'));
  down=false;
  await studio.loadRecent();
  assert.match(studio.pane.textContent,/저장된 시험 없음/);
  studio.destroy();
});

test('a retried model catalogue applies only the still-open map selection',async()=>{
  for(const leave of [false,true]){
    let available=false;
    const {document,window,host,asked}=page({'GET /config':()=>{if(!available)throw Error('offline');return catalog;}});
    const studio=await new FlightSimStudio({document,window,host}).start();
    assert.equal(studio.configureFlight({mode:'manual',id:'kp2a_v04'}),false);
    available=true;
    if(leave){studio.deactivate();studio.activate();await settle();}
    else await studio.models.load();
    assert.equal(studio.view,leave?'mode':'model');
    assert.ok(asked.every(([method])=>method==='GET'));
    studio.destroy();
  }
});
