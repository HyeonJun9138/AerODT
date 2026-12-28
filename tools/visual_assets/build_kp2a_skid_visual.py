"""Build the KP2A-SKID flight visual: the KP-2A airframe on skids, in the livery of the KP-2A digital twin report.

A separate asset (aircraft/civilian/kp2a_skid). The KP-2A asset is only read, never written. The cabin, cockpit,
people, rotors, tilt joint and every rigged node are the KP-2A's own: the airframe is composed exactly as
build_kp2a_cockpit.py composes it (refined model + cockpit + interior finish) and only then changed:

- landing gear: the wheeled gear is removed; two tubular skids (upturned toes, wear strips) stand on four splayed
  struts with belly fairings and clamp saddles, the skid bottoms on the same ground datum as the wheels were;
- livery (KP-2A Digital Twin Model report, 2026-09-22, KADA): pearl white overall with no blue panels, a dark
  slate lower fuselage under a thin teal stripe, white spinners and nacelle cowls;
- then the same static batching (static_mesh_batch.py) and, by build_kp2a_exterior_lod.cjs, the distant model.

Usage (repository root, python_venv):
    python tools/visual_assets/build_kp2a_skid_visual.py --out <folder>   # build a candidate folder
    python tools/visual_assets/build_kp2a_skid_visual.py --publish        # build into the library
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from kp2a_detail_geometry import MeshBatch, unit                                  # noqa: E402
from kp2a_tilt_joint import _curve, _tube                                          # noqa: E402
from split_rotor_nodes import add_accessor, read_accessor, read_glb, write_glb    # noqa: E402
from kp2a_surface_finish import occluder_triangles, planar_uvs, world_matrices    # noqa: E402

ROOT = HERE.parents[1]
LIBRARY = ROOT / "models/visual_assets/aircraft/civilian"
SOURCE = LIBRARY / "kp2a"
TARGET = LIBRARY / "kp2a_skid"
VERSION = "kp2a_skid_20261124"
FLIGHT_NAME = "flight_kp2a_skid_model.glb"
DISTANT_NAME = "flight_kp2a_skid_exterior_lod_model.glb"

# Livery (linear colour factors), read off the report's renders.
PEARL = (.84, .86, .88, 1)
SLATE = (.030, .046, .055, 1)          # dark slate-teal lower fuselage
TEAL = (.035, .42, .44, 1)             # cheat line
SKID_METAL = (.42, .45, .47, 1)
# Lower-fuselage boundary: a plane y = A + B * x (file units, x forward), so the split is exact on planar facets.
BOUNDARY_A, BOUNDARY_B = .835, -.016   # .797 at the nose (x 2.4), .845 at x -.6
STRIPE = .016                          # cheat line width above the boundary (about 29 mm displayed)
FUSELAGE_HALF = .62                    # only paint within the fuselage's half width ...
FUSELAGE_TOP = 1.30                    # ... and below this height (wings, booms and fairings keep white)

# Skids (file units; the display is about 1.795 x these).
SKID_Z = .700                          # track +-.700 (2.51 m displayed)
SKID_R = .030
WEAR_R = .010
SKID_AFT, SKID_FWD, TOE_X, TOE_RISE = -.360, 1.980, 2.230, .135
STRUT_X = (1.520, .080)                # front and rear cross-tube legs
STRUT_TOP_Z = .395                     # leg attachment on the belly
STRUT_R = .021
SKID_STROKE = {"static": .008, "max": .018}   # skid and cross-tube deflection: 1.4 cm static, 3.2 cm full (displayed)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _material(doc, name, rgba, roughness, metallic, coat=None):
    doc["materials"].append({"name": name, "doubleSided": True,
                             "pbrMetallicRoughness": {"baseColorFactor": list(rgba), "roughnessFactor": roughness,
                                                      "metallicFactor": metallic}})
    if coat:
        doc["materials"][-1]["extensions"] = {"KHR_materials_clearcoat": {"clearcoatFactor": coat[0],
                                                                         "clearcoatRoughnessFactor": coat[1]}}
    return len(doc["materials"]) - 1


def compose_kp2a():
    """The KP-2A flight model before batching, as build_kp2a_cockpit.main() composes it, without the KP-2A's
    exterior finish (KP2A-SKID applies its own, after the livery and skids)."""
    import build_kp2a_cockpit as cockpit
    cockpit.REFINED = SOURCE / "flight_kp2a_refined_model.glb"
    doc, blob = cockpit.read_glb(cockpit.REFINED)
    env = cockpit.Envelope(doc, blob)
    g, _ = cockpit.build_cockpit(env)
    add = g.bytes()
    add_len = int.from_bytes(add[12:16], "little")
    add_doc = json.loads(add[20:20 + add_len])
    add_blob = add[20 + add_len + 8:]
    stripped, sblob, _ = cockpit.strip_old_cockpit(doc, blob)
    merged, mblob = cockpit.merge(stripped, sblob, add_doc, add_blob)
    from kp2a_interior_finish import finish_interior
    finish_interior(merged, mblob, cockpit.SCALE)
    return cockpit.write_glb(merged, mblob)


# ---- landing gear --------------------------------------------------------------------------------------------
def remove_wheels(doc):
    # since 2026-11-25 the wheeled gear is the articulated KP2A_landing_gear (kp2a_landing_gear.py); the source gear
    # node stays empty beside it
    gear = [i for i, n in enumerate(doc["nodes"]) if n.get("name", "") == "KP2A_landing_gear"]
    if len(gear) != 1:
        raise ValueError("KP-2A wheeled gear not found as expected")
    removed = []
    todo = [gear[0]]
    while todo:
        i = todo.pop()
        node = doc["nodes"][i]
        if "mesh" in node:
            del node["mesh"]
            node.pop("skin", None)
            removed.append(node.get("name", ""))
        todo += node.get("children", [])
    return removed


def belly_height(body_tri, x, z):
    """Lowest fuselage skin height at (x, z) from the body's world triangles."""
    from kp2a_boom_fairing import WingSurface
    normals = np.broadcast_to([0., 1., 0.], body_tri.shape).copy()
    heights = WingSurface(body_tri, normals, np.zeros(body_tri.shape[:2] + (2,))).hits(x, z)[0]
    if not len(heights):
        raise ValueError(f"no fuselage belly at x={x}, z={z}")
    return float(heights.min())


def add_skids(doc, binary, worlds, datum, mats, body_tri):
    """Two skids on four legs, built in world coordinates and hung under the static ground datum."""
    to_local = np.linalg.inv(worlds[datum])
    from kp2a_surface_finish import uv_tube, write_primitive
    tubes, rubber = [], []
    legs = []
    for side in (-1.0, 1.0):
        z = side * SKID_Z
        # skid: straight run, then a toe curving up (Catmull-Rom through the bend)
        path = [[SKID_AFT, SKID_R, z], [SKID_AFT + .3, SKID_R, z], [SKID_FWD - .4, SKID_R, z], [SKID_FWD, SKID_R, z],
                [SKID_FWD + .14, SKID_R + .035, z], [TOE_X, SKID_R + TOE_RISE, z]]
        tubes.append(uv_tube(_curve(path, samples=8), SKID_R, segments=28))
        # wear strip along the bottom of the straight run (the skid's lowest line sits on the ground datum)
        strip = [[x, WEAR_R, z] for x in np.linspace(SKID_AFT + .04, SKID_FWD - .05, 24)]
        rubber.append(uv_tube(strip, WEAR_R, segments=12, metres_per_u=.10))
        for x in STRUT_X:
            top_y = belly_height(body_tri, x, side * STRUT_TOP_Z)
            top = np.array([x, top_y + .004, side * STRUT_TOP_Z])
            foot = np.array([x + (.03 if x > 1 else -.03), 2 * SKID_R - .004, z])
            knee = top + np.array([0, -.10, side * .05])
            tubes.append(uv_tube(_curve([top + [0, .02, 0], knee, foot + [0, .10, -side * .06], foot], samples=8),
                                 STRUT_R, segments=20))
            saddle = [foot + [dx, -.012, 0] for dx in np.linspace(-.045, .045, 4)]
            rubber.append(uv_tube(saddle, SKID_R + .006, segments=28, metres_per_u=.05))        # clamp saddle
            legs.append({"x": round(float(x), 3), "side": "L" if side < 0 else "R",
                         "top": [round(float(v), 4) for v in top], "foot": [round(float(v), 4) for v in foot]})
    # skids, legs and strips hang from one node the runtime (gear_pose.js) lifts as the skids take the weight; the
    # legs slide into their belly fairings by at most SKID_STROKE["max"] (2026-11-25)
    doc["nodes"].append({"name": "KP2A_SKID_gear"})
    gear = len(doc["nodes"]) - 1
    doc["nodes"][datum].setdefault("children", []).append(gear)
    write_primitive(doc, binary, "KP2A_SKID_skids_and_legs", mats["skid"], tubes, gear, to_local)
    write_primitive(doc, binary, "KP2A_SKID_wear_strips_and_saddles", mats["rubber"], rubber, gear, to_local)
    # belly fairings: a low dome where each leg meets the skin, hanging under the belly
    dome = MeshBatch()
    dome.rounded_spinner(0, .030, .052, segments=40, rings=10)
    points, normals = np.asarray(dome.points), np.asarray(dome.normals)
    mirror = np.array([1., -1., 1.])
    shell = MeshBatch()
    for leg in legs:
        base = np.array(leg["top"]) + [0, .010, 0]
        for t in range(0, len(points), 3):                     # mirrored, so each triangle is re-wound
            a, b, c = (points[t + k] * mirror + base for k in (0, 2, 1))
            shell.tri(a, b, c, normals=[normals[t + k] * mirror for k in (0, 2, 1)])
    shell.write(doc, binary, "KP2A_SKID_leg_fairings", mats["pearl"], parent=datum, world_to_local=to_local)
    return {"skid_track_m_file": round(2 * SKID_Z, 3), "skid_radius_file": SKID_R, "skid_x_file": [SKID_AFT, TOE_X],
            "toe_rise_file": TOE_RISE, "struts": legs, "ground_datum_y": 0.0, "units": "file",
            "legs": [{"name": "skids", "piston": "KP2A_SKID_gear", "axis": [0, 1, 0], "static": SKID_STROKE["static"],
                      "max": SKID_STROKE["max"], "wheels": [], "links": {}}],
            "modelled": "unloaded, skids on the ground datum; the runtime lifts the skid node and lowers the body"}


# ---- livery --------------------------------------------------------------------------------------------------
def _split_primitive(doc, binary, primitive, world, field_of, bands):
    """Split one triangle primitive by a scalar field into material bands [(upper_limit, material), ...].

    Triangles are clipped exactly where the field (linear on each facet for a plane) crosses each limit; every
    attribute is interpolated along the cut edges. Returns the new primitives (one per non-empty band)."""
    attrs = {k: np.asarray(read_accessor(doc, binary, v), float) for k, v in primitive["attributes"].items()}
    tri = np.asarray(read_accessor(doc, binary, primitive["indices"]), int).reshape(-1, 3)
    pos = attrs["POSITION"]
    wpos = (np.c_[pos, np.ones(len(pos))] @ world.T)[:, :3]
    field = field_of(wpos)
    limits = [-np.inf] + [b[0] for b in bands]
    out = {i: {k: [] for k in attrs} for i in range(len(bands))}

    def clip(poly, lo, hi):
        """Sutherland-Hodgman on a scalar field: keep lo <= f <= hi."""
        for bound, keep_above in ((lo, True), (hi, False)):
            if not np.isfinite(bound) or not poly:
                continue
            new = []
            for a, b in zip(poly, poly[1:] + poly[:1]):
                fa, fb = a["_f"] - bound, b["_f"] - bound
                ina, inb = (fa >= 0) == keep_above or fa == 0, (fb >= 0) == keep_above or fb == 0
                if ina:
                    new.append(a)
                if ina != inb:
                    t = fa / (fa - fb)
                    new.append({k: a[k] + (b[k] - a[k]) * t for k in a})
            poly = new
        return poly

    for face in tri:
        poly = [dict({k: attrs[k][i] for k in attrs}, _f=field[i]) for i in face]
        for band in range(len(bands)):
            piece = clip(poly, limits[band], limits[band + 1])
            for i in range(1, len(piece) - 1):
                for v in (piece[0], piece[i], piece[i + 1]):
                    for k in attrs:
                        out[band][k].append(v[k])
    new = []
    for band, (_, material) in enumerate(bands):
        if not out[band]["POSITION"]:
            continue
        data = out[band]
        if "NORMAL" in data:
            n = np.asarray(data["NORMAL"]); data["NORMAL"] = list(n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12))
        prim = {"attributes": {}, "material": material, "mode": 4}
        for k, values in data.items():
            acc = doc["accessors"][primitive["attributes"][k]]
            kind = acc["type"]
            prim["attributes"][k] = add_accessor(doc, binary, [tuple(map(float, np.atleast_1d(v))) for v in values],
                                                 kind=kind, component=5126, target=34962)
        prim["indices"] = add_accessor(doc, binary, [(i,) for i in range(len(data["POSITION"]))], kind="SCALAR",
                                       component=5125, target=34963)
        new.append(prim)
    return new


def apply_livery(doc, binary, worlds):
    names = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    white, blue = names["MI_CarPaint_White"], names["MI_CarPaint_Blue"]
    # No blue in this livery: the blue paint takes the pearl white of the airframe (its own material, so the
    # KP-2A's blue is untouched in the KP-2A asset).
    pbr = doc["materials"][blue]["pbrMetallicRoughness"]
    pbr.update(baseColorFactor=list(PEARL), roughnessFactor=doc["materials"][white]["pbrMetallicRoughness"]["roughnessFactor"],
               metallicFactor=doc["materials"][white]["pbrMetallicRoughness"]["metallicFactor"])
    slate = _material(doc, "KP2A_SKID_lower_slate", SLATE, .42, .30, coat=(.55, .22))
    teal = _material(doc, "KP2A_SKID_cheat_line_teal", TEAL, .32, .10, coat=(.6, .18))
    pearl_trim = _material(doc, "KP2A_SKID_pearl_trim", PEARL, .30, .05, coat=(.6, .18))
    # The report's airframe carries no KADA/VIBUM marks (the side marks would also sit on the slate). The decal
    # nodes stay, undrawn; the KP-2A asset keeps its marks.
    hidden_marks = []
    logo = {i for i, m in enumerate(doc["materials"]) if m.get("name", "").startswith(("KADA_Logo", "VIBUM_Logo"))}
    for node in doc["nodes"]:
        if "mesh" not in node:
            continue
        mesh = doc["meshes"][node["mesh"]]
        kept = [p for p in mesh["primitives"] if p.get("material") not in logo]
        if len(kept) != len(mesh["primitives"]):
            hidden_marks.append(node.get("name", ""))
            if kept:
                mesh["primitives"] = kept      # a mark split onto a door panel: drop only the mark
            else:
                del node["mesh"]

    def field(p):
        return p[:, 1] - (BOUNDARY_A + BOUNDARY_B * p[:, 0])
    painted = []
    exterior = ("KP2A_Parts_KP2A_Body",)                    # the fuselage skin and the boarding doors' skins
    for index, node in enumerate(doc["nodes"]):
        name = node.get("name", "")
        if "mesh" not in node or index not in worlds:
            continue
        # the door hinge fairings (2026-11-25) straddle the stripe too, so they take the same bands
        if not (name.endswith(exterior) or name.startswith(("KP2A_door_panel_", "KP2A_fixed_sill_", "KP2A_hinge_fixed_",
                                                              "KP2A_hinge_moving_"))):
            continue
        mesh = doc["meshes"][node["mesh"]]
        keep = []
        for primitive in mesh["primitives"]:
            if primitive.get("material") not in (white, names.get("KP2A_pearl_paint")):
                keep.append(primitive); continue
            pos = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]), float)
            w = (np.c_[pos, np.ones(len(pos))] @ worlds[index].T)[:, :3]
            if np.abs(w[:, 2]).max() > FUSELAGE_HALF or w[:, 1].min() > FUSELAGE_TOP or w[:, 1].max() < .3:
                keep.append(primitive); continue
            parts = _split_primitive(doc, binary, primitive, worlds[index], field,
                                     [(0.0, slate), (STRIPE, teal), (np.inf, white)])
            keep += parts
            painted.append(node.get("name", ""))
        mesh["primitives"] = keep
    # spinners and rear hub caps: white
    spinners = []
    satin = names.get("MI_Plastic_Satin")
    for node in doc["nodes"]:
        name = node.get("name", "")
        if "mesh" in node and (("PublicParts_Propeller" in name) or name.endswith("_black_cap")):
            for primitive in doc["meshes"][node["mesh"]]["primitives"]:
                if primitive.get("material") == satin:
                    primitive["material"] = pearl_trim; spinners.append(name)
    # nacelle cowls: white like the airframe
    cowls = []
    for node in doc["nodes"]:
        if node.get("name", "").endswith("_tilt_cowl") and "mesh" in node:
            for primitive in doc["meshes"][node["mesh"]]["primitives"]:
                primitive["material"] = white
            cowls.append(node["name"])
    return {"pearl": list(PEARL), "lower_slate": list(SLATE), "cheat_line_teal": list(TEAL),
            "boundary_plane_file": {"y_at_x0": BOUNDARY_A, "slope": BOUNDARY_B, "stripe": STRIPE},
            "painted_nodes": sorted(set(painted)), "white_spinners": sorted(set(spinners)), "white_cowls": cowls,
            "blue_panels": "pearl white", "hidden_marks": hidden_marks, "source": "KP-2A 디지털트윈모델링 (KADA, 2026-09-22) renders"}


# ---- surface finish ------------------------------------------------------------------------------------------
def apply_surface_finish(doc, binary, datum, body_tri):
    """Materials, maps, rivets, seams and baked occlusion (kp2a_surface_finish.py)."""
    import kp2a_surface_finish as finish
    worlds = world_matrices(doc)
    to_local = np.linalg.inv(worlds[datum])
    maps = finish.make_maps()
    textures = {name: finish._texture(doc, binary, png, f"KP2A_SKID_{name}") for name, png in maps.items()}
    record = {"version": finish.VERSION, "materials": finish.finish_materials(doc, binary, worlds, textures)}
    finish.skid_materials(doc, textures)
    mats = {"rivet": _material(doc, "KP2A_SKID_rivet_heads", (.30, .33, .35, 1), .38, .8),
            "seam": _material(doc, "KP2A_SKID_panel_seam", (.006, .008, .010, 1), .85, 0)}
    record["rivets"] = finish.add_rivets(doc, binary, body_tri, (BOUNDARY_A, BOUNDARY_B), datum, to_local, mats)
    worlds = world_matrices(doc)
    names = {m.get("name"): i for i, m in enumerate(doc["materials"])}
    painted = {names[n] for n in ("MI_CarPaint_White", "MI_CarPaint_Blue", "KP2A_SKID_pearl_trim", "KP2A_SKID_lower_slate",
                                  "KP2A_SKID_cheat_line_teal", "KP2A_SKID_skid_satin_metal", "KP2A_SKID_rubber") if n in names}
    planar_uvs(doc, binary, worlds, painted)
    record["occlusion"] = finish.bake_occlusion(doc, binary, worlds, occluder_triangles(doc, binary, worlds), painted)
    return record


# ---- build ---------------------------------------------------------------------------------------------------
def build(out_folder):
    out_folder = Path(out_folder)
    out_folder.mkdir(parents=True, exist_ok=True)
    source_meta = json.loads((SOURCE / "asset.json").read_text(encoding="utf-8"))
    raw = compose_kp2a()
    with tempfile.TemporaryDirectory() as tmp:
        composed = Path(tmp) / "kp2a_composed.glb"
        composed.write_bytes(raw)
        doc, binary = read_glb(composed)
    worlds = world_matrices(doc)
    names = {n.get("name"): i for i, n in enumerate(doc["nodes"])}
    datum = names["Flight_ground_datum"]
    body = [i for i, n in enumerate(doc["nodes"]) if n.get("name", "").endswith("KP2A_Parts_KP2A_Body")][0]
    from kp2a_boom_fairing import _triangles
    body_tri = _triangles(doc, binary, worlds, body)[0]
    mats = {"skid": _material(doc, "KP2A_SKID_skid_satin_metal", SKID_METAL, .34, .62, coat=(.25, .3)),
            "rubber": _material(doc, "KP2A_SKID_rubber", (.018, .020, .022, 1), .9, 0),
            "pearl": {m.get("name"): i for i, m in enumerate(doc["materials"])}["MI_CarPaint_White"]}
    removed = remove_wheels(doc)
    livery = apply_livery(doc, binary, worlds)
    skids = add_skids(doc, binary, worlds, datum, mats, body_tri)
    finish = apply_surface_finish(doc, binary, datum, body_tri)

    meta = copy.deepcopy(source_meta)
    meta.update(asset_id="kp2a_skid", title="KP2A-SKID UAM airframe", aliases=["kp2a_skid", "kp2a-skid", "kp2a skid"])
    meta["source"] = dict(source_meta["source"], derived_from="kp2a",
                          note="KP-2A airframe on skids in the KP-2A digital twin report livery; derived by "
                               "tools/visual_assets/build_kp2a_skid_visual.py, KP-2A files unchanged.")
    flight = meta["flight_visual"]
    # The far-fleet model (build_kp2a_compact.cjs) is reduced from a finished exterior: this one is the KP-2A's. The
    # SKID's own is built from the exterior made below, and its four entries are written after that.
    for key in ("compact_path", "compact_bytes", "compact_sha256", "compact_source_sha256"):
        flight.pop(key, None)
    unbatched = out_folder / "_unbatched_kp2a_skid.glb"
    write_glb(unbatched, doc, binary)
    from static_mesh_batch import batch_glb
    flight.update(path=FLIGHT_NAME)
    batch_glb(unbatched, meta, out_folder / FLIGHT_NAME, sha(unbatched))
    flight.update(sha256=sha(out_folder / FLIGHT_NAME), bytes=(out_folder / FLIGHT_NAME).stat().st_size,
                  variant_of={"asset_id": "kp2a", "flight_sha256": source_meta["flight_visual"]["sha256"]},
                  landing_gear=dict(skids, kind="skid", removed_nodes=removed), surface_finish=finish,
                  livery=livery, distant_path=DISTANT_NAME,
                  visual_refinement=flight.get("visual_refinement", "") + "; KP2A-SKID: skids and report livery (" + VERSION + ")")
    flight["note"] = flight.get("note", "").replace("retained KADA/VIBUM marks.", "KADA/VIBUM marks not drawn on KP2A-SKID.").rstrip() + (" KP2A-SKID: wheeled gear replaced by tubular skids on four "
                                                        "struts; pearl white without blue, slate lower fuselage, teal "
                                                        "cheat line, white spinners and cowls; cabin and rig are the KP-2A's.")
    meta["model"] = {"path": FLIGHT_NAME, "bytes": flight["bytes"], "sha256": flight["sha256"]}
    unbatched.unlink()
    for name in ("attribution.txt",):
        shutil.copy2(SOURCE / name, out_folder / name)
    (out_folder / "asset.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return meta


def finalize(folder):
    """Distant model (build_kp2a_exterior_lod.cjs) and library thumbnail for a built folder; updates asset.json."""
    import os
    import subprocess
    folder = Path(folder)
    node = os.environ.get("AERODT_NODE") or str(Path(os.environ.get("LOCALAPPDATA", "")) / "OpenAI/Codex/bin/node.exe")
    meta_path = folder / "asset.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    flight = meta["flight_visual"]
    subprocess.run([node, str(HERE / "build_kp2a_exterior_lod.cjs"), str(folder / FLIGHT_NAME), str(folder / DISTANT_NAME),
                    flight["sha256"], str(meta_path)], check=True, capture_output=True)
    flight.update(distant_path=DISTANT_NAME, distant_sha256=sha(folder / DISTANT_NAME),
                  distant_bytes=(folder / DISTANT_NAME).stat().st_size)
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([node, str(HERE / "render_aircraft_views.cjs"), "--model", str(folder / FLIGHT_NAME), "--out", tmp,
                        "--views", "thumbnail"], check=True, capture_output=True)
        thumb = Path(tmp) / "thumbnail.jpg"
        name = f"thumbnail_flight_{sha(thumb)[:12]}.jpg"
        for old in folder.glob("thumbnail_flight_*.jpg"):
            old.unlink()
        shutil.copy2(thumb, folder / name)
    meta["thumbnail"] = {"path": name, "bytes": (folder / name).stat().st_size, "sha256": sha(folder / name),
                         "source_model_sha256": flight["sha256"],
                         "renderer": "render_aircraft_views.cjs (three.js in headless Edge)"}
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return meta


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    if not args.out and not args.publish:
        raise SystemExit("--out <folder> or --publish")
    folder = TARGET if args.publish else args.out
    build(folder)
    meta = finalize(folder)
    print(json.dumps({"flight_sha256": meta["flight_visual"]["sha256"], "bytes": meta["flight_visual"]["bytes"]}, indent=2))


if __name__ == "__main__":
    main()
