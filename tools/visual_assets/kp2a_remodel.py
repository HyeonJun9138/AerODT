"""KP-2A parts modelled in Blender (blender/kp2a_parts.py) put into the refined flight model.

The parts are kept in the asset at source/parts.glb with their digest in the record, so the model is rebuilt byte for
byte without Blender. A part's node name says where it goes: "<node>__skin" replaces what that node drew,
"<node>__KP2A_..." is hung under the node by the name after the underscores. Positions are in file coordinates and are
taken into the node's own frame. A material that the model already has is used as it is; nothing else of the model is
touched. Nodes of the rig, their places and their names stay.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np

from split_rotor_nodes import add_accessor, read_accessor, read_glb

VERSION = "kp2a_remodel_20261229"
PARTS = "source/parts.glb"
# What a new skin takes the place of. The fuselage's node also carries its inner mouldings and window sills: they stay.
REPLACED = {"KP2A_Parts_KP2A_Wing": None, "KP2A_Parts_KP2A_Boom1_R": None, "KP2A_Parts_KP2A_Boom1_L": None,
            "KP2A_Parts_KP2A_Body": {"MI_CarPaint_White"}}
# Motor, gearbox and inverter housings are inside the cowls and the rear drums, where nothing can see them.
HIDDEN = ("_KP2A_PublicParts_Gearbox_", "_KP2A_PublicParts_Inverter_", "_KP2A_PublicParts_Motor_")
TEXTURED = {"MI_CarPaint_White", "MI_CarPaint_Blue", "MI_CarPaint_Silver"}


def parts_path(folder):
    return Path(folder) / PARTS


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def strip_hidden(doc, binary):
    """Take the enclosed housings' meshes away; their nodes stay for the rig and the observation bindings."""
    count = names = 0
    for node in doc["nodes"]:
        if any(part in node.get("name", "") for part in HIDDEN) and "mesh" in node:
            for p in doc["meshes"][node.pop("mesh")]["primitives"]:
                count += doc["accessors"][p["indices"]]["count"] // 3
            names += 1
    if names != 12:
        raise ValueError(f"KP-2A drive housings changed: {names}")
    return {"nodes": names, "triangles": count}


def _array(doc, binary, values, kind, component=5126, target=34962):
    return add_accessor(doc, binary, values.tolist(), kind=kind, component=component, target=target)


def splice(doc, binary, worlds, path, skins):
    """Put the skins (skins=True) or the fittings into the model; returns {node name: triangles}."""
    new, raw = read_glb(path)
    names = {}
    for i, n in enumerate(doc["nodes"]):
        names.setdefault(n.get("name"), []).append(i)
    known = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    added = {}
    for part in sorted((n for n in new["nodes"] if "mesh" in n), key=lambda n: n["name"]):
        owner, _, label = part["name"].partition("__")
        if (label == "skin") != skins:
            continue
        if len(names.get(owner, [])) != 1:
            raise ValueError(f"{part['name']}: no single node {owner}")
        if any(k in part for k in ("matrix", "translation", "rotation", "scale")):
            raise ValueError(f"{part['name']}: parts are written in file coordinates")
        node = names[owner][0]
        to_local = np.linalg.inv(worlds[node])
        turned = np.linalg.det(to_local[:3, :3]) < 0
        primitives = []
        for p in new["meshes"][part["mesh"]]["primitives"]:
            material = new["materials"][p["material"]]["name"]
            if material not in known:
                raise ValueError(f"{part['name']}: the KP-2A has no finish {material}")
            pos = np.asarray(read_accessor(new, raw, p["attributes"]["POSITION"]), float)
            nor = np.asarray(read_accessor(new, raw, p["attributes"]["NORMAL"]), float)
            pos = (np.c_[pos, np.ones(len(pos))] @ to_local.T)[:, :3]
            nor = nor @ worlds[node][:3, :3]
            nor /= np.linalg.norm(nor, axis=1, keepdims=True)
            faces = np.asarray(read_accessor(new, raw, p["indices"]), int).reshape(-1, 3)
            if turned:
                faces = faces[:, ::-1]
            attributes = {"POSITION": _array(doc, binary, pos, "VEC3"), "NORMAL": _array(doc, binary, nor, "VEC3")}
            if material in TEXTURED:
                uv = np.asarray(read_accessor(new, raw, p["attributes"]["TEXCOORD_0"]), float)
                attributes["TEXCOORD_0"] = _array(doc, binary, uv, "VEC2")
            primitives.append({"attributes": attributes, "material": known[material], "mode": 4,
                               "indices": _array(doc, binary, faces.reshape(-1, 1), "SCALAR", 5125, 34963)})
            added[label if label != "skin" else owner] = added.get(label if label != "skin" else owner, 0) + len(faces)
        if label == "skin":
            suffix = next((v for k, v in REPLACED.items() if owner.endswith(k)), None)
            if suffix is not None:
                kept = [p for p in doc["meshes"][doc["nodes"][node]["mesh"]]["primitives"]
                        if doc["materials"][p["material"]]["name"] not in suffix]
                primitives += kept
            doc["meshes"].append({"name": owner, "primitives": primitives})
            doc["nodes"][node]["mesh"] = len(doc["meshes"]) - 1
        else:
            if label in names:
                raise ValueError(f"{label}: already in the model")
            doc["meshes"].append({"name": label, "primitives": primitives})
            doc["nodes"].append({"name": label, "mesh": len(doc["meshes"]) - 1})
            doc["nodes"][node].setdefault("children", []).append(len(doc["nodes"]) - 1)
    return added


def seat_top_marks(doc, binary, worlds):
    """Lay the wing-top logo rows on the new skin where they were: same plan position, size and image.

    The acquired decals also ran down the fuselage's shoulder under the wing; those few triangles go."""
    from kp2a_exterior_trim import Skin, TOP_MARKS, _named_triangles, _node, _write_textured
    from kp2a_surface_finish import _cast
    skin = Skin(np.concatenate([_named_triangles(doc, binary, worlds, "KP2A_Parts_" + n) for n in ("KP2A_Wing", "KP2A_Body")]))
    record = {}
    for name in TOP_MARKS:
        index = _node(doc, name)
        p = doc["meshes"][doc["nodes"][index]["mesh"]]["primitives"][0]
        pos = np.asarray(read_accessor(doc, binary, p["attributes"]["POSITION"]), float)
        pos = (np.c_[pos, np.ones(len(pos))] @ worlds[index].T)[:, :3]
        uv = np.asarray(read_accessor(doc, binary, p["attributes"]["TEXCOORD_0"]), float)
        faces = (np.asarray(read_accessor(doc, binary, p["indices"]), int) if "indices" in p else np.arange(len(pos))).reshape(-1, 3)
        tri = np.concatenate((pos, uv), axis=1)[faces]
        kept = tri[tri[:, :, 1].mean(axis=1) >= 1.52]
        dropped = len(tri) - len(kept)
        size = .045
        while True:                                          # halve the longest edges until the row can follow the skin
            edge = np.stack([np.linalg.norm(kept[:, (k + 1) % 3, [0, 2]] - kept[:, k, [0, 2]], axis=1) for k in range(3)], 1)
            k, long = edge.argmax(1), edge.max(1) > size
            if not long.any():
                break
            t, k = kept[long], k[long]
            r = np.arange(len(t))
            a, b, c = t[r, k], t[r, (k + 1) % 3], t[r, (k + 2) % 3]
            middle = (a + b) / 2
            kept = np.concatenate((kept[~long], np.stack((a, middle, c), 1), np.stack((middle, b, c), 1)))
        flat = kept.reshape(-1, 5)
        _, first, inverse = np.unique(np.round(flat, 6), axis=0, return_index=True, return_inverse=True)
        points = flat[first]
        down = np.tile([0, -1., 0], (len(points), 1))
        for _ in range(12):                 # a corner on the wing's very edge has nothing, or the fuselage, under it
            origins = np.column_stack((points[:, 0], np.full(len(points), 2.4), points[:, 2]))
            t, normals = _cast(skin.scene, origins, down)
            off = ~(2.4 - t > 1.46)
            if not off.any():
                break
            points[off, 0] += .001 * np.sign(.9 - points[off, 0])
        if off.any():
            raise ValueError(f"{name}: the row runs off the wing at {np.round(points[off], 3).tolist()}")
        normals = normals * np.sign(normals[:, 1:2])
        points[:, 1] = 2.4 - t
        points[:, :3] += normals * .0009
        faces = inverse.reshape(-1, 3)
        faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
        n = np.cross(points[faces[:, 1], :3] - points[faces[:, 0], :3], points[faces[:, 2], :3] - points[faces[:, 0], :3])
        faces[n[:, 1] < 0] = faces[n[:, 1] < 0][:, ::-1]
        _write_textured(doc, binary, points[:, :3], normals, points[:, 3:], faces, p["material"], node=index,
                        to_local=np.linalg.inv(worlds[index]))
        record[name] = {"triangles": int(len(faces)), "off_wing_triangles_removed": int(dropped)}
    return record


def fit_skins(doc, binary, worlds, path):
    """New wing, boom, fuselage and control surface skins in place of the acquired ones."""
    hidden = strip_hidden(doc, binary)
    added = splice(doc, binary, worlds, path, True)
    for node in doc["nodes"]:                        # the flat jambs at the old hinge lines; the new wing has its own cove
        if node.get("name", "").startswith("KP2_control_surface_") and node["name"].endswith("_hinge_rail"):
            node.pop("mesh", None)
    marks = seat_top_marks(doc, binary, worlds)
    return {"version": VERSION, "parts": PARTS, "wing_top_marks": marks, "parts_sha256": digest(path),
            "modelled_by": "tools/visual_assets/blender/kp2a_parts.py", "skins": added, "enclosed_housings_removed": hidden}


def fit_parts(doc, binary, worlds, path):
    return splice(doc, binary, worlds, path, False)


def boom_fairing_record(fittings):
    """What the record says of the boom-to-wing fairings (sizes as blender/kp2a_fittings.py draws them)."""
    return {"version": VERSION, "fillet_radius_model": .055, "ahead_of_leading_edge_model": .115,
            "behind_trailing_edge_model": .24,
            "booms": {side: {"node": name, "triangles": fittings[name]}
                      for side in "RL" for name in [f"KP2A_boom_{side}_wing_fillet"]}}
