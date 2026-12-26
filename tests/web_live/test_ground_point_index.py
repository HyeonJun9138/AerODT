"""Static route indexing must preserve exact live ground-obstacle decisions."""
import math
import random
import sys
import time

from models import ground_routes as geometry
from tests.web_live.ground_route_scan import near_route, near_spot, segments


def test_dense_point_query_reuses_index_instead_of_scanning_every_segment():
    def fastest_s(count):
        route = geometry.route_geometry(tuple((float(i), 0.) for i in range(count)))
        spots = [geometry.route_geometry(((count/2+i, 0.),)) for i in range(100)]
        times = []
        for _ in range(40):
            began = time.perf_counter()
            for spot in spots:
                assert len(route.occupied_intervals(spot, 1.)) == 1
            times.append(time.perf_counter()-began)
        return min(times)
    # Thirty-two times as many segments are five more steps down the index, not thirty-two times the work.
    assert fastest_s(131073) < 8*fastest_s(4097)


def test_indexed_answers_match_linear_scan_on_every_kind_of_path():
    rng = random.Random(20260928)
    paths = [tuple((float(i), math.sin(i / 20.) * 10.) for i in range(513)),
             tuple((rng.uniform(-80., 80.), rng.uniform(-80., 80.)) for _ in range(129)),
             ((0., 0.), (0., 0.)),
             tuple((1e12 + i * .125, -1e12) for i in range(65)),
             tuple((math.cos(i*.0027)*.4, math.sin(i*.0027)*.4) for i in range(900))]
    for path in paths:
        route = geometry.route_geometry(path)
        for _ in range(80):
            anchor = rng.choice(route.points)
            radius = rng.choice([0., 1e-9, 1., 15., 10000.])
            x = anchor[0] + rng.choice([-radius, radius, math.nextafter(radius, math.inf)])
            y = anchor[1]
            start = rng.uniform(0., route.length_m)
            end = rng.choice([route.length_m, start, rng.uniform(start, route.length_m)])
            assert route.occupied_intervals(geometry.route_geometry(((x, y),)), radius, start, end) == near_spot(
                route, (x, y), radius, start, end)


def test_dense_occupied_intervals_preserve_tangency_clipping_and_live_point_updates():
    route = geometry.route_geometry(tuple((i * .5, math.sin(i / 50.) * 2.) for i in range(600)))
    for x, y, radius, start, end in [(100., 0., 7., 0., route.length_m),
                                    (120., 14., 14., 90., 160.),
                                    (100., 0., 0., 100., 100.),
                                    (100., -14., 14., 110., 150.)]:
        expected = []
        for _, a, b, origin, span in segments(route):
            if origin + span < start - geometry._EPS or origin > end + geometry._EPS:
                continue
            interval = geometry._circle_interval(a, b, (x, y), radius)
            if interval is not None:
                low, high = max(start, origin + span * interval[0]), min(end, origin + span * interval[1])
                if low <= high + geometry._EPS:
                    expected.append((low, high))
        assert route.occupied_intervals(geometry.route_geometry(((x, y),)), radius, start, end) == geometry._merge(expected)


def _crossings(count):
    route = geometry.route_geometry(tuple((float(i), 0.) for i in range(129)))
    return route, [geometry.route_geometry(((float(i), -20.), (float(i), 20.))) for i in range(10, 10+count)]


def test_a_route_shared_by_many_pairs_is_not_charged_to_each_of_them():
    # Once it was, and thirty aircraft on the ground filled the table on paper while they held a few megabytes: pairs
    # still in use were dropped and worked out again on every tick.
    route, others = _crossings(3)
    table = geometry.RouteOverlapTable(1 << 20)
    for other in others:
        assert table.occupied_intervals(route, other, 7.)
    assert len(table) == 3
    assert table.held_bytes < sys.getsizeof(route.points)


def test_pairs_stay_within_their_memory_and_the_one_in_use_stays_known():
    route, others = _crossings(60)
    single = geometry.RouteOverlapTable(1 << 20)
    single.occupied_intervals(route, others[0], 7.)
    capacity = 10*single.held_bytes
    table = geometry.RouteOverlapTable(capacity)
    for other in others:
        assert table.occupied_intervals(route, other, 7.) == near_route(route, other, 7.)
        table.occupied_intervals(route, others[0], 7.)
        assert 0 < table.held_bytes <= capacity
        assert table.held_bytes == len(table)*single.held_bytes
    known = len(table)
    table.occupied_intervals(route, others[0], 7.)
    assert len(table) == known
    for other in others[1:]:  # Forgotten, and right again.
        assert table.occupied_intervals(route, other, 7., 5., 90., 3., 30.) == near_route(route, other, 7., 5., 90., 3., 30.)


def test_memory_is_checked_again_when_one_large_pair_replaces_many_small_ones():
    route, others = _crossings(20)
    winding = geometry.route_geometry(tuple((60.+20.*math.cos(i*.05), 20.*math.sin(i*.05)) for i in range(500)))
    single = geometry.RouteOverlapTable(1 << 20)
    single.occupied_intervals(route, winding, 7.)
    for capacity in (single.held_bytes+200, single.held_bytes, 100):
        table = geometry.RouteOverlapTable(capacity)
        for other in others:
            table.occupied_intervals(route, other, 7.)
        assert table.occupied_intervals(route, winding, 7.) == single.occupied_intervals(route, winding, 7.)
        assert table.held_bytes <= max(capacity, single.held_bytes)


def test_world_scale_segments_match_the_linear_scan():
    route = geometry.route_geometry(tuple((1e100 if i % 2 else -1e100, float(i)) for i in range(129)))
    for radius in (0., 14., 1e90):
        assert route.occupied_intervals(geometry.route_geometry(((0., 50.),)), radius) == near_spot(
            route, (0., 50.), radius, 0., route.length_m)
