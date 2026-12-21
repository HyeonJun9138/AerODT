"""The VoloCity on the Python multirotor plant, flown by AeroDT's multirotor law through its DroneSim-shaped runtime.

The package adds up and is current; the rotor model and the allocation do what they say; and the aircraft hovers
with its thrust on its weight, climbs, descends and lands, answers velocity, climb and heading steps, cruises at
25 m/s and holds its top speed with power to spare, rides out 9 m/s gusts, keeps flying on seventeen rotors after
any one fails (in hover, in cruise and at the 2024 maximum mass), flies the published range on its battery, and runs
more than ten times faster than real time in one process.
"""

from math import atan, cos, degrees, hypot, pi
from pathlib import Path
import sys
import time

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "project_support/tools"))

import digital_twin.dynamics as dynamics  # noqa: E402
from digital_twin.dynamics.multirotor import MultirotorPlant, load  # noqa: E402
from digital_twin.dynamics.multirotor.battery import Battery  # noqa: E402
from digital_twin.dynamics.multirotor.performance import energy_range  # noqa: E402
from digital_twin.dynamics.multirotor.runtime import MultirotorRuntime  # noqa: E402
from digital_twin.dynamics.plant import Plant  # noqa: E402
from digital_twin.simulation.control.simple_flight.multirotor_controller import AttitudeLaw  # noqa: E402
from digital_twin.simulation.control.simple_flight.wls_allocation import allocate  # noqa: E402
import volocity_package  # noqa: E402

G = 9.80665
STEP = 0.1  # what DroneSim's flight layer hands the runtime at a time


def fly(runtime, command, seconds, *, every=STEP, each=None):
    out = []
    for k in range(round(seconds / every)):
        if each:
            each(runtime, k * every)
        out.append(runtime.step(*command, every))
    return out


def airborne(**kw):
    return MultirotorRuntime("volocity", altitude_m=50.0, **kw)


def tilt(o):
    return max(abs(o["roll_deg"]), abs(o["pitch_deg"]))


@pytest.fixture(scope="module")
def airframe():
    return load("volocity")


@pytest.fixture(scope="module")
def hover():
    runtime = airborne()
    trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 30.0)
    return runtime, trace


@pytest.fixture(scope="module")
def cruise():
    runtime = airborne()
    start = time.process_time()
    trace = fly(runtime, (25.0, 0.0, 0.0, 0.0), 60.0)
    cpu = time.process_time() - start
    trace += fly(runtime, (25.0, 0.0, 0.0, 0.0), 20.0)
    return runtime, trace, cpu


# ---- the package

def test_the_package_adds_up_and_is_current(airframe):
    data = airframe.data
    items = data["mass"]["breakdown"]
    assert sum(e["kg"] for e in items if e.get("payload")) == pytest.approx(data["mass"]["payload_kg"])
    assert sum(e["kg"] for e in items if not e.get("payload")) == pytest.approx(data["mass"]["empty_kg"])
    assert airframe.mass == pytest.approx(900.0)
    assert hypot(*airframe.cg_m[:2]) < 0.05, "the centre of gravity sits on the rotor array's axis"
    inertia = airframe.inertia
    assert np.allclose(inertia, inertia.T) and np.all(np.linalg.eigvalsh(inertia) > 0)
    assert 1500 < inertia[0, 0] < 4000 and 1500 < inertia[1, 1] < 4000 and inertia[2, 2] > inertia[0, 0]
    # Eighteen rotors, nine each way, within the 11.3 m rim; discs at one height do not touch.
    spec = volocity_package.SPEC
    import json
    shared = json.loads(spec.read_text(encoding="utf-8"))
    assert airframe.rotor_count == shared["geometry"]["rotor_count"] == 18
    assert list(airframe.spin).count(1.0) == list(airframe.spin).count(-1.0) == 9
    hubs = airframe.hubs
    radius = airframe.rotors.radius
    assert radius * 2 == pytest.approx(shared["geometry"]["rotor_diameter_m"])
    assert np.max(np.hypot(hubs[:, 0] + 0 * airframe.cg_m[0], hubs[:, 1])) + radius <= (
        shared["geometry"]["overall_diameter_including_rotors_m"] / 2 + 0.05)
    for i in range(18):
        for j in range(i):
            if abs(hubs[i, 2] - hubs[j, 2]) < 0.05:
                assert hypot(*(hubs[i, :2] - hubs[j, :2])) >= 2 * radius - 1e-6
    assert airframe.battery()["nominal_kwh"] == 75.0
    assert Battery(**airframe.battery()).nominal_kwh() == pytest.approx(75.0, abs=0.01)
    # The numbers the package keeps are those its inputs give.
    text = (volocity_package.PACKAGE / "airframe.json").read_text(encoding="utf-8")
    profile = json.loads((volocity_package.PACKAGE / "profile.json").read_text(encoding="utf-8"))
    assert volocity_package.current(json.loads(text), profile, shared) == text


def test_one_rotor_model_gives_thrust_from_speed_and_speed_from_thrust(airframe):
    rotors = airframe.rotors
    n = 6
    thrust = np.linspace(100.0, 800.0, n)
    for axial, edge in ((0.0, 0.0), (3.0, 0.0), (-2.0, 0.0), (2.5, 25.0), (0.0, 9.0)):
        speed = rotors.speed_for(thrust, np.full(n, axial), np.full(n, edge), 1.225)
        again = rotors.loads(speed, np.full(n, axial), np.full(n, edge), 1.225)[0]
        assert np.allclose(again, thrust, rtol=1e-9)
    omega = np.array([60.0, 90.0, 120.0])
    static = rotors.loads(omega, np.zeros(3), np.zeros(3), 1.225)[0]
    assert np.allclose(static / omega**2, static[0] / omega[0] ** 2), "static thrust goes with speed squared"
    hover = airframe.hover_speed()
    at = lambda axial, edge: float(rotors.loads(np.array([hover]), np.array([axial]), np.array([edge]), 1.225)[0][0])
    assert at(3.0, 0.0) < at(0.0, 0.0) < at(-2.0, 0.0), "air through the disc from above unloads a fixed pitch"
    # Air across the disc only adds the blade's edgewise dynamic pressure (1/3 + mu^2/2): a little more thrust at the
    # same speed in cruise, never less (the VDT plant's full-airspeed inflow took 28 % away at 22 m/s).
    assert 0.0 <= at(0.0, 25.0) / at(0.0, 0.0) - 1.0 < 0.15, "air across the disc changes little"


def test_the_attitude_law_is_simpleflights(airframe):
    law = AttitudeLaw(tuple(airframe.inertia.ravel()))
    try:
        from communication.python.vdt_control import VdtSimpleFlight
        native = VdtSimpleFlight(tuple(airframe.inertia.ravel()))
    except OSError:
        pytest.skip("aerodt_vdt_control 라이브러리가 없습니다.")
    rng = np.random.default_rng(7)
    for _ in range(50):
        args = (tuple(rng.normal(0, 0.4, 3)), tuple(rng.normal(0, 0.3, 3)), tuple(rng.normal(0, 0.3, 3)),
                tuple(rng.uniform(0.5, 4.0, 2)) + (float(rng.uniform(0.5, 1.2)),))
        assert np.allclose(law.torque(*args), native.torque(*args), rtol=1e-12, atol=1e-9)


def test_the_allocation_gives_the_wrench_within_each_rotors_bounds(airframe):
    moment = np.cross(airframe.hubs, airframe.axes)
    effect = np.vstack([airframe.axes[:, 2], ((moment - (airframe.spin * 0.12)[:, None] * airframe.axes).T
                                              / np.array([[3.0], [3.0], [0.12]]))])
    weight = airframe.weight
    lower, upper = np.full(18, 50.0), np.full(18, 850.0)
    weights = np.array([1, 1, 1, 0.01])
    request = np.array([-weight, 300.0 / 3, -200.0 / 3, 40.0 / 0.12])
    u, _, solved = allocate(effect, request, lower, upper, np.full(18, weight / 18), wrench_weights=weights, gamma=1e6)
    assert solved and np.allclose(effect @ u, request, rtol=2e-3, atol=0.05) and np.all((u >= lower) & (u <= upper))
    # A failed rotor gives nothing; the other seventeen still give the wrench.
    lower[4] = upper[4] = 0.0
    u, _, solved = allocate(effect, request, lower, upper, np.full(18, weight / 17), wrench_weights=weights, gamma=1e6)
    assert solved and u[4] == 0.0 and np.allclose(effect @ u, request, rtol=2e-3, atol=0.05)
    # Asked for more than the rotors have, yaw gives way first.
    upper = np.full(18, 560.0)
    request = np.array([-weight * 1.02, 0.0, 0.0, 3000.0 / 0.12])
    u, _, _ = allocate(effect, request, np.full(18, 50.0), upper, np.full(18, weight / 18), wrench_weights=weights,
                       gamma=1e6)
    achieved = effect @ u
    assert abs(achieved[0] - request[0]) < 0.01 * weight and abs(achieved[1]) < 1.0 and abs(achieved[2]) < 1.0
    assert achieved[3] < request[3]


# ---- flight

def test_it_hovers_with_its_thrust_on_its_weight(hover, airframe):
    runtime, trace = hover
    last = trace[-100:]
    assert max(abs(o["altitude_m"] - 50.0) for o in trace) < 0.05
    assert max(tilt(o) for o in trace) < 0.1 and max(hypot(o["north_m"], o["east_m"]) for o in trace) < 0.05
    m = last[-1]["multirotor"]
    thrust = np.array(m["rotors"]["thrust_n"])
    download = airframe.download_share
    assert thrust.sum() * (1.0 - download) == pytest.approx(airframe.weight, rel=0.005)
    assert thrust.sum() == pytest.approx(airframe.weight, rel=0.05)
    assert np.allclose(thrust, airframe.weight / 18 / (1.0 - download), rtol=0.02)
    top = float(airframe.motors.top_speed(m["battery"]["voltage_v"], airframe.aero_torque_coefficient()))
    rpm = np.array(m["rotors"]["rpm"])
    assert np.all(rpm < top * 30 / pi) and np.all(rpm > 0.3 * airframe.hover_speed() * 30 / pi)
    assert np.mean(rpm) == pytest.approx(airframe.data["derived"]["hover_rpm"], abs=3)
    power = np.mean([o["multirotor"]["power_w"] for o in last])
    assert 90e3 < power < 150e3


def test_it_takes_off_climbs_descends_and_lands():
    import json
    runtime = MultirotorRuntime("volocity")
    first = runtime.observe()
    assert first["grounded"] and first["altitude_m"] == 0.0 and max(first["rotors_rpm"]) == 0.0
    trace = fly(runtime, (0.0, 0.0, 2.5, 0.0), 20.0)
    lift = next(o["time_s"] for o in trace if not o["grounded"])
    assert lift < 3.0
    # The browser reads every observation as JSON: through liftoff it must hold no numpy bool or integer.
    for o in [first, *trace[:40]]:
        json.dumps(o, allow_nan=False)
    assert all(abs(o["climb_mps"] - 2.5) < 0.05 for o in trace[-50:])
    trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 10.0)
    assert abs(trace[-1]["climb_mps"]) < 0.02
    trace = fly(runtime, (0.0, 0.0, -2.0, 0.0), 15.0)
    assert all(abs(o["climb_mps"] + 2.0) < 0.05 for o in trace[-50:])
    # Down to the pad as DroneSim's flight layer lands: slower near the ground.
    o = trace[-1]
    for _ in range(1200):
        o = runtime.step(0.0, 0.0, -max(0.38, min(2.0, 0.38 + o["altitude_m"] * 0.85)), 0.0, STEP)
        if o["grounded"]:
            break
    assert o["grounded"] and o["altitude_m"] == 0.0
    trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 10.0)
    assert all(o["grounded"] and o["altitude_m"] == 0.0 for o in trace)
    for o in trace[:20]:
        json.dumps(o, allow_nan=False)
    assert max(trace[-1]["multirotor"]["rotors"]["target_rpm"]) == 0.0
    assert max(trace[-1]["rotors_rpm"]) < 0.3 * max(trace[0]["rotors_rpm"]), "the rotors run down on the ground"
    assert hypot(trace[-1]["north_m"], trace[-1]["east_m"]) < 0.5


def test_it_answers_velocity_climb_and_heading_steps():
    runtime = airborne()
    fly(runtime, (0.0, 0.0, 0.0, 0.0), 3.0)
    trace = fly(runtime, (10.0, 0.0, 0.0, 0.0), 25.0)
    speed = np.array([o["north_mps"] for o in trace])
    assert speed.max() < 10.0 * 1.05 and abs(speed[-1] - 10.0) < 0.05
    assert next(i for i, v in enumerate(speed) if v >= 9.0) * STEP < 10.0
    assert max(abs(o["altitude_m"] - 50.0) for o in trace) < 0.2
    trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 20.0)
    assert min(o["north_mps"] for o in trace) > -0.5 and abs(trace[-1]["north_mps"]) < 0.05
    runtime = airborne()
    fly(runtime, (0.0, 0.0, 0.0, 0.0), 3.0)
    trace = fly(runtime, (0.0, 0.0, 2.5, 0.0), 12.0)
    climb = np.array([o["climb_mps"] for o in trace])
    assert climb.max() < 2.5 * 1.05 and abs(climb[-1] - 2.5) < 0.02
    runtime = airborne()
    fly(runtime, (0.0, 0.0, 0.0, 0.0), 3.0)
    trace = fly(runtime, (0.0, 0.0, 0.0, 15.0), 6.0) + fly(runtime, (0.0, 0.0, 0.0, 0.0), 20.0)
    heading = np.array([o["heading_deg"] for o in trace])
    assert heading.max() < 90.0 + 3.0 and abs(heading[-1] - 90.0) < 0.5
    assert max(hypot(o["north_m"], o["east_m"]) for o in trace) < 0.3


def test_it_cruises_level_at_25_mps(cruise, airframe):
    runtime, trace, _ = cruise
    steady = trace[-200:]
    assert all(abs(o["north_mps"] - 25.0) < 0.05 for o in steady)
    assert max(o["altitude_m"] for o in steady) - min(o["altitude_m"] for o in steady) < 0.2
    assert max(abs(o["altitude_m"] - 50.0) for o in trace) < 0.5
    # Level flight: the rotors tilt the aircraft until their thrust balances the airframe's drag.
    drag = 0.5 * 1.225 * 25.0**2 * airframe.drag_area_m2[0]
    expected = -degrees(atan(drag / airframe.weight))
    assert np.mean([o["pitch_deg"] for o in steady]) == pytest.approx(expected, abs=0.4)
    power = np.mean([o["multirotor"]["power_w"] for o in steady])
    assert 105e3 < power < 160e3


def test_it_holds_its_top_speed_with_power_to_spare(airframe):
    installed = airframe.rotor_count * float(airframe.motors.bus_power(
        np.array([airframe.motors.top_speed(airframe.bus_voltage(0.9), airframe.aero_torque_coefficient())]),
        np.array([airframe.motors.peak]))[0])
    powers = {}
    for limit in (27.8, 30.6):  # 2024 maximum, 2019 calculated maximum
        runtime = airborne()
        runtime.controller.limits["max_airspeed_mps"] = limit
        trace = fly(runtime, (40.0, 0.0, 0.0, 0.0), 70.0)
        steady = trace[-100:]
        assert all(abs(o["airspeed_mps"] - limit) < 0.1 for o in steady)
        assert max(o["altitude_m"] for o in steady) - min(o["altitude_m"] for o in steady) < 0.2
        powers[limit] = np.mean([o["multirotor"]["power_w"] for o in steady])
        top = max(steady[-1]["multirotor"]["rotors"]["thrust_n"])
        assert top < 0.75 * airframe.data["derived"]["max_thrust_per_rotor_n"]
        assert steady[-1]["multirotor"]["control"]["saturated"] == 0
    # Faster costs more; at the 2019 calculated top speed the draw is still under two thirds of what the motors give
    # at peak torque, and at the 2024 top speed there is power left to climb at 2.5 m/s.
    assert 120e3 < powers[27.8] < powers[30.6] < 0.65 * installed
    assert powers[27.8] + airframe.weight * 2.5 / 0.85 < installed


def test_it_rides_out_a_9_mps_gust():
    for shape in ("one_minus_cosine", "sustained"):
        for direction in ((1.0, 0.0), (0.0, 1.0)):
            runtime = airborne()
            fly(runtime, (0.0, 0.0, 0.0, 0.0), 3.0)

            def gust(rt, t):
                speed = (4.5 * (1.0 - cos(2 * pi * t / 4.0)) if t < 4.0 else 0.0) if shape != "sustained" \
                    else 9.0 * min(1.0, t)
                rt.set_wind((direction[0] * speed, direction[1] * speed, 0.0))

            trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 30.0, each=gust)
            assert max(hypot(o["north_m"], o["east_m"]) for o in trace) < 2.0
            assert max(tilt(o) for o in trace) < 5.0 and max(abs(o["altitude_m"] - 50.0) for o in trace) < 0.5
            assert hypot(trace[-1]["north_m"], trace[-1]["east_m"]) < 0.3
            assert max(o["multirotor"]["control"]["saturated"] for o in trace) == 0
    # In cruise, head-on and from the side.
    for direction in ((-1.0, 0.0), (0.0, 1.0)):
        runtime = airborne()
        fly(runtime, (25.0, 0.0, 0.0, 0.0), 30.0)

        def gust(rt, t):
            speed = 4.5 * (1.0 - cos(2 * pi * t / 4.0)) if t < 4.0 else 0.0
            rt.set_wind((direction[0] * speed, direction[1] * speed, 0.0))

        trace = fly(runtime, (25.0, 0.0, 0.0, 0.0), 20.0, each=gust)
        assert max(abs(o["altitude_m"] - 50.0) for o in trace) < 0.5
        assert max(abs(o["roll_deg"]) for o in trace) < 10.0 and min(o["pitch_deg"] for o in trace) > -20.0
        assert abs(trace[-1]["north_mps"] - 25.0) < 0.3 and abs(trace[-1]["east_m"]) < 2.0


def test_its_wind_is_a_base_and_a_profile_as_the_vdt_flights_have_it():
    from digital_twin.runtime.vdt_kp2 import wind_at
    with pytest.raises(ValueError):
        MultirotorRuntime("volocity", wind_profile="turbulence")
    runtime = airborne(wind_ned_mps=(0.0, 9.0, 0.0), wind_profile="gust")
    assert runtime.wind_ned_mps == (0.0, 9.0, 0.0) and runtime.wind_profile == "gust"
    # Four seconds of the base wind, then four to the gust's peak: 1.5 times the base at ten seconds.
    trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 10.0)
    wind = trace[-1]["multirotor"]["wind"]
    assert wind["kind"] == "gust" and wind["base_ned_mps"] == [0.0, 9.0, 0.0]
    assert wind["ned_mps"][1] == pytest.approx(wind_at((0.0, 9.0, 0.0), "gust", 10.0)[1], abs=0.05) == pytest.approx(13.5, abs=0.05)
    assert max(abs(o["altitude_m"] - 50.0) for o in trace) < 0.5 and max(hypot(o["north_m"], o["east_m"]) for o in trace) < 2.0
    runtime.set_wind((3.0, 0.0, 0.0))  # a new base, the gusts kept
    assert runtime.wind_ned_mps == (3.0, 0.0, 0.0) and runtime.wind_profile == "gust"
    runtime.change_wind((0.0, -6.0, 0.0), "veer")
    assert runtime.observe()["multirotor"]["wind"]["kind"] == "veer"
    with pytest.raises(ValueError):
        runtime.change_wind((0.0, 0.0, 0.0), "turbulence")
    trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 12.0)
    assert trace[-1]["multirotor"]["wind"]["ned_mps"][2] != 0.0, "veering gusts bring up and down drafts"


@pytest.mark.parametrize("rotor", range(18))
def test_it_keeps_hovering_on_seventeen_rotors(rotor, airframe):
    runtime = airborne()
    fly(runtime, (0.0, 0.0, 0.0, 0.0), 2.0)
    runtime.set_failed_rotors([rotor])
    trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 8.0, every=0.05)
    assert max(tilt(o) for o in trace) < 5.0
    assert min(o["altitude_m"] for o in trace) > 50.0 - 0.3
    assert max(hypot(o["north_m"], o["east_m"]) for o in trace) < 1.0
    last = trace[-1]["multirotor"]
    thrust = np.array(last["rotors"]["thrust_n"])
    # Its motor stopped and reported, the rotor is asked for nothing and runs down on its own drag.
    assert last["rotors"]["target_rpm"][rotor] == 0.0 and last["control"]["known_failed"] == [rotor]
    assert thrust[rotor] < 0.05 * airframe.weight / 18 and last["rotors"]["rpm"][rotor] < 0.25 * airframe.data["derived"]["hover_rpm"]
    assert thrust.max() < airframe.data["derived"]["max_thrust_per_rotor_n"]
    assert thrust.sum() * (1.0 - airframe.download_share) == pytest.approx(airframe.weight, rel=0.01)


@pytest.mark.parametrize("rotor", (0, 3, 6, 12))
def test_it_keeps_cruising_on_seventeen_rotors(rotor):
    runtime = airborne()
    fly(runtime, (25.0, 0.0, 0.0, 0.0), 30.0)
    before = runtime.observe()
    runtime.set_failed_rotors([rotor])
    trace = fly(runtime, (25.0, 0.0, 0.0, 0.0), 10.0, every=0.05)
    assert max(max(abs(o["roll_deg"] - before["roll_deg"]), abs(o["pitch_deg"] - before["pitch_deg"]))
               for o in trace) < 5.0
    assert min(o["altitude_m"] for o in trace) > before["altitude_m"] - 0.5
    assert all(abs(o["north_mps"] - 25.0) < 0.5 for o in trace)
    assert trace[-1]["multirotor"]["control"]["saturated"] == 0


@pytest.mark.parametrize("speed", (0.0, 25.0))
@pytest.mark.parametrize("rotor", (0, 3, 12))
def test_it_keeps_flying_when_a_rotor_stops_at_once(rotor, speed):
    """A seized bearing or a lost blade: the thrust is gone in an instant and the spin's momentum kicks the body."""
    runtime = airborne()
    fly(runtime, (speed, 0.0, 0.0, 0.0), 30.0 if speed else 3.0)
    before = runtime.observe()
    runtime.set_failed_rotors([rotor], seized=True)
    assert runtime.observe()["rotors_rpm"][rotor] == 0.0
    trace = fly(runtime, (speed, 0.0, 0.0, 0.0), 10.0, every=0.02)
    assert max(max(abs(o["roll_deg"] - before["roll_deg"]), abs(o["pitch_deg"] - before["pitch_deg"]))
               for o in trace) < 6.0
    assert min(o["altitude_m"] for o in trace) > before["altitude_m"] - 0.5
    assert max(abs((o["heading_deg"] - before["heading_deg"] + 180.0) % 360.0 - 180.0) for o in trace) < 2.0
    assert all(o["rotors_rpm"][rotor] == 0.0 for o in trace)
    assert abs(trace[-1]["north_mps"] - speed) < 0.1 and abs(trace[-1]["altitude_m"] - before["altitude_m"]) < 0.1


def test_it_keeps_hovering_on_seventeen_rotors_at_the_2024_maximum_mass():
    runtime = airborne(mass_kg=1000.0)
    airframe = runtime.airframe
    fly(runtime, (0.0, 0.0, 0.0, 0.0), 2.0)
    for rotor in (1, 2):  # the outer rotors whose loss loads their neighbours most
        runtime.set_failed_rotors([rotor])
        trace = fly(runtime, (0.0, 0.0, 0.0, 0.0), 8.0, every=0.05)
        assert max(tilt(o) for o in trace) < 5.0 and min(o["altitude_m"] for o in trace) > 50.0 - 0.3
        assert max(trace[-1]["multirotor"]["rotors"]["thrust_n"]) < 0.9 * airframe.data["derived"]["max_thrust_per_rotor_n"]
        runtime.set_failed_rotors([])
        fly(runtime, (0.0, 0.0, 0.0, 0.0), 6.0)


def test_its_battery_flies_the_published_range(hover, cruise):
    hover_runtime, hover_trace = hover
    runtime, trace, _ = cruise
    hover_power = np.mean([o["multirotor"]["power_w"] for o in hover_trace[-100:]])
    cruise_power = np.mean([o["multirotor"]["power_w"] for o in trace[-200:]])
    result = energy_range(runtime.airframe, hover_power, cruise_power)
    assert 20.0 <= result["range_km"] <= 35.0, result
    assert result["range_without_reserve_km"] > result["range_km"]
    # The plant drains its battery as the battery model does at that power.
    plant = runtime.plant
    soc, used = plant.battery.soc, plant.battery.energy_wh
    fly(runtime, (25.0, 0.0, 0.0, 0.0), 30.0)
    model = Battery(**runtime.airframe.battery())
    model.reset(soc)
    for _ in range(30):
        model.draw(cruise_power, 1.0)
    assert soc - plant.battery.soc == pytest.approx(soc - model.soc, rel=0.01)
    assert plant.battery.energy_wh - used == pytest.approx(model.energy_wh, rel=0.01)
    assert trace[-1]["battery_pct"] < 100.0


def test_it_runs_more_than_ten_times_faster_than_real_time(cruise):
    _, _, cpu = cruise
    assert 60.0 / cpu > 10.0, f"{60.0 / cpu:.1f}x"


# ---- what DroneSim reads

def test_the_runtime_answers_as_drone_runtime_does():
    from communication.python.drone_runtime import DroneRuntime
    for name in ("observe", "step", "set_wind", "model_info", "set_cruise", "close", "step_camera_imu"):
        assert callable(getattr(MultirotorRuntime, name)) and callable(getattr(DroneRuntime, name))
    with MultirotorRuntime("volocity", heading_deg=30.0, wind_ned_mps=(2.0, -1.0, 0.0)) as runtime:
        o = runtime.observe()
        native = ("time_s", "north_m", "east_m", "altitude_m", "north_mps", "east_mps", "climb_mps", "heading_deg",
                  "pitch_deg", "roll_deg", "grounded", "rotors_rpm", "flight_regime", "wing_lift_n", "sensors")
        assert set(native) <= set(o) and o["heading_deg"] == pytest.approx(30.0, abs=1e-3)
        assert set(o["sensors"]) == {"imu", "gps", "barometer", "magnetometer", "rangefinder"}
        assert len(o["rotors_rpm"]) == 18 and o["battery_pct"] == pytest.approx(100.0, abs=0.1)
        info = runtime.model_info()
        assert info["model"] == "volocity" and info["powered_rotor_count"] == 18 and info["tilt_count"] == 0
        assert info["step_ns"] == 10_000_000 and info["mass_kg"] == pytest.approx(900.0)
        assert runtime.live_wind and runtime.wind_ned_mps == (2.0, -1.0, 0.0)
        runtime.set_wind((0.0, 3.0, 0.0))
        assert runtime.wind_ned_mps == (0.0, 3.0, 0.0)
        with pytest.raises(ValueError):
            runtime.set_cruise(True)
        assert runtime.set_cruise(False)["grounded"]
        for bad in ((0.0, 0.0, 1.0, 0.0, 31.0), (float("nan"), 0.0, 0.0, 0.0, 0.1), (0.0, 0.0, 0.0, 721.0, 0.1),
                    (90.0, 60.0, 0.0, 0.0, 0.1)):
            with pytest.raises(ValueError):
                runtime.step(*bad)
        o, samples = runtime.step_camera_imu((0.0, 0.0, 2.0, 0.0), 1.0)
        assert len(samples) == 100 and len(samples[0]) == 8 and samples[-1][1] == pytest.approx(o["time_s"])
        assert o["multirotor"]["rotors"]["spin"].count("cw") == 9
    with pytest.raises(RuntimeError):
        runtime.observe()


def test_dronesims_flight_layer_flies_it_as_it_is():
    """DroneSim's own pilot layer (user_application/drone_mission/flight.py) over this runtime, unchanged: take off,
    fly forward on the stick, land."""
    from user_application.drone_mission.flight import DroneFlight
    runtime = MultirotorRuntime("volocity")
    profile = dict(runtime.airframe.profile["drone_sim"])
    site = {"buildings": [], "range_m": 2000.0, "ceiling_m": 120.0}
    flight = DroneFlight(runtime, site, profile, {"id": "free"})
    assert flight.phase == "ready"
    flight.action("takeoff")
    for _ in range(200):
        state = flight.step(STEP)
        if flight.phase == "flying":
            break
    assert flight.phase == "flying" and state["altitude_m"] >= profile["takeoff_height_m"] - 0.5
    flight.set_input({"forward": 1.0, "climb": 0.3})
    for _ in range(200):
        state = flight.step(STEP)
    assert state["north_mps"] > 0.5 * 0.62 * profile["speed_mps"] and state["altitude_m"] > 8.0
    flight.clear_input()
    for _ in range(200):
        state = flight.step(STEP)
    flight.action("land")
    for _ in range(1500):
        state = flight.step(STEP)
        if flight.phase == "ready":
            break
    assert flight.phase == "ready" and state["grounded"] and state["altitude_m"] == 0.0
    assert 90.0 < state["battery_pct"] < 100.0 and len(state["rotors_rpm"]) == 18
    flight.close()


def test_the_catalog_binds_the_volocity_to_this_plant_and_law():
    entry = dynamics.engine("multirotor_python")
    assert entry["contract"] and entry["controllers"] == ["aerodt_multirotor"]
    assert (dynamics.ROOT / dynamics.catalog()["controllers"]["aerodt_multirotor"]["home"]).is_file()
    bound = dynamics.binding("aam.volocity")
    assert bound["engine"] == "multirotor_python" and bound["controller"] == "aerodt_multirotor"
    # The civil resolver flies the VoloCity's every use on this engine (DroneSim AAM practice asks for "single").
    selected = dynamics.resolve_flight("aam", "volocity", use="single")
    assert selected.reference() == {"engine": "multirotor_python", "controller": "aerodt_multirotor", "model": "volocity",
                                     "airframe": "multirotor-18", "rotor_count": 18, "tilt_count": 0, "step_s": 0.01}
    assert {use: ref["engine"] for use, ref in dynamics.uses("volocity").items()} == dict.fromkeys(
        dynamics.catalog()["uses"], "multirotor_python")
    plant = dynamics.plant("multirotor_python", bound["model"])
    assert isinstance(plant, (MultirotorPlant, Plant)) and isinstance(plant, Plant) and plant.dt == bound["step_s"]
    plant.reset(altitude_m=0.0)
    for _ in range(50):
        plant.step({"rotor_speed_radps": np.zeros(18)})
    state = plant.state()
    assert state.on_ground and abs(state.velocity_ned_mps[2]) < 0.01
