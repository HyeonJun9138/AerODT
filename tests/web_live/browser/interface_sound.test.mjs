import test from 'node:test';
import assert from 'node:assert/strict';
import {InterfaceSound, repeatGap, LEVEL_KEY, DUCK_EVENT} from '../../../platform/web/shell/sound/interface_sound.js';
import {pressCue, toggleCue, toggleState} from '../../../platform/web/shell/sound/press_cues.js';
import {soundCue, soundMuted, CUE_EVENT} from '../../../platform/web/shell/sound/cue.js';
import * as cues from '../../../visualization/web/sound_cues.js';
import {miniDocument, miniEvent, build} from './shell_dom.mjs';

// The five notes of D major the plan allows, over the octaves the tones use.
const SCALE_HZ = [246.94, 293.665, 440, 493.883, 587.33, 659.255, 739.989, 880, 987.767, 1174.659, 1479.978];

class Param {constructor(value = 0) {this.value = value; this.targets = [];} setTargetAtTime(value, at, tau) {this.targets.push([value, at, tau]); this.value = value;}}
class Node {
  constructor(context, kind) {this.context = context; this.kind = kind; this.to = []; context.made.push(this);}
  connect(node) {this.to.push(node); return node;}
  disconnect() {this.to = []; this.disconnected = true;}
}
class Context {
  constructor() {this.made = []; this.state = 'running'; this.sampleRate = 48000; this.currentTime = 0; this.destination = {kind: 'destination'}; this.started = [];}
  createGain() {const node = new Node(this, 'gain'); node.gain = new Param(1); return node;}
  createStereoPanner() {const node = new Node(this, 'panner'); node.pan = new Param(0); return node;}
  createBuffer(channels, length, rate) {return {channels, length, rate, copyToChannel(data) {this.data = data;}};}
  createBufferSource() {
    const node = new Node(this, 'source'); node.playbackRate = new Param(1);
    node.start = () => {this.started.push(node);};
    return node;
  }
  resume() {this.state = 'running'; return Promise.resolve();}
  suspend() {this.state = 'suspended'; return Promise.resolve();}
  close() {this.state = 'closed'; return Promise.resolve();}
}

function page({storage = {}, hidden = false} = {}) {
  const document = miniDocument();
  document.hidden = hidden;
  const kept = new Map(Object.entries(storage));
  const store = {getItem: key => kept.has(key) ? kept.get(key) : null, setItem: (key, value) => kept.set(key, String(value))};
  const context = new Context();
  let now = 1000;
  // The small DOM stamps the target on what it dispatches, which a real CustomEvent refuses.
  class PlainEvent {constructor(type, {detail} = {}) {this.type = type; this.detail = detail;}}
  const window = {matchMedia: () => ({matches: window.reduced === true}), CustomEvent: PlainEvent};
  document.defaultView = window;
  const sound = new InterfaceSound({document, window, storage: store, cues, createContext: () => context,
    clock: () => now, random: () => .75}).start();
  const press = (node, props = {}) => node.dispatchEvent(miniEvent('click', {isTrusted: true, button: 0, ...props}));
  const down = () => document.documentElement.dispatchEvent(miniEvent('pointerdown', {isTrusted: true}));
  return {document, window, context, sound, kept, press, down, advance: ms => {now += ms;},
    add: spec => {const node = build(document, spec); document.body.append(node); return node;},
    ended: () => {for (const source of context.started.splice(0)) source.onended?.();}};
}

test('every interface tone is drawn from the five notes of D major, at the level and length the plan gives', () => {
  for (const preset of [['ui.tick', .04, -30], ['ui.tab', .055, -30], ['ui.open', .13, -32], ['ntf.done', .9, -22], ['ntf.warning', .56, -16], ['ntf.end', 1.1, -24]]) {
    const [id, seconds, peak] = preset, data = cues.renderCue(id, {});
    assert.equal(data.length, Math.round(seconds * 48000), id);
    const top = data.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
    assert.ok(Math.abs(20 * Math.log10(top) - peak) < .05, `${id} peaks at ${peak} dBFS`);
  }
  // The strongest partial of each sustained tone is one of the allowed notes.
  const strongest = (data, rate) => {
    let best = 0, at = 0;
    for (const hz of SCALE_HZ.concat([311, 523, 698, 932, 1046, 1318])) {
      let re = 0, im = 0;
      for (let i = 0; i < data.length; i++) {re += data[i] * Math.cos(2 * Math.PI * hz * i / rate); im += data[i] * Math.sin(2 * Math.PI * hz * i / rate);}
      const power = re * re + im * im;
      if (power > best) {best = power; at = hz;}
    }
    return at;
  };
  for (const id of ['ui.on', 'ui.pick', 'ui.place', 'ntf.receive', 'ntf.info', 'ntf.caution', 'ntf.error', 'ntf.done', 'ntf.start'])
    assert.ok(SCALE_HZ.includes(strongest(cues.renderCue(id, {}), 48000)), `${id} sits on the scale`);
});

test('nothing is opened by loading or constructing; the first press makes the context and a cue before it is silent', () => {
  const p = page();
  assert.equal(p.sound.context, null);
  assert.equal(soundCue('ntf.done', {}, p.document), true);
  assert.equal(p.sound.context, null, 'a cue never opens the audio device');
  assert.equal(p.context.started.length, 0);
  p.down();
  assert.equal(p.sound.context, p.context);
  assert.equal(p.sound.bus.to[0], p.context.destination);
  soundCue('ntf.done', {}, p.document);
  assert.equal(p.context.started.length, 1);
  assert.equal(p.context.started[0].buffer.length, Math.round(.9 * 48000));
});

test('a drag on the map does not open the audio device; the click after a plain press does', () => {
  const p = page(), map = p.add(['canvas']);
  const press = () => map.dispatchEvent(miniEvent('pointerdown', {isTrusted: true}));
  press();
  assert.equal(p.sound.context, null, 'opening it takes a frame or two, and a drag has just begun');
  p.press(map);
  assert.equal(p.sound.context, p.context);
  // Once it is open, a press may wake it again: that costs nothing.
  p.context.state = 'suspended';
  press();
  assert.equal(p.context.state, 'running');
});

// The map answers a pick at the end of the press, before the browser sends the click (Cesium's LEFT_CLICK, in the browser
// 2026-12-29), and the browser sends a click after a drag as well.
test('the first pick on the map is heard, and after a drag the device is opened once the map rests', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const p = page(), map = p.add(['canvas']);
  const at = (type, x) => map.dispatchEvent(miniEvent(type, {isTrusted: true, clientX: x, clientY: 40}));
  at('pointerdown', 10); at('pointerup', 190); p.press(map);
  t.mock.timers.tick(500);
  assert.equal(p.sound.context, null, 'the map still glides when a drag ends');
  at('pointerdown', 10); t.mock.timers.tick(5000);
  assert.equal(p.sound.context, null, 'nor in the next drag');
  at('pointerup', 12);
  soundCue('ui.pick', {variant: 'aircraft'}, p.document);
  assert.equal(p.context.started.length, 1);
  const q = page();
  q.add(['canvas']).dispatchEvent(miniEvent('pointerdown', {isTrusted: true, clientX: 0, clientY: 0}));
  q.document.body.children.at(-1).dispatchEvent(miniEvent('pointerup', {isTrusted: true, clientX: 90, clientY: 0}));
  t.mock.timers.tick(2000);
  soundCue('ntf.warning', {}, q.document);
  assert.equal(q.context.started.length, 1, 'a warning is heard though the map was only dragged');
});

test('a press sounds by what was pressed: primary, segment, switch, card, and silence for the rest', () => {
  const p = page();
  const primary = p.add(['button.adt-btn.adt-btn--primary']), plain = p.add(['button.adt-btn']), icon = p.add(['button.adt-btn.adt-icon-btn']);
  const seg = p.add(['div.adt-seg', {}, ['button', {'aria-pressed': 'true'}], ['button', {'aria-pressed': 'false'}]]);
  const card = p.add(['button.home-card']), row = p.add(['button.adt-nav__row']);
  const link = p.add(['a', {href: '#'}]), inner = p.add(['button.adt-btn.adt-btn--primary', {}, ['span']]);
  assert.deepEqual(pressCue(primary, p.document), {kind: 'ui.tick', detail: {}});
  assert.equal(pressCue(plain, p.document), null);
  assert.equal(pressCue(icon, p.document), null);
  assert.equal(pressCue(seg.children[0], p.document), null, 'the segment already showing is silent');
  assert.deepEqual(pressCue(seg.children[1], p.document), {kind: 'ui.tab', detail: {}});
  assert.equal(pressCue(card, p.document).kind, 'ui.tick');
  assert.equal(pressCue(row, p.document).kind, 'ui.tick');
  assert.equal(pressCue(link, p.document), null);
  assert.equal(pressCue(inner.children[0], p.document).kind, 'ui.tick', 'a press on what is inside a button is a press on the button');
  primary.disabled = true;
  assert.equal(pressCue(primary, p.document), null);
});

test('disclosures speak once after a real change, selected radios and busy controls stay quiet', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const p = page(), fold = p.add(['details', {}, ['summary']]);
  p.press(fold.children[0]); t.mock.timers.tick(1);
  assert.equal(p.context.started.length, 0);
  p.press(fold.children[0]); fold.open = true; t.mock.timers.tick(1);
  assert.equal(p.context.started.length, 1);
  assert.equal(pressCue(p.add(['button', {role:'radio', 'aria-checked':'true'}]), p.document), null);
  assert.equal(pressCue(p.add(['button', {role:'radio', 'aria-checked':'false'}]), p.document).kind, 'ui.tab');
  assert.equal(pressCue(p.add(['button.adt-btn--primary', {'aria-busy':'true'}]), p.document), null);
  assert.equal(pressCue(p.add(['button', {'aria-haspopup':'menu'}]), p.document).kind, 'ui.tick');
});

test('a page names its own sound, silences a region, and a ladder gives each step its place', () => {
  const p = page();
  const named = p.add(['button', {'data-sound': 'ntf.start'}]);
  const hush = p.add(['div', {'data-sound': 'none'}, ['button.adt-btn.adt-btn--primary']]);
  const speeds = p.add(['div', {}, ...[1, 2, 4, 6, 8, 10].map(() => ['button', {'data-sound': 'ui.step', 'aria-pressed': 'false'}])]);
  assert.deepEqual(pressCue(named, p.document), {kind: 'ntf.start', detail: {}});
  assert.equal(pressCue(hush.children[0], p.document), null);
  assert.deepEqual(pressCue(speeds.children[4], p.document), {kind: 'ui.step', detail: {index: 4}});
  speeds.children[2].setAttribute('aria-pressed', 'true');
  assert.equal(pressCue(speeds.children[2], p.document), null, 'the speed already chosen is silent');
  // The step is the note: the sixth speed is the sixth note of the ladder.
  p.down();
  p.press(speeds.children[5]);
  const sixth = cues.renderCue('ui.step', {step: 10});
  assert.deepEqual([...p.context.started[0].buffer.data.slice(0, 64)], [...sixth.slice(0, 64)]);
});

test('a switch is heard as what the press did to it: on, off, one of a set, or nothing', async () => {
  const p = page();
  p.down();
  const toggle = p.add(['button.adt-switch', {role: 'switch', 'aria-checked': 'false'}]);
  toggle.onclick = () => toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true'));
  assert.equal(toggleState(toggle), false);
  p.press(toggle);
  assert.equal(p.context.started.length, 0, 'not before its own handler has run');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(p.context.started.length, 1);
  const on = cues.renderCue('ui.on', {});
  assert.deepEqual([...p.context.started[0].buffer.data.slice(0, 32)], [...on.slice(0, 32)]);
  assert.equal(toggleCue(false, true), 'ui.on');
  assert.equal(toggleCue(true, false), 'ui.off');
  assert.equal(toggleCue(true, true), null);
  assert.equal(toggleCue(false, true, true), 'ui.tab');
  assert.equal(toggleCue(true, false, true), 'ui.off');
  // Pressed-or-not buttons side by side: one choice of a set if pressing one lets another go,
  // so many switches if not.
  const set = p.add(['div', {}, ['button', {'aria-pressed': 'true'}], ['button', {'aria-pressed': 'false'}]]);
  assert.deepEqual(pressCue(set.children[1], p.document), {toggle: set.children[1], others: [set.children[0]]});
  set.children[1].onclick = () => {set.children[0].setAttribute('aria-pressed', 'false'); set.children[1].setAttribute('aria-pressed', 'true');};
  p.ended(); p.advance(500);
  p.press(set.children[1]);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([...p.context.started.at(-1).buffer.data.slice(0, 32)], [...cues.renderCue('ui.tab', {}).slice(0, 32)], 'one of a set: a change of view');
  const layers = p.add(['div', {}, ['button', {'aria-pressed': 'true'}], ['button', {'aria-pressed': 'false'}]]);
  layers.children[1].onclick = () => layers.children[1].setAttribute('aria-pressed', 'true');
  p.ended(); p.advance(500);
  p.press(layers.children[1]);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([...p.context.started.at(-1).buffer.data.slice(0, 32)], [...on.slice(0, 32)], 'a switch among switches: on');
  const alone = p.add(['div', {}, ['button', {'aria-pressed': 'false'}]]);
  assert.deepEqual(pressCue(alone.children[0], p.document).others, []);
  // A switch whose own handler already spoke for the press (leaving the cockpit) adds nothing.
  const track = p.add(['div', {}, ['button', {'aria-pressed': 'false'}]]).children[0];
  track.onclick = () => {track.setAttribute('aria-pressed', 'true'); p.sound.cue('trn.seat', {variant: 'out'});};
  p.ended(); p.advance(500);
  p.press(track);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(p.context.started.length, 1, 'one sound for the action');
  assert.equal(p.context.started[0].buffer.length, Math.round(.16 * 48000), 'and it is the seat');
  // A top bar button that stands for a rail button sounds as the rail's.
  const rail = p.add(['button#sound-toggle', {'aria-pressed': 'true'}]), standIn = p.add(['button.adt-btn', {'data-for': 'sound-toggle'}]);
  assert.equal(pressCue(standIn, p.document).toggle, rail);
});

test('the same sound is not heard again at once, and never quite the same twice', () => {
  const p = page();
  p.down();
  assert.equal(p.sound.cue('ui.tick'), true);
  p.advance(50);
  assert.equal(p.sound.cue('ui.tick'), false, 'inside 90 ms');
  p.advance(60);
  assert.equal(p.sound.cue('ui.tick'), true);
  const [first, second] = p.context.started;
  assert.equal(first.playbackRate.value, 1);
  assert.ok(second.playbackRate.value > 1 && second.playbackRate.value < 2 ** (.16 / 12), 'within 0.15 of a semitone');
  assert.equal(repeatGap('ntf.done'), 10000);
  assert.equal(repeatGap('ntf.caution'), 4000);
  assert.equal(repeatGap('ntf.receive'), 250);
  assert.equal(p.sound.cue('ntf.caution'), true);
  p.advance(3000);
  assert.equal(p.sound.cue('ntf.caution'), false);
  p.advance(1100);
  assert.equal(p.sound.cue('ntf.caution'), true);
});

test('one action, one sound: a window opened by a press just heard says nothing, and a burst is lowered', () => {
  const p = page();
  p.down();
  p.sound.cue('ui.tick');
  p.advance(100);
  assert.equal(p.sound.cue('ui.open'), false);
  p.advance(100);
  assert.equal(p.sound.cue('ui.open'), true);
  p.ended();
  // A finished job announced as the review window opens is heard alone.
  p.advance(5000);
  assert.equal(p.sound.cue('ntf.done'), true);
  assert.equal(p.sound.cue('ui.open'), false);
  p.ended();
  p.advance(5000);
  const before = p.context.started.length;
  for (let i = 0; i < 7; i++) {p.sound.cue('ui.tab'); p.ended(); p.advance(120);}
  const gains = p.context.made.filter(node => node.kind === 'gain' && node !== p.sound.bus).slice(-7).map(node => node.gain.value);
  assert.equal(p.context.started.length, 0);
  assert.equal(before, 0);
  assert.ok(gains[6] < gains[0] * .6, 'after five in two seconds the rest are 6 dB down');
});

test('no more than two at once of a kind; a sound that ended frees its place and its nodes', () => {
  const p = page();
  p.down();
  assert.equal(p.sound.cue('ntf.info'), true);
  assert.equal(p.sound.cue('ntf.receive'), true);
  assert.equal(p.sound.cue('ntf.error'), false);
  const first = p.context.started[0];
  p.ended();
  assert.equal(first.disconnected, true);
  assert.equal(p.sound.active.ntf, 0);
  assert.equal(p.sound.cue('ntf.error'), true);
});

test('former names still work, a quick job is acknowledged rather than celebrated, a pick leans to its side', () => {
  const p = page();
  p.down();
  p.document.dispatchEvent({type: CUE_EVENT, detail: {kind: 'received'}});
  assert.equal(p.context.started.at(-1).buffer.length, Math.round(.2 * 48000), 'received is ntf.receive');
  p.advance(500);
  p.sound.cue('ntf.done', {elapsedMs: 1200});
  assert.equal(p.context.started.at(-1).buffer.length, Math.round(.08 * 48000), 'ui.on in place of the completion chime');
  p.advance(500);
  p.sound.cue('ui.pick', {variant: 'aircraft', pan: -.9});
  const panner = p.context.made.find(node => node.kind === 'panner');
  assert.equal(panner.pan.value, -.3);
  assert.equal(p.sound.cue('nonsense'), false);
  assert.equal(p.sound.cue('evt.touchdown'), false, 'aircraft events belong to the scene, not the interface');
});

test('camera moves get a brief accent, short hops and reduced motion are silent', () => {
  const p = page();
  p.down();
  assert.equal(p.sound.cue('trn.fly', {duration: 1.6, distanceM: 300}), false);
  assert.equal(p.sound.cue('trn.fly', {duration: 1.6, distanceM: 6000}), true);
  assert.equal(p.context.started[0].buffer.length, Math.round((.18 + 1 / 15) * 48000));
  p.ended();
  p.advance(1000);
  p.sound.cue('trn.enter', {variant: 'long'});
  assert.equal(p.context.started[0].buffer.length, Math.round(.58 * 48000));
  p.ended();
  p.advance(1000);
  p.window.reduced = true;
  assert.equal(p.sound.cue('trn.enter'), false);
  assert.equal(p.sound.cue('trn.fly', {duration: 2, distanceM: 6000}), false);
  assert.equal(p.sound.cue('ui.tick'), true, 'presses and notices are not motion');
});

test('a warning asks the scene to step back; the whole-sound switch and a hidden page silence everything', () => {
  const p = page();
  p.down();
  const ducks = [];
  p.document.addEventListener(DUCK_EVENT, event => ducks.push(event.detail));
  p.sound.cue('ntf.warning');
  p.sound.cue('ntf.caution');
  assert.deepEqual(ducks, [{db: -6, seconds: .8}, {db: -3, seconds: .8}]);
  p.ended();
  p.advance(9000);
  soundMuted('all', true, p.document);
  assert.equal(p.sound.cue('ntf.warning'), false);
  assert.equal(p.context.state, 'suspended');
  soundMuted('all', false, p.document);
  p.document.hidden = true;
  assert.equal(p.sound.cue('ntf.warning'), false);
  p.document.hidden = false;
  assert.equal(p.sound.cue('ntf.warning'), true);
  // Switched off on the map before this page was opened: off here too.
  const off = page({storage: {'aerodt.sound.enabled.v1': 'false'}});
  off.down();
  assert.equal(off.sound.context, null);
});

test('the level is kept, drives the bus, and zero is silence', () => {
  const p = page({storage: {[LEVEL_KEY]: JSON.stringify({level: .35})}});
  assert.equal(p.sound.level, .35);
  p.down();
  assert.equal(p.sound.bus.gain.value, .5);
  p.sound.setLevel(.7);
  assert.equal(p.sound.bus.gain.value, 1);
  assert.equal(JSON.parse(p.kept.get(LEVEL_KEY)).level, .7);
  p.sound.setLevel(0);
  assert.equal(p.sound.cue('ui.tick'), false);
});

test('every dialog opens and closes with one sound, except the covers that are not windows', () => {
  const p = page();
  p.down();
  const dialog = p.add(['dialog']), home = p.add(['dialog#home']), details = p.add(['details']);
  const toggle = (node, newState) => node.dispatchEvent(miniEvent('toggle', {newState, bubbles: false}));
  toggle(home, 'open'); toggle(details, 'open');
  assert.equal(p.context.started.length, 0);
  toggle(dialog, 'open');
  assert.equal(p.context.started.at(-1).buffer.length, Math.round(.13 * 48000));
  p.advance(400);
  toggle(dialog, 'closed');
  assert.equal(p.context.started.at(-1).buffer.length, Math.round(.1 * 48000));
});

test('a window is heard only when the viewer has just asked for it', () => {
  const p = page();
  p.down();
  assert.equal(p.sound.cue('ui.open', {reason: 'window'}), true, 'opened by the press just made');
  p.ended();
  p.advance(5000);
  // Stowed for a cockpit, restored at the start of a session: the page moved it, nobody asked.
  assert.equal(p.sound.cue('ui.close', {reason: 'window'}), false);
  assert.equal(p.sound.cue('ui.open', {reason: 'window'}), false);
  // A sound asked for by name is not a window moving by itself.
  assert.equal(p.sound.cue('ui.open'), true);
  p.ended();
  p.advance(5000);
  p.document.documentElement.dispatchEvent(miniEvent('keydown', {isTrusted: true, key: 'Escape'}));
  assert.equal(p.sound.cue('ui.close', {reason: 'window'}), true, 'closed with Escape');
  // A vertiport picked on the map: its card arrives half a second later, once its data is read, and
  // the pick has already been heard.
  p.ended(); p.advance(5000); p.down();
  assert.equal(p.sound.cue('ui.pick', {variant: 'vertiport'}), true);
  p.advance(600);
  assert.equal(p.sound.cue('ui.open', {reason: 'window'}), false);
  p.advance(1200); p.down();
  assert.equal(p.sound.cue('ui.open', {reason: 'window'}), true, 'a window asked for afterwards is heard as usual');
});

test('activation without a pointer wakes audio, interrupted audio resumes and proxies honour silence', () => {
  const p = page();
  const button = p.add(['button.adt-btn--primary']);
  p.press(button, {isTrusted:false});
  assert.equal(p.sound.context,null);
  p.press(button);
  assert.equal(p.context.started.length,1);
  p.context.state='interrupted';
  p.advance(200);
  p.press(button);
  assert.equal(p.context.state,'running');
  assert.equal(p.context.started.length,2);
  const proxy=p.add(['button',{'data-for':'go'}]);
  button.id='go';
  proxy.disabled=true;
  assert.equal(pressCue(proxy,p.document),null);
  const silent=p.add(['div',{'data-sound':'none'},['button',{'data-sound':'ui.tick'}]]);
  assert.equal(pressCue(silent.children[0],p.document),null);
  for (const name of ['data-place','data-choice','data-pick']) {
    const choice=p.add(['button',{[name]:'a','aria-pressed':'true','data-sound':'ui.tick'}]);
    assert.equal(pressCue(choice,p.document),null);
  }
});

test('studio entrance and immediate flight readiness share a single accent', () => {
  for (const [first,next] of [['trn.enter','ntf.ready'],['ntf.ready','trn.enter']]) {
    const p=page();
    p.down();
    assert.equal(p.sound.cue(first),true);
    p.advance(60);
    assert.equal(p.sound.cue(next),false);
    p.ended();
    p.advance(700);
    assert.equal(p.sound.cue(next),true);
  }
});

test('navigation tones have soft ends and no random wind component at phone and desktop rates', () => {
  for (const sampleRate of [44100,48000]) {
    for (const [id,variant] of [['trn.enter'],['trn.enter','long'],['trn.leave'],['trn.fly'],['trn.seat'],['trn.seat','out']]) {
      const opts={sampleRate,variant};
      const pcm=cues.renderCue(id,opts);
      assert.ok(pcm.length<=Math.round(sampleRate*.58));
      assert.ok(Math.abs(pcm[0])+Math.abs(pcm.at(-1))<1e-7);
      assert.ok(pcm.some(x=>Math.abs(x)>.01));
      assert.deepEqual(pcm,cues.renderCue(id,{...opts,seed:77}));
    }
  }
});

test('destroy lets go of the listeners, the timer and the device', () => {
  const p = page();
  p.down();
  p.sound.destroy();
  assert.equal(p.document.listeners.length, 0);
  assert.equal(p.context.state, 'closed');
  assert.equal(p.sound.cue('ui.tick'), false);
});
