"""Candidate geometry reuse must never cache live ground authority."""
from types import SimpleNamespace

import pytest

from models import scheduled_route
from engine.simulation import fato_assignment
from engine.simulation.mission_phases import Phase, Route
from tests.web_live.test_fato_assignment import multi_engine


def test_unconnected_air_leg_is_not_rebuilt_on_each_review(monkeypatch):
    engine, flight = multi_engine()
    try:
        calls = []
        build = engine._build_route

        def counted(*args):
            calls.append(args[1])
            return build(*args)

        monkeypatch.setattr(engine, "_build_route", counted)
        reverse = dict(flight, origin="VP2", destination="VP1")
        for _ in range(3):
            with pytest.raises(ValueError, match="route network does not join"):
                engine.route(reverse)
        assert len(calls) == 1
        assert engine.route(flight).arrival["fato"] == "F2"
        bad_taxi = dict(flight, _departure_ground_route={"route_id": "wrong", "nodes": ["wrong"]})
        for _ in range(2):
            with pytest.raises(ValueError, match="departure taxi proposal"):
                engine.route(bad_taxi)
        assert calls[-2] == calls[-1]
    finally:
        engine.close()


def test_pad_comparison_times_only_flights_bound_for_a_candidate_arrival(monkeypatch):
    engine, flight = multi_engine()
    try:
        route = engine.route(flight)
        engine.pilots = SimpleNamespace()
        monkeypatch.setattr(engine, "_departure_options", lambda *_: ([(flight, route)], []))
        monkeypatch.setattr(engine, "_departure_blockers", lambda *_: [])
        monkeypatch.setattr(engine, "_preview_arrival_entry", lambda a, f, r, t, **kw: {"departure_s": t})
        calls = []
        monkeypatch.setattr(engine, "_remaining_native", lambda a: calls.append(a.flight["flight_id"]) or 90.)
        for identifier, port, pad in [("other", "VP1", "F2"), ("same", "VP2", "F2"), ("later", "VP2", "F3")]:
            inbound = dict(flight, flight_id=identifier, destination=port, arrival_fato=pad)
            engine.aircraft[identifier] = SimpleNamespace(flight=inbound, route=route, failed=False, index=1)
        engine._select_fatos(flight, 23460.)
        assert calls == ["same"]
        engine.aircraft["later"].flight["arrival_fato"] = "F2"
        calls.clear()
        engine._select_fatos(flight, 23461.)
        assert calls == ["same", "later"]
    finally:
        engine.pilots = None
        engine.close()


def test_resolved_alternative_paths_are_reused_on_next_review():
    engine, flight = multi_engine()
    try:
        flight['route_path'] = ['fato:VP1:F1', 'WP1', 'WP2', 'fato:VP2:F2']
        engine._supplied_routes[tuple(flight['route_path'])] = scheduled_route.resolve(
            engine._network, flight['route_path'], flight['route_path'][0], flight['route_path'][-1])
        first, rejected = fato_assignment.options(engine, flight)
        assert len(first) == 16 and not rejected and len(engine._supplied_routes) == 16
        second, rejected = fato_assignment.options(engine, flight)
        assert len(engine._supplied_routes) == 16 and not rejected
        assert [f for f, _ in second] == [f for f, _ in first]
        assert all(r1 is r2 for (_, r1), (_, r2) in zip(first, second))
    finally:
        engine.close()


def test_ground_review_once_per_departure_pad_but_fresh_on_each_call(monkeypatch):
    engine, flight = multi_engine()
    try:
        calls = []
        blockers = ['other-aircraft']
        monkeypatch.setattr(engine, 'ground_control', SimpleNamespace(propose_routes=True))
        def proposals(candidate):
            calls.append(candidate['departure_fato'])
            return ({'route_id': candidate['departure_fato'], 'blocked_by': list(blockers)},)
        monkeypatch.setattr(engine, '_departure_ground_proposals', proposals)
        ways = []
        def answered(candidate):
            ways.append(dict(candidate['_departure_ground_route']))
            return taxi
        taxi = Route('taxi', [Phase('gate_out', 'taxi', [(37., 127., 0.), (37.001, 127., 0.)], 60.)], {}, {})
        monkeypatch.setattr(engine, 'route', answered)
        first, rejected = fato_assignment.options(engine, flight)
        assert len(first) == 16 and not rejected
        assert len(calls) == 4 and len(set(calls)) == 4
        assert len(ways) == 16 and all(list(way['blocked_by']) == ['other-aircraft'] for way in ways)
        calls.clear()
        ways.clear()
        blockers.clear()
        second, rejected = fato_assignment.options(engine, flight)
        assert len(calls) == 4 and not rejected
        assert len(ways) == 16 and all(not way['blocked_by'] for way in ways)
        assert all(list(f['_departure_ground_route']['blocked_by']) == ['other-aircraft'] for f, _ in first)
    finally:
        engine.close()
