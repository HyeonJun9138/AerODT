"""Bounds, shoreline signs and subcell distances of the local Han river texture."""
import hashlib
import json
from pathlib import Path
import struct
import sys
import zlib

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
import build_han_banks as banks  # noqa: E402


def unpack(data):
    out = bytearray()
    i = 0
    while i < len(data):
        n = int.from_bytes(data[i:i+2], "little")
        i += 2
        count = n & 16383
        assert count and n < 49152
        if n >= 16384:
            out.extend(bytes([255 if n >= 32768 else 0]) * count)
        else:
            out.extend(data[i:i+count])
            i += count
    assert i == len(data)
    return bytes(out)


def test_run_limits_and_literals():
    value = bytes(62000) + b'\x07\x91\x00' + b'\xff'*32768 + bytes(range(256))*130
    assert unpack(banks.encode(np.frombuffer(value, dtype=np.uint8))) == value


def test_distance_and_sign_on_island_channel():
    polygon = [(-42, -39), (44, -39), (44, 39), (-42, 39), (-42, -39)]
    hole = [(-9, -23), (9, -23), (9, 23), (-9, 23), (-9, -23)]
    data = banks.shore_field([[polygon, hole]], 20, 20, 5.)
    assert data.shape == (20, 20)
    assert data[9, 10] < 128 and data[9, 14] > 128
    # x = +42.5, +47.5 and y = -2.5. The right bank is x = 44.
    assert (int(data[9, 18]) - 128)*banks.METRES_PER_CODE == pytest.approx(1.5, abs=.51)
    assert (int(data[9, 19]) - 128)*banks.METRES_PER_CODE == pytest.approx(-3.5, abs=.51)
    assert data[1, 15] < 128


def test_position_and_footprint():
    p = banks.ground(banks.LON, banks.LAT)
    assert p == pytest.approx((0, 0), abs=.00001)
    assert 83 < banks.ground(banks.LON+.001, banks.LAT)[0] < 89
    assert 110 < banks.ground(banks.LON, banks.LAT+.001)[1] < 112


def test_shipped_data_and_credit():
    raw = (banks.DEST / "han_banks.bin").read_bytes()
    magic, cols, rows, metres, lon, lat, crc = struct.unpack("<4sHHfddI", raw[:32])
    assert (magic, cols, rows, metres, lon, lat) == (b"HBR1", 3072, 1280, 12.5, 127, 37.56)
    assert len(raw) < 160000
    assert zlib.crc32(raw[32:]) == crc
    pixels = np.frombuffer(unpack(raw[32:]), dtype=np.uint8).reshape(rows, cols)
    def sample(x, y):
        e, n = banks.ground(x, y)
        return pixels[int(rows/2+n/metres), int(cols/2+e/metres)]
    for x, y in [(126.928, 37.534), (126.934, 37.535), (127.09, 37.524), (127.067, 37.525)]:
        assert sample(x, y) > 163
    for x, y in [(126.924, 37.524), (126.97, 37.5178), (126.953, 37.532)]:
        assert sample(x, y) < 103
    info = json.loads((banks.DEST / "han_sources.json").read_text(encoding="utf8"))
    assert "openstreetmap.org/copyright" in info["copyright"]
    assert "odbl" in info["license"]
    assert info["sha256"] == hashlib.sha256(raw).hexdigest()
    assert info["input_sha256"] == json.loads((banks.DEST / "sources.json").read_text(encoding="utf8"))["input_sha256"]


def test_display_shoreline_keeps_both_rivers_but_never_alters_the_native_height_source():
    raw = (banks.DEST / "seoul_banks.bin").read_bytes()
    native = (banks.DEST / "han_banks.bin").read_bytes()
    assert raw[:28] == native[:28]
    assert zlib.crc32(raw[32:]) == struct.unpack_from("<I", raw, 28)[0]
    meta = json.loads((banks.DEST / "seoul_sources.json").read_bytes())
    assert set(meta["relations"]) == banks.RELATIONS | {9035438}
    assert meta["sha256"] == hashlib.sha256(raw).hexdigest()
    original, display = [np.frombuffer(unpack(d[32:]), dtype=np.uint8).reshape(banks.HEIGHT, banks.WIDTH)
                         for d in (native, raw)]
    for lon, lat in [(127.06835, 37.51222), (127.06794, 37.51435), (127.06752, 37.51726)]:
        e, n = banks.ground(lon, lat)
        index = int(banks.HEIGHT / 2 + n / banks.METRES), int(banks.WIDTH / 2 + e / banks.METRES)
        assert original[index] == 0 and display[index] > 175
    # The paved strip east of the stream remains land.
    e, n = banks.ground(127.06951, 37.51389)
    assert display[int(banks.HEIGHT / 2 + n / banks.METRES), int(banks.WIDTH / 2 + e / banks.METRES)] < 128
