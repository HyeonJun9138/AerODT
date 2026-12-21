"""MUMT vehicle models and guidance (digital_twin/simulation/mumt), carried over from the DSS_KU SIM.

Most cases are the DSS_KU v1.7.69 tests of the same code (sim/tests: lah_static_controller,
flight_controller_stability, sacheon_flight_characteristics, completed_route_completion_hold,
boundary_guard_loop, area_scan_completion_hold, type4_donut_loop_execution,
type5_direct_nadir_completion, enemy_targets_static, ground_target_spawn_altitude;
mission_planning/tests/test_sacheon_uav_turn_profile) at the controller level, without the SIM
service. The rest check behaviour the port must keep: a corner route ending in the completion
loiter, the turn-rate and bank caps, the LAH hover time, and seeded target random walks.
"""
from __future__ import annotations

import json
import math
import random
from dataclasses import dataclass
from types import SimpleNamespace

import pytest

from digital_twin.simulation.mumt import parameters
from digital_twin.simulation.mumt.camera_modes import CameraTask, OperationContext, build_operation_mode
from digital_twin.simulation.mumt.flight_path import (
    boundary_guard_wp_fields,
    is_executable_route,
    place_at_route_start,
    targets_from_flight_path,
)
from digital_twin.simulation.mumt.geo import GeoConverter, target_heading_to_nav_deg, yaw_to_nav_heading_deg
from digital_twin.simulation.mumt.lah import DEFAULT_ENVELOPE, LAH, LAHParams
from digital_twin.simulation.mumt.lah_guidance import LAHGuidance
from digital_twin.simulation.mumt.targets import (
    GROUND_TARGET_SPAWN_HEIGHT_M,
    TARGET_TYPE_CONFIG,
    build_ground_target,
    ground_target_spawn_altitude,
    step_ground_target,
)
from digital_twin.simulation.mumt.turn_dynamics import (
    bank_angle_for_turn_rate_deg,
    coordinated_turn_rate_nav_dps,
    interpolate_turn_radius,
    interpolate_turn_rate_scale,
    normalize_radius_table,
)
from digital_twin.simulation.mumt.uav import UAV, UAVParams
from digital_twin.simulation.mumt.waypoint_guidance import (
    COMMAND_DEAD_TIME_S,
    DEFAULT_TUNED_GAINS,
    FIXED_WING_CAPTURE_RADIUS_MAX_M,
    WaypointGuidance,
    WaypointTarget,
)

DT = 1.0 / 15.0  # the DSS_KU SIM step


def _uav(speed_mps: float = 40.0, altitude_m: float = 1800.0, aircraft_id: int = 4) -> UAV:
    aircraft = UAV(parameters.load_uav_params(aircraft_id))
    aircraft.s.u = float(speed_mps)
    aircraft.s.z = float(altitude_m)
    return aircraft


# ------------------------------------------------------------------ frames, turns, parameters


def test_geo_round_trip_and_heading_conventions() -> None:
    geo = GeoConverter(127.4, 38.05)
    x, y = geo.lonlat_to_xy(127.41, 38.06)
    assert x > 0.0 and y == pytest.approx(1113.2)
    assert geo.xy_to_lonlat(x, y) == pytest.approx((127.41, 38.06))
    # Aircraft yaw 0 = east, 90 = south; navigation heading 0 = north, 90 = east.
    assert yaw_to_nav_heading_deg(0.0) == 90.0 and yaw_to_nav_heading_deg(-25.0) == 65.0
    assert target_heading_to_nav_deg(90.0) == 0.0 and target_heading_to_nav_deg(0.0) == 90.0
    assert geo.ground_height(lambda lat, lon: None, 0.0, 0.0) is None
    assert geo.ground_height(lambda lat, lon: float("nan"), 0.0, 0.0) is None
    assert geo.ground_height(lambda lat, lon: lat * 10.0, 0.0, 0.0) == pytest.approx(380.5)


def test_primary_uav_profile_uses_latest_reference_flight_radius() -> None:
    for speed, aircraft_id, radius in ((30.0, 4, 208.0), (35.0, 4, 265.0), (40.0, 4, 319.0), (45.0, 5, 432.0), (56.0, 6, 722.0)):
        params = parameters.load_uav_params(aircraft_id)
        assert interpolate_turn_radius(speed, params.reference_turn_radius_table_mps) == pytest.approx(radius)


def test_sacheon_profile_is_not_applied_to_lah_aircraft() -> None:
    assert parameters.uav_dynamics_params(1) == {}
    lah_side = parameters.load_uav_params(1)
    assert interpolate_turn_radius(40.0, lah_side.reference_turn_radius_table_mps) == pytest.approx(450.0)
    assert lah_side.reported_pitch_trim_deg == 0.0
    assert lah_side.max_roll_rate_dps == pytest.approx(40.0)
    assert lah_side.max_climb_rate_mps == pytest.approx(5.0)
    assert lah_side.turn_rate_time_constant_s == pytest.approx(0.0)


def test_speed_dependent_coordinated_turn_coefficient_is_applied() -> None:
    table = parameters.load_uav_params(4).coordinated_turn_rate_scale_table_mps
    assert interpolate_turn_rate_scale(40.0, table) == pytest.approx(0.905)
    calibrated = coordinated_turn_rate_nav_dps(30.0, 40.0, turn_rate_scale_table_mps=table)
    ideal = coordinated_turn_rate_nav_dps(30.0, 40.0)
    assert calibrated / ideal == pytest.approx(0.905)


def test_profile_loads_measured_uav_limits() -> None:
    uav = parameters.load_uav_params(4)
    assert uav.max_roll_rate_dps == pytest.approx(16.0)
    assert uav.turn_bank_limit_deg == pytest.approx(34.0)
    assert uav.turn_rate_time_constant_s == pytest.approx(0.812)
    assert uav.reference_turn_radius_table_mps[-2] == pytest.approx((56.0, 722.0))
    assert uav.max_pitch_rate_dps <= 3.6
    # The guidance reads roll_time_constant_s; turn_roll_gain must stay its inverse.
    assert uav.turn_roll_gain == pytest.approx(1.0 / uav.roll_time_constant_s, rel=0.05)


def test_guidance_gains_come_from_the_nearest_time_scale_record() -> None:
    table = json.loads(parameters.UAV_GAIN_TABLE.read_text(encoding="utf-8"))
    record = next(r for r in table["records"] if r["time_scale"] == 20.0)
    gains = parameters.uav_guidance_gains()
    assert gains.yaw == record["gains"]["yaw"] and gains.lookahead_m == record["gains"]["lookahead_m"]
    assert parameters.uav_guidance_gains(19.0) == gains
    lah_gains = parameters.lah_guidance_gains(20.0)
    assert lah_gains.yaw == 3.5 and lah_gains.freeze_yaw_dist == 110.0
    assert parameters.load_pid_gains_for_time_scale(parameters.UAV_PACKAGE / "missing.json", 20.0) == DEFAULT_TUNED_GAINS
    assert parameters.uav_guidance_gains() is not parameters.uav_guidance_gains()


def test_loaded_parameters_are_independent_copies() -> None:
    first = parameters.uav_dynamics_params(4)
    first["reference_turn_radius_table_mps"][0][1] = 1.0
    parameters.uav_dynamics_profile()["params"]["max_yaw_rate_dps"] = 99.0
    assert parameters.uav_dynamics_params(4)["reference_turn_radius_table_mps"][0][1] == 208.0
    assert parameters.load_uav_params(4).max_yaw_rate_dps == 10.0


def test_parameter_packages_declare_their_files() -> None:
    for package, files in ((parameters.UAV_PACKAGE, {"uav_dynamics_profile.json", "uav_pid_db.json"}),
                           (parameters.LAH_PACKAGE, {"lah_pid_db.json"})):
        manifest = json.loads((package / "manifest.json").read_text(encoding="utf-8"))
        assert manifest["package_id"] == package.parent.name and manifest["version"] == package.name == "1.0.0"
        assert manifest["format"] == "python_json_profile"
        assert manifest["source"] == "DSS_KU modules/sim/runtime/controllers (v1.7.69)"
        assert set(manifest["files"]) == files and manifest["notes"]
        for name in files:
            text = (package / name).read_text(encoding="utf-8")
            json.loads(text)
            assert "Users" not in text, "no machine-specific paths in a model package"


def test_normalised_tables_are_memoised_without_changing_values() -> None:
    rows = [[45.0, 432.0], [30.0, 208.0], ["bad", 1.0], [40.0, 319.0]]
    from_list = normalize_radius_table(rows)
    from_tuple = normalize_radius_table(tuple(tuple(row) for row in rows))
    assert from_list == from_tuple == ((30.0, 208.0), (40.0, 319.0), (45.0, 432.0))
    assert normalize_radius_table(()) == normalize_radius_table(None) == ((30.0, 340.0), (40.0, 450.0), (50.0, 560.0))
    assert normalize_radius_table(((30.0, [208.0]),)) == ((30.0, 340.0), (40.0, 450.0), (50.0, 560.0))


# ----------------------------------------------------------------- UAV airframe (Sacheon log)


def _roll_guidance(uav: UAV, cmd_yaw_rate: float) -> None:
    bank_limit = min(abs(float(uav.p.roll_limit_deg)), abs(float(uav.p.turn_bank_limit_deg)))
    predicted = bank_angle_for_turn_rate_deg(
        max(1.0, uav.horizontal_speed_mps()),
        cmd_yaw_rate,
        turn_rate_scale=uav.p.coordinated_turn_rate_scale,
        turn_rate_scale_table_mps=uav.p.coordinated_turn_rate_scale_table_mps,
    )
    roll_target = max(-bank_limit, min(bank_limit, float(predicted or 0.0)))
    tau = float(uav.p.roll_time_constant_s)
    gain = max(0.5, (1.0 / tau) if tau > 0.0 else float(uav.p.turn_roll_gain))
    err = roll_target - float(uav.s.roll)
    uav.cmd_roll_rate = max(-uav.p.max_roll_rate_dps, min(uav.p.max_roll_rate_dps, err * gain))
    uav.cmd_yaw_rate = cmd_yaw_rate


@pytest.mark.parametrize(
    "speed_mps, expected_radius_m, expected_bank_deg",
    [(30.0, 208.0, 25.1), (35.0, 265.0, 27.2), (40.0, 319.0, 30.0), (45.0, 432.0, 28.2)],
)
def test_steady_turn_matches_measured_speed_bands(speed_mps, expected_radius_m, expected_bank_deg) -> None:
    uav = _uav(speed_mps=speed_mps)
    rate_limit = uav.turn_rate_limit_dps()
    for _ in range(int(60.0 / DT)):
        _roll_guidance(uav, rate_limit)
        uav.step(DT)
    assert uav.s.roll == pytest.approx(expected_bank_deg, abs=0.8)
    radius_m = uav.horizontal_speed_mps() / math.radians(abs(uav.s.r))
    assert radius_m == pytest.approx(expected_radius_m, abs=12.0)


def test_roll_in_takes_as_long_as_the_real_airframe() -> None:
    uav = _uav()
    target_deg = 34.0
    history = []
    elapsed = 0.0
    for _ in range(int(20.0 / DT)):
        previous = uav.s.roll
        err = target_deg - uav.s.roll
        uav.cmd_roll_rate = max(-uav.p.max_roll_rate_dps, min(uav.p.max_roll_rate_dps, err / float(uav.p.roll_time_constant_s)))
        uav.cmd_yaw_rate = 0.0
        uav.step(DT)
        elapsed += DT
        history.append((elapsed, uav.s.roll, abs(uav.s.roll - previous) / DT))
    t10 = next(t for t, roll, _ in history if roll >= 0.10 * target_deg)
    t90 = next(t for t, roll, _ in history if roll >= 0.90 * target_deg)
    assert 1.8 <= (t90 - t10) <= 2.8
    assert 14.0 <= max(rate for _, _, rate in history) <= 18.0


def test_bank_never_exceeds_the_measured_airframe_limit() -> None:
    uav = _uav()
    for _ in range(int(30.0 / DT)):
        uav.cmd_roll_rate = uav.p.max_roll_rate_dps
        uav.cmd_yaw_rate = 0.0
        uav.step(DT)
    assert abs(uav.s.roll) <= 34.0 + 1e-6


def test_reported_pitch_carries_the_measured_trim_offset() -> None:
    uav = _uav()
    for _ in range(int(10.0 / DT)):
        uav.cmd_pitch_rate = -uav.s.pitch * 1.5
        uav.cmd_roll_rate = -uav.s.roll * 2.0
        uav.cmd_yaw_rate = 0.0
        uav.step(DT)
    assert abs(uav.s.u * math.sin(math.radians(uav.s.pitch))) < 0.05
    assert uav.s.pitch == pytest.approx(0.0, abs=0.05), "internal pitch is the flight-path angle"
    assert uav.reported_pitch_deg() == pytest.approx(-3.0, abs=0.1)


@pytest.mark.parametrize("sign, expected_vz, reported_bounds", [(1.0, 4.8, (3.4, 4.4)), (-1.0, -5.0, (-10.7, -9.5))])
def test_vertical_envelope_matches_the_measured_rates(sign, expected_vz, reported_bounds) -> None:
    uav = _uav()
    for _ in range(int(60.0 / DT)):
        uav.cmd_pitch_rate = sign * uav.p.max_pitch_rate_dps
        uav.cmd_roll_rate = -uav.s.roll * 2.0
        uav.cmd_yaw_rate = 0.0
        uav.step(DT)
    assert uav.s.u * math.sin(math.radians(uav.s.pitch)) == pytest.approx(expected_vz, abs=0.15)
    assert reported_bounds[0] <= uav.reported_pitch_deg() <= reported_bounds[1]


def test_acceleration_authority_matches_the_measured_envelope() -> None:
    uav = _uav(speed_mps=30.0)
    elapsed = 0.0
    for _ in range(int(30.0 / DT)):
        uav.cmd_throttle = 1.0
        uav.cmd_roll_rate = uav.cmd_yaw_rate = uav.cmd_pitch_rate = 0.0
        uav.step(DT)
        elapsed += DT
        if uav.s.u >= 40.0:
            break
    assert 4.0 <= (10.0 / elapsed) <= 5.4


@pytest.mark.parametrize("speed", [30.0, 56.0])
def test_turn_rate_respects_bank_and_turn_caps(speed) -> None:
    uav = _uav(speed_mps=speed, altitude_m=1000.0)
    p = uav.p
    for probe in (25.0, 30.0, 40.0, 56.0):
        uav.s.u = probe
        caps = [
            p.max_yaw_rate_dps,
            math.degrees(probe / interpolate_turn_radius(probe, p.reference_turn_radius_table_mps)),
            coordinated_turn_rate_nav_dps(min(p.roll_limit_deg, p.turn_bank_limit_deg), probe,
                                          turn_rate_scale_table_mps=p.coordinated_turn_rate_scale_table_mps),
            math.degrees(probe / p.min_turn_radius_m),
        ]
        assert uav.turn_rate_limit_dps() == pytest.approx(min(caps), rel=1e-12)
    uav.s.u = speed
    route = [
        WaypointTarget(pos=(0.0, 0.0, 1000.0), speed=speed),
        WaypointTarget(pos=(2000.0, 0.0, 1000.0), speed=speed),
        WaypointTarget(pos=(2000.0, -2000.0, 1000.0), speed=speed),
    ]
    guidance = WaypointGuidance(uav, route, gains=parameters.uav_guidance_gains(), speed_target=speed)
    bank_limit = min(p.roll_limit_deg, p.turn_bank_limit_deg)
    turned = 0.0
    for _ in range(int(150.0 / DT)):
        limit = uav.turn_rate_limit_dps()
        guidance.update(DT)
        uav.step(DT)
        assert abs(uav.s.r) <= limit + 1e-9 and abs(uav.s.r) <= p.max_yaw_rate_dps + 1e-9
        assert abs(uav.s.roll) <= bank_limit + 1e-9 and abs(uav.s.p) <= p.max_roll_rate_dps + 1e-9
        turned = max(turned, abs(uav.s.r))
    assert turned > 0.5 * uav.turn_rate_limit_dps(), "the corner must have been turned at the cap"


# --------------------------------------------------------------- UAV guidance, closed loop


@dataclass(frozen=True)
class FlightSample:
    time: float
    heading_error: float
    altitude_error: float
    x: float
    y: float


def _step(aircraft: UAV, controller: WaypointGuidance, dt: float) -> None:
    controller.update(dt)
    aircraft.step(dt)
    state, params = aircraft.s, aircraft.p
    assert all(math.isfinite(value) for value in vars(state).values())
    assert abs(state.roll) <= params.turn_bank_limit_deg + 1e-6
    assert abs(state.p) <= params.max_roll_rate_dps + 1e-6
    assert abs(state.q) <= params.max_pitch_rate_dps + 1e-6
    assert abs(state.r) <= params.max_yaw_rate_dps + 1e-6
    vertical_speed = state.u * math.sin(math.radians(state.pitch))
    assert -params.max_descent_rate_mps - 1e-6 <= vertical_speed <= params.max_climb_rate_mps + 1e-6


def _straight_flight(*, heading=0.0, climb=0.0, speed=40.0, dt=DT, fallback_gains=False, time_scale=20.0):
    aircraft = _uav(speed_mps=speed, altitude_m=1000.0)
    aircraft.s.yaw = heading
    target = WaypointTarget(pos=(10000.0, 0.0, 1000.0 + climb), speed=speed)
    controller = WaypointGuidance(
        aircraft,
        [target],
        gains=DEFAULT_TUNED_GAINS if fallback_gains else parameters.uav_guidance_gains(time_scale),
        speed_target=speed,
    )
    samples = []
    for index in range(round(90.0 / dt)):
        _step(aircraft, controller, dt)
        state = aircraft.s
        bearing = math.degrees(math.atan2(state.y, target.pos[0] - state.x))
        samples.append(FlightSample((index + 1) * dt, (bearing - state.yaw + 180.0) % 360.0 - 180.0,
                                    state.z - target.pos[2], state.x, state.y))
    return samples


@pytest.mark.parametrize("speed", [30.0, 40.0, 56.0])
@pytest.mark.parametrize("heading", [10.0, 30.0, 90.0, -90.0])
@pytest.mark.parametrize("fallback_gains", [False, True])
def test_turn_settles_without_heading_hunting(speed, heading, fallback_gains) -> None:
    samples = _straight_flight(speed=speed, heading=heading, fallback_gains=fallback_gains)
    direction = math.copysign(1.0, heading)
    assert max(sample.heading_error * direction for sample in samples) < 1.0
    assert max(abs(sample.heading_error) for sample in samples if sample.time >= 45.0) < 0.05


@pytest.mark.parametrize("speed", [30.0, 40.0, 56.0])
@pytest.mark.parametrize("climb", [-100.0, 100.0])
def test_altitude_change_settles_without_repeated_bobbing(speed, climb) -> None:
    samples = _straight_flight(speed=speed, climb=climb)
    direction = math.copysign(1.0, climb)
    assert max(sample.altitude_error * direction for sample in samples) < 1.0
    assert max(abs(sample.altitude_error) for sample in samples if sample.time >= 60.0) < 0.05


@pytest.mark.parametrize("dt,time_scale", [(1.0 / 30.0, 20.0), (0.01, 1.0), (DT, 30.0)])
def test_trajectory_is_consistent_across_step_size_and_playback_configuration(dt, time_scale) -> None:
    reference = _straight_flight(heading=30.0)
    actual = _straight_flight(heading=30.0, dt=dt, time_scale=time_scale)
    for seconds in (5.0, 10.0, 20.0, 45.0, 90.0):
        expected = reference[round(seconds / DT) - 1]
        sample = actual[round(seconds / dt) - 1]
        assert math.hypot(sample.x - expected.x, sample.y - expected.y) < 2.0
        assert abs(sample.heading_error - expected.heading_error) < 0.5


@pytest.mark.parametrize("pass_type", [1, 3])
def test_multiple_corners_advance_in_order_and_settle_on_each_long_leg(pass_type) -> None:
    aircraft = _uav(speed_mps=40.0, altitude_m=1000.0)
    points = [(0.0, 0.0), (3000.0, 0.0), (3000.0, 3000.0), (6000.0, 3000.0), (6000.0, 6000.0)]
    controller = WaypointGuidance(
        aircraft,
        [WaypointTarget((x, y, 1000.0), speed=40.0, wp_id=index, pass_type=pass_type) for index, (x, y) in enumerate(points)],
        gains=parameters.uav_guidance_gains(20.0),
        speed_target=40.0,
    )
    visited = [0]
    leg_started = 0.0
    settled_legs = set()
    for index in range(round(400.0 / DT)):
        _step(aircraft, controller, DT)
        time = (index + 1) * DT
        if controller.curr_idx != visited[-1]:
            visited.append(controller.curr_idx)
            leg_started = time
        if controller.finished:
            break
        target = controller.current_target()
        dx, dy = target.pos[0] - aircraft.s.x, target.pos[1] - aircraft.s.y
        if time - leg_started > 35.0 and math.hypot(dx, dy) > 600.0:
            error = (math.degrees(math.atan2(-dy, dx)) - aircraft.s.yaw + 180.0) % 360.0 - 180.0
            assert abs(error) < 0.15
            settled_legs.add(controller.curr_idx)
    assert controller.finished
    assert visited == list(range(len(points) + 1))
    assert settled_legs == {1, 2, 3, 4}


def test_continuous_turn_stays_bounded_after_heading_damping() -> None:
    aircraft = _uav(speed_mps=40.0, altitude_m=1000.0)
    controller = WaypointGuidance(
        aircraft,
        [WaypointTarget((0.0, 0.0, 1000.0), speed=40.0, loiter={"radius": 500.0, "speed": 40.0, "direction": 1, "time": 400.0})],
        gains=parameters.uav_guidance_gains(20.0),
        speed_target=40.0,
    )
    for index in range(round(300.0 / DT)):
        _step(aircraft, controller, DT)
        if index * DT >= 200.0:
            assert 450.0 < math.hypot(aircraft.s.x, aircraft.s.y) < 550.0
    assert controller.is_loitering


def test_waypoint_controller_reproduces_measured_turn_and_climb_response() -> None:
    uav = _uav(speed_mps=40.0)
    uav.s.yaw = 0.0
    controller = WaypointGuidance(
        uav, [WaypointTarget(pos=(0.0, -5000.0, 1900.0), speed=40.0, wp_id=40001, pass_type=3)], speed_target=40.0, pos_tol=30.0
    )
    rolls, yaw_rates, reported_pitches = [], [], []
    for _ in range(int(20.0 / DT)):
        assert controller.update(DT) is True
        uav.step(DT)
        rolls.append(abs(float(uav.s.roll)))
        yaw_rates.append(abs(float(uav.s.r)))
        reported_pitches.append(float(uav.reported_pitch_deg()))
    assert 28.0 <= max(rolls) <= 31.5
    assert 6.8 <= max(yaw_rates) <= 7.6
    assert 3.4 <= max(reported_pitches) <= 4.4


def test_uav_flies_a_90_degree_corner_route_then_loiters_at_the_end() -> None:
    speed = 30.0
    uav = _uav(speed_mps=speed, altitude_m=1000.0)
    route = [
        WaypointTarget(pos=(0.0, 0.0, 1000.0), speed=speed, wp_id=1, pass_type=1),
        WaypointTarget(pos=(3000.0, 0.0, 1000.0), speed=speed, wp_id=2, pass_type=1),
        WaypointTarget(pos=(3000.0, 3000.0, 1000.0), speed=speed, wp_id=3, pass_type=1),
    ]
    guidance = WaypointGuidance(uav, route, gains=parameters.uav_guidance_gains(), speed_target=speed, hold_on_complete=True)
    place_at_route_start(guidance)
    visited, closest, finished_at, orbit = [guidance.curr_idx], {}, None, []
    for index in range(round(500.0 / DT)):
        guidance.update(DT)
        uav.step(DT)
        time = (index + 1) * DT
        if guidance.curr_idx != visited[-1]:
            visited.append(guidance.curr_idx)
        if not guidance.finished:
            target = guidance.current_target()
            closest[target.wp_id] = min(closest.get(target.wp_id, math.inf), math.hypot(target.pos[0] - uav.s.x, target.pos[1] - uav.s.y))
        elif finished_at is None:
            finished_at = time
        elif time - finished_at >= 150.0:
            orbit.append(math.hypot(uav.s.x - 3000.0, uav.s.y - 3000.0))
    assert visited == [0, 1, 2]
    assert closest[2] < FIXED_WING_CAPTURE_RADIUS_MAX_M, "the corner is anticipated, not overshot"
    assert closest[3] < guidance.pos_tol, "the final waypoint is reached"
    assert finished_at is not None and guidance.finished and guidance.is_loitering
    assert guidance.loiter_timer == math.inf and guidance.advance_reason == "loiter"
    assert guidance.current_target().wp_id == 3, "the completion loiter keeps the last waypoint current"
    assert orbit and all(280.0 <= distance <= 320.0 for distance in orbit), (min(orbit), max(orbit))


def test_command_dead_time_delays_an_in_flight_replan_only() -> None:
    assert 0.10 <= COMMAND_DEAD_TIME_S <= 0.30
    waypoints = [WaypointTarget(pos=(3000.0, 3000.0, 1800.0), speed=40.0), WaypointTarget(pos=(6000.0, 6000.0, 1800.0), speed=40.0)]
    fresh = WaypointGuidance(_uav(), list(waypoints), speed_target=40.0, pos_tol=30.0)
    fresh.update(0.1)
    assert fresh.uav.cmd_yaw_rate != 0.0 or fresh.uav.cmd_throttle != 0.0

    replanned = WaypointGuidance(_uav(), list(waypoints), speed_target=40.0, pos_tol=30.0, command_dead_time_s=COMMAND_DEAD_TIME_S)
    held_steps = 0
    while replanned._command_dead_time_remaining_s > 0.0 and held_steps < 20:
        replanned.update(DT)
        held_steps += 1
        assert replanned.uav.cmd_yaw_rate == 0.0, "dead time must hold the previous command"
    assert 2 <= held_steps <= 4
    replanned.update(DT)
    assert replanned.uav.cmd_yaw_rate != 0.0 or replanned.uav.cmd_throttle != 0.0


def _line_filming(lat: float = 37.0, lon: float = 128.0) -> dict:
    return {"operationMode": 2, "lineSearch": {"coordinateList": [
        {"latitude": lat, "longitude": lon, "altitude": 0.0},
        {"latitude": lat + 0.001, "longitude": lon + 0.001, "altitude": 0.0},
    ]}}


def test_in_flight_replan_must_acquire_its_first_waypoint_even_when_near_the_second() -> None:
    uav = _uav(speed_mps=40.0)
    uav.s.x, uav.s.y, uav.s.yaw = 500.0, 0.0, 0.0
    first = WaypointTarget(pos=(0.0, 0.0, 1800.0), speed=40.0, wp_id=133768, pass_type=3, filming={"operationMode": 1})
    second = WaypointTarget(pos=(1000.0, 0.0, 1800.0), speed=40.0, wp_id=133769, pass_type=1, filming=_line_filming())
    controller = WaypointGuidance(uav, [first, second], speed_target=40.0, pos_tol=30.0)
    controller.arm_plan_entry()
    controller.update(DT)
    assert controller.curr_idx == 0 and controller.current_target() is first
    assert controller.advance_reason is None and controller._forced_advance_reason is None
    assert uav.cmd_yaw_rate != 0.0, "the aircraft must turn back toward the first WP"


def test_in_flight_entry_flyover_counts_only_a_crossing_after_reacquisition() -> None:
    uav = _uav(speed_mps=40.0)
    uav.s.x = 500.0
    first = WaypointTarget(pos=(0.0, 0.0, 1800.0), speed=40.0, wp_id=40050, pass_type=3)
    second = WaypointTarget(pos=(1000.0, 0.0, 1800.0), speed=40.0, wp_id=40051, pass_type=1)
    controller = WaypointGuidance(uav, [first, second], speed_target=40.0, pos_tol=30.0)
    controller.arm_plan_entry()
    controller.update(DT)
    assert controller.curr_idx == 0 and controller._plan_entry_reacquire_pending is True
    uav.s.x = -100.0
    controller.update(DT)
    assert controller.curr_idx == 0 and controller._plan_entry_reacquire_pending is False
    uav.s.x = 100.0
    controller.update(DT)
    assert controller.curr_idx == 1 and controller.advance_reason == "move"


def test_in_flight_boundary_entry_uses_incoming_plane_at_sharp_corner() -> None:
    uav = _uav(speed_mps=30.0)
    uav.s.x, uav.s.y = -1000.0, 1000.0
    previous_done = WaypointTarget(pos=(-1000.0, 1000.0, 1952.0), speed=40.0, wp_id=136709, pass_type=3, is_done=True)
    entry = WaypointTarget(pos=(0.0, 0.0, 1952.0), speed=30.0, wp_id=136710, pass_type=1, filming={
        "operationMode": 2, "lineSearch": {"coordinateList": [
            {"latitude": 37.9405, "longitude": 128.1822, "altitude": 647},
            {"latitude": 37.9240, "longitude": 128.1968, "altitude": 820}]}})
    following = WaypointTarget(pos=(-1000.0, 0.0, 1786.0), speed=30.0, wp_id=136711, pass_type=3)
    controller = WaypointGuidance(uav, [previous_done, entry, following], speed_target=30.0, pos_tol=30.0)
    controller.curr_idx = 1
    controller._closest_wp_idx = 1
    controller.arm_plan_entry(1)
    controller.update(DT)
    assert controller.curr_idx == 1 and controller._plan_entry_reacquire_pending is False
    uav.s.x, uav.s.y = -100.0, 100.0
    controller.update(DT)
    assert controller.curr_idx == 1
    uav.s.x, uav.s.y, uav.s.z = 0.0, 0.0, 1952.0
    controller.update(DT)
    assert controller.curr_idx == 2 and controller.advance_reason == "move"
    assert controller._forced_advance_reason is None


def test_interior_flyby_uses_closest_approach_instead_of_turn_lead_distance() -> None:
    uav = _uav(speed_mps=30.0)
    targets = [
        WaypointTarget(pos=(-1000.0, 0.0, 1800.0), speed=30.0, pass_type=1),
        WaypointTarget(pos=(0.0, 0.0, 1800.0), speed=30.0, pass_type=1),
        WaypointTarget(pos=(0.0, 1000.0, 1800.0), speed=30.0, pass_type=1),
    ]
    controller = WaypointGuidance(uav, targets, speed_target=30.0, pos_tol=30.0)
    controller.curr_idx = 1
    uav.s.x, uav.s.y = -300.0, 0.0
    assert not controller._should_force_waypoint_advance(targets[1], 0.0, 0.0, 300.0, controller.gains)
    uav.s.x = -20.0
    assert not controller._should_force_waypoint_advance(targets[1], 0.0, 0.0, 20.0, controller.gains)
    uav.s.x = 50.0
    assert controller._should_force_waypoint_advance(targets[1], 0.0, 0.0, 50.0, controller.gains)
    assert controller._forced_advance_reason == "passed_plane"


def test_in_flight_replan_still_honors_an_explicit_done_first_waypoint() -> None:
    uav = _uav(speed_mps=40.0)
    first = WaypointTarget(pos=(0.0, 0.0, 1800.0), speed=40.0, wp_id=133768, pass_type=3, is_done=True)
    second = WaypointTarget(pos=(1000.0, 0.0, 1800.0), speed=40.0, wp_id=133769, pass_type=1)
    controller = WaypointGuidance(uav, [first, second], speed_target=40.0, pos_tol=30.0)
    controller.update(DT)
    assert controller.curr_idx == 1 and controller.current_target() is second


def test_single_flyover_completes_after_valid_closest_approach() -> None:
    uav = _uav(speed_mps=40.0)
    target = WaypointTarget(pos=(0.0, 0.0, 1800.0), speed=40.0, pass_type=3, filming=_line_filming(38.0, 127.0))
    controller = WaypointGuidance(uav, [target], speed_target=40.0, pos_tol=30.0)
    for x_coord in (-500.0, -250.0):
        uav.s.x, uav.s.y = x_coord, 0.0
        assert controller.update(DT) is True and controller.finished is False
    uav.s.x = -400.0
    assert controller.update(DT) is False
    assert controller.finished is True and controller.advance_reason == "move"


def test_single_flyover_does_not_complete_outside_pass_radius() -> None:
    uav = _uav(speed_mps=40.0)
    target = WaypointTarget(pos=(0.0, 0.0, 1800.0), speed=40.0, pass_type=3, filming=_line_filming(38.0, 127.0))
    controller = WaypointGuidance(uav, [target], speed_target=40.0, pos_tol=30.0)
    for x_coord in (-1000.0, -1200.0):
        uav.s.x, uav.s.y = x_coord, 0.0
        assert controller.update(DT) is True and controller.finished is False


def _two_waypoints() -> list[WaypointTarget]:
    return [
        WaypointTarget(pos=(0.0, 0.0, 1800.0), speed=40.0, wp_id=40050, pass_type=3),
        WaypointTarget(pos=(1000.0, 0.0, 1800.0), speed=40.0, wp_id=40051, pass_type=1),
    ]


def test_waypoint_report_handshake_is_off_by_default() -> None:
    controller = WaypointGuidance(_uav(), _two_waypoints(), speed_target=40.0, pos_tol=30.0)
    assert controller.mark_current_waypoint_reported(40050) is False
    controller.update(DT)
    assert controller.curr_idx == 1, "a reached waypoint advances without any report"


def test_waypoint_cannot_advance_before_its_id_is_reported_once() -> None:
    uav = _uav(speed_mps=40.0)
    controller = WaypointGuidance(uav, _two_waypoints(), speed_target=40.0, pos_tol=30.0, require_waypoint_report=True)
    controller.update(DT)
    assert controller.curr_idx == 0
    assert controller.mark_current_waypoint_reported(99999) is False
    controller.update(DT)
    assert controller.curr_idx == 0
    assert controller.mark_current_waypoint_reported(40050) is True
    controller.update(DT)
    assert controller.curr_idx == 1 and controller._waypoint_reported is False
    uav.s.x = 1000.0
    controller.update(DT)
    assert controller.curr_idx == 1
    assert controller.mark_current_waypoint_reported(40051) is True
    controller.update(DT)
    assert controller.finished is True


def test_sensor_advance_block_keeps_the_carrier_until_released() -> None:
    uav = _uav(speed_mps=40.0, altitude_m=500.0)
    carrier = WaypointTarget(pos=(0.0, 0.0, 500.0), speed=40.0, wp_id=11, pass_type=1, filming=_line_filming(38.0, 127.0))
    controller = WaypointGuidance(uav, [carrier, WaypointTarget(pos=(1000.0, 1000.0, 500.0), speed=40.0, wp_id=12, pass_type=3)])
    controller.sensor_advance_blocked = True
    controller.update(DT)
    assert controller.current_target().wp_id == 11
    controller.sensor_advance_blocked = False
    controller.update(DT)
    assert controller.current_target().wp_id == 12


def test_terrain_floor_raises_a_waypoint_below_ground_clearance() -> None:
    geo = GeoConverter(127.3, 37.9)
    route = [WaypointTarget(pos=(5000.0, 0.0, 500.0), speed=40.0), WaypointTarget(pos=(9000.0, 0.0, 500.0), speed=40.0)]
    level = _uav(speed_mps=40.0, altitude_m=500.0)
    WaypointGuidance(level, route, geo=geo).update(DT)
    assert level.cmd_pitch_rate == 0.0
    climbing = _uav(speed_mps=40.0, altitude_m=500.0)
    WaypointGuidance(climbing, route, geo=geo).update(DT, ground=lambda lat, lon: 800.0)
    assert climbing.cmd_pitch_rate > 0.0, "the waypoint is lifted to ground + 60 m"
    no_data = _uav(speed_mps=40.0, altitude_m=500.0)
    WaypointGuidance(no_data, route, geo=geo).update(DT, ground=lambda lat, lon: None)
    assert no_data.cmd_pitch_rate == 0.0
    with pytest.raises(ValueError):
        WaypointGuidance(_uav(), route).update(DT, ground=lambda lat, lon: 800.0)


# ------------------------------------------------------- completion hold, boundary-guard loops


_FILMING = {"fieldOfView": 3.7, "sensorType": 1, "operationMode": 2}


def _held(*targets: WaypointTarget, hold: bool = True) -> WaypointGuidance:
    uav = UAV(UAVParams())
    controller = WaypointGuidance(uav, list(targets), speed_target=30.0, hold_on_complete=hold)
    uav.s.x, uav.s.y, uav.s.z = 0.0, 0.0, 1437.0
    return controller


def _film_target(x: float, *, wp_id: int, is_done: bool) -> WaypointTarget:
    return WaypointTarget(pos=(x, 0.0, 1437.0), speed=30.0, wp_id=wp_id, is_done=is_done, filming=dict(_FILMING))


def test_all_done_route_holds_at_last_waypoint_instead_of_coasting() -> None:
    controller = _held(_film_target(0.0, wp_id=11435, is_done=True), _film_target(1800.0, wp_id=11436, is_done=True))
    controller.update(0.1)
    assert controller.finished is True and controller.is_loitering is True
    assert controller.loiter_timer == float("inf") and controller.loiter_center[0] == 1800.0
    target = controller.current_target()
    assert target is not None and target.wp_id == 11436 and target.filming["operationMode"] == 2


def test_completion_hold_survives_repeated_ticks() -> None:
    controller = _held(_film_target(0.0, wp_id=11435, is_done=True), _film_target(1800.0, wp_id=11436, is_done=True))
    for _ in range(50):
        controller.update(0.1)
    assert controller.is_loitering is True and controller.curr_idx == 1 and controller.current_target() is not None


def test_flown_route_still_holds_at_last_waypoint() -> None:
    controller = _held(_film_target(0.0, wp_id=11435, is_done=False), _film_target(1800.0, wp_id=11436, is_done=False))
    controller.curr_idx = 1
    controller._advance_wp()
    assert controller.finished is True and controller.is_loitering is True and controller.loiter_center[0] == 1800.0


def test_non_uav_route_without_hold_still_coasts() -> None:
    controller = _held(_film_target(0.0, wp_id=1, is_done=True), hold=False)
    assert controller.update(0.1) is False
    assert controller.finished is True and controller.is_loitering is False and controller.current_target() is None


def _guard_target(wp_id: int, *, first: int, last: int, is_done: bool = False) -> WaypointTarget:
    return WaypointTarget(
        pos=(float(wp_id), 0.0, 500.0),
        wp_id=wp_id,
        next_wp_id=first if wp_id == last else None,
        is_done=is_done,
        boundary_guard_loop=True,
        boundary_guard_loop_version=1,
        boundary_guard_set_id="guard-A",
        boundary_guard_cycle_first_wp_id=first,
        boundary_guard_cycle_last_wp_id=last,
    )


def test_guard_tail_wraps_to_set_first_and_bypasses_input_block() -> None:
    controller = WaypointGuidance(UAV(UAVParams()), [_guard_target(w, first=10, last=21) for w in (10, 11, 20, 21)])
    controller.curr_idx = 3
    controller.set_block_indices({3: 5})
    assert controller._should_enter_input_block() is False
    controller._advance_wp()
    assert controller.curr_idx == 0 and controller.finished is False
    assert controller.advance_reason == "boundary_guard_loop"
    assert controller.boundary_guard_cycle_counts == {"guard-A": 1}


def test_guard_wrap_reopens_waypoints_completed_during_the_previous_pass() -> None:
    controller = WaypointGuidance(UAV(UAVParams()), [
        _guard_target(10, first=10, last=21, is_done=True),
        _guard_target(11, first=10, last=21, is_done=True),
        _guard_target(20, first=10, last=21, is_done=True),
        _guard_target(21, first=10, last=21),
    ])
    controller.curr_idx = 3
    controller.set_block_indices({3: 5})
    controller._advance_wp()
    assert controller.curr_idx == 0 and controller.finished is False
    assert controller.advance_reason == "boundary_guard_loop"
    assert all(target.is_done is False for target in controller.targets)


def test_one_shot_guard_remainder_is_not_reopened_with_full_cycle() -> None:
    prelude = WaypointTarget(pos=(5.0, 0.0, 500.0), wp_id=5, next_wp_id=10, is_done=True, boundary_guard_loop=False,
                             boundary_guard_set_id="guard-A")
    controller = WaypointGuidance(UAV(UAVParams()), [
        prelude,
        _guard_target(10, first=10, last=21, is_done=True),
        _guard_target(11, first=10, last=21, is_done=True),
        _guard_target(20, first=10, last=21),
        _guard_target(21, first=10, last=21),
    ])
    controller.curr_idx = 0
    controller._advance_wp()
    assert controller.curr_idx == 3 and controller.current_target().wp_id == 20
    controller.curr_idx = 4
    controller._advance_wp()
    assert controller.curr_idx == 1 and controller.current_target().wp_id == 10
    assert controller.targets[0].is_done is True
    assert all(target.is_done is False for target in controller.targets[1:])
    assert controller.boundary_guard_cycle_counts == {"guard-A": 1}


def test_guard_contract_does_not_loop_when_tail_next_id_is_zero() -> None:
    controller = WaypointGuidance(UAV(UAVParams()), [_guard_target(10, first=10, last=21), _guard_target(21, first=10, last=21)])
    controller.targets[-1].next_wp_id = 0
    controller.curr_idx = 1
    controller._advance_wp()
    assert controller.finished is True and controller.advance_reason != "boundary_guard_loop"


def test_ordinary_terminal_waypoint_behavior_is_unchanged() -> None:
    controller = WaypointGuidance(UAV(UAVParams()), [WaypointTarget(pos=(0.0, 0.0, 500.0), wp_id=1),
                                                    WaypointTarget(pos=(100.0, 0.0, 500.0), wp_id=2)])
    controller.curr_idx = 1
    controller.set_block_indices({1: 9})
    assert controller._should_enter_input_block() is True
    controller.set_block_indices({})
    controller._advance_wp()
    assert controller.finished is True and controller.curr_idx == 2 and controller.boundary_guard_cycle_counts == {}


def test_resolved_path_contract_reaches_waypoint_runtime_fields() -> None:
    contract = {"loop_present": True, "loop": True, "loop_version": 1, "set_id": "guard-A", "sequence": 2,
                "sequence_count": 2, "duration_s": 600.0, "cycle_first_wp_id": 10, "cycle_last_wp_id": 21}
    assert boundary_guard_wp_fields({"waypointID": 21, "nextWaypointID": 10}, contract) == {
        "next_wp_id": 10,
        "boundary_guard_loop": True,
        "boundary_guard_loop_version": 1,
        "boundary_guard_set_id": "guard-A",
        "boundary_guard_sequence": 2,
        "boundary_guard_sequence_count": 2,
        "boundary_guard_duration_s": 600.0,
        "boundary_guard_cycle_first_wp_id": 10,
        "boundary_guard_cycle_last_wp_id": 21,
    }


def test_waypoint_explicit_false_overrides_resolved_path_loop() -> None:
    fields = boundary_guard_wp_fields(
        {"waypointID": 21, "nextWaypointID": 10, "boundaryGuardLoop": False},
        {"loop_present": True, "loop": True, "set_id": "guard-A", "cycle_first_wp_id": 10, "cycle_last_wp_id": 21},
    )
    assert fields["boundary_guard_loop"] is False and fields["boundary_guard_set_id"] == "guard-A"


# ------------------------------------------------------------------------------------ LAH


def _lah_controller(*targets: WaypointTarget) -> tuple[LAH, LAHGuidance]:
    lah = LAH(LAHParams())
    lah.s.x, lah.s.y, lah.s.z = 0.0, 0.0, 100.0
    return lah, LAHGuidance(lah, list(targets), speed_target=20.0, pos_tol=0.1, allow_hover=True)


def test_lah_uses_waypoint_speed_and_fixed_vertical_rates_without_pid_commands() -> None:
    lah, controller = _lah_controller(WaypointTarget(pos=(100.0, 0.0, 130.0), speed=20.0))
    assert controller.update(0.5) is True
    assert (lah.s.x, lah.s.y) == pytest.approx((10.0, 0.0))
    assert DEFAULT_ENVELOPE.climb_rate_mps * 3.0 * 0.5 == pytest.approx(13.35)
    assert lah.s.z == pytest.approx(113.35)
    assert lah.s.u == pytest.approx(20.0)
    assert lah.cmd_yaw_rate == lah.cmd_pitch_rate == lah.cmd_roll_rate == lah.cmd_throttle == 0.0


def test_lah_descent_is_deterministic_and_does_not_change_horizontal_course() -> None:
    lah, controller = _lah_controller(WaypointTarget(pos=(60.0, 80.0, 70.0), speed=10.0))
    controller.update(0.5)
    assert (lah.s.x, lah.s.y, lah.s.z, lah.s.u) == pytest.approx((3.0, 4.0, 89.5, 10.0))


def test_lah_hover_mission_waits_then_continues_to_next_waypoint() -> None:
    lah, controller = _lah_controller(
        WaypointTarget(pos=(0.0, 0.0, 100.0), speed=10.0, hover_time=0.5),
        WaypointTarget(pos=(20.0, 0.0, 100.0), speed=10.0),
    )
    controller.update(0.1)
    assert controller.is_hovering is True and controller.curr_idx == 0
    controller.update(0.5)
    assert controller.is_hovering is False and controller.curr_idx == 1 and lah.s.x == pytest.approx(0.0)
    controller.update(0.5)
    assert lah.s.x == pytest.approx(5.0)


def test_lah_hovers_for_the_given_time() -> None:
    lah = LAH(LAHParams())
    lah.s.x, lah.s.y, lah.s.z = 0.0, 0.0, 250.0
    controller = LAHGuidance(lah, [
        WaypointTarget(pos=(0.0, 0.0, 250.0), speed=30.0, wp_id=1, hover_time=5.0),
        WaypointTarget(pos=(600.0, 0.0, 250.0), speed=30.0, wp_id=2),
    ], speed_target=60.0, pos_tol=30.0)
    hovered = 0
    for _ in range(round(10.0 / DT)):
        controller.update(DT)
        if controller.curr_idx > 0:
            break
        hovered += 1
        assert controller.is_hovering and (lah.s.x, lah.s.y, lah.s.z, lah.s.u) == (0.0, 0.0, 250.0, 0.0)
        assert lah.hover_mode is True
    assert 5.0 <= hovered * DT <= 5.0 + 2 * DT
    controller.update(DT)
    assert lah.s.x == pytest.approx(30.0 * DT) and lah.s.u == pytest.approx(30.0)


def test_lah_terrain_floor_lifts_its_waypoint() -> None:
    lah = LAH(LAHParams())
    lah.s.z = 100.0
    controller = LAHGuidance(lah, [WaypointTarget(pos=(100.0, 0.0, 100.0), speed=20.0)], geo=GeoConverter(127.3, 37.9))
    controller.update(0.5, ground=lambda lat, lon: 200.0)
    assert lah.s.z == pytest.approx(100.0 + controller.climb_rate_mps * 0.5)


def test_uav_guidance_is_not_the_lah_motion() -> None:
    controller = WaypointGuidance(UAV(UAVParams()), [WaypointTarget(pos=(100.0, 0.0, 100.0), speed=20.0)])
    assert not isinstance(controller, LAHGuidance)
    assert controller.updates_vehicle_state_directly is False
    assert LAHGuidance.updates_vehicle_state_directly is True


def _lah_path(*waypoints: dict) -> dict:
    return {"pathID": 100000003, "aircraftID": 1, "lahWaypointList": list(waypoints)}


def _lah_wp(wp_id: int, next_id: int, altitude, **extra) -> dict:
    return {"waypointID": wp_id, "nextWaypointID": next_id, "isDone": False, "speed": 40.0,
            "coordinate": {"latitude": 37.947035, "longitude": 127.309533, "altitude": altitude},
            "attack": {"targetID": 0, "weaponType": 0}, **extra}


@pytest.mark.parametrize("extra", [{}, {"hovering": {"time": 300.0}}, {"loiter": {"time": 30.0, "radius": 100.0}},
                                   {"attack": {"targetID": 7, "weaponType": 3}}])
def test_lah_valid_mission_altitude_is_preserved_for_every_waypoint_mode(extra) -> None:
    def unexpected(lat, lon):
        raise AssertionError("a valid MSL altitude must not be replaced from the terrain")

    path = _lah_path(_lah_wp(5001, 5002, 246.125, **extra), _lah_wp(5002, 0, 246.125))
    targets = targets_from_flight_path(path, GeoConverter(127.3, 37.9), ground=unexpected)
    assert [target.pos[2] for target in targets] == pytest.approx([246.125, 246.125])


@pytest.mark.parametrize("invalid_altitude", [None, 0.0, -1.0, float("nan"), float("inf")])
def test_lah_invalid_mission_altitude_uses_safe_terrain_fallback(invalid_altitude) -> None:
    path = _lah_path(_lah_wp(5001, 5002, invalid_altitude, hovering={"time": 300.0}), _lah_wp(5002, 0, 246.0))
    targets = targets_from_flight_path(path, GeoConverter(127.3, 37.9), ground=lambda lat, lon: 147.3)
    assert targets[0].pos[2] == pytest.approx(347.3) and targets[1].pos[2] == pytest.approx(246.0)
    no_terrain = targets_from_flight_path(path, GeoConverter(127.3, 37.9))
    assert no_terrain[0].pos[2] == pytest.approx(200.0)


def test_lah_altitude_fallback_does_not_touch_uav_waypoints() -> None:
    def unexpected(lat, lon):
        raise AssertionError("the LAH-only altitude fallback must not touch a UAV")

    path = {"pathID": 400000001, "aircraftID": 4, "waypointList": [
        {"waypointID": 1, "nextWaypointID": 2, "coordinate": {"latitude": 38.0, "longitude": 127.0, "altitude": 1200.0}},
        {"waypointID": 2, "nextWaypointID": 0, "coordinate": {"latitude": 38.01, "longitude": 127.0, "altitude": None}},
    ]}
    targets = targets_from_flight_path(path, GeoConverter(127.0, 38.0), ground=unexpected)
    assert [target.pos[2] for target in targets] == [1200.0, 0.0]


def test_lah_loader_keeps_raw_msl_for_transit_and_hover_waypoints() -> None:
    path = _lah_path(_lah_wp(5001, 5002, 246.0), _lah_wp(5002, 0, 246.0, hovering={"time": 300.0}))
    targets = targets_from_flight_path(path, GeoConverter(127.3, 37.9), ground=lambda lat, lon: 147.3)
    assert [target.pos[2] for target in targets] == pytest.approx([246.0, 246.0])
    assert [target.hover_time for target in targets] == [None, 300.0]
    assert all(isinstance(target.attack, dict) for target in targets)


# ----------------------------------------------------------------------- FlightPath loading


def _uav_flight_path() -> dict:
    designated = {"latitude": 37.9701, "longitude": 127.3301, "altitude": 140}
    return {
        "pathID": 400000002,
        "aircraftID": 4,
        "isFormationFlight": False,
        "waypointList": [
            {"waypointID": 56, "nextWaypointID": 0, "waypointPassType": 1, "speed": 40.0, "isDone": False,
             "coordinate": {"latitude": 37.975704, "longitude": 127.336954, "altitude": 1162},
             "filmingProperty": {"operationMode": 2, "fieldOfView": 5.74, "sensorType": 1, "lineSearch": {
                 "coordinateList": [{"latitude": 37.9769, "longitude": 127.3401, "altitude": 147},
                                    {"latitude": 37.9783, "longitude": 127.3379, "altitude": 139}],
                 "interpolationPoints": 2, "searchSpeed": 556.94}}},
            {"waypointID": 54, "nextWaypointID": 55, "waypointPassType": 3, "speed": 35.0, "isDone": True,
             "coordinate": {"latitude": 37.96193, "longitude": 127.322356, "altitude": 1143},
             "filmingProperty": {"operationMode": 1, "fieldOfView": 5.74, "sensorType": 1,
                                 "coordinateOrientation": {"coordinate": dict(designated, altitude=133)}}},
            {"waypointID": 55, "nextWaypointID": 56, "waypointPassType": 2, "speed": 30.0,
             "coordinate": {"latitude": 37.968817, "longitude": 127.329654, "altitude": 1143},
             "loiter": {"radius": 500, "direction": 2},
             "filmingProperty": {"operationMode": 1, "coordinateOrientation": {"coordinate": designated}}},
        ],
    }


def test_flight_path_loader_follows_next_waypoint_ids_and_keeps_icd_actions() -> None:
    geo = GeoConverter(127.33, 37.97)
    path = _uav_flight_path()
    targets = targets_from_flight_path(path, geo)
    assert [target.wp_id for target in targets] == [54, 55, 56]
    assert [target.pass_type for target in targets] == [3, 2, 1]
    assert [target.is_done for target in targets] == [True, False, False]
    assert [target.speed for target in targets] == [35.0, 30.0, 40.0]
    assert [target.next_wp_id for target in targets] == [55, 56, 0]
    assert all(target.path_id == 400000002 for target in targets)
    first_xy = geo.lonlat_to_xy(127.322356, 37.96193)
    assert targets[0].pos == pytest.approx((*first_xy, 1143.0))
    # A Pass type 2 loiter that designates a point circles that point at the flight altitude.
    assert targets[1].pos == pytest.approx((*geo.lonlat_to_xy(127.3301, 37.9701), 1143.0))
    assert targets[1].loiter == {"radius": 500, "direction": 2, "time": 30, "speed": 30}
    assert path["waypointList"][2]["loiter"] == {"radius": 500, "direction": 2}, "the input document is not changed"
    assert targets[2].filming is path["waypointList"][0]["filmingProperty"]


def test_route_start_faces_the_second_waypoint_and_skips_done_waypoints() -> None:
    geo = GeoConverter(127.33, 37.97)
    uav = _uav(speed_mps=50.0)
    guidance = WaypointGuidance(uav, targets_from_flight_path(_uav_flight_path(), geo), speed_target=90.0)
    place_at_route_start(guidance)
    first, second = guidance.targets[0].pos, guidance.targets[1].pos
    assert (uav.s.x, uav.s.y, uav.s.z) == pytest.approx(first)
    assert uav.s.yaw == pytest.approx((math.degrees(math.atan2(-(second[1] - first[1]), second[0] - first[0])) + 360.0) % 360.0)
    assert uav.s.u == 35.0, "the first waypoint's speed"
    assert guidance.curr_idx == 1 and guidance.current_target().wp_id == 55
    spawn_guidance = WaypointGuidance(_uav(), targets_from_flight_path(_uav_flight_path(), geo))
    place_at_route_start(spawn_guidance, spawn=(first[0] - 1000.0, first[1], 900.0))
    assert spawn_guidance.uav.s.yaw == pytest.approx(0.0) and spawn_guidance.uav.s.z == 900.0


def test_a_flight_path_runs_with_its_camera_from_loiter_to_sweep_to_completion_hold() -> None:
    geo = GeoConverter(127.33, 37.97)
    uav = UAV(parameters.load_uav_params(4))
    guidance = WaypointGuidance(uav, targets_from_flight_path(_uav_flight_path(), geo), gains=parameters.uav_guidance_gains(),
                                speed_target=90.0, hold_on_complete=True, geo=geo)
    place_at_route_start(guidance)
    camera = CameraTask(OperationContext(geo, ground=lambda lat, lon: 120.0))
    camera.update(uav, guidance, 0.0)
    phases = []
    for index in range(round(200.0 / DT)):
        guidance.update(DT)
        camera.update(uav, guidance, DT)
        uav.step(DT)
        phase = (guidance.current_target().wp_id, guidance.is_loitering, camera.operation_mode, guidance.finished)
        if not phases or phases[-1][1] != phase:
            phases.append(((index + 1) * DT, phase))
    assert [phase for _, phase in phases] == [
        (55, False, 1, False), (55, True, 1, False), (56, False, 2, False), (56, True, 2, True)]
    assert phases[2][0] - phases[1][0] == pytest.approx(30.0, abs=2 * DT), "the pass type 2 loiter lasts its 30 s"
    assert camera.line_search_complete and camera.fov_deg == pytest.approx(5.74)
    last = geo.lonlat_to_xy(127.3379, 37.9783)
    assert camera.target == pytest.approx((*last, 139.0)), "the sweep ends on its last coordinate"


def test_single_waypoint_routes_run_only_when_they_hold_or_sweep() -> None:
    plain = WaypointTarget(pos=(0.0, 0.0, 500.0))
    assert is_executable_route([plain, WaypointTarget(pos=(1.0, 0.0, 500.0))])
    assert not is_executable_route([plain])
    assert is_executable_route([WaypointTarget(pos=(0.0, 0.0, 500.0), pass_type=2, loiter={"time": 30})])
    assert is_executable_route([WaypointTarget(pos=(0.0, 0.0, 500.0), filming=_line_filming())])
    assert not is_executable_route([WaypointTarget(pos=(0.0, 0.0, 500.0), filming=_line_filming(), is_done=True)])
    assert is_executable_route([WaypointTarget(pos=(0.0, 0.0, 500.0), complete_loiter_after_assignment=True)])


# ---------------------------------------------------------------------------------- camera


def _type5_filming() -> dict:
    return {"fieldOfView": 9.0, "sensorType": 1, "operationMode": 6, "aircraftFixed": {"gimbalPitch": -90.0, "gimbalYaw": 0.0}}


def _state_vehicle(**state) -> SimpleNamespace:
    return SimpleNamespace(s=SimpleNamespace(**state))


def test_type5_mode6_camera_points_straight_down() -> None:
    mode = build_operation_mode(6)
    assert mode.mode_id == 6
    result = mode.apply(
        uav=_state_vehicle(x=100.0, y=200.0, z=1000.0, yaw=47.0, pitch=0.0, roll=0.0),
        filming_prop=_type5_filming(),
        ctx=OperationContext(GeoConverter(127.0, 38.0), ground=lambda lat, lon: 100.0),
        dt=0.1,
        current_wp_id=40002,
        prev_state=None,
    )
    assert result.target == pytest.approx((100.0, 200.0, 100.0))


def test_type5_mode6_uses_the_same_projection_as_legacy_mode4() -> None:
    vehicle = _state_vehicle(x=100.0, y=200.0, z=1000.0, yaw=47.0, pitch=8.0, roll=12.0)
    context = OperationContext(GeoConverter(127.0, 38.0), ground=lambda lat, lon: 100.0, use_aircraft_attitude=True)
    filming = _type5_filming()
    mode4 = build_operation_mode(4).apply(uav=vehicle, filming_prop=dict(filming, operationMode=4), ctx=context, dt=0.1,
                                          current_wp_id=40002, prev_state=None)
    mode6 = build_operation_mode(6).apply(uav=vehicle, filming_prop=filming, ctx=context, dt=0.1, current_wp_id=40002,
                                          prev_state=None)
    assert mode6.target == pytest.approx(mode4.target)


def _line_search_task(geo: GeoConverter) -> tuple[CameraTask, dict]:
    end_lon, end_lat = geo.xy_to_lonlat(300.0, 0.0)
    filming = {"fieldOfView": 4.92, "sensorType": 1, "operationMode": 2, "lineSearch": {
        "coordinateList": [{"latitude": 38.0, "longitude": 127.0, "altitude": 0.0},
                           {"latitude": end_lat, "longitude": end_lon, "altitude": 0.0}],
        "searchSpeed": 100.0, "interpolationPoints": 2}}
    return CameraTask(OperationContext(geo, ground=lambda lat, lon: 0.0)), filming


def test_line_search_keeps_progressing_while_carrier_waypoint_loiters() -> None:
    geo = GeoConverter(127.0, 38.0)
    task, filming = _line_search_task(geo)
    target = WaypointTarget(pos=(300.0, 0.0, 1000.0), speed=30.0, filming=filming, wp_id=32144, pass_type=2,
                            loiter={"radius": 500.0, "direction": 1, "time": 4, "speed": 30.0})
    guidance = SimpleNamespace(current_target=lambda: target, is_loitering=True, loiter_center=(300.0, 0.0, 1000.0),
                               loiter_angle_locked=True)
    vehicle = _state_vehicle(x=300.0, y=0.0, z=1000.0, yaw=0.0, pitch=0.0, roll=0.0)
    task.update(vehicle, guidance, 1.0)
    first_progress = float(task.line_search_state["seg_t"])
    task.update(vehicle, guidance, 1.0)
    assert task.wp_id == 32144 and task.filming is filming and task.line_search_state["wp_id"] == 32144
    assert float(task.line_search_state["seg_t"]) > first_progress
    assert float(task.line_search_state["seg_t"]) == pytest.approx(2.0 / 3.0)
    assert task.fov_deg == pytest.approx(4.92) and task.operation_mode == 2
    assert task.line_search_debug["segmentT"] == pytest.approx(2.0 / 3.0)
    task.update(vehicle, guidance, 1.0)
    assert task.line_search_state["complete"] is True and task.line_search_complete
    assert float(task.line_search_state["seg_t"]) == pytest.approx(1.0)
    assert task.target == pytest.approx((300.0, 0.0, 0.0), abs=1e-6)


def test_camera_aim_restarts_a_line_search_on_a_new_waypoint_and_designates_on_the_ground() -> None:
    geo = GeoConverter(127.0, 38.0)
    task, filming = _line_search_task(geo)
    current = {"target": WaypointTarget(pos=(0.0, 0.0, 1000.0), filming=filming, wp_id=1)}
    guidance = SimpleNamespace(current_target=lambda: current["target"], is_loitering=False)
    vehicle = _state_vehicle(x=0.0, y=0.0, z=1000.0, yaw=0.0, pitch=0.0, roll=0.0)
    task.update(vehicle, guidance, 1.0)
    task.update(vehicle, guidance, 1.0)
    assert task.line_search_state["seg_t"] == pytest.approx(2.0 / 3.0)
    current["target"] = WaypointTarget(pos=(0.0, 0.0, 1000.0), filming=filming, wp_id=2)
    task.update(vehicle, guidance, 1.0)
    assert task.line_search_state["seg_t"] == pytest.approx(1.0 / 3.0), "a new waypoint restarts the sweep"

    ground = lambda lat, lon: 100.0 + (lat - 38.0) * 1000.0  # noqa: E731
    lon, lat = geo.xy_to_lonlat(500.0, 800.0)
    designate = CameraTask(OperationContext(geo, ground=ground))
    current["target"] = WaypointTarget(pos=(0.0, 0.0, 1000.0), wp_id=3, filming={
        "operationMode": 1, "coordinateOrientation": {"coordinate": {"latitude": lat, "longitude": lon, "altitude": 0}}})
    assert designate.update(vehicle, guidance, DT) == pytest.approx((500.0, 800.0, ground(lat, lon)))
    current["target"] = WaypointTarget(pos=(0.0, 0.0, 1000.0), wp_id=4)
    assert designate.update(vehicle, guidance, DT) is None and designate.filming is None and designate.wp_id == 4


def test_designated_point_becomes_the_loiter_centre_at_flight_altitude() -> None:
    geo = GeoConverter(127.0, 38.0)
    lon, lat = geo.xy_to_lonlat(400.0, -300.0)
    target = WaypointTarget(pos=(0.0, 0.0, 1200.0), wp_id=7, pass_type=2, filming={
        "operationMode": 1, "coordinateOrientation": {"coordinate": {"latitude": lat, "longitude": lon, "altitude": 150}}})
    guidance = SimpleNamespace(current_target=lambda: target, is_loitering=True, loiter_center=(0.0, 0.0, 1200.0),
                               loiter_angle_locked=False, loiter_angle=0.0)
    vehicle = _state_vehicle(x=-100.0, y=0.0, z=1150.0, yaw=0.0, pitch=0.0, roll=0.0)
    CameraTask(OperationContext(geo)).update(vehicle, guidance, DT)
    assert guidance.loiter_center == pytest.approx((400.0, -300.0, 1200.0))
    assert guidance.loiter_angle_locked is True
    assert guidance.loiter_angle == pytest.approx(math.atan2(0.0 + 300.0, -100.0 - 400.0))


# --------------------------------------------------------------------------------- targets


@pytest.mark.parametrize("type_id", [4, 5, 6])
def test_fixed_enemy_target_types_remain_at_spawn_position(type_id) -> None:
    target = build_ground_target(type_id, target_id=1, x=100.0, y=200.0, z=30.0, rng=random.Random(1))
    assert target.moving is False and target.v == 0.0 and target.vmin == 0.0 and target.vmax == 0.0
    assert target.roam_center is None and target.roam_radius is None and target.threat is not None
    target.step(60.0)
    assert (target.x, target.y, target.z) == pytest.approx((100.0, 200.0, 30.0))


class _NoNoise(random.Random):
    def gauss(self, mu=0.0, sigma=1.0):
        return 0.0


@pytest.mark.parametrize("type_id", [1, 2, 3])
def test_mobile_vehicles_move_slowly_stay_near_spawn_and_reset(type_id) -> None:
    target = build_ground_target(type_id, target_id=1, x=100.0, y=200.0, z=30.0, rng=_NoNoise(3))
    assert target.moving and 0 < target.vmin <= target.vmax <= 1.0
    traveled = 0.0
    for _ in range(3600):
        previous = target.x, target.y
        target.step(0.1)
        distance = math.hypot(target.x - previous[0], target.y - previous[1])
        assert distance <= target.vmax * 0.1 + 1e-8
        assert math.hypot(target.x - 100, target.y - 200) <= target.roam_radius + 1e-8
        traveled += distance
    assert traveled > 10.0
    target.alive = False
    stopped = target.x, target.y, target.z, target.heading
    target.step(10)
    assert (target.x, target.y, target.z, target.heading) == stopped
    target.reset()
    assert (target.x, target.y, target.z) == (100.0, 200.0, 30.0) and target.alive


@pytest.mark.parametrize("dt", [0, -1, float("nan"), float("inf")])
def test_no_motion_for_zero_or_invalid_simulation_time(dt) -> None:
    target = build_ground_target(1, target_id=1, x=100, y=200, z=30, rng=random.Random(5))
    before = target.x, target.y, target.heading, target.v
    target.step(dt)
    assert (target.x, target.y, target.heading, target.v) == before


def test_a_target_stands_on_the_terrain_unless_placed_or_without_terrain() -> None:
    geo = GeoConverter(128.20, 37.87)
    x, y = geo.lonlat_to_xy(128.2099, 37.8664)
    for type_id in TARGET_TYPE_CONFIG:
        target = build_ground_target(type_id, target_id=type_id, x=x, y=y, z=0.0, geo=geo, ground=lambda lat, lon: 583.0)
        assert target.z == pytest.approx(583.0 + GROUND_TARGET_SPAWN_HEIGHT_M) and GROUND_TARGET_SPAWN_HEIGHT_M == 1.0
    assert ground_target_spawn_altitude(x, y, 1234.0, geo=geo, ground=lambda lat, lon: 583.0) == 1234.0
    assert ground_target_spawn_altitude(x, y, 0.0, geo=geo) == 0.0
    assert ground_target_spawn_altitude(x, y, 0.0, geo=geo, ground=lambda lat, lon: float("nan")) == 0.0
    assert ground_target_spawn_altitude(x, y, 0.0, ground=lambda lat, lon: 583.0) == 0.0, "no projection yet"


def test_moving_targets_follow_the_terrain_and_keep_height_without_it() -> None:
    geo = GeoConverter(128.20, 37.87)
    x, y = geo.lonlat_to_xy(128.2099, 37.8664)
    slope = lambda lat, lon: 583 + 1000 * (lon - 128.20) + 500 * (lat - 37.87)  # noqa: E731
    target = build_ground_target(1, target_id=1, x=x, y=y, geo=geo, ground=slope, rng=random.Random(11))
    for _ in range(200):
        step_ground_target(target, 0.5, geo=geo, ground=slope)
        lon, lat = geo.xy_to_lonlat(target.x, target.y)
        assert target.z == pytest.approx(slope(lat, lon) + 1.0)
    assert (target.x, target.y) != (x, y)
    for ground in (None, lambda lat, lon: float("nan")):
        held = build_ground_target(1, target_id=2, x=x, y=y, z=380, geo=geo, ground=ground, rng=random.Random(12))
        step_ground_target(held, 0.2, geo=geo, ground=ground)
        assert held.z == 380


def test_same_seed_gives_the_same_random_walk() -> None:
    def walk(seed):
        rng = random.Random(seed)
        target = build_ground_target(2, target_id=9, x=0.0, y=0.0, z=10.0, rng=rng)
        track, detections = [], []
        for index in range(900):
            target.step(DT)
            track.append((target.x, target.y, target.heading, target.v))
            if index % 15 == 0:
                detections.append((target.threat.detection_prob(1200.0, True, 1.0), target.threat.state.detected))
        return track, detections

    assert walk(20261119) == walk(20261119)
    assert walk(20261119)[0] != walk(20261120)[0]
    assert build_ground_target(1, target_id=1, x=0.0, y=0.0, rng=random.Random(4)).heading == pytest.approx(
        random.Random(4).uniform(0.0, 360.0)
    )
