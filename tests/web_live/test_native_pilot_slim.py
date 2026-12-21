"""The per-step pilot wrapper reuses its read buffers and a per-route segment table,
and the entry-estimate key keeps each route's geometry walk.

On legacy DLLs every sample and every key must stay exactly what the previous code produced:
same values, same types, same failures, same cache contents in the same order.
The previous code is kept here verbatim as the reference and run side by side
with the current one.
"""
import ctypes as C
import math
import random
import re
from pathlib import Path
from types import SimpleNamespace

import pytest

from communication.python.native_pilot import NativePilot
from models import vehicle_flight_models
from engine.simulation.mission_phases import Phase, Route
from solutions.aam.integrated_operations.mission import scenario_pilots
from solutions.aam.integrated_operations.mission.scenario_pilots import FlightPilot, ScenarioPilots, _segment_table
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries

ROOT = Path(__file__).resolve().parents[2]


def reference_surfaces(native):
    out=(C.c_double*4)()
    reader=native.library.surface_reader
    return tuple(out) if native.handle and reader and reader(native.handle,out,4) else None


def reference_guidance(native):
    if not native.handle:
        raise RuntimeError("pilot is closed")
    if not native.library.terminal_guidance_capable:
        return {"available": False, "reason": "unsupported", "waypoint_index": None,
                "landing_yaw_mutable": None}
    waypoint, mutable = C.c_int(), C.c_int()
    reason = native.library.lib.aerodt_pilot_guidance_status(
        native.handle, C.byref(waypoint), C.byref(mutable))
    if reason is None:
        raise native.library.error()
    return {"available": True, "reason": reason.decode("ascii"),
            "waypoint_index": waypoint.value, "landing_yaw_mutable": bool(mutable.value)}


def reference_advance(self, seconds, hold=None):
    """FlightPilot.advance as it was before the slim wrapper (reads through the reference getters)."""
    if hold is not None:
        self.hold_s += seconds
    s = self.native.advance(seconds, None if hold is None else self.ned(hold))
    if s[0] - self.hold_s > self.timeout:
        raise RuntimeError("조종사가 제한 시간 내 경유점을 획득하지 못했습니다")
    if self.origin[2]-s[3] < self.floor:
        raise RuntimeError("물리 비행이 계획 고도 범위 아래로 이탈했습니다")
    index = self.indices[min(int(s[14]), len(self.indices)-1)]
    if index != self.last_index:
        self.phase_started, self.last_index = s[0], index
    return {"latitude_deg": self.origin[0]+s[1]/111320.0,
            "longitude_deg": self.origin[1]+s[2]/(111320.0*self.cos_lat),
            "altitude_m": self.origin[2]-s[3], "heading_deg": s[7] % 360,
            "pitch_deg": s[8], "roll_deg": s[9], "tilt_deg": s[10],
            "climb_mps": -s[6], "ground_speed_mps": math.hypot(s[4], s[5]),
            "velocity_ned_mps": (s[4], s[5], s[6]),
            "route_target_index": min(int(s[14]), len(self.indices)-1),
            "control_surface_deg": reference_surfaces(self.native) if hasattr(self.native,"control_surfaces") else None,
            "actuator_observation": self.native.actuator_observation() if hasattr(self.native,"actuator_observation") else None,
            "rotor_radps": s[15], "speed_mps": s[12], "grounded": bool(s[13]),
            "north_mps": s[4], "east_mps": s[5],
            "segment_index": self.indices[:int(s[14])].count(index),
            "phase_index": index, "phase_elapsed": s[0]-self.phase_started,
            "done": bool(s[16]), "physics_time_s": s[0],
            "guidance": reference_guidance(self.native) if hasattr(self.native,'guidance_status') else
                {'available':False,'reason':'unsupported','waypoint_index':None,'landing_yaw_mutable':None}}


def identical(a, b, where='sample'):
    assert type(a) is type(b), (where, type(a), type(b))
    if isinstance(a, dict):
        assert list(a) == list(b), (where, list(a), list(b))
        for key in a:
            identical(a[key], b[key], f'{where}.{key}')
    elif isinstance(a, (tuple, list)):
        assert len(a) == len(b), where
        for i, (x, y) in enumerate(zip(a, b)):
            identical(x, y, f'{where}[{i}]')
    elif isinstance(a, float):
        assert a == b or (math.isnan(a) and math.isnan(b)), (where, a, b)
        assert math.copysign(1, a) == math.copysign(1, b), (where, a, b)
    else:
        assert a == b, (where, a, b)


def test_segment_table_answers_the_count_it_replaces_for_every_target():
    rng = random.Random(20261123)
    cases = [[], [0], [3, 3, 3], [1, 2, 2, 3, 3, 3, 9]]
    cases += [[rng.choice((1, 2, 3, 5, 8)) for _ in range(rng.randint(1, 60))] for _ in range(200)]
    cases += [sorted(rng.randint(0, 12) for _ in range(rng.randint(1, 80))) for _ in range(200)]
    for indices in cases:
        table = _segment_table(indices)
        assert type(table) is tuple and len(table) == (len(indices) + 1 if indices else 0)
        for k in range(len(table)):
            assert table[k] == indices[:k].count(indices[min(k, len(indices) - 1)]), (indices, k)


def at(north, east, altitude):
    return (37.5 + north / 111320.0, 127.0 + east / (111320.0 * math.cos(math.radians(37.5))), altitude)


def route(model, shift=0.0):
    phases = [Phase('gate_out', 'out', [at(-30, 0, 50), at(0, 0, 50)], 20, 2),
              Phase('takeoff', 'up', [at(0, 0, 50), at(0, 0, 110)], 30, 2),
              Phase('climb', 'climb', [at(0, 0, 110), at(600, 0, 250), at(1500, 100, 300)], 60, 30),
              Phase('cruise', 'cruise', [at(1500, 100, 300), at(3000, 200, 300), at(4500, -300, 300),
                                         at(6000, 0, 300)], 200, 55),
              Phase('descent', 'down', [at(6000, 0, 300), at(7000, shift, 120)], 60, 25),
              Phase('landing', 'land', [at(7000, shift, 120), at(7000, shift, 50)], 40, 1.5),
              Phase('gate_in', 'in', [at(7000, shift, 50), at(7030, shift + 10, 50)], 20, 2)]
    return Route('slim-' + model, phases, {}, {}, model)


@pytest.mark.parametrize('model', ['quad_tilt1600', 'front_tilt1600', 'joby_tilt6', 'amvlab_tilt8'])
def test_native_phase_and_actuator_time_are_independent_of_the_batch_boundary(model):
    libraries = VehiclePilotLibraries(ROOT)
    samples = []
    for batch in (.25, .96):
        pilot = FlightPilot(libraries, route(model), 0.)
        try:
            for _ in range(int(70. / batch)):
                state = pilot.advance(batch)
            state = pilot.advance(70. - int(70. / batch) * batch)
            assert state["phase_index"] > 1
            assert state["physics_time_s"] == state["actuator_observation"]["physics_time_s"] == 70.
            samples.append(state)
        finally:
            pilot.close()
    identical(*samples)


def test_native_final_observation_is_captured_even_if_the_last_batch_ends_early():
    model = 'front_tilt1600'
    up = Phase('takeoff', 'up', [at(0, 0, 50), at(0, 0, 71)], 20, 2)
    down = Phase('landing', 'land', [at(0, 0, 71), at(0, 0, 50)], 25, 1.5)
    pilot = FlightPilot(VehiclePilotLibraries(ROOT), Route('short', [up, down], {}, {}, model), 0.)
    try:
        for _ in range(180):
            state = pilot.advance(1.17)
            if state['done']:
                break
        assert state['done'] and state['grounded']
        assert state["physics_time_s"] == state["actuator_observation"]["physics_time_s"]
    finally:
        pilot.close()


@pytest.mark.parametrize('model', ['quad_tilt1600', 'front_tilt1600', 'joby_tilt6'])
def test_slim_samples_equal_the_previous_wrapper_step_by_step(model, monkeypatch):
    library = VehiclePilotLibraries(ROOT)
    # Exercise the legacy ABI with no physical transition timestamps.
    monkeypatch.setattr(library.for_model(model), "waypoint_start_reader", None)
    current = FlightPilot(library, route(model), 0.0, {}, None)
    previous = FlightPilot(library, route(model), 0.0, {}, None)
    replaced = False
    try:
        hold = at(1500, 100, 300)
        for step in range(800):
            fix = hold if 120 <= step < 136 else None
            try:
                new = current.advance(.5, fix)
            except Exception as error:  # noqa: BLE001 - both must fail the same way
                with pytest.raises(type(error), match=re.escape(str(error))):
                    reference_advance(previous, .5, fix)
                break
            old = reference_advance(previous, .5, fix)
            identical(new, old)
            identical(current.native.control_surfaces(), reference_surfaces(previous.native), 'surfaces')
            identical(current.native.guidance_status(), reference_guidance(previous.native), 'guidance')
            if not replaced and new['phase_index'] == 3 and new['route_target_index'] >= 4:
                changed = route(model, shift=250.0)
                accepted = current.replace_arrival(changed)
                assert previous.replace_arrival(changed) is accepted
                replaced = True
                assert accepted, 'the arrival change must be flown so the rebuilt table is exercised'
                assert current._segments == _segment_table(current.indices)
            if new['done']:
                break
        assert step > 100, 'the comparison must cover the flight, not just its start'
    finally:
        current.close()
        previous.close()


def test_reused_buffers_read_as_fresh_ones_when_the_library_writes_less():
    """A reader that leaves entries untouched must see zeros, as a new buffer gave."""
    writes = {'surfaces': [(1.5, -2.0, 3.25, 4.0), (7.0, 8.0)], 'guidance': [(5, 1), None]}

    def surface_reader(handle, out, count):
        values = writes['surfaces'].pop(0)
        for i, value in enumerate(values):
            out[i] = value
        return 1

    def guidance(handle, waypoint, mutable):
        values = writes['guidance'].pop(0)
        if values:
            waypoint.contents.value, mutable.contents.value = values
        return b'route_tracking'

    lib = SimpleNamespace(aerodt_pilot_create=lambda *args: 1, aerodt_pilot_destroy=lambda handle: None,
                          aerodt_pilot_guidance_status=guidance)
    library = SimpleNamespace(lib=lib, abi=7, tunable=False, terminal_guidance_capable=True,
                              surface_reader=surface_reader, actuator_reader=None,
                              error=lambda: RuntimeError('x'))
    native = NativePilot(library, [(0, 0, -10, 2, 0, 8)], 0.0, 0.0)
    assert native.control_surfaces() == (1.5, -2.0, 3.25, 4.0)
    second = native.control_surfaces()
    identical(second, (7.0, 8.0, 0.0, 0.0), 'surfaces')
    assert native.guidance_status() == {'available': True, 'reason': 'route_tracking',
                                        'waypoint_index': 5, 'landing_yaw_mutable': True}
    assert native.guidance_status() == {'available': True, 'reason': 'route_tracking',
                                        'waypoint_index': 0, 'landing_yaw_mutable': False}
    assert isinstance(second, tuple) and second is not native._surfaces, 'answers are copies, never the buffer'
    native.handle = None
    assert native.control_surfaces() is None
    with pytest.raises(RuntimeError, match='closed'):
        native.guidance_status()
    assert scenario_pilots.FlightPilot.advance is not reference_advance


def reference_estimate_key(pilots, route, heading):
    """ScenarioPilots._estimate_key before the per-route memo (verbatim)."""
    performance = vehicle_flight_models.eta_performance(getattr(route, 'flight_model', None))
    return (ScenarioPilots._entry_key(route, heading), tuple(sorted(pilots.policy.items())),
            tuple(sorted(performance.items())))


def cruise_route(model, offset):
    """route() with its cruise moved `offset` metres east, so every offset is a different entry key."""
    base = route(model)
    phases = list(base.phases)
    cruise = phases[3]
    phases[3] = Phase('cruise', 'cruise', [cruise.points[0], at(3000, 200 + offset, 300), at(4500, -300 + offset, 300),
                                           cruise.points[-1]], 200, 55)
    return Route(f'cruise-{model}-{offset}', phases, {}, {}, model)


POLICY = {'max_speed_mps': 55.0, 'arrival_request_lead_s': 180.0, 'pilot_self_hold': True, 'traffic_right_m': 35}


def test_route_key_memo_answers_exactly_the_key_it_replaces():
    pilots = ScenarioPilots(SimpleNamespace(tunable=False), policy=POLICY)
    routes = [route('quad_tilt1600'), route('front_tilt1600'), route('joby_tilt6'), cruise_route('quad_tilt1600', 7.5),
              Route('unbound', route('quad_tilt1600').phases, {}, {}, None)]
    nan = float('nan')
    headings = [0.0, -0.0, 12.3456, 12.3456, None, 5, 5.0, True, nan, nan, 359.9996, 12.3456, -0.0, 0, 0.0]
    for _ in range(2):
        for r in routes:
            for heading in headings:
                assert repr(pilots._estimate_key(r, heading)) == repr(reference_estimate_key(pilots, r, heading)), (r.key, heading)
    r = routes[0]
    assert pilots._estimate_key(r, 12.3456)[0] is pilots._estimate_key(r, 12.3456)[0], 'kept per route and heading'
    assert pilots._estimate_key(r, nan)[0] is not pilots._estimate_key(r, nan)[0], 'a NaN heading is never reused'
    for kept_id, (kept_route, _heading, _key) in pilots._route_keys.items():
        assert id(kept_route) == kept_id, 'the memo holds the route it is keyed by'
    with pytest.raises(ValueError):
        pilots._estimate_key(Route('bad', r.phases, {}, {}, 'no such aircraft'), 0.0)


def test_entry_estimates_fill_and_clear_exactly_as_before():
    """1100 distinct routes through estimate_to_entry and cached_entry_estimate: the 1024-key clear of the estimate
    cache, its keys, values and order, and every answer equal the previous key code."""
    current = ScenarioPilots(SimpleNamespace(tunable=False), policy=POLICY)
    previous = ScenarioPilots(SimpleNamespace(tunable=False), policy=POLICY)
    previous._route_entry_key = ScenarioPilots._entry_key
    routes = [cruise_route('quad_tilt1600' if i % 3 else 'front_tilt1600', float(i)) for i in range(1100)]
    headings = (0.0, 90.0, 181.25)
    for i, r in enumerate(routes):
        heading = headings[i % 3]
        assert repr(current.estimate_to_entry(r, heading)) == repr(previous.estimate_to_entry(r, heading))
        if i % 7 == 0:
            back = routes[max(0, i - 3)]
            assert repr(current.cached_entry_estimate(back, heading)) == repr(previous.cached_entry_estimate(back, heading))
        if i == 1030:
            assert len(current._entry_estimates) < 1024, 'the cache was cleared at 1024 keys, as before'
    assert repr(list(current._entry_estimates.items())) == repr(list(previous._entry_estimates.items()))
    assert len(current._route_keys) <= 1024

def test_station_is_in_weather_cache_keys_and_new_pilots_but_not_legacy_calls():
    sent = []
    class Stub:
        def create(self, *args, **kwargs):
            sent.append(kwargs)
            return SimpleNamespace(close=lambda: None)
    pilots = ScenarioPilots(Stub())
    made = route('front_tilt1600')
    weather = dict(version=1, temperature_c=-3, pressure_hpa=1010, wind_north_mps=1,
                   wind_east_mps=2, rain_mm_h=0, snow_water_mm_h=2)
    before = pilots._estimate_key(made, 0.)
    with pytest.raises(ValueError, match='flight_weather'):
        pilots.set_departure_weather(weather, ['kp2a'])
    assert pilots._estimate_key(made, 0.) == before
    pilots.library.create_weather_v1 = True
    pilots.set_departure_weather(weather, ['kp2a'])
    assert pilots._estimate_key(made, 0.) != before
    pilots.start('first', made, 0.)
    assert sent == [{'flight_weather': weather}]
    with pytest.raises(ValueError, match='flight_weather'):
        pilots.set_departure_weather(None, [])
    pilots.close()
    pilots.set_departure_weather(None, [])
    pilots.start('old', made, 0.)
    assert sent[-1] == {} and pilots._estimate_key(made, 0.) == before
    pilots.close()
