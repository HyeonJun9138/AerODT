"""Ground tiles, step 1 (tools/ground_tiles/README.md). Everything OpenStreetMap holds for drawing the ground of one place, in one pass of the local extract:
lines (roads, footways, rail, streams, barriers), areas (closed ways and multipolygons: buildings, plazas,
parks, water, parking, land use) and points (crossings, signals, trees, subway entrances, fountains).

    python -I osm_extract.py <pbf> <west> <south> <east> <north> <output json>
    python -I osm_extract.py <pbf> --many <places json> <output folder>

With --many, one pass serves several places: the places file maps each place id to {"bbox": [w, s, e, n]} and each
place is written to <output folder>/osm_<id>.json.
"""
import json
import sys

from pathlib import Path

sys.path.insert(0, str((Path(__file__).resolve().parents[2] / 'project_support') / "environment/road_extract"))
import osmium  # noqa: E402

LINE_KEYS = ("highway", "railway", "waterway", "barrier", "man_made", "natural", "footway", "area:highway", "leisure")
AREA_KEYS = ("building", "landuse", "leisure", "natural", "amenity", "highway", "area:highway", "place", "man_made",
             "water", "waterway", "tourism", "historic", "surface", "building:part", "parking", "railway", "landcover")
POINT_KEYS = ("highway", "natural", "railway", "amenity", "man_made", "barrier", "crossing", "entrance", "public_transport")


def extract(pbf, boxes):
    """boxes: {name: (west, south, east, north)} -> {name: {"bbox", "lines", "areas", "points"}}"""
    found = {name: {"bbox": list(b), "lines": [], "areas": [], "points": []} for name, b in boxes.items()}

    def near(box, lon, lat, margin=0.002):
        west, south, east, north = box
        return west - margin <= lon <= east + margin and south - margin <= lat <= north + margin

    def where(coords, margin=0.002):
        return [name for name, b in boxes.items() if any(near(b, *c, margin) for c in coords)]

    for obj in osmium.FileProcessor(pbf).with_locations().with_areas():
        if isinstance(obj, osmium.osm.Node):
            if obj.location.valid() and any(k in obj.tags for k in POINT_KEYS):
                for name in where([(obj.location.lon, obj.location.lat)], 0):
                    found[name]["points"].append({"id": obj.id, "at": [obj.location.lon, obj.location.lat], "tags": dict(obj.tags)})
        elif isinstance(obj, osmium.osm.Way):
            if not any(k in obj.tags for k in LINE_KEYS):
                continue
            coords = [(n.location.lon, n.location.lat) for n in obj.nodes if n.location.valid()]
            if len(coords) < 2:
                continue
            names = where(coords)
            if names:
                item = {"id": obj.id, "nodes": [n.ref for n in obj.nodes if n.location.valid()], "coords": coords, "tags": dict(obj.tags)}
                for name in names:
                    found[name]["lines"].append(item)
        elif isinstance(obj, osmium.osm.Area):
            if not any(k in obj.tags for k in AREA_KEYS):
                continue
            polygons = []
            for outer in obj.outer_rings():
                ring = [(n.lon, n.lat) for n in outer]
                holes = [[(n.lon, n.lat) for n in inner] for inner in obj.inner_rings(outer)]
                polygons.append([ring, *holes])
            names = where([c for poly in polygons for c in poly[0]])
            if names:
                item = {"id": obj.orig_id(), "from_way": obj.from_way(), "polygons": polygons, "tags": dict(obj.tags)}
                for name in names:
                    found[name]["areas"].append(item)
    return found


if __name__ == "__main__":
    if sys.argv[2] == "--many":
        places = json.loads(Path(sys.argv[3]).read_text(encoding="utf-8"))
        folder = Path(sys.argv[4]); folder.mkdir(parents=True, exist_ok=True)
        found = extract(sys.argv[1], {k: tuple(v["bbox"]) for k, v in places.items()})
        for name, data in found.items():
            json.dump(data, open(folder / f"osm_{name}.json", "w", encoding="utf-8"), ensure_ascii=False)
            print(name, len(data["lines"]), "lines", len(data["areas"]), "areas", len(data["points"]), "points")
    else:
        pbf, west, south, east, north, out = sys.argv[1], *map(float, sys.argv[2:6]), sys.argv[6]
        data = extract(pbf, {"place": (west, south, east, north)})["place"]
        json.dump(data, open(out, "w", encoding="utf-8"), ensure_ascii=False)
        print(len(data["lines"]), "lines", len(data["areas"]), "areas", len(data["points"]), "points")
