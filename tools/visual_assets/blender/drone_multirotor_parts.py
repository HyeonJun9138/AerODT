"""The four multirotor drones, drawn from drone_kit_parts.py (Blender 5.3, background).

    blender -b -t 1 --factory-startup --python-exit-code 1 -P drone_multirotor_parts.py -- <name> <out.glb> [--far] [--shots DIR]

Writes parts only, one object per rig node and kind: Airframe__body, DRONE_GIMBAL__head, <rotor>__hub (bell and hub, solid)
and <rotor>__blades. build_multirotor_drones.py puts them on the rig, adds the atlas, the blur disc and the record.
"""
import math
import sys
from pathlib import Path

import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import aero_kit as ak                                   # noqa: E402
import drone_kit_parts as d                             # noqa: E402
from drone_multirotor_spec import SPECS                 # noqa: E402

UP, DOWN, NOSE, TAIL = (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)


# ---------------------------------------------------------------- pieces these drones share

def blister(k, hull, z, degrees, high, m, F, n=(14, 12), power=5.0, seam=.0007):
    """A separate moulded panel lying on the hull with a shadow gap round it. z, degrees: its rectangle on the skin."""
    nz, na = (6, 5) if d.LOW else n
    s = lambda q, a, b: a + (b - a) * (.5 - .5 * math.cos(math.pi * q))
    rows = []
    for i in range(nz + 1):
        u, row = i / nz, []
        for j in range(na + 1):
            v = j / na
            zz, dd = s(u, *z), s(v, *degrees)
            pu, pv = abs(2 * (zz - z[0]) / (z[1] - z[0]) - 1), abs(2 * (dd - degrees[0]) / (degrees[1] - degrees[0]) - 1)
            lift = high * max(0, 1 - pu ** power) ** .5 * max(0, 1 - pv ** power) ** .5
            row.append(hull.point(zz, dd) + hull.normal(zz, dd) * (lift + .0004))
        rows.append(row)
    side = degrees[0] < 0
    k.grid(rows, m, flip=side)
    if not d.LOW:
        loop = [hull.point(z[0], degrees[0] + (degrees[1] - degrees[0]) * j / na) for j in range(na)] + \
               [hull.point(z[0] + (z[1] - z[0]) * j / nz, degrees[1]) for j in range(nz)] + \
               [hull.point(z[1], degrees[1] + (degrees[0] - degrees[1]) * j / na) for j in range(na)] + \
               [hull.point(z[1] + (z[0] - z[1]) * j / nz, degrees[0]) for j in range(nz)]
        k.tube([*loop, loop[0]], seam, F.seam, seg=5, caps=(False, False))
    return side


def crown(hull, z, degrees, high):
    """A point on a blister's flat top, and its outward normal."""
    return hull.point(z, degrees) + hull.normal(z, degrees) * (high + .0004), hull.normal(z, degrees)


def faceplate(k, z, y, size, F, eyes, r, depth=.004, lamp=None):
    """The dark glass across the nose with its pair of navigation cameras."""
    w, h = size
    with k.at((0, y, z), NOSE, DOWN):                       # local y forward, so the slab's plan is the plate's face
        k.slab((0, 0, 0), (w, depth * 2, h), F.black, r=h * .42, top=depth * .5, rings=2, k=5)
        if not d.LOW:
            k.slab((0, depth * .98, 0), (w * .93, depth * .12, h * .78), F.glass, r=h * .34, top=depth * .05, rings=1, k=5)
    for s in (-1, 1):
        d.eye(k, (s * eyes, y, z + depth * 1.03), NOSE, r, F.anod)


def rubber_vision(k, y, z, F, r, gap):
    """Downward pair with the time-of-flight window and the landing light between."""
    if d.LOW:
        return
    with k.at((0, y, z), DOWN, NOSE):
        k.slab((0, 0, 0), (gap * 2 + r * 4.4, r * .9, r * 4.2), F.black, r=r * 1.2, top=r * .25, rings=1)
    for s in (-1, 1):
        d.eye(k, (s * gap, y - r * .45, z), DOWN, r, F.anod, up=NOSE)
    d.lamp(k, (0, y - r * .45, z), DOWN, (r * 1.3, r * 1.3, r * .5), 'white', F)


def cup(k, at, R, low, top, F, m=None):
    """The moulded motor seat at an arm's end: at = (x, z) of the shaft."""
    x, z = at
    h = top - low
    k.revolve([(0, low), (R * .62, low), (R * .80, low + h * .06), (R * .93, low + h * .28), (R, low + h * .62), (R * 1.015, low + h * .90),
               (R * 1.0, top), (R * .90, top), (0, top)], m or F.dark, (x, 0, z), seg=36)
    if not d.LOW:
        k.revolve([(R * 1.008, low + h * .70), (R * 1.02, low + h * .72), (R * 1.02, low + h * .76), (R * 1.012, low + h * .78)], F.seam, (x, 0, z), seg=36)


def rotors(name, F, make):
    """Every rotor's two objects. make(hub, blades, pivot, turn, clock, sx, sz) draws one."""
    out = []
    for node, pivot, turn, clock in SPECS[name]['rotors']:
        hub, blades = d.Kit(node + '__hub'), d.Kit(node + '__blades')
        make(hub, blades, pivot, turn, clock - turn * .078)     # the blades' middle line where the earlier drawing had it
        out.append((hub, blades))
    return out


def leg(k, points, sizes, F, m=None, up=NOSE):
    """A moulded leg: rounded section over a smooth path, from its socket to the foot. sizes: (half width, half depth)."""
    path = ak.spline(points, 2 if d.LOW else 5)
    f = d.table([(i / (len(sizes) - 1), *s) for i, s in enumerate(sizes)])
    n = len(path) - 1
    return k.sweep(path, lambda i: d.rounded(2 * f(i / n)[0], 2 * f(i / n)[1], .6 * min(f(i / n)), 3), m or F.dark, up=up)


def folding_arm(k, hinge, end, bend, sizes, r, tongue, thick, F, shell, tilt=0.0, root=None, stop=0.0, turn_decal=None):
    """Hull lug, fork, pin and moulded arm. hinge: pin centre; root: where the fork leaves the hull; end: shaft at arm height."""
    h, e = Vector(hinge), Vector(end)
    out = (e - h).normalized()
    axis = (Vector(UP) + Vector((math.copysign(1, h.x), 0, 0)) * tilt).normalized()
    back = Vector(root) - h
    back -= axis * back.dot(axis)
    # two lugs from the hull to the pin
    with k.at(h - back.normalized() * 0 + back, axis, -back):
        L = back.length
        for s in (-1, 1):
            y = tongue / 2 + .0003 if s > 0 else -tongue / 2 - .0003 - thick
            d.cheek(k, r * 1.45, r * 1.06, L, thick, F.dark, y, bevel=min(.0008, thick * .22))
        k.slab((0, 0, -r * .2), (r * 2.4, tongue + thick * 1.6, r * 1.6), F.dark, r=r * .4)
    # the arm's eye between them and the pin through all three
    with k.at(h, axis, out):
        k.revolve([(0, -tongue / 2), (r * .94, -tongue / 2), (r, -tongue / 2 + r * .06), (r, tongue / 2 - r * .06), (r * .94, tongue / 2), (0, tongue / 2)], shell, seg=28)
        if not d.LOW:                                       # detent flat with its spring button
            k.box((r * .985 * 0, 0, -r * .93), (r * .9, tongue * .55, r * .22), F.anod, r * .04)
    d.pin(k, h, axis, r * .24, tongue + 2 * thick + .0006, F, cap=1.75)
    tip = e - out * stop
    mid = h.lerp(e, .40) + Vector(bend)
    path = ak.spline([h + out * r * .90, h.lerp(mid, .52) + Vector(bend) * .28, mid, mid.lerp(tip, .52), tip], 2 if d.LOW else 5)
    d.moulded_arm(k, path, sizes, F, shell)
    if turn_decal and not d.LOW:
        i = int(len(path) * .80)
        p, t = path[i], (path[i + 1] - path[i - 1]).normalized()
        w, hh = d.table([(q / (len(sizes) - 1), *s) for q, s in enumerate(sizes)])(i / (len(path) - 1))
        side = t.cross(Vector(UP))
        n = side.cross(t).normalized()
        n = n if n.y > 0 else -n
        k.decal(p + n * (hh + .00025), (w * 1.05, w * 1.05), turn_decal, up=(0, 0, 1), right=(-1, 0, 0))


def head_box(k, P, size, F, m, front=None, bezel=.0, fins=7, cap_side=-1):
    """A camera body round the pitch axis: rounded case, seam, cooling fins at the back, side cap over the bearing."""
    w, h, dep = size
    P = Vector(P)
    with k.at(P, NOSE, DOWN):                                # plan of the slab is the front face
        r = min(w, h) * .30
        k.slab((0, 0, 0), (w, dep, h), m, r=r, top=dep * .14, bottom=dep * .20, rings=4, k=6)
        if not d.LOW:
            k.slab((0, dep * .16, 0), (w * 1.012, dep * .018, h * 1.012), F.seam, r=r, k=6)
            n = fins
            for i in range(n):
                k.box(((i - (n - 1) / 2) * w * .095, -dep * .5, 0), (w * .030, dep * .10, h * .52), F.anod, w * .006)
    if not d.LOW:
        x = cap_side * w / 2
        k.revolve([(h * .26, 0), (h * .26, w * .020), (h * .235, w * .036), (0, w * .036)], F.anod, P + Vector((x * .99, 0, 0)), (cap_side, 0, 0), seg=28)
        for i in range(3):
            a = d.TAU * i / 3 + .3
            d.screw(k, P + Vector((x * .99 + cap_side * w * .036, h * .165 * math.sin(a), h * .165 * math.cos(a))), (cap_side, 0, 0), h * .030, F.steel, 'torx')


def lens_plate(k, P, size, at, F, m=None, depth=.003):
    """The front bezel plate the lenses sit in, standing on the case at z = at."""
    w, h = size
    with k.at(Vector(P) + Vector((0, 0, at)), NOSE, DOWN):
        k.slab((0, 0, 0), (w, depth, h), m or F.black, r=min(w, h) * .24, top=depth * .35, rings=2, k=5)


# ---------------------------------------------------------------- C / 01, .35 m folding camera quadcopter

def compact():
    S, F = SPECS['compact'], d.Finish('#708796', '#8199a9')
    k, head = d.Kit('Airframe__body'), d.Kit('DRONE_GIMBAL__head')
    hull = d.Hull([(-.0750, .0318, .0196, -.0158), (-.050, .0332, .0220, -.0184), (0, .0326, .0226, -.0190), (.016, .0324, .0224, -.0188),
                   (.028, .0321, .0218, -.0102), (.050, .0312, .0204, -.0082), (.0765, .0268, .0160, -.0078)],
                  nose=(.012, .0065, .0055, .003), tail=(.013, .008, .007, .006), part=.0012)
    hull.shell(k, F.shell, True, n=36, along=16)
    hull.shell(k, F.dark, False, n=36, along=18)
    hull.band(k, F.seam)
    faceplate(k, .0768, .0048, (.0420, .0150), F, .0146, .0044, depth=.0030)
    # battery slides in from the back; its lid is the rear deck
    d.battery(k, (0, .0190, -.0170), (.0468, .0166, .0840), F, S['marking'], handle=False, part=.22)
    if not d.LOW:
        d.lamp(k, (0, .0212, .0360), hull.normal(.036, 0), (.0040, .0040, .0012), 'white', F)
        for s in (-1, 1):
            p, n = hull.point(-.012, s * 103), hull.normal(-.012, s * 103)
            with k.at(p - n * .0006, n, UP):
                d.slots(k, .0250, .0066, 4, F, F.black, thick=.0011)
            d.sunk_screw(k, hull.point(-.058, s * 150), hull.normal(-.058, s * 150), .0014, F.seam, F.steel)
            d.sunk_screw(k, hull.point(.004, s * 150), hull.normal(.004, s * 150), .0014, F.seam, F.steel)
        with k.at((0, -.0040, -.0752), TAIL, DOWN):
            k.slab((0, 0, 0), (.0300, .0018, .0098), F.black, r=.0030, top=.0005, rings=1)
        k.decal((0, -.0040, -.07615), (.0255, .0084), 'ports', right=(-1, 0, 0))
        d.lamp(k, (0, .0082, -.0745), TAIL, (.0100, .0026, .0014), 'red', F, fore=(1, 0, 0))
        k.decal((0, -.01912, -.0330), (.0230, .0086), 'plate', up=NOSE, right=(1, 0, 0))
        rubber_vision(k, -.0186, -.0070, F, .0031, .0088)
    d.gimbal(k, head, S['gimbal'], F, .0132, .0134, -.0084, motor=.0066, plate=(.0290, .0230), ball=.0019, high=.0042, tint=F.panel)
    head_box(head, S['gimbal'], (.0260, .0205, .0190), F, F.dark)
    lens_plate(head, S['gimbal'], (.0228, .0182), .0100, F, F.anod, .0016)
    d.lens(head, Vector(S['gimbal']) + Vector((0, 0, .0106)), NOSE, .0072, F, hood=.40)
    for sx in (-1, 1):
        for sz in (-1, 1):
            shaft = (sx * .14, 0, sz * .105)
            hinge = (sx * (.0424 if sz > 0 else .0426), -.0042, sz * .0425)
            end = (shaft[0], .0050, shaft[2])
            cw = 'ccw' if -sx * sz > 0 else 'cw'
            folding_arm(k, hinge, end, (0, .0010, -sz * .0070), [(.0080, .0033), (.0086, .0061), (.0080, .0060), (.0066, .0050), (.0061, .0046)],
                        .0086, .0086, .0024, F, F.shell, tilt=.0 if sz > 0 else .07, root=(sx * .0270, -.0042, sz * .0330), stop=.0085, turn_decal=cw)
            cup(k, (shaft[0], shaft[2]), .0112, -.0052, .0088, F)
            d.lamp(k, (shaft[0], .0012, shaft[2] + sz * .0106), (0, 0, sz), (.0085, .0026, .0014), ('red' if sx > 0 else 'green') if sz > 0 else 'white', F, fore=(1, 0, 0))
            leg(k, [(sx * .0215, -.0040 if sz > 0 else -.0110, sz * .0300 - .002), (sx * .0262, -.0300, sz * .0420 - .001), (sx * .0290, -.0500, sz * .0470)],
                [(.0058, .0060), (.0046, .0050), (.0033, .0040)], F)
            d.rubber_foot(k, (sx * .0291, -.0505, sz * .0472), (.0090, .0040, .0150), F)

    def one(hub, blades, pivot, turn, clock):
        d.outrunner(k, hub, pivot, .0115, .0088 - pivot[1], -.0036, F, poles=12, teeth=9, spokes=6)
        d.propeller(hub, blades, pivot, S['radius'], turn, clock, F, boss=.0040, e=.0074, n=9, stations=17)
    return k, head, rotors('compact', F, one)


# ---------------------------------------------------------------- C / 02, .60 m aerial photography quadcopter

def camera():
    S, F = SPECS['camera'], d.Finish('#bfbaad', '#d6d0c2')
    k, head = d.Kit('Airframe__body'), d.Kit('DRONE_GIMBAL__head')
    hull = d.Hull([(-.1224, .0540, .0290, -.0265), (-.095, .0605, .0325, -.0335), (-.050, .0665, .0350, -.0355), (0, .0715, .0355, -.0356), (.022, .0738, .0350, -.0352),
                   (.040, .0755, .0343, -.0140), (.070, .0772, .0326, -.0112), (.095, .0755, .0302, -.0100), (.1245, .0690, .0262, -.0095)],
                  nose=(.018, .012, .009, .004), tail=(.020, .014, .011, .010), part=.0030)
    hull.shell(k, F.shell, True, n=44, along=18)
    hull.shell(k, F.dark, False, n=44, along=20)
    hull.band(k, F.seam, high=.0030)
    faceplate(k, .1246, .0085, (.1090, .0250), F, .0455, .0080, depth=.0042)
    for s in (-1, 1):                                       # cheek panels with the cooling outlet cut through them
        H = .0115
        blister(k, hull, (-.044, .046), (s * 58, s * 112), H, F.panel, F)
        p, n = crown(hull, -.008, s * 86, H)
        with k.at(p + n * .0005, n, UP, mirror=s < 0):
            d.slots(k, .0440, .0125, 5, F, F.black, thick=.0016)
        if not d.LOW:
            p, n = crown(hull, .028, s * 74, H)
            with k.at(p, n, NOSE):
                k.slab((0, .0002, 0), (.0030, .0014, .0190), F.accent, r=.0014, top=.0004, rings=1)
            for z, a in ((-.036, 74), (-.036, 98), (.038, 98)):
                p, n = crown(hull, z, s * a, H * .93)
                d.sunk_screw(k, p, n, .0017, F.seam, F.steel)
            for z in (-.085, .010):
                d.sunk_screw(k, hull.point(z, s * 152), hull.normal(z, s * 152), .0020, F.seam, F.steel)
    d.battery(k, (0, .0425, -.0320), (.0828, .0250, .1400), F, S['marking'])
    if not d.LOW:
        p, n = hull.point(.075, 0), hull.normal(.075, 0)
        with k.at(p, n, NOSE):                              # receiver under a flush dark window ahead of the pack
            k.slab((0, .0002, 0), (.0300, .0012, .0220), F.black, r=.0050, top=.0004, rings=1)
        d.lamp(k, hull.point(.100, 0), hull.normal(.100, 0), (.0060, .0060, .0018), 'white', F)
        with k.at((0, -.0060, -.1226), TAIL, DOWN):
            k.slab((0, 0, 0), (.0520, .0030, .0180), F.black, r=.0050, top=.0008, rings=1)
        k.decal((0, -.0060, -.12425), (.0440, .0150), 'ports', right=(-1, 0, 0))
        for s in (-1, 1):
            d.eye(k, (s * .0310, .0115, -.1222), TAIL, .0062, F.anod)
        k.decal((0, -.03572, -.0720), (.0400, .0150), 'plate', up=NOSE, right=(1, 0, 0))
        k.decal((0, -.03575, -.0480), (.0400, .0150), 'caution', up=NOSE, right=(1, 0, 0))
        rubber_vision(k, -.0352, -.0050, F, .0052, .0160)
        with k.at((0, -.0350, -.0250), DOWN, NOSE):
            d.slots(k, .0360, .0110, 4, F, F.black, thick=.0014)
    P = Vector(S['gimbal'])
    d.gimbal(k, head, P, F, .0296, .0305, -.0112, motor=.0150, plate=(.0600, .0440), ball=.0036, high=.0082, tint=F.panel)
    head_box(head, P, (.0584, .0470, .0420), F, F.dark)
    lens_plate(head, P, (.0530, .0420), .0214, F, F.anod, .0030)
    d.lens(head, P + Vector((0, 0, .0228)), NOSE, .0178, F, hood=.42, seg=48)
    d.eye(head, P + Vector((.0205, .0150, .0229)), NOSE, .0026, F.black)
    for sx in (-1, 1):
        for sz in (-1, 1):
            shaft = (sx * .234, 0, sz * .187734)
            hinge = (sx * .0935, -.0045, .0800) if sz > 0 else (sx * .0800, -.0045, -.0780)
            end = (shaft[0], .0080, shaft[2])
            cw = 'ccw' if -sx * sz > 0 else 'cw'
            folding_arm(k, hinge, end, (0, .0030, -sz * .0130), [(.0140, .0058), (.0150, .0108), (.0138, .0104), (.0114, .0088), (.0104, .0080)],
                        .0150, .0150, .0042, F, F.shell, tilt=.0 if sz > 0 else .07, root=(sx * (.0660 if sz > 0 else .0560), -.0045, .0690 if sz > 0 else -.0660),
                        stop=.0150, turn_decal=cw)
            cup(k, (shaft[0], shaft[2]), .0194, -.0080, .0150, F)
            d.lamp(k, (shaft[0], .0028, shaft[2] + sz * .0187), (0, 0, sz), (.0150, .0044, .0022), ('red' if sx > 0 else 'green') if sz > 0 else 'white', F, fore=(1, 0, 0))
            if sz > 0:                                       # front legs plug into the motor seats
                toe = (sx * .2205, -.0890, .1943)
                with k.at((shaft[0], -.0120, shaft[2] + .0004), (sx * .02, 1, 0), NOSE):
                    k.slab((0, 0, 0), (.0290, .0150, .0230), F.dark, r=.0080, top=.0015, bottom=.0030, rings=2, taper=1.12)
                    d.screw(k, (0, -.0005, .0112), NOSE, .0024, F.steel)
                leg(k, [(shaft[0] - sx * .0004, -.0130, shaft[2] + .0006), (sx * .2275, -.0520, .1912), toe], [(.0118, .0088), (.0092, .0070), (.0068, .0055)], F)
                d.rubber_foot(k, (toe[0], -.0914, toe[2]), (.0190, .0092, .0276), F)
            else:
                toe = (sx * .0637, -.0890, -.0822)
                leg(k, [(sx * .0480, -.0240, -.0560), (sx * .0560, -.0560, -.0745), toe], [(.0110, .0125), (.0084, .0096), (.0060, .0074)], F)
                d.rubber_foot(k, (toe[0], -.0916, toe[2]), (.0160, .0088, .0264), F)

    def one(hub, blades, pivot, turn, clock):
        d.outrunner(k, hub, pivot, .0203, .0150 - pivot[1], -.0058, F)
        d.propeller(hub, blades, pivot, S['radius'], turn, clock, F, boss=.0066, e=.0128)
    return k, head, rotors('camera', F, one)


# ---------------------------------------------------------------- the two on carbon tubes

def skid_gear(k, F, top, foot, half, tip, radius, clearance, strut, m=None):
    """Two carbon skids on four splayed struts: belly sockets, three-way unions with their set screws, rubber sleeves that
    carry the contact plane. top, foot: strut ends for port fore; half: skid tube half length."""
    m = m or F.dark
    y, tops = foot[1], top[1] if isinstance(top[1], tuple) else (top[1], top[1])
    sleeve = y + clearance                                   # the sleeves' outer radius reaches the ground
    for sx in (-1, 1):
        x = sx * foot[0]
        k.cf_tube((x, y, -half), (x, y, half), radius, seg=18, caps=False)
        for sz in (-1, 1):
            a, b = Vector((sx * top[0], tops[0 if sz > 0 else 1], sz * top[2])), Vector((x, y, sz * foot[2]))
            w = (b - a).normalized()
            k.cf_tube(a + w * .012, b - w * radius * .6, strut, seg=18, caps=False)
            # belly socket: flange with four screws and a clamped collar
            with k.at(a, UP, NOSE):
                k.slab((0, .002, 0), (strut * 4.4, .0055, strut * 3.4), F.anod, r=strut * .8, bottom=.0010, rings=1)
                for ax in (-1, 1):
                    for az in (-1, 1):
                        d.screw(k, (ax * strut * 1.68, -.0007, az * strut * 1.18), DOWN, .0024, F.steel)
            k.revolve([(strut, .040), (strut * 1.28, .038), (strut * 1.34, .034), (strut * 1.42, .004), (strut * 1.42, -.004)][::-1], m, a, w, seg=20)
            d.screw(k, a + w * .026 + Vector((sx, 0, 0)).cross(w).normalized() * strut * 1.30, Vector((sx, 0, 0)).cross(w), .0024, F.steel)
            # three-way union on the skid
            k.revolve([(radius, -.030), (radius * 1.34, -.030), (radius * 1.42, -.027), (radius * 1.42, .027), (radius * 1.34, .030), (radius, .030)], m, b, NOSE, seg=20)
            k.revolve([(strut, .042), (strut * 1.30, .040), (strut * 1.36, .036), (strut * 1.50, .006)][::-1], m, b, -w, seg=20)
            d.screw(k, b + Vector((sx * radius * 1.38, 0, sz * .019)), (sx, 0, 0), .0022, F.steel)
            # upturned end in a rubber cap, and the sleeve that touches the ground
            e, q = Vector((x, y, sz * half)), Vector(tip)
            q = Vector((x, q.y, sz * q.z))
            k.tube([e - Vector((0, 0, sz * .010)), e, e.lerp(q, .5) + Vector((0, -.001, 0)), q], [radius * 1.10, radius * 1.10, radius, radius * .72], F.rubber, seg=14)
            for z in (half - .022, foot[2] - .060):
                k.revolve([(radius, -.016), (sleeve * .96, -.016), (sleeve, -.013), (sleeve, .013), (sleeve * .96, .016), (radius, .016)], F.rubber,
                          (x, y, sz * z), NOSE, seg=18)


def tube_arm(k, start, end, r, F, fold, sleeve, mount, seat, R):
    """A carbon arm from inside the frame to the motor: folding joint, motor clamp with its plate, leads into the tube.
    seat: height of the motor's foot; fold: distance of the joint from the start; mount: finish of the motor clamp."""
    a, b = Vector(start), Vector(end)
    w = (b - a).normalized()
    k.cf_tube(a, b + w * .020, r, seg=24, caps=False)
    k.revolve([(r, .020), (r * .94, .020), (r * .94, .0185)], F.twill, b, w, seg=24)
    if fold:
        with k.at(a + w * fold, UP, w):
            d.fold_collar(k, r, F, sleeve)
    flat = Vector((w.x, 0, w.z)).normalized()
    with k.at(b, w.cross(Vector(UP).cross(w)), w):
        d.tube_clamp(k, r, F, (r * 2.56, r * 2.32, r * 1.9), mount, crown=.86)
    k.revolve([(r * .96, .0185), (r * .96, .0208), (r * .88, .0218), (0, .0218)], F.black, b, w, seg=24)
    # the motor plate on the clamp, level whatever the arm does
    with k.at((b.x, 0, b.z), UP, flat):
        top = b.y + r * 1.10
        if seat - .0032 > top - .001:
            k.revolve([(R * .62, top - .002), (R * .70, seat - .0030)], mount, seg=24)
        k.plate(d.circle(R * .88, d.segs(32), phase=.1), .0032, F.anod, bevel=.0006, y=seat - .0032)
    d.motor_leads(k, Vector((b.x, seat + .002, b.z)) - flat * R * .74, b - flat * (r * 2.0) + Vector((0, r * .80, 0)), .0014, F, side=Vector(UP).cross(flat), sag=-.003)
    return w, flat


def big_battery_deck(k, F, y, size, x, z):
    for s in (-1, 1):
        d.battery(k, (s * x, y, z), size, F, 'battery_1' if s > 0 else 'battery_2')
    if not d.LOW:                                            # power bus between the packs
        k.slab((0, y - size[1] * .30, z), (x * 2 - size[0] - .002, size[1] * .3, size[2] * .8), F.black, r=.003)


def pod(k, F, marking, y, z, size):
    """The control pod ahead of the packs: display label on top, a pilot camera looking forward."""
    w, h, dep = size
    k.slab((0, y, z), size, F.dark, r=.012, top=.006, bottom=.002, k=6, rings=3)
    k.decal((0, y + h / 2 + .0002, z), (.080, .040), marking, up=NOSE, right=(-1, 0, 0))
    d.eye(k, (0, y, z + dep / 2 + .001), NOSE, .0070, F.anod)
    if not d.LOW:
        for s in (-1, 1):
            d.lamp(k, (s * w * .34, y, z + dep / 2 - .0004), NOSE, (.016, .005, .0022), 'white', F, fore=(1, 0, 0))


def zoom_head(head, P, F):
    """Zoom camera, wide camera, thermal imager and range finder in one case (utility)."""
    P = Vector(P)
    head_box(head, P, (.1360, .0920, .0800), F, F.dark, fins=9)
    lens_plate(head, P, (.1240, .0820), .0410, F, F.anod, .0044)
    f = .0434
    d.lens(head, P + Vector((.0240, .0040, f)), NOSE, .0300, F, hood=.30, seg=48)
    d.lens(head, P + Vector((-.0340, -.0130, f)), NOSE, .0175, F, hood=.34, seg=36)
    if not d.LOW:
        d.eye(head, P + Vector((-.0350, .0195, f)), NOSE, .0108, F.black, patch='thermal', seg=28)
        d.eye(head, P + Vector((-.0100, .0290, f)), NOSE, .0056, F.black)
        d.eye(head, P + Vector((-.0100, -.0300, f)), NOSE, .0040, F.black, patch='thermal')
        head.decal(P + Vector((0, .0462, -.004)), (.0420, .0158), 'plate', up=NOSE, right=(-1, 0, 0))


# ---------------------------------------------------------------- U / 03, 1.10 m utility quadcopter

def utility():
    S, F = SPECS['utility'], d.Finish('#abbabd', '#c4d2d5')
    k, head = d.Kit('Airframe__body'), d.Kit('DRONE_GIMBAL__head')
    hull = d.Hull([(-.2166, .1360, .0510, -.0490), (-.170, .1540, .0580, -.0600), (-.080, .1600, .0615, -.0645), (-.045, .1604, .0622, -.0648), (-.020, .1600, .0625, -.0440),
                   (.060, .1575, .0615, -.0420), (.120, .1520, .0580, -.0405), (.180, .1400, .0510, -.0380), (.2166, .1250, .0450, -.0350)],
                  nose=(.030, .018, .014, .007), tail=(.030, .020, .016, .016), part=.0040, squared=(3.0, 3.6))
    hull.shell(k, F.shell, True, n=52, along=20, gap=.0008)
    hull.shell(k, F.dark, False, n=52, along=22, gap=.0008)
    hull.band(k, F.seam, inset=.0016, high=.0060)
    faceplate(k, .2168, .0110, (.2360, .0480), F, .0890, .0140, depth=.0060)
    big_battery_deck(k, F, .0830, (.1290, .0780, .2980), .0745, -.0290)
    pod(k, F, S['marking'], .0670, .1640, (.1474, .0320, .0572))
    if not d.LOW:
        for s in (-1, 1):
            p, n = hull.point(-.020, s * 95), hull.normal(-.020, s * 95)
            with k.at(p - n * .0008, n, UP, mirror=s < 0):
                d.slots(k, .0900, .0230, 6, F, F.black, thick=.0020)
            for z in (-.150, .020):
                d.sunk_screw(k, hull.point(z, s * 154), hull.normal(z, s * 154), .0032, F.seam, F.steel)
            for z in (-.196, .196):
                d.sunk_screw(k, hull.point(z, s * 52), hull.normal(z, s * 52), .0026, F.seam, F.steel)
            d.antenna(k, (s * .1030, -.0290, -.2130), (s * .30, -.92, -.22), .092, F, r=.0046)
            d.eye(k, (s * .0560, .0150, -.2166), TAIL, .0100, F.anod)
        with k.at((0, .0060, -.2170), TAIL, DOWN):
            k.slab((0, 0, 0), (.0720, .0050, .0260), F.black, r=.0060, top=.0012, rings=1)
        k.decal((0, .0060, -.21965), (.0600, .0215), 'ports', right=(-1, 0, 0))
        k.decal((.0600, -.06492, -.1200), (.0660, .0247), 'plate', up=NOSE, right=(1, 0, 0))
        k.decal((-.0600, -.06492, -.1200), (.0660, .0247), 'caution', up=NOSE, right=(1, 0, 0))
        rubber_vision(k, -.0642, -.0760, F, .0085, .0270)
        with k.at((0, -.0640, -.1450), DOWN, NOSE):
            d.slots(k, .0600, .0200, 5, F, F.black, thick=.0020)
    d.gnss_mast(k, (0, hull.point(-.195, 0).y - .0010, -.1950), F, height=.0560, r=.0260)
    P = Vector(S['gimbal'])
    d.gimbal(k, head, P, F, .0692, .0605, -.0428, motor=.0290, plate=(.1160, .0780), ball=.0060, high=.0140, tint=F.panel)
    zoom_head(head, P, F)
    for sx in (-1, 1):
        for sz in (-1, 1):
            a, b = Vector((sx * .1000, -.0176, sz * .0960)), Vector((sx * .407, .0090, sz * .3699))
            w, flat = tube_arm(k, a, b, .0210, F, .1580, F.shell, F.shell, .0345, .0374)
            # moulded shoulder on the hull's corner and the root clamp bolted to it
            with k.at(a + w * .052, w.cross(Vector(UP).cross(w)), w):
                k.slab((0, 0, 0), (.0700, .0610, .0520), F.dark, r=.0120, top=.0100, bottom=.0100, rings=2)
            with k.at(a + w * .0920, w.cross(Vector(UP).cross(w)), w):
                d.tube_clamp(k, .0210, F, (.0600, .0520, .0270), F.anod, bolts=2, crown=.80)
            c = b + w * .0222
            d.lamp(k, c + Vector((0, -.0010, 0)), w, (.0200, .0090, .0040), ('red' if sx > 0 else 'green') if sz > 0 else 'white', F, fore=Vector(UP).cross(w))
    for sx in (-1, 1):                                      # moulded bosses that carry the strut sockets under the belly
        for z, y in ((.1000, -.0370), (-.1000, -.0570)):
            k.slab((sx * .1100, y, z), (.0580, .0200, .0480), F.dark, r=.0120, bottom=.0040, rings=2)
    skid_gear(k, F, (.1100, (-.0500, -.0700), .1000), (.2024, -.2295, .1518), .2112, (0, -.2195, .2413), .0084, S['clearance'], .0104)

    def one(hub, blades, pivot, turn, clock):
        d.outrunner(k, hub, pivot, .0374, .0345 - pivot[1], -.0072, F)
        d.propeller(hub, blades, pivot, S['radius'], turn, clock, F, kind='clamp', boss=.0110, e=.0220)
    return k, head, rotors('utility', F, one)


# ---------------------------------------------------------------- H / 06, 1.20 m survey hexacopter on two carbon plates

def hex_pro():
    S, F = SPECS['hex_pro'], d.Finish('#abbabd', '#c4d2d5', accent='#d5752c')
    k, head = d.Kit('Airframe__body'), d.Kit('DRONE_GIMBAL__head')
    yc, r = -.0090, .0190                                     # arm centre line at the plates; tube radius
    lo, hi = yc - r - .0008, yc + r + .0008                   # inner faces of the two plates
    t = .0024
    # centre plates: a hexagon, .30 m across its flats, one flat for each arm, lightened between the clamps
    flat, tab, corner = .150, .036, .1610
    out = []
    for i in range(6):
        a = math.radians(30 + 60 * i)
        u, v = np.array((math.sin(a), math.cos(a))), np.array((math.cos(a), -math.sin(a)))
        c = math.radians(60 * i)
        e = np.array((math.sin(c), math.cos(c)))
        out += [tuple(e * corner), tuple(u * flat - v * tab), tuple(u * flat + v * tab)]
    out = [q for i, q in enumerate(out)]
    holes = []
    for i in range(6):
        c = math.radians(60 * i)
        e, f = np.array((math.sin(c), math.cos(c))), np.array((math.cos(c), -math.sin(c)))
        tri = [e * .138, e * .112 + f * .019, e * .082 + f * .006, e * .082 - f * .006, e * .112 - f * .019]
        holes.append([tuple(q) for q in tri])
    if d.LOW:
        holes = []
    k.plate(out, t, F.twill, holes=holes, bevel=.0004, y=hi)
    k.plate(out, t, F.twill, holes=holes, bevel=.0004, y=lo - t)
    for i in range(6):                                        # stand-offs at the corners
        c = math.radians(60 * i)
        p = Vector((math.sin(c) * .150, 0, math.cos(c) * .150))
        k.revolve([(.0045, lo), (.0045, hi)], F.accent, p, seg=12)
        for y, w in ((hi + t, UP), (lo - t, DOWN)):
            d.screw(k, p + Vector((0, y, 0)), w, .0034, F.steel)
    # electronics cover on the upper plate, tray below it
    base = hi + t
    hull = d.Hull([(-.1950, .1200, .0500, base), (-.150, .1330, .0585, base), (0, .1400, .0620, base), (.090, .1370, .0600, base), (.150, .1270, .0530, base), (.2000, .1080, .0440, base)],
                  nose=(.030, .022, .016, .001), tail=(.030, .022, .016, .001), part=base + .0100, squared=(3.0, 8.0))
    hull.shell(k, F.shell, True, n=44, along=16, gap=.0008)
    hull.shell(k, F.dark, False, n=32, along=12, gap=.0008)
    hull.band(k, F.seam, inset=.0016, high=.0050)
    # nose box with the navigation cameras, carried between the plates
    k.slab((0, .0060, .1880), (.1840, .0480, .0560), F.dark, r=.0160, top=.0080, bottom=.0080, rings=3, k=6)
    faceplate(k, .2150, .0060, (.1700, .0380), F, .0680, .0125, depth=.0050)
    big_battery_deck(k, F, .0830, (.1290, .0780, .2850), .0710, -.0350)
    pod(k, F, S['marking'], .0650, .1500, (.1380, .0300, .0540))
    d.gnss_mast(k, (0, hull.point(-.183, 0).y - .0040, -.1810), F, height=.0610, r=.0240)
    if not d.LOW:
        for s in (-1, 1):
            p, n = hull.point(-.030, s * 84), hull.normal(-.030, s * 84)
            with k.at(p - n * .0008, n, UP, mirror=s < 0):
                d.slots(k, .0800, .0180, 5, F, F.black, thick=.0020)
            for z in (-.165, .120):
                d.sunk_screw(k, hull.point(z, s * 60), hull.normal(z, s * 60), .0026, F.seam, F.steel)
            d.antenna(k, (s * .0700, lo + .010, -.1620), (s * .25, -.93, -.26), .100, F, r=.0046)
        k.slab((0, yc, -.1300), (.1000, .0300, .0560), F.black, r=.0080, top=.0020, bottom=.0020, rings=1)   # power distribution box
        with k.at((0, yc, -.1585), TAIL, DOWN):
            k.slab((0, 0, 0), (.0720, .0040, .0250), F.black, r=.0060, top=.0012, rings=1)
        k.decal((0, yc, -.16065), (.0600, .0215), 'ports', right=(-1, 0, 0))
        k.decal((.0560, lo - t - .0002, -.0350), (.0560, .0210), 'plate', up=NOSE, right=(1, 0, 0))
        k.decal((-.0560, lo - t - .0002, -.0350), (.0560, .0210), 'caution', up=NOSE, right=(1, 0, 0))
        rubber_vision(k, lo - t - .0036, -.0900, F, .0080, .0250)
    # payload rails under the lower plate
    ry = lo - t - .0120
    for s in (-1, 1):
        k.cf_tube((s * .030, ry, -.0700), (s * .030, ry, .1700), .0060, seg=16)
        for z in (-.050, .015, .080):
            with k.at((s * .030, ry, z), UP, NOSE):
                k.slab((0, .0006, 0), (.0190, .0205, .0140), F.anod, r=.0030, bottom=.0040, rings=2)
                for q in (-1, 1):
                    d.screw(k, (q * .0066, -.0092, 0), DOWN, .0018, F.steel)
        for z in (.036, .066):                                # the damper's upper plate hangs from the rails
            with k.at((s * .030, ry, z - .0), UP, NOSE):
                k.slab((0, -.0010, 0), (.0170, .0175, .0110), F.anod, r=.0026, rings=1)
    P = Vector(S['gimbal'])
    d.gimbal(k, head, P, F, .0540, .0520, ry - .0085, motor=.0250, plate=(.1040, .0700), ball=.0056, high=.0130, tint=F.panel)
    head_box(head, P, (.1060, .0800, .0700), F, F.dark, fins=7)
    lens_plate(head, P, (.0960, .0720), .0358, F, F.anod, .0040)
    d.lens(head, P + Vector((-.0070, 0, .0380)), NOSE, .0300, F, hood=.32, seg=48)
    if not d.LOW:
        d.eye(head, P + Vector((.0370, .0180, .0379)), NOSE, .0058, F.black, patch='thermal')
        d.eye(head, P + Vector((.0370, -.0180, .0379)), NOSE, .0058, F.black)
    for i, (node, pivot, turn, clock) in enumerate(S['rotors']):
        u = Vector((pivot[0], 0, pivot[2])).normalized()
        a, b = Vector((0, yc, 0)) + u * .062, Vector((pivot[0], .0030, pivot[2]))
        w, flat_ = tube_arm(k, a, b, r, F, .1800, F.dark, F.accent, .0300, .0370)
        ax = w.cross(Vector(UP).cross(w))
        for q, wide in ((.0660, .0560), (.0100, .0480))[:1 if d.LOW else 2]:      # two clamps to an arm, so that the plates carry its bending
            with k.at(a + w * q, UP, flat_):
                d.tube_clamp(k, r, F, (wide, 2 * r + .0014, .0280), F.anod, bolts=0, crown=1.0)
            for s in (-1, 1):
                for e in (-1, 1):
                    side = Vector(UP).cross(flat_) * s * (wide / 2 + r) / 2 * 1.02 + flat_ * e * .0078
                    p = Vector((a.x, 0, a.z)) + flat_ * q + side
                    if q > .05:
                        d.screw(k, p + Vector((0, hi + t, 0)), UP, .0032, F.steel, proud=.8)
                    d.screw(k, p + Vector((0, lo - t, 0)), DOWN, .0032, F.steel, proud=.6)
        c = b + w * .0222
        colour = 'white' if i in (3, 4) else 'red' if pivot[0] > 0 else 'green'
        d.lamp(k, c + Vector((0, -.0010, 0)), w, (.0180, .0084, .0040), colour, F, fore=Vector(UP).cross(w))
    skid_gear(k, F, (.0820, lo - t - .0045, .1060), (.2040, -.2652, .1833), .2350, (0, -.2450, .2790), .0100, S['clearance'], .0112)

    def one(hub, blades, pivot, turn, clock):
        d.outrunner(k, hub, pivot, .0370, .0300 - pivot[1], -.0060, F, poles=12, teeth=9, spokes=6)
        d.propeller(hub, blades, pivot, S['radius'], turn, clock, F, kind='clamp', boss=.0092, e=.0180, stations=15, n=9)
    return k, head, rotors('hex_pro', F, one)


BUILD = {'compact': compact, 'camera': camera, 'utility': utility, 'hex_pro': hex_pro}


def views(name, folder):
    """Close-ups in Cycles: motor and hub, gimbal, hinge or clamp, underside."""
    d.stage()
    S = SPECS[name]
    node, p, *_ = S['rotors'][0]
    R = S['radius'] * .13
    P = Vector(S['gimbal'])
    span = max(q[1][0] for q in S['rotors'])
    shots = {
        'motor': (Vector(p) + Vector((R * 5, R * 2.6, R * 6)), Vector(p) + Vector((0, -R * .7, 0)), 26),
        'gimbal': (P + Vector((span * .55, -span * .10, span * .95)), P + Vector((0, span * .03, -span * .05)), 20),
        'gimbal_back': (P + Vector((span * .75, -span * .35, -span * .95)), P + Vector((0, span * .06, -span * .10)), 20),
        'hinge': (Vector((span * .85, span * .75, span * .95)), Vector((span * .30, -span * .02, span * .24)), 20),
        'underside': (Vector((span * .9, -span * 2.0, span * 1.3)), Vector((0, -span * .1, 0)), 34),
        'overall': (Vector((span * 1.9, span * 1.35, span * 2.6)), Vector((0, -span * .12, 0)), 34),
    }
    for key, (eye, target, fov) in shots.items():
        d.shoot(f'{folder}/cycles_{name}_{key}.png', eye, target, fov, (1300, 950), 72)


if __name__ == '__main__':
    a = sys.argv[sys.argv.index('--') + 1:]
    name, path = a[0], a[1]
    d.LOW = '--far' in a
    d.FINE = {'hex_pro': .66, 'utility': .86}.get(name, 1.0)
    d.start()
    body, head, turning = BUILD[name]()
    solid = [body.object(), head.object()]
    blades = []
    for h, b in turning:
        solid.append(h.object())
        blades.append(b.object())
    size = SPECS[name]['radius']
    print('hidden faces dropped', [d.cull(o, size * 12) for o in solid])
    d.bake(solid, blades, distance=size * .30, samples=64 if d.LOW else 128)
    print('triangles', {n: t for n, t in ak.triangles().items() if '__' in n and ('_FL' in n or '_1' in n or 'ROTOR' not in n)}, 'all', sum(ak.triangles().values()))
    if '--shots' in a:
        views(name, a[a.index('--shots') + 1])
    d.export(path)
