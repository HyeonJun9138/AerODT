"""KP-2A airframe parts, modelled in Blender: skins, corner fairings, booms, hinges, fairings and fittings.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P kp2a_parts.py -- <kp2a folder> <parts.glb>

Everything is in the KP-2A's file units and axes (+x nose, +y up, +z starboard; 1 unit = 1.360197 m). The shapes come from
kp2a_skins.py, which fits them to the acquired airframe. A part's node is named "<node it belongs to>__<part>";
tools/visual_assets/kp2a_remodel.py puts it there and takes the coarse mesh it replaces away. Materials carry the names
the flight model already uses, so the parts join its static batches.
"""
import math, os, sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import aero_kit as kit                                                                       # noqa: E402
import kp2a_skins as skins                                                                   # noqa: E402
import kp2a_fittings as fittings                                                             # noqa: E402
from kp2a_skins import BOOM_Z, CENTRE_Z, GAP, AILERON, RUDDERVATOR, smooth, unit             # noqa: E402
from glb_scene import accessor, read_glb, world_matrices                                     # noqa: E402

EXPORT = "AeroDTExport_kari_kp2a_"
WING = EXPORT + "03_KP2A_Parts_KP2A_Wing"
BODY = EXPORT + "14_KP2A_Parts_KP2A_Body"
BOOM = {"R": EXPORT + "12_KP2A_Parts_KP2A_Boom1_R", "L": EXPORT + "13_KP2A_Parts_KP2A_Boom1_L"}
DATUM = "Flight_ground_datum"
UV_PER_UNIT = .20                      # the acquired skin's texture density: the clear coat's flakes keep their size


def materials():
    m = kit.material
    return {"white": m("MI_CarPaint_White", (.84, .86, .88), 0, .36, .6, .19), "blue": m("MI_CarPaint_Blue", (.018, .057, .156), 0, .31, .6, .17),
            "silver": m("MI_CarPaint_Silver", (.46, .50, .53), .35, .43), "paint": m("KP2A_pearl_paint", (.84, .86, .88), .05, .36, .6, .19),
            "graphite": m("KP2A_graphite_composite", (.055, .065, .071), .03, .72), "steel": m("KP2A_brushed_steel", (.48, .54, .56), .82, .3),
            "titanium": m("KP2A_satin_titanium", (.32, .38, .41), .71, .43), "shadow": m("KP2A_recess_shadow", (.008, .012, .016), 0, .91),
            "leg": m("KP2A_gear_leg_paint", (.56, .59, .62), .3, .34), "chrome": m("KP2A_gear_chrome", (.92, .93, .94), 1, .05),
            "alloy": m("KP2A_wheel_alloy", (.46, .48, .51), .7, .34), "tyre": m("KP2A_tyre_rubber", (.021, .022, .024), 0, .86),
            "green": m("AircraftLight_Green", (.05, .8, .3), 0, .1), "red": m("AircraftLight_Red", (.8, .05, .05), 0, .1),
            "lamp": m("AircraftLight_White", (.9, .9, .9), 0, .1)}


def across(p, n, wrap):
    """Texture coordinate across the airframe, in file units: with x along it, no paint flake is drawn out into a streak.

    `wrap` is "wing" (one run round the box wing: span out, up the fin, in and down the tail), a function that gives the
    centre and radius of a round body at x, or None: the face's own widest direction."""
    if wrap == "wing":
        return p[0], abs(p[2]) + p[1]
    if wrap is not None:
        y, z, radius = wrap(p[0])
        return p[0], math.atan2(p[2] - z, p[1] - y) * radius
    a = [abs(v) for v in n]
    return (p[0], p[2]) if a[1] >= max(a[0], a[2]) else (p[0], p[1]) if a[2] >= a[0] else (p[2], p[1])


class Part(kit.Part):
    """aero_kit's part with even texture coordinates and indexed meshes."""

    def mesh(self, points, faces, mat, flip=False):
        s = self.slot(mat)
        v = [self.bm.verts.new(kit.g2b(p)) for p in points]
        for f in faces:
            a = [v[i] for i in (f[::-1] if flip else f)]
            face = self.bm.faces.new(a)
            face.material_index, face.smooth = s, True

    def finish(self, sharp=48., wrap=None):
        self.bm.normal_update()
        for f in self.bm.faces:
            g = lambda c: (c.x, c.z, -c.y)                       # Blender: x, -z, y                    # noqa: E731
            uv = [across(g(l.vert.co), g(f.normal), wrap) for l in f.loops]
            if callable(wrap):                                   # a face over the seam below the body stays in one piece
                turn = 2 * math.pi * wrap(uv[0][0])[2]
                uv = [(u, v - turn * round((v - uv[0][1]) / turn)) for u, v in uv]
            for l, (u, v) in zip(f.loops, uv):
                l[self.uv].uv = (u * UV_PER_UNIT, 1 - v * UV_PER_UNIT)
        return self.object(sharp=sharp)


def acquired(folder):
    """World triangles of the acquired wing (with its moving surfaces), of the fuselage's outer skin and of its doors."""
    doc, raw = read_glb(Path(folder) / "detailed_cabin_model.glb")
    worlds = world_matrices(doc)
    wing, body, doors = [], [], []
    for i, n in enumerate(doc["nodes"]):
        name = n.get("name", "")
        moving = name.startswith("KP2_control_surface_") and not name.endswith("rail")
        door = name.startswith("Ground_door_")
        if "mesh" not in n or not (name in (WING, BODY) or moving or door):
            continue
        for p in doc["meshes"][n["mesh"]]["primitives"]:
            if (name == BODY or door) and doc["materials"][p["material"]]["name"] != "MI_CarPaint_White":
                continue
            q = np.asarray(accessor(doc, raw, p["attributes"]["POSITION"]), float)
            q = (np.c_[q, np.ones(len(q))] @ worlds[i].T)[:, :3]
            t = q[(np.asarray(accessor(doc, raw, p["indices"]), int) if "indices" in p else np.arange(len(q))).reshape(-1, 3)]
            (body if name == BODY else doors if door else wing).append(t)
    return np.concatenate(wing), np.concatenate(body), np.concatenate(doors)


# ---- box wing --------------------------------------------------------------------------------------------------------
def ring_grid(part, rings, mat, side, closed=True):
    part.grid(rings, mat, close_v=closed, flip=side < 0)


def pair_wall(part, ring, mat, flip):
    """A flat end wall: the ring's points joined across from its first to its last."""
    n = len(ring) // 2
    rows = [ring[:n + 1], ring[::-1][:n + 1]]
    part.grid(rows, mat, flip=flip)


def wing_parts(wing, m):
    runs = wing.rings()
    a = skins.AFT + skins.SECTION - 2                        # index of the leading edge in a ring
    n = 2 * a + 1
    lip = skins.AFT - 1
    objects = []
    part = Part(f"{WING}__skin")
    colours = {"front": "white", "aileron_bay": "white", "front_tip": "white", "corner_low": "blue", "fin": "blue",
               "corner_high": "blue", "upper": "white", "corner_tail": "blue", "tail_top": "blue", "ruddervator_bay": "white",
               "tail_root": "white"}
    for side in (1, -1):
        placed = {k: wing.place(r, side) for k, r in runs.items()}
        for name, rings in placed.items():
            mat = m[colours[name]]
            if name.endswith("_bay"):
                kind = name[:-4]
                ring_grid(part, rings[:, lip:n - lip], mat, side, closed=False)
                stations = np.linspace(AILERON[0] - GAP, AILERON[1] + GAP, len(rings)) if kind == "aileron" else \
                    np.linspace(RUDDERVATOR[1] + GAP, RUDDERVATOR[0] - GAP, len(rings))
                cove = np.stack([wing.place(wing.cove(kind, s), side) for s in stations])
                part.grid(cove, mat, flip=side > 0)
                for k, back in ((0, side < 0), (-1, side > 0)):
                    # the rib that closes the bay: trailing edge to the lips, then on to the cove's floor
                    ring = np.vstack((rings[k][:lip], cove[k], rings[k][n - lip:]))
                    pair_wall(part, ring, mat, back)
            elif name == "tail_root":
                ring_grid(part, rings, mat, side)
            else:
                ring_grid(part, rings, mat, side)
        # open panel joints either side of the corner fairings: a dark line sunk between two paint edges
        for before, after in (("front_tip", "corner_low"), ("corner_high", "upper"), ("upper", "corner_tail"), ("tail_top", "ruddervator_bay")):
            ring = placed[before][-1]
            step = placed[after][1 if after != "ruddervator_bay" else 0]
            groove(part, ring, placed[before][-2], m["shadow"], side)
    objects.append(part.finish(60., "wing"))
    return objects, runs


def groove(part, ring, before, mat, side, width=.0021):
    """The panel joint: a flat dark band just proud of the shared ring, 3 mm wide, following the section."""
    along = unit(ring - before)
    t = unit(np.roll(ring, -1, 0) - np.roll(ring, 1, 0))
    t[0], t[-1] = unit(ring[1] - ring[0]), unit(ring[-1] - ring[-2])
    out = unit(np.cross(t, along)) * (1 if side > 0 else -1)
    centre = ring.mean(axis=0)
    if np.einsum("ij,ij->i", out, ring - centre).sum() < 0:
        out = -out
    rows = [ring + along * w + out * h for w, h in ((-width, -.0002), (-width * .6, .00045), (width * .6, .00045), (width, -.0002))]
    normal = np.cross(rows[2][len(ring) // 3] - rows[1][len(ring) // 3], rows[1][len(ring) // 3 + 1] - rows[1][len(ring) // 3])
    part.grid(rows, mat, flip=normal @ out[len(ring) // 3] < 0)


def moving_parts(wing, m):
    objects = []
    for number, kind, side in ((3, "aileron", 1), (0, "aileron", -1), (1, "ruddervator", 1), (2, "ruddervator", -1)):
        # the hinge is raked to the ruddervator's ends, so its upper end swings outward: it stops 7 mm short of the gap
        span = AILERON if kind == "aileron" else (RUDDERVATOR[0], RUDDERVATOR[1] - .005)
        order = np.linspace(*span, 9) if kind == "aileron" else np.linspace(*span[::-1], 9)
        rings = np.stack([wing.place(wing.moving_section(kind, s), side) for s in order])
        part = Part(f"KP2_control_surface_{number}__skin")
        ring_grid(part, rings, m["blue"], side)
        pair_wall(part, rings[0], m["blue"], side < 0)
        pair_wall(part, rings[-1], m["blue"], side > 0)
        fittings.surface_fittings(part, wing, kind, side, m)
        objects.append(part.finish(50., "wing"))
    return objects


def boom_parts(m):
    objects = []
    for side in "RL":
        part = Part(f"{BOOM[side]}__skin")
        rows = skins.boom_grid(side)
        # the after end closes at once (the tail cap is cut on ahead of it), the nose rolls over into the tilt cradle
        aft = [np.column_stack((np.full(rows.shape[1], x), rows[0][:, 1:].mean(0) + (rows[0][:, 1:] - rows[0][:, 1:].mean(0)) * k))
               for x, k in ((-1.4926, 0.), (-1.4926, .7))]
        front = [np.column_stack((np.full(rows.shape[1], x), rows[-1][:, 1:].mean(0) + (rows[-1][:, 1:] - rows[-1][:, 1:].mean(0)) * k))
                 for x, k in ((1.949, .985), (1.950, .95), (1.950, 0.))]
        part.grid([*aft, *rows, *front], m["white"], close_v=True)
        objects.append(part.finish(60., lambda x, side=side: (1.627, BOOM_Z[side], .13)))
    return objects


def main():
    folder, output = sys.argv[sys.argv.index("--") + 1:][:2]
    kit.reset()
    m = materials()
    wing_triangles, body_triangles, door_triangles = acquired(folder)
    wing = skins.BoxWing(wing_triangles)
    objects, runs = wing_parts(wing, m)
    objects += moving_parts(wing, m)
    objects += boom_parts(m)
    points, faces, record = skins.fuselage(body_triangles)
    body = Part(f"{BODY}__skin")
    body.mesh(points, faces, m["white"])
    objects.append(body.finish(50., lambda x: (1.10 + .50 * float(smooth((-.1 - x) / 2.25)), CENTRE_Z, .52)))
    objects += fittings.build(Part, wing, runs, np.vstack((points, door_triangles.reshape(-1, 3))),
                              np.vstack((faces, len(points) + np.arange(3 * len(door_triangles)).reshape(-1, 3))), m, DATUM)
    count = kit.triangles()
    print("KP2A PARTS", sum(count.values()), record)
    for name, n in sorted(count.items()):
        print("  ", name, n)
    bpy.context.view_layer.update()
    kit.export(str(Path(output)))


main()
