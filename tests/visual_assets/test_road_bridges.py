"""The two verified missing decks need an open underpass and independent approach geometry."""
import hashlib
import json
import struct
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / "models/visual_assets/environment"
FOLDER = ASSETS / "road_bridges"


def test_only_verified_bridge_spans_are_added_and_versioned():
    index = json.loads((FOLDER / "index.json").read_bytes())
    source = json.loads((ASSETS / "street_lights/pavement_sources.json").read_bytes())
    assert index["source_sha256"] == source["input_sha256"]
    assert index["license"] == source["license"]
    assert set(index["places"]) == {"vp013"}
    entry = index["places"]["vp013"]
    assert entry["bridges"] == [59054156, 59054158]
    assert 79 <= entry["length_m"] <= 85
    tile = json.loads((FOLDER / "vp013/tileset.json").read_bytes())
    assert tile["geometricError"] > 0 and tile["root"]["geometricError"] == 0
    assert tile["root"]["content"]["uri"] == "bridges.glb?v=" + entry["version"]
    data = (FOLDER / "vp013/bridges.glb").read_bytes()
    assert len(data) < 1024 * 1024
    assert hashlib.sha256(data).hexdigest()[:12] == entry["version"]


def test_decks_are_in_bounds_upward_facing_and_keep_saimdang_ro_open():
    data = (FOLDER / "vp013/bridges.glb").read_bytes()
    magic, version, size, n, chunk = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, size, chunk) == (b"glTF", 2, len(data), b"JSON")
    gltf = json.loads(data[20:20+n])
    assert len(gltf["meshes"]) == 2
    assert all("bufferView" in image for image in gltf["images"])
    root = json.loads((FOLDER / "vp013/tileset.json").read_bytes())["root"]
    box = np.asarray(root["boundingVolume"]["box"])
    basis = np.asarray(root["transform"]).reshape(4, 4)[:3, :3]
    assert np.allclose(basis @ basis.T, np.eye(3))

    def vectors(number):
        spec = gltf["accessors"][number]
        view = gltf["bufferViews"][spec["bufferView"]]
        return np.frombuffer(data, "<f4", spec["count"] * 3, 28 + n + view["byteOffset"]).reshape(-1, 3)

    for mesh in gltf["meshes"]:
        attrs = mesh["primitives"][0]["attributes"]
        enu = vectors(attrs["POSITION"])[:, [0, 2, 1]] * [1., -1., 1.]
        normals = vectors(attrs["NORMAL"])
        assert np.allclose(np.linalg.norm(normals, axis=1), 1)
        assert np.all(abs(enu - box[:3]) <= box[3::4])
        # The lower street runs obliquely through (37, 122) in the VP013
        # frame. Ground samples along the crossing lie at 44.7–45.1 m.
        east, north, up = enu.T
        crossing = abs(north - 122 - .37*(east-37)) < 9
        assert crossing.any() and up[crossing].min() > 49.6
        assert (crossing & (normals[:, 1] > .99)).any()
        assert up[~crossing].min() < 46
