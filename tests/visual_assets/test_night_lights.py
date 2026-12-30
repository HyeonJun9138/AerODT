"""Lights beside the streets: which mapped places get lamps, and the delivered files. No map downloads here."""
import hashlib
import json
import struct
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_night_lights as lights  # noqa: E402
from build_street_lights import CELL  # noqa: E402
import jamsil_roads  # noqa: E402

ASSETS = ROOT / "models/visual_assets/environment/night_lights"
SQUARE = [(0, 0), (100, 0), (100, 100), (0, 100), (0, 0)]
WALK = [(0, 0), (200, 0)]


@pytest.mark.parametrize("tags,path", [
    ({"highway": "service", "tunnel": "yes"}, WALK), ({"highway": "service", "layer": "-1"}, WALK),
    ({"highway": "footway", "lit": "no", "park": "yes"}, WALK), ({"highway": "footway"}, WALK),
    ({"amenity": "parking", "parking": "underground"}, SQUARE), ({"landuse": "farmland"}, SQUARE), ({}, SQUARE),
])
def test_tunnels_fields_and_unlit_ways_stay_dark(tags, path):
    assert list(lights.lights_of(tags, path)) == []


def test_courts_park_paths_and_aprons_are_lit():
    drive = list(lights.lights_of({"highway": "service"}, WALK))
    assert 3 <= len(drive) <= 14 and all(code < 128 for *_, code in drive)
    assert list(lights.lights_of({"highway": "footway", "park": "yes"}, WALK))
    apron = list(lights.lights_of({"aeroway": "apron"}, SQUARE))
    assert apron and all(code & 3 == 3 for *_, code in apron)


def test_shops_send_light_into_their_street():
    assert lights.front_of({"shop": "convenience"}) == 0
    assert lights.front_of({"shop": "supermarket"}) == 1
    assert lights.front_of({"shop": "vacant"}) is None and lights.front_of({"amenity": "school"}) is None


def test_jamsil_lights_land_below_the_street_and_plaza_lamps():
    grid = lights.Grid(*lights.REGIONS["capital"])
    pools = list(jamsil_roads.lamp_pools())
    assert sorted(rank for _, rank in pools) == [1]*6 + [2]*36
    for centre, rank in pools:
        x, y = jamsil_roads.local(grid.frame, centre)
        grid.add(round(x), round(y), rank | (4 << 3))
    for centre in jamsil_roads.SERVICE_LAMPS:
        x, y = jamsil_roads.local(grid.frame, centre)
        grid.add(round(x), round(y), 4 << 3)
    assert sum(map(len, grid.cells)) == len(pools) + len(jamsil_roads.SERVICE_LAMPS)
    data = (ASSETS / "capital.bin").read_bytes()
    offsets = struct.unpack_from(f"<{len(grid.cells)+1}I", data, 32)
    base = 32 + 4*len(offsets)
    for index, lamps in enumerate(grid.cells):
        if lamps:
            block = data[base+4*offsets[index]:base+4*offsets[index+1]]
            assert lamps <= {word for word, in struct.iter_unpack("<I", block)}


def test_existing_night_posts_stay_off_the_widened_stadium_drives():
    sp = pytest.importorskip("shapely")
    grid = lights.Grid(*lights.REGIONS["capital"])
    # Include the service lane, turning circle, flares and junction with
    # Olympic-ro. Read both packed files after rounding to the metre.
    pavement = sp.union_all([
        sp.LineString([jamsil_roads.local(grid.frame, p) for p in street.path]).buffer(street.width/2)
        for street in jamsil_roads.STREETS if street not in jamsil_roads.BANK
    ])
    west, south, east, north = pavement.bounds
    for folder in (ASSETS, ASSETS.parent / "street_lights"):
        data = (folder / "capital.bin").read_bytes()
        ends = struct.unpack_from(f"<{len(grid.cells)+1}I", data, 32)
        base = 32 + 4*len(ends)
        for index, (lo, hi) in enumerate(zip(ends, ends[1:])):
            row, col = divmod(index, grid.cols)
            x, y = (col-grid.cols//2)*CELL, (row-grid.rows//2)*CELL
            if x > east or y > north or x+CELL < west or y+CELL < south:
                continue
            for word, in struct.iter_unpack("<I", data[base+4*lo:base+4*hi]):
                code = word >> 24
                if folder == ASSETS and (code & lights.FRONT or code & 3):
                    continue  # light on the ground without an extra fixture
                point = sp.Point(x+(word & 4095), y+((word >> 12) & 4095))
                assert pavement.distance(point) > .45, (folder.name, point)


@pytest.mark.parametrize("name", ["capital", "ulsan"])
def test_delivered_file_matches_its_record_and_the_streets_frame(name):
    data, record = (ASSETS / (name + ".bin")).read_bytes(), json.loads((ASSETS / "sources.json").read_text(encoding="utf8"))["regions"][name]
    assert hashlib.sha256(data).hexdigest() == record["sha256"]
    cols, rows, count = struct.unpack_from("<3I", data, 4)
    assert data[:4] == b"NL01" and count == record["count"] and len(data) == 32 + 4 * (cols * rows + 1 + count)
    streets = (ROOT / "models/visual_assets/environment/street_lights" / (name + ".bin")).read_bytes()
    assert data[4:12] == streets[4:12] and data[16:32] == streets[16:32], "both are painted into one picture"
