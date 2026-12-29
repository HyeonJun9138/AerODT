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


@pytest.mark.parametrize("name", ["capital", "ulsan"])
def test_delivered_file_matches_its_record_and_the_streets_frame(name):
    data, record = (ASSETS / (name + ".bin")).read_bytes(), json.loads((ASSETS / "sources.json").read_text(encoding="utf8"))["regions"][name]
    assert hashlib.sha256(data).hexdigest() == record["sha256"]
    cols, rows, count = struct.unpack_from("<3I", data, 4)
    assert data[:4] == b"NL01" and count == record["count"] and len(data) == 32 + 4 * (cols * rows + 1 + count)
    streets = (ROOT / "models/visual_assets/environment/street_lights" / (name + ".bin")).read_bytes()
    assert data[4:12] == streets[4:12] and data[16:32] == streets[16:32], "both are painted into one picture"
