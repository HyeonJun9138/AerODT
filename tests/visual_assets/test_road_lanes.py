"""Ground marking geometry and its RL01 layout. No map reader needed."""
import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_road_lanes as lanes  # noqa: E402
import jamsil_roads  # noqa: E402
from build_street_lights import Frame  # noqa: E402

ASSETS = ROOT / "models/visual_assets/environment/street_lights"


@pytest.mark.parametrize("tags", [
    {"lane_markings": "no"}, {"bridge": "yes"}, {"layer": "2"}, {"tunnel": "yes"},
    {"lanes": "2;3"}, {"lanes": "4", "width": "3"}, {"lanes": "1"},
    {"lanes": "4", "lanes:forward": "3", "lanes:backward": "2"},
    {"highway": "service"}, {"highway": "residential"}, {"highway": "living_street"},
    {"highway": "service", "lanes": "2", "service": "parking_aisle"},
])
def test_no_paint_on_unsupported_roads(tags):
    assert lanes.profile({"highway": "primary", **tags}) is None


def test_mapped_counts_lane_split_and_one_way_ramp_edges():
    tags = {"highway": "primary", "lanes:forward": "3", "lanes:backward": "2"}
    assert lanes.mapped(tags)
    profile = lanes.profile(tags)
    assert (profile.lanes, profile.backward, profile.rank) == (5, 2, 2)
    assert lanes.profile({"highway": "residential", "lanes": "2"}).backward == 1
    assert lanes.profile({"highway": "primary"}).lanes == 4
    assert lanes.profile({"highway": "motorway_link"}) == lanes.Profile(1, 0, 18, 2, 0)
    assert lanes.profile({"highway": "trunk", "oneway": "-1"}).backward == 0


def test_conditional_bus_designation_priority_and_words():
    tags = {"highway": "trunk", "lanes": "5", "oneway": "yes", "width": "16.5"}
    tags["bus:lanes:conditional"] = "designated|yes|yes|yes|yes @ (Mo-Fr 07:00-21:00)"
    road = lanes.profile({**tags, "lanes:bus": "1"})
    assert road.words(42.125) == (68 | (3 << 10) | (2 << 12), 5 | (66 << 8))
    assert lanes.profile({**tags, "bus:lanes:conditional": "yes|yes|yes|yes|yes"}).bus == 0
    assert lanes.profile({"highway": "busway", "oneway": "yes"}).bus == 1
    split = lanes.profile({"highway": "secondary", "lanes": "4", "bus:lanes:forward": "yes|designated",
                           "bus:lanes:backward": "designated|yes"})
    assert split.bus == 9 and split.flipped().bus == 6
    assert split.words(-.5) == (240 | (2 << 10) | (9 << 12), 4 | (2 << 4) | (54 << 8))


def test_travel_order_and_station_survive_reversed_way_and_bend():
    profile = lanes.Profile(3, 1, 40, 2, 2)
    xy = {1: (0, 0), 2: (3, 4), 3: (13, 4)}
    sections = [
        lanes.Section([1, 2], [xy[1], xy[2]], profile, True),
        lanes.Section([3, 2], [xy[3], xy[2]], profile.flipped(), False),
    ]
    neighbours = {1: {2: 40}, 2: {1: 40, 3: 40}, 3: {2: 40}}
    chain, = lanes.assemble(sections, neighbours)
    assert list(lanes.pieces(chain, neighbours, xy)) == [
        (0, 0, 3, 4, 0, True), (3, 4, 13, 4, 5, False),
    ]


def test_at_grade_gap_removes_full_cross_street_even_across_short_segments():
    profile = lanes.Profile(2, 1, 24, 2, 0)
    xy = {1: (-10, 0), 2: (8, 0), 3: (10, 0), 4: (13, 0), 5: (40, 0), 6: (10, 30)}
    neighbours = {1: {2: 24}, 2: {1: 24, 3: 24}, 3: {2: 24, 4: 24, 6: 48},
                  4: {3: 24, 5: 24}, 5: {4: 24}}
    # A twelve metre wide T intersection. The junction node itself
    # disappeared from the simplified pavement line.
    chain = [lanes.Section([1, 2, 3, 4, 5], [xy[1], xy[2], xy[4], xy[5]], profile, True)]
    assert list(lanes.pieces(chain, neighbours, xy)) == [
        (-10, 0, 3.25, 0, 0, True), (16.75, 0, 40, 0, 26.75, True),
    ]
    bands = {(0, 0): [(25, -4, 0, 8, 10)]}
    assert list(lanes.pieces(chain, neighbours, xy, bands)) == [
        (-10, 0, 3.25, 0, 0, True), (27.5, 0, 40, 0, 37.5, True),
    ]
    # A band on the next street and a mid-block crossing are both unrelated.
    far = {(0, 0): [(25, 8, 0, 8, 10), (36, -4, 0, 8, 10)]}
    assert lanes.crossing_gaps((10, 0), (1, 0), 6.75, far) == (6.75, 6.75)
    # The last 2.5 m between two cuts must not produce isolated paint.
    chain[0].points[-1] = (30, 0)
    assert len(list(lanes.pieces(chain, neighbours, xy, bands))) == 1
    xy[6] = (25, 15)
    assert lanes.junction(3, (1, 0), neighbours, xy, 24) > 9


def records(data):
    offsets = struct.unpack_from("<201I", data, 32)
    assert offsets[0] == 0 and offsets[-1] == (len(data) - 836) // 12
    for cell, (first, last) in enumerate(zip(offsets, offsets[1:])):
        assert first <= last
        east = (cell % 20 - 10) * 4096
        north = (cell // 20 - 5) * 4096
        for x, y, ex, ey, at, flags in struct.iter_unpack("<hhhhHH", data[836 + first*12:836 + last*12]):
            yield (east + x/4, north + y/4), (east + ex/4, north + ey/4), at, flags


def test_jamsil_stadium_and_bank_have_continuous_pavement_and_set_back_paint():
    frame = Frame(126.85, 37.55)
    origin = jamsil_roads.local(frame, (0., 0.))

    def nearby(name):
        for a, b, _, flags in records((ASSETS / f"capital_{name}.bin").read_bytes()):
            if math.dist(a, origin) < 500:
                yield a, b, flags

    pavement = list(nearby("pavement"))
    paint = list(nearby("lanes"))
    stripes = list(nearby("crossings"))

    def at(segments, point):
        x, y = jamsil_roads.local(frame, point)
        for (u, v), (r, s), flags in segments:
            dx, dy = r-u, s-v
            t = max(0., min(1., ((x-u)*dx + (y-v)*dy) / (dx*dx + dy*dy)))
            if math.hypot(u+t*dx-x, v+t*dy-y) < .5:
                yield flags

    # Quarter-metre road widths, total lanes and lanes in the opposite direction.
    for point, width, count, back in (
            ((-118., -35.), 54, 4, 2), ((-45., 146.25), 27, 2, 1),
            ((119., 97.), 32, 2, 1), ((127., 57.), 54, 4, 2), ((140.79, -13.78), 75, 6, 3)):
        assert width in [f >> 8 for f in at(pavement, point)]
        assert width << 8 | back << 4 | count in at(paint, point)
    # Keep the roundabout's central island and the two driveways free of lane paint.
    assert not list(at(pavement, (111.5, 147.7)))
    for point in ((111.5, 130.15), (90., -91.5), (97., 22.)):
        assert list(at(pavement, point))
        assert not list(at(paint, point))
    for point, _, span, width, one_way in jamsil_roads.CROSSINGS:
        assert not list(at(paint, point))
        flag, = at(stripes, point)
        assert flag >> 8 == round(width*4)
        assert flag & 255 == (32 if one_way else 8)
        assert round(span*4) in [f >> 8 for f in at(pavement, point)]
    # The newer bank road shares a crossing with the mapped slip.
    # On the encoded grid both halves meet at one and the same point.
    joint = jamsil_roads.local(frame, (-102.76, -153.92))
    ends = [(a, b) for a, b, _ in stripes if min(math.dist(a, joint), math.dist(b, joint)) < 1.5]
    assert len(ends) == 2
    assert set(ends[0]).intersection(ends[1])


def test_capital_marks_are_compact_and_keep_correct_bus_direction_and_dash_phase():
    meta = json.loads((ASSETS / "lane_sources.json").read_bytes())
    paved = json.loads((ASSETS / "pavement_sources.json").read_bytes())
    for key in ("attribution", "license", "input_sha256"):
        assert meta[key] == paved[key]
    assert meta["pavement_sha256"] == paved["capital"]["sha256"]
    data = (ASSETS / "capital_lanes.bin").read_bytes()
    capital = meta["capital"]
    assert hashlib.sha256(data).hexdigest() == capital["sha256"]
    assert struct.unpack_from("<4sIIIdd", data) == (b"RL01", 20, 10, capital["count"], 126.85, 37.55)
    assert len(data) == 836 + capital["count"] * 12 < 2 * 1024 * 1024
    assert sum(capital["lane_counts"].values()) == capital["count"]
    assert min(capital["lane_counts"].values()) > 20000
    bus = 0
    before = {}
    for start, end, at, flags in records(data):
        n, back = flags & 15, (flags >> 4) & 15
        assert 0 <= back < n <= 10 and 2.2 <= (flags >> 8) / (4*n) <= 5.5
        assert not (at >> 14) or back
        bus += bool(at >> 12)
        period = 20 if (at >> 10) & 3 == 3 else 8
        assert (at & 1023) < period * 32
        length = math.dist(start, end)
        assert .1 < length < 257
        before[end, flags, at >> 10] = ((at & 1023) / 32 + length) % period
    assert bus == capital["bus_segments"] and bus > 1000
    joined = jumps = 0
    for start, end, at, flags in records(data):
        key = start, flags, at >> 10
        if key not in before:
            continue
        joined += 1
        period = 20 if (at >> 10) & 3 == 3 else 8
        jumps += abs(math.remainder(before[key] - (at & 1023)/32, period)) > 1/32
    # Closed loops can have one seam if their length is not a multiple of the period.
    assert joined > 70000 and jumps / joined < .001


def test_gyeongbu_lanes_stop_at_abutments_and_keep_the_deck_phase():
    frame = Frame(126.85, 37.55)
    target = [
        (127.0233536, 37.4908274, False, 10.), (127.0232123, 37.4911789, True, 10.96428),
        (127.0230516, 37.4911379, False, 10.), (127.0231896, 37.4907863, True, 10.8868),
    ]
    lines = [(a, b, at, f) for a, b, at, f in records((ASSETS / "capital_lanes.bin").read_bytes())
             if 15000 < a[0] < 16000 and -7000 < a[1] < -6100 and (at >> 10) & 3 == 3]
    for lon, lat, outgoing, phase in target:
        p = frame.local(lon, lat)
        a, b, at, flags = min(lines, key=lambda r: math.dist(p, r[0 if outgoing else 1]))
        assert math.dist(p, a if outgoing else b) < .2
        assert (flags & 255, at >> 12) == (4, 2)
        actual = (at & 1023)/32 + (0 if outgoing else math.dist(a, b))
        assert actual % 20 == pytest.approx(phase, abs=.02)


def test_turn_lists_follow_travel_order_and_move_back_from_crossing():
    tags = {"highway": "primary", "lanes": "4", "width": "12",
            "turn:lanes:forward": "reverse;left|through;right", "turn:lanes:backward": "through|right"}
    profile = lanes.profile(tags)
    turns = lanes.turn_lanes(tags, profile, False)
    assert turns == ((9, 6), (2, 4))
    assert lanes.turn_lanes({"turn:lanes": "left|right"}, profile, False) == ((), ())
    assert lanes.turn_lanes({"turn:lanes:forward": "left"}, profile, False) == ((), ())
    xy = {1: (0, 0), 2: (60, 0)}
    section = lanes.Section([1, 2], list(xy.values()), profile, True, turns)
    neighbours = {1: {2: 48}, 2: {1: 48}}
    bands = {(0, -1): [(50, -6, 0, 12, 8)]}
    forward, outer, back, other = list(lanes.arrows(section, neighbours, xy, bands))
    assert forward[:4] == (36, -1.5, 41, -1.5)
    assert outer[:4] == (36, -4.5, 41, -4.5)
    assert back[:4] == (12, 1.5, 7, 1.5)
    assert other[:4] == (12, 4.5, 7, 4.5)


def test_turn_arrows_are_small_and_clear_of_marked_crossings():
    meta = json.loads((ASSETS / "lane_sources.json").read_bytes())["arrows"]
    crossings = (ASSETS / "capital_crossings.bin").read_bytes()
    assert hashlib.sha256(crossings).hexdigest() == meta["crossings_sha256"]
    bands = lanes.crossing_bands(crossings)
    data = (ASSETS / "capital_arrows.bin").read_bytes()
    assert hashlib.sha256(data).hexdigest() == meta["sha256"]
    assert len(data) == 836 + 12 * meta["count"] < 32000
    assert meta["count"] > 250
    masks = set()
    for a, b, phase, flags in records(data):
        assert 4.65 < math.dist(a, b) < 6.35
        assert flags >> 8 == 6 and phase == 0 and 1 <= flags & 255 <= 15
        masks.add(flags & 15)
        assert not lanes.near_crossing((a[0]+b[0])/2, (a[1]+b[1])/2, bands)
    assert {1, 2, 4, 6, 9} <= masks
