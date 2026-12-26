import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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
