// The fixed-wing drones' panel angles (panel_angles.js): the flight model's own where it has them, and for the lift and
// pusher aircraft the deflection that would make the turn it reports.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {RIG_MATH} from '../../../solutions/cinema/studio/ui/rig_math.js';
import {GearPose} from '../../../visualization/web/gear_pose.js';
import {ControlSurfacePose} from '../../../visualization/web/control_surface_pose.js';
import {PanelAngles, hingePanels} from '../../../solutions/aam/flight_simulation/ui/panel_angles.js';
import {interpolateFlight} from '../../../solutions/aam/flight_simulation/ui/drone_controls.js';

const runway = {panel_angles: {source: 'runway_loads', wheel_radius_m: .05, hinges: [{node: 'A', axis: [1, 0, 0], channel: 0, sign: 1}]}};
const lifted = {panel_angles: {source: 'motion', wing_area_m2: .58, span_m: 2.2, chord_m: .264, reference_speed_mps: 14,
  inertia_kgm2: [.19, .92, .93], limit_deg: 20, servo_response_s: .12, roll: {damping: -.56, sideslip: -.10, control: .26},
  pitch: {damping: -7.5, alpha: -.42, control: .86}, yaw: {damping: -.28, sideslip: .14, control: .22}, hinges: []}};
const report = (time_s, rates = [0, 0, 0], more = {}) => ({time_s, grounded: false, north_mps: 14, east_mps: 0, climb_mps: 0,
  heading_deg: 0, pitch_deg: 0, roll_deg: 0, sensors: {imu: {angular_velocity_radps: rates}}, ...more});
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);

test('the display reads the hinges as it reads the KP-2C\'s, and an aircraft with its own keeps them', () => {
  assert.equal(hingePanels({...runway}).control_surfaces, runway.panel_angles.hinges);
  assert.deepEqual(hingePanels({control_surfaces: [1], panel_angles: runway.panel_angles}).control_surfaces, [1]);
  assert.equal(hingePanels({id: 'camera'}).control_surfaces, undefined);
});

test('a runway flight\'s panels are the flight model\'s aileron, elevator and rudder', () => {
  const state = new PanelAngles(runway).observe({time_s: 1, grounded: false, runway_loads: {aileron_deg: 5, elevator_deg: 8, rudder_deg: 3}});
  // roll right: left aileron down, right up; nose up: elevator trailing edge up; nose right: rudder to starboard
  assert.deepEqual(state.surface_deg, [5, -5, -8, 3, 0]);
});

test('the wheels roll with the ground speed, run down in the air and start again with a new flight', () => {
  const angles = new PanelAngles(runway), at = (time_s, grounded) => angles.observe({time_s, grounded, ground_speed_mps: 2}).surface_deg[4];
  assert.equal(at(0, true), 0);
  near(at(.1, true), 2 / .05 * .1 * 180 / Math.PI);
  let last = at(.2, false), step = Infinity;
  for (let t = .3; t < 5; t += .1) {const now = at(t, false); assert.ok(now - last < step); step = now - last; last = now;}
  assert.equal(at(0, true), 0);
});

test('a flight that reports its panels, and one without any, are left alone', () => {
  const own = {time_s: 1, surface_deg: [1, 2, 3, 4]};
  assert.deepEqual(new PanelAngles(runway).observe(own).surface_deg, [1, 2, 3, 4]);
  assert.equal('surface_deg' in new PanelAngles({id: 'camera'}).observe({time_s: 1}), false);
  assert.equal('surface_deg' in new PanelAngles(undefined).observe({time_s: 1}), false);
});

test('the KP-2C keeps the four angles it reports and gets its nose leg and wheels after them', () => {
  const model = {control_surfaces: [{node: 'P', channel: 0}], panel_angles: {source: 'reported', panels: 4, wheel_radius_m: .0453}};
  assert.equal(hingePanels(model).control_surfaces.length, 1);
  const angles = new PanelAngles(model), own = [1, -1, 2, 3];
  const at = (time_s, more) => angles.observe({time_s, grounded: true, surface_deg: [...own], ...more}).surface_deg;
  assert.deepEqual(at(0, {ground_speed_mps: 3, runway_loads: {rudder_deg: 7}}), [...own, 7, 0]);
  const taxi = at(.04, {ground_speed_mps: 3, runway_loads: {rudder_deg: -5}});
  assert.deepEqual(taxi.slice(0, 5), [...own, -5]);
  near(taxi[5], 3 * .04 / .0453 * 180 / Math.PI);
  // the vertical flight reports neither a rudder nor its ground speed: the leg stays straight, a run-on still rolls the wheels
  const field = at(.08, {north_mps: .3, east_mps: .4});
  assert.equal(field[4], 0);
  near(field[5] - taxi[5], .5 * .04 / .0453 * 180 / Math.PI);
  assert.equal('surface_deg' in angles.observe({time_s: .12}), false);
});

test('the lift and pusher aircraft deflects toward the turn it makes, on every axis', () => {
  for (const [axis, sign] of [[0, [1, -1, 0, 0]], [1, [0, 0, -1, 0]], [2, [0, 0, 0, 1]]]) {
    const angles = new PanelAngles(lifted), rates = [0, 0, 0];
    let state = angles.observe(report(0));
    for (let i = 1; i <= 10; i++) {rates[axis] = .04 * i; state = angles.observe(report(.04 * i, [...rates]));}
    state.surface_deg.slice(0, 4).forEach((angle, i) => sign[i] ? assert.ok(angle * sign[i] > 1, `axis ${axis}: ${angle}`) : near(angle, 0));
  }
});

test('its angles stay within the stops, rest on the ground and in steady flight, and need no inertial report', () => {
  const angles = new PanelAngles(lifted);
  assert.deepEqual(angles.observe({...report(0), sensors: {imu: null}}).surface_deg.map(Math.abs), [0, 0, 0, 0, 0]);
  let state;
  for (let i = 1; i < 60; i++) state = angles.observe(report(.04 * i, [i, i, -i]));
  for (const angle of state.surface_deg.slice(0, 4)) assert.ok(Math.abs(angle) <= 20 && Math.abs(angle) > 15);
  for (let i = 60; i < 120; i++) state = angles.observe(report(.04 * i, [0, 0, 0], {grounded: true}));
  for (const angle of state.surface_deg.slice(0, 4)) near(angle, 0, 1e-3);
  // the wind is part of the air it flies in: the same wind on the tail and no ground speed difference makes no sideslip
  const still = new PanelAngles(lifted);
  for (let i = 0; i < 40; i++) state = still.observe(report(.04 * i, [0, 0, 0], {east_mps: 4, wind: {ned_mps: [0, 4, 0]}}));
  for (const angle of state.surface_deg.slice(0, 4)) near(angle, 0);
});

test('the display draws the angles between two reports', () => {
  const angles = new PanelAngles(runway), at = (time_s, aileron_deg) => angles.observe({time_s, runway_loads: {aileron_deg, elevator_deg: 0, rudder_deg: 0}});
  const a = at(0, 0), b = at(.04, 10);
  near(interpolateFlight(a, b, .25).surface_deg[0], 2.5);near(interpolateFlight(a, b, .25).surface_deg[1], -2.5);
});

test('the Library moves the same panels with its stick, and rolls and steers the trainer', () => {
  const index = JSON.parse(readFileSync(new URL('../../../models/visual_assets/gallery_index.json', import.meta.url)));
  const model = {getNode: name => ({name, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]})};
  for (const [id, count] of [['drone_high_wing', 9], ['drone_powered_glider', 10], ['drone_vtol_pusher', 10]]) {
    const {motion} = index.assets.find(asset => asset.id === id);
    const rig = new ControlSurfacePose(RIG_MATH, {source: 'native_actuator_with_visual_yaw', nodes: motion.surfaces});
    assert.equal(rig.attach(model), count, id);
    const angle = (name, roll, pitch, yaw) => {rig.update({control_surface_deg: [-roll, roll, pitch, yaw]});
      return Math.round(rig.parts.find(part => part.spec.name.startsWith(name)).angle * 180 / Math.PI);};
    // positive angles: trailing edge down, rudder to starboard (test_fixedwing_drones.py)
    assert.equal(angle('DRONE_AILERON_L', 10, 0, 0), 10, 'roll right: left aileron down');
    assert.equal(angle('DRONE_AILERON_R', 10, 0, 0), -10, 'and the right one up');
    assert.equal(angle('DRONE_ELEVATOR', 0, 10, 0), -10, 'nose up: elevator up');
    assert.equal(angle('DRONE_RUDDER', 0, 0, 10), 10, 'nose right: rudder to starboard');
  }
  const {gear: spec, surfaces} = index.assets.find(asset => asset.id === 'drone_high_wing').motion;
  assert.ok(!surfaces.some(part => part.name === 'DRONE_NOSE_STEER'), 'one rig moves the nose wheel, not two');
  const gear = new GearPose(RIG_MATH, spec);
  assert.equal(gear.attach(model), 2);assert.deepEqual(gear.missing, []);
  let drop = 0;
  for (let t = 0; t < 1; t += 1 / 60) drop += Math.abs(gear.update(1 / 60, {wow: true, speed_mps: 1, yaw_rate_rad_s: .5}));
  assert.equal(drop, 0, 'sprung wire, drawn loaded');
  assert.ok(gear.legs[0].steerAngle < -.1 && gear.legs[1].wheels[0].angle !== 0);
});
