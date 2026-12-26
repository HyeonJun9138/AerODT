"""Holding geometry reuse must not retain live terrain, policy or queue state."""
import random
from types import SimpleNamespace

import pytest

from engine.simulation import scenario_engine as module
from engine.simulation.holding_queue import relative
from models import terminal_paths


def test_surveyed_corridors_ignore_vertical_gap_but_honor_width_and_updated_coordinates():
    point = (37.5, 127.)
    edges = ((37.49, 127.002, 37.51, 127.002, 10.),)
    assert not module._surveyed_corridor_blocked(point, edges, 120.)
    assert module._surveyed_corridor_blocked(point, edges, 300.)
    assert module._surveyed_corridor_blocked(point, ((*edges[0][:4], 600.),), 120.)
    assert module._surveyed_corridor_blocked(point, ((37.49, 127., 37.51, 127., 10.),), 120.)
    assert not module._surveyed_corridor_blocked(point, edges, 120.)


def test_holding_leg_rechecks_waypoint_changes_pad_position_and_radius():
    engine = module.ScenarioEngine.bare(policy={'psu': {'hold_min_radius_m': 80.}})
    points = [(37., 127., 0.), (37.001, 127., 0.), (37.002, 127., 0.), (37.003, 127., 0.)]
    descent, landing = module.Phase('descent', 'in', points, 60., 10.), module.Phase('landing', 'down', [(37., 127., 0.)], 30., 1.)
    route = module.Route('r', [descent, landing], {}, {})
    assert engine._holding_leg_index(route) == engine._holding_leg_index(route) == 0
    engine.policy['psu']['hold_min_radius_m'] = 270.
    assert engine._holding_leg_index(route) == 2
    landing.points[0] = (37.003, 127., 0.)
    assert engine._holding_leg_index(route) == 0
    descent.points[0] = (37.004, 127., 0.)
    assert engine._holding_leg_index(route) == 1
    descent.detail['psu_bay_leg'] = 2
    assert engine._holding_leg_index(route) == 2


def test_cached_corridor_answers_match_the_uncached_geometry_exactly():
    rng = random.Random(20260928)
    answers = set()
    for _ in range(500):
        point = (37.5, 127., rng.uniform(200., 400.))
        a, b = [tuple((37.5+rng.uniform(-.01, .01), 127.+rng.uniform(-.01, .01),
                       rng.uniform(200., 400.))) for _ in range(2)]
        horizontal, vertical, width = rng.choice([30., 120., 240.]), 45., rng.uniform(0., 300.)
        ends = [relative(point, node) for node in (a, b)]
        expected = (min(ends[0][2], ends[1][2])-vertical <= 0 <= max(ends[0][2], ends[1][2])+vertical
                    and terminal_paths.segment_distance((0., 0.), (0., 0.), ends[0][:2], ends[1][:2])
                    < max(horizontal, width/2+30.))
        assert module._holding_corridor_blocked(point, a, b, horizontal, vertical, width) is expected
        answers.add(expected)
    assert answers == {True, False}


def test_candidates_follow_waypoints_policy_rank_and_terrain():
    engine = module.ScenarioEngine.bare()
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
                               route=module.Route('r', [], {}, {}), clearance=None)
    engine._holding_places = lambda anchor, rank, width: [('bay', (anchor[0], anchor[1], anchor[2]+(rank-1)*100))]
    assert list(engine._queue_candidates(aircraft)) == []
    rank[0] = 2
    assert list(engine._queue_candidates(aircraft))
    rank[0] = 1
    for node in nodes:
        node['altitude_m'] = 500.
    engine._network = dict(engine._network)  # an edit on the map is a new network
    assert list(engine._queue_candidates(aircraft))
    engine.policy['pilot']['traffic_vertical_m'] = 200.
    assert list(engine._queue_candidates(aircraft)) == []
    for node in nodes:
        node['altitude_m'] = 330.
        node['longitude'] += .01
    engine._network = dict(engine._network)  # an edit on the map is a new network
    assert list(engine._queue_candidates(aircraft))
    link['width_m'] = 3000.
    engine._network = dict(engine._network)  # an edit on the map is a new network
    assert list(engine._queue_candidates(aircraft)) == []
    link['width_m'] = 10.
    engine._network = dict(engine._network)  # an edit on the map is a new network
    ground[0] = 400.
    assert list(engine._queue_candidates(aircraft)) == []
    ground[0] = 0.
    assert list(engine._queue_candidates(aircraft))


def test_only_the_corridors_of_the_departure_pads_count_and_every_change_of_the_network_is_seen():
    engine = module.ScenarioEngine.bare(policy={'psu': {'assign_gate_after_touchdown': True},
                                                'pilot': {'traffic_horizontal_m': 120., 'traffic_vertical_m': 45.}})
    pads = [{'id': 'F1', 'role': 'both'}]
    engine._queue_anchor = lambda *_: (37.5, 127., 330.)
    engine._arrival_queue_rank = lambda _: 1
    engine._layout = lambda _: {'fatos': pads}
    engine._holding_places = lambda point, rank, _: [('bay', point)]
    engine._elevation = None
    ground = {}
    engine._ground_height = lambda latitude, longitude, fallback: ground.get(latitude, 0.)
    aircraft = SimpleNamespace(flight={'destination': 'V', 'arrival_fato': 'F1'},
                               route=module.Route('r', [], {}, {}), clearance=None)
    far, narrow, wide = 127.01, 10., 3000.  # some 880 m beside the bay

    def free(nodes, links, fatos=()):
        engine._network = {'nodes': nodes, 'links': links, 'fatos': list(fatos)}
        found = list(engine._queue_candidates(aircraft))
        assert found in ([], [('V/F1/bay', (37.5, 127., 330.))])
        assert found == list(engine._queue_candidates(aircraft))
        return bool(found)

    def node(name, latitude, **height):
        return {'id': name, 'latitude': latitude, 'longitude': far, **height}

    def link(first, second, width):
        return {'from': first, 'to': second, 'width_m': width}
    first, second, inland = 'fato:V:F1', 'fato:V:F2', 'N'
    level = [node(first, 37.49, altitude_m=330.), node(second, 37.48, altitude_m=330.), node(inland, 37.51, altitude_m=330.)]
    assert free(level, [link(first, inland, narrow), link(second, inland, narrow)])
    assert not free(level, [link(first, inland, wide)]) and not free(level, [link(inland, first, wide)])
    # A corridor of the other pad counts from the day on that somebody departs there, or when all corridors do.
    other = [link(first, inland, narrow), link(second, inland, wide)]
    assert free(level, other)
    pads.append({'id': 'F2', 'role': 'landing'})
    assert free(level, other)
    pads[1]['role'] = 'takeoff'
    assert not free(level, other)
    del pads[1]
    engine.policy['psu']['assign_gate_after_touchdown'] = False
    route = module.Route('r', [module.Phase('cruise', 'on', [(37.4, 127., 330.), (37.45, 127., 330.)], 60., 50.),
                               module.Phase('descent', 'in', [(37.45, 127., 330.), (37.5, 127., 330.)], 60., 10.),
                               module.Phase('landing', 'down', [(37.5, 127., 330.), (37.5, 127., 0.)], 30., 1.)], {}, {})
    around = SimpleNamespace(flight=aircraft.flight, route=route, clearance=None)
    engine._network = {'nodes': level, 'links': [link(first, inland, narrow), link(second, inland, narrow)]}
    assert [place[2] for _, place in engine._queue_candidates(around)].count(330.) == 6
    engine._network = {'nodes': level, 'links': [link(first, inland, narrow), link(second, inland, 30000.)]}
    assert all(place[2] > 370. for _, place in engine._queue_candidates(around))  # only over it
    engine.policy['psu']['assign_gate_after_touchdown'] = True
    # The last of two places with one name counts, and a corridor to a place that is not there is none.
    corridor = [link(first, inland, wide)]
    assert free([*level, node(inland, 37.4899, altitude_m=330.)], [link(first, inland, narrow)])
    assert free(level[:1], corridor) and free(level, [{'to': inland, 'width_m': wide}])


def test_the_height_of_a_corridor_end_is_over_ground_only_when_it_says_so():
    engine = module.ScenarioEngine.bare()
    engine._ground_height = lambda latitude, longitude, fallback: 200.
    place = {'id': 'N', 'latitude': 37.49, 'longitude': 127.}
    for told, height in (({'altitude_m': 330., 'altitude_reference': 'agl'}, 530.), ({'altitude_m': 330., 'altitude_reference': 'msl'}, 330.),
                         ({'altitude_m': 330.}, 330.), ({'altitude_reference': 'agl'}, 77.), ({'altitude_m': None}, 77.),
                         ({'altitude_m': 0., 'altitude_reference': 'agl'}, 200.)):
        assert engine._holding_endpoint({**place, **told}, 77.) == (37.49, 127., height)


def test_step_discards_kept_times_when_observation_raises():
    engine = module.ScenarioEngine.bare()
    def fail(*_):
        assert engine._remaining_step_cache is not None
        raise RuntimeError('observation failed')
    engine._step_observations = fail
    with pytest.raises(RuntimeError, match='observation failed'):
        engine._step(1., .2)
    assert engine._remaining_step_cache is None
