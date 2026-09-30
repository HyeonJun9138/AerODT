"""The trial GLB must preserve the visible KP2A seats before product adoption."""
import copy
import hashlib
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))
SOURCE = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian/kp2a/flight_kp2a_refined_model.glb"


def test_upholstery_trial_preserves_mesh_and_world_positions(tmp_path):
    from instance_kp2a_upholstery import EXPECTED_SHA, TARGET_NAMES, build_candidate
    from split_rotor_nodes import read_accessor, read_glb

    before_bytes = SOURCE.read_bytes()
    assert hashlib.sha256(before_bytes).hexdigest() == EXPECTED_SHA
    output = tmp_path / "instanced.glb"
    report = build_candidate(SOURCE, output)
    before, old_binary = read_glb(SOURCE)
    after, new_binary = read_glb(output)
    assert SOURCE.read_bytes() == before_bytes
    assert report["active_primitives_before"] == 328
    assert report["active_primitives_after"] == 280
    assert report["instances"] == 7
    assert output.stat().st_size < SOURCE.stat().st_size + 4096
    assert "EXT_mesh_gpu_instancing" in after["extensionsRequired"]

    old_names = {node.get("name"): index for index, node in enumerate(before["nodes"])}
    new_names = {node.get("name"): index for index, node in enumerate(after["nodes"])}
    candidate = after["nodes"][new_names["Cabin_upholstery_instanced"]]
    assert candidate["mesh"] == before["nodes"][old_names[TARGET_NAMES[0]]]["mesh"]
    assert new_names["Cabin_upholstery_instanced"] in after["nodes"][new_names["AeroDT_Cabin"]]["children"]
    accessor = candidate["extensions"]["EXT_mesh_gpu_instancing"]["attributes"]["TRANSLATION"]
    translations = read_accessor(after, new_binary, accessor)
    assert len(translations) == 7

    old_parents = {child: index for index, node in enumerate(before["nodes"])
                   for child in node.get("children", [])}
    for name, translation in zip(TARGET_NAMES, translations):
        old_index = old_names[name]
        assert new_names[name] == old_index, "the runtime-visible node identity remains"
        assert "mesh" not in after["nodes"][old_index]
        assert after["nodes"][old_index].get("name") == name
        parent_translation = before["nodes"][old_parents[old_index]]["translation"]
        for original, encoded in zip(parent_translation, translation):
            assert encoded == pytest.approx(original, abs=1e-7)
        for primitive in before["meshes"][candidate["mesh"]]["primitives"]:
            positions = read_accessor(before, old_binary, primitive["attributes"]["POSITION"])
            for vertex in (positions[0], positions[len(positions)//2], positions[-1]):
                original_world = [value + offset for value, offset in zip(vertex, parent_translation)]
                instanced_world = [value + offset for value, offset in zip(vertex, translation)]
                assert instanced_world == pytest.approx(original_world, abs=1e-6)


def test_upholstery_trial_rejects_moved_seat_hierarchy():
    from instance_kp2a_upholstery import make_instanced_doc
    from split_rotor_nodes import read_glb

    document, binary = read_glb(SOURCE)
    unsafe = copy.deepcopy(document)
    seat = next(node for node in unsafe["nodes"] if node.get("name") == "Cabin_passenger_01")
    seat["rotation"] = [0, 0, 0.01, 0.99995]
    with pytest.raises(ValueError, match="unsupported seat transform"):
        make_instanced_doc(unsafe, binary)


def test_upholstery_trial_rejects_animated_seat_parent():
    """An animated parent would move the old cushion but not the new instance."""
    from instance_kp2a_upholstery import make_instanced_doc
    from split_rotor_nodes import read_glb

    document, binary = read_glb(SOURCE)
    unsafe = copy.deepcopy(document)
    seat_index = next(index for index, node in enumerate(unsafe["nodes"])
                      if node.get("name") == "Cabin_passenger_01")
    unsafe["animations"] = [{"channels": [{"target": {"node": seat_index, "path": "translation"}}]}]
    with pytest.raises(ValueError, match="animated seat hierarchy"):
        make_instanced_doc(unsafe, binary)


def test_upholstery_trial_rejects_changed_source(tmp_path):
    from instance_kp2a_upholstery import build_candidate

    wrong = tmp_path / "wrong.glb"
    wrong.write_bytes(b"not the pinned airframe")
    output = tmp_path / "candidate.glb"
    with pytest.raises(ValueError, match="input changed"):
        build_candidate(wrong, output)
    assert not output.exists()
