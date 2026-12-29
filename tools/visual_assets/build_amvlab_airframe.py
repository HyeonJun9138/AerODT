"""Design the AMVLab six-seat eVTOL's exterior again on its flight model's skeleton (2026-12-16).

Input: the published cabin rig (flight_amvlab_evtol_cabin_model.glb). Its cabin, cockpit, occupants and the rig's
nodes (eight tilt hinges and rotors at the flight model's stations, two flaperons, two ruddervators, two doors) are
kept; the exterior the acquired game mesh drew (flat plate wing, tubes, propellers on bare tube ends, motor cones,
plate tail, window trims cut for its windows) is taken out and drawn again (remodelled 2026-12-29). The
acquired model.glb and the cabin rig are never touched.

    python build_amvlab_airframe.py                    # writes flight_amvlab_evtol_airframe_model.glb beside the input
    python build_amvlab_airframe.py --level far        # writes flight_amvlab_evtol_exterior_lod_model.glb: the
                                                       # exterior alone at low detail, for far aircraft
    python build_amvlab_airframe.py --bake shapes.npz  # the shapes blender/amvlab_evtol_occlusion.py bakes

The skins (fuselage, wing, tail, booms, fairings, blades) are lofted here; the joints, nacelles, actuators, hubs, gear
and small fittings are modelled in Blender (blender/amvlab_evtol_parts.py) and read from source/parts.glb and
parts_far.glb; source/occlusion.npz is the baked shade of all of it, and source/hidden_faces.npz says which faces nothing
can ever see (amvlab_hidden_faces.py): those are left out of the near model. publish_amvlab_airframe.py builds both models,
batches the first and records everything in asset.json.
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
import evtol_running_gear as R
from amvlab_airframe_geometry import Mesh
from kp2a_surface_finish import _info, _texture, make_maps
from split_rotor_nodes import add_accessor, read_accessor, read_glb, write_glb

VERSION = "amvlab_airframe_20261230"
AIRCRAFT = Path(__file__).resolve().parents[2] / "models/visual_assets/aircraft/civilian/amvlab_evtol"
SOURCE = "flight_amvlab_evtol_cabin_model.glb"
OUTPUT = "flight_amvlab_evtol_airframe_model.glb"
FAR_OUTPUT = "flight_amvlab_evtol_exterior_lod_model.glb"
FLAKE_PER_M = 1 / .035
PEEL_PER_M = 1 / .45
# the rig's control surface nodes: the acquired model's side names are inverted (its "-1" is to starboard, +Z)
SURFACE_NODES = {"flaperon_star": "EVTOL_aileron_-1", "flaperon_port": "EVTOL_aileron_1",
                 "ruddervator_star": "EVTOL_ruddervator_-1", "ruddervator_port": "EVTOL_ruddervator_1"}


def turn(index):
    """The record's `turn` for rotor `index`: the rig's rotor frame is mirrored (local +Y is aft, the hinge's scale is
    negative), so a turn of +1 is a right-hand spin about +X in the scene: counter-clockwise seen from above in hover."""
    return 1 if G.COUNTER_CLOCKWISE[index] else -1


# ---- the parts modelled in Blender ----------------------------------------------------------------------------------
PARTS, PARTS_FAR = "source/parts.glb", "source/parts_far.glb"
OCCLUSION, HIDDEN = "source/occlusion.npz", "source/hidden_faces.npz"
PAINTS = {"AMV | Pearl white paint": "white", "AMV | Deep blue metallic paint": "navy"}
EXTRA_CELLS = {"white": ((.805, .812, .815), .06, .30), "navy": ((.0105, .0230, .0520), .45, .34), "silver": ((.52, .54, .56), .85, .28),
               "frame": ((.010, .011, .013), 0., .14), "glass": ((.020, .028, .038), 0., .07)}
CELLS = {**J.FINISHES, **EXTRA_CELLS}                # one column of the palette each: the far model paints all from it


def cell(mesh, key):
    """The mesh with every point's UV in the middle of one palette cell."""
    return Mesh(mesh.p, mesh.n, np.tile([(list(CELLS).index(key) + .5) / len(CELLS), .5], (len(mesh.p), 1)), mesh.f)


def masters(path):
    """{master: {material key: Mesh}} of blender/amvlab_evtol_parts.py's file: drawn metres, everything but paint in
    palette cells under the key "hw"."""
    doc, blob = read_glb(path)
    out = {}
    for node in doc["nodes"]:
        if "mesh" not in node:
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            at = p["attributes"]
            read = lambda i: np.asarray(read_accessor(doc, blob, i), float)
            mesh = Mesh(read(at["POSITION"]), read(at["NORMAL"]), read(at["TEXCOORD_0"]), np.asarray(read_accessor(doc, blob, p["indices"]), int))
            name = doc["materials"][p["material"]]["name"]
            key = PAINTS.get(name, "hw")
            if key == "hw":
                mesh = cell(mesh, name.removeprefix("HW | "))
            out.setdefault(node["name"].split("__")[0], {}).setdefault(key, []).append(mesh)
    return {name: {key: Mesh.join(meshes) for key, meshes in sorted(by.items())} for name, by in sorted(out.items())}


def placed(mesh, axes, origin, scale=G.M):
    """A part put in the scene: its own axes along the unit vectors `axes`, its origin at `origin`."""
    A = np.column_stack([np.asarray(a, float) for a in axes])
    f = mesh.f if np.linalg.det(A) > 0 else mesh.f[:, ::-1]
    return Mesh(mesh.p @ A.T * scale + np.asarray(origin, float), mesh.n @ A.T, mesh.uv, f)


# ---- the exterior as meshes per node and material ----------------------------------------------------------------
def exterior(level="near", folder=AIRCRAFT):
    """{node key: {material key: Mesh}} in the scene frame, the control surfaces' hinge lines, the actuators' records,
    and the shares of each joined mesh that come from a part drawn more than once ({node: {material: master}})."""
    far = level != "near"
    parts = masters(folder / (PARTS_FAR if far else PARTS))
    nodes: dict[str, dict[str, list]] = {}
    hinges = {}

    def put(node, material, mesh):
        if mesh is not None and len(mesh.f):
            if material in J.FINISHES:
                mesh, material = cell(mesh, material), "hw"
            nodes.setdefault(node, {}).setdefault(material, []).append(mesh)

    def put_both(node, material, mesh):
        put(node, material, mesh)
        put(node, material, mesh.mirrored())

    # fuselage: windscreen band, cabin windows, deep blue lower body with a silver line, panel lines, plug doors
    lines = [G.canopy_field, G.screen_glass_field, lambda p: G.window_fields(p)[0], lambda p: G.window_fields(p)[1],
             lambda p: G.door_window_fields(p)[0], lambda p: G.door_window_fields(p)[1]]
    if far:
        skin = G.refine(G.fuselage(48, 28), lines[:1] + lines[2:3], .003, .02, 2)
    else:
        skin = G.fuselage(80, 56)
        skin = G.refine(skin, [*lines, G.hatch_field, G.landing_light_field, *[lambda p, s=s, g=g: G.door_field(p, s, g) for s in (1, -1) for g in (-G.DOOR_GAP, G.DOOR_GAP)]])
    band, body = G.split(skin, G.canopy_field(skin.p))
    screen, screen_frame = G.split(band, G.screen_glass_field(band.p))
    frames_f, _ = G.window_fields(body.p)
    door_frame_f, _ = G.door_window_fields(body.p)
    windows, body = G.split(body, np.minimum(frames_f, door_frame_f))
    glass_f = np.minimum(G.window_fields(windows.p)[1], G.door_window_fields(windows.p)[1])
    window_glass, window_frame = G.split(windows, glass_f)
    gaps = None
    if not far:
        gaps, body = G.cut_lines(body, [G.hatch_field, *G.frame_fields()])
        _, body = G.split(body, G.landing_light_field(body.p))
    lower, upper = G.split(body, G.lower_paint_field(body.p))
    stripe, upper = G.split(upper, G.lower_paint_field(upper.p) - .0085)
    glass = Mesh.join([screen, window_glass])
    finishes = [("white", upper), ("navy", lower), ("silver", stripe), ("frame", Mesh.join([screen_frame, window_frame])), ("glass", glass)]
    if not far:
        beads = [G.bead(pane, loop, .0021, .0016, 3) for pane in (screen, window_glass) for loop in G.rims(pane)]
        beads += [G.bead(window_glass, loop, .0021, .0003, 3).inward() for loop in G.rims(window_glass)]      # their feet, seen from the seats through the pane
        finishes += [("void", gaps), ("rubber", Mesh.join(beads))]
    for material, mesh in finishes:
        rest = mesh
        if not far:
            for side, door in ((1, "door_left"), (-1, "door_right")):
                panel, _ = G.split(rest, G.door_field(rest.p, side, gap=G.DOOR_GAP))
                _, rest = G.split(rest, G.door_field(rest.p, side, gap=-G.DOOR_GAP))
                put(door, material, panel)
                if material in ("glass", "frame"):                   # and the side the cabin sees
                    put(door, *inner_side(material, panel))
        put("body", material, rest)
        if material in ("glass", "frame") and not far:
            put("body", *inner_side(material, rest))
    if not far:
        for side, door in ((1, "door_left"), (-1, "door_right")):
            put("body", "jamb", G.door_band(side, G.DOOR_GAP, G.JAMB, 120).inward())
            put(door, "jamb", G.door_band(side, -G.DOOR_GAP, G.JAMB, 120))
            put(door, "jamb", G.door_band(side, -G.DOOR_GAP - .0001, G.JAMB, 120).inward())      # seen past the door's lining
            put(door, "rubber", G.door_seal(side))
            put(door, "rubber", G.door_seal(side, 60).offset(-.0008).inward())                  # its back, from the cabin
        for material, mesh in parts["door"].items():
            put("door_left", material, placed(mesh, np.eye(3), (0, 0, 0)))
            put("door_right", material, placed(mesh, np.diag([1., 1, -1]), (0, 0, 0)))
        put_scene = [("hinge", 1), ("hinge", -1)]
        for name, side in put_scene:
            for material, mesh in parts[name].items():
                put("body", material, placed(mesh, np.diag([1., 1, side]), (0, 0, 0)))

    # the wing in one skin with its fairing on the fuselage, fixed inboard flaps, flaperons between the booms
    step, fore, aft = {"near": (.075, 17, 5), "far": (.16, 9, 4)}[level]
    wing = G.wing(step, fore, aft)
    skin = wing["skin"]
    if not far:
        skin = G.refine(skin, [*G.wing_line_fields()[2:], G.nav_light_field])
        gaps, skin = G.cut_lines(skin, G.wing_line_fields())
        lamp, skin = G.split(skin, G.nav_light_field(skin.p))
        put("body", "void", gaps)
        for side, colour in ((1, "lamp_green"), (-1, "lamp_red")):
            half, lamp = G.split(lamp, -side * lamp.p[:, 2])
            put("body", colour, half)
    put("body", "white", skin)
    put_both("body", "white", wing["flap"])
    put_both("body", "jamb", wing["ribs"])
    put_both("body", "jamb", wing["cove"])
    put_both("body", "white", G.wing_fairing(*{"near": (34, 9), "far": (14, 4)}[level], level))
    mesh, point, axis = wing["flaperon"]
    put("flaperon_star", "white", mesh)
    hinges[SURFACE_NODES["flaperon_star"]] = (point, axis)
    put("flaperon_port", "white", mesh.mirrored())
    hinges[SURFACE_NODES["flaperon_port"]] = (point * [1, 1, -1], axis * [-1, -1, 1])
    if not far:
        for z in G.CANOES["flap"]:
            fixed, moving, arm = G.canoe(z)
            put_both("body", "white", Mesh.join([fixed, moving]))
        for z in G.CANOES["flaperon"]:
            fixed, moving, arm = G.canoe(z)
            put_both("body", "white", fixed)
            put_both("body", "alloy", arm)
            put("flaperon_star", "white", moving)
            put("flaperon_port", "white", moving.mirrored())

    # V tail and ruddervators
    step, fore, aft = {"near": (.085, 14, 5), "far": (.18, 8, 4)}[level]
    tail = G.tail_half(step, fore, aft)
    put_both("body", "white", tail["skin"])
    put_both("body", "jamb", tail["ribs"])
    put_both("body", "jamb", tail["cove"])
    put_both("body", "white", G.tail_fairing(*{"near": (56, 8), "far": (16, 3)}[level], level))
    mesh, point, axis = tail["surface"]
    put("ruddervator_star", "white", mesh)
    hinges[SURFACE_NODES["ruddervator_star"]] = (point, axis)
    put("ruddervator_port", "white", mesh.mirrored())
    hinges[SURFACE_NODES["ruddervator_port"]] = (point * [1, 1, -1], axis * [-1, -1, 1])

    # four booms under the wing with their saddles; at each end a tilt joint and its nacelle; spinners, hubs, blades
    for front in G.FRONT:
        rows, around, columns = {"near": (6, 32, 44), "far": (3, 14, 16)}[level]
        put("body", "white", G.boom(front, rows, around))
        put("body", "white", G.boom_fairing(front, columns, {"near": 7, "far": 3}[level], level))
    for index in G.HINGES:
        front = index in G.FRONT
        _, along, up, out = J.frame(index)
        pivot = np.array(G.HINGES[index])
        for material, mesh in parts["joint_fixed"].items():
            put("body", material, placed(mesh, (along, up, out), pivot))
        for material, mesh in parts["nacelle_front" if front else "nacelle_rear"].items():
            put(f"nacelle_{index}", material, placed(mesh, (along, up, out), pivot))
        for material, mesh in parts["hub"].items():
            put(f"rotor_{index}", material, placed(mesh, hub_axes(index), G.hub_point(index)))
        stations, chord = {"near": (21, 11), "far": (10, 5)}[level]
        put(f"rotor_{index}", "carbon", G.propeller(index, stations, chord).moved(_translate(G.hub_point(index))))

    # faired tricycle gear, lamps, aerials, probes: near, each piece of the gear that moves is a node of its own
    port = np.diag([1., 1, -1])
    for name in ("gear_nose", *(("gear_main",) if far else ()), "details"):
        for material, mesh in parts[name].items():
            put("body", material, placed(mesh, np.eye(3), (0, 0, 0)))
            if name == "gear_main":
                put("body", material, placed(mesh, port, (0, 0, 0)))
    for key in () if far else R.tree(R.AMVLAB):
        for material, mesh in parts.get("gear_" + key.replace("_R_", "_").replace("_L_", "_"), {}).items():
            put("gear_" + key, material, placed(mesh, port if "_L_" in key else np.eye(3), (0, 0, 0)))
    return ({node: {m: Mesh.join(meshes) for m, meshes in by.items()} for node, by in nodes.items()}, hinges,
            {} if far else {name: parts[name] for name in ("ema_body", "ema_rod")})


def inner_side(material, mesh):
    """What the cabin sees of a pane or of its black surround: (material, Mesh)."""
    return ("glass_in", mesh.offset(-.0025).inward()) if material == "glass" else (material, mesh.offset(-.0005).inward())


def hub_axes(index):
    """Where a hub's own axes point in the scene (cruise): its X out of the spinner, its first blade's Y on the first
    blade as drawn."""
    phase = G.blade_phase(index)
    x = np.array([1., 0, 0]) if index in G.FRONT else np.array([-1., 0, 0])
    y = np.array([0., math.cos(phase), math.sin(phase)])
    return x, y, np.cross(x, y)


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
    """Blade colour by radius (u) and round the section (v, the leading edge at .5): satin carbon, a metal erosion
    strip along the outer leading edge, a white tip band."""
    u, v = np.linspace(0, 1, 256)[None, :, None], (np.arange(64)[:, None, None] + .5) / 64
    colour = np.full((64, 256, 3), 30.) + 8 * G.smoothstep(.0, .3, u)
    strip = (1 - G.smoothstep(.050, .062, np.abs(v - .5))) * G.smoothstep(.345, .352, u)
    colour = colour * (1 - strip) + np.array([128, 131, 134]) * strip
    band = G.smoothstep(.925, .932, u)
    colour = colour * (1 - band) + np.array([222, 224, 220]) * band
    return _png(np.round(colour).astype(np.uint8))


def palette(doc, binary):
    """The one material every machined part draws from: colour, roughness and metalness, and a lamp's glow by cell."""
    def srgb(colour):
        c = np.asarray(colour, float)
        return np.where(c > .0031308, 1.055 * np.maximum(c, 0) ** (1 / 2.4) - .055, 12.92 * c)
    rows = list(CELLS.values())
    base = np.array([srgb(row[0]) for row in rows])
    rough = np.array([(1, row[2], row[1]) for row in rows], float)
    glow = np.array([srgb(np.asarray(row[0]) * (row[3] if len(row) > 3 else 0)) for row in rows])
    index = {}
    for name, table in (("base", base), ("finish", rough), ("glow", glow)):
        index[name] = _texture(doc, binary, _png(np.round(table * 255).astype(np.uint8)[None]), "AMV_palette_" + name)
        doc["samplers"][doc["textures"][index[name]]["sampler"]].update(magFilter=9728, minFilter=9728, wrapS=33071, wrapT=33071)
    return {"name": "AMV | Fittings and finishes", "doubleSided": False,
            "pbrMetallicRoughness": {"baseColorTexture": {"index": index["base"]}, "metallicRoughnessTexture": {"index": index["finish"]},
                                     "metallicFactor": 1, "roughnessFactor": 1},
            "emissiveTexture": {"index": index["glow"]}, "emissiveFactor": [1, 1, 1]}


def paint(name, colour, metallic, roughness, flake, maps, double=False, coat_roughness=.04):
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
    maps = {key: _texture(doc, binary, pngs[key], "AMV_" + key) for key in ("flake_normal", "peel_normal", "twill_normal")}
    base = _texture(doc, binary, blade_base(), "AMV_blade_tip_band")
    doc["samplers"][doc["textures"][base]["sampler"]].update(wrapS=33071, wrapT=33071)

    definitions = {
        # the fuselage and doors are seen from inside too. Cesium turns a double-sided material's normals over on a
        # mirrored node (the rig's hinges are): what tilts or deflects there has the same paint, single-sided
        "white": paint("AMV | Pearl white paint", (.805, .812, .815, 1), .06, .28, .22, maps, double=True),
        "white_moving": paint("AMV | Pearl white paint, moving parts", (.805, .812, .815, 1), .06, .28, .22, maps),
        "navy": paint("AMV | Deep blue metallic paint", (.0105, .0230, .0520, 1), .45, .32, .60, maps, double=True),
        "silver": paint("AMV | Silver line", (.52, .54, .56, 1), .85, .26, .45, maps),
        "frame": {"name": "AMV | Window surround black", "doubleSided": False,
                  "pbrMetallicRoughness": {"baseColorFactor": [.010, .011, .013, 1], "metallicFactor": 0, "roughnessFactor": .12},
                  "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .02}}},
        "glass": {"name": "AMV | Tinted glazing", "alphaMode": "BLEND", "doubleSided": False,
                  "pbrMetallicRoughness": {"baseColorFactor": [.018, .027, .038, .78], "metallicFactor": 0, "roughnessFactor": .05},
                  "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .015}}},
        "glass_in": {"name": "AMV | Cabin-facing glazing", "alphaMode": "BLEND", "doubleSided": False,
                     "pbrMetallicRoughness": {"baseColorFactor": [.44, .54, .64, .14], "metallicFactor": 0, "roughnessFactor": .26}},
        # satin without a clear coat: Cesium adds a blended material's coat at full strength, which turned the blades pale
        "carbon": {"name": "AMV | Carbon propeller", "doubleSided": True, "alphaMode": "BLEND",
                   "pbrMetallicRoughness": {"baseColorTexture": {"index": base}, "metallicFactor": 0, "roughnessFactor": .30},
                   "normalTexture": _info(maps["twill_normal"], 90.0, scale=.45)},
        "sweep": {"name": "AMV | Propeller sweep", "alphaMode": "BLEND", "doubleSided": True,
                  "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0, "roughnessFactor": .65}},
        "hw": palette(doc, binary),
    }
    index = {}
    for key, definition in definitions.items():
        index[key] = len(doc["materials"])
        doc["materials"].append(definition)
    return index


# ---- writing ------------------------------------------------------------------------------------------------------
class Writer:
    """Accessors for one document; arrays that come out the same are stored once, so the eight joints' equal parts
    share their bytes on disk and on the graphics card."""

    def __init__(self, doc, binary):
        self.doc, self.binary, self.seen = doc, binary, {}

    def add(self, array, kind, component, target=34962):
        array = np.ascontiguousarray(array)
        raw = array.tobytes()
        key = (kind, component, target, hashlib.sha256(raw).digest())
        if key in self.seen:
            return self.seen[key]
        self.binary.extend(b"\0" * (-len(self.binary) % 4))
        self.doc["bufferViews"].append({"buffer": 0, "byteOffset": len(self.binary), "byteLength": len(raw), "target": target})
        self.binary.extend(raw)
        accessor = {"bufferView": len(self.doc["bufferViews"]) - 1, "componentType": component, "count": len(array), "type": kind}
        if kind == "VEC3":
            accessor["min"], accessor["max"] = ([float(v) for v in f(axis=0)] for f in (array.min, array.max))
        if component == 5121 and kind == "VEC4":
            accessor["normalized"] = True
        self.doc["accessors"].append(accessor)
        self.seen[key] = len(self.doc["accessors"]) - 1
        return self.seen[key]


def primitive(writer, mesh, material, to_local=None, shade=None, tag=None):
    """One triangle primitive. `shade` is the baked occlusion of its points (0 to 255); `tag` marks a rotor's blades for
    the flight rigs' shutter: TEXCOORD_1 (2 x channel + 3, -1) on every point (rotor_spin.js)."""
    p, n, f = mesh.p, mesh.n, mesh.f
    if to_local is not None:
        world = np.linalg.inv(to_local)
        p = p @ to_local[:3, :3].T + to_local[:3, 3]
        n = n @ world[:3, :3]
        if np.linalg.det(to_local[:3, :3]) < 0:
            f = f[:, ::-1]          # a mirrored node: the renderer turns the winding back (glTF 2.0, 3.7.2.1)
    n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    n[np.linalg.norm(n, axis=1) < .5] = (0, 1, 0)
    attributes = {"POSITION": writer.add((np.round(p, 6) + 0.).astype(np.float32), "VEC3", 5126),
                  "NORMAL": writer.add((np.round(n, 4) + 0.).astype(np.float32), "VEC3", 5126),
                  "TEXCOORD_0": writer.add((np.round(mesh.uv, 5) + 0.).astype(np.float32), "VEC2", 5126)}
    if shade is not None:
        if len(shade) != len(p):
            raise ValueError("the baked occlusion is of another shape: bake it again (--bake)")
        attributes["COLOR_0"] = writer.add(np.column_stack((shade, shade, shade, np.full(len(shade), 255, np.uint8))).astype(np.uint8), "VEC4", 5121)
    if tag is not None:
        attributes["TEXCOORD_1"] = writer.add(np.tile(np.float32([tag, -1]), (len(p), 1)), "VEC2", 5126)
    wide = len(p) > 65535
    return {"attributes": attributes, "indices": writer.add(f.reshape(-1).astype(np.uint32 if wide else np.uint16), "SCALAR", 5125 if wide else 5123, 34963),
            "material": material, "mode": 4}


SWEEP_SCALE = 1e-6        # how small the file parks each sweep: thumbnails and still viewers never show one


def sweep_primitive(writer, index, material, to_local):
    """Propeller `index`'s parked sweep in its rotor's frame: TEXCOORD_1 holds its channel's tag plus where each point
    lies behind the nearer blade, as a point on a circle of .45 about (tag, 1) (rotor_spin.js)."""
    points, faces, colours, phase = G.sweep(index)
    points = (points + G.hub_point(index)) @ to_local[:3, :3].T + to_local[:3, 3]
    normal = np.array([1., 0, 0]) @ np.linalg.inv(to_local)[:3, :3]
    if np.linalg.det(to_local[:3, :3]) < 0:
        faces = faces[:, ::-1]
    tag = 2 * (index - 1) + 3
    uv = np.column_stack((tag + .45 * np.cos(phase), 1 + .45 * np.sin(phase)))
    count = len(points)
    return {"attributes": {"POSITION": writer.add((np.round(points, 6) + 0.).astype(np.float32), "VEC3", 5126),
                           "NORMAL": writer.add(np.tile((np.round(normal / np.linalg.norm(normal), 4) + 0.).astype(np.float32), (count, 1)), "VEC3", 5126),
                           "TEXCOORD_0": writer.add(np.zeros((count, 2), np.float32), "VEC2", 5126),
                           "TEXCOORD_1": writer.add(np.round(uv, 6).astype(np.float32), "VEC2", 5126),
                           "COLOR_0": writer.add(np.round(colours, 5).astype(np.float32), "VEC4", 5126)},
            "indices": writer.add(faces.reshape(-1).astype(np.uint16), "SCALAR", 5123, 34963), "material": material, "mode": 4}, len(faces)


def add_actuator(writer, index, joint, parts, shades, seen, roots, tilt=math.pi / 2):
    """The two moving parts of one tilt actuator as root nodes, carried at cruise the way rotor_linkage.js poses them:
    the body on its trunnion and the rod on the horn pin, each local +Y toward the other pin."""
    doc, spec = writer.doc, J.link(joint)
    fixed, moving, direction, _ = J.link_pose(spec, tilt)
    count = 0
    for name, origin, toward, key in ((spec["barrel_node"], fixed, direction, "ema_body"), (spec["piston_node"], moving, -direction, "ema_rod")):
        matrix = J.rigid_matrix(origin, toward)
        scaled = {m: in_sight(f"{key}|{m}", Mesh(mesh.p * G.M, mesh.n, mesh.uv, mesh.f), shades, seen) for m, mesh in parts[key].items()}
        count += sum(len(mesh.f) for mesh, _ in scaled.values())
        doc["meshes"].append({"name": name, "primitives": [primitive(writer, mesh, index[m], shade=shade) for m, (mesh, shade) in sorted(scaled.items())]})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1, "matrix": [round(float(v), 9) for v in matrix.T.ravel()]})
        roots.append(len(doc["nodes"]) - 1)
    return count


# ---- baked occlusion ----------------------------------------------------------------------------------------------
def shade_key(node, material):
    """The occlusion a mesh carries: parts that are the same on several nodes share one bake; the surfaces and doors
    carry none."""
    kind, _, index = node.partition("_")
    if kind == "nacelle":
        return ("nacelle_front|" if int(index) in G.FRONT else "nacelle_rear|") + material
    if kind == "rotor":
        return "hub|" + material
    if kind == "gear":              # a wheel turns, so it is shaded by itself; the rest of the gear as it stands
        return f"gear_{index[:4]}_wheel|{material}" if index.endswith("wheel") else f"body|{node}/{material}"
    return f"{node}|{material}"


def bake_scenes(folder=AIRCRAFT):
    """What blender/amvlab_evtol_occlusion.py bakes, each scene against itself: the standing airframe with its gear, one
    nacelle of each kind, a hub, a wheel of each kind and the actuator's two parts. {"<scene>|<material>": Mesh}, scene
    units; "<scene>|<node>/<material>" where a scene holds more nodes than one."""
    parts, _, links = exterior(folder=folder)
    out = {f"body|{m}": mesh for m, mesh in parts["body"].items() if not m.startswith("glass")}
    for node in ("nacelle_4", "nacelle_1", "rotor_4", *(key for key in parts if key.startswith("gear_") and "_L_wheel" not in key)):
        out.update({shade_key(node, m): mesh for m, mesh in parts[node].items() if m != "carbon"})
    for name, by in links.items():
        out.update({f"{name}|{m}": Mesh(mesh.p * G.M, mesh.n, mesh.uv, mesh.f) for m, mesh in by.items()})
    return out


def read_shades(folder=AIRCRAFT):
    path = folder / OCCLUSION
    if not path.is_file():
        return {}
    with np.load(path) as stored:
        return {key: stored[key] for key in stored.files}


def read_hidden(folder=AIRCRAFT):
    """{shade key: one flag a face, True where it can be seen}"""
    path = folder / HIDDEN
    if not path.is_file():
        return {}
    with np.load(path) as stored:
        return {key[:-5]: np.unpackbits(stored[key], count=int(stored[key[:-5] + "|count"])).astype(bool)
                for key in stored.files if key.endswith("|seen")}


def in_sight(key, mesh, shades, seen):
    """(the mesh without the faces nothing can see, its points' shade)"""
    shade = shades.get(key)
    if key not in seen:
        return mesh, shade
    if len(seen[key]) != len(mesh.f):
        raise ValueError(f"{HIDDEN} was made for other shapes ({key}): run amvlab_hidden_faces.py again")
    faces = mesh.f[seen[key]]
    kept = np.unique(faces)
    return Mesh(mesh.p, mesh.n, mesh.uv, faces).compact(), None if shade is None else np.asarray(shade)[kept]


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


def check_interior(doc, binary, worlds, exterior_materials):
    """The cabin rig is cut from this same skin (cabin_liner.py, fit_cockpit_module.py): stop if any of it reaches through."""
    out = {}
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
            _, count = G.fuselage_pull_inside(local @ world[:3, :3].T + world[:3, 3], .0017)      # 4 mm
            if count:
                out[node.get("name", str(i))] = out.get(node.get("name", str(i)), 0) + count
    if out:
        raise SystemExit(f"cabin rig nearer the skin than 4 mm: {out}")


FAR_KEEP = ("Flight_ground_datum", "eVTOL", "EVTOL_hinge_", "EVTOL_rotor_", BODY)


def far_parts(parts):
    """Far away nothing but the rotors and their hinges moves: the surfaces join the body, each hub its nacelle's nose,
    glass is a dark pane with nothing behind it, and everything but the blades is painted from the palette."""
    out = {}
    for key, by_material in parts.items():
        for material, mesh in by_material.items():
            if material == "glass_in":
                continue
            target = key if key.startswith("nacelle_") or material == "carbon" else key.replace("rotor_", "nacelle_") if key.startswith("rotor_") else "body"
            if material not in ("carbon", "hw"):
                mesh = cell(mesh, material)
            out.setdefault(target, {}).setdefault("carbon" if material == "carbon" else "hw", []).append(mesh)
    return {key: {m: Mesh.join(meshes) for m, meshes in by.items()} for key, by in out.items()}


def tidy(doc, binary):
    """Without touching a value: 16-bit indices wherever they reach (the cabin rig writes 32-bit ones), and one copy of
    every array that is stored more than once."""
    writer = Writer(doc, binary)
    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            accessor = doc["accessors"][p["indices"]]
            if accessor["componentType"] == 5125 and doc["accessors"][p["attributes"]["POSITION"]]["count"] < 65536:
                view = doc["bufferViews"][accessor["bufferView"]]
                start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
                values = np.frombuffer(bytes(binary[start:start + 4 * accessor["count"]]), "<u4")
                p["indices"] = writer.add(values.astype(np.uint16), "SCALAR", 5123, 34963)
    first, same = {}, []
    for i, accessor in enumerate(doc["accessors"]):
        view = doc["bufferViews"][accessor["bufferView"]]
        start = view.get("byteOffset", 0)
        shape = json.dumps({k: v for k, v in accessor.items() if k != "bufferView"}, sort_keys=True)
        key = shape, view.get("byteStride"), hashlib.sha256(binary[start:start + view["byteLength"]]).digest()
        same.append(first.setdefault(key, i))
    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            p["indices"] = same[p["indices"]]
            p["attributes"] = {name: same[i] for name, i in p["attributes"].items()}


def rotor_frame(world, index):
    """A hinge's or rotor's world matrix without the rig's float noise, standing exactly on the hinge the geometry was
    drawn on: equal parts of the eight joints then come out equal to the last bit."""
    clean = world.copy()
    clean[:3, :3] = np.where(np.abs(world[:3, :3]) < 1e-6, 0., np.round(world[:3, :3], 7))
    clean[:3, 3] = G.HINGES[index]
    return clean


def build(source, output, level="near"):
    """Write the airframe model (or, at level "far", its exterior alone at low detail); returns the record."""
    from static_mesh_batch import _compact

    far = level != "near"
    folder = AIRCRAFT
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
    parts, hinges, links = exterior(level, folder)
    shades, seen = ({}, {}) if far else (read_shades(folder), read_hidden(folder))
    if far:
        parts, hinges = far_parts(parts), {}
        doc["materials"][index["hw"]]["name"] = "AMV | Far paint"
        for key in ("carbon",):
            doc["materials"][index[key]].pop("normalTexture", None)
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
    writer = Writer(doc, binary)
    triangles = {}

    def hang(parent, name, primitives, **more):
        doc["meshes"].append({"name": name, "primitives": primitives})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1, **more})
        doc["nodes"][parent].setdefault("children", []).append(len(doc["nodes"]) - 1)

    if not far:
        at = R.pivots(R.AMVLAB)
        for key, carrier in R.tree(R.AMVLAB).items():
            parent = names[R.node(R.AMVLAB, carrier)] if carrier else names[BODY]
            doc["nodes"].append({"name": R.node(R.AMVLAB, key), "translation": [round(float(v), 9) + 0. for v in at[key] - (at[carrier] if carrier else 0)]})
            names[R.node(R.AMVLAB, key)] = len(doc["nodes"]) - 1
            doc["nodes"][parent].setdefault("children", []).append(len(doc["nodes"]) - 1)
    for key, by_material in sorted(parts.items()):
        kind, _, number = key.partition("_")
        if kind == "gear":
            target = names[R.node(R.AMVLAB, number)]
            to_local = _translate(-at[number])
        elif kind in ("nacelle", "rotor"):
            target = names[f"EVTOL_hinge_{number}" if kind == "nacelle" else f"EVTOL_rotor_{number}"]
            to_local = np.linalg.inv(rotor_frame(worlds[target], int(number)))
        else:
            target = names[TARGETS[key]]
            to_local = np.linalg.inv(worlds[target])
        by_material = dict(by_material)
        if kind == "rotor":
            # the rotor node holds the spinner and hub; its blades and its parked sweep hang under it, so the flight
            # rigs can dissolve one into the other (rotor_spin.js)
            blades = by_material.pop("carbon")
            name = f"EVTOL_rotor_{number}"
            # a blended material is drawn without culling: the blades' far faces need their normals turned to the eye,
            # which a double-sided material does on a node that is not mirrored, so this one undoes the rig's mirror
            unmirror = np.diag([1., 1, -1, 1])
            hang(target, name + "_blades", [primitive(writer, blades, index["carbon"], unmirror @ to_local, tag=2 * (int(number) - 1) + 3)],
                 scale=[1, 1, -1])
            sweep, faces = sweep_primitive(writer, int(number), index["sweep"], to_local)
            hang(target, name + "_motion_blur", [sweep], scale=[SWEEP_SCALE] * 3)
            triangles[name + "_blades"], triangles[name + "_motion_blur"] = len(blades.f), faces
        mirrored = np.linalg.det(to_local[:3, :3]) < 0
        shown = {m: in_sight(shade_key(key, m), mesh, shades, seen) for m, mesh in by_material.items()}
        new = [primitive(writer, mesh, index["white_moving" if mirrored and m == "white" else m], to_local, shade) for m, (mesh, shade) in sorted(shown.items())]
        count = int(sum(len(mesh.f) for mesh, _ in shown.values()))
        if kind == "nacelle":
            hang(target, f"EVTOL_nacelle_{number}", new)
            triangles[f"EVTOL_nacelle_{number}"] = count
        elif new:
            node = doc["nodes"][target]
            triangles[node["name"]] = count
            if "mesh" in node:
                doc["meshes"][node["mesh"]]["primitives"].extend(new)
            else:
                doc["meshes"].append({"name": node["name"], "primitives": new})
                node["mesh"] = len(doc["meshes"]) - 1
    if links:
        for number in G.HINGES:
            triangles[f"AMV_tilt_{number}_ema"] = add_actuator(writer, index, number, links, shades, seen, doc["scenes"][doc.get("scene", 0)]["nodes"])
    if not far:
        check_interior(doc, binary, worlds, set(index.values()))
    doc.setdefault("extras", {})["amvlab_airframe"] = VERSION + ("_far" if far else "")
    doc["asset"]["generator"] = VERSION
    prune_materials(doc)
    tidy(doc, binary)
    binary = _compact(doc, binary)
    write_glb(output, doc, binary)
    return {"version": VERSION, "tool": "tools/visual_assets/build_amvlab_airframe.py",
            "source": Path(source).name, "source_sha256": hashlib.sha256(Path(source).read_bytes()).hexdigest(),
            "old_exterior_primitives_removed": removed, "old_exterior_nodes_removed": gone,
            "exterior_triangles": int(sum(triangles.values())), "triangles_by_node": triangles,
            "interior_vertices_drawn_inside_the_skin": {},       # none: check_interior stops the build otherwise
            "control_surface_axes": {k: [round(float(v), 6) for v in a] for k, a in surfaces.items()},
            "inputs": {path: hashlib.sha256((folder / path).read_bytes()).hexdigest() for path in ((PARTS_FAR,) if far else (PARTS, OCCLUSION, HIDDEN))},
            "links": [J.link(number) for number in G.HINGES] if links else [], "landing_gear": None if far else R.record(R.AMVLAB)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bake", type=Path, help="write the shapes blender/amvlab_evtol_occlusion.py bakes here (.npz)")
    parser.add_argument("--level", choices=("near", "far"), default="near")
    parser.add_argument("--input", type=Path, default=AIRCRAFT / SOURCE)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.bake:
        arrays = {}
        for key, mesh in bake_scenes().items():
            arrays.update({key + "|p": mesh.p.astype(np.float32), key + "|n": mesh.n.astype(np.float32), key + "|f": mesh.f.astype(np.int32)})
        np.savez(args.bake, **arrays)
        print(f"{len(arrays) // 3} meshes to bake")
    else:
        args.output = args.output or AIRCRAFT / {"near": OUTPUT, "far": FAR_OUTPUT}[args.level]
        if args.input.resolve() == args.output.resolve():
            parser.error("write the airframe to its own file")
        record = build(args.input, args.output, args.level)
        record.update(path=args.output.name, bytes=args.output.stat().st_size,
                      sha256=hashlib.sha256(args.output.read_bytes()).hexdigest())
        print(json.dumps({k: v for k, v in record.items() if k not in ("links", "landing_gear", "interior_vertices_drawn_inside_the_skin")}, indent=1))
