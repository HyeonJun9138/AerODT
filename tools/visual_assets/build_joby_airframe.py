"""Redraw the Joby S4's exterior on the acquired model's skeleton (2026-11-25, mechanical parts 2026-12-29).

Input: the published cabin rig (flight_joby_s4_cabin_model.glb). Its cabin, cockpit, occupants and every node of
the rig (tilt hinges, rotors, control surfaces, side hatches) are kept; the exterior the acquired game mesh drew
(slab wing and tail, can nacelles, paddle blades, painted windows, stick landing gear) is taken out and drawn again
by joby_airframe_geometry.py. Its mechanical parts (tilt joints, hubs and spinners, cowls, actuators, brackets, fillets,
landing gear) come from the asset's source/parts.glb, drawn once in Blender by blender/joby_s4_parts.py and pinned:
publishing needs no Blender. The acquired model.glb is never touched.

    python build_joby_airframe.py                      # writes flight_joby_s4_airframe_model.glb beside the input
    python build_joby_airframe.py --far                # writes flight_joby_s4_exterior_lod_model.glb: the exterior
                                                       # alone at about a third of the triangles, for far aircraft
    python build_joby_airframe.py --compact            # writes flight_joby_s4_compact_model.glb: the same, coarser still
    python build_joby_airframe.py --preview out.glb    # the exterior alone and unrigged, for looking at

After a change of the exterior run unseen_joby_faces.py once: it lists the triangles nobody can see, which are left out.
publish_joby_airframe.py runs them, batches the first and records them in asset.json. A new cabin rig needs only that.

Deterministic: the same input gives the same bytes.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

import evtol_running_gear as R
import joby_airframe_geometry as G
from joby_airframe_geometry import Mesh
from kp2a_surface_finish import _info, _texture, make_maps
from split_rotor_nodes import add_accessor, read_accessor, read_glb, write_glb

VERSION = "joby_airframe_20261230"
AIRCRAFT = Path(__file__).resolve().parents[2] / "models/visual_assets/aircraft/civilian/joby_s4"
SOURCE = "flight_joby_s4_cabin_model.glb"
OUTPUT = "flight_joby_s4_airframe_model.glb"
FAR_OUTPUT = "flight_joby_s4_exterior_lod_model.glb"
COMPACT_OUTPUT = "flight_joby_s4_compact_model.glb"
PARTS = AIRCRAFT / "source/parts.glb"
UNSEEN = AIRCRAFT / "source/unseen.json"            # the exterior's triangles nobody can see (unseen_joby_faces.py)
PAINTS = {"white": "Joby | Pearl white paint", "graphite": "Joby | Graphite lower paint", "fit": "Joby | Exterior fittings"}
FAR_DETAIL = .42
COMPACT_DETAIL = .26
SWEEP_SCALE = 1e-6               # the exposure sweeps are parked this small; the display opens them (rotor_spin.js)
TURNS = {1: -1, 2: 1, 3: -1, 4: 1, 5: -1, 6: 1}                  # asset.json flight_visual.rotors
PHASE = .31                      # each propeller is stopped this much further round than the one before
FLAKE_PER_M = 1 / .035
PEEL_PER_M = 1 / .45


# ---- the exterior as meshes per node and material -----------------------------------------------------------
def read_parts(path=PARTS):
    """{node key: {finish: Mesh}} of the pinned mechanical parts, in the scene frame."""
    doc, blob = read_glb(path)
    out = {}
    for node in doc["nodes"]:
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            get = lambda name, p=p: np.asarray(read_accessor(doc, blob, p["attributes"][name]), float)  # noqa: E731
            points, normals = np.round(get("POSITION"), 6), get("NORMAL")
            axis = np.array([[2, 1], [0, 2], [0, 1]])[np.abs(normals).argmax(axis=1)]
            faces = np.asarray(read_accessor(doc, blob, p["indices"]), int).reshape(-1, 3)
            out.setdefault(node["name"], {})[doc["materials"][p["material"]]["name"]] = Mesh(
                points, normals, np.take_along_axis(points, axis, axis=1) / G.M, faces, get("COLOR_0")[:, 0] / 255)
    return out


def fitted(mesh, finish):
    """A mesh drawn with the fittings' material: its texture coordinate picks the finish."""
    u = (list(G.FITTINGS).index(finish) + .5) / len(G.FITTINGS)
    return Mesh(mesh.p, mesh.n, np.tile([u, .5], (len(mesh.p), 1)), mesh.f, mesh.c)


def flown_exterior():
    """The flown model's exterior: {node key: {material key: Mesh}}, and the control surfaces' hinge lines."""
    lofts, hinges = G.lofts()
    out = {}

    def put(node, finish, mesh):
        if finish.startswith("fit:"):
            finish, mesh = "fit", fitted(mesh, finish[4:])
        elif finish in G.FITTINGS and not (finish in ("white", "graphite") and not node.startswith(("hinge_", "link_", "rotor_", "gear_"))):
            finish, mesh = "fit", fitted(mesh, finish)
        out.setdefault(node, {}).setdefault(finish, []).append(mesh)
    for source in (lofts, read_parts()):
        for node, by_finish in sorted(source.items()):
            for finish, mesh in sorted(by_finish.items()):
                put(node, finish, mesh)
    for index, (x, y, z) in G.HINGES.items():
        rotor = G.propeller(TURNS[index], phase=PHASE * index, stations=26, chord_points=8)
        put(f"rotor_{index}", "carbon", rotor.moved(_translate([x, y + G.HUB_ABOVE[index], z])))
    joined = {node: {m: Mesh.join(parts) for m, parts in by.items()} for node, by in out.items()}
    # the blades keep every station and the bowed main legs every section (people walk round them, aircraft_ground_footprint.py);
    # everything else gives up the corners a flat surface does not need
    whole = {"gear_main_R_piston", "gear_main_L_piston"}
    return {node: {m: mesh if m == "carbon" or node in whole else G.thin(mesh) for m, mesh in by.items()} for node, by in joined.items()}, hinges


def plain_exterior(detail):
    """The exterior of the models drawn far away: plain shapes, {node key: {finish: Mesh}} in the scene frame. The
    outline is the flown one's. Only the pods and the propellers move; the spinner stays with its pod."""
    def n(count, least=6, odd=False):
        value = max(int(round(count * detail)), least)
        return value | 1 if odd else value

    nodes: dict[str, dict[str, list]] = {}

    def put(node, material, mesh):
        if mesh is not None and len(mesh.f):
            nodes.setdefault(node, {}).setdefault(material, []).append(mesh)

    skin = G.fuselage(n(150, 34), n(52, 14) * 2)
    band, body = G.split(skin, G.canopy_field(skin.p))
    glass, frit = G.split(band, G.glass_field(band.p))
    tail_light, body = G.split(body, body.p[:, 0] - G.TAIL_LIGHT)
    graphite, white = G.split(body, G.belly_field(body.p))
    for finish, mesh in (("white", white), ("graphite", graphite), ("canopy", frit), ("glass", glass), ("light_white", tail_light)):
        put("body", finish, mesh)
    half = G.wing_half(.05 / detail, n(29, 9, odd=True))
    # The position lights are the flown model's, in the same places: without them a far aircraft is dark at night.
    wing = G.refine(half["skin"], [G.wing_light_field], .0085 / detail, 4)
    wing_light, half["skin"] = G.split(wing, G.wing_light_field(wing.p))
    tail = G.tail_half(.06 / detail, n(25, 9, odd=True))
    for m in (lambda a: a, Mesh.mirrored):
        for shape, surfaces in ((half, [s[2] for s in half["surfaces"]]), (tail, [tail["surface"][0]])):
            for mesh in (shape["skin"], *surfaces):
                put("body", "white", m(mesh))
            put("body", "cove", m(shape["cove"]))
        side = 1 if m(half["skin"]) is half["skin"] else -1
        put("body", "light_green" if side > 0 else "light_red", m(wing_light))
        put("body", "white", G.boom(side, n(30, 10), n(28, 9)))
        x, y, z = G.HINGES[4]
        put("body", "white", G.tube([[x, y - .010, side * 2.55], [x, y, side * 2.66], [x, y, side * 2.80]], [.030, .068, .060], n(24, 8), lean=[1, 0, 0]))
        x, y, z = G.HINGES[6]
        put("body", "white", G.tube([[x, y - .050, side * .95], [x, y, side * 1.06], [x, y, side * 1.19]], [.026, .060, .054], n(24, 8), lean=[1, 0, 0]))
    for index, origin in G.HINGES.items():
        hub = G.HUB_ABOVE[index]
        profile = G.head_profile(hub) if index in (1, 2) else G.pod_profile(hub)
        put(f"hinge_{index}", "white", G.revolve(profile, origin, [0, 1, 0], n(32, 10)))
        put(f"hinge_{index}", "spinner", G.revolve(G.spinner_profile(hub), origin, [0, 1, 0], n(32, 10)))
        rotor = G.propeller(TURNS[index], phase=PHASE * index, stations=n(24, 8), chord_points=n(9, 4))
        put(f"rotor_{index}", "carbon", rotor.moved(_translate(np.asarray(origin) + [0, hub, 0])))
    for gear in (G.main_gear(1, n(30, 12)), G.main_gear(-1, n(30, 12)), G.nose_gear(n(30, 12))):
        for finish, mesh in zip(("white", "steel", "tyre", "alloy"), gear):
            put("body", finish, mesh)
    return {node: {m: Mesh.join(parts) for m, parts in by.items()} for node, by in nodes.items()}


def _translate(offset):
    m = np.eye(4)
    m[:3, 3] = offset
    return m


# ---- finishes ---------------------------------------------------------------------------------------------------
def _png(array):
    out = io.BytesIO()
    Image.fromarray(array).save(out, "PNG", optimize=True)
    return out.getvalue()


def blade_maps():
    """The blade's colour and its metal: satin carbon, a pale band at the tip, a metal strip along the outer leading edge.
    u is the radius and v runs once round the section, the leading edge at one half."""
    u, v = np.meshgrid((np.arange(256) + .5) / 256, (np.arange(128) + .5) / 128)
    colour = np.full((*u.shape, 3), 30.) + 10 * G.smoothstep(.0, .3, u)[..., None]
    band = G.smoothstep(.907, .913, u) * (1 - G.smoothstep(.967, .973, u))
    colour = colour * (1 - band[..., None]) + np.array([214, 216, 212]) * band[..., None]
    strip = (np.abs(v - .5) < .055) & (u > .35) & (u < .985)
    colour[strip] = (150, 154, 158)
    metal = np.zeros((*u.shape, 3))
    metal[..., 1] = 102
    metal[strip] = (0, 84, 235)
    return _png(np.round(colour).astype(np.uint8)), _png(metal.astype(np.uint8))


def palette_maps():
    """The fittings' three palettes, one texel a finish: colour, (clear coat, roughness, metal), light."""
    srgb = lambda c: np.where(c > .0031308, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - .055, 12.92 * c)  # noqa: E731
    base = np.array([f[0] for f in G.FITTINGS.values()])
    glow = np.array([f[4] for f in G.FITTINGS.values()])[:, None]
    orm = np.array([[f[3], f[2], f[1]] for f in G.FITTINGS.values()])
    return [_png(np.round(a * 255).astype(np.uint8)[None]) for a in (srgb(base), orm, srgb(base * glow))]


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
    base, metal = (_texture(doc, binary, png, "Joby_blade_" + name) for png, name in zip(blade_maps(), ("colour", "metal")))
    palette = [_texture(doc, binary, png, "Joby_fittings_" + name) for png, name in zip(palette_maps(), ("colour", "finish", "light"))]
    for texture in palette:
        doc["samplers"][doc["textures"][texture]["sampler"]].update(magFilter=9728, minFilter=9728, wrapS=33071, wrapT=33071)
    marks = _texture(doc, binary, marks_image(), "Joby_wordmark_and_registration")
    for sampler in [doc["textures"][t]["sampler"] for t in (base, metal, marks)]:
        doc["samplers"][sampler].update(wrapS=33071, wrapT=33071)

    definitions = {
        "white": paint(PAINTS["white"], (.80, .815, .825, 1), .08, .30, .26, maps, double=True),
        "graphite": paint(PAINTS["graphite"], (.040, .048, .058, 1), .38, .34, .65, maps, double=True),
        "fit": {"name": PAINTS["fit"], "doubleSided": True,
                "pbrMetallicRoughness": {"baseColorTexture": {"index": palette[0]}, "metallicRoughnessTexture": {"index": palette[1]}},
                "emissiveTexture": {"index": palette[2]}, "emissiveFactor": [1, 1, 1],
                "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatTexture": {"index": palette[1]}, "clearcoatRoughnessFactor": .04}}},
        "glass": {"name": "Joby | Tinted glazing", "alphaMode": "BLEND", "doubleSided": False,
                  "pbrMetallicRoughness": {"baseColorFactor": [.016, .024, .034, .80], "metallicFactor": 0, "roughnessFactor": .05},
                  "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .015}}},
        "glass_in": {"name": "Joby | Cabin-facing glazing", "alphaMode": "BLEND", "doubleSided": False,
                     "pbrMetallicRoughness": {"baseColorFactor": [.44, .54, .64, .14], "metallicFactor": 0, "roughnessFactor": .26}},
        "carbon": {"name": "Joby | Carbon propeller", "doubleSided": False, "alphaMode": "BLEND",      # the exposure fades it (rotor_spin.js)
                   "pbrMetallicRoughness": {"baseColorTexture": {"index": base}, "metallicRoughnessTexture": {"index": metal}},
                   "normalTexture": {"index": maps["twill_normal"], "scale": .5, "extensions": {"KHR_texture_transform": {"scale": [94.0, 28.0]}}}},     # no clearcoat: Cesium washes a blended one out
        "sweep": {"name": "Joby | Propeller sweep", "doubleSided": True, "alphaMode": "BLEND",
                  "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0, "roughnessFactor": .65}},
        "marks": {"name": "Joby | Boom lettering", "alphaMode": "MASK", "alphaCutoff": .45, "doubleSided": False,
                  "pbrMetallicRoughness": {"baseColorTexture": {"index": marks}, "metallicFactor": 0, "roughnessFactor": .34}},
    }
    index = {}
    for key, definition in definitions.items():
        index[key] = len(doc["materials"])
        doc["materials"].append(definition)
    return index


# ---- writing --------------------------------------------------------------------------------------------------
def primitive(doc, binary, mesh, material, to_local=None, colours=None, tag=None):
    """`colours` (n x 4, linear) are written as they are, else a mesh that carries a shade writes it; `tag` (n x 2, or one
    pair for every point) is the exposure coordinate of rotor_spin.js."""
    if colours is None:
        mesh = Mesh(mesh.p, mesh.n, mesh.uv, mesh.f, np.round(mesh.c * 255) / 255).welded()
    p, n = mesh.p, mesh.n
    if to_local is not None:
        world = np.linalg.inv(to_local)
        p = p @ to_local[:3, :3].T + to_local[:3, 3]
        n = n @ world[:3, :3]
        n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
    out = {"attributes": {
        "POSITION": add_accessor(doc, binary, np.round(p, 6).tolist(), kind="VEC3", component=5126, target=34962),
        "NORMAL": add_accessor(doc, binary, n.astype(np.float32).tolist(), kind="VEC3", component=5126, target=34962),
        "TEXCOORD_0": add_accessor(doc, binary, np.round(mesh.uv, 5).tolist(), kind="VEC2", component=5126, target=34962)},
        "indices": add_accessor(doc, binary, mesh.f.reshape(-1, 1).tolist(), kind="SCALAR",
                                component=5123 if len(p) <= 65535 else 5125, target=34963),
        "material": material, "mode": 4}
    if colours is not None:
        out["attributes"]["COLOR_0"] = add_accessor(doc, binary, np.asarray(colours, np.float32).tolist(), kind="VEC4", component=5126, target=34962)
    elif (mesh.c < 1).any():
        shade = np.round(np.clip(mesh.c, 0, 1) * 255).astype(int)
        out["attributes"]["COLOR_0"] = add_accessor(doc, binary, np.column_stack((shade, shade, shade, np.full(len(shade), 255))).tolist(),
                                                    kind="VEC4", component=5121, target=34962)
        doc["accessors"][out["attributes"]["COLOR_0"]]["normalized"] = True
    if tag is not None:
        out["attributes"]["TEXCOORD_1"] = add_accessor(doc, binary, np.broadcast_to(np.asarray(tag, np.float32), (len(p), 2)).tolist(),
                                                       kind="VEC2", component=5126, target=34962)
    return out


def add_rotor(doc, binary, rotor, world, number, blades, index, coarse=False):
    """The blades and their parked exposure sweep, under the rotor node that turns them."""
    channel, turn = number - 1, TURNS[number]
    x, y, z = G.HINGES[number]
    more = {"segments": 40, "rings": G.SWEEP_RINGS[::2]} if coarse else {}
    p, n, colours, tag, faces = G.sweep(turn, PHASE * number, channel, **more)
    swept = Mesh(p + [x, y + G.HUB_ABOVE[number], z], n, np.zeros((len(p), 2)), faces)
    to_local = np.linalg.inv(world)
    name = doc["nodes"][rotor]["name"]
    for suffix, drawn, extra in (("_blades", primitive(doc, binary, blades, index["carbon"], to_local, tag=(2 * channel + 3, -1)), {}),
                                 ("_motion_blur", primitive(doc, binary, swept, index["sweep"], to_local, colours, tag), {"scale": [SWEEP_SCALE] * 3})):
        doc["meshes"].append({"name": name + suffix, "primitives": [drawn]})
        doc["nodes"].append({"name": name + suffix, "mesh": len(doc["meshes"]) - 1, **extra})
        doc["nodes"][rotor].setdefault("children", []).append(len(doc["nodes"]) - 1)
    return len(faces)


def rotor_records():
    """What asset.json says of each propeller: its blades, its parked sweep and its own exposure channel."""
    return {f"AeroDT_Rotor_{i}": {"blade_node": f"AeroDT_Rotor_{i}_blades", "blur_node": f"AeroDT_Rotor_{i}_motion_blur",
                                  "exposure_channel": i - 1} for i in TURNS}


# The inboard heads' screw actuators, drawn by blender/joby_s4_parts.py (fork, head and actuator), scene frame.
CRANK, TRUNNION, LINK_Z, ROD, TUBE = .075, (-.270, .045), .099, .160, (.014, .190)


def link_records():
    """tilt.links of asset.json: rotor_linkage.js poses each actuator's body and rod between these points."""
    links = []
    for side, s in (("1", -1), ("2", 1)):
        x, y, z = G.HINGES[int(side)]
        c = CRANK * math.cos(math.radians(45))
        z = z + s * LINK_Z
        links.append({"id": f"head_{side}", "side": side, "style": "ema", "barrel_node": f"Joby_tilt_{side}_ema_body",
                      "piston_node": f"Joby_tilt_{side}_ema_rod", "fixed": [round(x + TRUNNION[0], 6), round(y + TRUNNION[1], 6), round(z, 6)],
                      "moving_at_cruise": [round(x + c, 6), round(y + c, 6), round(z, 6)], "pivot": [x, y, round(z, 6)],
                      "tilt_sign": 1, "rod_length": ROD, "tube": list(TUBE)})
    return links


def link_frame(origin, along):
    """rotor_linkage.js rigidMatrix: local +y along the actuator, unit axes."""
    y = np.asarray(along, float) / np.linalg.norm(along)
    x = np.cross(y, [0, 0, 1.])
    x /= np.linalg.norm(x)
    m = np.eye(4)
    m[:3, :3] = np.column_stack((x, y, np.cross(x, y)))
    m[:3, 3] = origin
    return m


def link_pose(link, tilt_deg):
    """(body matrix, rod matrix, length between the pins) of one link at a tilt."""
    fixed, pivot = np.array(link["fixed"]), np.array(link["pivot"])
    rest = np.array(link["moving_at_cruise"]) - pivot
    a = math.radians(90 - tilt_deg) * link["tilt_sign"]
    moving = pivot + [rest[0] * math.cos(a) - rest[1] * math.sin(a), rest[0] * math.sin(a) + rest[1] * math.cos(a), rest[2]]
    return link_frame(fixed, moving - fixed), link_frame(moving, fixed - moving), float(np.linalg.norm(moving - fixed))


def preview(path):
    """The exterior alone in the scene frame: one node per part, nothing rigged."""
    doc = {"asset": {"version": "2.0", "generator": VERSION}, "scene": 0, "scenes": [{"nodes": []}], "nodes": [], "meshes": [],
           "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}]}
    binary = bytearray()
    index = materials(doc, binary)
    parts, _ = flown_exterior()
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
TARGETS.update({f"link_{i}_{part}": f"Joby_tilt_{i}_ema_{part}" for i in (1, 2) for part in ("body", "rod")})
TARGETS.update({f"gear_{key}": R.node(R.JOBY, key) for key in R.tree(R.JOBY)})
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


def far_parts(parts):
    """For the far models every painted finish looks its colour up in the fittings' palette, so an aircraft far away is
    a body, six pods and six propellers with their sweeps: nineteen draws."""
    glass = {"glass": "canopy", "spinner": "spinner"}
    return {node: {("carbon" if finish == "carbon" else "fit"): Mesh.join([mesh if f == "carbon" else fitted(mesh, glass.get(f, f))
                   for f, mesh in by.items()]) for finish in by} for node, by in parts.items()}


def far_paint(doc, binary, index):
    """Flakes, orange peel and weave are not seen from where these models are drawn, and nobody sits in them. The
    palette of the lights stays: at night the position lights are all there is to see."""
    for key in index.values():
        doc["materials"][key].pop("normalTexture", None)
        doc["materials"][key].get("extensions", {}).get("KHR_materials_clearcoat", {}).pop("clearcoatNormalTexture", None)
    doc["materials"][index["fit"]].update(name="Joby | Far paint", doubleSided=False)


def face_shape(meshes):
    """A digest of the triangles, in their order: a list of hidden ones holds for one shape only."""
    digest = hashlib.sha256()
    for name, mesh in sorted(meshes.items()):
        digest.update(name.encode() + np.round(mesh.p[mesh.f].mean(axis=1) * 1e4).astype("<i4").tobytes())
    return digest.hexdigest()


def without_unseen(meshes):
    """The meshes without the triangles nobody can see (`unseen_joby_faces.py` found them), and how many went."""
    known = json.loads(UNSEEN.read_text(encoding="utf-8"))
    if known["shape"] != face_shape(meshes):
        raise ValueError(f"{UNSEEN.name} was made for another shape: run tools/visual_assets/unseen_joby_faces.py")
    out, gone = dict(meshes), 0
    for name, entry in known["lists"].items():
        mesh = meshes[name]
        hidden = np.unpackbits(np.frombuffer(base64.b64decode(entry["faces"]), np.uint8), count=len(mesh.f)).astype(bool)
        out[name] = Mesh(mesh.p, mesh.n, mesh.uv, mesh.f[~hidden], mesh.c).compact()
        gone += int(hidden.sum())
    return out, gone


def build(source, output, far=None, cull=True):
    """Write the airframe model (or, with `far` a detail such as FAR_DETAIL, its exterior alone at that detail); returns the record.
    `cull=False` keeps the triangles nobody can see."""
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
    if far:
        parts, hinges = far_parts(plain_exterior(far)), {}
        far_paint(doc, binary, index)
    else:
        parts, hinges = flown_exterior()
        placed = {f"{TARGETS.get(key, 'Joby_' + key.replace('hinge', 'pod'))}|{PAINTS[m]}": (key, m)
                  for key, by in parts.items() for m in by if m in PAINTS}
        whole = {}
        for name, (key, m) in placed.items():
            mesh = parts[key][m]
            whole[name] = Mesh(mesh.p, mesh.n, mesh.uv, mesh.f, np.round(mesh.c * 255) / 255).welded()
        shape, unseen = face_shape(whole), 0
        if cull:
            whole, unseen = without_unseen(whole)
        for name, (key, m) in placed.items():
            parts[key][m] = whole[name]
        # the inboard heads' actuators stand at the scene's root, posed as the file is (rotors up)
        roots = doc["scenes"][doc.get("scene", 0)]["nodes"]
        for link in link_records():
            body, rod, _ = link_pose(link, 0.)
            for name, matrix in ((link["barrel_node"], body), (link["piston_node"], rod)):
                doc["nodes"].append({"name": name, "matrix": [float(v) for v in matrix.T.reshape(-1)]})
                roots.append(len(doc["nodes"]) - 1)
        # so do the pieces of the landing gear that move, each on its pivot (evtol_running_gear.py)
        at, made = R.pivots(R.JOBY), {}
        for key, carrier in R.tree(R.JOBY).items():
            made[key] = len(doc["nodes"])
            doc["nodes"].append({"name": R.node(R.JOBY, key), "translation": [round(float(v), 9) + 0. for v in at[key] - (at[carrier] if carrier else 0)]})
            (doc["nodes"][made[carrier]].setdefault("children", []) if carrier else roots).append(made[key])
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
    triangles, sweep_triangles = {}, 0
    for key, by_material in sorted(parts.items()):
        if key.startswith("rotor_"):
            rotor, number = names[TARGETS[key]], int(key[6:])
            blades = by_material.pop("carbon")
            sweep_triangles += add_rotor(doc, binary, rotor, worlds[rotor], number, blades, index, coarse=bool(far))
            triangles[doc["nodes"][rotor]["name"] + "_blades"] = int(len(blades.welded().f))
            if not by_material:
                continue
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
        triangles[node["name"]] = sum(doc["accessors"][p["indices"]]["count"] // 3 for p in new)
        if "mesh" in node:
            doc["meshes"][node["mesh"]]["primitives"].extend(new)
        else:
            doc["meshes"].append({"name": node["name"], "primitives": new})
            node["mesh"] = len(doc["meshes"]) - 1
    pulled = {} if far else fit_interior(doc, binary, worlds, set(index.values()))
    doc.setdefault("extras", {})["joby_airframe"] = VERSION + ("_far" if far else "")
    prune_materials(doc)
    binary = _compact(doc, binary)
    write_glb(output, doc, binary)
    return {"version": VERSION, "tool": "tools/visual_assets/build_joby_airframe.py",
            "source": Path(source).name, "source_sha256": hashlib.sha256(Path(source).read_bytes()).hexdigest(),
            "old_exterior_primitives_removed": removed, "old_exterior_nodes_removed": gone,
            "exterior_triangles": int(sum(triangles.values())), "triangles_by_node": triangles,
            "interior_vertices_drawn_inside_the_skin": pulled,
            "sweep_triangles": sweep_triangles, **({} if far else {"exterior_shape": shape, "unseen_triangles_left_out": unseen, "unseen": {"path": "source/unseen.json", "sha256": hashlib.sha256(UNSEEN.read_bytes()).hexdigest() if cull else None, "tool": "tools/visual_assets/unseen_joby_faces.py"}, "parts": {"path": "source/parts.glb", "sha256": hashlib.sha256(PARTS.read_bytes()).hexdigest(), "tool": "tools/visual_assets/blender/joby_s4_parts.py"}}),
            "landing_gear": None if far else R.record(R.JOBY), "control_surface_axes": surfaces}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview", type=Path)
    parser.add_argument("--far", action="store_true")
    parser.add_argument("--compact", action="store_true")
    parser.add_argument("--input", type=Path, default=AIRCRAFT / SOURCE)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--record", type=Path, help="write the build record here (JSON)")
    args = parser.parse_args()
    if args.preview:
        report = preview(args.preview)
        total = sum(sum(v.values()) for v in report.values())
        print(json.dumps({"triangles": total, "nodes": {k: sum(v.values()) for k, v in report.items()}}, indent=1))
    else:
        args.output = args.output or AIRCRAFT / (COMPACT_OUTPUT if args.compact else FAR_OUTPUT if args.far else OUTPUT)
        if args.input.resolve() == args.output.resolve():
            parser.error("write the airframe to its own file")
        record = build(args.input, args.output, far=COMPACT_DETAIL if args.compact else FAR_DETAIL if args.far else None)
        record.update(path=args.output.name, bytes=args.output.stat().st_size,
                      sha256=hashlib.sha256(args.output.read_bytes()).hexdigest())
        if args.record:
            args.record.write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8", newline="\n")
        print(json.dumps({k: v for k, v in record.items() if k not in ("triangles_by_node", "landing_gear")}, indent=1))
