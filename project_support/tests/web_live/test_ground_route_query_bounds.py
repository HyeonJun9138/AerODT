"""Reject disjoint static routes before building segment-pair cache entries."""
import math

import pytest

from digital_twin.model_library import ground_routes as geometry


@pytest.mark.parametrize('partial', [False, True])
def test_distant_route_does_not_materialize_empty_segment_groups(monkeypatch, partial):
    own = geometry.route_geometry(((0., 0.), (100., 0.)))
    other = geometry.route_geometry(tuple((float(i), 1000.) for i in range(1001)))

    def forbidden(*args):
        pytest.fail('disjoint route reached segment-pair preparation')

    monkeypatch.setattr(geometry, '_static_intervals', forbidden)
    monkeypatch.setattr(geometry, '_segment_range_intervals', forbidden)
    monkeypatch.setattr(geometry, '_conflict_cells', forbidden)
    assert own.occupied_intervals(other, 14., other_start_m=1. if partial else 0.) == ()


@pytest.mark.parametrize('partial', [False, True])
def test_route_bounds_keep_the_existing_padded_tangency(partial):
    own = geometry.route_geometry(((0., 0.), (100., 0.)))
    radius = geometry._route_cache_clearance(14.)
    for offset in (14., radius, math.nextafter(radius, -math.inf)):
        other = geometry.route_geometry(((0., offset), (50., offset), (100., offset)))
        args = {'other_start_m': 10., 'other_end_m': 90.} if partial else {}
        assert own.occupied_intervals(other, 14., **args)


def test_disjoint_routes_still_validate_clearance():
    own = geometry.route_geometry(((0., 0.), (100., 0.)))
    other = geometry.route_geometry(((0., 1000.), (100., 1000.)))
    for radius in (-1., math.inf, math.nan):
        with pytest.raises(ValueError):
            own.occupied_intervals(other, radius)


def test_empty_pair_does_not_prepare_partial_ranges(monkeypatch):
    # Bounding boxes overlap, but the diagonal routes remain far apart.
    own = geometry.route_geometry(((0., 0.), (100., 100.)))
    other = geometry.route_geometry(((0., 50.), (50., 100.)))
    assert not geometry._conflict_cells(own, other, geometry._route_cache_clearance(1.))
    monkeypatch.setattr(geometry, '_segment_range_intervals',
                        lambda *args: pytest.fail('empty pair rebuilt a clipped range'))
    assert own.occupied_intervals(other, 1., other_start_m=10., other_end_m=20.) == ()


def test_vector_preparation_is_shared_across_pairs_and_boundary_queries(monkeypatch):
    pytest.importorskip('numpy')
    paths = [geometry.route_geometry(tuple((i*.5, math.sin(i/20.)+offset) for i in range(257)))
             for offset in (0., 3., 6.)]
    prepared = []
    original = geometry._vector_segment_data

    def prepare(rows):
        prepared.append(id(rows))
        return original(rows)

    monkeypatch.setattr(geometry, '_vector_segment_data', prepare)
    geometry._conflict_cells.cache_clear()
    for other in paths[1:]:
        geometry._conflict_cells(paths[0], other, 7.)
        geometry._raw_cells_for_segment(paths[0], other, 7., 50)
    assert len(prepared) == len(set(prepared)) == 3
    assert all(not column.flags.writeable for path in paths for column in path._vector_data)
    assert geometry._route_retained_bytes(paths[0]) >= sum(column.nbytes for column in paths[0]._vector_data)


def test_reused_vector_columns_preserve_scalar_segment_cells_bit_for_bit(monkeypatch):
    pytest.importorskip('numpy')
    a = geometry.route_geometry(tuple((i*.5, math.sin(i/10.)*10) for i in range(180)))
    b = geometry.route_geometry(tuple((i*.7, math.cos(i/13.)*8) for i in range(130)))
    monkeypatch.setattr(geometry, '_INLINE_CELLS', 1_000_000)
    vector = tuple(geometry._conflict_cells.__wrapped__(a, b, 7.125))
    monkeypatch.setattr(geometry, '_np', None)
    scalar = tuple(geometry._conflict_cells.__wrapped__(a, b, 7.125))
    assert vector == scalar


def test_packed_vector_unions_match_scalar_groups_and_clipped_queries(monkeypatch):
    pytest.importorskip('numpy')
    a = geometry.route_geometry(tuple((i*.5, math.sin(i/10.)*10) for i in range(180)))
    b = geometry.route_geometry(tuple((i*.7, math.cos(i/13.)*8) for i in range(130)))
    radius = geometry._route_cache_clearance(7.125)
    geometry._conflict_cells.cache_clear()
    vector = geometry._conflict_cells(a, b, radius)
    assert vector.inline_groups is None
    queries = [(a0, a1, b0, b1) for a0, a1 in [(0., None), (12., 33.)]
               for b0, b1 in [(0., None), (8.5, 39.5), (20., 20.)]]
    expected = [a.occupied_intervals(b, 7.125, *args) for args in queries]
    monkeypatch.setattr(geometry, '_np', None)
    scalar = geometry._conflict_cells.__wrapped__(a, b, radius)
    assert vector.count == scalar.count
    assert vector.interval_groups == scalar.interval_groups
    assert vector.block_unions == scalar.block_unions
    for cache in (geometry._conflict_cells, geometry._static_intervals,
                  geometry._segment_range_intervals, geometry._raw_cells_for_segment):
        cache.cache_clear()
    assert [a.occupied_intervals(b, 7.125, *args) for args in queries] == expected


def test_vector_union_keeps_empty_groups_nested_intervals_and_epsilon_gaps():
    np = pytest.importorskip('numpy')
    intervals = [(2, 0., 100.), (2, 3., 5.), (2, 7., 8.),
                 (2, 100.+geometry._EPS/2, 101.), (2, 102., 103.),
                 (4, 0., 1.), (4, 1.+geometry._EPS*2, 2.)]
    indices, lows, highs = (np.array(column) for column in zip(*reversed(intervals)))
    actual = geometry._vector_interval_groups(indices, lows, highs, 6)
    expected = tuple(b''.join(geometry._INTERVAL.pack(low, high) for low, high in
                     geometry._merge((low, high) for j, low, high in intervals if j == i))
                     for i in range(6))
    assert actual == expected
    assert geometry._vector_interval_groups(np.array([], dtype=int), np.array([]), np.array([]), 3) == (b'',)*3


def test_facility_egress_matches_ordered_individual_queries_at_clip_boundaries():
    route = geometry.route_geometry(((0., 0.), (50., 0.), (100., 0.)))
    configured = tuple(geometry.route_geometry(path) for path in (
        ((70., 30.), (70., -30.)), tuple(reversed(route.points)), ((40., 1.),),
        ((30., 8.), (90., 8.)), ((300., 200.), (350., 200.))))
    for radius in (7.9999999, 8., 8.00000001, 20.):
        def reference(start, routes):
            return [zone for other in routes if not geometry.same_route_geometry(route, other)
                    for zone in route.occupied_intervals(other, radius, start)]
        ends = [hi for _, hi in reference(0., configured)]
        for start in [0., 30., 100., *(hi+offset for hi in ends for offset in
                      (0., geometry._EPS/2, 2*geometry._EPS) if hi+offset <= 100.)]:
            for routes in (configured, configured[::-1], configured[:2]):
                assert list(route.potential_egress_intervals(routes, radius, start)) == reference(start, routes)
