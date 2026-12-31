"""Build the land of the 3D map of 임무 생성: its shape, its water, its woods, its towns and its streets.

    python tools/visual_assets/build_mission_land.py [--terrain FOLDER]

Written into solutions/aam/flight_simulation/ui/mission/maps, for each area of render_operations_map.py:

    <area>_shade.webp   the light on the slopes, one grey picture as wide as the drawn map
    <area>_forms.webp   four grey pictures of 1200 points across, one under the other with a gap of 4 rows:
                        height (square root of the share of TOP_M), distance to the shore (half is the shore,
                        full is REACH_M inside the water), woods (steep ground), towns (how close the streets are)
    <area>_streets.bin  the wide streets as straight pieces: b"MS01", how many of 4 lanes and more, how many others, then
                        for each piece x0 y0 x1 y1, 0 to 65535 from west to east and from north to south

The heights are the program's own terrain, shore and streets the files of models/visual_assets/environment (OpenStreetMap
contributors, ODbL 1.0; maps/sources.json). No picture of a map provider is used. Needs numpy, scipy and Pillow.
"""

import argparse
import json
import math
import struct
import zlib
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

from render_operations_map import MISSION, MISSION_AREAS, ROOT, fitted, heights

ENVIRONMENT = ROOT / "models/visual_assets/environment"
REGION = {"seoul": "capital", "ulsan": "ulsan"}
WIDE, GAP, TOP_M, REACH_M = 1200, 4, 1200.0, 600.0


def metres(latitude):
    """Metres of a degree east and north (WGS 84)."""
    a = math.radians(latitude)
    return (111412.84 * math.cos(a) - 93.5 * math.cos(3 * a), 111132.92 - 559.82 * math.cos(2 * a) + 1.175 * math.cos(4 * a))


def shores(path):
    """The rings of WTR1 (models/visual_assets/environment/water/readme.md) in degrees."""
    raw = path.read_bytes()
    _, _, _, lon, lat, _, west, south, _, _, rings, size, *_ = struct.unpack("<4sHHddfffffIIIII", raw[:64])
    data, at, x, y, found = zlib.decompress(raw[64:])[:size], 0, 0, 0, []
    east_m, north_m = metres(lat)

    def number():
        nonlocal at
        value = shift = 0
        while True:
            byte = data[at]
            at += 1
            value |= (byte & 127) << shift
            shift += 7
            if byte < 128:
                return value >> 1 ^ -(value & 1)

    for _ in range(rings):
        ring = []
        for _ in range(number()):
            x += number()
            y += number()
            ring.append((lon + (west + x * 0.5) / east_m, lat + (south + y * 0.5) / north_m))
        found.append(ring)
    return found


def streets(path):
    """The pieces of RL01 (visualization/web/road_light_paths.js) in degrees, with their lanes."""
    raw = path.read_bytes()
    columns, rows, count = struct.unpack("<III", raw[4:16])
    lon, lat = struct.unpack("<dd", raw[16:32])
    offsets = np.frombuffer(raw, "<u4", columns * rows + 1, 32)
    pieces = np.frombuffer(raw, "<i2", count * 6, 32 + 4 * (columns * rows + 1)).reshape(-1, 6)
    cell = np.repeat(np.arange(columns * rows), np.diff(offsets))
    x = (cell % columns) * 4096.0 - columns * 2048
    y = (cell // columns) * 4096.0 - rows * 2048
    east_m, north_m = metres(lat)
    ends = np.stack([x + pieces[:, 0] / 4, y + pieces[:, 1] / 4, x + pieces[:, 2] / 4, y + pieces[:, 3] / 4], 1)
    return np.stack([lon + ends[:, 0] / east_m, lat + ends[:, 1] / north_m, lon + ends[:, 2] / east_m, lat + ends[:, 3] / north_m], 1), pieces[:, 5] & 15, (pieces[:, 5] & 32) > 0


def joined(ends, tolerance):
    """Pieces that follow each other made one, where the line stays within `tolerance` of them."""
    key = np.rint(ends / 3).astype(int)
    meet = {}
    for i, (a, b, c, d) in enumerate(key.tolist()):
        meet.setdefault((a, b), []).append((i, 0))
        meet.setdefault((c, d), []).append((i, 1))
    used, lines = np.zeros(len(ends), bool), []
    for i in range(len(ends)):
        if used[i]:
            continue
        used[i] = True
        line = [tuple(ends[i, :2]), tuple(ends[i, 2:])]
        for side in (1, 0):
            here, end = i, side
            while True:
                others = [one for one in meet[tuple(key[here, end * 2:end * 2 + 2].tolist())] if one[0] != here]
                if len(others) != 1 or used[others[0][0]]:
                    break
                here, end = others[0][0], 1 - others[0][1]
                used[here] = True
                point = tuple(ends[here, end * 2:end * 2 + 2])
                line.append(point) if side else line.insert(0, point)
        lines.append(np.array(line))
    out = []
    for line in lines:
        keep, work = {0, len(line) - 1}, [(0, len(line) - 1)]
        while work:
            a, b = work.pop()
            if b - a < 2:
                continue
            way = line[b] - line[a]
            length = math.hypot(*way)
            rest = line[a + 1:b] - line[a]
            off = abs(rest[:, 0] * way[1] - rest[:, 1] * way[0]) / length if length > 1 else np.hypot(rest[:, 0], rest[:, 1])
            far = int(off.argmax())
            if off[far] > tolerance:
                keep.add(a + 1 + far)
                work += [(a, a + 1 + far), (a + 1 + far, b)]
        kept = line[sorted(keep)]
        if np.hypot(*(kept[-1] - kept[0])) + (len(kept) - 2) * 80 > 90:
            out += [(*kept[k], *kept[k + 1]) for k in range(len(kept) - 1)]
    return np.array(out)


def main():
    options = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    options.add_argument("--terrain", type=Path, default=ROOT / "data/workspace/terrain/conditioned_urban_riverside_20260921/package")
    terrain = options.parse_args().terrain
    for name, area in MISSION_AREAS.items():
        z = heights(area.terrain or terrain, area)
        high = round(WIDE * area.height / area.width)
        span = (area.east - area.west, area.north - area.south)

        def spot(points, width, height):
            points = np.asarray(points)
            return np.stack([(points[..., 0] - area.west) / span[0] * width, (area.north - points[..., 1]) / span[1] * height], -1)

        # Light from three sides, so that no slope is only dark.
        fine = fitted(ndimage.gaussian_filter(z, 0.8), area)
        step = span[1] * 111200 / area.height
        down, right = np.gradient(fine * 2.6 / step)
        size = np.sqrt(right ** 2 + down ** 2 + 1)
        light = sum(part * np.clip((-right * x + down * y + s) / size, 0, 1) for part, x, y, s in ((0.62, -0.55, 0.55, 0.63), (0.23, 0.6, 0.35, 0.72), (0.15, -0.2, -0.75, 0.63)))
        shade = np.clip(0.5 + (light - light[fine < 30].mean()) * 1.15, 0, 1)
        Image.fromarray((shade * 255).astype("uint8")).save(MISSION / f"{name}_shade.webp", "WEBP", quality=70, method=6)

        big = (WIDE * 4, high * 4)
        # Water inside a ring that lies in another ring is land again.
        wet = np.zeros(big[::-1], bool)
        for ring in shores(ENVIRONMENT / f"water/water_{REGION[name]}.bin"):
            at = spot(ring, *big)
            low = np.floor(at.min(0)).astype(int) - 1
            top = np.ceil(at.max(0)).astype(int) + 2
            low, top = np.clip(low, 0, big), np.clip(top, 0, big)
            if (top - low < 2).any():
                continue
            piece = Image.new("1", tuple((top - low).tolist()))
            ImageDraw.Draw(piece).polygon([tuple(point) for point in (at - low).tolist()], fill=1)
            wet[low[1]:top[1], low[0]:top[0]] ^= np.asarray(piece)
        per = span[1] * 111200 / big[1]
        shore = (ndimage.distance_transform_edt(wet) - ndimage.distance_transform_edt(~wet)) * per
        small = (high / z.shape[0], WIDE / z.shape[1])
        tall = np.clip(ndimage.zoom(ndimage.gaussian_filter(z, 1.6), small, order=1)[:high, :WIDE], 0, TOP_M)
        rise = ndimage.zoom(ndimage.gaussian_filter(ndimage.maximum_filter(z, 9) - ndimage.minimum_filter(z, 9), 2.2), small, order=1)[:high, :WIDE]
        ends, lanes, one = streets(ENVIRONMENT / f"street_lights/{REGION[name]}_roads.bin")
        town = np.zeros((high, WIDE))
        middle = spot((ends[:, :2] + ends[:, 2:]) / 2, WIDE, high)
        inside = ((middle >= 0) & (middle < (WIDE, high))).all(1)
        far = np.hypot((ends[:, 2] - ends[:, 0]) * 88400, (ends[:, 3] - ends[:, 1]) * 111000)
        np.add.at(town, (middle[inside, 1].astype(int), middle[inside, 0].astype(int)), far[inside])
        town = np.clip(ndimage.gaussian_filter(town, 3.2) / 90, 0, 1)
        planes = [np.sqrt(tall / TOP_M), np.clip(0.5 + ndimage.zoom(shore, 0.25, order=1)[:high, :WIDE] / REACH_M / 2, 0, 1), np.clip((rise - 20) / 46, 0, 1), town]
        sheet = np.concatenate([np.concatenate([plane, np.repeat(plane[-1:], GAP, 0)]) for plane in planes])
        Image.fromarray((sheet * 255).round().astype("uint8")).save(MISSION / f"{name}_forms.webp", "WEBP", quality=88, method=6)

        parts = []
        for chosen in ((lanes >= 4) | one & (lanes >= 3), (lanes >= 2) & (lanes < 4) & ~(one & (lanes >= 3))):
            flat = ends[chosen] * (88400, 111000, 88400, 111000)
            lines = joined(flat, 14.0) / (88400, 111000, 88400, 111000)
            at = np.concatenate([spot(lines[:, :2], 65535, 65535), spot(lines[:, 2:], 65535, 65535)], 1)
            parts.append(np.rint(at[((at >= 0) & (at <= 65535)).all(1)]).astype("<u2"))
        (MISSION / f"{name}_streets.bin").write_bytes(struct.pack("<4sII", b"MS01", len(parts[0]), len(parts[1])) + b"".join(part.tobytes() for part in parts))
        print(name, sheet.shape, "water", round(float(wet.mean()), 3), "top", float(z.max()), "streets", [len(part) for part in parts],
              {path.name: path.stat().st_size for path in sorted(MISSION.glob(name + "_*")) if path.stem.split("_")[1] in ("shade", "forms", "streets")})
    (MISSION / "sources.json").write_text(json.dumps({
        "shore_streets_buildings": {"attribution": "© OpenStreetMap contributors, via Geofabrik", "copyright": "https://www.openstreetmap.org/copyright",
                                    "license": "https://opendatacommons.org/licenses/odbl/1-0/", "derived_from": ["models/visual_assets/environment/water", "models/visual_assets/environment/street_lights"]},
        "heights": {"seoul": "SRTM (public domain)", "ulsan": "FABDEM V1-2, University of Bristol and Fathom, CC BY-NC-SA 4.0"},
        "tools": ["tools/visual_assets/render_operations_map.py", "tools/visual_assets/build_mission_land.py"]}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
