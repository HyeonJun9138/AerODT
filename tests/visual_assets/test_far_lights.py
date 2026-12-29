"""The light of the land as seen from high above: how it is spread over the squares, and the delivered files. No map downloads here."""
import hashlib
import json
import struct
import sys
import zlib
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_far_lights as far  # noqa: E402

ASSETS = ROOT / "models/visual_assets/environment/night_lights"


def test_a_lamp_keeps_its_light_wherever_it_lies_in_a_square():
    for x, y in [(0., 0.), (13., -7.), (39.9, 21.)]:
        grid = far.splat(np.array([x]), np.array([y]), np.array([5.]), 16, 40)
        assert grid.sum() == pytest.approx(5.)
        where = (np.arange(16) + .5 - 8) * 40
        assert (grid.sum(0) * where).sum() / 5 == pytest.approx(x) and (grid.sum(1) * where).sum() / 5 == pytest.approx(y)
    assert far.splat(np.array([9000.]), np.array([0.]), np.array([5.]), 16, 40).sum() == 0


def test_a_street_in_a_town_sends_up_more_than_one_across_the_fields():
    def road(lon, lat):
        return [(lon, lat), (lon + .002, lat)]
    town = [road(127 + i * .0004, 37.5 + j * .0003) for i in range(40) for j in range(40)]
    ways = town + [road(127.5, 37.9)]
    lon = np.array([p[0] for way in ways for p in way])
    lat = np.array([p[1] for way in ways for p in way])
    start = np.arange(len(ways) + 1) * 2
    x, y, energy, white = far.places((lon, lat, start, np.zeros(len(ways), np.int8), np.ones(len(ways), np.int8)))
    alone = x > 127.4
    metre = energy / 1.
    assert metre[~alone].mean() > 8 * metre[alone].mean()
    assert white.min() >= .05 and white.max() <= .97


@pytest.mark.parametrize("name", ["capital", "ulsan"])
def test_delivered_file_matches_its_record_and_holds_every_level(name):
    data = (ASSETS / f"far_{name}.bin").read_bytes()
    record = json.loads((ASSETS / "far_sources.json").read_text(encoding="utf8"))["regions"][name]
    assert hashlib.sha256(data).hexdigest() == record["sha256"] and len(data) == record["bytes"] < 6_000_000
    mark, coarse, lon, lat = struct.unpack_from("<4sIdd", data)
    streets = (ROOT / "models/visual_assets/environment/street_lights" / (name + ".bin")).read_bytes()
    assert mark == b"FL01" and coarse == far.COARSE and struct.pack("<dd", lon, lat) == streets[16:32], "one middle for near and far"
    levels = [struct.unpack_from("<IIi", data, 24 + 12 * k) for k in range(len(far.LEVELS))]
    assert levels == [(side, cell, north) for _, side, cell, north, *_ in far.LEVELS]
    body = zlib.decompress(data[24 + 12 * len(levels):])
    assert len(body) == sum(side ** 2 + 2 * (side // coarse) ** 2 for side, *_ in levels) + far.SIDE ** 2
