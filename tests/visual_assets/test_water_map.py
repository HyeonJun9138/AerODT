"""The map of open water: which side of a coast is sea, which way a river is made to run, and how it is packed."""
import hashlib
import json
from pathlib import Path
import struct
import sys
import zlib

import numpy as np
import pytest

shapely = pytest.importorskip("shapely")
pytest.importorskip("shapely.affinity")
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_water_map as water  # noqa: E402


def test_the_plane_is_the_browsers_and_can_be_read_back():
    origin = water.REGIONS["capital"][1]
    assert np.allclose(water.plane(*origin, origin), 0, atol=1e-6)
    lon, lat = np.array([126.4, 127.3]), np.array([37.35, 37.75])
    back = water.degrees(*water.plane(lon, lat, origin), origin)
    assert np.allclose(back, [lon, lat], atol=1e-7)
    assert 85 < water.plane(origin[0] + .001, origin[1], origin)[0] < 91


def test_even_and_odd_crossings_leave_an_island_dry():
    lake = shapely.Polygon([(0, 0), (100, 0), (100, 100), (0, 100)], [[(40, 40), (60, 40), (60, 60), (40, 60)]])
    wet = water.rasterise([lake], -10, -10, 12, 12, 10)
    assert wet.sum() == 100 - 4
    assert not wet[5, 5] and wet[1, 1] and not wet[0, 0]


def test_the_sea_lies_on_the_right_of_its_coast():
    # A coast drawn from north to south has the land on its left, which is east.
    coast = [shapely.LineString([(0, 200), (10, 20), (0, -200)])]
    sea = water.sea_of(coast, (-100, -100, 100, 100))
    assert len(sea) == 1
    assert sea[0].contains(shapely.Point(-50, 0)) and not sea[0].contains(shapely.Point(50, 0))
    assert water.sea_of([], (-1, -1, 1, 1)) == []


def test_a_river_keeps_to_its_banks_and_parts_round_an_island():
    pytest.importorskip("scipy.sparse")       # the build needs it, the program's own environment does not have it
    wet = np.zeros((26, 60), bool)
    wet[5:21, :] = True
    wet[11:15, 25:35] = False
    line = shapely.LineString([(0, 250), (500, 240), (850, 440), (1200, 260), (1500, 250)])     # past the island on its north side
    flow, fed = water.currents(wet, [({"waterway": "river"}, line)], 0, 0, 25)
    assert (fed == wet).all()
    east, north = flow
    speed = np.hypot(east, north)
    assert (east[wet] > 0).mean() > .98, "nothing runs back"
    assert .6 < np.median(speed[wet]) < 1.4
    assert abs(north[6, 10:50]).max() < .35 * speed[6, 10:50].max(), "the water runs along its bank"
    assert east[8, 30] > .3 and east[17, 30] > .3, "both arms run the same way"
    assert (flow[:, ~wet] == 0).all()


def test_only_a_bridge_the_city_model_lacks_is_left_out_of_the_water():
    assert water.deck_half({"highway": "primary", "lanes": "4", "bridge": "yes"}) == pytest.approx(9.3)
    assert water.deck_half({"railway": "rail", "bridge": "viaduct"}) == 3.5
    for tags in ({"highway": "primary"}, {"highway": "footway", "bridge": "yes"}, {"highway": "primary", "bridge": "no"}):
        assert water.deck_half(tags) == 0
    origin = water.REGIONS["capital"][1]
    river = shapely.Polygon([(0, 0), (200, 0), (200, 3000), (0, 3000)])
    def at(lon, lat):
        east, north = water.plane(np.array([lon]), np.array([lat]), origin)
        return shapely.affinity.translate(river, east[0], north[0]), shapely.LineString([(east[0] - 400, north[0] + 1500), (east[0] + 700, north[0] + 1500)])
    lon, lat, reach = water.MODELLED_BRIDGES[4]
    pieces, line = at(lon, lat)
    assert water.decks_over([(9., line)], [pieces], origin) == []
    pieces, line = at(126.35, 37.75)
    (half, part), = water.decks_over([(9., line)], [pieces], origin)
    assert half == 9. and 200 < part.length < 240, "no more of it than lies over the water and its banks"
    assert water.decks_over([(9., shapely.affinity.translate(line, 0, 4000))], [pieces], origin) == []


def test_rings_are_steps_from_point_to_point():
    square = shapely.Polygon([(10, 10), (20, 10), (20, 20), (10, 20)])
    packed, count, points = water.pack_rings([square], 0, 0)
    assert (count, points) == (1, 4)
    values, value, shift = [], 0, 0
    for byte in packed:
        value |= (byte & 127) << shift
        shift += 7
        if byte < 128:
            values.append(value >> 1 ^ -(value & 1))
            value = shift = 0
    assert values[0] == 4
    steps = np.array(values[1:]).reshape(-1, 2)
    corners = np.cumsum(steps, axis=0) * water.UNIT
    assert {tuple(c) for c in corners} == {(10, 10), (20, 10), (20, 20), (10, 20)}


def test_shipped_files_are_what_the_notes_say():
    notes = json.loads((water.DEST / "sources.json").read_text(encoding="utf8"))
    street = json.loads((water.STREET / "sources.json").read_text(encoding="utf8"))
    assert notes["input_sha256"] == street["input_sha256"], "the streets and the water come from one extract"
    assert "OpenStreetMap" in notes["attribution"]
    for name, (box, origin) in water.REGIONS.items():
        raw = (water.DEST / f"water_{name}.bin").read_bytes()
        note = notes["files"][f"water_{name}.bin"]
        assert note["bytes"] == len(raw) and note["sha256"] == hashlib.sha256(raw).hexdigest()
        head = struct.unpack("<4sHHddfffffIIIII", raw[:64])
        magic, columns, rows, lon, lat, cell, west, south, base, step, rings, ring_bytes, weirs, weir_bytes, packed = head
        assert magic == b"WTR1" and (lon, lat) == origin and cell == water.CELL
        assert (base, step) == (water.LEVEL_BASE, water.LEVEL_STEP) and packed == len(raw) - 64
        cells = columns * rows
        assert len(zlib.decompress(raw[64:])) == ring_bytes + -(-cells // 8) + 3 * cells + weir_bytes
        assert rings > 200 and weirs >= 4
