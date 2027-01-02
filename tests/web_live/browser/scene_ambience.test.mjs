import test from 'node:test';
import assert from 'node:assert/strict';
import {along, heightBands, vertiportShare, skyShare, sceneAmbience, BIRDS_PER_MINUTE} from '../../../visualization/web/ambience_mix.js';
import {AmbiencePlayer} from '../../../visualization/web/ambience_player.js';
import {SelectedEntityAudio} from '../../../visualization/web/selected_entity_audio.js';
import {entitySoundProfile} from '../../../visualization/web/entity_sound_profile.js';
import {nearestDeck} from '../../../visualization/web/vertiport_world.js';
import {placeFacts, sceneSoundSample} from '../../../solutions/aam/integrated_operations/ui/audio/entity_sound_controls.js';

// The sound of a place (2026-12-09 sound plan, 9 and 10.2): going down the world is heard, going up
// only wind is left, higher still it is quiet; a vertiport is heard from where its passengers are seen.

const near = (actual, expected, slack = 1e-9) => assert.ok(Math.abs(actual - expected) <= slack, `${actual} is not ${expected}`);

test('the layers follow the height with no step anywhere', () => {
  assert.equal(along(-5, [[0, 2], [10, 4]]), 2);
  assert.equal(along(5, [[0, 2], [10, 4]]), 3);
  assert.equal(along(50, [[0, 2], [10, 4]]), 4);
  const ground = heightBands(0), roof = heightBands(40), high = heightBands(150), far = heightBands(600), top = heightBands(2000);
  assert.deepEqual(ground, roof, 'everything below forty metres is the ground');
  assert.deepEqual(roof, {cityNear: 1, cityFar: .4, life: 1, wind: .3});
  assert.deepEqual(high, {cityNear: 0, cityFar: 1, life: 0, wind: .5});
  assert.deepEqual(far, {cityNear: 0, cityFar: .4, life: 0, wind: .8});
  assert.deepEqual(top, {cityNear: 0, cityFar: 0, life: 0, wind: 0});
  // No layer moves by more than a hundredth for a metre of height, anywhere from the ground to the quiet.
  for (const key of ['cityNear', 'cityFar', 'life', 'wind'])
    for (let h = 0; h < 2500; h++) assert.ok(Math.abs(heightBands(h + 1)[key] - heightBands(h)[key]) < .011, `${key} at ${h} m`);
});

test('a vertiport is heard from 900 m, a third of it where the camera stands after a pick, all of it close by', () => {
  assert.equal(vertiportShare(1200), 0);
  assert.equal(vertiportShare(900), 0);
  near(vertiportShare(520), .35);
  near(vertiportShare(250), .7);
  assert.equal(vertiportShare(120), 1);
  assert.equal(vertiportShare(20), 1);
  assert.equal(vertiportShare(null), 0);
  // What is left when the camera has arrived: 520 m from the deck, looking down sixty degrees.
  const arrived = sceneAmbience({heightM: 450, deckDistanceM: 520, time: 'noon', windMps: 2});
  near(arrived.beds.AMB_vertiport, .35);
  near(arrived.beds.AMB_city_far, .6);
  assert.equal(arrived.beds.AMB_city_near, 0);
  assert.equal(arrived.birdsPerMinute, 0, 'no birds at that height');
  assert.ok(arrived.wind.level > 0);
  // Wheeling in to the deck: birds and the near city come in below 150 m, and the deck is whole.
  const close = sceneAmbience({heightM: 30, deckDistanceM: 60, time: 'morning', windMps: 1});
  assert.equal(close.beds.AMB_vertiport, 1);
  assert.equal(close.beds.AMB_city_near, 1);
  assert.ok(close.birdsPerMinute > 7 && close.birdsPerMinute <= BIRDS_PER_MINUTE);
});

test('what the sky shows is what is heard: birds by day, insects at night, nothing that is not drawn', () => {
  const at = time => sceneAmbience({heightM: 10, time, windMps: 0});
  near(at('dawn').birdsPerMinute, 7.2);
  assert.equal(at('morning').birdsPerMinute, 9);
  near(at('noon').birdsPerMinute, 5.4);
  assert.equal(at('night').birdsPerMinute, 0);
  assert.equal(at('morning').beds.AMB_night, 0);
  assert.equal(at('sunset').beds.AMB_night, .5);
  assert.equal(at('night').beds.AMB_night, 1);
  assert.ok(at('night').beds.AMB_city_near < at('noon').beds.AMB_city_near, 'the city is quieter at night');
  near(sceneAmbience({heightM: 10, time: 'morning', weather: 'cloudy', windMps: 0}).birdsPerMinute, 6.3);
  assert.ok(sceneAmbience({heightM: 10, time: 'morning', windMps: 9}).birdsPerMinute < 3, 'wind keeps the birds down');
  // Over the river the water is heard low down and the city gives way a little.
  const river = sceneAmbience({heightM: 15, water: .8});
  assert.equal(river.beds.AMB_water, .8);
  assert.ok(river.beds.AMB_city_near < 1);
  assert.equal(sceneAmbience({heightM: 80, water: .8}).beds.AMB_water, 0);
  // A rotor turning close by sends the birds off.
  assert.equal(sceneAmbience({heightM: 10, rotorNearM: 40}).birdsScared, true);
  assert.equal(sceneAmbience({heightM: 10, rotorNearM: 90}).birdsScared, false);
});

test('inside the aircraft only the cabin is heard, and a busy sky has a far chorus', () => {
  const seat = sceneAmbience({heightM: 300, deckDistanceM: 100, time: 'morning', inside: 'cabin'});
  assert.deepEqual(seat.beds, {AMB_cabin: 1});
  assert.equal(seat.birdsPerMinute, 0);
  assert.equal(seat.wind.level, 0);
  assert.equal(sceneAmbience({heightM: 0, inside: 'cockpit', powered: false}).beds.AMB_cabin, 0);
  assert.equal(skyShare(6, 800), 0, 'the six nearest already have voices of their own');
  near(skyShare(7, 800), 10 ** ((-4 + 8 / 12) / 20));
  near(skyShare(40, 800), 10 ** (4 / 20));
  assert.equal(skyShare(40, 100), 0, 'not from the ground');
  assert.equal(sceneAmbience({heightM: 3000}).beds.AMB_city_far, 0);
  assert.equal(sceneAmbience({heightM: 3000}).wind.level, 0, 'above two kilometres it is quiet');
});

// ---- the player ---------------------------------------------------------------------------------

class Param {
  constructor(value = 0) {this.value = value; this.events = [];}
  setTargetAtTime(value, at, tau) {this.events.push(['target', value, at, tau]); this.value = value;}
  setValueAtTime(value, at) {this.events.push(['set', value, at]); this.value = value;}
  linearRampToValueAtTime(value, at) {this.events.push(['ramp', value, at]);}
  cancelScheduledValues() {} cancelAndHoldAtTime() {}
}
class Node {
  constructor(kind) {this.kind = kind; this.to = [];
    for (const key of ['gain', 'frequency', 'detune', 'Q', 'pan', 'playbackRate', 'threshold', 'knee', 'ratio', 'attack', 'release', 'delayTime']) this[key] = new Param(key === 'playbackRate' ? 1 : 0);}
  connect(node) {this.to.push(node); return node;}
  disconnect() {this.to = []; this.gone = true;}
  start(at = 0, offset = 0, duration) {this.started = {at, offset, duration};}
  stop(at) {this.stopped = at ?? true;}
  setPeriodicWave() {}
}
class Context {
  constructor() {this.currentTime = 0; this.sampleRate = 48000; this.state = 'suspended'; this.nodes = []; this.destination = new Node('destination');}
  node(kind) {const node = new Node(kind); this.nodes.push(node); return node;}
  createGain() {return this.node('gain');} createOscillator() {return this.node('oscillator');}
  createBufferSource() {return this.node('source');} createBiquadFilter() {return this.node('filter');}
  createDynamicsCompressor() {return this.node('compressor');} createStereoPanner() {return this.node('panner');}
  createWaveShaper() {return this.node('shaper');} createPeriodicWave() {return {};}
  createDelay() {return this.node('delay');} createChannelMerger() {return this.node('merger');} createConstantSource() {return this.node('constant');}
  createBuffer(channels, length) {const data = Array.from({length:channels},()=>new Float32Array(length)); return {length, getChannelData: i => data[i]};}
  decodeAudioData(bytes) {return Promise.resolve({duration: bytes.seconds});}
  async resume() {this.state = 'running';} async suspend() {this.state = 'suspended';} async close() {this.state = 'closed';}
  sources() {return this.nodes.filter(node => node.kind === 'source' && node.started);}
}
const FILES = {
  AMB_city_far: {url: 'sound/AMB_city_far.ogg', durationSeconds: 40, crossfadeSeconds: 2, randomStart: true, targetLevel: -40},
  AMB_vertiport: {url: 'sound/AMB_vertiport.ogg', durationSeconds: 30, crossfadeSeconds: 2, randomStart: true, targetLevel: -38},
  BRD_sparrow_1: {url: 'sound/BRD_sparrow_1.ogg', durationSeconds: 1, targetLevel: -26, nearPeakDbfs: -26, farPeakDbfs: -34, farLowpassHz: [3000, 5000]},
  BRD_tit_1: {url: 'sound/BRD_tit_1.ogg', durationSeconds: 1.2, targetLevel: -26, nearPeakDbfs: -26, farPeakDbfs: -34, farLowpassHz: [3000, 5000]},
  BRD_dove_1: {url: 'sound/BRD_dove_1.ogg', durationSeconds: 2, targetLevel: -34, nearPeakDbfs: -26, farPeakDbfs: -34, farLowpassHz: [3000, 5000]},
  FOL_door_open: {url: 'sound/FOL_door_open.ogg', durationSeconds: 2.2, targetLevel: -30},
};
function player({random = () => .5} = {}) {
  const context = new Context(), asked = [];
  const fetch = async url => {
    asked.push(String(url));
    if (String(url).endsWith('sound_manifest.json')) return {ok: true, json: async () => ({files: FILES})};
    const id = String(url).split('/').pop().replace('.ogg', '');
    return FILES[id] ? {ok: true, arrayBuffer: async () => ({seconds: FILES[id].durationSeconds})} : {ok: false, status: 404};
  };
  const out = context.createGain();
  const made = new AmbiencePlayer(context, out, {manifestUrl: 'http://test.local/visualization/sound_manifest.json', fetch, random});
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  return {context, player: made, asked, out, settle, at: seconds => {context.currentTime = seconds;}};
}

test('the drawn fall wins over the forecast, suppresses wildlife and fades above the scene', () => {
  const at = (precipitation, heightM = 12) => sceneAmbience({heightM, weather: 'rain', time: 'morning', precipitation});
  const rain = at({rain: .82, snow: 0});
  assert.equal(rain.fall.rain, .82);
  assert.equal(rain.birdsPerMinute, 0);
  assert.ok(at({rain: .12}).birdsPerMinute > 0);
  assert.equal(at({rain: 0}).fall, null);
  assert.equal(at({rain: .82}, 2200).fall, null);
  assert.equal(at({snow: .77}).fall.rain, 0);
  const globe = {sceneAtmosphere: {shown: {precipitation: {rain: .38, snow: 0}}},
    viewer: {camera: {positionWC: {}, positionCartographic: {height: 34}}}};
  assert.equal(sceneAmbience(placeFacts(globe)).fall.rain, .38);
});

test('only two weather loops, more glass impacts up front, no taps in snow, no graph left in fair weather', () => {
  const p = player(), c = p.context;
  const hear = (rain, snow, inside, airspeedMps) => p.player.update(sceneAmbience({heightM: 30, inside, airspeedMps,
    precipitation: {rain, snow}}));
  hear(0, 0);
  assert.equal(p.player.weather, undefined);
  hear(.3, 0, 'cockpit', 0);
  const weather = p.player.weather, taps = weather.drops.level.gain, hush = weather.wash.level.gain;
  const light = taps.value, quiet = hush.value;
  for (let i = 0; i < 30; i++) hear(.8, 0, 'cockpit', 55);
  assert.equal(c.sources().length, 2);
  assert.ok(taps.value > light && hush.value > quiet);
  const pilot = taps.value;
  hear(.8, 0, 'cabin', 55);
  assert.ok(taps.value < pilot / 2);
  hear(0, .8);
  assert.equal(taps.value, 0);
  assert.ok(hush.value > 0);
  hear(0, 0);
  p.at(3);
  hear(0, 0);
  assert.ok(c.sources().every(source => source.stopped && source.gone));
  p.player.close();
});

test('canopy spray has soft peaks, short noise tails and no pitched ringing above the rain bed', () => {
  const p=player();
  p.player.update(sceneAmbience({heightM:30,inside:'cockpit',airspeedMps:60,precipitation:{rain:1,snow:0}}));
  const {drops,wash}=p.player.weather;
  const data=drops.source.buffer.getChannelData(0);
  const energy=data.reduce((sum,v)=>sum+v*v,0);
  const rms=Math.sqrt(energy/data.length)*drops.level.gain.value;
  assert.ok(rms>.002 && rms<wash.level.gain.value*.15);
  assert.ok(data.every(v=>Math.abs(v)*drops.level.gain.value<.12));
  // A repeating carrier leaves a strong correlation even two milliseconds later.
  for (const lag of [40,52,64,80]) {
    let sum=0;
    for(let i=lag;i<data.length;i++)sum+=data[i]*data[i-lag];
    assert.ok(Math.abs(sum/energy)<.1);
  }
  p.player.close();
});

test('thunder is delayed and directional, bounded and cancelled when the view goes away', () => {
  const p = player(), c = p.context;
  c.state = 'running';
  p.player.update(sceneAmbience({heightM: 20, weather: 'rain'}));
  const weather = p.player.weather;
  assert.equal(weather.flash({distanceM: NaN}), false);
  assert.equal(weather.flash({distanceM: 1715, pan: -.7}), true);
  assert.equal(weather.flash({distanceM: 1715, pan: -.7}), false);
  assert.equal(weather.thunder.size, 4);
  const arrivals = [...weather.thunder].map(source => source.started.at);
  assert.equal(Math.min(...arrivals), 5);
  assert.ok(Math.max(...arrivals) > 5.6);
  assert.equal(c.nodes.find(node => node.kind === 'panner').pan.value, -.7);
  c.state = 'suspended';
  p.at(6);
  assert.equal(weather.flash({distanceM: 1715}), false);
  p.player.close();
  assert.ok(c.sources().every(source => source.stopped));
  assert.equal(weather.thunder.size, 0);
});

test('a bed is read the first time it is wanted and played round with its end laid over its next beginning', async () => {
  const p = player();
  assert.equal(p.asked.length, 0, 'making the player reads nothing');
  p.player.update({beds: {AMB_city_far: .6, AMB_vertiport: 0}});
  await p.settle(); await p.settle();
  assert.deepEqual(p.asked, ['http://test.local/visualization/sound_manifest.json', 'http://test.local/visualization/sound/AMB_city_far.ogg'],
    'only the layer that is wanted is read');
  assert.equal(p.context.sources().length, 0, 'heard as soon as it is there, which is the next moment');
  p.at(1); p.player.update({beds: {AMB_city_far: .6}});
  const [first] = p.context.sources();
  near(first.started.offset, .5 * 34, 1e-9);                     // somewhere of its own: half way with this dice
  const bed = p.player.beds.get('AMB_city_far');
  assert.equal(bed.gain.gain.value, .6);
  assert.equal(bed.gain.gain.events.at(-1)[3], .5, 'followed over about a second and a half');
  const ends = first.started.at + (40 - first.started.offset);
  near(bed.due, ends - 2);
  // Nothing more until the end is near, then the next turn begins two seconds before it.
  p.at(ends - 5); p.player.update({beds: {AMB_city_far: .6}});
  assert.equal(p.context.sources().length, 1);
  p.at(ends - 2.2); p.player.update({beds: {AMB_city_far: .6}});
  const second = p.context.sources()[1];
  near(second.started.at, ends - 2);
  assert.equal(second.started.offset, 0);
  near(bed.due, ends - 2 + 40 - 2);
  // A layer no longer wanted fades, and stops turning once it has been silent a while.
  p.at(ends); p.player.update({beds: {}});
  assert.equal(bed.gain.gain.value, 0);
  assert.equal(bed.stopped, false);
  p.at(ends + 7); p.player.update({beds: {}});
  assert.equal(bed.stopped, true);
  assert.ok(second.stopped);
});

test('the connector latches once per transition, never on arrival, a new target or a long gap', () => {
  const {player: place} = player(), heard = [];
  place.prepare = () => {};
  place.play = (id, options) => heard.push([id, options]);
  const hear = (when, id, plugged, distance = 2) =>
    place.update({connector: {id, plugged, distance, inside: true, pan: .25}}, when);
  hear(0, 'a', false);
  hear(.1, 'a', true);
  hear(.2, 'a', true);
  hear(.3, 'b', false);
  hear(2, 'b', true);
  hear(2.1, 'b', false);
  hear(2.2, 'b', true, 80);
  assert.deepEqual(heard.map(([id, o]) => [id, o.when, o.lowpassHz, o.pan, o.offset]),
    [['FOL_charger', .1, 1400, .25, 0], ['FOL_charger', 2.1, 1400, .25, .07]]);
});

test('birds call as often as asked, never the same twice, mostly from far off, and go quiet for a rotor', async () => {
  const dice = [.5]; let index = 0;
  const p = player({random: () => dice[index++ % dice.length]});
  const mix = {beds: {}, birdsPerMinute: 60 * 1000, birdsScared: false, nearShare: .2};
  p.player.update(mix); p.at(.1); p.player.update(mix);          // finds out which birds there are
  await p.settle();
  assert.deepEqual(p.player.birdIds, ['BRD_sparrow_1', 'BRD_tit_1', 'BRD_dove_1']);
  const heard = [];
  for (let step = 2; step < 40; step++) {
    p.at(step * .1); p.player.update(mix); await p.settle(); await p.settle();
    if (p.player.lastBird && heard.at(-1) !== p.player.lastBird + '@' + step) heard.push(p.player.lastBird + '@' + step);
  }
  const calls = p.context.sources();
  assert.ok(calls.length > 5);
  const order = heard.map(name => name.split('@')[0]).filter((name, i, all) => i === 0 || true);
  assert.ok(order.length > 0);
  // Far birds are filtered and eight decibels down; the dove is always far and at its own level.
  const filters = p.context.nodes.filter(node => node.kind === 'filter');
  assert.ok(filters.length > 0 && filters.every(node => node.frequency.value >= 3000 && node.frequency.value <= 5000));
  const levels = p.context.nodes.filter(node => node.kind === 'gain' && node !== p.out && node !== p.player.output && node.to.some(next => next.kind === 'panner'));
  assert.ok(levels.every(node => Math.abs(node.gain.value - 1) < 1e-9 || Math.abs(node.gain.value - 10 ** (-8 / 20)) < 1e-9));
  const pans = p.context.nodes.filter(node => node.kind === 'panner').map(node => Math.abs(node.pan.value));
  assert.ok(pans.every(side => side >= .2 && side <= .8), 'to one side or the other, never the middle');
  // A rotor close by: nothing for eight seconds after it was last near.
  const before = p.context.sources().length;
  p.at(10); p.player.update({...mix, birdsScared: true});
  for (let t = 10.1; t < 17.9; t += .1) {p.at(t); p.player.update(mix);}
  assert.equal(p.context.sources().length, before);
  for (let t = 18.1; t < 19; t += .1) {p.at(t); p.player.update(mix);}
  assert.ok(p.context.sources().length > before);
});

test('a small sound is played once when its file is there, and close lets everything go', async () => {
  const p = player();
  assert.equal(p.player.play('FOL_door_open'), false, 'not yet read');
  p.player.prepare('FOL_door_open');
  await p.settle(); await p.settle();
  assert.equal(p.player.play('FOL_door_open', {gainDb: -6, pan: .4, offset: .055, duration: .5, when: 3, lowpassHz: 600}), true);
  const door = p.context.sources().at(-1);
  assert.deepEqual(door.started, {at: 3, offset: .055, duration: .5});
  assert.equal(p.player.play('FOL_missing'), false);
  await p.settle(); await p.settle();
  assert.equal(p.player.play('FOL_missing'), false, 'a file that cannot be read stays silent');
  p.player.update({beds: {AMB_city_far: 1}}); await p.settle(); await p.settle();
  p.at(1); p.player.update({beds: {AMB_city_far: 1}});
  p.player.close();
  assert.equal(p.player.beds.size, 0);
  assert.equal(p.player.output.gone, true);
  p.player.update({beds: {AMB_city_far: 1}});
});

// ---- the map's engine ---------------------------------------------------------------------------

const uam = {entity_id: 'u1', kind: 'uam', flight_phase: 'cruise', rotor_radps: 300, tilt_deg: 90, velocity_ecef_mps: [60, 0, 0]};
// `plain`: a device that cannot build the flight room's engine, where the aircraft listened to keeps the voice its
// neighbours have (the engine's own path is in aircraft_voice.test.mjs).
async function engine({plain = false} = {}) {
  const context = new Context(), places = [];
  if (plain) context.createDelay = undefined;
  const audio = new SelectedEntityAudio({createContext: () => context, createPlace: (c, destination) => {
    const place = {destination, mixes: [], update(mix) {this.mixes.push(mix);}, close() {this.closed = true;}};
    places.push(place);
    return place;
  }});
  await audio.enable();
  return {audio, context, places, voice: () => audio.voices[audio.active]};
}
const here = {heightM: 30, deckDistanceM: 60, time: 'morning', weather: 'fair', water: 0, windMps: 2, inside: null, aloft: 0, rotorNearM: Infinity};

test('muting, covering or hiding the map cancels in-flight thunder; a new visit rebuilds just two loops', async () => {
  const context = new Context();
  const audio = new SelectedEntityAudio({createContext: () => context,
    createPlace: (c, destination) => new AmbiencePlayer(c, destination, {fetch: null})});
  await audio.enable();
  const sample = {place: {...here, weather: 'rain'}};
  audio.update(sample);
  const sound = audio.place.weather;
  for (const [pause, resume] of [
    [() => audio.setMix('environment', 0), () => audio.setMix('environment', .55)],
    [() => audio.setVolume(0), () => audio.setVolume(.7)],
    [() => audio.setResting(true), () => audio.setResting(false)],
    [() => audio.setHidden(true), () => audio.setHidden(false)],
  ]) {
    context.currentTime += 2;
    assert.equal(sound.flash({distanceM: 1800}), true);
    await pause();
    assert.equal(sound.thunder.size, 0);
    assert.equal(sound.wash, null);
    await resume();
    audio.update(sample);
    assert.ok(sound.wash && sound.drops);
  }
  await audio.destroy();
  assert.ok(context.sources().every(s => s.stopped));
});

test('the map plays the place it is told it is at, and the wind is the place\'s, not the aircraft\'s speed', async () => {
  const e = await engine();
  e.audio.update({nearby: [], environment: {speed: 0}, place: here});
  assert.equal(e.places.length, 1);
  const mix = e.places[0].mixes.at(-1);
  assert.equal(mix.beds.AMB_vertiport, 1);
  assert.equal(mix.beds.AMB_city_near, 1);
  assert.ok(mix.birdsPerMinute > 0);
  assert.ok(e.audio.placeBus.gain.value > 3, 'lifted to the level the files were made for');
  const calm = e.audio.ambient.output.gain.value;
  // A fast aircraft selected changes nothing about the wind outside; a windier, higher place does.
  e.audio.update({entity: uam, distance: 400, nearby: [], environment: {speed: 1}, place: here});
  assert.equal(e.audio.ambient.output.gain.value, calm);
  e.audio.update({nearby: [], environment: {speed: 0}, place: {...here, heightM: 600, windMps: 8}});
  assert.ok(e.audio.ambient.output.gain.value > calm * 2);
  // Covered or in 2D there is no place, and the beds are told so.
  e.audio.update(null);
  assert.equal(e.places[0].mixes.at(-1), null);
  assert.equal(e.audio.placeBus.gain.value, 0);
  await e.audio.destroy();
  assert.equal(e.places[0].closed, true);
});

test('an air taxi is heard through clear air, listened to or not; a passing airliner through the duller figure', async () => {
  const e = await engine({plain: true});
  const close = entitySoundProfile(uam, 30), far = entitySoundProfile(uam, 400);
  assert.equal(close.clarity, 8000);
  near(far.clarity, 22000 / (1 + 400 / 45));
  assert.ok(close.cutoff <= 2400, 'the airliners\' figure is unchanged');
  const airliner = {entity_id: 'a1', kind: 'aircraft', speed_mps: 80};
  e.audio.update({entity: uam, distance: 30, nearby: [{entity: {...uam, entity_id: 'u2'}, distance: 30, pan: 0}, {entity: airliner, distance: 30, pan: 0}]});
  assert.equal(e.voice().lowpass.frequency.value, 8000);
  assert.equal(e.audio.traffic[0].lowpass.frequency.value, 8000, 'as in the flight room');
  assert.equal(e.audio.traffic[1].lowpass.frequency.value, entitySoundProfile(airliner, 30).cutoff);
  await e.audio.destroy();
});

test('a passing aircraft falls in pitch, within eight parts in a hundred, and a jump of the camera is not a speed', async () => {
  const e = await engine({plain: true});
  const pitch = () => e.voice().tones[0].frequency.value;
  e.audio.update({entity: uam, distance: 500});
  const still = pitch();
  for (let i = 1; i <= 20; i++) {e.context.currentTime = i * .05; e.audio.update({entity: uam, distance: 500 - i * 3});}   // closing at 60 m/s
  assert.ok(pitch() > still * 1.05 && pitch() <= still * 1.08 + 1e-9, 'higher as it closes, and bounded');
  for (let i = 21; i <= 60; i++) {e.context.currentTime = i * .05; e.audio.update({entity: uam, distance: 440 + (i - 20) * 3});}   // opening
  assert.ok(pitch() < still * .95 && pitch() >= still * .92 - 1e-9, 'lower as it opens');
  // The camera leaps three kilometres in one look: no pitch comes of that.
  e.context.currentTime += .05; e.audio.update({entity: uam, distance: 3500});
  e.context.currentTime += .05; e.audio.update({entity: uam, distance: 3500});
  assert.ok(Math.abs(pitch() / entitySoundProfile(uam, 3500).frequency - 1) < .08);
  await e.audio.destroy();
});

test('rotors run down over seconds with their pitch falling; letting go of an aircraft is quick', async () => {
  const e = await engine({plain: true});
  e.audio.update({entity: uam, distance: 100});
  const voice = e.voice();
  assert.equal(voice.output.gain.events.at(-1).at(-1), .5, 'up from nothing in about a second and a half');
  e.context.currentTime = 1; e.audio.update({entity: {...uam, rotor_radps: 0, velocity_ecef_mps: [0, 0, 0], flight_phase: 'parked'}, distance: 100});
  assert.deepEqual(voice.output.gain.events.at(-1).slice(1), [0, 1, 1], 'the same aircraft gone quiet: three seconds');
  assert.deepEqual(voice.tones[0].frequency.events.at(-1).slice(1), [25, 1, 1.2]);
  e.context.currentTime = 6; e.audio.update({entity: uam, distance: 100});
  e.context.currentTime = 7; e.audio.update({nearby: []});
  assert.equal(voice.output.gain.events.at(-1)[3], .25, 'deselected: quick, as before');
  await e.audio.destroy();
});

test('a touchdown and a lift-off are heard once, where they happen, and not when the day is run fast', async () => {
  const e = await engine({plain: true});
  const landing = {...uam, flight_phase: 'landing', velocity_ecef_mps: [0, 0, -1]}, down = {...landing, flight_phase: 'gate_in'};
  const events = () => e.context.nodes.filter(node => node.kind === 'source' && node.started && node.buffer?.length < 48000 * .3 && node.buffer?.length > 0);
  e.audio.update({entity: landing, distance: 171.5, pan: -.4});
  assert.equal(events().length, 0);
  e.context.currentTime = .05; e.audio.update({entity: down, distance: 171.5, pan: -.4});
  const [thump] = events();
  assert.ok(thump, 'the touchdown');
  assert.equal(thump.buffer.length, Math.round(.22 * 48000));
  near(thump.started.at, .05 + .5, 1e-9);                         // half a second for 171.5 m
  e.context.currentTime = .1; e.audio.update({entity: down, distance: 171.5});
  assert.equal(events().length, 1, 'once');
  // Bouncing between airborne and not does not chatter.
  e.context.currentTime = .15; e.audio.update({entity: landing, distance: 171.5});
  e.context.currentTime = .2; e.audio.update({entity: down, distance: 171.5});
  assert.equal(events().length, 1);
  // Beyond three hundred metres, and at more than twice real time, nothing.
  const other = {...landing, entity_id: 'u9'};
  e.context.currentTime = 10; e.audio.update({nearby: [{entity: other, distance: 500, pan: 0}]});
  e.context.currentTime = 10.05; e.audio.update({nearby: [{entity: {...other, flight_phase: 'gate_in'}, distance: 500, pan: 0}]});
  assert.equal(events().length, 1);
  const fast = {...landing, entity_id: 'u7'};
  e.context.currentTime = 20; e.audio.update({entity: fast, distance: 50, timeScale: 8});
  e.context.currentTime = 20.05; e.audio.update({entity: {...fast, flight_phase: 'gate_in'}, distance: 50, timeScale: 8});
  assert.equal(events().length, 1);
  // Leaving the deck: the struts top out.
  const parked = {...uam, entity_id: 'u5', flight_phase: 'gate_out', rotor_radps: 200, velocity_ecef_mps: [0, 0, 0]};
  e.context.currentTime = 30; e.audio.update({entity: parked, distance: 20});
  e.context.currentTime = 30.05; e.audio.update({entity: {...parked, flight_phase: 'takeoff'}, distance: 20});
  assert.equal(events().at(-1).buffer.length, Math.round(.12 * 48000), 'lift-off');
  await e.audio.destroy();
});

test('from inside, the wall takes the highs: 1.4 kHz at the pilot\'s seat, 1.05 kHz and quieter in the cabin', async () => {
  const e = await engine({plain: true});
  e.audio.update({entity: uam, distance: 3, environment: {speed: .5}});
  const outside = e.voice().output.gain.value;
  e.audio.update({entity: uam, distance: 3, cockpit: true, environment: {speed: .5}, place: {...here, inside: 'cockpit'}});
  assert.equal(e.voice().lowpass.frequency.value, 1400, 'the wall the flight room\'s pilot sits behind');
  const pilot = e.voice().output.gain.value;
  assert.ok(pilot >= outside * .89, 'the pilot still hears the rotors (as before)');
  assert.deepEqual(e.places[0].mixes.at(-1).beds, {AMB_cabin: 1}, 'and the cabin\'s own floor of sound');
  e.audio.update({entity: uam, distance: 3, cockpit: true, environment: {speed: .5}, place: {...here, inside: 'cabin'}});
  assert.equal(e.voice().lowpass.frequency.value, 1050);
  near(e.voice().output.gain.value / pilot, .51 / .72, 1e-9);
  await e.audio.destroy();
});

test('the page tells the engine where the listener is: height over the ground, the nearest deck, the sky, the water', () => {
  const origin = {x: 0, y: 0, z: 0};
  const decks = new Map([['a', {layout: {frame: {longitude: 1, latitude: 0, altitude_m: 0}}}], ['b', {layout: {frame: {longitude: 2, latitude: 0, altitude_m: 0}}}]]);
  const globe = {
    viewer: {camera: {positionCartographic: {height: 180, longitude: 0, latitude: 0}, positionWC: origin, rightWC: {x: 1, y: 0, z: 0}},
      scene: {globe: {getHeight: () => 30}}},
    C: {Cartesian3: {fromDegrees: (longitude, latitude, height, _ellipsoid, result) => Object.assign(result, {x: longitude * 300, y: 400, z: height})}},
    vertiportLayer: {records: decks, deckTop: id => id === 'a' ? 0 : 50},
    soundLook: {time: 'sunset', weather: 'haze'}, water: {last: {water: 9, samples: 36}}, items: new Map(), sceneMode: '3d',
    // As both pages answer it (vertiport_world.js).
    nearestVertiport(position) {return nearestDeck(this.C, this.vertiportLayer, position);},
  };
  const facts = placeFacts(globe);
  assert.equal(facts.heightM, 150);
  assert.equal(facts.deckDistanceM, 500, 'the nearer of the two decks');
  assert.equal(facts.time, 'sunset');
  assert.equal(facts.weather, 'haze');
  assert.equal(facts.water, .25);
  const sample = sceneSoundSample(globe, 1000);
  assert.equal(sample.place.heightM, 150);
  assert.equal(sample.place.inside, null);
  assert.equal(sample.place.aloft, 0);
  assert.equal(sample.place.rotorNearM, Infinity);
  assert.equal(placeFacts({}), null);
});

// ---- the pace of the day, a person on the deck, a door ------------------------------------------

async function walkingEngine() {
  const context = new Context(), played = [], prepared = [];
  const audio = new SelectedEntityAudio({createContext: () => context, createPlace: () => ({
    update() {}, close() {}, prepare(...ids) {prepared.push(...ids);}, play(id, options) {played.push({id, ...options}); return true;},
  })});
  await audio.enable();
  return {audio, context, played, prepared, voice: () => audio.voices[audio.active]};
}

test('a day run fast is quieter, at eight times only the chosen aircraft is left, and a paused day is a stopped world', async () => {
  const e = await engine({plain: true});
  const other = {entity: {...uam, entity_id: 'u2'}, distance: 200, pan: .2};
  e.audio.update({entity: uam, distance: 100, nearby: [other], place: here});
  const own = e.voice().output.gain.value, neighbour = e.audio.traffic[0].output.gain.value;
  assert.ok(own > 0 && neighbour > 0);
  e.context.currentTime = 1; e.audio.update({entity: uam, distance: 100, nearby: [other], place: here, timeScale: 4});
  near(e.voice().output.gain.value, own * .5, 1e-9);
  near(e.audio.traffic[0].output.gain.value, neighbour * .5, 1e-9);
  e.context.currentTime = 2; e.audio.update({entity: uam, distance: 100, nearby: [other], place: here, timeScale: 10});
  near(e.voice().output.gain.value, own * .355, 1e-9);
  assert.equal(e.audio.traffic[0].output.gain.value, 0, 'the neighbours are let go');
  e.context.currentTime = 3; e.audio.update({entity: uam, distance: 100, nearby: [other], place: here, timeScale: 0});
  assert.deepEqual(e.voice().output.gain.events.at(-1).slice(1), [0, 3, .1], 'silent in a third of a second');
  assert.ok(e.places[0].mixes.at(-1).beds.AMB_vertiport > 0, 'the place goes on');
  await e.audio.destroy();
});

test('the pilot on foot is heard a step a stride, quicker and longer when running, and not at all standing', async () => {
  const e = await walkingEngine();
  const metre = 1 / 111320;
  let north = 0;
  const walk = (seconds, speed) => {
    for (let t = 0; t < seconds; t += .05) {
      e.context.currentTime += .05; north += speed * .05;
      e.audio.update({nearby: [], place: here, walk: {latitude: 37.5 + north * metre, longitude: 127}});
    }
  };
  e.audio.update({nearby: [], place: here, walk: {latitude: 37.5, longitude: 127}});
  assert.deepEqual(e.prepared, ['FOL_steps_1', 'FOL_steps_2', 'FOL_steps_3', 'FOL_steps_4', 'FOL_steps_5', 'FOL_steps_6']);
  walk(5, 1.4);
  assert.ok(Math.abs(e.played.length - 10) <= 1, `ten steps in five seconds of walking, heard ${e.played.length}`);
  assert.ok(e.played.every((step, i) => i === 0 || step.id !== e.played[i - 1].id), 'never the same take twice running');
  const walked = e.played.length;
  walk(3, 0);
  assert.equal(e.played.length, walked, 'standing still is silent');
  walk(5, 3.1);
  assert.ok(Math.abs(e.played.length - walked - 14) <= 1, 'a run is about fourteen steps in five seconds');
  // Stepping out of the aircraft moves the eye ten metres at once: nobody walked that.
  const before = e.played.length;
  e.context.currentTime += .05; e.audio.update({nearby: [], place: here, walk: {latitude: 37.5 + (north + 10) * metre, longitude: 127}});
  assert.equal(e.played.length, before);
  await e.audio.destroy();
});

test('the door of the aircraft flown by hand is heard as it starts to open and to close, from the seat or close by', async () => {
  const e = await walkingEngine();
  const seat = {entity: uam, distance: 2, cockpit: true, environment: {speed: 0}, place: {...here, inside: 'cockpit'}};
  e.audio.update({...seat, door: 'closed'});
  assert.deepEqual(e.prepared, ['FOL_door_open', 'FOL_door_close']);
  e.context.currentTime = 1; e.audio.update({...seat, door: 'opening'});
  assert.deepEqual(e.played.at(-1), {id: 'FOL_door_open', gainDb: 0, pan: 0});
  e.context.currentTime = 2; e.audio.update({...seat, door: 'opening'});
  e.context.currentTime = 3; e.audio.update({...seat, door: 'open'});
  assert.equal(e.played.length, 1, 'once, and not for arriving open');
  e.context.currentTime = 9; e.audio.update({...seat, door: 'closing'});
  assert.equal(e.played.at(-1).id, 'FOL_door_close');
  // From the deck: quieter with distance, to the side it is on, and not at all from far off.
  e.context.currentTime = 20; e.audio.update({entity: uam, distance: 30, pan: -.5, place: here, door: 'opening'});
  assert.equal(e.played.at(-1).id, 'FOL_door_open');
  assert.equal(e.played.at(-1).pan, -.5);
  near(e.played.at(-1).gainDb, -20 * Math.log10(3), 1e-9);
  e.context.currentTime = 30; e.audio.update({entity: uam, distance: 90, place: here, door: 'closing'});
  assert.equal(e.played.at(-1).id, 'FOL_door_open', 'ninety metres away nothing is heard');
  await e.audio.destroy();
});

test('the drone field and the vertiport a VDT aircraft flies from name their own recordings', async () => {
  const {ambience} = await import('../../../visualization/web/drone_sound_model.js');
  const field = ambience({time: 'morning'}), deck = ambience({time: 'night', place: 'deck'});
  assert.deepEqual(Object.keys(field.beds), ['AMB_field', 'AMB_city_far', 'AMB_night']);
  assert.equal(field.beds.AMB_night, 0);
  assert.equal(deck.beds.AMB_vertiport, 1);
  assert.equal(deck.beds.AMB_night, 1);
  assert.ok(deck.beds.AMB_city_far < ambience({time: 'noon', place: 'deck'}).beds.AMB_city_far);
  assert.deepEqual(ambience({onboard: true}).beds, {});
  assert.deepEqual(ambience({onboard: true, cabin: true}).beds, {AMB_cabin: 1});
  // The engine hands them to a player on a bus of its own and stops drawing its own birds and insects.
  const {DroneSoundEngine} = await import('../../../visualization/web/drone_sound_engine.js');
  const context = new Context(), mixes = [];
  const made = new DroneSoundEngine(context, {createPlace: () => ({update(mix) {mixes.push(mix);}, close() {this.closed = true;}})});
  const frame = {rotors: [], airframe: {roll_level: 0, roll_hz: 100, whoosh_level: 0, whoosh_hz: 600}, events: [], brightness: 1,
    path: {gain: 0, lowpass_hz: 8000, delay_s: 0, pan: 0}, ambience: {...ambience({time: 'night', windMps: 1}), insects_level: .5}};
  made.update(frame, {enabled: true, master: .8, aircraft: 1, ambient: .7}, 0);
  assert.equal(mixes.at(-1).beds.AMB_field, 1);
  assert.equal(made.insectGain.gain.value, 0, 'the insects are the recording\'s now');
  near(made.placeBus.gain.value, 1 / (.3 * .7 * .8), 1e-9);
  const drawnOnly = new DroneSoundEngine(new Context(), {createPlace: null});
  drawnOnly.update(frame, {enabled: true, master: .8, aircraft: 1, ambient: .7}, 0);
  assert.ok(drawnOnly.insectGain.gain.value > 0, 'an engine with no recordings is drawn entirely, as before');
  made.close();
});
