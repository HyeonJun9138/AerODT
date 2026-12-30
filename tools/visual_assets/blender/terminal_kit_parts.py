"""The terminal's building parts, modelled in Blender: what stands in the storey under the deck, and what stands on
the building outside. Every port has another outline, so nothing here is a building: each part is one module, and the
page sets modules along the outline and the plan (visualization/web/terminal_interior.js, vertiport_kit.js).

  blender -b -t 1 --factory-startup --python-exit-code 1 -P terminal_kit_parts.py -- OUT.glb [--shots FOLDER] [--only NAME,...]

A module's own frame, metres: x to the right as it is looked at, y up, z towards whoever looks at it. Inside parts
stand on y = 0, the floor, and reach the ceiling at 3.4; outside parts have the wall face at z = 0.
A name ending in __far is the same thing for a person far down the concourse. The occlusion is baked beside a floor
or a wall, whichever the part has, so a leg darkens where it meets the ground.
Publishing (colours, finishes, the page's files) is build_terminal_kit.py; it needs no Blender.
"""
import math, os, random, sys
from pathlib import Path
sys.path[:0] = [str(Path(__file__).resolve().parent), str(Path(__file__).resolve().parents[1])]
import bpy, bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import aero_kit as ak
from terminal_kit_finishes import FINISH, INSIDE, OUTSIDE, OUTSIDE_SHOWN

CEILING = 3.4
X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)


def paint(name):
    if name in INSIDE:
        finish, colour, light = INSIDE[name]
        rough = {'steel': .38, 'chrome': .2, 'gloss': .1, 'glass': .05, 'stone': .3, 'wood': .55}.get(finish, .6)
        return ak.material(name, colour, .8 if finish in ('steel', 'chrome') else 0, rough,
                           alpha=.25 if finish == 'glass' else .55 if finish == 'frost' else 1,
                           emit=colour if light else None, emit_strength=1.6 * light)
    assert name in OUTSIDE, name
    colour = OUTSIDE_SHOWN.get(name, '#aab0b2')
    return ak.material(name, colour, 0, .5, emit=colour if name in ('downlight', 'lamp') else None)


class Part(ak.Part):
    """aero_kit's part with closed solids whose faces turn outward by themselves."""

    def solid(self, rows, mat, cap=True):
        """Rings of points (glTF axes) skinned into a closed solid."""
        tmp = bmesh.new()
        rings = [[tmp.verts.new(ak.g2b(p)) for p in r] for r in rows]
        n = len(rings[0])
        for a, b in zip(rings, rings[1:]):
            for k in range(n):
                q = [a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]]
                if (q[0].co - q[1].co).length > 1e-7 or (q[2].co - q[3].co).length > 1e-7:
                    tmp.faces.new(q)
        if cap:
            tmp.faces.new(rings[0][::-1])
            tmp.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
        self.absorb(tmp, paint(mat))

    def extrude(self, profile, x0, x1, mat, cap=True):
        """A (y, z) profile run along x."""
        self.solid([[(x, y, z) for y, z in profile] for x in (x0, x1)], mat, cap)

    def b(self, c, s, mat, bevel=0.0, axes=None):
        self.box(c, s, paint(mat), bevel, axes, seg=1)

    def absorb(self, other, mat):
        # Blender's recalculation starts from normals that are stale here; a closed solid's volume says which way it faces.
        if other.edges and all(len(e.link_faces) == 2 for e in other.edges) and other.calc_volume(signed=True) < 0:
            bmesh.ops.reverse_faces(other, faces=other.faces)
        super().absorb(other, mat)

    def revolve(self, profile, mat, at=(0, 0, 0), axis=Y, seg=20, arc=(0, 360), close=False):
        """A turned part that faces away from what it encloses, whichever end its profile starts from. A flat disc, which
        encloses nothing, faces down its axis when listed from the middle outward and up when listed inward."""
        ends = profile + profile[:1] if close else profile
        volume = sum((r * r + r * s + s * s) * (k - h) for (r, h), (s, k) in zip(ends, ends[1:]))
        u, v, w = ak.frame(axis)
        full, at = abs(arc[1] - arc[0]) >= 360, Vector(at)
        rows = []
        for i in range(seg if full else seg + 1):
            t = math.radians(arc[0] + (arc[1] - arc[0]) * i / seg)
            d = u * math.cos(t) + v * math.sin(t)
            rows.append([at + d * r + w * h for r, h in profile])
        return self.grid(rows, mat, close_u=full, close_v=close, uv=(4, 1), flip=volume < -1e-9)

    def turn(self, profile, mat, at=(0, 0, 0), axis=Y, seg=20, arc=(0, 360)):
        self.revolve(profile, paint(mat), at, axis, seg, arc)

    def rod(self, path, r, mat, seg=8, cap=True):
        self.tube(path, r, paint(mat), seg, cap)

    def quad(self, pts, mat, uv=((0, 0), (1, 0), (1, 1), (0, 1))):
        f = self.bm.faces.new([self.bm.verts.new(ak.g2b(p)) for p in pts])
        f.material_index = self.slot(paint(mat))
        for l, t in zip(f.loops, uv):
            l[self.uv].uv = t

    def face(self, x0, x1, y0, y1, z, mat, nx=1, ny=1, back=False):
        """An upright sheet; `back` looks away from the viewer. A picture on it reads the right way round."""
        for i in range(nx):
            for j in range(ny):
                u0, u1, v0, v1 = i / nx, (i + 1) / nx, j / ny, (j + 1) / ny
                a, b, c, d = x0 + (x1 - x0) * u0, x0 + (x1 - x0) * u1, y0 + (y1 - y0) * v0, y0 + (y1 - y0) * v1
                if back:
                    self.quad([(b, c, z), (a, c, z), (a, d, z), (b, d, z)], mat, ((1 - u1, v0), (1 - u0, v0), (1 - u0, v1), (1 - u1, v1)))
                else:
                    self.quad([(a, c, z), (b, c, z), (b, d, z), (a, d, z)], mat, ((u0, v0), (u1, v0), (u1, v1), (u0, v1)))

    def leaf(self, at, along, length, width, mat, both=False, fold=.25):
        """One folded leaf: two faces that meet at the rib, so it takes light on one half and shade on the other."""
        a, d = Vector(at), Vector(along).normalized()
        s = d.cross(Vector((0, 1, 0)))
        s = s.normalized() if s.length > 1e-3 else Vector(X)
        n = s.cross(d)
        tip = a + d * length - n * length * .12
        edge = a + d * length * .45 + n * width * fold
        l, r = edge - s * width / 2, edge + s * width / 2
        for tri in ([a, r, tip], [a, tip, l]):
            self.tri(tri, mat)
            if both:
                self.tri([p + n * -.002 for p in tri[::-1]], mat)

    def tri(self, pts, mat):
        f = self.bm.faces.new([self.bm.verts.new(ak.g2b(p)) for p in pts])
        f.material_index = self.slot(paint(mat))


MODULES = {}


def module(name, ground='floor', bake=.45, low=.45, shot=None):
    def keep(build):
        MODULES[name] = (build, ground, bake, low, shot)
        return build
    return keep


def rounded(w, d, r, n=3, cx=0, cz=0):
    """A rectangle with round corners in plan, as (x, z)."""
    out = []
    for sx, sz, a0 in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        for k in range(n + 1):
            a = math.radians(a0 + 90 * k / n)
            out.append((cx + sx * (w / 2 - r) + r * math.cos(a), cz + sz * (d / 2 - r) + r * math.sin(a)))
    return out


def slab(p, w, d, r, y0, y1, mat, cx=0, cz=0, n=3, ease=.0):
    ring = rounded(w, d, r, n, cx, cz)
    rows = [[(x, y0, z) for x, z in ring]]
    if ease:
        small = rounded(w - 2 * ease, d - 2 * ease, max(.002, r - ease), n, cx, cz)
        rows += [[(x, y1 - ease, z) for x, z in ring], [(x, y1, z) for x, z in small]]
    else:
        rows += [[(x, y1, z) for x, z in ring]]
    p.solid(rows, mat)


# ---------------------------------------------------------------- the rooms under the deck

def column(p, seg):
    p.turn([(.40, 0), (.40, .02), (.37, .16), (.335, .16)], 'Steel', seg=seg)
    p.turn([(.33, .16), (.33, 1.2), (.33, 2.2), (.33, 2.62)], 'White', seg=seg)
    p.turn([(.33, 2.62), (.345, 2.62), (.345, 2.70), (.33, 2.70)], 'Lamp', seg=seg)
    p.turn([(.33, 2.70), (.335, 2.86), (.37, 3.02), (.45, 3.17), (.58, 3.29), (.72, 3.36), (.74, CEILING)], 'White', seg=seg)


@module('column')
def _(p):
    column(p, 28)


@module('column__far')
def _(p):
    column(p, 9)


@module('curtain_bay', bake=.35)
def _(p):
    """Three metres of the storey's glass wall, the room at +z. The post stands at the left end, one in the middle."""
    for x, w, d in ((-1.5, .07, .17), (0, .055, .13)):
        p.b((x, CEILING / 2, d / 2 - .03), (w, CEILING, d), 'Aluminium', .006)
        p.b((x, CEILING / 2, -.055), (w, CEILING, .05), 'DarkSteel')
    p.extrude([(0, -.05), (0, .26), (.14, .26), (.155, .245), (.155, -.05)], -1.5, 1.5, 'Pale')
    for k in range(9):                                      # the convector's grille along the foot of the glass
        p.b((0, .16, .035 + k * .024), (2.9, .012, .010), 'DarkSteel')
    p.b((0, 2.52, .02), (3.0, .06, .11), 'Aluminium', .006)
    p.b((0, CEILING - .06, .03), (3.0, .12, .16), 'Aluminium', .006)
    p.rod([(-1.44, CEILING - .17, .10), (1.44, CEILING - .17, .10)], .038, 'Pale', 10)
    p.b((0, CEILING - .30, .10), (2.86, .20, .004), 'Pale')      # the blind, a hand's width down
    p.b((0, CEILING - .405, .10), (2.86, .022, .016), 'Aluminium')
    for x0, x1 in ((-1.465, -.028), (.028, 1.465)):
        p.face(x0, x1, .155, 2.49, 0, 'Glass')
        p.face(x0, x1, 2.55, CEILING - .12, 0, 'Glass')
        for y in (1.02, 1.52):                               # marks a person walking at the glass can see
            p.face(x0, x1, y, y + .035, .004, 'Frost')


@module('curtain_bay__far')
def _(p):
    p.b((-1.5, CEILING / 2, .05), (.07, CEILING, .17), 'Aluminium')
    p.b((0, CEILING / 2, .03), (.055, CEILING, .13), 'Aluminium')
    p.b((0, .08, .10), (3, .16, .3), 'Pale')
    p.b((0, 2.52, .02), (3, .06, .11), 'Aluminium')
    p.b((0, CEILING - .16, .05), (3, .32, .16), 'Pale')
    p.face(-1.465, 1.465, .155, CEILING - .3, 0, 'Glass')


@module('screen_bay')
def _(p):
    """The line passengers clear at screening: 1.5 m of framed glass, frosted to above eye level."""
    H = 2.4
    p.b((-.75, H / 2, 0), (.06, H, .10), 'Steel', .006)
    p.b((-.75, .012, 0), (.18, .024, .22), 'Steel', .005)
    p.b((0, .05, 0), (1.5, .10, .07), 'Steel', .005)
    p.b((0, H - .03, 0), (1.5, .06, .07), 'Steel', .005)
    p.b((0, 1.88, 0), (1.44, .035, .05), 'Steel')
    p.face(-.72, .72, .10, 1.86, .012, 'Frost')
    p.face(-.72, .72, 1.90, H - .06, .0, 'Glass')


def stair_core(p, fine):
    """Where a gate's stair and lift come down: 2.6 wide, 3.6 deep, the way in at +z."""
    W, D, T, H = 2.6, 3.6, .12, 2.9
    front = D / 2
    for s in (-1, 1):
        x = s * (W / 2 - T / 2)
        p.b((x, CEILING / 2, -.15), (T, CEILING, D - .30), 'Plaster')
        p.b((s * (W / 2 + .006), .06, 0), (.014, .12, D), 'Steel')
        if fine:                                             # oak battens on the flanks, held off the wall
            for k in range(22):
                z = -D / 2 + .16 + k * (D - .32) / 21
                p.b((s * (W / 2 + .022), 1.66, z), (.036, 2.92, .055), 'Oak')
            for y in (.24, 3.08):
                p.b((s * (W / 2 + .008), y, 0), (.012, .05, D - .1), 'DarkSteel')
        else:
            p.b((s * (W / 2 + .02), 1.66, 0), (.036, 2.92, D - .28), 'Oak')
    p.b((0, CEILING / 2, -front + T / 2), (W - 2 * T, CEILING, T), 'Plaster')
    # the portal: a lift on the left, the stair on the right
    p.b((0, (H + CEILING) / 2, front - .15), (W, CEILING - H, .30), 'Graphite', .012 if fine else 0)
    p.face(-W / 2 + .08, W / 2 - .08, H + .06, CEILING - .06, front + .004, 'Sign')
    p.b((0, H / 2, front - .15), (.14, H, .30), 'Graphite', .012 if fine else 0)
    for s in (-1, 1):
        p.b((s * (W / 2 - .07), H / 2, front - .10), (.15, H, .22), 'Graphite', .012 if fine else 0)
    lx, lw = -.60, .98
    # The leaves are a separate piece. The cabin stays in the same 2.6 x 3.6 m shaft as the stair.
    p.b((lx, (H + 2.16) / 2, front - .22), (1.06, H - 2.16, .04), 'Steel')
    if fine:
        p.b((lx, .012, .35), (1.08, .024, 2.48), 'Terrazzo')
        p.b((lx, 2.28, .35), (1.08, .07, 2.48), 'Steel')
        p.b((lx, 2.238, .35), (.78, .02, 1.87), 'Lamp', .009)
        p.b((lx, 1.135, -.87), (1.09, 2.27, .08), 'DarkSteel')
        for j in range(7):
            p.b((lx + .148 * (j - 3), 1.125, -.817), (.145, 2.14, .035), 'Oak', .004)
        p.b((lx, 1.84, -.79), (.60, .26, .036), 'Screen', .01)
        # Up and down symbols on the black glass destination display.
        for direction in (-1, 1):
            x, tip = lx - direction * .125, 1.84 + direction * .06
            p.rod([(x - .069, tip - direction * .069, -.764), (x, tip, -.764),
                   (x + .069, tip - direction * .069, -.764)], .012, 'Green' if direction == 1 else 'Blue')
        for s in (-1, 1):
            x = lx + s * .54
            p.b((x, 1.135, .35), (.045, 2.27, 2.48), 'Steel')
            p.b((x - s * .025, 1.15, .35), (.012, 1.99, 2.36), 'Graphite')
            for j in range(4):
                p.b((x - s * .035, 1.145, -.52 + j * .58), (.014, 1.98, .576), 'Aluminium', .004)
            p.b((x - s * .04, 2.17, .35), (.01, .042, 2.37), 'Cove')
            rail = [(x - s * d, .91, z) for d, z in ((.04, -.72), (.103, -.72), (.103, 1.30), (.04, 1.30))]
            p.rod(rail, .022, 'Chrome', 10)
            p.b((lx + s * .415, 1.14, -.776), (.02, 2.04, .014), 'Cove')
            if s == 1:
                p.b((x - .048, 1.3, 1.12), (.02, .20, .56), 'Screen', .008)
                for h in (1.18, 1.32, 1.46):
                    p.turn([(.036, 0), (.036, .008), (0, .009)], 'Blue' if h == 1.46 else 'Chrome',
                           (x - .06, h, 1.12), (-1, 0, 0), 12)
            p.b((lx + s * (lw / 2 + .012), 1.10, front - .165), (.024, 2.2, .07), 'Steel')
        p.b((lx, 2.215, front - .165), (lw + .05, .04, .07), 'Steel')
        p.b((lx, .008, front - .13), (lw + .05, .016, .13), 'DarkSteel')
        p.b((lx, 2.42, front - .185), (.44, .16, .02), 'Screen')
        p.b((lx, 2.42, front - .172), (.30, .05, .006), 'Amber')
        p.b((-.01, 1.12, front + .008), (.085, .24, .018), 'Steel', .004)
        for y in (1.07, 1.17):
            p.turn([(.017, 0), (.017, .007), (0, .007)], 'Lamp', (-.01, y, front + .017), Z, 10)
    else:
        p.b((lx, 1.075, front - .24), (1.06, 2.15, .04), 'Steel')
    # the flight: open to the room, a landing in the dark above it
    sx, sw = .62, 1.04
    n = 10 if fine else 5
    rise, tread = 1.8 / n, 2.7 / n
    for k in range(n):
        z = front - .35 - k * tread
        p.b((sx, (k + 1) * rise / 2, z - tread / 2), (sw, (k + 1) * rise, tread), 'Terrazzo')
        if fine:
            p.b((sx, (k + 1) * rise + .004, z - .03), (sw, .008, .05), 'Yellow' if k == 0 else 'DarkSteel')
    if fine:
        for s in (-1, 1):
            x = sx + s * (sw / 2 - .05)
            p.rod([(x, .92, front - .10), (x, .95, front - .32), (x, .95 + 1.75, front - .32 - 2.65)], .021, 'Chrome', 8)
        p.b((sx, 2.72, front - 1.2), (.62, .05, .12), 'Lamp')
        for i in range(4):                                   # the tactile field before the first step
            for j in range(8):
                p.turn([(.017, 0), (.012, .005), (0, .005)], 'Yellow', (sx - .42 + j * .12, 0, front + .12 + i * .1), Y, 6)


@module('lift_doors', bake=.12, low=.75)
def _(p):
    # The viewer retracts both leaves into their jambs, using the signed distance to the centre.
    for s in (-1, 1):
        p.b((s * .245, 1.075, 0), (.486, 2.15, .03), 'Aluminium', .004)
        p.b((s * .007, 1.075, .016), (.008, 2.13, .005), 'Graphite')
        p.b((s * .436, 1.075, .016), (.025, 2.13, .005), 'Steel')
        p.b((s * .245, .093, .017), (.472, .15, .006), 'DarkSteel')
        p.b((s * .036, 1.53, .017), (.009, .58, .005), 'Green')


@module('stair_core', bake=.8, low=.35)
def _(p):
    stair_core(p, True)


@module('stair_core__far', bake=.8, low=.35)
def _(p):
    stair_core(p, False)


def belt(x, y0, z0, z1, pitch, drop):
    """Points along an escalator's rail from the head newel (z0) to where the run ends (z1)."""
    out = [(x, y0, z0)]
    k, z = 0, z0 - pitch
    while z > z1:
        out.append((x, y0 - max(0, (z0 - 1.0 - z)) * drop, z))
        z -= pitch
    out.append((x, y0 - max(0, z0 - 1.0 - z1) * drop, z1))
    return out


def street_core(p, fine):
    """The way up from the street, 6 m square: two escalators in an open well and a glass lift. Head of the
    escalators at +z, where people walk off into the hall; they come up from -z. The floor is open over
    x -2.95 to .65, z -2.95 to 1.55 (the page leaves it out)."""
    slope = math.tan(math.radians(30))
    x0, x1, z0, z1 = -2.95, .65, -2.95, 1.55
    deep = -4.6
    # the well: walls that carry on under the floor to the foot of the escalators
    run = -7.2
    for x, s in ((x0, 1), (x1, -1)):
        pts = [(x, deep, z1), (x, deep, run), (x, -.02, run), (x, -.02, z1)]
        p.quad(pts if s > 0 else pts[::-1], 'Plaster')
    p.quad([(x0, deep, run), (x1, deep, run), (x1, -.02, run), (x0, -.02, run)], 'Plaster')
    p.quad([(x1, deep, z1), (x0, deep, z1), (x0, -.02, z1), (x1, -.02, z1)], 'Plaster')
    p.quad([(x0, deep, z1), (x1, deep, z1), (x1, deep, run), (x0, deep, run)], 'Terrazzo')
    p.quad([(x0, -.42, run), (x1, -.42, run), (x1, -.42, z0), (x0, -.42, z0)], 'White')
    p.b(((x0 + x1) / 2, -.20, z0 + .02), (x1 - x0, .40, .04), 'White')
    p.b(((x0 + x1) / 2, -.45, z0 - 1.2), (2.6, .04, .10), 'Lamp')
    p.b(((x0 + x1) / 2, -.45, z0 - 2.8), (2.6, .04, .10), 'Lamp')
    for c in (-2.05, -.25):                                 # two escalators, 1.0 m steps in a 1.62 m truss
        head = z1 + 1.15
        flat = head - 1.35
        n = 19
        if fine:
            p.b((c, -.012, head - .52), (1.02, .024, 1.04), 'Steel', .003)
            for k in range(16):
                p.b((c - .47 + k * .0626, .003, head - .52), (.012, .006, .98), 'DarkSteel')
            p.b((c, .004, head - 1.05), (1.02, .012, .05), 'Yellow')
            for k in range(n):
                z = flat - k * .4
                y = -max(0, k) * .4 * slope
                p.b((c, y - .02, z), (1.0, .04, .398), 'Step')
                p.b((c, y - .14, z - .19), (1.0, .22, .02), 'DarkSteel')
                p.b((c, y + .002, z + .185), (1.0, .006, .02), 'Yellow')
                for s in (-1, 1):
                    p.b((c + s * .485, y + .002, z), (.02, .006, .39), 'Yellow')
        else:
            p.solid([[(c + s * .5, 0, flat + .2) for s in (-1, 1)] + [(c + s * .5, -.2, flat + .2) for s in (1, -1)],
                     [(c + s * .5, -7.4 * slope, flat - 7.4) for s in (-1, 1)] + [(c + s * .5, -7.4 * slope - .2, flat - 7.4) for s in (1, -1)]], 'Step')
        end = z0 - 3.4
        fall = max(0, head - 1.45 - end) * slope
        for s in (-1, 1):
            x = c + s * .62
            # skirt and deck of the balustrade, following the run
            side = [(.10, 0), (.10, -.45)]
            rows = []
            for z, y in ((head, 0), (head - 1.45, 0), (end, -fall)):
                rows.append([(x - .11, y - .5, z), (x + .11, y - .5, z), (x + .11, y + .10, z), (x - .11, y + .10, z)])
            p.solid(rows, 'Steel')
            top = .92
            path = [(x, y, z) for x, y, z in ((x, .20, head + .22), (x, .30, head + .33), (x, .58, head + .42), (x, .82, head + .34),
                                              (x, top, head + .12))]
            bend = [(x, top - .55 * (1 - math.cos(a)), head - 1.2 - .55 * math.sin(a)) for a in (math.radians(d) for d in ((0, 7.5, 15, 22.5, 30) if fine else (15,)))]
            y, z = bend[-1][1:]
            p.rod((ak.spline(path, 3) if fine else path) + bend + [(x, y - (z - end) * slope, end)], .038, 'Rubber', 10 if fine else 4)
            glass = [(x, .10, head + .02), (x, .10, head - 1.45), (x, .10 - fall, end)]
            for a, b in zip(glass, glass[1:]):
                p.quad([a, b, (x, b[1] + .78, b[2]), (x, a[1] + .78, a[2])], 'Glass')
            if fine:
                p.turn([(.36, -.006), (.36, .006), (0, .006)], 'Glass', (x, .52, head + .02), X, 14)
                p.b((x, .13, head - .7), (.03, .05, 1.4), 'Lamp')
    # a glass guard round the open floor
    for a, b in (((x0, z0), (x1, z0)), ((x0, z0), (x0, z1 + .1)), ((x1, z0), (x1, z1 + .1))):
        a, b = Vector((a[0], 0, a[1])), Vector((b[0], 0, b[1]))
        d, length = (b - a).normalized(), (b - a).length
        along = abs(d.x) > .5
        mid = (a + b) / 2
        size = (length, .12, .09) if along else (.09, .12, length)
        p.b((mid.x, .05, mid.z), size, 'Steel', .005 if fine else 0)
        p.b((mid.x, 1.08, mid.z), (length, .035, .05) if along else (.05, .035, length), 'Chrome', .006 if fine else 0)
        n = max(1, round(length / 1.5))
        for k in range(n):
            c0, c1 = a + d * (length * k / n + .015), a + d * (length * (k + 1) / n - .015)
            p.quad([(c0.x, .11, c0.z), (c1.x, .11, c1.z), (c1.x, 1.06, c1.z), (c0.x, 1.06, c0.z)], 'Glass')
    # the lift: a glass shaft to the ceiling, steel at its corners, the door on the hall
    lx, lz, w = 1.86, 1.70, 2.05
    for sx in (-1, 1):
        for sz in (-1, 1):
            p.b((lx + sx * w / 2, CEILING / 2, lz + sz * w / 2), (.13, CEILING, .13), 'Steel', .008 if fine else 0)
    for y in (.06, 2.42, CEILING - .06):
        for s in (-1, 1):
            p.b((lx, y, lz + s * w / 2), (w, .12 if y != 2.42 else .20, .09), 'Steel')
            p.b((lx + s * w / 2, y, lz), (.09, .12 if y != 2.42 else .08, w), 'Steel')
    for s in (-1, 1):
        x = lx + s * w / 2
        p.quad([(x, .12, lz - w / 2), (x, .12, lz + w / 2), (x, 3.28, lz + w / 2), (x, 3.28, lz - w / 2)], 'Glass')
    p.face(lx - w / 2, lx + w / 2, .12, 3.28, lz - w / 2, 'Glass')
    p.face(lx - w / 2, lx + w / 2, 2.52, 3.28, lz + w / 2, 'Glass')
    for s in (-1, 1):
        p.b((lx + s * .275, 1.23, lz + w / 2 - .01), (.545, 2.2, .035), 'Aluminium', .004 if fine else 0)
        p.b((lx + s * .77, 1.23, lz + w / 2), (.44, 2.2, .05), 'Pale')
    # its car, standing at this floor
    p.b((lx, .07, lz), (1.6, .06, 1.6), 'Terrazzo')
    p.b((lx, 2.36, lz), (1.6, .08, 1.6), 'White')
    p.b((lx, 2.31, lz), (1.1, .02, 1.1), 'Lamp')
    p.b((lx, 1.2, lz - .78), (1.6, 2.2, .04), 'OakDark')
    p.b((lx, 1.0, lz - .74), (1.4, .05, .04), 'Chrome')
    if fine:
        p.b((lx + .77, 1.12, lz + w / 2 + .032), (.09, .26, .014), 'Steel', .003)
        for y in (1.07, 1.17):
            p.turn([(.018, 0), (.018, .008), (0, .008)], 'Lamp', (lx + .77, y, lz + w / 2 + .038), Z, 10)
        p.b((lx, 2.42, lz + w / 2 + .05), (.40, .12, .012), 'Screen')
        p.b((lx, 2.42, lz + w / 2 + .058), (.22, .05, .004), 'Green')


@module('street_core', bake=.8, low=.35)
def _(p):
    street_core(p, True)


@module('street_core__far', bake=.8, low=.35)
def _(p):
    street_core(p, False)


@module('checkin')
def _(p):
    """One check-in position, 1.9 m wide: the counter, the baggage scale beside it, the wall and its display behind."""
    W = 1.9
    slab(p, .98, .62, .05, .10, 1.02, 'White', -.44, .30)
    p.b((-.44, .05, .30), (.92, .10, .54), 'DarkSteel')
    p.b((-.44, 1.045, .28), (1.06, .05, .74), 'Quartz', .012)
    p.b((-.44, 1.11, .60), (1.06, .10, .10), 'Quartz', .012)
    for k in range(12):
        p.b((-.88 + k * .08, .56, .618), (.034, .84, .022), 'Oak')
    p.b((-.44, .115, .625), (.94, .014, .014), 'Cove')
    p.b((-.66, 1.33, .08), (.46, .30, .025), 'Black', .006)       # the agent's screen, its back to the hall
    p.b((-.66, 1.13, .06), (.05, .14, .04), 'DarkSteel')
    p.b((-.66, 1.075, .06), (.22, .012, .16), 'DarkSteel')
    p.b((-.10, 1.12, .46), (.16, .10, .12), 'Graphite', .01)      # passport reader
    p.b((-.10, 1.172, .46), (.12, .004, .08), 'Blue')
    # the scale and the belt that takes a bag through the wall
    p.b((.52, .13, .28), (.78, .26, 1.16), 'Steel', .01)
    p.b((.52, .268, .30), (.60, .02, 1.08), 'Rubber')
    for s in (-1, 1):
        p.b((.52 + s * .345, .31, .28), (.06, .10, 1.16), 'Aluminium', .008)
    p.b((.92, .72, .70), (.05, 1.16, .05), 'Steel')
    p.b((.92, 1.36, .715), (.20, .13, .04), 'Black', .006)
    p.b((.92, 1.36, .738), (.15, .07, .004), 'Green')
    # behind
    p.b((0, 1.35, -.62), (W, 2.7, .12), 'Pale')
    p.b((0, .06, -.555), (W, .12, .02), 'Steel')
    p.b((.52, .66, -.553), (.86, .80, .02), 'DarkSteel')
    for k in range(7):
        p.b((.52 - .36 + k * .12, .62, -.535), (.105, .68, .012), 'Rubber')
    p.b((0, 2.36, -.50), (W - .06, .56, .14), 'Graphite', .012)
    p.face(-W / 2 + .07, W / 2 - .07, 2.12, 2.60, -.427, 'Sign')
    p.b((0, 2.715, -.60), (W, .03, .18), 'Steel')
    p.b((0, 2.06, -.50), (W - .2, .012, .05), 'Lamp')


@module('egate')
def _(p):
    """The boarding-pass gate in front of a screening lane: two cabinets, glass wings shut, a way of .9 m."""
    for s in (-1, 1):
        slab(p, .22, 1.30, .10, .0, .92, 'Aluminium', s * .57, 0, 3, .02)
        slab(p, .245, 1.34, .11, .92, 1.0, 'Black', s * .57, 0, 3, .012)
        p.b((s * .57, .05, 0), (.226, .10, 1.0), 'DarkSteel')
        p.b((s * .57 - s * .112, .55, .0), (.004, .035, 1.0), 'Green')
        p.b((s * .57, .55, .655), (.11, .11, .006), 'Screen')
        p.b((s * .57, .55, .659), (.07, .07, .004), 'Green')
        a, b = (s * .455, .16, .05), (s * .02, .16, .05)
        pts = [a, b, (s * .02, 1.38, .05), (s * .455, 1.52, .05)]
        p.quad(pts if s < 0 else pts[::-1], 'Glass')
        p.b((s * .44, .82, .05), (.03, 1.32, .05), 'Steel')
    p.b((.57, 1.05, .38), (.17, .11, .22), 'Black', .012)
    p.b((.57, 1.109, .38), (.12, .004, .15), 'Blue')
    p.rod([(.57, 1.0, .10), (.57, 1.46, .10)], .018, 'Steel')
    p.b((.57, 1.56, .11), (.17, .26, .035), 'Black', .008)
    p.b((.57, 1.57, .130), (.14, .20, .004), 'Blue')


@module('flight_board')
def _(p):
    """The departures board, 7.2 m: a display wall on two piers."""
    p.b((0, 1.80, 0), (7.2, 2.56, .30), 'Graphite', .02)
    p.b((0, 1.80, .152), (7.10, 2.46, .012), 'Black')
    p.face(-3.5, 3.5, .60, 3.00, .164, 'Sign')
    p.b((0, 3.10, 0), (7.26, .04, .36), 'Steel', .008)
    p.b((0, .50, 0), (7.26, .04, .36), 'Steel', .008)
    for s in (-1, 1):
        p.b((s * 2.6, .25, 0), (.62, .50, .20), 'DarkSteel', .01)
        p.b((s * 2.6, .02, 0), (.90, .04, .48), 'Steel', .01)
    for k in range(6):                                        # the back: service doors and vents
        x = -2.95 + k * 1.18
        p.b((x, 1.80, -.156), (1.15, 2.38, .014), 'Graphite', .004)
        for j in range(5):
            p.b((x, .82 + j * .05, -.168), (.70, .014, .010), 'Black')
    p.b((0, .465, .10), (6.9, .015, .04), 'Cove')


@module('hanging_sign', bake=.2, low=.6)
def _(p):
    """A lit direction sign on two rods, read from both sides. Its foot is 2.52 m up."""
    p.b((0, 2.73, 0), (3.2, .42, .13), 'Graphite', .012)
    p.face(-1.56, 1.56, 2.545, 2.915, .068, 'Sign')
    p.face(-1.56, 1.56, 2.545, 2.915, -.068, 'Sign', back=True)
    for s in (-1, 1):
        p.rod([(s * 1.2, 2.94, 0), (s * 1.2, CEILING, 0)], .012, 'Steel', 8, False)
        p.turn([(.045, CEILING), (.045, CEILING - .015), (.012, CEILING - .015)], 'Steel', (s * 1.2, 0, 0), Y, 12)


@module('luminaire', ground=None)
def _(p):
    """Three metres of the light line in the ceiling."""
    y = CEILING
    for s in (-1, 1):
        p.b((0, y - .03, s * .085), (2.96, .06, .02), 'White')
    p.b((0, y - .022, 0), (2.92, .012, .15), 'Lamp')
    for s in (-1, 1):
        p.b((s * 1.47, y - .03, 0), (.02, .06, .19), 'White')


@module('ceiling_raft', ground='ceiling', bake=.5, low=.4)
def _(p):
    """Oak blades under the ceiling where people sit and wait, three metres square, three lamps between them."""
    y = CEILING
    for k in range(13):
        p.b((-1.5 + k * .25, y - .19, 0), (.045, .22, 3.0), 'Oak')
    for z in (-1.0, 1.0):
        p.b((0, y - .06, z), (3.05, .05, .05), 'DarkSteel')
    for x, z in ((-.875, .55), (.125, -.55), (1.125, .55)):
        p.turn([(.07, y - .27), (.07, y - .09)], 'Black', (x, 0, z), Y, 12)
        p.turn([(0, y - .262), (.062, y - .262)], 'Lamp', (x, 0, z), Y, 12)


@module('ceiling_services', ground='ceiling', bake=.15, low=.6)
def _(p):
    """What a ceiling has to carry: a square air outlet, a sprinkler, a smoke detector, a loudspeaker, a camera."""
    y = CEILING
    for k, r in enumerate((.29, .22, .15, .08)):
        for a in range(4):
            c, s = math.cos(a * math.pi / 2), math.sin(a * math.pi / 2)
            ax = (Vector((c, 0, s)), Vector((s * .5, .87, -c * .5)).normalized(), Vector((-s, 0, c)))
            p.box((c * r, y - .02 - .004 * k, s * r), (.012, .05, 2 * r), paint('White'), 0, ax)
    p.b((0, y - .012, 0), (.62, .012, .62), 'Black')
    p.turn([(.035, y), (.035, y - .008), (.012, y - .012), (.012, y - .05), (.026, y - .052), (0, y - .054)], 'Chrome', (.75, 0, 0), Y, 10)
    p.turn([(.06, y), (.06, y - .022), (.035, y - .045), (0, y - .045)], 'White', (1.15, 0, 0), Y, 14)
    p.turn([(.11, y), (.11, y - .01), (.09, y - .014), (0, y - .014)], 'Pale', (-.75, 0, 0), Y, 18)
    p.turn([(.075, y), (.075, y - .04), (.066, y - .045)], 'White', (-1.2, 0, 0), Y, 14)
    p.turn([(.062, y - .045), (.05, y - .085), (.022, y - .105), (0, y - .108)], 'Screen', (-1.2, 0, 0), Y, 14)


@module('ceiling_services__far', ground=None)
def _(p):
    p.b((0, CEILING - .02, 0), (.6, .03, .6), 'White')


@module('shopfront_bay')
def _(p):
    """Three metres of shopfront: a frame, one pane, the foot rail. The way in is a bay without its pane."""
    H = 2.72
    p.b((-1.5, H / 2, 0), (.08, H, .12), 'DarkSteel', .006)
    p.b((0, .05, 0), (3, .10, .10), 'DarkSteel', .005)
    p.b((0, H - .05, 0), (3, .10, .12), 'DarkSteel', .005)
    p.face(-1.46, 1.46, .10, H - .10, 0, 'Glass')
    p.face(-1.46, 1.46, 1.05, 1.085, .004, 'Frost')


@module('shopfront_open')
def _(p):
    H = 2.72
    for s in (-1, 1):
        p.b((s * 1.46, H / 2, 0), (.10, H, .14), 'DarkSteel', .006)
    p.b((0, H - .05, 0), (3, .10, .14), 'DarkSteel', .005)
    p.b((0, .006, .0), (2.8, .012, .16), 'Steel')
    p.b((0, H - .115, .03), (2.6, .012, .05), 'Lamp')
    p.b((1.34, 1.30, .11), (.05, .34, .16), 'Graphite', .006)    # the reader at the door


@module('fascia_bay')
def _(p):
    """Three metres of the band over the shops, from the head of the glass to the ceiling."""
    p.b((0, 3.06, .02), (3, .68, .24), 'White')
    p.b((0, 2.735, .13), (3, .03, .05), 'Steel')
    p.b((0, 3.375, .13), (3, .03, .05), 'Steel')


@module('shop_sign', ground=None)
def _(p):
    p.b((0, 3.06, .165), (4.2, .46, .05), 'Graphite', .008)
    p.face(-2.07, 2.07, 2.85, 3.27, .192, 'Sign')


@module('back_bar')
def _(p):
    """The wall behind a counter: shelves of cups and jars under a strip of light."""
    p.b((0, 1.36, -.06), (3, 2.72, .12), 'OakDark')
    for y in (1.30, 1.72, 2.14):
        p.b((0, y, .12), (2.8, .035, .24), 'Oak')
        p.b((0, y - .022, .22), (2.7, .012, .02), 'Cove')
    r = random.Random(5)
    for y in (1.30, 1.72, 2.14):
        x = -1.3
        while x < 1.3:
            k, w = r.random(), .085 + r.random() * .05
            h = .11 + r.random() * .15
            mat = r.choice(('White', 'Quartz', 'Teal', 'Amber', 'Graphite', 'Terrazzo') if k > .15 else ('Red', 'Yellow'))
            if mat == 'Amber': mat = 'OakDark'
            p.turn([(w / 2, 0), (w / 2, h * .85), (w * .34, h), (0, h)], mat, (x, y + .018, .12 + r.random() * .04), Y, 8)
            x += w + .02 + (r.random() > .8) * .16
    p.b((0, .45, .24), (3, .90, .60), 'White', .01)
    p.b((0, .92, .24), (3.04, .04, .66), 'Quartz', .008)


def foliage(p, rnd, centre, size, count, length, both=False, mats=('Leaf', 'LeafPale')):
    c = Vector(centre)
    for k in range(count):
        a, h = rnd.random() * 2 * math.pi, rnd.random()
        r = math.sqrt(rnd.random())
        out = Vector((math.cos(a), 0, math.sin(a)))
        at = c + Vector((out.x * r * size[0], (h - .5) * size[1], out.z * r * size[2]))
        d = out * (.6 + .5 * r) + Vector((0, .55 - .5 * r + rnd.random() * .4, 0))
        p.leaf(at, d, length * (.7 + .6 * rnd.random()), length * .42, mats[rnd.random() > .62], both)


def tree(p, leaves, seg):
    r = random.Random(3)
    p.turn([(.36, 0), (.45, .52), (.45, .56), (.41, .56), (.40, .50)], 'White', seg=seg)
    p.turn([(.40, .50), (0, .50)], 'Soil', seg=seg)
    p.rod([(0, .48, 0), (.03, 1.0, .02), (-.02, 1.5, .01), (.02, 1.95, -.02)], [.045, .038, .032, .022], 'Bark', 8 if seg > 12 else 5)
    for a, h, l in ((.3, 1.45, .55), (2.2, 1.55, .5), (3.9, 1.35, .55), (5.2, 1.7, .4)):
        p.rod([(0, h, 0), (math.cos(a) * l * .5, h + .3, math.sin(a) * l * .5), (math.cos(a) * l, h + .52, math.sin(a) * l)],
              [.020, .015, .008], 'Bark', 5, False)
    n = leaves
    for a, h, l, k in ((.3, 2.02, .5, .24), (2.2, 2.12, .46, .22), (3.9, 1.92, .5, .24), (5.2, 2.22, .38, .16), (1, 2.42, .08, .14)):
        foliage(p, r, (math.cos(a) * l, h, math.sin(a) * l), (.42, .62, .42), int(n * k), .22 if n > 200 else .34)
    foliage(p, r, (0, .62, 0), (.34, .16, .34), int(n * .16), .17 if n > 200 else .26)


@module('tree', bake=.5, low=.35)
def _(p):
    tree(p, 420, 24)


@module('tree__far', bake=.5, low=.35)
def _(p):
    tree(p, 110, 8)


def planter(p, count, length):
    r = random.Random(9)
    slab(p, 2.0, .52, .06, .06, .56, 'White', n=3, ease=.012)
    p.b((0, .03, 0), (1.9, .06, .42), 'DarkSteel')
    p.b((0, .565, 0), (1.88, .02, .40), 'Soil')
    for k in range(7):
        foliage(p, r, (-.80 + k * .267, .74, 0), (.16, .34, .15), count, length)


@module('planter', bake=.4, low=.35)
def _(p):
    planter(p, 34, .24)


@module('planter__far', bake=.4, low=.35)
def _(p):
    planter(p, 8, .36)


@module('charging_bar')
def _(p):
    """A high table with sockets and four stools, 2.4 m."""
    p.b((0, 1.03, 0), (2.4, .05, .56), 'Oak', .01)
    for s in (-1, 1):
        p.b((s * 1.02, .52, 0), (.06, .98, .44), 'Graphite', .008)
        p.b((s * 1.02, .012, 0), (.14, .024, .54), 'Graphite', .006)
    p.b((0, .30, 0), (1.98, .05, .05), 'Steel')
    p.b((0, 1.085, 0), (2.0, .06, .10), 'Graphite', .008)
    for k in range(6):
        p.b((-.85 + k * .34, 1.09, .052), (.09, .035, .004), 'Black')
        p.b((-.85 + k * .34 + .07, 1.09, .053), (.02, .02, .004), 'Blue')
    for x in (-.68, 0, .68):
        for z in (.62,):
            p.turn([(.20, 0), (.20, .012), (.03, .03)], 'Steel', (x, 0, z), Y, 14)
            p.turn([(.022, .03), (.022, .68)], 'Steel', (x, 0, z), Y, 8)
            p.turn([(.15, .30), (.165, .315), (.15, .33), (.135, .315), (.15, .30)], 'Chrome', (x, 0, z), Y, 14)
            p.turn([(.10, .68), (.175, .70), (.18, .74), (.15, .77), (0, .775)], 'Fabric', (x, 0, z), Y, 16)


@module('vending')
def _(p):
    slab(p, 1.02, .82, .03, .08, 1.90, 'Graphite', ease=.012)
    p.b((0, .04, 0), (.94, .08, .72), 'Black')
    p.b((-.14, 1.12, .405), (.66, 1.32, .03), 'Black')
    r = random.Random(2)
    for row in range(5):
        y = .56 + row * .25
        p.b((-.14, y - .012, .40), (.62, .014, .06), 'Steel')
        for k in range(8):
            mat = r.choice(('Red', 'Teal', 'Yellow', 'White', 'Green', 'Quartz'))
            if mat == 'Green': mat = 'Leaf'
            p.turn([(.029, 0), (.029, .13), (.014, .155), (.014, .175), (0, .175)], mat, (-.41 + k * .077, y, .425), Y, 7)
    p.b((-.14, 1.79, .43), (.62, .02, .04), 'Lamp')
    p.face(-.47, .19, .46, 1.78, .47, 'Glass')
    p.b((.36, 1.36, .415), (.20, .30, .012), 'Screen')
    p.b((.36, 1.39, .423), (.16, .18, .004), 'Blue')
    p.b((.36, 1.06, .415), (.14, .16, .03), 'Black', .006)
    p.b((-.14, .29, .405), (.60, .18, .02), 'Black')


@module('fire_cabinet')
def _(p):
    p.b((0, .92, .09), (.46, 1.0, .18), 'White', .008)
    p.b((0, .92, .184), (.40, .94, .012), 'Red', .004)
    p.face(-.13, .13, .72, 1.28, .192, 'Glass')
    p.b((.16, .80, .20), (.02, .12, .02), 'Chrome')
    p.b((0, 1.62, .07), (.26, .26, .10), 'Red', .01)
    p.b((0, 1.62, .123), (.20, .20, .004), 'White')


@module('podium')
def _(p):
    """A gate's desk: the agent behind it, the reader on the passenger's side."""
    slab(p, 1.25, .52, .08, .10, 1.06, 'White', n=4, ease=.0)
    p.b((0, .05, 0), (1.10, .10, .40), 'DarkSteel')
    p.b((0, 1.085, .01), (1.34, .05, .62), 'Quartz', .012)
    for k in range(13):
        p.b((-.52 + k * .0867, .58, .268), (.036, .88, .020), 'Oak')
    p.b((0, .12, .262), (1.05, .012, .012), 'Cove')
    p.b((-.30, 1.36, -.06), (.44, .28, .025), 'Black', .006)
    p.b((-.30, 1.17, -.07), (.045, .14, .04), 'DarkSteel')
    p.b((-.30, 1.115, -.07), (.20, .012, .15), 'DarkSteel')
    p.b((.36, 1.16, .12), (.15, .10, .20), 'Graphite', .01)
    p.b((.36, 1.213, .12), (.11, .004, .14), 'Blue')
    p.rod([(.58, 1.11, -.12), (.58, 1.62, -.12)], .014, 'Steel')
    p.b((.58, 1.72, -.11), (.30, .20, .03), 'Black', .006)
    p.face(.445, .715, 1.635, 1.805, -.093, 'Sign')


@module('wall_panel', bake=.05)
def _(p):
    """Three metres of lined wall, for the back of the hall and the sides of the shops: rails and joints."""
    H = CEILING
    p.b((0, H / 2, -.05), (3, H, .10), 'Plaster')
    p.b((0, .07, .008), (3, .14, .016), 'Steel')
    p.b((0, .92, .012), (3, .10, .024), 'Oak')
    for x in (-1.5, 0):
        p.b((x + .75, 1.70, .006), (1.46, 1.40, .012), 'Pale')
        p.b((x + .75, 2.86, .006), (1.46, .86, .012), 'Pale')
        p.b((x + .75, .50, .006), (1.46, .72, .012), 'Pale')


@module('queue_rail')
def _(p):
    """A pair of posts and the belt between them, 1.5 m."""
    for x in (-.75, .75):
        p.turn([(.17, 0), (.17, .012), (.05, .03), (.028, .035), (.028, .93), (.034, .935), (.034, .99), (.02, 1.0), (0, 1.0)], 'Steel', (x, 0, 0), Y, 14)
    p.b((0, .955, 0), (1.44, .05, .004), 'Teal')


# ---------------------------------------------------------------- the furniture as it looks from across the hall
# (what stands near is models/visual_assets/procedural/terminal_furniture; these keep its sizes and colours)

@module('lounge_seats__far')
def _(p):
    p.b((0, .30, 0), (3.1, .06, .08), 'Steel')
    for x in (-1.3, 0, 1.3):
        p.b((x, .15, 0), (.06, .30, .50), 'Steel')
    for k in range(5):
        x = (k - 2) * .62
        p.b((x, .42, .02), (.54, .09, .50), 'Fabric')
        ax = (Vector(X), Vector((0, .97, -.24)), Vector((0, .24, .97)))
        p.box((x, .68, -.27), (.54, .48, .07), paint('Fabric'), 0, ax)


@module('sofa__far')
def _(p):
    p.b((0, .24, .02), (2.1, .34, .80), 'Fabric')
    p.b((0, .56, -.33), (2.1, .44, .20), 'Fabric')
    for s in (-1, 1):
        p.b((s * 1.02, .38, 0), (.16, .50, .80), 'Fabric')


@module('shop__far')
def _(p):
    p.b((0, 1.30, -1.44), (4.0, 2.6, .12), 'Pale')
    for s in (-1, 1):
        p.b((s * 1.94, 1.30, 0), (.12, 2.6, 3.0), 'Pale')
    p.b((0, 2.42, 1.40), (4.0, .36, .16), 'Graphite')
    for k, (y, m) in enumerate(((.45, 'Teal'), (.90, 'White'), (1.35, 'Yellow'), (1.80, 'Quartz'))):
        p.b((0, y - .14, -1.18), (3.6, .04, .40), 'Oak')
        p.b((0, y, -1.18), (3.4, .22, .24), m)
    for x, m in ((-.75, 'Red'), (.55, 'Leaf')):
        p.b((x, .60, .05), (.62, 1.20, 1.30), 'White')
        for y in (.42, .78, 1.10):
            p.b((x, y, .05), (.68, .18, 1.16), m if y == .78 else 'Quartz')


@module('cafe_counter__far')
def _(p):
    p.b((0, .52, 0), (3.2, 1.04, .80), 'Oak')
    p.b((0, 1.06, 0), (3.2, .05, .94), 'Quartz')
    p.b((-.9, 1.32, -.1), (.80, .46, .50), 'Steel')
    p.b((.8, 1.26, 0), (.90, .34, .50), 'Quartz')
    p.b((0, 2.20, -.30), (2.9, .40, .06), 'Black')
    p.b((0, 2.20, -.265), (2.6, .28, .01), 'Cove')


@module('restroom__far')
def _(p):
    p.b((0, 1.40, -.30), (5.0, 2.8, 3.4), 'Pale')
    p.b((0, 2.60, 1.45), (5.0, .40, .14), 'Graphite')
    for s, m in ((-1, 'Teal'), (1, 'Red')):
        p.b((s * 1.4, 1.05, 1.42), (.96, 2.1, .04), 'Graphite')
        p.b((s * 1.4, 1.60, 1.45), (.24, .34, .02), m)


@module('security_lane__far')
def _(p):
    p.b((-.42, .42, 0), (.62, .84, 4.0), 'Steel')
    p.b((-.42, .95, .1), (.76, .70, 1.5), 'Pale')
    for s in (-1, 1):
        p.b((.42 + s * .42, 1.08, .2), (.10, 2.16, .50), 'White')
    p.b((.42, 2.10, .2), (.94, .16, .50), 'White')


@module('table_set__far')
def _(p):
    p.b((0, .73, 0), (.72, .04, .72), 'Oak')
    p.b((0, .36, 0), (.07, .72, .07), 'Graphite')
    for s in (-1, 1):
        p.b((s * .55, .45, 0), (.40, .05, .42), 'Oak')
        p.b((s * .74, .66, 0), (.04, .40, .42), 'Oak')


@module('kiosk__far')
def _(p):
    p.b((0, .52, 0), (.42, 1.04, .30), 'White')
    p.b((0, 1.30, .02), (.50, .56, .10), 'Black')
    p.b((0, 1.32, .075), (.42, .44, .01), 'Blue')


@module('checkin__far')
def _(p):
    p.b((-.44, .54, .30), (1.0, 1.08, .64), 'White')
    p.b((.52, .16, .28), (.78, .32, 1.16), 'Steel')
    p.b((0, 1.35, -.62), (1.9, 2.7, .12), 'Pale')
    p.b((0, 2.36, -.50), (1.84, .56, .14), 'Graphite')
    p.face(-.88, .88, 2.12, 2.60, -.427, 'Sign')


@module('egate__far')
def _(p):
    for s in (-1, 1):
        p.b((s * .57, .50, 0), (.22, 1.0, 1.30), 'Aluminium')
        a, b = sorted((s * .02, s * .46))
        p.face(a, b, .20, 1.40, .05, 'Frost')


@module('flight_board__far')
def _(p):
    p.b((0, 1.80, 0), (7.2, 2.64, .30), 'Graphite')
    p.face(-3.5, 3.5, .60, 3.00, .164, 'Sign')
    for s in (-1, 1):
        p.b((s * 2.6, .25, 0), (.62, .50, .20), 'DarkSteel')


@module('ceiling_raft__far', ground='ceiling', bake=.5, low=.4)
def _(p):
    for k in range(7):
        p.b((-1.5 + k * .5, CEILING - .19, 0), (.07, .22, 3.0), 'Oak')


@module('back_bar__far')
def _(p):
    p.b((0, 1.36, -.06), (3, 2.72, .12), 'OakDark')
    for y, m in ((1.30, 'White'), (1.72, 'Teal'), (2.14, 'Quartz')):
        p.b((0, y, .12), (2.8, .035, .24), 'Oak')
        p.b((0, y + .09, .12), (2.4, .14, .08), m)
    p.b((0, .47, .24), (3, .94, .62), 'White')


@module('podium__far')
def _(p):
    p.b((0, .55, 0), (1.25, 1.10, .52), 'White')
    p.b((-.30, 1.30, -.06), (.44, .30, .03), 'Black')


@module('charging_bar__far')
def _(p):
    p.b((0, 1.03, 0), (2.4, .05, .56), 'Oak')
    for s in (-1, 1):
        p.b((s * 1.02, .52, 0), (.06, 1.0, .44), 'Graphite')
    for x in (-.68, 0, .68):
        p.b((x, .73, .62), (.32, .08, .32), 'Fabric')
        p.b((x, .35, .62), (.05, .70, .05), 'Steel')


@module('vending__far')
def _(p):
    p.b((0, .98, 0), (1.02, 1.84, .82), 'Graphite')
    p.b((-.14, 1.12, .415), (.62, 1.28, .02), 'Quartz')


# ---------------------------------------------------------------- the building outside

@module('mullion_out', ground='wall', bake=.3)
def _(p):
    """The upright between two panes; it is stretched between y .5 and 1.5."""
    ring = [(-.035, .02), (-.035, .19), (-.022, .22), (.022, .22), (.035, .19), (.035, .02)]
    p.solid([[(x, y, z) for x, z in ring] for y in (0, .5, 1.5, 2)], 'frame')


@module('mullion_thin', ground='wall', bake=.2)
def _(p):
    p.b((0, .25, .055), (.05, .5, .09), 'frame')
    p.b((0, 1.0, .055), (.05, 1.0, .09), 'frame')
    p.b((0, 1.75, .055), (.05, .5, .09), 'frame')


@module('sill_out', ground='wall', bake=.3)
def _(p):
    """A weathered sill, a metre each side of the middle; stretched along x between the ends."""
    prof = [(-.10, .0), (-.10, .20), (-.07, .24), (-.045, .24), (.0, .04), (.0, .0)]
    p.extrude(prof, -1, 1, 'sill')
    p.b((0, -.012, .06), (1.96, .03, .06), 'frame')


@module('head_out', ground='wall', bake=.35, low=.35)
def _(p):
    prof = [(.0, .0), (.0, .16), (.02, .22), (.07, .22), (.10, .0)]
    p.extrude(prof, -1, 1, 'frame')
    p.b((0, -.03, .045), (1.98, .06, .05), 'frame')


@module('transom_out', ground='wall', bake=.2)
def _(p):
    p.b((0, 0, .07), (2, .06, .12), 'frame')


def door_leaf(p, x0, x1, y0, y1, z, handle):
    w = .055
    for x in (x0 + w / 2, x1 - w / 2):
        p.b((x, (y0 + y1) / 2, z), (w, y1 - y0, .045), 'frame', .004)
    for y, h in ((y0 + .06, .12), (y1 - .04, .08)):
        p.b(((x0 + x1) / 2, y, z), (x1 - x0 - 2 * w, h, .045), 'frame')
    p.face(x0 + w, x1 - w, y0 + .12, y1 - .08, z, 'door')
    p.face(x0 + w, x1 - w, 1.02, 1.07, z + .004, 'sill')
    p.face(x0 + w, x1 - w, 1.50, 1.53, z + .004, 'sill')


@module('entrance_bay', ground='floor', bake=.6, low=.35)
def _(p):
    """One doorway of the draught lobby, 3.6 m wide and 3.3 high, standing .95 m out of the wall: four leaves that
    slide in a header with its sensor, a transom light over them, a mat well and the marks on the glass."""
    W, H, D = 3.6, 3.3, .95
    for s in (-1, 1):
        x = s * (W / 2 - .06)
        p.b((x, H / 2, D - .08), (.12, H, .16), 'frame', .008)
        p.b((x, H / 2, .06), (.10, H, .12), 'frame')
        p.b((x, .08, D / 2), (.06, .16, D - .2), 'frame')
        for a in (0, 1):
            pts = [(x + (a * 2 - 1) * .012, .16, .12), (x + (a * 2 - 1) * .012, .16, D - .16),
                   (x + (a * 2 - 1) * .012, H - .5, D - .16), (x + (a * 2 - 1) * .012, H - .5, .12)]
            p.quad(pts[::-1] if a else pts, 'glass')
    p.b((0, H - .11, D / 2 - .015), (W - .02, .20, D - .03), 'canopy', .01)
    p.b((0, 2.46, D - .10), (W - .24, .26, .24), 'frame', .01)       # the header the leaves hang from
    p.b((0, 2.40, D + .032), (.26, .07, .05), 'door', .008)          # its sensor
    p.face(-W / 2 + .12, W / 2 - .12, 2.59, H - .20, D - .10, 'glass')
    p.b((0, (2.59 + H - .2) / 2, D - .09), (.05, H - .2 - 2.59, .05), 'frame')
    lead = (W - .24) / 4
    for k in range(4):
        x0 = -W / 2 + .12 + k * lead
        door_leaf(p, x0, x0 + lead, .02, 2.33, D - (.13 if k in (1, 2) else .075), k)
    for s in (-1, 1):                                                # pulls for the night, fire brigade key box
        p.rod([(s * .10, .85, D - .06), (s * .10, 1.45, D - .06)], .014, 'steel', 6)
        for y in (.88, 1.42):
            p.b((s * .10, y, D - .085), (.016, .016, .05), 'steel')
    p.b((W / 2 - .06, 1.25, D + .012), (.075, .20, .024), 'steel', .003)
    p.b((0, .008, D + .55), (2.6, .016, 1.0), 'bark')
    for k in range(9):
        p.b((-1.2 + k * .3, .018, D + .55), (.02, .006, .96), 'steel')
    p.b((0, H - .215, D / 2 + .15), (W - .6, .012, .12), 'downlight')


@module('canopy_bay', ground=None, bake=.5, low=.45)
def _(p):
    """Three metres of canopy, 2.6 deep, its underside at y 0: tapered blade, gutter behind the edge, lamps in the soffit."""
    prof = [(.0, .0), (.0, 2.28), (.10, 2.60), (.19, 2.60), (.19, 2.52), (.40, .55), (.42, .0)]
    p.extrude(prof, -1.5, 1.5, 'canopy', cap=True)
    p.b((0, .145, 2.605), (3.0, .05, .02), 'trim')
    for x in (-.75, .75):
        for z in (.75, 1.75):
            p.turn([(.105, -.012), (.105, .0)], 'steel', (x, 0, z), Y, 14)
            p.turn([(0, -.010), (.085, -.010)], 'downlight', (x, 0, z), Y, 14)
    for x in (-1.5, 0):
        p.b((x + .75, -.004, 1.12), (1.47, .006, 2.2), 'soffit')


@module('canopy_tie', ground=None, bake=.2)
def _(p):
    """The rod that holds a canopy back to the wall, with its two forks: from (y .42, z 2.1) up to (y 1.75, z 0)."""
    a, b = Vector((0, .36, 2.05)), Vector((0, 1.75, .06))
    p.rod([a, b], .018, 'steel', 8)
    for q, d in ((a, (b - a).normalized()), (b, (a - b).normalized())):
        p.rod([q, q + d * .16], .030, 'steel', 8)
        p.turn([(.05, -.03), (.05, .03), (0, .03)], 'steel', q, X, 10)
        p.turn([(0, -.03), (.05, -.03)], 'steel', q, X, 10)
    p.b((0, 1.75, .02), (.20, .30, .04), 'steel', .006)
    p.b((0, .34, 2.05), (.14, .05, .26), 'steel', .006)


@module('porch_column', ground='floor', bake=.4, low=.4)
def _(p):
    """A round steel post on a base plate, four arms at its head. The shaft is stretched between y .6 and 1.6."""
    p.b((0, .02, 0), (.52, .04, .52), 'shoe', .006)
    p.bolts((0, .04, 0), Y, .30, 4, .022, paint('steel'), math.pi / 4)
    for k in range(4):
        a = k * math.pi / 2
        c, s = math.cos(a), math.sin(a)
        p.solid([[(c * r - s * t, y, s * r + c * t) for r, y in ((.12, .04), (.235, .04), (.235, .07), (.12, .26))] for t in (-.008, .008)], 'support')
    p.turn([(.135, .04), (.135, .6), (.125, 1.6), (.115, 2.2), (.10, 2.26), (0, 2.26)], 'support', seg=18)
    p.turn([(.118, 2.12), (.15, 2.14), (.15, 2.20), (.112, 2.22)], 'steel', seg=18)
    for k in range(4):
        a = k * math.pi / 2 + math.pi / 4
        c, s = math.cos(a), math.sin(a)
        p.rod([(c * .06, 2.16, s * .06), (c * .24, 2.60, s * .24), (c * .52, 2.96, s * .52)], [.055, .045, .032], 'support', 8)
        p.turn([(.085, 2.96), (.085, 3.0), (0, 3.0)], 'steel', (c * .53, 0, s * .53), Y, 10)


@module('letters', ground='wall', bake=.25)
def _(p):
    """The building says what it is, in letters .72 m high held off the wall."""
    curve = bpy.data.curves.new('t', 'FONT')
    curve.body, curve.size, curve.extrude, curve.bevel_depth, curve.resolution_u = 'VERTIPORT', .98, .035, 0, 4
    curve.space_character, curve.align_x = 1.06, 'CENTER'
    ob = ak.link(bpy.data.objects.new('t', curve))
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(ob)
    tmp = bmesh.new()
    tmp.from_mesh(me)
    bmesh.ops.remove_doubles(tmp, verts=tmp.verts, dist=1e-4)
    for v in tmp.verts:
        v.co = ak.g2b((v.co.x, v.co.y, v.co.z + .12))
    bmesh.ops.triangulate(tmp, faces=tmp.faces)
    bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
    p.absorb(tmp, paint('letters'))
    for y in (.12, .60):
        p.b((0, y, .055), (5.3, .035, .03), 'steel')


def shrubs(p, width, depth, foot, top, rnd, leaves):
    """A clipped hedge: a dark body, and over it leaves that lie along its faces, closed so either side can be seen."""
    nx, body = 12, []
    for k in range(nx + 1):
        x = (k / nx - .5) * width
        end = .72 if k in (0, nx) else 1
        w, h = depth / 2 * end * rnd.uniform(.86, .95), top * (.86 if end < 1 else 1) * rnd.uniform(.86, .94)
        body.append([(x, foot, -w * .92), (x, foot + h * .8, -w), (x, foot + h, -w * .72), (x, foot + h * 1.02, 0),
                     (x, foot + h, w * .72), (x, foot + h * .8, w), (x, foot, w * .92)])
    p.solid(body, 'foliage')
    for _ in range(leaves):
        x, t = rnd.uniform(-.5, .5) * width, rnd.random()
        if t < .4:
            at, n = Vector((x, foot + top * .93, rnd.uniform(-.44, .44) * depth)), Vector((0, 1, 0))
        elif t < .94:
            side = rnd.choice((-1, 1))
            at, n = Vector((x, foot + rnd.uniform(.12, .92) * top, side * depth * .455)), Vector((0, .25, side))
        else:
            side = rnd.choice((-1, 1))
            at, n = Vector((side * width * .49, foot + rnd.uniform(.15, .85) * top, rnd.uniform(-.38, .38) * depth)), Vector((side, .25, 0))
        d = n * .55 + Vector((rnd.uniform(-1, 1), rnd.uniform(-.2, .7), rnd.uniform(-1, 1)))
        p.leaf(at - n * .02, d, rnd.uniform(.12, .17), .10, rnd.choice(('foliage', 'foliageTop', 'foliageTop')), True)


@module('planter_out', ground='floor', bake=.4, low=.4)
def _(p):
    """A planter 2.35 m long at the forecourt: precast walls with a bench edge, clipped planting."""
    r = random.Random(21)
    W, D = 2.35, 1.10
    for z in (-1, 1):
        p.b((0, .27, z * (D / 2 - .06)), (W, .54, .12), 'planter', .012)
    for x in (-1, 1):
        p.b((x * (W / 2 - .06), .27, 0), (.12, .54, D - .24), 'planter')
    p.b((0, .47, 0), (W - .24, .04, D - .24), 'soil')
    shrubs(p, W - .3, D - .30, .47, .50, r, 270)


@module('tree_out', ground=None, bake=.8, low=.4)
def _(p):
    """A young tree in a grate, 4.2 m, its crown 1.7 across."""
    r = random.Random(8)
    p.turn([(.42, 0), (.42, .02), (.16, .02)], 'steel', seg=16)
    p.rod([(0, 0, 0), (.02, .9, .01), (-.02, 1.8, 0), (.01, 2.7, .02), (0, 3.5, 0)], [.06, .05, .042, .03, .012], 'bark', 8)
    for a, h, l in ((.4, 1.75, .55), (2.1, 1.95, .6), (3.6, 1.85, .55), (5.1, 2.2, .5), (1.3, 2.6, .4), (4.3, 2.8, .4)):
        p.rod([(0, h, 0), (math.cos(a) * l * .5, h + .28, math.sin(a) * l * .5), (math.cos(a) * l, h + .7, math.sin(a) * l)], [.024, .018, .008], 'bark', 5, False)
    for a, h, l, s in ((.4, 2.5, .42, .42), (2.1, 2.7, .42, .46), (3.6, 2.55, .42, .42), (5.1, 2.95, .36, .42), (1.3, 3.3, .22, .40), (4.3, 3.45, .16, .38), (0, 3.85, 0, .30)):
        c = Vector((math.cos(a) * l, h, math.sin(a) * l))
        tmp = bmesh.new()
        bmesh.ops.create_icosphere(tmp, subdivisions=1, radius=1)
        for v in tmp.verts:
            q = v.co * (s * .50 * (1 + r.uniform(-.2, .2)))
            v.co = ak.g2b((c.x + q.x, c.y + q.z * .8, c.z + q.y))
        bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
        p.absorb(tmp, paint('foliage'))
        for _ in range(58):
            t, e = r.uniform(0, 2 * math.pi), math.asin(r.uniform(-.85, 1))
            d = Vector((math.cos(t) * math.cos(e), math.sin(e) * .85, math.sin(t) * math.cos(e)))
            along = d * .6 + Vector((r.uniform(-1, 1), r.uniform(-.9, .5), r.uniform(-1, 1)))
            p.leaf(c + d * s * r.uniform(.48, 1.0), along, .19, .13, r.choice(('foliage', 'foliageTop', 'foliageTop')), True)


@module('bench_out')
def _(p):
    for k in range(5):
        p.b((0, .435, -.18 + k * .09), (1.9, .035, .078), 'bench', .005)
    for x in (-.72, .72):
        p.b((x, .21, 0), (.06, .42, .40), 'steel', .006)
        p.b((x, .012, 0), (.12, .024, .46), 'steel')


@module('bollard_out')
def _(p):
    """A steel bollard, .95 m: flange with its bolts, two bands, a domed cap."""
    p.turn([(.14, 0), (.14, .016), (.062, .016)], 'steel', seg=14)
    p.turn([(.06, .016), (.06, .66)], 'bollard', seg=14)
    p.turn([(.06, .66), (.0635, .66), (.0635, .76), (.06, .76)], 'bollardCap', seg=14)
    p.turn([(.06, .76), (.06, .80)], 'bollard', seg=14)
    p.turn([(.06, .80), (.0635, .80), (.0635, .90), (.06, .90)], 'bollardCap', seg=14)
    p.turn([(.06, .90), (.052, .935), (.03, .955), (0, .96)], 'bollard', seg=14)


@module('stop_sign')
def _(p):
    """The totem at the kerb where taxis and shuttles stop: a slim blade, a lit head, a timetable case."""
    p.b((0, .02, 0), (.52, .04, .34), 'steel', .006)
    p.b((0, 1.35, 0), (.34, 2.62, .09), 'canopy', .012)
    p.b((0, 2.38, .047), (.28, .40, .006), 'lamp')
    p.b((0, 2.38, -.047), (.28, .40, .006), 'lamp')
    p.b((0, 1.42, .048), (.27, .80, .010), 'letters', .003)
    p.b((0, 2.10, .049), (.28, .05, .008), 'trim')


@module('dock_door', ground='wall', bake=.4)
def _(p):
    """The service door, 6.4 m wide and 4.0 high: a sectional leaf in its tracks, dock bumpers, a lamp, a side door."""
    W, H = 6.4, 4.0
    for s in (-1, 1):
        p.b((s * (W / 2 + .10), H / 2, .10), (.22, H, .22), 'frame', .01)
        p.b((s * (W / 2 - 1.0), .45, .22), (.24, .50, .10), 'door', .02)
        p.b((s * (W / 2 + .10), .75, .23), (.10, 1.2, .05), 'bollardCap')
    p.b((0, H + .12, .13), (W + .42, .26, .28), 'frame', .01)
    n = 7
    for k in range(n):
        y = (k + .5) * H / n
        p.b((0, y, .19), (W - .06, H / n - .022, .04), 'serviceDoor', .008)
        for j in range(2):
            p.b((0, y - .12 + j * .24, .213), (W - .1, .018, .012), 'steel')
    for k in range(4):                                             # a row of lights in the fourth section
        p.b((-2.1 + k * 1.4, (4.5) * H / n, .214), (.90, .30, .010), 'glass')
    p.b((0, H + .40, .17), (.60, .10, .26), 'steel', .008)
    p.b((0, H + .345, .18), (.50, .012, .18), 'downlight')


@module('tower_cab', ground=None, bake=.6, low=.4)
def _(p):
    """The control cab on the tower: 7.9 m across, 2.8 high from its floor, the glass leaning out 15 degrees. The
    building stands behind it (z 0 is the middle of the shaft); a gallery with its rail goes round three sides."""
    W, D, H = 7.9, 3.1, 2.8
    lean = .42
    y0, y1 = .78, H - .24
    lo, hi = (W / 2 - lean, D / 2 - lean), (W / 2, D / 2)
    def at(u, v, side):
        """u 0..1 along a side of the cab, v 0..1 up the glass."""
        a, b = lo[0] + (hi[0] - lo[0]) * v, lo[1] + (hi[1] - lo[1]) * v
        y = y0 + (y1 - y0) * v
        return {'front': (-a + 2 * a * u, y, b), 'back': (a - 2 * a * u, y, -b), 'right': (a, y, b - 2 * b * u), 'left': (-a, y, -b + 2 * b * u)}[side]
    p.b((0, .39, 0), (2 * lo[0] + .02, .78, 2 * lo[1] + .02), 'core', .01)
    p.b((0, .80, 0), (2 * lo[0] + .16, .06, 2 * lo[1] + .16), 'cap', .006)
    for side, n in (('front', 5), ('back', 5), ('left', 2), ('right', 2)):
        for k in range(n):
            p.quad([at((k + .0) / n, 0, side), at((k + 1) / n, 0, side), at((k + 1) / n, 1, side), at(k / n, 1, side)], 'cab')
        for k in range(n + (side in ('front', 'back'))):
            u = k / n
            if side in ('left', 'right') and k == 0: continue
            p.rod([at(u, -.01, side), at(u, 1.01, side)], .048, 'mullion', 6, False)
    p.b((0, H - .12, 0), (W + .30, .24, D + .24), 'roof', .02)
    p.b((0, H + .06, 0), (W + 1.7, .16, D + 1.5), 'roof', .03)
    p.b((0, H - .035, 0), (W + 1.5, .03, D + 1.3), 'reveal')
    p.b((0, H + .22, 0), (W + 1.1, .16, D + .9), 'cap', .012)
    for x in (-2.6, 0, 2.6):
        p.b((x, H - .056, D / 2 + .45), (1.3, .012, .10), 'downlight')
    p.b((-1.9, H + .62, -.2), (1.5, .66, .9), 'mast', .02)              # the air handler on the roof
    for k in range(7):
        p.b((-1.9, H + .38 + k * .075, .255), (1.36, .03, .02), 'reveal')
    p.turn([(.30, 0), (.30, .06), (0, .06)], 'reveal', (-1.9, H + .95, -.2), Y, 16)
    # the gallery
    g = .52
    p.b((0, -.05, .18), (W - .3, .10, D + .20), 'cap', .01)
    x1, z1 = W / 2 - .20, D / 2 + .24
    rail = [(-x1, -D / 2 + .1), (-x1, z1), (x1, z1), (x1, -D / 2 + .1)]
    for y, r in ((1.08, .022), (.72, .012), (.40, .012)):
        p.rod([(x, y, z) for x, z in rail], r, 'rail', 6)
    for a, b in zip(rail, rail[1:]):
        n = max(1, round(math.hypot(b[0] - a[0], b[1] - a[1]) / 1.4))
        for k in range(n + (b is rail[-1])):
            x, z = a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n
            p.b((x, .54, z), (.036, 1.08, .036), 'post')


@module('tower_door', ground='wall', bake=.35)
def _(p):
    """At the foot of the tower: a pair of steel doors under a hood, a louvre above, a lamp."""
    p.b((0, 1.12, .05), (1.96, 2.24, .10), 'reveal', .008)
    for s in (-1, 1):
        p.b((s * .46, 1.08, .105), (.90, 2.10, .035), 'mullion', .006)
        p.b((s * .10, 1.04, .15), (.025, .28, .035), 'rail')
        p.b((s * .46, 1.65, .125), (.34, .44, .008), 'slot')
        for y in (.30, 1.08, 1.86):
            p.b((s * .915, y, .125), (.03, .12, .03), 'rail')
    p.b((0, 2.42, .42), (2.4, .10, .86), 'cap', .012)
    p.b((0, 2.362, .46), (1.2, .012, .14), 'downlight')
    p.b((0, 3.10, .05), (1.9, .90, .10), 'reveal', .008)
    for k in range(9):
        ax = (Vector(X), Vector((0, .8, .6)), Vector((0, -.6, .8)))
        p.box((0, 2.74 + k * .09, .09), (1.76, .012, .10), paint('mullion'), 0, ax)


@module('louvre', ground='wall', bake=.3)
def _(p):
    W, H = 2.4, 1.5
    p.b((0, 0, .02), (W, H, .04), 'reveal')
    for s in (-1, 1):
        p.b((s * (W / 2 - .03), 0, .06), (.06, H, .10), 'mullion')
        p.b((0, s * (H / 2 - .03), .06), (W, .06, .10), 'mullion')
    ax = (Vector(X), Vector((0, .75, .66)), Vector((0, -.66, .75)))
    for k in range(12):
        p.box((0, -.62 + k * .113, .065), (W - .14, .012, .11), paint('mullion'), 0, ax)


@module('floodlight', ground=None, bake=.3)
def _(p):
    """The head of a lighting mast: four LED fittings on a crossarm, tipped over the deck (-z), y 0 at the arm."""
    p.b((0, .10, .02), (2.3, .10, .10), 'mast')
    p.turn([(.13, -.10), (.13, .16), (.09, .20), (0, .20)], 'mast', (0, 0, .02), Y, 8)
    t = math.radians(24)
    ax = (Vector(X), Vector((0, math.cos(t), -math.sin(t))), Vector((0, math.sin(t), math.cos(t))))
    for x in (-.84, -.29, .29, .84):
        c = Vector((x, .10, -.36))
        p.box(c, (.46, .07, .50), paint('mast'), 0, ax)
        p.box(c + ax[1] * .055, (.30, .05, .42), paint('mast'), 0, ax)
        p.box(c - ax[1] * .040, (.40, .012, .42), paint('lamp'), 0, ax)
        p.b((x, .10, -.10), (.10, .05, .20), 'mast')


@module('mast_foot', ground='floor', bake=.25)
def _(p):
    p.b((0, .02, 0), (.56, .04, .56), 'post')
    for x, z in ((1, 1), (1, -1), (-1, -1), (-1, 1)):
        p.b((x * .22, .06, z * .22), (.045, .04, .045), 'mast')
    for k in range(4):
        a = k * math.pi / 2
        c, s = math.cos(a), math.sin(a)
        p.solid([[(c * r - s * t, y, s * r + c * t) for r, y in ((.10, .04), (.25, .04), (.25, .07), (.12, .34))] for t in (-.007, .007)], 'mast')
    p.b((0, .95, -.135), (.13, .34, .02), 'post', .004)


@module('strut_foot', ground='floor', bake=.5)
def _(p):
    """The cast shoe two raking columns share: a plinth, a base casting with ribs, bolts. For columns .9 m thick."""
    p.solid([[(x * k, y, z * k) for x, z in ((-1, -.72), (1, -.72), (1, .72), (-1, .72))] for y, k in ((0, 1.18), (.42, 1.18), (.50, 1.10))], 'shoe')
    p.solid([[(x * k, y, z * k) for x, z in rounded(1.7, 1.02, .2, 1)] for y, k in ((.50, 1), (.58, 1), (.64, .92))], 'steel')
    p.solid([[(x * k, y, z * k) for x, z in rounded(1.10, .94, .3, 2)] for y, k in ((.62, 1), (.80, .93), (.88, .84))], 'strut')
    for x in (-.70, .70):
        for z in (-.43, .43):
            p.b((x, .66, z), (.09, .10, .09), 'steel')


@module('strut_head', ground='ceiling_out', bake=.4)
def _(p):
    """Where a raking column takes the slab: a bearing plate, four stiffeners, a pin housing. Its top is y 0."""
    p.b((0, -.04, 0), (1.25, .08, 1.25), 'steel')
    p.turn([(.46, -.34), (.50, -.30), (.50, -.08)], 'strut', seg=12)
    for k in range(4):
        a = k * math.pi / 2 + math.pi / 4
        c, s = math.cos(a), math.sin(a)
        p.solid([[(c * r - s * t, y, s * r + c * t) for r, y in ((.46, -.34), (.80, -.10), (.80, -.07), (.46, -.07))] for t in (-.014, .014)], 'steel')


@module('antenna', ground=None, bake=.2, low=.6)
def _(p):
    """The top of the tower's mast from y 0: a VHF whip, two dipoles, the obstruction light, a camera."""
    p.turn([(.10, 0), (.085, 2.9), (.05, 2.95), (.05, 5.5), (0, 5.5)], 'mast', seg=10)
    p.turn([(.20, 0), (.20, .03), (.10, .03)], 'mast', seg=12)
    for y, r in ((3.4, .9), (4.5, .6)):
        p.rod([(-r, y, 0), (r, y, 0)], .022, 'mast', 6)
        for s in (-1, 1):
            p.rod([(s * r, y - .45, 0), (s * r, y + .45, 0)], .016, 'rail', 6)
            p.turn([(.035, 0), (.035, .08), (0, .08)], 'reveal', (s * r, y - .04, 0), Y, 8)
    p.turn([(.09, 5.5), (.09, 5.6), (.12, 5.62), (.12, 5.80), (.06, 5.90), (0, 5.91)], 'lamp', seg=12)
    p.b((.20, 2.3, .10), (.10, .10, .26), 'cap', .01)
    p.b((.12, 2.3, 0), (.16, .03, .03), 'mast')
    for s in (-1, 1):
        p.rod([(0, 2.6, 0), (s * .8, .02, .3 * s)], .010, 'rail', 5, False)


# ---------------------------------------------------------------- the forecourt
# What stands in front of the doors. The page gives a car's paint and a person's clothes their colours when it sets one
# down (vertiport_forecourt.js), so one car is a whole rank of them.

PEOPLE = Path(__file__).resolve().parents[3] / 'models/visual_assets/people/civilian'


def wheel(p, x, y, z, r, w):
    s = 1 if x > 0 else -1
    p.turn([(0, -w / 2), (r * .93, -w / 2), (r, -w / 2 + .03), (r, w / 2 - .03), (r * .93, w / 2), (r * .66, w / 2)], 'tyre', (x, y, z), (s, 0, 0), 16)
    p.turn([(r * .66, w / 2), (r * .60, w / 2 - .035), (r * .2, w / 2 - .02), (0, w / 2 - .02)], 'steel', (x, y, z), (s, 0, 0), 12)


def car_body(p, taxi=False):
    """An electric saloon, 4.62 x 1.84 x 1.50, its nose at +z."""
    rows = []
    for z, w, y0, y1, crown in ((2.31, .60, .36, .58, .01), (2.24, .78, .27, .66, .03), (1.95, .885, .21, .77, .04), (1.45, .915, .19, .86, .05),
                                (.95, .92, .18, .93, .04), (-.2, .92, .18, .95, .02), (-1.2, .92, .18, .97, .02), (-1.8, .90, .20, .99, .03),
                                (-2.15, .84, .27, .97, .03), (-2.31, .70, .38, .88, .01)):
        m = y0 + (y1 - y0) * .52
        rows.append([(-w * .86, y0, z), (-w * .985, y0 + .10, z), (-w, m, z), (-w * .965, y1 - .05, z), (-w * .86, y1, z), (0, y1 + crown, z),
                     (w * .86, y1, z), (w * .965, y1 - .05, z), (w, m, z), (w * .985, y0 + .10, z), (w * .86, y0, z)])
    p.solid(rows, 'carPaint')
    glass = []
    for z, w, y1, top in ((1.12, .80, .93, .80), (.16, .82, 1.43, .60), (-.55, .82, 1.46, .60), (-1.15, .81, 1.42, .59), (-2.02, .77, .99, .74)):
        glass.append([(-w, .92, z), (-top, y1, z), (top, y1, z), (w, .92, z)])
    p.solid(glass, 'glass')
    roof = []
    for z, w, y in ((.20, .59, 1.43), (.02, .60, 1.46), (-.55, .605, 1.48), (-1.1, .595, 1.45), (-1.32, .60, 1.36)):
        roof.append([(-w, y - .02, z), (-w * .86, y + .02, z), (0, y + .032, z), (w * .86, y + .02, z), (w, y - .02, z), (0, y - .03, z)])
    p.solid(roof, 'carPaint')
    for s in (-1, 1):
        for a, b in (((s * .80, .94, 1.08), (s * .602, 1.43, .17)), ((s * .825, .94, -.42), (s * .607, 1.45, -.46)), ((s * .78, .99, -1.92), (s * .60, 1.42, -1.18))):
            p.rod([a, b], .026, 'carPaint', 5, False)
        p.b((s * .97, .98, .72), (.17, .11, .10), 'carPaint', .02)
        for z in (1.42, -1.42):
            p.turn([(.375, 0), (0, .012)], 'reveal', (s * .905, .34, z), (s, 0, 0), 14)
            wheel(p, s * .835, .325, z, .325, .21)
        p.b((s * .60, .665, 2.19), (.30, .055, .10), 'lamp', .01)
        p.b((s * .58, .83, -2.235), (.40, .06, .10), 'tail', .01)
    p.b((0, .36, 2.29), (1.05, .10, .06), 'reveal', .01)
    p.b((0, .56, -2.315), (.50, .11, .02), 'letters')
    p.b((0, .40, -2.29), (1.10, .09, .06), 'reveal', .01)
    if taxi:
        p.b((0, 1.565, -.35), (.52, .15, .20), 'lamp', .03)
        p.b((0, 1.495, -.35), (.36, .03, .14), 'reveal')


@module('car', bake=.5, low=.45)
def _(p):
    car_body(p)


@module('taxi', bake=.5, low=.45)
def _(p):
    car_body(p, True)


@module('shuttle', bake=.5, low=.45)
def _(p):
    """A low-floor shuttle, 6.9 x 2.10 x 2.75, its door on its right, -x."""
    L = 6.9
    rows = []
    for z, w, y0, y1 in ((L / 2, .90, .42, 1.00), (L / 2 - .06, 1.0, .30, 1.08), (L / 2 - .30, 1.05, .24, 1.12), (0, 1.05, .24, 1.12), (-L / 2 + .15, 1.05, .24, 1.12), (-L / 2, 1.0, .32, 1.10)):
        rows.append([(-w, y0, z), (-w, y1, z), (w, y1, z), (w, y0, z)])
    p.solid(rows, 'carPaint')
    rows = []
    for z, w, y1, top in ((L / 2 - .10, .98, 1.12, .96), (L / 2 - .42, 1.03, 2.36, .97), (0, 1.03, 2.40, .98), (-L / 2 + .16, 1.03, 2.38, .97), (-L / 2 + .06, 1.0, 1.12, .98)):
        rows.append([(-w, 1.08, z), (-top, y1, z), (top, y1, z), (w, 1.08, z)])
    p.solid(rows, 'glass')
    rows = []
    for z, w, y in ((L / 2 - .36, .96, 2.34), (L / 2 - .55, 1.0, 2.40), (0, 1.02, 2.42), (-L / 2 + .2, 1.0, 2.40), (-L / 2 + .06, .97, 2.34)):
        rows.append([(-w, y - .10, z), (-w, y + .10, z), (-w * .8, y + .20, z), (w * .8, y + .20, z), (w, y + .10, z), (w, y - .10, z)])
    p.solid(rows, 'carPaint')
    p.b((0, 2.68, -.8), (1.3, .16, 1.7), 'cap', .04)
    p.b((0, 2.44, L / 2 - .40), (1.3, .17, .06), 'lamp')
    for s in (-1, 1):
        for z in (1.9, .95, 0, -.95, -1.9, -2.9):
            p.b((s * 1.022, 1.72, z), (.03, 1.22, .07), 'reveal')
        for z in (2.25, -2.25):
            p.turn([(.47, 0), (0, .012)], 'reveal', (s * 1.052, .42, z), (s, 0, 0), 16)
            wheel(p, s * .97, .40, z, .40, .24)
        p.b((s * .76, .74, L / 2 - .01), (.30, .10, .08), 'lamp', .01)
        p.b((s * .82, 1.0, -L / 2 - .005), (.16, .30, .05), 'tail', .01)
        p.rod([(s * 1.0, 2.2, L / 2 - .45), (s * 1.16, 2.1, L / 2 - .10), (s * 1.16, 1.86, L / 2 - .08)], .02, 'reveal', 5)
    p.b((-1.056, 1.28, .475), (.02, 2.0, .92), 'glass')
    for z in (.02, .475, .93):
        p.b((-1.066, 1.28, z), (.02, 2.04, .05), 'reveal')
    p.b((0, .50, L / 2 - .02), (1.5, .14, .06), 'reveal', .01)


@module('bikes', bake=.3, low=.5)
def _(p):
    """Four hoops 2.9 m along, three bicycles at them."""
    for k in range(4):
        x = -1.2 + k * .8
        arch = [(x, 0, -.38), (x, .62, -.38), (x, .76, -.24), (x, .76, .24), (x, .62, .38), (x, 0, .38)]
        p.rod(arch, .024, 'steel', 6)
        for z in (-.38, .38):
            p.turn([(.07, 0), (.07, .012), (.024, .012)], 'steel', (x, 0, z), Y, 8)
    for k, paintwork in ((0, 'carPaint'), (1, 'reveal'), (3, 'coreTrim')):
        x = -1.2 + k * .8 + .11
        z0, z1, r = -.52, .53, .33
        for z in (z0, z1):
            p.turn([(r - .028, -.012), (r, -.012), (r, .012), (r - .028, .012)], 'tyre', (x, r, z), X, 16)
            p.turn([(.022, -.035), (.022, .035)], 'steel', (x, r, z), X, 6)
            for a in range(3):
                c, s = math.cos(a * math.pi / 3), math.sin(a * math.pi / 3)
                p.rod([(x, r + c * r * .92, z + s * r * .92), (x, r - c * r * .92, z - s * r * .92)], .004, 'steel', 3, False)
        bb, seat, head = (x, .30, -.06), (x, .84, -.24), (x, .80, .36)
        for a, b in ((bb, seat), (bb, (x, .66, .39)), ((x, .72, -.20), head), (bb, (x, r, z0)), ((x, .72, -.20), (x, r, z0)), (head, (x, r, z1))):
            p.rod([a, b], .016, paintwork, 5, False)
        p.b((x, .87, -.26), (.13, .05, .25), 'tyre', .015)
        p.rod([head, (x, .98, .33)], .014, 'steel', 5, False)
        p.rod([(x - .26, 1.0, .24), (x - .1, .98, .35), (x + .1, .98, .35), (x + .26, 1.0, .24)], .012, 'tyre', 5)
        p.rod([(x - .09, .30, -.06), (x + .09, .30, -.06)], .012, 'steel', 5)


@module('street_lamp', bake=.25, low=.6)
def _(p):
    """A lamp of 5.2 m over the pavement: a tapered post, a flat head that reaches 1.1 m towards +z."""
    p.turn([(.16, 0), (.16, .02), (.09, .02), (.09, .95), (.07, 1.0), (.055, 3.2), (.045, 5.1), (.05, 5.12), (0, 5.14)], 'mast', seg=12)
    p.b((0, .55, .092), (.09, .36, .01), 'reveal')
    p.solid([[(x, y, 0) for x, y in ((-.05, 5.0), (.05, 5.0), (.05, 5.09), (-.05, 5.09))],
             [(x, y, .5) for x, y in ((-.11, 5.06), (.11, 5.06), (.10, 5.12), (-.10, 5.12))],
             [(x, y, 1.12) for x, y in ((-.13, 5.09), (.13, 5.09), (.10, 5.13), (-.10, 5.13))]], 'mast')
    p.b((0, 5.072, .78), (.19, .012, .56), 'lamp')


def words(p, body, size, at, mat, spin=1):
    """Flat lettering a hand off the board, facing +z or, with spin -1, the other way."""
    curve = bpy.data.curves.new('t', 'FONT')
    curve.body, curve.size, curve.resolution_u, curve.fill_mode = body, size, 1, 'FRONT'
    ob = ak.link(bpy.data.objects.new('t', curve))
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(ob)
    me.calc_loop_triangles()
    for t in me.loop_triangles:
        q = [Vector((spin * (at[0] + me.vertices[i].co.x), at[1] + me.vertices[i].co.y, spin * at[2])) for i in t.vertices]
        if (q[1] - q[0]).cross(q[2] - q[0]).z * spin < 0:
            q.reverse()
        p.tri(q, mat)


@module('totem', bake=.3, low=.5)
def _(p):
    """The sign at the kerb, 3.1 m: a dark slab in a pale frame, read from both sides."""
    p.b((0, .04, 0), (1.15, .08, .42), 'shoe', .01)
    p.b((0, 1.60, 0), (.94, 3.04, .16), 'signBoard', .012)
    p.b((-.50, 1.60, 0), (.06, 3.04, .20), 'steel', .008)
    p.b((0, 2.76, 0), (.945, .34, .168), 'signBlue')
    for s in (1, -1):
        for body, size, y in (('VERTIPORT', .125, 2.71), ('DEPARTURES', .098, 2.34), ('DROP-OFF', .098, 2.10), ('TAXI', .098, 1.86), ('SHUTTLE', .098, 1.62)):
            words(p, body, size, (-.38, y, .087 if y > 2.5 else .083), 'letters', s)
        for y, turn in ((2.375, 90), (2.135, 0), (1.895, 180), (1.655, 180)):
            c, d = math.cos(math.radians(turn)), math.sin(math.radians(turn))
            head = [(.0, -.045), (.06, 0), (.0, .045)]
            for pts in (head, [(-.055, -.012), (.0, -.012), (.0, .012), (-.055, .012)]):
                p.solid([[(s * (.31 + x * c - v * d), y + x * d + v * c, s * z) for x, v in pts] for z in (.080, .087)], 'letters')


@module('shelter', bake=.6, low=.45)
def _(p):
    """A shelter 4.2 m along and 1.5 deep: glass at its back, a thin roof, a bench."""
    for x in (-1.98, 0, 1.98):
        p.b((x, 1.22, -.62), (.07, 2.44, .07), 'steel', .008)
        p.solid([[(x + d, y, z) for y, z in ((2.38, -.66), (2.38, .62), (2.43, .74), (2.48, .74), (2.48, -.66))] for d in (-.03, .03)], 'steel')
    p.b((0, 2.51, .06), (4.24, .06, 1.62), 'canopy', .012)
    p.b((0, 2.474, .30), (3.6, .012, .10), 'lamp')
    for x in (-.99, .99):
        p.b((x, 1.28, -.62), (1.88, 1.95, .012), 'glass')
        p.b((x, .28, -.62), (1.88, .05, .04), 'steel')
        p.b((x, 1.42, -.606), (1.88, .10, .006), 'signBlue')
    p.b((1.98, 1.28, -.10), (.012, 1.95, .92), 'glass')
    p.b((-.95, .45, -.36), (1.7, .05, .36), 'bench', .01)
    for x in (-1.6, -.3):
        p.b((x, .21, -.36), (.05, .42, .30), 'steel')


@module('plaza_tree', ground=None, bake=1.2, low=.42)
def _(p):
    """A pavement tree of 5.6 m in a square grate, light enough to stand in a row."""
    r = random.Random(17)
    p.b((0, .012, 0), (1.3, .024, 1.3), 'steel')
    p.b((0, .02, 0), (1.0, .024, 1.0), 'soil')
    p.rod([(0, 0, 0), (.03, 1.2, .01), (-.02, 2.4, .02), (.02, 3.6, 0), (0, 4.6, 0)], [.085, .07, .058, .04, .015], 'bark', 7)
    for a, h, l in ((.4, 2.2, .9), (2.0, 2.4, .95), (3.5, 2.3, .9), (5.0, 2.6, .85)):
        p.rod([(0, h, 0), (math.cos(a) * l * .5, h + .45, math.sin(a) * l * .5), (math.cos(a) * l, h + 1.1, math.sin(a) * l)], [.036, .026, .012], 'bark', 5, False)
    for a, h, l, s in ((.4, 3.45, .72, .78), (2.0, 3.6, .74, .82), (3.5, 3.5, .72, .78), (5.0, 3.85, .62, .74), (1.2, 4.55, .30, .72), (0, 5.05, 0, .52)):
        c = Vector((math.cos(a) * l, h, math.sin(a) * l))
        tmp = bmesh.new()
        bmesh.ops.create_icosphere(tmp, subdivisions=2, radius=1)
        for v in tmp.verts:
            q = v.co * (s * .92 * (1 + r.uniform(-.17, .17)))
            v.co = ak.g2b((c.x + q.x, c.y + q.z * .78, c.z + q.y))
        bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces)
        p.absorb(tmp, paint('foliage'))
        for _ in range(26):
            t, e = r.uniform(0, 2 * math.pi), math.asin(r.uniform(-.5, 1))
            d = Vector((math.cos(t) * math.cos(e), math.sin(e) * .8, math.sin(t) * math.cos(e)))
            along = d * .7 + Vector((r.uniform(-1, 1), r.uniform(-.8, .6), r.uniform(-1, 1)))
            p.leaf(c + d * s * r.uniform(.86, 1.02), along, .34, .24, r.choice(('foliage', 'foliageTop', 'foliageTop')), True)


@module('hedge_out', bake=.4, low=.42)
def _(p):
    """Three metres of low hedge in a stone edge."""
    r = random.Random(5)
    for z in (-.42, .42):
        p.b((0, .07, z), (3.0, .22, .10), 'curb')
    p.b((0, .06, 0), (3.0, .12, .74), 'soil')
    shrubs(p, 3.05, .74, .10, .52, r, 110)


@module('plant_unit', bake=.5, low=.4)
def _(p):
    """A cooling unit on the service side: 2.2 x 1.5 x 1.0, louvred coil, two fans on top."""
    for x in (-.9, .9):
        p.b((x, .06, 0), (.12, .12, 1.0), 'shoe')
    p.b((0, .82, 0), (2.2, 1.40, 1.0), 'cap', .015)
    for k in range(11):
        p.b((0, .30 + k * .105, .508), (2.0, .055, .03), 'reveal')
    for s in (-1, 1):
        for k in range(8):
            p.b((s * 1.108, .34 + k * .14, 0), (.03, .07, .80), 'reveal')
        p.turn([(.40, 1.52), (.40, 1.62), (.36, 1.62), (.36, 1.54), (0, 1.54)], 'steel', (s * .52, 0, 0), Y, 18)
        p.turn([(.10, 1.545), (.10, 1.60), (0, 1.60)], 'reveal', (s * .52, 0, 0), Y, 10)
        for k in range(4):
            a = k * math.pi / 2 + .3
            p.b((s * .52 + math.cos(a) * .22, 1.575, math.sin(a) * .22), (.26, .012, .09), 'reveal', axes=[Vector(v) for v in ((math.cos(a), 0, math.sin(a)), (0, 1, 0), (-math.sin(a), 0, math.cos(a)))])


def figure(p, asset, clip, frame, faces=860):
    """One of the project's own people in one attitude, in a hundredth of the detail, its clothes told apart by name."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(PEOPLE / asset / 'model.glb'))
    new = [o for o in bpy.data.objects if o not in before]
    rig = next(o for o in new if o.type == 'ARMATURE')
    body = max((o for o in new if o.type == 'MESH' and o.find_armature()), key=lambda o: len(o.data.polygons))
    action = next(a for a in bpy.data.actions if a.name.split('_')[0].split('.')[0] == clip)
    for track in list(rig.animation_data.nla_tracks):
        rig.animation_data.nla_tracks.remove(track)
    rig.animation_data.action = action
    if getattr(action, 'slots', None):
        rig.animation_data.action_slot = action.slots[0]
    lo, hi = action.frame_range
    bpy.context.scene.frame_set(round(lo + (hi - lo) * frame))
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(body.evaluated_get(dg))
    me.transform(body.matrix_world)
    colours, uvs = me.color_attributes[0], me.uv_layers[0]
    spot = colours.domain == 'POINT'
    tall = max(v.co.z for v in me.vertices)
    tags = []
    for f in me.polygons:
        if me.materials[f.material_index].name.startswith('GroundShade'):
            tags.append(None)
            continue
        c = sum((Vector(colours.data[me.loops[l].vertex_index if spot else l].color[:3]) for l in f.loop_indices), Vector()) / len(f.loop_indices)
        u = sum(uvs.data[l].uv[0] for l in f.loop_indices) / len(f.loop_indices)
        z = f.center.z
        reddish = c.x > .30 and c.x > c.y * 1.12 and c.y > c.z * 1.08
        bare = z > tall * .80 or (reddish and abs(f.center.x) > .12 and tall * .36 < z < tall * .60)
        if u < .70 and sum(uvs.data[l].uv[1] for l in f.loop_indices) / len(f.loop_indices) < .5:
            tags.append('clothTop')                       # the shirt's front is a picture too
        elif u < .70 or (bare and reddish):
            tags.append('skin')
        elif z > tall * .84:
            tags.append('hair')
        elif z < tall * .055:
            tags.append('clothShoe')
        else:
            tags.append('clothTop' if z > tall * (.54 if clip != 'sit' else .47) else 'clothLeg')
    slots = ['skin', 'hair', 'clothTop', 'clothLeg', 'clothShoe']
    kept = [i for i, t in enumerate(tags) if t]
    tree = BVHTree.FromPolygons([v.co for v in me.vertices], [tuple(me.polygons[i].vertices) for i in kept])
    # One even skin over the hair, the face and the clothes, thinned out, and each face named after what lay under it.
    part = bmesh.new()
    part.from_mesh(me)
    part.faces.ensure_lookup_table()
    bmesh.ops.delete(part, geom=[f for f, t in zip(part.faces, tags) if not t], context='FACES')
    skin = bpy.data.meshes.new('figure')
    part.to_mesh(skin)
    skin.materials.clear()
    ob = ak.link(bpy.data.objects.new('figure', skin))
    m = ob.modifiers.new('s', 'SOLIDIFY')      # the shirt and the legs are open sleeves in the file
    m.thickness, m.offset = .035, -1
    m = ob.modifiers.new('r', 'REMESH')
    m.mode, m.voxel_size = 'VOXEL', .013
    m = ob.modifiers.new('d', 'DECIMATE')
    m.ratio, m.use_collapse_triangulate = .04, True
    for _ in range(3):
        n = len(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.polygons)
        m.ratio *= faces / n
    done = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    for s in slots:
        done.materials.append(paint(s))
    for f in done.polygons:
        f.material_index = slots.index(tags[kept[tree.find_nearest(f.center)[2]]])
        f.use_smooth = True
    for s, name in enumerate(slots):
        tmp = bmesh.new()
        tmp.from_mesh(done)
        bmesh.ops.delete(tmp, geom=[f for f in tmp.faces if f.material_index != s], context='FACES')
        if tmp.faces:
            ak.Part.absorb(p, tmp, paint(name))
    for o in new + [ob]:
        bpy.data.objects.remove(o)
    for a in list(bpy.data.actions):
        bpy.data.actions.remove(a)


for _name, _who, _clip, _at in (('person_a', 'aerodt_person_01', 'idle', .1), ('person_b', 'aerodt_person_04', 'idle', .5), ('person_c', 'aerodt_person_06', 'idle', .8),
                                ('person_d', 'aerodt_person_02', 'walk', .12), ('person_e', 'aerodt_person_05', 'walk', .62), ('person_f', 'aerodt_person_07', 'sit', .3)):
    module(_name, bake=.35, low=.55)(lambda p, who=_who, clip=_clip, at=_at: figure(p, who, clip, at))


@module('suitcase', bake=.2, low=.5)
def _(p):
    slab(p, .40, .24, .05, .05, .62, 'carPaint', ease=.03)
    for k in range(4):
        p.b((-.13 + k * .087, .33, .123), (.03, .46, .008), 'reveal')
    for x in (-.15, .15):
        for z in (-.08, .08):
            p.turn([(.03, -.012), (.03, .012)], 'tyre', (x, .03, z), X, 8)
    p.rod([(-.09, .60, -.09), (-.09, 1.0, -.09), (.09, 1.0, -.09), (.09, .60, -.09)], .009, 'steel', 5)


# ----------------------------------------------------------------

def build(names):
    made = {}
    for name in names:
        maker, ground, bake, low, _ = MODULES[name]
        p = Part(name)
        maker(p)
        made[name] = (p.object(sharp=34), ground, bake, low)
    return made


def settle(ob):
    m = ob.modifiers.new('t', 'TRIANGULATE')
    bpy.context.view_layer.objects.active = ob
    for x in bpy.context.scene.objects:
        x.select_set(x is ob)
    bpy.ops.object.modifier_apply(modifier=m.name)


def ground_plane(kind):
    me = bpy.data.meshes.new('ground')
    s = 6
    pts = {'floor': [(-s, 0, s), (s, 0, s), (s, 0, -s), (-s, 0, -s)], 'wall': [(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)],
           'ceiling': [(-s, CEILING, -s), (s, CEILING, -s), (s, CEILING, s), (-s, CEILING, s)],
           'ceiling_out': [(-s, .001, -s), (s, .001, -s), (s, .001, s), (-s, .001, s)]}[kind]
    me.from_pydata([ak.g2b(p) for p in pts], [], [(0, 1, 2, 3)])
    return ak.link(bpy.data.objects.new('ground', me))


def bake_all(made):
    for ob, ground, reach, low in made.values():
        plane = ground_plane(ground) if ground and ob.name.split('__')[0] != 'street_core' else None
        for other, *_ in made.values():
            other.hide_render = other is not ob
        # Glass lets the light in: its faces would darken the room behind them, so they are left out of the bake.
        clear = [i for i, m in enumerate(ob.data.materials) if m.name in ('Glass', 'Frost')]
        for i in clear:
            m = ob.data.materials[i]
            m['kept'] = m.name
            tree = m.node_tree
            out = next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL')
            t = tree.nodes.new('ShaderNodeBsdfTransparent')
            tree.links.new(t.outputs[0], out.inputs[0])
        ak.bake_occlusion([ob], reach, 96, low)
        if plane:
            bpy.data.objects.remove(plane)
    for other, *_ in made.values():
        other.hide_render = False


def shots(made, folder):
    folder.mkdir(parents=True, exist_ok=True)
    ak.studio('#c9d2d8', .9)
    for name, (ob, ground, *_) in made.items():
        for other, *_ in made.values():
            other.hide_render = other is not ob
        plane = ground_plane(ground) if ground and 'street' not in name else None
        if plane:
            plane.data.materials.append(ak.material('ground', '#9a9c9a', 0, .8))
        box = [ob.matrix_world @ Vector(c) for c in ob.bound_box]
        lo, hi = Vector([min(v[i] for v in box) for i in range(3)]), Vector([max(v[i] for v in box) for i in range(3)])
        c, r = (lo + hi) / 2, (hi - lo).length / 2
        c = Vector((c.x, c.z, -c.y))
        up = -.35 if ground in ('ceiling', 'ceiling_out') or name in ('canopy_bay', 'luminaire', 'floodlight') else .38
        ak.shoot(str(folder / f'{name}.png'), c + Vector((.62, up, 1)).normalized() * r * 2.9, c, 42, (760, 620), 24)
        if plane:
            bpy.data.objects.remove(plane)
    for other, *_ in made.values():
        other.hide_render = False


def main():
    args = sys.argv[sys.argv.index('--') + 1:]
    out = args[0]
    pick = args[args.index('--only') + 1].split(',') if '--only' in args else None
    ak.reset()
    names = [n for n in MODULES if not pick or n.split('__')[0] in pick]
    made = build(names)
    for ob, *_ in made.values():
        settle(ob)
    if '--shots' in args:
        shots(made, Path(args[args.index('--shots') + 1]))
    bake_all(made)
    for ob, *_ in made.values():
        ob.location = (0, 0, 0)
    ak.export(out)
    n = ak.triangles()
    print('modules', len(n), 'triangles', sum(n.values()))
    for k, v in sorted(n.items()):
        print(f'  {k:24s}{v}')


main()
