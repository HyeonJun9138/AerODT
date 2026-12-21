"""Redraw the Joby S4's exterior as lofted surfaces on the acquired model's skeleton (2026-11-25).

Input: the published cabin rig (flight_joby_s4_cabin_model.glb). Its cabin, cockpit, occupants and every node of
the rig (tilt hinges, rotors, control surfaces, side hatches) are kept; the exterior the acquired game mesh drew
(slab wing and tail, can nacelles, paddle blades, painted windows, stick landing gear) is taken out and drawn again
by joby_airframe_geometry.py. The acquired model.glb is never touched.

    python build_joby_airframe.py                      # writes flight_joby_s4_airframe_model.glb beside the input
    python build_joby_airframe.py --far                # writes flight_joby_s4_exterior_lod_model.glb: the exterior
                                                       # alone at about a third of the triangles, for far aircraft
    python build_joby_airframe.py --preview out.glb    # the exterior alone and unrigged, for looking at

publish_joby_airframe.py runs both, batches the first and records all three in asset.json.

Deterministic: the same input gives the same bytes.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

import joby_airframe_geometry as G
from joby_airframe_geometry import Mesh
from kp2a_surface_finish import _info, _texture, make_maps
from split_rotor_nodes import add_accessor, read_accessor, read_glb, write_glb

VERSION = "joby_airframe_20261125"
AIRCRAFT = Path(__file__).resolve().parents[3] / "digital_twin/model_library/visual_assets/aircraft/civilian/joby_s4"
SOURCE = "flight_joby_s4_cabin_model.glb"
OUTPUT = "flight_joby_s4_airframe_model.glb"
FAR_OUTPUT = "flight_joby_s4_exterior_lod_model.glb"
FAR_DETAIL = .42
TURNS = {1: -1, 2: 1, 3: -1, 4: 1, 5: -1, 6: 1}                  # asset.json flight_visual.rotors
# control surface nodes by side and place: starboard (+Z) inner, middle, outer are 5, 6, 4; port are 1, 2, 3
WING_SURFACES = {1: ((5, 1), (6, 2), (4, 3))}
FLAKE_PER_M = 1 / .035
PEEL_PER_M = 1 / .45


# ---- the exterior as meshes per node and material -----------------------------------------------------------
def exterior(detail=1.0):
    """{node key: {material key: Mesh}} in the scene frame, and the control surfaces' hinge lines.

    `detail` scales how finely every surface is divided: 1 for the model looked at closely, about a half for the
    one drawn far away.
    """
    def n(count, least=6, odd=False):
        value = max(int(round(count * detail)), least)
        return value | 1 if odd else value

    nodes: dict[str, dict[str, list]] = {}
    hinges = {}

    def put(node, material, mesh):
        if mesh is not None and len(mesh.f):
            nodes.setdefault(node, {}).setdefault(material, []).append(mesh)

    # fuselage: canopy band, glass, belly paint, the two side hatches
    skin = G.fuselage(n(150, 40), n(52, 16) * 2)
    band, body = G.split(skin, G.canopy_field(skin.p))
    glass, frit = G.split(band, G.glass_field(band.p))
    graphite, white = G.split(body, G.belly_field(body.p))
    for material, mesh in (("white", white), ("graphite", graphite), ("canopy", frit), ("glass", glass)):
        rest = mesh
        for side, door in ((1, "door_left"), (-1, "door_right")):
            panel, _ = G.split(rest, G.door_field(rest.p, side, gap=.0022))
            _, rest = G.split(rest, G.door_field(rest.p, side, gap=-.0022))
            put(door, material, panel)
            if material == "glass":
                put(door, "glass_in", panel.offset(-.002).inward())
        put("body", material, rest)
        if material == "glass":
            put("body", "glass_in", rest.offset(-.002).inward())
    # the hatch has depth: a jamb round the opening and an edge round the door, so an open door is not a paper skin
    for side, door in ((1, "door_left"), (-1, "door_right")):
        put("body", "jamb", G.door_frame(side, .0022, .095))
        put(door, "jamb", G.door_frame(side, -.0022, .100, floor=.296).inward())
    # registration and wordmark on the boom, a thin skin over the paint
    for side in (1, -1):
        x0, x1, y0, y1 = -1.30, -.66, .742, .884
        p = white.p
        field = np.maximum(np.maximum(np.abs(p[:, 0] - (x0 + x1) / 2) - (x1 - x0) / 2, np.abs(p[:, 1] - (y0 + y1) / 2) - (y1 - y0) / 2), -p[:, 2] * side)
        patch, _ = G.split(white, field)
        u = (patch.p[:, 0] - x0) / (x1 - x0)
        patch = Mesh(patch.p, patch.n, np.column_stack((u if side > 0 else 1 - u, (y1 - patch.p[:, 1]) / (y1 - y0))), patch.f)
        put("body", "marks", patch.offset(.0009))

    # wing and its six control surfaces
    half = G.wing_half(.05 / detail, n(29, 13, odd=True))
    put("body", "white", half["skin"])
    put("body", "white", half["skin"].mirrored())
    for (z0, z1, mesh, point, axis), (star, port) in zip(half["surfaces"], WING_SURFACES[1]):
        put(f"wing_surface_{star}", "white", mesh)
        hinges[f"Joby_wing_surface_{star}"] = (point, axis)
        put(f"wing_surface_{port}", "white", mesh.mirrored())
        hinges[f"Joby_wing_surface_{port}"] = (point * [1, 1, -1], axis * [-1, -1, 1])
    # V tail and ruddervators
    tail = G.tail_half(.06 / detail, n(25, 13, odd=True))
    put("body", "white", tail["skin"])
    put("body", "white", tail["skin"].mirrored())
    mesh, point, axis = tail["surface"]
    put("ruddervator_1", "white", mesh)
    hinges["Joby_ruddervator_1"] = (point, axis)
    put("ruddervator_-1", "white", mesh.mirrored())
    hinges["Joby_ruddervator_-1"] = (point * [1, 1, -1], axis * [-1, -1, 1])

    # booms, hinge spindles, tilting pods and heads, spinners, propellers
    for side in (1, -1):
        put("body", "white", G.boom(side, n(30, 12), n(28, 12)))
        hx, hy, hz = G.HINGES[4]
        put("body", "white", G.tube([[hx, hy - .012, side * 2.62], [hx, hy, side * 2.80]], [.060, .052], n(24, 10), lean=[1, 0, 0]))
        tx, ty, tz = G.HINGES[6]
        put("body", "white", G.tube([[tx - .02, ty - .035, side * 1.03], [tx, ty, side * 1.19]], [.056, .050], n(24, 10), lean=[1, 0, 0]))
    for index, (hx, hy, hz) in G.HINGES.items():
        hub = G.HUB_ABOVE[index]
        origin = np.array([hx, hy, hz])
        profile = G.head_profile(hub) if index in (1, 2) else G.pod_profile(hub)
        put(f"hinge_{index}", "white", G.revolve(profile, origin, [0, 1, 0], n(32, 14)))
        put(f"hinge_{index}", "spinner", G.revolve(G.spinner_profile(hub), origin, [0, 1, 0], n(32, 14)))
        rotor = G.propeller(TURNS[index], phase=.31 * index, stations=n(20, 9), chord_points=n(9, 5, odd=True))
        put(f"rotor_{index}", "carbon", rotor.moved(_translate(origin + [0, hub, 0])))

    # landing gear
    for parts in (G.main_gear(1, n(30, 12)), G.main_gear(-1, n(30, 12)), G.nose_gear(n(30, 12))):
        for material, mesh in zip(("white", "strut", "tyre", "strut"), parts):
            put("body", material, mesh)

    # lights: red to port, green to starboard on the wing's leading edge, white at the tail
    z = 2.52
    le, _, _, _, _ = G.Wing.frame(z)
    put("body", "light_green", G.lens(le + [-.004, 0, 0], .016, (1.5, .55, 2.6)))
    put("body", "light_red", G.lens((le + [-.004, 0, 0]) * [1, 1, -1], .016, (1.5, .55, 2.6)))
    put("body", "light_white", G.lens([G.TAIL_X + .004, .858, 0], .014, (1.4, .8, 1.0)))
    put("body", "light_red", G.lens([-.86, float(G.fuselage_section(-.86)[1]) + .002, 0], .013, (1.5, .8, 1.0)))
    put("body", "light_white", G.lens([G.NOSE_X - .020, .512, 0], .020, (.55, .9, 1.5)))        # landing light in the nose
    # air data probes either side of the nose, a blade aerial under the belly and one on the boom
    for side in (1, -1):
        hw = float(G.fuselage_section(1.12)[2])
        put("body", "strut", G.tube([[1.115, .500, side * (hw - .012)], [1.135, .497, side * (hw + .020)], [1.215, .497, side * (hw + .022)]],
                                    [.0075, .0062, .0045], 10, lean=[0, 1, 0]))
    put("body", "white", G.tube([[-.52, float(G.fuselage_section(-.52)[0]) + .012, 0], [-.55, float(G.fuselage_section(-.52)[0]) - .078, 0]],
                                [.052, .030], section=G.strut_section(thickness=.16), lean=[1, 0, 0]))
    put("body", "white", G.tube([[-1.18, float(G.fuselage_section(-1.18)[1]) - .012, 0], [-1.215, float(G.fuselage_section(-1.18)[1]) + .082, 0]],
                                [.050, .028], section=G.strut_section(thickness=.16), lean=[1, 0, 0]))

    return {node: {m: Mesh.join(parts) for m, parts in materials.items()} for node, materials in nodes.items()}, hinges


def _translate(offset):
    m = np.eye(4)
    m[:3, 3] = offset
    return m


# ---- finishes ---------------------------------------------------------------------------------------------------
def _png(array):
    out = io.BytesIO()
    Image.fromarray(array).save(out, "PNG", optimize=True)
    return out.getvalue()


def blade_base():
    """Blade colour by radius (u): satin carbon with a pale band at the tip."""
    u = np.linspace(0, 1, 256)
    colour = np.full((256, 3), 30.)
    colour += 10 * G.smoothstep(.0, .3, u)[:, None]
    band = G.smoothstep(.905, .915, u) * (1 - G.smoothstep(.965, .975, u))
    colour = colour * (1 - band[:, None]) + np.array([214, 216, 212]) * band[:, None]
    return _png(np.repeat(colour[None], 4, 0).astype(np.uint8))


def marks_image():
    """The boom's lettering: the wordmark in blue, the registration in graphite, on clear."""
    image = Image.new("RGBA", (1024, 256), (255, 255, 255, 0))

    def letters(text, box, colour, size=160):
        font = ImageFont.load_default(size=size)
        left, top, right, bottom = font.getbbox(text)
        mask = Image.new("L", (right - left, bottom - top))
        ImageDraw.Draw(mask).text((-left, -top), text, font=font, fill=255)
        mask = mask.resize((box[2] - box[0], box[3] - box[1]), Image.Resampling.LANCZOS)
        image.paste(colour, box, mask)

    letters("joby", (40, 46, 330, 216), (14, 86, 190, 255))
    letters("N542AJ", (430, 70, 984, 198), (30, 36, 42, 255))
    return _png(np.asarray(image))


def paint(name, colour, metallic, roughness, flake, maps, coat_roughness=.04, double=False):
    return {"name": name, "doubleSided": double,
            "pbrMetallicRoughness": {"baseColorFactor": list(colour), "metallicFactor": metallic, "roughnessFactor": roughness},
            "normalTexture": _info(maps["flake_normal"], FLAKE_PER_M, scale=flake),
            "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": coat_roughness,
                                                       "clearcoatNormalTexture": _info(maps["peel_normal"], PEEL_PER_M, scale=.04)}}}


def materials(doc, binary):
    """Add the exterior's materials; returns {key: material index}."""
    for ext in ("KHR_materials_clearcoat", "KHR_texture_transform"):
        if ext not in doc.setdefault("extensionsUsed", []):
            doc["extensionsUsed"].append(ext)
    pngs = make_maps()
    maps = {key: _texture(doc, binary, pngs[key], "Joby_" + key) for key in ("flake_normal", "peel_normal", "twill_normal", "rubber_normal", "brushed_normal", "brushed_mr")}
    base = _texture(doc, binary, blade_base(), "Joby_blade_tip_band")
    marks = _texture(doc, binary, marks_image(), "Joby_wordmark_and_registration")
    for sampler in (doc["textures"][base]["sampler"], doc["textures"][marks]["sampler"]):
        doc["samplers"][sampler].update(wrapS=33071, wrapT=33071)

    def light(name, colour):
        return {"name": name, "pbrMetallicRoughness": {"baseColorFactor": [*colour, 1], "metallicFactor": 0, "roughnessFactor": .2},
                "emissiveFactor": list(colour)}

    definitions = {
        "white": paint("Joby | Pearl white paint", (.80, .815, .825, 1), .08, .30, .26, maps, double=True),
        "graphite": paint("Joby | Graphite lower paint", (.040, .048, .058, 1), .38, .34, .65, maps, double=True),
        "canopy": {"name": "Joby | Canopy black", "doubleSided": True, "pbrMetallicRoughness": {"baseColorFactor": [.010, .012, .015, 1], "metallicFactor": 0, "roughnessFactor": .10},
                   "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .02}}},
        "glass": {"name": "Joby | Tinted glazing", "alphaMode": "BLEND", "doubleSided": False,
                  "pbrMetallicRoughness": {"baseColorFactor": [.016, .024, .034, .80], "metallicFactor": 0, "roughnessFactor": .05},
                  "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .015}}},
        "glass_in": {"name": "Joby | Cabin-facing glazing", "alphaMode": "BLEND", "doubleSided": False,
                     "pbrMetallicRoughness": {"baseColorFactor": [.44, .54, .64, .14], "metallicFactor": 0, "roughnessFactor": .26}},
        "carbon": {"name": "Joby | Carbon propeller", "doubleSided": False,
                   "pbrMetallicRoughness": {"baseColorTexture": {"index": base}, "metallicFactor": 0, "roughnessFactor": .40},
                   "normalTexture": _info(maps["twill_normal"], 90.0, scale=.5),
                   "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .10}}},
        "spinner": {"name": "Joby | Spinner and motor", "pbrMetallicRoughness": {"baseColorFactor": [.050, .056, .064, 1], "metallicFactor": .55, "roughnessFactor": .28},
                    "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": .6, "clearcoatRoughnessFactor": .08}}},
        "jamb": {"name": "Joby | Door jamb", "doubleSided": True,
                 "pbrMetallicRoughness": {"baseColorFactor": [.060, .064, .070, 1], "metallicFactor": .1, "roughnessFactor": .55}},
        "strut": {"name": "Joby | Brushed landing strut", "pbrMetallicRoughness": {"baseColorFactor": [.56, .58, .60, 1], "metallicFactor": .9, "roughnessFactor": .30}},
        "tyre": {"name": "Joby | Rubber landing tire", "pbrMetallicRoughness": {"baseColorFactor": [.030, .031, .033, 1], "metallicFactor": 0, "roughnessFactor": .84},
                 "normalTexture": _info(maps["rubber_normal"], 40.0, scale=.6)},
        "marks": {"name": "Joby | Boom lettering", "alphaMode": "MASK", "alphaCutoff": .45, "doubleSided": False,
                  "pbrMetallicRoughness": {"baseColorTexture": {"index": marks}, "metallicFactor": 0, "roughnessFactor": .34}},
        "light_red": light("Joby | Position light red", (1., .06, .04)),
        "light_green": light("Joby | Position light green", (.05, 1., .25)),
        "light_white": light("Joby | Position light white", (1., .97, .9)),
    }
    index = {}
    for key, definition in definitions.items():
        index[key] = len(doc["materials"])
        doc["materials"].append(definition)
    return index


# ---- writing --------------------------------------------------------------------------------------------------
def primitive(doc, binary, mesh, material, to_local=None):
    p, n = mesh.p, mesh.n
    if to_local is not None:
        world = np.linalg.inv(to_local)
        p = p @ to_local[:3, :3].T + to_local[:3, 3]
        n = n @ world[:3, :3]
        n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    return {"attributes": {
        "POSITION": add_accessor(doc, binary, np.round(p, 6).tolist(), kind="VEC3", component=5126, target=34962),
        "NORMAL": add_accessor(doc, binary, n.astype(np.float32).tolist(), kind="VEC3", component=5126, target=34962),
        "TEXCOORD_0": add_accessor(doc, binary, np.round(mesh.uv, 5).tolist(), kind="VEC2", component=5126, target=34962)},
        "indices": add_accessor(doc, binary, mesh.f.reshape(-1, 1).tolist(), kind="SCALAR", component=5125, target=34963),
        "material": material, "mode": 4}


def preview(path):
    """The exterior alone in the scene frame: one node per part, nothing rigged."""
    doc = {"asset": {"version": "2.0", "generator": VERSION}, "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
           "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}]}
    binary = bytearray()
    index = materials(doc, binary)
    parts, _ = exterior()
    for name, by_material in sorted(parts.items()):
        doc["meshes"].append({"name": name, "primitives": [primitive(doc, binary, mesh, index[m]) for m, mesh in sorted(by_material.items())]})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1})
        doc["scenes"][0]["nodes"].append(len(doc["nodes"]) - 1)
    write_glb(path, doc, binary)
    return {name: {m: int(len(mesh.f)) for m, mesh in by.items()} for name, by in parts.items()}


# ---- putting it on the rig ------------------------------------------------------------------------------------
# What the acquired exterior was drawn with (and what build_joby_refined_visual.py repainted it with).
OLD_EXTERIOR = {"03_-_Default", "Material__25", "01_-_Default", "04_-_Default", "07_-_Default", "WorldGridMaterial"}
OLD_NODES = ("Joby_nacelle_", "Joby_tilt_neck_", "Joby_nose_gear_")
OLD_NODE_ENDS = ("_hinge_rail", "_fixed_support")
TARGETS = {"body": "AeroDTExport_joby_s4", "door_left": "Ground_door_left", "door_right": "Ground_door_right"}
TARGETS.update({f"rotor_{i}": f"AeroDT_Rotor_{i}" for i in range(1, 7)})
TARGETS.update({f"wing_surface_{i}": f"Joby_wing_surface_{i}" for i in range(1, 7)})
TARGETS.update({"ruddervator_1": "Joby_ruddervator_1", "ruddervator_-1": "Joby_ruddervator_-1"})


def node_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], float).reshape(4, 4, order="F")
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    r = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    m = np.eye(4)
    m[:3, :3] = r @ np.diag(node.get("scale", [1, 1, 1]))
    m[:3, 3] = node.get("translation", [0, 0, 0])
    return m


def world_matrices(doc):
    worlds, parents = {}, {}

    def visit(index, parent, matrix):
        worlds[index] = matrix @ node_matrix(doc["nodes"][index])
        parents[index] = parent
        for child in doc["nodes"][index].get("children", []):
            visit(child, index, worlds[index])
    for root in doc["scenes"][doc.get("scene", 0)]["nodes"]:
        visit(root, None, np.eye(4))
    return worlds, parents


def strip_old_exterior(doc):
    """Take out every primitive the acquired exterior drew, and the nodes that held nothing else."""
    def old(material):
        name = doc["materials"][material].get("name", "")
        return name in OLD_EXTERIOR or name.startswith("Joby | ") or name.endswith("_hinge_section")

    def drawn(p):       # the cabin rig carries a few primitives of no vertices at all, which is not valid glTF
        return doc["accessors"][p["attributes"]["POSITION"]]["count"] > 0 and ("indices" not in p or doc["accessors"][p["indices"]]["count"] > 0)

    removed = 0
    for mesh in doc["meshes"]:
        keep = [p for p in mesh["primitives"] if not old(p["material"]) and drawn(p)]
        removed += len(mesh["primitives"]) - len(keep)
        mesh["primitives"] = keep
    gone = {i for i, node in enumerate(doc["nodes"])
            if node.get("name", "").startswith(OLD_NODES) or node.get("name", "").endswith(OLD_NODE_ENDS)}
    for i in gone:
        if doc["nodes"][i].get("children"):
            raise ValueError(f"an old exterior node carries children: {doc['nodes'][i].get('name')}")
    for node in doc["nodes"]:
        if "mesh" in node and not doc["meshes"][node["mesh"]]["primitives"]:
            del node["mesh"]
    remove_nodes(doc, gone)
    return removed, len(gone)


def remove_nodes(doc, gone):
    """Take nodes out of the document (with everything below them) and renumber the rest."""
    gone = set(gone)
    grew = True
    while grew:
        more = {c for i in gone for c in doc["nodes"][i].get("children", [])} - gone
        grew = bool(more)
        gone |= more
    remap = {}
    kept = []
    for i, node in enumerate(doc["nodes"]):
        if i not in gone:
            remap[i] = len(kept)
            kept.append(node)
    for node in kept:
        if "children" in node:
            node["children"] = [remap[c] for c in node["children"] if c in remap]
            if not node["children"]:
                del node["children"]
    for scene in doc["scenes"]:
        scene["nodes"] = [remap[c] for c in scene["nodes"] if c in remap]
    doc["nodes"] = kept


def _texture_infos(value):
    if isinstance(value, dict):
        if "index" in value and set(value) <= {"index", "texCoord", "scale", "strength", "extensions"}:
            yield value
        for v in value.values():
            yield from _texture_infos(v)
    elif isinstance(value, list):
        for v in value:
            yield from _texture_infos(v)


def prune_materials(doc):
    """Drop materials, textures, images and samplers nothing draws with any more."""
    used = sorted({p["material"] for mesh in doc["meshes"] for p in mesh["primitives"] if "material" in p})
    remap = {old: new for new, old in enumerate(used)}
    doc["materials"] = [doc["materials"][i] for i in used]
    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            if "material" in p:
                p["material"] = remap[p["material"]]
    infos = [info for material in doc["materials"] for info in _texture_infos(material)]
    textures = sorted({info["index"] for info in infos})
    tmap = {old: new for new, old in enumerate(textures)}
    for info in infos:
        info["index"] = tmap[info["index"]]
    doc["textures"] = [doc["textures"][i] for i in textures]
    images = sorted({t["source"] for t in doc["textures"]})
    imap = {old: new for new, old in enumerate(images)}
    samplers = sorted({t["sampler"] for t in doc["textures"] if "sampler" in t})
    smap = {old: new for new, old in enumerate(samplers)}
    for t in doc["textures"]:
        t["source"] = imap[t["source"]]
        if "sampler" in t:
            t["sampler"] = smap[t["sampler"]]
    doc["images"] = [doc["images"][i] for i in images]
    doc["samplers"] = [doc["samplers"][i] for i in samplers]
    used_ext = set()
    for material in doc["materials"]:
        used_ext.update(material.get("extensions", {}))
        for info in _texture_infos(material):
            used_ext.update(info.get("extensions", {}))
    doc["extensionsUsed"] = sorted(used_ext)
    if not doc["extensionsUsed"]:
        del doc["extensionsUsed"]


def fit_interior(doc, binary, worlds, exterior_materials):
    """The interior was cut to the acquired shell. Where a part of it reaches the new skin, draw those vertices back
    inside (the glass is see-through now, so nothing may poke out of it). Returns {node: vertices moved}."""
    moved = {}
    for i, node in enumerate(doc["nodes"]):
        if "mesh" not in node or i not in worlds:
            continue
        world = worlds[i]
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            if p["material"] in exterior_materials:
                continue
            local = np.asarray(read_accessor(doc, binary, p["attributes"]["POSITION"]), float)
            scene = local @ world[:3, :3].T + world[:3, 3]
            inside, count = G.fuselage_pull_inside(scene)
            if not count:
                continue
            back = (inside - world[:3, 3]) @ np.linalg.inv(world[:3, :3]).T
            p["attributes"] = dict(p["attributes"], POSITION=add_accessor(
                doc, binary, np.round(back, 6).tolist(), kind="VEC3", component=5126, target=34962))
            moved[node.get("name", str(i))] = moved.get(node.get("name", str(i)), 0) + count
    return moved


FAR_KEEP = ("Flight_ground_datum", "AeroDTExport_joby_s4", "Joby_hinge_", "AeroDT_Rotor_")


FAR_PALETTE = ("white", "graphite", "spinner", "canopy")      # the painted finishes, one texel each on the far model


def far_parts(parts):
    """For the far model nothing but the rotors and their hinges moves: surfaces and hatches join the body, the
    glass is a dark pane with nothing behind it, and what is only seen close (jambs, the cabin side of the glass,
    the lights) is left out. The four painted finishes become one material that looks its colour up in a palette,
    so an aircraft far away is seventeen draws."""
    out = {}
    for key, by_material in parts.items():
        target = key if key.startswith(("hinge_", "rotor_")) else "body"
        for material, mesh in by_material.items():
            if material in ("glass_in", "jamb") or material.startswith("light_"):
                continue
            if material in FAR_PALETTE:
                u = (FAR_PALETTE.index(material) + .5) / len(FAR_PALETTE)
                mesh, material = Mesh(mesh.p, mesh.n, np.tile([u, .5], (len(mesh.p), 1)), mesh.f), "white"
            out.setdefault(target, {}).setdefault(material, []).append(mesh)
    return {key: {m: Mesh.join(meshes) for m, meshes in by.items()} for key, by in out.items()}


def far_paint(doc, binary, index):
    """One paint for the far model: every painted finish's colour from a four-texel palette, no relief maps."""
    colours = [doc["materials"][index[key]]["pbrMetallicRoughness"]["baseColorFactor"][:3] for key in FAR_PALETTE]
    srgb = np.array([[1.055 * c ** (1 / 2.4) - .055 if c > .0031308 else 12.92 * c for c in colour] for colour in colours])
    palette = _texture(doc, binary, _png(np.round(srgb * 255).astype(np.uint8)[None]), "Joby_far_palette")
    doc["samplers"][doc["textures"][palette]["sampler"]].update(magFilter=9728, minFilter=9728, wrapS=33071, wrapT=33071)
    for key in index.values():        # flakes, orange peel and weave are not seen from where this model is drawn
        doc["materials"][key].pop("normalTexture", None)
        doc["materials"][key].get("extensions", {}).get("KHR_materials_clearcoat", {}).pop("clearcoatNormalTexture", None)
    paint = doc["materials"][index["white"]]
    paint["name"] = "Joby | Far paint"
    paint["doubleSided"] = False          # nobody sits in the far model
    paint["pbrMetallicRoughness"] = {"baseColorTexture": {"index": palette}, "metallicFactor": .1, "roughnessFactor": .30}
    doc["materials"][index["glass"]] = {"name": "Joby | Tinted glazing", "doubleSided": False, "pbrMetallicRoughness": {
        "baseColorFactor": [.020, .028, .038, 1], "metallicFactor": 0, "roughnessFactor": .06},
        "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .02}}}


def build(source, output, far=False):
    """Write the airframe model (or, with `far`, its exterior alone at low detail); returns the record."""
    from static_mesh_batch import _compact

    doc, binary = read_glb(source)
    if doc.get("extras", {}).get("joby_airframe"):
        raise ValueError("the input already carries this airframe: start from the cabin rig")
    removed, gone = strip_old_exterior(doc)
    if far:
        for mesh in doc["meshes"]:
            mesh["primitives"] = []
        for node in doc["nodes"]:
            node.pop("mesh", None)
        remove_nodes(doc, {i for i, node in enumerate(doc["nodes"]) if not node.get("name", "").startswith(FAR_KEEP)})
    index = materials(doc, binary)
    parts, hinges = exterior(FAR_DETAIL if far else 1.0)
    if far:
        parts, hinges = far_parts(parts), {}
        far_paint(doc, binary, index)
    names = {}
    for i, node in enumerate(doc["nodes"]):
        names[node.get("name")] = None if node.get("name") in names else i      # a repeated name is never a target
    worlds, parents = world_matrices(doc)
    # control surfaces sit on their hinge line: move each node there (its frame's orientation is its parent's)
    surfaces = {}
    for name, (point, axis) in hinges.items():
        i = names[name]
        parent = worlds[parents[i]]
        node = doc["nodes"][i]
        if "rotation" in node or "scale" in node or "matrix" in node:
            raise ValueError(f"{name} is expected to carry a translation only")
        node["translation"] = [float(v) for v in (np.linalg.inv(parent) @ [*point, 1])[:3]]
        local = np.asarray(axis) @ parent[:3, :3]
        surfaces[name] = [round(float(v), 6) for v in local / np.linalg.norm(local)]
    worlds, parents = world_matrices(doc)
    triangles = {}
    for key, by_material in sorted(parts.items()):
        if key.startswith("hinge_"):
            hinge = names[f"Joby_{key}"]
            doc["nodes"].append({"name": f"Joby_pod_{key[6:]}"})
            target = len(doc["nodes"]) - 1
            doc["nodes"][hinge].setdefault("children", []).append(target)
            world = worlds[hinge]
        else:
            target = names[TARGETS[key]]
            world = worlds[target]
        node = doc["nodes"][target]
        to_local = np.linalg.inv(world)
        new = [primitive(doc, binary, mesh, index[m], to_local) for m, mesh in sorted(by_material.items())]
        triangles[node["name"]] = int(sum(len(mesh.f) for mesh in by_material.values()))
        if "mesh" in node:
            doc["meshes"][node["mesh"]]["primitives"].extend(new)
        else:
            doc["meshes"].append({"name": node["name"], "primitives": new})
            node["mesh"] = len(doc["meshes"]) - 1
    fitted = {} if far else fit_interior(doc, binary, worlds, set(index.values()))
    doc.setdefault("extras", {})["joby_airframe"] = VERSION + ("_far" if far else "")
    prune_materials(doc)
    binary = _compact(doc, binary)
    write_glb(output, doc, binary)
    return {"version": VERSION, "tool": "project_support/tools/visual_assets/build_joby_airframe.py",
            "source": Path(source).name, "source_sha256": hashlib.sha256(Path(source).read_bytes()).hexdigest(),
            "old_exterior_primitives_removed": removed, "old_exterior_nodes_removed": gone,
            "exterior_triangles": int(sum(triangles.values())), "triangles_by_node": triangles,
            "interior_vertices_drawn_inside_the_skin": fitted,
            "control_surface_axes": surfaces}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview", type=Path)
    parser.add_argument("--far", action="store_true")
    parser.add_argument("--input", type=Path, default=AIRCRAFT / SOURCE)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--record", type=Path, help="write the build record here (JSON)")
    args = parser.parse_args()
    if args.preview:
        report = preview(args.preview)
        total = sum(sum(v.values()) for v in report.values())
        print(json.dumps({"triangles": total, "nodes": {k: sum(v.values()) for k, v in report.items()}}, indent=1))
    else:
        args.output = args.output or AIRCRAFT / (FAR_OUTPUT if args.far else OUTPUT)
        if args.input.resolve() == args.output.resolve():
            parser.error("write the airframe to its own file")
        record = build(args.input, args.output, far=args.far)
        record.update(path=args.output.name, bytes=args.output.stat().st_size,
                      sha256=hashlib.sha256(args.output.read_bytes()).hexdigest())
        if args.record:
            args.record.write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8", newline="\n")
        print(json.dumps({k: v for k, v in record.items() if k != "triangles_by_node"}, indent=1))
