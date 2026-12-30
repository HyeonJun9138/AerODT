"""Draw the maps of 임무 생성: the land round Seoul and Ulsan, the river and the sea, in both themes.

    python tools/visual_assets/render_operations_map.py [--terrain FOLDER]

The land is drawn from the program's own terrain (SRTM, `data/workspace/terrain`; Ulsan from FABDEM V1-2 there). No
picture of a map provider is used, so the drawing may be kept and shown. Green is steep ground, which around Seoul is
wooded; it is not a map of the land's use. The land only: pins and routes are drawn by the page from the network of the day.
Written into solutions/aam/flight_simulation/ui/mission/maps, seoul_light.webp and so on; areas.js there says their bounds.
Needs numpy, scipy and Pillow.
"""

import argparse
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]


class Area:
    """A piece of land and the size it is drawn at. `river`: whether the Han runs through it. `terrain`: its own heights."""

    def __init__(self, west, east, south, north, width, river=False, terrain=None):
        self.west, self.east, self.south, self.north, self.width, self.river = west, east, south, north, width, river
        self.terrain = terrain
        self.height = round(width * (north - south) / ((east - west) * math.cos(math.radians((north + south) / 2))))


MISSION = ROOT / "solutions/aam/flight_simulation/ui/mission/maps"
MISSION_AREAS = {"seoul": Area(126.30, 127.35, 37.32, 37.78, 2400, river=True), "ulsan": Area(128.95, 129.55, 35.35, 35.72, 2000, terrain=ROOT / "data/workspace/terrain/fabdem_v1_2/package")}
# Flat ground, wooded slopes, the light and the dark side of a slope, water and its edge.
THEMES = {
    "light": {"flat": (229, 234, 236), "wood": (150, 184, 156), "sun": (252, 254, 250), "shade": (72, 104, 96),
              "water": (146, 194, 224), "shore": (94, 152, 194), "depth": 0.78},
    "dark": {"flat": (36, 49, 60), "wood": (31, 66, 60), "sun": (138, 176, 176), "shade": (6, 14, 18),
             "water": (15, 74, 112), "shore": (52, 138, 184), "depth": 0.85},
}


def heights(folder, area):
    tiles = {(round(t["west"]), round(t["north"])): t for t in json.loads((folder / "manifest.json").read_text("utf-8"))["tiles"]}
    parts, top, left = [], math.ceil(area.north), math.floor(area.west)
    for west in range(left, math.ceil(area.east)):
        tile = tiles[(west, top)]
        parts.append(np.memmap(folder / tile["file"], dtype="<f4", mode="r", shape=(tile["height"], tile["width"]))[:, :3600])
    whole = np.concatenate(parts, axis=1)
    piece = whole[round((top - area.north) * 3600):round((top - area.south) * 3600),
                  round((area.west - left) * 3600):round((area.east - left) * 3600)]
    return np.where(np.isfinite(piece) & (piece > -100), piece, 0).astype("f4")


def water(z, area):
    """The sea and the river: flat and low, joined to the sea or to the river's mouth. The river climbs slowly to the east."""
    flat = ndimage.maximum_filter(z, 5) - ndimage.minimum_filter(z, 5) <= 0.02
    names, _ = ndimage.label(flat & (z < 1.5))
    sizes = np.bincount(names.ravel())
    sizes[0] = 0
    sea = ndimage.binary_dilation(sizes[names] > 1500, iterations=2)
    if not area.river:
        return sea
    # The level of the river at each step east: the low ground round its bed, never above a place further upstream.
    lon = np.linspace(area.west, area.east, z.shape[1])
    lat = np.linspace(area.north, area.south, z.shape[0])[:, None]
    bed = np.interp(lon, [126.66, 126.76, 126.83, 126.89, 126.94, 126.985, 127.02, 127.05, 127.10, 127.16, 127.20, 127.255],
                    [37.72, 37.635, 37.593, 37.552, 37.525, 37.507, 37.532, 37.528, 37.524, 37.565, 37.572, 37.548])
    near = (abs(lat - bed) < np.where(lon < 126.82, 0.042, 0.03)) & (lon > 126.66)
    level = np.nanpercentile(np.where(near, z, np.nan)[:, lon > 126.66], 5, axis=0)
    level = np.minimum.accumulate(ndimage.median_filter(level, 41)[::-1])[::-1]
    river = near & (z <= np.pad(level, (z.shape[1] - level.size, 0), constant_values=-99) + 0.4)
    # Bridges and weirs cut the river in the terrain; they are low ground between two pieces of water.
    river |= ndimage.binary_closing(river, iterations=16) & near & (z <= np.pad(level, (z.shape[1] - level.size, 0), constant_values=-99) + 12)
    names, _ = ndimage.label(ndimage.binary_closing(river, iterations=4))
    sizes = np.bincount(names.ravel())
    sizes[0] = 0
    return sea | (sizes[names] > 2500)


def fitted(field, area, order=1):
    return ndimage.zoom(field, (area.height / field.shape[0], area.width / field.shape[1]), order=order)[:area.height, :area.width]


def land(z, wet, theme, area, calm=0.0):
    colour = {key: np.array(value, "f4") for key, value in THEMES[theme].items() if key != "depth"}
    # Metres to the pixel in the drawing, and the slopes two and a half times as steep as they are.
    step = (area.north - area.south) * 111200 / area.height
    down, right = np.gradient(ndimage.gaussian_filter(z, 0.6) * 2.5 / step)
    light = (-right * -0.55 + down * -0.55 * -1 + 0.63) / np.sqrt(right ** 2 + down ** 2 + 1)
    tilt = np.clip((light - 0.63) / 0.42, -1, 1)[..., None] * THEMES[theme]["depth"]
    rise = ndimage.gaussian_filter(ndimage.maximum_filter(z, 9) - ndimage.minimum_filter(z, 9), 2.2)
    wood = np.clip((rise - 24) / 46, 0, 1)[..., None]
    picture = colour["flat"] * (1 - wood) + colour["wood"] * wood
    picture = np.where(tilt > 0, picture + (colour["sun"] - picture) * tilt * 0.7, picture + (colour["shade"] - picture) * -tilt)
    # A map that carries names and routes is drawn paler than a picture.
    picture = picture * (1 - calm) + colour["flat"] * calm
    edge = np.clip(ndimage.gaussian_filter(wet, 1.1) * 4 * (1 - wet), 0, 1)[..., None]
    wet = np.clip(wet, 0, 1)[..., None]
    picture = picture * (1 - wet) + colour["water"] * wet
    return picture * (1 - edge * 0.55) + colour["shore"] * edge * 0.55


def main():
    options = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    options.add_argument("--terrain", type=Path, default=ROOT / "data/workspace/terrain/conditioned_urban_riverside_20260921/package")
    terrain = options.parse_args().terrain
    MISSION.mkdir(parents=True, exist_ok=True)
    for name, area in MISSION_AREAS.items():
        z = heights(area.terrain or terrain, area)
        wet = fitted(ndimage.gaussian_filter(water(z, area).astype("f4"), 1.2), area)
        small = fitted(ndimage.gaussian_filter(z, 1.0), area)
        for theme in THEMES:
            # Names and routes are written on it: paler than a picture.
            picture = Image.fromarray(np.clip(land(small, wet, theme, area, calm=0.3), 0, 255).astype("uint8"))
            path = MISSION / f"{name}_{theme}.webp"
            picture.save(path, "WEBP", quality=62, method=6)
            print(path.name, picture.size, path.stat().st_size, "bytes")
    rows = [f"  {name}: Object.freeze({{west: {a.west}, east: {a.east}, south: {a.south}, north: {a.north}, width: {a.width}, height: {a.height}}}),\n"
            for name, a in MISSION_AREAS.items()]
    (MISSION / "areas.js").write_text(
        "// Written by tools/visual_assets/render_operations_map.py: the pieces of land the maps of 임무 생성 show, in\n"
        "// degrees, and the size of the pictures beside this file.\n"
        "export const AREAS = Object.freeze({\n" + "".join(rows) + "});\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
