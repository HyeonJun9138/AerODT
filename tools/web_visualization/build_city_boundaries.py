"""Build the small, offline city-name display asset (Shapely 2.1.2, build only).

The downloaded full boundary file stays outside source control. This tool reads
data, dissolves dong/gu boundaries and writes only the city display derivative.
"""
import argparse
import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path

from shapely import make_valid
from shapely.geometry import mapping, shape
from shapely.ops import unary_union

SOURCE_URL = "https://raw.githubusercontent.com/vuski/admdongkor/7360288277dfd12d74e54b959c59bdd66f852e3a/ver20260701/HangJeongDong_ver20260701.geojson"
SOURCE_SHA256 = "c01ef44a0eb00978662ba7a6240ccb1da287fb52abd85104a1758969d391132f"
ATTRIBUTION = "통계청 통계지리정보서비스(SGIS) 공공누리 제1유형 행정동 경계 / 가공 vuski/admdongkor (CC BY 4.0) / AeroDT 시, 군 통합 및 표시용 단순화"


def city_name(properties):
    district, province = properties["sggnm"], properties["sidonm"]
    # Keep counties; ordinary cities may contain several administrative gu.
    match = re.match(r"^(.+?[시군])", district)
    if match:
        return match[1]
    if province.endswith("시"):
        return province
    raise ValueError(f"Unrecognized municipality: {province} {district}")


def rounded(value):
    if isinstance(value, (tuple, list)):
        return [rounded(item) for item in value]
    return round(value, 6) if isinstance(value, float) else value


def build(source, output):
    content = source.read_bytes()
    if hashlib.sha256(content).hexdigest() != SOURCE_SHA256:
        raise ValueError("Source differs from the reviewed boundary release")
    groups = defaultdict(list)
    for feature in json.loads(content)["features"]:
        properties = feature["properties"]
        groups[(properties["sidonm"], city_name(properties))].append(make_valid(shape(feature["geometry"])))
    features = []
    for (province, name), parts in sorted(groups.items()):
        geometry = unary_union(parts).simplify(0.0001, preserve_topology=True)
        if geometry.geom_type not in ("Polygon", "MultiPolygon") or not geometry.is_valid:
            raise ValueError(f"Invalid city geometry: {province} {name}")
        geojson = mapping(geometry)
        geojson["coordinates"] = rounded(geojson["coordinates"])
        features.append({"type": "Feature", "properties": {"id": f"{province}/{name}", "name": name,
                         "province": province}, "geometry": geojson})
    document = {"type": "FeatureCollection", "schema_version": 1,
                "source": {"date": "2026-07-01", "url": SOURCE_URL, "sha256": SOURCE_SHA256,
                           "attribution": ATTRIBUTION, "license": "CC-BY-4.0; upstream KOGL Type 1",
                           "simplification_degrees": 0.0001}, "features": features}
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{len(features)} municipalities, {output.stat().st_size:,} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.source, args.output)
