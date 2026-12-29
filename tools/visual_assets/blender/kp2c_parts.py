"""KP-2C test vehicle: moulded shell, landing gear and boom saddles, modelled in Blender.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P kp2c_parts.py -- <kp2a folder> <parts.glb>

The KP-2C keeps the KP-2A's outside shape at a 2.4 m span. Its wing, coves and control surfaces are the sections that
kp2a_skins.py fits to the acquired airframe, on fewer stations; its fuselage has no windows or doors, so it is read
here as one closed moulding from tail cap to nose. The gear stands on the acquired wheels' places. Metres, +Z nose,
+X port, +Y up. A node is named "<node it belongs to>__<part>"; kp2c_details.py places them, with the finishes of the
built vehicle (tools/visual_assets/build_civilian_airframes.py --vdt-rig).
"""
import json, math, sys
from pathlib import Path

import bmesh
import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import aero_kit as kit                                                                       # noqa: E402
import kp2a_skins as skins                                                                   # noqa: E402
from kp2a_skins import AILERON, CENTRE_Z, RUDDERVATOR, smooth, unit                           # noqa: E402
from glb_scene import accessor, read_glb, world_matrices                                     # noqa: E402
import kp2c_gear_spec as gear                                                                # noqa: E402

SPAN = 2.4
TYRE_BOTTOM = gear.GROUND
BOOM_X, BOOM_Y, BOOM_HALF = .53058, .341, .0165         # as kp2c_details.py draws the carbon tubes
skins.AFT, skins.SECTION = 5, 9                          # chordwise points of this smaller shell
GAP = skins.GAP = .0085                                  # 2.8 mm at this size: its coves are drawn with fewer facets


class Part(kit.Part):
    def finish(self, sharp=50.):
        """Weld, turn every closed island outward and write it out with blank texture coordinates."""
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=2e-6)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        for f in self.bm.faces:
            for l in f.loops:
                l[self.uv].uv = (0, 0)
        return self.object(sharp=sharp)


# ---- the acquired airframe, in the KP-2A's file units and in the KP-2C's metres --------------------------------------
class Blueprint:
    def __init__(self, folder):
        folder = Path(folder)
        self.doc, self.raw = read_glb(folder / "model.glb")
        self.worlds = world_matrices(self.doc)
        flown, _ = read_glb(folder / "detailed_cabin_model.glb")
        places = world_matrices(flown)
        def shaft(doc, worlds, code):
            return next(worlds[i][:3, 3] for i, n in enumerate(doc["nodes"]) if n.get("name", "").endswith(code) and i in worlds)
        ends = ["_PropellerA_CW_L", "_PropellerB_CCW_L"]
        (a, b), (c, d) = ([shaft(doc, w, e) for e in ends] for doc, w in ((self.doc, self.worlds), (flown, places)))
        self.ratio = (a[0] - b[0]) / (c[0] - d[0])        # model.glb units per file unit
        self.offset = a - c * self.ratio
        self.offset[2] = -CENTRE_Z * self.ratio
        record = json.loads((folder / "asset.json").read_text(encoding="utf-8"))
        self.scale = SPAN / record["display"]["extent"]["z"]
        self.middle = (a[0] + b[0]) / 2
        self.ground = min(p[:, 1].min() for p in self.points("_KP2A_Gear"))

    def points(self, suffix):
        for i, n in enumerate(self.doc["nodes"]):
            if "mesh" in n and n["name"].endswith(suffix):
                for p in self.doc["meshes"][n["mesh"]]["primitives"]:
                    if self.doc["materials"][p["material"]]["name"] == "MI_Plastic_Rough" and "Body" in suffix:
                        continue                                          # the inner moulding
                    q = np.asarray(accessor(self.doc, self.raw, p["attributes"]["POSITION"]), float)
                    f = np.asarray(accessor(self.doc, self.raw, p["indices"]), int).reshape(-1)
                    yield (q @ self.worlds[i][:3, :3].T + self.worlds[i][:3, 3])[f]

    def triangles(self, *suffixes):
        return np.concatenate([(p - self.offset) / self.ratio for s in suffixes for p in self.points(s)]).reshape(-1, 3, 3)

    def metres(self, p):
        """File units of the KP-2A to the KP-2C's own axes."""
        q = np.asarray(p, float) * self.ratio + self.offset
        return np.stack((-q[..., 2], q[..., 1] - self.ground, q[..., 0] - self.middle), axis=-1) * self.scale \
            + [0, TYRE_BOTTOM, 0]


# ---- fuselage --------------------------------------------------------------------------------------------------------
def moulding(body):
    """Closed fuselage: rays from a centre line, turning about a centre in the nose, eased into one sheet."""
    turn = 1.45                                                     # station where the rays start to swing forward
    x = np.linspace(-2.385, turn, 108)
    mid = lambda v: 1.10 + .50 * smooth((-.1 - v) / 2.25)                                     # noqa: E731
    swing = np.linspace(0, math.pi / 2, 31)[1:]
    origin = np.r_[np.c_[x, mid(x)], np.tile([turn, mid(turn)], (len(swing), 1))]
    lean = np.r_[np.zeros(len(x)), swing]
    angles = np.linspace(0, 2 * math.pi, 56, endpoint=False)
    A, E1, E2 = body[:, 0], body[:, 1] - body[:, 0], body[:, 2] - body[:, 0]
    data = np.full((len(lean), len(angles)), np.nan)
    ways = np.empty((*data.shape, 3))
    for i, (o, t) in enumerate(zip(origin, lean)):
        start = np.array([o[0], o[1], CENTRE_Z])
        for j, a in enumerate(angles):
            d = ways[i, j] = (math.sin(t), math.cos(t) * math.sin(a), math.cos(t) * math.cos(a))
            h = np.cross(d, E2)
            det = np.einsum("ij,ij->i", E1, h)
            ok = np.abs(det) > 1e-12
            f = np.where(ok, 1 / np.where(ok, det, 1), 0)
            s = start - A
            u = f * np.einsum("ij,ij->i", s, h)
            q = np.cross(s, E1)
            v, reach = f * (q @ d), f * np.einsum("ij,ij->i", E2, q)
            hit = ok & (u >= -1e-6) & (v >= -1e-6) & (u + v <= 1 + 1e-6) & (reach > .02)
            if hit.any():
                data[i, j] = reach[hit].max()
    mirror = (len(angles) // 2 - np.arange(len(angles))) % len(angles)
    data = np.where(np.isnan(data), data[:, mirror], data)
    data = np.fmax(data, data[:, mirror]) * .5 + np.fmin(data, data[:, mirror]) * .5          # one shape either side
    known = ~np.isnan(data)
    start = np.where(known, data, np.nanmean(data))
    step = np.r_[np.full(len(x), x[1] - x[0]), np.full(len(swing), 1.05 * (swing[1] - swing[0]))]
    sheet = settle(known.astype(float), start, 6000. * (.02 / step) ** 4, .35)
    off = np.abs(sheet - data)[known]
    points = np.stack([np.r_[o, CENTRE_Z] + ways[i] * sheet[i][:, None] for i, o in enumerate(origin)])
    # stations for the mesh: close where the section changes, the tail end closed by an elliptical cap
    keep = np.unique(np.r_[np.arange(0, 60, 4), np.arange(60, 108, 4), np.arange(108, 135, 2), 135, 136])
    rows = [points[k] for k in keep]
    tail = points[0]
    centre, slope = tail.mean(axis=0), unit(points[0].mean(axis=0) - points[4].mean(axis=0))
    radius = np.linalg.norm(tail - centre, axis=1).mean()
    narrowing = (np.linalg.norm(points[4] - points[4].mean(0), axis=1).mean() - radius) / np.linalg.norm(points[4].mean(0) - centre)
    cap = []
    for t in np.radians([80, 64, 48, 32, 16]):
        cap.append(centre + slope * radius * .95 * math.sin(t) + (tail - centre) * (math.cos(t) - narrowing * .4 * math.sin(2 * t)))
    tip = np.tile(centre + slope * radius * .95, (len(tail), 1))
    nose = np.tile(points[-1].mean(axis=0), (len(tail), 1))
    return np.stack([tip, *cap, *rows, nose]), {"off_max": round(float(off.max()), 4), "off_95": round(float(np.percentile(off, 95)), 4)}


def settle(w, start, along, around):
    """The least-curved sheet near `start` (conjugate gradients); `along` is the stiffness of each station."""
    along = along[1:-1, None]

    def apply(r):
        d = along * (r[:-2] - 2 * r[1:-1] + r[2:])
        out = w * r
        out[:-2] += d
        out[1:-1] -= 2 * d
        out[2:] += d
        c = np.roll(r, 1, 1) - 2 * r + np.roll(r, -1, 1)
        return out + around * (np.roll(c, 1, 1) - 2 * c + np.roll(c, -1, 1))
    x, b = start.copy(), w * start
    r = b - apply(x)
    d, rr = r.copy(), (r * r).sum()
    for _ in range(8000):
        q = apply(d)
        step = rr / (d * q).sum()
        x, r = x + step * d, r - step * q
        new = (r * r).sum()
        if new < 1e-15:
            break
        d, rr = r + d * (new / rr), new
    return x


# ---- wing ------------------------------------------------------------------------------------------------------------
PICK = {"front": [0, 2, 4, 6, 8, 10, 12, 20], "aileron_bay": [0, 4, 8], "front_tip": [0, 2], "corner_low": range(0, 15, 2),
        "fin": [0, 3, 6], "corner_high": range(0, 15, 2), "upper": [0, 7, 14], "corner_tail": range(0, 13, 2),
        "tail_top": [0, 1], "ruddervator_bay": [0, 3, 6, 9], "tail_root": [0, 3]}
MOVING = [0, 3, 6, 9, 11, 13, 15, 17, 19, 21, 24, 27, 30]


def end_wall(part, ring, mat):
    n = len(ring) // 2
    part.grid([ring[:n + 1], ring[::-1][:n + 1]], mat)


def wing_shell(plan, wing, mat):
    runs = {k: v[list(PICK[k])] for k, v in wing.rings().items()}
    size, lip = 2 * (skins.AFT + skins.SECTION - 2) + 1, skins.AFT - 1
    part = Part("Airframe__wing")
    widest = 0
    for side in (1, -1):
        for name, rings in runs.items():
            rings = wing.place(rings, side)
            if name == "front":
                rings[0][:, 2] = CENTRE_Z                            # the halves share the ring on the centre line
            if name == "tail_root":
                rings[..., 2] = CENTRE_Z + side * np.maximum(side * (rings[..., 2] - CENTRE_Z), 0)
                rings[-1][:, 2] = CENTRE_Z                           # and so do the tail's
            widest = max(widest, np.abs(rings[..., 2]).max())
            if not name.endswith("_bay"):
                part.grid(plan.metres(rings), mat, close_v=True)
                continue
            kind = name[:-4]
            span = (AILERON[0] - GAP, AILERON[1] + GAP) if kind == "aileron" else (RUDDERVATOR[1] + GAP, RUDDERVATOR[0] - GAP)
            part.grid(plan.metres(rings[:, lip:size - lip]), mat)
            cove = np.stack([wing.place(wing.cove(kind, s, 7), side) for s in np.linspace(*span, len(rings))])
            part.grid(plan.metres(cove), mat)
            for k in (0, -1):
                end_wall(part, plan.metres(np.vstack((rings[k][:lip], cove[k], rings[k][size - lip:]))), mat)
    part.finish(48.)
    return widest


def surfaces(plan, wing, mat):
    for number, kind, side in ((3, "aileron", 1), (0, "aileron", -1), (1, "ruddervator", 1), (2, "ruddervator", -1)):
        part = Part(f"KP2_control_surface_{number}__skin")
        rings = np.stack([wing.place(wing.moving_section(kind, s)[MOVING], side)
                          for s in np.linspace(*(AILERON if kind == "aileron" else (RUDDERVATOR[0], RUDDERVATOR[1] - .005)), 4)])
        rings = plan.metres(rings)
        part.grid(rings, mat, close_v=True)
        end_wall(part, rings[0], mat)
        end_wall(part, rings[-1], mat)
        part.finish(48.)


# ---- boom saddles ----------------------------------------------------------------------------------------------------
def rounded(half_x, bottom, top, corner, per=4):
    pts = []
    for k, (sx, y, sy) in enumerate(((1, top, 1), (-1, top, 1), (-1, bottom, -1), (1, bottom, -1))):
        for a in np.linspace(k * math.pi / 2, (k + 1) * math.pi / 2, per):
            pts.append((sx * (half_x - corner) + corner * math.cos(a), y - sy * corner + corner * math.sin(a)))
    return np.array(pts)


def saddle(part, x, z0, z1, top, ears, skin, mat):
    """A printed clamp round the carbon tube: chamfered ends, and an ear each side bolted up into the wing."""
    rows = []
    for z, grow in ((z0, .0013), (z0 + .0008, .0030), (z0 + .0034, .0047), (z1 - .0034, .0047), (z1 - .0008, .0030), (z1, .0013)):
        half = BOOM_HALF + grow
        q = rounded(half, BOOM_Y - half, top - (.0047 - grow), .0055)
        rows.append(np.c_[x + q[:, 0], q[:, 1], np.full(len(q), z)])
    part.loft(rows, mat)
    for side in (1, -1):
        for a, b in ears:
            part.box((x + side * (BOOM_HALF + .0115), skin - .0008, (a + b) / 2), (.021, .0060, b - a), mat, bevel=.0014, seg=1)
            # the web that carries the clamp's load into the ear
            part.box((x + side * (BOOM_HALF + .0085), skin - .0062, (a + b) / 2), (.013, .010, (b - a) * .58), mat, bevel=.0022, seg=1)


# ---- landing gear ----------------------------------------------------------------------------------------------------
def sweep(part, path, sections, across, mat, n=16, power=2.6):
    """A forged limb: a rounded rectangle carried along a path. `across` stays the section's second axis."""
    path, across = np.asarray(path, float), unit(across)
    rows = []
    a = np.linspace(0, 2 * math.pi, n, endpoint=False) + math.pi / n
    c, s = (np.sign(f) * np.abs(f) ** (2 / power) for f in (np.cos(a), np.sin(a)))
    for i, (p, (u, v)) in enumerate(zip(path, sections)):
        t = unit(path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)])
        w = unit(across - t * (across @ t))
        rows.append(p + np.outer(c * u, np.cross(w, t)) + np.outer(s * v, w))
    part.loft(rows, mat)


def curve(points, per=6):
    return np.array([tuple(p) for p in kit.spline(points, per)])


def web(rim, at, axis, inner, outer, side, mat, seg=20, count=5, around=8):
    """One face of a wheel's web between two rings of the rim, with its lightening holes. Returns the edge of each hole."""
    u, v, w = (np.array(q) for q in kit.frame(axis))
    (r0, h0), (r1, h1) = inner, outer
    def place(r, t):
        return np.array(at) + (u * math.cos(t) + v * math.sin(t)) * r + w * side * (h0 + (h1 - h0) * (r - r0) / (r1 - r0))
    each, middle, size = seg // count, (r0 + r1) / 2, .34 * (r1 - r0)
    holes = []
    for k in range(count):
        turn = lambda i: 2 * math.pi * (k * each + i) / seg                                    # noqa: E731
        centre = turn(each / 2)
        hole = [(size * math.cos(a), size * math.sin(a)) for a in np.linspace(0, 2 * math.pi, around, endpoint=False)]
        edge = [place(middle + y, centre + x / middle) for x, y in hole]
        rim_ = [(r1, turn(i)) for i in range(each, -1, -1)] + [(r0, turn(i)) for i in range(each + 1)]
        frame = [((t - centre) * middle, r - middle) for r, t in rim_]
        ring = [place(r, t) for r, t in rim_]
        start = min(range(len(frame)), key=lambda i: math.atan2(frame[i][1], frame[i][0]) % (2 * math.pi))
        frame, ring = frame[start:] + frame[:start], ring[start:] + ring[:start]
        angle = lambda p: math.atan2(p[1], p[0]) % (2 * math.pi)                               # noqa: E731
        A, B = [angle(p) for p in frame] + [angle(frame[0]) + 2 * math.pi], [angle(p) for p in hole] + [2 * math.pi]
        i = j = 0
        while i < len(ring) or j < len(edge):                        # the strip between the sector's outline and the hole
            p, q = ring[i % len(ring)], edge[j % len(edge)]
            if j == len(edge) or (i < len(ring) and A[i + 1] <= B[j + 1]):
                i, new = i + 1, ring[(i + 1) % len(ring)]
            else:
                j, new = j + 1, edge[(j + 1) % len(edge)]
            rim.grid([[p, q], [new, new]], mat)
        holes.append(edge)
    return holes


def wheel(tyre, rim, at, radius, half, m, seg=28):
    axis = (1, 0, 0)
    bead = radius * .60
    carcass = [(bead, -half * .70), (bead + .0030, -half * .92), (radius * .80, -half), (radius * .925, -half * .90), (radius * .985, -half * .62),
               (radius, -half * .28), (radius, half * .28), (radius * .985, half * .62), (radius * .925, half * .90),
               (radius * .80, half), (bead + .0030, half * .92), (bead, half * .70)]
    tyre.revolve(carcass, m["rubber"], at, axis, seg=seg)
    # The dish of either side; the barrel between them lies inside the tyre. Five holes through the web lighten the wheel.
    hub, lip = [(.0040, -half * .86), (.0100, -half * .86), (.0116, -half * .42)], [(bead * .80, -half * .30), (bead * .93, -half * .74), (bead + .0012, -half * .74)]
    other = lambda rows: [(r, -h) for r, h in reversed(rows)]                                  # noqa: E731
    for rows in (hub, lip, other(lip), other(hub)):
        rim.revolve(rows, m["metal"], at, axis, seg=20)
    rings = [web(rim, at, axis, hub[-1], lip[0], side, m["metal"]) for side in (1, -1)]
    for a, b in zip(*rings):
        rim.grid([a, b], m["metal"], close_v=True)


def nose_gear(strut, leg, metal, dark, tyre, rim, m):
    """`strut` is the fixed cylinder. Below its steering collar everything turns with the wheels, about the raked strut."""
    top, axle, down = np.array(gear.NOSE_TOP), np.array(gear.NOSE_AXLE), unit(np.array(gear.RAKE))
    at = lambda y: top + down * ((y - top[1]) / down[1])                                       # noqa: E731
    turned(strut, at(.030), down, [(.0128, 0), (.0128, .062), (.0123, .0665)], m["leg"], 24)
    turned(leg, at(.030), down, [(.0128, .062), (.0146, .0645), (.0146, .0730), (.0136, .0750), (.0098, .0765), (0, .0765)], m["leg"], 24)
    turned(metal, at(-.040), down, [(.0072, 0), (.0072, .062)], m["metal"], 18)
    turned(leg, at(-.088), down, [(0, -.004), (.0096, -.004), (.0102, -.002), (.0102, .010), (.0090, .013), (0, .013)], m["leg"], 20)
    sweep(leg, curve([at(-.092), at(-.106) + [0, 0, .002], axle], 4), [(.0092, .0088), (.0092, .0086), (.0088, .0084), (.0085, .0082), (.0083, .0080),
                                                             (.0084, .0080), (.0088, .0080), (.0092, .0080), (.0094, .0080)], (1, 0, 0), m["leg"], 14)
    metal.tube([axle - [.0462, 0, 0], axle + [.0462, 0, 0]], .0046, m["metal"], seg=14)
    for side in (1, -1):
        wheel(tyre, rim, axle + [side * gear.NOSE_TRACK, 0, 0], gear.NOSE_RADIUS, gear.NOSE_HALF, m)
        turned(leg, axle + [side * .0415, 0, 0], (side, 0, 0), [(.0078, 0), (.0078, .0038), (.0060, .0050), (0, .0050)], m["leg"], 6)
    scissors(dark, metal, at(gear.COLLAR_Y), at(-.094), (0, 0, -1), m)


def main_gear(leg, metal, dark, tyre, rim, m, side):
    s = lambda p: np.array([side * p[0], p[1], p[2]])                                            # noqa: E731
    axle = s(gear.MAIN_AXLE)
    head, foot = s((.2530, .0325, -.0610)), s((.2530, -.0660, -.0925))
    down = unit(foot - head)
    at = lambda d: head + down * d                                                                # noqa: E731
    # a forged arm, flared where it is bolted to the fuselage frame, carries the shock strut's straight housing
    hub = at(.004)
    path = np.array([s((x, hub[1] + rise, z)) for x, rise, z in ((.140, .0060, -.0665), (.158, .0058, -.0664), (.168, .0054, -.0662), (.180, .0046, -.0660),
                                                                (.205, .0028, -.0650), (.230, .0008, -.0635), (.2530, 0, hub[2]))])
    sweep(leg, path, [(.0225, .0330), (.0190, .0290), (.0148, .0240), (.0124, .0212), (.0110, .0178), (.0100, .0142), (.0094, .0112)],
          (0, 0, 1), m["leg"], 20, 3.0)
    turned(leg, at(-.0140), down, [(0, 0), (.0070, 0), (.0082, .0016), (.0118, .0020), (.0128, .0034), (.0128, .0580), (.0142, .0600), (.0142, .0680),
                                   (.0132, .0700), (.0092, .0712), (0, .0712)], m["leg"], 24)
    turned(metal, at(.050), down, [(.0070, 0), (.0070, .040)], m["metal"], 18)
    end = at(.080)
    turned(leg, end, down, [(0, 0), (.0100, 0), (.0108, .002), (.0108, .015), (.0098, .0185), (0, .0185)], m["leg"], 22)
    # the fork: one bridge over the tyre and an arm down each side to the axle
    up = unit(np.array([0, .0560, .0170]))
    bridge = axle + up * .0590
    inner, outer = axle[0] - side * .0218, axle[0] + side * .0218
    def fork(x, h):
        return np.array([x, axle[1] + up[1] * h, axle[2] + up[2] * h])
    path = curve([fork(inner, -.006), fork(inner, .010), fork(inner, .036), fork(inner + side * .0035, .0540), fork(inner + side * .0125, .0590),
                  fork(outer - side * .0125, .0590), fork(outer - side * .0035, .0540), fork(outer, .036), fork(outer, .010), fork(outer, -.006)], 3)
    n = len(path)
    middle = np.abs(np.linspace(-1, 1, n))
    broad = np.interp(middle, [0, .5, .8, .93, 1], [.0098, .0086, .0072, .0084, .0066])
    sweep(leg, path, [(.0034, b) for b in broad], np.cross((1, 0, 0), up), m["leg"], 14, 3.0)
    sweep(leg, [end + down * .008, (end + down * .012 + bridge) / 2 + [side * .002, 0, 0], bridge + [-side * .0050, .0010, 0]],
          [(.0094, .0096), (.0100, .0098), (.0084, .0092)], (0, 0, 1), m["leg"], 14)
    metal.tube([axle - [.0290, 0, 0], axle + [.0290, 0, 0]], .0042, m["metal"], seg=14)
    for k in (1, -1):
        turned(metal, axle + [k * .0252, 0, 0], (k, 0, 0), [(.0078, 0), (.0078, .0034), (.0062, .0046), (0, .0046)], m["metal"], 6)
    wheel(tyre, rim, axle, gear.MAIN_RADIUS, gear.MAIN_HALF, m)
    scissors(dark, metal, at(.050), at(.090), (0, 0, 1), m)


def turned(part, at, axis, profile, mat, seg):
    part.revolve(profile, mat, tuple(at), tuple(axis), seg=seg)


def scissors(dark, metal, upper, lower, toward, m):
    """Torque links that keep the wheel straight: two tapered plates with a pin at the knee."""
    toward = np.asarray(toward, float)
    knee = (upper + lower) / 2 + toward * .0270
    a, b = upper + toward * .0118, lower + toward * .0100
    for p, q in ((a, knee), (b, knee)):
        sweep(dark, [p, p * .5 + q * .5, q], [(.0021, .0072), (.0019, .0052), (.0021, .0040)], (1, 0, 0), m["dark"], 12, 4.)
    for p, w in ((a, .0092), (b, .0092), (knee, .0062)):
        metal.tube([p - [w, 0, 0], p + [w, 0, 0]], .0018, m["metal"], seg=8)


def main():
    folder, output = sys.argv[sys.argv.index("--") + 1:][:2]
    kit.reset()
    c = kit.material
    m = {"body": c("Opaque white fuselage", (.9, .9, .9)), "wing": c("Porcelain", (.9, .9, .9)), "leg": c("Gear leg", (.1, .1, .1)),
         "rubber": c("Elastomer", (.02, .02, .02)), "metal": c("Machined metal", (.6, .6, .6), .8), "dark": c("Graphite composite", (.05, .05, .05)),
         "black": c("Black anodised", (.06, .06, .07), .5)}
    plan = Blueprint(folder)
    rows, record = moulding(plan.triangles("_KP2A_Body", "_KP2A_BodyWindow"))
    hull = Part("Airframe__hull")
    hull.grid(plan.metres(rows), m["body"], close_v=True)
    hull.finish(80.)
    wing = skins.BoxWing(plan.triangles("_KP2A_Wing", "_KP2A_FlightSurface"))
    record["half_span"] = round(float(wing_shell(plan, wing, m["wing"])), 6)
    surfaces(plan, wing, m["wing"])
    block = Part("Airframe__saddles")
    for x in (BOOM_X, -BOOM_X):
        saddle(block, x, .150, .262, .3622, [(.162, .204)], .3452, m["black"])
        saddle(block, x, -.150, -.022, .3622, [(-.100, -.056)], .3402, m["black"])
    block.finish(40.)
    legs, metal, dark = (Part("Airframe__" + n) for n in ("legs", "gear_metal", "links"))
    steer = [Part(f"{gear.STEER}__{n}") for n in ("legs", "gear_metal", "links")]
    front, main = ([Part(f"{node}__{n}") for n in ("tyres", "rims")] for node in (gear.NOSE_WHEEL, gear.MAIN_WHEELS))
    nose_gear(legs, *steer, *front, m)
    for side in (1, -1):
        main_gear(legs, metal, dark, *main, m, side)
    for part in (legs, metal, dark, *steer, *front, *main):
        part.finish(52.)
    count = kit.triangles()
    print("KP2C PARTS", sum(count.values()), dict(sorted(count.items())), record)
    bpy.context.view_layer.update()
    kit.export(str(Path(output)))


main()
