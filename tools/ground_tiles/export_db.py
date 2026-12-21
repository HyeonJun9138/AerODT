"""The ground database of a place, all its layers (from the rules and from the photograph), written out as GeoJSON in
WGS84 next to the working pickle, with a summary of what each layer holds and where it came from.

    python -I export_db.py <ground_local.pkl>
"""
import json
import pickle
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import mapping

sys.path.insert(0, str(Path(__file__).resolve().parent))
from webmercator import R, Place  # noqa: E402


def main(path):
    path = Path(path)
    db = pickle.loads(path.read_bytes())
    place = Place(*db["origin"])

    def wgs84(coords):
        mx = place.x + coords[:, 0] / place.scale
        my = place.y + coords[:, 1] / place.scale
        return np.column_stack([np.degrees(mx / R), np.degrees(2 * np.arctan(np.exp(my / R)) - np.pi / 2)])

    summary = {"origin": db["origin"], "half_m": db["half"], "rules_version": db.get("rules"), "canopy": db.get("canopy"), "layers": {}}
    for layer, items in db["layers"].items():
        features = []
        for geom, props in items:
            clean = {k: (v if isinstance(v, (str, int, float, bool)) or v is None else str(v)) for k, v in props.items()}
            features.append({"type": "Feature", "properties": clean, "geometry": mapping(shapely.transform(geom, wgs84))})
        (path.parent / f"{layer}.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False), encoding="utf-8")
        classes = Counter(p.get("cls") for _, p in items)
        sources = Counter(p.get("source") for _, p in items)
        area = sum(g.area for g, _ in items if g.geom_type in ("Polygon", "MultiPolygon"))
        summary["layers"][layer] = {"features": len(items), "area_m2": round(area), "classes": dict(classes.most_common()), "sources": dict(sources.most_common())}
    roads = db["roads"]
    summary["roads"] = {"segments": len(roads), "km": round(sum(r["line"].length for r in roads) / 1000, 2),
                        "with_osm_lanes": sum(1 for r in roads if r["width_source"] != "rule"),
                        "classes": dict(Counter(r["class"] for r in roads).most_common())}
    (path.parent / "db.json").write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: v["features"] for k, v in summary["layers"].items()}, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1])
