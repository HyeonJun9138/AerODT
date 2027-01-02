// How an aircraft of the operations map is heard: by the sound model of the flight room (drone_sound_model.js), so that
// one type has one propeller note on both screens. The map knows an aircraft by its visual asset and one mean rotor
// speed; the facts its sound needs and the flight state that model reads are made here.
import {acousticProfile, airframeNoise, rotorVoice, soundFrame, soundMemory} from './drone_sound_model.js';

const finite = Number.isFinite;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const RPM = 30 / Math.PI;
// What the flight room's catalogue says of the types that fly in both (tests/web_live/test_aircraft_voice_facts.py
// holds the two together). `model_hover_rpm` is where the operations flight model hovers.
const PLANS = {
  kp2a: {mass_kg: 2192.76, span_m: 10, rotors: 4, tilting: 2, stopping: 2, rotor_blades: 5, rotor_diameter_m: 2.288, hover_rpm: 958.038,
    speed_mps: 5, cruise_speed_mps: 59},
  projectairsim_airtaxi: {mass_kg: 1600, span_m: 10.86064, rotors: 4, tilting: 4},
  joby_s4: {mass_kg: 2400, span_m: 13.9, rotors: 6, tilting: 6},
  amvlab_evtol: {mass_kg: 3200, span_m: 15.8, rotors: 8, tilting: 8},
  volocity: {mass_kg: 900, span_m: 10.9186, rotors: 18, tilting: 0, rotor_blades: 2, rotor_diameter_m: 2.3, hover_rpm: 872, speed_mps: 25},
};
PLANS.kp2a_skid = PLANS.kp2a;
export const AIRCRAFT_PLANS = Object.freeze(PLANS);
// Every type without a flight model of its own is flown on the AirTaxi's.
const SHARED_HOVER_RPM = 1265;
// A rotor stopped for the wing (`stop_at_tilt_deg` of its rig) slows over the eight degrees before that.
const STOP_TILT_DEG = 85, STOP_EASE_DEG = 8;
// A type the catalogue does not have is sized by its length, as the Library's stage does.
const byLength = extent => clamp(6 * extent ** 2.3, 600, 6000);

const voices = new Map();
// `rig` is the asset record's flight_visual, for a type the table does not have.
export function aircraftVoice(assetId, rig = null) {
  const id = String(assetId ?? '').toLowerCase(), known = PLANS[id], key = known ? id : id + (rig ? '+' : '');
  let voice = voices.get(key);
  if (voice) return voice;
  let plan = known, stops = null;
  if (!plan) {
    const nodes = rig?.rotors?.nodes ?? [], extent = rig?.display_extent_m ?? rig?.size_m, span = finite(extent) && extent > 3 ? extent : 11;
    const count = nodes.length || 4, hinges = rig?.rotors?.tilt?.nodes?.length ?? 0;
    plan = {mass_kg: byLength(span), span_m: span, rotors: count, tilting: rig ? Math.min(count, hinges) : count, rotor_blades: 5};
    stops = nodes.map(node => ({stop: node.stop_at_tilt_deg ?? Infinity, start: node.start_at_tilt_deg ?? -Infinity}));
  }
  stops = stops?.length ? stops : Array.from({length: plan.rotors}, (_, index) =>
    ({stop: index >= plan.rotors - (plan.stopping ?? 0) ? STOP_TILT_DEG : Infinity, start: -Infinity}));
  const model = {id: known ? id.replace('_skid', '') : id || 'uam', mass_kg: plan.mass_kg, span_m: plan.span_m, speed_mps: plan.speed_mps ?? 5,
    propellers: Array.from({length: plan.rotors}, (_, index) => ({node: 'rotor_' + index, axis: [0, 1, 0]})),
    aam_rotors: {tilt: {nodes: Array.from({length: plan.tilting}, (_, index) => 'hinge_' + index)}}, cruise_supported: id !== 'volocity'};
  for (const key of ['rotor_blades', 'rotor_diameter_m', 'hover_rpm', 'cruise_speed_mps']) if (plan[key]) model[key] = plan[key];
  const profile = acousticProfile(model, 'multirotor');
  voice = {model, profile, stops, own: Boolean(known), hoverRpm: profile.model_hover_rpm ?? SHARED_HOVER_RPM};
  profile.model_hover_rpm ??= SHARED_HOVER_RPM;
  voices.set(key, voice);
  return voice;
}

// The speed of each rotor behind the one mean of them all. A KP-2A rotor that stands still for the wing is in that mean
// too, so the ones that pull turn faster than it; a type flown on the AirTaxi's model has the speed of that aircraft's
// rotors, all of which turn. Tilt here is the map's: 0 lifting, 90 pulling.
export function rotorSpeeds(voice, meanRpm, tiltDeg = 0) {
  const tilt = finite(tiltDeg) ? tiltDeg : 0;
  const shares = voice.stops.map(({stop, start}) => {
    const x = clamp(Math.min(stop - tilt, tilt - start) / STOP_EASE_DEG, 0, 1);
    return x * x * (3 - 2 * x);
  });
  const sum = shares.reduce((total, share) => total + share, 0), scale = voice.own && sum > 0 ? shares.length / sum : 1;
  return shares.map(share => meanRpm * share * scale);
}

// The airframe's noise is made of pink noise, the blades' of white: this much of it is as loud.
const WHOOSH_SHARE = .5;
// What KP-2A at the hover is worth: the unit the map's levels are in.
export const HOVER_LOUDNESS = aircraftVoice('kp2a').profile.loudness;

// One rotor stands for all of them in the cheap voice of an aircraft that is not the one listened to.
export function heardRotor(voice, rotorRadps, tiltDeg, airspeedMps = 0) {
  const speeds = rotorSpeeds(voice, rotorRadps * RPM, tiltDeg), {profile} = voice;
  let index = 0;
  for (let i = 1; i < speeds.length; i++) if (speeds[i] > speeds[index]) index = i;
  const turning = speeds.filter(rpm => rpm > speeds[index] * .5).length || 1;
  const heard = rotorVoice(profile, profile.rotors[index], speeds[index],
    {hoverRpm: voice.hoverRpm, tiltDeg: 90 - (finite(tiltDeg) ? tiltDeg : 0), airspeedMps});
  // So many rotors a little out of step add as noise does; the air over the airframe joins the rush of the blades.
  const together = Math.sqrt(turning), rush = heard.rush_level * together, speed = finite(airspeedMps) ? airspeedMps : 0;
  const airframe = airframeNoise(profile, {airspeed_mps: speed, north_mps: speed, flight_regime: tiltDeg > 1 ? 'transition' : 'hover'});
  const whoosh = airframe.whoosh_level * WHOOSH_SHARE, air = Math.hypot(rush, whoosh);
  return {frequency: heard.blade_pass_hz, level: heard.level * together, motor: heard.motor_level * together, motor_hz: heard.motor_hz, air,
    air_hz: air > 0 ? (rush * rush * heard.rush_hz + whoosh * whoosh * airframe.whoosh_hz) / (air * air) : 600,
    // The filter that opens as the rotors work harder (drone_sound_engine.js update).
    tone_hz: clamp(heard.blade_pass_hz * (4 + 5 * heard.ratio + 8 * heard.harsh) * profile.brightness, 400, 9000)};
}

// The listened-to aircraft as the flight room's engine takes it. `memory` is soundMemory(voice.profile), one per aircraft;
// `shift` is the pitch it is heard at as it closes, `share` what is left of it at the edge of what the map lets be heard.
export function aircraftFrame(voice, entity, {inside = null, distance = 0, pan = 0, shift = 1, share = 1, seconds = 0, rotorRadps = 0, grounded = false, events = true, precipitation}, memory) {
  const speed = finite(entity.speed_mps) ? Math.max(0, entity.speed_mps)
    : Array.isArray(entity.velocity_ecef_mps) && entity.velocity_ecef_mps.every(finite) ? Math.hypot(...entity.velocity_ecef_mps) : 0;
  const tilt = finite(entity.tilt_deg) ? clamp(entity.tilt_deg, 0, 90) : 0;
  const shafts = entity.rotors_rpm;
  const measured = rotorRadps > 0 && Array.isArray(shafts) && shafts.length === voice.profile.rotors.length && shafts.every(n => finite(n) && n >= 0);
  const state = {rotors_rpm: measured ? shafts : rotorSpeeds(voice, rotorRadps * RPM, tilt), front_tilt_deg: 90 - tilt, north_m: 0, east_m: 0, altitude_m: grounded ? 0 : 1,
    north_mps: speed, east_mps: 0, climb_mps: 0, ground_speed_mps: grounded && entity.skid_carrier ? 0 : speed, airspeed_mps: speed,
    grounded, flight_regime: tilt > 1 || speed > 12 ? 'transition' : 'hover', time_s: seconds,
    ...(grounded ? {ground_service: {stage: 'taxi_out'}} : {})};
  const side = clamp(finite(pan) ? pan : 0, -1, 1), ahead = Math.sqrt(1 - side * side);
  const frame = soundFrame({profile: voice.profile, model: voice.model, state, view: inside === 'cabin' ? 'cabin' : inside ? 'pilot' : 'chase',
    site: null, chaseEye: {north_m: -ahead * distance, east_m: -side * distance, up_m: state.altitude_m, facing_deg: 0, onboard: false},
    look: {precipitation}, memory, seconds});
  // The map's camera leaps and its day runs fast: no line of travelling sound, the pitch of the closing instead.
  frame.path = {...frame.path, delay_s: 0, gain: frame.path.gain * (inside ? 1 : share)};
  if (shift !== 1) {
    for (const rotor of frame.rotors) {
      rotor.blade_pass_hz *= shift;
      rotor.motor_hz *= shift;
      rotor.rush_hz *= shift;
    }
    frame.tilt.hz *= shift;
  }
  if (!events) frame.events = [];
  return frame;
}
export {soundMemory};
