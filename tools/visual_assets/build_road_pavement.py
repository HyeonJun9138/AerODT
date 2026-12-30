"""Derive ground-level road widths in the same WGS84 frame as the street lighting."""
import argparse
import hashlib
import json
import math
from dataclasses import replace
from pathlib import Path

from build_street_lights import DEST, RANKS, REGIONS, SOURCE, Grid, road_segments, road_type
import jamsil_roads

# A carriageway may be a separate mapped busway. Small access roads are
# common around the airports, stations and apartment complexes.
PAVED_CLASSES = frozenset(RANKS) | {"service", "busway"}
LANE_WIDTH = {"motorway": 3.5, "trunk": 3.3, "primary": 3.3, "secondary": 3.2, "tertiary": 3.1,
              "unclassified": 2.9, "residential": 2.9, "living_street": 2.8, "service": 3., "busway": 3.3}
DEFAULT_LANES = {"motorway": (6, 3), "trunk": (4, 3), "primary": (4, 3), "secondary": (4, 2), "tertiary": (2, 2),
                 "unclassified": (2, 1), "residential": (2, 1), "living_street": (1, 1), "service": (1, 1), "busway": (2, 1)}
ACCESS_WIDTH = {"parking_aisle": 5.5, "alley": 3., "driveway": 3.5}


def stone_samples(dest):
    """Single channel of the existing CC0 asphalt material for the shared map."""
    from PIL import Image

    origin = DEST.parent / "urban_photography" / "road_detail.webp"
    with Image.open(origin) as texture:
        values = texture.getchannel("R").resize((256, 256), Image.Resampling.LANCZOS).tobytes()
    (dest / "road_stone.bin").write_bytes(values)
    return {"input": origin.name, "license": "CC0", "source": "https://polyhaven.com/a/asphalt_04",
            "sha256": hashlib.sha256(values).hexdigest()}


def _metres(value):
    try:
        width = float((value or "").strip().removesuffix("m"))
        return width if math.isfinite(width) and 2 <= width <= 42 else None
    except ValueError:
        return None


def _lanes(tags, base, link, one):
    total = tags.get("lanes", "")
    if total.isdigit() and 1 <= int(total) <= 10:
        return int(total)
    forward, backward = tags.get("lanes:forward", ""), tags.get("lanes:backward", "")
    if forward.isdigit() and backward.isdigit() and 1 <= int(forward) + int(backward) <= 10:
        return int(forward) + int(backward)
    return 1 if link else DEFAULT_LANES[base][one]


def pavement(tags):
    """Return the mapped road and its full paved width in quarter metres."""
    highway = tags.get("highway")
    if highway not in PAVED_CLASSES or tags.get("surface") not in (None, "paved", "asphalt", "concrete", "concrete:lanes"):
        return None
    if (tags.get("indoor") == "yes" or tags.get("parking") in ("underground", "multi-storey")
            or tags.get("access") in ("military", "permit", "emergency")
            or tags.get("motor_vehicle") in ("no", "private") or tags.get("vehicle") in ("no", "private")
            or tags.get("service") in ("emergency_access", "driving_learning", "building_passage", "slipway")):
        return None
    # Reuse the lighting builder's tunnel, access and bridge rules. Only
    # the pavement layer uses these two additional road classes.
    aligned = tags
    if highway in ("service", "busway"):
        aligned = dict(tags, highway="residential" if highway == "service" else "tertiary")
    road = road_type(aligned, lighting=False)
    if road is None:
        return None
    base = highway.removesuffix("_link")
    link = highway != base
    try:
        layer = int(tags.get("layer", "0"))
    except ValueError:
        layer = 0
    if layer < 0:
        return None
    elevated = road.bridge or (layer > 0 and tags.get("embankment") != "yes")
    one = road.one_way or (tags.get("oneway") is None and (link or tags.get("junction") in ("roundabout", "circular")))
    lanes = _lanes(tags, base, link, one)
    road = replace(road, lanes=lanes, one_way=one, bridge=elevated)
    width = _metres(tags.get("width:carriageway")) or _metres(tags.get("width")) or _metres(tags.get("est_width"))
    if width is None:
        if base == "service" and "lanes" not in tags:
            width = ACCESS_WIDTH.get(tags.get("service"), 4.)
        elif not road.rank and "lanes" not in tags:
            width = 3.8 if one or base == "living_street" else 5.2
        else:
            gutter = .5 if base == "motorway" else .3 if road.rank else .2
            width = lanes * LANE_WIDTH[base] + gutter * 2
    return road, round(width * 4)


def build(pbf, dest=DEST):
    import osmium as osm

    grid = Grid(*REGIONS["capital"])
    ways = (osm.FileProcessor(str(pbf)).with_locations()
            .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
            .with_filter(osm.filter.TagFilter(*[("highway", v) for v in sorted(PAVED_CLASSES)])))
    for way in ways:
        if len(way.nodes) < 2 or not way.nodes[0].location.valid():
            continue
        if abs(way.nodes[0].lon - grid.lon) > .58 or abs(way.nodes[0].lat - grid.lat) > .29:
            continue
        if way.id == jamsil_roads.REALIGNED:
            continue
        profile = pavement(way.tags)
        if not profile or any(not n.location.valid() for n in way.nodes):
            continue
        road, width = profile
        path = [grid.frame.local(n.lon, n.lat) for n in way.nodes]
        for x, y, ex, ey, at, flags in road_segments(path, road):
            grid.add_line(x, y, ex, ey, at, flags | (width << 8))
    for street in jamsil_roads.STREETS:
        for x, y, ex, ey, at, flags in street.lines(grid.frame):
            grid.add_line(x, y, ex, ey, at, flags | (round(street.width*4) << 8))
    dest.mkdir(parents=True, exist_ok=True)
    with pbf.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    meta = {
        "attribution": "© OpenStreetMap contributors, via Geofabrik",
        "copyright": "https://www.openstreetmap.org/copyright",
        "license": "https://opendatacommons.org/licenses/odbl/1-0/",
        "input": SOURCE + pbf.name, "input_sha256": digest,
        "description": "Mapped carriageways. Widths estimated from lanes or road class where missing. "
                       "Jamsil includes visual estimates of the stadium approaches and Tancheondong-ro during construction.",
        "capital": grid.write_lines(dest / "capital_pavement.bin"),
        "stone": stone_samples(dest),
    }
    (dest / "pavement_sources.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    return meta


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("pbf", type=Path)
    cli.add_argument("--dest", type=Path, default=DEST)
    print(build(**vars(cli.parse_args()))["capital"])
