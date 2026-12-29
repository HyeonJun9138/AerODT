"""Derive ground-level road widths in the same WGS84 frame as the street lighting."""
import argparse
import hashlib
import json
import math
from pathlib import Path

from build_street_lights import DEST, RANKS, REGIONS, SOURCE, Grid, road_segments, road_type


def stone_samples(dest):
    """Single channel of the existing CC0 asphalt material for the shared map."""
    from PIL import Image

    origin = DEST.parent / "urban_photography" / "road_detail.webp"
    with Image.open(origin) as texture:
        values = texture.getchannel("R").resize((256, 256), Image.Resampling.LANCZOS).tobytes()
    (dest / "road_stone.bin").write_bytes(values)
    return {"input": origin.name, "license": "CC0", "source": "https://polyhaven.com/a/asphalt_04",
            "sha256": hashlib.sha256(values).hexdigest()}


def pavement(tags):
    # Absence of a surface tag is common on Seoul city streets. Respect explicit
    # surfaces, private access, buried roads and short cuts under buildings.
    road = road_type(tags, lighting=False)
    if road is None or tags.get("surface") not in (None, "paved", "asphalt", "concrete"):
        return None
    if tags.get("layer", "0").startswith("-") or tags.get("indoor") == "yes":
        return None
    try:
        width = float(tags.get("width", "").strip().removesuffix("m"))
    except ValueError:
        width = 0
    if not math.isfinite(width) or not 2 <= width <= 42:
        width = road.lanes * (2.8, 2.95, 3.15, 3.42)[road.rank] + (.5, .55, .72, 1.)[road.rank]
        if not road.rank and "lanes" not in tags:
            width = 3.8 if road.one_way or tags.get("highway") == "living_street" else 5.2
    return road, round(width * 4)


def build(pbf, dest=DEST):
    import osmium as osm

    grid = Grid(*REGIONS["capital"])
    ways = (osm.FileProcessor(str(pbf)).with_locations()
            .with_filter(osm.filter.EntityFilter(osm.osm.WAY))
            .with_filter(osm.filter.TagFilter(*[("highway", v) for v in RANKS])))
    for way in ways:
        if len(way.nodes) < 2 or not way.nodes[0].location.valid():
            continue
        if abs(way.nodes[0].lon - grid.lon) > .58 or abs(way.nodes[0].lat - grid.lat) > .29:
            continue
        profile = pavement(way.tags)
        if not profile or any(not n.location.valid() for n in way.nodes):
            continue
        road, width = profile
        path = [grid.frame.local(n.lon, n.lat) for n in way.nodes]
        for x, y, ex, ey, at, flags in road_segments(path, road):
            grid.add_line(x, y, ex, ey, at, flags | (width << 8))
    dest.mkdir(parents=True, exist_ok=True)
    with pbf.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    meta = {
        "attribution": "© OpenStreetMap contributors, via Geofabrik",
        "copyright": "https://www.openstreetmap.org/copyright",
        "license": "https://opendatacommons.org/licenses/odbl/1-0/",
        "input": SOURCE + pbf.name, "input_sha256": digest,
        "description": "Mapped carriageways. Widths estimated from lanes or road class where missing.",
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
