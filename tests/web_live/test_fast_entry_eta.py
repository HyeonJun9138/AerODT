"""Startup uses nominal ETA; only explicit precision requests integrate flight."""
from copy import deepcopy
import math

import pytest

from engine.simulation.scenario_engine import Phase, Route
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.route_eta import remaining_seconds, travel_time


def route(model='quad_tilt1600', speed=66.87772, turn=False):
    cruise = [(37., 127., 100.), (37.03, 127., 100.)]
    if turn:
        cruise.append((37.03, 127.03, 100.))
    else:
        cruise.append((37.054, 127., 100.))
    end = cruise[-1]
    return Route('eta', [
        Phase('gate_out', 'taxi', [(37., 127., 0.), (37., 127., 0.)], 20., 2.),
        Phase('takeoff', 'up', [(37., 127., 0.), (37., 127., 100.)], 40., 2.5),
        Phase('cruise', 'route', cruise, 100., speed),
        Phase('descent', 'approach', [end, (end[0]+.001, end[1], 30.)], 30., 10.),
        Phase('landing', 'down', [(end[0]+.001, end[1], 30.), (end[0]+.001, end[1], 0.)], 25., 1.2)
    ], {}, {}, model)


def forbidden(*args, **kwargs):
    raise AssertionError('normal ETA must never rehearse a native flight')


def test_default_batch_and_cache_misses_never_create_a_runtime(monkeypatch):
    p = ScenarioPilots(object())
    monkeypatch.setattr(p, '_forecast_entry', forbidden)
    progress = []
    a, b = route(), route('front_tilt1600')
    values = p.estimate_many([(a, 0.), (deepcopy(a), 0.), (b, 0.)],
                             lambda d, t: progress.append((d, t)))
    assert all(math.isfinite(value) and value > 0 for value in values)
    assert values[0] == values[1]
    assert values[2] > values[0]  # different actuator transition time
    assert progress == [(0, 2), (1, 2), (2, 2)]
    assert p.prepare_entry_estimate(route(speed=90.), 0.)
    assert p._forecast_pool is None and p.flights == {}


def test_distance_turn_climb_and_requested_speed_change_eta():
    slow, fast, fastest = (remaining_seconds(route(speed=v), {}, end_index=3) for v in (40., 66.87772, 90.))
    assert slow > fast > fastest, 'no test-speed or 60 m/s clip in route timing'
    assert remaining_seconds(route(turn=True), {}, end_index=3) > fast
    assert remaining_seconds(route(), {'climb_rate_mps': 1.}, end_index=3) > fast
    straight = route()
    straight.phases[2].points[-1] = (37.1, 127., 100.)
    assert remaining_seconds(straight, {}, end_index=3) > fast


def test_acceleration_timing_and_zero_length_are_finite():
    assert travel_time(50., 0., 10., 1.) == pytest.approx((10., 10.))
    assert travel_time(150., 0., 10., 1.) == pytest.approx((20., 10.))
    assert travel_time(50., 10., 1., 1.) == pytest.approx((9.5, 1.))
    assert travel_time(0., 0., 10., 1.) == (0., 0.)


def test_live_eta_updates_from_position_velocity_and_actual_tilt():
    p = ScenarioPilots(object())
    r = route()
    observation = dict(first_index=2, segment_index=0, position=(37.005, 127., 100.),
                       heading=0., end_index=3, tilt_deg=90.)
    stopped = p.remaining_route_estimate(r, velocity=(0., 0., 0.), **observation)
    flying = p.remaining_route_estimate(r, velocity=(60., 0., 0.), **observation)
    assert flying < stopped
    observation['position'] = (37.02, 127., 100.)
    assert p.remaining_route_estimate(r, velocity=(60., 0., 0.), **observation) < flying
    observation['position'] = (37.005, 127., 100.)
    observation['tilt_deg'] = 0.
    assert p.remaining_route_estimate(r, velocity=(60., 0., 0.), **observation) > flying


def test_live_eta_reuses_planned_geometry_and_rechecks_an_edited_waypoint(monkeypatch):
    from solutions.aam.integrated_operations.mission import route_eta

    planned = route(turn=True)
    phase = planned.phases[2]
    phase.points = [list(point) for point in phase.points]
    phase.points[1][2] += 1.25
    observation = dict(first_index=2, position=(37.001, 127., 100.), end_index=4)
    first = remaining_seconds(planned, {}, **observation)
    original = math.atan2
    calls = []

    def measured(*args):
        calls.append(args)
        return original(*args)

    monkeypatch.setattr(route_eta.math, 'atan2', measured)
    observation['position'] = (37.002, 127., 100.)
    assert remaining_seconds(planned, {}, **observation) != first
    assert len(calls) == 1, 'only the bearing from the updated observation needs computing'
    phase.points[-1][1] += .007
    edited = remaining_seconds(planned, {}, **observation)
    phase.points[-1][1] -= .007
    assert edited != remaining_seconds(planned, {}, **observation)


def test_settled_taxi_replays_each_turn_and_travel_increment_from_the_observed_segment(monkeypatch):
    from solutions.aam.integrated_operations.mission import route_eta

    points = [(37., 127., 20.)]
    for i in range(40):
        lat, lon, height = points[-1]
        points.append((lat + .00013*(i % 2), lon + .00015*((i+1) % 2), height))
    flat = Route('taxi', [Phase('gate_out', 'taxi', points, 42., 4.)], {}, {})
    # A negligible final rise requires the ordinary formula; horizontal travel
    # still takes longer on every leg, so every increment is identical.
    raised = deepcopy(flat)
    lat, lon, height = points[-1]
    raised.phases[0].points[-1] = (lat, lon, height + .000001)
    original = route_eta.travel_time
    calls = []

    def measured(*args):
        calls.append(args)
        return original(*args)

    monkeypatch.setattr(route_eta, 'travel_time', measured)
    for first, speed in ((0, 1.), (7, 4.), (23, 8.)):
        observation = dict(position=points[first], velocity=(0., speed, 0.), segment_index=first)
        expected = remaining_seconds(raised, {}, **observation)
        calls.clear()
        assert remaining_seconds(flat, {}, **observation) == expected
        assert len(calls) <= 3


def test_repeated_planned_legs_reuse_timing_without_freezing_live_turn_or_climb(monkeypatch):
    from solutions.aam.integrated_operations.mission import route_eta

    planned = route(turn=True)
    points = [(37. + i*.002, 127.+(i % 3)*.0017, 100.+(i % 5)*12.) for i in range(39)]
    phase = planned.phases[2]
    phase.points, phase.speed_mps = points, 12.
    values = dict(first_index=2, end_index=3, segment_index=2,
                  position=(37.002, 127.001, 130.), velocity=(4., -1., .2))
    policy = {'climb_rate_mps': 1.5, 'descent_rate_mps': .9}
    first = remaining_seconds(planned, policy, **values)
    calls = []
    original = route_eta.travel_time

    def traced(*args):
        calls.append(args)
        return original(*args)

    monkeypatch.setattr(route_eta, 'travel_time', traced)
    values.update(position=(37.003, 127.001, 120.), velocity=(5., 3., -1.))
    updated = remaining_seconds(planned, policy, **values)
    assert first != updated
    assert len(calls) < 6
    assert remaining_seconds(planned, {**policy, 'descent_rate_mps': .45}, **values) > updated
    assert remaining_seconds(planned, {**policy, 'climb_rate_mps': .25}, **values) > updated
    phase.points[-1] = (37.1, 127.3, 180.)
    assert remaining_seconds(planned, policy, **values) > updated


def test_precision_is_opt_in_reused_and_failure_preserves_nominal(monkeypatch):
    p = ScenarioPilots(object())
    r = route()
    calls = []
    monkeypatch.setattr(p, '_forecast_entry', lambda *args: calls.append(args) or None)
    nominal = p.estimate_to_entry(r, 0.)
    assert calls == []
    assert p.precise_estimate_to_entry(r, 0.) is None
    assert p.precise_estimate_to_entry(deepcopy(r), 0.) is None
    assert len(calls) == 1 and p.estimate_to_entry(r, 0.) == nominal
    p.policy['approach_brake_mps2'] = .4
    assert p.estimate_to_entry(r, 0.) > nominal
    monkeypatch.setattr(p, '_forecast_entry', lambda *args: 300.)
    assert p.precise_estimate_to_entry(r, 0.) == 300.
    assert p.cached_entry_estimate(r, 0.) == 300.
    assert p.cached_entry_estimate(route('front_tilt1600'), 0.) is None


def test_new_departure_route_is_ready_without_native_prediction(monkeypatch):
    from tests.web_live.test_fato_assignment import multi_engine
    engine, flight = multi_engine()
    p = ScenarioPilots(object())
    monkeypatch.setattr(p, '_forecast_entry', forbidden)
    engine.pilots = p
    try:
        aircraft = engine.aircraft[flight['aircraft_id']]
        chosen, selected = engine._select_fatos(dict(flight, departure_stand=aircraft.stand), 23460)
        assert engine._meter_arrival_entry(aircraft, chosen, selected, 23460)
        assert chosen['flight_id'] in engine._entry_forecasts
        assert p._forecast_pool is None
    finally:
        engine.close()


def test_engine_live_eta_memoization_includes_velocity_and_tilt():
    from tests.web_live.test_scenario_static_eta import flight
    engine, aircraft = flight()
    engine.pilots = ScenarioPilots(object(), policy=engine.policy['pilot'])
    engine._remaining_step_cache = {}
    aircraft.heading = 0.
    aircraft.telemetry['velocity_ned_mps'] = (0., 0., 0.)
    first = engine._remaining_native(aircraft)
    aircraft.telemetry['velocity_ned_mps'] = (10., 0., 0.)
    second = engine._remaining_native(aircraft)
    assert second < first
    assert len(engine._remaining_step_cache) == 2
    aircraft.telemetry['tilt_deg'] = 45.
    engine._remaining_native(aircraft)
    assert len(engine._remaining_step_cache) == 3


def test_explicit_precision_batch_reuses_an_already_running_request(monkeypatch):
    from tests.web_live.test_entry_forecast_parallel import pilots
    p, forecast = pilots(monkeypatch, cost_s=.03)
    r = route()
    try:
        assert not p.prepare_precise_entry(r, 0.)
        assert p.precise_estimate_many([(r, 0.), (deepcopy(r), 0.)]) == [120., 120.]
        assert p.precise_estimate_to_entry(r, 0.) == 120.
        assert len(forecast.calls) == 1
    finally:
        p.close()
