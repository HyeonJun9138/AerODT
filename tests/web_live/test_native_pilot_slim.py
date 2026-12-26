"""What a pilot answers after each step and how long it expects a route to take.

Every sample and every estimate must stay exactly what the first, plain Python wrapper produced: same values, same types, same
failures, and the same estimates kept in the same order. That code is kept here as the reference and flown side by side.
"""
import ctypes as C
import math
import random
import re
from pathlib import Path
from types import SimpleNamespace

import pytest

from communication.python.native_pilot import NativePilot, NativePilotLibrary
from engine.simulation.mission_phases import Phase, Route
from models import vehicle_flight_models
from solutions.aam.integrated_operations.mission import route_eta
from solutions.aam.integrated_operations.mission.scenario_pilots import FlightPilot, ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries

ROOT = Path(__file__).resolve().parents[2]
FUNCTIONS = ('abi', 'error', 'create', 'create_tuned', 'create_weather_v1', 'step', 'destroy', 'control_surfaces', 'actuator_observation_v1',
             'waypoint_start_v1', 'traffic', 'set_landing_yaw', 'guidance_status', 'replace_arrival')


def functions_of(library):
    """The C functions of a compiled flight model."""
    lib = C.CDLL(str(library.path))
    lib.aerodt_pilot_control_surfaces.argtypes = (C.c_void_p, C.POINTER(C.c_double), C.c_int)
    lib.aerodt_pilot_guidance_status.argtypes = (C.c_void_p, C.POINTER(C.c_int), C.POINTER(C.c_int))
    lib.aerodt_pilot_guidance_status.restype = C.c_char_p
    return lib


def without(library, *missing):
    """The same flight model as an older one, without some of its functions."""
    lib = functions_of(library)
    return NativePilotLibrary.from_functions(library.abi, {
        name: C.cast(getattr(lib, f'aerodt_pilot_{name}'), C.c_void_p).value for name in FUNCTIONS if name not in missing})


class Reference:
    """What the first wrapper kept of a flight, around the same compiled flight."""

    def __init__(self, pilot, lib):
        self.native, self.lib, self.ned = pilot.native, lib, pilot.ned
        self.origin, self.indices, self.timeout, self.floor = pilot.origin, pilot.indices, pilot.timeout, pilot.floor
        self.cos_lat = math.cos(math.radians(self.origin[0]))
        self.hold_s, self.phase_started, self.last_index = pilot.hold_s, pilot.phase_started, pilot.last_index


def reference_surfaces(flight):
    out = (C.c_double*4)()
    return tuple(out) if flight.lib.aerodt_pilot_control_surfaces(flight.native.handle, out, 4) else None


def reference_guidance(flight):
    waypoint, mutable = C.c_int(), C.c_int()
    reason = flight.lib.aerodt_pilot_guidance_status(flight.native.handle, C.byref(waypoint), C.byref(mutable))
    return {"available": True, "reason": reason.decode("ascii"),
            "waypoint_index": waypoint.value, "landing_yaw_mutable": bool(mutable.value)}


def reference_advance(self, seconds, hold=None):
    """FlightPilot.advance as it was in the beginning (reads through the reference getters)."""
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
            "control_surface_deg": reference_surfaces(self),
            "actuator_observation": self.native.actuator_observation(),
            "rotor_radps": s[15], "speed_mps": s[12], "grounded": bool(s[13]),
            "north_mps": s[4], "east_mps": s[5],
            "segment_index": self.indices[:int(s[14])].count(index),
            "phase_index": index, "phase_elapsed": s[0]-self.phase_started,
            "done": bool(s[16]), "physics_time_s": s[0],
            "guidance": reference_guidance(self)}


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


def test_a_segment_is_the_number_of_waypoints_before_it_in_the_same_phase():
    """Also for a route that comes back to a phase it had, and for a flight that is past its last waypoint."""
    class Jumping:
        """A flight that is wherever the test says."""
        target = 0

        def advance(self, seconds, hold=None):
            return (0., 0., 0., -50., 0., 0., 0., 0., 0., 0., 0., 0., 0., 1., float(self.target), 0., 0.)

        def close(self):
            pass

    rng = random.Random(20261123)
    for _ in range(60):
        phases = [Phase(rng.choice(('takeoff', 'climb', 'cruise', 'descent')), '',
                        [at(rng.uniform(0, 3000), rng.uniform(0, 3000), 50.) for _ in range(rng.randint(2, 9))], 60, 20.) for _ in range(rng.randint(1, 7))]
        flight = Jumping()
        pilot = FlightPilot(SimpleNamespace(create=lambda *given, **more: flight), Route('jumps', phases, {}, {}), 0.)
        indices = list(pilot.indices)
        for flight.target in range(len(indices) + 1):
            sample = pilot.advance(.1)
            phase = indices[min(flight.target, len(indices) - 1)]
            assert (sample['phase_index'], sample['segment_index']) == (phase, indices[:flight.target].count(phase)), (indices, flight.target)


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
def test_samples_equal_the_first_wrapper_step_by_step(model):
    # Exercise a library that does not tell when the guidance turned to a waypoint.
    compiled = VehiclePilotLibraries(ROOT).for_model(model)
    older = without(compiled, 'waypoint_start_v1')
    library = SimpleNamespace(for_model=lambda identifier: older)
    current = FlightPilot(library, route(model), 0.0, {}, None)
    flown = FlightPilot(library, route(model), 0.0, {}, None)
    previous = Reference(flown, functions_of(compiled))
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
            identical(current.native.control_surfaces(), reference_surfaces(previous), 'surfaces')
            identical(current.native.guidance_status(), reference_guidance(previous), 'guidance')
            if not replaced and new['phase_index'] == 3 and new['route_target_index'] >= 4:
                changed = route(model, shift=250.0)
                accepted = current.replace_arrival(changed)
                assert flown.replace_arrival(changed) is accepted
                replaced = True
                assert accepted, 'the arrival change must be flown so that its phases are counted'
                previous.indices = flown.indices
            if new['done']:
                break
        assert step > 100, 'the comparison must cover the flight, not just its start'
    finally:
        current.close()
        flown.close()


def test_what_a_library_does_not_write_reads_as_zero():
    writes = {'surfaces': [(1.5, -2.0, 3.25, 4.0), (7.0, 8.0)], 'guidance': [(5, 1), None]}

    def surfaces(handle, out, count):
        values = writes['surfaces'].pop(0)
        for i, value in enumerate(values):
            out[i] = value
        return 1

    def guidance(handle, waypoint, mutable):
        values = writes['guidance'].pop(0)
        if values:
            waypoint[0], mutable[0] = values
        return C.addressof(reason)

    reason, handle, number = C.create_string_buffer(b'route_tracking'), C.c_void_p, C.POINTER(C.c_double)
    functions = dict(create=C.CFUNCTYPE(handle, number, C.c_int, C.c_double, C.c_double)(lambda *given: 1),
                     destroy=C.CFUNCTYPE(None, handle)(lambda flight: None),
                     control_surfaces=C.CFUNCTYPE(C.c_int, handle, number, C.c_int)(surfaces),
                     guidance_status=C.CFUNCTYPE(handle, handle, C.POINTER(C.c_int), C.POINTER(C.c_int))(guidance))
    library = NativePilotLibrary.from_functions(7, {name: C.cast(function, handle).value for name, function in functions.items()})
    native = NativePilot(library, [(0, 0, -10, 2, 0, 8)], 0.0, 0.0)
    first = native.control_surfaces()
    identical(native.control_surfaces(), (7.0, 8.0, 0.0, 0.0), 'surfaces')
    assert first == (1.5, -2.0, 3.25, 4.0), 'an answer is a copy: the next one does not change it'
    assert native.guidance_status() == {'available': True, 'reason': 'route_tracking',
                                        'waypoint_index': 5, 'landing_yaw_mutable': True}
    assert native.guidance_status() == {'available': True, 'reason': 'route_tracking',
                                        'waypoint_index': 0, 'landing_yaw_mutable': False}
    native.close()
    assert native.control_surfaces() is None
    with pytest.raises(RuntimeError, match='closed'):
        native.guidance_status()


def entry_key(route, heading):
    """What an estimate depends on: the airborne route up to its descent and the heading it is flown from."""
    end = route.descent_index if route.descent_index is not None else len(route.phases)
    return (vehicle_flight_models.model(route.flight_model).cache_key if route.flight_model else None,
            tuple((p.stage, tuple(tuple(point) for point in p.points), p.speed_mps) for p in route.phases[:end]
                  if p.stage not in ('gate_out', 'gate_in', 'charge', 'parked')), round(heading or 0., 3))


class ReferenceEstimates:
    """The estimates as Python kept them: by the airborne route, the heading and the rules, all of them forgotten at the 1,024th."""

    def __init__(self, policy):
        self.policy, self.kept = policy, {}

    def key(self, route, heading):
        return entry_key(route, heading), tuple(sorted(self.policy.items()))

    def estimate(self, route, heading):
        key = self.key(route, heading)
        if key not in self.kept:
            if len(self.kept) >= 1024:
                self.kept.clear()
            self.kept[key] = route_eta.remaining_seconds(route, self.policy, heading=heading, end_index=route.descent_index)
        return self.kept[key]

    def cached(self, route, heading):
        return self.kept.get(self.key(route, heading))


def cruise_route(model, offset):
    """route() with its cruise moved `offset` metres east, so every offset is another question."""
    base = route(model)
    phases = list(base.phases)
    cruise = phases[3]
    phases[3] = Phase('cruise', 'cruise', [cruise.points[0], at(3000, 200 + offset, 300), at(4500, -300 + offset, 300),
                                           cruise.points[-1]], 200, 55)
    return Route(f'cruise-{model}-{offset}', phases, {}, {}, model)


POLICY = {'max_speed_mps': 55.0, 'arrival_request_lead_s': 180.0, 'pilot_self_hold': True, 'traffic_right_m': 35}


def test_an_estimate_is_kept_by_airborne_route_heading_and_rules():
    pilots, reference = ScenarioPilots(SimpleNamespace(tunable=False), policy=dict(POLICY)), ReferenceEstimates(dict(POLICY))
    routes = [route('quad_tilt1600'), route('front_tilt1600'), route('joby_tilt6'), cruise_route('quad_tilt1600', 7.5),
              Route('unbound', route('quad_tilt1600').phases, {}, {}, None)]
    headings = [12.3456, 0.0, -0.0, 12.3456, 12.3464, None, 5, 5.0, 359.9996, 12.3456, -0.0, 0, 0.0]
    for change in ({}, {'max_speed_mps': 40.}, {'traffic_right_m': 36}, {'max_speed_mps': 55.0, 'traffic_right_m': 35}):
        pilots.policy.update(change)
        reference.policy.update(change)
        for r in routes:
            for heading in headings:
                assert repr(pilots.cached_entry_estimate(r, heading)) == repr(reference.cached(r, heading)), (r.key, heading, change)
                assert repr(pilots.estimate_to_entry(r, heading)) == repr(reference.estimate(r, heading)), (r.key, heading, change)
    with pytest.raises(ValueError):
        pilots.estimate_to_entry(Route('bad', routes[0].phases, {}, {}, 'no such aircraft'), 0.0)


def test_entry_estimates_fill_and_clear_exactly_as_before():
    """1100 distinct routes: what is known, what is not any more after the 1,024th, and every answer."""
    pilots, reference = ScenarioPilots(SimpleNamespace(tunable=False), policy=POLICY), ReferenceEstimates(POLICY)
    routes = [cruise_route('quad_tilt1600' if i % 3 else 'front_tilt1600', float(i)) for i in range(1100)]
    headings = (0.0, 90.0, 181.25)
    for i, r in enumerate(routes):
        heading = headings[i % 3]
        assert repr(pilots.estimate_to_entry(r, heading)) == repr(reference.estimate(r, heading))
        if i % 7 == 0:
            back = routes[max(0, i - 3)]
            assert repr(pilots.cached_entry_estimate(back, heading)) == repr(reference.cached(back, heading))
    known = [pilots.cached_entry_estimate(r, headings[i % 3]) is not None for i, r in enumerate(routes)]
    assert known == [reference.cached(r, headings[i % 3]) is not None for i, r in enumerate(routes)]
    assert known[:1024] == [False] * 1024 and all(known[1024:]), 'forgotten all at once, as before'


def test_station_is_told_to_estimates_and_new_pilots_but_not_legacy_calls():
    sent = []
    class Stub:
        def create(self, *args, **kwargs):
            sent.append(kwargs)
            return SimpleNamespace(close=lambda: None)
    pilots = ScenarioPilots(Stub())
    made = route('front_tilt1600')
    weather = dict(version=1, temperature_c=-3, pressure_hpa=1010, wind_north_mps=1,
                   wind_east_mps=2, rain_mm_h=0, snow_water_mm_h=2)
    known = pilots.estimate_to_entry(made, 0.)
    with pytest.raises(ValueError, match='flight_weather'):
        pilots.set_departure_weather(weather, ['kp2a'])
    assert pilots.cached_entry_estimate(made, 0.) == known
    pilots.library.create_weather_v1 = True
    pilots.set_departure_weather(weather, ['kp2a'])
    assert pilots.cached_entry_estimate(made, 0.) is None
    pilots.start('first', made, 0.)
    assert sent == [{'flight_weather': weather}]
    with pytest.raises(ValueError, match='flight_weather'):
        pilots.set_departure_weather(None, [])
    pilots.close()
    pilots.set_departure_weather(None, [])
    pilots.start('old', made, 0.)
    assert sent[-1] == {} and pilots.estimate_to_entry(made, 0.) == known
    pilots.close()
