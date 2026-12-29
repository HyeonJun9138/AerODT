"""Assemble and publish the fixed-wing drones V / 05, T / 01 and G / 01, and the parcel quadcopter of the traffic, amvlab_drone.

    python build_fixedwing_drones.py --assemble NAME PARTS.glb OUT.glb     one file, nothing published
    python build_fixedwing_drones.py --publish STAGE [NAME ...]            STAGE/<name>.glb
    python build_fixedwing_drones.py --rebuild [NAME ...]                  from the pinned parts; must give the same bytes
    python build_fixedwing_drones.py --review [NAME ...]                   validator, thumbnail, preview

The shapes come from blender/drone_fixedwing_parts.py and are pinned as source/parts.glb, so a rebuild needs no Blender.
Atlas, vertex table and materials are those of build_multirotor_drones.py. What differs: a propeller may turn about the
centre line, there may be no camera, and charts laid on a surface back to front are turned round (see `upright`).
The parcel quadcopter (blender/drone_parcel_parts.py) stands nose +X, where the map points it, and has two files: model.glb,
one draw call for the traffic, and refined_model.glb with turning propellers, which the Library opens on. Stage files:
amvlab.glb and amvlab_far.glb.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import build_multirotor_drones as shared                                # noqa: E402
import drone_atlas as atlas                                             # noqa: E402
from aircraft_surfaces import Gltf                                      # noqa: E402
from asset_library import file_record, write_json                       # noqa: E402
from drone_fixedwing_spec import SPECS, STICK                                  # noqa: E402

TOOL = "tools/visual_assets/build_fixedwing_drones.py"
AIRCRAFT = ("vtol_pusher", "high_wing", "powered_glider", "amvlab")
PARCEL = shared.LIBRARY / "aircraft/civilian/amvlab_drone"
SHAFT = {"y": 1, "z": 2}
RELIEF = {"twill", "copper", "lam", "mesh", "knurl", "ribbon", "foam"}     # the finishes with a relief one can tell from its negative


def back_to_front(p, nor, uv, f):
    """Faces whose picture is seen in a mirror from outside. A renderer that has no tangents builds the second axis of the
    relief as normal x tangent, so on these faces bumps would become dents."""
    a, b, c = f.T
    d1, d2, e1, e2 = uv[b] - uv[a], uv[c] - uv[a], p[b] - p[a], p[c] - p[a]
    area = d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0]
    out = np.einsum("ij,ij->i", np.cross(e1, e2), nor[f].mean(1))
    return area * out > 0                                               # v runs down the picture


def upright(pieces):
    """The same pieces with every mirrored chart of a woven, wound or perforated finish reflected inside its own patch. Grain
    and paint are left alone: their negative looks the same, and turning them would split half as many vertices again."""
    out = []
    for patch, tint, p, nor, uv, ao, f in pieces:
        x, _, w, *_ = atlas.PATCHES[patch]
        wrong = back_to_front(p, nor, uv, f) if patch in RELIEF else np.zeros(len(f), bool)
        if wrong.any():
            other, back = np.unique(f[wrong].reshape(-1), return_inverse=True)
            turned = uv[other].copy()
            turned[:, 0] = 2 * (x + w / 2) / atlas.SIZE - turned[:, 0]
            f = f.copy()
            f[wrong] = len(p) + back.reshape(-1, 3)
            p, nor, uv, ao = np.vstack((p, p[other])), np.vstack((nor, nor[other])), np.vstack((uv, turned)), np.vstack((ao, ao[other]))
        out.append((patch, tint, p, nor, uv, ao, f))
    return out


def sweep(doc, blades, axis, slot, turn, material):
    """The blur disc of drone_propellers.js in the propeller's own plane, angle counted from the first blade."""
    u, v = (axis + 1) % 3, (axis + 2) % 3
    r = np.hypot(blades[:, u], blades[:, v])
    radius, tips = r.max(), blades[r >= .78 * r.max()]
    first = np.angle(np.mean(np.exp(2j * np.arctan2(tips[:, v], tips[:, u])))) / 2
    t = np.arange(64) * math.tau / 64
    P, N, tags = np.zeros((65, 3), np.float32), np.zeros((65, 3), np.float32), np.zeros((65, 2), np.float32)
    P[:, axis], N[:, axis] = np.median(tips[:, axis]), 1
    P[1:, u], P[1:, v] = radius * np.cos(t + first), radius * np.sin(t + first)
    i = np.arange(64)
    F = np.column_stack((0 * i, 1 + i, 1 + (i + 1) % 64)).astype(np.uint16)
    tags[:, 0] = slot
    tags[1:, 0] += np.cos(t)
    tags[1:, 1] = turn * np.sin(t)
    tag = doc._accessor(tags, "VEC2", 5126, 34962)
    return {"attributes": {"POSITION": doc._accessor(P, "VEC3", 5126, 34962, bounds=True), "NORMAL": doc._accessor(N, "VEC3", 5126, 34962),
                           "TEXCOORD_0": tag, "TEXCOORD_1": tag},
            "indices": doc._accessor(F.ravel(), "SCALAR", 5123, 34963), "material": material, "mode": 4}


def turned(p):
    """Nose +Z to nose +X, about the vertical."""
    p = np.asarray(p, float)
    return np.stack((p[..., 2], p[..., 1], -p[..., 0]), axis=-1)


def assemble(name, parts, far=False):
    spec, pieces = SPECS[name], shared.read_parts(parts)
    if spec.get("turned"):
        spec = spec | {"rotors": [(n, tuple(turned(at)), *rest) for n, at, *rest in spec["rotors"]]}
        pieces = {n: {k: [(patch, tint, turned(p), turned(nor), *rest) for patch, tint, p, nor, *rest in ps] for k, ps in kinds.items()}
                  for n, kinds in pieces.items()}
        both = np.concatenate([p[2] for kinds in pieces.values() for ps in kinds.values() for p in ps])
        off = np.abs(np.ptp(both, axis=0) / spec["extent"] - 1)
        if off.max() > .008:
            raise ValueError(f"{name}: extent {np.ptp(both, axis=0)}, expected {spec['extent']}")
    if far:
        return light(name, pieces)
    doc = Gltf("AeroDT fixed-wing modeller")
    doc.root(spec.get("root", "DRONE_" + name.upper()))
    jpg = lambda n: ((atlas.FOLDER / n).read_bytes(), "image/jpeg")
    maps = {"base": jpg("base.jpg"), "normal": jpg("normal.jpg"), "orm": jpg("orm.jpg")}
    doc.material(shared.ATLAS, dict(color=(1, 1, 1), metallic=1, roughness=1, emissive_factor=(.55, .55, .55),
                                    textures=maps | {"emit": ((atlas.FOLDER / "emit.png").read_bytes(), "image/png")}))
    doc.material(shared.BLADE, dict(color=(1, 1, 1), metallic=1, roughness=1, textures=maps, blend=True))
    doc.material("Propeller sweep", dict(color=(.27, .30, .33), roughness=.51, metallic=0, alpha=0., double=True))
    doc.doc["samplers"][0] |= {"wrapS": 33071, "wrapT": 33071}

    placed = {}

    def node(name_, prims, at=None, parent=None):
        doc.doc["meshes"].append({"name": name_.lower().replace("drone_", "part_"), "primitives": prims})
        n = {"name": name_, "mesh": len(doc.doc["meshes"]) - 1}
        if at is not None:
            n["translation"] = [float(x) for x in at]
        placed[name_] = len(doc.doc["nodes"])
        doc.doc["nodes"].append(n)
        doc.doc["nodes"][placed.get(parent, 0)].setdefault("children", []).append(placed[name_])

    table = lambda ps, at: shared.merge(upright(ps), np.array(at, float))
    node("Airframe", [shared.primitive(doc, table(pieces["Airframe"]["body"], (0, 0, 0)), 0)])
    floor = min(p[:, 1].min() for kinds in pieces.values() for ps in kinds.values() for _, _, p, *_ in ps)
    if abs(floor + spec["clearance"]) > 2e-4:
        raise ValueError(f"{name}: the lowest point is at {floor:.4f}, the contact plane is {-spec['clearance']:.4f}")
    if spec["gimbal"]:
        node("DRONE_GIMBAL", [shared.primitive(doc, table(pieces["DRONE_GIMBAL"]["head"], spec["gimbal"]), 0)], spec["gimbal"])
    for index, (rotor, pivot, turn, _, axis, wanted) in enumerate(spec["rotors"]):
        axis = SHAFT[axis]
        plane = [(axis + 1) % 3, (axis + 2) % 3]
        blades = table(pieces[rotor]["blades"], pivot)
        radius = np.linalg.norm(blades[0][:, plane], axis=1).max()
        if abs(radius / wanted - 1) > .01:
            raise ValueError(f"{name} {rotor}: blade radius {radius:.4f}, expected {wanted:.4f}")
        blades[0][:, plane] *= wanted / radius
        slot = 4 + 8 * index
        node(rotor, [shared.primitive(doc, table(pieces[rotor]["hub"], pivot), 0), shared.primitive(doc, blades, 1, tag=(slot, -2)),
                     sweep(doc, blades[0], axis, slot, turn, 2)], pivot)
    pivots = {n: np.array(at, float) for n, _, at, *_ in spec.get("movers", ())}
    for name_, parent, *_ in spec.get("movers", ()):
        at = pivots[name_]
        node(name_, [shared.primitive(doc, table(pieces[name_]["body"], at), 0)], np.round(at - pivots[parent], 5) if parent else at, parent)
    return doc.bytes()


def turning_parts(name):
    """The record of what turns besides the propellers. `control_surfaces`: node, axis in the node's frame, the channel of the
    flight's angle, and the Library's stick mix. `landing_gear`: wheels and steering for the Library (gear_pose.js)."""
    spec = SPECS[name]
    parts = {"control_surfaces": {
        "source": "drawn_hinge_lines", "positive": "trailing edge down, rudder and nose wheel to starboard, wheel rolling forward",
        "nodes": [{"name": n, **({"parent": parent} if parent else {}), "axis": list(axis), "channel": channel,
                   **({"mix": STICK[channel], "limit_deg": 20} if channel in STICK else {})} for n, parent, _, axis, channel in spec["movers"]]}}
    if "gear" in spec:
        still = {"piston": "Airframe", "axis": [0, 1, 0], "static": 0, "max": 0}      # sprung wire, drawn loaded: no stroke
        parts["landing_gear"] = {"kind": "wheels", "units": "metres", "wheelbase_file": spec["gear"]["wheelbase"], "legs": [
            {"name": leg, **still, "wheels": [{"node": wheel, "axis": [-1, 0, 0], "radius": radius}],
             **({"steer": {"node": steer, "axis": [0, 1, 0], "max_deg": 24}} if steer else {})}
            for leg, wheel, radius, steer in spec["gear"]["legs"]]}
    return parts


def light(name, pieces):
    """Everything in one draw call without pictures: colours at the vertices, propellers standing."""
    doc = Gltf("AeroDT fixed-wing modeller")
    doc.root(SPECS[name]["root"])
    doc.doc["materials"].append({"name": "Drone traffic", "pbrMetallicRoughness": {"metallicFactor": .05, "roughnessFactor": .50}})
    everything = [p for kinds in pieces.values() for ps in kinds.values() for p in ps]
    doc.doc["meshes"].append({"name": "drone", "primitives": [shared.primitive(doc, shared.merge(everything, np.zeros(3), shared.patch_means()), 0, uv=False)]})
    doc.doc["nodes"].append({"name": "drone", "mesh": 0})
    doc.doc["nodes"][0]["children"] = [1]
    return doc.bytes()


NOTES = {
    "vtol_pusher": "Blender-made lift-and-cruise airframe: moulded fuselage, two-panel wing, clamped carbon booms, inverted-U tail, four lift motors, "
                   "pusher motor, stabilised ball turret and hinged ailerons, elevator and rudders with their pushrods",
    "high_wing": "Blender-made high-wing trainer: glazed cabin, strutted wing with flaps and ailerons, sprung wheel gear, cowled motor and folding propeller; "
                 "hinged ailerons, elevators and rudder with their pushrods, steered nose wheel, turning wheels",
    "powered_glider": "Blender-made powered glider: slender fuselage with one-piece canopy, winglet wing with flaps and ailerons, T-tail, faired wheels and folding propeller; "
                      "hinged ailerons, elevators and rudder with their pushrods, steered nose wheel",
}


def publish(name, stage):
    """Model, pinned parts and record. The record keeps its display block: the extents are flight behaviour."""
    home = shared.folder(name)
    (home / "source").mkdir(exist_ok=True)
    (home / "source/parts.glb").write_bytes((Path(stage) / f"{name}.glb").read_bytes())
    meta = json.loads((home / "asset.json").read_text(encoding="utf-8"))
    (home / "model.glb").write_bytes(assemble(name, home / "source/parts.glb"))
    size = shared.count(home / "model.glb")
    meta["source"]["note"] = TOOL
    meta["rights"]["note"] = "Original geometry, markings and finishes authored for AeroDT."
    meta["conversion"] = {"operation": "blender_parts", "tool": TOOL, "note": NOTES[name] + "; one shared finish atlas, assembled on the drone rig.",
                          "parts": file_record(home / "source/parts.glb", "source/parts.glb")}
    meta["model"] = file_record(home / "model.glb", "model.glb")
    meta["moving_parts"] = {k: v for k, v in meta["moving_parts"].items() if k not in ("control_surfaces", "landing_gear")} | turning_parts(name)
    meta["geometry"] |= dict(meshes=size["meshes"], materials=size["materials"], triangles=size["triangles"])
    meta["validation"] = {"container": "passed", "gltf_validator": "not_run", "browser": "not_run"}
    (home / "attribution.txt").write_text("\n".join((meta["rights"]["credit"], "", "", meta["rights"]["note"], "Changes: " + meta["conversion"]["note"])) + "\n",
                                          encoding="utf-8", newline="\n")
    write_json(home / "asset.json", meta)
    record = home / "asset.json"
    record.write_bytes(record.read_bytes().replace(b"\r\n", b"\n"))
    return size


def write_record(home, meta):
    (home / "asset.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def publish_parcel(stage):
    """Both models, their pinned parts and a record of their own: nothing of the third-party model that stood here is kept."""
    home, tools = PARCEL, f"{TOOL}, tools/visual_assets/blender/drone_parcel_parts.py"
    (home / "source").mkdir(exist_ok=True)
    pins = {"parts": "source/parts.glb", "parts_far": "source/parts_far.glb"}
    for key, path in pins.items():
        (home / path).write_bytes((Path(stage) / f"amvlab{'_far' if key == 'parts_far' else ''}.glb").read_bytes())
    (home / "model.glb").write_bytes(assemble("amvlab", home / pins["parts_far"], far=True))
    (home / "refined_model.glb").write_bytes(assemble("amvlab", home / pins["parts"]))
    light_, close = shared.count(home / "model.glb"), shared.count(home / "refined_model.glb")
    size = [round(float(v), 4) for v in np.ptp(np.concatenate([p[2] for kinds in shared.read_parts(home / pins["parts_far"]).values() for ps in kinds.values() for p in ps]), axis=0)[[2, 1, 0]]]
    note = "White cross-shaped shell, strapped parcel case, faired legs on skid tubes; traffic model in one draw call, close model with external-rotor motors and folding propellers."
    rights = "Original geometry, markings and finishes authored for AeroDT; nothing is taken from the model that stood here before."
    write_record(home, {
        "title": "Parcel quadcopter",
        "source": {"provider": "aerodt", "url": "", "original_file": None, "note": tools},
        "rights": {"label": "AeroDT own work", "credit": "AeroDT", "url": "", "public_export": True, "note": rights},
        "representation": "generic", "aliases": [],
        "display": {"native_extent": size, "reference_extent_m": max(size), "browser_measured_extent": max(size), "forward_axis": "+X", "up_axis": "+Y",
                    "right_axis": "+Z", "ground_y": -SPECS["amvlab"]["clearance"], "scale_basis": "Metres. The traffic scales it to the size it reports."},
        "rotors": {"axis": "y", "note": "The propellers turn in refined_model.glb; model.glb is one mesh.",
                   "nodes": [{"name": n, "axis": axis, "turn": turn} for n, _, turn, _, axis, _ in SPECS["amvlab"]["rotors"]]},
        "conversion": {"operation": "blender_parts", "tool": TOOL, "note": note, **{key: file_record(home / path, path) for key, path in pins.items()}},
        "schema_version": 1, "asset_id": "amvlab_drone", "category": "aircraft/civilian", "purpose": "visual_only",
        "model": file_record(home / "model.glb", "model.glb"),
        "library_first": file_record(home / "refined_model.glb", "refined_model.glb") | {"rendered_triangles": close["triangles"]},
        "geometry": {"meshes": light_["meshes"], "materials": light_["materials"], "animations": 0, "skins": 0, "required_extensions": [],
                     "native_coordinates": "glTF right-handed, +Y up, nose +X, metres", "physical_dimensions_verified": False, "rendered_triangles": light_["triangles"]},
        "validation": {"container": "passed", "gltf_validator": "not_run", "browser": "not_run"},
        "thumbnail": file_record(home / "thumbnail.jpg", "thumbnail.jpg")})
    (home / "attribution.txt").write_text(f"AeroDT\n\n\n{rights}\nChanges: {note}\n", encoding="utf-8", newline="\n")
    return light_, close


def review_parcel():
    """Validator and one browser frame for both files; the thumbnail shows the close one."""
    home, meta = PARCEL, json.loads((PARCEL / "asset.json").read_text(encoding="utf-8"))
    for key in ("library_first", "model"):
        with tempfile.TemporaryDirectory() as out:
            subprocess.run(["node", str(Path(__file__).with_name("render_aircraft_views.cjs")), "--model", str(home / meta[key]["path"]), "--out", out,
                            "--forward", "X", "--views", "thumbnail", "--validate", "yes"], check=True, stdout=subprocess.DEVNULL)
            seen = json.loads((Path(out) / "render.json").read_text(encoding="utf-8"))
            if seen["errors"] or seen["gltf"]["errors"] or seen["sha256"] != meta[key]["sha256"]:
                raise ValueError(f"{meta[key]['path']}: {seen['errors']} {seen['gltf']}")
            if key == "library_first":
                (home / "thumbnail.jpg").write_bytes((Path(out) / "thumbnail.jpg").read_bytes())
    meta["validation"] = {"container": "passed", "gltf_validator": "passed", "browser": "passed", "gltf_validator_version": seen["gltf"]["version"],
                          "gltf_errors": seen["gltf"]["errors"], "gltf_warnings": seen["gltf"]["warnings"],
                          "browser_scope": "Default scene load, shader compilation and one rendered frame, both files.", "browser_sha256": seen["sha256"]}
    meta["thumbnail"] = file_record(home / "thumbnail.jpg", "thumbnail.jpg")
    write_record(home, meta)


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
        print(name, shared.count(out))
        raise SystemExit
    for name in a.names or AIRCRAFT:
        if name == "amvlab":
            if a.publish:
                print(name, publish_parcel(a.publish))
            if a.rebuild:
                meta = json.loads((PARCEL / "asset.json").read_text(encoding="utf-8"))
                for key, pin in (("model", "parts_far"), ("library_first", "parts")):
                    raw = assemble(name, PARCEL / meta["conversion"][pin]["path"], far=pin == "parts_far")
                    print(name, meta[key]["path"], "same bytes" if hashlib.sha256(raw).hexdigest() == meta[key]["sha256"] else "DIFFERENT")
            if a.review:
                review_parcel()
            continue
        if a.publish:
            print(name, publish(name, a.publish))
        if a.rebuild:
            home, meta = shared.folder(name), json.loads((shared.folder(name) / "asset.json").read_text(encoding="utf-8"))
            raw = assemble(name, home / meta["conversion"]["parts"]["path"])
            print(name, "same bytes" if hashlib.sha256(raw).hexdigest() == meta["model"]["sha256"] else "DIFFERENT")
        if a.review:
            shared.review(name)
