"""Draw the map in the head of the page 운용: the land around Seoul, its river and sea, the vertiports and the routes.

    python tools/visual_assets/render_operations_map.py [--terrain FOLDER] [--network FOLDER]

The land is drawn from the program's own terrain (SRTM, `data/workspace/terrain`), the network from the example
`data/simulation/examples/seoul_uam`. No picture of a map provider is used, so the drawing may be kept and shown.
Green is steep ground, which around Seoul is wooded; it is not a map of the land's use.
Written into platform/web/shell/branding/domains:

    operations_map_light.webp, operations_map_dark.webp   the land, one for each theme
    operations_routes.svg                                 the routes, laid over it in the colour of the theme
and platform/web/shell/operations_ports.js                where the vertiports stand in the drawing, with their names

Run it again when the example network changes. Needs numpy, scipy and Pillow.
"""

import argparse
import ast
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageFont
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
ART = ROOT / "platform/web/shell/branding/domains"
PORTS = ROOT / "platform/web/shell/operations_ports.js"
# The piece of land: degrees west, east, south, north. The page lays it at its right side, with the title at the left.
WEST, EAST, SOUTH, NORTH = 126.30, 127.20, 37.375, 37.715
WIDTH = 1600
HEIGHT = round(WIDTH * (NORTH - SOUTH) / ((EAST - WEST) * math.cos(math.radians((NORTH + SOUTH) / 2))))
# How wide the page shows it, in CSS pixels: on a phone, on a low screen, on a desk, on a large screen
# (operations_map.css). The names that find room come in this order.
STEPS = (340, 600, 840, 960)
FIRST = ("인천", "광화문", "잠실", "마곡", "강남", "여의도", "천호", "연신내", "수서", "상암", "망우", "가산", "사당", "성수", "미아",
         "용산", "목동", "봉천")
# Flat ground, wooded slopes, the light and the dark side of a slope, water and its edge.
THEMES = {
    "light": {"flat": (229, 234, 236), "wood": (150, 184, 156), "sun": (252, 254, 250), "shade": (72, 104, 96),
              "water": (146, 194, 224), "shore": (94, 152, 194), "depth": 0.78},
    "dark": {"flat": (36, 49, 60), "wood": (31, 66, 60), "sun": (138, 176, 176), "shade": (6, 14, 18),
             "water": (15, 74, 112), "shore": (52, 138, 184), "depth": 0.85},
}


def heights(folder):
    tiles = {(int(t["west"]), round(t["north"])): t for t in json.loads((folder / "manifest.json").read_text("utf-8"))["tiles"]}
    parts = []
    for west in range(math.floor(WEST), math.ceil(EAST)):
        tile = tiles[(west, 38)]
        parts.append(np.memmap(folder / tile["file"], dtype="<f4", mode="r", shape=(tile["height"], tile["width"]))[:, :3600])
    whole = np.concatenate(parts, axis=1)
    west = math.floor(WEST)
    piece = whole[round((38 - NORTH) * 3600):round((38 - SOUTH) * 3600), round((WEST - west) * 3600):round((EAST - west) * 3600)]
    return np.where(np.isfinite(piece) & (piece > -100), piece, 0).astype("f4")


def water(z):
    """The sea and the river: flat and low, joined to the sea or to the river's mouth. The river climbs slowly to the east."""
    flat = ndimage.maximum_filter(z, 5) - ndimage.minimum_filter(z, 5) <= 0.02
    names, _ = ndimage.label(flat & (z < 1.5))
    sizes = np.bincount(names.ravel())
    sizes[0] = 0
    sea = ndimage.binary_dilation(sizes[names] > 1500, iterations=2)
    # The level of the river at each step east: the low ground round its bed, never above a place further upstream.
    lon = np.linspace(WEST, EAST, z.shape[1])
    lat = np.linspace(NORTH, SOUTH, z.shape[0])[:, None]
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


def fitted(field, order=1):
    return ndimage.zoom(field, (HEIGHT / field.shape[0], WIDTH / field.shape[1]), order=order)[:HEIGHT, :WIDTH]


def land(z, wet, theme):
    colour = {key: np.array(value, "f4") for key, value in THEMES[theme].items() if key != "depth"}
    # Metres to the pixel in the drawing, and the slopes two and a half times as steep as they are.
    step = (NORTH - SOUTH) * 111200 / HEIGHT
    down, right = np.gradient(ndimage.gaussian_filter(z, 0.6) * 2.5 / step)
    light = (-right * -0.55 + down * -0.55 * -1 + 0.63) / np.sqrt(right ** 2 + down ** 2 + 1)
    tilt = np.clip((light - 0.63) / 0.42, -1, 1)[..., None] * THEMES[theme]["depth"]
    rise = ndimage.gaussian_filter(ndimage.maximum_filter(z, 9) - ndimage.minimum_filter(z, 9), 2.2)
    wood = np.clip((rise - 24) / 46, 0, 1)[..., None]
    picture = colour["flat"] * (1 - wood) + colour["wood"] * wood
    picture = np.where(tilt > 0, picture + (colour["sun"] - picture) * tilt * 0.7, picture + (colour["shade"] - picture) * -tilt)
    edge = np.clip(ndimage.gaussian_filter(wet, 1.1) * 4 * (1 - wet), 0, 1)[..., None]
    wet = np.clip(wet, 0, 1)[..., None]
    picture = picture * (1 - wet) + colour["water"] * wet
    return picture * (1 - edge * 0.55) + colour["shore"] * edge * 0.55


def english_names():
    """The names the shelf of flying places uses, read from its table without starting the program."""
    source = (ROOT / "solutions/aam/flight_simulation/mission/vertiport_sites.py").read_text("utf-8")
    table = next(node for node in ast.parse(source).body
                 if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) == "ENGLISH")
    return ast.literal_eval(table.value)


def boxes(point, letters, wide):
    """Where the name of a vertiport may stand: right, left, above, below, on a drawing `wide` pixels across."""
    x, y, half, up, off = point[0] * wide, point[1] * wide * HEIGHT / WIDTH, letters / 2 + 5, 9.5, 7
    return {"e": (x + off, y - up, x + off + 2 * half, y + up), "w": (x - off - 2 * half, y - up, x - off, y + up),
            "n": (x - half, y - off - 2 * up, x + half, y - off), "s": (x - half, y + off, x + half, y + off + 2 * up)}


def placed(points, lengths):
    """The side each name stands on, and the narrowest step of the page that has room for it (4: none has)."""
    def over(a, b):
        return min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])

    def free(name, side, wide, others):
        mine = boxes(points[name], lengths[name], wide)[side]
        tall = wide * HEIGHT / WIDTH
        marks = [(x * wide - 5, y * tall - 5, x * wide + 5, y * tall + 5) for key, (x, y) in points.items() if key != name]
        return mine[2] < wide - 6 and mine[0] > 0 and not any(over(mine, mark) for mark in marks) and not any(
            over(mine, boxes(points[key], lengths[key], wide)[other]) for key, other in others.items())

    sides, steps = {}, {}
    for number, wide in enumerate(STEPS):
        for name in FIRST:
            if name in sides or name not in points:
                continue
            # A name put on an earlier step keeps its side on the wider ones, where there is more room round it.
            side = next((side for side in "ewns" if all(free(name, side, later, sides) for later in STEPS[number:])), None)
            if side:
                sides[name], steps[name] = side, number
    return sides, steps


def main():
    options = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    options.add_argument("--terrain", type=Path, default=ROOT / "data/workspace/terrain/conditioned_urban_riverside_20260921/package")
    options.add_argument("--network", type=Path, default=ROOT / "data/simulation/examples/seoul_uam")
    options = options.parse_args()
    z = heights(options.terrain)
    wet = fitted(ndimage.gaussian_filter(water(z).astype("f4"), 1.2))
    small = fitted(ndimage.gaussian_filter(z, 1.0))
    for theme in THEMES:
        picture = Image.fromarray(np.clip(land(small, wet, theme), 0, 255).astype("uint8"))
        path = ART / f"operations_map_{theme}.webp"
        picture.save(path, "WEBP", quality=74, method=6)
        print(path.name, picture.size, path.stat().st_size, "bytes")

    network = {name: json.loads((options.network / f"{name}.json").read_text("utf-8")) for name in ("vertiports", "routes")}

    def at(item):
        return ((item["longitude"] - WEST) / (EAST - WEST), (NORTH - item["latitude"]) / (NORTH - SOUTH))

    ports = [port for port in network["vertiports"]["vertiports"] if 0 < at(port)[0] < 1 and 0 < at(port)[1] < 1]
    points = {item["id"]: at(item) for item in [*network["routes"]["nodes"], *network["vertiports"]["vertiports"]]}

    def end(name):
        # A leg that begins or ends on a deck names it (fato:VP015:F1): in the drawing that is the vertiport.
        return name.split(":")[1] if name.startswith("fato:") else name

    legs = sorted({tuple(sorted((end(link["from"]), end(link["to"])))) for link in network["routes"]["links"]
                   if end(link["from"]) in points and end(link["to"]) in points})
    inside = [leg for leg in legs if all(0 < value < 1 for end in leg for value in points[end])]
    path = "".join(f"M{points[a][0] * WIDTH:.1f} {points[a][1] * HEIGHT:.1f}L{points[b][0] * WIDTH:.1f} {points[b][1] * HEIGHT:.1f}"
                   for a, b in inside)
    svg = ART / "operations_routes.svg"
    svg.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {WIDTH} {HEIGHT}" fill="none" stroke-linecap="round" '
        f'preserveAspectRatio="none">\n<path stroke="#000" stroke-width="1.5" vector-effect="non-scaling-stroke" d="{path}"/>\n</svg>\n', encoding="utf-8", newline="\n")
    print(svg.name, len(inside), "legs", svg.stat().st_size, "bytes")
    english = english_names()
    where = {port["name"]: at(port) for port in ports}
    letters = ImageFont.truetype("malgunbd.ttf", 12)
    sides, steps = placed(where, {name: max(letters.getlength(name), letters.getlength(english[name])) for name in where})
    rows = [json.dumps({"ko": name, "en": english[name], "x": round(x * 100, 2), "y": round(y * 100, 2),
                        "side": sides.get(name, "e"), "step": steps.get(name, 4)}, ensure_ascii=False)
            for name, (x, y) in where.items()]
    PORTS.write_text(
        "// Written by tools/visual_assets/render_operations_map.py: the vertiports of the example network in the drawing.\n"
        "// Per cent from the left and from the top, the side the name stands on, and the step of width that shows it\n"
        "// (operations_map.css: 0 always, 4 never).\n"
        "export const PORTS=Object.freeze([\n" + "".join(f"  {row},\n" for row in rows) + "]);\n", encoding="utf-8", newline="\n")
    print(PORTS.name, len(rows), "vertiports, names by step", [sum(step <= n for step in steps.values()) for n in range(4)])


if __name__ == "__main__":
    main()
