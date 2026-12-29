"""The map of the land for the view from high above: where a place lies on it, what is painted, and what is shipped."""
import hashlib
import json
from pathlib import Path
import re
import sys

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_overview_land as land  # noqa: E402

PACKAGE = ROOT / "models/visual_assets/environment/overview_land"
SCRIPT = (ROOT / "visualization/web/overview_land.js").read_text(encoding="utf-8")


def test_a_place_on_the_picture_can_be_read_back():
    metres = np.array([-600000., -45000., -10., 0., 300., 45000., 600000.])
    assert np.allclose(land.warp(metres), [0, 0.23125, .4998806, .5, .5035596, .76875, 1], atol=1e-6)
    assert np.allclose(land.unwarp(land.warp(metres)), metres, atol=1e-6)
    middle = np.diff(land.unwarp(np.arange(land.SIZE + 1) / land.SIZE))
    assert 38 < middle[land.SIZE // 2] < 44, "metres a pixel covers in the middle"
    assert middle[-1] > 100 * middle[land.SIZE // 2] and (np.diff(middle[land.SIZE // 2:]) > 0).all(), "coarser and coarser outwards"


def test_the_plane_can_be_read_back():
    for name in land.REGIONS:
        origin = land.REGIONS[name]["grid"]
        lon, lat = np.array([125.2, 128.4]), np.array([36.4, 38.6])
        assert np.allclose(land.degrees(*land.plane(lon, lat, origin), origin), [lon, lat], atol=1e-7)


def test_the_browser_reads_the_same_picture():
    numbers = re.search(r"LAND_MAP=Object\.freeze\(\{side:(\d+),near:(\d+),reach:(\d+),steepest:([\d.]+)\}\)", SCRIPT)
    assert [float(n) for n in numbers.groups()] == [land.SIZE, land.NEAR, land.REACH, land.STEEPEST]
    for name, region in land.REGIONS.items():
        east, north = land.plane(*region["middle"], region["grid"])
        found = re.search(name + r"',grid:(\d),middle:Object\.freeze\(\[(-?[\d.]+),(-?[\d.]+)\]\)", SCRIPT)
        assert abs(float(found[2]) - east) < 1 and abs(float(found[3]) - north) < 1, name


@pytest.mark.parametrize("tags, kind", [
    ({"landuse": "forest"}, land.WOOD), ({"natural": "wood"}, land.WOOD), ({"landuse": "farmland", "crop": "rice"}, land.PADDY),
    ({"landuse": "farmland"}, land.FIELD), ({"natural": "wetland", "wetland": "tidalflat"}, land.FLAT), ({"natural": "water"}, land.WATER),
    ({"building": "greenhouse"}, land.GLASS), ({"building": "yes", "landuse": "forest"}, land.BUILDING), ({"landuse": "residential"}, land.TOWN),
    ({"natural": "water", "intermittent": "yes"}, None), ({"shop": "bakery"}, None),
])
def test_what_an_outline_is(tags, kind):
    assert land.area_kind(tags) == kind


def test_a_tunnel_is_no_road_seen_from_above():
    assert land.line_kind({"highway": "motorway"}, False) == 101
    assert land.line_kind({"highway": "motorway", "tunnel": "yes"}, False) == 0
    assert land.line_kind({"natural": "coastline"}, True) == land.COAST


def test_a_lake_leaves_its_island_dry():
    pytest.importorskip("PIL")
    lon, lat = land.REGIONS["capital"]["middle"]
    box = lambda half: [(lon - half, lat - half), (lon + half, lat - half), (lon + half, lat + half), (lon - half, lat + half)]
    rings = [box(.05), box(.01)]
    found = {"xy": np.array(sum(rings, [])), "size": np.array([4, 4]), "kind": np.array([land.WATER, land.WATER], np.uint8),
             "inner": np.array([0, 1], np.uint8), "owner": np.array([1, 1], np.int32)}
    canvas = land.Canvas("capital", found)
    wet = np.asarray(canvas.outlines([land.WATER]))
    half = canvas.side // 2
    assert wet[half, half] == 0 and wet[half, half + 120] == 1 and wet[half, half + 1200] == 0


def test_the_pictures_are_the_ones_the_sources_tell_of():
    sources = json.loads((PACKAGE / "sources.json").read_text(encoding="utf-8"))
    told = json.dumps(sources, ensure_ascii=False)
    for name in land.REGIONS:
        for part in ("cover", "lie"):
            file = PACKAGE / f"{name}_{part}.webp"
            data = file.read_bytes()
            assert data[:4] == b"RIFF" and data[8:12] == b"WEBP" and len(data) < 1_400_000
            assert hashlib.sha256(data).hexdigest() in told, file.name
    assert "OpenStreetMap" in told and "FABDEM" in told and "NASA" in told
