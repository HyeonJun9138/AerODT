"""Static GLB batching must not move a controllable aircraft part."""
from __future__ import annotations

import sys
import hashlib
import json
from pathlib import Path

import numpy as np
import pytest

TOOLS = (Path(__file__).resolve().parents[2] / 'project_support') / "tools" / "visual_assets"
sys.path.insert(0, str(TOOLS))

from split_rotor_nodes import add_accessor, read_accessor, read_glb, write_glb  # noqa: E402
from static_mesh_batch import batch_glb, inventory  # noqa: E402


def test_published_kp2a_visual_is_the_verified_static_batch():
    root = Path(__file__).resolve().parents[2]
    folder = root / "models/visual_assets/aircraft/civilian/kp2a"
    metadata = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    flight = metadata["flight_visual"]
    assert flight["path"] == "flight_kp2a_batched_model.glb"
    published = folder / flight["path"]
    assert hashlib.sha256(published.read_bytes()).hexdigest() == flight["sha256"]
    assert published.stat().st_size == flight["bytes"]
    source, _ = read_glb(folder / "flight_kp2a_refined_model.glb")
    result, _ = read_glb(published)
    source_draws = inventory(source, metadata)["active_primitives"]
    published_draws = inventory(result, metadata)["active_primitives"]
    # 202 draws for the airframe and rotors, 10 for the front tilt joint (eight articulated actuator bodies and
    # rods, two dark fixed-part groups on the booms) and 12 for the cockpit panels. The batching must stay within
    # that and keep the source's draws at least 30 percent down.
    # 226 since the cabin lining (2026-11-22): the headliner is one more material group and the tail's remaining
    # bare plastic keeps its own.
    # 209 since the cabin finish (2026-11-23): the cabin's fixed pieces hang from one node, the cabin kit's third row
    # is gone, and the baggage adds three finishes. The limit keeps a little room over that.
    # 220 since the articulated landing gear (2026-11-25, kp2a_landing_gear.py): three pistons and three wheel sets
    # (two finishes each), six torque links and the taxi light move on their own; the fixed struts join the batch.
    assert published_draws <= 222
    assert published_draws <= .7 * source_draws


def test_publisher_keeps_refined_source_and_updates_only_flight_file_metadata(tmp_path):
    from publish_kp2a_batched_visual import publish_batched
    source, output, metadata_path = (tmp_path / name for name in
                                     ("refined.glb", "batched.glb", "asset.json"))
    tiny_glb(source)
    original = {"title": "KP-2A", "flight_visual": {"path": source.name,
                "sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
                "bytes": source.stat().st_size, "note": "refined"}}
    metadata_path.write_text(json.dumps(original), encoding="utf-8")
    source_before = source.read_bytes()
    report = publish_batched(source, metadata_path, output,
                             expected_sha256=original["flight_visual"]["sha256"])
    published = json.loads(metadata_path.read_text(encoding="utf-8"))
    assert source.read_bytes() == source_before
    assert published["title"] == original["title"]
    assert published["flight_visual"]["path"] == output.name
    assert published["flight_visual"]["bytes"] == output.stat().st_size
    assert published["flight_visual"]["sha256"] == hashlib.sha256(output.read_bytes()).hexdigest()
    assert report["active_after"] < report["active_before"]


def test_publisher_rejects_stale_source_without_publishing(tmp_path):
    from publish_kp2a_batched_visual import publish_batched
    source, output, metadata_path = (tmp_path / name for name in
                                     ("refined.glb", "batched.glb", "asset.json"))
    tiny_glb(source)
    metadata_path.write_text(json.dumps({"flight_visual": {"path": source.name}}), encoding="utf-8")
    before = metadata_path.read_bytes()
    with pytest.raises(ValueError, match="SHA mismatch"):
        publish_batched(source, metadata_path, output, expected_sha256="0" * 64)
    assert metadata_path.read_bytes() == before
    assert not output.exists()


def primitive(material=0, **changes):
    return {"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2,
            "material": material, **changes}


def basic_document():
    return {
        "scene": 0,
        "scenes": [{"nodes": [0]}, {"nodes": [5]}],
        "nodes": [
            {"name": "frame", "children": [1, 2, 3, 4]},
            {"name": "wing_left", "mesh": 0},
            {"name": "wing_right", "mesh": 0},
            {"name": "tilt_control", "mesh": 1, "children": [6, 7]},
            {"name": "window", "mesh": 2},
            {"name": "inactive", "mesh": 0},
            {"name": "hub", "mesh": 0},
            {"name": "fixed_cover", "mesh": 0},
        ],
        "meshes": [
            {"primitives": [primitive()]},
            {"primitives": [primitive()]},
            {"primitives": [primitive(1)]},
        ],
        "materials": [{"name": "paint"}, {"name": "glass", "alphaMode": "BLEND"}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "type": "VEC3", "count": 3},
            {"bufferView": 1, "componentType": 5126, "type": "VEC3", "count": 3},
            {"bufferView": 2, "componentType": 5123, "type": "SCALAR", "count": 3},
        ],
    }


def test_active_instances_group_only_within_nearest_motion_boundary():
    doc = basic_document()
    result = inventory(doc, {"rotors": {"tilt": {"node": "tilt_control"}}})
    assert result["active_primitives"] == 6
    assert [[(part["node"], part["primitive"]) for part in group["members"]]
            for group in result["groups"]] == [[(1, 0), (2, 0)], [(6, 0), (7, 0)]]
    assert [(group["boundary"], group["members"][0]["node"])
            for group in result["groups"]] == [(0, 1), (3, 6)]
    assert {(item["node"], item["reason"]) for item in result["excluded"]} == {
        (3, "controlled_node_mesh"), (4, "blended_material")}
    assert sum(len(group["members"]) for group in result["groups"]) + len(result["excluded"]) == 6


def test_unsafe_primitives_are_explained_and_never_grouped():
    doc = basic_document()
    doc["nodes"][2]["scale"] = [-1, 1, 1]
    doc["nodes"][3]["skin"] = 0
    doc["meshes"][1]["primitives"][0]["targets"] = [{"POSITION": 0}]
    doc["meshes"][0]["primitives"].extend([
        primitive(extensions={"EXT_unknown": {}}),
        primitive(mode=1),
        {"attributes": {"POSITION": 0}, "material": 0},
    ])
    doc["animations"] = [{"channels": [{"target": {"node": 6, "path": "rotation"}}]}]
    result = inventory(doc, {})
    by_node = {(item["node"], item["primitive"]): item["reason"] for item in result["excluded"]}
    assert by_node[2, 0] == "mirrored_transform"
    assert by_node[3, 0] == "skinned_mesh"
    assert by_node[6, 0] == "animated_node_mesh"
    assert by_node[1, 1] == "primitive_extension"
    assert by_node[1, 2] == "non_triangles"
    assert by_node[1, 3] == "unindexed"
    assert all(item["node"] != 5 for item in result["excluded"])


def test_zero_scale_control_boundary_is_excluded_without_crashing():
    doc = basic_document()
    doc["nodes"][3]["scale"] = [0, 1, 1]
    result = inventory(doc, {"rotors": {"tilt": {"node": "tilt_control"}}})
    assert {(item["node"], item["reason"]) for item in result["excluded"]} >= {
        (3, "controlled_node_mesh"), (6, "singular_transform"), (7, "singular_transform")}


def test_mesh_or_node_extensions_are_not_silently_lost():
    doc = basic_document()
    doc["meshes"][0]["extensions"] = {"EXT_mesh_feature": {"id": 1}}
    doc["nodes"][4]["extensions"] = {"EXT_node_feature": {"id": 2}}
    doc["materials"][1]["alphaMode"] = "OPAQUE"
    result = inventory(doc, {})
    by_node = {(item["node"], item["primitive"]): item["reason"] for item in result["excluded"]}
    assert by_node[1, 0] == "mesh_extension"
    assert by_node[4, 0] == "node_extension"


def test_mesh_and_accessor_metadata_keep_their_original_owner():
    doc = basic_document()
    doc["meshes"][0]["extras"] = {"semantic": "seat"}
    result = inventory(doc, {})
    by_node = {(item["node"], item["primitive"]): item["reason"] for item in result["excluded"]}
    assert by_node[1, 0] == "mesh_metadata"
    doc["meshes"][0].pop("extras")
    doc["accessors"][0]["extras"] = {"authoring": "custom"}
    result = inventory(doc, {})
    by_node = {(item["node"], item["primitive"]): item["reason"] for item in result["excluded"]}
    assert by_node[1, 0] == "accessor_metadata"


def tiny_glb(path):
    doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
           "nodes": [{"name": "frame", "children": [1, 2]},
                     {"name": "left", "mesh": 0, "translation": [1, 0, 0]},
                     {"name": "right", "mesh": 1, "translation": [0, 2, 0], "scale": [2, 1, 1]}],
           "meshes": [], "materials": [{"name": "paint"}], "buffers": [{"byteLength": 0}],
           "bufferViews": [], "accessors": []}
    binary = bytearray()
    normal = 1 / np.sqrt(2)
    for name in ("left", "right"):
        positions = add_accessor(doc, binary, [(0, 0, 0), (1, 0, 0), (0, 1, 0)],
                                 kind="VEC3", component=5126, target=34962)
        normals = add_accessor(doc, binary, [(normal, normal, 0)] * 3,
                               kind="VEC3", component=5126, target=34962)
        tangents = add_accessor(doc, binary, [(1, 0, 0, 1)] * 3,
                                kind="VEC4", component=5126, target=34962)
        uv = add_accessor(doc, binary, [(0, 0), (1, 0), (0, 1)],
                          kind="VEC2", component=5126, target=34962)
        indices = add_accessor(doc, binary, [(0,), (1,), (2,)],
                               kind="SCALAR", component=5123, target=34963)
        doc["meshes"].append({"name": name, "primitives": [{"attributes": {
            "POSITION": positions, "NORMAL": normals, "TANGENT": tangents,
            "TEXCOORD_0": uv}, "indices": indices, "material": 0}]})
    write_glb(path, doc, binary)


def test_batch_glb_bakes_transforms_and_keeps_named_nodes(tmp_path):
    source, output = tmp_path / "source.glb", tmp_path / "derived.glb"
    tiny_glb(source)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    report = batch_glb(source, {}, output, digest)
    assert report["active_before"] == 2
    assert report["active_after"] == 1
    assert hashlib.sha256(source.read_bytes()).hexdigest() == digest
    doc, binary = read_glb(output)
    assert len(doc["meshes"]) == 1, "unreachable source meshes must not bloat the derivative"
    assert len(doc["accessors"]) == 5
    assert len(doc["bufferViews"]) == 5
    assert [node["name"] for node in doc["nodes"][:3]] == ["frame", "left", "right"]
    assert "mesh" not in doc["nodes"][1] and "mesh" not in doc["nodes"][2]
    assert doc["nodes"][0]["children"][-1] == 3
    primitive = doc["meshes"][doc["nodes"][3]["mesh"]]["primitives"][0]
    attrs = primitive["attributes"]
    positions = np.asarray(read_accessor(doc, binary, attrs["POSITION"]))
    assert np.allclose(positions, [[1, 0, 0], [2, 0, 0], [1, 1, 0],
                                   [0, 2, 0], [2, 2, 0], [0, 3, 0]])
    assert [row[0] for row in read_accessor(doc, binary, primitive["indices"])] == list(range(6))
    normals = np.asarray(read_accessor(doc, binary, attrs["NORMAL"]))
    tangents = np.asarray(read_accessor(doc, binary, attrs["TANGENT"]))
    assert np.allclose(normals[3], np.array([.5, 1, 0]) / np.linalg.norm([.5, 1, 0]))
    assert abs(float(np.dot(normals[3], tangents[3, :3]))) < 1e-6
    assert np.allclose(read_accessor(doc, binary, attrs["TEXCOORD_0"])[3:], [(0, 0), (1, 0), (0, 1)])
    repeated = tmp_path / "repeated.glb"
    batch_glb(source, {}, repeated, digest)
    assert repeated.read_bytes() == output.read_bytes()


def test_batch_glb_rejects_wrong_hash_or_source_overwrite(tmp_path):
    source = tmp_path / "source.glb"
    tiny_glb(source)
    with pytest.raises(ValueError, match="SHA"):
        batch_glb(source, {}, tmp_path / "bad.glb", "0" * 64)
    with pytest.raises(ValueError, match="source"):
        batch_glb(source, {}, source, hashlib.sha256(source.read_bytes()).hexdigest())


def test_batch_glb_preserves_normalized_integer_vertex_colors(tmp_path):
    source, output = tmp_path / "source.glb", tmp_path / "derived.glb"
    tiny_glb(source)
    doc, binary = read_glb(source)
    for mesh in doc["meshes"]:
        color = add_accessor(doc, binary, [(255, 30, 0, 255), (0, 128, 255, 64), (4, 5, 6, 7)],
                             kind="VEC4", component=5121, target=34962)
        doc["accessors"][color]["normalized"] = True
        mesh["primitives"][0]["attributes"]["COLOR_0"] = color
    write_glb(source, doc, binary)
    batch_glb(source, {}, output, hashlib.sha256(source.read_bytes()).hexdigest())
    result, payload = read_glb(output)
    attr = result["meshes"][0]["primitives"][0]["attributes"]["COLOR_0"]
    assert result["accessors"][attr]["componentType"] == 5121
    assert result["accessors"][attr]["normalized"] is True
    assert read_accessor(result, payload, attr) == [(255, 30, 0, 255), (0, 128, 255, 64),
                                                     (4, 5, 6, 7)] * 2


def test_batch_glb_bakes_rotation_into_positions_and_normals(tmp_path):
    source, output = tmp_path / "source.glb", tmp_path / "derived.glb"
    tiny_glb(source)
    doc, binary = read_glb(source)
    doc["nodes"][1]["rotation"] = [0, 0, np.sqrt(.5), np.sqrt(.5)]
    write_glb(source, doc, binary)
    batch_glb(source, {}, output, hashlib.sha256(source.read_bytes()).hexdigest())
    result, payload = read_glb(output)
    attrs = result["meshes"][0]["primitives"][0]["attributes"]
    positions = np.asarray(read_accessor(result, payload, attrs["POSITION"]))
    assert np.allclose(positions[:3], [[1, 0, 0], [1, 1, 0], [0, 0, 0]], atol=1e-6)
    normals = np.asarray(read_accessor(result, payload, attrs["NORMAL"]))
    assert np.allclose(normals[0], [-1 / np.sqrt(2), 1 / np.sqrt(2), 0], atol=1e-6)


def test_batch_glb_upgrades_indices_when_combined_vertices_exceed_uint16(tmp_path):
    source, output = tmp_path / "source.glb", tmp_path / "derived.glb"
    doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
           "nodes": [{"name": "frame", "children": [1, 2]},
                     {"name": "left", "mesh": 0}, {"name": "right", "mesh": 1}],
           "meshes": [], "buffers": [{"byteLength": 0}], "bufferViews": [], "accessors": []}
    binary = bytearray()
    for name in ("left", "right"):
        positions = add_accessor(doc, binary, [(float(i), 0., 0.) for i in range(33_000)],
                                 kind="VEC3", component=5126, target=34962)
        indices = add_accessor(doc, binary, [(0,), (32_998,), (32_999,)],
                               kind="SCALAR", component=5123, target=34963)
        doc["meshes"].append({"name": name, "primitives": [{"attributes": {"POSITION": positions},
                                                               "indices": indices}]})
    write_glb(source, doc, binary)
    batch_glb(source, {}, output, hashlib.sha256(source.read_bytes()).hexdigest())
    result, payload = read_glb(output)
    primitive = result["meshes"][0]["primitives"][0]
    indices = primitive["indices"]
    assert result["accessors"][indices]["componentType"] == 5125
    assert [row[0] for row in read_accessor(result, payload, indices)] == [0, 32_998, 32_999,
                                                                          33_000, 65_998, 65_999]


def test_batch_glb_preserves_an_inactive_scene_mesh(tmp_path):
    source, output = tmp_path / "source.glb", tmp_path / "derived.glb"
    tiny_glb(source)
    doc, binary = read_glb(source)
    doc["nodes"].append({"name": "inactive_part", "mesh": 0})
    doc["scenes"].append({"nodes": [3]})
    write_glb(source, doc, binary)
    batch_glb(source, {}, output, hashlib.sha256(source.read_bytes()).hexdigest())
    result, _ = read_glb(output)
    assert result["scenes"][1]["nodes"] == [3]
    assert result["nodes"][3]["name"] == "inactive_part"
    assert len(result["meshes"][result["nodes"][3]["mesh"]]["primitives"]) == 1
