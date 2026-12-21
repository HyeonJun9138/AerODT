"""Build the satellite view's space assets from NASA source images.

The satellite view draws the Earth and the sky from these files. They are
generated, local-only data (data/workspace is not in Git) and are served by the
dashboard at /space-assets.

Sources, fetched once into <out>/source (about 351 MB):
  hiptyc_2020_8k.exr, milkyway_2020_4k.exr
      NASA/Goddard Space Flight Center Scientific Visualization Studio,
      Deep Star Maps 2020. Gaia DR2: ESA/Gaia/DPAC.
  world.2004MM.3x21600x10800.jpg (twelve months)
      NASA Earth Observatory, Blue Marble: Next Generation (Reto Stockli).
  BlackMarble_2016_3km.jpg
      NASA Earth Observatory, Black Marble 2016 (Suomi NPP VIIRS).
  cloud_combined_2048.jpg
      NASA Earth Observatory, Blue Marble 2002 clouds.

Output, <out>/web:
  manifest.json                     what is here and where it came from
  sky/{px,nx,py,ny,pz,nz}.webp      star sky cube faces in Cesium's sky box frame
  earth/day/MM/{z}/{x}/{y}.webp     monthly Earth, geographic tiles (2x1 at z=0, 512 px)
  earth/water/MM.png                open water fraction, 4096x2048
  earth/lights.png                  city lights, 8192x4096
  earth/clouds.png                  cloud cover, 4096x2048

Requires numpy and OpenCV (project_support/environment/python_venv).

usage: python build_space_assets.py [--out DIR] [--only sky,day,night,clouds]
                                    [--months 01,11] [--no-download]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
import sys
import time
import urllib.request
import zlib
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_OUT = ROOT / "data/workspace/space_assets"

SVS = "https://svs.gsfc.nasa.gov/vis/a000000/a004800/a004851"
EO = "https://assets.science.nasa.gov/content/dam/science/esd/eo"
MONTH_NAMES = ("january", "february", "march", "april", "may", "june", "july",
               "august", "september", "october", "november", "december")
SVS_CREDIT = ("NASA/Goddard Space Flight Center Scientific Visualization Studio, "
              "Deep Star Maps 2020. Gaia DR2: ESA/Gaia/DPAC")
BMNG_CREDIT = "NASA Earth Observatory, Blue Marble: Next Generation (Reto Stockli)"
LIGHTS_CREDIT = "NASA Earth Observatory, Black Marble 2016 (Suomi NPP VIIRS)"
CLOUD_CREDIT = "NASA Earth Observatory, Blue Marble clouds"


def sources():
    """Every source file: name, URL, expected size in bytes and credit."""
    listed = [
        ("hiptyc_2020_8k.exr", f"{SVS}/hiptyc_2020_8k.exr", 50588860, SVS_CREDIT),
        ("milkyway_2020_4k.exr", f"{SVS}/milkyway_2020_4k.exr", 36436668, SVS_CREDIT),
        ("BlackMarble_2016_3km.jpg",
         f"{EO}/images/imagerecords/144000/144898/BlackMarble_2016_3km.jpg", 8106233, LIGHTS_CREDIT),
        ("cloud_combined_2048.jpg",
         f"{EO}/content-feature/bluemarble/images/cloud_combined_2048.jpg", 829367, CLOUD_CREDIT),
    ]
    sizes = (23716627, 23369623, 22848375, 22209925, 21829549, 21793655,
             21125326, 21206743, 22359549, 22853895, 23766556, 23931114)
    for index, name in enumerate(MONTH_NAMES):
        file = f"world.2004{index + 1:02d}.3x21600x10800.jpg"
        listed.append((file, f"{EO}/images/bmng/bmng-base/{name}/{file}", sizes[index], BMNG_CREDIT))
    return listed


def fetch(source_dir: Path, wanted: set[str] | None = None, download: bool = True):
    source_dir.mkdir(parents=True, exist_ok=True)
    for file, url, size, _ in sources():
        if wanted is not None and file not in wanted:
            continue
        path = source_dir / file
        if path.is_file() and path.stat().st_size == size:
            continue
        if not download:
            raise SystemExit(f"missing source {path} (run without --no-download)")
        print(f"fetching {url}", flush=True)
        part = path.with_suffix(path.suffix + ".part")
        with urllib.request.urlopen(url, timeout=120) as response, open(part, "wb") as out:
            while chunk := response.read(1 << 20):
                out.write(chunk)
        if part.stat().st_size != size:
            raise SystemExit(f"{file}: got {part.stat().st_size} bytes, expected {size}")
        part.replace(path)


# --- OpenEXR (scanline, half or float, NONE/ZIPS/ZIP compression) ---------

def read_exr(path: Path) -> np.ndarray:
    """RGB float32 image from a scanline OpenEXR file."""
    data = path.read_bytes()
    if struct.unpack_from("<i", data, 0)[0] != 20000630:
        raise ValueError(f"{path} is not OpenEXR")
    pos, attributes = 8, {}
    while True:
        end = data.index(b"\0", pos)
        name = data[pos:end].decode()
        pos = end + 1
        if not name:
            break
        end = data.index(b"\0", pos)
        kind = data[pos:end].decode()
        size = struct.unpack_from("<i", data, end + 1)[0]
        attributes[name] = (kind, data[end + 5:end + 5 + size])
        pos = end + 5 + size
    x0, y0, x1, y1 = struct.unpack("<4i", attributes["dataWindow"][1])
    width, height = x1 - x0 + 1, y1 - y0 + 1
    channels, raw, i = [], attributes["channels"][1], 0
    while raw[i] != 0:
        end = raw.index(b"\0", i)
        channels.append((raw[i:end].decode(), struct.unpack_from("<i", raw, end + 1)[0]))
        i = end + 17
    compression = attributes["compression"][1][0]
    lines = {0: 1, 2: 1, 3: 16}.get(compression)
    if lines is None:
        raise ValueError(f"{path}: unsupported EXR compression {compression}")
    types = {1: np.float16, 2: np.float32}
    if any(kind not in types for _, kind in channels):
        raise ValueError(f"{path}: unsupported channel type")
    row_bytes = sum(width * np.dtype(types[kind]).itemsize for _, kind in channels)
    chunks = (height + lines - 1) // lines
    offsets = struct.unpack_from(f"<{chunks}Q", data, pos)
    planes = {name: np.empty((height, width), np.float32) for name, _ in channels}
    for offset in offsets:
        y, size = struct.unpack_from("<ii", data, offset)
        block = data[offset + 8:offset + 8 + size]
        rows = min(lines, y1 + 1 - y)
        if compression and size < rows * row_bytes:
            packed = np.frombuffer(zlib.decompress(block), np.uint8).astype(np.int16)
            packed[1:] -= 128
            packed = (np.cumsum(packed) & 255).astype(np.uint8)
            half = (len(packed) + 1) // 2
            block = np.empty_like(packed)
            block[0::2], block[1::2] = packed[:half], packed[half:]
            block = block.tobytes()
        cursor, row0 = 0, y - y0
        for r in range(rows):
            for name, kind in channels:
                count = width * np.dtype(types[kind]).itemsize
                planes[name][row0 + r] = np.frombuffer(block, types[kind], width, cursor)
                cursor += count
    return np.dstack([planes[c] for c in "RGB"])


# --- Sky -------------------------------------------------------------------

# Cesium draws the sky box as a cube map looked up by the direction in its
# inertial (TEME) frame: +Z the celestial pole, +X the March equinox. The faces
# are uploaded with flipY, so image row 0 is the TOP of the face as GL's t=1.
# These turn a face's (sc, tc) in [-1, 1] back into that direction, inverting the
# GL face selection table (OpenGL ES 3.0, table 3.21).
FACES = {
    "px": lambda sc, tc: (np.ones_like(sc), -tc, -sc),
    "nx": lambda sc, tc: (-np.ones_like(sc), -tc, sc),
    "py": lambda sc, tc: (sc, np.ones_like(sc), tc),
    "ny": lambda sc, tc: (sc, -np.ones_like(sc), -tc),
    "pz": lambda sc, tc: (sc, -tc, np.ones_like(sc)),
    "nz": lambda sc, tc: (-sc, -tc, -np.ones_like(sc)),
}
FACE_KEYS = {"px": "positiveX", "nx": "negativeX", "py": "positiveY",
             "ny": "negativeY", "pz": "positiveZ", "nz": "negativeZ"}


def face_directions(face: str, size: int):
    """Unit direction of every pixel centre of a face, as three (size, size) arrays."""
    centres = (np.arange(size, dtype=np.float64) + 0.5) / size
    s, down = np.meshgrid(centres, centres)
    sc, tc = 2 * s - 1, 2 * (1 - down) - 1
    x, y, z = FACES[face](sc, tc)
    norm = np.sqrt(x * x + y * y + z * z)
    return x / norm, y / norm, z / norm


def star_map_coordinates(x, y, z, width: int, height: int):
    """Pixel coordinates in an SVS Deep Star Map (plate carree, right ascension 0
    at the centre and increasing to the left, declination +90 at the top)."""
    ra = np.arctan2(y, x)
    dec = np.arcsin(np.clip(z, -1, 1))
    u = np.mod(0.5 - ra / (2 * math.pi), 1.0)
    v = (math.pi / 2 - dec) / math.pi
    return u * width - 0.5, v * height - 0.5


def sample_wrapped(image: np.ndarray, px: np.ndarray, py: np.ndarray, cv2):
    """Bilinear lookup that wraps in longitude and clamps at the poles."""
    pad = 4
    padded = np.concatenate([image[:, -pad:], image, image[:, :pad]], axis=1)
    return cv2.remap(padded, (px + pad).astype(np.float32), py.astype(np.float32),
                     interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def srgb_encode(linear: np.ndarray) -> np.ndarray:
    linear = np.clip(linear, 0.0, 1.0)
    return np.where(linear <= 0.0031308, 12.92 * linear, 1.055 * np.power(linear, 1 / 2.4) - 0.055)


# The star maps are linear light. The Milky Way map carries the faint stars and
# the diffuse galaxy; the Hipparcos/Tycho map the named stars. Both are lifted well
# above a camera's exposure for a sunlit Earth (2026-11-19: the first, nearly
# photographic levels read as "too faint", the more so over a remote desktop), and
# the black point keeps the sky between the band dark. Each star is given a core a
# little wider than one face pixel (`star_psf`, in face pixels): at about one face
# pixel per screen pixel a one-pixel star is halved by filtering and lost in video
# compression. The view can still scale the whole sky (SpaceScene.setStarGain).
SKY_LOOK = {"milky_way": 0.26, "stars": 4.0, "black": 0.0021, "dither": 0.5, "star_psf": 0.55}


def build_sky(source: Path, out: Path, size: int, cv2, supersample: int = 2):
    started = time.time()
    milky = read_exr(source / "milkyway_2020_4k.exr")
    stars = read_exr(source / "hiptyc_2020_8k.exr")
    (out / "sky").mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(20261119)
    faces = {}
    for face in FACES:
        x, y, z = face_directions(face, size * supersample)
        layers = []
        for image, weight in ((milky, SKY_LOOK["milky_way"]), (stars, SKY_LOOK["stars"])):
            px, py = star_map_coordinates(x, y, z, image.shape[1], image.shape[0])
            layer = weight * sample_wrapped(image, px, py, cv2)
            if supersample > 1:
                layer = cv2.resize(layer, (size, size), interpolation=cv2.INTER_AREA)
            layers.append(layer)
        glow, points = layers
        if SKY_LOOK["star_psf"] > 0:
            # Half the star as it is, half spread over its neighbours and brought up so
            # the core still reads as a point.
            points = 0.5 * points + 1.1 * cv2.GaussianBlur(points, (0, 0), SKY_LOOK["star_psf"])
        sky = np.clip(glow + points - SKY_LOOK["black"], 0.0, None)
        encoded = srgb_encode(sky) * 255 + rng.uniform(-SKY_LOOK["dither"], SKY_LOOK["dither"], sky.shape)
        pixels = np.clip(np.rint(encoded), 0, 255).astype(np.uint8)
        path = out / "sky" / f"{face}.webp"
        cv2.imwrite(str(path), pixels[:, :, ::-1], [cv2.IMWRITE_WEBP_QUALITY, 100])
        faces[FACE_KEYS[face]] = f"sky/{face}.webp"
    print(f"sky: six {size} px faces in {time.time() - started:.0f} s", flush=True)
    return {"size": size, "faces": faces, "frame": "Cesium sky box (TEME, J2000 star positions)",
            "look": SKY_LOOK, "credit": SVS_CREDIT}


# --- Earth -----------------------------------------------------------------

TILE = 512
DAY_LEVELS = 5            # z = 0..4: 1024 .. 16384 px around the equator
OCEAN_BGR = (20, 5, 2)    # Blue Marble NG paints open ocean one flat colour
WATER_SIZE = (4096, 2048)


def write_tiles(level_image: np.ndarray, z: int, folder: Path, cv2, quality: int):
    rows, cols = level_image.shape[0] // TILE, level_image.shape[1] // TILE
    for x in range(cols):
        (folder / str(z) / str(x)).mkdir(parents=True, exist_ok=True)
        for y in range(rows):
            tile = level_image[y * TILE:(y + 1) * TILE, x * TILE:(x + 1) * TILE]
            cv2.imwrite(str(folder / str(z) / str(x) / f"{y}.webp"), tile,
                        [cv2.IMWRITE_WEBP_QUALITY, quality])
    return rows * cols


def open_water(image_bgr: np.ndarray, cv2, tolerance: int = 6) -> np.ndarray:
    """Fraction of open water at WATER_SIZE: the flat ocean colour, give or take
    the JPEG noise along coasts. Lakes and coloured shallows are left out."""
    difference = np.abs(image_bgr.astype(np.int16) - np.array(OCEAN_BGR, np.int16)).max(axis=2)
    water = (difference <= tolerance).astype(np.float32)
    return cv2.resize(water, WATER_SIZE, interpolation=cv2.INTER_AREA)


def build_day(source: Path, out: Path, months: list[str], cv2, quality: int = 88):
    listed = {}
    for month in months:
        started = time.time()
        image = cv2.imread(str(source / f"world.2004{month}.3x21600x10800.jpg"), cv2.IMREAD_COLOR)
        if image is None:
            raise SystemExit(f"cannot read Blue Marble month {month}")
        folder = out / "earth" / "day" / month
        tiles = 0
        level = image
        for z in reversed(range(DAY_LEVELS)):
            width = 2 * TILE * 2 ** z
            level = cv2.resize(level, (width, width // 2), interpolation=cv2.INTER_AREA)
            tiles += write_tiles(level, z, folder, cv2, quality)
        (out / "earth" / "water").mkdir(parents=True, exist_ok=True)
        water = open_water(image, cv2)
        cv2.imwrite(str(out / "earth" / "water" / f"{month}.png"), np.rint(water * 255).astype(np.uint8))
        listed[month] = {"tiles": f"earth/day/{month}/{{z}}/{{x}}/{{y}}.webp", "water": f"earth/water/{month}.png"}
        print(f"day {month}: {tiles} tiles in {time.time() - started:.0f} s", flush=True)
    return listed


def city_lights(image_bgr: np.ndarray, cv2) -> np.ndarray:
    """Lights alone, without the moonlit land the Black Marble image is painted on.
    A top-hat keeps what is brighter than its surroundings within ~120 km."""
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    linear = np.where(gray <= 0.04045, gray / 12.92, ((gray + 0.055) / 1.055) ** 2.4)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (41, 41))
    lights = cv2.morphologyEx(linear, cv2.MORPH_TOPHAT, kernel)
    lights = np.clip(lights - 0.004, 0.0, None)
    return np.clip(lights / max(float(np.percentile(lights, 99.99)), 1e-6), 0.0, 1.0)


def build_night(source: Path, out: Path, cv2):
    started = time.time()
    image = cv2.imread(str(source / "BlackMarble_2016_3km.jpg"), cv2.IMREAD_COLOR)
    lights = cv2.resize(city_lights(image, cv2), (8192, 4096), interpolation=cv2.INTER_AREA)
    (out / "earth").mkdir(parents=True, exist_ok=True)
    # Stored with a square-root curve so the faint suburbs keep their 8-bit steps.
    cv2.imwrite(str(out / "earth" / "lights.png"), np.rint(np.sqrt(np.clip(lights, 0, 1)) * 255).astype(np.uint8))
    print(f"night lights in {time.time() - started:.0f} s", flush=True)
    return {"image": "earth/lights.png", "width": 8192, "height": 4096, "encoding": "sqrt", "credit": LIGHTS_CREDIT}


def build_clouds(source: Path, out: Path, cv2):
    image = cv2.imread(str(source / "cloud_combined_2048.jpg"), cv2.IMREAD_GRAYSCALE)
    clouds = cv2.resize(image, (4096, 2048), interpolation=cv2.INTER_CUBIC)
    (out / "earth").mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out / "earth" / "clouds.png"), clouds)
    return {"image": "earth/clouds.png", "width": 4096, "height": 2048, "credit": CLOUD_CREDIT}


def file_digest(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        while chunk := file.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--only", default="sky,day,night,clouds")
    parser.add_argument("--months", default="all")
    parser.add_argument("--sky-size", type=int, default=2048)
    parser.add_argument("--no-download", action="store_true")
    args = parser.parse_args(argv)
    import cv2  # noqa: PLC0415 - only this tool needs OpenCV

    parts = {part.strip() for part in args.only.split(",") if part.strip()}
    months = [f"{m:02d}" for m in range(1, 13)] if args.months == "all" else \
        [f"{int(m):02d}" for m in args.months.split(",")]
    source, web = args.out / "source", args.out / "web"
    fetch(source, download=not args.no_download)
    web.mkdir(parents=True, exist_ok=True)
    manifest_path = web / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {}
    if "sky" in parts:
        manifest["sky"] = build_sky(source, web, args.sky_size, cv2)
    if "day" in parts:
        day = manifest.get("day", {})
        day.update({"tile": TILE, "levels": DAY_LEVELS, "root": [2, 1], "credit": BMNG_CREDIT,
                    "ocean_bgr": list(OCEAN_BGR)})
        day.setdefault("months", {}).update(build_day(source, web, months, cv2))
        manifest["day"] = day
    if "night" in parts:
        manifest["lights"] = build_night(source, web, cv2)
    if "clouds" in parts:
        manifest["clouds"] = build_clouds(source, web, cv2)
    manifest.update({
        "schema": 1,
        "built": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "tool": "project_support/tools/visual_assets/build_space_assets.py",
        "sources": [{"file": file, "url": url, "bytes": size, "credit": credit,
                     "sha256": file_digest(source / file) if (source / file).is_file() else None}
                    for file, url, size, credit in sources()],
    })
    manifest_path.write_text(json.dumps(manifest, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"manifest: {manifest_path}", flush=True)


if __name__ == "__main__":
    sys.exit(main())
