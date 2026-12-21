"""Build the Volocopter VoloCity display airframe at its published size (2026-12-14).

There is no acquired model behind it: every surface is drawn by volocity_airframe_geometry.py on the published
dimensions of the 2019 design release, and the two people aboard are the cast's own figures (cabin_people.py) at full
size, not shrunk to the cabin.

    python build_volocity_airframe.py people             # once, in python_venv: the figures' shading needs open3d.
                                                         # Seats the cast and writes source/cabin_people.glb
    python build_volocity_airframe.py                    # the flown model (in web_venv, where the tests run)
    python build_volocity_airframe.py --far              # the exterior alone at low detail, for far aircraft
    python build_volocity_airframe.py --preview out.glb  # the exterior alone, nothing rigged

publish_volocity_airframe.py runs both builds and records them in asset.json. The figures are pinned in
source/cabin_people.glb (a folder the Library's index does not list), so the models are built and checked in web_venv
alone: the same inputs give the same bytes there.

Nodes of the flown model: Flight_ground_datum (the ground below the rim centre) holds AeroDTExport_volocity (all that
is fixed, one primitive per material), AeroDT_Rotor_01..18 (each turns about its own +Y, the spinner; under it
AeroDT_Rotor_nn_blades, tagged for the flight rigs' shutter, and AeroDT_Rotor_nn_motion_blur, its sweep, parked at a
millionth of its size), Ground_door_right and Ground_door_left (each turns about its own +Y at the door's front edge)
and AeroDT_Cabin (the seats and the people, from the pinned file). The far model keeps each rotor one solid piece.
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

import volocity_airframe_geometry as G
from volocity_airframe_geometry import Mesh
from split_rotor_nodes import read_glb, write_glb

VERSION = "volocity_airframe_20261214"
TOOL = "project_support/tools/visual_assets/build_volocity_airframe.py"
AIRCRAFT = Path(__file__).resolve().parents[3] / "digital_twin/model_library/visual_assets/aircraft/civilian/volocity"
PEOPLE = "source/cabin_people.glb"
OUTPUT = "flight_volocity_batched_model.glb"
FAR_OUTPUT = "flight_volocity_exterior_lod_model.glb"
FAR_DETAIL = .40
HIDDEN = .0001                                  # occupants are folded to this scale until the page shows them
CAST = {"pilot": "aerodt_pilot_01", "passengers": ("aerodt_person_06",)}
LETTERING = (-1.36, -.58, 1.24, 1.38)          # x from, x to, y from, y to: the wordmark on the black shell
FLAKE_PER_M = 1 / .035
PEEL_PER_M = 1 / .45
SEED = 20261214


# ---- the shapes, by node and material --------------------------------------------------------------------------
def exterior(detail=1.0, interior=True):
    """{node key: {material key: Mesh}} in the scene frame. Keys: 'body', 'door_right', 'door_left' and each rotor's
    node name. `detail` scales how finely surfaces are divided; `interior` adds what is seen only from inside."""
    def n(count, least, odd=False):
        value = max(int(round(count * detail)), least)
        return value | 1 if odd else value

    nodes: dict[str, dict[str, list]] = {}

    def put(node, material, mesh):
        if mesh is not None and len(mesh.f):
            nodes.setdefault(node, {}).setdefault(material, []).append(mesh)

    # cabin: white lower body, black upper shell, tinted glass, a door either side
    skin = G.cabin_skin(n(120, 40), n(48, 16) * 2)
    dark, white = G.split(skin, G.shell_field(skin.p))
    glass, black = G.split(dark, G.glass_field(dark.p))
    if interior:
        x0, x1, y0, y1 = LETTERING
        for side in (1, -1):
            p = black.p
            field = np.maximum(np.maximum(np.abs(p[:, 0] - (x0 + x1) / 2) - (x1 - x0) / 2,
                                          np.abs(p[:, 1] - (y0 + y1) / 2) - (y1 - y0) / 2), -p[:, 2] * side)
            patch, _ = G.split(black, field)
            u = (patch.p[:, 0] - x0) / (x1 - x0)
            patch = Mesh(patch.p, patch.n, np.column_stack((u if side > 0 else 1 - u, (y1 - patch.p[:, 1]) / (y1 - y0))), patch.f)
            put("body", "marks", patch.offset(.0008))
    for material, mesh in (("white", white), ("black", black), ("glass", glass)):
        if not interior:                     # far away the doors are shut and nobody looks in
            put("body", material, mesh)
            continue
        rest = mesh
        for side, door in ((1, "door_right"), (-1, "door_left")):
            panel, _ = G.split(rest, G.door_field(rest.p, side, grow=-G.DOOR_GAP))
            _, rest = G.split(rest, G.door_field(rest.p, side, grow=G.DOOR_GAP))
            put(door, material, panel)
            put(door, "glass_in" if material == "glass" else "liner",
                panel.offset(-.002).inward() if material == "glass" else panel.offset(-.012).inward())
        put("body", material, rest)
        put("body", "glass_in" if material == "glass" else "liner",
            rest.offset(-.002).inward() if material == "glass" else rest.offset(-.012).inward())
    if interior:
        # the doors have depth: a jamb round each opening and an edge round each door
        for side, door in ((1, "door_right"), (-1, "door_left")):
            put("body", "jamb", G.door_band(side, G.DOOR_GAP, .060, n(96, 48)))
            put(door, "jamb", G.door_band(side, -G.DOOR_GAP, .035, n(96, 48)).inward())

    # rotor rim: ring, arms and branches, hub on its pylon, eighteen housings and motors, the rotors
    put("body", "white", G.ring(n(240, 96)))
    put("body", "white", G.arms_and_branches(detail))
    put("body", "white", G.hub(n(48, 20)))
    put("body", "white", G.pylon(n(10, 5), n(29, 13, odd=True)))
    for rotor in G.rotor_layout():
        x, _, z = rotor["hub"]
        radius = G.POD_RADIUS if rotor["ring"] == "outer" else G.INNER_POD_RADIUS
        put("body", "white", G.pod((x, G.BEAM_Y, z), radius, n(36, 14)))
        put("body", "motor", G.motor((x, G.BEAM_Y, z), n(32, 12)))
        blades, cap = G.rotor(rotor["turn"], math.radians(rotor["azimuth_deg"]), detail)
        hub = np.asarray(rotor["hub"], float)
        put(rotor["node"], "carbon", blades.moved(None, hub))
        put(rotor["node"], "motor", cap.moved(None, hub))

    # fins, skids and their legs, lights
    for side in (1, -1):
        put("body", "black", G.fin(side, n(10, 5), n(29, 13, odd=True)))
        put("body", "white", G.skid(side, n(28, 14)))
        front, rear = G.legs(side)
        put("body", "white", front)
        put("body", "black", rear)
    if interior:
        for material, meshes in G.lights().items():
            for mesh in meshes:
                put("body", material, mesh)
        for material, mesh in G.interior(detail).items():
            put("body", material, mesh)
    return {node: {m: Mesh.join(parts) for m, parts in materials.items()} for node, materials in nodes.items()}


# ---- finishes ---------------------------------------------------------------------------------------------------
def _png(array):
    out = io.BytesIO()
    Image.fromarray(array).save(out, "PNG", optimize=True)
    return out.getvalue()


def _blur_wrap(field, sigma_x, sigma_y=None):
    """Gaussian blur with wrap-around (tileable), by FFT."""
    sigma_y = sigma_x if sigma_y is None else sigma_y
    h, w = field.shape
    fy, fx = np.fft.fftfreq(h)[:, None], np.fft.fftfreq(w)[None, :]
    kernel = np.exp(-2 * (np.pi ** 2) * ((fx * sigma_x) ** 2 + (fy * sigma_y) ** 2))
    return np.real(np.fft.ifft2(np.fft.fft2(field) * kernel))


def _normal_png(height_or_slopes, strength=1.0):
    if isinstance(height_or_slopes, tuple):
        dx, dy = height_or_slopes
    else:
        h = height_or_slopes
        dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / 2
        dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / 2
    n = np.dstack((-dx * strength, -dy * strength, np.ones_like(dx)))
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return _png(np.clip((n * .5 + .5) * 255 + .5, 0, 255).astype(np.uint8))


def relief_maps():
    """Tileable normal maps: metallic flake, the clear coat's orange peel, the blades' carbon twill."""
    rng = np.random.default_rng(SEED)
    size = 512
    cells = rng.normal(0, .21, (size // 2, size // 2, 2))
    tilt = np.repeat(np.repeat(cells, 2, 0), 2, 1)
    jitter = rng.random((size, size)) < .35
    tilt[jitter] = rng.normal(0, .21, (jitter.sum(), 2))
    peel = _blur_wrap(rng.normal(0, 1, (512, 512)), 9)
    y, x = np.mgrid[:256, :256]
    tow = 16
    phase = ((x // tow) + (y // tow)) % 4 < 2
    across = np.where(phase, np.sin(np.pi * (y % tow) / tow), np.sin(np.pi * (x % tow) / tow))
    return {"flake": _normal_png((tilt[..., 0], tilt[..., 1])), "peel": _normal_png(peel / np.abs(peel).max(), strength=1.2),
            "twill": _normal_png(across * 1.5, strength=1.0)}


def lettering_image():
    """The wordmark in white on clear, for the black shell behind the doors."""
    image = Image.new("RGBA", (1024, 256), (255, 255, 255, 0))        # stretched over the patch: 0.78 x 0.14 m
    font = ImageFont.load_default(size=150)
    text = "VOLOCITY"
    left, top, right, bottom = font.getbbox(text)
    mask = Image.new("L", (right - left, bottom - top))
    ImageDraw.Draw(mask).text((-left, -top), text, font=font, fill=255)
    mask = mask.resize((904, 145), Image.Resampling.LANCZOS)
    image.paste((246, 247, 248, 255), (60, 56, 964, 201), mask)
    return _png(np.asarray(image))


def _texture(doc, blob, png, name, clamp=False, nearest=False):
    blob.extend(b"\0" * (-len(blob) % 4))
    doc["bufferViews"].append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(png)})
    blob.extend(png)
    doc.setdefault("images", []).append({"name": name, "mimeType": "image/png", "bufferView": len(doc["bufferViews"]) - 1})
    wrap = 33071 if clamp else 10497
    doc.setdefault("samplers", []).append({"magFilter": 9728 if nearest else 9729, "minFilter": 9728 if nearest else 9987,
                                           "wrapS": wrap, "wrapT": wrap})
    doc.setdefault("textures", []).append({"name": name, "sampler": len(doc["samplers"]) - 1, "source": len(doc["images"]) - 1})
    return len(doc["textures"]) - 1


def _info(texture, repeat, **extra):
    return dict({"index": texture, "extensions": {"KHR_texture_transform": {"scale": [repeat, repeat]}}}, **extra)


def _paint(name, colour, metallic, roughness, flake, maps):
    return {"name": name, "pbrMetallicRoughness": {"baseColorFactor": list(colour), "metallicFactor": metallic,
                                                   "roughnessFactor": roughness},
            "normalTexture": _info(maps["flake"], FLAKE_PER_M, scale=flake),
            "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .035,
                                                       "clearcoatNormalTexture": _info(maps["peel"], PEEL_PER_M, scale=.04)}}}


def _plain(name, colour, metallic, roughness, double=False, **more):
    return {"name": name, "doubleSided": double,
            "pbrMetallicRoughness": {"baseColorFactor": [*colour, 1], "metallicFactor": metallic, "roughnessFactor": roughness},
            **more}


def _light(name, colour):
    return {"name": name, "pbrMetallicRoughness": {"baseColorFactor": [*colour, 1], "metallicFactor": 0, "roughnessFactor": .2},
            "emissiveFactor": list(colour)}


FAR_PALETTE = ("white", "black", "glass", "motor", "carbon")
PALETTE_WIDTH = 8


def materials(doc, blob, keys, far=False):
    """Add the materials `keys` names; returns {key: material index}."""
    if far:
        colours = {"white": (.80, .815, .825), "black": (.018, .020, .024), "glass": (.020, .028, .038),
                   "motor": (.030, .032, .036), "carbon": (.026, .027, .030)}
        srgb = np.array([[1.055 * c ** (1 / 2.4) - .055 if c > .0031308 else 12.92 * c for c in colours[k]] for k in FAR_PALETTE])
        texels = np.vstack((srgb, np.repeat(srgb[-1:], PALETTE_WIDTH - len(FAR_PALETTE), 0)))     # a power of two wide
        palette = _texture(doc, blob, _png(np.round(texels * 255).astype(np.uint8)[None]), "VoloCity_far_palette",
                           clamp=True, nearest=True)
        doc["materials"].append({"name": "VoloCity | Far paint", "pbrMetallicRoughness": {
            "baseColorTexture": {"index": palette}, "metallicFactor": .1, "roughnessFactor": .30}})
        return {"palette": len(doc["materials"]) - 1}
    maps = {}
    if keys & {"white", "black"}:
        pngs = relief_maps()
        maps = {key: _texture(doc, blob, pngs[key], "VoloCity_" + key + "_normal") for key in ("flake", "peel", "twill")}
    clearcoat = {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .015}}
    definitions = {
        "white": lambda: _paint("VoloCity | Pearl white paint", (.80, .815, .825, 1), .08, .30, .26, maps),
        "black": lambda: _paint("VoloCity | Gloss black shell", (.018, .020, .024, 1), .30, .24, .45, maps),
        "glass": lambda: {"name": "VoloCity | Tinted glazing", "alphaMode": "BLEND", "doubleSided": False,
                          "pbrMetallicRoughness": {"baseColorFactor": [.016, .024, .034, .80], "metallicFactor": 0,
                                                   "roughnessFactor": .05}, "extensions": clearcoat},
        "glass_in": lambda: {"name": "VoloCity | Cabin-facing glazing", "alphaMode": "BLEND", "doubleSided": False,
                             "pbrMetallicRoughness": {"baseColorFactor": [.44, .54, .64, .14], "metallicFactor": 0,
                                                      "roughnessFactor": .26}},
        "liner": lambda: _plain("VoloCity | Cabin liner", (.42, .43, .44), 0, .82),
        "jamb": lambda: _plain("VoloCity | Door jamb", (.060, .064, .070), .1, .55, double=True),
        # Blended so the flight rigs can dissolve a turning blade into its sweep; at rest it is drawn whole.
        "carbon": lambda: {"name": "VoloCity | Carbon rotor blade", "alphaMode": "BLEND",
                           "pbrMetallicRoughness": {"baseColorFactor": [.026, .027, .030, 1], "metallicFactor": 0,
                                                    "roughnessFactor": .38},
                           "normalTexture": _info(maps["twill"], 90.0, scale=.5) if maps else None,
                           "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .10}}},
        "motor": lambda: _plain("VoloCity | Motor and spinner", (.030, .032, .036), .70, .32),
        "marks": lambda: {"name": "VoloCity | Wordmark", "alphaMode": "MASK", "alphaCutoff": .45, "doubleSided": False,
                          "pbrMetallicRoughness": {"baseColorTexture": {"index": lettering}, "metallicFactor": 0,
                                                   "roughnessFactor": .30}},
        "floor": lambda: _plain("VoloCity | Cabin floor", (.050, .052, .056), 0, .90),
        "upholstery": lambda: _plain("VoloCity | Seat upholstery", (.105, .110, .118), 0, .88),
        "trim": lambda: _plain("VoloCity | Cabin trim", (.070, .073, .078), .05, .55),
        "screen": lambda: _plain("VoloCity | Instrument screen", (.020, .030, .040), 0, .12, emissiveFactor=[.012, .030, .045]),
        "control": lambda: _plain("VoloCity | Control grip", (.040, .041, .045), .1, .50),
        "light_red": lambda: _light("VoloCity | Position light red", (1., .06, .04)),
        "light_green": lambda: _light("VoloCity | Position light green", (.05, 1., .25)),
        "light_white": lambda: _light("VoloCity | Position light white", (1., .97, .90)),
        # The parked rotor sweeps: colour and coverage come from each point's COLOR_0 (geometry: sweep_colours).
        "sweep": lambda: {"name": "VoloCity | Rotor sweep", "alphaMode": "BLEND", "doubleSided": True,
                          "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0,
                                                   "roughnessFactor": .65}},
    }
    lettering = _texture(doc, blob, lettering_image(), "VoloCity_wordmark", clamp=True) if "marks" in keys else None
    index = {}
    for key in [k for k in definitions if k in keys]:
        material = definitions[key]()
        if material.get("normalTexture") is None:
            material.pop("normalTexture", None)
        index[key] = len(doc["materials"])
        doc["materials"].append(material)
    used = set()
    for material in doc["materials"]:
        used.update(material.get("extensions", {}))
        for value in (material.get("normalTexture") or {}, *(material.get("extensions", {}).get("KHR_materials_clearcoat", {}).values())):
            if isinstance(value, dict):
                used.update(value.get("extensions", {}))
    if used:
        doc["extensionsUsed"] = sorted(used)
    return index


# ---- writing ----------------------------------------------------------------------------------------------------
def _add(doc, blob, array, kind, component, target=None, bounds=False):
    array = np.ascontiguousarray(array)
    blob.extend(b"\0" * (-len(blob) % 4))
    view = {"buffer": 0, "byteOffset": len(blob), "byteLength": int(array.nbytes)}
    if target:
        view["target"] = target
    doc["bufferViews"].append(view)
    blob.extend(array.tobytes())
    accessor = {"bufferView": len(doc["bufferViews"]) - 1, "componentType": component, "count": int(len(array)), "type": kind}
    if bounds:
        accessor["min"] = [float(v) for v in array.min(axis=0)]
        accessor["max"] = [float(v) for v in array.max(axis=0)]
    doc["accessors"].append(accessor)
    return len(doc["accessors"]) - 1


def _samples(material):
    """(whether the material reads a texture, whether it reads a normal map)."""
    text = json.dumps(material)
    return '"index"' in text, "normalTexture" in text or "clearcoatNormalTexture" in text


def tangents(mesh, normals):
    """Per-vertex tangents (xyz, handedness) from the UVs, for the normal-mapped materials."""
    p, uv, f = mesh.p, mesh.uv, mesh.f
    e1, e2 = p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]
    d1, d2 = uv[f[:, 1]] - uv[f[:, 0]], uv[f[:, 2]] - uv[f[:, 0]]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    r = np.where(np.abs(det) > 1e-18, 1 / np.where(np.abs(det) > 1e-18, det, 1), 0.)
    along_u = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) * r[:, None]
    along_v = (e2 * d1[:, 0:1] - e1 * d2[:, 0:1]) * r[:, None]
    t, b = np.zeros_like(p), np.zeros_like(p)
    for k in range(3):
        np.add.at(t, f[:, k], along_u)
        np.add.at(b, f[:, k], along_v)
    t -= normals * np.sum(normals * t, axis=1, keepdims=True)
    weak = np.linalg.norm(t, axis=1) < 1e-9                   # no UV gradient here: any direction across the normal
    other = np.where(np.abs(normals[:, :1]) < .9, [[1., 0, 0]], [[0., 1, 0]])
    t[weak] = np.cross(normals[weak], other[weak])
    t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-12)
    w = np.where(np.sum(np.cross(normals, t) * b, axis=1) < 0, -1., 1.)
    return np.column_stack((t, w))


def primitive(doc, blob, mesh, material, origin=(0., 0., 0.), tag=None):
    """One triangle primitive of `mesh`, its positions relative to `origin` (the node it hangs under). UVs are
    written only for a material that reads a texture, tangents only for one that reads a normal map. `tag` marks a
    rotor's blades for the flight rigs' shutter: TEXCOORD_1 (2 x channel + 3, -1) on every point (rotor_spin.js)."""
    n = mesh.n / np.maximum(np.linalg.norm(mesh.n, axis=1, keepdims=True), 1e-12)
    n[np.linalg.norm(mesh.n, axis=1) < 1e-12] = (0, 1, 0)
    textured, bumped = _samples(doc["materials"][material])
    wide = len(mesh.p) > 65535
    attributes = {"POSITION": _add(doc, blob, (mesh.p - np.asarray(origin, float)).astype(np.float32), "VEC3", 5126, 34962,
                                   bounds=True),
                  "NORMAL": _add(doc, blob, n.astype(np.float32), "VEC3", 5126, 34962)}
    if bumped:
        attributes["TANGENT"] = _add(doc, blob, tangents(mesh, n).astype(np.float32), "VEC4", 5126, 34962)
    if textured:
        attributes["TEXCOORD_0"] = _add(doc, blob, mesh.uv.astype(np.float32), "VEC2", 5126, 34962)
    if tag is not None:
        if not textured:
            raise ValueError("a tagged surface needs its first UV set")
        attributes["TEXCOORD_1"] = _add(doc, blob, np.tile(np.float32([tag, -1]), (len(mesh.p), 1)), "VEC2", 5126, 34962)
    return {"attributes": attributes,
            "indices": _add(doc, blob, mesh.f.reshape(-1).astype(np.uint32 if wide else np.uint16), "SCALAR",
                            5125 if wide else 5123, 34963),
            "material": material, "mode": 4}


SWEEP_SCALE = 1e-6        # how small the file parks each sweep: thumbnails and still viewers never show one


def sweep_primitives(doc, blob, material):
    """The parked sweep of each rotor, in layout order: one annulus (points, normals, colours, faces) shared by all
    eighteen, and each its own TEXCOORD_1, its channel's tag plus where each point lies behind the nearer blade as a
    point on a circle of .45 about (tag, 1), from which the flight rigs read the angle back (rotor_spin.js)."""
    points, faces = G.sweep_disc()
    centre, share = G.sweep_profile(1)
    mirrored, mirrored_share = G.sweep_profile(-1)
    if not np.allclose(share, mirrored_share, atol=1e-9):
        raise ValueError("blades turning either way must cover the same share of a circle")
    shared = {"POSITION": _add(doc, blob, points.astype(np.float32), "VEC3", 5126, 34962, bounds=True),
              "NORMAL": _add(doc, blob, np.tile(np.float32([0, 1, 0]), (len(points), 1)), "VEC3", 5126, 34962),
              "TEXCOORD_0": _add(doc, blob, np.zeros((len(points), 2), np.float32), "VEC2", 5126, 34962),
              "COLOR_0": _add(doc, blob, G.sweep_colours(share).astype(np.float32), "VEC4", 5126, 34962)}
    indices = _add(doc, blob, faces.reshape(-1).astype(np.uint16), "SCALAR", 5123, 34963)
    sweeps = []
    for channel, rotor in enumerate(G.rotor_layout()):
        phase = G.sweep_phase(rotor["turn"], math.radians(rotor["azimuth_deg"]), points,
                              centre if rotor["turn"] > 0 else mirrored)
        tag = 2 * channel + 3
        uv = np.column_stack((tag + .45 * np.cos(phase), 1 + .45 * np.sin(phase))).astype(np.float32)
        sweeps.append({"attributes": dict(shared, TEXCOORD_1=_add(doc, blob, uv, "VEC2", 5126, 34962)),
                       "indices": indices, "material": material, "mode": 4})
    return sweeps, len(faces)


def merge(doc, blob, other, other_blob):
    """Append another document's scene (nodes, meshes, materials, textures, buffer) to this one; returns the indices
    its root nodes now have. Data is copied byte for byte."""
    blob.extend(b"\0" * (-len(blob) % 4))
    shift = len(blob)
    blob.extend(other_blob)
    base = {key: len(doc.setdefault(key, [])) for key in ("bufferViews", "accessors", "images", "samplers", "textures",
                                                          "materials", "meshes", "nodes")}
    for view in other.get("bufferViews", []):
        doc["bufferViews"].append(dict(view, buffer=0, byteOffset=view.get("byteOffset", 0) + shift))
    for accessor in other.get("accessors", []):
        doc["accessors"].append(dict(accessor, bufferView=accessor["bufferView"] + base["bufferViews"]))
    for image in other.get("images", []):
        doc["images"].append(dict(image, bufferView=image["bufferView"] + base["bufferViews"]))
    doc["samplers"].extend(dict(s) for s in other.get("samplers", []))
    for texture in other.get("textures", []):
        doc["textures"].append(dict(texture, source=texture["source"] + base["images"],
                                    **({"sampler": texture["sampler"] + base["samplers"]} if "sampler" in texture else {})))

    def retexture(value):
        if isinstance(value, dict):
            return {k: (v + base["textures"] if k == "index" and isinstance(v, int) else retexture(v)) for k, v in value.items()}
        if isinstance(value, list):
            return [retexture(v) for v in value]
        return value
    doc["materials"].extend(retexture(m) for m in other.get("materials", []))
    for mesh in other.get("meshes", []):
        primitives = []
        for p in mesh["primitives"]:
            p = dict(p, attributes={k: v + base["accessors"] for k, v in p["attributes"].items()})
            if "indices" in p:
                p["indices"] += base["accessors"]
            if "material" in p:
                p["material"] += base["materials"]
            primitives.append(p)
        doc["meshes"].append(dict(mesh, primitives=primitives))
    for node in other.get("nodes", []):
        node = dict(node)
        if "mesh" in node:
            node["mesh"] += base["meshes"]
        if "children" in node:
            node["children"] = [c + base["nodes"] for c in node["children"]]
        doc["nodes"].append(node)
    return [r + base["nodes"] for r in other["scenes"][other.get("scene", 0)]["nodes"]]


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


def _positions(doc, blob, accessor):
    a = doc["accessors"][accessor]
    view = doc["bufferViews"][a["bufferView"]]
    start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    return np.frombuffer(bytes(blob[start:start + a["count"] * 12]), dtype="<f4").reshape(-1, 3).astype(float)


def measure(doc, blob):
    """The box of everything drawn, at rest, in the scene frame (people folded as the file has them)."""
    worlds, _ = world_matrices(doc)
    lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
    for i, node in enumerate(doc["nodes"]):
        if "mesh" not in node or i not in worlds:
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            points = _positions(doc, blob, p["attributes"]["POSITION"]) @ worlds[i][:3, :3].T + worlds[i][:3, 3]
            lo, hi = np.minimum(lo, points.min(axis=0)), np.maximum(hi, points.max(axis=0))
    return lo, hi


# ---- the people (python_venv) -------------------------------------------------------------------------------------
def seat_cast(output=None):
    """Seat the pilot and the passenger, figures of the cast at full size, on the two seats and write them, with the
    cabin's seat and occupant nodes, to source/cabin_people.glb. Needs open3d (python_venv)."""
    import cabin_people
    output = Path(output or AIRCRAFT / PEOPLE)
    doc = {"asset": {"version": "2.0", "generator": VERSION + "_people"}, "scene": 0, "scenes": [{"nodes": [0]}],
           "nodes": [{"name": "AeroDT_Cabin", "children": [1, 2, 3],
                      "extras": {"generator": "build_volocity_airframe.py", "visual_only": True}}],
           "meshes": [], "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}]}
    for name, role, z in (("Cabin_pilot", "pilot_seat", -G.SEAT_Z), ("Cabin_passenger_01", "passenger_seat", G.SEAT_Z)):
        doc["nodes"].append({"name": name, "translation": [G.SEAT_X, G.FLOOR_Y, z], "extras": {"cabin_role": role}})
    doc["nodes"].append({"name": "Cabin_occupant_01", "translation": [G.SEAT_X, G.FLOOR_Y, G.SEAT_Z], "scale": [HIDDEN] * 3,
                         "extras": {"illustration_only": True}})
    profile = {"occupant_nodes": ["Cabin_occupant_01"], "occupant_default_scale": HIDDEN}
    blob = bytearray()
    record = cabin_people.seat_people(doc, blob, profile, unit=1.0, seat_m=G.SEAT_M, reach_m=G.REACH_M,
                                      passengers=CAST["passengers"], pilot=CAST["pilot"], pilot_seat="Cabin_pilot",
                                      tag="VOLOCITY", tool="project_support/tools/visual_assets/cabin_people.py")
    doc["extras"] = {"cabin_people": record}
    output.parent.mkdir(parents=True, exist_ok=True)
    write_glb(output, doc, blob)
    return record


def eyes(doc, blob):
    """Where each occupant's eyes are, from the figure itself: {occupant node: [x, y, z]} in the scene frame (the
    folded scale undone)."""
    worlds, parents = world_matrices(doc)
    out = {}
    for i, node in enumerate(doc["nodes"]):
        if not node.get("name", "").endswith("_figure"):
            continue
        seat = parents[i]
        frame = node_matrix(doc["nodes"][seat])
        frame[:3, :3] /= HIDDEN                                       # as the page shows it
        world = worlds[parents[seat]] @ frame @ node_matrix(node)
        points = _positions(doc, blob, doc["meshes"][node["mesh"]]["primitives"][0]["attributes"]["POSITION"])
        points = points @ world[:3, :3].T + world[:3, 3]
        top = points[:, 1].max()
        head = points[points[:, 1] > top - .22]
        out[doc["nodes"][seat]["name"]] = [round(float(head[:, 0].max()) - .035, 4), round(float(top) - .115, 4),
                                           round(float(np.median(head[:, 2])), 4)]
    return out


# ---- the records the asset keeps -------------------------------------------------------------------------------------
def cockpit_profile(eye_of):
    """The cockpit record: the pilot's and the passenger's eyes, the instrument screens, the seats and occupants, the
    doors and the way aboard. Coordinates are the file's (metres, the scene frame)."""
    pilot, passenger = eye_of["Cabin_occupant_pilot"], eye_of["Cabin_occupant_01"]
    door_x = (G.DOOR[0] + G.DOOR[1]) / 2
    side = float(G.skin_z(door_x, (G.DOOR[2] + G.DOOR[3]) / 2))
    return {
        "schema_version": 1,
        "viewpoints": [{"id": "seat_01", "label": "승객석", "eye": passenger, "occupant_node": "Cabin_occupant_01"}],
        "occupant_nodes": ["Cabin_occupant_01"],
        "occupant_default_scale": HIDDEN,
        "eye": pilot, "forward": [1, 0, 0], "up": [0, 1, 0],
        "passenger_seats": 1,
        "screens": G.screens(),
        "interior": f"{OUTPUT}: AeroDT_Cabin; drawn round seated people of the cast at full size, not certified dimensions",
        "coordinate_frame": "flight_glb_scene_before_display_scale",
        "seat_nodes": ["Cabin_passenger_01"],
        "pilot_seat_node": "Cabin_pilot",
        "pilot_node": "Cabin_occupant_pilot",
        "ground_door": {
            "boarding_access": "exterior_only",
            "nodes": {"right": "Ground_door_right", "left": "Ground_door_left"},
            "forward_m": round(door_x, 4), "right_m": round(side, 4), "height_m": G.DOOR[2], "open_deg": 75,
            "purpose": "illustrative front-hinged cabin door either side (pilot to port, passenger to starboard); not manufacturer geometry",
            "cabin_path": {"floor_height_m": G.FLOOR_Y, "seat_approaches_m": [[G.SEAT_X, G.SEAT_Z]]},
        },
    }


def rotor_records():
    """flight_visual.rotors: every rotor turns about its own +Y; nothing tilts. Each names its blades and its parked
    sweep and has its own exposure channel, in layout order (the package's rotor order)."""
    nodes = [{"name": r["node"], "turn": r["turn"], "axis": "y", "blade_node": r["node"] + "_blades",
              "blur_node": r["node"] + "_motion_blur", "exposure_channel": k} for k, r in enumerate(G.rotor_layout())]
    return {"axis": "y", "nodes": nodes, "tilt": {"axis": "z", "sign": -1, "frame": "parent", "nodes": []},
            "exposure": {"blades": G.BLADES, "shutter_s": G.SWEEP_SHUTTER_S,
                         "note": "The sweeps are drawn for this camera exposure: each blade smears over about 58 degrees "
                                 "at the hover's 870 rpm. A rig turns a rotor's blades at a legible rate and widens its "
                                 "sweep with its own speed (rotor_spin.js rotorExposure)."},
            "turn_sign": "1 turns the way a right hand turns about +Y, which reads counter-clockwise from above; -1 is clockwise.",
            "layout": "twelve on the outer ring at 15 + 30k degrees from the nose toward starboard, six on the inner ring at "
                      "30 + 60k degrees; neighbours turn opposite ways round each ring, as do left and right mirror images; "
                      "the same layout as volocity_spec.json rotors"}


# ---- building ---------------------------------------------------------------------------------------------------
def build(output, far=False, people=None):
    """Write the flown model (or, with `far`, the exterior alone at low detail); returns the build record."""
    people = Path(people or AIRCRAFT / PEOPLE)
    doc = {"asset": {"version": "2.0", "generator": VERSION + ("_far" if far else "")}, "scene": 0,
           "scenes": [{"name": "VoloCity", "nodes": [0]}], "nodes": [{"name": "Flight_ground_datum", "children": []}],
           "meshes": [], "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}],
           "extras": {"volocity_airframe": VERSION + ("_far" if far else "")}}
    blob = bytearray()
    parts = exterior(FAR_DETAIL if far else 1.0, interior=not far)
    seats = {} if far else G.seat()
    keys = {m for by in parts.values() for m in by} | set(seats) | (set() if far else {"sweep"})
    index = materials(doc, blob, keys, far=far)
    root = doc["nodes"][0]

    def material_of(key):
        return index["palette"] if far else index[key]

    def palette(mesh, key):
        if not far:
            return mesh
        u = (FAR_PALETTE.index(key) + .5) / PALETTE_WIDTH
        return Mesh(mesh.p, mesh.n, np.tile([u, .5], (len(mesh.p), 1)), mesh.f)

    def node(name, by_material, origin=(0., 0., 0.), **more):
        if far:
            joined = Mesh.join([palette(mesh, key) for key, mesh in sorted(by_material.items())])
            prims = [primitive(doc, blob, joined, material_of(None), origin)]
        else:
            prims = [primitive(doc, blob, mesh, material_of(key), origin) for key, mesh in sorted(by_material.items())]
        doc["meshes"].append({"name": name, "primitives": prims})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1, **more})
        root["children"].append(len(doc["nodes"]) - 1)
        return len(doc["nodes"]) - 1

    def child(parent, name, primitives, **more):
        doc["meshes"].append({"name": name, "primitives": primitives})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1, **more})
        doc["nodes"][parent].setdefault("children", []).append(len(doc["nodes"]) - 1)

    triangles = {}
    node("AeroDTExport_volocity", parts["body"])
    triangles["AeroDTExport_volocity"] = sum(len(m.f) for m in parts["body"].values())
    # The flown model's rotor node holds the spinner; its blades and its parked sweep hang under it, so the flight
    # rigs can dissolve one into the other (rotor_spin.js). Far away each rotor stays one solid piece.
    sweeps, sweep_faces = ([], 0) if far else sweep_primitives(doc, blob, index["sweep"])
    for channel, rotor in enumerate(G.rotor_layout()):
        hub = [float(v) for v in rotor["hub"]]
        by_material = parts[rotor["node"]]
        if far:
            node(rotor["node"], by_material, hub, translation=hub)
        else:
            spin = node(rotor["node"], {k: m for k, m in by_material.items() if k != "carbon"}, hub, translation=hub)
            child(spin, rotor["node"] + "_blades", [primitive(doc, blob, by_material["carbon"], index["carbon"], hub,
                                                              tag=2 * channel + 3)])
            child(spin, rotor["node"] + "_motion_blur", [sweeps[channel]], scale=[SWEEP_SCALE] * 3)
        triangles[rotor["node"]] = sum(len(m.f) for m in by_material.values())
    record = {"version": VERSION, "tool": TOOL, "geometry": "project_support/tools/visual_assets/volocity_airframe_geometry.py"}
    if not far:
        record["sweeps"] = {"count": len(sweeps), "triangles_each": int(sweep_faces), "parked_scale": SWEEP_SCALE,
                            "shutter_s": G.SWEEP_SHUTTER_S}
    if not far:
        for side, name in ((1, "Ground_door_right"), (-1, "Ground_door_left")):
            hinge = [round(float(v), 6) for v in G.door_hinge(side)]
            node(name, parts["door_" + ("right" if side > 0 else "left")], hinge, translation=hinge)
            triangles[name] = sum(len(m.f) for m in parts["door_" + ("right" if side > 0 else "left")].values())
        other, other_blob = read_glb(people)
        cabin = merge(doc, blob, other, other_blob)
        root["children"].extend(cabin)
        named = {n.get("name"): i for i, n in enumerate(doc["nodes"])}
        for seat_name in ("Cabin_pilot", "Cabin_passenger_01"):
            doc["meshes"].append({"name": seat_name + "_upholstery",
                                  "primitives": [primitive(doc, blob, mesh, index[key]) for key, mesh in sorted(seats.items())]})
            doc["nodes"].append({"name": seat_name + "_upholstery", "mesh": len(doc["meshes"]) - 1})
            doc["nodes"][named[seat_name]].setdefault("children", []).append(len(doc["nodes"]) - 1)
        record["people"] = {"path": PEOPLE, "sha256": hashlib.sha256(people.read_bytes()).hexdigest(),
                            **other.get("extras", {}).get("cabin_people", {})}
        record["eyes"] = eyes(doc, blob)
        from bake_cockpit_footwell import bake
        bake(doc, blob, "volocity", cockpit_profile(record["eyes"]))
    doc["buffers"] = [{"byteLength": len(blob)}]
    lo, hi = measure(doc, blob)
    output = Path(output)
    write_glb(output, doc, blob)
    record.update(exterior_triangles=int(sum(triangles.values())), triangles_by_node=triangles,
                  box_min_m=[round(float(v), 4) for v in lo], box_max_m=[round(float(v), 4) for v in hi],
                  materials=len(doc["materials"]), primitives=sum(len(m["primitives"]) for m in doc["meshes"]))
    return record


def preview(path):
    """The exterior alone in the scene frame: one node per part, nothing rigged."""
    doc = {"asset": {"version": "2.0", "generator": VERSION + "_preview"}, "scene": 0, "scenes": [{"nodes": []}], "nodes": [],
           "meshes": [], "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}]}
    blob = bytearray()
    parts = exterior()
    index = materials(doc, blob, {m for by in parts.values() for m in by} | set(G.seat()))
    for name, by_material in sorted(parts.items()):
        doc["meshes"].append({"name": name, "primitives": [primitive(doc, blob, mesh, index[m]) for m, mesh in sorted(by_material.items())]})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1})
        doc["scenes"][0]["nodes"].append(len(doc["nodes"]) - 1)
    doc["buffers"] = [{"byteLength": len(blob)}]
    write_glb(path, doc, blob)
    return {name: {m: int(len(mesh.f)) for m, mesh in by.items()} for name, by in parts.items()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("step", nargs="?", choices=("people",))
    parser.add_argument("--preview", type=Path)
    parser.add_argument("--far", action="store_true")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.step == "people":
        print(json.dumps(seat_cast(args.output), indent=1))
    elif args.preview:
        report = preview(args.preview)
        print(json.dumps({"triangles": sum(sum(v.values()) for v in report.values())}, indent=1))
    else:
        out = args.output or AIRCRAFT / (FAR_OUTPUT if args.far else OUTPUT)
        record = build(out, far=args.far)
        record.update(path=str(out), bytes=out.stat().st_size, sha256=hashlib.sha256(out.read_bytes()).hexdigest())
        print(json.dumps({k: v for k, v in record.items() if k != "triangles_by_node"}, indent=1, ensure_ascii=False))
