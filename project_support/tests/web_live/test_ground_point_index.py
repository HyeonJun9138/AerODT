"""Static route indexing must preserve exact live ground-obstacle decisions."""
import math
import random
from types import SimpleNamespace

import pytest

from digital_twin.model_library import ground_routes as geometry


def _linear_candidates(route, x, y, margin, start, end):
    return [row for row in geometry._bounded_segments(route)
            if not (row[3] + row[4] < start - geometry._EPS or row[3] > end + geometry._EPS)
            and not (x < row[5] - margin or x > row[7] + margin
                     or y < row[6] - margin or y > row[8] + margin)]


@pytest.mark.parametrize('numpy_available', [False, True])
def test_dense_point_query_reuses_index_instead_of_scanning_every_segment(monkeypatch, numpy_available):
    if not numpy_available:
        monkeypatch.setattr(geometry, '_np', None)
    route = geometry.route_geometry(tuple((float(i), 0.) for i in range(4097)))
    reads = []

    class CountingRows(tuple):
        def __iter__(self):
            for row in super().__iter__():
                reads.append(row[0])
                yield row

        def __getitem__(self, key):
            result = super().__getitem__(key)
            if isinstance(key, slice):
                reads.extend(row[0] for row in result)
            else:
                reads.append(result[0])
            return result

    route.__dict__['_bounded'] = CountingRows(geometry._bounded_segments(route))
    # Static preparation may inspect the route once, but subsequent live points
    # must neither rebuild array boxes nor visit thousands of distant segments.
    geometry._point_candidates(route, 2000., 0., 1., 0., route.length_m)
    reads.clear()
    monkeypatch.setattr(geometry.RouteGeometry, '_boxes', property(
        lambda _: pytest.fail('live point query still scans the whole route array')))
    actual = geometry._point_candidates(route, 2001., 0., 1., 0., route.length_m)
    assert [row[0] for row in actual] == [1999, 2000, 2001, 2002]
    assert len(reads) <= 32


def test_indexed_candidates_match_linear_scan_in_exact_route_order():
    rng = random.Random(20260928)
    paths = [tuple((float(i), math.sin(i / 20.) * 10.) for i in range(513)),
             tuple((rng.uniform(-80., 80.), rng.uniform(-80., 80.)) for _ in range(129)),
             ((0., 0.), (0., 0.)),
             tuple((1e12 + i * .125, -1e12) for i in range(65))]
    for path in paths:
        route = geometry.route_geometry(path)
        for _ in range(80):
            anchor = rng.choice(route.points)
            margin = rng.choice([0., 1e-9, 1., 15., 10000.])
            x = anchor[0] + rng.choice([-margin, margin, math.nextafter(margin, math.inf)])
            y = anchor[1]
            start = rng.uniform(0., route.length_m)
            end = rng.choice([route.length_m, start, rng.uniform(start, route.length_m)])
            assert geometry._point_candidates(route, x, y, margin, start, end) == _linear_candidates(
                route, x, y, margin, start, end)


def test_dense_occupied_intervals_preserve_tangency_clipping_and_live_point_updates():
    route = geometry.route_geometry(tuple((i * .5, math.sin(i / 50.) * 2.) for i in range(600)))
    for x, y, radius, start, end in [(100., 0., 7., 0., route.length_m),
                                    (120., 14., 14., 90., 160.),
                                    (100., 0., 0., 100., 100.),
                                    (100., -14., 14., 110., 150.)]:
        expected = []
        for _, a, b, origin, span in geometry._segments(route):
            if origin + span < start - geometry._EPS or origin > end + geometry._EPS:
                continue
            interval = geometry._circle_interval(a, b, (x, y), radius)
            if interval is not None:
                low, high = max(start, origin + span * interval[0]), min(end, origin + span * interval[1])
                if low <= high + geometry._EPS:
                    expected.append((low, high))
        assert route.occupied_intervals(geometry.route_geometry(((x, y),)), radius, start, end) == geometry._merge(expected)


def test_conflict_cache_does_not_recount_shared_route_points_for_each_pair(monkeypatch):
    route = geometry.route_geometry(tuple((float(i), 0.) for i in range(129)))
    others = [geometry.route_geometry(((float(i), -20.), (float(i), 20.))) for i in (20, 40, 60)]
    geometry._conflict_cells.cache_clear()
    counted = []
    original = geometry._route_retained_bytes

    def count(item):
        counted.append(item)
        return original(item)

    monkeypatch.setattr(geometry, '_route_retained_bytes', count)
    for other in others:
        assert geometry._conflict_cells(route, other, 7.)
    assert sum(item is route for item in counted) == 1
    assert geometry._conflict_cells.cache_info().bytes <= geometry._CONFLICT_CACHE_MAX_BYTES


def test_point_index_storage_is_charged_and_eviction_recharges_a_shared_route(monkeypatch):
    route = geometry.route_geometry(tuple((float(i), 1.) for i in range(65)))
    a = geometry.route_geometry(((20., -20.), (20., 20.)))
    b = geometry.route_geometry(((40., -20.), (40., 20.)))
    geometry._conflict_cells.cache_clear()
    monkeypatch.setattr(geometry, '_CONFLICT_CACHE_MAX_ENTRIES', 1)
    geometry._conflict_cells(route, a, 7.)
    assert route._point_tree
    assert geometry._route_retained_bytes(route) > sum(geometry.sys.getsizeof(node) for node in route._point_tree)
    geometry._conflict_cells(route, b, 7.)
    info = geometry._conflict_cells.cache_info()
    assert info.currsize == 1 and info.evictions == 1
    geometry._conflict_cells.cache_clear()
    geometry._conflict_cells(route, b, 7.)
    assert geometry._conflict_cells.cache_info().bytes == info.bytes
    geometry._conflict_cells.cache_clear()


def test_point_index_has_linear_size_even_for_world_scale_segments():
    route = geometry.route_geometry(tuple((1e100 if i % 2 else -1e100, float(i)) for i in range(129)))
    assert len(route._point_tree) < len(route.points)
    assert geometry._point_candidates(route, 0., 50., 1e90, 0., route.length_m) == _linear_candidates(
        route, 0., 50., 1e90, 0., route.length_m)


def test_cache_byte_limit_is_rechecked_after_the_last_shared_key_is_evicted(monkeypatch):
    monkeypatch.setattr(geometry, '_CONFLICT_CACHE_MAX_BYTES', 2500)
    monkeypatch.setattr(geometry, '_route_retained_bytes', lambda _: 1000)

    @geometry._bounded_conflict_cache
    def cached(route, other, radius):
        return SimpleNamespace(disjoint=False, retained_bytes=lambda: 100 if other == 'first' else 400)

    cached('shared', 'first', 7.)
    assert cached.cache_info().currsize == 1
    answer = cached('shared', 'second', 7.)
    assert answer.retained_bytes() == 400
    assert cached.cache_info().bytes <= 2500
