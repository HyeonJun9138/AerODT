"""Ground lights use real road alignments and simulated photometry. No map downloads here."""
import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_street_lights as lamps  # noqa: E402
import build_road_pavement as roads  # noqa: E402

ASSETS = ROOT / "models/visual_assets/environment/street_lights"


@pytest.mark.parametrize("tags", [
    {"highway": "primary", "lit": "no"}, {"highway": "primary", "tunnel": "yes"},
    {"highway": "trunk", "covered": "yes"}, {"highway": "primary", "location": "underground"},
    {"highway": "residential", "area": "yes"}, {"highway": "construction"},
    {"highway": "trunk", "access": "private"}, {"highway": "track"}, {},
])
def test_dark_tunnels_building_passages_and_non_roads_are_out(tags):
    assert lamps.road_type(tags) is None


def test_ground_pavement_includes_unlit_links_and_excludes_buried_or_unpaved_ways():
    assert roads.pavement({"highway": "construction", "construction": "secondary"}) is None
    street = {"highway": "residential", "lit": "no"}
    assert roads.pavement(street)[1] == 21
    assert roads.pavement({**street, "width": "6.5 m"})[1] == 26
    assert roads.pavement({**street, "width": "NaN"}) == roads.pavement(street)
    for attr in ({"surface": "dirt"}, {"tunnel": "yes"}, {"covered": "yes"}, {"layer": "-1"},
                 {"location": "underground"}, {"access": "private"}, {"indoor": "yes"}):
        assert roads.pavement({**street, **attr}) is None
    road, width = roads.pavement({"highway": "tertiary_link", "lanes": "2", "bridge": "yes"})
    assert road.bridge and 22 <= width <= 28


def test_ground_pavement_maps_access_roads_and_busways_and_skips_restricted_surfaces():
    access = {"highway": "service", "service": "alley"}
    assert roads.pavement(access)[1] == 12
    assert roads.pavement({**access, "width": "3", "width:carriageway": "2.5 m"})[1] == 10
    for attr in ({"surface": "gravel"}, {"parking": "multi-storey"}, {"motor_vehicle": "no"},
                 {"access": "permit"}, {"service": "building_passage"}, {"vehicle": "private"}):
        assert roads.pavement({**access, **attr}) is None
    road, width = roads.pavement({"highway": "busway", "oneway": "yes"})
    assert (road.lanes, width) == (1, 16)


def test_mainline_widths_respect_lanes_ramps_and_elevated_approaches():
    way = {"highway": "primary", "oneway": "yes"}
    road, width = roads.pavement(way)
    assert (road.lanes, width) == (3, 42)
    assert roads.pavement({"highway": "trunk_link"})[1] == 16
    assert roads.pavement({"highway": "primary", "lanes:forward": "2", "lanes:backward": "3"})[0].lanes == 5
    assert roads.pavement({**way, "layer": "1"})[0].bridge
    assert not roads.pavement({**way, "layer": "1", "embankment": "yes"})[0].bridge


def test_capital_pavement_asset_covers_local_streets_and_preserves_bridge_flags():
    meta = json.loads((ASSETS / "pavement_sources.json").read_bytes())
    lamps_meta = json.loads((ASSETS / "sources.json").read_bytes())
    for key in ("license", "input_sha256", "attribution"):
        assert meta[key] == lamps_meta[key]
    data = (ASSETS / "capital_pavement.bin").read_bytes()
    magic, cols, rows, size, lon, lat = struct.unpack_from("<4sIIIdd", data)
    assert (magic, cols, rows, lon, lat) == (b"RL01", 20, 10, 126.85, 37.55)
    assert hashlib.sha256(data).hexdigest() == meta["capital"]["sha256"]
    assert size == meta["capital"]["count"]
    # Full access network as well as the main carriageways, loaded only by the worker.
    assert len(data) == 32 + 4 * (cols * rows + 1) + 12 * size < 9 * 1024 * 1024
    local = bridges = 0
    for _, _, _, _, _, flags in struct.iter_unpack("<hhhhHH", data[32 + 4 * (cols * rows + 1):]):
        assert 8 <= flags >> 8 <= 168
        local += (flags & 192) == 0
        bridges += bool(flags & 16)
    assert local > 400000 and bridges > 1000
    stone = (ASSETS / "road_stone.bin").read_bytes()
    assert len(stone) == 256 * 256 and meta["stone"]["license"] == "CC0"
    assert hashlib.sha256(stone).hexdigest() == meta["stone"]["sha256"]


def test_enu_matches_east_and_north_on_wgs84():
    frame = lamps.Frame(127, 37.5)
    assert frame.local(127, 37.5) == pytest.approx((0, 0), abs=1e-7)
    assert frame.local(127.001, 37.5) == pytest.approx((88.425, 0), abs=.01)
    assert frame.local(127, 37.501) == pytest.approx((0, 110.987), abs=.01)


def test_spacing_does_not_restart_at_each_node_or_put_lights_beyond_the_end():
    tags = {"highway": "secondary", "lanes": "4", "bridge": "yes"}
    road = lamps.road_type(tags)
    single = list(lamps.sample_lamps([(0, 0), (260, 0)], road))
    split = list(lamps.sample_lamps([(0, 0), (11, 0), (11, 0), (226, 0), (260, 0)], road))
    assert single == split
    assert 12 <= len(single) <= 30
    assert all(0 <= x <= 260 and 4 < abs(y) < 11 and code & lamps.BRIDGE for x, y, code in single)
    assert any(y < 0 for _, y, _ in single) and any(y > 0 for _, y, _ in single)
    assert not list(lamps.sample_lamps([(1, 1), (1, 1)], road))
    local = lamps.road_type({"highway": "residential", "lanes": "2;3"})
    assert len(list(lamps.sample_lamps([(0, 0), (260, 0)], local))) < len(single)


def test_edges_dedup_and_index_ranges(tmp_path):
    grid = lamps.Grid(127, 37, 2, 2)
    for x, y in [(-4096, -4096), (4095, 4095), (4096, 200), (0, 0), (0, 0)]:
        grid.add(x, y, 51)
    file = tmp_path / "patch.bin"
    grid.write(file)
    data = file.read_bytes()
    assert struct.unpack_from("<4sIIIdd", data) == (b"NL01", 2, 2, 3, 127, 37)
    assert struct.unpack_from("<5I", data, 32) == (0, 1, 1, 1, 3)
    assert set(struct.unpack_from("<3I", data, 52)) == {(51 << 24), (51 << 24) | 0xffffff}
    assert len(data) == 64


def test_packed_regions_match_manifest_and_are_small_enough_for_lazy_loading():
    meta = json.loads((ASSETS / "sources.json").read_bytes())
    assert "OpenStreetMap" in meta["attribution"] and meta["license"] == "https://opendatacommons.org/licenses/odbl/1-0/"
    assert set(meta["regions"]) == {"capital", "ulsan"}
    for region, info in meta["regions"].items():
        data = (ASSETS / f"{region}.bin").read_bytes()
        magic, cols, rows, size, lng, lat = struct.unpack_from("<4sIIIdd", data)
        assert (magic, cols, rows, lng, lat) == (b"NL01", *lamps.REGIONS[region][2:], *lamps.REGIONS[region][:2])
        offsets = struct.unpack_from(f"<{cols * rows + 1}I", data, 32)
        assert offsets[0] == 0 and offsets[-1] == size == info["count"]
        assert all(b >= a for a, b in zip(offsets, offsets[1:]))
        assert len(data) == 32 + 4 * (len(offsets) + size)
        assert 20000 < size and len(data) < 8 * 1024 * 1024
        assert hashlib.sha256(data).hexdigest() == info["sha256"]


def test_road_glow_uses_travel_order_across_a_bend_and_respects_oneway_minus_one():
    path = [(0, 0), (100, 0), (100, 590), (100, 590), (94, 632)]
    tags = {"highway": "trunk", "oneway": "-1", "lanes": "3", "bridge": "yes"}
    lines = list(lamps.light_paths(path, lamps.road_type(tags)))
    assert lines[0][:2] == path[-1] and lines[-1][2:4] == path[0]
    assert all(math.dist(a[:2], a[2:4]) <= 256 for a in lines)
    for a, b in zip(lines, lines[1:]):
        assert a[2:4] == pytest.approx(b[:2])
        assert b[4] == pytest.approx(a[4] + math.dist(a[:2], a[2:4]))
    assert all(a[5] & 16 and a[5] & 32 and (a[5]&15) == 3 for a in lines)
    for road in ({"highway": "residential"}, {"highway": "primary", "lanes": "2"}):
        assert not list(lamps.light_paths(path, lamps.road_type(road)))


def test_line_packing_retains_negative_offsets_over_grid_edges(tmp_path):
    g = lamps.Grid(127, 37, 2, 2)
    g.add_line(-75.25, 0, 80, 0, 176.5, 145)
    g.add_line(-75.25, 0, 80, 0, 176.5, 145)
    g.add_line(32500, 0, 32600, 0, 0, 162)
    file = tmp_path / "lines.bin"
    g.write_lines(file)
    data = file.read_bytes()
    assert struct.unpack_from("<4sIIIdd", data) == (b"RL01", 2, 2, 1, 127, 37)
    assert struct.unpack_from("<5I", data, 32) == (0, 0, 0, 0, 1)
    assert struct.unpack_from("<hhhhHH", data, 52) == (-301, 0, 320, 0, 176*256+128, 145)
    assert len(data) == 64


def test_both_road_fields_are_independent_metre_aligned_and_bounded():
    meta = json.loads((ASSETS / "sources.json").read_bytes())
    assert set(meta["roads"]) == set(lamps.REGIONS)
    for region, info in meta["roads"].items():
        data = (ASSETS / f"{region}_roads.bin").read_bytes()
        magic, cols, rows, size, lon, lat = struct.unpack_from("<4sIIIdd", data)
        assert (magic, cols, rows, lon, lat) == (b"RL01", *lamps.REGIONS[region][2:], *lamps.REGIONS[region][:2])
        offsets = struct.unpack_from(f"<{cols * rows + 1}I", data, 32)
        assert offsets[0] == 0 and offsets[-1] == size == info["count"]
        assert all(b >= a for a, b in zip(offsets, offsets[1:]))
        start = 32 + 4 * len(offsets)
        assert start + size * 12 == len(data) < 1_500_000
        assert hashlib.sha256(data).hexdigest() == info["sha256"]
        for x, y, ex, ey, _, flags in struct.iter_unpack("<hhhhHH", data[start:]):
            assert 0 < math.hypot(ex-x, ey-y) <= 4*256 + 2
            assert 0 < flags & 15 <= 10 and 2 <= flags >> 6 <= 3
