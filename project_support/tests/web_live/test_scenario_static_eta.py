"""Static leg costs may be shared; current pose and policy must stay live."""
from types import SimpleNamespace
import random

import pytest

from digital_twin.simulation.scenario_engine import Phase, Route, ScenarioEngine


def flight():
    engine = object.__new__(ScenarioEngine)
    engine.policy = {'pilot': {'approach_horizontal_speed_mps': 10.,
                              'landing_rate_mps': 2., 'descent_rate_mps': 2.5,
                              'climb_rate_mps': 3.}}
    engine.psu = SimpleNamespace(waiting=SimpleNamespace(reservations={}))
    cruise = Phase('cruise', 'route', [(0., 0., 0.), (.001, 0., 0.), (.002, 0., 10.)], 30., 10.)
    landing = Phase('landing', 'land', [(.002, 0., 10.), (.002, 0., 0.)], 5., 1.)
    route = Route('route', [cruise, landing], {}, {})
    aircraft = SimpleNamespace(route=route, flight={'flight_id': 'F'}, index=0,
        latitude=0., longitude=0., altitude=0., telemetry={'segment_index': 0},
        external=False, airborne=True)
    return engine, aircraft


def uncached_remaining(engine, aircraft):
    """Pre-optimization accumulation order, independently traversing all legs."""
    total = 0.
    for index in range(aircraft.index, aircraft.route.landing_index + 1):
        phase = aircraft.route.phases[index]
        if index == aircraft.index:
            start = min(int(aircraft.telemetry.get('segment_index', 0)) + 1, len(phase.points) - 1)
            points = [(aircraft.latitude, aircraft.longitude, aircraft.altitude), *phase.points[start:]]
        else:
            points = phase.points
        for a, b in zip(points, points[1:]):
            total += engine._route_leg_eta(a, b, phase)
    return total


def test_distant_queue_entry_rejects_once_and_a_near_endpoint_checks_the_walk(monkeypatch):
    from digital_twin.model_library import flight_plan

    engine, aircraft = flight()
    start = (37., 127., 100.)
    aircraft.latitude, aircraft.longitude, aircraft.altitude = start
    dense = [start] + [(37. + i / 10000, 127., 100.) for i in range(1, 201)]
    phase = Phase('cruise', 'far', dense, 100., 50.)
    aircraft.route.phases = [phase, aircraft.route.phases[-1]]
    aircraft.route.descent_index = 1
    original = flight_plan.haversine_m
    calls = []

    def measured(a, b):
        calls.append((a, b))
        return original(a, b)

    monkeypatch.setattr(flight_plan, 'haversine_m', measured)
    assert not engine._near_queue_entry(aircraft)
    assert len(calls) == 1
    phase.points.append(start)
    calls.clear()
    assert not engine._near_queue_entry(aircraft)
    assert len(calls) > 1
    phase.points = [start, start]
    aircraft.route.phases.insert(1, Phase('cruise', 'one point', [dense[200]], 0., 50.))
    aircraft.route.descent_index = 2
    assert engine._near_queue_entry(aircraft), 'a lone waypoint in a later phase is not visited'


def test_repeated_eta_recomputes_only_the_leg_from_the_current_pose(monkeypatch):
    engine, aircraft = flight()
    calls = []
    original = engine._route_leg_eta

    def leg(*args):
        calls.append(args)
        return original(*args)

    monkeypatch.setattr(engine, '_route_leg_eta', leg)
    assert engine._compute_remaining_native(aircraft) == pytest.approx(27.264)
    calls.clear()
    aircraft.latitude = .0005
    assert engine._compute_remaining_native(aircraft) == pytest.approx(21.698)
    assert len(calls) == 1, 'static planned legs recalculated after only current pose moved'


def test_static_eta_invalidates_speed_policy_and_mutated_coordinates():
    engine, aircraft = flight()
    assert engine._compute_remaining_native(aircraft) == pytest.approx(27.264)
    engine.policy['pilot']['landing_rate_mps'] = 1.
    assert engine._compute_remaining_native(aircraft) == pytest.approx(32.264)
    aircraft.route.phases[0].speed_mps = 20.
    assert engine._compute_remaining_native(aircraft) == pytest.approx(21.132)
    phase = aircraft.route.phases[1]
    phase.points = [list(point) for point in phase.points]
    phase.points[0][2] = 20.
    assert engine._compute_remaining_native(aircraft) == pytest.approx(31.132)


def test_cached_etas_preserve_float_accumulation_order_across_segments():
    engine, aircraft = flight()
    rng = random.Random(94817)
    for _ in range(50):
        phases = []
        for stage in ('climb', 'cruise', 'descent', 'landing'):
            points = [(rng.uniform(37., 37.02), rng.uniform(127., 127.02), rng.uniform(0., 200.))
                      for _ in range(rng.randrange(1, 12))]
            phases.append(Phase(stage, stage, points, 10., rng.uniform(1., 50.)))
        aircraft.route = Route('changed', phases, {}, {})
        for _ in range(8):
            aircraft.index = rng.randrange(len(phases))
            aircraft.telemetry['segment_index'] = rng.randrange(12)
            aircraft.latitude, aircraft.longitude, aircraft.altitude = (
                rng.uniform(37., 37.02), rng.uniform(127., 127.02), rng.uniform(0., 200.))
            assert engine._compute_remaining_native(aircraft) == uncached_remaining(engine, aircraft)

def test_short_departure_is_not_an_arrival_hold_during_takeoff_or_initial_climb():
    engine, aircraft = flight()
    origin = (0., 0., 20.)
    above = (0., 0., 50.)
    top = (.011, 0., 320.)  # 1.22 km to descent, inside the 1.5 km arrival lookahead.
    end = (.048, 0., 50.)
    aircraft.route = Route('short climb', [
        Phase('takeoff', 'up', [origin, above], 10., 3.),
        Phase('climb', 'leave pad', [above, top], 50., 30.),
        Phase('descent', 'arrive', [top, end], 140., 30.),
        Phase('landing', 'down', [end, (.048, 0., 20.)], 15., 2.),
    ], {}, {})
    assert not engine._near_queue_entry(aircraft)
    aircraft.index = 1
    assert not engine._near_queue_entry(aircraft)
    aircraft.index = 2
    aircraft.latitude, aircraft.longitude, aircraft.altitude = top
    assert engine._near_queue_entry(aircraft)
