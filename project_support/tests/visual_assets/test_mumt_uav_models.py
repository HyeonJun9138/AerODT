"""The MUM-T unmanned display models: built here, the published sizes, nose and port where the
map expects them, painted surfaces that carry their normal maps, and validated as shipped."""
import hashlib
import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
import build_mumt_uav_models as tool  # noqa: E402

LIBRARY = ROOT / "digital_twin/model_library/visual_assets"
IDS = ("lowus_like", "ew_uav_like", "swarm_drone", "rq4_global_hawk")
# Published overall length and span (m); the EW aircraft's wingtip fairings reach past its span.
SIZES = {"lowus_like": (10.4, 9.4), "ew_uav_like": (10.4, 9.65), "swarm_drone": (1.6, 2.0),
         "rq4_global_hawk": (14.5, 39.9)}


def document(data):
    length = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    return gltf, data[20 + length + 8:]


def read(gltf, binary, index, width):
    accessor = gltf["accessors"][index]
    view = gltf["bufferViews"][accessor["bufferView"]]
    kind = {5126: np.float32, 5123: np.uint16, 5125: np.uint32}[accessor["componentType"]]
    values = np.frombuffer(binary, kind, accessor["count"] * width, view["byteOffset"])
    return values.reshape(-1, width) if width > 1 else values


def primitives(gltf):
    for mesh in gltf["meshes"]:
        for primitive in mesh["primitives"]:
            yield gltf["materials"][primitive["material"]], primitive


@pytest.fixture(scope="module")
def built():
    return {asset_id: tool.build_glb(tool.BUILDS[asset_id]) for asset_id in IDS}


@pytest.mark.parametrize("asset_id", IDS)
def test_the_tool_writes_the_library_file_byte_for_byte(built, asset_id):
    data, _ = built[asset_id]
    folder = LIBRARY / tool.CATEGORY / asset_id
    shipped = (folder / "model.glb").read_bytes()
    assert data == shipped, "run build_mumt_uav_models.py after changing it (check, then register)"
    meta = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    digest = hashlib.sha256(shipped).hexdigest()
    assert meta["model"] == {"path": "model.glb", "bytes": len(shipped), "sha256": digest}
    assert meta["validation"]["gltf_validator"] == "passed" and meta["validation"]["gltf_errors"] == 0
    assert meta["validation"]["browser"] == "passed" and meta["validation"]["browser_sha256"] == digest
    assert meta["rights"]["public_export"] is True
    thumbnail = (folder / "thumbnail.jpg").read_bytes()
    assert meta["thumbnail"]["sha256"] == hashlib.sha256(thumbnail).hexdigest()
    web = json.loads((LIBRARY / "web_catalog.json").read_text(encoding="utf-8"))
    assert any(row["asset_id"] == asset_id and row["sha256"] == digest for row in web["assets"])


@pytest.mark.parametrize("asset_id", IDS)
def test_published_size_with_the_nose_on_plus_x_and_port_on_minus_z(built, asset_id):
    data, figures = built[asset_id]
    length, span = SIZES[asset_id]
    assert figures["extent"]["x"] == pytest.approx(length, abs=0.005)
    assert figures["extent"]["z"] == pytest.approx(span, abs=0.005)
    gltf, binary = document(data)
    lights = {}
    for material, primitive in primitives(gltf):
        points = read(gltf, binary, primitive["attributes"]["POSITION"], 3)
        lights.setdefault(material["name"], []).append(points.mean(axis=0))
    # Red on the port wing, green on the starboard: the map turns +Z to the south at heading 0.
    assert all(p[2] < 0 for p in lights["light_red"] if abs(p[2]) > 0.01)
    assert all(p[2] > 0 for p in lights["light_green"])
    # Something that only the nose carries sits forward of the middle.
    nose = {"lowus_like": "glass", "ew_uav_like": "glass", "swarm_drone": "seeker", "rq4_global_hawk": "glass"}[asset_id]
    assert np.mean([p[0] for p in lights[nose]]) > 0.1 * length


@pytest.mark.parametrize("asset_id", IDS)
def test_painted_surfaces_carry_normal_maps_and_their_tangents(built, asset_id):
    gltf, binary = document(built[asset_id][0])
    painted = 0
    for material, primitive in primitives(gltf):
        if "normalTexture" not in material:
            continue
        painted += 1
        assert "TEXCOORD_0" in primitive["attributes"] and "TANGENT" in primitive["attributes"]
        assert "occlusionTexture" in material and "metallicRoughnessTexture" in material["pbrMetallicRoughness"]
        tangent = read(gltf, binary, primitive["attributes"]["TANGENT"], 4)
        normal = read(gltf, binary, primitive["attributes"]["NORMAL"], 3)
        assert np.allclose(np.linalg.norm(tangent[:, :3], axis=1), 1, atol=1e-3)
        assert set(np.unique(tangent[:, 3])) <= {-1.0, 1.0}
        assert np.abs(np.sum(tangent[:, :3] * normal, axis=1)).max() < 1e-3
    assert painted >= 2


def test_every_triangle_faces_the_way_its_normals_point(built):
    for asset_id in IDS:
        gltf, binary = document(built[asset_id][0])
        for material, primitive in primitives(gltf):
            P = read(gltf, binary, primitive["attributes"]["POSITION"], 3).astype(float)
            N = read(gltf, binary, primitive["attributes"]["NORMAL"], 3).astype(float)
            I = read(gltf, binary, primitive["indices"], 1).reshape(-1, 3)
            face = np.cross(P[I[:, 1]] - P[I[:, 0]], P[I[:, 2]] - P[I[:, 0]])
            assert (np.sum(face * N[I].sum(axis=1), axis=1) >= 0).all(), (asset_id, material["name"])


def test_fightersim_draws_these_models():
    layer = (ROOT / "digital_twin/visualization/web/mumt_air_layer.js").read_text(encoding="utf-8")
    for asset_id in ("lowus_like", "ew_uav_like", "swarm_drone"):
        assert f"${{BASE}}{asset_id}/model.glb" in layer


@pytest.mark.parametrize("asset_id", IDS)
def test_moving_parts_are_their_own_nodes_and_the_asset_records_them(built, asset_id):
    gltf, _ = document(built[asset_id][0])
    nodes = {node["name"]: node for node in gltf["nodes"] if "extras" in node}
    meta = json.loads((LIBRARY / tool.CATEGORY / asset_id / "asset.json").read_text(encoding="utf-8"))
    record = meta["moving_parts"]
    listed = record["surfaces"] + record["propellers"]
    assert {part["node"] for part in listed} == set(nodes), "asset.json and the file name the same parts"
    for part in listed:
        node = nodes[part["node"]]
        assert node["extras"]["aerodt_moving_part"] == part
        # Translation only (a turned node would upset Cesium's bounds); the pivot is its origin.
        assert "rotation" not in node and "matrix" not in node and "mesh" in node
        if part["role"] == "propeller":
            assert part["turns_per_s"] > 0 and part["turn"] in (-1, 1)
            continue
        assert node["translation"] == pytest.approx(part["at"], abs=1e-5)
        hinge, toward = np.array(part["hinge"]), np.array(part["toward"])
        assert abs(np.linalg.norm(hinge) - 1) < 1e-4 and abs(np.dot(hinge, toward)) < 0.2
    roles = {part["role"] for part in record["surfaces"]}
    assert "aileron" in roles and ({"ruddervator", "fin"} & roles)
    if asset_id in ("ew_uav_like", "swarm_drone", "rq4_global_hawk"):
        assert record["propellers"], "the turbines, the propeller and the fan turn"
