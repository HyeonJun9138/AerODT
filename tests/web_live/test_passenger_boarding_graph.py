"""The walk across a deck is the shortest one, whichever way it is searched for.

Most walks are found by looking only at the neighbourhood of their two ends
(`_short_deck_walk`); the search over the whole deck (`_whole_deck_walk`) is
for the others. Both give the same walk, down to which of two equally short
ones, and no answer depends on the walks that were asked for before it.
"""
import copy
import math
import pytest

from models import flight_plan as fp, passenger_boarding as pb
from models.vertiport_layout import generate_layout, validate_definition


def brute_route(start, end, obstacles, bounds):
    """The original algorithm, kept here as the oracle."""
    import heapq
    def inside(p):
        return bounds[0] <= p[0] <= bounds[2] and bounds[1] <= p[1] <= bounds[3]
    points = [start, end]
    for x, y, X, Y in obstacles:
        points.extend(p for p in ((x, y), (x, Y), (X, y), (X, Y)) if inside(p))
    edges = [[] for _ in points]
    for i, a in enumerate(points):
        for j in range(i):
            b = points[j]
            if not any(pb.crosses(a, b, box) for box in obstacles):
                distance = math.dist(a, b)
                edges[i].append((j, distance)); edges[j].append((i, distance))
    queue, best, parents = [(0, 0)], {0: 0}, {}
    while queue:
        cost, i = heapq.heappop(queue)
        if cost > best[i]:
            continue
        if i == 1:
            ids = [1]
            while ids[-1] != 0:
                ids.append(parents[ids[-1]])
            return [points[k] for k in reversed(ids)]
        for j, step in edges[i]:
            if cost + step < best.get(j, math.inf):
                best[j], parents[j] = cost + step, i
                heapq.heappush(queue, (cost + step, j))
    raise ValueError('no path')


def length(points):
    return sum(math.dist(a, b) for a, b in zip(points, points[1:]))


def deck(count=12):
    """A deck with `count` shelters and cabinets scattered on it."""
    obstacles = []
    for k in range(count):
        x, y = -40 + (k % 4) * 26, -30 + (k // 4) * 24
        obstacles.append((x - 2.2, y - 1.7, x + 2.2, y + 1.7))          # shelter
        obstacles.append((x + 6 - 1.2, y - 1.2, x + 6 + 1.2, y + 1.2))  # cabinet
    return obstacles, (-60.0, -45.0, 60.0, 45.0)


def test_the_graph_route_finds_the_same_length_walk_as_the_full_search():
    obstacles, bounds = deck()
    for start, end in [((-55., -40.), (55., 40.)), ((-55., 0.), (0., 42.)), ((10., -44.), (-58., 30.)), ((0., 0.), (1., 1.))]:
        expected = brute_route(start, end, obstacles, bounds)
        got = pb.route(start, end, obstacles, bounds)
        assert got[0] == start and got[-1] == end
        assert abs(length(got) - length(expected)) < 1e-9, f'{length(got)} vs {length(expected)}'
        # And it never cuts through anything.
        for a, b in zip(got, got[1:]):
            assert not any(pb.crosses(a, b, box) for box in obstacles)


def test_distant_aircraft_pieces_change_nothing_and_near_edges_keep_the_original_walk():
    bounds = (-10, -10, 10, 10)
    centred = ((-2, 0), (0, -2), (2, 0), (0, 2))
    distant = ((18, 20), (20, 18), (22, 20), (20, 22))
    for height, detour in [(0, [(0, -2)]), (2, []), (2 - 0.2e-6, []), (2 - 2e-6, [(0, 2)])]:
        start, end = (-7, height), (7, height)
        assert pb.route(start, end, [], bounds, (centred, distant)) == [start, *detour, end]
        assert pb.route(start, end, [], bounds, (centred,)) == [start, *detour, end]


def test_crowded_deck_keeps_the_full_walk_and_falls_back_for_a_long_detour():
    bounds = (-60, -60, 60, 60)
    remote = [((i, 30), (i + 1, 30), (i + 1, 32), (i, 32)) for i in range(0, 32, 4)]
    start, end = (-5, 0), (5, 0)
    assert pb.crew_walk(start, end, [], bounds, None) == [start, end]
    for height in (2, 24):
        ring = ((-1, -height), (1, -height), (1, height), (-1, height))
        rings = [ring, *remote]
        expected = pb._whole_deck_walk(start, end, [], bounds, rings)
        assert pb.crew_walk(start, end, [], bounds, rings) == expected
        assert pb.crew_walk(start, end, [], bounds, iter(rings)) == expected
        if height == 2:
            assert pb._short_deck_walk(start, end, [], bounds, rings) == expected
        else:
            assert pb._short_deck_walk(start, end, [], bounds, rings) is None
        assert pb.crew_walk(start, (0, 0), [], bounds, rings) == [], 'a blocked post has no walking route'


def test_diagonal_lounge_crew_leave_through_the_actual_door_before_joining_the_outdoor_route():
    layout = {'frame': {'latitude': 37, 'longitude': 127},
              'platform': {'corners_m': [[-12,-12], [12,-12], [12,12], [-12,12]]},
              'boarding_points': [{'gate': 'G1', 'lounge': {
                  'corners_m': [[-3,0], [0,-3], [3,0], [0,3]],
                  'crew_m': {'spots': [[0,0]], 'way': [[1,1], [2,2]], 'bearing_deg': 45}}}]}
    obstacles, bounds = pb.deck_obstacles(layout, pb.deck_axes(layout)[0])
    for role in pb.CREW_ROLES:
        station = pb.crew_station(layout, 'G1', role)
        path = pb.crew_way(station, (6, -4), obstacles, bounds)
        assert path[:3] == [(0,0), (1,1), (2,2)] and path[-1] == (6,-4)
        assert path[3][0] == pytest.approx(path[3][1]) and path[3][0] > 3.35
        assert all(not pb.crosses(a, b, obstacles[0]) for a,b in zip(path[3:], path[4:]))
        aircraft = ((2.3,2.3), (3,2.3), (3,3), (2.3,3))
        assert pb.crew_way(station, (6,-4), obstacles, bounds, [aircraft]) == []


def test_boarding_on_a_large_deck_keeps_the_full_graphs_exact_tie_break():
    bounds = (-60, -60, 60, 60)
    boxes = [(x, 30, x + 2, 33) for x in range(-30, 31, 6)]
    boxes.append((-1, -3, 1, 3))
    rings = (((2, 0), (3, -1), (4, 0), (3, 1)),)
    for start, end in [((-7, 0), (6, 0)), ((6, 0), (-7, 0)), ((-7, 3), (6, 3))]:
        expected = pb._whole_deck_walk(start, end, boxes, bounds, rings)
        assert pb._short_deck_walk(start, end, boxes, bounds, rings) == expected
        assert pb.route(start, end, boxes, bounds, rings) == expected


def test_a_walk_does_not_depend_on_the_walks_asked_for_before_it():
    asked = [(start, end, *deck(count)) for count in (12, 8, 3)
             for start, end in [((-55., -40.), (55., 40.)), ((-50., 30.), (50., -30.)), ((-55., 0.), (0., 42.))]]
    walks = [pb.route(*walk) for walk in asked]
    assert [pb.route(*walk) for walk in reversed(asked)] == walks[::-1]


def test_out_of_bounds_ends_are_refused():
    obstacles, bounds = deck()
    try:
        pb.route((-100., 0.), (0., 0.), obstacles, bounds)
    except ValueError as error:
        assert '데크를 벗어' in str(error)
    else:
        raise AssertionError('accepted a walk off the deck')


def test_repeated_flights_get_the_same_schedule_without_sharing_its_points():
    layout = generate_layout(validate_definition({
        'name': 'test', 'latitude': 37.5, 'longitude': 127, 'heading_deg': 37, 'gates': 3, 'platform_height_m': 20,
        'fatos': [{'role': 'takeoff'}, {'role': 'landing'}]}))
    gate = layout['gates'][0]['id']
    leg = fp._ground_leg('gate_out', 'test', fp.taxi_path(layout, gate, layout['fatos'][0]['id']), 'deck:VP', fp.AIRCRAFT)
    first = pb.prepare(layout, gate, 2, copy.deepcopy(leg))
    kept = copy.deepcopy(first)
    assert first['crew'] and len(first['crew']['path']) > 2
    for walk in (first, first['crew'], first['lounge']):
        walk['path'][0][0] = walk['distances_m'][0] = 1000.0
    assert pb.prepare(layout, gate, 2, copy.deepcopy(leg)) == kept


def test_a_parked_aircraft_lengthens_the_walk_of_the_stair_hand():
    # from their place in a lounge (two steps out of its door), round a parked aircraft, to beside the stair
    home, post, bounds = {'spot': (-9.5, 1.5), 'way': [(-9.0, 1.5), (-8.5, 1.5)]}, (4.0, 2.8), (-10.0, -10.0, 10.0, 10.0)
    aircraft = ((-1.0, -1.0), (1.0, -1.0), (1.0, 3.0), (-1.0, 3.0))
    straight = pb.crew_way(home, post, [], bounds)
    assert straight == [home['spot'], *home['way'], post], 'its place, the two steps out of the door, and straight to the stair'
    assert length(pb.crew_way(home, post, [], bounds, (aircraft,))) > length(straight)


def test_short_boarding_walks_do_not_look_at_the_rest_of_the_deck():
    bounds = (-120, -100, 120, 100)
    gates = [(x, 35, x + 3, 39) for x in range(-80, 81, 10)]
    # Include a boundary through the search window with all four corners outside.
    gates.extend([(-1, -2, 1, 2), (-2, 9, 2, 35), (-80, -9, 80, -8)])
    ring = ((4, 0), (5, -1), (6, 0), (5, 1))
    start, end = (-8, 0), (8, 0)
    expected = pb._whole_deck_walk(start, end, gates, bounds, (ring,))
    assert pb.route(start, end, gates, bounds, (ring,)) == expected
    assert pb._short_deck_walk(start, end, gates, bounds, (ring,)) == expected, 'the neighbourhood is enough'
    assert pb.route(start, end, gates[-3:], bounds, (ring,)) == expected, 'the boxes farther away change nothing'
    assert pb.route(start, end, gates[:-3], bounds, (ring,)) != expected, 'the near ones do'
