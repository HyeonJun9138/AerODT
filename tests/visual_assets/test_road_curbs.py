"""Regression checks for the generated curb strips and the source of their street widths."""
import hashlib
import json
import math
import struct
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
ENV = ROOT / "models/visual_assets/environment"


def test_curb_tiles_align_with_ports_and_are_visible_to_cesium():
    catalog = json.loads((ENV / "road_curbs/index.json").read_text(encoding="utf-8"))
    roads = json.loads((ENV / "street_lights/pavement_sources.json").read_text(encoding="utf-8"))
    assert catalog["source_sha256"] == roads["input_sha256"]
    ports = json.loads((ROOT / "data/simulation/examples/seoul_uam/vertiports.json").read_text(encoding="utf-8"))
    sites = {v["id"].lower(): v for v in ports["vertiports"] if v["group"] == "수도권"}
    assert set(catalog["places"]) == set(sites) - {"vp015", "vp018"}  # Airport aprons
    atlas = (ENV / "road_curbs/paving.jpg").read_bytes()
    for key, record in catalog["places"].items():
        assert record["center"] == [sites[key]["longitude"], sites[key]["latitude"]]
        folder = ENV / "road_curbs" / key
        tileset = json.loads((folder / "tileset.json").read_text())
        root = tileset["root"]
        assert tileset["geometricError"] > 0 and root["geometricError"] == 0
        assert root["content"]["uri"] == "curbs.glb?v=" + record["version"]
        blob = (folder / "curbs.glb").read_bytes()
        assert hashlib.sha256(blob + atlas).hexdigest()[:12] == record["version"]
        magic, version, length, size = struct.unpack_from("<4sIII", blob)
        assert (magic, version, length) == (b"glTF", 2, len(blob))
        gltf = json.loads(blob[20:20+size])
        assert gltf["images"][0]["uri"] == "../paving.jpg"
        assert len(gltf["meshes"]) == len(gltf["meshes"][0]["primitives"]) == 1
        prim = gltf["meshes"][0]["primitives"][0]
        assert gltf["accessors"][prim["indices"]]["count"] == record["triangles"] * 3
        assert 0 < len(blob) < 1_500_000
        pos = gltf["accessors"][prim["attributes"]["POSITION"]]
        box = root["boundingVolume"]["box"]
        for x, y, z in (pos["min"], pos["max"]):
            for i, value in enumerate((x, -z, y)):
                assert math.isfinite(value) and abs(value - box[i]) <= box[3 + 4*i]


def test_intersection_stays_open_and_block_paving_faces_outward():
    sp = pytest.importorskip("shapely", minversion="2.1")
    from tools.ground_tiles.road_curbs import PROFILE, outlines, sides, strip
    assert sides({"highway": "primary", "oneway": "yes"}) == (-1,)
    assert sides({"highway": "secondary", "oneway": "-1"}) == (1,)
    assert not sides({"highway": "tertiary", "sidewalk": "no"})
    assert not sides({"highway": "service"})
    roads = [(sp.LineString([(-50, 0), (50, 0)]), 6, (1, -1)), (sp.LineString([(0, -50), (0, 50)]), 3, ())]
    runs = outlines(roads, sp.box(-48, -48, 48, 48))
    assert len(runs) == 4
    for line in runs:
        xy, _, faces = strip(line)
        assert abs(xy[:, 0]).min() >= 3
        assert faces.max() == len(xy) - 1
        assert abs(xy[6::len(PROFILE), 1]).min() > 7.25
        assert PROFILE[:, 1].max() == pytest.approx(.155)
