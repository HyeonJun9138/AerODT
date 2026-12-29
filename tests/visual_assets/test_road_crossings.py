"""Assertions against the local RL01 survey. No osmium/PBF needed for CI."""
import hashlib
import json
import math
from pathlib import Path
import struct
import sys

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_road_crossings as cross  # noqa: E402

ASSETS = ROOT / "models/visual_assets/environment/street_lights"
PAINT = {"highway": "crossing", "crossing": "marked"}
WALK = {"highway": "footway", "footway": "crossing", "crossing:markings": "zebra"}
MAIN = {"highway": "primary", "lanes": "5", "lanes:forward": "3", "lanes:backward": "2", "width": "16"}


def road(**tags):
    return cross.Arm((1., 0.), True, {**MAIN, **tags})


def walk(**tags):
    return cross.Arm((0., 1.), True, {**WALK, **tags})


def stripe(node=PAINT, paths=None, streets=None):
    return cross.resolve(81, (0., 0.), node, paths or [], streets or [road()])


@pytest.mark.parametrize("tags", [
    {"highway": "traffic_signals"}, {"highway": "crossing"}, {"crossing": "traffic_signals"},
    {"crossing": "uncontrolled"}, {"crossing": "yes"}, {"crossing:signals": "yes"},
    {"crossing": "unmarked"}, {"crossing": "zebra;unmarked"}, {"crossing:markings": "no"},
    {"crossing": "marked", "crossing:markings": "lines"}, {"crossing:markings": "ladder"},
])
def test_no_generic_crossings_signals_or_non_zebra_lines(tags):
    assert stripe(tags) is None


@pytest.mark.parametrize("tags", [
    {"access": "no"}, {"access": "private"}, {"foot": "no"}, {"layer": "1"}, {"layer": "-1"},
    {"level": "2"}, {"bridge": "yes"}, {"tunnel": "yes"}, {"covered": "yes"},
    {"location": "underground"}, {"surface": "gravel"}, {"surface": "unpaved"}, {"indoor": "yes"},
])
def test_restrictions_on_either_path_prevent_drawing(tags):
    assert stripe({**PAINT, **tags}, [walk()]) is None
    assert stripe(paths=[walk(**tags)]) is None
    assert stripe(streets=[road(**tags)]) is None


def test_veto_wins_and_cycle_path_only_is_not_a_pedestrian_crossing():
    assert not stripe({"crossing": "unmarked"}, [walk()])
    assert not stripe(paths=[walk(**{"crossing:markings": "no"})])
    assert not stripe(paths=[walk(highway="cycleway", cycleway="crossing")])
    assert not stripe(streets=[road(highway="motorway")])
    assert not stripe(streets=[road(**{"vehicle": "no"})])
    assert not stripe({}, [cross.Arm((0, 1), False, WALK)])
    assert stripe({"highway": "crossing"}, [walk()])
    assert stripe({"highway": "traffic_signals"}, [walk()]).signals


def test_local_direction_width_and_approach_side_are_consistent():
    assert cross.tangent([(0, -1), (0, 0), (13, 0)], 1) == pytest.approx((2**-.5, 2**-.5))
    assert cross.tangent([(0, 0), (0, 0)], 1) is None
    regular = stripe()
    assert regular.walk == (0., -1.) and regular.forward == (1., 0.)
    assert regular.width == 16 and regular.span == 16 and regular.backward == 6
    assert not regular.traced and not regular.signals
    traced = stripe({"crossing": "traffic_signals"}, [walk(width="3.5 m")], [road(oneway="-1")])
    assert traced.traced and traced.signals and traced.width == 14
    assert traced.forward == (-1., 0.) and traced.walk == (0., 1.) and traced.backward == 0
    assert not stripe({"highway": "traffic_signals"}, [walk(**{"crossing:signals": "no"})]).signals
    assert stripe({"crossing:markings": "zebra:double"}, [walk(width="NaN")]).width == 16
    assert stripe({"crossing": "zebra"}, [walk(width="0.3")]).width == 16
    assert stripe(streets=[cross.Arm((1, 0), True, {"highway": "tertiary"})]).backward == 8
    tags = {"highway": "secondary", "lanes": "3", "lanes:forward": "1"}
    assert stripe(streets=[cross.Arm((1, 0), True, tags)]).backward == 11
    grid = cross.Grid(127, 37, 2, 2)
    cross.pack(grid, traced)
    assert grid.lines[3] == {(0, -32, 0, 32, 32768, (14 << 8) | 32 | 16)}


def test_stop_bars_only_on_approach_to_a_connected_intersection():
    west, east = 18, 20
    links = {81: {west, east}, west: {81, 17}, east: {81, 21, 22}, 17: {west}, 21: {east}, 22: {east}}
    points = {81: (0, 0), west: (-10, 0), 17: (-44, 0), east: (11, 0), 21: (23, 0), 22: (11, 20)}
    lit = {"highway": "traffic_signals"}
    two_way = stripe(lit, [walk()])
    entering = stripe(lit, [walk()], [road(oneway="yes")])
    exiting = stripe(lit, [walk()], [road(oneway="-1")])
    assert cross.stop_approaches(two_way, links, points) == 64
    assert cross.stop_approaches(entering, links, points) == 64
    assert cross.stop_approaches(exiting, links, points) == 0
    assert cross.stop_approaches(stripe(), links, points) == 0
    assert cross.stop_approaches(two_way, {}, {}) == 0
    flipped = {k: (-x, y) for k, (x, y) in points.items()}
    assert cross.stop_approaches(two_way, links, flipped) == 128
    links[west].add(15)
    points[15] = (-10, 11)
    assert cross.stop_approaches(two_way, links, points) == 0  # junctions on both sides
    points[west], points[east] = (-45, 0), (52, 0)
    assert cross.stop_approaches(two_way, links, points) == 192  # isolated mid-block signal
    assert cross.stop_approaches(exiting, links, points) == 64


def test_skew_corrects_the_span_and_dedup_preserves_two_carriageways():
    skew = cross.Arm((.6, .8), True, WALK)
    traced = stripe(paths=[skew])
    assert traced.span == pytest.approx(20)
    assert traced.walk == pytest.approx((-.6, -.8))
    assert not stripe(paths=[cross.Arm((1, 0), True, WALK)])
    side_road = cross.Arm((0, 1), False, {"highway": "residential"})
    assert not stripe(streets=[road(), side_road])
    assert stripe(paths=[walk()], streets=[road(), side_road]).span == 16
    first = cross.resolve(1, (0., 0.), PAINT, [walk()], [road(), road()])
    duplicate = cross.resolve(2, (.35, .15), PAINT, [], [road()])
    island = cross.resolve(3, (.2, 13.), PAINT, [walk()], [road()])
    assert list(cross.unique([duplicate, island, first])) == [first, island]


def test_paired_school_crossings_fit_the_road_and_do_not_put_stop_lines_in_the_junction():
    s = 2**-.5
    paths = [cross.Arm((s, s), True, WALK, 19.), cross.Arm((s, -s), True, WALK, 16.)]
    streets = [road(), cross.Arm((0, 1), True, {"highway": "tertiary"})]
    pair = cross.diagonal_pair(42, (0., 0.), {"highway": "traffic_signals"}, paths, streets)
    assert len(list(cross.unique(pair))) == 2
    for stripe in pair:
        assert not stripe.signals
        assert stripe.span*.5*s + stripe.width*.125*s <= 8.
    assert not cross.diagonal_pair(42, (0., 0.), PAINT, paths[:1], streets)
    assert not cross.diagonal_pair(42, (0., 0.), PAINT, paths, streets[:1])
    assert not cross.diagonal_pair(42, (0., 0.), {"crossing": "unmarked"}, paths, streets)


def test_rl01_asset_matches_pavement_metadata_and_direction_contract():
    source = json.loads((ASSETS / "crossing_sources.json").read_bytes())
    roads = json.loads((ASSETS / "pavement_sources.json").read_bytes())
    for key in ("attribution", "license", "copyright", "input", "input_sha256"):
        assert source[key] == roads[key]
    assert source["pavement_sha256"] == roads["capital"]["sha256"]
    data = (ASSETS / "capital_crossings.bin").read_bytes()
    stats = source["capital"]
    assert hashlib.sha256(data).hexdigest() == stats["sha256"]
    magic, cols, rows, count, lon, lat = struct.unpack_from("<4sIIIdd", data)
    assert (magic, lon, lat, cols, rows) == (b"RL01", *cross.REGIONS["capital"])
    assert count == stats["count"] and 14000 < stats["traced"] < count
    offsets = struct.unpack_from(f"<{cols*rows+1}I", data, 32)
    assert offsets[0] == 0 and offsets[-1] == count
    assert all(a <= b for a, b in zip(offsets, offsets[1:]))
    start = 32+4*len(offsets)
    assert len(data) == start + 12*count < 400000
    signals = reversed_share = forward = backward = 0
    for x, y, u, v, angle, flags in struct.iter_unpack("<hhhhHH", data[start:]):
        theta = math.tau*angle/65536
        span = math.hypot(u-x, v-y)
        assert 1.5 < span/4 <= 56.5
        # Paired diagonal walks can run obliquely through a junction. Bars
        # belong only to the more perpendicular crossings on approaches.
        projection = ((u-x)*math.sin(theta)-(v-y)*math.cos(theta))/span
        assert projection > .23
        if flags & 16:
            assert projection > .68
        assert 6 <= flags >> 8 <= 48
        assert (flags & 15 == 0) == bool(flags & 32)
        if flags & 192:
            assert flags & 16
        if flags & 32:
            assert not flags & 128
        forward += bool(flags & 64)
        backward += bool(flags & 128)
        signals += bool(flags & 16)
        reversed_share += (flags & 15) not in (0, 8)
    assert 1000 < signals == stats["signals"] < count
    assert reversed_share > 0
    assert 0 < forward == stats["forward_stops"] <= signals
    assert 0 < backward == stats["backward_stops"] <= signals


def test_two_real_diagonals_at_seoi_school_share_the_same_mapped_centre():
    # OSM ways 1044094467 and 1046181870 meet at node 2280599507.
    grid = cross.Grid(*cross.REGIONS["capital"])
    x, y = grid.frame.local(127.0265779, 37.4919997)
    col, row = math.floor(x/cross.CELL), math.floor(y/cross.CELL)
    index = (row+grid.rows//2)*grid.cols + col+grid.cols//2
    data = (ASSETS / "capital_crossings.bin").read_bytes()
    a, b = struct.unpack_from("<II", data, 32+4*index)
    base = 32 + 4*(grid.cols*grid.rows+1)
    walks = []
    approaches = 0
    for l, d, r, u, angle, flags in struct.iter_unpack("<hhhhHH", data[base+12*a:base+12*b]):
        centre = col*cross.CELL+(r+l)/8, row*cross.CELL+(u+d)/8
        distance = math.dist((x, y), centre)
        if distance < .2:
            assert not flags & (16 | 192)
            size = math.hypot(r-l, u-d)
            assert 15 < size/4 < 16
            walks.append(((r-l)/size, (u-d)/size))
        elif distance < 20:
            # Each of the four legs has a stop only on the lane heading
            # toward the school junction, including the reversed road way.
            theta = math.tau*angle/65536
            along = (x-centre[0])*math.cos(theta)+(y-centre[1])*math.sin(theta)
            assert abs(along) > .95*distance
            assert flags & 192 == (64 if along > 0 else 128)
            approaches += 1
    assert approaches == 4
    assert len(walks) == 2
    assert abs(walks[0][0]*walks[1][0]+walks[0][1]*walks[1][1]) < .1
