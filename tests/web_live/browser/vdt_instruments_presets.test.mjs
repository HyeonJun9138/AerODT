import {platformWebResource} from './web_resource_paths.mjs';
// VDT instruments: the tuning preset row (2026-11-28). The real VdtInstruments in a small fake DOM, fed states derived
// from one captured KP-2C state: a preset chosen while the plant waits on the pad, a preset pressed again after a
// manual tune, the row during an automatic test, the comfort preset's tilt limit and English server notices.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement} from './fake_dom.mjs';
import {VdtInstruments} from '../../../solutions/aam/flight_simulation/ui/vdt_instruments.js';
import {installInteriorLanguage} from '../../../platform/web/shell/interior_language.js';

const {meta, state: base} = JSON.parse(readFileSync(new URL('vdt_instruments_fixture.json', import.meta.url), 'utf8'));
const web = new URL('../../../platform/web/', import.meta.url);
const AGILE = {...meta.defaults, attitude_radps: 6.7, velocity_gain: 1.6, damping: 1.6};
const LOCKED = '자동 시험 중에는 튜닝 프리셋을 바꿀 수 없습니다.';

class Element extends FakeElement {
  get title() {return this.attributes.title ?? '';}
  set title(value) {this.attributes.title = String(value);}
  get isConnected() {return this.root === true || Boolean(this.parent?.isConnected);}
  get valueAsNumber() {return Number(this.value);}
  getContext() {return new Proxy({}, {get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => {t[k] = v; return true;}});}
  showModal() {this.open = true;}
  focus() {}
  reportValidity() {return true;}
}
function documentFor() {
  const body = new Element('body'), head = new Element('head');
  body.root = head.root = true;
  return {createElement: tag => new Element(tag), body, head, documentElement: {lang: ''}, title: '', hidden: false};
}
let clock = 0;
const windowFor = (document, popup) => ({document, closed: false, focus() {}, close() {this.closed = true;},
  performance: {now: () => clock}, URL, Blob, setTimeout, open: () => popup?.() ?? null});
function instruments(language = 'ko') {
  const studio = {language, window: windowFor(documentFor(), () => windowFor(documentFor())), modelId: 'kp2c_v21', model: {mass_kg: 11.8},
    calls: [], config: {modes: {normal: {name: '일반', name_en: 'Normal'}}},
    text(ko, en) {return this.language === 'en' ? en : ko;},
    label(record) {return this.language === 'en' ? record.name_en : record.name;},
    action(name, value) {this.calls.push([name, value]);}};
  const view = new VdtInstruments(studio);
  view.open(); view.configure(meta); view.tab = 'control'; view.buildTab();
  return {view, studio};
}
function flown({preset = null, gains = meta.defaults, phase = 'idle', tilt = 'none', time = 0} = {}) {
  const state = structuredClone(base);
  state.time_s = time;
  state.mission.test_phase = phase;
  Object.assign(state.vdt.control, {preset, gains: {...gains}, tilt_limit: tilt});
  return state;
}
const feed = (view, state) => {clock += 200; view.sample(state);};
const pressed = view => view.presetButtons.filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.preset);
const input = (view, name) => [...view.content.walk()].find(n => n.tagName === 'INPUT' && n.name === name);
const form = view => [...view.content.walk()].find(n => n.tagName === 'FORM');
function row(view, label) {
  const cells = view.grid.children;
  for (let i = 0; i < cells.length; i += 2) if (cells[i].textContent === label) return cells[i + 1].textContent;
  return undefined;
}

test('the flight lab distinguishes the two commanded and measured nacelles and names its live plant',()=>{
  const {view}=instruments('en'), state=flown();
  state.vdt.dynamics={model:'kp2c_v21',engine:'vdt_dynamic',step_s:.01};
  state.vdt.tilt_from_vertical_deg=[18,21];
  state.vdt.tilt_target_from_vertical_deg=[20,19];
  state.vdt.tilt_rate_deg_s=[6,-4];
  feed(view,state);
  assert.match(row(view,'Left target / actual (°)'),/20.*18/);
  assert.match(row(view,'Right target / actual (°)'),/19.*21/);
  assert.match(row(view,'Left / right hinge rate (°\/s)'),/6.*-4/);
  assert.match(view.subtitle.title,/kp2c_v21.*10 ms/);
});

test('the lab takes the available surface travel from the connected dynamics',()=>{
  const {view}=instruments('en'), state=flown();
  state.vdt.surface_limit_deg=[20,23,23];
  feed(view,state);
  assert.match(row(view,'Aileron / left / right travel (°)'),/20.*23.*23/);
  state.vdt.surface_limit_deg=[20,20,20];
  feed(view,state);
  assert.match(row(view,'Aileron / left / right travel (°)'),/20.*20.*20/);
  delete state.vdt.surface_limit_deg;
  feed(view,state);
  assert.doesNotMatch(row(view,'Aileron / left / right travel (°)')??'',/20|23/);
});

test('nacelle instruments precede long sensor lists and use the lab theme for moving indicators', () => {
  const {view} = instruments('en');
  const state = flown();
  state.vdt.tilt_target_from_vertical_deg = [30, 25];
  state.vdt.tilt_from_vertical_deg = [18, 21];
  const colors = [];
  view.win.getComputedStyle = () => ({getPropertyValue: key => {colors.push(key); return 'currentColor';}});
  for (const tab of ['aero', 'flight']) {
    view.open(tab);
    assert.ok(view.content.children[0].children.includes(view.diagram));
    assert.equal(view.content.children[1], view.grid);
    const texts = [], ctx = view.diagram.getContext();
    ctx.fillText = text => texts.push(text);
    view.diagram.getContext = () => ctx;
    feed(view, state);
    for (const label of ['18.0°', '21.0°', '30.0°', '25.0°']) assert.ok(texts.includes(label), label);
    assert.ok(colors.includes('--adt-color-accent') && colors.includes('--adt-color-text-1'));
  }
});

test('tilt and thrust figures can stack with independent, readable labels and release both drawings together',()=>{
  const {view}=instruments('en');
  view.open('flight');
  const figures=view.content.children[0].children.filter(node=>node.tagName==='CANVAS');
  assert.equal(figures.length,2);
  const [tilt,thrust]=figures;
  assert.match(tilt.getAttribute('aria-label'),/tilt/i);
  assert.match(thrust.getAttribute('aria-label'),/thrust/i);
  const labels=figures.map(canvas=>{
    assert.equal(canvas.width,canvas.height);
    const drawn=[],ctx=canvas.getContext('2d');
    ctx.fillText=(s,x)=>{drawn.push([s,x]);};
    canvas.getContext=()=>ctx;
    return drawn;
  });
  feed(view,flown());
  assert.ok(labels[0].some(([s])=>s==='Right · M1'));
  assert.ok(labels[1].some(([s,x])=>s==='Thrust and surfaces'&&x>0&&x<200));
  assert.equal(labels[1].filter(([s])=>/^M[1-4]$/.test(s)).length,4);
  view.open('control');
  assert.equal(view.diagram,null);
  assert.equal(view.thrustDiagram,null);
  view.open('aero');view.close();
  assert.equal(view.thrustDiagram,null);
});

test('flight and aerodynamic tables explain units, vectors and states while retaining the recorded signal name',()=>{
  const {view}=instruments(), state=flown();
  view.open('flight');
  state.sensors.gps.latitude_deg=37.501025;
  state.sensors.imu.angular_velocity_radps=[-0.0000421,-0.000000014,-0];
  state.sensors.gps.has_3d_fix=false;
  state.sensors.fixture={diagnostic:37};
  feed(view,state);
  assert.equal(row(view,'GPS 위도 (°)'),'37.501025');
  assert.equal(row(view,'IMU 각속도 · X/Y/Z (rad/s)'),'-0.0000421 / -1.40e-8 / 0');
  assert.equal(row(view,'GPS 위치 측정'),'아니요');
  assert.match(row(view,'GPS 속도 · 북/동/하 (m/s)'),/\//);
  assert.equal(row(view,'sensors.fixture.diagnostic'),'37');
  const sensor=[...view.grid.children].find(node=>node.textContent==='기압고도 (m)');
  assert.equal(sensor.title,'sensors.barometer.altitude_m');
  const same=view.values.get('GPS 위도 (°)');
  state.sensors.gps.latitude_deg=37.501026;
  feed(view,state);
  assert.equal(view.values.get('GPS 위도 (°)'),same);
  delete state.sensors.fixture;feed(view,state);
  assert.equal(row(view,'sensors.fixture.diagnostic'),undefined,'a missing channel must not retain the previous reading');
  view.open('aero');
  state.vdt.gear_wow=[true,false,false,true];feed(view,state);
  assert.equal(row(view,'접지한 착륙장치'),'1번, 4번');
  state.vdt.gear_wow.fill(false);feed(view,state);
  assert.equal(row(view,'접지한 착륙장치'),'없음');
  assert.ok(row(view,'받음각 (°)'));
  assert.match(row(view,'기체축 공력 X/Y/Z (N)'),/\//);
  view.open('power');
  assert.equal(row(view,'공급 가능'),'예');
});

test('the control readouts name current gains and flight measurements consistently in English',()=>{
  const {view}=instruments('en'), state=flown();
  state.mission.metrics={peak_climb_mps:3.15,landing_pad_error_m:2.15};
  state.vdt.control.thrust_limit_n=[81,82,83,84];feed(view,state);
  assert.equal(row(view,'Peak climb rate (m/s)'),'3.15');
  assert.equal(row(view,'Landing pad error (m)'),'2.15');
  assert.equal(row(view,'Applied damping ratio'),String(meta.defaults.damping));
  assert.equal(row(view,'Allocation solved'),'Yes');
  assert.match(row(view,'Available thrust · M1–M4 (N)'),/81.*82.*83.*84/);
  assert.equal(view.grid.children.filter(e=>e.tagName==='DT'&&/[_✓]/.test(e.textContent)).length,0);
  view.open('flight');
  assert.equal(row(view,'GPS 3D fix'),'Yes');
  assert.ok(row(view,'IMU angular velocity · X/Y/Z (rad/s)'));
});

test('the live airframe lists actual rotor channels in diagram order and tolerates older records', () => {
  const {view} = instruments('en'), state = flown();
  view.open('flight');
  state.vdt.drives.forEach((drive,i) => Object.assign(drive,{rpm:100+i,thrust_n:20+i,axial_inflow_mps:-1+i}));
  feed(view, state);
  const rows = () => [...view.content.walk()].filter(n=>n.tagName==='TR')
    .map(tr=>tr.children.map(c=>c.textContent));
  assert.deepEqual(rows().slice(1),[
    ['M3 FL','102','22','1'], ['M1 FR','100','20','-1'],
    ['M2 RL','101','21','0'], ['M4 RR','103','23','2']
  ]);
  delete state.vdt.drives[2].axial_inflow_mps;
  feed(view, state);
  assert.equal(rows()[1].at(-1),'—');
  view.open('power');
  assert.equal(rows().filter(r=>r.length===4).length,0);
});

test('a preset chosen while the plant waits on the pad shows at once, with its gains in the inputs', () => {
  const {view} = instruments();
  feed(view, flown());
  assert.deepEqual(pressed(view), ['standard']);
  assert.equal(Number(input(view, 'attitude_radps').value), meta.defaults.attitude_radps);
  // The same simulation time: the automatic test holds its plant until takeoff.
  feed(view, flown({preset: 'agile', gains: AGILE}));
  assert.deepEqual(pressed(view), ['agile']);
  assert.equal(Number(input(view, 'attitude_radps').value), 6.7);
  const buttons = view.presetButtons;
  feed(view, flown({preset: 'agile', gains: AGILE}));
  assert.equal(view.presetButtons, buttons, 'an unchanged state does not rebuild the tab');
});

test('pressing the active preset again puts its gains back in the inputs; the form\'s own tune keeps unsent edits', () => {
  const {view, studio} = instruments();
  feed(view, flown({preset: 'agile', gains: AGILE}));
  input(view, 'attitude_radps').value = '5.36';
  form(view).onsubmit({preventDefault() {}});
  const tuned = {...AGILE, attitude_radps: 5.36};
  assert.deepEqual(studio.calls.at(-1), ['tune', tuned]);
  input(view, 'yaw_radps').value = '2.2';
  const buttons = view.presetButtons;
  feed(view, flown({preset: 'agile', gains: AGILE}));
  feed(view, flown({preset: 'agile', gains: tuned}));
  assert.equal(view.presetButtons, buttons, 'the tune this form sent does not rebuild');
  assert.equal(input(view, 'yaw_radps').value, '2.2', 'an edit not yet sent stays');
  view.presetButtons.find(b => b.dataset.preset === 'agile').click();
  assert.deepEqual(studio.calls.at(-1), ['preset', 'agile']);
  feed(view, flown({preset: 'agile', gains: AGILE}));
  assert.equal(Number(input(view, 'attitude_radps').value), 6.7);
  assert.equal(Number(input(view, 'yaw_radps').value), AGILE.yaw_radps);
});

test('during an automatic test the row is disabled and says why; afterwards the summaries come back', () => {
  const {view} = instruments();
  feed(view, flown({preset: 'agile', gains: AGILE}));
  feed(view, flown({preset: 'agile', gains: AGILE, phase: 'climb', time: 1}));
  assert.ok(view.presetButtons.every(b => b.disabled && b.title === LOCKED));
  assert.deepEqual(pressed(view), ['agile']);
  feed(view, flown({preset: 'agile', gains: AGILE, phase: 'complete', time: 2}));
  assert.ok(view.presetButtons.every(b => !b.disabled));
  assert.deepEqual(view.presetButtons.map(b => b.title), ['기체 기본 튜닝', ...meta.presets.map(p => p.summary)]);
});

test('the comfort preset\'s acceleration pacing is named in the tilt limit row', () => {
  const {view} = instruments();
  feed(view, flown({preset: 'comfort', tilt: 'acceleration', time: 3}));
  assert.equal(row(view, '틸트 제한 요인'), '가속도');
});

test('flight traces describe the same two changes of flight mode as the controls',()=>{
  const {view}=instruments();
  view.close();
  feed(view,{...flown({time:1}),flight_regime:'hover'});
  view.open('analysis');
  const ui=view.analysis.ui;
  assert.match(ui.caption.textContent,/순항 전환/);
  assert.match(ui.caption.textContent,/수직 비행 전환/);
  assert.match(ui.caption.textContent,/실선.*점선.*목표/);
  assert.doesNotMatch(ui.caption.textContent,/천이|지령/);
  view.analysis.paintCursor();
  assert.match(ui.cursorLabel.textContent,/수직 비행/);
  assert.equal(view.telemetry.contextAt(0).includes('hover'),true);
  view.close();
});

test('the small analysis selector follows all six views and returns to the same flight record',()=>{
  const {view}=instruments('en');
  feed(view,flown({time:3}));
  view.open('analysis');
  const select=view.tabSelect;
  assert.deepEqual(select.children.map(n=>n.value),[...view.tabs.keys()]);
  const ui=view.analysis.ui;
  assert.equal(ui.timeToggle.getAttribute('aria-expanded'),'false');
  ui.timeToggle.click();
  assert.equal(ui.timeToggle.getAttribute('aria-expanded'),'true');
  ui.timeToggle.click();
  assert.equal(ui.timeToggle.getAttribute('aria-expanded'),'false');
  for(const [id,button] of view.tabs){
    select.value=id;select.onchange();
    assert.equal(view.tab,id);assert.equal(button.getAttribute('aria-pressed'),'true');
    if(id==='flight'||id==='power'){
      for(const n of view.content.walk())if(n.tagName==='TD')assert.ok(n.dataset.column);
    }
  }
  view.tabs.get('flight').click();
  assert.equal(select.value,'flight');assert.equal(view.telemetry.length,1);
  view.close();assert.equal(view.tabSelect,null);
});

test('the selected signal is readable in full and empty searches and duplicates cannot be added',()=>{
  const {view,studio}=instruments('en');
  const key='accelerations/long-name-that-will-not-fit-in-the-listbox';
  view.meta={...view.meta,properties:[key,'rates/roll']};
  view.open('raw');
  const find=n=>[...view.content.walk()].find(e=>e.tagName===n);
  const search=find('INPUT'),select=find('SELECT'),button=find('BUTTON');
  const caption=view.content.querySelector('.vdt-signal-caption');
  select.value=key;select.onchange();assert.equal(caption.textContent,key);
  button.click();assert.equal(button.disabled,true);assert.equal(studio.calls.length,1);
  search.value='zznotfound';search.oninput();
  assert.equal(select.children.length,0);assert.equal(button.disabled,true);
  assert.match(caption.textContent,/No matching/);
  search.value='roll';search.oninput();
  assert.equal(select.children.length,1);assert.equal(select.value,'rates/roll');assert.equal(button.disabled,false);
  assert.equal(caption.textContent,'rates/roll');
  view.close();
});

test('analysis can open after a manoeuvre and keeps the selected graphs and recording after disconnect', () => {
  const {view, studio} = instruments();
  view.close();
  feed(view, flown({time: 3}));
  feed(view, flown({time: 4}));
  view.open('analysis');
  assert.equal(view.content.dataset.tab, 'analysis');
  assert.equal(view.telemetry.firstTime, 3);
  view.analysis.select('lift', true);
  assert.ok(view.analysis.ui.cards.has('lift'));
  view.analysis.move('lift', -1);
  const selected = [...view.analysis.selected];
  view.reset();
  assert.equal(view.connection.dataset.status, 'recorded');
  assert.deepEqual(view.analysis.selected, selected);
  assert.equal(view.telemetry.length, 2);
  view.close();
  assert.equal(view.analysis.ui, null);
  assert.deepEqual(studio.calls, []);
  view.configure(meta);
  assert.equal(view.telemetry.length, 0, 'a new run starts its own history');
  assert.deepEqual(view.analysis.selected, selected);
});

test('analysis stays with the scene, can share the field, and gives one helpful empty state until data arrives',()=>{
  const {view,studio}=instruments();
  view.close();
  const field=studio.host=studio.window.document.createElement('div');
  studio.window.document.body.append(field);
  studio.window.open=()=>{throw new Error('the analysis belongs to the flight room');};
  view.open('analysis');
  assert.equal(view.win,studio.window);
  assert.equal(view.root.parent,field);
  assert.equal(view.root.dataset.layout,'wide');
  assert.deepEqual(view.analysis.selected.slice(0,2),['altitude','speed']);
  assert.equal(view.analysis.ui.waiting.hidden,false);
  assert.equal(view.analysis.ui.board.hidden,true);
  const tabs=view.tabs;
  view.resizeButton.click();
  assert.equal(view.root.dataset.layout,'side');
  assert.equal(view.tabs,tabs);
  feed(view,flown({time:3}));
  assert.equal(view.analysis.ui.waiting.hidden,true);
  assert.equal(view.analysis.ui.board.hidden,false);
  view.resizeButton.click();
  assert.equal(view.root.dataset.layout,'wide');
  view.close();
  assert.equal(studio.window.closed,false);
  assert.equal(view.telemetry.length,1);
});

test('the analysis sheet and plotted traces inherit the shared theme',()=>{
  const css=readFileSync(platformWebResource('domains/drone/vdt_instruments.css'),'utf8');
  const js=readFileSync(platformWebResource('domains/drone/vdt_analysis.js'),'utf8');
  assert.doesNotMatch(css,/color-scheme:\s*dark|--adt-flight-ground/);
  assert.match(css,/--adt-color-surface-overlay-solid/);
  assert.match(js,/--adt-color-accent/);
  assert.match(js,/--adt-color-text-2/);
});

// Last: the language layer is installed once per page, so the Korean tests above run without it.
test('on an English page the reason and the server refusals reach the analysis in English', async () => {
  const fetch = async url => {
    try {
      const text = readFileSync(new URL('.' + String(url).replace('/static', ''), web), 'utf8');
      return {ok: true, json: async () => JSON.parse(text)};
    } catch {return {ok: false, json: async () => ({})};}
  };
  const page = {documentElement: {lang: 'ko'}, addEventListener() {}, createTreeWalker: () => ({nextNode: () => null})};
  const pageWindow = {MutationObserver: class {observe() {} disconnect() {}}, location: {hash: '#/uam/flight_test_twin'},
    addEventListener() {}, localStorage: {getItem: () => 'en'}};
  const layer = installInteriorLanguage({document: page, window: pageWindow, storage: {getItem: () => 'en'}, fetch});
  await layer.ready;
  const {view} = instruments('en');
  feed(view, flown({phase: 'climb', time: 1}));
  assert.ok(view.presetButtons.every(b => b.title === 'The tuning preset cannot change during an automatic test'));
  view.notice('튜닝 프리셋 형식을 확인하세요.');
  assert.equal(view.message.textContent, 'Check the tuning preset format');
  view.notice('튜닝 프리셋은 지상이나 수동 비행 중에 바꾸세요.');
  assert.equal(view.message.textContent, 'Change the tuning preset on the ground or in manual flight');
});
