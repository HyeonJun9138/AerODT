"""The outlines of flats and works that the national register of Ulsan lacks (tools/visual_assets/build_city_outlines.py)."""
import json
import struct
from pathlib import Path

FOLDER = Path(__file__).parents[2] / "models/visual_assets/environment/city_outlines"


def test_every_building_stands_in_the_cell_it_is_listed_under():
    data = (FOLDER / "ulsan.bin").read_bytes()
    magic, cells = struct.unpack_from("<II", data)
    assert magic == 0x434F4C31 and cells > 100
    buildings, last = 0, 8 + 12 * cells
    for k in range(cells):
        column, row, start, count = struct.unpack_from("<HHIH", data, 8 + 12 * k)
        assert 129.0 <= column / 100 <= 129.5 and 35.3 <= row / 100 <= 35.7
        assert start == last
        for _ in range(count):
            corners, floors, use = data[last], data[last + 1], data[last + 2]
            assert corners >= 3 and floors <= 80 and use <= 2
            last += 4 + 4 * corners
        buildings += count
    assert last == len(data) and buildings > 5000


def test_the_source_and_its_licence_are_named():
    text = json.dumps(json.loads((FOLDER / "sources.json").read_text(encoding="utf8")), ensure_ascii=False)
    assert "OpenStreetMap" in text and "odbl" in text
