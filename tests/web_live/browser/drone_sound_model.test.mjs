// What a drone sounds like, as numbers (visualization/web/drone_sound_model.js):
// rotor pitch from the aircraft, level with rotor speed, the path through the air, the field.
import test from 'node:test';
import assert from 'node:assert/strict';
import {MODEL_HOVER_RPM, SOUND_DEFAULTS, SPEED_OF_SOUND_MPS, HoverEstimate, acousticProfile, airframeNoise, ambience, dopplerRatio,
  flightEvents, hoverRotor, listenerPlace, propagation, rotorVoice, soundFrame, soundMemory, soundSettings, streamNoise, tiltActuator}
  from '../../../visualization/web/drone_sound_model.js';

const lift = (node, turn = 1) => ({node, axis: [0, 1, 0], turn, role: 'propeller'});
const forward = node => ({node, axis: [0, 0, 1], turn: 1, role: 'propeller'});
const quad = ['FL', 'FR', 'RL', 'RR'].map(name => lift('DRONE_ROTOR_' + name));
const MODELS = {
  compact: {id: 'compact', mass_kg: .28, span_m: .42, propellers: quad},
  camera: {id: 'camera', mass_kg: 1, span_m: .715, propellers: quad},
  utility: {id: 'utility', mass_kg: 3.2, span_m: 1.32, propellers: quad},
  hex_pro: {id: 'hex_pro', mass_kg: 4.2, span_m: 1.46, propellers: [1, 2, 3, 4, 5, 6].map(n => lift('DRONE_ROTOR_' + n))},
  vtol_pusher: {id: 'vtol_pusher', mass_kg: 4.8, span_m: 2.2, propellers: [...quad, forward('DRONE_PUSHER')]},
  kp2_mini: {id: 'kp2_mini', mass_kg: 3.9, span_m: 2.4, tilt: {nodes: ['DRONE_ROTOR_FL', 'DRONE_ROTOR_FR'], axis: [1, 0, 0]},
    propellers: [forward('DRONE_ROTOR_FL'), forward('DRONE_ROTOR_FR'), lift('DRONE_ROTOR_RL'), lift('DRONE_ROTOR_RR')]},
  high_wing: {id: 'high_wing', mass_kg: 2.1, span_m: 1.8, propellers: [forward('DRONE_PROP_1')]},
};
const SITE = {pilot: {north_m: -2, east_m: 8, height_m: 1.6}};
const hovering = (model, extra = {}) => ({north_m: 0, east_m: 0, altitude_m: 3, north_mps: 0, east_mps: 0, climb_mps: 0, heading_deg: 0,
  pitch_deg: 0, roll_deg: 0, grounded: false, flight_regime: 'hover',
  rotors_rpm: model.propellers.map(p => (p.axis[1] || model.tilt?.nodes.includes(p.node) ? MODEL_HOVER_RPM[model.id] : 0)), ...extra});

test('a rotor\'s pitch at hover comes from the aircraft, and smaller aircraft sing higher', () => {
  // Reference points from real aircraft of each class: a 250 g aircraft near 300 Hz, a 1 kg
  // camera quad near 180 Hz, a 3 to 5 kg aircraft between 100 and 150 Hz.
  const pass = id => acousticProfile(MODELS[id]).hover.blade_pass_hz;
  assert.ok(pass('compact') > 280 && pass('compact') < 380, String(pass('compact')));
  assert.ok(pass('camera') > 165 && pass('camera') < 215, String(pass('camera')));
  assert.ok(pass('utility') > 100 && pass('utility') < 150, String(pass('utility')));
  assert.ok(pass('hex_pro') > 110 && pass('hex_pro') < 170);
  assert.ok(pass('compact') > pass('camera') && pass('camera') > pass('hex_pro') && pass('hex_pro') > pass('utility'));
  // Tip speeds stay where small rotors run, far below the speed of sound.
  for (const id of ['compact', 'camera', 'utility', 'hex_pro', 'vtol_pusher', 'kp2_mini']) {
    const tip = acousticProfile(MODELS[id]).hover.tip_speed_mps;
    assert.ok(tip > 35 && tip < 110, `${id} ${tip}`);
  }
  // More blades turn slower for the same thrust but pass more often.
  assert.ok(hoverRotor(3.9, 4, 5).revs_per_s < hoverRotor(3.9, 4, 2).revs_per_s);
  assert.ok(hoverRotor(3.9, 4, 5).blade_pass_hz > hoverRotor(3.9, 4, 2).blade_pass_hz);
});

test('VDT blade passing frequencies follow measured shaft speed on every rotor', () => {
  for (const [blades, rpm] of [[5,960],[2,7000]]) {
    const model = {...MODELS.kp2_mini, rotor_blades:blades, hover_rpm:rpm, rotor_diameter_m:blades===5?2.288:.4064};
    const profile = acousticProfile(model, 'vdt');
    for(const rotor of profile.rotors){
      const voice=rotorVoice(profile,rotor,rpm,{tiltDeg:20});
      assert.equal(voice.blade_pass_hz,rpm/60*blades);
      assert.ok(Object.values(voice).every(Number.isFinite));
    }
  }
});

test('each airframe has its own voices: four, six, lift and pusher, tilt rotors, one propeller', () => {
  const roles = (id, family) => acousticProfile(MODELS[id], family).rotors.map(r => r.role);
  assert.deepEqual(roles('camera'), ['lift', 'lift', 'lift', 'lift']);
  assert.equal(roles('hex_pro').length, 6);
  assert.deepEqual(roles('vtol_pusher'), ['lift', 'lift', 'lift', 'lift', 'thrust']);
  assert.deepEqual(roles('kp2_mini'), ['tilt', 'tilt', 'lift', 'lift']);
  assert.equal(acousticProfile(MODELS.kp2_mini).blades, 5);
  assert.deepEqual(roles('high_wing', 'conventional'), ['thrust']);
  assert.deepEqual(roles('kp2_mini', 'conventional'), ['thrust', 'thrust', 'thrust', 'thrust'], 'from the runway every rotor pulls');
  assert.equal(acousticProfile(MODELS.high_wing, 'conventional').hover, null);
  // Bigger is louder, and the hexacopter louder than a quad of a quarter of its mass.
  assert.ok(acousticProfile(MODELS.hex_pro).loudness > acousticProfile(MODELS.camera).loudness * 2);
  assert.ok(acousticProfile(MODELS.compact).loudness < .5);
});

test('rotor speed moves pitch in proportion and level much faster; stopped is silent', () => {
  const profile = acousticProfile(MODELS.camera), rotor = profile.rotors[0], hover = MODEL_HOVER_RPM.camera;
  const at = rpm => rotorVoice(profile, rotor, rpm);
  assert.ok(Math.abs(at(hover).blade_pass_hz - profile.hover.blade_pass_hz) < 1e-9);
  assert.ok(Math.abs(at(hover * 1.2).blade_pass_hz / at(hover).blade_pass_hz - 1.2) < 1e-9);
  const rise = 20 * Math.log10(at(hover * 1.2).level / at(hover).level);
  assert.ok(rise > 3.5 && rise < 5.5, `20% more speed is ${rise.toFixed(1)} dB`);
  assert.deepEqual([at(0).level, at(0).blade_pass_hz, at(NaN).level, at(-5).level], [0, 0, 0, 0]);
  assert.ok(at(hover).motor_hz > at(hover).blade_pass_hz * 3, 'the whine sits above the buzz');
  assert.ok(at(hover).rush_hz > 2500 && at(hover).rush_hz < 5500);
  // Four rotors at hover add up to the airframe's loudness (incoherent sum).
  assert.ok(Math.abs(Math.hypot(...profile.rotors.map(r => rotorVoice(profile, r, hover).level)) - profile.loudness) < 1e-9);
});

test('the pusher and a runway propeller run at propeller speeds; a tilted rotor quietens in cruise', () => {
  const vtol = acousticProfile(MODELS.vtol_pusher), pusher = vtol.rotors[4];
  const cruise = rotorVoice(vtol, pusher, 3213);
  assert.ok(cruise.blade_pass_hz > 170 && cruise.blade_pass_hz < 240, String(cruise.blade_pass_hz));
  const trainer = acousticProfile(MODELS.high_wing, 'conventional');
  const full = rotorVoice(trainer, trainer.rotors[0], 7450), idle = rotorVoice(trainer, trainer.rotors[0], 3000);
  assert.ok(Math.abs(full.blade_pass_hz - 7450 / 60 * 2) < 1e-9, 'two blades at the reported speed');
  assert.ok(full.level > idle.level * 6);
  const mini = acousticProfile(MODELS.kp2_mini);
  const upright = rotorVoice(mini, mini.rotors[0], 1746, {tiltDeg: 90}), flat = rotorVoice(mini, mini.rotors[0], 1746, {tiltDeg: 0});
  assert.ok(flat.level < upright.level && flat.level > upright.level * .5);
  assert.equal(flat.blade_pass_hz, upright.blade_pass_hz);
});

test('the hover estimate starts from the table and follows what a still aircraft shows', () => {
  const estimate = new HoverEstimate(2439);
  assert.equal(estimate.value, 2439);
  const still = hovering(MODELS.camera, {rotors_rpm: [2600, 2600, 2600, 2600]});
  for (let i = 0; i < 200; i++) estimate.observe(still, .05);
  assert.ok(Math.abs(estimate.value - 2600) < 5, String(estimate.value));
  // Not while climbing, moving, banking, on the ground or in cruise.
  for (const moving of [{climb_mps: 2}, {north_mps: 6}, {roll_deg: 20}, {grounded: true}, {flight_regime: 'cruise'}]) {
    const before = estimate.value;
    estimate.observe({...still, rotors_rpm: [4000, 4000, 4000, 4000], ...moving}, 1);
    assert.equal(estimate.value, before, JSON.stringify(moving));
  }
  // And never far from where it started, whatever is seen.
  for (let i = 0; i < 400; i++) estimate.observe({...still, rotors_rpm: [9999, 9999, 9999, 9999]}, .05);
  assert.ok(estimate.value <= 2439 * 1.4 + 1e-9);
  const unknown = new HoverEstimate(null);
  assert.equal(unknown.value, null);
  unknown.observe(still, .05);
  assert.equal(unknown.value, 2600, 'an airframe not in the table learns from the first still moment');
});

test('twice as far is half as loud, duller and later; onboard is close and immediate', () => {
  const listener = {north_m: 0, east_m: 0, up_m: 1.6, facing_deg: 0, onboard: false};
  const at = (north, extra = {}) => propagation({north_m: north, east_m: 0, altitude_m: 1.6, north_mps: 0, east_mps: 0, climb_mps: 0, ...extra}, listener);
  assert.ok(Math.abs(at(40).gain / at(20).gain - .5) < 1e-9);
  assert.ok(Math.abs(20 * Math.log10(at(100).gain / at(10).gain) + 20) < 1e-9, '20 dB per tenfold');
  assert.ok(at(20).lowpass_hz > at(150).lowpass_hz && at(150).lowpass_hz > at(400).lowpass_hz);
  assert.ok(at(150).lowpass_hz > 3500 && at(150).lowpass_hz < 7000 && at(400).lowpass_hz > 900);
  assert.ok(Math.abs(at(343).delay_s - 1) < 1e-9);
  assert.ok(at(.1).gain <= 1 / .8 + 1e-9, 'never louder than at arm\'s length');
  // Side: to the right of where the listener faces is right; straight ahead and overhead are centre.
  assert.equal(at(30).pan, 0);
  assert.ok(propagation({north_m: 0, east_m: 30, altitude_m: 1.6}, listener).pan > .95);
  assert.ok(propagation({north_m: 0, east_m: -30, altitude_m: 1.6}, listener).pan < -.95);
  assert.ok(Math.abs(propagation({north_m: 0, east_m: .5, altitude_m: 40}, listener).pan) < .2);
  // Closing speed, for the Doppler shift the delay line makes.
  assert.ok(Math.abs(at(50, {north_mps: -15}).radial_mps + 15) < 1e-9);
  assert.ok(dopplerRatio(-15) > 1.04 && dopplerRatio(-15) < 1.05 && dopplerRatio(15) < .96);
  assert.equal(SPEED_OF_SOUND_MPS, 343);
  const onboard = propagation({north_m: 300, east_m: 0, altitude_m: 60}, {north_m: 300, east_m: 0, up_m: 60, facing_deg: 0, onboard: true});
  assert.equal(onboard.delay_s, 0);assert.ok(onboard.gain > at(8).gain * 2.5);assert.ok(onboard.lowpass_hz < 8000, 'through the airframe');
});

test('the ears are the pilot\'s, the chase camera\'s or the aircraft\'s, by view', () => {
  const state = {north_m: 40, east_m: 30, altitude_m: 20, heading_deg: 90};
  for (const view of ['ground', 'top', undefined]) {
    const ears = listenerPlace(view, SITE, state, MODELS.camera);
    assert.deepEqual([ears.north_m, ears.east_m, ears.up_m, ears.onboard], [-2, 8, 1.6, false], String(view));
    assert.ok(Math.abs(propagation(state, ears).pan) < 1e-9, 'the pilot watches the aircraft');
  }
  const chase = listenerPlace('chase', SITE, state, MODELS.camera);
  assert.ok(chase.east_m < state.east_m - 5 && Math.abs(chase.north_m - 40) < 1e-6 && chase.up_m > 21, 'behind and above');
  assert.ok(propagation(state, chase).distance_m < 8);
  const orbitEye = {...chase, east_m: state.east_m - 40};
  assert.equal(listenerPlace('chase', SITE, state, MODELS.camera, orbitEye), orbitEye);
  assert.notEqual(listenerPlace('top', SITE, state, MODELS.camera, orbitEye), orbitEye);
  assert.equal(listenerPlace('fpv', SITE, state, MODELS.camera).onboard, true);
});

test('wheels are heard on the runway and the airframe in the air; a hovering multirotor makes neither', () => {
  const trainer = acousticProfile(MODELS.high_wing, 'conventional');
  const roll = airframeNoise(trainer, {grounded: true, ground_speed_mps: 9, airspeed_mps: 9});
  assert.ok(roll.roll_level > 0 && roll.whoosh_level === 0);
  assert.ok(airframeNoise(trainer, {grounded: true, ground_speed_mps: 2}).roll_level < roll.roll_level, 'taxiing is quieter than the takeoff roll');
  assert.equal(airframeNoise(trainer, {grounded: true, ground_speed_mps: 0}).roll_level, 0);
  const air = airframeNoise(trainer, {grounded: false, ground_speed_mps: 15, airspeed_mps: 15});
  assert.ok(air.whoosh_level > 0 && air.roll_level === 0);
  assert.ok(airframeNoise(trainer, {grounded: false, airspeed_mps: 30}).whoosh_level > air.whoosh_level * 2.5);
  const quadProfile = acousticProfile(MODELS.camera);
  const hover = airframeNoise(quadProfile, hovering(MODELS.camera));
  assert.deepEqual([hover.roll_level, hover.whoosh_level], [0, 0]);
  assert.ok(airframeNoise(acousticProfile(MODELS.vtol_pusher), {grounded: false, flight_regime: 'cruise', north_mps: 14, east_mps: 0, climb_mps: 0}).whoosh_level > 0);
});

test('starting, stopping, landing and hitting something each make a sound once', () => {
  const stopped = {grounded: true, rotors_rpm: [0, 0, 0, 0], phase: 'ready'}, running = {...stopped, rotors_rpm: [900, 900, 900, 900]};
  assert.deepEqual(flightEvents(stopped, running).map(e => e.type), ['spool_up']);
  assert.deepEqual(flightEvents(running, running), []);
  assert.deepEqual(flightEvents(running, stopped).map(e => e.type), ['spool_down']);
  const soft = flightEvents({grounded: false, climb_mps: -.4, rotors_rpm: [9, 9, 9, 9]}, {grounded: true, rotors_rpm: [9, 9, 9, 9]})[0];
  const hard = flightEvents({grounded: false, climb_mps: -2.5, rotors_rpm: [9, 9, 9, 9]}, {grounded: true, rotors_rpm: [9, 9, 9, 9]})[0];
  assert.equal(soft.type, 'touchdown');assert.ok(hard.strength > soft.strength * 2);
  assert.deepEqual(flightEvents({phase: 'flying'}, {phase: 'collision'}).map(e => e.type), ['collision']);
  assert.deepEqual(flightEvents({phase: 'collision'}, {phase: 'collision'}), []);
  assert.deepEqual(flightEvents(null, running), []);
  assert.deepEqual(flightEvents({grounded: true, prop_rpm: 0}, {grounded: true, prop_rpm: 3000}).map(e => e.type), ['spool_up']);
});

test('a flight model that reports its wheels is heard wheel by wheel: a gentle touchdown too, no chatter, a top-out at lift-off', () => {
  const at = (wow, more = {}) => ({grounded: wow.some(Boolean), rotors_rpm: [900, 900, 900, 900], climb_mps: 0, vdt: {gear_wow: wow}, ...more});
  const gear = {}, kinds = (a, b, seconds) => flightEvents(a, b, {gear, seconds}).map(e => e.type);
  const down = [true, true, true, true], up = [false, false, false, false];
  // Parked, then off: the struts top out once the aircraft has sat on them.
  assert.deepEqual(kinds(at(down), at(down), 0), []);
  assert.deepEqual(kinds(at(down), at(up), 3), ['topout']);
  // Back down at 0.3 m/s from 8 cm, which the guess from height and sink took for a hop: a touchdown, of the
  // front pair, then the rear pair knocking a moment later.
  const touchdown = flightEvents(at(up, {climb_mps: -.27, altitude_m: .08}), at([true, true, false, false]), {gear, seconds: 9});
  assert.deepEqual(touchdown.map(e => e.type), ['touchdown']);
  assert.equal(touchdown[0].wheels, 2);
  const rear = flightEvents(at([true, true, false, false]), at(down), {gear, seconds: 9.04});
  assert.deepEqual(rear.map(e => e.type), ['wheel']);assert.equal(rear[0].wheels, 2);
  assert.ok(rear[0].strength < touchdown[0].strength);
  // Light on its wheels: off and on again within a moment is neither a lift-off nor a landing.
  assert.deepEqual(kinds(at(down), at(up), 9.5), []);
  assert.deepEqual(kinds(at(up), at(down), 9.6), []);
  // Put down moving along: the tyres chirp; a harder landing is louder.
  kinds(at(down), at(up), 20);
  const rolling = flightEvents(at(up, {climb_mps: -1.5}), at(down, {north_mps: 6}), {gear, seconds: 22});
  assert.deepEqual(rolling.map(e => e.type), ['touchdown', 'chirp']);
  assert.ok(rolling[0].strength > touchdown[0].strength);
  // Without a report of its wheels the guess from height and sink is unchanged (tested above).
  assert.deepEqual(flightEvents({grounded: false, climb_mps: -.27, altitude_m: .08}, {grounded: true}, {gear: {}, seconds: 1}), []);
});

test('the field: wind with the wind, birds by day, insects at dusk and night, the city always', () => {
  const calm = ambience({windMps: 0}), light = ambience({windMps: 3}), strong = ambience({windMps: 9});
  assert.ok(calm.wind_level < .1 && light.wind_level > calm.wind_level * 2 && strong.wind_level > light.wind_level * 3);
  assert.ok(strong.leaves_level > light.leaves_level && calm.leaves_level === 0);
  assert.ok(ambience({time: 'morning'}).birds_per_minute > ambience({time: 'noon'}).birds_per_minute);
  assert.equal(ambience({time: 'night'}).birds_per_minute, 0);
  assert.ok(ambience({time: 'night'}).insects_level > ambience({time: 'sunset'}).insects_level && ambience({time: 'noon'}).insects_level === 0);
  assert.ok(ambience({time: 'morning', windMps: 9}).birds_per_minute < ambience({time: 'morning', windMps: 0}).birds_per_minute, 'birds keep quiet in a gale');
  for (const time of ['morning', 'noon', 'afternoon', 'sunset', 'night']) assert.ok(ambience({time}).city_level > .3, time);
  // Onboard the microphone moves through the air: the rush is the airspeed's, and the field is gone.
  const onboard = ambience({windMps: 0, onboard: true, airspeedMps: 15, time: 'morning'});
  assert.ok(onboard.wind_level > ambience({windMps: 3}).wind_level && onboard.birds_per_minute === 0 && onboard.leaves_level === 0);
});

test('a frame carries every voice, the path, the field and the events, and a paused flight is quiet', () => {
  const model = MODELS.hex_pro, profile = acousticProfile(model), memory = soundMemory(profile);
  const first = soundFrame({profile, model, site: SITE, state: hovering(model), view: 'ground', wind: {speed_mps: 3}, look: {time: 'noon'}, memory, seconds: 0});
  assert.equal(first.rotors.length, 6);
  assert.ok(first.rotors.every(r => Math.abs(r.blade_pass_hz - profile.hover.blade_pass_hz) < 1e-6 && r.level > 0));
  assert.ok(first.path.distance_m > 8 && first.path.gain < .13 && first.ambience.wind_level > 0 && first.events.length === 0);
  const landed = soundFrame({profile, model, site: SITE, state: hovering(model, {grounded: true, altitude_m: 0}), memory, seconds: .05});
  assert.deepEqual(landed.events.map(e => e.type), ['touchdown']);
  const paused = soundFrame({profile, model, site: SITE, state: hovering(model, {paused: true}), memory, seconds: .1});
  assert.ok(paused.rotors.every(r => r.level === 0) && paused.events.length === 0 && paused.airframe.whoosh_level === 0);
  // The one propeller of a runway aircraft is reported apart from the rotor list.
  const trainer = acousticProfile(MODELS.high_wing, 'conventional');
  const rolling = soundFrame({profile: trainer, model: MODELS.high_wing, site: SITE, memory: soundMemory(trainer), seconds: 0,
    state: {north_m: 0, east_m: 0, altitude_m: 0, grounded: true, prop_rpm: 7000, ground_speed_mps: 8, airspeed_mps: 8}});
  assert.ok(rolling.rotors[0].blade_pass_hz > 200 && rolling.airframe.roll_level > 0);
});

test('settings are kept between 0 and 1 and anything else is the default', () => {
  assert.deepEqual(soundSettings(null), {...SOUND_DEFAULTS});
  assert.deepEqual(soundSettings({enabled: false, master: 2, aircraft: -1, ambient: '0.25'}), {enabled: false, master: 1, aircraft: 0, ambient: .25});
  assert.deepEqual(soundSettings({enabled: 'yes', master: 'loud', aircraft: null, ambient: NaN}), {...SOUND_DEFAULTS});
});

// ---- The VDT aircraft (2026-11-30 user request: the fixed-wing, multirotor and tilting sounds and the joins
// between them were not natural). The two aircraft as the VDT catalogue gives them.
const KP2A = {id: 'kp2a_v04', mass_kg: 2192.76, span_m: 10, clearance_m: 0, rotor_blades: 5, rotor_diameter_m: 2.288, hover_rpm: 958.04, speed_mps: 59,
  tilt: {axis: [0, 0, 1], nodes: ['KP2_front_L', 'KP2_front_R']},
  propellers: ['PropellerA_CW_L', 'PropellerA_CCW_R', 'PropellerB_CCW_L', 'PropellerB_CW_R'].map(node => lift(node))};
const KP2C = {id: 'kp2c_v21', mass_kg: 11.828, span_m: 2, clearance_m: .14, rotor_blades: 2, rotor_diameter_m: .4064, hover_rpm: 6959.56, speed_mps: 22,
  tilt: {axis: [-1, 0, 0], nodes: ['DRONE_TILT_FL', 'DRONE_TILT_FR']},
  propellers: [forward('DRONE_ROTOR_FL'), forward('DRONE_ROTOR_FR'), lift('DRONE_ROTOR_RL'), lift('DRONE_ROTOR_RR')]};
const vdtState = (model, extra = {}) => ({north_m: 0, east_m: 0, altitude_m: 30, north_mps: 0, east_mps: 0, climb_mps: 0, heading_deg: 0, pitch_deg: 0, roll_deg: 0,
  grounded: false, flight_regime: 'hover', front_tilt_deg: 90, airspeed_mps: 0, rotors_rpm: [1, 1, 1, 1].map(() => model.hover_rpm), ...extra});

test('a VDT aircraft: the front pair tilts, and what is played of two tonnes is a large drone\'s loudness', () => {
  for (const model of [KP2A, KP2C]) {
    const profile = acousticProfile(model, 'vdt');
    assert.deepEqual(profile.rotors.map(r => r.role), ['tilt', 'tilt', 'lift', 'lift'], model.id + ': the picture names the nacelle, not the propeller');
    assert.equal(profile.measured, true);
    // From its own chase camera: between the camera quad (0.15) and twice that, whatever it weighs.
    const chase = listenerPlace('chase', SITE, vdtState(model), model);
    const heard = profile.loudness * propagation(vdtState(model), chase).gain;
    assert.ok(heard > .15 && heard < .32, `${model.id} ${heard}`);
  }
  const large = acousticProfile(KP2A, 'vdt'), small = acousticProfile(KP2C, 'vdt');
  assert.ok(large.loudness < Math.pow(KP2A.mass_kg, .65) / 10, 'not the 43 dB over a 1 kg quad that its weight alone gives');
  assert.ok(large.loudness > small.loudness * 2, 'and still the louder of the two');
  assert.ok(large.large && !small.large && large.crewed && !small.crewed && small.arming_tones && !large.arming_tones);
  // The drones are as they were.
  assert.equal(acousticProfile(MODELS.hex_pro).loudness, Math.pow(4.2, .65));
  assert.equal(acousticProfile(MODELS.kp2_mini).large, false);
  assert.equal(acousticProfile(MODELS.camera).response_s, .06);
});

test('a rotor stopped for the cruise is silent, and one running down fades with no step', () => {
  const profile = acousticProfile(KP2A, 'vdt'), rotor = profile.rotors[2];
  const at = rpm => rotorVoice(profile, rotor, rpm, {tiltDeg: 90});
  // What the stream turns a stopped rotor at (11 to 160 rpm in a recorded cruise) makes no tone, rush or whine.
  for (const rpm of [11, 60, 95]) assert.deepEqual([at(rpm).level, at(rpm).rush_level, at(rpm).motor_level], [0, 0, 0], String(rpm));
  assert.ok(at(300).level > 0 && at(300).level < at(958).level * .08);
  let before = 0, worst = 0;
  for (let rpm = 0; rpm <= 1150; rpm += 2) {
    const level = at(rpm).level;
    assert.ok(level >= before - 1e-12, `louder with speed (${rpm})`);
    worst = Math.max(worst, level - before);
    before = level;
  }
  assert.ok(worst < profile.loudness * .006, `no step anywhere (${worst})`);
  // At its hover speed each rotor is its share, as before.
  assert.ok(Math.abs(Math.hypot(...profile.rotors.map(r => rotorVoice(profile, r, 958.04, {tiltDeg: 90}).level)) - profile.loudness) < 1e-9);
});

test('a two-metre rotor rushes low and whines high; a hand-sized one hisses', () => {
  const large = acousticProfile(KP2A, 'vdt'), small = acousticProfile(KP2C, 'vdt');
  const big = rotorVoice(large, large.rotors[0], 958, {tiltDeg: 90}), little = rotorVoice(small, small.rotors[0], 6960, {tiltDeg: 90});
  assert.ok(Math.abs(big.blade_pass_hz - 958 / 60 * 5) < 1e-9);
  assert.ok(big.rush_hz > 450 && big.rush_hz < 900, String(big.rush_hz));
  assert.ok(little.rush_hz > 3000 && little.rush_hz < 6000, String(little.rush_hz));
  assert.ok(big.motor_hz > big.blade_pass_hz * 3.5, 'the motor is well above the blades, not a tritone over them');
  assert.ok(big.rush_level / big.level > little.rush_level / little.level * 2, 'large and slow is more air than note');
});

test('air across the disc makes the tone harsh; the hover and a nacelle flat in the stream are clean', () => {
  const profile = acousticProfile(KP2A, 'vdt'), [front, , rear] = profile.rotors;
  const harsh = (rotor, tiltDeg, airspeedMps) => rotorVoice(profile, rotor, 958, {tiltDeg, airspeedMps}).harsh;
  assert.equal(harsh(front, 90, 0), 0);
  assert.equal(harsh(rear, 90, 0), 0);
  assert.ok(harsh(rear, 60, 30) > .9, 'a lifting rotor carried forward at 30 m/s');
  assert.ok(harsh(front, 60, 30) > harsh(front, 20, 30) && harsh(front, 20, 30) > 0);
  assert.ok(harsh(front, 0, 59) < 1e-9, 'in the cruise the stream is along the shaft');
  assert.ok(harsh(rear, 90, 8) > 0 && harsh(rear, 90, 8) < .5, 'a little in a translating hover');
  // The drones have no such term.
  const quadProfile = acousticProfile(MODELS.camera);
  assert.equal(rotorVoice(quadProfile, quadProfile.rotors[0], 2439, {airspeedMps: 15}).harsh, 0);
});

test('the airframe\'s rush goes with airspeed alone: it does not switch with the name of the regime', () => {
  const profile = acousticProfile(KP2A, 'vdt');
  const at = (airspeed, extra = {}) => airframeNoise(profile, vdtState(KP2A, {airspeed_mps: airspeed, ...extra}));
  assert.equal(at(0).whoosh_level, 0);
  for (const airspeed of [8, 25, 59]) {
    const levels = ['hover', 'transition_to_cruise', 'cruise', 'transition_to_hover'].map(flight_regime => at(airspeed, {flight_regime}).whoosh_level);
    assert.ok(levels.every(level => level === levels[0] && level > 0), `${airspeed} m/s ${levels}`);
  }
  assert.ok(at(59).whoosh_level > at(30).whoosh_level * 3 && at(30).whoosh_level > at(8).whoosh_level * 8);
  assert.ok(at(59).whoosh_hz > at(8).whoosh_hz * 1.5);
  // In the cruise it is heard as much as the two propellers left turning.
  const props = Math.hypot(...profile.rotors.slice(0, 2).map(r => rotorVoice(profile, r, 713, {tiltDeg: 0, airspeedMps: 59}).level));
  assert.ok(at(59).whoosh_level > props * 2);
  assert.ok(at(100).whoosh_level < at(59).whoosh_level * 2.1, 'bounded past the cruise');
  // A smaller airframe's rush is higher.
  assert.ok(airframeNoise(acousticProfile(KP2C, 'vdt'), vdtState(KP2C, {airspeed_mps: 22})).whoosh_hz > at(59).whoosh_hz * 1.5);
});

test('a hinge changes timbre on reversal and seats once at an endpoint, never on a seek or pause', () => {
  const profile = acousticProfile(KP2A, 'vdt'), memory = soundMemory(profile);
  const frame = (seconds, front_tilt_deg, paused = false) => soundFrame({profile, model: KP2A, site: SITE, memory, seconds,
    state: vdtState(KP2A, {front_tilt_deg, paused})});
  const locks = frame => frame.events.filter(e => e.type === 'tilt_lock').length;
  assert.ok(tiltActuator(profile, .6).level > 0);
  assert.ok(tiltActuator(profile, 8).hz > tiltActuator(profile, -8).hz);
  assert.ok(tiltActuator({...profile, drives: 8}, 8).texture > tiltActuator(profile, 8).texture);
  assert.equal(locks(frame(0, 16)), 0);
  assert.equal(locks(frame(.2, 8)), 0);
  assert.equal(locks(frame(.4, 0)), 1);
  assert.equal(locks(frame(.6, 0)), 0);
  assert.equal(locks(frame(.8, 8)), 0);
  assert.equal(locks(frame(4, 90)), 0);
  assert.equal(frame(4.1, 84, true).tilt.level, 0);
  assert.equal(locks(frame(4.2, 90)), 0);
});

test('the nacelle drive is heard while the tilt angle moves, at a pitch that follows how fast', () => {
  const large = acousticProfile(KP2A, 'vdt'), small = acousticProfile(KP2C, 'vdt');
  assert.equal(tiltActuator(large, 0).level, 0);
  assert.equal(tiltActuator(large, .2).level, 0, 'an angle that arrives rounded is not being driven');
  assert.ok(tiltActuator(large, 8).level > 0 && tiltActuator(large, -8).level === tiltActuator(large, 8).level);
  assert.ok(tiltActuator(large, 12).hz > tiltActuator(large, 4).hz);
  assert.ok(tiltActuator(small, 12).hz > tiltActuator(large, 12).hz * 1.8, 'a servo whines above a large drive');
  assert.ok(tiltActuator(large, 8).level < large.loudness * .4 && tiltActuator(large, 8).level > large.loudness * .2, 'under the rotors, and heard through them');
  assert.ok(tiltActuator(large, 8).hz > 500, 'above the rotors\' own overtones');
  // Measured between the moments of a flight.
  const memory = soundMemory(large);
  const frame = (seconds, tilt, extra = {}) => soundFrame({profile: large, model: KP2A, site: SITE, view: 'chase', memory, seconds,
    state: vdtState(KP2A, {front_tilt_deg: tilt, ...extra})});
  let time = 0;
  for (; time < 1; time += .04) assert.equal(frame(time, 90).tilt.level, 0, 'held');
  let tilt = 90, driven = 0;
  for (; time < 2.2; time += .04) driven = frame(time, tilt -= 8 * .04).tilt.level;
  assert.ok(driven > tiltActuator(large, 8).level * .95, 'driven at 8 deg/s');
  let rest = driven;
  for (const end = time + 1.2; time < end; time += .04) rest = frame(time, tilt).tilt.level;
  assert.equal(rest, 0, 'held again');
  // A long gap is not one movement, and a paused flight drives nothing.
  assert.equal(frame(time + 3, tilt - 40).tilt.level, 0);
  assert.equal(frame(time + 3.04, tilt - 41, {paused: true}).tilt.level, 0);
  // An aircraft with no nacelles has no drive.
  const quadProfile = acousticProfile(MODELS.camera), quadMemory = soundMemory(quadProfile);
  for (let t = 0; t < 1; t += .04) {
    assert.equal(soundFrame({profile: quadProfile, model: MODELS.camera, site: SITE, memory: quadMemory, seconds: t,
      state: hovering(MODELS.camera, {front_tilt_deg: 90 - 100 * t})}).tilt.level, 0);
  }
});

test('the heard rotor runs up as a rotor of its size does, and the drones follow at once', () => {
  const ran = (model, family, seconds) => {
    const profile = acousticProfile(model, family), memory = soundMemory(profile), hover = profile.model_hover_rpm;
    const frame = (time, rpm) => soundFrame({profile, model, site: SITE, memory, seconds: time,
      state: vdtState(model, {grounded: true, altitude_m: 0, rotors_rpm: model.propellers.map(() => rpm)})});
    frame(0, 0);
    let last;
    for (let time = .04; time <= seconds + 1e-9; time += .04) last = frame(time, hover);
    return last.rotors[2].ratio;
  };
  // The flight model has the two-metre rotor at speed in a quarter of a second; heard, it takes about a second.
  assert.ok(ran(KP2A, 'vdt', .24) < .3, String(ran(KP2A, 'vdt', .24)));
  assert.ok(ran(KP2A, 'vdt', .6) > .4 && ran(KP2A, 'vdt', .6) < .65);
  assert.ok(Math.abs(ran(KP2A, 'vdt', 1.4) - 1) < 1e-9);
  assert.ok(Math.abs(ran(KP2C, 'vdt', .24) - 1) < 1e-9, 'a hand-sized propeller is there almost at once');
  assert.ok(Math.abs(ran(MODELS.camera, 'multirotor', .04) - 1) < 1e-9);
  // What a yaw input does (a fifth of the speed in a fifth of a second) is not held back much.
  const profile = acousticProfile(KP2A, 'vdt'), memory = soundMemory(profile);
  const frame = (time, rpm) => soundFrame({profile, model: KP2A, site: SITE, memory, seconds: time, state: vdtState(KP2A, {rotors_rpm: [rpm, rpm, rpm, rpm]})});
  frame(0, 958);
  let heard;
  for (let time = .04; time <= .32 + 1e-9; time += .04) heard = frame(time, 958 * (1 - Math.min(.2, time)));
  assert.ok(Math.abs(heard.rotors[0].ratio - .8) < .03, String(heard.rotors[0].ratio));
  // After a gap the rotor is simply where the report says.
  assert.ok(Math.abs(frame(5, 400).rotors[0].ratio - 400 / 958.04) < 1e-9);
});

test('no arming tones from two tonnes; onboard the rotors are the airframe away, and the pilot sits inside', () => {
  const stopped = vdtState(KP2A, {grounded: true, altitude_m: 0, rotors_rpm: [0, 0, 0, 0]}), started = {...stopped, rotors_rpm: [205, 205, 205, 205]};
  const events = (model, family) => {
    const profile = acousticProfile(model, family), memory = soundMemory(profile);
    soundFrame({profile, model, site: SITE, memory, seconds: 0, state: stopped});
    return soundFrame({profile, model, site: SITE, memory, seconds: .04, state: started}).events.map(e => e.type);
  };
  assert.deepEqual(events(KP2A, 'vdt'), []);
  assert.deepEqual(events(KP2C, 'vdt'), ['spool_up']);
  assert.deepEqual(events(MODELS.camera, 'multirotor'), ['spool_up']);
  const profile = acousticProfile(KP2A, 'vdt');
  const path = view => soundFrame({profile, model: KP2A, site: SITE, view, memory: soundMemory(profile), seconds: 0, state: vdtState(KP2A)});
  const camera = path('fpv'), cabin = path('pilot'), chase = path('chase');
  assert.equal(camera.path.distance_m, 3);
  assert.ok(camera.path.gain > chase.path.gain * 1.5 && camera.path.gain < chase.path.gain * 3, 'closer than the chase camera, not eight times closer');
  assert.ok(Math.abs(cabin.path.gain / camera.path.gain - .5) < 1e-9 && cabin.path.lowpass_hz < 1500 && camera.path.lowpass_hz > 5000);
  assert.ok(cabin.ambience.wind_level < camera.ambience.wind_level * .5 && cabin.ambience.wind_hz < camera.ambience.wind_hz * .5);
  // A small aircraft has no cabin, and the drones' onboard microphone is where it was.
  const small = acousticProfile(KP2C, 'vdt');
  assert.equal(soundFrame({profile: small, model: KP2C, site: SITE, view: 'pilot', memory: soundMemory(small), seconds: 0, state: vdtState(KP2C)}).path.lowpass_hz, 5200);
  const quadProfile = acousticProfile(MODELS.camera);
  assert.equal(soundFrame({profile: quadProfile, model: MODELS.camera, site: SITE, view: 'fpv', memory: soundMemory(quadProfile), seconds: 0, state: hovering(MODELS.camera)}).path.distance_m, .8);
});

test('through a whole conversion and back what is heard never steps', () => {
  // Hover, nacelles over while the lifting pair run down and the airspeed comes up, the cruise, and back again.
  for (const model of [KP2A, KP2C]) {
    const profile = acousticProfile(model, 'vdt'), memory = soundMemory(profile), hover = model.hover_rpm, cruise = model.speed_mps;
    const bell = x => x * x * (3 - 2 * x);
    let before = null, worst = 0, quietest = Infinity;
    for (let time = 0; time <= 60; time += .04) {
      const out = Math.max(0, Math.min(1, (time - 5) / 20)), back = Math.max(0, Math.min(1, (time - 35) / 20)), go = bell(out) - bell(back);
      const state = vdtState(model, {front_tilt_deg: 90 * (1 - go), airspeed_mps: cruise * go, north_mps: cruise * go,
        flight_regime: go === 0 ? 'hover' : go === 1 ? 'cruise' : back ? 'transition_to_hover' : 'transition_to_cruise',
        rotors_rpm: [hover * (1 - .26 * go), hover * (1 - .26 * go), hover * (1 - .98 * go), hover * (1 - .98 * go)]});
      const frame = soundFrame({profile, model, site: SITE, view: 'chase', memory, seconds: time, state});
      const heard = Math.hypot(...frame.rotors.map(r => r.level), frame.airframe.whoosh_level);
      if (before !== null) worst = Math.max(worst, Math.abs(heard - before) / profile.loudness);
      quietest = Math.min(quietest, heard);
      before = heard;
      assert.ok(frame.rotors.every(r => Object.values(r).every(Number.isFinite)));
    }
    assert.ok(worst < .02, `${model.id}: at most 2 % of the hover level between two reports (${worst})`);
    assert.ok(quietest > profile.loudness * .25, `${model.id}: and never a hole (${quietest / profile.loudness})`);
  }
});

// ---- The air going past a listener on the aircraft (2026-11-30 user request: the wind in the cruise, from the
// aircraft's views).
test('the stream of the flight is heard from the aircraft\'s views at speed: not from the field, not in a still hover', () => {
  const profile = acousticProfile(KP2A, 'vdt');
  const frame = (view, extra) => soundFrame({profile, model: KP2A, site: SITE, view, memory: soundMemory(profile), seconds: 0, state: vdtState(KP2A, extra)});
  const cruise = {airspeed_mps: 59, north_mps: 59, front_tilt_deg: 0, flight_regime: 'cruise'};
  const camera = frame('fpv', cruise), cabin = frame('pilot', cruise);
  for (const view of ['ground', 'chase']) {
    const far = frame(view, cruise);
    assert.deepEqual([far.stream.level, far.stream.air_level, far.stream.mask], [0, 0, 0], view);
    assert.equal(far.path.gain, propagation(vdtState(KP2A, cruise), far.listener).gain);
  }
  for (const quiet of [frame('fpv'), frame('fpv', {...cruise, paused: true}), frame('fpv', {...cruise, grounded: true})]) assert.equal(quiet.stream.level, 0);
  // The exposed camera hears a low rush with a quieter brushing sound above it.
  assert.ok(camera.stream.level > profile.loudness * .08 && camera.stream.level < profile.loudness * .16, String(camera.stream.level / profile.loudness));
  assert.ok(camera.stream.hz > 350 && camera.stream.hz < 600);
  assert.ok(camera.stream.air_hz > 2 * camera.stream.hz && camera.stream.air_hz < 1800);
  assert.ok(camera.stream.air_level > camera.stream.level * .08 && camera.stream.air_level < camera.stream.level * .2);
  assert.ok(camera.stream.buffet > .3 && camera.stream.buffet <= .5);
  // In the cabin what comes through the skin is the low part, quieter and steadier.
  assert.ok(cabin.stream.level < camera.stream.level * .4 && cabin.stream.level > camera.stream.level * .2);
  assert.ok(cabin.stream.air_level < camera.stream.air_level * .2 && cabin.stream.hz < camera.stream.hz * .7 && cabin.stream.buffet < camera.stream.buffet * .5);
  // The stream covers part of the rotors, more at the camera than inside.
  const still = frame('fpv').path.gain, inside = frame('pilot').path.gain;
  assert.ok(camera.stream.mask > .25 && camera.stream.mask < .4 && cabin.stream.mask < camera.stream.mask * .7 && cabin.stream.mask > .1);
  assert.ok(Math.abs(camera.path.gain - still * (1 - camera.stream.mask)) < 1e-12 && Math.abs(cabin.path.gain - inside * (1 - cabin.stream.mask)) < 1e-12);
  // It is the flight's own air, so the field's wind is only the wind: the same in the cruise as in the hover.
  assert.equal(camera.ambience.wind_level, frame('fpv').ambience.wind_level);
});

test('the stream grows with airspeed with no step, and a small aircraft at its own cruise has a layer of it', () => {
  const big = acousticProfile(KP2A, 'vdt'), small = acousticProfile(KP2C, 'vdt');
  const at = (profile, model, speed, cabin = false) => streamNoise(profile, vdtState(model, {airspeed_mps: speed}), {onboard: true, near_m: profile.near_m, cabin});
  assert.deepEqual([at(big, KP2A, 0).level, at(big, KP2A, 0).mask], [0, 0]);
  let before = at(big, KP2A, .01);
  assert.ok(before.level < at(big, KP2A, 59).level * 1e-5);
  for (let speed = .05; speed <= 75; speed += .05) {
    const now = at(big, KP2A, speed), top = at(big, KP2A, 59).level;
    assert.ok(now.level >= before.level && now.mask >= before.mask && now.hz >= before.hz && now.air_hz >= before.air_hz, `rising at ${speed}`);
    assert.ok(now.level - before.level < top * .004 && now.mask - before.mask < .002, `no step at ${speed}`);
    assert.ok(Object.values(now).every(Number.isFinite));
    before = now;
  }
  assert.ok(at(big, KP2A, 10).level < at(big, KP2A, 59).level * .06 && at(big, KP2A, 30).level > at(big, KP2A, 59).level * .25);
  assert.ok(before.level < at(big, KP2A, 59).level * 1.5 && before.mask < .4, 'and it is bounded past the cruise');
  // Against how loud each one's own rotors are heard on board: KP-2C at 22 m/s has under a third of what KP-2A has at 59.
  const share = (profile, model, speed) => at(profile, model, speed).level / (profile.loudness * .28 / profile.near_m);
  assert.ok(share(small, KP2C, 22) > .15 && share(small, KP2C, 22) < share(big, KP2A, 59) * .3);
  assert.equal(at(small, KP2C, 22, true).level, at(small, KP2C, 22).level * .33, 'a cabin is the listener\'s, whoever says so');
  // The drones keep their onboard microphone as it was: no stream of their own, the airspeed in the field's wind.
  const drone = acousticProfile(MODELS.vtol_pusher), moving = hovering(MODELS.vtol_pusher, {north_mps: 18, airspeed_mps: 18, flight_regime: 'cruise'});
  const heard = state => soundFrame({profile: drone, model: MODELS.vtol_pusher, site: SITE, view: 'fpv', memory: soundMemory(drone), seconds: 0, state});
  assert.deepEqual([heard(moving).stream.level, heard(moving).stream.mask], [0, 0]);
  assert.ok(heard(moving).ambience.wind_level > heard(hovering(MODELS.vtol_pusher)).ambience.wind_level * 5);
  assert.equal(heard(moving).path.gain, propagation(moving, heard(moving).listener).gain);
});

// ---- The crewed aircraft of the drone field's practice list (2026-12-16 user request: the VoloCity was sharp and
// far too loud). Each as the practice catalogue gives it: the VoloCity and KP-2A with their rotor, the others without.
const ring = count => Array.from({length: count}, (_, index) => lift('AeroDT_Rotor_' + String(index + 1).padStart(2, '0'), index % 2 ? -1 : 1));
const VOLOCITY = {id: 'volocity', aam_practice: true, mass_kg: 900, span_m: 10.9186, rotor_span_m: 11.3, speed_mps: 25, rotor_blades: 2, rotor_diameter_m: 2.3,
  hover_rpm: 871.8, onboard_view: 'cabin', propellers: ring(18)};
const VOLOCITY_BARE = {id: 'volocity', aam_practice: true, mass_kg: 900, span_m: 10.9186, rotor_span_m: 11.3, speed_mps: 25, propellers: ring(18)};
const JOBY = {id: 'joby_s4', aam_practice: true, mass_kg: 2400, span_m: 13.9, speed_mps: 5, propellers: ring(6)};
const KP2A_PRACTICE = {id: 'kp2a', aam_practice: true, mass_kg: 2192.76, span_m: 10, speed_mps: 5, rotor_blades: 5, rotor_diameter_m: 2.288, hover_rpm: 958.04,
  propellers: ring(4)};
const practiceState = (model, rpm, extra = {}) => ({north_m: 0, east_m: 0, altitude_m: 20, north_mps: 0, east_mps: 0, climb_mps: 0, heading_deg: 0, pitch_deg: 0,
  roll_deg: 0, grounded: false, flight_regime: 'hover', airspeed_mps: 0, rotors_rpm: model.propellers.map(() => rpm), ...extra});

test('a tonne is not a big small drone: its rotor is metres across and passes its blades tens of times a second', () => {
  // The small-drone trend line carried on to a tonne gave a 37 cm rotor, tips past the speed of sound, 950 Hz.
  for (const [mass, rotors, blades] of [[900, 18, 2], [2400, 6, 5], [3200, 8, 5], [1600, 4, 5]]) {
    const rotor = hoverRotor(mass, rotors, blades);
    assert.ok(rotor.diameter_m > 1.5 && rotor.diameter_m < 4.5, `${mass} kg: ${rotor.diameter_m} m`);
    assert.ok(rotor.tip_speed_mps > 80 && rotor.tip_speed_mps < 200, `${mass} kg: tip ${rotor.tip_speed_mps}`);
    assert.ok(rotor.blade_pass_hz > 20 && rotor.blade_pass_hz < 100, `${mass} kg: ${rotor.blade_pass_hz} Hz`);
  }
  // Eighteen rotors share the weight over more disc than six do.
  assert.ok(hoverRotor(900, 18).diameter_m > hoverRotor(900, 6).diameter_m * .7);
  // The drones are where they were.
  const camera = Math.sqrt(9.80665 / 4 / (.095 * 1.225 * (4 * 9.80665 / 4 / (Math.PI * 65)) ** 2)) * 2;
  assert.ok(Math.abs(hoverRotor(1, 4).blade_pass_hz - camera) < 1e-9, String(hoverRotor(1, 4).blade_pass_hz));
});

test('the VoloCity is heard at the speed its rotors report: its 29 Hz blade passage as a propeller note, soft, bounded, eighteen voices', () => {
  const profile = acousticProfile(VOLOCITY);
  assert.equal(profile.measured, true, 'the catalogue gives its rotor, so its reported speed is the real one');
  assert.deepEqual([profile.large, profile.rotors.length, profile.lifting, profile.blades], [true, 18, 18, 2]);
  assert.ok(profile.rotors.every(rotor => rotor.role === 'lift'));
  const voice = rotorVoice(profile, profile.rotors[0], 871.8);
  // Its two blades pass 29 times a second, which is a beat and no note (2026-12-16 user: it sounded like an engine):
  // it is heard at three times that, a propeller's note beside the eighty of KP-2A.
  assert.equal(profile.note, 3);
  assert.ok(Math.abs(voice.blade_pass_hz - 3 * 29.06) < .15, String(voice.blade_pass_hz));
  // The rush of a 2.3 m rotor at 105 m/s is low, and its motor whines where the hum is, not above it.
  assert.ok(voice.rush_hz > 450 && voice.rush_hz < 700, String(voice.rush_hz));
  assert.ok(voice.motor_hz > 200 && voice.motor_hz < 400, String(voice.motor_hz));
  // 118 N/m2 on each disc: nearly as soft as the scale goes, where KP-2A's 1,300 is not soft at all.
  assert.ok(profile.softness > .9 && profile.softness <= 1, String(profile.softness));
  assert.equal(acousticProfile(KP2A, 'vdt').softness, 0);
  // Eighteen rotors do not chop together; four do.
  assert.ok(profile.beat > .4 && profile.beat < .5, String(profile.beat));
  assert.equal(acousticProfile(KP2A, 'vdt').beat, 1);
  assert.equal(acousticProfile(MODELS.hex_pro).beat, 1);
  // From its own chase camera it is quieter than KP-2A from KP-2A's, and nowhere near what 900 kg alone would give.
  const heard = model => (p => p.loudness * propagation(practiceState(model, 0), listenerPlace('chase', SITE, practiceState(model, 0), model)).gain)(acousticProfile(model));
  assert.ok(heard(VOLOCITY) > .12 && heard(VOLOCITY) < heard(KP2A_PRACTICE), `${heard(VOLOCITY)} ${heard(KP2A_PRACTICE)}`);
  assert.ok(profile.loudness < Math.pow(900, .65) / 10);
  // No wing: at its ninety kilometres an hour it is its rotors that are heard, with the air across their discs.
  assert.equal(profile.cruise_mps, null);
  const cruise = practiceState(VOLOCITY, 880, {north_mps: 25, airspeed_mps: 25});
  assert.equal(airframeNoise(profile, cruise).whoosh_level, 0);
  assert.equal(rotorVoice(profile, profile.rotors[0], 880, {airspeedMps: 25}).harsh, 1);
  assert.equal(rotorVoice(profile, profile.rotors[0], 880, {airspeedMps: 0}).harsh, 0);
  // It runs up as a rotor of its size does, and idling on the pad it is nearly silent.
  assert.ok(profile.spool_s > 1 && profile.response_s > .25 && !profile.arming_tones && profile.crewed);
  assert.ok(rotorVoice(profile, profile.rotors[0], 871.8 * .3).level < voice.level * .06);
});

test('the VoloCity is heard from the field it flies from, and from inside its cabin in the onboard view', () => {
  const profile = acousticProfile(VOLOCITY), state = practiceState(VOLOCITY, 871.8);
  const frame = view => soundFrame({profile, model: VOLOCITY, site: SITE, view, memory: soundMemory(profile), seconds: 0, state});
  // The grass by the river, not the vertiport of the VDT room.
  assert.ok('AMB_field' in frame('ground').ambience.beds && !('AMB_vertiport' in frame('ground').ambience.beds));
  assert.ok('AMB_vertiport' in soundFrame({profile: acousticProfile(KP2A, 'vdt'), model: KP2A, site: SITE, view: 'ground', memory: soundMemory(acousticProfile(KP2A, 'vdt')),
    seconds: 0, state: vdtState(KP2A)}).ambience.beds);
  // Its onboard camera is the pilot's eye: the rotors are over the cabin roof and behind its wall.
  const onboard = frame('fpv');
  assert.equal(onboard.listener.cabin, true);
  assert.equal(onboard.path.lowpass_hz, 1400);
  assert.ok(onboard.path.distance_m > 3 && onboard.path.gain * profile.loudness < .25, String(onboard.path.gain * profile.loudness));
  // An aircraft whose onboard camera is outside (the VDT room's, the other practice aircraft) is heard outside.
  const outside = soundFrame({profile: acousticProfile(KP2A, 'vdt'), model: KP2A, site: SITE, view: 'fpv', memory: soundMemory(acousticProfile(KP2A, 'vdt')), seconds: 0,
    state: vdtState(KP2A)});
  assert.equal(outside.listener.cabin, false);
  assert.equal(outside.path.lowpass_hz, 5200);
});

test('KP-2A is the same aircraft to the ear in the practice list as in the VDT room', () => {
  const practice = acousticProfile(KP2A_PRACTICE), room = acousticProfile(KP2A, 'vdt');
  for (const key of ['measured', 'large', 'loudness', 'softness', 'beat', 'note', 'brightness', 'pole_pairs', 'response_s', 'spool_s', 'near_m', 'crewed'])
    assert.equal(practice[key], room[key], key);
  const a = rotorVoice(practice, practice.rotors[2], 958.04), b = rotorVoice(room, room.rotors[2], 958.04);
  assert.deepEqual([a.blade_pass_hz, a.level, a.rush_hz, a.rush_level, a.motor_hz], [b.blade_pass_hz, b.level, b.rush_hz, b.rush_level, b.motor_hz]);
  // Hover practice at 5 m/s has no cruise of its own to size an airframe rush by.
  assert.equal(practice.cruise_mps, null);
  assert.equal(room.cruise_mps, 59);
});

test('a crewed aircraft without a rotor in its catalogue is still heard as one: low, large and bounded', () => {
  for (const model of [JOBY, VOLOCITY_BARE]) {
    const profile = acousticProfile(model), hover = profile.hover;
    assert.equal(profile.measured, false);
    assert.equal(profile.large, true, model.id);
    assert.ok(hover.blade_pass_hz > 25 && hover.blade_pass_hz < 90, `${model.id} ${hover.blade_pass_hz}`);
    assert.ok(hover.tip_speed_mps < 200, `${model.id} ${hover.tip_speed_mps}`);
    assert.ok(profile.loudness < 12, `${model.id} ${profile.loudness}`);
    // The pitch still moves with the model's speed about its hover, and a large rotor's rush is low.
    const voice = rotorVoice(profile, profile.rotors[0], 1100, {hoverRpm: 1100});
    assert.ok(Math.abs(voice.blade_pass_hz - hover.blade_pass_hz * profile.note) < 1e-9 && voice.rush_hz < 1000, `${model.id} ${voice.rush_hz}`);
    // Onboard, the rotors are the airframe away, not at the microphone.
    const onboard = soundFrame({profile, model, site: SITE, view: 'fpv', memory: soundMemory(profile), seconds: 0, state: practiceState(model, 1100)});
    assert.ok(onboard.path.distance_m > 3 && onboard.path.gain * profile.loudness < .8, `${model.id} ${onboard.path.gain * profile.loudness}`);
  }
  // Five blades where the catalogue does not say, two on the many rotors of a multicopter.
  assert.deepEqual([acousticProfile(JOBY).blades, acousticProfile(VOLOCITY_BARE).blades], [5, 2]);
  assert.ok(acousticProfile(JOBY).rotors.every(rotor => rotor.blades === 5));
  // Without its record the VoloCity is close to what its record gives.
  const bare = acousticProfile(VOLOCITY_BARE);
  assert.ok(bare.hover.blade_pass_hz < 45 && bare.hover.diameter_m > 1.6 && bare.softness > .6, JSON.stringify(bare.hover));
});

// ---- Propellers, not engines (2026-12-16 user: KP-2A is right, it is only propellers; the VoloCity and the Joby
// sound too much like engines; make them like KP-2A). Under about fifty a second a blade passage is a beat.
test('every crewed aircraft is heard at a propeller note near that of KP-2A, and none at an engine beat', () => {
  const AIRTAXI = {id: 'projectairsim_airtaxi', aam_practice: true, mass_kg: 1600, span_m: 10.86, speed_mps: 5, propellers: ring(4)};
  const AMVLAB = {id: 'amvlab_evtol', aam_practice: true, mass_kg: 3200, span_m: 15.8, speed_mps: 5, propellers: ring(8)};
  const reference = 958.04 / 60 * 5;
  const heard = (model, family, rpm) => {
    const profile = acousticProfile(model, family);
    return {profile, hz: rotorVoice(profile, profile.rotors.at(-1), rpm, {hoverRpm: rpm, tiltDeg: 90}).blade_pass_hz};
  };
  // KP-2A itself is as it was: its own blade passage, once.
  for (const [model, family] of [[KP2A, 'vdt'], [KP2A_PRACTICE, 'multirotor']]) {
    const {profile, hz} = heard(model, family, 958.04);
    assert.equal(profile.note, 1);
    assert.ok(Math.abs(hz - reference) < 1e-9, String(hz));
  }
  // The others, with a rotor of their own or without, are within a tone and a half of it.
  for (const [model, rpm] of [[VOLOCITY, 871.8], [VOLOCITY_BARE, 1100], [JOBY, 1100], [AIRTAXI, 1100], [AMVLAB, 1100]]) {
    const {profile, hz} = heard(model, 'multirotor', rpm);
    assert.ok(Math.abs(hz / reference - 1) < .12, `${model.id}: ${hz} Hz beside ${reference}`);
    assert.ok(hz > 60, `${model.id}: no beat (${hz} Hz)`);
    assert.ok(Number.isInteger(profile.note) && profile.note >= 1 && profile.note <= 3, `${model.id}: ${profile.note}`);
  }
  // Without a rotor in the catalogue: propellers of the kind KP-2A has (a little over two metres, tips at 115 m/s).
  for (const model of [JOBY, AIRTAXI, AMVLAB]) {
    const {hover, note, blades} = acousticProfile(model);
    assert.deepEqual([note, blades], [1, 5], model.id);
    assert.ok(hover.diameter_m > 1.9 && hover.diameter_m < 2.5 && Math.abs(hover.tip_speed_mps - 115) < 1e-9, `${model.id} ${JSON.stringify(hover)}`);
  }
  // The note still follows the rotor: half the speed, half the pitch.
  const volocity = acousticProfile(VOLOCITY);
  assert.ok(Math.abs(rotorVoice(volocity, volocity.rotors[0], 435.9).blade_pass_hz * 2 - rotorVoice(volocity, volocity.rotors[0], 871.8).blade_pass_hz) < 1e-9);
  // An estimate stays of that kind whatever the weight on each rotor makes of it: two rotors under 1,600 kg would
  // pass their blades 61 times a second and six under 1,260 kg 119 times; they are heard at 70 and at 100.
  const estimate = (mass, rotors) => (p => rotorVoice(p, p.rotors[0], 1000, {hoverRpm: 1000}).blade_pass_hz)(acousticProfile(
    {id: 'concept', mass_kg: mass, span_m: 11, rotor_blades: 5, propellers: ring(rotors)}));
  assert.ok(Math.abs(estimate(1600, 2) - 70) < 1e-9 && Math.abs(estimate(1260, 6) - 100) < 1e-9, `${estimate(1600, 2)} ${estimate(1260, 6)}`);
  assert.ok(estimate(2550, 6) > 80 && estimate(2550, 6) < 90, String(estimate(2550, 6)));
  // Small aircraft are heard at their own blade passage, and a light one is sized as it was.
  for (const model of [MODELS.compact, MODELS.camera, MODELS.hex_pro, MODELS.kp2_mini]) assert.equal(acousticProfile(model).note, 1, model.id);
  assert.equal(acousticProfile(KP2C, 'vdt').note, 1);
  const camera = Math.sqrt(9.80665 / 4 / (.095 * 1.225 * (4 * 9.80665 / 4 / (Math.PI * 65)) ** 2)) * 2;
  assert.ok(Math.abs(hoverRotor(1, 4).blade_pass_hz - camera) < 1e-9);
  assert.ok(Math.abs(hoverRotor(300, 4, 5).tip_speed_mps - 125.63) < .01, 'under the weight of a cabin the trend line stands');
});
