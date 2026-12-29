"""Assemble and publish the four multirotor drones: C / 01, C / 02, U / 03 and H / 06.

    python build_multirotor_drones.py --assemble NAME PARTS.glb OUT.glb [--far]     one file, nothing published
    python build_multirotor_drones.py --publish STAGE [NAME ...]                    STAGE/<name>.glb and <name>_far.glb
    python build_multirotor_drones.py --rebuild [NAME ...]                          from the pinned parts; must give the same bytes
    python build_multirotor_drones.py --review [NAME ...]                           validator, thumbnail, preview, home card

The shapes come from blender/drone_multirotor_parts.py and are pinned as source/parts.glb and source/parts_far.glb, so a
rebuild needs no Blender. Here they are hung on the rig, painted from the shared atlas (drone_atlas/), given the propeller
blur disc of drone_propellers.js, and written with plain accessors (drone_shadow.js reads raw float positions).
model.glb: one opaque material for airframe, gimbal, bells and hubs, one blended `Propeller` for the blades, one sweep.
model_traffic_lod.glb (hex_pro and utility, for the reality view): vertex colours only, one draw call to a node.
"""
from __future__ import annotations

import argparse
from collections import namedtuple
import hashlib
import json
import math
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import drone_atlas as atlas                                             # noqa: E402
import glb_scene                                                        # noqa: E402
from aircraft_surfaces import Gltf                                      # noqa: E402
from asset_library import LIBRARY, file_record, write_json              # noqa: E402
from drone_multirotor_spec import SPECS                                 # noqa: E402

TOOL = "tools/visual_assets/build_multirotor_drones.py"
FAR = ("hex_pro", "utility")
ATLAS, BLADE = "Drone atlas", "Propeller"


def linear(text):
    v = np.array([int(text[i:i + 2], 16) / 255 for i in (1, 3, 5)])
    return np.where(v <= .04045, v / 12.92, ((v + .055) / 1.055) ** 2.4)


def patch_means():
    """What a patch looks like from far off, for the far models: mean linear colour, bare metal a third darker."""
    from PIL import Image
    load = lambda n: np.asarray(Image.open(atlas.FOLDER / n).convert("RGB"), float) / 255
    base, orm = load("base.jpg"), load("orm.jpg")
    base = np.where(base <= .04045, base / 12.92, ((base + .055) / 1.055) ** 2.4)
    out = {}
    for name, (x, y, w, h, *_) in atlas.PATCHES.items():
        s = np.s_[y + 8:y + h - 8, x + 8:x + w - 8]
        out[name] = base[s].reshape(-1, 3).mean(0) * (1 - .34 * orm[s][..., 2].mean())
    return out


def read_parts(path):
    """{rig node: {kind: [(patch, tint, position, normal, uv, occlusion, triangles)]}}"""
    doc, blob = glb_scene.read_glb(path)
    world, out = glb_scene.world_matrices(doc), {}
    for i, node in enumerate(doc["nodes"]):
        if "mesh" not in node:
            continue
        owner, _, kind = node["name"].partition("__")
        m = world[i]
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            a = {k: glb_scene.accessor(doc, blob, v) for k, v in p["attributes"].items()}
            patch, tint = doc["materials"][p["material"]]["name"].split("|")
            position = a["POSITION"] @ m[:3, :3].T + m[:3, 3]
            normal = a["NORMAL"] @ np.linalg.inv(m[:3, :3])
            f = glb_scene.accessor(doc, blob, p["indices"]).astype(int).reshape(-1, 3)
            out.setdefault(owner, {}).setdefault(kind, []).append(
                (patch, tint, position, normal / np.linalg.norm(normal, axis=1, keepdims=True), a["TEXCOORD_0"], a["COLOR_0"][:, :3], f))
    return out


def merge(pieces, pivot, means=None):
    """One vertex table for a node: positions about its pivot, atlas coordinates, tint times occlusion."""
    P, N, T, C, F, n = [], [], [], [], [], 0
    for patch, tint, p, nor, uv, ao, f in pieces:
        colour = linear(tint) * ao * (means[patch] if means else 1)
        P.append(p - pivot); N.append(nor); T.append(uv); C.append(colour); F.append(f + n)
        n += len(p)
    P, N, T, C, F = map(np.concatenate, (P, N, T, C, F))
    a, b, c = P[F[:, 0]], P[F[:, 1]], P[F[:, 2]]
    F = F[np.linalg.norm(np.cross(b - a, c - a), axis=1) > 1e-14]
    if means is None:
        # A face whose picture coordinates have no area leaves the renderer without a tangent: a black or missing facet.
        t = np.round(T * 65535) / 65535
        d1, d2 = t[F[:, 1]] - t[F[:, 0]], t[F[:, 2]] - t[F[:, 0]]
        bad = np.flatnonzero(np.abs(d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]) < 2e-9)
        if len(bad):
            new = F[bad].reshape(-1)
            shift = np.tile(np.array(((0, 0), (3, 0), (0, 3))) / 65535 * 8, (len(bad), 1))
            start = len(P)
            P, N, C = np.vstack((P, P[new])), np.vstack((N, N[new])), np.vstack((C, C[new]))
            T = np.vstack((T, np.repeat(T[F[bad, 0]], 3, 0) + shift))
            F[bad] = np.arange(start, start + len(new)).reshape(-1, 3)
    rows = np.column_stack((P.astype(np.float32), np.round(N * 512) / 512, np.round(T * 65535) if means is None else 0 * T, np.round(np.clip(C, 0, 1) * 255)))
    _, first, back = np.unique(np.round(rows, 6), axis=0, return_index=True, return_inverse=True)
    order = np.argsort(first)                                          # keep the order of drawing: neighbours stay together
    place = np.empty_like(order)
    place[order] = np.arange(len(order))
    first, F = first[order], place[back.reshape(-1)][F]
    F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 2] != F[:, 0])]
    N = N[first] / np.linalg.norm(N[first], axis=1, keepdims=True)
    colour = np.full((len(first), 4), 255, np.uint8)
    colour[:, :3] = np.round(np.clip(C[first], 0, 1) * 255)
    return P[first].astype(np.float32), N.astype(np.float32), np.round(np.clip(T[first], 0, 1) * 65535).astype(np.uint16), colour, F


def primitive(doc, mesh, material, *, uv=True, tag=None):
    P, N, T, C, F = mesh
    a = {"POSITION": doc._accessor(P, "VEC3", 5126, 34962, bounds=True), "NORMAL": doc._accessor(N, "VEC3", 5126, 34962)}
    if uv:
        a["TEXCOORD_0"] = doc._accessor(T, "VEC2", 5123, 34962)
        doc.doc["accessors"][-1]["normalized"] = True
    if tag is not None:
        a["TEXCOORD_1"] = doc._accessor(np.tile(np.float32(tag), (len(P), 1)), "VEC2", 5126, 34962)
    a["COLOR_0"] = doc._accessor(C, "VEC4", 5121, 34962)
    doc.doc["accessors"][-1]["normalized"] = True
    big = len(P) > 65535
    return {"attributes": a, "indices": doc._accessor(F.astype(np.uint32 if big else np.uint16).ravel(), "SCALAR", 5125 if big else 5123, 34963),
            "material": material, "mode": 4}


def sweep(doc, blades, slot, turn, material):
    """The disc the shaft shader paints the blur on: the blades' own radius and height, angle counted from the first blade."""
    r = np.hypot(blades[:, 0], blades[:, 2])
    radius, tips = r.max(), blades[r >= .78 * r.max()]
    # around +Y the plane is (z, x), as in build_civilian_drones.add_propeller_sweep
    first = np.angle(np.mean(np.exp(2j * np.arctan2(tips[:, 0], tips[:, 2])))) / 2
    t = np.arange(64) * math.tau / 64
    P = np.zeros((65, 3), np.float32)
    P[:, 1] = np.median(tips[:, 1])
    P[1:, 2], P[1:, 0] = radius * np.cos(t + first), radius * np.sin(t + first)
    N = np.zeros_like(P)
    N[:, 1] = 1
    i = np.arange(64)
    F = np.column_stack((0 * i, 1 + i, 1 + (i + 1) % 64)).astype(np.uint16)
    tags = np.zeros((65, 2), np.float32)
    tags[:, 0] = slot
    tags[1:, 0] += np.cos(t)
    tags[1:, 1] = turn * np.sin(t)
    tag = doc._accessor(tags, "VEC2", 5126, 34962)
    return {"attributes": {"POSITION": doc._accessor(P, "VEC3", 5126, 34962, bounds=True), "NORMAL": doc._accessor(N, "VEC3", 5126, 34962),
                           "TEXCOORD_0": tag, "TEXCOORD_1": tag},
            "indices": doc._accessor(F.ravel(), "SCALAR", 5123, 34963), "material": material, "mode": 4}


def assemble(name, parts, far=False):
    spec, pieces = SPECS[name], read_parts(parts)
    doc = Gltf("AeroDT multirotor modeller")
    doc.root("DRONE_" + name.upper())
    if far:
        doc.doc["materials"].append({"name": "Drone traffic", "pbrMetallicRoughness": {"metallicFactor": .12, "roughnessFactor": .48}})
        means = patch_means()
    else:
        means = None
        jpg = lambda n: ((atlas.FOLDER / n).read_bytes(), "image/jpeg")
        maps = {"base": jpg("base.jpg"), "normal": jpg("normal.jpg"), "orm": jpg("orm.jpg")}
        # `emit` lights only the position lamps, faintly: they are lenses, not lights of the scene
        doc.material(ATLAS, dict(color=(1, 1, 1), metallic=1, roughness=1, emissive_factor=(.55, .55, .55),
                                 textures=maps | {"emit": ((atlas.FOLDER / "emit.png").read_bytes(), "image/png")}))
        doc.material(BLADE, dict(color=(1, 1, 1), metallic=1, roughness=1, textures=maps, blend=True))
        doc.material("Propeller sweep", dict(color=(.27, .30, .33), roughness=.51, metallic=0, alpha=0., double=True))
        doc.doc["samplers"][0] |= {"wrapS": 33071, "wrapT": 33071}

    def node(name_, prims, at=None):
        # the mesh is not named after the node: the reality view turns whatever is called DRONE_ROTOR_
        doc.doc["meshes"].append({"name": name_.lower().replace("drone_", "part_"), "primitives": prims})
        n = {"name": name_, "mesh": len(doc.doc["meshes"]) - 1}
        if at is not None:
            n["translation"] = [float(x) for x in at]
        doc.doc["nodes"].append(n)
        doc.doc["nodes"][0].setdefault("children", []).append(len(doc.doc["nodes"]) - 1)

    solid = lambda ps, at: primitive(doc, merge(ps, np.array(at, float), means), 0, uv=not far)
    node("Airframe", [solid(pieces["Airframe"]["body"], (0, 0, 0))])
    floor = min(p[:, 1].min() for _, _, p, *_ in pieces["Airframe"]["body"])
    if abs(floor + spec["clearance"]) > (3e-3 if far else 2e-4):
        raise ValueError(f"{name}: the feet are at {floor:.4f}, the contact plane is {-spec['clearance']:.4f}")
    node("DRONE_GIMBAL", [solid(pieces["DRONE_GIMBAL"]["head"], spec["gimbal"])], spec["gimbal"])
    for index, (rotor, pivot, turn, _) in enumerate(spec["rotors"]):
        both = pieces[rotor]
        if far:
            node(rotor, [solid(both["hub"] + both["blades"], pivot)], pivot)
            continue
        blades = merge(both["blades"], np.array(pivot))
        radius = np.hypot(blades[0][:, 0], blades[0][:, 2]).max()
        if abs(radius / spec["radius"] - 1) > .01:
            raise ValueError(f"{name} {rotor}: blade radius {radius:.4f}, expected {spec['radius']:.4f}")
        blades[0][:, [0, 2]] *= spec["radius"] / radius
        slot = 4 + 8 * index
        node(rotor, [solid(both["hub"], pivot), primitive(doc, blades, 1, tag=(slot, -2)), sweep(doc, blades[0], slot, turn, 2)], pivot)
    if means is None and len(doc.doc["nodes"]) != 3 + len(spec["rotors"]):
        raise ValueError(name)
    return doc.bytes()


def count(path):
    doc, _ = glb_scene.read_glb(path)
    prims = [p for m in doc["meshes"] for p in m["primitives"]]
    return dict(triangles=sum(doc["accessors"][p["indices"]]["count"] // 3 for p in prims), draws=len(prims),
                vertices=sum(doc["accessors"][p["attributes"]["POSITION"]]["count"] for p in prims), bytes=Path(path).stat().st_size,
                materials=len(doc["materials"]), meshes=len(doc["meshes"]))


def folder(name, library=LIBRARY):
    return library / "aircraft/civilian" / ("drone_" + name)


def publish(name, stage):
    """Model, traffic model, pinned parts and record. The record keeps its display block: the extents are flight behaviour."""
    home, stage = folder(name), Path(stage)
    (home / "source").mkdir(exist_ok=True)
    pins = {"parts": "source/parts.glb"} | ({"parts_far": "source/parts_far.glb"} if name in FAR else {})
    for key, path in pins.items():
        (home / path).write_bytes((stage / f"{name}{'_far' if key == 'parts_far' else ''}.glb").read_bytes())
    meta = json.loads((home / "asset.json").read_text(encoding="utf-8"))
    raw = assemble(name, home / pins["parts"])
    (home / "model.glb").write_bytes(raw)
    if name in FAR:
        (home / "model_traffic_lod.glb").write_bytes(assemble(name, home / pins["parts_far"], far=True))
    size = count(home / "model.glb")
    meta["source"]["note"] = TOOL
    meta["rights"]["note"] = "Original geometry, markings and finishes authored for AeroDT."
    meta["conversion"] = {"operation": "blender_parts", "tool": TOOL, "note": "Blender-made airframe, external-rotor motors with turning bells, "
                          "folding propellers, three-axis camera mount and one shared finish atlas, assembled on the drone rig.",
                          **{key: file_record(home / path, path) for key, path in pins.items()}}
    meta["model"] = file_record(home / "model.glb", "model.glb")
    meta["geometry"] |= dict(meshes=size["meshes"], materials=size["materials"], triangles=size["triangles"])
    meta["validation"] = {"container": "passed", "gltf_validator": "not_run", "browser": "not_run"}
    (home / "attribution.txt").write_text("\n".join((meta["rights"]["credit"], "", "", meta["rights"]["note"], "Changes: " + meta["conversion"]["note"])) + "\n",
                                          encoding="utf-8", newline="\n")
    write_json(home / "asset.json", meta)
    return size


def review(name):
    import build_civilian_drones as drones
    drones.review(namedtuple("Named", "name")(name), LIBRARY)
    record = folder(name) / "asset.json"
    record.write_bytes(record.read_bytes().replace(b"\r\n", b"\n"))        # write_json leaves the platform's line ends


if __name__ == "__main__":
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--assemble", nargs=3)
    a.add_argument("--far", action="store_true")
    a.add_argument("--publish", metavar="STAGE")
    a.add_argument("--rebuild", action="store_true")
    a.add_argument("--review", action="store_true")
    a.add_argument("names", nargs="*")
    a = a.parse_args()
    if a.assemble:
        name, parts, out = a.assemble
        Path(out).write_bytes(assemble(name, parts, a.far))
        print(name, count(out))
        raise SystemExit
    for name in a.names or SPECS:
        if a.publish:
            print(name, publish(name, a.publish))
        if a.rebuild:
            home, meta = folder(name), json.loads((folder(name) / "asset.json").read_text(encoding="utf-8"))
            raw = assemble(name, home / meta["conversion"]["parts"]["path"])
            print(name, "same bytes" if hashlib.sha256(raw).hexdigest() == meta["model"]["sha256"] else "DIFFERENT")
        if a.review:
            review(name)
