"""Building clearance on the offset lane, over phase joins and at the FATO."""
import gc
import math
import weakref

import pytest

from engine.simulation.mission_phases import Phase
from engine.simulation.route_clearance import RouteClearance


def _point(east, height, north=0):
    return (37.5 + north / 111320, 127 + east / (111320 * math.cos(math.radians(37.5))), height)


class Buildings:
    def __init__(self, roofs):
        self.roofs = roofs

    def top_agl(self, lat, lon, radius):
        x = (lon - 127) * 111320 * math.cos(math.radians(37.5))
        y = (lat - 37.5) * 111320
        if x < 800:
            return None
        return max((height for east, north, height in self.roofs if math.hypot(east-x, north-y) <= radius),
                   default=0.)


def _phases():
    return [Phase(stage, stage, [_point(x, z) for x, z in vertices], duration, speed)
            for stage, vertices, duration, speed in (
                ('takeoff', [(0, 45), (0, 70)], 10, 2.5),
                ('climb', [(0, 70), (1400, 150)], 70, 20),
                ('cruise', [(1400, 150), (4000, 150)], 65, 40),
                ('descent', [(4000, 150), (5300, 95), (5800, 70)], 100, 18),
                ('landing', [(5800, 70), (5800, 45)], 10, 2.5))]


def _protect(phases, roofs, ground=30):
    return RouteClearance(Buildings(roofs), lambda a, b, default: ground, 150).protect(
        phases, 30, {'takeoff': 30, 'landing': 30})


def test_route_clears_offset_cruise_and_final_buildings_with_continuous_profile():
    phases = _phases()
    original = [list(phase.points) for phase in phases]
    # Tall first roof is off the centreline but inside a captured turn's sweep.
    _protect(phases, [(2993, 155, 205), (5680, 35, 180)])
    assert phases[2].at_fraction((2993-1400)/2600)[2] >= 30+205+45
    assert phases[3].at_fraction((5680-4000)/1800)[2] >= 30+180+45
    for index in range(1, 4):
        assert set(p[:2] for p in original[index]) <= set(p[:2] for p in phases[index].points)
        assert phases[index-1].points[-1] == phases[index].points[0]
    assert phases[3].points[-1] == phases[4].points[0]
    assert phases[0].points[0] == original[0][0] and phases[-1].points[-1] == original[-1][-1]
    assert phases[-1].duration_s == pytest.approx((phases[-1].points[0][2]-45)/2.5)
    climb = phases[1].detail['building_clearance']
    assert 0 < climb['covered_samples'] < climb['samples']
    assert phases[3].detail['building_clearance']['maximum_raise_m'] > 100


def test_empty_and_unknown_cells_preserve_geometry_and_distinguish_coverage():
    phases = _phases()
    original = list(phases)
    _protect(phases, [])
    assert phases == original
    climb = phases[1].detail['building_clearance']
    assert 0 < climb['covered_samples'] < climb['samples']
    cruise = phases[2].detail['building_clearance']
    assert cruise['covered_samples'] == cruise['samples']


def test_missing_terrain_reported_and_fixed_landing_column_rejects_obstruction():
    phases = _phases()
    _protect(phases, [(2490, 0, 170)], ground=None)
    assert phases[2].detail['building_clearance']['terrain_fallback_samples'] > 0
    assert phases[2].at_fraction((2490-1400)/2600)[2] >= 30+170+45
    with pytest.raises(ValueError, match='FATO'):
        _protect(_phases(), [(5808, 0, 35)])


def test_hillside_building_off_the_flown_lane_uses_the_elevated_roof_base():
    phases = _phases()

    def hillside(lat, lon, default):
        return 95 if lat > _point(0, 0, 110)[0] else 30

    clearance = RouteClearance(Buildings([(2993, 150, 205)]), hillside, 150)
    clearance.protect(phases, 30, {'takeoff': 30, 'landing': 30})
    assert phases[2].at_fraction((2993-1400)/2600)[2] >= 95+205+45


@pytest.mark.parametrize(('building', 'terrain', 'reason'), [
    (None, 30., 'FATO 건물'), (0., None, 'FATO 지형'), (0., 30., '항로 주변 건물')])
def test_dispatch_requires_coverage_at_pads_and_along_route(building, terrain, reason):
    class Survey:
        require_coverage = True

        def top_agl(self, lat, lon, radius):
            return building if radius < 20 else None

    with pytest.raises(ValueError, match=reason):
        RouteClearance(Survey(), lambda a, b, fallback: terrain, 150).protect(
            _phases(), 30., {'takeoff': 30., 'landing': 30.})


def test_missing_terrain_between_verified_pads_blocks_dispatch_even_on_open_ground():
    class OpenGround:
        require_coverage = True

        def top_agl(self, lat, lon, radius):
            return 0.

    def terrain(lat, lon, default):
        return None if _point(2500, 0)[1] < lon < _point(3000, 0)[1] else 30.

    with pytest.raises(ValueError, match='항로 주변 지형'):
        RouteClearance(OpenGround(), terrain, 150).protect(
            _phases(), 30., {'takeoff': 30., 'landing': 30.})


def test_batched_clearance_keeps_inclusive_posts_fallback_and_missing_coverage():
    calls = []

    def window(south, north, west, east, scale):
        calls.append((south, north, west, east, scale))
        return 85., True

    def scalar(*_):
        pytest.fail("the same raster posts should not be read a second time")

    clearance = RouteClearance(None, scalar, 150, terrain_window=window)
    assert clearance.ground_peak(0., 0., 15, 60.) == (85., True)
    assert clearance.ground_peak(0., 0., 15, 102.) == (102., True)
    assert calls == [(-1, 1, -1, 1, 3600)]


def test_batched_clearance_preserves_scalar_coverage_if_acceleration_is_unavailable():
    def unavailable(*_):
        raise ImportError("optional array reader unavailable")

    clearance = RouteClearance(None, lambda lat, lon, _: 185. if lat > 0 and lon < 0 else 2.,
                               150, terrain_window=unavailable)
    assert clearance.ground_peak(0., 0., 15, 0.) == (185., False)


def test_a_survey_does_not_keep_the_one_alive_who_owns_it_and_is_asked_by_it():
    class Owner(Buildings):
        def ground(self, latitude, longitude, fallback):
            return 30.

        def window(self, south, north, west, east, posts_per_degree):
            return 30., False

    owner = Owner([(2993, 155, 205)])
    owner.clearance = RouteClearance(owner, owner.ground, 150, terrain_window=owner.window)
    owner.clearance.protect(_phases(), 30, {'takeoff': 30, 'landing': 30})
    gone = weakref.ref(owner)
    del owner
    gc.collect()
    assert gone() is None
