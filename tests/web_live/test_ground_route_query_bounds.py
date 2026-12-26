"""Reject disjoint static routes before building segment-pair cache entries."""
import math

import pytest

from models import ground_routes as geometry
from tests.web_live.ground_route_scan import near_route


@pytest.mark.parametrize('partial', [False, True])
def test_distant_route_does_not_materialize_empty_segment_groups(partial):
    own = geometry.route_geometry(((0., 0.), (100., 0.)))
    other = geometry.route_geometry(tuple((float(i), 1000.) for i in range(1001)))
    table = geometry.RouteOverlapTable(1 << 20)
    assert table.occupied_intervals(own, other, 14., other_start_m=1. if partial else 0.) == ()
    assert len(table) == 0 and table.held_bytes == 0  # Nothing was prepared for the pair.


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


def test_empty_pair_does_not_prepare_partial_ranges():
    # Bounding boxes overlap, but the diagonal routes remain far apart.
    own = geometry.route_geometry(((0., 0.), (100., 100.)))
    other = geometry.route_geometry(tuple((i*.5, 50.+i*.5) for i in range(101)))
    table = geometry.RouteOverlapTable(1 << 20)
    assert table.occupied_intervals(own, other, 1., other_start_m=10., other_end_m=20.) == ()
    assert table.occupied_intervals(own, other, 1.) == ()
    assert len(table) == 1 and table.held_bytes < 4*len(other.points)  # Known to be empty: not one number for a segment.


def test_dense_pair_matches_scalar_segment_cells_and_clipped_queries_bit_for_bit():
    a = geometry.route_geometry(tuple((i*.5, math.sin(i/10.)*10) for i in range(180)))
    b = geometry.route_geometry(tuple((i*.7, math.cos(i/13.)*8) for i in range(130)))
    for own, other in ((a, b), (b, a)):
        for a0, a1 in [(0., None), (12., 33.)]:
            for b0, b1 in [(0., None), (8.5, 39.5), (20., 20.), (0., 30.), (own.length_m/3, None)]:
                assert own.occupied_intervals(other, 7.125, a0, a1, b0, b1) == near_route(own, other, 7.125, a0, a1, b0, b1)


def test_union_keeps_nested_intervals_and_epsilon_gaps():
    nested = [(0., 100.), (3., 5.), (7., 8.), (100.+geometry._EPS/2, 101.), (102., 103.)]
    apart = [(0., 1.), (1.+geometry._EPS*2, 2.)]
    assert geometry._merge(nested) == geometry._merge(nested[::-1]) == ((0., 101.), (102., 103.))
    assert geometry._merge(apart) == geometry._merge(apart[::-1]) == tuple(apart)
    assert geometry._merge([]) == ()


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
