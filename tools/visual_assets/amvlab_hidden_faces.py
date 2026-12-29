"""Find the faces of the AMVLab eVTOL's exterior that nothing outside or aboard can ever see (2026-12-29).

    python amvlab_hidden_faces.py [--output <source>/hidden_faces.npz]        # the python_venv: it needs open3d

Parts are modelled whole and set into one another: a bearing in its housing, a wing through its fairing. Of each face 36
points are tried in 200 directions, on both sides where its paint shows both. It is seen if a hundredth of the
view from one of them is open sky, or if it stands in sight of someone aboard. What turns, tilts, slides or opens
hides nothing here except what always sits in the same place: a hub and its nacelle, tried at eight angles of the hub; a
wheel and its fairing, tried at every 15 degrees of the wheel; the main gear's leaf, whose root the fuselage and whose foot
the fairing hides at either end of its stroke. Glass and blades hide nothing. So a face left out stays out of sight at any
tilt, deflection, door or turn of a wheel. The result, one bit a face in the order build_amvlab_airframe.py's parts have, is
pinned in the asset's source/ folder: run it again only when the shapes change.
"""
from __future__ import annotations

import argparse
import math
from pathlib import Path

import numpy as np
import open3d as o3d

import amvlab_airframe_geometry as G
import build_amvlab_airframe as tool
import evtol_running_gear as R
from split_rotor_nodes import read_accessor, read_glb

BOTH_SIDES = ("white", "navy")                                # drawn from behind too


def spots(rows, edge=.04):
    """Points spread over a triangle, close to its corners and edges too, as shares of its three corners."""
    grid = np.array([(i, j, rows - i - j) for i in range(rows + 1) for j in range(rows + 1 - i)], float) / rows
    return grid * (1 - 3 * edge) + edge


# points and directions tried on what is still unseen, and the share of the view (weighed by how squarely it is seen)
# that counts as seen
PASSES = ((spots(2), 24, .06), (spots(7), 200, .01))
CABIN = np.array([(x, y, z) for x in (.3, .7, 1.1, 1.5, 1.8) for y in (.60, .80, .98) for z in (-.22, 0., .22)])
LIFT = 3e-5                                                   # rays set off this far over the face (0.06 mm)


def directions(count, turn):
    """Evenly spread over the sphere, turned by one golden step from pass to pass."""
    i = np.arange(count) + .5
    z, a = 1 - 2 * i / count, i * math.pi * (3 - math.sqrt(5)) + turn
    r = np.sqrt(1 - z * z)
    return np.column_stack((r * np.cos(a), r * np.sin(a), z))


def scene_of(meshes):
    scene = o3d.t.geometry.RaycastingScene()
    for mesh in meshes:
        scene.add_triangles(mesh.p.astype(np.float32), mesh.f.astype(np.uint32))
    return scene


def clear(scene, start, way, far=np.inf, batch=6_000_000):
    out = np.empty(len(start), bool)
    for k in range(0, len(start), batch):
        rays = np.column_stack((start[k:k + batch], way[k:k + batch])).astype(np.float32)
        out[k:k + batch] = ~scene.test_occlusions(o3d.core.Tensor(rays), tnear=0., tfar=float(far)).numpy()
    return out


def seen(mesh, scenes, both=False, cabin=False):
    """One flag a face of `mesh`: more than SHARE of the view from one of its points leaves one of the scenes."""
    tri = mesh.p[mesh.f]
    normal = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-20)
    out = np.zeros(len(tri), bool)
    for side in ((1, -1) if both else (1,)):
        for turn, (points, count, enough) in enumerate(PASSES):
            ways = directions(count, turn * 2.4)
            for spot in points:
                left = np.nonzero(~out)[0]
                start = np.tensordot(spot, tri[left], axes=(0, 1)) + normal[left] * side * LIFT
                square = normal[left] @ ways.T * side
                face, way = np.nonzero(square > .02)
                for scene in scenes:
                    free = clear(scene, start[face], ways[way])
                    share = np.bincount(face, free * square[face, way], len(left)) / (count / 4)
                    out[left[share > enough]] = True
        if cabin:                                            # and from where people aboard have their eyes
            for spot in spots(3):
                for eye in CABIN:
                    left = np.nonzero(~out)[0]
                    start = np.tensordot(spot, tri[left], axes=(0, 1)) + normal[left] * side * LIFT
                    to = eye - start
                    faces = np.sum(to * normal[left], axis=1) * side > 0
                    out[left[faces]] |= clear(scenes[0], start[faces], to[faces], 1.)
    return out


def cabin_walls():
    """The lining, floor and cockpit of the cabin rig: they never move, and hide the skin's inner side."""
    doc, blob = read_glb(tool.AIRCRAFT / tool.SOURCE)
    worlds, _ = tool.world_matrices(doc)
    out = []
    for i, node in enumerate(doc["nodes"]):
        if node.get("name") in ("Cabin_liner_cabin", "Cabin_floor", "Cockpit_KP2A_static") and i in worlds:
            for p in doc["meshes"][node["mesh"]]["primitives"]:
                points = np.asarray(read_accessor(doc, blob, p["attributes"]["POSITION"]), float) @ worlds[i][:3, :3].T + worlds[i][:3, 3]
                faces = np.asarray(read_accessor(doc, blob, p["indices"]), int).reshape(-1, 3)
                out.append(G.Mesh(points, points * 0, points[:, :2] * 0, faces))
    return out


def all_round(mesh, centre, flags):
    """What of a wheel shows at one angle shows at every other: a band of a turned part is kept or left out whole."""
    corner = mesh.p[mesh.f] - centre
    reach, across = np.hypot(corner[..., 0], corner[..., 1]), corner[..., 2]
    band = np.round(np.column_stack((reach.min(1), reach.max(1), across.min(1), across.max(1))), 4)
    which = np.unique(band, axis=0, return_inverse=True)[1].reshape(-1)
    return np.bincount(which, flags)[which] > 0


def gear(parts, solid, done=frozenset()):
    """The same flags for the pieces of the landing gear that move (evtol_running_gear.py)."""
    out, spec = {}, R.AMVLAB
    at, bend = R.pivots(spec), R.leaf_table(spec)[-1][1]
    for node, by in parts.items():
        if not node.startswith("gear_") or all(tool.shade_key(node, m) in done | set(out) for m in by):
            continue
        key, own = node[5:], solid(by)
        scenes = [scene_of(own)]
        if key.endswith("_wheel"):
            fairing = solid(parts[node.replace("_wheel", "_piston")])
            scenes = [scene_of(own + [q.turned(R.turn((0, 0, 1), a)[:3, :3], at[key]) for q in fairing]) for a in range(0, 90, 15)]     # four of everything round it
        elif key.endswith("_piston"):
            scenes = [scene_of(own + solid(parts[node.replace("_piston", "_wheel")]))]
        elif key.endswith("_leg"):                            # its body turns back by what the leaf turns, its fairing has risen
            back = R.turn((1, 0, 0), bend if "_R_" in key else -bend)[:3, :3]
            standing, fairing = solid(parts["body"]) + cabin_walls(), solid(parts[node.replace("_leg", "_piston")])
            risen = [G.Mesh(q.p + [0, spec["max"], 0], q.n, q.uv, q.f) for q in fairing]
            scenes = [scene_of(own + standing + fairing), scene_of(own + [q.turned(back, at[key]) for q in standing + risen])]
        for m, mesh in by.items():
            flags = seen(mesh, scenes, m in BOTH_SIDES)
            out[tool.shade_key(node, m)] = all_round(mesh, at[key], flags) if key.endswith("_wheel") else flags
    return out


def bake():
    parts, _, links = tool.exterior(folder=tool.AIRCRAFT)
    solid = lambda by: [mesh for m, mesh in by.items() if not m.startswith("glass") and m != "carbon"]
    out = {}

    def note(key, mesh, flags):
        out[key] = out[key] | flags if key in out else flags

    body = scene_of(solid(parts["body"]) + cabin_walls())
    for m, mesh in parts["body"].items():
        note(tool.shade_key("body", m), mesh, seen(mesh, [body], m in BOTH_SIDES, cabin=True))
    for nacelle, hub, index in (("nacelle_4", "rotor_4", 4), ("nacelle_1", "rotor_1", 1)):
        axis, centre = tool.hub_axes(index)[0], G.hub_point(index)
        turned = []
        for k in range(8):
            a = k * math.tau / 8 / 5 * 3 + .1                 # over the hub's own five-fold pattern
            x, y, z = axis
            c, s = math.cos(a), math.sin(a)
            K = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
            turned.append(np.eye(3) + s * K + (1 - c) * K @ K)
        for m, mesh in parts[nacelle].items():
            scenes = [scene_of(solid(parts[nacelle]) + [q.turned(R, centre) for q in solid(parts[hub])]) for R in turned]
            note(tool.shade_key(nacelle, m), mesh, seen(mesh, scenes, m in BOTH_SIDES))
        for m, mesh in parts[hub].items():
            if m != "carbon":
                scenes = [scene_of(solid(parts[hub]) + [q.turned(R.T, centre) for q in solid(parts[nacelle])]) for R in turned]
                note(tool.shade_key(hub, m), mesh, seen(mesh, scenes, m in BOTH_SIDES))
    for key, flags in gear(parts, solid, set(out)).items():
        out[key] = flags
    for name, by in links.items():
        scaled = {m: G.Mesh(mesh.p * G.M, mesh.n, mesh.uv, mesh.f) for m, mesh in by.items()}
        for m, mesh in scaled.items():
            note(f"{name}|{m}", mesh, seen(mesh, [scene_of(list(scaled.values()))]))
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=tool.AIRCRAFT / tool.HIDDEN)
    args = parser.parse_args()
    flags = bake()
    for key, value in sorted(flags.items()):
        print(f"{key}: {len(value)} faces, {int((~value).sum())} never seen")
    stored = {f"{key}|count": np.array(len(value), np.int32) for key, value in flags.items()}
    stored.update({f"{key}|seen": np.packbits(value) for key, value in flags.items()})
    np.savez_compressed(args.output, **stored)
