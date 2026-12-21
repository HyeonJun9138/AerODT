"""The satellite view's space asset builder: EXR decoding, sky face directions, maps."""
import math
import struct
import sys
import zlib
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
import build_space_assets as tool  # noqa: E402


def write_zip_exr(path: Path, image: np.ndarray):
    """A minimal scanline OpenEXR file, HALF B/G/R, ZIP compression (16 lines a chunk),
    written the way OpenEXR's ImfZip does: bytes split in halves, then a delta predictor."""
    height, width, _ = image.shape

    def attribute(name, kind, value):
        return name.encode() + b"\0" + kind.encode() + b"\0" + struct.pack("<i", len(value)) + value

    channels = b"".join(name.encode() + b"\0" + struct.pack("<iB3xii", 1, 0, 1, 1) for name in "BGR") + b"\0"
    window = struct.pack("<4i", 0, 0, width - 1, height - 1)
    header = struct.pack("<ii", 20000630, 2) + b"".join([
        attribute("channels", "chlist", channels),
        attribute("compression", "compression", bytes([3])),
        attribute("dataWindow", "box2i", window),
        attribute("displayWindow", "box2i", window),
        attribute("lineOrder", "lineOrder", bytes([0])),
        attribute("pixelAspectRatio", "float", struct.pack("<f", 1)),
        attribute("screenWindowCenter", "v2f", struct.pack("<ff", 0, 0)),
        attribute("screenWindowWidth", "float", struct.pack("<f", 1)),
    ]) + b"\0"
    chunks, halves = [], image.astype(np.float16)
    for y in range(0, height, 16):
        rows = halves[y:y + 16]
        raw = b"".join(rows[r, :, c].tobytes() for r in range(rows.shape[0]) for c in (2, 1, 0))
        data = np.frombuffer(raw, np.uint8)
        reordered = np.concatenate([data[0::2], data[1::2]]).astype(np.int16)
        predicted = reordered.copy()
        predicted[1:] = (reordered[1:] - reordered[:-1] + 128 + 256) % 256
        packed = zlib.compress(predicted.astype(np.uint8).tobytes())
        chunks.append(struct.pack("<ii", y, len(packed)) + packed)
    offset = len(header) + 8 * len(chunks)
    table = []
    for chunk in chunks:
        table.append(struct.pack("<Q", offset))
        offset += len(chunk)
    path.write_bytes(header + b"".join(table) + b"".join(chunks))


def test_reads_zip_compressed_half_exr(tmp_path):
    rng = np.random.default_rng(1)
    image = rng.uniform(0, 4, (37, 23, 3)).astype(np.float16).astype(np.float32)
    path = tmp_path / "sky.exr"
    write_zip_exr(path, image)
    np.testing.assert_array_equal(tool.read_exr(path), image)


def test_rejects_what_it_cannot_decode(tmp_path):
    path = tmp_path / "not.exr"
    path.write_bytes(b"\0" * 64)
    with pytest.raises(ValueError):
        tool.read_exr(path)


def test_face_directions_follow_cesium_sky_box_frame():
    """Locked to what was checked against Cesium's own Tycho-2 sky on 2026-11-19
    (six stars and a cube corner agreed within 0.4 px): +Z is the celestial pole,
    and a face's top-left pixel is where GL's t=1 lands after the flipY upload."""
    for face, axis in {"px": (1, 0, 0), "nx": (-1, 0, 0), "py": (0, 1, 0), "ny": (0, -1, 0),
                       "pz": (0, 0, 1), "nz": (0, 0, -1)}.items():
        x, y, z = tool.face_directions(face, 3)
        assert np.allclose([x[1, 1], y[1, 1], z[1, 1]], axis)
        norms = np.sqrt(x * x + y * y + z * z)
        assert np.allclose(norms, 1)
    x, y, z = tool.face_directions("px", 2048)
    corner = np.array([x[0, 0], y[0, 0], z[0, 0]])
    assert np.allclose(corner, np.array([1, -1, 1]) / math.sqrt(3), atol=2e-3)
    assert set(tool.FACE_KEYS.values()) == {"positiveX", "negativeX", "positiveY", "negativeY", "positiveZ", "negativeZ"}


def test_star_map_puts_right_ascension_zero_in_the_middle_increasing_left():
    def at(ra_deg, dec_deg, width=360, height=180):
        ra, dec = math.radians(ra_deg), math.radians(dec_deg)
        x, y, z = (np.array(v) for v in (math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec)))
        px, py = tool.star_map_coordinates(x, y, z, width, height)
        return float(px) + .5, float(py) + .5
    assert at(0, 0) == pytest.approx((180, 90))
    assert at(90, 0) == pytest.approx((90, 90))
    assert at(0, 90)[1] == pytest.approx(0)
    sirius = at(101.287, -16.716, 1, 1)
    assert sirius == pytest.approx((0.2186, 0.5929), abs=1e-3)


def test_open_water_is_the_flat_ocean_colour():
    cv2 = pytest.importorskip("cv2")
    image = np.zeros((tool.WATER_SIZE[1] // 64, tool.WATER_SIZE[0] // 64, 3), np.uint8)
    image[:] = tool.OCEAN_BGR
    image[:, :image.shape[1] // 2] = (40, 120, 60)       # land
    image[0, -1] = (20, 6, 3)                             # JPEG noise on the sea
    water = tool.open_water(image, cv2)
    assert water.shape == (tool.WATER_SIZE[1], tool.WATER_SIZE[0])
    assert water[:, : water.shape[1] // 2 - 64].max() == 0
    assert water[:, water.shape[1] // 2 + 64:].min() == 1


def test_city_lights_drop_the_moonlit_land():
    cv2 = pytest.importorskip("cv2")
    image = np.zeros((300, 300, 3), np.uint8)
    image[:] = (70, 40, 40)                               # dim blue land
    image[150, 150] = (200, 230, 255)                     # a town
    lights = tool.city_lights(image, cv2)
    assert lights[150, 150] == pytest.approx(1)
    assert lights[20, 20] == 0
    assert lights.mean() < .01


def test_every_source_is_named_once_with_its_size_and_credit():
    listed = tool.sources()
    names = [file for file, *_ in listed]
    assert len(names) == len(set(names)) == 16
    assert sum(name.startswith("world.2004") for name in names) == 12
    for file, url, size, credit in listed:
        assert url.startswith("https://") and url.endswith(file)
        assert size > 100_000 and credit.startswith("NASA")
