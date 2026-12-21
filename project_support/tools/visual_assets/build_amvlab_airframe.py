"""Design the AMVLab six-seat eVTOL's exterior again on its flight model's skeleton (2026-12-16).

Input: the published cabin rig (flight_amvlab_evtol_cabin_model.glb). Its cabin, cockpit, occupants and the rig's
nodes (eight tilt hinges and rotors at the flight model's stations, two flaperons, two ruddervators, two doors) are
kept; the exterior the acquired game mesh drew (flat plate wing, tubes, propellers on bare tube ends, motor cones,
plate tail, window trims cut for its windows) is taken out and drawn again by amvlab_airframe_geometry.py. The
acquired model.glb and the cabin rig are never touched.

    python build_amvlab_airframe.py                    # writes flight_amvlab_evtol_airframe_model.glb beside the input
    python build_amvlab_airframe.py --far              # writes flight_amvlab_evtol_exterior_lod_model.glb: the
                                                       # exterior alone at low detail, for far aircraft
    python build_amvlab_airframe.py --preview out.glb  # the exterior alone and unrigged, for looking at

publish_amvlab_airframe.py runs both, batches the first and records all three in asset.json.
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
from PIL import Image

import amvlab_airframe_geometry as G
import amvlab_tilt_joint as J
from amvlab_airframe_geometry import Mesh
from kp2a_surface_finish import _info, _texture, make_maps
from split_rotor_nodes import add_accessor, read_accessor, read_glb, write_glb

VERSION = "amvlab_airframe_20261216"
AIRCRAFT = Path(__file__).resolve().parents[3] / "digital_twin/model_library/visual_assets/aircraft/civilian/amvlab_evtol"
SOURCE = "flight_amvlab_evtol_cabin_model.glb"
OUTPUT = "flight_amvlab_evtol_airframe_model.glb"
FAR_OUTPUT = "flight_amvlab_evtol_exterior_lod_model.glb"
FAR_DETAIL = .42
FLAKE_PER_M = 1 / .035
PEEL_PER_M = 1 / .45
# the rig's control surface nodes: the acquired model's side names are inverted (its "-1" is to starboard, +Z)
SURFACE_NODES = {"flaperon_star": "EVTOL_aileron_-1", "flaperon_port": "EVTOL_aileron_1",
                 "ruddervator_star": "EVTOL_ruddervator_-1", "ruddervator_port": "EVTOL_ruddervator_1"}


def turn(index):
    """The record's `turn` for rotor `index`: the rig's rotor frame is mirrored (local +Y is aft, the hinge's scale is
    negative), so a turn of +1 is a right-hand spin about +X in the scene: counter-clockwise seen from above in hover."""
    return 1 if G.COUNTER_CLOCKWISE[index] else -1


# ---- the exterior as meshes per node and material ----------------------------------------------------------------
def exterior(detail=1.0):
    """{node key: {material key: Mesh}} in the scene frame, and the control surfaces' hinge lines."""
    def n(count, least=6, odd=False):
        value = max(int(round(count * detail)), least)
        return value | 1 if odd else value

    nodes: dict[str, dict[str, list]] = {}
    hinges = {}
    links = []

    def put(node, material, mesh):
        if mesh is not None and len(mesh.f):
            nodes.setdefault(node, {}).setdefault(material, []).append(mesh)

    # fuselage: windscreen band, cabin windows, deep blue lower body with a silver line, plug doors
    skin = G.fuselage(n(170, 44), n(56, 16) * 2)
    band, body = G.split(skin, G.canopy_field(skin.p))
    screen, screen_frame = G.split(band, G.screen_glass_field(band.p))
    frames_f, glass_f = G.window_fields(body.p)
    door_frame_f, door_glass_f = G.door_window_fields(body.p)
    windows, body = G.split(body, np.minimum(frames_f, door_frame_f))
    glass_f = np.minimum(G.window_fields(windows.p)[1], G.door_window_fields(windows.p)[1])
    window_glass, window_frame = G.split(windows, glass_f)
    lower, upper = G.split(body, G.lower_paint_field(body.p))
    stripe, upper = G.split(upper, G.lower_paint_field(upper.p) - .0085)
    finishes = (("white", upper), ("navy", lower), ("silver", stripe), ("frame", Mesh.join([screen_frame, window_frame])),
                ("glass", Mesh.join([screen, window_glass])))
    for material, mesh in finishes:
        rest = mesh
        for side, door in ((1, "door_left"), (-1, "door_right")):
            panel, _ = G.split(rest, G.door_field(rest.p, side, gap=G.DOOR_GAP))
            _, rest = G.split(rest, G.door_field(rest.p, side, gap=-G.DOOR_GAP))
            put(door, material, panel)
            if material == "glass":
                put(door, "glass_in", panel.offset(-.0025).inward())
        put("body", material, rest)
        if material == "glass":
            put("body", "glass_in", rest.offset(-.0025).inward())
    for side, door in ((1, "door_left"), (-1, "door_right")):
        put("body", "jamb", G.door_band(side, G.DOOR_GAP, .070, n(120, 48)))
        put(door, "jamb", G.door_band(side, -G.DOOR_GAP, .060, n(120, 48)).inward())

    # wing: skin, fixed inboard flaps, flaperons between the booms
    half = G.wing_half(.05 / detail, n(33, 15, odd=True))
    put("body", "white", half["skin"])
    put("body", "white", half["skin"].mirrored())
    put("body", "white", half["flap"])
    put("body", "white", half["flap"].mirrored())
    mesh, point, axis = half["flaperon"]
    put("flaperon_star", "white", mesh)
    hinges[SURFACE_NODES["flaperon_star"]] = (point, axis)
    put("flaperon_port", "white", mesh.mirrored())
    hinges[SURFACE_NODES["flaperon_port"]] = (point * [1, 1, -1], axis * [-1, -1, 1])

    # V tail and ruddervators
    tail = G.tail_half(.05 / detail, n(29, 13, odd=True))
    put("body", "white", tail["skin"])
    put("body", "white", tail["skin"].mirrored())
    mesh, point, axis = tail["surface"]
    put("ruddervator_star", "white", mesh)
    hinges[SURFACE_NODES["ruddervator_star"]] = (point, axis)
    put("ruddervator_port", "white", mesh.mirrored())
    hinges[SURFACE_NODES["ruddervator_port"]] = (point * [1, 1, -1], axis * [-1, -1, 1])

    # four booms under the wing; at each end a tilt joint (fork, spindle, horn, actuator) and its nacelle; spinners
    # and five-blade propellers
    for front in G.FRONT:
        put("body", "white", G.boom(front, n(64, 20), n(36, 14)))
    for index, hinge in G.HINGES.items():
        front = index in G.FRONT
        along = np.array([1., 0, 0]) if front else np.array([-1., 0, 0])
        origin = np.array(hinge)
        part = J.joint(index, detail)
        for material, meshes in part["fixed"].items():
            for mesh in meshes:
                put("body", material, mesh)
        for material, meshes in part["tilting"].items():
            for mesh in meshes:
                put(f"nacelle_{index}", material, mesh)
        links.append(part)
        put(f"rotor_{index}", "spinner", G.revolve(G.spinner_profile(front), origin, along, n(40, 14)))
        rotor = G.propeller(index, stations=n(26, 9), chord_points=n(17, 7, odd=True))
        put(f"rotor_{index}", "carbon", rotor.moved(_translate(G.hub_point(index))))

    # faired tricycle gear
    for parts in (G.main_gear(1, n(36, 14)), G.main_gear(-1, n(36, 14)), G.nose_gear(n(36, 14))):
        for material, mesh in zip(("navy", "strut", "tyre", "strut"), parts):
            put("body", material, mesh)

    # lights: red to port and green to starboard at the wing tips, white at the tail, red beacons top and bottom,
    # a landing light under the nose
    tip = G.Wing.TIP - .012
    le = G.Wing.frame(tip)[0]
    put("body", "light_green", G.lens(le + [-.006, 0, 0], .014, (1.6, .55, 2.2)))
    put("body", "light_red", G.lens((le + [-.006, 0, 0]) * [1, 1, -1], .014, (1.6, .55, 2.2)))
    put("body", "light_white", G.lens([G.TAIL_X + .006, 1.040, 0], .014, (1.4, .8, 1.0)))
    top = float(G.section(-.62)[1])
    put("body", "light_red", G.lens([-.62, top + .006, 0], .016, (1.4, .7, 1.0)))
    bottom = float(G.section(.70)[0])
    put("body", "light_red", G.lens([.70, bottom - .004, 0], .014, (1.4, .7, 1.0)))
    put("body", "light_white", G.lens([2.43, float(G.section(2.43)[0]) + .012, 0], .020, (.9, .55, 1.4)))
    # air data probes either side of the nose, blade aerials on the belly and on the wing-root fairing
    for side in (1, -1):
        hw = float(G.skin_z(2.30, .56))
        put("body", "strut", G.tube([[2.29, .560, side * (hw - .010)], [2.31, .556, side * (hw + .024)], [2.40, .556, side * (hw + .026)]],
                                    [.0068, .0058, .0042], 10, lean=[0, 1, 0]))
    put("body", "navy", G.tube([[-.30, float(G.section(-.30)[0]) + .012, 0], [-.335, float(G.section(-.30)[0]) - .070, 0]],
                               [.048, .026], section=G.strut_section(thickness=.16), lean=[1, 0, 0]))
    put("body", "white", G.tube([[-1.10, float(G.section(-1.10)[1]) - .010, 0], [-1.135, float(G.section(-1.10)[1]) + .070, 0]],
                                [.046, .025], section=G.strut_section(thickness=.16), lean=[1, 0, 0]))
    return {node: {m: Mesh.join(parts) for m, parts in materials.items()} for node, materials in nodes.items()}, hinges, links


def _translate(offset):
    m = np.eye(4)
    m[:3, 3] = offset
    return m


# ---- finishes -----------------------------------------------------------------------------------------------------
def _png(array):
    out = io.BytesIO()
    Image.fromarray(array).save(out, "PNG", optimize=True)
    return out.getvalue()


def blade_base():
    """Blade colour by radius (u): satin carbon with a white tip band."""
    u = np.linspace(0, 1, 256)
    colour = np.full((256, 3), 28.)
    colour += 8 * G.smoothstep(.0, .3, u)[:, None]
    band = G.smoothstep(.925, .932, u)
    colour = colour * (1 - band[:, None]) + np.array([222, 224, 220]) * band[:, None]
    return _png(np.repeat(colour[None], 4, 0).astype(np.uint8))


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
    maps = {key: _texture(doc, binary, pngs[key], "AMV_" + key) for key in ("flake_normal", "peel_normal", "twill_normal", "rubber_normal")}
    base = _texture(doc, binary, blade_base(), "AMV_blade_tip_band")
    doc["samplers"][doc["textures"][base]["sampler"]].update(wrapS=33071, wrapT=33071)

    def light(name, colour):
        return {"name": name, "pbrMetallicRoughness": {"baseColorFactor": [*colour, 1], "metallicFactor": 0, "roughnessFactor": .2},
                "emissiveFactor": list(colour)}

    definitions = {
        "white": paint("AMV | Pearl white paint", (.805, .812, .815, 1), .06, .28, .22, maps, double=True),
        "navy": paint("AMV | Deep blue metallic paint", (.0105, .0230, .0520, 1), .45, .32, .60, maps, double=True),
        "silver": paint("AMV | Silver line", (.52, .54, .56, 1), .85, .26, .45, maps),
        "frame": {"name": "AMV | Window surround black", "doubleSided": True,
                  "pbrMetallicRoughness": {"baseColorFactor": [.010, .011, .013, 1], "metallicFactor": 0, "roughnessFactor": .12},
                  "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .02}}},
        "glass": {"name": "AMV | Tinted glazing", "alphaMode": "BLEND", "doubleSided": False,
                  "pbrMetallicRoughness": {"baseColorFactor": [.018, .027, .038, .78], "metallicFactor": 0, "roughnessFactor": .05},
                  "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .015}}},
        "glass_in": {"name": "AMV | Cabin-facing glazing", "alphaMode": "BLEND", "doubleSided": False,
                     "pbrMetallicRoughness": {"baseColorFactor": [.44, .54, .64, .14], "metallicFactor": 0, "roughnessFactor": .26}},
        "carbon": {"name": "AMV | Carbon propeller", "doubleSided": False,
                   "pbrMetallicRoughness": {"baseColorTexture": {"index": base}, "metallicFactor": 0, "roughnessFactor": .42},
                   "normalTexture": _info(maps["twill_normal"], 90.0, scale=.45),
                   "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .10}}},
        "spinner": {"name": "AMV | Spinner graphite", "pbrMetallicRoughness": {"baseColorFactor": [.048, .053, .060, 1], "metallicFactor": .55, "roughnessFactor": .28},
                    "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": .6, "clearcoatRoughnessFactor": .08}}},
        "jamb": {"name": "AMV | Door jamb", "doubleSided": True,
                 "pbrMetallicRoughness": {"baseColorFactor": [.060, .064, .070, 1], "metallicFactor": .1, "roughnessFactor": .55}},
        "strut": {"name": "AMV | Brushed landing strut", "pbrMetallicRoughness": {"baseColorFactor": [.56, .58, .60, 1], "metallicFactor": .9, "roughnessFactor": .30}},
        "tyre": {"name": "AMV | Rubber landing tire", "pbrMetallicRoughness": {"baseColorFactor": [.030, .031, .033, 1], "metallicFactor": 0, "roughnessFactor": .84},
                 "normalTexture": _info(maps["rubber_normal"], 40.0, scale=.6)},
        "fitting": {"name": "AMV | Anodised tilt fitting", "pbrMetallicRoughness": {"baseColorFactor": [.085, .090, .098, 1], "metallicFactor": .75, "roughnessFactor": .36}},
        "bearing": {"name": "AMV | Bearing race", "pbrMetallicRoughness": {"baseColorFactor": [.030, .032, .035, 1], "metallicFactor": .6, "roughnessFactor": .45}},
        "steel": {"name": "AMV | Steel hardware", "pbrMetallicRoughness": {"baseColorFactor": [.56, .57, .59, 1], "metallicFactor": .95, "roughnessFactor": .26}},
        "actuator": {"name": "AMV | Actuator graphite", "pbrMetallicRoughness": {"baseColorFactor": [.040, .043, .048, 1], "metallicFactor": .45, "roughnessFactor": .40}},
        "chrome": {"name": "AMV | Actuator rod chrome", "pbrMetallicRoughness": {"baseColorFactor": [.82, .82, .83, 1], "metallicFactor": 1.0, "roughnessFactor": .07}},
        "light_red": light("AMV | Position light red", (1., .06, .04)),
        "light_green": light("AMV | Position light green", (.05, 1., .25)),
        "light_white": light("AMV | Position light white", (1., .97, .9)),
    }
    index = {}
    for key, definition in definitions.items():
        index[key] = len(doc["materials"])
        doc["materials"].append(definition)
    return index


# ---- writing ------------------------------------------------------------------------------------------------------
def primitive(doc, binary, mesh, material, to_local=None):
    p, n, f = mesh.p, mesh.n, mesh.f
    if to_local is not None:
        world = np.linalg.inv(to_local)
        p = p @ to_local[:3, :3].T + to_local[:3, 3]
        n = n @ world[:3, :3]
        n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        if np.linalg.det(to_local[:3, :3]) < 0:
            f = f[:, ::-1]          # a mirrored node: the renderer turns the winding back (glTF 2.0, 3.7.2.1)
    return {"attributes": {
        "POSITION": add_accessor(doc, binary, np.round(p, 6).tolist(), kind="VEC3", component=5126, target=34962),
        "NORMAL": add_accessor(doc, binary, n.astype(np.float32).tolist(), kind="VEC3", component=5126, target=34962),
        "TEXCOORD_0": add_accessor(doc, binary, np.round(mesh.uv, 5).tolist(), kind="VEC2", component=5126, target=34962)},
        "indices": add_accessor(doc, binary, f.reshape(-1, 1).tolist(), kind="SCALAR", component=5125, target=34963),
        "material": material, "mode": 4}


def add_actuator(doc, binary, index, part, roots):
    """The two moving parts of one tilt actuator as root nodes, carried at cruise the way rotor_linkage.js poses them:
    the body on its trunnion and the rod on the horn pin, each local +Y toward the other pin."""
    spec = part["link"]
    fixed, moving, direction, _ = J.link_pose(spec, part.get("pose", math.pi / 2))
    for name, origin, toward, meshes in ((spec["barrel_node"], fixed, direction, part["body"]),
                                         (spec["piston_node"], moving, -direction, part["rod"])):
        matrix = J.rigid_matrix(origin, toward)
        doc["meshes"].append({"name": name, "primitives": [primitive(doc, binary, mesh, index[m]) for m, mesh in sorted(meshes.items())]})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1,
                             "matrix": [round(float(v), 9) for v in matrix.T.ravel()]})
        roots.append(len(doc["nodes"]) - 1)


def preview(path, detail=1.0, tilt_deg=90.0):
    """The exterior alone in the scene frame: one node per part, nothing rigged. `tilt_deg` poses the nacelles as the
    display does (90 cruise, 0 hover)."""
    doc = {"asset": {"version": "2.0", "generator": VERSION}, "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
           "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}]}
    binary = bytearray()
    index = materials(doc, binary)
    parts, _, links = exterior(detail)
    turn_by = G.rotation([0, 0, 1], 90 - tilt_deg)
    for name in list(parts):
        if name.startswith(("nacelle_", "rotor_")):
            hinge = np.array(G.HINGES[int(name.split("_")[1])])
            parts[name] = {m: mesh.turned(turn_by, hinge) for m, mesh in parts[name].items()}
    for part in links:
        part["pose"] = math.radians(tilt_deg)
    for name, by_material in sorted(parts.items()):
        doc["meshes"].append({"name": name, "primitives": [primitive(doc, binary, mesh, index[m]) for m, mesh in sorted(by_material.items())]})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1})
        doc["scenes"][0]["nodes"].append(len(doc["nodes"]) - 1)
    for part in links:
        add_actuator(doc, binary, index, part, doc["scenes"][0]["nodes"])
    write_glb(path, doc, binary)
    return {name: {m: int(len(mesh.f)) for m, mesh in by.items()} for name, by in parts.items()}


# ---- putting it on the rig ----------------------------------------------------------------------------------------
OLD_EXTERIOR = {"evtol_mat", "AeroDT_Cabin_Glazing", "EVTOL_blade_composite", "EVTOL_blade_tip"}
OLD_NODES = ("EVTOL_motor_", "EVTOL_spinner_", "detailed_cabin_20260923_window_")
OLD_NODE_ENDS = ("_hinge_rail", "_fixed_support")
BODY = "AMVLab_airframe"
TARGETS = {"body": BODY, "door_left": "Ground_door_left", "door_right": "Ground_door_right"}
TARGETS.update({f"rotor_{i}": f"EVTOL_rotor_{i}" for i in range(1, 9)})
TARGETS.update(SURFACE_NODES)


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
        return name in OLD_EXTERIOR or name.startswith("AMV | ") or name.endswith("_hinge_section")

    def drawn(p):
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
    gone = set(gone)
    grew = True
    while grew:
        more = {c for i in gone for c in doc["nodes"][i].get("children", [])} - gone
        grew = bool(more)
        gone |= more
    remap, kept = {}, []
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
    """Where a part of the fitted interior reaches the new skin, draw those vertices back inside it."""
    moved = {}
    for i, node in enumerate(doc["nodes"]):
        if "mesh" not in node or i not in worlds:
            continue
        world = worlds[i]
        if abs(np.linalg.det(world[:3, :3])) < 1e-9:         # a hidden occupant (drawn at 1/10,000)
            continue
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


FAR_KEEP = ("Flight_ground_datum", "eVTOL", "EVTOL_hinge_", "EVTOL_rotor_", BODY)
FAR_PALETTE = ("white", "navy", "spinner", "frame")


def far_parts(parts):
    """Far away nothing but the rotors and their hinges moves: surfaces and doors join the body, glass is a dark pane
    with nothing behind it, and what is only seen close (jambs, the cabin side of the glass, lights) is left out."""
    out = {}
    for key, by_material in parts.items():
        target = key if key.startswith(("nacelle_", "rotor_")) else "body"
        for material, mesh in by_material.items():
            if material in ("glass_in", "jamb", "strut", "silver", "fitting", "bearing", "steel") or material.startswith("light_"):
                continue
            if material in FAR_PALETTE:
                u = (FAR_PALETTE.index(material) + .5) / len(FAR_PALETTE)
                mesh, material = Mesh(mesh.p, mesh.n, np.tile([u, .5], (len(mesh.p), 1)), mesh.f), "white"
            out.setdefault(target, {}).setdefault(material, []).append(mesh)
    return {key: {m: Mesh.join(meshes) for m, meshes in by.items()} for key, by in out.items()}


def far_paint(doc, binary, index):
    colours = [doc["materials"][index[key]]["pbrMetallicRoughness"]["baseColorFactor"][:3] for key in FAR_PALETTE]
    srgb = np.array([[1.055 * c ** (1 / 2.4) - .055 if c > .0031308 else 12.92 * c for c in colour] for colour in colours])
    palette = _texture(doc, binary, _png(np.round(srgb * 255).astype(np.uint8)[None]), "AMV_far_palette")
    doc["samplers"][doc["textures"][palette]["sampler"]].update(magFilter=9728, minFilter=9728, wrapS=33071, wrapT=33071)
    for key in index.values():
        doc["materials"][key].pop("normalTexture", None)
        doc["materials"][key].get("extensions", {}).get("KHR_materials_clearcoat", {}).pop("clearcoatNormalTexture", None)
    paint_ = doc["materials"][index["white"]]
    paint_["name"] = "AMV | Far paint"
    paint_["doubleSided"] = False
    paint_["pbrMetallicRoughness"] = {"baseColorTexture": {"index": palette}, "metallicFactor": .12, "roughnessFactor": .30}
    doc["materials"][index["glass"]] = {"name": "AMV | Tinted glazing", "doubleSided": False, "pbrMetallicRoughness": {
        "baseColorFactor": [.020, .028, .038, 1], "metallicFactor": 0, "roughnessFactor": .06},
        "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .02}}}


def build(source, output, far=False):
    """Write the airframe model (or, with `far`, its exterior alone at low detail); returns the record."""
    from static_mesh_batch import _compact

    doc, binary = read_glb(source)
    if doc.get("extras", {}).get("amvlab_airframe"):
        raise ValueError("the input already carries this airframe: start from the cabin rig")
    worlds, _ = world_matrices(doc)
    names = {node.get("name"): i for i, node in enumerate(doc["nodes"])}
    for index, hinge in G.HINGES.items():           # the skeleton this module was drawn on is the rig's
        at = worlds[names[f"EVTOL_hinge_{index}"]][:3, 3]
        if np.abs(at - hinge).max() > 2e-6:
            raise ValueError(f"EVTOL_hinge_{index} is at {at}, the geometry expects {hinge}")
    removed, gone = strip_old_exterior(doc)
    doc["nodes"].append({"name": BODY})
    doc["scenes"][doc.get("scene", 0)]["nodes"].append(len(doc["nodes"]) - 1)
    if far:
        for mesh in doc["meshes"]:
            mesh["primitives"] = []
        for node in doc["nodes"]:
            node.pop("mesh", None)
        remove_nodes(doc, {i for i, node in enumerate(doc["nodes"]) if not node.get("name", "").startswith(FAR_KEEP)})
    index = materials(doc, binary)
    parts, hinges, links = exterior(FAR_DETAIL if far else 1.0)
    if far:
        parts, hinges, links = far_parts(parts), {}, []
        far_paint(doc, binary, index)
    names = {}
    for i, node in enumerate(doc["nodes"]):
        names[node.get("name")] = None if node.get("name") in names else i
    worlds, parents = world_matrices(doc)
    surfaces = {}
    for name, (point, axis) in hinges.items():
        i = names[name]
        parent = worlds[parents[i]]
        node = doc["nodes"][i]
        if "rotation" in node or "scale" in node or "matrix" in node:
            raise ValueError(f"{name} is expected to carry a translation only")
        node["translation"] = [float(v) for v in (np.linalg.inv(parent) @ [*point, 1])[:3]]
        local = np.linalg.inv(parent[:3, :3]) @ np.asarray(axis)
        surfaces[name] = local / np.linalg.norm(local)
    worlds, parents = world_matrices(doc)
    triangles = {}
    for key, by_material in sorted(parts.items()):
        if key.startswith("nacelle_"):
            hinge = names[f"EVTOL_hinge_{key[8:]}"]
            doc["nodes"].append({"name": f"EVTOL_nacelle_{key[8:]}"})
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
    for part in links:
        add_actuator(doc, binary, index, part, doc["scenes"][doc.get("scene", 0)]["nodes"])
    fitted = {} if far else fit_interior(doc, binary, worlds, set(index.values()))
    doc.setdefault("extras", {})["amvlab_airframe"] = VERSION + ("_far" if far else "")
    doc["asset"]["generator"] = VERSION
    prune_materials(doc)
    binary = _compact(doc, binary)
    write_glb(output, doc, binary)
    return {"version": VERSION, "tool": "project_support/tools/visual_assets/build_amvlab_airframe.py",
            "source": Path(source).name, "source_sha256": hashlib.sha256(Path(source).read_bytes()).hexdigest(),
            "old_exterior_primitives_removed": removed, "old_exterior_nodes_removed": gone,
            "exterior_triangles": int(sum(triangles.values())), "triangles_by_node": triangles,
            "interior_vertices_drawn_inside_the_skin": fitted,
            "control_surface_axes": {k: [round(float(v), 6) for v in a] for k, a in surfaces.items()},
            "links": [part["link"] for part in links]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview", type=Path)
    parser.add_argument("--tilt", type=float, default=90.0, help="preview: nacelle tilt, 90 cruise, 0 hover")
    parser.add_argument("--far", action="store_true")
    parser.add_argument("--input", type=Path, default=AIRCRAFT / SOURCE)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--record", type=Path, help="write the build record here (JSON)")
    args = parser.parse_args()
    if args.preview:
        report = preview(args.preview, tilt_deg=args.tilt)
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
