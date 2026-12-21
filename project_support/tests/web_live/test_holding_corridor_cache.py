"""Holding geometry reuse must not retain live terrain, policy or queue state."""
import random
from types import SimpleNamespace

import pytest

from digital_twin.simulation import scenario_engine as module


def test_surveyed_corridors_ignore_vertical_gap_but_honor_width_and_updated_coordinates():
    point = (37.5, 127.)
    edges = ((37.49, 127.002, 37.51, 127.002, 10.),)
    assert not module._surveyed_corridor_blocked(point, edges, 120.)
    assert module._surveyed_corridor_blocked(point, edges, 300.)
    assert module._surveyed_corridor_blocked(point, ((*edges[0][:4], 600.),), 120.)
    assert module._surveyed_corridor_blocked(point, ((37.49, 127., 37.51, 127., 10.),), 120.)
    assert not module._surveyed_corridor_blocked(point, edges, 120.)


def test_holding_leg_rechecks_waypoint_changes_pad_position_and_radius(monkeypatch):
    engine = object.__new__(module.ScenarioEngine)
    engine.policy = {'psu': {'hold_min_radius_m': 80.}}
    points = [[37., 127.], [37.001, 127.], [37.002, 127.], [37.003, 127.]]
    pad = [37., 127.]
    route = SimpleNamespace(phases=[SimpleNamespace(points=points, detail={}), SimpleNamespace(points=[pad])],
                            landing_index=1, descent_index=0)
    original = module.flight_plan.haversine_m
    calls = []
    monkeypatch.setattr(module.flight_plan, 'haversine_m', lambda a,b: calls.append(a) or original(a,b))
    module._holding_segment.cache_clear()
    assert engine._holding_leg_index(route) == engine._holding_leg_index(route) == 0
    assert len(calls) == 3
    engine.policy['psu']['hold_min_radius_m'] = 270.
    assert engine._holding_leg_index(route) == 2
    pad[0] = 37.003
    assert engine._holding_leg_index(route) == 0
    points[0][0] = 37.004
    assert engine._holding_leg_index(route) == 1
    route.phases[0].detail['psu_bay_leg'] = 2
    assert engine._holding_leg_index(route) == 2


def test_cached_corridor_answers_match_the_uncached_geometry_exactly():
    rng = random.Random(20260928)
    answers = set()
    for _ in range(500):
        point = (37.5, 127., rng.uniform(200., 400.))
        a, b = [tuple((37.5+rng.uniform(-.01, .01), 127.+rng.uniform(-.01, .01),
                       rng.uniform(200., 400.))) for _ in range(2)]
        horizontal, vertical, width = rng.choice([30., 120., 240.]), 45., rng.uniform(0., 300.)
        ends = [module.holding_relative(point, node) for node in (a, b)]
        expected = (min(ends[0][2], ends[1][2])-vertical <= 0 <= max(ends[0][2], ends[1][2])+vertical
                    and module.terminal_paths.segment_distance((0., 0.), (0., 0.), ends[0][:2], ends[1][:2])
                    < max(horizontal, width/2+30.))
        assert module._holding_corridor_blocked(point, a, b, horizontal, vertical, width) is expected
        answers.add(expected)
    assert answers == {True, False}


def test_candidate_reuse_rechecks_waypoints_policy_rank_and_terrain(monkeypatch):
    engine = object.__new__(module.ScenarioEngine)
    point = (37.5, 127., 330.)
    engine._queue_anchor = lambda *_: point
    rank = [1]
    engine._arrival_queue_rank = lambda _: rank[0]
    engine._layout = lambda _: {'fatos': [{'id': 'F1', 'role': 'both'}]}
    ground = [0.]
    engine._ground_height = lambda *_: ground[0]
    engine._elevation = None
    engine.policy = {'psu': {'assign_gate_after_touchdown': True},
                     'pilot': {'traffic_horizontal_m': 120., 'traffic_vertical_m': 45.}}
    nodes = [{'id': 'fato:V:F1', 'latitude': 37.49, 'longitude': 127., 'altitude_m': 330.},
             {'id': 'N', 'latitude': 37.51, 'longitude': 127., 'altitude_m': 330.}]
    link = {'from': nodes[0]['id'], 'to': 'N', 'width_m': 10.}
    engine._network = {'nodes': nodes, 'links': [link]}
    aircraft = SimpleNamespace(flight={'destination': 'V', 'arrival_fato': 'F1'},
                               route=SimpleNamespace(arrival={}), clearance=None)
    monkeypatch.setattr(module, 'fato_holding_positions',
                        lambda anchor, rank, width: [('bay', (anchor[0], anchor[1], anchor[2]+(rank-1)*100))])
    module._holding_corridor_blocked.cache_clear()
    calls = []
    original = module.terminal_paths.segment_distance

    def distance(*args):
        calls.append(args)
        return original(*args)

    monkeypatch.setattr(module.terminal_paths, 'segment_distance', distance)
    assert list(engine._queue_candidates(aircraft)) == []
    assert list(engine._queue_candidates(aircraft)) == []
    assert len(calls) == 1
    rank[0] = 2
    assert list(engine._queue_candidates(aircraft))
    rank[0] = 1
    for node in nodes:
        node['altitude_m'] = 500.
    assert list(engine._queue_candidates(aircraft))
    engine.policy['pilot']['traffic_vertical_m'] = 200.
    assert list(engine._queue_candidates(aircraft)) == []
    for node in nodes:
        node['altitude_m'] = 330.
        node['longitude'] += .01
    assert list(engine._queue_candidates(aircraft))
    link['width_m'] = 3000.
    assert list(engine._queue_candidates(aircraft)) == []
    link['width_m'] = 10.
    ground[0] = 400.
    assert list(engine._queue_candidates(aircraft)) == []
    ground[0] = 0.
    assert list(engine._queue_candidates(aircraft))
    assert module._holding_corridor_blocked.cache_info().maxsize == 8192


def test_one_step_shares_only_network_lookup_and_keeps_live_checks(monkeypatch):
    class CountedLink(dict):
        endpoints = 0

        def get(self, key, default=None):
            if key in ('from', 'to'):
                self.endpoints += 1
            return super().get(key, default)

    class CountedRows(list):
        reads = 0

        def __iter__(self):
            self.reads += 1
            return super().__iter__()

    engine = object.__new__(module.ScenarioEngine)
    engine.policy = {'psu': {'assign_gate_after_touchdown': True},
                     'pilot': {'traffic_horizontal_m': 120., 'traffic_vertical_m': 45.}}
    anchor, rank, ground = (37.5, 127., 330.), [1], [0.]
    engine._queue_anchor = lambda *_: anchor
    engine._arrival_queue_rank = lambda _: rank[0]
    pads = [{'id': 'F1', 'role': 'both'}]
    engine._layout = lambda _: {'fatos': pads}
    ground_calls = []
    def height(*args):
        ground_calls.append(args)
        return ground[0]
    engine._ground_height = height
    engine._elevation = None
    nodes = CountedRows([
        {'id': 'fato:V:F1', 'latitude': 37.49, 'longitude': 127., 'altitude_m': 330., 'altitude_reference': 'agl'},
        {'id': 'fato:V:F2', 'latitude': 37.48, 'longitude': 127., 'altitude_m': 330.},
        {'id': 'N', 'latitude': 37.51, 'longitude': 127., 'altitude_m': 330.}])
    links = CountedRows([
        CountedLink({'from': 'fato:V:F1', 'to': 'N', 'width_m': 11.}),
        {'from': 'fato:V:F2', 'to': 'N', 'width_m': 22.},
        {'from': 'N', 'to': 'fato:V:F1', 'width_m': 33.}])
    engine._network = {'nodes': nodes, 'links': links}
    aircraft = SimpleNamespace(flight={'destination': 'V', 'arrival_fato': 'F1'},
        route=SimpleNamespace(arrival={}, descent_index=0, landing_index=0,
                              phases=[SimpleNamespace(points=[anchor], detail={})]), clearance=None)
    monkeypatch.setattr(module, 'fato_holding_positions',
        lambda point, order, _: [('bay', (point[0], point[1], point[2]+100*(order-1)))])
    monkeypatch.setattr(module, 'holding_positions', lambda point, *_: [('bay', point)])
    visits = []
    def blocked(point, first, second, horizontal, vertical, width):
        visits.append((point, first, second, horizontal, vertical, width))
        return False
    monkeypatch.setattr(module, '_holding_corridor_blocked', blocked)

    def step(*_):
        first = list(engine._queue_candidates(aircraft))
        endpoints = links[0].endpoints
        rank[0] = 2
        engine.policy['pilot']['traffic_vertical_m'] = 60.
        nodes[0]['latitude'] = 37.495
        links[0]['width_m'] = 12.
        second = list(engine._queue_candidates(aircraft))
        assert nodes.reads == 1 and links.reads == 1
        assert links[0].endpoints == endpoints
        assert [r[-1] for r in visits] == [11., 33., 12., 33.]
        assert visits[2][1][0] == 37.495 and visits[2][-2] == 60.
        assert len(ground_calls) == 6  # Candidate terrain plus the AGL endpoint on both links, each time.
        assert first[0][1][2] == 330. and second[0][1][2] == 430.
        ground[0] = 500.
        assert list(engine._queue_candidates(aircraft)) == []
        ground[0] = 0.
        pads.append({'id': 'F2', 'role': 'both'})
        visits.clear()
        assert list(engine._queue_candidates(aircraft))
        assert [r[-1] for r in visits] == [12., 22., 33.]
        assert links.reads == 1
        engine.policy['psu']['assign_gate_after_touchdown'] = False
        visits.clear()
        assert list(engine._queue_candidates(aircraft))
        assert [r[-1] for r in visits] == [12., 22., 33.]
        assert links.reads == 1
    engine._step_observations = step
    engine._step(1., .2)
    assert engine._holding_network_step_cache is None

    # Replacing topology outside a logical step is visible on the next lookup.
    replacement = {'id': 'N', 'latitude': 36., 'longitude': 127., 'altitude_m': 330.}
    engine._network['nodes'] = [*nodes[:-1], replacement]
    engine._network['links'] = [links[0]]
    visits.clear()
    assert list(engine._queue_candidates(aircraft))
    assert visits[0][2][0] == 36. and len(visits) == 1


def test_step_discards_network_lookup_when_observation_raises():
    engine = object.__new__(module.ScenarioEngine)
    def fail(*_):
        engine._holding_network_step_cache['nodes'] = {'partial': {}}
        raise RuntimeError('observation failed')
    engine._step_observations = fail
    with pytest.raises(RuntimeError, match='observation failed'):
        engine._step(1., .2)
    assert engine._holding_network_step_cache is None
    assert engine._remaining_step_cache is None
