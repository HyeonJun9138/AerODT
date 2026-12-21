// One set of sound settings for the whole application (2026-12-09 sound plan, 4.5): the store, the one control
// that shows it, the sidebar row that opens the control in every domain, and the players that read it (the
// interface's own sounds and the map; the drone studio's reading is drone_studio_sound.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniDocument} from './shell_dom.mjs';
import {SETTINGS_KEY, SOUND_DEFAULTS, SOUND_ITEMS, SoundSettings, droneLevels, formerSettings, interfaceGain, mapLevels,
  readSoundSettings, soundSettings, soundSettingsOf} from '../../../../user_application/web/shell/sound/sound_settings.js';
import {SoundPanel} from '../../../../user_application/web/shell/sound/sound_panel.js';
import {AppSidebar} from '../../../../user_application/web/shell/app_sidebar.js';
import {InterfaceSound} from '../../../../user_application/web/shell/sound/interface_sound.js';
import {EntitySoundControls} from '../../../../user_application/web/domains/uam/audio/entity_sound_controls.js';

const store = (kept = {}) => {
  const map = new Map(Object.entries(kept));
  return {map, getItem: key => map.has(key) ? map.get(key) : null, setItem: (key, value) => map.set(key, String(value))};
};
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''} ${actual} is not ${expected}`);

test('the set has the plan\'s defaults, and at them every engine plays as loud as it was made to', () => {
  assert.deepEqual(soundSettings(null), {enabled: true, master: .6, interface: .7, aircraft: 1, traffic: .65, ambient: .6});
  assert.deepEqual(SOUND_ITEMS.map(([key, ko]) => [key, ko]),
    [['master', '전체'], ['interface', '조작음과 알림'], ['aircraft', '기체'], ['traffic', '주변 기체'], ['ambient', '환경']]);
  const map = mapLevels(SOUND_DEFAULTS), drone = droneLevels(SOUND_DEFAULTS);
  near(map.volume, .45, 'the map\'s volume'); near(map.environment, .45, 'the map\'s surroundings');
  assert.equal(map.traffic, .65); assert.equal(map.aircraft, 1);
  near(drone.master, .8, 'the field\'s volume'); near(drone.ambient, .7, 'the field\'s surroundings');
  assert.equal(drone.aircraft, 1); assert.equal(drone.enabled, true);
  near(interfaceGain(SOUND_DEFAULTS), 1, 'the interface');
  // Overall moves all of them together.
  const half = {...SOUND_DEFAULTS, master: .3};
  near(mapLevels(half).volume, .225); near(droneLevels(half).master, .4); near(interfaceGain(half), .5);
  // Values are held to 0..1, and what is not a number is the default.
  assert.deepEqual(soundSettings({master: 4, ambient: -1, traffic: 'x', aircraft: null, interface: '0.25', enabled: 'no'}),
    {enabled: true, master: 1, interface: .25, aircraft: 1, traffic: .65, ambient: 0});
});

test('what was kept under the old keys is brought over once: the map\'s where it kept something, else the drone studio\'s', () => {
  assert.equal(formerSettings(store()), null);
  // The map's own figures, turned back through the map's share.
  const fromMap = store({'aerodt.sound.volume.v1': '0.9', 'aerodt.sound.environment.v1': '0.225', 'aerodt.sound.traffic.v1': '0.3',
    'aerodt.sound.enabled.v1': 'false', 'aerodt.sound.interface.v1': JSON.stringify({level: .35}),
    'aerodt.drone.sound': JSON.stringify({enabled: true, master: .2, aircraft: .5, ambient: 1})});
  const set = readSoundSettings(fromMap);
  assert.equal(set.enabled, false, 'the whole-sound switch was the map\'s');
  assert.equal(set.master, 1, '0.9 of the map is past the top of the one scale');
  near(set.ambient, .3); assert.equal(set.traffic, .3); assert.equal(set.interface, .35);
  assert.equal(set.aircraft, .5, 'only the drone studio kept an aircraft level');
  assert.deepEqual(JSON.parse(fromMap.map.get(SETTINGS_KEY)), set, 'written under the new key');
  assert.equal(fromMap.map.get('aerodt.sound.volume.v1'), '0.9', 'the old keys are left where they are');
  // Kept once, the new key is the only one read.
  fromMap.map.set('aerodt.sound.volume.v1', '0.1');
  assert.deepEqual(readSoundSettings(fromMap), set);
  // Only the drone studio kept something.
  const fromDrone = readSoundSettings(store({'aerodt.drone.sound': JSON.stringify({enabled: false, master: .4, aircraft: .8, ambient: .35})}));
  assert.equal(fromDrone.enabled, false); near(fromDrone.master, .3); near(fromDrone.ambient, .3); assert.equal(fromDrone.aircraft, .8);
  assert.equal(fromDrone.traffic, .65);
  // Blocked or broken storage starts from the defaults.
  assert.deepEqual(readSoundSettings({getItem() {throw new Error('blocked');}}), soundSettings(null));
  assert.deepEqual(readSoundSettings(store({[SETTINGS_KEY]: '{broken'})), soundSettings(null));
});

test('a change is kept and told to everyone watching at once; a page has one set', () => {
  const kept = store(), set = new SoundSettings({storage: kept}), heard = [];
  const stop = set.watch((value, changed) => heard.push([value.master, changed]));
  set.watch(() => {throw new Error('one listener\'s trouble');});
  assert.equal(set.set({master: .6}), set.value, 'the same value is no change');
  assert.deepEqual(heard, []);
  set.set({master: .25, enabled: false});
  assert.deepEqual(heard, [[.25, ['enabled', 'master']]]);
  assert.equal(JSON.parse(kept.map.get(SETTINGS_KEY)).master, .25);
  assert.throws(() => {set.value.master = 1;}, 'what is handed out is not to be written on');
  stop();
  set.set({master: .5});
  assert.equal(heard.length, 1);
  const document = {defaultView: {localStorage: store({[SETTINGS_KEY]: JSON.stringify({master: .1})})}};
  assert.equal(soundSettingsOf(document), soundSettingsOf(document));
  assert.equal(soundSettingsOf(document).value.master, .1);
  assert.notEqual(soundSettingsOf({}), soundSettingsOf(document), 'another page has its own');
});

test('the control shows the set as a switch and five levels, in the one order, and changes it', () => {
  const document = miniDocument(), set = new SoundSettings({storage: store()});
  const panel = new SoundPanel({document, settings: set});
  const rows = [...panel.rows.values()];
  assert.equal(panel.switch.getAttribute('role'), 'switch');
  assert.equal(panel.switch.getAttribute('aria-checked'), 'true');
  assert.equal(panel.switch.textContent, '소리');
  assert.deepEqual(rows.map(({name, input, readout}) => [name.textContent, input.value, readout.textContent]),
    [['전체', '60', '60%'], ['조작음과 알림', '70', '70%'], ['기체', '100', '100%'], ['주변 기체', '65', '65%'], ['환경', '60', '60%']]);
  assert.deepEqual(rows.map(({input}) => [input.type, input.min, input.max]), Array(5).fill(['range', '0', '100']));
  // A row moved is the set changed.
  rows[4].input.value = '35'; rows[4].input.oninput();
  assert.equal(set.value.ambient, .35);
  assert.equal(rows[4].readout.textContent, '35%');
  // Changed anywhere else, it is shown here.
  set.set({interface: .2});
  assert.equal(rows[1].input.value, '20');
  // The switch is the whole sound; off, the levels are out of use.
  panel.switch.onclick();
  assert.equal(set.value.enabled, false);
  assert.equal(panel.switch.getAttribute('aria-checked'), 'false');
  assert.ok(rows.every(({input}) => input.disabled));
  panel.switch.onclick();
  assert.ok(rows.every(({input}) => !input.disabled));
  panel.setLanguage('en');
  assert.deepEqual([panel.switch.textContent, ...rows.map(({name}) => name.textContent)], ['Sound', 'Overall', 'Interface', 'Aircraft', 'Other aircraft', 'Surroundings']);
  // Gone, it follows nothing.
  panel.destroy();
  set.set({master: .1});
  assert.equal(rows[0].readout.textContent, '60%');
});

test('the sidebar carries a 소리 row in every domain it stands in, and the row opens the one control', () => {
  const document = miniDocument(), set = new SoundSettings({storage: store()});
  const catalog = {solutions: [{id: 'drone_sim', domain: 'drone', order: 1, state: 'ready', entry: 'modes', label: 'DroneSim',
    stages: [{id: 'modes', items: [{id: 'multirotor', label: 'Multi-Rotor Sim', opens: 'drone_multirotor', state: 'ready'}]}]}]};
  const make = sound => new AppSidebar({document, window: {innerWidth: 1440}, storage: {getItem: () => null, setItem() {}}, catalog: () => catalog, sound}).mount();
  const sidebar = make(set), solution = catalog.solutions[0];
  sidebar.show({surface: 'studio', solution, item: solution.stages[0].items[0]});
  assert.deepEqual([...sidebar.foot.children].map(node => node.textContent), ['음향 설정', '밝은 화면'], 'the settings dialog is distinct from the mute toggle');
  const row = sidebar.soundButton, panel = sidebar.soundPanel;
  assert.equal(row.title, '음향 설정, 소리 켬'); assert.equal(row.dataset.on, 'true');
  assert.equal(panel.hidden, true);
  row.onclick();
  assert.equal(panel.hidden, false); assert.equal(row.getAttribute('aria-expanded'), 'true');
  assert.equal(panel.querySelector('h2').textContent, '소리');
  assert.equal(panel.querySelectorAll('.adt-sound__row').length, 5);
  // The row says whether sound is on.
  sidebar.soundControls.switch.onclick();
  assert.equal(set.value.enabled, false);
  assert.equal(row.title, '음향 설정, 소리 끔'); assert.equal(row.dataset.on, 'false');
  assert.equal(sidebar.foot.children[0], row, 'the row is the same element, so it keeps its place and its focus');
  // Escape and the row itself close it; leaving the sidebar closes it.
  sidebar.soundKey({key: 'Escape', stopPropagation() {}});
  assert.equal(panel.hidden, true);
  row.onclick(); row.onclick();
  assert.equal(panel.hidden, true);
  row.onclick(); sidebar.hide();
  assert.equal(panel.hidden, true);
  sidebar.setLanguage('en');
  sidebar.show({surface: 'studio', solution, item: solution.stages[0].items[0]});
  assert.equal(row.textContent, 'Sound settings'); assert.equal(row.title, 'Sound settings, Sound off');
  sidebar.destroy();
  assert.equal(set.watchers.size, 0, 'nothing of the sidebar is left watching');
  // A sidebar given no set (the tests of the shell alone) is as it was.
  const plain = make(null);
  plain.show({surface: 'studio', solution, item: solution.stages[0].items[0]});
  assert.deepEqual([...plain.foot.children].map(node => node.textContent), ['밝은 화면']);
  plain.destroy();
  // The page hands it the one set, and the map's settings show the same five rows under the same names.
  const root = new URL('../../../../user_application/web/', import.meta.url);
  const app = readFileSync(new URL('app.js', root), 'utf8'), html = readFileSync(new URL('index.html', root), 'utf8');
  assert.match(app, /const soundSettings=soundSettingsOf\(document\);/);
  assert.match(app, /new InterfaceSound\(\{document,window,cues:soundCues,settings:soundSettings\}\)/);
  assert.match(app, /new EntitySoundControls\(\{audio:new SelectedEntityAudio\(\),readSample:soundMoment,settings:soundSettings\}\)/);
  assert.match(app, /footer:\[[^\]]*\],sound:soundSettings,/);
  const section = html.match(/<section class="sound-settings"[\s\S]*?<\/section>/)[0];
  assert.deepEqual([...section.matchAll(/<label for="(sound-[a-z]+)">([^<]+) <input[^>]*value="(\d+)"/g)].map(match => [match[1], match[2], match[3]]),
    [['sound-volume', '전체', '60'], ['sound-interface', '조작음과 알림', '70'], ['sound-aircraft', '기체', '100'],
      ['sound-traffic', '주변 기체', '65'], ['sound-environment', '환경', '60']]);
});

test('the interface\'s sounds follow the set: its level, the overall level and the switch', () => {
  const document = miniDocument(), set = new SoundSettings({storage: store()});
  const gain = {value: null, setTargetAtTime(value) {this.value = value;}};
  const context = {state: 'running', currentTime: 0, destination: {}, createGain: () => ({gain, connect() {}, disconnect() {}}),
    suspend() {this.state = 'suspended'; return Promise.resolve();}, resume() {this.state = 'running'; return Promise.resolve();}, close: () => Promise.resolve()};
  const kept = store(), sound = new InterfaceSound({document, window: {}, storage: kept, cues: {}, createContext: () => context, settings: set}).start();
  assert.equal(sound.silent, false);
  assert.equal(sound.wake(), true);
  near(gain.value, 1, 'at the defaults the tones are played as drawn');
  set.set({interface: .35});
  near(gain.value, .5);
  set.set({master: .3});
  near(gain.value, .25);
  // Its own setter writes to the set and nowhere else.
  sound.setLevel(.7);
  assert.equal(set.value.interface, .7);
  assert.equal(kept.map.size, 0, 'nothing is kept under the old key');
  // Switched off anywhere, it is silent and lets go of the device.
  set.set({enabled: false});
  assert.equal(sound.silent, true);
  assert.equal(context.state, 'suspended');
  assert.equal(sound.wake(), false);
  set.set({enabled: true, master: 0});
  assert.equal(sound.silent, true, 'overall at nothing is silence too');
  set.set({master: .6});
  assert.equal(sound.silent, false);
  sound.destroy();
  assert.equal(set.watchers.size, 0);
});

test('the map\'s controls are views of the set, and the map\'s engine is given its share of it', async () => {
  const ids = ['sound-toggle', 'sound-volume', 'sound-volume-value', 'sound-status', 'sound-aircraft', 'sound-aircraft-value', 'sound-traffic', 'sound-traffic-value',
    'sound-environment', 'sound-environment-value'];
  const elements = Object.fromEntries(ids.map(id => [id, {value: '', textContent: '', setAttribute(key, value) {this[key] = value;}}]));
  const listeners = new Map(), document = {hidden: false, activeElement: null, getElementById: id => elements[id] ?? null,
    addEventListener: (kind, listener) => listeners.set(kind, listener), removeEventListener: kind => listeners.delete(kind)};
  const calls = [], audio = {volume: .45, enabled: false, trafficVolume: .65, environmentVolume: .45, aircraftVolume: 1, context: {state: 'running'},
    setVolume(value) {this.volume = value;}, setMix(channel, value) {this[channel + 'Volume'] = value;},
    enable() {calls.push('enable'); this.enabled = true; return Promise.resolve(true);}, disable() {calls.push('disable'); this.enabled = false;},
    update() {}, setHidden: () => Promise.resolve(), setResting() {}, destroy: () => Promise.resolve()};
  const kept = store(), set = new SoundSettings({storage: kept});
  set.set({master: .3, ambient: .3, aircraft: .5});
  const controls = new EntitySoundControls({document, audio, readSample: () => null, settings: set});
  near(audio.volume, .225); near(audio.environmentVolume, .225); assert.equal(audio.aircraftVolume, .5); assert.equal(audio.trafficVolume, .65);
  assert.deepEqual(['sound-volume', 'sound-aircraft', 'sound-traffic', 'sound-environment'].map(id => [elements[id].value, elements[id + '-value'].textContent]),
    [['30', '30%'], ['50', '50%'], ['65', '65%'], ['30', '30%']], 'the rows show the set, not the engine');
  // A row moved changes the set, and the engine follows.
  elements['sound-volume'].value = '60'; elements['sound-volume'].oninput({isTrusted: true});
  assert.equal(set.value.master, .6); near(audio.volume, .45);
  elements['sound-traffic'].value = '20'; elements['sound-traffic'].oninput();
  assert.equal(set.value.traffic, .2); assert.equal(audio.trafficVolume, .2);
  assert.ok(![...kept.map.keys()].some(key => key.endsWith('.v1')), 'nothing is kept under the map\'s old keys');
  // The switch: from the map's own button, and from anywhere else.
  await controls.activate();
  assert.equal(audio.enabled, true);
  elements['sound-toggle'].onclick();
  assert.equal(set.value.enabled, false);
  assert.equal(audio.enabled, false); assert.equal(controls.preferred, false);
  assert.equal(elements['sound-toggle']['aria-pressed'], 'false');
  set.set({enabled: true});
  await Promise.resolve(); await Promise.resolve();
  assert.equal(controls.preferred, true); assert.equal(audio.enabled, true);
  assert.equal(elements['sound-toggle']['aria-pressed'], 'true');
  await controls.destroy();
  assert.equal(set.watchers.size, 0);
});
