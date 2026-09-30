"""Holding geometry reuse must not retain live terrain, policy or queue state."""
import random
from types import SimpleNamespace

from digital_twin.simulation import scenario_engine as module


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
