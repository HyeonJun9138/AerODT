"""Offline inputs used for Korean radio studies; no keys or remote tiles required."""
import gzip
import json
import math
import sqlite3
import struct

import pytest

from data.terrain.radio_local_sources import local_buildings, sample_local_terrain


def dem_package(directory, kind, values):
    directory.mkdir(parents=True)
    raster = dict(file="h.bin",dtype="int16",width=3,height=3,west=126,north=38,
                  dx=.01,dy=.01,bounds=[126,37.98,126.02,38],nodata=-999)
    (directory/"h.bin").write_bytes(struct.pack("<9h",*values))
    (directory/"n.bin").write_bytes(struct.pack("<9f",*[24]*9))
    meta = {"schema_version":1,"tiles":[raster],"surface_type":kind,"vertical_datum":"egm96",
            "version":"1","credit":"Local study","geoid":dict(raster,file="n.bin",dtype="float32")}
    (directory/"manifest.json").write_text(json.dumps(meta))
    return directory


def test_local_ground_uses_geoid_once_and_rejects_missing_coverage(tmp_path):
    directory = dem_package(tmp_path/"terrain/user_dem","bare_earth",[10]*9)
    result = sample_local_terrain(tmp_path,[126.002,37.982,126.018,37.998],3,3)
    assert result[0] == [34.]*9
    assert result[1]["vertical_datum"] == "WGS84 ellipsoid" and result[1]["surface_type"] == "bare_earth"
    assert str(directory) not in json.dumps(result[1])
    assert sample_local_terrain(tmp_path,[129.1,35.5,129.12,35.52],3,3) is None
    (directory/"h.bin").write_bytes(struct.pack("<9h",10,10,10,10,-999,10,10,10,10))
    assert sample_local_terrain(tmp_path,[126.002,37.982,126.018,37.998],3,3) is None


def test_surface_model_is_only_selected_as_an_explicit_approximation(tmp_path):
    directory = dem_package(tmp_path/"visual","surface",[10]*9)
    bounds = [126.002,37.982,126.018,37.998]
    assert sample_local_terrain(tmp_path,bounds,3,3,dem_directory=directory) is None
    heights, source = sample_local_terrain(tmp_path,bounds,3,3,dem_directory=directory,allow_surface=True)
    assert heights == [34.]*9 and source["surface_type"] == "surface_approximation"


def test_configured_package_outside_study_falls_through_to_installed_scene_terrain(tmp_path):
    directory = dem_package(tmp_path/"configured","surface",[10]*9)
    path = directory/"manifest.json"
    meta = json.loads(path.read_bytes())
    meta["tiles"][0].update(west=130,bounds=[130,37.98,130.02,38])
    path.write_text(json.dumps(meta))
    dem_package(tmp_path/"terrain/conditioned_urban_riverside_20260921/package","surface",[20]*9)
    heights,_ = sample_local_terrain(tmp_path,[126.002,37.982,126.018,37.998],3,3,
                                     dem_directory=directory,allow_surface=True)
    assert heights == [44.]*9


def lonlat(x,y):
    n=2**14
    return ((x/n*360)-180,math.degrees(math.atan(math.sinh(math.pi*(1-2*y/n)))))


def tilemap(directory, *, license="ODbL-1.0"):
    mvt = pytest.importorskip("mapbox_vector_tile")
    x,y=13995,6344
    def poly(left,bottom,right,top):
        return {"type":"Polygon","coordinates":[[[left,bottom],[right,bottom],[right,top],[left,top],[left,bottom]]]}
    path = directory/"terrain_inputs/korea.mbtiles"
    path.parent.mkdir()
    meta = {"license":license,"attribution":"© OpenStreetMap contributors","format":"pbf","maxzoom":"14",
            "name":"Tilemaker test","json":json.dumps({"vector_layers":[{"id":"building"}]})}
    with sqlite3.connect(path) as db:
        db.execute("create table metadata(name text,value text)")
        db.executemany("insert into metadata values(?,?)",meta.items())
        db.execute("create table tiles(zoom_level int,tile_column int,tile_row int,tile_data blob)")
        for k in range(2):
            side = 4096*(1-k)
            row = [{"geometry":poly(side-500,1200,side+500,1700),"properties":{"render_height":27}}]
            if k == 1:
                row.append({"geometry":poly(600,1300,750,1450),"properties":{"render_height":3.66}})
            layers = [{"name":"building","features":row}]
            data = mvt.encode(layers,default_options={"y_coord_down":True})
            db.execute("insert into tiles values(?,?,?,?)",(14,x+k,2**14-1-y,gzip.compress(data)))
    w,n = lonlat(x+.75,y+.20)
    e,s = lonlat(x+1.25,y+.55)
    return [w,s,e,n], path


def test_tile_spanning_roof_is_one_polygon_and_default_render_heights_are_unknown(tmp_path):
    bounds,path=tilemap(tmp_path)
    outlines,roads,source=local_buildings(tmp_path,bounds)
    assert sorted(o["basis"] for o in outlines) == ["render","unknown"]
    roof=next(o for o in outlines if o["basis"]=="render")
    assert roof["height_m"]==27 and roof["rings"][0][0] == roof["rings"][0][-1]
    assert min(p[0] for p in roof["rings"][0]) < lonlat(13996,6344)[0] < max(p[0] for p in roof["rings"][0])
    assert source["snapshot"]["tile_count"] == 2
    assert str(path) not in json.dumps(source)
    assert not roads
    with sqlite3.connect(path) as db:
        db.execute("delete from tiles where tile_column=13996")
    assert local_buildings(tmp_path,bounds) is None


def test_unidentified_dataset_is_not_published_as_osm(tmp_path):
    bounds,_=tilemap(tmp_path,license="no derivatives")
    assert local_buildings(tmp_path,bounds) is None
