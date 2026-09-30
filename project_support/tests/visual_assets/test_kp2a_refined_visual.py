"""KP-2A detail is an additive visual derivative, not a new aircraft."""
import hashlib
import json
import sys
from pathlib import Path

import pytest
import numpy as np

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "project_support/tools/visual_assets"))


def _paths():
    folder = ROOT / "digital_twin/model_library/visual_assets/aircraft/civilian/kp2a"
    return folder, folder / "detailed_cabin_model.glb", folder / "flight_kp2a_refined_model.glb"


def _descendants(doc, root):
    found = set()
    todo = list(doc["nodes"][root].get("children", []))
    while todo:
        index = todo.pop()
        found.add(doc["nodes"][index]["name"])
        todo.extend(doc["nodes"][index].get("children", []))
    return found


def test_refined_model_has_door_and_mechanism_hierarchy():
    from split_rotor_nodes import read_glb
    _, _, output = _paths()
    doc, _ = read_glb(output)
    nodes = {node.get("name"): index for index, node in enumerate(doc["nodes"])}
    for side in ("L", "R"):
        moving = _descendants(doc, nodes[f"KP2_front_{side}"])
        assert f"KP2A_{side}_motor_fins" in moving
        assert f"KP2A_{side}_bearing_yoke" in moving
        assert f"KP2A_{side}_moving_lug" in moving
        assert f"KP2A_{side}_fixed_lug" not in moving
        assert f"KP2A_{side}_link_barrel" in nodes
        assert f"KP2A_{side}_link_piston" in nodes
    for side in ("left", "right"):
        door = _descendants(doc, nodes[f"Ground_door_{side}"])
        assert f"KP2A_handle_{side}" in door
        assert f"KP2A_door_seal_{side}" in door
        assert f"KP2A_window_trim_{side}" in door


def test_link_geometry_closes_for_every_degree():
    from kp2a_detail_geometry import link_endpoints
    folder, _, _ = _paths()
    specs = json.loads((folder / "asset.json").read_text(encoding="utf-8"))["flight_visual"]["rotors"]["tilt"]["links"]
    assert len(specs) == 2
    for spec in specs:
        for degree in range(91):
            ends = link_endpoints(spec, degree)
            assert ends["length"] > 0.12
            assert ends["gap"] <= 0.005


def test_original_and_logos_remain_untouched():
    folder, _, _ = _paths()
    hashes = {
        "model.glb": "86ed3f279648204da03017b02f9907ec45f994052434b5ffe122f6b665814c90",
        "KADA_Logo.png": "a2074b99d3491a0b7b8c58fb45f6c02ae68d77d051ffb8e0a05885c3526bd773",
        "VIBUM_Logo.png": "65480b3cbc5c18acfa2178fc66072874fce721bfb83ed89f54e354fae0e42b9a",
    }
    for name, expected in hashes.items():
        path = folder / name if name == "model.glb" else folder / "decals" / name
        assert hashlib.sha256(path.read_bytes()).hexdigest() == expected


def test_builder_refuses_stale_input_without_publishing(tmp_path):
    from build_kp2a_refined_visual import build_refined
    folder, source, _ = _paths()
    output = tmp_path / "candidate.glb"
    metadata = tmp_path / "asset.json"
    metadata.write_bytes((folder / "asset.json").read_bytes())
    before = metadata.read_bytes()
    with pytest.raises(ValueError, match="input changed"):
        build_refined(source, output, metadata, expected_sha256="0" * 64)
    assert not output.exists()
    assert metadata.read_bytes() == before


def test_refinement_builder_accepts_a_published_batch_as_previous_flight_path():
    from build_kp2a_refined_visual import rebuildable_flight_path
    assert rebuildable_flight_path("flight_kp2a_batched_model.glb",
                                   "detailed_cabin_model.glb", "flight_kp2a_refined_model.glb")
    assert not rebuildable_flight_path("other_aircraft.glb",
                                       "detailed_cabin_model.glb", "flight_kp2a_refined_model.glb")


def test_published_metadata_matches_batched_output_and_refined_source():
    folder, source, output = _paths()
    asset = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    published = folder / asset["flight_visual"]["path"]
    assert published.name == "flight_kp2a_batched_model.glb"
    assert asset["flight_visual"]["bytes"] == published.stat().st_size
    assert asset["flight_visual"]["sha256"] == hashlib.sha256(published.read_bytes()).hexdigest()
    assert output.exists(), "the refined source remains available for deterministic rebatching"
    assert asset["flight_visual"]["source_cabin_sha256"] == hashlib.sha256(source.read_bytes()).hexdigest()


def test_original_blades_and_airframe_axes_are_preserved():
    from split_rotor_nodes import read_accessor, read_glb
    _, source, output = _paths()
    before, binary_before = read_glb(source)
    after, binary_after = read_glb(output)
    for suffix in ("PropellerA_CW_L", "PropellerA_CCW_R",
                   "PropellerB_CCW_L", "PropellerB_CW_R"):
        def rotor(doc):
            return next(n for n in doc["nodes"] if n.get("name", "").endswith(suffix)
                        and n.get("name", "").startswith("AeroDTExport"))
        a, b = rotor(before), rotor(after)
        assert a.get("translation") == b.get("translation")
        assert a.get("rotation") == b.get("rotation")
        for old, new in zip(before["meshes"][a["mesh"]]["primitives"],
                            after["meshes"][b["mesh"]]["primitives"]):
            for key in ("POSITION", "TEXCOORD_0"):
                if key in old["attributes"]:
                    assert read_accessor(before, binary_before, old["attributes"][key]) == \
                           read_accessor(after, binary_after, new["attributes"][key])
            assert read_accessor(before, binary_before, old["indices"]) == \
                   read_accessor(after, binary_after, new["indices"])


@pytest.mark.parametrize("suffix", ("PropellerA_CW_L", "PropellerA_CCW_R"))
def test_front_attachments_do_not_cover_the_original_black_spinner(suffix):
    """Keep the front's complete pointed spinner free of a second cap."""
    from build_ground_doors import matrix
    from split_rotor_nodes import read_accessor, read_glb
    _, source, output = _paths()
    before, _ = read_glb(source)
    after, binary = read_glb(output)
    rotor = next(n for n in after["nodes"] if n.get("name", "").endswith(suffix)
                 and n.get("name", "").startswith("AeroDTExport"))
    original = next(n for n in before["nodes"] if n.get("name") == rotor["name"])
    hub = after["meshes"][rotor["mesh"]]["primitives"][0]
    old_hub = before["meshes"][original["mesh"]]["primitives"][0]
    assert after["materials"][hub["material"]] == before["materials"][old_hub["material"]]
    pending = [(child, np.eye(4)) for child in rotor.get("children", [])]
    while pending:
        index, parent = pending.pop()
        child = after["nodes"][index]
        transform = parent @ matrix(child)
        pending.extend((i, transform) for i in child.get("children", []))
        if "mesh" not in child:
            continue
        for primitive in after["meshes"][child["mesh"]]["primitives"]:
            xyz = np.asarray(read_accessor(after, binary, primitive["attributes"]["POSITION"]))
            xyz = (np.c_[xyz, np.ones(len(xyz))] @ transform.T)[:, :3]
            inside_hub = np.hypot(xyz[:, 0], xyz[:, 2]) < .235
            assert not np.any(inside_hub & (xyz[:, 1] > .04)), child["name"]


@pytest.mark.parametrize("suffix", ("PropellerB_CCW_L", "PropellerB_CW_R"))
def test_rear_rotor_has_a_low_black_cap_seated_on_its_hub(suffix):
    from split_rotor_nodes import read_accessor, read_glb
    _, _, output = _paths()
    doc, binary = read_glb(output)
    rotor = next(n for n in doc["nodes"] if n.get("name", "").endswith(suffix)
                 and n.get("name", "").startswith("AeroDTExport"))
    caps = [doc["nodes"][i] for i in rotor.get("children", [])
            if doc["nodes"][i].get("name") == f"KP2A_{suffix}_black_cap"]
    assert len(caps) == 1, "each rear hub needs one cap rotating with that rotor"
    cap = caps[0]
    assert not any(key in cap for key in ("translation", "rotation", "scale", "matrix"))
    hub = doc["meshes"][rotor["mesh"]]["primitives"][0]
    primitive = doc["meshes"][cap["mesh"]]["primitives"][0]
    # Reuse the actual black satin finish, including its texture coordinates,
    # rather than introducing a differently colored shell.
    assert primitive["material"] == hub["material"]
    xyz = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
    uv = read_accessor(doc, binary, primitive["attributes"]["TEXCOORD_0"])
    assert len(uv) == len(xyz) and np.isfinite(uv).all()
    source = np.asarray(read_accessor(doc, binary, hub["attributes"]["POSITION"]))
    top = source[:, 1].max()
    rim = source[source[:, 1] > top - .002]
    radius = np.hypot(xyz[:, 0], xyz[:, 2])
    rim_radius = np.hypot(rim[:, 0], rim[:, 2]).max()
    assert top - .003 <= xyz[:, 1].min() <= top
    assert .12 < xyz[:, 1].max() - top < .17
    assert abs(radius.max() - rim_radius) < .001
    assert radius[xyz[:, 1] > xyz[:, 1].max() - 1e-5].max() < 1e-5
    upper = radius[xyz[:, 1] > top + .10]
    assert upper.max() < radius.max() * .8, "dome must taper instead of flaring like a hat"


def test_rounded_cap_is_closed_outward_and_smooth_at_the_pole():
    from collections import Counter
    from kp2a_detail_geometry import MeshBatch
    cap = MeshBatch()
    cap.rounded_spinner(.193, .336, .224)
    xyz, normals = np.asarray(cap.points), np.asarray(cap.normals)
    triangles = np.asarray(cap.indices).reshape(-1, 3)
    faces = xyz[triangles]
    crosses = np.cross(faces[:, 1] - faces[:, 0], faces[:, 2] - faces[:, 0])
    assert np.all(np.linalg.norm(crosses, axis=1) > 1e-10)
    assert np.all(np.einsum("ij,ij->i", crosses, normals[triangles].mean(axis=1)) > 0)
    apex = np.isclose(xyz[:, 1], .336, atol=1e-7)
    assert np.allclose(xyz[apex][:, (0, 2)], 0, atol=1e-8)
    assert np.allclose(normals[apex], [0, 1, 0], atol=1e-7)
    welded = [tuple(p.round(7)) for p in xyz]
    edges = Counter(tuple(sorted((welded[t[i]], welded[t[(i+1) % 3]])))
                    for t in triangles for i in range(3))
    assert set(edges.values()) == {2}, "no open tip or bottom, including at the longitude seam"


@pytest.mark.parametrize("side", ("L", "R"))
def test_legacy_actuator_tail_is_removed_without_changing_bearings(side):
    """The old rigid actuator tail must not hang below the tilt cover in VTOL."""
    from split_rotor_nodes import read_accessor, read_glb
    _, source, output = _paths()
    before, binary_before = read_glb(source)
    after, binary_after = read_glb(output)
    def steel(doc):
        node = next(n for n in doc["nodes"] if n.get("name", "").endswith(f"_KP2A_TiltRotor_{side}"))
        return next(p for p in doc["meshes"][node["mesh"]]["primitives"]
                    if doc["materials"][p["material"]]["name"] == "MI_Metal_Steel")
    old, new = steel(before), steel(after)
    positions = np.asarray(read_accessor(before, binary_before, old["attributes"]["POSITION"]))
    old_triangles = np.asarray(read_accessor(before, binary_before, old["indices"])).reshape(-1, 3)
    new_triangles = np.asarray(read_accessor(after, binary_after, new["indices"])).reshape(-1, 3)
    # Hand-inspected source: isolated 516-face actuator tail ends at x=1.62015;
    # all other steel parts start at x=1.68545. No housing/bearing is discarded.
    keep = np.all(positions[old_triangles, 0] > 1.65, axis=1)
    assert int((~keep).sum()) == 516
    np.testing.assert_array_equal(new_triangles, old_triangles[keep])
    for key in ("POSITION", "TEXCOORD_0"):
        assert read_accessor(after, binary_after, new["attributes"][key]) == \
               read_accessor(before, binary_before, old["attributes"][key])


@pytest.mark.parametrize("side,sign", (("L", -1), ("R", 1)))
def test_retired_shaft_aperture_is_closed_by_a_flush_tilting_panel(side, sign):
    from split_rotor_nodes import read_accessor, read_glb
    _, _, output = _paths()
    doc, binary = read_glb(output)
    cover = next(n for n in doc["nodes"] if n.get("name", "").endswith(f"KP2A_TiltRotorCover_{side}"))
    panels = [doc["nodes"][i] for i in cover.get("children", [])
              if doc["nodes"][i].get("name") == f"KP2A_{side}_actuator_blank"]
    assert len(panels) == 1, "removing the tail must not leave its open cover aperture"
    primitive = doc["meshes"][panels[0]["mesh"]]["primitives"][0]
    xyz = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
    low, high = xyz.min(axis=0), xyz.max(axis=0)
    # Inspected opening in the source cover: 0.2101 by 0.1428 local metres.
    assert 1.5118 < low[0] < 1.5158 < high[0] < 1.522
    assert low[1] < -.0744 and high[1] > .1357
    assert low[2] < sign * 2.2499 - .0714
    assert high[2] > sign * 2.2499 + .0714
    assert high[1] - low[1] < .23 and high[2] - low[2] < .17


def test_published_derivative_repaired_inherited_nonunit_normals():
    from split_rotor_nodes import read_accessor, read_glb
    _, _, output = _paths()
    doc, binary = read_glb(output)
    for index in {primitive["attributes"]["NORMAL"] for mesh in doc["meshes"]
                  for primitive in mesh["primitives"] if "NORMAL" in primitive.get("attributes", {})}:
        lengths = np.linalg.norm(read_accessor(doc, binary, index), axis=1)
        assert np.allclose(lengths, 1, atol=1e-4)


def test_builder_never_overwrites_its_input():
    from build_kp2a_refined_visual import build_refined
    folder, source, _ = _paths()
    with pytest.raises(ValueError, match="must differ"):
        build_refined(source, source, folder / "asset.json", expected_sha256=hashlib.sha256(source.read_bytes()).hexdigest())


def test_rebuilding_the_visual_does_not_repeat_its_metadata_note(tmp_path):
    from build_kp2a_refined_visual import build_refined
    folder, source, published = _paths()
    for relative in ("asset.json", "model.glb", "decals/KADA_Logo.png", "decals/VIBUM_Logo.png"):
        target = tmp_path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes((folder / relative).read_bytes())
    output, metadata = tmp_path / published.name, tmp_path / "asset.json"
    expected = hashlib.sha256(source.read_bytes()).hexdigest()
    build_refined(source, output, metadata, expected_sha256=expected)
    first = hashlib.sha256(output.read_bytes()).hexdigest()
    build_refined(source, output, metadata, expected_sha256=expected)
    assert hashlib.sha256(output.read_bytes()).hexdigest() == first
    note = json.loads(metadata.read_text(encoding="utf-8"))["flight_visual"]["note"]
    assert note.count("KP-2A surface/mechanism/door detail;") == 1
