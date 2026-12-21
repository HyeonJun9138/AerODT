"""The woods of a region from the local OpenStreetMap extract (natural=wood or scrub, landuse=forest), as GeoJSON in
WGS84, for hill_canopy.py: the mountains round the drone places (남산, 북악산, 인왕산, 아차산 ...).

    python -I forest_extract.py <pbf> <west> <south> <east> <north> <out geojson>
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str((Path(__file__).resolve().parents[2] / 'project_support') / "environment/road_extract"))
import osmium  # noqa: E402

pbf, west, south, east, north, out = sys.argv[1], *map(float, sys.argv[2:6]), sys.argv[6]
features = []
for obj in osmium.FileProcessor(pbf).with_areas():
    if not isinstance(obj, osmium.osm.Area):
        continue
    tags = obj.tags
    if not (tags.get("natural") in ("wood", "scrub") or tags.get("landuse") == "forest"):
        continue
    polygons = []
    for outer in obj.outer_rings():
        ring = [(n.lon, n.lat) for n in outer]
        if not any(west <= x <= east and south <= y <= north for x, y in ring):
            continue
        polygons.append([ring, *[[(n.lon, n.lat) for n in inner] for inner in obj.inner_rings(outer)]])
    if polygons:
        features.append({"type": "Feature", "properties": {"id": obj.orig_id(), "natural": tags.get("natural"), "landuse": tags.get("landuse")},
                         "geometry": {"type": "MultiPolygon", "coordinates": polygons}})
json.dump({"type": "FeatureCollection", "features": features}, open(out, "w", encoding="utf-8"))
print(len(features), "woods")
