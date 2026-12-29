"""The two verified missing decks need an open underpass and independent approach geometry."""
import hashlib
import io
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image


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
    assert entry["lanes_per_direction"] == 4
    assert 79 <= entry["length_m"] <= 85
    tile = json.loads((FOLDER / "vp013/tileset.json").read_bytes())
    assert tile["geometricError"] > 0 and tile["root"]["geometricError"] == 0
    assert tile["root"]["content"]["uri"] == "bridges.glb?v=" + entry["version"]
    data = (FOLDER / "vp013/bridges.glb").read_bytes()
    assert len(data) < 1024 * 1024
    assert hashlib.sha256(data).hexdigest()[:12] == entry["version"]


def read_bridges():
    data = (FOLDER / "vp013/bridges.glb").read_bytes()
    magic, version, size, n, chunk = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, size, chunk) == (b"glTF", 2, len(data), b"JSON")
    gltf = json.loads(data[20:20+n])
    assert len(gltf["meshes"]) == 2
    assert all("bufferView" in image for image in gltf["images"])
    return gltf, data[28+n:]


def test_decks_are_in_bounds_upward_facing_and_keep_saimdang_ro_open():
    gltf, data = read_bridges()
    root = json.loads((FOLDER / "vp013/tileset.json").read_bytes())["root"]
    box = np.asarray(root["boundingVolume"]["box"])
    basis = np.asarray(root["transform"]).reshape(4, 4)[:3, :3]
    assert np.allclose(basis @ basis.T, np.eye(3))

    def vectors(number):
        spec = gltf["accessors"][number]
        view = gltf["bufferViews"][spec["bufferView"]]
        return np.frombuffer(data, "<f4", spec["count"] * 3, view["byteOffset"]).reshape(-1, 3)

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


def test_the_lane_pattern_runs_with_traffic_and_joins_both_approaches():
    gltf, data = read_bridges()
    assert len(gltf["materials"]) == len(gltf["images"]) == 1
    assert gltf["materials"][0]["pbrMetallicRoughness"]["roughnessFactor"] > .85
    for mesh, north_sign, exit_phase in zip(gltf["meshes"], (1, -1), (15.964, 15.887)):
        assert len(mesh["primitives"]) == 1
        attrs = mesh["primitives"][0]["attributes"]

        def read(attribute, size):
            spec = gltf["accessors"][attrs[attribute]]
            view = gltf["bufferViews"][spec["bufferView"]]
            return np.frombuffer(data, "<f4", spec["count"] * size, view["byteOffset"]).reshape(-1, size)

        u, v = read("TEXCOORD_0", 2).T
        east, _, south = read("POSITION", 3).T
        road = v < .75
        metres = u[road] * 20
        # Phase ten at the first abutment, 105 m of approach on either side.
        assert abs(metres.min() % 20 - 5.) < .02
        assert abs(metres.max() % 20 - exit_phase) < .02
        assert 250 < np.ptp(metres) < 252
        assert np.corrcoef(u[road], -south[road])[0, 1] * north_sign > .99
        # Positive lateral coordinates point towards the median for both decks.
        start = road & (u == u[road].min())
        assert np.corrcoef(v[start], east[start])[0, 1] * north_sign < -.99


def test_two_white_dashes_solid_blue_bus_lane_and_both_solid_shoulders():
    gltf, data = read_bridges()
    image = gltf["bufferViews"][gltf["images"][0]["bufferView"]]
    start = image["byteOffset"]
    with Image.open(io.BytesIO(data[start:start+image["byteLength"]])) as texture:
        rgb = np.asarray(texture, dtype=float)
    assert rgb.shape == (512, 512, 3)

    # Sample the compressed GLB material along one 20 m repeat. The lane
    # count covers the bus lane, never an additional fifth driving lane.
    def stripe(metres):
        row = round(192 + metres * 28)
        return rgb[row-1:row+1].mean(axis=0)

    for side in (-1, 1):
        assert stripe(side * 6.355)[:, 0].mean() > 215
    for offset in (-3.2125, 0.):
        dash, gap = np.split(stripe(offset), 2)
        assert dash[:, 0].mean() > 220 and gap[:, 0].mean() < 130
        assert 5 < dash[:, 0].std() < 30
    for part in np.split(stripe(3.2125), 2):
        assert part[:, 2].mean() > 215 and part[:, 0].mean() < 70
    for centre in (-4.82, -1.61, 1.61, 4.82):
        assert stripe(centre).mean() < 130
    assert np.ptp(rgb[396:492].mean(axis=(0, 1))) < 3
