"""The ways between the vertiports as plain lines (places_ways.json, for build_places.py), and what ground they cross.

A way is the straight line of one link of a route network, whichever direction it is flown; a take-off or landing point
counts as its vertiport's place. Several networks are laid together: the one in use and the one that follows it.

Run from the repository root (shapely >= 2.1 for --ground only):
    python tools/visual_assets/places_ways.py --network <routes.json> [--network <routes.json> ...] --vertiports <vertiports.json>
    python tools/visual_assets/places_ways.py --ground <scratch>/osm.pkl
"""
import argparse
import json
import math
import pickle
from collections import Counter
from pathlib import Path

DEST = Path(__file__).with_name("places_ways.json")
HALF = 1500  # metres to each side of a way that a flight looks down on
REGIONS = {"capital": (126.80, 37.54), "ulsan": (129.28, 35.53)}
GROUND = {
    "water": lambda t: t.get("natural") in ("water", "bay") or t.get("waterway") in ("riverbank", "dock"),
    "hill wood": lambda t: t.get("natural") == "wood" or t.get("landuse") == "forest",
    "housing": lambda t: t.get("landuse") == "residential",
    "works": lambda t: t.get("landuse") == "industrial",
    "harbour": lambda t: t.get("landuse") in ("port", "harbour") or t.get("industrial") in ("port", "container_terminal", "shipyard"),
    "shops and offices": lambda t: t.get("landuse") in ("commercial", "retail"),
    "fields": lambda t: t.get("landuse") in ("farmland", "orchard", "farmyard", "greenhouse_horticulture", "meadow", "plant_nursery"),
    "parks": lambda t: t.get("leisure") in ("park", "garden", "nature_reserve"),
    "golf": lambda t: t.get("leisure") == "golf_course",
    "graves": lambda t: t.get("landuse") == "cemetery" or t.get("amenity") == "grave_yard",
    "railway ground": lambda t: t.get("landuse") == "railway" or t.get("railway") in ("depot", "station", "yard"),
    "building sites": lambda t: t.get("landuse") == "construction",
    "airport": lambda t: t.get("aeroway") == "aerodrome",
    "water works": lambda t: t.get("man_made") in ("wastewater_plant", "water_works"),
}
LINES = {
    "river and stream": lambda t: t.get("waterway") in ("river", "stream", "canal"),
    "railway above ground": lambda t: t.get("railway") in ("rail", "subway", "light_rail") and t.get("tunnel", "no") == "no",
    "motorway": lambda t: t.get("highway") in ("motorway", "trunk"),
    "power line": lambda t: t.get("power") == "line",
}


def lines_of(networks, vertiports):
    ports = {v["id"]: (round(v["longitude"], 5), round(v["latitude"], 5)) for v in json.loads(Path(vertiports).read_text(encoding="utf8"))["vertiports"]}
    found = set()
    for path in networks:
        network = json.loads(Path(path).read_text(encoding="utf8"))
        at = {n["id"]: (round(n["longitude"], 5), round(n["latitude"], 5)) for n in network["nodes"]} | ports
        for link in network["links"]:
            a, b = (at.get(k.split(":")[1] if k.startswith("fato:") else k) for k in (link["from"], link["to"]))
            if a and b and a != b:
                found.add(tuple(sorted((a, b))))
    return sorted(found)


def ground_under(ways, cache):
    import numpy as np
    import shapely as sp
    from shapely.geometry import LineString, Polygon

    osm = pickle.loads(Path(cache).read_bytes())
    for name, (lon, lat) in REGIONS.items():
        scale = np.array([111320 * math.cos(math.radians(lat)), 110940])

        def local(points):
            return (np.asarray(points, float) - (lon, lat)) * scale
        own = [w for w in ways if abs(w[0] - lon) < 1]
        lines = [LineString(local([w[:2], w[2:]])) for w in own]
        corridor = sp.union_all([line.buffer(HALF) for line in lines])
        sp.prepare(corridor)
        print(f"{name}: {len(own)} ways, {sum(line.length for line in lines) / 1000:.0f} km, {corridor.area / 1e6:.0f} km2 within {HALF} m")
        area, length, places = Counter(), Counter(), Counter()
        for kind, test in GROUND.items():
            shapes = []
            for _, polygons, tags in osm["areas"]:
                if abs(polygons[0][0][0][0] - lon) > 1 or not test(tags):
                    continue
                for outer, holes in polygons:
                    shape = Polygon(local(outer), [local(h) for h in holes if len(h) > 3])
                    if corridor.intersects(shape):
                        shapes.append(shape if shape.is_valid else shape.buffer(0))
            places[kind] = len(shapes)
            area[kind] = sp.union_all(shapes).intersection(corridor).area / 1e6 if shapes else 0
        for kind, test in LINES.items():
            for _, _, coords, tags in osm["lines"]:
                if abs(coords[0][0] - lon) < 1 and test(tags):
                    line = LineString(local(coords))
                    if corridor.intersects(line):
                        length[kind] += line.intersection(corridor).length / 1000
        for kind, value in area.most_common():
            print(f"  {kind:<22}{value:8.1f} km2 {100 * value / (corridor.area / 1e6):5.1f} %  in {places[kind]} places")
        for kind, value in length.most_common():
            print(f"  {kind:<22}{value:8.0f} km")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--network", type=Path, action="append", default=[], help="routes.json of a network; may be given more than once")
    cli.add_argument("--vertiports", type=Path)
    cli.add_argument("--dest", type=Path, default=DEST)
    cli.add_argument("--ground", type=Path, help="extract of places_osm.py: print what the ways cross")
    args = cli.parse_args()
    if args.network:
        ways = lines_of(args.network, args.vertiports)
        rows = ",\n".join(" " + json.dumps([*a, *b], separators=(",", ":")) for a, b in ways)
        args.dest.write_text("[\n" + rows + "\n]\n", encoding="utf8", newline="\n")
        print(len(ways), "ways")
    if args.ground:
        ground_under(json.loads(args.dest.read_text(encoding="utf8")), args.ground)
