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
import math
import os
import re
import struct
import tempfile
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image

from build_ground_doors import matrix as node_matrix, split as split_at_plane, triangles as triangulate
from kp2a_baggage_bay import fit_baggage_bay
from kp2a_cabin_finish import finish_cabin
from kp2a_cabin_liner import fit_liner
from kp2a_cabin_lining import line_cabin
from kp2a_propeller_blades import shape_blades
from kp2a_remodel import boom_fairing_record, fit_parts, fit_skins, parts_path
from kp2a_scale import LAYOUT_METRES_PER_UNIT
from kp2a_tilt_nacelle import fit_nacelle
from kp2a_detail_geometry import MeshBatch, blade_tip_overlay, link_endpoints, segment_matrix, unit
from kp2a_tilt_joint import (CHEEK as TILT_CHEEK, HORN_DEG as TILT_HORN_DEG, add_tilt_joint, design_loads,
                             kinematics as tilt_kinematics)
from split_rotor_nodes import add_accessor, islands_of, read_accessor, read_glb, write_glb


MODEL_HASH = "86ed3f279648204da03017b02f9907ec45f994052434b5ffe122f6b665814c90"
DECAL_HASHES = {
    "KADA_Logo.png": "a2074b99d3491a0b7b8c58fb45f6c02ae68d77d051ffb8e0a05885c3526bd773",
    "VIBUM_Logo.png": "65480b3cbc5c18acfa2178fc66072874fce721bfb83ed89f54e354fae0e42b9a",
}
DOOR_SILL_Y = .180
DOOR_SILL_CLEARANCE = .0025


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


def carbon_fibre_texture(doc, binary):
    """A subdued repeating twill, baked into the existing blade UVs."""
    y, x = np.mgrid[:128, :128]
    warp = np.cos(2 * np.pi * x / 8)
    weft = np.cos(2 * np.pi * y / 8)
    mask = ((x // 8 - y // 8) % 4) < 2
    luminance = 44 + 6 * np.where(mask, warp, weft) + 3 * np.where(mask, weft, warp)
    pixels = np.stack((luminance - 2, luminance, luminance + 3), axis=-1).astype(np.uint8)
    stream = BytesIO()
    Image.fromarray(pixels).save(stream, format="PNG")
    data = stream.getvalue()
    binary.extend(b"\0" * (-len(binary) % 4))
    view = len(doc["bufferViews"])
    doc["bufferViews"].append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data)})
    binary.extend(data)
    image = len(doc["images"])
    doc["images"].append({"name": "KP2A_carbon_twill", "mimeType": "image/png", "bufferView": view})
    sampler = len(doc["samplers"])
    doc["samplers"].append({"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497})
    texture = len(doc["textures"])
    doc["textures"].append({"sampler": sampler, "source": image})
    return texture


def clearcoat(mat, strength, roughness):
    mat.setdefault("extensions", {})["KHR_materials_clearcoat"] = {
        "clearcoatFactor": strength, "clearcoatRoughnessFactor": roughness,
    }


def material_palette(doc, binary):
    # Do not remove textures or material identities used by the livery/decals.
    by_name = {m.get("name"): m for m in doc["materials"]}
    for name, colour, roughness, coat, coat_roughness in (
        ("MI_CarPaint_White", [.84, .86, .88, 1], .36, .59, .19),
        ("MI_CarPaint_Blue", [.018, .057, .156, 1], .31, .63, .17),
        ("MI_CarPaint_Silver", [.46, .50, .53, 1], .43, .30, .31),
    ):
        mat = by_name[name]
        mat["pbrMetallicRoughness"].update(baseColorFactor=colour, roughnessFactor=roughness,
                                          metallicFactor=.35 if name.endswith("Silver") else .05)
        clearcoat(mat, coat, coat_roughness)
    glass = by_name["MI_Glass_Windshield_Tinted"]
    glass["pbrMetallicRoughness"].update(baseColorFactor=[.051, .111, .168, .36],
                                        roughnessFactor=.17, metallicFactor=0)
    clearcoat(glass, .48, .14)
    by_name["MI_CarPaint_KP2_Black_Inst"]["pbrMetallicRoughness"].update(
        roughnessFactor=.48, metallicFactor=.08)
    if "KHR_materials_clearcoat" not in doc.setdefault("extensionsUsed", []):
        doc["extensionsUsed"].append("KHR_materials_clearcoat")
    # BasicShapeMaterial is used only by the four exposed motor/gearbox/
    # inverter housings, never by the fuselage or preserved livery.
    if "BasicShapeMaterial" in by_name:
        pbr = by_name["BasicShapeMaterial"].setdefault("pbrMetallicRoughness", {})
        pbr.update(baseColorFactor=[.17, .20, .23, 1], roughnessFactor=.47, metallicFactor=.66)
    result = {
        "paint": material(doc, "KP2A_pearl_paint", (.84, .86, .88, 1), .36, .05),
        "graphite": material(doc, "KP2A_graphite_composite", (.055, .065, .071, 1), .72, .03),
        "rubber": material(doc, "KP2A_door_gasket", (.016, .021, .025, 1), .94, 0),
        "steel": material(doc, "KP2A_brushed_steel", (.48, .54, .56, 1), .3, .82),
        "titanium": material(doc, "KP2A_satin_titanium", (.32, .38, .41, 1), .43, .71),
        "nacelle": material(doc, "KP2A_nacelle_satin_enamel", (.32, .38, .43, 1), .42, .25),
        "blade_tip": material(doc, "KP2A_blade_tip_safety_amber", (.89, .47, .052, 1), .36, .02),
        "shadow": material(doc, "KP2A_recess_shadow", (.008, .012, .016, 1), .91, 0),
    }
    clearcoat(doc["materials"][result["paint"]], .59, .19)
    clearcoat(doc["materials"][result["nacelle"]], .28, .28)
    result["carbon"] = material(doc, "KP2A_satin_carbon_blade", (1, 1, 1, 1), .38, .04)
    carbon = doc["materials"][result["carbon"]]
    carbon["pbrMetallicRoughness"]["baseColorTexture"] = {"index": carbon_fibre_texture(doc, binary)}
    clearcoat(carbon, .28, .3)
    result["blur"] = material(doc, "KP2A_rotor_motion_blur", (1, 1, 1, 1), .65, 0)
    for surface in ("carbon", "blade_tip", "blur"):
        doc["materials"][result[surface]]["alphaMode"] = "BLEND"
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


def rounded_outline(bounds, radius):
    """A counterclockwise line in the door plane, sampled along curved skin."""
    xmin, xmax, ymin, ymax = bounds
    corners = [(xmax-radius, ymin+radius), (xmax-radius, ymax-radius),
               (xmin+radius, ymax-radius), (xmin+radius, ymin+radius)]
    result = []
    for i, centre in enumerate(corners):
        a = (i-1) * math.pi/2
        arc = [np.array(centre)+radius*np.array([math.cos(v), math.sin(v)])
               for v in np.linspace(a, a+math.pi/2, 7)]
        if result:
            edge = np.linalg.norm(arc[0]-result[-1])
            result.extend(np.linspace(result[-1], arc[0], max(2, math.ceil(edge/.024)+1))[1:-1])
        result.extend(arc)
    edge = np.linalg.norm(result[0]-result[-1])
    result.extend(np.linspace(result[-1], result[0], max(2, math.ceil(edge/.024)+1))[1:-1])
    return np.array(result)


def skin_ribbon(surface, path, width, offset, *, closed):
    """A flat, conformal seam with no cylindrical rail standing off the skin."""
    path = np.asarray(path)
    tangent = np.roll(path, -1, axis=0)-np.roll(path, 1, axis=0)
    if not closed:
        tangent[0], tangent[-1] = path[1]-path[0], path[-1]-path[-2]
    across = np.column_stack((-tangent[:, 1], tangent[:, 0]))
    across *= width/(2*np.linalg.norm(across, axis=1)[:, None])
    left = [surface.point(x, y, offset) for x, y in path+across]
    right = [surface.point(x, y, offset) for x, y in path-across]
    mesh = MeshBatch()
    for i in range(len(path) if closed else len(path)-1):
        j = (i+1) % len(path)
        quad = (right[i], right[j], left[j], left[i])
        mesh.quad(*(quad if surface.side>0 else quad[::-1]))
    return mesh


def flush_patch(surface, bounds, radius, offset, mesh=None):
    path = rounded_outline(bounds, radius)
    xmin, xmax, ymin, ymax = bounds
    centre = surface.point((xmin+xmax)/2, (ymin+ymax)/2, offset)
    ring = [surface.point(x, y, offset) for x, y in path]
    if mesh is None:
        mesh = MeshBatch()
    for a, b in zip(ring, ring[1:]+ring[:1]):
        if surface.side < 0:
            a, b = b, a
        mesh.tri(centre, a, b)
    return mesh


def glazing_sill(doc, binary, parent):
    """Follow the lower edge of the actual door glazing across its sloping sill."""
    mesh = doc['meshes'][doc['nodes'][parent]['mesh']]
    prim, = [p for p in mesh['primitives'] if doc['materials'][p['material']]['name']=='MI_Glass_Windshield_Tinted']
    xyz = np.asarray(read_accessor(doc, binary, prim['attributes']['POSITION']))
    idx = np.asarray(read_accessor(doc, binary, prim['indices'])).reshape(-1,3)
    triangles = xyz[idx]
    start = triangles[:, :, :2].reshape(-1,2)
    delta = (np.roll(triangles, -1, axis=1)-triangles)[:, :, :2].reshape(-1,2)
    sill = []
    for x in np.linspace(-.610, -.010, 39):
        t = np.divide(x-start[:,0], delta[:,0], out=np.full(len(start), np.nan), where=np.abs(delta[:,0])>1e-9)
        hits = (t>=0) & (t<=1)
        # Stay on the glazing side of the modelled gap between glass and skin.
        sill.append((x, float(np.min(start[hits,1]+t[hits]*delta[hits,1])) + .002))
    return sill


def fit_door_mark(doc, binary, worlds, parent, name, panel):
    """Split the existing side decal at the same cut planes as the opening."""
    source_name = f"KP2A_LogoDecal_{1 if name == 'left' else 2}_GEN_VARIABLE_restored"
    source = require_unique(doc, source_name)
    mesh = doc["meshes"][doc["nodes"][source]["mesh"]]
    primitive, = mesh["primitives"]
    attrs = primitive["attributes"]
    if set(attrs) != {"POSITION", "NORMAL", "TEXCOORD_0"} or primitive.get("mode", 4) != 4:
        raise ValueError(f"{source_name}: unsupported decal geometry")
    to_door = np.linalg.solve(worlds[parent], worlds[source])
    xyz = np.asarray(read_accessor(doc, binary, attrs["POSITION"]))
    normal = np.asarray(read_accessor(doc, binary, attrs["NORMAL"]))
    uv = np.asarray(read_accessor(doc, binary, attrs["TEXCOORD_0"]))
    positions = (np.c_[xyz, np.ones(len(xyz))] @ to_door.T)[:, :3]
    normals = normal @ np.linalg.inv(to_door[:3, :3])
    vertices = np.column_stack((positions, normals, uv))
    ids = (np.asarray(read_accessor(doc, binary, primitive["indices"])).ravel()
           if "indices" in primitive else np.arange(len(vertices)))
    low, high = panel.min(axis=(0, 1)), panel.max(axis=(0, 1))
    fixed, moving = [], []
    for triangle in vertices[ids.reshape(-1, 3)]:
        inside = list(triangle)
        for axis, bound, sign in ((0, low[0], 1), (0, high[0], -1), (1, low[1], 1), (1, high[1], -1)):
            if not inside:
                break
            inside, outside = split_at_plane(inside, axis, bound, sign)
            fixed.extend(triangulate(outside))
        moving.extend(triangulate(inside))
    if not moving:
        return          # 2026-11-25: the side marks sit aft of the doors (kp2a_exterior_trim.py); nothing to split

    def make_primitive(tris, transform):
        tris = np.asarray(tris)
        # A clipping plane through an existing vertex can yield zero area.
        a, b, c = tris[:, 0, :3], tris[:, 1, :3], tris[:, 2, :3]
        tris = tris[np.linalg.norm(np.cross(b-a, c-a), axis=1) > 1e-12]
        if not len(tris):
            raise ValueError(f"{source_name}: no painted area on one side of the door cut")
        values = tris.reshape(-1, 8)
        pos = (np.c_[values[:, :3], np.ones(len(values))] @ transform.T)[:, :3]
        shading = values[:, 3:6] @ np.linalg.inv(transform[:3, :3])
        shading /= np.linalg.norm(shading, axis=1)[:, None]
        attributes = {}
        for key, array in (("POSITION", pos), ("NORMAL", shading), ("TEXCOORD_0", values[:, 6:])):
            attributes[key] = add_accessor(doc, binary, array.tolist(), kind=f"VEC{array.shape[1]}",
                                           component=5126, target=34962)
        return {"attributes": attributes, "material": primitive["material"], "mode": 4}

    mesh["primitives"] = [make_primitive(fixed, np.linalg.inv(to_door))]
    part_name = f"KP2A_door_livery_{name}"
    mesh_id = len(doc["meshes"])
    doc["meshes"].append({"name": part_name, "primitives": [make_primitive(moving, np.eye(4))]})
    doc["nodes"][parent].setdefault("children", []).append(len(doc["nodes"]))
    doc["nodes"].append({"name": part_name, "mesh": mesh_id})


def split_door_sill(doc, binary, index, name, door_to_frame, door_to_mesh, datum):
    """Keep the low part of the old hatch fixed around the landing-gear strut."""
    mesh = doc["meshes"][doc["nodes"][index]["mesh"]]
    cut_y = (door_to_mesh @ [0, DOOR_SILL_Y, 0, 1])[1]
    moving_y = cut_y + DOOR_SILL_CLEARANCE
    moving, sill = [], []
    for primitive in mesh["primitives"]:
        attrs = primitive["attributes"]
        xyz = np.asarray(read_accessor(doc, binary, attrs["POSITION"]))
        if xyz[:, 1].min() >= moving_y:
            moving.append(primitive)
            continue
        if xyz[:, 1].max() <= cut_y:
            sill.append(primitive)
            continue
        keys = ["POSITION", *(key for key in attrs if key != "POSITION")]
        streams = [np.asarray(read_accessor(doc, binary, attrs[key])) for key in keys]
        values = np.concatenate(streams, axis=1)
        ids = np.asarray(read_accessor(doc, binary, primitive["indices"])).reshape(-1, 3)
        above, below = [], []
        for triangle in values[ids]:
            top, _ = split_at_plane(list(triangle), 1, moving_y, 1)
            bottom, _ = split_at_plane(list(triangle), 1, cut_y, -1)
            above.extend(triangulate(top))
            below.extend(triangulate(bottom))
        for group, triangles in ((moving, above), (sill, below)):
            if not triangles:
                continue
            data = np.asarray(triangles)
            a, b, c = (data[:, k, :3] for k in range(3))
            data = data[np.linalg.norm(np.cross(b-a, c-a), axis=1) > 1e-12].reshape(-1, values.shape[1])
            attributes, start = {}, 0
            for key, stream in zip(keys, streams):
                size = stream.shape[1]
                vectors = data[:, start:start+size].copy()
                if key in ("NORMAL", "TANGENT"):
                    vectors[:, :3] /= np.maximum(np.linalg.norm(vectors[:, :3], axis=1)[:, None], 1e-12)
                if key == "TANGENT":
                    vectors[:, 3] = np.where(vectors[:, 3] >= 0, 1., -1.)
                attributes[key] = add_accessor(doc, binary, vectors.tolist(), kind=f"VEC{size}",
                                               component=5126, target=34962)
                start += size
            indices = add_accessor(doc, binary, [(i,) for i in range(len(data))],
                                   kind="SCALAR", component=5125, target=34963)
            group.append({"attributes": attributes, "indices": indices,
                          "material": primitive["material"], "mode": 4})
    mesh["primitives"] = moving
    if not sill:
        return
    fixed_name = f"KP2A_fixed_sill_{name}"
    doc["meshes"].append({"name": fixed_name, "primitives": sill})
    transform = door_to_frame @ np.linalg.inv(door_to_mesh)
    fixed = len(doc["nodes"])
    doc["nodes"][datum].setdefault("children", []).append(fixed)
    doc["nodes"].append({"name": fixed_name, "mesh": len(doc["meshes"])-1,
                         "matrix": transform.T.flatten().tolist()})
    return fixed


def finish_fixed_sill(doc, binary, parent, name, side, material_id):
    """Close the exposed shell cross section with a flush painted threshold."""
    skin = {}
    for primitive in doc["meshes"][doc["nodes"][parent]["mesh"]]["primitives"]:
        name_in_mesh = doc["materials"][primitive["material"]]["name"]
        positions = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
        indices = np.asarray(read_accessor(doc, binary, primitive["indices"])).reshape(-1, 3)
        skin[name_in_mesh] = Surface(positions[indices], side if name_in_mesh == "MI_CarPaint_White" else -side)
    exterior, interior = skin["MI_CarPaint_White"], skin["MI_Plastic_Rough"]
    # Sample each cut face below its boundary, then place the cover on the
    # boundary itself. The cover inherits the fixed shell's transform.
    x = np.linspace(-.6199, -.0001, 37)
    points = np.asarray([[face.point(at, DOOR_SILL_Y - .00001) for at in x]
                         for face in (exterior, interior)])
    points[:, :, 1] = DOOR_SILL_Y
    outer, inner = points
    cap = MeshBatch()
    for a, b, c, d in zip(outer[:-1], outer[1:], inner[1:], inner[:-1]):
        quad = (a, b, c, d)
        cap.quad(*(quad if side > 0 else quad[::-1]))
    cap.write(doc, binary, f"KP2A_fixed_sill_cap_{name}", material_id, parent=parent)


def finish_door_edge(doc, binary, parent, name, side, worlds, mats):
    mesh = doc["meshes"][doc["nodes"][parent]["mesh"]]
    # The old rectangular opening cut also severed the horizontal cabin sill,
    # rail and liner. Their exposed cross-sections project from the open hatch.
    # Its dedicated, contour-fitted inner lining is already a door child.
    trim = {"Cabin_trim", "Premium_liner", "Premium_metal"}
    mesh["primitives"] = [p for p in mesh["primitives"]
                          if doc["materials"][p["material"]]["name"] not in trim]
    # The lower inner plastic panel crosses the painted skin at the aft
    # jamb by up to 1.2 mm. Set back only this lining in the moving hatch.
    liner, = [p for p in mesh["primitives"] if doc["materials"][p["material"]]["name"]=="MI_Plastic_Rough"]
    positions = np.asarray(read_accessor(doc, binary, liner["attributes"]["POSITION"]))
    positions[:, 2] -= side * .0035
    liner["attributes"]["POSITION"] = add_accessor(doc, binary, positions.tolist(), kind="VEC3",
                                                   component=5126, target=34962)
    datum = require_unique(doc, "Flight_ground_datum")
    door_to_frame = np.linalg.solve(worlds[datum], worlds[parent])
    sill = split_door_sill(doc, binary, parent, name, door_to_frame, np.eye(4), datum)
    finish_fixed_sill(doc, binary, sill, name, side, mats["paint"])
    for child in doc["nodes"][parent]["children"]:
        if doc["nodes"][child]["name"].startswith("detailed_cabin_20260923_lining_"):
            split_door_sill(doc, binary, child, name+"_liner", door_to_frame,
                            np.linalg.inv(node_matrix(doc["nodes"][child])), datum)
    finish = {"MI_CarPaint_White": (MeshBatch(), mats["paint"], .007),
              "MI_Glass_Windshield_Tinted": (MeshBatch(), mats["rubber"], .003)}
    for primitive in mesh["primitives"]:
        material_name = doc["materials"][primitive["material"]]["name"]
        if material_name not in finish:
            continue
        rim, _, depth = finish[material_name]
        xyz = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
        indices = np.asarray(read_accessor(doc, binary, primitive["indices"])).reshape(-1, 3)
        edges = {}
        for triangle in xyz[indices]:
            for a, b in zip(triangle, np.roll(triangle, -1, axis=0)):
                if np.linalg.norm((a-b)[:2]) < 1e-6:
                    continue
                cut = any(abs(a[axis]-limit)<1e-5 and abs(b[axis]-limit)<1e-5
                          for axis, limit in ((0,-.62),(0,0),(1,DOOR_SILL_Y+DOOR_SILL_CLEARANCE),(1,.9)))
                if cut:
                    key = tuple(sorted((tuple(a.round(6)), tuple(b.round(6)))))
                    # Glazing can carry coincident front/back faces.
                    edges.setdefault(key, (a,b))
        inset = np.array([0, 0, -side*depth])
        for a, b in edges.values():
            rim.quad(a, b, b+inset, a+inset)
    for material_name, (rim, material_id, _) in finish.items():
        suffix = "glazing_edge" if "Glass" in material_name else "painted_edge"
        rim.write(doc, binary, f"KP2A_{suffix}_{name}", material_id, parent=parent)


def fit_door_hinges(doc, binary, parent, name, surface, jamb, old_world, mats):
    # Two bearing centres on the moulded forward edge. The outward clearance
    # keeps the straight pin line outside the curved jamb between the hinges.
    origin, upper = (surface.point(0, y, .011) for y in (.270, .415))
    axis = unit(upper - origin)
    pivot_x = np.array([1., 0., 0.])
    frame = np.eye(4)
    frame[:3, :3] = np.column_stack((pivot_x, axis, np.cross(pivot_x, axis)))
    frame[:3, 3] = origin
    inverse = np.linalg.inv(frame)

    # Leave every existing panel, glazing, UV and trim vertex registered when
    # closed. The original named root now rotates about its new local Y.
    node = doc["nodes"][parent]
    panel = {"name": f"KP2A_door_panel_{name}", "mesh": node.pop("mesh"),
             "children": node.pop("children"), "matrix": inverse.T.flatten().tolist()}
    doc["nodes"].append(panel)
    node.clear()
    node.update(name=f"Ground_door_{name}", children=[len(doc["nodes"])-1],
                matrix=(old_world @ frame).T.flatten().tolist())

    # 2026-11-25 (kp2a_exterior_trim.py): two painted, streamlined hinge fairings split at the pin line; the
    # pins and arms are inside them, so nothing bare stands on the skin.
    from kp2a_exterior_trim import hinge_fairings
    fixed, moving, fixed_face, moving_face = hinge_fairings(surface, jamb, (origin, upper), axis, surface.side)
    fixed.write(doc, binary, f"KP2A_hinge_fixed_{name}", mats["paint"], matrix=old_world)
    moving.write(doc, binary, f"KP2A_hinge_moving_{name}", mats["paint"], parent=parent, world_to_local=inverse)
    fixed_face.write(doc, binary, f"KP2A_hinge_parting_fixed_{name}", mats["shadow"], matrix=old_world)
    moving_face.write(doc, binary, f"KP2A_hinge_parting_moving_{name}", mats["shadow"], parent=parent,
                      world_to_local=inverse)


def add_doors(doc, binary, worlds, mats):
    body = next(i for i, node in enumerate(doc["nodes"])
                if "KP2A_Parts_KP2A_Body" in node.get("name", "")
                and "BodyWindow" not in node.get("name", "") and "mesh" in node)
    body_triangles = _mesh_triangles(doc, binary, body, worlds[body])
    for name, side in (("left", 1), ("right", -1)):
        parent = require_unique(doc, f"Ground_door_{name}")
        finish_door_edge(doc, binary, parent, name, side, worlds, mats)
        panel = _mesh_triangles(doc, binary, parent)
        surface = Surface(panel, side)
        fit_door_mark(doc, binary, worlds, parent, name, panel)
        bounds = (-.616, -.004, DOOR_SILL_Y + DOOR_SILL_CLEARANCE + .004, .896)
        seal = skin_ribbon(surface, rounded_outline(bounds, .030), .0024, .0008, closed=True)
        seal.write(doc, binary, f"KP2A_door_seal_{name}", mats["rubber"], parent=parent)
        trim = skin_ribbon(surface, glazing_sill(doc, binary, parent), .0022, .0008, closed=False)
        trim.write(doc, binary, f"KP2A_window_trim_{name}", mats["graphite"], parent=parent)

        # 2026-11-25 (kp2a_exterior_trim.py): a flush paddle in body paint inside a hairline gap, a finger pocket,
        # a keyed lock forward of it and an EXIT placard above. The free edge is aft (negative X); hinge at X=0.
        from kp2a_exterior_trim import exit_placard, flush_handle, _write_textured
        parts = flush_handle(surface, side, mats, flush_patch, skin_ribbon, rounded_outline)
        for part, label in (("gap", "handle"), ("paddle", "handle_lever"), ("pocket", "handle_pocket"),
                            ("lock", "door_lock")):
            batch, material_id = parts[part]
            batch.write(doc, binary, f"KP2A_{label}_{name}", material_id, parent=parent)
        if "stencils" in mats:
            P, N, UV, F = exit_placard(surface, side, mats["stencil_rects"])
            _write_textured(doc, binary, P, N, UV, F, mats["stencils"], name=f"KP2A_exit_placard_{name}", parent=parent)
        old_world = worlds[parent]
        jamb = Surface(body_triangles - old_world[:3, 3], side)
        fit_door_hinges(doc, binary, parent, name, surface, jamb, old_world, mats)


def add_body_panels(doc, binary, worlds, mats):
    body = next(i for i, node in enumerate(doc["nodes"])
                if "KP2A_Parts_KP2A_Body" in node.get("name", "")
                and "BodyWindow" not in node.get("name", "") and "mesh" in node)
    world_triangles = _mesh_triangles(doc, binary, body, worlds[body])
    for side, label in ((-1, "port"), (1, "starboard")):
        surface = Surface(world_triangles, side)
        path = rounded_outline((-.88, -.50, 1.10, 1.38), .032)
        seam = skin_ribbon(surface, path, .0017, .0008, closed=True)
        seam.write(doc, binary, f"KP2A_service_panel_{label}", mats["graphite"])
        fasteners = MeshBatch()
        for x in (-.853, -.527):
            for y in (1.127, 1.353):
                p = surface.point(x,y,.0006)
                fasteners.cylinder(p, p+[0,0,side*.0006], .0025, segments=12)
        fasteners.write(doc, binary, f"KP2A_panel_fasteners_{label}", mats["titanium"])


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


def rotor_motion_disc(doc, binary, name, material_index, parent, positions):
    """Keep the exposure inside the blade sweep and shade it radially."""
    radii = np.hypot(positions[:, 0], positions[:, 2])
    radius = float(radii.max())
    y = float(np.median(positions[radii > .65 * radius, 1]))
    # Spun carbon blades cover a decreasing part of each revolution as the
    # circumference grows. The outer paint makes a short, soft amber band.
    rings = (
        (.24, (.038, .053, .065, 0)),
        (.29, (.040, .055, .067, .25)),
        (.47, (.042, .058, .071, .30)),
        (.68, (.049, .062, .074, .25)),
        (.82, (.060, .072, .082, .17)),
        (.918, (.070, .081, .090, .10)),
        (.939, (.52, .30, .055, .13)),
        (.978, (.53, .32, .073, .10)),
        (1., (.50, .31, .073, 0)),
    )
    batch = MeshBatch()
    colors = []
    for (inner, inside), (outer, outside) in zip(rings, rings[1:]):
        for i in range(96):
            a, b = math.tau * i / 96, math.tau * (i + 1) / 96
            def point(r, angle):
                return [radius * r * math.cos(angle), y, radius * r * math.sin(angle)]
            batch.quad(point(inner, a), point(inner, b), point(outer, b), point(outer, a),
                       normals=[(0, 1, 0)] * 4)
            colors.extend((inside, inside, outside, inside, outside, outside))
    index = batch.write(doc, binary, name, material_index, parent=parent)
    primitive = doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"][0]
    primitive["attributes"]["COLOR_0"] = add_accessor(
        doc, binary, colors, kind="VEC4", component=5126, target=34962)
    # Cesium restores this node to its full size when the model is attached.
    doc["nodes"][index]["scale"] = [1e-6, 1e-6, 1e-6]


def mark_rotor_surface(doc, binary, primitive, exposure_uv):
    attrs = primitive["attributes"]
    if "TEXCOORD_1" in attrs:
        existing = np.asarray(read_accessor(doc, binary, attrs["TEXCOORD_1"]))
        if not np.allclose(existing, exposure_uv, atol=1e-6):
            raise ValueError("KP-2A rotor surface already uses different exposure coordinates")
        return
    # glTF requires numbered UV sets to start at zero. The carbon texture's
    # original UV remains in set 0; untextured surfaces need only a constant.
    if "TEXCOORD_0" not in attrs:
        attrs["TEXCOORD_0"] = add_accessor(doc, binary, [(0, 0)] * len(exposure_uv),
                                          kind="VEC2", component=5126, target=34962)
    attrs["TEXCOORD_1"] = add_accessor(doc, binary, exposure_uv, kind="VEC2", component=5126, target=34962)


def apply_rotor_exposure(doc, binary, spec, channel, turn):
    """Add only tagged UVs and blending to existing rotor surfaces, including published rigs."""
    def surfaces(node):
        return doc["meshes"][node["mesh"]]["primitives"]

    blade_node = doc["nodes"][require_unique(doc, spec["blade_node"])]
    blade, = surfaces(blade_node)
    disc, = surfaces(doc["nodes"][require_unique(doc, spec["blur_node"])])
    tag = 2 * channel + 3
    for surface in [blade, *(p for i in blade_node["children"] for p in surfaces(doc["nodes"][i]))]:
        count = doc["accessors"][surface["attributes"]["POSITION"]]["count"]
        mark_rotor_surface(doc, binary, surface, [(tag, -1)] * count)
        doc["materials"][surface["material"]]["alphaMode"] = "BLEND"

    # Fit the five swept chords independently at each annular radius, so the
    # start of a streak follows the curved blade all the way to its amber tip.
    def polar(primitive):
        xyz = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
        return np.hypot(xyz[:, 0], xyz[:, 2]), np.arctan2(xyz[:, 2], xyz[:, 0])

    radii, angles = polar(blade)
    rings, phase = polar(disc)
    normalized = radii / radii.max()
    rings = np.round(rings / radii.max(), 3)
    phase *= 5
    for ring in np.unique(rings):
        near = np.abs(normalized - ring) < .065
        phase[rings == ring] -= np.angle(np.mean(np.exp(5j * angles[near])))
    phase *= turn
    uv = np.column_stack((tag + .45 * np.cos(phase), 1 + .45 * np.sin(phase)))
    mark_rotor_surface(doc, binary, disc, uv.tolist())


def add_rotor_finish(doc, binary, suffix, primary, mats, channel):
    rotor = doc["nodes"][primary]
    mesh = doc["meshes"][rotor["mesh"]]
    blade = next(p for p in mesh["primitives"]
                 if doc["materials"][p["material"]]["name"] == "MI_Plastic_Clean")
    positions = np.asarray(read_accessor(doc, binary, blade["attributes"]["POSITION"]), float)
    tip = blade_tip_overlay(doc, binary, primary, mats["blade_tip"], f"KP2A_{suffix}_tip_paint")
    blade["material"] = mats["carbon"]
    mesh["primitives"].remove(blade)
    blade_name = f"KP2A_{suffix}_blades"
    doc["nodes"].append({"name": blade_name, "mesh": len(doc["meshes"]), "children": [tip]})
    rotor["children"].remove(tip)
    rotor["children"].append(len(doc["nodes"]) - 1)
    doc["meshes"].append({"name": blade_name, "primitives": [blade]})
    blur_name = f"KP2A_{suffix}_motion_blur"
    rotor_motion_disc(doc, binary, blur_name, mats["blur"], primary, positions)
    spec = {"blur_node": blur_name, "blade_node": blade_name, "exposure_channel": channel}
    apply_rotor_exposure(doc, binary, spec, channel, -1 if "_CW_" in suffix else 1)
    return spec


def add_flight_deck(doc, binary, meta, worlds, mats):
    """Shape the visual control grip and fit an instrument strip below the live displays."""
    cockpit = require_unique(doc, "detailed_cabin_20260923")
    stick = require_unique(doc, "Cabin_sidestick")
    x, y, z = worlds[stick][:3, 3]
    doc["nodes"][stick].pop("mesh")
    mount = MeshBatch()
    mount.box([x, .558, z - .034], [.092, .020, .056])
    mount.cone([x, .565, z - .034], [x, y - .068, z], .026, .029)
    mount.write(doc, binary, "KP2A_sidestick_mount", mats["graphite"], parent=cockpit)
    boot = MeshBatch()
    boot.cone([x, y - .071, z], [x, y - .031, z], .031, .015)
    for step, radius in enumerate((.027, .023, .019)):
        boot.torus([x, y - .062 + .01 * step, z], [0, 1, 0], radius, .0023,
                   segments=24, rings=6)
    boot.write(doc, binary, "KP2A_sidestick_boot", mats["rubber"], parent=cockpit)
    grip = MeshBatch()
    neck, head = np.array([x, y - .035, z]), np.array([x - .033, y + .075, z - .0048])
    grip.cone(neck, head, .013, .022, segments=32)
    grip.torus(head, head - neck, .016, .006, segments=32, rings=8)
    grip.write(doc, binary, "KP2A_sidestick_grip", mats["graphite"], parent=cockpit)
    switches = MeshBatch()
    top = head - [.002, 0, .001]
    switches.cylinder(top, top + [.002, .008, 0], .0095, segments=20)

    # The original screen anchors are used to line up the fascia. Controls sit
    # below the displays where they cannot occlude the cockpit hit rectangles.
    strip = MeshBatch()
    for screen in meta["cockpit"]["screens"]:
        sx, sy, sz = screen["center"]
        low = sy - screen["height"] * .79
        strip.box([sx + .023, low, sz], [.012, .037, screen["width"] * .86])
        for offset in (-.051, .051):
            centre = np.array([sx + .014, low, sz + offset])
            switches.cylinder(centre, centre - [.008, 0, 0], .011, segments=24)
        for offset in (-.018, 0, .018):
            switches.box([sx + .014, low, sz + offset], [.003, .007, .010])
    strip.write(doc, binary, "KP2A_instrument_fascia", mats["graphite"], parent=cockpit)
    switches.write(doc, binary, "KP2A_cockpit_switchgear", mats["titanium"], parent=cockpit)


def add_mechanics(doc, binary, worlds, mats, display_scale):
    links = []
    rotor_visuals = {}
    # The tilt joint (kp2a_tilt_joint.py): a fork on the boom carrying the bearings, a spindle, horns and two
    # actuators, in the palette's finishes plus chrome for the actuator rods.
    mats = dict(mats, chrome=material(doc, "KP2A_chrome_rod", (.84, .86, .88, 1), .1, 1.0))
    parents = {child: index for index, node in enumerate(doc["nodes"]) for child in node.get("children", [])}
    joint = None
    for side, label in (("L", -1), ("R", 1)):
        parent = require_unique(doc, f"KP2_front_{side}")
        inv = np.linalg.inv(worlds[parent])
        pivot = worlds[parent][:3, 3].copy()
        z = float(pivot[2])
        hub = np.array([2.3578, 1.6269, z])
        frame = parents[parent]          # the static airframe node the hinge hangs from
        # The joint keeps the shape it was laid out with at the 13.2 m display (file units); its record is restated
        # at the display scale below (2026-12-14, kp2a_scale.py).
        links.extend(add_tilt_joint(doc, binary, side, pivot, parent, inv, mats, LAYOUT_METRES_PER_UNIT,
                                    frame, np.linalg.inv(worlds[frame])))
        # 2026-11-24: one cowl replaces the boxy tilt housing, and the boom tip is closed by a cradle around the
        # cowl's drum (kp2a_tilt_nacelle.py). The motor fins, gearbox bolts and the cover's service blank that
        # sat on the old housing are no longer drawn: they would stand through the new cowl.
        nacelle = fit_nacelle(doc, binary, side, pivot, parent, inv, frame, np.linalg.inv(worlds[frame]), display_scale)
        if joint is None:
            # The rotor axis is +X in the authored cruise pose, so the thrust line's distance from the
            # axis is the hub's height above or below it; the fork bearings sit at the cheeks' middle.
            kin = tilt_kinematics(LAYOUT_METRES_PER_UNIT)
            size = display_scale / LAYOUT_METRES_PER_UNIT
            joint = design_loads(abs(hub[1] - pivot[1]) * display_scale, 2 * sum(TILT_CHEEK) / 2 * display_scale,
                                 {k: v * size for k, v in kin["arms_m"].items()}, max(kin["lengths"]) * display_scale,
                                 size=size)
            joint["geometry_m"] = {"horn_radius": round(kin["radius"] * display_scale, 3),
                                   "horn_angle_deg_at_cruise": TILT_HORN_DEG,
                                   "fixed_trunnion_from_axis": [round(v * display_scale, 4) for v in kin["fixed"]],
                                   "stroke": round(kin["stroke"] * display_scale, 3),
                                   "pin_to_pin": [round(min(kin["lengths"]) * display_scale, 3),
                                                  round(max(kin["lengths"]) * display_scale, 3)],
                                   "bearing_spacing": round(2 * sum(TILT_CHEEK) / 2 * display_scale, 3)}
    for side, sign in (("L", -1), ("R", 1)):
        z = -1.624 if sign < 0 else 1.6267
        x = -1.2635
        fins = MeshBatch()
        for y in np.linspace(1.569, 1.652, 9):
            fins.torus([x, y, z], [0, 1, 0], .124, .0035, segments=40)
        fins.torus([x, 1.667, z], [0, 1, 0], .073, .006, segments=36)
        fins.write(doc, binary, f"KP2A_rear_{side}_motor_fins", mats["graphite"])

    for channel, suffix in enumerate(("PropellerA_CW_L", "PropellerA_CCW_R",
                                      "PropellerB_CCW_L", "PropellerB_CW_R")):
        node = next(i for i, n in enumerate(doc["nodes"]) if suffix in n.get("name", "") and "mesh" in n)
        if "PropellerB" in suffix:
            add_rear_cap(doc, binary, node, f"KP2A_{suffix}_black_cap")
        rotor_visuals[suffix] = add_rotor_finish(doc, binary, suffix, node, mats, channel)
    joint["nacelle"] = nacelle
    return links, rotor_visuals, joint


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
    mats = material_palette(doc, binary)
    flight = meta["flight_visual"]
    display_scale = flight["display_extent_m"] / flight["measured_extent_m"]
    # The airframe's skins are modelled in Blender (2026-12-29, kp2a_remodel.py); every later step that seats something
    # on the wing, a boom or the fuselage projects onto them. The blades are shaped from a hover rotor design before
    # the rotor finish, so tip paint, blur and exposure follow them.
    parts = parts_path(input_path.parent)
    airframe_parts = fit_skins(doc, binary, worlds, parts)
    turns = {rotor["name"].split("PublicParts_")[-1]: rotor["turn"] for rotor in flight["rotors"]["nodes"]}
    # The blades keep the shape they were designed with for the 13.2 m display (tip radius 1.4946 m, 1,120 rpm); at
    # the true size they are drawn 0.758 as large (D 2.26 m, VDT DB rotor 2.288 m). Redesigning them for the VDT mass
    # and rotor speed belongs with the change of the dynamics (2026-12-14).
    propeller_blades = shape_blades(doc, binary, LAYOUT_METRES_PER_UNIT, turns)
    propeller_blades.update(sized_at_display_m=13.2,
                            drawn_tip_radius_m=round(propeller_blades["tip_radius_m"] * display_scale / LAYOUT_METRES_PER_UNIT, 4))
    cabin_people = finish_cabin(doc, binary, meta["cockpit"], display_scale)
    add_flight_deck(doc, binary, meta, worlds, mats)
    # 2026-11-25 exterior trim (kp2a_exterior_trim.py): marks re-placed before the doors are cut; fittings after.
    from kp2a_exterior_trim import VERSION as TRIM_VERSION, add_fittings, place_marks, trim_materials
    mats = trim_materials(doc, binary, mats)
    marks = place_marks(doc, binary, world_matrices(doc))
    add_doors(doc, binary, worlds, mats)
    add_body_panels(doc, binary, worlds, mats)
    fittings = add_fittings(doc, binary, world_matrices(doc), mats)
    # 2026-11-25 landing gear (kp2a_landing_gear.py): articulated oleo gear, modelled extended; runtime gear_pose.js
    from kp2a_landing_gear import build_gear
    gear_node = next(i for i, n in enumerate(doc["nodes"]) if n.get("name", "").endswith("_KP2A_Gear"))
    landing_gear = build_gear(doc, binary, gear_node, require_unique(doc, "Flight_ground_datum"), world_matrices(doc))
    exterior_trim = {"version": TRIM_VERSION, "marks": marks, "fittings": fittings,
                     "doors": "painted streamlined hinge fairings split at the pin line; flush paddle handle in a "
                              "hairline gap with finger pocket and keyed lock; EXIT placard"}
    cabin_lining = line_cabin(doc, binary)
    cabin_liner = fit_liner(doc, binary)
    baggage_bay = fit_baggage_bay(doc, binary)
    remove_superseded_tilt_shafts(doc, binary)
    links, rotor_visuals, joint = add_mechanics(doc, binary, worlds, mats, display_scale)
    airframe_parts["fittings"] = fit_parts(doc, binary, world_matrices(doc), parts)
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
                      visual_refinement="kp2a_20261124; layered paint, booms painted like the wing with fillets into it, blades shaped from a hover rotor design (ideal twist, CT/sigma chord, cambered sections), a round front tilt cowl whose drum turns in a boom-tip cradle between rounded fork lugs, contoured cabin, painted hinge fairings and flush paddle handles on the doors, side marks aft of the doors, beacons, antennas, pitot and static ports, and an engineered front tilt joint (boom fork on spherical bearings, hollow Ti spindle, dual EMAs)",
                      inherited_normals_repaired=repaired_normals, cabin_lining=cabin_lining,
                      cabin_liner=cabin_liner, baggage_bay=baggage_bay, cabin_people=cabin_people,
                      airframe_parts=airframe_parts, boom_fairing=boom_fairing_record(airframe_parts["fittings"]),
                      propeller_blades=propeller_blades, exterior_trim=exterior_trim,
                      landing_gear=landing_gear)
        flight["rotors"]["tilt"]["links"] = links
        flight["rotors"]["tilt"]["joint"] = joint
        new_meta["cockpit"]["interior_refinement"] = (
            "kp2a_20261123; four seats in two rows facing each other, contoured boarding floor and central aisle, "
            "baggage bay behind the second row")
        ground_door = new_meta["cockpit"]["ground_door"]
        sill_y = worlds[require_unique(doc, ground_door["nodes"]["right"])][1, 3] + DOOR_SILL_Y
        ground_door["height_m"] = sill_y * display_scale
        for rotor in flight["rotors"]["nodes"]:
            matches = [parts for suffix, parts in rotor_visuals.items() if rotor["name"].endswith(suffix)]
            if len(matches) != 1: raise ValueError(f"rotor visual targets unresolved: {rotor['name']}")
            rotor.update(matches[0])
        superseded_note = " KP-2A surface/mechanism/door detail; retained five original blade surfaces and KADA/VIBUM marks."
        detail_note = (" KP-2A surface/mechanism/door detail; booms in the wing paint with fillets into the wing; "
                       "five blades per rotor shaped from a hover rotor design (kp2a_propeller_blades.py); "
                       "front tilt cowl and boom-tip cradle checked through 0-90 degrees (kp2a_tilt_nacelle.py); "
                       "retained KADA/VIBUM marks.")
        old_glazing = "Clear cockpit glazing: clear_uam_glazing.py; pale cool tint, alpha 0.12, nonmetal."
        new_glazing = "Cockpit glazing: slate-blue tint, alpha 0.36, with a dielectric clear coat."
        # Drop this sentence in any earlier wording (each refinement round rewrote it) before adding today's.
        earlier = re.sub(r" KP-2A surface/mechanism/door detail;.*?KADA/VIBUM marks\.", "",
                         flight.get("note", "").replace(old_glazing, new_glazing).replace(superseded_note, ""))
        flight["note"] = earlier.rstrip() + detail_note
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
