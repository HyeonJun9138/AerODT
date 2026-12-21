"""The passengers' walk across a deck is worked out once per deck, not per flight.

Profiling a 306-pair day put 81 of 81 seconds in this module: every plan
rebuilt the whole visibility graph of the deck's shelters and cabinets - tens
of thousands of segment tests - although the deck is the same for every flight
that uses it. The graph is now per deck geometry and the finished walk per
deck, stand and approach; a plan only ever joins its own two ends to a graph
that already exists. The answers are the same, to the metre and the second.
"""
import math
import pytest

from digital_twin.model_library import passenger_boarding as pb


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
    pb._GRAPHS.clear()
    for start, end in [((-55., -40.), (55., 40.)), ((-55., 0.), (0., 42.)), ((10., -44.), (-58., 30.)), ((0., 0.), (1., 1.))]:
        expected = brute_route(start, end, obstacles, bounds)
        got = pb.route(start, end, obstacles, bounds)
        assert got[0] == start and got[-1] == end
        assert abs(length(got) - length(expected)) < 1e-9, f'{length(got)} vs {length(expected)}'
        # And it never cuts through anything.
        for a, b in zip(got, got[1:]):
            assert not any(pb.crosses(a, b, box) for box in obstacles)


def test_distant_aircraft_pieces_need_no_clipping_and_near_edges_keep_the_original_walk(monkeypatch):
    bounds = (-10, -10, 10, 10)
    centred = ((-2, 0), (0, -2), (2, 0), (0, 2))
    distant = ((18, 20), (20, 18), (22, 20), (20, 22))
    clipped = []
    original = pb.crosses_ring

    def counted(a, b, ring):
        clipped.append(ring)
        return original(a, b, ring)

    monkeypatch.setattr(pb, 'crosses_ring', counted)
    for height, detour in [(0, [(0, -2)]), (2, []), (2 - 0.2e-6, []), (2 - 2e-6, [(0, 2)])]:
        start, end = (-7, height), (7, height)
        assert pb.route(start, end, [], bounds, (centred, distant)) == [start, *detour, end]
    assert centred in clipped
    assert distant not in clipped


def test_crowded_deck_keeps_the_full_walk_and_falls_back_for_a_long_detour():
    bounds = (-60, -60, 60, 60)
    remote = [((i, 30), (i + 1, 30), (i + 1, 32), (i, 32)) for i in range(0, 32, 4)]
    start, end = (-5, 0), (5, 0)
    assert pb.crew_walk(start, end, [], bounds, None) == [start, end]
    for height in (2, 24):
        ring = ((-1, -height), (1, -height), (1, height), (-1, height))
        rings = [ring, *remote]
        graph = pb.deck_graph([], bounds)
        expected = pb._visibility_route(start, end, [], bounds, rings, graph)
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
    graph = pb.deck_graph(boxes, bounds)
    for start, end in [((-7, 0), (6, 0)), ((6, 0), (-7, 0)), ((-7, 3), (6, 3))]:
        expected = pb._visibility_route(start, end, boxes, bounds, rings, graph)
        assert pb._short_deck_walk(start, end, boxes, bounds, rings) == expected
        assert pb.route(start, end, boxes, bounds, rings) == expected


def test_the_deck_graph_is_built_once_and_a_walk_then_costs_only_its_own_two_ends():
    obstacles, bounds = deck()
    pb._GRAPHS.clear()
    calls = {'n': 0}
    original = pb.crosses
    def counting(a, b, box):
        calls['n'] += 1
        return original(a, b, box)
    pb.crosses = counting
    try:
        pb.route((-55., -40.), (55., 40.), obstacles, bounds)
        first = calls['n']
        calls['n'] = 0
        pb.route((-50., 30.), (50., -30.), obstacles, bounds)
        second = calls['n']
    finally:
        pb.crosses = original
    assert len(pb._GRAPHS) == 1
    # Two ends against every corner is a small fraction of every corner
    # against every other corner.
    assert second < first / 8, f'{second} tests after the graph exists, {first} to build it'


def test_out_of_bounds_ends_are_refused_before_any_graph_is_built():
    obstacles, bounds = deck()
    pb._GRAPHS.clear()
    try:
        pb.route((-100., 0.), (0., 0.), obstacles, bounds)
    except ValueError as error:
        assert '데크를 벗어' in str(error)
    else:
        raise AssertionError('accepted a walk off the deck')
    assert not pb._GRAPHS


def test_graphs_and_walks_are_bounded_caches():
    pb._GRAPHS.clear()
    for k in range(pb._GRAPH_LIMIT + 5):
        pb.deck_graph([(k, 0., k + 1., 1.)], (-10., -10., 100., 10.))
    assert len(pb._GRAPHS) == pb._GRAPH_LIMIT
    assert pb._WALK_LIMIT >= 256, 'a day of flights between a couple of dozen decks fits'


def test_repeated_flights_reuse_crew_walk_without_sharing_projected_points(monkeypatch):
    route_calls = []
    original = pb.route

    def counted(*args, **kwargs):
        route_calls.append(args[:2])
        return original(*args, **kwargs)

    monkeypatch.setattr(pb, 'route', counted)
    # the stair hand from their place in a lounge (two steps out of its door), round a parked aircraft, to the stair
    home = {'spot': (-9.5, 1.5), 'way': [(-9.0, 1.5), (-8.5, 1.5)], 'bearing_deg': 90.0}
    step, door = (3.5, 1.5), (4.5, 1.5)
    forward, right, bounds = (0.0, 1.0), (1.0, 0.0), (-10.0, -10.0, 10.0, 10.0)
    rings = (((-1.0, -1.0), (1.0, -1.0), (1.0, 3.0), (-1.0, 3.0)),)
    pb._crew_walk.cache_clear()
    first = pb._crew(home, step, door, forward, right, 1, [], bounds, rings, list)
    assert first and len(first['path']) > 2
    reference = first['path'][0].copy()
    first['path'][0][0] = 1000.0
    first['distances_m'][0] = 1000.0
    second = pb._crew(home, step, door, forward, right, 1, [], bounds, rings,
                      lambda point: [point[0] + 20, point[1]])
    assert len(route_calls) == 1
    assert second['path'][0] == [reference[0] + 20, reference[1]]
    assert second['distances_m'][0] == 0.0
    assert second['face'] == [door[0] + 20, door[1]]
    without_aircraft = pb._crew(home, step, door, forward, right, 1, [], bounds, (), list)
    assert len(route_calls) == 2
    assert len(without_aircraft['path']) == 4, 'its place, the two steps out of the door, and straight to the stair'


def test_short_boarding_walks_do_not_build_visibility_for_the_rest_of_the_deck(monkeypatch):
    bounds = (-120, -100, 120, 100)
    gates = [(x, 35, x + 3, 39) for x in range(-80, 81, 10)]
    # Include a boundary through the search window with all four corners outside.
    gates.extend([(-1, -2, 1, 2), (-2, 9, 2, 35), (-80, -9, 80, -8)])
    ring = ((4, 0), (5, -1), (6, 0), (5, 1))
    start, end = (-8, 0), (8, 0)
    full = pb.deck_graph(gates, bounds)
    expected = pb._visibility_route(start, end, gates, bounds, (ring,), full)
    pb._GRAPHS.clear()
    visits = []
    original = pb.crosses

    def check(a, b, box):
        visits.append(box)
        return original(a, b, box)

    monkeypatch.setattr(pb, 'crosses', check)
    assert pb.route(start, end, gates, bounds, (ring,)) == expected
    assert not set(gates[:-3]).intersection(visits)
    assert gates[-1] in visits
    assert len(pb._GRAPHS) == 0, "per-walk windows must not evict full deck graphs"
