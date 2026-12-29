"""Fairings and fittings of the KP-2A airframe, built on the skins of kp2a_skins.py (Blender, called by kp2a_parts.py).

Wing/boom fairings, hinge fairings and actuator covers, tilt fork beads and actuator tails, lamps let into the wing tips,
gear fairings and braces, tail fin fillets. World file units throughout (1 unit = 1.360197 m).
"""
import math, sys
from pathlib import Path

import bmesh
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

import kp2a_skins as skins
from kp2a_skins import AILERON, BOOM_Z, CENTRE_Z, RUDDERVATOR, smooth, unit

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import kp2a_tilt_joint as joint                                                              # noqa: E402

FILLET = .055                          # radius of the boom fairings, 75 mm
AHEAD, BEHIND = .115, .24              # how far they run past the leading and the trailing edge
PIVOT = {"R": np.array([2.1469, 1.6840, 1.6266]), "L": np.array([2.1469, 1.6840, -1.6240])}


def panel_at(wing, kind):
    return wing.front if kind == "aileron" else wing.tail


def outward(panel, s, u, sign, d=1e-3):
    """Point, outward normal and forward tangent of a lifting surface."""
    p = panel.side(s, u, sign)
    along = unit(panel.side(s, u + d, sign) - panel.side(s, u - d, sign))
    span = unit(panel.side(s + d, u, sign) - panel.side(s - d, u, sign))
    n = unit(np.cross(span, along))
    return p, n * np.sign(n @ panel.up * sign), along


def teardrop(length, width, height, across=9, along=14, nose=.32):
    """(forward, sideways, up) rows of a streamlined cover, nose forward, feet a hair under the skin."""
    rows = []
    for t in (1 - np.cos(np.linspace(0, math.pi, along))) / 2:
        w = math.sqrt(t / nose * (2 - t / nose)) if t < nose else (1 - ((t - nose) / (1 - nose)) ** 1.9) ** .9
        w = max(w, 0.)
        a = np.linspace(0, math.pi, across)
        side = np.cos(a) * width / 2 * w
        up = np.sin(a) ** .8 * height * w - .0010
        rows.append(np.column_stack((np.full(across, length * (.5 - t)), side, up)))
    return np.asarray(rows)


def seat(rows, origin, forward, side, up):
    return np.stack([origin + r[:, :1] * forward + r[:, 1:2] * side + r[:, 2:3] * up for r in rows])


def facing(rows, up):
    """Whether a cover's rows wind outward as aero_kit's grid emits them."""
    i, j = len(rows) // 2, rows.shape[1] // 2
    n = np.cross(rows[i + 1, j] - rows[i, j], rows[i, j + 1] - rows[i, j])
    return n @ up < 0


def close_up(part, before):
    """Turn the faces of the closed solids added since `before` faces outward."""
    faces = list(part.bm.faces)[before:]
    bmesh.ops.remove_doubles(part.bm, verts=list({v for f in faces for v in f.verts}), dist=1e-6)
    faces = list(part.bm.faces)[before:]
    bmesh.ops.recalc_face_normals(part.bm, faces=faces)


# ---- control surfaces ------------------------------------------------------------------------------------------------
STATIONS = {"aileron": (2.36, 2.80, 3.24), "ruddervator": (1.54, 1.90, 2.26, 2.60)}
DRIVE = {"aileron": 2.58, "ruddervator": 2.06}
FACE = {"aileron": -1, "ruddervator": 1}          # the actuator sits under the wing and on the outer face of the tail


def drive_frame(wing, kind, s):
    panel = panel_at(wing, kind)
    c = wing.hinge(kind, s)[0]
    return panel, float(panel.fraction(s, c))


def surface_fittings(part, wing, kind, side, m):
    """What turns with the surface: horn, rod end and the trailing edge wicks."""
    s = DRIVE[kind]
    panel, u = drive_frame(wing, kind, s)
    p, n, fwd = outward(panel, s, u - .035, FACE[kind])
    across = unit(np.cross(n, fwd))
    before = len(part.bm.faces)
    horn = [p - fwd * .030 - n * .003, p + fwd * .024 - n * .003, p + fwd * .012 + n * .022, p - fwd * .004 + n * .024]
    plate = [wing.place(np.array([q + across * w for q in horn]), side) for w in (-.0028, .0028)]
    part.grid([plate[0], plate[1]], m["blue"], close_v=True)
    for q, back in ((plate[0], False), (plate[1], True)):
        part.grid([[q[0], q[1]], [q[3], q[2]]], m["blue"], flip=back)
    pin = p + fwd * .004 + n * .017
    part.tube(wing.place(np.array([pin - across * .008, pin + across * .008]), side), .0042, m["blue"], seg=8)
    rod = wing.place(np.array([pin, pin + fwd * .050 - n * .001]), side)
    part.tube(rod, .0034, m["blue"], seg=8)
    close_up(part, before)


def wicks(part, wing, kind, side, m):
    """Static dischargers on the fixed and moving trailing edges."""
    panel = panel_at(wing, kind)
    for s in ((2.05, 3.449) if kind == "aileron" else ()):
        p = panel.side(s, 0., 1)
        tail = unit(np.array([-1., -.10, 0.]))
        part.tube(wing.place(np.array([p + [.012, 0, 0], p + tail * .012]), side), .0026, m["graphite"], seg=6)
        part.tube(wing.place(np.array([p + tail * .012, p + tail * .060]), side), .0010, m["graphite"], seg=5)


def covers(part, wing, kind, m):
    """Hinge fairings and the actuator cover, fixed to the wing ahead of the hinge line."""
    panel, face = panel_at(wing, kind), FACE[kind]
    for side in (1, -1):
        for s in STATIONS[kind]:
            _, u = drive_frame(wing, kind, s)
            p, n, fwd = outward(panel, s, u + .055, face)
            rows = seat(teardrop(.082, .017, .0115, 7, 11), p, fwd, unit(np.cross(n, fwd)), n)
            rows = wing.place(rows, side)
            part.grid(rows, m["white"], flip=facing(rows, wing.place(np.array([p + n]), side)[0] - wing.place(np.array([p]), side)[0]))
        s = DRIVE[kind]
        _, u = drive_frame(wing, kind, s)
        chord = float(np.linalg.norm(panel.side(s, 1., 1) - panel.side(s, 0., 1)))
        p, n, fwd = outward(panel, s, u + .105 / chord + .012, face)
        base = teardrop(.176, .044, .027, 11, 18, nose=.42)
        rows = seat(base, p, fwd, unit(np.cross(n, fwd)), n)
        rows = wing.place(rows, side)
        turn = facing(rows, wing.place(np.array([p + n]), side)[0] - wing.place(np.array([p]), side)[0])
        # cut square behind for the rod: an open mouth with a dark throat
        keep = 12
        part.grid(rows[:keep], m["white"], flip=turn)
        mouth = rows[keep - 1]
        middle = mouth.mean(axis=0)
        inner = middle + (mouth - middle) * .80
        ahead = wing.place(np.array([p + fwd * .02]), side)[0] - wing.place(np.array([p]), side)[0]
        part.grid([mouth, inner], m["white"], flip=turn)
        part.grid([inner, inner + ahead], m["shadow"], flip=turn)
        part.grid([inner + ahead, np.repeat((middle + ahead)[None], len(mouth), 0)], m["shadow"], flip=turn)


# ---- lamps -----------------------------------------------------------------------------------------------------------
def lamps(Part, wing, runs, m):
    """Navigation lamps under flush lenses wrapped round the tip fairing's own edges."""
    ring = runs["corner_low"]
    a = skins.AFT + skins.SECTION - 2
    lens = {}
    for edge in ("front", "back"):
        z = ring[:, a if edge == "front" else 0, 2]
        want = 3.548
        k = float(np.interp(want, z, np.arange(len(z))))
        rows = []
        for t in np.linspace(-1, 1, 9):                                 # along the edge
            at = np.clip(k + t * 1.55, 0, len(z) - 1.001)
            i, f = int(at), at - int(at)
            section = ring[i] * (1 - f) + ring[i + 1] * f
            if edge == "front":
                pts = section[a - 5:a + 6]
                back = np.array([-1., 0, 0])
            else:
                pts = np.vstack((section[2::-1], section[:-4:-1]))
                back = np.array([1., 0, 0])
            reach = math.sqrt(max(1 - t * t, 0))
            centre = pts[len(pts) // 2] if len(pts) % 2 else pts[len(pts) // 2 - 1:len(pts) // 2 + 1].mean(axis=0)
            pts = centre + (pts - centre) * (.35 + .65 * reach)
            tangent = unit(np.gradient(pts, axis=0))
            along = unit(ring[min(i + 1, len(ring) - 1)][a if edge == "front" else 0] - ring[i][a if edge == "front" else 0])
            n = unit(np.cross(tangent, along))
            n *= np.sign(np.einsum("ij,j->i", n, -back).sum())
            j = np.linspace(-1, 1, len(pts))
            n = unit(n * (.35 + np.abs(j))[:, None] - back * (1.2 * (1 - j ** 2))[:, None])
            rows.append(pts + n * ((.0060 if edge == "front" else .0085) * reach * (1 - j ** 2) ** .5 - .0006)[:, None])
        lens[edge] = np.asarray(rows)
    return lens


def lamp_parts(Part, wing, runs, m, nodes):
    lens = lamps(Part, wing, runs, m)
    objects = []
    for name in nodes:
        side = 1 if name.endswith("_R") or "Green" in name else -1
        colour = "green" if "Green" in name else "red" if "Red" in name else "lamp"
        edge = "front" if colour != "lamp" else "back"
        part = Part(f"{name}__skin")
        rows = wing.place(lens[edge], side)
        i, j = rows.shape[0] // 2, rows.shape[1] // 2
        n = np.cross(rows[i + 1, j] - rows[i, j], rows[i, j + 1] - rows[i, j])
        ahead = np.array([1., 0, 0]) if edge == "front" else np.array([-1., 0, 0])
        part.grid(rows, m[colour], flip=n @ ahead < 0)
        objects.append(part.finish(80.))
    return objects


# ---- boom fairings ---------------------------------------------------------------------------------------------------
def boom_half(x, y):
    """Half width of the boom at height y."""
    yy, zz = skins.boom_section(x, 72)
    right = zz > 0
    o = np.argsort(yy[right])
    return np.interp(y, yy[right][o], zz[right][o]), float(yy.max()), float(yy.min())


def wing_tree(runs):
    """The front wing as it is drawn, facets and all: a fairing's edge has to lie on that, not on the fitted section."""
    points, faces = [], []
    for name in ("front", "aileron_bay"):
        rings = runs[name]
        r, c = rings.shape[:2]
        base = len(points)
        points += [Vector(p) for p in rings.reshape(-1, 3)]
        faces += [(base + i * c + j, base + (i + 1) * c + j, base + (i + 1) * c + (j + 1) % c, base + i * c + (j + 1) % c)
                  for i in range(r - 1) for j in range(c)]
    return BVHTree.FromPolygons(points, faces)


def wing_boom_fairing(part, wing, tree, side, m):
    """Fillets above and below the wing on both sides of a boom, closed ahead of and behind it."""
    panel = wing.front
    label = "R" if side > 0 else "L"
    zc = abs(BOOM_Z[label] - CENTRE_Z) + CENTRE_Z
    for sigma in (1, -1):
        def edge(x, z):
            te, le = panel.at(z)[0][:2]
            return te, le
        z_mid = zc + sigma * .13
        te, le = edge(0, z_mid)
        t = np.r_[le + AHEAD * np.cos(np.linspace(0, math.pi / 2, 8))[:-1], le - (le - te) * (1 - np.cos(np.linspace(0, math.pi, 36))) / 2,
                  te - BEHIND * np.sin(np.linspace(0, math.pi / 2, 9))[1:]]
        top, low = [], []
        for x in t:
            rows = {}
            for k in (1, -1):
                r = FILLET
                for _ in range(4):
                    w0, high, down = boom_half(x, 1.62)
                    z = zc + sigma * (w0 + r)
                    a, b = edge(x, z)
                    out = x - b if x > b else a - x if x < a else 0.
                    r = FILLET * max(1 - (out / (AHEAD if x > b else BEHIND)) ** 1.7, 0.)
                    r = max(r, 1e-4)
                u = np.clip((x - a) / (b - a), 0, 1)
                yw = float(panel.side(z, u, k)[1])
                at = tree.ray_cast(Vector((x, 1.65 + k * .4, z)), Vector((0, -k, 0)))[0]
                yw = float(at[1]) if at is not None else yw
                room = (high - yw) if k > 0 else (yw - down)
                h = min(r * 1.05, .80 * room)
                w_b = float(boom_half(x, yw + k * h)[0])
                w_c = float(boom_half(x, yw + k * h * .15)[0])
                B = np.array([yw + k * h, w_b - .0012])
                C = np.array([yw + k * .10 * h, w_c + .16 * r])      # meets the wing at a few degrees: a clean line
                W = np.array([yw - k * min(.0022, .3 * h), w0 + r])
                s = np.linspace(0, 1, 8)[:, None]
                curve = (1 - s) ** 2 * B + 2 * (1 - s) * s * C + s ** 2 * W
                rows[k] = np.column_stack((np.full(8, x), curve[:, 0], zc + sigma * curve[:, 1]))
            top.append(rows[1]); low.append(rows[-1])
        for grid, k in ((np.asarray(top), 1), (np.asarray(low), -1)):
            placed = wing.place(grid, side)
            i, j = 16, 4
            n = np.cross(placed[i + 1, j] - placed[i, j], placed[i, j + 1] - placed[i, j])
            out = np.array([0, k, side * sigma * 1.])
            part.grid(placed, m["white"], flip=n @ out < 0)


# ---- tilt joint ------------------------------------------------------------------------------------------------------
def fork_beads(part, side, m):
    """A moulded bead that carries each fork lug's edge down into the boom, and the tail behind each actuator."""
    pivot = PIVOT[side]
    axis_v = joint.BOOM_AXIS_V
    outline = joint.lug_outline(120)
    centre = outline.mean(axis=0)
    keep = outline[:, 0] < -.148
    # the outline runs round once: take the part aft of the bearing in order
    order = np.argsort(np.unwrap(np.arctan2(outline[:, 1] - centre[1], outline[:, 0] - centre[0])) % (2 * math.pi))
    pts = outline[order]
    pts = pts[pts[:, 0] < -.140]
    ang = np.arctan2(pts[:, 1] - axis_v, pts[:, 0] + .16) % (2 * math.pi)
    pts = pts[np.argsort(ang)]
    pts = pts[np.r_[True, np.linalg.norm(np.diff(pts, axis=0), axis=1) > 1e-5]]
    d = unit(np.gradient(pts, axis=0))
    out = np.column_stack((d[:, 1], -d[:, 0]))
    out *= np.sign(np.einsum("ij,ij->i", out, pts - centre).sum())
    for sign in (1, -1):
        rows = []
        for f in np.linspace(0, 1, 6):
            spread = .0215 * f ** 1.0
            q = pts + out * (spread - .0015)
            fade = smooth((-.142 - pts[:, 0]) / .03)
            wall = np.sqrt(np.maximum(joint.BOOM_SURFACE ** 2 - (q[:, 1] - axis_v) ** 2, .05 ** 2))
            rise = 2 * joint.LUG_EDGE * .78 * (1 - f) ** 2.1 * fade
            w = wall + rise - .0012 * f - .0025 * (1 - fade)
            rows.append(np.column_stack((pivot[0] + q[:, 0], pivot[1] + q[:, 1], pivot[2] + sign * w)))
        rows = np.asarray(rows)
        i, j = 2, rows.shape[1] // 2
        n = np.cross(rows[i + 1, j] - rows[i, j], rows[i, j + 1] - rows[i, j])
        part.grid(rows, m["white"], flip=n @ np.array([0, 0, sign * 1.]) < 0)
        # behind the actuator's trunnion: a boat tail that closes on the boom's side
        rings = []
        for t in np.linspace(0, 1, 13):
            x = 1.7625 - .30 * t
            size = (1 - t ** 2.0) ** .8
            y, reach = 1.5595 + .020 * t, .1275 + .078 * size
            a = np.linspace(-math.pi / 2, math.pi / 2, 13)
            up = .040 * (.30 + .70 * size) * np.sin(a)
            wall = np.sqrt(np.maximum(joint.BOOM_SURFACE ** 2 - (np.clip(y + up - 1.6269, -.125, .125)) ** 2, .02 ** 2))
            half = np.interp(x, (1.45, 1.72), (float(boom_half(1.45, 1.58)[0]), .1275)) / .1275
            z = wall * half - .004 + np.maximum(reach - wall, 0) * np.cos(a) ** 1.25 * size
            rings.append(np.column_stack((np.full(13, x), y + up, pivot[2] + sign * z)))
        rings = np.asarray(rings)
        n = np.cross(rings[5, 6] - rings[4, 6], rings[4, 7] - rings[4, 6])
        turn = n @ np.array([0, 0, sign * 1.]) < 0
        part.grid(rings, m["white"], flip=turn)
        middle = rings[0].mean(axis=0)
        front = [rings[0], middle + (rings[0] - middle) * .90 + [.0022, 0, 0], np.repeat((middle + [.0022, 0, 0])[None], 13, 0)]
        n = np.cross(front[2][6] - front[1][6], front[1][7] - front[1][6])
        part.grid(front, m["white"], flip=n[0] < 0)


# ---- fuselage: gear and fin fairings -----------------------------------------------------------------------------------
class Skin:
    def __init__(self, points, faces):
        self.tree = BVHTree.FromPolygons([Vector(p) for p in points], [tuple(int(i) for i in f) for f in faces])

    def hit(self, origin, direction):
        at, n, _, d = self.tree.ray_cast(Vector(origin), Vector(unit(direction)))
        return None if at is None else (np.array(at), np.array(n) * (-1 if np.dot(n, direction) > 0 else 1))

    def near(self, p):
        at, n, _, d = self.tree.find_nearest(Vector(p))
        return np.array(at), np.array(n)


def root_fairing(part, skin, path_point, inward, forward, chord, thick, mat, spread=.045, up=.05, rows_n=7, count=36):
    """A concave collar from a streamlined leg's section out onto the skin it enters.

    path_point(h) gives the leg's centre h above the skin line; `inward` points along the leg into the fuselage."""
    a = np.linspace(0, 2 * math.pi, count, endpoint=False)
    side = unit(np.cross(inward, forward))
    rows = []
    for f in np.linspace(0, 1, rows_n):
        grow = spread * (1 - math.sqrt(max(1 - f * f, 0)))
        c = path_point(up * (1 - f))
        ring = c + np.outer(np.cos(a) * (chord / 2 + .002 + grow * (1.0 + .9 * (np.cos(a) < 0))), forward) \
            + np.outer(np.sin(a) * (thick / 2 + .002 + grow), side)
        rows.append(ring)
    feet = []
    for p in rows[-1]:
        h = skin.hit(p - unit(inward) * .10, inward)
        feet.append(h[0] + unit(inward) * .0008 if h else p)
    feet = np.asarray(feet)
    lift = feet - rows[-1]
    out = [r + lift * f ** 2 for r, f in zip(rows, np.linspace(0, 1, rows_n))]
    out = np.asarray(out)
    n = np.cross(out[3, 1] - out[3, 0], out[4, 0] - out[3, 0])
    part.grid(out, mat, close_v=True, flip=n @ (out[3, 0] - out[3].mean(axis=0)) > 0)


def main_gear(part, dark, skin, m):
    """Leg root fairings, step pads and the brake line clipped down each main leg."""
    from kp2a_landing_gear import MAIN_AXLE, MAIN_TOP, MAIN_WHEEL
    for s in (1, -1):
        inset = MAIN_WHEEL[1] / 2 + .026
        root = np.array([.318, .600, s * .43])
        boss = np.array([MAIN_AXLE[0], MAIN_AXLE[1], s * (MAIN_AXLE[2] - inset)])
        top = np.array([MAIN_TOP[0], MAIN_TOP[1], s * (MAIN_TOP[2] - inset)])
        u = unit(top - boss)
        end = top + u * .026
        arm = end - root
        hit = skin.hit(end, -arm)
        t0 = 1 - np.linalg.norm(hit[0] - end) / np.linalg.norm(arm)
        inward = -unit(arm)
        fwd = unit(np.array([1., 0, 0]) - inward * inward[0])
        chord, thick = .165 + (.100 - .165) * t0, .050 - .006 * t0
        root_fairing(part, skin, lambda h: hit[0] - inward * h, inward, fwd, chord, thick, m["paint"], spread=.050, up=.055)
        # brake line: down the aft face of the arm and the strut to a bracket on the gland
        aft = -fwd
        path = [root + arm * t + aft * (.5 * (.165 - .065 * t) - .004) for t in np.linspace(t0 + .06, .93, 6)]
        x0 = np.cross(u, [0, 0, 1.])
        back = unit(x0) * (1 if x0[0] < 0 else -1)
        path += [boss + u * h + back * .0275 for h in (.27, .22, .17, .135)]
        import aero_kit as kit
        line = [np.array(p) for p in kit.spline([Vector(p) for p in path], 4)]
        dark.tube(line, .0034, m["graphite"], seg=7)
        for h in (.245, .175):
            c = boss + u * h
            dark.revolve([(.0243, -.004), (.0262, -.003), (.0262, .003), (.0243, .004)], m["steel"], c, u, seg=20)


def nose_gear(part, dark, skin, m):
    """Boot at the belly, drag brace, steering actuator and the towing pin of the nose leg."""
    from kp2a_landing_gear import NOSE_AXLE, NOSE_TOP
    top, axle = np.array(NOSE_TOP), np.array(NOSE_AXLE)
    u = unit(top - axle)
    hit = skin.hit(axle + u * .20, u)
    fwd = np.array([1., 0, 0]) - u * u[0]
    root_fairing(part, skin, lambda h: hit[0] - u * h, u, unit(fwd), .056, .056, m["paint"], spread=.034, up=.046)
    collar = axle + u * .245
    dark.revolve([(.0245, -.010), (.0300, -.009), (.0305, .009), (.0245, .010)], m["steel"], collar, u, seg=24)
    for s in (1, -1):
        start = collar + np.array([-.012, 0, s * .027])
        aim = np.array([axle[0] - .33, .60, s * .075])
        foot = skin.hit(start, aim - start)
        dark.tube([start, foot[0] + unit(aim - start) * .012], .0082, m["leg"], seg=12)
        dark.tube([start - np.array([0, 0, s * .008]), start + np.array([0, 0, s * .006])], .0105, m["steel"], seg=12)
        n = foot[1]
        dark.revolve([(.022, -.001), (.021, .004), (.012, .007), (.0083, .016)], m["leg"], foot[0], -n if n[1] > 0 else n, seg=18)
    # steering actuator beside the cylinder, its rod on the collar that turns
    a, b = axle + u * .30 + np.array([-.018, 0, .036]), axle + u * .178 + np.array([-.010, 0, .036])
    dark.tube([a, a + (b - a) * .68], .0100, m["graphite"], seg=14)
    dark.tube([a + (b - a) * .66, b], .0045, m["steel"], seg=10)
    dark.tube([b + np.array([.012, 0, -.022]), b + np.array([-.002, 0, .004])], .0060, m["leg"], seg=10)
    dark.tube([a + np.array([.014, 0, -.020]), a + np.array([-.002, 0, .004])], .0060, m["leg"], seg=10)


# ---- all ---------------------------------------------------------------------------------------------------------------
LAMPS = tuple("AeroDTExport_kari_kp2a_" + n for n in ("16_PositionLight_Green", "17_PositionLight_Red",
                                                         "18_PositionLight_White_L", "19_PositionLight_White_R"))


def build(Part, wing, runs, points, faces, m, datum):
    skin = Skin(points, faces)
    objects = []
    tree = wing_tree(runs)
    for label, side in (("R", 1), ("L", -1)):
        part = Part(f"{datum}__KP2A_boom_{label}_wing_fillet")
        wing_boom_fairing(part, wing, tree, side, m)
        objects.append(part.finish(40.))
    part = Part(f"{datum}__KP2A_tilt_fairings")
    for label in "RL":
        fork_beads(part, label, m)
    objects.append(part.finish(40.))
    part = Part(f"{datum}__KP2A_control_fairings")
    for kind in ("aileron", "ruddervator"):
        covers(part, wing, kind, m)
        for side in (1, -1):
            wicks(part, wing, kind, side, m)
    objects.append(part.finish(40.))
    part, dark = Part("KP2A_landing_gear__KP2A_gear_root_fairings"), Part("KP2A_landing_gear__KP2A_gear_fittings")
    main_gear(part, dark, skin, m)
    nose_gear(part, dark, skin, m)
    objects += [part.finish(40.), dark.finish(35.)]
    objects += lamp_parts(Part, wing, runs, m, LAMPS)
    return objects
