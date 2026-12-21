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
        # 2026-11-24: one cowl turns with the nacelle; the boom tip that cradles its drum stays with the boom.
        assert f"KP2A_{side}_tilt_cowl" in moving
        assert f"KP2A_{side}_boom_tip_cradle" in nodes and f"KP2A_{side}_boom_tip_cradle" not in moving
        for retired in ("motor_fins", "gearbox_bolts", "actuator_blank", "blank_fasteners"):
            assert f"KP2A_{side}_{retired}" not in nodes
        # The tilt joint: what turns with the nacelle, what the boom holds, and the actuators between them.
        for part in ("tilt_spindle", "tilt_horns", "tilt_horn_pins", "tilt_cable_gland"):
            assert f"KP2A_{side}_{part}" in moving
        for part in ("tilt_fork", "tilt_bearings", "tilt_stops", "tilt_stop_pads", "tilt_rvdt", "tilt_hv_cables",
                     "ema_main_trunnion", "ema_standby_trunnion"):
            assert f"KP2A_{side}_{part}" in nodes and f"KP2A_{side}_{part}" not in moving
        for name in ("main", "standby"):
            for part in ("body", "rod"):
                assert f"KP2A_{side}_ema_{name}_{part}" in nodes and f"KP2A_{side}_ema_{name}_{part}" not in moving
        for retired in ("bearing_yoke", "moving_lug", "fixed_lug", "link_barrel", "link_piston", "cover_seams_vents"):
            assert f"KP2A_{side}_{retired}" not in nodes
    for side in ("left", "right"):
        door = _descendants(doc, nodes[f"Ground_door_{side}"])
        assert f"KP2A_handle_{side}" in door
        assert f"KP2A_door_seal_{side}" in door
        assert f"KP2A_window_trim_{side}" in door


@pytest.mark.parametrize("name,side", (("left", 1), ("right", -1)))
def test_door_rotates_at_its_forward_skin_and_clears_the_landing_gear(name, side):
    from build_kp2a_refined_visual import Surface, _mesh_triangles, world_matrices
    from split_rotor_nodes import read_glb

    _, source, output = _paths()
    before, old_binary = read_glb(source)
    after, binary = read_glb(output)
    old_node = next(i for i, node in enumerate(before["nodes"])
                    if node.get("name") == f"Ground_door_{name}")
    nodes = {node.get("name"): index for index, node in enumerate(after["nodes"])}
    worlds = world_matrices(after)
    pivot = worlds[nodes[f"Ground_door_{name}"]]
    old_transform = world_matrices(before)[old_node]
    skin = Surface(_mesh_triangles(before, old_binary, old_node, old_transform), side)
    np.testing.assert_allclose(worlds[nodes[f"KP2A_door_panel_{name}"]], old_transform,
                               rtol=0, atol=1e-12)
    assert f"KP2A_hinge_moving_{name}" in _descendants(after, nodes[f"Ground_door_{name}"])
    assert nodes[f"KP2A_hinge_fixed_{name}"] in after["scenes"][after.get("scene", 0)]["nodes"]
    origin, axis = pivot[:3, 3], pivot[:3, 1]
    assert axis[1] > .98 and side * axis[2] > .03
    for y in (.830, .975):
        pin = origin + axis * ((y-origin[1]) / axis[1])
        panel = skin.point(.72, y)
        assert .006 < side * (pin[2]-panel[2]) < .015
        assert abs(pin[0]-panel[0]) < .002
    panel = _mesh_triangles(after, binary, nodes[f"KP2A_door_panel_{name}"],
                            worlds[nodes[f"KP2A_door_panel_{name}"]]).reshape(-1, 3)
    stationary = _mesh_triangles(after, binary, nodes[f"KP2A_fixed_sill_{name}"],
                                 worlds[nodes[f"KP2A_fixed_sill_{name}"]])
    assert stationary[:, :, 1].max() == pytest.approx(.74)
    assert panel[:, 1].min() == pytest.approx(.7425)
    sill_cap = nodes[f"KP2A_fixed_sill_cap_{name}"]
    assert sill_cap in after["nodes"][nodes[f"KP2A_fixed_sill_{name}"]]["children"]
    cap = _mesh_triangles(after, binary, sill_cap, worlds[sill_cap])
    np.testing.assert_allclose(cap[:, :, 1], .74, atol=1e-7)
    lower_edge = panel[panel[:, 1] < .8]
    lower_in_pivot = (np.c_[lower_edge, np.ones(len(lower_edge))] @ np.linalg.inv(pivot).T)
    latch = np.r_[skin.point(.17, .90), 1.]
    closed_in_pivot = np.linalg.solve(pivot, latch)
    for degrees in (15, 39, 78):
        c, s = np.cos(np.deg2rad(degrees)), side*np.sin(np.deg2rad(degrees))
        turn = np.array([[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0], [0, 0, 0, 1]])
        opened = pivot @ turn @ closed_in_pivot
        assert side * (opened[2]-latch[2]) > .5 * abs(s)
        assert (lower_in_pivot @ (pivot @ turn).T)[:, 1].min() > .69


@pytest.mark.parametrize("side,number", (("left", 1), ("right", 2)))
def test_side_marks_sit_whole_aft_of_the_doors(side, number):
    """2026-11-25 (kp2a_exterior_trim.py): the side marks moved off the door onto the aft fuselage, so the door
    seam no longer cuts them and no part of a mark turns with the door."""
    from build_kp2a_refined_visual import _mesh_triangles, world_matrices
    from split_rotor_nodes import read_glb

    _, _, refined = _paths()
    doc, binary = read_glb(refined)
    nodes = {n.get("name"): i for i, n in enumerate(doc["nodes"])}
    worlds = world_matrices(doc)
    assert f"KP2A_door_livery_{side}" not in nodes
    index = nodes[f"KP2A_LogoDecal_{number}_GEN_VARIABLE_restored"]
    mark = _mesh_triangles(doc, binary, index, worlds[index]).reshape(-1, 3)
    assert mark[:, 0].max() < .05 and mark[:, 0].min() > -.90          # between the door (x .10) and the tail
    assert .80 < mark[:, 1].min() and mark[:, 1].max() < 1.06           # below the service panel (y 1.10)
    sign = 1 if side == "left" else -1
    assert (sign * mark[:, 2] > .2).all()                                # on its own side's skin


def test_contoured_seats_follow_the_boarding_floor_and_occupants():
    from build_kp2a_refined_visual import _mesh_triangles, world_matrices
    from kp2a_cabin_finish import PILOT_SEAT_SCALE, SEATS
    from split_rotor_nodes import read_glb

    folder, input_path, output = _paths()
    before, _ = read_glb(input_path)
    after, binary = read_glb(output)
    old_nodes = {n.get("name"): i for i, n in enumerate(before["nodes"])}
    new_nodes = {n.get("name"): i for i, n in enumerate(after["nodes"])}
    old_world, new_world = world_matrices(before), world_matrices(after)
    np.testing.assert_array_equal(old_world[old_nodes["Cabin_sidestick"]], new_world[new_nodes["Cabin_sidestick"]])
    # The pilot's seat stands where it stood, at its true size since 2026-12-14 (kp2a_cabin_finish.PILOT_SEAT_SCALE).
    old_pilot, new_pilot = old_world[old_nodes["Cabin_pilot"]], new_world[new_nodes["Cabin_pilot"]]
    np.testing.assert_allclose(new_pilot[:3, 3], old_pilot[:3, 3])
    np.testing.assert_allclose(np.linalg.norm(new_pilot[:3, :3], axis=0),
                               np.linalg.norm(old_pilot[:3, :3], axis=0) * PILOT_SEAT_SCALE)
    meta = json.loads((folder / "asset.json").read_bytes())
    flight, cockpit = meta["flight_visual"], meta["cockpit"]
    scale = flight["display_extent_m"] / flight["measured_extent_m"]
    door = cockpit["ground_door"]
    cabin = door["cabin_path"]
    floor = new_nodes["KP2A_boarding_floor"]
    floor_points = _mesh_triangles(after, binary, floor, new_world[floor]).reshape(-1, 3)
    floor_y = .639
    assert np.isclose(floor_points[:, 1], floor_y, rtol=0, atol=1e-6).any()
    assert floor_points[:,1].max()*scale == pytest.approx(door["height_m"])
    assert cabin["floor_height_m"] == pytest.approx(floor_y*scale)
    assert 0 < door["height_m"]-cabin["floor_height_m"] < .20
    rows = {}
    for i, (name, view, approach) in enumerate(
        zip(SEATS[1:], cockpit["viewpoints"], cabin["seat_approaches_m"], strict=True)
    ):
        seat = new_world[new_nodes[name]]
        occupant = new_world[new_nodes[view["occupant_node"]]]
        np.testing.assert_array_equal(seat[:3, 3], occupant[:3, 3])
        np.testing.assert_allclose(seat[:3, :3], occupant[:3, :3]/cockpit["occupant_default_scale"])
        assert view["forward"] == ([-1, 0, 0] if i < 2 else [1, 0, 0])
        assert seat[0, 0]*view["forward"][0] > 0
        assert view["eye"][2] == pytest.approx(seat[2, 3])
        assert 0 < approach[1] / (seat[2, 3]*scale) <= 1
        assert abs(approach[1]/scale - seat[2, 3]) < .06
        assert (approach[0]/scale - seat[0, 3])*view["forward"][0] > .20
        child = new_nodes[name+"_upholstery"]
        points = _mesh_triangles(after, binary, child, new_world[child])
        rows.setdefault(view["forward"][0], []).append(points[:, :, 0])
        assert not (points[:, :, 0].min() < door["forward_m"]/scale < points[:, :, 0].max())
    # Four full-size seats fill the 1.44 m cabin across (true size, 2026-12-14): people step in at the door into
    # the cross aisle between the two facing rows, and turn to their seats from there.
    cross_aisle = (min(x.min() for x in rows[-1]) - max(x.max() for x in rows[1])) * scale
    assert cross_aisle > .75
    assert cabin["walk_width_m"] < cross_aisle
    parts = [after["nodes"][new_nodes[name + "_upholstery"]]["mesh"] for name in SEATS]
    assert len(parts) == 5 and len(set(parts)) == 1
    upholstery = after["meshes"][parts[0]]
    assert upholstery["name"] == "KP2A_contoured_upholstery"
    assert {"KP2A_cabin_leather", "KP2A_cabin_insert", "KP2A_cabin_stitch"} <= {
        after["materials"][prim["material"]]["name"] for prim in upholstery["primitives"]}


def test_legacy_side_trim_does_not_cross_the_boarding_openings():
    from split_rotor_nodes import read_accessor, read_glb

    def trim_triangles(path, material):
        doc, binary = read_glb(path)
        cabin = next(node for node in doc["nodes"] if node.get("name") == "detailed_cabin_20260923")
        primitive, = [p for p in doc["meshes"][cabin["mesh"]]["primitives"]
                      if doc["materials"][p["material"]]["name"] == "detailed_cabin_20260923_"+material]
        vertices = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
        ids = np.asarray(read_accessor(doc, binary, primitive["indices"])).reshape(-1, 3)
        triangles = vertices[ids]
        return triangles[triangles[:, :, 1].max(axis=1) < 1.24]

    _, source, output = _paths()
    before, after = trim_triangles(source, "rubber"), trim_triangles(output, "rubber")
    # One 16-triangle tube and one 12-triangle upright per side.
    assert len(before) - len(after) == 2 * (16 + 12)
    for side in (-1, 1):
        positions = after * [1, 1, side]
        low, high = positions.min(axis=1), positions.max(axis=1)
        crossing = ((high > [.10, .70, .42]) & (low < [.72, .81, .44])).all(axis=1)
        assert not crossing.any()
    # The unsupported grab handle in the same bay is separate from the seats. Counted ahead of the cabin kit's rear
    # wall: that wall and what hung on it are taken out with it (kp2a_cabin_liner.py).
    from kp2a_cabin_liner import REAR_WALL
    ahead = lambda triangles: triangles[triangles.mean(axis=1)[:, 0] >= REAR_WALL]
    assert len(ahead(trim_triangles(source, "metal"))) - len(ahead(trim_triangles(output, "metal"))) == 96


def test_link_geometry_closes_for_every_degree():
    from kp2a_detail_geometry import link_endpoints
    folder, _, _ = _paths()
    specs = json.loads((folder / "asset.json").read_text(encoding="utf-8"))["flight_visual"]["rotors"]["tilt"]["links"]
    assert len(specs) == 4 and sorted(spec["side"] for spec in specs) == ["L", "L", "R", "R"]
    for spec in specs:
        assert spec["style"] == "ema"
        pivot, lengths = np.asarray(spec["pivot"]), []
        horn = np.linalg.norm((np.asarray(spec["moving_at_cruise"]) - pivot)[:2])
        for degree in range(91):
            ends = link_endpoints(spec, degree)
            # The rod's inner end stays inside the screw tube, and its eye never passes the trunnion.
            assert ends["gap"] == 0 and ends["length"] > spec["rod_length"]
            assert spec["tube"][0] <= ends["rod_inner"] <= spec["tube"][1]
            assert np.linalg.norm((ends["moving"] - pivot)[:2]) == pytest.approx(horn, abs=1e-12)
            lengths.append(ends["length"])
        # The stroke runs one way from hover to cruise: the screw never reverses mid-transition.
        assert lengths == sorted(lengths) or lengths == sorted(lengths, reverse=True)


def test_tilt_joint_is_sized_with_positive_margins_and_a_working_lever_arm():
    from kp2a_tilt_joint import HORN_M, kinematics
    folder, _, _ = _paths()
    meta = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
    joint = meta["flight_visual"]["rotors"]["tilt"]["joint"]
    scale = meta["flight_visual"]["display_extent_m"] / meta["flight_visual"]["measured_extent_m"]
    assert joint["design_limit_kNm"] >= max(regime["limit_kNm"] for regime in joint["hinge_moment"].values())
    assert joint["design_ultimate_kNm"] == pytest.approx(1.5 * joint["design_limit_kNm"])
    assert joint["actuator"]["buckling_margin"] > 0
    assert joint["spindle"]["margin_bending"] > 0 and joint["spindle"]["margin_torsion"] > 0
    assert 1.5 * joint["bearing"]["limit_radial_kN"] < joint["bearing"]["static_rating_kN"]
    # The old link passed 14 mm from the axis at hover; the horn now keeps at least 0.7 of its length. The joint keeps
    # the shape it was laid out with at the 13.2 m display and is drawn `size` as large at the true size (2026-12-14).
    from kp2a_scale import LAYOUT_METRES_PER_UNIT
    kin = kinematics(LAYOUT_METRES_PER_UNIT)
    assert min(kin["arms"]) * LAYOUT_METRES_PER_UNIT >= 0.69 * HORN_M
    size = scale / LAYOUT_METRES_PER_UNIT
    assert min(joint["actuator"]["arms_m"].values()) >= 0.10 * size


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
        blades = next(after["nodes"][index] for index in b["children"]
                      if after["nodes"][index]["name"] == f"KP2A_{suffix}_blades")
        assert not any(key in blades for key in ("translation", "rotation", "scale", "matrix"))
        before_parts = before["meshes"][a["mesh"]]["primitives"]
        after_parts = after["meshes"][b["mesh"]]["primitives"] + after["meshes"][blades["mesh"]]["primitives"]
        assert len(before_parts) == len(after_parts) == 2
        # The spinner is the acquired one, untouched.
        old, new = before_parts[0], after_parts[0]
        for key in ("POSITION", "TEXCOORD_0"):
            assert read_accessor(before, binary_before, old["attributes"][key]) == \
                   read_accessor(after, binary_after, new["attributes"][key])
        assert read_accessor(before, binary_before, old["indices"]) == read_accessor(after, binary_after, new["indices"])
        # Since 2026-11-24 the blades are shaped from the hover rotor design (kp2a_propeller_blades.py); they keep
        # the acquired rotor's tip radius and blade plane, so the tip paint, blur disc and clearances are unchanged.
        old_p = np.asarray(read_accessor(before, binary_before, before_parts[1]["attributes"]["POSITION"]))
        new_p = np.asarray(read_accessor(after, binary_after, after_parts[1]["attributes"]["POSITION"]))
        old_r, new_r = np.hypot(old_p[:, 0], old_p[:, 2]), np.hypot(new_p[:, 0], new_p[:, 2])
        assert abs(new_r.max() - old_r.max()) < 1e-4
        plane = lambda p, r: np.median(p[r > .65 * r.max(), 1])  # noqa: E731
        assert abs(plane(new_p, new_r) - plane(old_p, old_r)) < .01


def test_published_motion_blur_matches_its_blade_sweep_and_preserves_spinner():
    from split_rotor_nodes import read_accessor, read_glb
    folder, _, _ = _paths()
    flight = json.loads((folder / "asset.json").read_text(encoding="utf-8"))["flight_visual"]
    doc, binary = read_glb(folder / flight["path"])
    nodes = {node["name"]: i for i, node in enumerate(doc["nodes"]) if node.get("name")}
    assert {node.get("exposure_channel") for node in flight["rotors"]["nodes"]} == set(range(4))
    for spec in flight["rotors"]["nodes"]:
        spinner = doc["nodes"][nodes[spec["name"]]]
        blade_index, blur_index = (nodes[spec[key]] for key in ("blade_node", "blur_node"))
        assert "mesh" in spinner and {blade_index, blur_index} <= set(spinner["children"])
        blade = doc["meshes"][doc["nodes"][blade_index]["mesh"]]["primitives"][0]
        blur = doc["meshes"][doc["nodes"][blur_index]["mesh"]]["primitives"][0]
        assert doc["materials"][blade["material"]]["name"] == "KP2A_satin_carbon_blade"
        assert doc["materials"][blur["material"]]["alphaMode"] == "BLEND"
        assert doc["materials"][blade["material"]]["alphaMode"] == "BLEND"
        tag = 2 * spec["exposure_channel"] + 3
        blade_uv = np.asarray(read_accessor(doc, binary, blade["attributes"]["TEXCOORD_1"]))
        assert np.all(blade_uv == [tag, -1])
        phase = np.asarray(read_accessor(doc, binary, blur["attributes"]["TEXCOORD_1"])) - [tag, 1]
        np.testing.assert_allclose(np.linalg.norm(phase, axis=1), .45, atol=1e-6)
        points, disc = (np.asarray(read_accessor(doc, binary, p["attributes"]["POSITION"]))
                        for p in (blade, blur))
        assert np.hypot(disc[:, 0], disc[:, 2]).max() == pytest.approx(
            np.hypot(points[:, 0], points[:, 2]).max(), abs=1e-6)
        assert points[:, 1].min() < disc[0, 1] < points[:, 1].max()
        rgba = np.asarray(read_accessor(doc, binary, blur["attributes"]["COLOR_0"]))
        assert len(rgba) == len(disc) and rgba[:, 3].min() == 0 and rgba[:, 3].max() > .2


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
        # The original blades now sit under their own visibility node. Their
        # unchanged root geometry is checked in test_original_blades above.
        if "mesh" not in child or child["name"] == f"KP2A_{suffix}_blades":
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
def test_boxy_tilt_housing_is_replaced_by_the_cowl_and_its_nodes_stay_for_the_rig(side):
    """Since 2026-11-24 (kp2a_tilt_nacelle.py) the acquired TiltRotor, TiltRotorCover and Boom3 boxes are not drawn;
    their nodes remain because the rig and the observation bindings name them."""
    from split_rotor_nodes import read_glb
    _, _, output = _paths()
    doc, _ = read_glb(output)
    for suffix in (f"_KP2A_TiltRotor_{side}", f"_KP2A_Parts_KP2A_TiltRotorCover_{side}", f"_KP2A_PublicParts_Boom3_{side}"):
        node = next(n for n in doc["nodes"] if n.get("name", "").endswith(suffix))
        assert "mesh" not in node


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
