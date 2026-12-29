"""The library's Global Hawk: hull with the antenna dome, dorsal nacelle, long wing, V tail, landing gear, sensor ball.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P global_hawk_parts.py -- <out folder> [--no-bake]

Shape and atlas come from ../global_hawk_type.py; ../build_global_hawk.py paints and packs what this writes:
parts_near.glb and near_<picture>_ao.png.
"""
import math, os, sys
sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
import numpy as np
from aero_kit import reset, export
from airliner_parts import Skin, PLAIN, blades, body_normals, chordwise, fillet, lifting, objects, occlusion, spans, unit
from airliner_types import section, smooth
from global_hawk_type import CUT, GROUND, NOSE_X, TAIL_CANT, TAIL_FOOT, Atlas, Craft

PLAIN['rubber'] = 'dark'
V = lambda *a: np.array(a, float)


def hull(sk, c):
    b = c.hull
    (_, _, cut, _, _), (_, _, end, _, _) = sk.atlas.rows
    s = np.r_[cut * (np.arange(38) / 37) ** 1.9, np.linspace(cut, end, 32)[1:]]
    for tex, s0, s1, _, _ in sk.atlas.rows:
        S, T = np.meshgrid(s[(s >= s0) & (s <= s1)], np.linspace(0, 1, 37), indexing='ij')
        uv = np.stack(sk.atlas.pixel('body', S, T, s0)[1:], -1) / sk.atlas.size
        sk.grid(b.point(S, T), 'skin', uv, tex, normals=body_normals(b, S, T), out=(0, 1, 0))
    p = b.point(np.full(37, end), np.linspace(0, 1, 37))            # the deck's blunt trailing edge
    sk.grid(np.stack([p, p * (1, 0, 1)]), 'grey', normals=np.broadcast_to(V(1, 0, 0), (2, 37, 3)), out=(1, 0, 0))


def both(p):
    """A half ring from the top to the bottom made whole: starboard bottom over the top to port."""
    return np.concatenate([p[::-1], p[1:] * (1, -1, 1)])


def nacelle(sk, c):
    n = c.nacelle
    s = np.r_[n.s0 + 1.6 * (np.arange(17) / 16) ** 1.3, np.linspace(n.s0 + 1.6, 11.3, 9)[1:], np.linspace(11.3, n.s1, 11)[1:]]
    # ahead of the neck the cowl is closed underneath; the neck begins on a line, drawn twice: folded up, then at full height
    a0, run, _ = n.NECK
    s = np.r_[s[s < a0 - .02], a0, a0 + run * (1 - np.cos(np.linspace(0, math.pi / 2, 8))), s[s > a0 + run + .03]]
    first = int(np.argmax(s >= a0)) + 1                             # the row where the neck's front edge stands
    rows = []
    for i, a in enumerate(s):
        wall, u = n.flank(a, 15), n.leaves(a) * np.linspace(0, 1, 23)
        rows.append(both(np.concatenate([n.cowl(a, u), wall[1:] if i >= first else np.repeat(wall[:1], 14, 0)])))
    p = np.stack(rows)
    for ends in (np.arange(15), np.arange(p.shape[1] - 15, p.shape[1])):      # a straight front edge, so that nothing is left between the two rows
        e = p[first, ends]
        p[first, ends] = e[0] + (e[-1] - e[0]) * ((e[:, 2] - e[0, 2]) / (e[-1, 2] - e[0, 2]))[:, None]
    S, T = np.meshgrid(s, np.linspace(0, 1, p.shape[1]), indexing='ij')

    def facing(p):
        m = unit(np.cross(np.gradient(p, axis=0), np.gradient(p, axis=1)))
        return m if m[..., 2].sum() > 0 else -m
    m = facing(p)
    wall = np.r_[0:14, p.shape[1] - 14:p.shape[1]]
    m[np.ix_(range(first), wall)] = (0, 0, -1)
    m[first:, wall] = facing(p[first:])[:, wall]
    m[first - 1:first + 1, wall] = (-1, 0, 0)
    S[np.ix_(range(first, len(s)), wall)] -= .17 * (1 - np.clip((s[first:] - a0) / run, 0, 1)[:, None]) ** .5      # room in the picture for the round nose
    S[first - 1, wall] = S[first, wall]
    sk.chart(p, 'NA', S, T, normals=m, out=(0, 0, 1), mirror=False)
    # mouth: a rounded lip on the raked D, a duct that turns round on its way to the fan
    u = np.linspace(0, 1, 33)
    ring = n.cowl(n.s0, u)
    d = np.gradient(ring[:, 1:], axis=0)
    o = np.stack([-d[:, 1], d[:, 0]], 1)
    o = unit(o * np.sign(np.sum(o * (ring[:, 1:] - (0, 1.25)), 1, keepdims=True)))
    o[0], o[-1] = (0, 1), (0, -1)
    inset = lambda x, e: np.column_stack([ring[:, 0] + x, ring[:, 1:] - o * e])
    a = np.linspace(0, math.pi, 11)
    lip = [both(inset(-.07 * math.sin(k), .036 * (1 - math.cos(k)))) for k in a]
    sk.grid(np.stack(lip), 'metal', out='axis', mirror=False, shade=.62)
    fan, zf, rf = n.FAN
    mouth, g = inset(0, .072), np.arctan2(ring[:, 1], ring[:, 2] - 1.25)
    round_ = np.column_stack([np.full(33, fan), rf * np.sin(g), zf + rf * np.cos(g)])
    k = np.linspace(0, 1, 9)
    duct = np.stack([both(mouth + (round_ - mouth) * np.column_stack([np.full(33, q), *[np.full(33, smooth(q))] * 2])) for q in k] + [both(round_ + (.25, 0, 0))])
    sk.grid(duct, 'liner', out='bore', mirror=False, shade=np.r_[.46 - .36 * k ** .8, .08][:, None])
    at = V(0, 0, zf)
    sk.disc(fan + .22, 0, rf, 'black', at, 33, -1, mirror=False, shade=.35)
    blades(sk, 22, rf * .99, .30 * rf, fan, at, True)
    sk.turned([(fan - .24, 0), (fan - .20, .05), (fan - .10, .10), (fan + .06, .155)], 'dark', at, 24, mirror=False)
    # aft: the wall closes on a flattened oval nozzle, and under it slopes down to the deck between the fins
    x, zn, ry, rz = n.NOZZLE
    edge = rows[-1][:len(rows[-1]) // 2 + 1][::-1]                  # starboard half, top to foot
    y = np.linspace(edge[-1, 1], 0, 9)[1:]
    deck = np.column_stack([np.full(8, edge[-1, 0]), y, c.hull.crown(np.full(8, edge[-1, 0]), y) - .012])
    edge = np.concatenate([edge, deck])
    g = np.arctan2(edge[:, 1], edge[:, 2] - zn)
    oval = lambda off, e: np.column_stack([np.full(len(g), x + off), (ry - e) * np.sin(g), zn + (rz - e) * np.cos(g)])
    q, start = np.linspace(0, 1, 7)[:, None, None], both(edge)
    turn = both(edge + (.10, 0, 0) * (np.maximum(edge[:, 2:] - zn, 0) > 0))
    end = both(oval(0, 0))
    wall = (1 - q) ** 2 * start + 2 * q * (1 - q) * (turn * (1, 0, 0) + start * (0, .45, .45) + end * (0, .55, .55)) + q * q * end
    sk.grid(wall, 'hull', out='axis', mirror=False)
    sk.grid(np.stack([both(oval(*v)) for v in ((-.02, -.006), (.10, .002), (.19, .022), (.20, .034))]), 'hot', out='axis', mirror=False, shade=.75)
    sk.grid(np.stack([both(oval(*v)) for v in ((.20, .034), (.05, .05), (-.55, .06))]), 'hot', out='bore', mirror=False, shade=V(.5, .3, .06)[:, None])
    m = both(oval(-.55, .06))
    sk.grid(np.stack([m, m * (1, 0, 0) + (0, 0, zn)]), 'black', normals=np.broadcast_to(V(1, 0, 0), (2, len(m), 3)), out=(1, 0, 0), mirror=False)
    sk.turned([(x - .55, .20), (x - .15, .18), (x + .05, .10), (x + .14, 0)], 'hot', at * 0 + (0, 0, zn), 20, mirror=False, shade=V(.10, .25, .4, .45)[:, None])


def surfaces(sk, c):
    w, v = c.wing, c.tail
    x = chordwise(17)
    l = spans(w, True, 26, 0, 6, (CUT,))
    k = int(np.argmin(abs(l - CUT)))
    l[k] = CUT
    lifting(sk, w, ('WU0', 'WL0'), l[:k + 1], x)
    lifting(sk, w, ('WU1', 'WL1'), l[k:], x)
    sk.width = c.hull.W
    fillet(sk, w, x, c.hull.side, (0, 2), 1, w.l_at_y, lambda q, s: .08 + .08 * q, 'WF', 7)
    lifting(sk, v, ('VU', 'VL'), spans(v, True, 12, 8, 3), chordwise(13))
    boot(sk, c)


def boot(sk, c):
    """The fillet that carries a fin's root on to the deck's edge. Its section is the fin's own plus a margin that runs out
    up the fin and is rounded off inside the hull; it ends flat with the deck and the fin's trailing edge, in one plane."""
    v = c.tail
    le, chord, end = float(v.le[0]), float(v.chord[0]), c.hull.length
    s = np.r_[le - .62 * np.cos(np.linspace(0, math.pi / 2, 9)), le + (end - le) * np.linspace(0, 1, 17)[1:] ** 1.6]
    o = V(math.cos(math.radians(TAIL_CANT)), math.sin(math.radians(TAIL_CANT)))
    e = V(o[1], -o[0])                                              # away from the fin's lower, outer face
    aft = np.clip((s - le) / (end - le), 0, 1)
    full = le + .30 * chord
    nose = np.sqrt(np.clip(1 - np.clip((full - s) / (full - s[0]), 0, 1) ** 2, 0, 1))
    high, deep = (.17 - .10 * aft) * nose, (.15 - .136 * aft ** 1.5) * nose
    root = section(aft, float(v.tc[0]), 0)[0] * chord
    stout = float(section(.30, float(v.tc[0]), 0)[0]) * chord + .034
    width = np.where(s < full, stout * nose, root + .034 - .024 * np.clip((s - full) / (end - full), 0, 1))
    k, turn = np.sin(np.linspace(0, math.pi / 2, 9)), smooth((s - le + .10) / .55)      # a round back ahead of the fin, a hollow fillet along it
    ring = []
    for i, a in enumerate(s):
        l = np.r_[-deep[i] * .35 + (high[i] + deep[i] * .35) * k]
        f = np.clip((a - np.interp(np.maximum(l, 0), v.l, v.le)) / np.interp(np.maximum(l, 0), v.l, v.chord), 0, 1)
        half = section(f, np.interp(np.maximum(l, 0), v.l, v.tc), 0)[0] * np.interp(np.maximum(l, 0), v.l, v.chord)
        x = np.clip(l / max(high[i], 1e-6), 0, 1)
        x = turn[i] * (1 - x) ** 2 + (1 - turn[i]) * np.sqrt(1 - x * x)
        w = half + np.maximum(width[i] - half, 0) * x + .001
        g = np.linspace(0, math.pi / 2, 6)[:-1]                     # the round inside the hull, from its lowest point up
        l = np.r_[-deep[i] * (.35 + .65 * np.cos(g)), l]
        w = np.r_[w[0] * np.sin(g), w]
        side = [np.column_stack([np.full(len(l), a), V(*TAIL_FOOT) + l[:, None] * o + q * w[:, None] * e]) for q in (1, -1)]
        ring.append(np.concatenate([side[0], side[1][::-1]]))
    p = np.stack(ring)
    m = p.shape[1]
    d = unit(np.cross(np.gradient(p, axis=0), np.gradient(p, axis=1)))
    for j, u in ((slice(0, m // 2), 1), (slice(m // 2, m), -1)):    # the two faces, each with its own normals up to the sharp upper edge
        q = np.cross(np.gradient(p[:, j], axis=0), np.gradient(p[:, j], axis=1))
        q = unit(q)
        d[:, j] = q if np.sum(q[..., 1:] @ e) * u > 0 else -q
    d[:, 0] = d[:, -1] = (0, *-o)
    back = (1 - turn)[:, None] ** .5
    for j in (m // 2 - 1, m // 2):
        d[:, j] = unit(d[:, j] * (1 - back) + V(0, *o) * back)
    d[0] = (-1, 0, 0)
    sk.chart(p, 'VF', *np.meshgrid(np.linspace(0, 1, len(s)), np.linspace(0, 1, m), indexing='ij'), normals=d, out=(0, *(e * 0 + V(0, -1))))
    cap = np.stack([p[-1], np.broadcast_to(p[-1].mean(0), p[-1].shape)])
    sk.grid(cap, 'grey', normals=np.broadcast_to(V(1, 0, 0), cap.shape), out=(1, 0, 0))


def wheel(sk, at, r, wide, mirror=True):
    """A tyre with a rounded tread and a light hub, axle along Y."""
    a = np.linspace(0, 2 * math.pi, 29)
    for prof, finish in (([(-.5, .60), (-.5, .82), (-.42, .95), (-.22, 1), (.22, 1), (.42, .95), (.5, .82), (.5, .60)], 'rubber'),
                         ([(-.40, .001), (-.40, .30), (-.30, .34), (-.24, .56), (-.5, .62)], 'grey'), ([(.5, .62), (.24, .56), (.30, .34), (.40, .30), (.40, .001)], 'grey')):
        y, q = (np.array(k, float)[:, None] for k in zip(*prof))
        p = np.stack(np.broadcast_arrays(q * r * np.cos(a), y * wide, q * r * np.sin(a)), -1) + at
        if finish == 'rubber':
            sk.grid(p, finish, close=True, mirror=mirror)
        else:
            sk.grid(p, finish, out=(0, np.sign(prof[1][0]), 0), close=True, mirror=mirror)


def panel(sk, corners, thick, finish='grey'):
    """A gear door: a thin plate on four corners, both faces and its rim."""
    p = np.array(corners, float)
    n = unit(np.cross(p[1] - p[0], p[3] - p[0])) * thick / 2
    for o in (n, -n):
        q = p + o
        sk.grid(np.array([[q[0], q[1]], [q[3], q[2]]]), finish, normals=np.broadcast_to(unit(o), (2, 2, 3)), out=o)
    loop = np.concatenate([p, p[:1]])
    for a, b in zip(loop[:-1], loop[1:]):
        o = unit((a + b) / 2 - p.mean(0))
        sk.grid(np.array([[a + n, b + n], [a - n, b - n]]), finish, normals=np.broadcast_to(o, (2, 2, 3)), out=o)


def gear(sk, c):
    # main legs: out and down from the belly's edge, two wheels each
    r, wide = .335, .19
    foot, top = V(8.72, 1.50, GROUND + r), V(8.55, .62, -.52)
    knee = foot + V(0, 0, .10)
    mid = top + (knee - top) * .52
    sk.rod(top, mid, .070, 'light', 14)
    sk.rod(mid, knee, .045, 'metal', 12)
    sk.rod(mid - (knee - top) * .03, mid + (knee - top) * .02, .080, 'light', 14)
    sk.rod(foot + V(0, -.27, 0), foot + V(0, .27, 0), .040, 'light', 10)
    sk.rod(knee, foot - V(0, 0, .03), .052, 'light', 10)
    for y in (-.20, .20):
        wheel(sk, foot + V(0, y, 0), r, wide)
    sk.rod(V(7.80, .50, -.66), mid + V(0, 0, .04), .032, 'light', 8)             # drag brace
    sk.rod(V(8.62, .22, -.70), mid + V(0, 0, .02), .028, 'light', 8)             # side brace
    sk.rod(mid + V(.09, 0, -.02), (mid + knee) / 2 + V(.24, 0, 0), .018, 'light', 6)
    sk.rod((mid + knee) / 2 + V(.24, 0, 0), knee + V(.06, 0, 0), .018, 'light', 6)
    # the leg's own door stands off its outer side on two links, clear of the leg, the braces and the tyres
    way = unit(knee - top)
    off = unit(np.cross(way, (1, 0, 0)))
    off = off * np.sign(off[1]) * .15
    on = lambda s, f: V(s, *(top + (knee - top) * f + off)[1:])
    panel(sk, [on(8.32, .10), on(9.02, .10), on(9.20, .74), on(8.12, .74)], .022)
    for f in (.24, .62):
        at = top + (knee - top) * f
        for q in (-.10, .10):
            sk.rod(at + V(q * .3, 0, 0), at + V(q, 0, 0) + off * .97, .016, 'light', 6)
    # the front of the bay is closed by a door that hangs from its inner edge
    z = [float(c.hull.keel(q, .17)) - .004 for q in (7.74, 8.30)]
    panel(sk, [(7.74, .17, z[0]), (8.30, .17, z[1]), (8.27, .20, z[1] - .40), (7.79, .20, z[0] - .40)], .018)
    # nose leg: one strut, one wheel in a fork
    r, wide = .27, .17
    foot, top = V(3.02, 0, GROUND + r), V(2.88, 0, -.70)
    crown = foot + V(-.05, 0, r + .06)
    sk.rod(top, crown + V(0, 0, .16), .058, 'light', 12, mirror=False)
    sk.rod(crown + V(0, 0, .16), crown, .040, 'metal', 10, mirror=False)
    sk.rod(crown + V(0, 0, .02), crown + V(0, .12, -.01), .038, 'light', 8)
    sk.rod(crown + V(0, .115, 0), foot + V(0, .115, 0), .030, 'light', 8)
    sk.rod(foot, foot + V(0, .14, 0), .034, 'light', 8)
    wheel(sk, foot, r, wide, False)
    mid = top + (crown - top) * .4
    sk.rod(V(2.18, 0, -.78), mid, .026, 'light', 8, mirror=False)
    sk.bubble(mid + V(-.10, .09, .05), (.05, .065, .065), 'glass', 12, 6)       # taxi lamps
    sk.bubble(mid + V(-.075, .09, .05), (.055, .072, .072), 'light', 12, 6)
    panel(sk, [(2.30, .285, -.86), (3.72, .285, -.94), (3.66, .40, -1.30), (2.38, .40, -1.24)], .018)
    # open bays: dark floors just off the skin, framed by the painted door lines
    for s0, s1, y0, y1, m in ((2.30, 3.72, 0, .27, True), (7.72, 9.28, .16, .60, True)):
        s, y = np.meshgrid(np.linspace(s0, s1, 14), np.linspace(y0, y1, 7), indexing='ij')
        sk.grid(np.stack([s, y, c.hull.keel(s, y) - .006], -1), 'black', out=(0, 0, -1))


def details(sk, c):
    b = c.hull
    keel = lambda s: float(b.lines(s)[1])
    # sensor turret under the nose: a collar, a ball, two windows
    at = V(1.45, 0, keel(1.45) + .14)
    ring = lambda prof, finish: sk.grid(np.stack([np.stack([r * np.cos(a), r * np.sin(a), np.full_like(a, z)], -1) for z, r in prof]) + at,
                                        finish, close=True, mirror=False)
    a = np.linspace(0, 2 * math.pi, 41)
    ring([(.10, .315), (-.06, .305), (-.10, .285), (-.105, .24)], 'light')
    sk.bubble(at + V(0, 0, -.13), (.245, .245, .245), 'dark', 36, 19, mirror=False)
    for d, r in ((V(-.92, 0, -.30), .125), (V(-.28, .90, -.30), .080), (V(-.28, -.90, -.30), .080)):
        d = unit(d)
        u = unit(np.cross(d, V(0, 0, 1)))
        w = np.cross(d, u)
        k = np.linspace(0, 1, 5)[:, None, None] * r
        disc = d * np.sqrt(np.maximum(.2475 ** 2 - k ** 2, 0)) + k * (np.cos(a)[:, None] * u + np.sin(a)[:, None] * w)
        sk.grid(disc + at + V(0, 0, -.13), 'glass', normals=np.broadcast_to(d, disc.shape), out=d, mirror=False)
        rim = np.stack([d * math.sqrt(.2475 ** 2 - (r * q) ** 2) + r * q * (np.cos(a)[:, None] * u + np.sin(a)[:, None] * w) + d * e for q, e in ((1., .002), (1.1, .010), (1.2, -.004))])
        sk.grid(rim + at + V(0, 0, -.13), 'metal', out=d, mirror=False)
    # aerials, probes, lamps, wicks
    for s, z, h, up in ((5.55, float(b.lines(5.55)[0]), .20, 1), (7.35, keel(7.35), .24, -1), (10.1, keel(10.1), .20, -1)):
        sk.plate((s, 0, z - up * .015), (1, 0, 0), (0, 0, up), (0, 1, 0), .30, .15, h, .15, .024, 'light', mirror=False)
    top = float(c.nacelle.top(9.4))                                     # a T aerial on the engine housing
    sk.plate((9.4, 0, top - .015), (1, 0, 0), (0, 0, 1), (0, 1, 0), .16, .12, .20, .05, .022, 'light', mirror=False)
    sk.rod((9.51, -.17, top + .185), (9.51, .17, top + .185), .016, 'light', 8, mirror=False)
    for s, z in ((1.02, .02), (1.20, -.22)):
        y = float(b.side(s, z))
        o = unit(body_normals(b, V(s), b.t_at_z(V(s), V(z)))[0])
        p = V(s, y, z)
        sk.rod(p - o * .02, p + o * .085, (.018, .012), 'metal', 6)
        sk.rod(p + o * .085 + V(.03, 0, 0), p + o * .085 + V(-.19, 0, 0), .009, 'metal', 6)
    w, v = c.wing, c.tail
    p = w.at(w.length - .05, .04, 1)
    for side, colour in ((1, 'green'), (-1, 'red')):
        sk.bubble(p * V(1, side, 1), (.10, .075, .030), colour, 10, 5, mirror=False)
    sk.bubble((8.6, 0, float(c.nacelle.top(8.6))), (.11, .055, .070), 'red', 10, 5, mirror=False)
    sk.bubble((7.75, 0, keel(7.75)), (.11, .055, .070), 'red', 10, 5, mirror=False)
    q = v.at(v.length - .04, 1., 1)
    sk.bubble(q + V(-.02, 0, 0), (.05, .022, .022), 'lamp', 8, 5)
    for l in np.linspace(13.2, 19.4, 6):
        q = w.at(l, 1., 1)
        sk.rod(q, q + V(.13, 0, -.008), (.007, .002), 'black', 4)
    for l in np.linspace(1.2, 3.0, 4):
        q = v.at(l, 1., 1)
        sk.rod(q, q + V(.12, 0, 0), (.007, .002), 'black', 4)
    for l in (3.3, 4.6, 7.4, 9.0, 14.0, 16.0, 18.0):                    # hinge fairings under the flaps and ailerons
        a = np.linspace(0, 1, 11)
        run = .58 + .46 * a
        on = w.at(np.full(11, l), np.minimum(run, 1), -1)
        fat = np.sin(math.pi * a ** .8) ** .7
        g = np.linspace(0, 2 * math.pi, 9)
        chord = float(np.interp(l, w.l, w.chord))
        sk.grid(np.stack([on[:, :1] + np.maximum(run - 1, 0)[:, None] * chord + 0 * g, l * math.cos(math.radians(2)) + .034 * fat[:, None] * np.sin(g),
                          on[:, 2:] - .012 * fat[:, None] + .045 * fat[:, None] * np.cos(g)], -1), 'light', close=True)


def build():
    c = Craft()
    sk = Skin(Atlas(c), True)
    hull(sk, c), nacelle(sk, c), surfaces(sk, c), gear(sk, c), details(sk, c)
    return c, sk


def main():
    folder = sys.argv[sys.argv.index('--') + 1]
    reset()
    c, sk = build()
    made = objects(sk, NOSE_X)
    p = np.concatenate([q[0] for v in sk.parts.values() for q in v])
    print('EXTENT', np.round(np.ptp(p, 0), 3).tolist(), 'low', round(float(p[:, 2].min()), 3), 's', p[:, 0].min(), p[:, 0].max(),
          'triangles', {k: len(v[2]) for k, v in made.items()}, sum(len(v[2]) for v in made.values()))
    if '--no-bake' not in sys.argv:
        occlusion(made, ['body', 'wing'], folder, 'near', 1024, .9, 2048)
    export(os.path.join(folder, 'parts_near.glb'))


if __name__ == '__main__':
    main()
