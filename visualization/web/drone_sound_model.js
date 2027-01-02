import {ChaseOrbit} from './drone_view_angle.js';
import {DAYLIGHT, precipitationMix, vertiportShare} from './ambience_mix.js';

// What a drone at the field sounds like, as numbers: which tones each rotor makes and how loud,
// how the air between the aircraft and the listener changes them, and what else is heard there.
// Pure functions of the flight state the page already shows; the Web Audio graph that plays them
// is drone_sound_engine.js. Presentation only: nothing here touches the flight.
//
// The pitch of a rotor is its blade-passing frequency (revolutions per second times blades). The
// flight model's rotor speeds are sized for its own thrust arithmetic and run slower than a real
// rotor of the same aircraft, so the pitch at hover comes from the aircraft instead (its weight
// shared over its lifting rotors, a disc loading typical of the class, a thrust coefficient), and
// the model's speed moves the pitch about that point in proportion.

//
// An aircraft flown in the VDT room reports the speed its rotors really turn at, so its pitch is that
// speed. It is also a thousand times the weight of the drones this was first written for, and three
// things follow that the drones never needed (2026-11-30 user request: the fixed-wing, multirotor and
// tilting sounds and the joins between them were not natural). What is played is bounded: heard from
// its own chase camera a two-tonne aircraft is played about as loud as a large drone from the drone's,
// as a microphone set for it would have it, and never thirty decibels into the limiter. A rotor of two
// metres makes a rush of air far lower than a hand-sized propeller's. And every term is a smooth
// function of rotor speed, tilt and airspeed: nothing switches when the flight regime's name changes.
//
// The crewed aircraft of the drone field's practice list are heard by the same rules (2026-12-16 user request: the
// VoloCity was sharp and far too loud). Until then they went through the small-drone arithmetic below, which at
// 900 kg gives a 37 cm rotor passing its blades 950 times a second and a level thirty decibels into the limiter.
// A rotor of a metre or more is now heard as one whoever flies it, an aircraft whose catalogue gives its rotor
// (its diameter and hover speed: the VDT room's aircraft, and the VoloCity on its own plant) is heard at the speed it
// reports, and eighteen lightly loaded rotors hum where four heavily loaded ones throb.
//
// Of those aircraft KP-2A was heard as right, as propellers and nothing else, and the VoloCity and the Joby as
// engines (2026-12-16 user request, the same evening: make them like KP-2A). The difference is the rate of the
// blade passage. KP-2A's blades pass eighty times a second, which is a propeller's note. The VoloCity's pass 29
// times and the Joby's were put at 60: under about fifty a second a passage is no note but a beat, and a beat with
// overtones is what an engine is heard by. So a crewed aircraft without a rotor of its own in the catalogue is given
// one of KP-2A's kind, and a rotor whose blades pass slowly is heard at the whole multiple of its passage that lies
// nearest KP-2A's.

export const SPEED_OF_SOUND_MPS = 343;
const AIR_DENSITY = 1.225;
const GRAVITY = 9.80665;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
// 0 below 0, 1 above 1, and no corner at either end.
const ease = value => { const x = clamp(value, 0, 1); return x * x * (3 - 2 * x); };
const finite = Number.isFinite;
const rad = Math.PI / 180;

// The flight model's rotor speed at hover, per airframe (measured 2026-11-21 by flying each in
// the model). A flight corrects it from what it sees (HoverEstimate); this is where it starts.
export const MODEL_HOVER_RPM = Object.freeze({compact: 4090, camera: 2439, utility: 1051, hex_pro: 1859, vtol_pusher: 2434, kp2_mini: 1746,
  // The air taxis whose rotors are sized from their weight (measured 2026-12-30 on the same libraries the operations map flies).
  projectairsim_airtaxi: 1265, joby_s4: 1138, amvlab_evtol: 1055});
// Blades per rotor where it is not two.
const BLADES = Object.freeze({kp2_mini: 5});
// A crewed aircraft whose catalogue does not say: most have five (the Library's stage takes the same); the
// many small rotors of a multicopter have two.
const LARGE_BLADES = 5;
// A forward propeller on a multirotor airframe (the pusher) turns faster than the model has it.
const THRUST_RPM_SCALE = 1.9;
const THRUST_REFERENCE_RPM = Object.freeze({multirotor: 3200, conventional: 6500});
// Outrunner motors of this size have about seven pole pairs; the whine is the electrical frequency.
const POLE_PAIRS = 7;
// A direct-drive motor turning a rotor of a metre or more has many more.
const LARGE_POLE_PAIRS = 20;
const LARGE_ROTOR_M = 1;
// Small drones carry more on each square metre of disc the bigger they are, and then it levels off: a crewed
// electric aircraft has a few hundred newtons on each square metre, not the thousands that line reaches at a tonne.
const HEAVY_DISC_LOADING = 450;
// An aircraft that spreads its weight over more rotors than this is a multicopter: its discs carry less still,
// and their blades are two. The record of the aircraft says so where there is one; this is for where there is not.
const MANY_ROTORS = 8, MANY_ROTOR_DISC_LOADING = 180;
// A crewed aircraft on a few propellers whose catalogue gives none is given propellers of KP-2A's kind, the one
// such aircraft whose rotor is known: each square metre of its discs carries nearly as much (KP-2A 1,308 N/m2 on
// four; these share their weight over as many or more), and the tips of its blades move as fast (KP-2A 115 m/s).
// Five blades of such a propeller pass 86 times a second where KP-2A's pass 80.
const CREWED_DISC_LOADING = 1100, CREWED_TIP_SPEED_MPS = 115;
// The blade passage of KP-2A at the hover, which is heard as a propeller's note. A large rotor whose blades pass much
// slower (the VoloCity's two, 29 times a second) is heard at the whole multiple of its passage nearest this.
const PROPELLER_NOTE_HZ = 80;
// How far from that note an estimated rotor may be heard: seventy to a hundred times a second.
const NOTE_BAND = Object.freeze([.875, 1.25]);
// Blades loaded this lightly or less have a soft tone: the VoloCity's eighteen discs carry 118 N/m2 where KP-2A's
// four carry 1,300. The upper harmonics of the blade passage fall away faster the less each blade lifts.
const SOFT_DISC_LOADING = 400, SOFT_DISC_RANGE = 300;
// Above this an aircraft has no hobby speed controllers to sing as they arm.
const ARMING_TONES_KG = 25;
// A cabin is entered above this weight: its own pilot's view is heard through the cabin wall.
const CREWED_KG = 600;
// Nacelles driven at about this rate are working at their usual pace (KP-2A 8 deg/s, KP-2C 12).
const TILT_PACE_DPS = 10;
// The level a 1 kg quad at hover has one metre away is the unit every level here is in.
const REFERENCE_DISTANCE_M = 1;
const NEAR_DISTANCE_M = .8;

export const SOUND_DEFAULTS = Object.freeze({enabled: true, master: .8, aircraft: 1, ambient: .7});

// Rotor diameter and speed at hover from the aircraft itself. Disc loading rises gently with size
// (about 61 N/m2 for a 250 g aircraft, 65 for 1 kg, 105 for 9 kg); thrust = CT rho n^2 D^4 with
// CT about 0.095 for a two-bladed small propeller and more for more blades. Past about 80 kg the loading stays
// where crewed electric aircraft have it, so a two-tonne aircraft without a rotor of its own in the catalogue still
// gets one of three metres turning a thousand times a minute, not a hand-sized one at the speed of sound.
export function hoverRotor(massKg, liftRotors, blades = 2) {
  const thrust = Math.max(.05, massKg) * GRAVITY / Math.max(1, liftRotors);
  // An aircraft that carries people: its propellers are KP-2A's kind, or the lightly loaded discs of a multicopter,
  // and either way their tips move at the speed such rotors are built for, not the speed a small propeller's
  // thrust coefficient would give.
  const crewed = massKg >= CREWED_KG, many = liftRotors > MANY_ROTORS;
  const loading = crewed && !many ? CREWED_DISC_LOADING : Math.min(60 + 5 * massKg, many ? MANY_ROTOR_DISC_LOADING : HEAVY_DISC_LOADING);
  const diameter = Math.sqrt(4 * thrust / (Math.PI * loading));
  const coefficient = .095 * Math.pow(blades / 2, .7);
  const revs = crewed ? CREWED_TIP_SPEED_MPS / (Math.PI * diameter) : Math.sqrt(thrust / (coefficient * AIR_DENSITY * diameter ** 4));
  return {diameter_m: diameter, revs_per_s: revs, blade_pass_hz: revs * blades, tip_speed_mps: Math.PI * diameter * revs};
}

// What is fixed about an airframe's sound. `family` is 'multirotor' (takes off vertically; this
// includes the lift-and-pusher and tilt-rotor aircraft) or 'conventional' (flown from the runway).
export function acousticProfile(model, family = 'multirotor') {
  const givenBlades = model.rotor_blades ?? BLADES[model.id] ?? null;
  let blades = givenBlades ?? 2;
  // The practice aircraft name their nacelles in the rig they are drawn with, as the operations map does.
  const rig = model.tilt ? null : model.aam_rotors?.tilt?.nodes;
  const tilting = new Set(model.tilt?.nodes ?? (rig ?? []).map(node => node?.name ?? node));
  // An aircraft whose catalogue gives its rotor reports the speed that rotor really turns at: every aircraft of the
  // VDT room, and a practice aircraft flown on a plant of its own (the VoloCity). The others' speeds are the flight
  // model's own arithmetic, and their pitch comes from their weight.
  const measured = family !== 'conventional' && model.hover_rpm > 0 && model.rotor_diameter_m > 0;
  // The VDT aircraft report their tilting pair first, and their pictures name the nacelle that tilts,
  // not the propeller on it: the first rotors, as many as there are nacelles, are the ones that tilt.
  // A rig that names a propeller among its tilting parts has said which ones; one that names hinges is read the same way.
  const front = (measured && family === 'vdt') || (rig && !(model.propellers ?? []).some(propeller => tilting.has(propeller.node))) ? tilting.size : 0;
  const rotors = (model.propellers ?? []).map((propeller, index) => {
    const upright = Math.abs(propeller.axis?.[1] ?? 0) > .5;
    const role = family === 'conventional' ? 'thrust' : index < front || tilting.has(propeller.node) ? 'tilt' : upright || measured ? 'lift' : 'thrust';
    return {index, role, blades};
  });
  const lifting = rotors.filter(rotor => rotor.role !== 'thrust').length;
  const mass = finite(model.mass_kg) ? model.mass_kg : 1;
  const span = finite(model.span_m) ? model.span_m : .6;
  let hover = measured ? {diameter_m: model.rotor_diameter_m, revs_per_s: model.hover_rpm / 60}
    : family === 'multirotor' && lifting ? hoverRotor(mass, lifting, blades) : null;
  // A rotor of a metre or more, whether the catalogue gave it or the aircraft's weight did.
  const large = (hover?.diameter_m ?? 0) >= LARGE_ROTOR_M;
  if (large && !measured && givenBlades === null && lifting <= MANY_ROTORS) {
    blades = LARGE_BLADES;
    hover = hoverRotor(mass, lifting, blades);
    for (const rotor of rotors) rotor.blades = blades;
  }
  // An aircraft with a rotor of a real size: the VDT room's (large or not) and anything crewed.
  const sized = measured || large;
  // How many times its blade passage a large rotor is heard at: once where the passage is a propeller's note already
  // (KP-2A), and the whole multiple nearest that note where the blades pass slowly (three for the VoloCity).
  const passage = large ? hover.revs_per_s * blades : 0;
  const note = passage > 0 ? Math.max(1, Math.round(PROPELLER_NOTE_HZ / passage)) : 1;
  // A rotor that is only an estimate is KP-2A's kind in its note as well: heard within an eighth under and a quarter
  // over it, whatever the weight on each rotor made of the estimate (the Library's stage sizes a model by its length).
  if (large && !measured && mass >= CREWED_KG) {
    const kept = clamp(passage * note, NOTE_BAND[0] * PROPELLER_NOTE_HZ, NOTE_BAND[1] * PROPELLER_NOTE_HZ), revs = kept / (blades * note);
    hover = {...hover, revs_per_s: revs, blade_pass_hz: revs * blades, tip_speed_mps: Math.PI * hover.diameter_m * revs};
  }
  // Bigger aircraft are louder: about 13 dB for ten times the mass. What is played of a sized aircraft
  // stops short of that: from its own chase camera it is at most this loud.
  const played = sized ? new ChaseOrbit(model).range * (.19 + .009 * Math.log2(Math.max(1, mass))) : Infinity;
  // What each square metre of its discs carries at the hover, and how soft that makes a large rotor's tone.
  const loading = large && lifting ? mass * GRAVITY / (lifting * Math.PI * hover.diameter_m ** 2 / 4) : null;
  // 0 for blades that work hard, 1 for the lightly loaded discs of a many-rotor aircraft.
  const softness = loading === null ? 0 : clamp((SOFT_DISC_LOADING - loading) / SOFT_DISC_RANGE, 0, 1);
  // A wing to fly on (the nacelles that tilt, or a cruise the catalogue offers): its airframe is heard at speed.
  const winged = tilting.size > 0 || model.cruise_supported === true;
  return {
    id: model.id, family, mass_kg: mass, span_m: span, blades, rotors, lifting,
    drives: rotors.filter(rotor => rotor.role === 'tilt').length,
    hover, measured, model_hover_rpm: measured ? model.hover_rpm : MODEL_HOVER_RPM[model.id] ?? null,
    // Lightly loaded blades are also the quieter ones: about 2.5 dB at the VoloCity's loading.
    loudness: Math.min(Math.pow(mass, .65), played) * (family === 'conventional' ? 1.25 : 1) * (1 - .25 * softness),
    // Larger, slower rotors have a duller tone; a propeller in front of a fuselage a harsher one.
    brightness: family === 'conventional' ? 1.25 : large ? .9 : clamp(1.15 - .12 * Math.log2(Math.max(.25, mass)), .7, 1.3),
    large, pole_pairs: large ? LARGE_POLE_PAIRS : POLE_PAIRS,
    // The multiple of its blade passage a rotor is heard at (rotorVoice, and the wave drone_sound_engine.js gives it).
    note,
    // How soft the tone of its large rotors is (drone_sound_engine.js rotorWave shapes the blade passage by it).
    softness,
    // How much of the blade passage is left in the rush of the blades: all of it up to eight rotors, less beyond.
    beat: Math.min(1, MANY_ROTORS / Math.max(1, rotors.length)),
    // How quickly the heard rotor follows the reported one: a rotor of two metres does not change its
    // speed in a tenth of a second, whatever the flight model's drive allows.
    response_s: sized ? clamp(.04 + .11 * hover.diameter_m, .06, .3) : .06,
    // And from rest to its hover speed it takes about this long to be heard (the model's drive has a
    // two-metre rotor at speed in a quarter of a second; heard like that it is a switch, not a rotor).
    spool_s: measured ? clamp(.5 * model.rotor_diameter_m, .15, 1.5) : 0,
    // The speed its airframe noise is sized for, where the aircraft has a wing and a cruise of its own. A
    // multicopter at its ninety kilometres an hour is still heard by its rotors.
    // (`speed_mps` of a practice aircraft is what its stick asks for on the rotors, not its cruise.)
    cruise_mps: measured && winged && model.speed_mps > 0 ? model.cruise_speed_mps ?? model.speed_mps : null,
    // Where the onboard microphone is from the rotors, and whether the pilot sits inside.
    near_m: sized ? Math.max(NEAR_DISTANCE_M, .3 * span) : NEAR_DISTANCE_M, crewed: mass >= CREWED_KG,
    // An aircraft whose onboard camera is the pilot's own eye is heard from inside in that view too.
    cabin_camera: model.onboard_view === 'cabin',
    arming_tones: mass <= ARMING_TONES_KG,
    // The pitch of the gear that drives the nacelles: a servo's whine on a small aircraft, lower on a
    // large one (as an airliner's flap drive is), and above where the rotors' own overtones are.
    actuator_hz: clamp(2600 / Math.pow(Math.max(1, mass), .18), 500, 1800),
  };
}

// The model's hover rotor speed for this flight: the table's figure, corrected whenever the
// aircraft is seen holding still in the air. Kept within sensible bounds of where it started.
export class HoverEstimate {
  constructor(prior) {
    this.prior = finite(prior) && prior > 0 ? prior : null;
    this.value = this.prior;
  }

  observe(state, seconds) {
    const rotors = (state.rotors_rpm ?? []).filter(rpm => rpm > 50);
    if (state.grounded || !rotors.length || !(seconds > 0)) return this.value;
    const still = Math.hypot(state.north_mps ?? 0, state.east_mps ?? 0) < 1.5 && Math.abs(state.climb_mps ?? 0) < .25 &&
      Math.abs(state.pitch_deg ?? 0) < 5 && Math.abs(state.roll_deg ?? 0) < 5 && (state.flight_regime ?? 'hover') === 'hover';
    if (!still) return this.value;
    const mean = rotors.reduce((sum, rpm) => sum + rpm, 0) / rotors.length;
    const seen = this.prior ? clamp(mean, this.prior * .7, this.prior * 1.4) : mean;
    this.value = this.value === null ? seen : this.value + (seen - this.value) * (1 - Math.exp(-seconds / 2));
    return this.value;
  }
}

// One rotor's sound for the speed the model reports: its blade-passing frequency, the level of
// its tones, its motor's whine and the broadband rush of its blades. Zero speed is silence.
export function rotorVoice(profile, rotor, rpm, {hoverRpm = profile.model_hover_rpm, tiltDeg = null, airspeedMps = 0} = {}) {
  const speed = finite(rpm) ? Math.max(0, rpm) : 0;
  if (speed < 1) return {blade_pass_hz: 0, level: 0, motor_hz: 0, motor_level: 0, rush_hz: 0, rush_level: 0, ratio: 0, harsh: 0};
  let revs, ratio;
  if (profile.measured) {
    revs = speed / 60;
    ratio = speed / profile.model_hover_rpm;
  } else if (rotor.role === 'thrust') {
    const scale = profile.family === 'conventional' ? 1 : THRUST_RPM_SCALE;
    revs = speed * scale / 60;
    ratio = speed / THRUST_REFERENCE_RPM[profile.family];
  } else {
    ratio = hoverRpm > 0 ? speed / hoverRpm : 1;
    revs = (profile.hover?.revs_per_s ?? speed / 60) * ratio;
  }
  ratio = clamp(ratio, 0, 2.2);
  const share = profile.loudness / Math.sqrt(Math.max(1, profile.rotors.length));
  // A rotor far below its working speed makes no tone: one stopped for the cruise and turned over by
  // the stream, or one running down on the ground. It fades out as it slows; it does not tick.
  const turning = profile.measured ? ease((ratio - .1) / .25) : 1;
  // Rotor noise power goes with about the fifth to sixth power of tip speed.
  const level = share * Math.pow(ratio, 2.6) * turning;
  const diameter = profile.hover?.diameter_m ?? clamp(.18 * Math.sqrt(profile.mass_kg) + .12, .15, .45);
  const tip = Math.PI * diameter * revs;
  const tilted = finite(tiltDeg) && rotor.role === 'tilt';
  // A rotor tilted forward into the stream (tilt 0) loses the loading noise of hover.
  const edgewise = tilted ? .65 + .35 * clamp(tiltDeg / 90, 0, 1) : 1;
  // Air crossing the disc edge-on loads each blade unevenly once a turn, and the tone grows harsh:
  // a lifting rotor in forward flight, a nacelle part-way over. In the hover and with the nacelle
  // flat in the stream the flow is along the shaft and the tone is clean.
  const across = (!profile.measured && !profile.large) || rotor.role === 'thrust' || tip < 1 ? 0 :
    Math.max(0, finite(airspeedMps) ? airspeedMps : 0) * (tilted ? Math.sin(clamp(tiltDeg, 0, 90) * rad) : 1) / tip;
  // The rush of the blades is turbulence shed at a scale that goes with the blade: a rotor of two
  // metres rushes near 600 Hz where a hand-sized propeller hisses near 4 kHz.
  const rushHz = profile.measured || profile.large ? clamp(12.3 * tip / diameter, 350, 6500) : clamp(1700 + 28 * tip, 1500, 6500);
  return {
    // The passage that is heard: the blades' own, or for a slow large rotor the multiple of it its profile names.
    blade_pass_hz: revs * rotor.blades * (profile.note ?? 1), level: level * edgewise, ratio, harsh: clamp(across / .2, 0, 1),
    motor_hz: revs * (profile.pole_pairs ?? POLE_PAIRS), motor_level: share * (profile.large ? .07 : .16) * Math.pow(ratio, 1.6) * turning,
    // Large rotors turning slowly are heard more as moving air than as a note.
    // Lightly loaded blades hiss less as well.
    rush_hz: rushHz, rush_level: share * (profile.large ? .8 * (1 - .3 * (profile.softness ?? 0)) : .34) * Math.pow(ratio, 3.1) * turning,
  };
}

// The gear that drives the nacelles over: heard while the tilt angle is moving, at a pitch that
// follows how fast it is driven. A held angle is silent, and so is one that only arrives rounded.
export function tiltActuator(profile, rateDegS) {
  const rate = finite(rateDegS) ? Math.abs(rateDegS) : 0;
  const pace = clamp(rate / TILT_PACE_DPS, 0, 1.5);
  // Even a scheduled, minutes-long transition is audible. With several drives
  // working together the gear mesh is less distinct under the bearings.
  const moving = rate <= .3 ? 0 : .32 * ease((rate - .3) / .35) + .68 * ease((rate - .3) / 2);
  const bank = clamp(((profile.drives ?? 2) - 2) / 6, 0, 1);
  const returning = rateDegS < 0;
  const hz = (profile.actuator_hz ?? 600) * (.85 + .3 * pace) * (1 + .17 * bank) * (returning ? .93 : 1);
  return {level: profile.loudness * .36 * moving * (.6 + .4 * Math.min(1, pace)), hz,
    texture: .35 + .65 * bank + (returning ? .14 : 0), pace};
}

// The listener: where the ears are for each view and which way they face. The pilot's own view
// and the overhead picture are heard from the pilot's place; the chase camera carries its own
// microphone; the onboard view is the aircraft's.
export function listenerPlace(view, site, state, model, chaseEye) {
  const pilot = site?.pilot ?? {north_m: 0, east_m: 0, height_m: 1.6};
  if (view === 'fpv' || view === 'pilot' || view === 'cabin') return {north_m: state.north_m, east_m: state.east_m, up_m: state.altitude_m + .1, facing_deg: state.heading_deg ?? 0, onboard: true};
  if (view === 'chase') return chaseEye ?? new ChaseOrbit(model).eye(state);
  const facing = Math.atan2(state.east_m - pilot.east_m, state.north_m - pilot.north_m) / rad;
  return {north_m: pilot.north_m, east_m: pilot.east_m, up_m: pilot.height_m ?? 1.6, facing_deg: (facing + 360) % 360, onboard: false};
}

// How the air between the aircraft and the listener changes the sound: spreading (half the
// pressure for twice the distance), the air's absorption of the high frequencies, the time the
// sound takes to arrive (which is also the Doppler shift, as that time changes), and the side it
// comes from.
export function propagation(state, listener) {
  const north = state.north_m - listener.north_m, east = state.east_m - listener.east_m, up = (state.altitude_m ?? 0) - listener.up_m;
  const flat = Math.hypot(north, east), distance = Math.hypot(flat, up);
  if (listener.onboard) {
    // On the airframe the rotors are as far off as the airframe is big; in the cabin there is a wall between.
    const near = Math.max(NEAR_DISTANCE_M, listener.near_m ?? NEAR_DISTANCE_M);
    // A passenger sits further from the rotors than the pilot, behind more of the cabin.
    const seat = listener.cabin ? (listener.rear ? .36 : .5) : 1;
    return {distance_m: near, gain: REFERENCE_DISTANCE_M / near * .28 * seat, lowpass_hz: listener.cabin ? (listener.rear ? 1050 : 1400) : 5200,
      delay_s: 0, pan: 0, radial_mps: 0, onboard: true};
  }
  const range = Math.max(NEAR_DISTANCE_M, distance);
  const bearing = Math.atan2(east, north) / rad - listener.facing_deg;
  const radial = distance > .01 ? ((state.north_mps ?? 0) * north + (state.east_mps ?? 0) * east + (state.climb_mps ?? 0) * up) / distance : 0;
  return {
    distance_m: distance, gain: REFERENCE_DISTANCE_M / range,
    // About 11 kHz at 45 m, 5 kHz at 150 m and 2 kHz at 400 m: what humid summer air leaves.
    lowpass_hz: clamp(22000 / (1 + range / 45), 900, 20000),
    delay_s: range / SPEED_OF_SOUND_MPS,
    pan: clamp(Math.sin(bearing * rad) * Math.min(1, flat / 3), -1, 1),
    radial_mps: radial, onboard: false,
  };
}

// The pitch a listener hears relative to the pitch made, for a source closing at `radial` m/s
// (negative when approaching). The engine gets this for free from the changing delay.
export const dopplerRatio = radial => SPEED_OF_SOUND_MPS / (SPEED_OF_SOUND_MPS + clamp(radial, -120, 120));

// Wheels on the runway and the airframe moving through the air.
export function airframeNoise(profile, state) {
  const ground = finite(state.ground_speed_mps) ? state.ground_speed_mps : Math.hypot(state.north_mps ?? 0, state.east_mps ?? 0);
  if (state.grounded && ['taxi_out', 'taxi_in'].includes(state.ground_service?.stage)) {
    const pace = state.ground_service.carrier ? 0 : clamp((ground - .25) / 5.25, 0, 1);
    return {roll_level: profile.loudness * .9 * Math.pow(pace, .8), roll_hz: 90 + 160 * pace,
      whoosh_level: 0, whoosh_hz: 500};
  }
  const air = finite(state.airspeed_mps) && !state.grounded ? state.airspeed_mps : Math.hypot(ground, state.climb_mps ?? 0);
  if (profile.cruise_mps) {
    // An aircraft with a wing and a cruise of its own: the rush of its airframe goes with its airspeed
    // and nothing else, so it comes in through the transition and goes out through the return with no
    // step where the regime's name changes. Sized so that at the cruise it is heard as much as the propellers.
    const stream = finite(state.airspeed_mps) ? Math.max(0, state.airspeed_mps) : air;
    const pace = clamp(stream / profile.cruise_mps, 0, 1.4), size = clamp(Math.pow(4 / profile.span_m, .4), .6, 1.6);
    return {roll_level: 0, roll_hz: 90, whoosh_level: profile.loudness * 1.1 * pace * pace, whoosh_hz: (320 + 900 * pace) * size};
  }
  const rolling = state.grounded && profile.family === 'conventional' ? clamp(ground / 12, 0, 1) : 0;
  const wing = profile.family === 'conventional' || (state.flight_regime && state.flight_regime !== 'hover');
  return {
    roll_level: profile.loudness * .9 * Math.pow(rolling, .8), roll_hz: 90 + 160 * rolling,
    // The rush of a wing and fuselage: with the square of the speed, and only really heard close by.
    whoosh_level: wing && !state.grounded ? profile.loudness * .28 * Math.pow(clamp(air / 18, 0, 1.6), 2) : 0,
    whoosh_hz: 500 + 28 * clamp(air, 0, 40),
  };
}

// What changed between two states that makes a sound of its own.
// A flight model that reports each wheel on the ground (VehicleTwin: vdt.gear_wow) is heard wheel by wheel
// (2026-12-03 user request: the landing heard in more detail). The first wheel down after a time in the air is the
// touchdown, however gently it comes (a VDT landing at 0.3 m/s from 8 cm was below the guess above, and silent);
// each wheel after it knocks on its own strut, a wheel put down moving along the ground chirps, and the struts
// top out with a clunk as the last wheel leaves the ground at lift-off. `gear` is kept between moments.
const AIRBORNE_BEFORE_TOUCHDOWN_S = .5, GROUNDED_BEFORE_TOPOUT_S = 1, CHIRP_MPS = 1.2;
function wheelEvents(previous, state, gear, seconds) {
  const before = previous.vdt?.gear_wow, after = state.vdt?.gear_wow;
  if (!gear || !Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) return null;
  const events = [], wasOn = before.some(Boolean), isOn = after.some(Boolean);
  const touching = after.filter((on, index) => on && !before[index]).length;
  const sink = Math.max(0, -(previous.climb_mps ?? 0)), along = Math.hypot(state.north_mps ?? 0, state.east_mps ?? 0);
  if (!wasOn && isOn) {
    if (finite(gear.offAt) && seconds - gear.offAt >= AIRBORNE_BEFORE_TOUCHDOWN_S) {
      events.push({type: 'touchdown', strength: clamp(.2 + sink / 2.5 + along / 30, .2, 1.4), wheels: touching});
      if (along > CHIRP_MPS) events.push({type: 'chirp', strength: clamp(along / 8, .15, 1)});
    }
    gear.onAt = seconds;
  } else if (wasOn && touching) {
    events.push({type: 'wheel', strength: clamp(.15 + sink / 3, .1, .8), wheels: touching});
  }
  if (isOn && !finite(gear.onAt)) gear.onAt = seconds;
  if (wasOn && !isOn) {
    if (finite(gear.onAt) && seconds - gear.onAt >= GROUNDED_BEFORE_TOPOUT_S) events.push({type: 'topout', strength: .35});
    gear.offAt = seconds;
  }
  return events;
}

export function flightEvents(previous, state, {gear = null, seconds = 0} = {}) {
  if (!previous || !state) return [];
  const events = [];
  const turning = current => (current.rotors_rpm ?? []).some(rpm => rpm > 30) || (current.prop_rpm ?? 0) > 30;
  if (!turning(previous) && turning(state)) events.push({type: 'spool_up'});
  if (turning(previous) && !turning(state)) events.push({type: 'spool_down'});
  const wheels = wheelEvents(previous, state, gear, seconds);
  if (wheels) events.push(...wheels);
  // An aircraft light on its wheels leaves the ground for an instant many times a second;
  // a touchdown is coming down from somewhere, or coming down with some speed.
  const landed = !wheels && !previous.grounded && state.grounded && ((previous.altitude_m ?? 0) > .12 || (previous.climb_mps ?? 0) < -.35);
  if (landed) {
    const sink = Math.max(0, -(previous.climb_mps ?? 0));
    events.push({type: 'touchdown', strength: clamp(.25 + sink / 2.5 + Math.hypot(previous.north_mps ?? 0, previous.east_mps ?? 0) / 30, .2, 1.4)});
  }
  // The same clunk of the struts as it leaves the ground, for a flight that reports no wheel of its own.
  if (!wheels && gear) {
    if (state.grounded && !previous.grounded) gear.groundAt = seconds;
    if (state.grounded && !finite(gear.groundAt)) gear.groundAt = seconds;
    if (previous.grounded && !state.grounded && finite(gear.groundAt) && seconds - gear.groundAt >= GROUNDED_BEFORE_TOPOUT_S) events.push({type: 'topout', strength: .35});
  }
  if (previous.phase !== 'collision' && state.phase === 'collision') events.push({type: 'collision', strength: 1.3});
  return events;
}

// What is heard at the field besides the aircraft: wind in the ears, the city across the river,
// leaves, birds by day and insects by night. Onboard, the microphone moves through the air and
// hears mostly that.
// The air going past a listener who rides on the aircraft (2026-11-30 user request: the wind in the cruise, from
// the aircraft's views). It is not the wind of the field: it is there in still air and grows with the airspeed.
// A rolling rush with a little higher-frequency movement around the airframe. The cabin softens both the
// spectrum and the swells. Sized against how loud this aircraft's own rotors are heard
// on board, so that at KP-2A's 59 m/s it is the larger part of what is heard and at 22 m/s a layer under the
// propellers. `mask` is the share of the rotors' sound that the stream covers.
export const STREAM_REFERENCE_MPS = 45;
export function streamNoise(profile, state, listener) {
  const none = {level: 0, hz: 230, air_level: 0, air_hz: 820, buffet: 0, mask: 0};
  if (!listener?.onboard || !profile.measured || state.paused || state.grounded) return none;
  const speed = finite(state.airspeed_mps) ? Math.max(0, state.airspeed_mps) : 0;
  const pace = clamp(speed / STREAM_REFERENCE_MPS, 0, 1.6);
  if (pace <= 0) return none;
  const cabin = Boolean(listener.cabin), near = Math.max(NEAR_DISTANCE_M, listener.near_m ?? NEAR_DISTANCE_M);
  const heard = profile.loudness * REFERENCE_DISTANCE_M / near * .28, body = heard * .75 * Math.pow(pace, 1.7);
  return {
    level: body * (cabin ? .33 : 1), hz: cabin ? 140 + 95 * pace : 230 + 200 * pace,
    air_level: body * .15 * (cabin ? .14 : 1), air_hz: cabin ? 500 + 220 * pace : 820 + 440 * pace,
    buffet: cabin ? .12 : .25 + .16 * pace,
    mask: (cabin ? .6 : 1) * .32 * ease(pace / 1.3),
  };
}

// `place` is 'field' (the grass by the river the drones fly from), 'deck' (the vertiport a VDT
// aircraft flies from), or one of AI Labs' scenes: 'campus' (between the university's buildings)
// and 'street' (the drawn city block). The recorded layers of that place are named in `beds`, as shares of the level
// each file was made at (ambience_player.js plays them; 2026-12-09 sound plan: birds, insects and the
// city are recordings now, the wind stays drawn because it has to follow the wind). `deckDistanceM`: how far the listener is
// from the nearest vertiport, whose sound goes with the distance as on the map; unknown is on the deck.
export function ambience({windMps = 0, time = 'afternoon', weather = 'fair', onboard = false, cabin = false, airspeedMps = 0, place = 'field',
  deckDistanceM = 0, amount, station, precipitation, rear = false, cabinSpeedMps = airspeedMps} = {}) {
  const fall = precipitationMix({weather, amount, station, precipitation, windMps, inside: cabin ? (rear ? 'cabin' : 'cockpit') : null, airspeedMps: cabinSpeedMps});
  const wind = onboard ? Math.hypot(windMps, airspeedMps) : Math.max(0, windMps);
  const blow = clamp(wind / 9, 0, 2.2);
  const day = DAYLIGHT[time] ?? .6;
  const dusk = {sunset: .5, night: 1}[time] ?? 0;
  const still = (1 - clamp(windMps / 12, 0, .7)) * (fall?.life ?? 1);
  const city = (time === 'night' ? .55 / .8 : 1) * (weather === 'haze' ? 1.1 : 1);
  const beds = onboard ? (cabin ? {AMB_cabin: 1} : {})
    : place === 'deck' ? {AMB_vertiport: vertiportShare(deckDistanceM), AMB_city_far: .6 * city, AMB_night: dusk * still}
      : place === 'campus' ? {AMB_campus: 1, AMB_city_far: .4 * city, AMB_night: dusk * still}
        : place === 'street' ? {AMB_city_near: city, AMB_city_far: .5 * city}
          : {AMB_field: 1, AMB_city_far: .5 * city, AMB_night: dusk * still};
  // Fewer birds where there is less green: a street has a few.
  const green = {street: .4}[place] ?? 1;
  return {
    beds, fall,
    // Inside a cabin the stream is a low rumble on the skin, not wind in a microphone.
    wind_level: (cabin ? .22 : onboard ? .5 : 1) * (.05 + .95 * Math.pow(blow, 1.6)), wind_hz: (cabin ? .45 : 1) * (260 + 520 * clamp(blow, 0, 1.5)),
    gust_depth: clamp(.15 + .35 * blow, 0, .6),
    leaves_level: onboard ? 0 : .5 * Math.pow(clamp(blow, 0, 1.3), 2),
    city_level: (onboard ? .2 : 1) * (time === 'night' ? .55 : .8) * (weather === 'haze' ? 1.1 : 1),
    birds_per_minute: onboard ? 0 : 9 * day * still * green * (weather === 'cloudy' ? .7 : 1),
    insects_level: onboard || green < 1 ? 0 : .5 * dusk * still,
  };
}

// How far the nacelles are from flat in the stream (90 with the rotors upright). A practice aircraft reports each of its
// hinges, measured from upright.
export function nacelleAngle(state) {
  if (finite(state.front_tilt_deg)) return state.front_tilt_deg;
  const hinges = Object.values(state.actuator_observation?.tilts ?? {}).map(hinge => hinge?.actual_rad).filter(finite);
  return hinges.length ? 90 - hinges.reduce((sum, angle) => sum + Math.abs(angle), 0) / hinges.length / rad : null;
}

// The speed through the air of a flight that reports only its speed over the ground: that, less the wind it flies in.
export function airspeedOf(state, wind) {
  if (finite(state.airspeed_mps)) return state.airspeed_mps;
  const from = (wind?.from_deg ?? 0) * rad, blow = finite(wind?.speed_mps) ? wind.speed_mps : 0;
  return Math.hypot((state.north_mps ?? 0) + blow * Math.cos(from), (state.east_mps ?? 0) + blow * Math.sin(from), state.climb_mps ?? 0);
}

// Everything the engine needs for one moment. `memory` carries what must persist between moments
// (the hover estimate and the last state); make one per flight with soundMemory().
export const soundMemory = profile => ({hover: new HoverEstimate(profile.model_hover_rpm), previous: null, time: null, tilt: null, tiltRate: 0, heard: [],
  gear: {}});

export function soundFrame({profile, state, view = 'ground', site, model, chaseEye, wind = {speed_mps: 0}, look = {}, memory, seconds = 0, place = null, deckDistanceM}) {
  const elapsed = memory.time === null ? 0 : Math.max(0, seconds - memory.time);
  // An aircraft whose sound goes with its airspeed is given one where its flight reports none.
  if (profile.cruise_mps && !finite(state.airspeed_mps)) state = {...state, airspeed_mps: airspeedOf(state, wind)};
  const nacelles = nacelleAngle(state);
  const hoverRpm = memory.hover.observe(state, elapsed);
  const rpms = state.rotors_rpm ?? [];
  const rotors = profile.rotors.map(rotor => {
    // The runway aircraft report their one propeller's speed apart from the list.
    const reported = finite(rpms[rotor.index]) ? rpms[rotor.index] : (profile.rotors.length === 1 ? state.prop_rpm : 0);
    // The heard rotor moves toward the reported speed no faster than a rotor of its size runs up. After
    // a gap (a hidden page, the first moment) it is simply where the report says.
    const before = memory.heard[rotor.index], most = profile.spool_s > 0 && elapsed > 0 && elapsed < .5 && finite(before) && finite(reported) ?
      (profile.model_hover_rpm ?? reported) * elapsed / profile.spool_s : Infinity;
    const rpm = most < Infinity ? before + clamp(reported - before, -most, most) : reported;
    memory.heard[rotor.index] = rpm;
    return rotorVoice(profile, rotor, state.paused ? 0 : rpm, {hoverRpm, tiltDeg: nacelles, airspeedMps: state.airspeed_mps});
  });
  // How fast the nacelles are being driven, measured between moments. A long gap is not one movement.
  const tilt = finite(nacelles) && profile.rotors.some(rotor => rotor.role === 'tilt') ? nacelles : null;
  let lock = false;
  if (tilt === null || memory.tilt === null || elapsed >= .5 || state.paused || seconds < memory.time) {
    memory.tiltRate = 0;
    memory.tiltArmed = false;
  } else if (elapsed > 0) {
    const rate = (memory.tilt - tilt) / elapsed;
    memory.tiltRate += (rate - memory.tiltRate) * (1 - Math.exp(-elapsed / .15));
    if (tilt > 4 && tilt < 86) memory.tiltArmed = true;
    if (memory.tiltArmed && (tilt < .25 || tilt > 89.75)) {
      lock = Math.abs(rate) < 100;
      memory.tiltArmed = false;
    }
  }
  memory.tilt = tilt;
  const ears = listenerPlace(view, site, state, model, chaseEye);
  const listener = ears.onboard && (profile.measured || profile.large) ? {...ears, near_m: profile.near_m,
    cabin: profile.crewed && (view === 'pilot' || view === 'cabin' || (view === 'fpv' && profile.cabin_camera)), rear: view === 'cabin'} : ears;
  const stream = streamNoise(profile, state, listener);
  // The stream covers part of the rotors, as wind in a microphone does.
  const path = stream.mask ? (spread => ({...spread, gain: spread.gain * (1 - stream.mask)}))(propagation(state, listener)) : propagation(state, listener);
  const events = state.paused ? [] : flightEvents(memory.previous, state, {gear: memory.gear ??= {}, seconds})
    .filter(event => event.type !== 'spool_up' || profile.arming_tones !== false);
  if (lock) events.push({type: 'tilt_lock', reverse: tilt > 45});
  memory.previous = state;
  memory.time = seconds;
  const pose = state.ground_service?.carrier;
  let carrier;
  if (pose && !state.paused && pose.phase !== 'parked') {
    const source = propagation({north_m: state.north_m + pose.north_m, east_m: state.east_m + pose.east_m,
      altitude_m: .35}, {...listener, onboard: false});
    carrier = {id: pose.equipment, pose, time: state.time_s, level: 1, inside: !!listener.cabin,
      speed: Math.hypot(state.north_mps ?? 0, state.east_mps ?? 0), distance: source.distance_m, pan: source.pan};
  }
  return {
    connector: !state.paused && typeof state.ground_service?.plugged === 'boolean'
      ? {id: profile, plugged: state.ground_service.plugged, inside: listener.cabin, distance: path.distance_m, pan: path.pan} : null,
    carrier, rollingMps: state.grounded && !state.paused ? state.ground_speed_mps ?? Math.hypot(state.north_mps ?? 0, state.east_mps ?? 0) : 0,
    rotors, airframe: state.paused ? {roll_level: 0, roll_hz: 100, whoosh_level: 0, whoosh_hz: 600} : airframeNoise(profile, state),
    path, listener, events, brightness: profile.brightness, tilt: tiltActuator(profile, memory.tiltRate), stream,
    // A VDT aircraft has the stream of its own flight as a voice of its own; the field's wind is then only the wind.
    ambience: ambience({windMps: wind?.speed_mps ?? 0, time: look?.time, weather: look?.weather, onboard: listener.onboard, cabin: Boolean(listener.cabin),
      amount: look?.amount, station: look?.station, precipitation: look?.precipitation, rear: listener.rear, cabinSpeedMps: state.airspeed_mps,
      // The VDT room flies from the vertiport; everything else, measured or not, from the field.
      place: place ?? (profile.family === 'vdt' ? 'deck' : 'field'), deckDistanceM,
      airspeedMps: profile.measured ? 0 : finite(state.airspeed_mps) ? state.airspeed_mps : Math.hypot(state.north_mps ?? 0, state.east_mps ?? 0)}),
  };
}

// Settings a viewer may keep: each a number from 0 to 1, and whether sound is on at all.
export function soundSettings(saved) {
  const level = (value, fallback) => (finite(Number(value)) && value !== null && value !== '' ? clamp(Number(value), 0, 1) : fallback);
  const source = saved && typeof saved === 'object' ? saved : {};
  return {enabled: typeof source.enabled === 'boolean' ? source.enabled : SOUND_DEFAULTS.enabled,
    master: level(source.master, SOUND_DEFAULTS.master), aircraft: level(source.aircraft, SOUND_DEFAULTS.aircraft),
    ambient: level(source.ambient, SOUND_DEFAULTS.ambient)};
}
