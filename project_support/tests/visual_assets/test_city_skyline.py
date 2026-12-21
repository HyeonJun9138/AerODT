"""OSM data stay outside runtime flight state. Only a bounded display catalogue is shipped."""
import hashlib
import json
import math
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
import build_city_skyline as skyline  # noqa: E402


@pytest.mark.parametrize("tags", [
    {"height": "250"}, {"building:part": "yes", "height": "333"},
    {"building": "construction", "height": "333"}, {"building": "no", "height": "350"},
    {"building": "yes", "building:levels": "12"}, {"building": "office", "height": "82m"},
    {"building": "industrial", "height": "258 ft"}, {"building": "office", "height": "NaN"},
    {"building": "yes", "height": "-186"}, {"building": "office", "levels": "75"},
    {"building": "roof", "height": "210"}, {"building": "yes", "height": "99;238"},
])
def test_only_single_completed_tall_buildings(tags):
    assert skyline.tower_height(tags) is None


def test_metres_win_over_estimated_storeys():
    assert skyline.tower_height({"building": "office", "height": "204.3 m", "building:levels": "55"}) == (204.3, 0)
    assert skyline.tower_height({"building": "apartments", "building:levels": "42"}) == (126.0, 1)
    assert skyline.tower_height({"building": "office", "building:height": "141.0"}) == (141, 0)


def test_rotated_office_does_not_become_a_square():
    cs, sn = math.cos(.56), math.sin(.56)
    def corner(x, y):
        return 127 + (x * cs - y * sn) / 88390, 37.5 + (y * cs + x * sn) / 111000
    a = [corner(x, y) for x, y in [(-34, -12), (34, -12), (34, 12), (-34, 12), (-34, -12)]]
    assert skyline.outline(a) == pytest.approx((127, 37.5, 68, 24, math.degrees(.56)), abs=.1)
    assert skyline.outline(list(reversed(a))) == pytest.approx(skyline.outline(a), abs=.01)
    assert skyline.outline([corner(x, 0) for x in range(6)]) is None


def test_one_cluster_cannot_become_a_giant_wall():
    assert skyline.outline([(127, 37.5), (127.005, 37.5), (127, 37.502), (127, 37.5)]) is None


def test_runtime_catalogues_have_one_footprint_per_site_and_auditable_sources():
    folder = ROOT / "digital_twin/model_library/visual_assets/environment/street_lights"
    info = json.loads((folder / "skyline_sources.json").read_text("utf-8"))
    assert "opendatacommons.org/licenses/odbl/" in info["license"]
    assert info["input_sha256"] == json.loads((folder / "sources.json").read_text("utf-8"))["input_sha256"]
    for region in ("capital", "ulsan"):
        blob = (folder / f"{region}_skyline.json").read_bytes()
        data = json.loads(blob)
        assert data["region"] == region and data["schema"] == 1
        rows = data["sites"]
        assert len(blob) < 125000 and 1 <= len(rows) <= 1800
        assert info["regions"][region]["count"] == len(rows) == len({r[0] for r in rows})
        assert hashlib.sha256(blob).hexdigest() == info["regions"][region]["sha256"]
        assert all(len(r) == 9 and 96 <= r[3] <= 600 and 4 <= min(r[4:6]) <= max(r[4:6]) <= 135
                   and -90 <= r[6] <= 90 and r[8] in (0, 1) for r in rows)
        if region == "capital":
            assert len(rows) > 500
            by_type = {r[7]: r for r in rows}
            assert by_type["namsan"][1:4] == pytest.approx([126.988222, 37.551198, 236.7], abs=.00002)
            assert by_type["lotte"][1:4] == pytest.approx([127.102679, 37.512554, 555], abs=.00002)
            assert by_type["ifc"][3] == 284
            for name in ("parc1", "parc2", "gold", "trade", "palace", "namsan", "lotte"):
                assert sum(r[7] == name for r in rows) == 1
            for key in ("namsan", "lotte"):
                x, y = by_type[key][1:3]
                assert sum(math.hypot((r[1] - x)*88400, (r[2] - y)*111000) < 50 for r in rows) == 1


def test_district_catalogues_are_bounded_and_separate_from_tall_landmarks():
    import struct
    assert skyline.tower_height({"building": "apartments", "building:levels": "10"}, minimum=18) == (30, 1)
    for name in ("capital", "ulsan"):
        raw = (skyline.DEST / f"{name}_blocks.bin").read_bytes()
        meta = json.loads((skyline.DEST / "skyline_sources.json").read_text(encoding="utf8"))["districts"][name]
        key, count = struct.unpack_from("<4sI", raw)
        assert key == b"DC01" and count == meta["count"] and 1000 < count <= 32000
        assert len(raw) == 8 + 8 * count and hashlib.sha256(raw).hexdigest() == meta["sha256"]
        for _, _, h, w, d, yaw in struct.iter_unpack("<HHBBBB", raw[8:]):
            assert 18 <= (h & 127) < 96 and 6 <= d <= w <= 135 and yaw <= 180
