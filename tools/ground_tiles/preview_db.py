"""The ground database drawn in flat class colours on the grid of a photograph mosaic (photo_mosaic.py), alone and
half over the photograph, to check it by eye: where the carriageway, sidewalks, plazas, green and markings fall.

    python -I preview_db.py <ground_local.pkl> <mosaic png> <output prefix> [--crop lon0,lat0,lon1,lat1] [--scale s]
Writes <prefix>_db.png and <prefix>_over.jpg.
"""
import argparse
import json
import pickle
import sys
from pathlib import Path

from PIL import Image, ImageDraw
from shapely.geometry import Point, Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import Place, forward  # noqa: E402

COLORS = {
    "carriageway": (75, 80, 88), "island": (226, 207, 166), "sidewalk": (226, 207, 166), "plaza": (240, 222, 180),
    "pedestrian": (232, 214, 172), "parking": (154, 160, 168), "water": (58, 123, 213), "grass": (166, 211, 107),
    "planting": (106, 176, 76), "wood": (46, 125, 60), "sand": (214, 169, 107), "rock": (150, 140, 130),
    "construction": (190, 150, 100), "palace_ground": (222, 196, 150), "pitch_grass": (120, 190, 90), "pitch_hard": (190, 110, 90),
    "playground": (210, 120, 100), "building": (228, 120, 92), "path": (215, 200, 170),
}
MARK = {"white": (255, 255, 255), "yellow": (242, 194, 0), "blue": (45, 108, 223)}
ORDER = [("surfaces", ("palace_ground",)), ("surfaces", ("wood", "grass", "pitch_grass", "pitch_hard", "playground", "sand", "rock", "construction")),
         ("surfaces", ("planting", "water", "parking")), ("sidewalks", None), ("paths", None), ("surfaces", ("pedestrian", "plaza")),
         ("carriageway", None), ("islands", None), ("buildings", None), ("wear", None), ("crosswalks", None), ("markings", None), ("details", None)]


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("db", type=Path)
    cli.add_argument("mosaic", type=Path)
    cli.add_argument("prefix", type=Path)
    cli.add_argument("--crop")
    cli.add_argument("--scale", type=float, default=1.0)
    args = cli.parse_args()
    db = pickle.loads(args.db.read_bytes())
    place = Place(*db["origin"])
    meta = json.loads(args.mosaic.with_suffix(".json").read_text(encoding="utf-8"))
    west, south, east, north = meta["mercator_bounds"]
    photo = Image.open(args.mosaic).convert("RGB")
    if args.crop:
        lon0, lat0, lon1, lat1 = map(float, args.crop.split(","))
        (x0, y0), (x1, y1) = forward(lon0, lat0), forward(lon1, lat1)
        w, h = photo.size
        boxpx = (int((x0 - west) / (east - west) * w), int((north - y1) / (north - south) * h), int((x1 - west) / (east - west) * w), int((north - y0) / (north - south) * h))
        photo = photo.crop(boxpx)
        west, east = x0, x1
        north, south = y1, y0
    if args.scale != 1:
        photo = photo.resize((int(photo.width * args.scale), int(photo.height * args.scale)), Image.LANCZOS)
    width, height = photo.size
    canvas = Image.new("RGB", (width, height), (185, 180, 170))
    draw = ImageDraw.Draw(canvas)

    def px(coords):
        out = []
        for e, n in coords:
            x, y = place.from_local(e, n)
            out.append(((x - west) / (east - west) * width, (north - y) / (north - south) * height))
        return out

    view = Polygon([place.local(west, south), place.local(east, south), place.local(east, north), place.local(west, north)])

    def fill(geom, color):
        if isinstance(geom, Point):
            return
        for poly in getattr(geom, "geoms", [geom]):
            if not isinstance(poly, Polygon) or not poly.intersects(view):
                continue
            if not poly.interiors:
                draw.polygon(px(poly.exterior.coords), fill=color)
                continue
            # Holes are cut through a mask of this polygon alone, so what lies inside them stays.
            mask = Image.new("L", (width, height), 0)
            ink = ImageDraw.Draw(mask)
            ink.polygon(px(poly.exterior.coords), fill=255)
            for ring in poly.interiors:
                ink.polygon(px(ring.coords), fill=0)
            canvas.paste(color, (0, 0, width, height), mask)
    layers = db["layers"]
    for layer, classes in ORDER:
        for geom, props in layers.get(layer, []):
            cls = props.get("cls")
            if classes and cls not in classes:
                continue
            if layer == "wear":
                color = (60, 64, 70) if cls == "wheel_track" else (88, 92, 98)
            elif layer in ("crosswalks",):
                color = MARK["white"]
            elif layer == "markings":
                color = MARK.get(props.get("color"), (255, 255, 255))
            elif layer == "details":
                color = (40, 40, 40)
            else:
                color = COLORS.get(cls, (200, 0, 200))
            fill(geom, color)
    for geom, props in layers.get("trees", []):
        x, y = px([(geom.x, geom.y)])[0]
        r = props.get("crown_m", 6) / 2 / ((east - west) / width * place.scale)
        draw.ellipse((x - r, y - r, x + r, y + r), outline=(30, 110, 40), width=2)
    args.prefix.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(str(args.prefix) + "_db.png")
    Image.blend(photo, canvas, .55).save(str(args.prefix) + "_over.jpg", quality=90)
    print(args.prefix.name, canvas.size)


if __name__ == "__main__":
    main()
