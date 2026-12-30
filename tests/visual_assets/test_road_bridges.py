"""Inspect the shipped decks, including the heights on both sides of the river."""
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
    assert set(index["places"]) == {"vp001", "vp002", "vp013"}
    assert index["places"]["vp001"]["bridges"] == [453143060, 453143057]
    assert index["places"]["vp002"]["bridges"] == [471814499, 471814501, 46619258, 1096256576]
    for site, bridge in index["places"].items():
        assert bridge.get("replaces_deck", False) is (site != "vp013")
        tile = json.loads((FOLDER / site / "tileset.json").read_bytes())
        assert tile["geometricError"] > 0 and tile["root"]["geometricError"] == 0
        assert tile["root"]["content"]["uri"] == "bridges.glb?v=" + bridge["version"]
        data = (FOLDER / site / "bridges.glb").read_bytes()
        assert len(data) < (1536 if site == "vp002" else 1024) * 1024
        assert hashlib.sha256(data).hexdigest()[:12] == bridge["version"]
    entry = index["places"]["vp013"]
    assert entry["bridges"] == [59054156, 59054158]
    assert entry["lanes_per_direction"] == 4
    assert 79 <= entry["length_m"] <= 85


def read_bridges(site="vp013"):
    data = (FOLDER / site / "bridges.glb").read_bytes()
    magic, version, size, n, chunk = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, size, chunk) == (b"glTF", 2, len(data), b"JSON")
    gltf = json.loads(data[20:20+n])
    assert len(gltf["meshes"]) == (1 if site == "vp001" else 2)
    assert all("bufferView" in image for image in gltf["images"])
    return gltf, data[28+n:]


def section(site):
    """Intersect vertical rays with all drawn triangles in the site's ENU frame."""
    gltf, data = read_bridges(site)
    root = json.loads((FOLDER / site / "tileset.json").read_bytes())["root"]
    box = np.asarray(root["boundingVolume"]["box"])

    def read(key):
        spec = gltf["accessors"][key]
        view = gltf["bufferViews"][spec["bufferView"]]
        dtype = {5123: "<u2", 5125: "<u4", 5126: "<f4"}[spec["componentType"]]
        cols = 3 if spec["type"] == "VEC3" else 1
        return np.frombuffer(data, dtype, spec["count"] * cols, view["byteOffset"]).reshape(-1, 3)

    faces = []
    for mesh in gltf["meshes"]:
        surface, = mesh["primitives"]
        attrs = surface["attributes"]
        enu = read(attrs["POSITION"])[:, [0, 2, 1]] * [1., -1., 1.]
        assert np.allclose(np.linalg.norm(read(attrs["NORMAL"]), axis=1), 1.)
        assert np.all(abs(enu - box[:3]) <= box[3::4])
        faces.append(enu[read(surface["indices"])])
    a, b, c = np.concatenate(faces).transpose(1, 0, 2)
    u, v = b-a, c-a
    det = u[:, 0]*v[:, 1] - u[:, 1]*v[:, 0]
    valid = abs(det) > 1e-8
    a, u, v, det = (x[valid] for x in (a, u, v, det))

    def cut(x, y):
        s = ((x-a[:, 0])*v[:, 1] - (y-a[:, 1])*v[:, 0]) / det
        t = (u[:, 0]*(y-a[:, 1]) - u[:, 1]*(x-a[:, 0])) / det
        hits = (s >= 0) & (t >= 0) & (s+t <= 1)
        heights = a[:, 2] + u[:, 2]*s + v[:, 2]*t
        assert hits.any(), (site, x, y)
        return heights[hits]
    return cut


def test_seoul_bridge_joins_the_park_and_both_south_exits_above_olympic_daero():
    cut = section("vp001")
    # Park landing and the two diverging approaches follow the rendered ground.
    assert 32.4 < max(cut(-280, -381)) < 33.1
    assert 33.3 < max(cut(-547, -554)) < 33.9
    assert 33.6 < max(cut(-525, -583)) < 34.3
    # Both expressway carriageways run at ~32 m. No fill or pier in either lane.
    for point in ((-456, -522), (-462, -514)):
        assert min(cut(*point)) > 38.
        assert 39.3 < max(cut(*point)) < 40.


def test_tancheon_landings_ramps_and_lower_parking_lane():
    cut = section("vp002")
    assert 34. < max(cut(-123, -180)) < 34.7
    assert 39. < max(cut(-376, -232)) < 39.8
    assert 37.3 < max(cut(-444, 363)) < 38.
    # The riverside parking aisle passes below the east joint, just before the T.
    assert min(cut(-209, 385)) > 38.6
    assert 39.4 < max(cut(-178, 389)) < 39.9
    assert 38. < max(cut(-192, 486)) < 38.7
    assert 44.5 < max(cut(-202, 572)) < 45.2
    assert 46.5 < max(cut(-117, 646)) < 47.2
    # On the curve the soffit spans the riverside parking aisle. Two
    # bearing seats and piers reach the bank on either side of it.
    assert min(cut(-222, 616.5)) > 46.
    for point in ((-235.4, 630.1), (-213.7, 603.8)):
        heights = cut(*point)
        assert min(heights) < 37. and max(heights) > 47.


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
