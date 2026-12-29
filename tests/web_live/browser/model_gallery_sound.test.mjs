// The Library's 3D model page and the interface sounds (2026-12-09 sound plan, table 10.14): the page is built as
// a browser holds it, shell/sound listens on it as it does in the app, and what it would play is written down.
// The two sounds the page asks for itself are a seat taken or left and the end of a turntable film. The rotor
// and the touchdown are no interface sounds: they are the model's own, played by the stage (library_stage_sound.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {miniDocument, miniEvent} from './shell_dom.mjs';
import {InterfaceSound} from '../../../platform/web/shell/sound/interface_sound.js';
// The page reads the renderer's own weather table by the path the server gives it.
registerHooks({resolve:(id,ctx,next)=>next(id.startsWith('/visualization/')?new URL('../../../visualization/web/'+id.slice(15),import.meta.url).href:id,ctx)});
const {ModelGalleryStudio}=await import('../../../solutions/cinema/studio/ui/model_gallery_studio.js');

test('detailed scenery starts on outdoors and does not appear for a cutout or a studio shot',async()=>{
  const {studio,press}=page();
  studio.paintShoot();assert.equal(studio.backgroundDetail.hidden,true);
  Object.assign(studio.settings,{landscape:'city',background:'look'});
  studio.paintShoot();assert.equal(studio.backgroundDetail.hidden,false);
  assert.equal(studio.backgroundDetail.getAttribute('aria-checked'),'true');
  await press(studio.backgroundDetail);assert.equal(studio.save.detail,false);
  await press(studio.clearButton);assert.equal(studio.backgroundDetail.hidden,true);
  await press(studio.clearButton);assert.equal(studio.backgroundDetail.hidden,false);
  assert.equal(studio.save.detail,false);
});

test('only motion owns the wiper and automatic mode still follows the shoot weather',async()=>{
  const {studio,document}=page();
  assert.ok(studio.motion.wiper.node.hidden);
  assert.equal(document.querySelectorAll('.mg-shoot select').some(node=>node.getAttribute('aria-label')?.includes('와이퍼')),false);
  studio.stage={set(){},scenery:{visible:true}};
  studio.facts={clips:[],rotors:4,motion:{wiper:true,gear:'wheels',views:[]}};
  Object.assign(studio.settings,{landscape:'city',weather:'snow'});
  studio.paintShoot();
  assert.equal(studio.motion.wiper.node.hidden,false);
  assert.equal(studio.motion.wiper.auto.textContent,'자동 (눈)');
  studio.motion.wiper.select.value='low';studio.motion.wiper.select.onchange();
  await studio.motionAction('cruise',{rpm:.65});
  assert.equal(studio.settings.wiper,'low');
  studio.motion.wiper.select.value='off';studio.motion.wiper.select.onchange();
  assert.equal(studio.settings.wiper,'off');
  await studio.motionAction('reset',{});
  assert.equal(studio.settings.wiper,'auto');
  studio.facts.motion.wiper=false;studio.paintMotion();
  assert.ok(studio.motion.wiper.node.hidden);
});

test('the background picker loads the indoor sets and the neon aerial preset',()=>{
  const {studio}=page();
  for(const id of ['hangar','hangar_night','tunnel','neon']){
    studio.scenePick.select.value=id;studio.scenePick.select.onchange();
    assert.equal(studio.settings.look,id);
    assert.equal(studio.settings.landscape,id==='neon'?'city':'studio');
    assert.equal(studio.scenePick.select.value,id);
  }
  assert.deepEqual([studio.settings.neon,studio.settings.time,studio.settings.weather],[true,'night','clear']);
  assert.equal(studio.settings.altitude,150);
});

test('the satellite background picker exposes geographic and framing controls only when relevant',()=>{
  const {studio}=page();
  const select=id=>{studio.scenePick.select.value=id;studio.scenePick.select.onchange();};
  select('aurora');assert.equal(studio.spaceTools.hidden,false);
  assert.equal(studio.spaceRegion.select.value,'arctic');
  studio.spaceRegion.select.value='korea';studio.spaceRegion.select.onchange();
  const roll=studio.skyControls.find(control=>control.key==='skyRoll');
  roll.input.value='23';roll.input.oninput();assert.equal(studio.settings.skyRoll,23);
  select('earth_day');assert.equal(studio.spaceRegion.select.value,'korea');
  assert.equal(studio.settings.skyRoll,-12);
  select('galaxy');assert.ok(studio.spaceRegion.node.hidden);
  assert.ok(studio.skyControls.find(control=>control.key==='cloudCover').row.hidden);
  select('orbit');assert.equal(studio.spaceTools.hidden,true);
  select('studio');assert.equal(studio.settings.look,'studio');
});

test('a motor fault is optional, stays through motion presets, and clears on reset',async()=>{
  const {studio}=page();
  studio.stage={set(){},scenery:{visible:false}};
  studio.asset={group:'uam'};
  studio.facts={clips:[],rotors:4,motion:{tilt:true,views:[]}};
  studio.motionPresets();studio.paintMotion();
  assert.equal(studio.faultRow.hidden,false);
  studio.motorSelect.value='2';studio.motorSelect.onchange();
  studio.faultSelect.value='fire';studio.faultSelect.onchange();
  await studio.motionAction('cruise',{rpm:.6,tilt:90});
  assert.equal(studio.settings.motor,2);
  assert.equal(studio.settings.fault,'fire');
  assert.equal(studio.faultHint.hidden,false);
  await studio.motionAction('reset',{});
  assert.equal(studio.settings.fault,'off');
  studio.facts.rotors=0;studio.paintMotion();
  assert.ok(studio.faultRow.hidden);
});

test('Cinema can clear the frame and bring back the same panels without losing shot settings',()=>{
  const {studio:s}=page();
  const entries=()=>[...s.panels.panels.values()].map(p=>p.open);
  const start=entries(),settings={...s.save};
  s.panelButton.onclick();
  assert.equal(s.panels.root.hidden,true);
  assert.equal(s.panelButton.getAttribute('aria-label'),'패널 표시');
  s.panelButton.onclick();
  assert.equal(s.panels.root.hidden,false);
  assert.deepEqual(entries(),start);
  assert.deepEqual(s.save,settings);
  s.guideButton.onclick();
  assert.equal(s.guideButton.getAttribute('aria-checked'),'false');
  s.active=true;
  const pressKey=(code,key)=>s.onKey({code,key,preventDefault(){},stopPropagation(){}});
  pressKey('KeyH','h');
  assert.ok(s.panels.root.hidden);
  assert.ok(!s.shutter.hidden);
  pressKey('Escape','Escape');
  assert.ok(!s.panels.root.hidden);
  assert.ok(s.shutter.hidden);
  assert.deepEqual(entries(),start);
});

function page() {
  const document = miniDocument(), store = new Map(), heard = [];
  // The small DOM stamps the target on what it dispatches, which a real CustomEvent refuses.
  class PlainEvent {constructor(type, {detail} = {}) {this.type = type; this.detail = detail;}}
  const window = {CustomEvent: PlainEvent, setTimeout: () => 0, clearTimeout() {}, location: {search: ''}, matchMedia: () => ({matches: false})};
  document.defaultView = window;
  const sound = new InterfaceSound({document, window, storage: {getItem: () => null, setItem() {}}, cues: {}, createContext: () => null}).start();
  // A kind, or [kind, detail] when it carries one.
  sound.cue = (kind, {kind: _kind, ...detail} = {}) => {heard.push(Object.keys(detail).length ? [kind, detail] : kind);};
  const host = document.createElement('div');
  document.body.append(host);
  const storage = {getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value))};
  const studio = new ModelGalleryStudio({document, window, host, storage, fetch: async () => ({ok: false, status: 503}),
    style: async () => {}, runtime: async () => ({}), makeStage: async () => null});
  studio.build();
  // A press as the app hears it: shell/sound first, then the control's own handler, and a switch told after it.
  const press = async node => {
    const from = heard.length;
    node.dispatchEvent(miniEvent('click', {isTrusted: true, button: 0}));
    await new Promise(resolve => setTimeout(resolve, 2));
    return heard.slice(from);
  };
  return {studio, document, heard, press};
}

test('each press of the model page is heard as the plan says', async () => {
  const {studio, document, press} = page();
  studio.stage = {playing: false, setPlaying(on) {this.playing = on;}, set() {}, fit() {}, seat() {}, touchdown() {}};
  const tool = name => document.querySelectorAll('.mg-tools button').find(button => (button.getAttribute('aria-label') ?? button.textContent) === name);
  assert.deepEqual(await press(tool('처음 시점')), ['ui.tab']);
  assert.deepEqual([...studio.angleMenu.children].map(option=>option.textContent),['사선','정면','후면','좌측','우측','상면','하면']);
  // The turntable, the rotor and the clip stand side by side and are still switches of their own.
  assert.deepEqual(await press(tool('자동 회전')), ['ui.on']);
  assert.deepEqual(await press(tool('로터 회전')), ['ui.on']);
  assert.deepEqual(await press(tool('자동 회전')), ['ui.off'], 'the rotor stays on: this is no choice of a set');
  assert.deepEqual(await press(tool('로터 회전')), ['ui.off']);
  assert.deepEqual([await press(tool('동작 재생')), await press(tool('동작 재생'))], [['ui.on'], ['ui.off']]);
  // The looks are one choice of a set: another one is a change of view, the one showing is nothing.
  const looks = [...studio.lookButtons.values()], other = looks.find(button => button.getAttribute('aria-pressed') !== 'true');
  assert.deepEqual(await press(other), ['ui.tab']);
  assert.deepEqual(await press(other), []);
  // A picture saved is a shutter, from the bar's main button as from the panel's; a film is heard beginning.
  Object.assign(studio, {saveStill: async () => null, saveFilm: async () => null, select: async () => {}});
  for (const button of [studio.saveButton, studio.stillButton, studio.filmButton]) button.disabled = false;
  assert.deepEqual(await press(studio.saveButton), ['ui.shutter'], 'not the tick of a main button');
  assert.deepEqual(await press(studio.stillButton), ['ui.shutter']);
  assert.deepEqual(await press(studio.filmButton), ['ui.on']);
  // A model picked is a tick. The touchdown keeps to itself.
  studio.tiles = new Map();
  const tile = studio.tile({id: 'kp2a', title: 'KP-2A'});
  studio.list.append(tile);
  assert.deepEqual(await press(tile), ['ui.tick']);
  assert.deepEqual(await press(studio.touchdownButton), []);
});

test('a seat taken and a seat left are heard as a door', () => {
  const {studio, heard} = page();
  studio.asset = {id: 'kp2a', motion: {views: [{id: 'pilot', label: '조종석'}, {id: 'cabin', label: '객실'}]}};
  studio.setSeat('pilot');
  studio.setSeat('cabin');
  studio.setSeat('out');
  assert.deepEqual(heard, ['trn.seat', 'trn.seat', ['trn.seat', {variant: 'out'}]]);
});

test('a turntable film is heard ending, drawn out or cancelled, and not when the page was left or no film began', async () => {
  const {studio, heard} = page();
  const film = async record => {
    Object.assign(studio, {active: true, facts: {}, stage: {record}, paintTools() {}, download() {}});
    return studio.saveFilm();
  };
  assert.ok(await film(async () => ({size: 1})));
  assert.deepEqual(heard, ['ui.off'], 'its start was the button\'s own press');
  assert.equal(await film(async () => {throw Object.assign(new Error('stopped'), {name: 'AbortError'});}), null);
  assert.deepEqual(heard, ['ui.off', 'ui.off'], 'cancelled, it is over as well');
  // Leaving the page stops the film without a sound of the page's.
  assert.equal(await film(async () => {studio.active = false; throw Object.assign(new Error('left'), {name: 'AbortError'});}), null);
  assert.equal(heard.length, 2);
  // Nothing to film: nothing begun, nothing heard.
  Object.assign(studio, {active: true, facts: null});
  assert.equal(await studio.saveFilm(), null);
  assert.equal(heard.length, 2);
});
