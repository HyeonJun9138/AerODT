"""Build and publish the KP-2A high-detail *visual* GLB.

The current cabin derivative is an explicit, hash-checked input. The acquired
model, logo images, other aircraft and all flight systems are left untouched.
Run from the repository root, normally with --input pointing to the active
KP-2A detailed_cabin_model.glb. The source Unreal export is assessed, not
blindly substituted: its propeller meshes are less detailed than the current
flight derivative, so keeping those blades is the conservative choice.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
import struct
import tempfile
from pathlib import Path

import numpy as np

from build_ground_doors import matrix as node_matrix
from kp2a_detail_geometry import MeshBatch, blade_tip_overlay, link_endpoints, segment_matrix
from split_rotor_nodes import add_accessor, islands_of, read_accessor, read_glb, write_glb


MODEL_HASH = "86ed3f279648204da03017b02f9907ec45f994052434b5ffe122f6b665814c90"
DECAL_HASHES = {
    "KADA_Logo.png": "a2074b99d3491a0b7b8c58fb45f6c02ae68d77d051ffb8e0a05885c3526bd773",
    "VIBUM_Logo.png": "65480b3cbc5c18acfa2178fc66072874fce721bfb83ed89f54e354fae0e42b9a",
}


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def require_unique(doc, name):
    found = [i for i, node in enumerate(doc["nodes"]) if node.get("name") == name]
    if len(found) != 1:
        raise ValueError(f"KP-2A node expected exactly once: {name}, got {len(found)}")
    return found[0]


def world_matrices(doc):
    worlds = {}
    def visit(index, parent):
        worlds[index] = parent @ node_matrix(doc["nodes"][index])
        for child in doc["nodes"][index].get("children", []):
            visit(child, worlds[index])
    for root in doc["scenes"][doc.get("scene", 0)]["nodes"]:
        visit(root, np.eye(4))
    return worlds


def material(doc, name, rgba, roughness, metallic):
    index = len(doc["materials"])
    doc["materials"].append({"name": name, "doubleSided": True,
                             "pbrMetallicRoughness": {"baseColorFactor": list(rgba),
                                                      "roughnessFactor": roughness,
                                                      "metallicFactor": metallic}})
    return index


def material_palette(doc):
    # Do not remove textures or material identities used by the livery/decals.
    by_name = {m.get("name"): m for m in doc["materials"]}
    for name, rough, metal in (("MI_CarPaint_White", .31, .12),
                               ("MI_CarPaint_Blue", .37, .16),
                               ("MI_CarPaint_KP2_Black_Inst", .48, .08)):
        if name in by_name:
            pbr = by_name[name].setdefault("pbrMetallicRoughness", {})
            pbr["roughnessFactor"] = rough
            pbr["metallicFactor"] = metal
    # BasicShapeMaterial is used only by the four exposed motor/gearbox/
    # inverter housings, never by the fuselage or preserved livery.
    if "BasicShapeMaterial" in by_name:
        pbr = by_name["BasicShapeMaterial"].setdefault("pbrMetallicRoughness", {})
        pbr.update(baseColorFactor=[.24, .28, .31, 1], roughnessFactor=.41, metallicFactor=.58)
    result = {
        "paint": material(doc, "KP2A_pearl_paint", (.78, .83, .85, 1), .29, .12),
        "graphite": material(doc, "KP2A_graphite_composite", (.055, .065, .071, 1), .72, .03),
        "rubber": material(doc, "KP2A_door_gasket", (.016, .021, .025, 1), .94, 0),
        "steel": material(doc, "KP2A_brushed_steel", (.48, .54, .56, 1), .3, .82),
        "titanium": material(doc, "KP2A_satin_titanium", (.32, .38, .41, 1), .43, .71),
        "blade_tip": material(doc, "KP2A_blade_tip_safety_amber", (.75, .43, .055, 1), .52, .04),
        "shadow": material(doc, "KP2A_recess_shadow", (.008, .012, .016, 1), .91, 0),
    }
    result["blur"] = material(doc, "KP2A_rotor_motion_blur", (.11, .15, .18, .055), .8, 0)
    doc["materials"][result["blur"]]["alphaMode"] = "BLEND"
    return result


def _mesh_triangles(doc, binary, index, world=None):
    triangles = []
    for primitive in doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"]:
        if "POSITION" not in primitive["attributes"] or "indices" not in primitive:
            continue
        points = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]), float)
        if world is not None:
            points = (np.c_[points, np.ones(len(points))] @ world.T)[:, :3]
        indices = np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)
        triangles.extend(points[indices])
    return np.asarray(triangles)


class Surface:
    """A thin trim follows the actual mesh rather than an imagined flat door."""
    def __init__(self, triangles, side):
        self.triangles = triangles
        self.side = side

    def point(self, x, y, offset=.0):
        xy = self.triangles[:, :, :2]
        a, b, c = xy[:, 0], xy[:, 1], xy[:, 2]
        v0, v1, v2 = b-a, c-a, np.array([x, y])-a
        den = v0[:, 0]*v1[:, 1]-v1[:, 0]*v0[:, 1]
        valid = abs(den) > 1e-10
        u = np.divide(v2[:, 0]*v1[:, 1]-v1[:, 0]*v2[:, 1], den,
                      out=np.zeros(len(den)), where=valid)
        v = np.divide(v0[:, 0]*v2[:, 1]-v2[:, 0]*v0[:, 1], den,
                      out=np.zeros(len(den)), where=valid)
        valid &= (u >= -1e-4) & (v >= -1e-4) & (u+v <= 1.0001)
        if not np.any(valid):
            raise ValueError(f"KP-2A trim is outside source surface at {x:.3f}, {y:.3f}")
        tri = self.triangles[valid]
        zs = tri[:, 0, 2]*(1-u[valid]-v[valid])+tri[:, 1, 2]*u[valid]+tri[:, 2, 2]*v[valid]
        return np.array([x, y, (max(zs) if self.side > 0 else min(zs)) + self.side * offset])


def _contour(surface, xmin, xmax, ymin, ymax, offset, steps=12):
    samples = []
    for t in np.linspace(0, 1, steps): samples.append(surface.point(xmin+(xmax-xmin)*t, ymin, offset))
    for t in np.linspace(0, 1, steps): samples.append(surface.point(xmax, ymin+(ymax-ymin)*t, offset))
    for t in np.linspace(0, 1, steps): samples.append(surface.point(xmax-(xmax-xmin)*t, ymax, offset))
    for t in np.linspace(0, 1, steps): samples.append(surface.point(xmin, ymax-(ymax-ymin)*t, offset))
    samples.append(samples[0])
    return samples


def add_doors(doc, binary, mats):
    for name, side in (("left", 1), ("right", -1)):
        parent = require_unique(doc, f"Ground_door_{name}")
        surface = Surface(_mesh_triangles(doc, binary, parent), side)
        seal = MeshBatch()
        seal.polyline(_contour(surface, -.606, -.016, .027, .875, .008), .0038)
        seal.write(doc, binary, f"KP2A_door_seal_{name}", mats["rubber"], parent=parent)
        trim = MeshBatch()
        trim.polyline(_contour(surface, -.572, -.035, .49, .862, .011), .0048)
        trim.write(doc, binary, f"KP2A_window_trim_{name}", mats["titanium"], parent=parent)
        handle = MeshBatch()
        at = surface.point(-.21, .335, .008)
        handle.box(at, (.155, .052, .006))
        handle.write(doc, binary, f"KP2A_handle_{name}", mats["shadow"], parent=parent)
        lever = MeshBatch()
        at = surface.point(-.21, .335, .017)
        lever.box(at, (.108, .012, .011))
        lever.cylinder(surface.point(-.286, .335, .015),
                       surface.point(-.286, .335, .023), .006, segments=12)
        lever.write(doc, binary, f"KP2A_handle_lever_{name}", mats["steel"], parent=parent)
        hardware = MeshBatch()
        for y in (.14, .68):
            p = surface.point(-.595, y, .012)
            hardware.box(p, (.034, .056, .013))
            hardware.cylinder(p + [0, -.016, side*.007],
                              p + [0, .016, side*.007], .006, segments=12)
        p = surface.point(-.028, .33, .013)
        hardware.box(p, (.018, .056, .012))
        hardware.write(doc, binary, f"KP2A_hinges_latch_{name}", mats["steel"], parent=parent)


def add_body_panels(doc, binary, worlds, mats):
    body = next(i for i, node in enumerate(doc["nodes"])
                if "KP2A_Parts_KP2A_Body" in node.get("name", "")
                and "BodyWindow" not in node.get("name", "") and "mesh" in node)
    world_triangles = _mesh_triangles(doc, binary, body, worlds[body])
    for side, label in ((-1, "port"), (1, "starboard")):
        surface = Surface(world_triangles, side)
        seam = MeshBatch()
        seam.polyline(_contour(surface, -.88, -.50, 1.10, 1.38, .006, steps=10), .0022)
        seam.write(doc, binary, f"KP2A_service_panel_{label}", mats["graphite"])
        fasteners = MeshBatch()
        for x in (-.84, -.54):
            for y in (1.14, 1.34):
                p = surface.point(x, y, .009)
                fasteners.cylinder(p, p + [0, 0, side*.004], .004, segments=10)
        fasteners.write(doc, binary, f"KP2A_panel_fasteners_{label}", mats["steel"])


def remove_superseded_tilt_shafts(doc, binary):
    """Drop only the two isolated, unrigged legacy actuator tails.

    The source tail rotates rigidly with the cover and hangs below it in VTOL.
    The separate barrel/piston link now supplies that moving connection. Keep
    every bearing, cover, attribute and triangle outside this identified part;
    never shorten a whole assembly or modify the acquired/cabin input files.
    Fail closed if a new source no longer matches the inspected component.
    """
    for side, sign in (("L", -1), ("R", 1)):
        node = next(n for n in doc["nodes"]
                    if n.get("name", "").endswith(f"_KP2A_TiltRotor_{side}") and "mesh" in n)
        primitive = next(p for p in doc["meshes"][node["mesh"]]["primitives"]
                         if doc["materials"][p["material"]].get("name") == "MI_Metal_Steel")
        xyz = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
        triangles = np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)
        low = [1.26432049, .06059963, sign * 2.2499001 - .0322561]
        high = [1.62015045, .12511173, sign * 2.2499001 + .0322561]
        matches = [group for group in islands_of(xyz, triangles.ravel().tolist())
                   if len(group) == 540
                   and np.allclose(xyz[group].min(axis=0), low, atol=2e-5, rtol=0)
                   and np.allclose(xyz[group].max(axis=0), high, atol=2e-5, rtol=0)]
        if len(matches) != 1:
            raise ValueError(f"KP-2A legacy actuator tail changed: {side}")
        belonging = np.isin(triangles, matches[0])
        remove = belonging.all(axis=1)
        if int(remove.sum()) != 516 or np.any(belonging.any(axis=1) != remove):
            raise ValueError(f"KP-2A legacy actuator tail is not isolated: {side}")
        primitive["indices"] = add_accessor(
            doc, binary, triangles[~remove].reshape(-1, 1).tolist(),
            kind="SCALAR", component=doc["accessors"][primitive["indices"]]["componentType"],
            target=34963)


def add_rear_cap(doc, binary, rotor_node, name):
    """Seat a low black dome on the rear's flat hub, on the same spin node."""
    hub = doc["meshes"][doc["nodes"][rotor_node]["mesh"]]["primitives"][0]
    if doc["materials"][hub["material"]].get("name") != "MI_Plastic_Satin":
        raise ValueError("KP-2A rear hub finish changed")
    points = np.asarray(read_accessor(doc, binary, hub["attributes"]["POSITION"]))
    top = float(points[:, 1].max())
    rim = points[points[:, 1] > top - .002]
    radius = float(np.hypot(rim[:, 0], rim[:, 2]).max())
    start = top - .002  # small seated overlap, not a hovering cap or wide brim
    cap = MeshBatch()
    cap.rounded_spinner(start, start + radius*.64, radius, segments=64, rings=18)
    node = cap.write(doc, binary, name, hub["material"], parent=rotor_node)
    # The original satin material has color and roughness textures. Give the
    # cap a continuous planar UV map, sharing that exact black surface finish.
    uv = [[.5 + p[0]/(2*radius), .5 + p[2]/(2*radius)] for p in cap.points]
    primitive = doc["meshes"][doc["nodes"][node]["mesh"]]["primitives"][0]
    primitive["attributes"]["TEXCOORD_0"] = add_accessor(
        doc, binary, uv, kind="VEC2", component=5126, target=34962)


def add_mechanics(doc, binary, worlds, mats):
    links = []
    blurs = {}
    for side, label in (("L", -1), ("R", 1)):
        parent = require_unique(doc, f"KP2_front_{side}")
        inv = np.linalg.inv(worlds[parent])
        pivot = worlds[parent][:3, 3].copy()
        z = float(pivot[2])
        hub = np.array([2.3578, 1.6269, z])
        yoke = MeshBatch()
        # Machined flanges straddle the original rotating cover; the z-axis
        # bearing is the actual tilt axis, not a second propeller shaft.
        for dz in (-.147, .147):
            yoke.box([2.158, 1.647, z+dz], (.176, .061, .018))
            yoke.cylinder(pivot + [0, 0, dz-.014],
                          pivot + [0, 0, dz+.014], .047, segments=24)
        yoke.torus(pivot + [0, 0, label*.173], [0, 0, 1], .034, .006)
        yoke.write(doc, binary, f"KP2A_{side}_bearing_yoke", mats["titanium"],
                   parent=parent, world_to_local=inv)
        cover = MeshBatch()
        outer_z = z + label*.134
        cover.polyline([[2.026,1.530,outer_z],[2.196,1.530,outer_z],
                        [2.196,1.725,outer_z],[2.026,1.725,outer_z],
                        [2.026,1.530,outer_z]], .0028)
        for y in np.linspace(1.578, 1.678, 5):
            cover.box([2.12,y,outer_z+label*.003], (.065,.006,.003))
        cover.write(doc, binary, f"KP2A_{side}_cover_seams_vents", mats["graphite"],
                    parent=parent, world_to_local=inv)
        fins = MeshBatch()
        for x in np.linspace(2.242, 2.325, 9):
            fins.torus([x, hub[1], z], [1, 0, 0], .136, .005, segments=40)
        fins.torus([2.336, hub[1], z], [1, 0, 0], .121, .008, segments=48)
        fins.torus([2.480, hub[1], z], [1, 0, 0], .056, .005, segments=32)
        fins.write(doc, binary, f"KP2A_{side}_motor_fins", mats["titanium"],
                   parent=parent, world_to_local=inv)
        bolts = MeshBatch()
        for angle in np.linspace(0, 2*np.pi, 12, endpoint=False):
            yz = np.array([np.cos(angle), np.sin(angle)])*.111
            p = np.array([2.347, hub[1]+yz[0], z+yz[1]])
            bolts.cylinder(p, p+[.007, 0, 0], .006, segments=12)
        bolts.write(doc, binary, f"KP2A_{side}_gearbox_bolts", mats["steel"],
                    parent=parent, world_to_local=inv)
        fixed = np.array([2.015, 1.505, z + label*.205])
        moving = np.array([2.304, 1.599, z + label*.205])
        lug = MeshBatch()
        lug.box(fixed + [-.026, -.025, 0], (.098, .050, .044))
        lug.box([fixed[0]-.014, fixed[1]-.025, z+label*.157], (.075,.032,.108))
        lug.cylinder(fixed+[0,0,-.031], fixed+[0,0,.031], .016, segments=16)
        lug.write(doc, binary, f"KP2A_{side}_fixed_lug", mats["titanium"])
        lug = MeshBatch()
        lug.box(moving + [.018, -.018, 0], (.066, .051, .041))
        lug.box([moving[0]+.01,moving[1]-.018,z+label*.159], (.058,.031,.105))
        lug.cylinder(moving+[0,0,-.029], moving+[0,0,.029], .014, segments=16)
        lug.write(doc, binary, f"KP2A_{side}_moving_lug", mats["steel"],
                  parent=parent, world_to_local=inv)
        spec = {"id": side, "fixed": fixed.tolist(), "moving_at_cruise": moving.tolist(),
                "pivot": pivot.tolist(), "tilt_sign": 1,
                "barrel_node": f"KP2A_{side}_link_barrel",
                "piston_node": f"KP2A_{side}_link_piston"}
        ends = link_endpoints(spec, 90)
        barrel = MeshBatch();barrel.cylinder([0,0,0], [0,1,0], .022, segments=24)
        barrel.write(doc, binary, spec["barrel_node"], mats["graphite"],
                     matrix=segment_matrix(ends["fixed"], ends["barrel_end"]))
        piston = MeshBatch();piston.cylinder([0,0,0], [0,1,0], .012, segments=20)
        piston.write(doc, binary, spec["piston_node"], mats["steel"],
                     matrix=segment_matrix(ends["piston_start"], ends["piston_end"]))
        links.append(spec)
        # Close the retired axial actuator's existing aperture with a seated
        # service plate, not a dangling shaft or an open hole. These positions
        # are in the source cover's own mesh coordinates; its parent supplies
        # the same tilt transform as the rest of the housing.
        cover_parent = next(i for i, n in enumerate(doc["nodes"])
                            if n.get("name", "").endswith(f"KP2A_TiltRotorCover_{side}")
                            and "mesh" in n)
        centre_z = label * 2.2499001
        blank = MeshBatch()
        blank.box([1.516, .03065, centre_z], [.005, .218, .151])
        blank.write(doc, binary, f"KP2A_{side}_actuator_blank", mats["titanium"],
                    parent=cover_parent)
        screws = MeshBatch()
        for yy in (-.060, .121):
            for zz in (-.059, .059):
                screws.cylinder([1.5133, yy, centre_z+zz],
                                [1.5127, yy, centre_z+zz], .0038, segments=12)
        screws.write(doc, binary, f"KP2A_{side}_blank_fasteners", mats["steel"],
                     parent=cover_parent)

    for side, sign in (("L", -1), ("R", 1)):
        z = -1.624 if sign < 0 else 1.6267
        x = -1.2635
        fins = MeshBatch()
        for y in np.linspace(1.569, 1.652, 9):
            fins.torus([x, y, z], [0, 1, 0], .124, .0035, segments=40)
        fins.torus([x, 1.667, z], [0, 1, 0], .073, .006, segments=36)
        fins.write(doc, binary, f"KP2A_rear_{side}_motor_fins", mats["graphite"])

    for suffix in ("PropellerA_CW_L", "PropellerA_CCW_R",
                   "PropellerB_CCW_L", "PropellerB_CW_R"):
        node = next(i for i, n in enumerate(doc["nodes"]) if suffix in n.get("name", "") and "mesh" in n)
        blade_tip_overlay(doc, binary, node, mats["blade_tip"], f"KP2A_{suffix}_tip_paint")
        front = "PropellerA" in suffix
        # The front already has a complete pointed spinner. Only the two rear
        # flat hubs receive the requested low black cap; no white shell/ring.
        if not front:
            add_rear_cap(doc, binary, node, f"KP2A_{suffix}_black_cap")
        blur = MeshBatch()
        blur.annulus(.115 if front else .090, .24, 1.105, segments=72)
        blur_name = f"KP2A_{suffix}_motion_blur"
        blur_index = blur.write(doc, binary, blur_name, mats["blur"], parent=node)
        # glTF has no portable node-visibility flag. Keep an unloaded/static
        # portrait clean; RotorSpin restores the authored identity matrix and
        # controls show from measured RPM as soon as Cesium attaches the rig.
        doc["nodes"][blur_index]["scale"] = [1e-6, 1e-6, 1e-6]
        blurs[suffix] = blur_name
    return links, blurs


def validate_doc(doc):
    names = [node.get("name", "") for node in doc["nodes"]]
    # The imported skeletal rigs legitimately repeat bone names per skin.
    authored = [name for name in names if name.startswith("KP2A_")
                and "_Bone" not in name and not name.endswith("_restored")]
    if len(authored) != len(set(authored)):
        raise ValueError("duplicate KP-2A detail node name")
    for item in ("Ground_door_left", "Ground_door_right", "KP2_front_L", "KP2_front_R",
                 "KP2A_LogoDecal_2_GEN_VARIABLE_restored", "KP2A_LogoDecal_1_GEN_VARIABLE_restored",
                 "KP2A_Top_KADA_restored", "KP2A_Top_VIBUM_restored"):
        if item not in names:
            raise ValueError(f"protected KP-2A node missing: {item}")
    for suffix in ("PropellerA_CW_L", "PropellerA_CCW_R", "PropellerB_CCW_L", "PropellerB_CW_R"):
        if sum(suffix in name and name.startswith("AeroDTExport") for name in names) != 1:
            raise ValueError(f"rotor missing or duplicated: {suffix}")


def normalize_legacy_normals(doc, binary):
    """Repair inherited door/cabin normals in the *derivative* only.

    The current cabin input already has non-unit interpolated normals. This
    changes no positions, UVs, rotor hierarchy or source files, and makes the
    published derivative compliant with the glTF normal contract.
    """
    accessors = {primitive["attributes"]["NORMAL"]
                 for mesh in doc["meshes"] for primitive in mesh["primitives"]
                 if "NORMAL" in primitive.get("attributes", {})}
    repaired = 0
    for index in accessors:
        accessor = doc["accessors"][index]
        if accessor["componentType"] != 5126 or accessor["type"] != "VEC3":
            continue
        normals = np.asarray(read_accessor(doc, binary, index), float)
        lengths = np.linalg.norm(normals, axis=1)
        bad = np.abs(lengths - 1) > 1e-5
        if not np.any(bad):
            continue
        if np.any(lengths < 1e-10):
            raise ValueError("zero inherited KP-2A surface normal")
        normals /= lengths[:, None]
        view = doc["bufferViews"][accessor["bufferView"]]
        offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        stride = view.get("byteStride", 12)
        for row, vector in enumerate(normals):
            struct.pack_into("<fff", binary, offset + row * stride, *vector)
        if "min" in accessor: accessor["min"] = normals.min(axis=0).tolist()
        if "max" in accessor: accessor["max"] = normals.max(axis=0).tolist()
        repaired += int(bad.sum())
    return repaired


def rebuildable_flight_path(current, input_name, output_name):
    return current in (input_name, output_name, "kp2a_refined_model.glb",
                       "flight_kp2a_batched_model.glb")


def build_refined(input_path, output_path, metadata_path, *, expected_sha256):
    input_path, output_path, metadata_path = map(Path, (input_path, output_path, metadata_path))
    if input_path.resolve() == output_path.resolve():
        raise ValueError("input and output must differ")
    if sha(input_path) != expected_sha256:
        raise ValueError("input changed before KP-2A build")
    folder = metadata_path.parent
    if sha(folder / "model.glb") != MODEL_HASH:
        raise ValueError("acquired KP-2A source model changed")
    for name, expected in DECAL_HASHES.items():
        if sha(folder / "decals" / name) != expected:
            raise ValueError(f"protected KP-2A logo changed: {name}")
    metadata_before = metadata_path.read_bytes()
    meta = json.loads(metadata_before)
    if not rebuildable_flight_path(meta["flight_visual"]["path"], input_path.name, output_path.name):
        raise ValueError("current KP-2A flight path is not the specified cabin/refined visual")
    doc, binary = read_glb(input_path)
    validate_doc(doc)
    if any(n.get("name", "").startswith("KP2A_L_motor_fins") for n in doc["nodes"]):
        raise ValueError("KP-2A detailing was already applied")
    worlds = world_matrices(doc)
    mats = material_palette(doc)
    add_doors(doc, binary, mats)
    add_body_panels(doc, binary, worlds, mats)
    remove_superseded_tilt_shafts(doc, binary)
    links, blurs = add_mechanics(doc, binary, worlds, mats)
    repaired_normals = normalize_legacy_normals(doc, binary)
    validate_doc(doc)
    if sha(input_path) != expected_sha256 or metadata_path.read_bytes() != metadata_before:
        raise ValueError("input changed during KP-2A build")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(prefix="kp2a_refined_", suffix=".glb",
                                     dir=output_path.parent, delete=False) as handle:
        temp = Path(handle.name)
    try:
        write_glb(temp, doc, binary)
        checked, _ = read_glb(temp)
        validate_doc(checked)
        if sha(input_path) != expected_sha256 or metadata_path.read_bytes() != metadata_before:
            raise ValueError("input changed during KP-2A publication")
        new_meta = copy.deepcopy(meta)
        flight = new_meta["flight_visual"]
        flight.update(path=output_path.name, bytes=temp.stat().st_size, sha256=sha(temp),
                      source_cabin_sha256=expected_sha256,
                      visual_refinement="kp2a_20260923; source blades retained; illustrative mechanism/exterior",
                      inherited_normals_repaired=repaired_normals)
        flight["rotors"]["tilt"]["links"] = links
        for rotor in flight["rotors"]["nodes"]:
            matches = [blur for suffix, blur in blurs.items() if rotor["name"].endswith(suffix)]
            if len(matches) != 1: raise ValueError(f"rotor blur target unresolved: {rotor['name']}")
            rotor["blur_node"] = matches[0]
        detail_note = " KP-2A surface/mechanism/door detail; retained five original blade surfaces and KADA/VIBUM marks."
        flight["note"] = flight.get("note", "").replace(detail_note, "").rstrip() + detail_note
        with tempfile.NamedTemporaryFile(prefix="kp2a_asset_", suffix=".json",
                                         dir=metadata_path.parent, delete=False) as handle:
            temp_meta = Path(handle.name)
        temp_meta.write_text(json.dumps(new_meta, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
        if sha(input_path) != expected_sha256 or metadata_path.read_bytes() != metadata_before:
            raise ValueError("input changed during KP-2A publication")
        os.replace(temp, output_path)
        os.replace(temp_meta, metadata_path)
        return output_path
    finally:
        temp.unlink(missing_ok=True)
        if "temp_meta" in locals(): temp_meta.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--metadata", type=Path, required=True)
    parser.add_argument("--expected-sha256", required=True)
    args = parser.parse_args()
    output = build_refined(args.input, args.output, args.metadata,
                           expected_sha256=args.expected_sha256)
    print(json.dumps({"output": str(output), "bytes": output.stat().st_size,
                      "sha256": sha(output)}, indent=2))


if __name__ == "__main__": main()
