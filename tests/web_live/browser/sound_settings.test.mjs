// One set of sound settings for the whole application (2026-12-09 sound plan, 4.5): the store, the one control
// that shows it, the sidebar row that opens the control in every domain, and the players that read it (the
// interface's own sounds and the map; the drone studio's reading is drone_studio_sound.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {miniEvent} from './shell_dom.mjs';
import {pageDocument} from './page_dom.mjs';
import {SETTINGS_KEY, SOUND_DEFAULTS, SOUND_ITEMS, SoundSettings, droneLevels, formerSettings, interfaceGain, mapLevels,
  readSoundSettings, soundSettings, soundSettingsOf} from '../../../platform/web/shell/sound/sound_settings.js';
import {SoundPanel} from '../../../platform/web/shell/sound/sound_panel.js';
import {InterfaceSound} from '../../../platform/web/shell/sound/interface_sound.js';
import {EntitySoundControls} from '../../../solutions/aam/integrated_operations/ui/audio/entity_sound_controls.js';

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

test('the control shows the set as a switch, one level and four folded ones, in the one order, and changes it', () => {
  const document = pageDocument(), set = new SoundSettings({storage: store()});
  const panel = new SoundPanel({document, settings: set});
  const shown = () => [...panel.rows.values()].map(({root}) => [root.children[0].textContent, root.querySelector('input').value]);
  assert.equal(panel.switch.getAttribute('role'), 'switch');
  assert.equal(panel.switch.getAttribute('aria-checked'), 'true');
  assert.deepEqual(shown().map(([name, value]) => [name, String(value)]), [['전체 음량', '60'], ['조작음과 알림', '70'], ['기체', '100'], ['주변 기체', '65'], ['환경', '60']]);
  assert.equal(panel.fold.querySelectorAll('.adt-slide').length, 4, 'the kinds of sound are folded under 세부');
  // A row moved is the set changed.
  const ambient = panel.rows.get('ambient').root.querySelector('input');
  ambient.value = '35'; ambient.dispatchEvent(miniEvent('input'));
  assert.equal(set.value.ambient, .35);
  // Changed anywhere else, it is shown here.
  set.set({interface: .2});
  assert.equal(String(shown()[1][1]), '20');
  // The switch is the whole sound; off, the levels are out of use.
  panel.switch.click();
  assert.equal(set.value.enabled, false);
  assert.equal(panel.switch.getAttribute('aria-checked'), 'false');
  assert.ok([...panel.rows.values()].every(({root}) => root.querySelector('input').disabled));
  panel.switch.click();
  panel.setLanguage('en');
  assert.deepEqual(shown().map(([name]) => name), ['Master volume', 'Interface', 'Aircraft', 'Other aircraft', 'Surroundings']);
  // Gone, it follows nothing.
  panel.destroy();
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
