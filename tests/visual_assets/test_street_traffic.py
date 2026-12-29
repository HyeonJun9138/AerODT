"""Check the offline street graph without requiring the OSM extract."""
import hashlib
import json
import math
from pathlib import Path
import struct
import sys

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_street_traffic as streets  # noqa: E402


@pytest.mark.parametrize("extra", [
    {"bridge": "yes"}, {"layer": "1"}, {"access": "private"}, {"motor_vehicle": "no"},
    {"tunnel": "yes"}, {"surface": "sand"}, {"highway": "service"}, {"highway": "footway"},
    {"highway": "residential"}, {"access": "customers"}, {"access": "no"},
])
def test_no_driving_through_private_unsupported_or_unmodelled_roads(extra):
    assert streets.driving({"highway": "primary", **extra}) is None


def test_real_ramp_speeds_bus_and_road_profile():
    tags = {"highway": "trunk", "oneway": "yes", "lanes": "4",
            "bus:lanes:conditional": "designated|yes|yes|yes @ (Mo-Fr 06:00-21:00)",
            "maxspeed": "60 km/h", "bridge": "yes"}
    assert streets.driving(tags) is None
    road, lanes, speed = streets.driving(tags, 59054156)
    assert (road.one_way, lanes.lanes, lanes.backward, lanes.bus, speed) == (True, 4, 0, 2, 60)
    road, lanes, speed = streets.driving({"highway": "tertiary_link", "oneway": "-1"})
    assert road.reverse and lanes.backward == 0 and speed <= 40


def test_simplifier_retains_controls_and_does_not_join_crossing_coordinates():
    road, lanes, speed = streets.driving({"highway": "primary"})
    xy = {1: (-120, 0), 2: (0, 0), 3: (100, 0), 4: (0, 0), 5: (0, 100), 6: (.3, 0)}
    main = streets.Way(1, [1, 2, 6, 3], road, lanes, speed, ((), ()))
    separate = streets.Way(2, [4, 5], road, lanes, speed, ((), ()))
    flags = {2: streets.SIGNAL, 6: streets.CROSSING}
    streets.merge_controls([main, separate], xy, flags)
    assert main.nodes == [1, 2, 3] and separate.nodes == [4, 5]
    assert flags[2] == streets.SIGNAL | streets.CROSSING
    assert [ref for ref, point in streets.path(main, xy, flags)] == [1, 2, 3]
    cells, _, _ = streets.make_grid([main, separate], xy, flags)
    rows = [streets.RECORD.unpack(row) for cell in cells for row in cell]
    assert rows[0][5] == rows[1][4] != rows[2][4]


def test_packed_map_and_sources_match():
    root = streets.DEST
    data = (root / "capital_traffic.bin").read_bytes()
    meta = json.loads((root / "traffic_sources.json").read_bytes())
    pavement = json.loads((root / "pavement_sources.json").read_bytes())
    for name in ("input_sha256", "attribution", "license"):
        assert meta[name] == pavement[name]
    assert meta["pavement_sha256"] == pavement["capital"]["sha256"]
    assert meta["crossings_sha256"] == hashlib.sha256((root / "capital_crossings.bin").read_bytes()).hexdigest()
    stats = meta["capital"]
    assert hashlib.sha256(data).hexdigest() == stats["sha256"]
    assert struct.unpack_from("<4sIIIdd", data) == (b"ST01", 20, 10, stats["segments"], 126.85, 37.55)
    assert len(data) == 2156 + 24 * stats["segments"] < 5 * 1024 * 1024
    offsets = struct.unpack_from("<201I", data, 32)
    assert offsets[0] == 0 and offsets[-1] == stats["segments"]
    ids = {}
    directed = bridges = turns = 0
    for i, (lo, hi) in enumerate(zip(offsets, offsets[1:])):
        assert hi >= lo
        records = streets.RECORD.iter_unpack(data[2156+lo*24:2156+hi*24])
        for x, y, ex, ey, src, dst, word, code, speed, a, b, forward, backward in records:
            assert src != dst and 1 <= math.hypot(ex-x, ey-y)/4 < 257
            assert 0 <= (word >> 4) & 15 < (word & 15) <= 10
            assert 10 <= speed <= 120 and code < 64 and a >> 4 <= 6
            directed += 1 + bool(word & 240)
            turns += bool(forward) + bool(backward)
            bridges += (a >> 4) in (1, 2)
            for node, u, v, flag in ((src, x, y, a & 15), (dst, ex, ey, b)):
                loc = (u/4 + (i%20-10)*4096, v/4 + (i//20-5)*4096, flag)
                assert ids.setdefault(node, loc) == loc
    assert bridges == 2
    assert directed == stats["directions"] > 200000
    assert turns == stats["turn_profiles"] > 400
    assert len(ids) == stats["nodes"]
    assert sum(bool(f & streets.SIGNAL) for _, _, f in ids.values()) == stats["signals"] > 5000
    assert sum(bool(f & streets.CROSSING) for _, _, f in ids.values()) == stats["crossings"] > 8000
