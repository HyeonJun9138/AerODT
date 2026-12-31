import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {routeGuidance} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_route.js';
import {EmbeddedCockpit, seatState} from '../../../solutions/aam/integrated_operations/ui/cockpit/embedded_cockpit.js';

test('the flight room state reaches the cockpit displays as measured, and what is missing stays missing', () => {
  const shown = seatState({time_s: 12, heading_deg: 286, pitch_deg: 2, roll_deg: -1, altitude_m: 40,
    north_mps: 3, east_mps: 4, climb_mps: 1.5, airspeed_mps: 6, grounded: false, battery_pct: 71,
    rotors_rpm: [800, 820, null, 810], nacelles: {tilt_from_vertical_deg: [10, 12]}, flight_regime: 'hover'});
  const e = shown.entity, t = shown.telemetry;
  assert.equal(e.orientation_source, 'attitude');
  assert.deepEqual([e.heading_deg, e.pitch_deg, e.roll_deg, e.altitude_m], [286, 2, -1, 40]);
  assert.equal(e.ground_speed_mps, 5);
  assert.equal(e.recorded_speed_mps, 6, 'airspeed when it was measured');
  assert.deepEqual(e.velocity_ned_mps, [3, 4, -1.5]);
  assert.equal(e.vertical_speed_mps, 1.5);
  assert.ok(Math.abs(e.track_deg - 53.13) < .01);
  assert.equal(e.airborne, true);
  assert.deepEqual([t.battery_soc_pct, t.rotor_rpm, t.tilt_deg, t.flight_phase], [71, 810, 11, 'hover']);
  assert.deepEqual(shown.mission.route_points, []);
  const empty = seatState({});
  for (const key of ['ground_speed_mps', 'recorded_speed_mps', 'velocity_ned_mps', 'vertical_speed_mps', 'track_deg', 'airborne'])
    assert.equal(empty.entity[key], undefined, key);
  assert.equal(empty.telemetry.battery_soc_pct, undefined);
  assert.equal(seatState({vdt: {battery: {soc_pct: 55}}, battery_pct: 99}).telemetry.battery_soc_pct, 55);
});

test('an air taxi flown by hand shows its seat the tilt it reports, and in the hover the one its rotors were measured at', () => {
  const hinge = degrees => ({rotor_id: 'r', actual_rad: degrees * Math.PI / 180}), tilts = {left: hinge(40), right: hinge(44)};
  const shown = seatState({flight_regime: 'transition_to_cruise', tilt_deg: 41, actuator_observation: {tilts}}).telemetry;
  assert.deepEqual([shown.tilt_deg, shown.flight_phase], [41, 'transition_to_cruise']);
  assert.ok(Math.abs(seatState({actuator_observation: {tilts}}).telemetry.tilt_deg - 42) < 1e-9);
  assert.equal(seatState({actuator_observation: {tilts: {}}}).telemetry.tilt_deg, undefined, 'rotors that do not tilt have none');
});

test('what each rotor does reaches the displays from whichever form the flight reports it in', () => {
  const many = seatState({multirotor: {rotor_ids: ['R01', 'R02'], rotors: {rpm: [900, 910], thrust_n: [500, 505], failed: [false, true]},
    battery: {soc_pct: 60, power_w: 131000, voltage_v: 700, current_a: 187}}, battery_pct: 60});
  const packet = many.entity.actuator_observation;
  assert.deepEqual([packet.schema_version, packet.rotors.R02.thrust_n, packet.rotors.R02.failed], [1, 505, true]);
  assert.ok(Math.abs(packet.rotors.R01.speed_radps * 30 / Math.PI - 900) < 1e-9);
  assert.equal(many.telemetry.energy.power_w, 131000);
  // VehicleTwin wires its drives front right, rear left, front left, rear right.
  const drives = [820, 700, 815, 705].map((rpm, i) => ({rpm, thrust_n: 1000 + i}));
  const own = seatState({vdt: {drives, tilt_from_vertical_deg: [10, 12], tilt_target_from_vertical_deg: [15, 15], tilt_rate_deg_s: [2, 2],
    aero: {tas_mps: 21, beta_deg: 3}}, north_mps: 20, east_mps: 0, climb_mps: 1});
  const rotors = own.entity.actuator_observation.rotors;
  assert.deepEqual(['FL', 'FR', 'RL', 'RR'].map(name => Math.round(rotors[`Prop_${name}_actuator`].speed_radps * 30 / Math.PI)), [815, 820, 700, 705]);
  assert.ok(Math.abs(own.entity.actuator_observation.tilts.FR.actual_rad * 180 / Math.PI - 12) < 1e-9);
  assert.deepEqual([own.entity.airspeed_mps, own.entity.recorded_speed_mps, own.entity.sideslip_deg], [21, 21, 3]);
  assert.equal(seatState({rotors_rpm: [1, 2]}).entity.actuator_observation, undefined, 'an average alone is no reading of a rotor');
});

test('the flight room gives the map its own place, the way ahead and the time since the start', () => {
  const scenario = {waypoints: [{id: 'a', north_m: 1000, east_m: 0}, {id: 'b', north_m: 1000, east_m: 1000}]};
  const shown = seatState({time_s: 65, north_m: 500, east_m: 20, heading_deg: 0, north_mps: 30, east_mps: 0, mission: {index: 0}}, scenario);
  assert.deepEqual(shown.mission.route_points.map(point => point.name), ['HOME', 'WP 1', 'WP 2']);
  assert.equal(shown.mission.next_waypoint, 'WP 1');
  const cue = routeGuidance(shown.entity, shown.mission);
  assert.ok(Math.abs(cue.distanceM - Math.hypot(500, 20)) < .5, 'as far as it is in the room');
  assert.ok(Math.abs(Math.abs(cue.crossTrackM) - 20) < .1);
  assert.deepEqual(shown.mission.timing, {elapsed_clock: true, now_s: 65});
  assert.equal(shown.nearby, undefined, 'no traffic is reported, which is not an empty sky');
  assert.equal(seatState({time_s: 1}, scenario).entity.latitude_deg, undefined, 'no position is made up');
});

function rig() {
  const calls = [];
  const view = {camera: {active: false}, hardware: {active: true, levels: {panel: 2}},
    panel: {open: () => calls.push('open'), close: () => calls.push('close'), setCabin: (p, id) => calls.push('cabin:' + id),
      update: (state, now) => calls.push('update:' + now), paintMotion: () => calls.push('motion')},
    hideScreens: () => calls.push('hide'), updateHardware: () => calls.push('hardware'),
    paintConsole: () => calls.push('console'), externalCamera: {stop: () => calls.push('camera-stop')},
    destroy: () => calls.push('destroy')};
  const cockpit = Object.assign(Object.create(EmbeddedCockpit.prototype), {view, seated: false, lastState: -Infinity, focus: null});
  return {cockpit, view, calls};
}

test('taking the seat opens the same panel once, and the displays repaint ten times a second', () => {
  const {cockpit, view, calls} = rig(), profile = {}, model = {}, seat = {profile, assetId: 'kp2a', model, matrix: 'm', scale: 1.36};
  cockpit.seat(seat);
  cockpit.seat(seat);
  assert.deepEqual(calls, ['open', 'hide', 'cabin:kp2a', 'hardware', 'hardware']);
  assert.deepEqual([view.camera.active, view.camera.viewpoint, view.matrix, view.scale], [true, 'pilot', 'm', 1.36]);
  assert.equal(cockpit.profile, profile);
  assert.equal(cockpit.panelLight, 1 - .16 * 2, 'the panel lighting knob dims the cabin light');
  calls.length = 0;
  cockpit.update({heading_deg: 10}, 1000);
  cockpit.update({heading_deg: 11}, 1040);
  cockpit.update({heading_deg: 12}, 1100);
  assert.deepEqual(calls, ['console', 'update:1000', 'console', 'motion', 'console', 'update:1100']);
  calls.length = 0;
  cockpit.seat({...seat, model: {}});
  assert.deepEqual(calls.slice(0, 3), ['camera-stop', 'close', 'hide'], 'another aircraft takes a fresh seat');
  calls.length = 0;
  cockpit.leave();
  cockpit.leave();
  assert.deepEqual(calls, ['camera-stop', 'close', 'hide']);
  assert.equal(view.camera.active, false);
  cockpit.update({}, 2000);
  assert.deepEqual(calls, ['camera-stop', 'close', 'hide'], 'nothing is painted outside the seat');
  cockpit.destroy();
  assert.equal(calls.at(-1), 'destroy');
});

test('the drone flight room draws its pilot seat with the cockpit the map uses and paints no glass of its own', () => {
  const read = path => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
  const scene = read('solutions/aam/flight_simulation/ui/drone_scene.js');
  assert.match(scene, /new EmbeddedCockpit\(/);
  assert.doesNotMatch(scene, /paintVdtDisplays|CockpitDisplays/);
  const studio = read('solutions/aam/flight_simulation/ui/drone_studio.js');
  assert.doesNotMatch(studio, /drs-panel-key|tapInstrument|instrumentAction/);
  const glass = read('visualization/web/cockpit_displays.js');
  assert.doesNotMatch(glass, /new C\.Texture|Material\.fromType|keyPositions/);
  const view = read('solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js');
  assert.match(view, /embedded/);
});

test('a view asked for while the first picture after a change is still being drawn is not lost', () => {
  const made = [], seat = Object.assign(Object.create(EmbeddedCockpit.prototype), {
    view: {seatCurtain: {style: {}}, panel: {root: {style: {}}}}});
  seat.cover(() => made.push('seat'));
  seat.turn(0); seat.turn(10000);
  assert.deepEqual(made, ['seat']);
  seat.cover(() => made.push('chase'));
  seat.turn(20000);
  assert.equal(seat.view.seatCurtain.style.opacity, '1');
  seat.turn(30000); seat.turn(30033);
  assert.deepEqual(made, ['seat', 'chase']);
  assert.equal(seat.view.seatCurtain.style.opacity, '0');
});

test('the height over the ground is what the flight reports, else what the scene draws; the plan goes from the ground up',() => {
  const high = (state, more) => seatState({altitude_m: 40, ...state}, null, more).entity.height_m;
  assert.equal(high({grounded: true}, {ground_rise_m: -3}), 0);
  assert.equal(high({terrain_rise_m: 12}, {ground_rise_m: -3}), 28);
  assert.equal(high({}, {ground_rise_m: -3}), 43);assert.equal(high({}, {ground_rise_m: 60}), 0);
  assert.equal(high({}, {ground_rise_m: NaN}), undefined);assert.equal(high({}), undefined);
  const {mission} = seatState({}, {waypoints: [{north_m: 100, east_m: 0, altitude_m: 60}]});
  assert.deepEqual(mission.route_points.map(point => point.altitude_m), [0, 60]);
});
