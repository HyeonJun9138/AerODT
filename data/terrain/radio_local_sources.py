"""Read-only local DEM and OSM vector-map inputs for bounded radio studies.

The desktop's installed Korean basemap was identified by the SHA-256 also in
the dashboard's terrain conditioning reports. Local paths remain deployment
settings; study metadata contains source fingerprints and attribution.
"""
from collections import defaultdict
from contextlib import closing
from functools import lru_cache
import gzip
import hashlib
import io
import json
import math
import os
from pathlib import Path
import sqlite3

from data.terrain.local_dem import LocalDem


KOREA_TILEMAKER_SHA256 = "7dc7a55435547bed8f68a1e314b8e9f62b76d9cdc98c17a021b390697fb438eb"
OSM_CREDIT = "© OpenStreetMap contributors, OpenMapTiles schema, Tilemaker"
OSM_URL = "https://www.openstreetmap.org/copyright"
SRTM_URL = "https://doi.org/10.5066/F7PR7TFT"
MAX_TILES = 100
MAX_TILE_BYTES = 8*1024*1024


@lru_cache(maxsize=8)
def _fingerprint(path,size,mtime):
    digest = hashlib.sha256()
    with open(path,"rb") as f:
        for block in iter(lambda:f.read(1024*1024),b""):
            digest.update(block)
    return digest.hexdigest()


def sample_local_terrain(workspace,bounds,cols,rows,*,allow_surface=False,dem_directory=None):
    """Return a complete, north-first ellipsoid grid and source, or None for fallback.

    A deployment can set AERODT_RADIO_DEM to a LocalDem package. Only packages
    identifying the data as ground are preferred ahead of a public bare-earth DTM.
    """
    if type(cols) is not int or type(rows) is not int or not 2 <= cols <= 128 or not 2 <= rows <= 128:
        raise ValueError("Local terrain grid dimensions must be 2–128")
    base = Path(workspace)/"terrain"
    configured = dem_directory or os.environ.get("AERODT_RADIO_DEM")
    paths = [Path(configured)] if configured else [base/"user_dem"]
    if allow_surface:
        # The office's latest urban riverside package is the installed 3D map
        # source. Its conditioned terrain remains an explicit approximate choice.
        paths.extend(p for p in sorted(base.glob("conditioned_urban_riverside_*/package"),reverse=True) if p not in paths)
    west,south,east,north = bounds
    for directory in paths:
        manifest = directory/"manifest.json"
        if not manifest.is_file():
            continue
        with closing(LocalDem(directory)) as dem:
            meta = dem.manifest
            ground = (meta.get("surface_type") in ("bare_earth","dtm") and
                      not str(meta.get("purpose","")).startswith("visualization_only"))
            if not ground and not allow_surface:
                continue
            if not any(w <= east and e >= west and s <= north and n >= south
                       for w,s,e,n in (t["bounds"] for t in dem.tiles)):
                continue
            heights = []
            for row in range(rows):
                lat = north+(south-north)*row/(rows-1)
                for col in range(cols):
                    lon = west+(east-west)*col/(cols-1)
                    h,weight = dem.sample(lon,lat)
                    heights.append(round(h,2) if weight > 0 else None)
            if any(v is None for v in heights):
                continue
            is_srtm = "srtm" in str(meta.get("credit","")).casefold()
            source = {"provider":"local_dem", "label":"로컬 지면고" if ground else "로컬 표면고 (근사)",
                      "surface_type":"bare_earth" if ground else "surface_approximation",
                      "attribution":meta.get("credit","사용자 제공 로컬 DEM"),
                      "vertical_datum":"WGS84 ellipsoid", "source_vertical_datum":meta["vertical_datum"],
                      "version":meta.get("version"), "manifest_sha256":hashlib.sha256(manifest.read_bytes()).hexdigest(),
                      "note":"로컬 지면고를 원 격자에서 보간했습니다." if ground else
                             "표면고에는 건물과 수목의 잔차, 시각 보정이 남아 건물 높이가 이중 반영될 수 있습니다."}
            if is_srtm:
                source.update(url=SRTM_URL,native_resolution_m=30)
            return heights,source
    return None


def _tile_xy(lon,lat,n):
    return (lon+180)/360*n, (1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2*n


def _lonlat(x,y,n):
    return x/n*360-180, math.degrees(math.atan(math.sinh(math.pi*(1-2*y/n))))


def _parts(geom,kind):
    if geom.is_empty:
        return
    if geom.geom_type == kind:
        yield geom
    elif geom.geom_type in ("Multi"+kind,"GeometryCollection"):
        for part in geom.geoms:
            yield from _parts(part,kind)


def _tile_features(blob,x,y,n,region,whole,seams,roads):
    """Clip away vector-tile buffers before joining building fragments across seams."""
    import mapbox_vector_tile
    import numpy as np
    import shapely
    from mapbox_vector_tile.Mapbox import vector_tile_pb2
    from shapely.geometry import box,shape

    if len(blob)>MAX_TILE_BYTES:
        raise ValueError("Oversized local vector tile")
    if blob.startswith(b"\x1f\x8b"):
        with gzip.GzipFile(fileobj=io.BytesIO(blob)) as stream:
            blob = stream.read(MAX_TILE_BYTES+1)
        if len(blob)>MAX_TILE_BYTES:
            raise ValueError("Oversized decompressed vector tile")
    message = vector_tile_pb2.tile()
    message.ParseFromString(blob)
    selected = vector_tile_pb2.tile()
    for layer in message.layers:
        if layer.name in ("building","transportation"):
            selected.layers.add().CopyFrom(layer)
    layers = mapbox_vector_tile.decode(selected.SerializeToString(),default_options={"y_coord_down":True})
    west,north = _lonlat(x,y,n)
    east,south = _lonlat(x+1,y+1,n)
    tile = box(west,south,east,north)
    clip = tile.intersection(region)
    for layer,data in layers.items():
        extent = data["extent"]
        def geographic(coords):
            u,v = x+coords[:,0]/extent,y+coords[:,1]/extent
            return np.column_stack((u/n*360-180,np.degrees(np.arctan(np.sinh(math.pi*(1-2*v/n))))))
        for feature in data["features"]:
            props = feature["properties"]
            geom = feature["geometry"]
            if layer == "building":
                if geom["type"] not in ("Polygon","MultiPolygon") or props.get("indoor") is True:
                    continue
            elif (geom["type"] not in ("LineString","MultiLineString") or props.get("brunnel") == "tunnel"
                  or props.get("class") not in ("motorway","trunk","primary","secondary","tertiary","minor","service","residential")):
                continue
            geo = shapely.transform(shape(geom),geographic)
            if not shapely.intersects(geo.envelope,clip):
                continue
            if not geo.is_valid:
                geo = shapely.make_valid(geo)
            cropped = geo.intersection(clip)
            if layer == "transportation":
                for line in _parts(cropped,"LineString"):
                    roads.append({"class":props.get("subclass") or props["class"], "path":[list(p) for p in line.coords]})
                continue
            height = props.get("render_height")
            # Tilemaker's one-floor default cannot be distinguished from a real
            # single-storey building in this schema. Leave that value unknown.
            valid = type(height) in (int,float) and 0 < height <= 2500 and abs(height-3.66)>.001
            height = round(float(height),2) if valid else None
            minimum = props.get("render_min_height",0)
            minimum = round(float(minimum),2) if type(minimum) in (int,float) and 0 <= minimum <= 2500 else None
            name = str(props.get("name:ko") or props.get("name") or props.get("name:latin") or "")[:150]
            key = (height,minimum,name)
            for part in _parts(cropped,"Polygon"):
                if part.intersects(tile.boundary):
                    seams[key].append(part)
                else:
                    whole.append((key,part))


def local_buildings(workspace,bounds,*,mbtiles_path=None):
    """Read a complete local tile rectangle. An absent tile triggers public fallback.

    Caller sets AERODT_RADIO_MBTILES or installs terrain_inputs/korea.mbtiles.
    A source may explicitly declare an ODbL OSM dataset. The installed Korean
    snapshot has no license metadata; identify that local-use file by content.
    """
    path = Path(mbtiles_path or os.environ.get("AERODT_RADIO_MBTILES") or Path(workspace)/"terrain_inputs/korea.mbtiles")
    if not path.is_file():
        return None
    from shapely import normalize
    from shapely.geometry import box
    from shapely.ops import unary_union
    stat = path.stat()
    digest = _fingerprint(path.resolve(),stat.st_size,stat.st_mtime_ns)
    whole,seams,roads = [],defaultdict(list),[]
    with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        meta = dict(db.execute("SELECT name,value FROM metadata"))
        declared = ("odbl" in meta.get("license","").casefold() and
                    "openstreetmap" in meta.get("attribution","").casefold())
        if not declared and digest != KOREA_TILEMAKER_SHA256:
            return None
        if meta.get("format") not in ("pbf","mvt") or not any(
                v.get("id") == "building" for v in json.loads(meta.get("json","{}")).get("vector_layers",[])):
            return None
        z = min(16,int(meta.get("maxzoom",0)))
        if z < 13:
            return None
        west,south,east,north = bounds
        n = 2**z
        x0,y0 = _tile_xy(west,north,n)
        x1,y1 = _tile_xy(east,south,n)
        xmin,ymin,xmax,ymax = math.floor(x0),math.floor(y0),math.ceil(x1)-1,math.ceil(y1)-1
        count = (xmax-xmin+1)*(ymax-ymin+1)
        if not 1 <= count <= MAX_TILES:
            return None
        tiles = db.execute("SELECT tile_column,tile_row,tile_data FROM tiles WHERE zoom_level=? "
                           "AND tile_column BETWEEN ? AND ? AND tile_row BETWEEN ? AND ? ORDER BY tile_column,tile_row",
                           (z,xmin,xmax,n-1-ymax,n-1-ymin))
        seen = set()
        region = box(west,south,east,north)
        for x,tms_y,blob in tiles:
            y = n-1-tms_y
            seen.add((x,y))
            _tile_features(blob,x,y,n,region,whole,seams,roads)
        if len(seen) != count:
            return None
    for key,parts in seams.items():
        whole.extend((key,p) for p in _parts(unary_union(parts),"Polygon"))
    outlines = []
    for (height,minimum,name),polygon in whole:
        polygon = normalize(polygon)
        geometry_id = hashlib.sha256(polygon.wkb).hexdigest()[:20]
        outlines.append({"id":"mvt/"+geometry_id, "height_m":height, "min_height_m":minimum,
                         "basis":"render" if height is not None else "unknown", "name":name,
                         "rings":[[list(p) for p in ring.coords] for ring in (polygon.exterior,*polygon.interiors)]})
    outlines.sort(key=lambda o:o["id"])
    source = {"provider":"local_mbtiles", "label":"로컬 3D 건물 (OpenMapTiles)",
              "url":"https://openmaptiles.org/schema/#building",
              "attribution":meta["attribution"] if declared else OSM_CREDIT,
              "license":"ODbL 1.0" if declared else "사용자 보유 로컬 자료, 원본 패키지의 재배포 조건 미기재",
              "license_url":OSM_URL, "snapshot":{"sha256":digest,"tile_count":count,"zoom":z},
              "feature_count":len(outlines), "road_count":len(roads),
              "note":"3D 표현용 render_height에는 태그와 층수 환산이 섞입니다. 미기재 및 기본 한 층(3.66 m)은 미상입니다. "
                     "도형은 지도용으로 단순화되어 있고 타일 경계에서 같은 높이로 맞닿는 건물이 합쳐질 수 있습니다."}
    return outlines,roads,source
