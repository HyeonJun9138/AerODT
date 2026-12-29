"""Build the Volocopter VoloCity display airframe at its published size (2026-12-14, joints and cabin 2026-12-29).

There is no acquired model behind it. The published dimensions of the 2019 design release and everything the flight model
shares are in volocity_airframe_geometry.py, which also draws the rotor blades and their sweeps; the fixed airframe with its
joints, the doors, the cabin, the seats and one rotor head are modelled in Blender on those numbers
(blender/volocity_parts.py); the instrument panel, the side-stick and the thrust lever are the shared cockpit module's
(cockpit_module.py); the two people aboard are the cast's own figures (cabin_people.py) at full size.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P blender/volocity_parts.py -- near    # source/parts.glb
    blender -b -t 1 --factory-startup --python-exit-code 1 -P blender/volocity_parts.py -- far     # source/parts_far.glb
    python build_volocity_airframe.py panel              # VoloCity's share of the cockpit module: source/cockpit_panel.glb
    python build_volocity_airframe.py people             # in python_venv: the figures' shading needs open3d.
                                                         # Seats the cast and writes source/cabin_people.glb
    python build_volocity_airframe.py                    # the flown model (in web_venv, where the tests run)
    python build_volocity_airframe.py --far              # the exterior alone at low detail, for far aircraft

publish_volocity_airframe.py runs the last two and records them in asset.json. The four files under source/ are pinned (a
folder the Library's index does not list), so the models are built and checked in web_venv alone, without Blender: the
same inputs give the same bytes there.

Nodes of the flown model: Flight_ground_datum (the ground below the rim centre) holds AeroDTExport_volocity (all that
is fixed, one primitive per finish), AeroDT_Rotor_01..18 (each turns about its own +Y: motor bell, blade clamp and cap;
under it AeroDT_Rotor_nn_blades, tagged for the flight rigs' shutter, and AeroDT_Rotor_nn_motion_blur, its sweep, parked at
a millionth of its size), Ground_door_right and Ground_door_left (each turns about its own +Y at the door's front edge)
and AeroDT_Cabin (the seats, the panel and the people). The stick and the lever hang under the pilot's figure: they are
seen with him, and from his own seat the page draws its moving ones. The far model keeps each rotor one solid piece.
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

import volocity_airframe_geometry as G
from volocity_airframe_geometry import Mesh
from volocity_airframe_parts import finish
from split_rotor_nodes import read_glb, write_glb

VERSION = "volocity_airframe_20261229"
TOOL = "tools/visual_assets/build_volocity_airframe.py"
AIRCRAFT = Path(__file__).resolve().parents[2] / "models/visual_assets/aircraft/civilian/volocity"
PEOPLE = "source/cabin_people.glb"
PARTS, FAR_PARTS, PANEL = "source/parts.glb", "source/parts_far.glb", "source/cockpit_panel.glb"
BODY = "AeroDTExport_volocity"
OUTPUT = "flight_volocity_batched_model.glb"
FAR_OUTPUT = "flight_volocity_exterior_lod_model.glb"
FAR_DETAIL = .40
HIDDEN = .0001                                  # occupants are folded to this scale until the page shows them
CAST = {"pilot": "aerodt_pilot_01", "passengers": ("aerodt_person_06",)}
FLAKE_PER_M = 1 / .035
PEEL_PER_M = 1 / .45
SEED = 20261214


# ---- the modelled parts, by node and finish ---------------------------------------------------------------------------
def _read(doc, blob, index):
    """An accessor as floats, normalised integers brought to 0..1."""
    a = doc["accessors"][index]
    view = doc["bufferViews"][a["bufferView"]]
    dtype = np.dtype({5126: "<f4", 5121: "u1", 5123: "<u2", 5125: "<u4"}[a["componentType"]])
    wide = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
    start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    step = view.get("byteStride") or dtype.itemsize * wide
    out = np.ndarray((a["count"], wide), dtype, bytes(blob), start, (step, dtype.itemsize)).copy()
    return out.astype(float) / np.iinfo(dtype).max if a.get("normalized") else out


def parts(path):
    """{node: {finish key: Mesh}} of a file blender/volocity_parts.py wrote. Each mesh carries `c`, its linear colour: the
    finish's tint times the baked occlusion."""
    doc, blob = read_glb(path)
    nodes: dict[str, dict[str, list]] = {}
    for node in sorted((n for n in doc["nodes"] if "mesh" in n), key=lambda n: n["name"]):
        if any(k in node for k in ("translation", "rotation", "scale", "matrix")):
            raise ValueError(node["name"] + ": parts are modelled in place")
        home = nodes.setdefault(node["name"].partition("__")[0], {})
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            key, tint = finish(doc["materials"][p["material"]]["name"])
            at = {k: _read(doc, blob, v).astype(float) for k, v in p["attributes"].items()}
            shade = at["COLOR_0"][:, :1] if "COLOR_0" in at else np.ones((len(at["POSITION"]), 1))
            mesh = Mesh(at["POSITION"], at["NORMAL"], at["TEXCOORD_0"], _read(doc, blob, p["indices"]).astype(int))
            mesh.c = shade * np.asarray(tint)
            home.setdefault(key, []).append(mesh)
    return {node: {key: joined(meshes) for key, meshes in sorted(by.items())} for node, by in nodes.items()}


def joined(meshes):
    out = Mesh.join(meshes)
    out.c = np.vstack([m.c for m in meshes])
    return out


def turned(mesh, azimuth):
    """A rotor's mesh, drawn with its blades along x, with them along `azimuth` (radians from +X toward +Z)."""
    c, s = math.cos(azimuth), math.sin(azimuth)
    out = mesh.moved(np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]]))
    out.c = mesh.c
    return out


def painted_blades(turn, azimuth, detail=1.0):
    """The two blades of a rotor with their colours: carbon, the light band at the tip and the metal leading edge."""
    skin = G.blades(turn, azimuth, detail)
    reach = lambda m: np.hypot(m.p[:, 0], m.p[:, 2])                                              # noqa: E731
    inner, tip = G.split(skin, reach(skin) - (G.ROTOR_RADIUS - G.BLADE_TIP))
    root, outer = G.split(inner, reach(inner) - G.BLADE_STRIP[0])
    pieces = [(tip, "tip"), (root, "carbon")]
    # the metal strip: a band of even width behind the leading edge, whose line is read off the blade's own stations
    radial = np.array([math.cos(azimuth), math.sin(azimuth)])
    ahead = turn * np.array([radial[1], -radial[0]])
    along, lead = (lambda m: np.abs(m.p[:, [0, 2]] @ radial)), (lambda m: m.p[:, [0, 2]] @ ahead * np.sign(m.p[:, [0, 2]] @ radial))
    station = np.round(along(skin), 4)
    edge = [(r, lead(skin)[station == r].max()) for r in np.unique(station)]
    strip, rest = G.split(outer, np.interp(along(outer), *zip(*edge)) - G.BLADE_STRIP_WIDTH - lead(outer))
    pieces += [(strip, "strip"), (rest, "carbon")]
    for mesh, tone in pieces:
        mesh.c = np.tile(G.BLADE_TONES[tone], (len(mesh.p), 1))
    return joined([m for m, _ in pieces if len(m.f)])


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


LIGHTS = {"light_red": (1., .05, .035), "light_green": (.04, .90, .22), "light_white": (.95, .93, .87)}
LENSES = 4                # places in their picture, a power of two
FAR_TINTS = {"white": (.80, .815, .825), "black": (.018, .020, .024), "glass": (.020, .028, .038), "metal": (1., 1., 1.),
             "carbon": (1., 1., 1.)}


def far_lamps(by_finish):
    """The flown model's position lights as few-sided lenses of the same places, sizes and colours, one mesh."""
    out = []
    for name, colour in LIGHTS.items():
        mesh = by_finish[name]
        left = mesh.p[np.unique(mesh.f)]
        while len(left):
            here = np.linalg.norm(left - left[0], axis=1) < .2
            lo, hi = left[here].min(axis=0), left[here].max(axis=0)
            lens = G.lens((lo + hi) / 2, 1., np.maximum((hi - lo) / 2, .012), segments=6)
            lens.c = np.tile(np.asarray(colour, float), (len(lens.p), 1))
            out.append(lens)
            left = left[~here]
    return joined(out)


def materials(doc, blob, keys, far=False, grain=None):
    """Add the materials `keys` names; returns {key: material index}. `grain` is the cockpit module's leather normal map."""
    if far:
        doc["materials"].append({"name": "VoloCity | Far paint", "pbrMetallicRoughness": {"metallicFactor": .1, "roughnessFactor": .30}})
        # The position lights shine of themselves: at night they are all there is to see of a far aircraft.
        doc["materials"].append({"name": "VoloCity | Position lights", "pbrMetallicRoughness": {},
                                 "extensions": {"KHR_materials_unlit": {}}})
        return {"far": len(doc["materials"]) - 2, "light": len(doc["materials"]) - 1}
    maps = {}
    if keys & {"white", "black"}:
        pngs = relief_maps()
        maps = {key: _texture(doc, blob, pngs[key], "VoloCity_" + key + "_normal") for key in ("flake", "peel", "twill")}
    clearcoat = {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .015}}
    padded = {"normalTexture": _info(grain, 1 / .11, scale=.55)} if grain is not None else {}
    lamp = _texture(doc, blob, _png(np.array([[[round(255 * (1.055 * c ** (1 / 2.4) - .055)) for c in rgb]
                                               for rgb in (*LIGHTS.values(), (1., 1., 1.))]], np.uint8)), "VoloCity_lenses", clamp=True, nearest=True) \
        if "light" in keys else None
    definitions = {
        "white": lambda: _paint("VoloCity | Pearl white paint", (.80, .815, .825, 1), .08, .30, .26, maps),
        "black": lambda: _paint("VoloCity | Gloss black shell", (.018, .020, .024, 1), .30, .24, .45, maps),
        "glass": lambda: {"name": "VoloCity | Tinted glazing", "alphaMode": "BLEND", "doubleSided": False,
                          "pbrMetallicRoughness": {"baseColorFactor": [.016, .024, .034, .80], "metallicFactor": 0,
                                                   "roughnessFactor": .05}, "extensions": clearcoat},
        "glass_in": lambda: {"name": "VoloCity | Cabin-facing glazing", "alphaMode": "BLEND", "doubleSided": False,
                             "pbrMetallicRoughness": {"baseColorFactor": [.44, .54, .64, .14], "metallicFactor": 0,
                                                      "roughnessFactor": .26}},
        # One draw for every metal, one for every soft and one for every hard cabin surface: COLOR_0 tells them apart.
        "metal": lambda: _plain("VoloCity | Metal fittings", (1, 1, 1), .85, .34),
        "soft": lambda: _plain("VoloCity | Cabin lining and seals", (1, 1, 1), 0, .85),
        "hard": lambda: _plain("VoloCity | Cabin mouldings", (1, 1, 1), 0, .46),
        "leather": lambda: _plain("VoloCity | Seat upholstery", (1, 1, 1), 0, .60, **padded),
        # Blended so the flight rigs can dissolve a turning blade into its sweep; at rest it is drawn whole.
        "carbon": lambda: {"name": "VoloCity | Carbon rotor blade", "alphaMode": "BLEND",
                           "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0, "roughnessFactor": .38},
                           "normalTexture": _info(maps["twill"], 90.0, scale=.5) if maps else None,
                           "extensions": {"KHR_materials_clearcoat": {"clearcoatFactor": 1.0, "clearcoatRoughnessFactor": .10}}},
        "light": lambda: {"name": "VoloCity | Position lights", "emissiveFactor": [.95, .95, .95], "emissiveTexture": {"index": lamp},
                          "pbrMetallicRoughness": {"baseColorTexture": {"index": lamp}, "metallicFactor": 0, "roughnessFactor": .15}},
        # The parked rotor sweeps: colour and coverage come from each point's COLOR_0 (geometry: sweep_colours).
        "sweep": lambda: {"name": "VoloCity | Rotor sweep", "alphaMode": "BLEND", "doubleSided": True,
                          "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0,
                                                   "roughnessFactor": .65}},
    }
    index = {}
    for key in [k for k in definitions if k in keys]:
        material = definitions[key]()
        if material.get("normalTexture") is None:
            material.pop("normalTexture", None)
        index[key] = len(doc["materials"])
        doc["materials"].append(material)
    return index


def extensions_used(doc):
    """Every extension a material or one of its textures names, for the file's extensionsUsed."""
    used = set()

    def walk(value):
        if isinstance(value, dict):
            used.update(value.get("extensions", {}))
            for v in value.values():
                walk(v)
    for material in doc["materials"]:
        walk(material)
    if used:
        doc["extensionsUsed"] = sorted(used)


# ---- writing ----------------------------------------------------------------------------------------------------
def _add(doc, blob, array, kind, component, target=None, bounds=False, normalized=False):
    array = np.ascontiguousarray(array)
    blob.extend(b"\0" * (-len(blob) % 4))
    view = {"buffer": 0, "byteOffset": len(blob), "byteLength": int(array.nbytes)}
    if target:
        view["target"] = target
    doc["bufferViews"].append(view)
    blob.extend(array.tobytes())
    accessor = {"bufferView": len(doc["bufferViews"]) - 1, "componentType": component, "count": int(len(array)), "type": kind}
    if normalized:
        accessor["normalized"] = True
    if bounds:
        accessor["min"] = [float(v) for v in array.min(axis=0)]
        accessor["max"] = [float(v) for v in array.max(axis=0)]
    doc["accessors"].append(accessor)
    return len(doc["accessors"]) - 1


def primitive(doc, blob, mesh, material, origin=(0., 0., 0.), colour=False):
    """One triangle primitive of `mesh`, its positions relative to `origin` (the node it hangs under). UVs are written only
    for a material that reads a texture, COLOR_0 (the finish's tint and the baked occlusion) with `colour`. No tangents:
    the grain of paint and leather has no direction and a renderer takes them from the UVs."""
    n = mesh.n / np.maximum(np.linalg.norm(mesh.n, axis=1, keepdims=True), 1e-12)
    n[np.linalg.norm(mesh.n, axis=1) < 1e-12] = (0, 1, 0)
    wide = len(mesh.p) > 65535
    attributes = {"POSITION": _add(doc, blob, (mesh.p - np.asarray(origin, float)).astype(np.float32), "VEC3", 5126, 34962,
                                   bounds=True),
                  "NORMAL": _add(doc, blob, n.astype(np.float32), "VEC3", 5126, 34962)}
    if "Texture" in json.dumps(doc["materials"][material]):
        attributes["TEXCOORD_0"] = _add(doc, blob, mesh.uv.astype(np.float32), "VEC2", 5126, 34962)
    if colour:
        rgba = np.column_stack((np.clip(mesh.c, 0, 1), np.ones(len(mesh.p))))
        attributes["COLOR_0"] = _add(doc, blob, np.round(rgba * 65535).astype(np.uint16), "VEC4", 5123, 34962, normalized=True)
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
    from fit_cockpit_module import GRIP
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
                                      passengers=CAST["passengers"], tag="VOLOCITY", tool="tools/visual_assets/cabin_people.py")
    # the pilot with a hand closed on either control: the middles of the two grips from his seat (fit_cockpit_module.GRIP)
    seat = np.array([G.SEAT_X, G.FLOOR_Y, -G.SEAT_Z])
    grips = {name: np.asarray(at) - seat + GRIP[name] for name, at in (("stick", G.STICK), ("throttle", G.THROTTLE))}
    figure = cabin_people.seated(CAST["pilot"], G.SEAT_M, G.REACH_M, grips=grips)
    node = cabin_people.PILOT_NODE
    doc["nodes"].append({"name": node + "_figure", "scale": [1.0] * 3,
                         "mesh": cabin_people._mesh(doc, blob, node.replace("Cabin_", "VOLOCITY_"), figure, 1.0, 0.0)})
    doc["nodes"].append({"name": node, "translation": [G.SEAT_X, G.FLOOR_Y, -G.SEAT_Z], "scale": [HIDDEN] * 3,
                         "children": [len(doc["nodes"]) - 1], "extras": {"illustration_only": True}})
    doc["nodes"][0]["children"].append(len(doc["nodes"]) - 1)
    doc["buffers"] = [{"byteLength": len(blob)}]
    record["pilot"] = {"node": node, "figure": CAST["pilot"], "triangles": len(figure["faces"]),
                       "grips_m": {name: [round(float(v), 4) for v in at] for name, at in grips.items()}}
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


# ---- the shared instrument panel ----------------------------------------------------------------------------------------
PANEL_REACH = -.17        # module metres: nothing of the panel is nearer the seat; the KP-2A's side consoles and pedals are
PEDESTAL_FOOT = -.65


def fit_panel(output=None):
    """VoloCity's share of the shared cockpit module (cockpit_module.py), in the module's metres about the middle display:
    the panel without the KP-2A's side consoles and pedals, for which this two-seat cabin has its own console and armrests;
    the pedestal under it lengthened to this floor; and the side-stick and the thrust lever, each about its own pivot."""
    import cockpit_module as module
    groups, images, record = module.load()
    images = module.pictures(tilt=False)                              # fixed rotors: no TILT key on this panel
    doc = {"asset": {"version": "2.0", "generator": VERSION + "_panel"}, "scene": 0, "scenes": [{"nodes": []}], "nodes": [],
           "meshes": [], "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}],
           "extras": {"cockpit_module": {"version": record["version"], "tool": record["tool"],
                                         "module_sha256": record["sha256"]}}}
    blob = bytearray()
    index = module.add_materials(doc, blob, images)

    def put(name, columns):
        prims = []
        for kind in ("hard", "soft", "glass"):
            if kind not in columns or not len(columns[kind]["faces"]):
                continue
            c = columns[kind]
            used, faces = np.unique(c["faces"], return_inverse=True)
            at = {"POSITION": _add(doc, blob, c["POSITION"][used].astype(np.float32), "VEC3", 5126, 34962, bounds=True),
                  "NORMAL": _add(doc, blob, c["NORMAL"][used].astype(np.float32), "VEC3", 5126, 34962)}
            if kind != "glass":
                at["TANGENT"] = _add(doc, blob, c["TANGENT"][used].astype(np.float32), "VEC4", 5126, 34962)
                at["TEXCOORD_0"] = _add(doc, blob, c["TEXCOORD_0"][used].astype(np.float32), "VEC2", 5126, 34962)
                at["COLOR_0"] = _add(doc, blob, c["COLOR_0"][used].astype(np.uint8), "VEC4", 5121, 34962, normalized=True)
                # one minus the floods on the panel, for its light at night (seat_glass.js)
                at["COLOR_1"] = _add(doc, blob, c["COLOR_1"][used].astype(np.uint8), "VEC4", 5121, 34962, normalized=True)
            prims.append({"attributes": at, "indices": _add(doc, blob, faces.reshape(-1).astype(np.uint16), "SCALAR", 5123, 34963),
                          "material": index[kind], "mode": 4})
        doc["meshes"].append({"name": name, "primitives": prims})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1})
        doc["scenes"][0]["nodes"].append(len(doc["nodes"]) - 1)

    panel = {}
    for kind, c in groups["core"].items():
        _, weld = np.unique(np.round(c["POSITION"], 5), axis=0, return_inverse=True)
        tri = weld.reshape(-1)[c["faces"]]
        label = np.arange(tri.max() + 1)
        while True:                                                   # connected pieces, each kept or left whole
            low, new = label[tri].min(axis=1), label.copy()
            for k in range(3):
                np.minimum.at(new, tri[:, k], low)
            if (new == label).all():
                break
            label = new
        reach = np.full(len(label), -np.inf)
        np.maximum.at(reach, label[tri[:, 0]], c["POSITION"][c["faces"]][..., 0].max(axis=1))
        panel[kind] = dict(c, faces=c["faces"][reach[label[tri[:, 0]]] >= PANEL_REACH])
    pedestal = {kind: dict(c, POSITION=c["POSITION"].copy()) for kind, c in groups["pedestal"].items()}
    foot = pedestal["soft"]["POSITION"]
    foot[foot[:, 1] < PEDESTAL_FOOT, 1] = G.FLOOR_Y - G.PANEL_ORIGIN[1] + .002
    put("Cockpit_panel", module.join([panel, pedestal]))
    made = module.parts(module.HOME / "parts.glb")
    for name, (base, grip) in {"stick": ("stick_base", "stick_grip"), "lever": ("throttle_base", "throttle_grip")}.items():
        put("Cockpit_" + name, module.join([made[base], made[grip]]))
    output = Path(output or AIRCRAFT / PANEL)
    write_glb(output, doc, blob)
    return {"triangles": sum(doc["accessors"][p["indices"]]["count"] // 3 for m in doc["meshes"] for p in m["primitives"]),
            "bytes": output.stat().st_size, **doc["extras"]["cockpit_module"]}


def panel_record(extras):
    """cockpit.cockpit_module: which panel this is and where its glass, its working switches (cockpit_keys.js) and the module's
    file units lie in this cabin."""
    import cockpit_layout as L
    lower, standby = G.lower_displays()
    origin = [round(float(v), 5) for v in G.PANEL_ORIGIN]
    kp2a_nav = (2.3, 1.087, 0.)
    return {"version": extras["version"], "tool": extras["tool"], "module_sha256": extras["module_sha256"], "source": PANEL,
            "scale_m_per_unit": 1.0, "panel_origin": origin,
            "lower_display": lower, "standby_display": standby,
            "transplant": {"version": VERSION, "tool": TOOL, "scale": [L.M] * 3,
                           "translation": [round(o - L.M * n, 5) for o, n in zip(G.PANEL_ORIGIN, kp2a_nav)],
                           "left_out": "side consoles, pedals and overhead panel"},
            "note": "The shared panel at its own true size on the aircraft's centre line, on a pedestal and two wings that reach the "
                    "cabin's walls; the side-stick stands on the console between the seats, the thrust lever on the armrest "
                    "outboard of the pilot. Illustrative layout, not a certified cockpit."}


# ---- the records the asset keeps -------------------------------------------------------------------------------------
def cockpit_profile(eye_of, panel=None):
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
        "controls": {name: {"anchor": [round(v, 5) for v in at], "right": [0, 0, 1], "up": [0, 1, 0]}
                     for name, at in (("stick", G.STICK), ("throttle", G.THROTTLE))},
        **({"cockpit_module": panel_record(panel)} if panel else {}),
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
    source = AIRCRAFT / (FAR_PARTS if far else PARTS)
    doc = {"asset": {"version": "2.0", "generator": VERSION + ("_far" if far else "")}, "scene": 0,
           "scenes": [{"name": "VoloCity", "nodes": [0]}], "nodes": [{"name": "Flight_ground_datum", "children": []}],
           "meshes": [], "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}],
           "extras": {"volocity_airframe": VERSION + ("_far" if far else "")}}
    blob = bytearray()
    shapes = parts(source)
    head, seat = shapes.pop("RotorHead"), shapes.pop("Seat", {})
    root = doc["nodes"][0]
    record = {"version": VERSION, "tool": TOOL, "geometry": "tools/visual_assets/volocity_airframe_geometry.py",
              "modelled": "tools/visual_assets/blender/volocity_parts.py",
              "parts": {"path": source.relative_to(AIRCRAFT).as_posix(), "sha256": hashlib.sha256(source.read_bytes()).hexdigest()}}
    triangles = {}

    def hang(parent, name, primitives, **more):
        doc["meshes"].append({"name": name, "primitives": primitives})
        doc["nodes"].append({"name": name, "mesh": len(doc["meshes"]) - 1, **more})
        doc["nodes"][parent].setdefault("children", []).append(len(doc["nodes"]) - 1)
        return len(doc["nodes"]) - 1

    if far:
        index = materials(doc, blob, set(), far=True)

        def plain(by_finish):
            """Everything of one node in one primitive: the far model's paint takes every colour from COLOR_0."""
            meshes = []
            for key, mesh in sorted(by_finish.items()):
                mesh.c = mesh.c * np.asarray(FAR_TINTS[key])
                meshes.append(mesh)
            return joined(meshes)
        body = plain(shapes[BODY])
        lamps = far_lamps(parts(AIRCRAFT / PARTS)[BODY])
        hang(0, BODY, [primitive(doc, blob, body, index["far"], colour=True), primitive(doc, blob, lamps, index["light"], colour=True)])
        triangles[BODY] = len(body.f) + len(lamps.f)
        rotor_head = plain(head)
        shared = {}
        for rotor in G.rotor_layout():
            a = math.radians(rotor["azimuth_deg"])
            key = (rotor["azimuth_deg"] % 180, rotor["turn"])           # half a turn on, two blades look the same
            if key not in shared:
                mesh = joined([turned(rotor_head, a), painted_blades(rotor["turn"], a, FAR_DETAIL)])
                shared[key] = primitive(doc, blob, mesh, index["far"], colour=True), len(mesh.f)
            hang(0, rotor["node"], [shared[key][0]], translation=[float(v) for v in rotor["hub"]])
            triangles[rotor["node"]] = shared[key][1]
    else:
        panel, panel_blob = read_glb(AIRCRAFT / PANEL)
        # the panel's materials first: the seats' leather borrows its grain
        images = len(doc.get("images", []))
        kept = merge(doc, blob, panel, panel_blob)
        grain = next(k for k, t in enumerate(doc["textures"]) if doc["images"][t["source"]]["name"] == "cockpit_soft_normal")
        assert images == 0
        keys = {k for by in (*shapes.values(), head, seat) for k in by}
        lamps = {k for k in keys if k.startswith("light_")}
        index = materials(doc, blob, keys - lamps | {"light", "carbon", "sweep"}, grain=grain)

        def finished(by_finish, origin=(0., 0., 0.)):
            """One primitive per finish; the three lenses are one, told apart by their place in a small picture."""
            by_finish = dict(by_finish)
            lenses = []
            for k, name in enumerate(LIGHTS):
                if name in by_finish:
                    mesh = by_finish.pop(name)
                    lens = Mesh(mesh.p, mesh.n, np.tile([(k + .5) / LENSES, .5], (len(mesh.p), 1)), mesh.f)
                    lens.c = mesh.c
                    lenses.append(lens)
            out = [primitive(doc, blob, mesh, index[key], origin, colour=not key.startswith("glass"))
                   for key, mesh in sorted(by_finish.items())]
            return out + ([primitive(doc, blob, joined(lenses), index["light"], origin)] if lenses else [])

        hang(0, BODY, finished(shapes[BODY]))
        triangles[BODY] = sum(len(m.f) for m in shapes[BODY].values())
        # The rotor node holds the head (one geometry, turned to each rotor's rest); its blades and its parked sweep hang
        # under it, so the flight rigs can dissolve one into the other (rotor_spin.js).
        sweeps, sweep_faces = sweep_primitives(doc, blob, index["sweep"])
        heads, blades = {}, {}
        for channel, rotor in enumerate(G.rotor_layout()):
            a, half = math.radians(rotor["azimuth_deg"]), rotor["azimuth_deg"] % 180
            if half not in heads:
                heads[half] = [primitive(doc, blob, turned(m, a), index[key], colour=True) for key, m in sorted(head.items())]
            if (half, rotor["turn"]) not in blades:
                mesh = painted_blades(rotor["turn"], a)
                blades[half, rotor["turn"]] = primitive(doc, blob, mesh, index["carbon"], colour=True), len(mesh.p), len(mesh.f)
            blade, points, faces = blades[half, rotor["turn"]]
            tag = _add(doc, blob, np.tile(np.float32([2 * channel + 3, -1]), (points, 1)), "VEC2", 5126, 34962)
            spin = hang(0, rotor["node"], heads[half], translation=[float(v) for v in rotor["hub"]])
            hang(spin, rotor["node"] + "_blades", [dict(blade, attributes=dict(blade["attributes"], TEXCOORD_1=tag))])
            hang(spin, rotor["node"] + "_motion_blur", [sweeps[channel]], scale=[SWEEP_SCALE] * 3)
            triangles[rotor["node"]] = sum(len(m.f) for m in head.values()) + faces
        record["sweeps"] = {"count": len(sweeps), "triangles_each": int(sweep_faces), "parked_scale": SWEEP_SCALE,
                            "shutter_s": G.SWEEP_SHUTTER_S}
        for side, name in ((1, "Ground_door_right"), (-1, "Ground_door_left")):
            hinge = [round(float(v), 6) for v in G.door_hinge(side)]
            hang(0, name, finished(shapes[name], hinge), translation=hinge)
            triangles[name] = sum(len(m.f) for m in shapes[name].values())
        people = Path(people or AIRCRAFT / PEOPLE)
        other, other_blob = read_glb(people)
        root["children"].extend(merge(doc, blob, other, other_blob))
        named = {n.get("name"): i for i, n in enumerate(doc["nodes"])}
        chair = finished(seat)
        for seat_name in ("Cabin_pilot", "Cabin_passenger_01"):
            hang(named[seat_name], seat_name + "_upholstery", chair)
        at = {doc["nodes"][k]["name"]: k for k in kept}
        doc["nodes"][at["Cockpit_panel"]]["translation"] = [float(v) for v in G.PANEL_ORIGIN]
        doc["nodes"][named["AeroDT_Cabin"]].setdefault("children", []).append(at["Cockpit_panel"])
        pilot = doc["nodes"][named["Cabin_occupant_pilot"]]
        for name, anchor in (("Cockpit_stick", G.STICK), ("Cockpit_lever", G.THROTTLE)):
            doc["nodes"][at[name]]["translation"] = [round(a - b, 6) for a, b in zip(anchor, pilot["translation"])]
            pilot.setdefault("children", []).append(at[name])
        record["people"] = {"path": PEOPLE, "sha256": hashlib.sha256(people.read_bytes()).hexdigest(),
                            **other.get("extras", {}).get("cabin_people", {})}
        record["panel"] = {"path": PANEL, "sha256": hashlib.sha256((AIRCRAFT / PANEL).read_bytes()).hexdigest(),
                           **panel["extras"]["cockpit_module"]}
        record["eyes"] = eyes(doc, blob)
        from bake_cockpit_footwell import bake
        bake(doc, blob, "volocity", cockpit_profile(record["eyes"], panel["extras"]["cockpit_module"]))
    extensions_used(doc)
    doc["buffers"] = [{"byteLength": len(blob)}]
    lo, hi = measure(doc, blob)
    output = Path(output)
    write_glb(output, doc, blob)
    record.update(exterior_triangles=int(sum(triangles.values())), triangles_by_node=triangles,
                  box_min_m=[round(float(v), 4) for v in lo], box_max_m=[round(float(v), 4) for v in hi],
                  materials=len(doc["materials"]), primitives=sum(len(m["primitives"]) for m in doc["meshes"]))
    return record


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("step", nargs="?", choices=("people", "panel"))
    parser.add_argument("--far", action="store_true")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.step == "people":
        print(json.dumps(seat_cast(args.output), indent=1))
    elif args.step == "panel":
        print(json.dumps(fit_panel(args.output), indent=1))
    else:
        out = args.output or AIRCRAFT / (FAR_OUTPUT if args.far else OUTPUT)
        record = build(out, far=args.far)
        record.update(path=str(out), bytes=out.stat().st_size, sha256=hashlib.sha256(out.read_bytes()).hexdigest())
        print(json.dumps({k: v for k, v in record.items() if k != "triangles_by_node"}, indent=1, ensure_ascii=False))
