"""Find the triangles of the Joby S4's exterior that nobody can see, so that the flown model leaves them out.

The airframe is made of whole parts: a fairing runs on under the skin it grows from, a bolt has an underside, a spar goes
through its fitting. This tool builds the airframe with every triangle, puts it in the poses below (tilt, control surfaces,
doors) and looks at each triangle from all round and from every seat. What is hidden in every pose, and does not even border
a triangle that shows, is written to `source/unseen.json`; `build_joby_airframe.py` drops exactly those and refuses a list
made for another shape. Run it with the data environment's python (open3d) after any change of the exterior:

    data/workspace/environment/python_venv/Scripts/python.exe tools/visual_assets/unseen_joby_faces.py
"""

from __future__ import annotations

import base64
import json
import math
import tempfile
from pathlib import Path

import numpy as np

import build_joby_airframe as B
import evtol_running_gear as R

# tilt (0 = rotors up), control surfaces, doors: degrees
POSES = ((0, 0, 0), (45, 20, 0), (90, -20, 0), (20, -10, 78), (70, 0, 0), (0, 20, 40), (10, -20, 60), (30, 10, 20), (90, 20, 78))
# and with each of them the landing gear: share of the stroke, nose leg steered, wheels rolled
GEAR = ((0, 0, 0), (1, 0, 40), (.4, 50, 80), (.4, -50, 120), (.4, 25, 160), (0, -25, 200), (1, 40, 240), (.4, 0, 280), (.4, -40, 320))
DIRECTIONS = 220
BARY = np.array([[1 / 3] * 3, [.8, .1, .1], [.1, .8, .1], [.1, .1, .8], [.05, .475, .475], [.475, .05, .475], [.475, .475, .05]])


def turn(axis, degrees):
    x, y, z = np.array(axis, float) / np.linalg.norm(axis)
    k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    m = np.eye(4)
    m[:3, :3] += math.sin(math.radians(degrees)) * k + (1 - math.cos(math.radians(degrees))) * k @ k
    return m


def posed(doc, axes, tilt, surface, door, gear=(0, 0, 0)):
    """World matrix of every node in one pose."""
    wheels = R.moves(R.record(R.JOBY), *gear)[0]
    links = {name: (link, k) for link in B.link_records() for k, name in enumerate((link["barrel_node"], link["piston_node"]))}
    out, todo = {}, [(i, np.eye(4)) for i in doc["scenes"][doc.get("scene", 0)]["nodes"]]
    while todo:
        i, up = todo.pop()
        node, m = doc["nodes"][i], B.node_matrix(doc["nodes"][i])
        name = node.get("name", "")
        if name in links:
            m = np.asarray(B.link_pose(links[name][0], tilt)[links[name][1]])
        elif name.startswith("Joby_hinge_"):
            m = m @ turn((1, 0, 0), -tilt)
        elif name in wheels:
            m = m @ wheels[name]
        elif name in axes:
            m = m @ turn(axes[name], surface)
        elif name in ("Ground_door_left", "Ground_door_right"):
            m = m @ turn((0, 1, 0), door if name.endswith("left") else -door)
        out[i] = up @ m
        todo += [(c, out[i]) for c in node.get("children", [])]
    return out


def look(doc, blob, axes, eyes, said=print):
    """{(node, material): which triangles show in some pose} of the opaque exterior."""
    import open3d as o3d
    parts = []
    for i, node in enumerate(doc["nodes"]):
        if "mesh" not in node or max(np.abs(node.get("scale", [1]))) < .01:
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            material = doc["materials"][p["material"]]
            parts.append((i, node["name"], material["name"], material.get("alphaMode", "OPAQUE") == "OPAQUE",      # lettering and glass hide nothing
                          np.asarray(B.read_accessor(doc, blob, p["attributes"]["POSITION"]), float),
                          np.asarray(B.read_accessor(doc, blob, p["indices"]), int).reshape(-1, 3)))
    outside = [k for k, p in enumerate(parts) if p[2] in B.PAINTS.values()]
    seen = {k: np.zeros(len(parts[k][5]), bool) for k in outside}
    k = np.arange(DIRECTIONS) + .5
    z, t = 1 - 2 * k / DIRECTIONS, np.pi * (1 + 5 ** .5) * k
    ball = np.column_stack((np.sqrt(1 - z * z) * np.cos(t), z, np.sqrt(1 - z * z) * np.sin(t)))
    for pose, gear in zip(POSES, GEAR, strict=True):
        worlds, scene, points = posed(doc, axes, *pose, gear), o3d.t.geometry.RaycastingScene(), {}
        for j, (i, _, _, solid, p, f) in enumerate(parts):
            if i not in worlds:
                continue
            points[j] = p @ worlds[i][:3, :3].T + worlds[i][:3, 3]
            if solid:
                scene.add_triangles(o3d.core.Tensor(points[j].astype(np.float32)), o3d.core.Tensor(f.astype(np.uint32)))
        for j in outside:
            left = np.flatnonzero(~seen[j])
            corners = points[j][parts[j][5][left]]
            facing = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
            facing /= np.maximum(np.linalg.norm(facing, axis=1, keepdims=True), 1e-15)
            starts = np.einsum("bk,tkc->tbc", BARY, corners) + facing[:, None] * 2e-4
            for c in range(0, len(left), 4000):
                P, n = starts[c:c + 4000], facing[c:c + 4000]
                shows, front = np.zeros(len(P), bool), n @ ball.T > .04
                for b in range(len(BARY)):
                    rest = np.flatnonzero(~shows)
                    ti, di = np.nonzero(front[rest])
                    if len(ti):
                        rays = np.column_stack((P[rest[ti], b], ball[di])).astype(np.float32)
                        hit = scene.test_occlusions(o3d.core.Tensor(rays)).numpy()
                        shows[rest[ti[~hit]]] = True
                    rest = np.flatnonzero(~shows)
                    way = eyes[None] - P[rest, b][:, None]
                    far = np.linalg.norm(way, axis=2)
                    way /= far[..., None]
                    ti, ei = np.nonzero(np.einsum("tec,tc->te", way, n[rest]) > .02)
                    if len(ti):
                        rays = np.column_stack((P[rest[ti], b], way[ti, ei])).astype(np.float32)
                        clear = scene.cast_rays(o3d.core.Tensor(rays))["t_hit"].numpy() > far[ti, ei]
                        shows[rest[ti[clear]]] = True
                seen[j][left[c:c + 4000][shows]] = True
        said(pose, "hidden", int(sum((~s).sum() for s in seen.values())), flush=True)
    return {(parts[j][1], parts[j][2]): (parts[j][4], parts[j][5], seen[j]) for j in outside}


def beside(points, faces, seen):
    """`seen` and every triangle that shares a side with one of them, so no rim shows at an angle nobody looked from."""
    _, place = np.unique(np.round(points, 5), axis=0, return_inverse=True)
    corner = place.reshape(-1)[faces]
    side = np.sort(corner[:, [[0, 1], [1, 2], [2, 0]]], axis=2)
    side = side[..., 0] * (corner.max() + 1) + side[..., 1]
    return seen | np.isin(side, side[seen]).any(axis=1)


def main():
    cockpit = json.loads((B.AIRCRAFT / "asset.json").read_text(encoding="utf-8"))["cockpit"]
    eyes = [cockpit["eye"]] + [v["eye"] for v in cockpit["viewpoints"]]
    eyes = np.array(eyes + [[x, y, s] for x in (.6, .3, -.1, -.3) for y in (.7, .95) for s in (-.2, 0, .2)], float)
    with tempfile.TemporaryDirectory() as folder:
        whole = Path(folder) / "whole.glb"
        record = B.build(B.AIRCRAFT / B.SOURCE, whole, cull=False)
        doc, blob = B.read_glb(whole)
    lists, gone, total = {}, 0, 0
    for (node, material), (points, faces, seen) in sorted(look(doc, blob, record["control_surface_axes"], eyes).items()):
        hidden = ~beside(points, faces, seen)
        total += len(faces)
        if hidden.sum() < 8:
            continue
        gone += int(hidden.sum())
        lists[f"{node}|{material}"] = {"triangles": len(faces), "hidden": int(hidden.sum()),
                                      "faces": base64.b64encode(np.packbits(hidden).tobytes()).decode()}
    value = {"tool": "tools/visual_assets/unseen_joby_faces.py", "shape": record["exterior_shape"], "poses": [list(p) for p in POSES], "gear_poses": [list(p) for p in GEAR],
             "triangles": total, "hidden": gone, "lists": lists}
    B.UNSEEN.write_text(json.dumps(value, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps({"triangles": total, "hidden": gone, "by_part": {k: v["hidden"] for k, v in lists.items()}}, indent=1))


if __name__ == "__main__":
    main()
