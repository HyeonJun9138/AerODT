"""The map data drawn over the photograph of the same ground (photo_mosaic.py), to see where they agree: road centre
lines by class, separately mapped sidewalks and crossings, pedestrian areas and islands, buildings, trees.

    python -I overlay_check.py <mosaic png> <osm json> <output png> [--crop west,south,east,north (lon/lat)] [--scale s]
"""
import argparse
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import forward  # noqa: E402

ROAD = {"motorway": (255, 40, 40), "trunk": (255, 40, 40), "primary": (255, 60, 60), "secondary": (255, 150, 40), "tertiary": (255, 220, 40),
        "busway": (255, 0, 200), "residential": (240, 240, 240), "service": (180, 180, 180), "unclassified": (220, 220, 220)}


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("mosaic", type=Path)
    cli.add_argument("osm", type=Path)
    cli.add_argument("output", type=Path)
    cli.add_argument("--crop")
    cli.add_argument("--scale", type=float, default=1.0)
    args = cli.parse_args()
    meta = json.loads(args.mosaic.with_suffix(".json").read_text(encoding="utf-8"))
    west, south, east, north = meta["mercator_bounds"]
    image = Image.open(args.mosaic).convert("RGB")
    width, height = image.size
    if args.crop:
        lon0, lat0, lon1, lat1 = map(float, args.crop.split(","))
        (x0, y0), (x1, y1) = forward(lon0, lat0), forward(lon1, lat1)
        box = (int((x0 - west) / (east - west) * width), int((north - y1) / (north - south) * height),
               int((x1 - west) / (east - west) * width), int((north - y0) / (north - south) * height))
        image = image.crop(box)
        west, east = west + box[0] / width * (east - west), west + box[2] / width * (east - west)
        north, south = north - box[1] / height * (north - south), north - box[3] / height * (north - south)
        width, height = image.size
    if args.scale != 1:
        image = image.resize((int(width * args.scale), int(height * args.scale)), Image.LANCZOS)
        width, height = image.size
    draw = ImageDraw.Draw(image, "RGBA")

    def px(lon, lat):
        x, y = forward(lon, lat)
        return (x - west) / (east - west) * width, (north - y) / (north - south) * height
    data = json.loads(args.osm.read_text(encoding="utf-8"))
    line = max(1, int(2 * args.scale))
    for area in data["areas"]:
        t = area["tags"]
        color = None
        if "building" in t:
            color = (255, 255, 255, 110)
        elif t.get("highway") in ("pedestrian", "footway") or t.get("place") == "square":
            color = (255, 255, 0, 220)
        elif "area:highway" in t:
            color = (0, 255, 255, 220)
        elif t.get("landuse") == "grass" or t.get("leisure") in ("garden", "park"):
            color = (60, 255, 60, 200)
        elif t.get("natural") == "water":
            color = (60, 120, 255, 220)
        if color:
            for polygon in area["polygons"]:
                for ring in polygon:
                    draw.line([px(*c) for c in ring], fill=color, width=line)
    for way in data["lines"]:
        t = way["tags"]
        hw = t.get("highway")
        if hw is None:
            continue
        base = hw.replace("_link", "")
        if base in ROAD:
            color = (*ROAD[base], 230)
        elif t.get("footway") == "sidewalk":
            color = (0, 230, 255, 230)
        elif t.get("footway") == "crossing":
            color = (255, 0, 255, 255)
        elif hw in ("footway", "path", "pedestrian", "steps", "cycleway"):
            color = (150, 255, 150, 160)
        else:
            continue
        draw.line([px(*c) for c in way["coords"]], fill=color, width=line + (1 if base in ROAD else 0))
    for point in data["points"]:
        t = point["tags"]
        x, y = px(*point["at"])
        r = 3 * args.scale + 1
        if t.get("natural") == "tree":
            draw.ellipse((x - r, y - r, x + r, y + r), outline=(0, 255, 0, 255), width=line)
        elif t.get("highway") == "crossing":
            draw.rectangle((x - r, y - r, x + r, y + r), outline=(255, 0, 255, 255), width=line)
        elif t.get("highway") == "traffic_signals":
            draw.ellipse((x - r, y - r, x + r, y + r), fill=(255, 80, 0, 255))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    image.save(args.output, quality=90)
    print(args.output.name, image.size)


if __name__ == "__main__":
    main()
