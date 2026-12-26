"""AeroDT's control law flying the VDT delivery's plant (engine/dynamics/vdt/runtime.py).

The runtime must answer what Kp2Runtime answers, so VehicleTwin and DroneSim fly it unchanged; its drives must give
the thrust the law asks for; and the aircraft must fly VehicleTwin's automatic test from pad to pad.
"""

from math import sqrt
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from communication.python.vdt_control import VdtSimpleFlight  # noqa: E402
from engine.dynamics.vdt import VdtPlant, setup_refusal  # noqa: E402
from engine.dynamics.vdt.definition import VdtDefinition, profile, vdt_aircraft  # noqa: E402
from engine.dynamics.vdt.runtime import VdtRuntime  # noqa: E402
from models.vdt_kp2 import SURFACES, definition  # noqa: E402
# The same flight with the delivery itself as its plant, for what is measured on the objects of the delivery.
from tests.native_parity.vdt_python_runtime import RotorDrive, VdtRuntime as DeliveryRuntime  # noqa: E402

AIRCRAFT = ("kp2a_v04", "kp2c_v21")


@pytest.mark.parametrize("identifier,tail_stop", [("kp2a_v04", 23.), ("kp2c_v21", 20.)])
def test_vdt_control_stays_inside_both_actuator_and_aerodynamic_travel(identifier, tail_stop):
    r = VdtRuntime(identifier, VdtSimpleFlight, wind_ned_mps=(1., -2., 0.))
    try:
        assert r.plant.data.actuators["lrv"][:2] == (-tail_stop, tail_stop)
        assert r.model.surface_limits_deg == (20., 20., 20.)
        # A different solver for the same exterior still uses its XML range.
        assert definition(identifier).surface_limits_deg == (20., 23., 23.)
        for _ in range(15):
            sample = r.step(0., 0., 2., 0., .02)["vdt"]
            stops = sample["surface_limit_deg"]
            assert tuple(stops) == r.model.surface_limits_deg
            for actual, cmd, deflection, stop in zip(sample["surface_deg"], sample["surface_cmd_deg"],
                                                      r.feedback()["surfaces"], stops, strict=True):
                assert abs(cmd) <= stop
                assert actual == pytest.approx(cmd)
                assert actual == pytest.approx(deflection * stop)
    finally:
        r.close()


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_vdt_surface_motion_respects_travel_time_inside_control_samples(identifier):
    r = DeliveryRuntime(identifier, VdtSimpleFlight, dt=.005)
    try:
        # Isolate the plant by applying opposite stops, as during a ground-trim reversal.
        original = r.controller.update

        def demand(state, command, dt):
            original(state, command, dt)
            sign = 1. if r.tick < r.control_ticks else -1.
            r.controller.surfaces = (sign, -sign, sign)

        r.controller.update = demand
        for i in range(8):
            data = r.step(0., 0., 0., 0., .005)["vdt"]
            target = 20. if i < 4 else -20.
            assert data["surface_cmd_deg"] == pytest.approx([target, -target, target])
            reached = 230. * .005 * min(i + 1, 7 - i)
            assert data["surface_deg"] == pytest.approx([reached, -reached, reached], abs=1.e-9)
    finally:
        r.close()


@pytest.mark.parametrize("identifier", ["kp2a_v04", "kp2c_v21"])
def test_flown_surfaces_follow_their_command_at_the_speed_of_the_servo(identifier):
    r = VdtRuntime(identifier, VdtSimpleFlight, dt=.005, wind_ned_mps=(4., -3., 0.), wind_profile="gust")
    try:
        before, behind = (0., 0., 0.), 0
        for i in range(8000):
            if i == 1000:
                r.set_cruise(True)
            side = 1. if i // 200 % 2 else -1.
            data = r.step(0., 0., 3. if i < 1000 else 0., 25. * side, .005)["vdt"]
            expected = [now + min(max(command - now, -230. * .005), 230. * .005)
                        for now, command in zip(before, data["surface_cmd_deg"])]
            assert data["surface_deg"] == pytest.approx(expected, abs=1.e-9)
            before = data["surface_deg"]
            behind += before != data["surface_cmd_deg"]
        assert behind
    finally:
        r.close()


def test_hover_allocation_minimises_actual_deflection_inside_a_moving_servo_window():
    r = VdtRuntime("kp2c_v21", VdtSimpleFlight)
    try:
        # A rotor and a surface can make the same moment. Among all ways
        # of making .8 the least squared physical effort is .4 + .4.
        # A slew limit can exclude .4, but the moving midpoint is never trim.
        for low, high, expected in ((.35, .75, .4), (.45, .75, .45), (.1, .3, .3), (.6, .6, .6)):
            centre, span = .5 * (low + high), .5 * (high - low)
            columns = [[0.] * 6 for _ in range(7)]
            columns[0][3], columns[4][3] = 1., span
            demand = [0., 0., 0., .8 - centre, 0., 0.]
            windows = [(centre, span), (0., 0.), (0., 0.)]
            answer, solved = r.controller._allocate(columns, demand, windows)
            surface = centre + span * answer[4]
            assert solved
            assert -1. <= answer[4] <= 1.
            assert answer[0] + surface == pytest.approx(.8, abs=1.e-8)
            assert surface == pytest.approx(expected, abs=1.e-8)
    finally:
        r.close()


def test_light_vdt_hover_does_not_cycle_the_tail_between_stops_in_weak_flow():
    r = VdtRuntime("kp2c_v21", VdtSimpleFlight, wind_ned_mps=(1., -2., 0.))
    try:
        prev = (0., 0., 0.)
        for _ in range(150):
            state = r.step(0., 0., 2., 0., .02)
            actual = state["vdt"]["surface_deg"]
            assert max(abs(x - y) for x, y in zip(actual, prev)) <= 230. * .02 + 1.e-9
            assert max(map(abs, actual)) <= 5.
            prev = actual
        assert state["climb_mps"] > 1.
        assert abs(state["roll_deg"]) < 5. and abs(state["pitch_deg"]) < 5.
    finally:
        r.close()


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_rate_damping_survives_reverse_flow_and_preserves_the_nominal_airframe(identifier):
    import numpy as np

    runtime = DeliveryRuntime(identifier, VdtSimpleFlight)
    try:
        aero = runtime.plant.fdm.aircraft.aero
        # Turn off all control increments and subtract the static moment.
        # The delivered damping matrix at either end of a full flow reversal
        # must remove rotational energy at the CG, even with combined rates.
        for angle in (0., 35., 85., 135., 180., -160., -90., -45.):
            air = 10. * np.array([np.cos(np.radians(angle)), 0., np.sin(np.radians(angle))])
            bias = aero.get_forces_and_moments(air, np.zeros(3), 1.2, {})[1]
            for rates in (*np.eye(3), np.array([.25, .1, -.8]), np.array([-.4, -.2, -.6])):
                moment = aero.get_forces_and_moments(air, rates, 1.2, {})[1] - bias
                assert rates @ moment < 0., (identifier, angle, rates, moment)
        for air in (np.array([18., 3., 2.]), np.array([18., -1., -2.]), np.zeros(3)):
            rates = np.array([.5, -.2, .6])
            original = type(aero).get_aero_state(aero, air, rates, 1.2)
            measured = aero.get_aero_state(air, rates, 1.2)
            assert original["rates_hat"].tobytes() == measured["rates_hat"].tobytes()
    finally:
        runtime.close()


def test_kp2c_uncontrolled_tumble_does_not_inject_unbounded_roll_and_yaw_energy():
    from math import isfinite, sin

    runtime = DeliveryRuntime("kp2c_v21", VdtSimpleFlight)
    try:
        # Exercise the adapted plant directly. No pilot, limit on attitude
        # or substitute trajectory is allowed to hide a loss of damping.
        plant = runtime.plant
        plant.reset(altitude_m=1000., wind_ned_mps=(3.17, -1.4, -.08), heading_deg=23.)
        for i in range(350):
            if i % 63 == 9:
                plant.fdm.failed_rotors.add(next(iter(plant.fdm.aircraft.rotors)))
            elif i % 63 == 11:
                plant.fdm.failed_rotors.clear()
            commands = {f"throttle{k}": .47 + .03*sin(.13*i + k) for k in range(1, 5)}
            travel = sin(i*.01)**2
            plant.step(dict(commands, tilt_L=90-33*travel, tilt_R=90-55*travel,
                            ail=-5.*sin(i*.04), rrv=.3+i*.005, lrv=2.-i*.002))
            state = plant.fdm.states
            assert all(isfinite(state[k]) and abs(state[k]) < 50. for k in ("p", "q", "r"))
        assert plant.time_s == pytest.approx(3.5)
        assert -state["z"] < 990.
    finally:
        runtime.close()


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_surface_authority_matches_the_delivered_body_wrench_at_the_cg(identifier):
    """The roll and yaw axes change during braking, including in reverse flow."""
    import numpy as np

    runtime = DeliveryRuntime(identifier, VdtSimpleFlight)
    try:
        model = runtime.model
        aero = runtime.plant.fdm.aircraft.aero
        rho = 1.18
        for air in ((20., 1., 0.), (3., 5., 6.), (-6., 2., -3.), (0., 7., 0.), (0., 0., 0.)):
            velocity = np.array(air)
            scale = .5 * rho * np.dot(velocity, velocity) * model.area
            rates = np.array((.04, -.03, .08))
            slopes = model.body_surface_slopes(air, runtime.controller.slopes)
            assert len(slopes) == len(SURFACES)
            for name, limit, slope in zip(SURFACES, model.surface_limits_deg, slopes):
                def measured(deg):
                    return np.concatenate(aero.get_forces_and_moments(velocity, rates, rho, {name: deg}))

                expected = (measured(3.) - measured(-3.)) * limit / 6.
                drag, side, lift, roll, pitch, yaw = slope
                actual = scale * np.array((-drag, side, -lift, roll*model.span, pitch*model.chord, yaw*model.span))
                np.testing.assert_allclose(actual, expected, rtol=1.e-11, atol=1.e-9)
    finally:
        runtime.close()


def test_tailwind_heading_assist_has_two_independent_stops_and_releases_to_the_pilot():
    from math import radians

    runtime = VdtRuntime("kp2c_v21", VdtSimpleFlight)
    try:
        c = runtime.controller
        s = dict(runtime.feedback(), height=12., grounded=False, body_air=(-6., .2, 0.), angles=(0., 0., 0.))

        def targets(error):
            c.heading = radians(error)
            c._front_tilt_targets(s, 0., c.gains["tilt_rate_deg_s"], .02)
            return c.nacelles.target

        left, right = targets(22.)
        assert 0. < left <= 16. and right == 0.
        assert targets(338.) == (0., left)
        assert targets(0.) == (0., 0.)
        for key, override in (("manual_tilt", 0.), ("pilot_pedal", .1), ("handling_mode", "normal")):
            setattr(c, key, override)
            assert targets(22.) == (0., 0.)
            setattr(c, key, None)
        s["height"] = .4
        assert targets(22.) == (0., 0.)
        s.update(height=5., body_air=(5., 0., 1.))
        assert targets(22.) == (0., 0.)
    finally:
        runtime.close()


def test_light_aircraft_realigns_from_a_tailwind_without_losing_hover_guidance():
    from solutions.aam.flight_simulation.mission.vdt_flight import VdtFlight, vdt_catalog

    catalog = vdt_catalog(ROOT / "data/simulation/drone/gwangnaru_rotor.json",
                          ROOT / "models/visual_assets/aircraft/civilian")
    model = next(m for m in catalog["models"] if m["id"] == "kp2c_v21")
    scenario = next(s for s in catalog["scenarios"] if s["id"] == "step")
    runtime = VdtRuntime(model["id"], VdtSimpleFlight, heading_deg=model["heading_deg"], wind_ned_mps=(0., -6., 0.))
    flight = VdtFlight(runtime, catalog["site"], dict(model, mass_kg=runtime.model.mass), scenario)
    try:
        flight.action("takeoff")
        peak = 0.
        for _ in range(1750):
            state = flight.step(.04)
            assert abs(state["roll_deg"]) < 30. and abs(state["pitch_deg"]) < 30.
            left, right = state["vdt"]["tilt_from_vertical_deg"]
            peak = max(peak, abs(left - right))
            if state["mission"]["test_phase"] in ("complete", "failed"):
                break
        assert state["mission"]["test_phase"] == "complete" and state["grounded"]
        assert 6. < peak <= 16. and max(left, right) < .01
        assert state["heading_deg"] == pytest.approx(90., abs=5.)
    finally:
        flight.close()


def test_loaded_kp2a_tail_uses_body_moments_through_reconversion_at_cruise_incidence():
    r = VdtRuntime("kp2a_v04", VdtSimpleFlight)
    try:
        control = r.controller
        state = dict(body_air=(44., 2., 5.6), qbar=1190.)
        # The preceding cruise and the low-speed hover keep their own nominal map.
        control.cruise = True
        assert control._allocation_slopes(state) is control.slopes
        control.cruise = False
        control.returning_to_hover = True
        projected = r.model.body_surface_slopes(state["body_air"], control.slopes)
        assert projected[1][0] != pytest.approx(control.slopes[1][0])
        for row, expected in zip(control._allocation_slopes(state), projected, strict=True):
            assert row == pytest.approx(expected, abs=1.e-13)
        assert control._allocation_slopes(dict(body_air=(0., 0., 0.), qbar=0.)) is control.slopes
        control.returning_to_hover = False
        assert control._allocation_slopes(state) is control.slopes
    finally:
        r.close()


def test_hover_crossflow_turns_into_the_relative_flow_and_respects_the_pilot():
    runtime = VdtRuntime("kp2c_v21", VdtSimpleFlight)
    try:
        control = runtime.controller
        state = dict(tilt_deg=5., body_air=(2., -7., 4.))
        normal = dict(state, body_air=(8., 0., .1))
        # During departure the aircraft must first hold the route heading
        # before accelerating. A crosswind cannot veto that heading.
        assert control._hover_heading_rate(state, .17) == .17
        control.returning_to_hover = True
        assert control._hover_heading_rate(normal, .17) == .17
        assert control._hover_heading_rate(dict(state, tilt_deg=85.), .17) == .17
        assert control._hover_heading_rate(dict(state, body_air=(0., 1., 1.)), .17) == .17
        left = control._hover_heading_rate(state, 0.)
        right = control._hover_heading_rate(dict(state, body_air=(2., 7., 4.)), 0.)
        assert -.85 < left < -.2 and left == -right
        assert control._allocation_slopes(normal) is control.slopes
        # Incidence is undefined at zero airspeed. Even at a few cm/s
        # noise must not reverse aileron authority on alternating ticks.
        for u in (-.1, 0., .1):
            still = dict(state, body_air=(u, 0., -.05))
            assert control._allocation_slopes(still) is control.slopes
        expected = runtime.model.body_surface_slopes(state["body_air"], control.slopes)
        for actual, target in zip(control._allocation_slopes(state), expected):
            assert actual == pytest.approx(target, abs=1.e-14)
        control.returning_to_hover = False
        control.post_conversion_hover = True
        assert control._hover_heading_rate(state, 0.) < -.2
        for field, override in (("manual_tilt", 0.), ("pilot_pedal", .2), ("handling_mode", "normal")):
            setattr(control, field, override)
            assert control._hover_heading_rate(state, .17) == .17
            setattr(control, field, None)
        control.cruise = True
        assert control._hover_heading_rate(state, .17) == .17
        assert control._allocation_slopes(state) is control.slopes
    finally:
        runtime.close()


def test_kp2c_rollout_uses_the_tail_to_unload_the_wing_only_in_an_updraft():
    for vertical in (0., -2.):
        runtime = VdtRuntime("kp2c_v21", VdtSimpleFlight, heading_deg=270., wind_ned_mps=(0., 13., vertical))
        try:
            control = runtime.controller
            control.targets = [runtime.model.mass * 9.80665 / 4] * 4
            runtime.step(0., 0., 0., 0., .04)
            assert control.ground_spool
            _, left, right = control.surfaces
            symmetric = (left + right) / 2
            assert max(abs(left), abs(right)) <= 1.
            if vertical < 0.:
                assert -.6 < symmetric < -.2
            else:
                assert symmetric == pytest.approx(0.)
        finally:
            runtime.close()


def test_rollout_steering_uses_remaining_tire_grip_under_the_same_crosswind():
    runtime = VdtRuntime("kp2c_v21", VdtSimpleFlight, wind_ned_mps=(-8., -1., 0.))
    try:
        control = runtime.controller
        weight = runtime.model.mass * 9.80665
        control.targets = [weight / 4] * 4
        state = dict(runtime.feedback(), surfaces=(0., 0., 0.), angles=(0., 0., 0.),
                     rates=(0., 0., 0.), aero_moment=(0., 0., 0.), grounded=True)
        side = .4 * weight * runtime.model.gear_friction

        def steering(lift, drag=0.):
            state["aero_force"] = (-drag, side, -lift)
            control.update(state, (0., 0., 0., 0.), .02)
            _, left, right = control.surfaces
            return abs(left - right) / 2

        assert steering(0.) < .05
        assert .3 < steering(.65 * weight) <= 1.
        # A 45-degree shift exposes both axes. The same normal load must
        # hold drag and side force together, even before the wing lifts.
        assert .3 < steering(0., 2.3 * side) <= 1.
        assert steering(0.) < .05
    finally:
        runtime.close()


def test_full_headwind_alignment_does_not_add_crosswind_damping_for_pure_drag():
    runtime = VdtRuntime("kp2c_v21", VdtSimpleFlight, wind_ned_mps=(-15., 0., 0.))
    try:
        control = runtime.controller
        weight = runtime.model.mass * 9.80665
        control.targets = [weight / 4] * 4
        state = dict(runtime.feedback(), surfaces=(0., 0., 0.), angles=(0., 0., 0.),
                     rates=(0., 0., .1), aero_moment=(0., 0., 0.), grounded=True)
        for side in (0., .14 * weight):
            state["aero_force"] = (-.14 * weight, side, 0.)
            control.update(state, (0., 0., 0., 0.), .02)
            _, left, right = control.surfaces
            if side:
                assert left - right > .1
            else:
                assert left == pytest.approx(right)
    finally:
        runtime.close()


def test_flare_trim_scales_with_height_and_prevailing_wind_without_moving_the_pad():
    from foundation.native import load

    flare_velocity = load('vdt_flight').flare_velocity
    trim = profile("kp2c_v21")["turbulence_flare"]
    assert flare_velocity(.3, .1, (0., 0., 0.), 0., trim) == (.3, .1)
    assert flare_velocity(.3, .1, (0., 9., 0.), 8., trim) == (.3, .1)
    assert flare_velocity(.3, .1, (0., 9., 0.), 4., trim) == pytest.approx((.3, .02))
    assert flare_velocity(.3, .1, (-9., 0., 0.), .4, trim) == pytest.approx((.46, .1))


def test_closing_one_flight_releases_the_plant_and_per_rotor_objects_while_keeping_the_record():
    import gc
    import weakref

    flight = VdtRuntime("kp2c_v21", VdtSimpleFlight)
    record = flight.step(0., 0., 1., 0., .04)
    refs = [weakref.ref(flight.plant)]  # which owns everything of the aircraft
    flight.close()
    flight.close()
    gc.collect()
    assert all(ref() is None for ref in refs)
    assert record["time_s"] == .04 and len(record["vdt"]["drives"]) == 4
    with pytest.raises(RuntimeError):
        flight.step(0., 0., 1., 0., .04)


def test_a_flight_closed_by_another_thread_during_a_step_ends_without_harm():
    import gc
    import threading
    import weakref

    flight = VdtRuntime("kp2c_v21", VdtSimpleFlight)
    ref, errors, begun = weakref.ref(flight.plant), [], threading.Event()

    def fly():
        begun.set()
        try:
            while True:
                flight.step(0., 0., 1., 0., 2.)
        except RuntimeError as error:
            errors.append(str(error))

    thread = threading.Thread(target=fly)
    thread.start()
    begun.wait()
    flight.close()
    thread.join(60)
    assert not thread.is_alive() and len(errors) == 1
    for call in (lambda: flight.charge_on_deck(1.), lambda: flight.change_wind((1., 0., 0.), "steady"), flight.observe, flight.observe_native):
        with pytest.raises(RuntimeError):
            call()
    gc.collect()
    assert ref() is None


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_eight_speed_and_partitioned_ticks_have_the_same_motor_feedback(identifier):
    def fly(periods):
        runtime = VdtRuntime(identifier, VdtSimpleFlight, wind_ned_mps=(1., -2., 0.))
        samples = []
        try:
            for climb in (2., 2., 2., 0.):
                for period in periods:
                    state = runtime.step(0., 0., climb, 0., period)
                samples.append(state)
            assert runtime.tick == 128
            return samples
        finally:
            runtime.close()

    regular = fly([.04] * 8)
    for other in (fly([.32]), fly([.017, .013, .03, .26])):
        for a, b in zip(regular, other):
            assert a["rotors_rpm"] == b["rotors_rpm"]
            assert a == b


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_propulsion_uses_local_flow_at_each_hinge_not_total_airspeed(identifier):
    # Bench condition in FRD. The wind is purely sideways, the aircraft is
    # climbing at 3 m/s and yawing right. Only the forward shaft sees u-r*y.
    runtime = DeliveryRuntime(identifier, VdtSimpleFlight)
    try:
        plant = runtime.plant
        plant.reset(altitude_m=100, wind_ned_mps=(0, -12, 0))
        plant.fdm.states.update(u=20., v=0., w=-3., p=0., q=0., r=1., phi=0., theta=0., psi=0.)
        plant.step(dict(tilt_L=90., tilt_R=0., throttle1=.5, throttle2=.5, throttle3=.5, throttle4=.5))
        actual = [r["eps"].propeller.vars["inflow"] for r in runtime.rotors]
        assert actual == pytest.approx([20. - runtime.model.arms[0][1], 3., 3., 3.], abs=1e-8)
        assert runtime.observe()["vdt"]["tilt_from_vertical_deg"] == pytest.approx([0., 90.])
    finally:
        runtime.close()


def test_axial_drive_limits_and_telemetry_follow_each_rotor_on_a_windy_pad():
    runtime = DeliveryRuntime("kp2a_v04", VdtSimpleFlight, wind_ned_mps=(-12., 0., 0.))
    try:
        s = runtime.feedback()
        # The two upright disks are not advancing through the 12 m/s headwind.
        assert s["thrust_capacity"](1, 0., 1.225, 0., 866., 1.) == pytest.approx(
            runtime.drives[1].capacity(0., 0., 1.225, 866.), rel=1e-10)
        state = runtime.step(0, 0, 2, 0, .04)
        for drive in state["vdt"]["drives"]:
            assert abs(drive["axial_inflow_mps"]) < .5
    finally:
        runtime.close()


def keys(tree, prefix=""):
    out = set()
    for key, value in tree.items():
        out.add(prefix + key)
        if isinstance(value, dict) and key not in ("raw", "control"):
            out |= keys(value, prefix + key + ".")
    return out


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_the_definition_reads_the_aircraft_the_law_knows(identifier):
    new = VdtDefinition(identifier, VdtPlant(vdt_aircraft(identifier), cg="database"))
    old = definition(identifier)
    for name in ("mass", "area", "span", "chord", "diameter", "gear", "blade_min", "blade_max", "blades"):
        assert getattr(new, name) == pytest.approx(getattr(old, name), rel=1e-6), name
    assert new.senses == old.senses
    assert all(a == pytest.approx(b, abs=0.05) for arm_new, arm_old in zip(new.arms, old.arms) for a, b in zip(arm_new, arm_old))
    assert new.ct(0.3, 2.0) == pytest.approx(old.ct(0.3, 2.0)) and new.cp(0.3, 2.0) == pytest.approx(old.cp(0.3, 2.0))
    assert new.tables["CL_lrv"](10) == pytest.approx(old.tables["CL_lrv"](10))
    assert new.estimated_pitch_shift() == 0.0


@pytest.mark.parametrize("name, bus", (("kp2a_v05", 866.0), ("kp2b_v23", 28.0)))
def test_a_drive_knows_the_throttle_its_motor_holds_a_speed_at(name, bus):
    plant = VdtPlant(name, cg="database", drive_substeps="auto")
    eps = plant.fdm.aircraft.rotors["rotor1"]["eps"]
    eps.set_timestep(plant.dt / plant.drive_substeps)
    drive = RotorDrive(eps)
    pitch = drive.eps.propeller.db.get("min_pitch") or 0.0
    for throttle in (0.5, 0.7):
        eps.initialize({})
        for _ in range(600):
            eps.run_control(throttle=throttle, pitch=pitch)
            if drive.kind == "PMSM":
                eps.run_pmsm_from_bus(V_bus=bus, inflow=0.0, pitch=pitch, rho=1.225, bemf_pole_factor=1.0, cap_voltage=True)
            else:
                eps.run(inflow=0.0, motor_model="ECM", V_dc=bus, rho=1.225)
        n = eps.propeller.vars["rpm"] / 60.0
        assert drive.feedforward(n, 0.0, pitch, 1.225, bus) == pytest.approx(throttle, abs=0.02)


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_the_runtime_answers_as_kp2_runtime_and_holds_a_hover(identifier):
    runtime = VdtRuntime(identifier, VdtSimpleFlight, heading_deg=271.0, home=(37.51, 127.07, 30.0))
    try:
        first = runtime.observe()
        assert first["grounded"] and first["altitude_m"] == 0.0 and first["heading_deg"] == pytest.approx(271.0, abs=0.2)
        assert -first["sensors"]["imu"]["specific_force_mps2"][2] / 9.80665 == pytest.approx(1.0, abs=0.02)
        # The same shape as the earlier runtime's observation: every flight layer reads it.
        from engine.runtime.vdt_kp2 import Kp2Runtime
        reference = Kp2Runtime(identifier, VdtSimpleFlight)
        try:
            assert keys(reference.observe()) <= keys(first) | {"vdt.drives"}
        finally:
            reference.close()
        state = first
        for k in range(int(25 / 0.04)):
            state = runtime.step(0.0, 0.0, 2.0 if k * 0.04 < 8 else 0.0, 0.0, 0.04)
        assert not state["grounded"] and 14.0 < state["altitude_m"] < 18.0 and abs(state["climb_mps"]) < 0.05
        assert abs(state["north_m"]) < 0.5 and abs(state["east_m"]) < 0.5 and abs(state["roll_deg"]) < 0.5
        for drive in state["vdt"]["drives"]:
            assert drive["rpm"] == pytest.approx(drive["target_rpm"], rel=0.01)
            assert drive["thrust_n"] == pytest.approx(drive["target_thrust_n"], rel=0.03)
            assert 0.3 < drive["duty"] < 0.98 and not drive["limited"]
        weight = runtime.model.mass * 9.80665
        assert sum(d["thrust_n"] for d in state["vdt"]["drives"]) == pytest.approx(weight, rel=0.02)
        assert 0 < state["vdt"]["battery"]["soc_pct"] < 100 and state["vdt"]["battery"]["power_w"] > 0
    finally:
        runtime.close()


def test_live_pack_limit_respects_voltage_reserve_and_pack_current():
    runtime = DeliveryRuntime("kp2c_v21", VdtSimpleFlight)
    try:
        battery = runtime.plant.fdm.vars["battery"]
        pack = runtime.observe()["vdt"]["battery"]
        amps = runtime.max_c_rate * pack["capacity_ah"]
        drop = amps * runtime.cell_resistance / battery["effective_total_cell_parallel"]
        assert pack["cell_ocv_v"] - drop > runtime.cutoff_v + runtime.cell_reserve_v
        expected = amps * (pack["cell_ocv_v"] - drop) * battery["total_cell_series"]
        assert pack["discharge_limit_w"] == pytest.approx(expected)
        battery.update(voltage_cell=runtime.cutoff_v + runtime.cell_reserve_v + .002, current_cell=0.)
        limited = runtime._battery()["discharge_limit_w"]
        assert 0 < limited < expected
        battery.update(voltage_cell=runtime.cutoff_v)
        assert runtime._battery()["discharge_limit_w"] == 0
    finally:
        runtime.close()


def test_native_variable_pitch_solver_preserves_every_speed_search():
    import random

    law = VdtSimpleFlight((1., 0., 0., 0., 1., 0., 0., 0., 1.))
    plant = VdtPlant("kp2a_v05", cg="database")
    eps = plant.fdm.aircraft.rotors["rotor1"]["eps"]
    reference, fast = RotorDrive(eps), RotorDrive(eps)
    fast.prepare(law)
    assert fast.solver is not None
    rng = random.Random(1645)
    conditions = [(0., 0., 1.225, 866., 1.), (20., 10., 1.1, 0., 1.), (0., 0., 1.2, 866., 0.)]
    conditions.extend((rng.uniform(0., 140.), rng.uniform(-3., 30.), rng.uniform(.6, 1.3),
                       rng.uniform(50., 1000.), rng.uniform(0., 1.)) for _ in range(512))
    for point in conditions:
        top = reference.max_speed(*point)
        assert fast.max_speed(*point) == top
        maximum = reference.thrust(top, *point[:3])
        for demand in (0., maximum, max(0., maximum * rng.random())):
            assert fast.speed_for(demand, *point[:3], top) == reference.speed_for(demand, *point[:3], top)
    fast.prepare(object())
    assert fast.solver is None
    fixed = RotorDrive(VdtPlant("kp2b_v23").fdm.aircraft.rotors["rotor1"]["eps"])
    fixed.prepare(law)
    assert fixed.solver is None


def test_rotor_capacity_and_demand_share_only_an_identical_operating_point(monkeypatch):
    plant = VdtPlant("kp2a_v05", cg="database", drive_substeps="auto")
    drive = RotorDrive(plant.fdm.aircraft.rotors["rotor1"]["eps"])
    calls = []
    solve = drive.max_speed

    def count(*args):
        calls.append(args)
        return solve(*args)

    monkeypatch.setattr(drive, "max_speed", count)
    point = (4., 12., 1.225, 866., .9)
    limit = drive.capacity(*point)
    drive.demand(limit * .5, *point)
    assert len(calls) == 1
    changed = (*point[:3], 830., .85)
    drive.demand(limit, *changed)
    assert len(calls) == 2 and calls[-1] == changed
    assert drive.target_rps == drive.speed_for(limit, *changed[:3], solve(*changed))


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_gear_settling_and_departure_heading_converge_in_a_crosswind(identifier):
    # The heading latched at lift-off persists for the entire cruise. Even a
    # tenth of a degree at rest can displace the aircraft metres down-track.
    starts = []
    for dt in (.01, .005, .0025):
        runtime = VdtRuntime(identifier, VdtSimpleFlight, dt=dt, wind_ned_mps=(1., -2., 0.))
        try:
            state = runtime.step(0., 0., 2., 0., .2)
            starts.append((state["vdt"]["control"]["heading_ref_deg"], state["heading_deg"], state["altitude_m"]))
        finally:
            runtime.close()
    for start in starts[:-1]:
        assert start == pytest.approx(starts[-1], abs=.001)


def test_large_aircraft_loads_the_wing_without_repeated_nacelle_reversals():
    runtime = VdtRuntime("kp2a_v04", VdtSimpleFlight, wind_ned_mps=(1., -2., 0.))
    try:
        runtime.step(0., 0., 2., 0., 19.2)
        hover = runtime.step(0., 0., 0., 0., .64)
        runtime.set_cruise(True)
        backtrack = peak_error = last = 0.
        for _ in range(264):
            state = runtime.step(0., 0., 0., 0., .16)
            angle = .5 * sum(state["vdt"]["tilt_from_vertical_deg"])
            backtrack += max(0., last - angle)
            peak_error = max(peak_error, abs(state["altitude_m"] - hover["altitude_m"]))
            last = angle
        # Count the total path flown back toward vertical, including partial
        # reversals. Merely reaching 90 degrees once did not catch this.
        assert backtrack < 3.
        assert last > 89.9 and state["airspeed_mps"] >= .92 * runtime.model.profile["cruise_mps"]
        assert peak_error < 1.5
    finally:
        runtime.close()


def test_a_light_aircraft_stands_still_on_its_pad():
    # KP-2B's stiff gear rocked it on the pad at 10 ms until steps near the ground were split.
    runtime = VdtRuntime("kp2c_v21", VdtSimpleFlight)
    try:
        assert runtime.plant.ground_substeps > 1
        rates = []
        for _ in range(50):
            rates.append(max(map(abs, runtime.step(0.0, 0.0, 0.0, 0.0, 0.04)["vdt"]["rates_deg_s"])))
        assert max(rates) < 0.1
    finally:
        runtime.close()


def test_light_aircraft_does_not_drive_its_ailerons_between_stops_in_a_steady_headwind():
    aircraft = VdtRuntime("kp2c_v21", VdtSimpleFlight, heading_deg=270, wind_ned_mps=(0., 15., 0.))
    try:
        for i in range(60):
            state = aircraft.step(0., 0., 0., 0., .04)
            assert state["grounded"] and max(state["rotors_rpm"]) == 0.
            if i > 20:
                assert abs(state["vdt"]["rates_deg_s"][0]) < 1.
                assert abs(state["vdt"]["surface_deg"][0]) < 2.
    finally:
        aircraft.close()


def test_light_aircraft_transfers_weight_to_the_gear_against_wind_drag_at_touchdown():
    aircraft = VdtRuntime("kp2c_v21", VdtSimpleFlight, heading_deg=270, wind_ned_mps=(0., 15., 0.))
    try:
        state = aircraft.step(0., 0., 1., 0., 12.)
        assert not state["grounded"]
        for _ in range(500):
            descent = -max(.22, min(1.25, state["altitude_m"] * .75))
            state = aircraft.step(0., 0., descent, 0., .04)
            if state["grounded"]:
                break
        assert state["grounded"]
        contact = state["east_m"]
        for _ in range(50):
            state = aircraft.step(0., 0., 0., 0., .2)
            assert abs(state["east_m"] - contact) < .6
        assert state["grounded"] and abs(state["east_mps"]) < .1
    finally:
        aircraft.close()


def test_the_plant_profile_keeps_the_wing_borne_speed_above_what_the_delivered_wing_needs():
    # aerodt_control.json: KP-2A flies the small aircraft's aerodynamic tables in this delivery, so it is fully
    # converted from a higher speed than its JSBSim model. A delivery with other tables must be checked against it.
    for identifier in AIRCRAFT:
        plant = VdtPlant(vdt_aircraft(identifier), cg="database")
        law = VdtDefinition(identifier, plant)
        most = max(law.tables["CL"](alpha) for alpha in range(0, 21))
        stall = sqrt(2 * law.mass * 9.80665 / (1.225 * law.area * most))
        assert law.profile["full_tilt_mps"] > 1.05 * stall, (identifier, stall)
    assert profile("kp2a_v04")["full_tilt_mps"] == 48 and profile("kp2a_v04")["route_turn_accel_mps2"] == 4.0
    assert profile("kp2c_v21")["landing_alignment_wind_mps"] == 2.5
    assert all(profile(identifier)["hover_wind_off_nose_limit_deg"] == 60 for identifier in AIRCRAFT)


def test_a_configured_aircraft_is_refused_on_the_delivered_plant():
    assert setup_refusal(None, "kp2a_v04") is None
    assert setup_refusal(dict(field_edits=[], cell_edits=[], imported=False, aero_source="kp2a_v04"), "kp2a_v04") is None
    assert setup_refusal(dict(field_edits=[{"field": "mass"}]), "kp2a_v04")
    assert setup_refusal(dict(aero_source="kp2c_v21"), "kp2a_v04")
    assert setup_refusal(dict(imported=True), "kp2c_v21")


def fly_test(identifier, wind=None, plan=None):
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import make_flight, twin_catalog, vertiport_files
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import MAX_FLIGHT_S, check_plan
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_record import FlightRecord
    from solutions.aam.aircraft_analysis.vehicle_twin.seoul_site import TEST_DESTINATIONS, cached_site
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind
    from models.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES
    workspace = ROOT / "data/workspace"
    catalog = twin_catalog(ROOT, workspace)
    model = next(m for m in catalog["models"] if m["id"] == identifier)
    site = cached_site(vertiport_files(ROOT, workspace), TEST_DESTINATIONS[identifier][0])
    flight = make_flight(site, model, PACKAGE, wind=check_wind(wind), plan=check_plan(PROFILES[identifier], TRANSITION_MODES, plan or {}),
                         powertrain="vdt_dynamic")
    record = FlightRecord(flight.profile["mass_kg"])
    try:
        flight.step(0.04)
        flight.action("takeoff")
        state = flight.snapshot()
        while state["time_s"] < MAX_FLIGHT_S and state["mission"]["test_phase"] not in ("complete", "failed"):
            state = flight.step(0.04)
            record.sample(state)
        return record.result(state), flight.wind_departure
    finally:
        flight.close()


@pytest.mark.parametrize("identifier", AIRCRAFT)
def test_the_automatic_test_flies_pad_to_pad(identifier):
    result, _ = fly_test(identifier)
    figures = {m["id"]: m["value"] for m in result["metrics"]}
    assert result["outcome"] == "passed", (result.get("failure"), result.get("failed_stage"))
    assert figures["pad_error_m"] < 1.0 and figures["pad_overshoot_m"] < 10.0
    assert figures["building_clearance_m"] >= 25.0
    assert figures["conversion_height_error_m"] < 8.0


@pytest.mark.parametrize("model,method", [
    ("kp2a_v04", "path"), ("kp2a_v04", "attitude"), ("kp2a_v04", "staged"), ("kp2c_v21", "path")])
def test_reconversion_keeps_clear_of_the_pad_far_edge(model, method):
    result, _ = fly_test(model, plan={"return_method": method})
    figures = {m["id"]: m["value"] for m in result["metrics"]}
    assert result["outcome"] == "passed", (result.get("failure"), result.get("failed_stage"))
    assert figures["pad_overshoot_m"] < 5. and figures["pad_error_m"] < 1.
    assert figures["building_clearance_m"] >= 25.


@pytest.mark.parametrize("model,plan,wind", [
    ("kp2c_v21", {"departure_procedure": "T4"}, None),
    ("kp2c_v21", {}, dict(speed_mps=15, from_deg=270, kind="steady")),
    ("kp2a_v04", {}, dict(speed_mps=6, from_deg=180, kind="steady")),
])
def test_terminal_deceleration_stays_inside_the_pad_after_a_turn_or_rotor_descent(model, plan, wind):
    result, _ = fly_test(model, wind=wind, plan=plan)
    figures = {m["id"]: m["value"] for m in result["metrics"]}
    assert result["outcome"] == "passed", (result.get("failure"), result.get("failed_stage"))
    assert figures["pad_overshoot_m"] < 5. and figures["pad_error_m"] < 1.
    assert figures["building_clearance_m"] >= 25.


def test_the_small_aircraft_hovers_into_a_wind_from_behind_its_beam():
    # An east wind is 97 deg off KP-2C's first leg. On this plant the air from behind the beam yaws the aircraft away
    # from it, and turned to the leg it spun in the departure hover; it now departs nose into the wind.
    result, upwind = fly_test("kp2c_v21", dict(speed_mps=6, from_deg=90, kind="steady"))
    figures = {m["id"]: m["value"] for m in result["metrics"]}
    assert upwind and result["outcome"] == "passed", (result.get("failure"), result.get("failed_stage"))
    assert figures["pad_error_m"] < 1.0 and figures["building_clearance_m"] >= 25.0


def test_veering_headwind_departure_recovers_hover_before_conversion():
    from models.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import check_plan
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import make_flight, twin_catalog
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind

    catalog = twin_catalog(ROOT, ROOT / "data/workspace")
    model = next(m for m in catalog["models"] if m["id"] == "kp2c_v21")
    plan = check_plan(PROFILES[model["id"]], TRANSITION_MODES, {})
    flight = make_flight(catalog["site"], model, PACKAGE, plan=plan, powertrain="vdt_dynamic",
                         wind=check_wind(dict(speed_mps=15, from_deg=270, kind="veer")))
    try:
        flight.step(.04)
        flight.action("takeoff")
        for _ in range(2500):
            state = flight.step(.04)
            if state["mission"]["test_phase"] in ("conversion", "failed"):
                break
        assert state["mission"]["test_phase"] == "conversion" and flight.wind_departure
        assert state["north_mps"]**2 + state["east_mps"]**2 < .5**2
        assert abs(state["altitude_m"] - flight.start_height) < .55
        for _ in range(750):
            state = flight.step(.04)
            if state["mission"]["test_phase"] == "route_cruise":
                break
        assert state["mission"]["test_phase"] == "route_cruise"
        assert state["airspeed_mps"] > .92 * flight.cruise_mps()
        flight.approach_gust_mps = 16.
        assert flight.approach_in_gust() == min(flight.approach_speed_mps, flight.runtime.controller.cfg("full_tilt_mps"))
    finally:
        flight.close()


def test_gust_trim_preserves_manual_priority_and_the_climb_and_lift_guards():
    aircraft = VdtRuntime("kp2c_v21", VdtSimpleFlight)
    try:
        controller = aircraft.controller
        controller.wind_tilt_deg = 16.
        assert controller._tilt_reference(1., 21., 0., 0., 0.)[0] == 16.
        assert controller._tilt_reference(1., 21., -1., 0., 0.) == (8., "sink_rate")
        controller.manual_tilt = 0.
        assert controller._tilt_reference(1., 21., 0., 0., 0.)[0] == 0.
    finally:
        aircraft.close()


def test_veering_gust_trim_returns_over_pad_before_descending_and_parks():
    result, upwind = fly_test("kp2c_v21", dict(speed_mps=15, from_deg=270, kind="veer"))
    assert upwind and result["outcome"] == "passed", (result.get("failure"), result.get("failed_stage"))
    figures = {item["id"]: item["value"] for item in result["metrics"]}
    assert figures["pad_error_m"] < 1. and figures["building_clearance_m"] >= 25.
    stages = {stage["id"]: stage for stage in result["stages"]}
    assert stages["arrive_wait"]["end_s"] - stages["arrive_wait"]["start_s"] >= 9.99
    landed = [row for row in result["rows"] if stages["land"]["start_s"] <= row[0] < stages["arrive_wait"]["start_s"]]
    tilt = result["columns"].index("tilt_left_deg")
    assert 5. < max(row[tilt] for row in landed) <= 16.1
    assert landed[-1][tilt] < 1.


def test_approach_reserves_room_after_the_last_turn_for_the_selected_return():
    from models.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES
    from solutions.aam.aircraft_analysis.vehicle_twin.flight_profile import check_plan
    from solutions.aam.aircraft_analysis.vehicle_twin.flights import make_flight, twin_catalog
    from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind

    site_models = twin_catalog(ROOT, ROOT / "data/workspace")
    model = next(m for m in site_models["models"] if m["id"] == "kp2a_v04")
    plan = check_plan(PROFILES[model["id"]], TRANSITION_MODES, dict(return_method="path"))
    flight = make_flight(site_models["site"], model, PACKAGE, plan=plan, wind=check_wind(), powertrain="vdt_dynamic")
    try:
        assert flight.braking_distance(flight.approach_speed_mps, "path") <= flight.leg_lengths[-1]
        for mode in TRANSITION_MODES:
            speed = flight.final_airspeed(mode)
            assert 0 < speed <= flight.nominal_approach_mps
            assert flight.braking_distance(speed, mode) <= flight.leg_lengths[-1]
        assert flight.path_offset(5000.) == flight.transition.tuning["path_height_m"]
        assert flight.path_offset(2.) == pytest.approx(2. * flight.transition.tuning["path_slope"])
        assert flight.path_offset(0.) == 0
        # Near the bend, distance alone must never cut across the final approach.
        flight.mission_index = len(flight.scenario["waypoints"]) - 2
        pad = flight.scenario["waypoints"][-1]
        n, e = flight.final_north, flight.final_east
        state = dict(north_m=pad["north_m"] - 1200. * n, east_m=pad["east_m"] - 1200. * e,
                     north_mps=50. * n, east_mps=50. * e)
        flight.runtime.base_wind = (6. * n, 6. * e, 0.)
        assert flight.capturing_final(state, 50., 15., "path")
        assert not flight.capturing_final(state, 50., 200., "path")
        assert not flight.capturing_final(dict(state, north_mps=50.*e, east_mps=-50.*n), 50., 15., "path")
        assert not flight.capturing_final(dict(state, north_m=state["north_m"] + 100.*e,
                                               east_m=state["east_m"] - 100.*n), 50., 15., "path")
        flight.brake_from_m = 2000.
        assert not flight.capturing_final(state, 50., 15., "path")
    finally:
        flight.close()
