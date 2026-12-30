"""Assemble and publish a bounded geographic study. Network access occurs only on a cache miss."""
from collections import Counter
from contextlib import closing
import gzip
import hashlib
import json
import math
import re
import sqlite3
import xml.etree.ElementTree as ET
from zipfile import ZipFile

import numpy as np
import rasterio
from rasterio.features import rasterize
from rasterio.transform import from_origin
from shapely import make_valid
from shapely.geometry import LineString, Polygon, box, shape
from shapely.ops import polygonize, unary_union

from communication.external.geospatial.radio_geodata import (
    DTM, GEOID, fetch_terrain_window, overture_release, overture_tiles, overture_url, tile_lonlat,
)
from data.terrain.radio_area import AREAS, RadioAreas, atomic_output, is_view_area, validate_custom_area, write_json

GRID_SIZE = 81
ISLAND_GRID_SIZE = 121
DTM_CITATION = "https://doi.org/10.5069/G9BV7DT1"
OSM_CREDIT = "© OpenStreetMap contributors"
ROADS = {"primary", "secondary", "tertiary", "residential", "trunk", "motorway",
         "primary_link", "secondary_link", "tertiary_link", "trunk_link", "motorway_link"}


def native_window(workspace, cache, filename, url, bounds):
    path = cache / filename
    if path.is_file():
        return path
    store = RadioAreas(workspace)
    w, s, e, n = bounds
    for item in store.catalog():
        left, bottom, right, top = item["bounds"]
        if not (item["available"] and left <= w and bottom <= s and right >= e and top >= n):
            continue
        directory = store.directory / "sources" / item["id"]
        if item["id"] not in AREAS:
            directory = directory / bounds_hash(item["bounds"])
        candidate = directory / filename
        if candidate.is_file():
            # Native cropped windows include a two-pixel interpolation halo.
            with atomic_output(path) as temp:
                temp.write_bytes(candidate.read_bytes())
            return path
    data, profile, scales = fetch_terrain_window(url, bounds)
    with atomic_output(path) as temp, rasterio.open(temp, "w", **profile) as dst:
        dst.write(data, 1)
        dst.scales = scales
    return path


def elevations(path, bounds, cols, rows):
    with rasterio.open(path) as ds:
        data = ds.read(1, masked=True).astype(float).filled(np.nan) * ds.scales[0]
        w, s, e, n = bounds
        x, y = np.meshgrid(np.linspace(w, e, cols), np.linspace(n, s, rows))
        inverse = ~ds.transform
        col = inverse.a*x + inverse.b*y + inverse.c
        row = inverse.d*x + inverse.e*y + inverse.f
        # The affine maps pixel corners; interpolation nodes are pixel centres.
        col, row = col - .5, row - .5
        ix, iy = np.floor(col).astype(int), np.floor(row).astype(int)
        if np.any((ix < 0) | (iy < 0) | (ix + 1 >= ds.width) | (iy + 1 >= ds.height)):
            raise ValueError("Source window does not cover the study area")
        fx, fy = col - ix, row - iy
        return ((1-fx)*(1-fy)*data[iy, ix] + fx*(1-fy)*data[iy, ix+1]
                + (1-fx)*fy*data[iy+1, ix] + fx*fy*data[iy+1, ix+1])


def roof_height(tags):
    def number(text, unit=""):
        match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*" + unit, str(text).strip(), re.I)
        if match and 0 < float(match[1]) <= 1000:
            return float(match[1])
        return None

    value = number(tags.get("height"), r"m?")
    if value is not None:
        return value, "tag"
    feet = number(tags.get("height"), r"(?:ft|feet|')")
    if feet is not None:
        return round(feet * .3048, 2), "tag"
    levels = number(tags.get("building:levels"))
    if levels is not None and levels <= 180:
        return round(levels * 3.0, 2), "levels"
    return None, "unknown"


def components(geometry, kind):
    if not geometry.is_empty:
        if geometry.geom_type == kind:
            yield geometry
        elif hasattr(geometry, "geoms"):
            for member in geometry.geoms:
                yield from components(member, kind)


def positions(line):
    return [[round(x, 7), round(y, 7)] for x, y in line.coords]


def osm_features(root, bounds):
    region = box(*bounds)
    nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in root.findall("node")}
    ways = {w.get("id"): w for w in root.findall("way")}
    lines = {key: [nodes[n.get("ref")] for n in way.findall("nd")] for key, way in ways.items()}
    outlines, roads, roofs = [], [], []
    skipped_relations = 0

    def tags(item):
        return {t.get("k"): t.get("v") for t in item.findall("tag")}

    def building(props):
        return (any(props.get(k, "no") != "no" for k in ("building", "building:part"))
                and props.get("location") != "underground")

    def collect(element_id, props, geom):
        height, basis = roof_height(props)
        for poly in components(make_valid(geom).intersection(region), "Polygon"):
            roofs.append((poly, height))
            outlines.append({"id": element_id, "name": props.get("name:ko", props.get("name", "")),
                             "rings": [positions(r) for r in (poly.exterior, *poly.interiors)],
                             "height_m": height, "basis": basis})

    for rel in root.findall("relation"):
        props = tags(rel)
        if props.get("type") != "multipolygon" or not building(props):
            continue
        members = [(m.get("ref"), m.get("role")) for m in rel.findall("member")
                   if m.get("type") == "way" and m.get("role") in ("outer", "inner", "")]
        if not all(k in lines for k, _ in members):
            # The map API also sends parent relations crossing its query extent.
            # A relation touching the actual study area must be resolved fully.
            if any(LineString(lines[k]).intersects(region) for k, _ in members if k in lines):
                raise ValueError(f"Incomplete OSM building relation {rel.get('id')}")
            skipped_relations += 1
            continue
        outer = list(polygonize([lines[k] for k, role in members if role != "inner"]))
        inner = list(polygonize([lines[k] for k, role in members if role == "inner"]))
        if not outer:
            raise ValueError(f"Unclosed OSM building relation {rel.get('id')}")
        collect("relation/" + rel.get("id"), props, unary_union(outer).difference(unary_union(inner)))
    for key, way in ways.items():
        coords, props = lines[key], tags(way)
        if len(coords) < 2:
            continue
        if building(props) and len(coords) >= 4 and coords[0] == coords[-1]:
            collect("way/" + key, props, Polygon(coords))
        if props.get("highway") in ROADS and props.get("tunnel", "no") == "no":
            for line in components(LineString(coords).intersection(region), "LineString"):
                roads.append({"class": props["highway"], "path": positions(line)})
    return outlines, roofs, roads, skipped_relations


def obstacle_grid(roofs, bounds, cols, rows):
    w, s, e, n = bounds
    dx, dy = (e-w)/(cols-1), (n-s)/(rows-1)
    transform = from_origin(w - dx/2, n + dy/2, dx, dy)
    # Obstacles intersecting the half-spacing cell around a node count. Burn
    # taller roofs last and unresolved heights last of all, preserving unknowns.
    ordered = sorted(roofs, key=lambda roof: math.inf if roof[1] is None else roof[1])
    if not ordered:
        # An empty extract gives no evidence about building inventory coverage.
        return [None] * (rows*cols)
    raster = rasterize([(poly, height if height is not None else -1) for poly, height in ordered],
                       out_shape=(rows, cols), transform=transform, fill=0, all_touched=True,
                       dtype="float32")
    return [None if v < 0 else round(float(v), 2) for v in raster.flat]


def kept_overture(cache):
    """The tiles this area was once made of, whatever release they are from: made again, it stays the same."""
    return max(cache.glob("overture_*.zip"), default=None)


def overture_features(cache, bounds):
    import mapbox_vector_tile

    archive = kept_overture(cache)
    if archive is None:
        archive = cache / f"overture_{overture_release()}.zip"
        with atomic_output(archive) as temp, ZipFile(temp, "w") as tiles:
            for theme, x, y, tile in overture_tiles(bounds, archive.stem.removeprefix("overture_")):
                tiles.writestr(f"{theme}/{x}/{y}.mvt.gz", tile)
    release = archive.stem.removeprefix("overture_")
    area = box(*bounds)
    parts, properties, roads = {}, {}, []
    with ZipFile(archive) as tiles:
        for item in tiles.namelist():
            theme, column, filename = item.split("/")
            x, y = int(column), int(filename.split(".")[0])
            w, n = tile_lonlat(x, y)
            e, s = tile_lonlat(x+1, y+1)
            clip = area.intersection(box(w, s, e, n))
            layers = mapbox_vector_tile.decode(gzip.decompress(tiles.read(item)), default_options={
                "y_coord_down": True, "transformer": lambda a, b: tile_lonlat(x+a/4096, y+b/4096)})
            for layer in layers:
                if layer not in ("building", "building_part", "segment"):
                    continue
                if layers[layer]["extent"] != 4096:
                    raise ValueError("Unsupported Overture MVT geometry extent")
                for feature in layers[layer]["features"]:
                    props = feature["properties"]
                    if props.get("is_underground") or (layer == "segment" and
                            (props.get("subtype") != "road" or props.get("class") not in ROADS)):
                        continue
                    geom = make_valid(shape(feature["geometry"])).intersection(clip)
                    if theme == "transportation":
                        for line in components(geom, "LineString"):
                            roads.append({"class": props["class"], "path": positions(line)})
                    elif not geom.is_empty:
                        key = props["id"]
                        parts.setdefault(key, []).extend(components(geom, "Polygon"))
                        properties[key] = props
    outlines = []
    for key, fragments in parts.items():
        props = properties[key]
        height, basis = roof_height({"height": props.get("height"), "building:levels": props.get("num_floors")})
        if basis == "tag" and props.get("@height_source") != "OpenStreetMap":
            basis = "source"
        for poly in components(unary_union(fragments), "Polygon"):
            outlines.append({"id": "overture/"+key, "rings": [positions(r) for r in (poly.exterior, *poly.interiors)],
                             "height_m": height, "basis": basis, "name": props.get("@name", ""),
                             "geometry_source": props.get("@geometry_source"), "height_source": props.get("@height_source")})
    meta = {"provider": "overture", "label": "Overture Maps, buildings/transportation", "url": "https://docs.overturemaps.org/attribution/",
            "attribution": "© OpenStreetMap contributors, Overture Maps Foundation, Qian Shi et al. (2023)",
            "license": "ODbL 1.0", "license_url": "https://opendatacommons.org/licenses/odbl/1-0/",
            "snapshot": {"url": overture_url(release), "version": release, "sha256": hashlib.sha256(archive.read_bytes()).hexdigest()},
            "note": "공개 원본의 건물, 건물 부분과 도로. 건물별 height_source에 원 출처를 보존한다. 층수만 있으면 층당 3 m로 환산한다."}
    return outlines, roads, meta


def cached_osm(cache, bounds):
    raw = gzip.decompress((cache / "map.osm.gz").read_bytes())
    root = ET.fromstring(raw)
    extent = root.find("bounds")
    w, s, e, n = bounds
    if extent is None or not (float(extent.get("minlon")) <= w and float(extent.get("minlat")) <= s
                              and float(extent.get("maxlon")) >= e and float(extent.get("maxlat")) >= n):
        raise ValueError("Cached OSM snapshot does not cover the study area")
    outlines, _, roads, skipped = osm_features(root, bounds)
    snapshot = json.loads((cache / "map.source.json").read_bytes())
    snapshot["sha256"] = hashlib.sha256(raw).hexdigest()
    return outlines, roads, {
        "provider": "osm_snapshot", "label": "OpenStreetMap, 건물 높이", "url": "https://www.openstreetmap.org/copyright",
        "attribution": OSM_CREDIT, "license": "ODbL 1.0",
        "license_url": "https://opendatacommons.org/licenses/odbl/1-0/",
        "snapshot": snapshot, "skipped_outside_relations": skipped,
        "note": "보존된 OSM 높이 태그 우선, 층수만 있으면 층당 3 m로 추정한다."}


def prepare_area(workspace, area_id, name, bounds, *, dem_directory=None, mbtiles_path=None, shared=None):
    """Return an installed grid or synchronously install a selected, bounded study.

    `shared` is the host's workspace: a map view (its id is its extent) fetched once is kept there, so that
    a later workspace takes it from this computer instead of fetching the same ground again.
    """
    store = RadioAreas(workspace)
    if isinstance(area_id, str) and area_id in AREAS:
        if list(bounds) != list(AREAS[area_id][2]):
            raise ValueError("Preset area bounds are fixed")
        try:
            return store.get(area_id)
        except FileNotFoundError:
            return build(workspace, area_id, dem_directory=dem_directory, mbtiles_path=mbtiles_path)
    validate_custom_area(area_id, name, bounds)
    try:
        area = store.get(area_id)
    except KeyError:
        kept = RadioAreas(shared) if shared is not None and is_view_area(area_id) else None
        if kept is not None:
            try:
                area = kept.get(area_id)
                if area["bounds"] == list(bounds):
                    store.install_custom(area)
                    return area
            except (KeyError, ValueError):
                pass  # not kept yet, or a damaged copy: fetched again
        area = build(workspace, area_id, name=name, bounds=bounds, dem_directory=dem_directory,
                     mbtiles_path=mbtiles_path)
        if kept is not None:
            try:
                kept.install_custom(area)
            except (OSError, ValueError, sqlite3.Error):
                pass  # this workspace has it; only the next one fetches again
        return area
    if area["bounds"] != list(bounds):
        raise ValueError("Area id already identifies a different extent; choose a new id")
    return area


def bounds_hash(bounds):
    return hashlib.sha256(json.dumps([float(v) for v in bounds]).encode()).hexdigest()[:16]


def terrain_grid(workspace, bounds, cache, dem_directory, size=GRID_SIZE):
    from data.terrain.radio_local_sources import sample_local_terrain

    kwargs = dict(dem_directory=dem_directory)
    local = sample_local_terrain(workspace, bounds, size, size, **kwargs)
    if local is not None:
        return local
    try:
        dtm = native_window(workspace, cache, "gedtm30_v20250619.tif", DTM, bounds)
        geoid = native_window(workspace, cache, "egm2008_2_5min.tif", GEOID, bounds)
        grid = elevations(dtm, bounds, size, size) + elevations(geoid, bounds, size, size)
    except (OSError, rasterio.errors.RasterioError):
        fallback = sample_local_terrain(workspace, bounds, size, size, allow_surface=True, **kwargs)
        if fallback is None:
            raise
        heights, source = fallback
        return heights, {**source, "surface_fallback": True}
    heights = [round(float(v), 2) if np.isfinite(v) else None for v in grid.flat]
    source = {
        "provider": "gedtm30", "label": "GEDTM30, 30 m DTM", "url": DTM_CITATION,
        "attribution": "Ho & Hengl (2025), GEDTM30, CC BY 4.0, NGA EGM2008",
        "license": "CC BY 4.0", "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "dtm_url": DTM, "geoid_url": GEOID, "geoid_license": "Public Domain", "version": "v20250619",
        "dtm_window_sha256": hashlib.sha256(dtm.read_bytes()).hexdigest(),
        "geoid_window_sha256": hashlib.sha256(geoid.read_bytes()).hexdigest(),
        "vertical_datum": "WGS84 ellipsoid", "native_resolution_m": 30,
        "note": "2006–2015 관측의 지면 추정. 지붕을 줄인 DTM에 건물 높이를 한 번 더한다. 도시 잔차가 남을 수 있다. EGM2008 지면고와 지오이드고를 보간해 더했다."}
    # Use the existing 3D map as a datum-aligned reference without adding
    # roof heights to its surface returns. 9x9 exactly spans every 10th node.
    reference_path = cache / "terrain_reference.json"
    if reference_path.exists():
        source["local_reference"] = json.loads(reference_path.read_bytes())
    else:
        reference = sample_local_terrain(workspace, bounds, 9, 9, allow_surface=True, **kwargs)
        if reference is not None:
            values, meta = reference
            step = (size - 1) // 8
            sample = grid[::step, ::step].ravel()
            delta = [v-g for v, g in zip(values, sample) if v is not None and np.isfinite(g)]
            if delta:
                source["local_reference"] = {**meta, "comparison_samples": len(delta),
                    "median_local_minus_dtm_m": round(float(np.median(delta)), 2),
                    "max_absolute_difference_m": round(float(np.max(np.abs(delta))), 2)}
                write_json(reference_path, source["local_reference"])
    return heights, source


def building_vectors(workspace, cache, bounds, mbtiles_path):
    from data.terrain.radio_local_sources import local_buildings

    if (cache / "map.osm.gz").exists():
        return cached_osm(cache, bounds)
    snapshot = cache / "local_buildings.json.gz"
    if snapshot.is_file():
        return json.loads(gzip.decompress(snapshot.read_bytes()))
    if kept_overture(cache) is None:
        result = local_buildings(workspace, bounds, mbtiles_path=mbtiles_path)
        if result is not None and result[0]:
            with atomic_output(snapshot) as temp:
                temp.write_bytes(gzip.compress(json.dumps(result, ensure_ascii=False).encode(), mtime=0))
            return result
    return overture_features(cache, bounds)


def prepare(area_id, name, english, bounds, cache, workspace, dem_directory, mbtiles_path):
    # Keep terrain node spacing close to 30 m for the wider default study.
    size = ISLAND_GRID_SIZE if area_id == "yeouido_island" or is_view_area(area_id) else GRID_SIZE
    outlines, roads, buildings = building_vectors(workspace, cache, bounds, mbtiles_path)
    heights, terrain = terrain_grid(workspace, bounds, cache, dem_directory, size)
    roofs = [(Polygon(o["rings"][0], o["rings"][1:]), o["height_m"]) for o in outlines]
    obstacles = obstacle_grid(roofs, bounds, size, size)
    if terrain.get("surface_fallback"):
        # Combining an unseparated surface return with a known roof would
        # count the obstacle twice. Only cells without mapped roofs qualify.
        heights = [h if b == 0 else None for h, b in zip(heights, obstacles)]
        terrain["note"] += " 지붕 중복 합산을 피하려고 건물 셀의 지면고는 미상으로 처리했다."
    counts = Counter({"tag": 0, "levels": 0, "unknown": 0})
    counts.update(o["basis"] for o in outlines)
    buildings = {**buildings, "counts": counts, "feature_count": len(outlines), "road_count": len(roads),
                 "coverage_status": "mapped_footprints" if outlines else "no_mapped_footprints",
                 "unknown_cells": obstacles.count(None), "zero_cells": obstacles.count(0.0),
                 "note": buildings["note"] + " 높이 미상은 null. 0은 등록된 건물 없음. 미등록, 신축 건물과 수목이 빠질 수 있고 셀에 닿는 최대 지붕을 사용해 좁은 도로가 가려질 수 있다."}
    return {"schema_version": 1, "id": area_id, "name": name, "name_en": english, "bounds": list(bounds),
            "cols": size, "rows": size, "terrain_m": heights, "building_m": obstacles,
            "outlines": outlines, "roads": roads, "sources": {"buildings": buildings, "terrain": {
                **terrain, "unknown_cells": heights.count(None)}}}


def build(workspace, area_id, *, bounds=None, name=None, dem_directory=None, mbtiles_path=None):
    store = RadioAreas(workspace)
    if bounds is None:
        name, english, bounds = AREAS[area_id]
        cache = store.directory / "sources" / area_id
    else:
        validate_custom_area(area_id, name, bounds)
        bounds = tuple(float(v) for v in bounds)
        english = name
        cache = store.directory / "sources" / area_id / bounds_hash(bounds)
    cache.mkdir(parents=True, exist_ok=True)
    # Serialize updates to the OSM snapshot/metadata pair and native windows
    # for this one extent. OS-backed locks release even if the importer exits.
    with closing(sqlite3.connect(cache / "import_lock.sqlite", timeout=180)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        area = prepare(area_id, name, english, bounds, cache, workspace, dem_directory, mbtiles_path)
        if area_id in AREAS:
            write_json(store.directory / f"{area_id}.json", area)
        else:
            store.install_custom(area)
    return area


