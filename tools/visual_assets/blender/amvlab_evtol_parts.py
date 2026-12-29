"""The machined and moulded parts of the AMVLab six-seat eVTOL, modelled in Blender (2026-12-29).

    blender -b -t 1 --factory-startup --python-exit-code 1 -P amvlab_evtol_parts.py -- <out folder>

Writes <out folder>/parts.glb and parts_far.glb. build_amvlab_airframe.py reads them (pinned, with their sha256, in the
asset's source/ folder), places every part at each of its stations, mirrors it for port and joins it to the lofted skins;
Blender is not needed to rebuild the aircraft.

One node per part, "<master>__<part>", drawn once. Lengths are drawn metres, axes the library's (+X, +Y up, +Z starboard):

- joint_fixed, nacelle_front, nacelle_rear: one tilt joint in its own frame, the tilt axis at the origin, X along the
  nacelle in cruise, Z outboard (amvlab_tilt_joint.py: its layout constants are the contract, its clearance test reads
  these parts);
- ema_body, ema_rod: the actuator's two moving parts, origin at their pin, +Y toward the other pin (rotor_linkage.js);
- hub: spinner, hub barrel and pitch bearings, origin on the blade plane, X along the thrust, first blade along +Y;
- gear_main (starboard), gear_nose, details, door (starboard): in place, in the scene frame. The near file has the gear in
  the pieces that move (evtol_running_gear.py): gear_main_leg, _piston, _wheel, gear_nose_piston, _link_upper, _link_lower, _wheel.

Materials: the exterior's paints by their own names; everything else is "HW | <finish>", one cell of the palette the
build turns into a single material, so that a part of ten finishes stays one draw.
"""
import math
import os
import sys
from pathlib import Path

import bpy
import bmesh
import numpy as np
from mathutils import Vector

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import aero_kit as K  # noqa: E402
import amvlab_airframe_geometry as G  # noqa: E402
import amvlab_tilt_joint as J  # noqa: E402

M = G.M
WHITE, NAVY = 'AMV | Pearl white paint', 'AMV | Deep blue metallic paint'
FAR = False


def mat(key):
    if key in (WHITE, NAVY):
        return K.material(key, '#eceeee' if key == WHITE else '#101c38', .05, .3, 1, .05)
    colour, metal, rough = J.FINISHES[key][:3]
    return K.material('HW | ' + key, list(colour), metal, rough)


def n(count, far):
    return far if FAR else count


CHORD_ERROR = .0012                # how far a round part's facets may cut inside its circle: about a millimetre


def around(radius, seg=None):
    """Segments round a turned part, unless given."""
    error = .004 if FAR else CHORD_ERROR * (.75 if radius > .03 else 1.)
    return int(seg or np.clip(math.ceil(math.pi / math.acos(max(1 - error / max(radius, 1e-6), 0))), 6 if FAR or radius < .006 else 9, 32))


# ---------------------------------------------------------------- building blocks
class Body(K.Part):
    """A kit part whose object is closed, turned outward, bevelled and shaded the way a machined part is."""

    def ring_loft(self, rings, key, cap=(True, True)):
        """Skin over closed rings of points (each without a repeated last point)."""
        vs = self.grid(rings, mat(key), close_v=True)
        for want, ring in zip(cap, (vs[0], vs[-1][::-1])):      # wound with the wall between them
            if want:
                f = self.bm.faces.new(ring)
                f.material_index = self.slot(mat(key))
        return vs

    def prism(self, outline, key, w0, w1, axes=((1, 0, 0), (0, 1, 0), (0, 0, 1)), at=(0, 0, 0)):
        """An outline (a, b) extruded along the third axis; w0 and w1 may be functions of (a, b)."""
        a, b, c = (np.asarray(v, float) for v in axes)
        at = np.asarray(at, float)
        rings = []
        for w in (w0, w1):
            rings.append([at + a * p + b * q + c * (w(p, q) if callable(w) else w) for p, q in outline])
        return self.ring_loft(rings, key)

    def cylinder(self, p0, p1, radius, key, seg=None, chamfer=0.):
        p0, p1 = Vector(p0), Vector(p1)
        length = (p1 - p0).length
        seg = around(radius, seg)
        c = 0. if FAR else min(chamfer, radius * .45, length * .45)
        profile = [(0, 0), (radius - c, 0), (radius, c), (radius, length - c), (radius - c, length), (0, length)] if c else \
            [(0, 0), (radius, 0), (radius, length), (0, length)]
        self.revolve(profile, mat(key), p0, p1 - p0, seg=seg)

    def turned(self, profile, key, at, axis, seg=None):
        """A turned part: (radius, distance along the axis) from its back to its front."""
        self.revolve(profile, mat(key), at, axis, seg=around(max(row[0] for row in profile), seg))

    def block(self, centre, size, key, bevel=.003, axes=None):
        self.box(centre, size, mat(key), 0. if FAR else bevel, axes)

    def cable(self, points, radius, key, seg=6, per=3):
        self.tube(K.spline(points, n(min(per, 3), 2)), radius, mat(key), seg=n(min(seg, 6), 4))

    def screws(self, centre, axis, circle, count, size, key='steel', phase=0.):
        """Hexagon heads (about 1.2 x `size` across) seated on a face, open underneath."""
        if FAR:
            return
        u, v, w = K.frame(axis)
        for k in range(count):
            a = phase + 2 * math.pi * k / count
            at = Vector(centre) + (u * math.cos(a) + v * math.sin(a)) * circle
            self.revolve([(size * .66, -.0002), (size * .66, size * .50), (0, size * .56)], mat(key), at, w, seg=6)

    def done(self, bevel=0., cuts=(), join=(), segments=1, sharp=35., outward=True):
        """The finished object: joined with `join`, `cuts` taken out, edges bevelled, faces outward."""
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=1e-6)
        if outward:
            bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        ob = self.object(sharp=180)
        for operation, others in (('UNION', join), ('DIFFERENCE', cuts)):
            for other in others:
                m = ob.modifiers.new('bool', 'BOOLEAN')
                m.object, m.operation, m.solver = other, operation, 'EXACT'
        if bevel and not FAR:
            m = ob.modifiers.new('bevel', 'BEVEL')
            m.width, m.segments, m.limit_method, m.angle_limit = bevel, segments, 'ANGLE', math.radians(38)
            m.use_clamp_overlap, m.harden_normals = True, False
        apply(ob)
        for other in (*join, *cuts):
            bpy.data.objects.remove(other)
        shade(ob, sharp)
        return ob


def apply(ob):
    if not ob.modifiers:
        return
    graph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(ob.evaluated_get(graph))
    ob.modifiers.clear()
    ob.data = mesh


def shade(ob, sharp=35.):
    """Smooth faces, hard edges by angle, normals weighted by face area so flat faces stay flat beside a bevel."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        e.smooth = not (len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(sharp))
    bm.to_mesh(ob.data)
    bm.free()
    if not FAR:
        m = ob.modifiers.new('weighted', 'WEIGHTED_NORMAL')
        m.keep_sharp, m.weight = True, 50
        apply(ob)


def oval(hw, hh, exponent, count, u):
    """A superellipse across X at station u, as the nacelle and the boom are lofted: from +Z over +Y."""
    a = np.linspace(0, 2 * math.pi, count, endpoint=False)
    c, s = np.cos(a), np.sin(a)
    e = 2 / exponent
    return [(u, hh * math.copysign(abs(y) ** e, y), hw * math.copysign(abs(z) ** e, z)) for z, y in zip(c, s)]


def boom_ring(u, scale, count=28):
    return oval(G.BOOM_HALF_WIDTH / M * scale, G.BOOM_HALF_HEIGHT / M * scale, G.BOOM_EXPONENT, count, u)


def offset(outline, distance):
    """A convex-ish outline moved inward by `distance`."""
    P = np.asarray(outline, float)
    t = np.roll(P, -1, axis=0) - np.roll(P, 1, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    normal = np.column_stack((-t[:, 1], t[:, 0]))
    area = np.sum(P[:, 0] * np.roll(P[:, 1], -1) - np.roll(P[:, 0], -1) * P[:, 1])
    return P + normal * distance * (1 if area > 0 else -1)


def castle_nut(body, at, axis, radius, height, key='steel', pin=True):
    """A castellated nut on its washer, with a cotter pin through the slots."""
    u, v, w = K.frame(axis)
    at = Vector(at)
    body.turned([(0, 0), (radius * 1.22, 0), (radius * 1.22, height * .10), (0, height * .10)], key, at, w)
    body.turned([(0, height * .1), (radius, height * .1), (radius, height * .62), (radius * .9, height * .68), (0, height * .68)], key, at, w, 6)
    if FAR:
        return
    for k in range(6):
        a = math.radians(30 + 60 * k)
        d, t = u * math.cos(a) + v * math.sin(a), v * math.cos(a) - u * math.sin(a)
        body.box(at + d * radius * .68 + w * height * .83, (radius * .30, radius * .46, height * .34), mat(key), 0, (d, t, w))
    body.cylinder(at + w * height * .6, at + w * height * 1.12, radius * .5, key, None, radius * .06)
    if pin:
        body.cylinder(at + w * height * .86 - u * radius * 1.02, at + w * height * .86 + u * radius * 1.02, radius * .07, 'steel', 6)


# ---------------------------------------------------------------- the tilt joint: fixed side
LUG0, LUG1 = J.LUG
W_BOOM = G.BOOM_HALF_WIDTH / M


def lug_outline():
    """Side view of one fork lug: a round boss about the tilt axis, its root spread into the boom's end fitting."""
    t = np.radians(np.linspace(82, -82, n(17, 9)))
    front = np.column_stack((J.BOSS * np.cos(t), J.BOSS * np.sin(t)))
    u = np.linspace(-.012, -.158, n(6, 4))
    v = np.interp(u, (-.158, -.129, -.105, -.075, -.045, -.012), (.084, .084, .073, .066, .063, J.BOSS * .985))
    return np.vstack((front, np.column_stack((u, -v)), np.column_stack((u, v))[::-1]))


def joint_fixed():
    """Boom-end fitting with the fork forged onto it, spherical bearings, the tilt sensor and feeder entry on the inboard
    lug, and the actuator's trunnion bracket."""
    out = []
    # the end fitting: a flanged forging in the boom's own section, bolted into the skin
    seal = Body('joint_fixed__seal')
    seal.ring_loft([boom_ring(u, .952) for u in (-.224, -.205)], 'rubber', (False, False))
    out.append(seal.done())
    fitting = Body('joint_fixed__fork')
    profile = ((-.2105, .93), (-.2105, .976), (-.176, .975), (-.158, .958), (-.143, .922), (-.134, .872), (-.1295, .815))
    fitting.ring_loft([boom_ring(u, s, n(28, 20)) for u, s in (profile if not FAR else profile[1::3] + profile[-1:])], 'anodised')
    lugs = []
    for side in (1, -1):
        lug = Body('lug')

        def inner(u, v):
            return LUG0 - .020 * max(0., (-.088 - u) / .041) ** 1.6
        faces = (inner, LUG1) if side > 0 else (lambda u, v: -LUG1, lambda u, v: -inner(u, v))
        lug.prism(lug_outline(), 'anodised', *faces)
        lugs.append(lug.done())
    cuts = []
    if not FAR:
        recess = Body('recess')
        a = np.linspace(0, 2 * math.pi, 24, endpoint=False)
        e = 2 / 4.5
        ring = [(.108 * math.copysign(abs(math.sin(t)) ** e, math.sin(t)), .056 * math.copysign(abs(math.cos(t)) ** e, math.cos(t))) for t in a]
        recess.prism(ring, 'void', -.158, -.10, axes=((0, 1, 0), (0, 0, 1), (1, 0, 0)))
        cuts.append(recess.done())
        for side in (1, -1):
            bore = Body('bore')
            bore.cylinder((0, 0, side * .06), (0, 0, side * .16), .0475, 'bearing')
            cuts.append(bore.done())
            t = np.radians(np.linspace(133, 227, 9))
            web = [(-.106, .040), (-.106, -.040), *[(.0575 * math.cos(b) + .002, .0575 * math.sin(b)) for b in t[::-1]]]
            pocket = Body('pocket')
            z = sorted((side * (LUG1 - .008), side * (LUG1 + .02)))
            pocket.prism(web, 'anodised', *z)
            cuts.append(pocket.done(bevel=.004))
    out.append(fitting.done(bevel=.0022, join=lugs, cuts=cuts))
    # ten countersunk bolts round the skin joint, six studs on the end face
    bolts = Body('joint_fixed__bolts')
    if not FAR:
        for a in np.radians((18, 50, 90, 130, 162, 198, 230, 270, 310, 342)):
            e = 2 / G.BOOM_EXPONENT
            def rim(b, k=.9775):
                return Vector((-.192, G.BOOM_HALF_HEIGHT / M * k * math.copysign(abs(math.sin(b)) ** e, math.sin(b)),
                               W_BOOM * k * math.copysign(abs(math.cos(b)) ** e, math.cos(b))))
            tangent = (rim(a + .02) - rim(a - .02)).normalized()
            outward = tangent.cross(Vector((1, 0, 0)))
            outward = outward if outward.dot(rim(a)) > 0 else -outward
            bolts.turned([(.0085, -.002), (.0085, .0006), (.0052, .0008), (0, -.0010)], 'steel', rim(a), outward)
        for v, w in ((.126, .040), (.126, -.040), (-.126, .040), (-.126, -.040), (0.138, 0), (-.138, 0)):
            bolts.screws((-.1297, v, w), (1, 0, 0), 0, 1, .0085)
        out.append(bolts.done(outward=False))
    # bearings: race, spherical ball, retainer ring with its screws
    bearings = Body('joint_fixed__bearings')
    for side in (1, -1):
        z = (0, 0, side)
        if FAR:
            bearings.cylinder((0, 0, side * LUG1), (0, 0, side * (LUG1 + .004)), .050, 'bearing')
            continue
        bearings.turned([(.0400, LUG0 + .001), (.0475, LUG0 + .001), (.0475, LUG0 + .003), (.0400, LUG0 + .003)], 'bearing', (0, 0, 0), z)
        bearings.turned([(.0445, LUG1 - .003), (.0560, LUG1), (.0560, LUG1 + .0036), (.0550, LUG1 + .0040), (.0420, LUG1 + .0040), (.0415, LUG1 - .004)],
                        'alloy', (0, 0, 0), z)
        bearings.turned([(.0415, LUG1 - .003), (.0395, LUG1 + .001), (.0345, LUG1 + .0025), (.0300, LUG1 + .0025)], 'bearing', (0, 0, 0), z)
        bearings.screws((0, 0, side * (LUG1 + .0040)), z, .0492, 6, .0042, phase=.2)
    out.append(bearings.done(outward=False))
    # inboard: the two-channel tilt sensor round the spindle's end, and the motor feeders entering its bore on the axis
    sensor = Body('joint_fixed__sensor')
    if FAR:
        sensor.cylinder((0, 0, -.131), (0, 0, -.185), .038, 'graphite')
    else:
        sensor.turned([(.0405, .1312), (.0412, .1500), (.0395, .1525), (.0330, .1530), (.0325, .1595), (.0240, .1610)],
                      'graphite', (0, 0, 0), (0, 0, -1))
        sensor.screws((0, 0, -.1530), (0, 0, -1), .0363, 6, .0034, phase=.4)
        sensor.turned([(.0240, .1600), (.0240, .1670), (.0215, .1690), (.0215, .1760), (.015, .1760)], 'alloy', (0, 0, 0), (0, 0, -1), 6)
        sensor.turned([(0, .1760), (.0195, .1760), (.0188, .1850), (0, .1850)], 'rubber', (0, 0, 0), (0, 0, -1))
        # sensor connector, its lead dropping into the same clamp
        sensor.cylinder((-.020, .030, -.142), (-.038, .056, -.142), .0072, 'alloy', None, .001)
        sensor.cable([(-.036, .053, -.142), (-.058, .070, -.146), (-.100, .062, -.158), (-.158, .042, -.166), (-.235, .040, -.160), (-.300, .036, -.138)], .0036, 'rubber', 7)
    out.append(sensor.done(outward=False))
    feeders = Body('joint_fixed__feeders')
    for k in range(3):
        a = math.radians(90 + 120 * k)
        y, x = .0098 * math.sin(a), .0098 * math.cos(a)
        lane = (.021, .0, -.021)[k]
        feeders.cable([(x, y, -.178), (x * .9 - .002, y * .9, -.196), (-.030, y * .6 + lane * .3, -.2130), (-.085, lane * .8, -.2140), (-.160, lane, -.1900),
                       (-.235, lane, -.1700), (-.292, lane, -.1500), (-.330, lane, -.1280)], .0088, 'cable', 10, 6)
    out.append(feeders.done(outward=False))
    clamp = Body('joint_fixed__clamp')
    if not FAR:
        clamp.block((-.176, .004, -.1845), (.014, .084, .030), 'graphite', .004)
        clamp.block((-.176, .034, -.158), (.012, .010, .040), 'alloy', .002)
        clamp.block((-.176, -.030, -.158), (.012, .010, .040), 'alloy', .002)
        clamp.screws((-.176, .004, -.1995), (0, 0, -1), .033, 2, .0042, phase=math.pi / 2)
        # where the harness goes through the boom's wall: a flange and a moulded grommet
        axis = Vector((.42, 0, -1)).normalized()
        clamp.turned([(0, -.004), (.050, -.004), (.050, .0025), (.047, .004), (.040, .004)], 'alloy', (-.302, .004, -.1445), (0, 0, -1))
        clamp.turned([(.041, .002), (.041, .008), (.036, .013), (.026, .014), (0, .012)], 'rubber', (-.302, .004, -.1445), axis)
        clamp.screws((-.302, .004, -.1485), (0, 0, -1), .0445, 6, .0034)
    out.append(clamp.done(outward=False))
    # the actuator's trunnion bracket: a bolted foot, a back wall and two arms
    fu, fv = J.FIXED_M
    half = J.EYE_HALF + .001
    foot = Body('joint_fixed__trunnion')
    foot.block((fu - .012, fv, .1475), (.150, .098, .016), 'anodised', 0)
    arms = []
    for w0, w1 in ((.150, J.EYE - half), (J.EYE + half, J.EYE + half + .012)):
        t = np.radians(np.linspace(78, -78, n(15, 6)))
        nose = np.column_stack((fu + .0245 * np.cos(t), fv + .0245 * np.sin(t)))
        arm = Body('arm')
        arm.prism(np.vstack((nose, [(fu - .066, fv - .036), (fu - .066, fv + .036)])), 'anodised', w0, w1)
        arms.append(arm.done())
    wall = Body('wall')
    wall.block((fu - .053, fv, (.150 + J.EYE + half + .012) / 2), (.026, .072, J.EYE + half + .012 - .150), 'anodised', 0)
    arms.append(wall.done())
    out.append(foot.done(bevel=.0028, join=arms))
    pins = Body('joint_fixed__trunnion_pin')
    top = J.EYE + half + .012
    pins.cylinder((fu, fv, .160), (fu, fv, top + .002), .0095, 'steel')
    castle_nut(pins, (fu, fv, top), (0, 0, 1), .0130, .013)
    for du in (-.070, -.012, .046):
        for dv in (-.038, .038):
            if not FAR:
                pins.screws((fu + du, fv + dv, .1555), (0, 0, 1), 0, 1, .0062)
    # both motors' leads enter on the trunnion's own axis from behind, where the actuator's swing moves nothing
    if not FAR:
        pins.turned([(0, -.002), (.026, -.002), (.026, .003), (.021, .005), (.014, .012), (0, .012)], 'rubber', (fu - .118, fv, .1445), (0, 0, 1))
        for dv in (.0065, -.0065):
            pins.cable([(fu - .118, fv + dv * .6, .152), (fu - .112, fv + dv, .178), (fu - .088, fv + dv, .1905), (fu - .060, fv + dv, .1885), (fu - .034, fv + dv, J.EYE)], .0042, 'rubber', 7, 5)
    out.append(pins.done(outward=False))
    return out


# ---------------------------------------------------------------- the tilt joint: nacelle side
def widths(front):
    """The nacelle's envelope along the thrust line: (s, half width, half height, exponent) as amvlab_tilt_joint lofts it."""
    base = ((G.HUB_FRONT if front else G.HUB_REAR) - .060) / M
    table = np.array([row for row in J.NACELLE if row[0] < base - .03] + [(base, .1415, .1415, 2.)])
    return base, lambda s: tuple(float(G.pchip(table[:, 0], table[:, k], s)) for k in (1, 2, 3))


def nacelle(front):
    name = 'nacelle_front' if front else 'nacelle_rear'
    base, at = widths(front)
    count = n(36, 20)
    out = []

    def ring(s, inset=0., scale=1.):
        hw, hh, e = at(s)
        return oval(hw * scale - inset, hh * scale - inset, e, count, s)

    # titanium yoke: two pocketed cheeks from the spindle to a bolted flange
    yoke = Body(name + '__yoke')
    if FAR:
        yoke.ring_loft([oval(J.COVER - .002, h, 5.5, 16, s) for s, h in ((-.070, .020), (-.045, .058), (0, .073), (.10, .088), (.134, .100))], 'titanium')
        out.append(yoke.done())
    else:
        flange = [(.1185, .955), (.1185, 1.), (.1290, 1.), (.1290, .955)]
        hw, hh = .0830, .0985
        yoke.ring_loft([oval(hw * k, hh * k, 4.6, 24, s) for s, k in flange], 'titanium')
        cheeks = []
        for side in (1, -1):
            t = np.radians(np.linspace(100, 260, 13))
            back = np.column_stack((.0660 * np.cos(t), .0660 * np.sin(t)))
            u = np.linspace(.004, .122, 5)
            v = np.interp(u, (0, .05, .09, .122), (.0655, .070, .080, .091))
            outline = np.vstack((np.column_stack((u, v))[::-1], back, np.column_stack((u, -v))))
            cheek = Body('cheek')
            z = sorted((side * .0570, side * (J.COVER - .0005)))
            cheek.prism(outline, 'titanium', *z)
            cheeks.append(cheek.done())
        tube = Body('tube')
        tube.cylinder((0, 0, -.0580), (0, 0, .0580), .0465, 'titanium')
        cheeks.append(tube.done())
        cuts = []
        for side in (1, -1):
            t = np.radians(np.linspace(48, -48, 9))
            web = [(.106, -.064), (.106, .064), *[(.0585 * math.cos(b), .0585 * math.sin(b)) for b in t]]
            pocket = Body('pocket')
            pocket.prism(web, 'titanium', *sorted((side * .0715, side * .10)))
            cuts.append(pocket.done(bevel=.004))
        out.append(yoke.done(bevel=.0020, join=cheeks, cuts=cuts))
        inside = Body(name + '__inside')
        for v in (.030, 0, -.030):          # the motor feeders out of the spindle's bore into the cowl
            inside.cable([(.030, v * .6, 0), (.062, v * .9, .010), (.092, v, .004), (.140, v, 0)], .0088, 'cable', 10, 5)
        inside.turned([(0, -.006), (.040, -.006), (.046, -.003), (.046, 0), (0, 0)], 'rubber', (.1185, 0, 0), (1, 0, 0))
        for v, w in ((.082, .048), (.082, -.048), (-.082, .048), (-.082, -.048), (.086, 0), (-.086, 0)):
            inside.screws((.1185, v, w), (-1, 0, 0), 0, 1, .0068)
        out.append(inside.done(outward=False))

    # the cowl: lip over the flange, cooling louvres, a split line with latches, a ring inlet behind the spinner
    split = .385 if front else .292
    slots = [(.205, .217), (.229, .241), (.253, .265)] if front else [(.196, .206), (.216, .226), (.236, .246)]
    cowl = Body(name + '__cowl')
    if FAR:
        cowl.ring_loft([ring(s) for s in (.132, .17, .22, .30, .40, .52, base - .006)] if front else
                       [ring(s) for s in (.132, .17, .22, .30, base - .006)], WHITE)
        out.append(cowl.done())
    else:
        s_rows = sorted({.1345, .142, .155, .17, .185, *[v for p in slots for v in p], *np.linspace(slots[-1][1] + .018, split - .012, 4 if front else 2),
                         split - .0018, split + .0018, *np.linspace(split + .014, base - .024, 6 if front else 4), base - .012, base - .006})
        rings = [ring(.1395, 0, .84), ring(.1330, .005), ring(.1322, .0022)] + [ring(s) for s in s_rows]
        lip = [(base - .0025, .1408), (base - .0008, .1396), (base - .0008, .1384), (base - .003, .1372), (base - .012, .1362), (base - .046, .1350)]
        rings += [oval(r, r, 2., count, s) for s, r in lip]
        first = 3
        holes = {(first + s_rows.index(a), (c0 + k) % count) for a, _ in slots for c0 in (-3, count // 2 - 3) for k in range(6)}
        vs = [[cowl.bm.verts.new(K.g2b(p)) for p in r] for r in rings]
        split_at = first + s_rows.index(split - .0018)
        paint, dark = cowl.slot(mat(WHITE)), cowl.slot(mat('void'))
        for i in range(len(rings) - 1):
            for j in range(count):
                if (i, j) in holes:
                    continue
                f = cowl.bm.faces.new([vs[i][j], vs[i + 1][j], vs[i + 1][(j + 1) % count], vs[i][(j + 1) % count]])
                f.material_index = dark if i in (0, split_at) or i >= len(rings) - 3 else paint
        for ring_ in (vs[0], vs[-1]):
            f = cowl.bm.faces.new(ring_)
            f.material_index = dark
        # louvre boxes: walls down to a dark floor, a turned vane in each
        for a, b in slots:
            for c0 in (-3, count // 2 - 3):
                i = first + s_rows.index(a)
                cols = [(c0 + k) % count for k in range(7)]
                rim = [vs[i][c] for c in cols] + [vs[i + 1][c] for c in cols[::-1]]
                deep = []
                for v in rim:
                    p = Vector((v.co.x, v.co.z, -v.co.y))
                    radial = Vector((0, p.y, p.z)).normalized()
                    deep.append(cowl.bm.verts.new(K.g2b(p - radial * .013)))
                for k in range(len(rim)):
                    f = cowl.bm.faces.new([rim[k], rim[(k + 1) % len(rim)], deep[(k + 1) % len(rim)], deep[k]])
                    f.material_index = paint
                f = cowl.bm.faces.new(deep)
                f.material_index = dark
        out.append(cowl.done(outward=True, sharp=42))
        trim = Body(name + '__trim')
        for a in np.radians((38, 142, 218, 322)):       # quarter-turn latches across the split line
            hw, hh, e = at(split)
            p = Vector((split, hh * math.copysign(abs(math.sin(a)) ** (2 / e), math.sin(a)), hw * math.copysign(abs(math.cos(a)) ** (2 / e), math.cos(a))))
            out_ = Vector((0, p.y / hh ** 2, p.z / hw ** 2)).normalized()
            across = Vector((1, 0, 0)).cross(out_)
            trim.box(p + out_ * .0002, (.036, .0026, .013), mat('alloy'), .0008, (Vector((1, 0, 0)), out_, across))
            trim.turned([(0, 0), (.0040, 0), (.0040, .0022), (0, .0022)], 'steel', p + Vector((.010, 0, 0)) + out_ * .0008, out_)
        # stator ribs across the ring inlet
        for k in range(9):
            a = 2 * math.pi * k / 9
            d = Vector((0, math.sin(a), math.cos(a)))
            trim.box(Vector((base - .030, 0, 0)) + d * .122, (.020, .032, .0022), mat('graphite'), 0, (Vector((1, 0, 0)), d, Vector((1, 0, 0)).cross(d)))
        trim.turned([(.108, 0), (.108, .046)], 'graphite', (base - .046, 0, 0), (1, 0, 0))
        out.append(trim.done(outward=False))

    # the hollow spindle, its thrust washers, the crank horn and the pin the actuator turns it by
    spindle = Body(name + '__spindle')
    spindle.cylinder((0, 0, J.SPINDLE[0] if FAR else -.130), (0, 0, J.SPINDLE[1]), .030, 'steel', None, .0015)
    for side in (1, -1):
        spindle.cylinder((0, 0, side * J.COVER), (0, 0, side * (J.LUG[0] - .0006)), .046, 'bearing')
    if not FAR:
        spindle.turned([(.030, LUG1 + .0030), (.0385, LUG1 + .0030), (.0385, .1495), (.030, .1495)], 'alloy', (0, 0, 0), (0, 0, 1))
    castle_nut(spindle, (0, 0, J.HORN[1]), (0, 0, 1), .0330, .0190)
    hu, hv = J.horn_at(90)
    spindle.cylinder((hu, hv, J.HORN[0] - .004), (hu, hv, J.EYE + J.EYE_HALF + .008), .0105, 'steel')
    if not FAR:
        spindle.turned([(0, 0), (.0165, 0), (.0165, .0035), (.0145, .0045), (0, .0045)], 'steel', (hu, hv, J.HORN[0]), (0, 0, -1), 6)
        spindle.turned([(.0105, J.HORN[1]), (.0150, J.HORN[1]), (.0135, J.EYE - J.EYE_HALF), (.0105, J.EYE - J.EYE_HALF)], 'alloy', (hu, hv, 0), (0, 0, 1))
    castle_nut(spindle, (hu, hv, J.EYE + J.EYE_HALF + .001), (0, 0, 1), .0140, .0135)
    out.append(spindle.done(outward=False))
    horn = Body(name + '__horn')
    outline = J.horn_outline()
    horn.prism(outline[::3] if FAR else outline[::2], 'anodised', *J.HORN)
    cuts = []
    if not FAR:
        d = np.array([hu, hv]) / J.HORN_M
        side = np.array([-d[1], d[0]])
        web = []
        for k, (a, b) in enumerate(((.058, -.0215), (.058, .0215))):
            web.append(d * a + side * b)
        t = np.radians(np.linspace(70, -70, 9))
        web += [d * (.1345 + .0105 * math.cos(b) - .010) + side * (.0125 * math.sin(b)) for b in t]
        for z in (sorted((J.HORN[1] - .0045, J.HORN[1] + .01)), sorted((J.HORN[0] + .0045, J.HORN[0] - .01))):
            pocket = Body('pocket')
            pocket.prism(web, 'anodised', *z)
            cuts.append(pocket.done(bevel=.003))
    out.append(horn.done(bevel=.0018, cuts=cuts))
    return out


# ---------------------------------------------------------------- the actuator
def ema_body():
    """Trunnion eye, gearbox, two motors on one ball screw, screw tube with its rod wiper. Local +Y toward the rod."""
    out = []
    t0, t1 = J.TUBE
    z = J.EYE_HALF
    if FAR:
        b = Body('ema_body__body')
        b.cylinder((0, .02, 0), (0, t1, 0), .026, 'graphite')
        b.block((0, .092, 0), (.150, .062, .050), 'anodised')
        for x in (.0485, -.0485):
            b.cylinder((x, .12, 0), (x, .26, 0), .026, 'graphite')
        return [b.done(outward=False)]
    housing = Body('ema_body__housing')
    housing.block((0, .0915, 0), (.154, .056, .054), 'anodised', 0)
    eye = Body('eye')
    a = np.radians(np.linspace(180, 360, 13))
    outline = [(.0225 * math.cos(t), .0225 * math.sin(t)) for t in a] + [(.0265, .038), (.0300, .066), (-.0300, .066), (-.0265, .038)]
    eye.prism(outline, 'anodised', -z, z)
    bore = Body('bore')
    bore.cylinder((0, 0, -.03), (0, 0, .03), .0165, 'bearing')
    out.append(housing.done(bevel=.0070, segments=2, join=[eye.done()], cuts=[bore.done()]))
    b = Body('ema_body__drive')
    for side in (1, -1):
        b.turned([(.0165, z - .003), (.0160, z - .0006), (.0135, z - .0002), (.0098, z - .0002)], 'bearing', (0, 0, 0), (0, 0, side))
        # gearbox cover: a raised plate, its screws, a name plate's place left clean
        b.block((0, .0915, side * .0278), (.128, .040, .0030), 'alloy', 0)
        for x in (-.055, .055):
            for y in (.0765, .1065):
                b.screws((x, y, side * .0292), (0, 0, side), 0, 1, .0030)
    # parting flange, then the screw tube and the wiper the rod runs through
    b.turned([(.0370, .1185), (.0370, .1275), (.0280, .1290), (.0262, .1330), (.0262, t1 - .030),
              (.0300, t1 - .025), (.0300, t1 - .006), (.0288, t1 - .004), (.0215, t1 - .002)], 'graphite', (0, 0, 0), (0, 1, 0), 36)
    b.turned([(.0222, t1 - .0025), (.0205, t1 + .0030), (.0165, t1 + .0045), (J.ROD_RADIUS + .0004, t1 + .0045), (J.ROD_RADIUS + .0004, t1 - .02)], 'rubber', (0, 0, 0), (0, 1, 0))
    b.screws((0, .1280, 0), (0, 1, 0), .0318, 6, .0034, phase=math.pi / 6)
    b.turned([(.0264, .300), (.0268, .3005), (.0268, .3125), (.0264, .313)], 'marking', (0, 0, 0), (0, 1, 0))
    for x in (.0505, -.0505):
        side = 1 if x > 0 else -1
        b.turned([(.0270, .1185), (.0270, .1305), (.0250, .1310), (.0250, .1360)], 'alloy', (x, 0, 0), (0, 1, 0))
        fins = [(.0250, .1360)]
        for k in range(4):
            y = .1400 + .0205 * k
            fins += [(.0232, y), (.0232, y + .0080), (.0262, y + .0085), (.0262, y + .0200)]
        fins += [(.0250, .2300), (.0230, .2345), (0, .2345)]
        b.turned(fins, 'graphite', (x, 0, 0), (0, 1, 0))
        b.screws((x, .2345, 0), (0, 1, 0), .0165, 4, .0030, phase=math.pi / 4)
        # connector on the gearbox end, lead round to the trunnion axis
        b.cylinder((x * 1.12, .066, 0), (x * 1.12, .047, 0), .0086, 'alloy', None, .0012)
        b.cable([(x * 1.12, .050, 0), (x * 1.10, .030, .001), (x * .80, .006, .0), (side * .036, -.018, 0), (side * .0065, -.0345, 0)], .0042, 'rubber', 7, 5)
    out.append(b.done(outward=False))
    return out


def ema_rod():
    r = J.ROD_RADIUS
    z = J.EYE_HALF
    if FAR:
        b = Body('ema_rod__rod')
        b.cylinder((0, 0, 0), (0, J.ROD_LENGTH, 0), r, 'chrome')
        b.cylinder((0, 0, -z), (0, 0, z), .020, 'steel')
        return [b.done(outward=False)]
    out = []
    end = Body('ema_rod__end')
    ring = [(.0215 * math.sin(t), -.0215 * math.cos(t)) for t in np.radians(np.linspace(-140, 140, 17))]
    end.prism([*ring, (.0118, .030), (.0118, .046), (-.0118, .046), (-.0118, .030)], 'steel', -z + .001, z - .001)
    bore = Body('bore')
    bore.cylinder((0, 0, -.03), (0, 0, .03), .0150, 'bearing')
    out.append(end.done(bevel=.0018, cuts=[bore.done()]))
    b = Body('ema_rod__rod')
    for side in (1, -1):
        b.turned([(.0150, z - .003), (.0146, z - .0006), (.0130, z), (.0108, z)], 'bearing', (0, 0, 0), (0, 0, side))
    b.turned([(0, .044), (.0195, .044), (.0195, .0555), (.0180, .0570), (0, .0570)], 'steel', (0, 0, 0), (0, 1, 0), 6)
    b.turned([(0, .0570), (r - .001, .0570), (r, .0580), (r, J.ROD_LENGTH - .001), (r - .001, J.ROD_LENGTH), (0, J.ROD_LENGTH)], 'chrome', (0, 0, 0), (0, 1, 0))
    out.append(b.done(outward=False))
    return out


# ---------------------------------------------------------------- spinner and hub
SPINNER_BASE = -.060 / M           # behind the blade plane
SPINNER_LENGTH = .150 / M
SPINNER_RADIUS = .1300             # inside the cowl's lip: the ring between them is the motor's cooling inlet


def spinner_radius(x):
    t = (x - SPINNER_BASE) / SPINNER_LENGTH
    return SPINNER_RADIUS * math.sqrt(max(1 - max(t, 0) ** 2.1, 0))


def hub():
    out = []
    xs = [SPINNER_BASE + SPINNER_LENGTH * math.sin(a) for a in np.linspace(0, math.pi / 2, n(11, 8))]
    outer = [(spinner_radius(x), x) for x in xs]
    spinner = Body('hub__spinner')
    if FAR:
        spinner.turned([(0, SPINNER_BASE), *outer], 'spinner', (0, 0, 0), (1, 0, 0))
        return [spinner.done(outward=False)]
    inner = [(spinner_radius(x) - .0042, x) for x in np.linspace(SPINNER_BASE, .100, 5)] + [(0, .101)]
    spinner.revolve([*outer, *inner[::-1]], mat('spinner'), (0, 0, 0), (1, 0, 0), seg=36, close=True)
    cuts = []
    blades = [Vector((0, math.cos(2 * math.pi * k / G.BLADES), math.sin(2 * math.pi * k / G.BLADES))) for k in range(G.BLADES)]
    shank = G.SHANK / M
    for d in blades:
        hole = Body('hole')
        hole.cylinder(d * .06, d * .20, shank + .0065, 'void', 18)
        cuts.append(hole.done())
    out.append(spinner.done(bevel=.0012, cuts=cuts, segments=1, sharp=50))
    core = Body('hub__core')
    # back plate on the motor's shaft flange
    core.turned([(.040, SPINNER_BASE - .004), (.1180, SPINNER_BASE - .004), (.1262, SPINNER_BASE - .0015), (.1262, SPINNER_BASE + .004), (.050, SPINNER_BASE + .008)],
                'graphite', (0, 0, 0), (1, 0, 0))
    core.turned([(.050, SPINNER_BASE), (.050, -.050), (.074, -.044), (.074, .044), (.030, .052), (.026, .085), (0, .085)],
                'anodised', (0, 0, 0), (1, 0, 0))
    for d in blades:
        core.turned([(.0500, .060), (.0500, .0905), (.0480, .0925), (.0400, .0930), (.0400, .1022), (shank + .0008, .1022), (shank + .0008, .094), (0, .094)],
                    'steel', (0, 0, 0), d, 18)
    for k in range(10):
        a = 2 * math.pi * (k + .5) / 10
        d = Vector((0, math.cos(a), math.sin(a)))
        r = spinner_radius(SPINNER_BASE + .012)
        core.turned([(.0052, -.001), (.0052, .0005), (.0030, .0006), (0, -.0006)], 'steel', Vector((SPINNER_BASE + .012, 0, 0)) + d * r, d)
    out.append(core.done(outward=False))
    return out


# ---------------------------------------------------------------- landing gear
def well(x0, cy, z0, radius, tyre_half, room=0.):
    """The wheel's room in its fairing, about 12 mm round the tyre and open to the ground."""
    clear, half = radius + .014 + room, tyre_half + .012 + room
    a = np.radians(np.linspace(0, 180, 25))
    drum = Body('well')
    drum.prism([(clear * math.cos(t), clear * math.sin(t)) for t in a] + [(-clear * .97, -radius), (clear * .97, -radius)],
               'void', -half, half, at=(x0, cy, z0))
    return drum.done()


def spat(name, x0, cy, z0, radius, tyre_half, table, sill, key=NAVY):
    """A moulded wheel fairing: a teardrop shell with a dark well that leaves about 12 mm round the tyre, closed under."""
    body = Body(name + '__spat')
    rings = []
    count = n(32, 16)
    knots = np.array(table[::-1])
    along = np.cumsum(np.concatenate(([0], np.linalg.norm(np.diff(knots, axis=0), axis=1))))
    fine = np.linspace(0, along[-1], n(21, 9))
    for dx, hw, top, bottom in np.column_stack([G.pchip(along, knots[:, k], fine) for k in range(4)]):
        mid = bottom + (top - bottom) * .46
        ring = []
        for t in np.linspace(0, 2 * math.pi, count, endpoint=False):
            c, s = math.cos(t), math.sin(t)
            e = 2 / 2.7
            y = mid + (top - mid if s >= 0 else mid - bottom) * math.copysign(abs(s) ** e, s)
            ring.append((x0 + dx, y, z0 + hw * math.copysign(abs(c) ** e, c)))
        rings.append(ring)
    body.ring_loft(rings, key)
    if FAR:
        return [body.done()]
    out = [body.done(bevel=.0035, cuts=[well(x0, cy, z0, radius, tyre_half)], sharp=45)]
    trim = Body(name + '__trim')
    for side in (1, -1):              # access plate over the axle's end, following the shell
        hw = np.interp(0, [row[0] for row in table][::-1], [row[1] for row in table][::-1])
        at = Vector((x0, cy + .015, z0 + side * hw))
        trim.turned([(0, -.006), (.036, -.006), (.036, .0012), (.034, .0020), (0, .0020)], key, at, (0, 0, side))
        trim.screws(at + Vector((0, 0, side * .0020)), (0, 0, side), .027, 3, .0034, phase=.5)
    out.append(trim.done(outward=False))
    return out


def wheel(name, centre, radius, half, inboard):
    """Tyre with three grooves on a rim with four bolts; the brake disc on the `inboard` side. The well leaves 12 mm beside
    the wheel and hides everything within .45 of its radius, so the web is plain there. Four painted slip marks run over the
    bead on either side: they show the wheel turning under its fairing."""
    out = []
    tyre = Body(name + '__tyre')
    r = radius
    crown = []
    if FAR:
        crown = [(r * .60, -half * .7), (r * .84, -half), (r * .96, -half * .8), (r, 0), (r * .96, half * .8), (r * .84, half), (r * .60, half * .7)]
    else:
        def tread(w):
            return r - (abs(w) / half) ** 2.4 * r * .075
        crown = [(r * .615, -half * .66), (r * .68, -half * .89), (r * .82, -half), (r * .885, -half * .95)]
        for w in (-.74,):
            crown += [(tread(w * half), w * half)]
        for groove in (-.46, 0, .46):
            g = groove * half
            crown += [(tread(g), g - .0035), (tread(g) - .0065, g), (tread(g), g + .0035)]
        for w in (.74,):
            crown += [(tread(w * half), w * half)]
        crown += [(r * .885, half * .95), (r * .82, half), (r * .68, half * .89), (r * .615, half * .66)]
    tyre.turned(crown, 'tyre', centre, (0, 0, 1), n(28, 14))
    out.append(tyre.done(outward=False, sharp=40))
    rim = Body(name + '__rim')
    if FAR:
        rim.cylinder(Vector(centre) - Vector((0, 0, half * .55)), Vector(centre) + Vector((0, 0, half * .55)), r * .62, 'alloy')
        return [*out, rim.done(outward=False)]
    for side in (1, -1):
        rim.turned([(r * .650, half * .74), (r * .640, half * .78), (r * .600, half * .74), (r * .545, half * .30)], 'alloy', centre, (0, 0, side), 24)
        rim.turned([(r * .565, half * .30), (0, half * .30)], 'alloy', centre, (0, 0, side), 12)
    s = -1 if inboard < 0 else 1
    rim.screws(Vector(centre) - Vector((0, 0, s * half * .30)), (0, 0, -s), r * .43, 4, .0060)
    rim.turned([(r * .545, half * .82), (r * .545, half * 1.0), (r * .30, half * 1.0)], 'steel', centre, (0, 0, s), 24)
    out.append(rim.done(outward=False, sharp=40))
    marks = Body(name + '__marks')
    across = [(r * .605, half * .755), (r * .640, half * .800), (r * .682, half * .915), (r * .790, half * 1.005)]
    for side in (1, -1):
        for k in range(4):
            fan = [math.radians(90 * k - 90) + side * a for a in (-.062, .062)]        # one straight down as drawn
            marks.grid([[tuple(Vector(centre) + Vector((q * math.cos(a), q * math.sin(a), side * h))) for a in fan] for q, h in across], mat('marking'))
    out.append(marks.done(outward=False))
    return out


def strut_ring(centre, chord, thick, frame, count):
    """A streamlined section (chord along `frame`[0], thickness along [1])."""
    a, b = (np.asarray(v, float) for v in frame)
    foil = G.naca(0., thick / chord, count // 2 + 1)[:-1]
    return [np.asarray(centre, float) + a * (.36 - p[0]) * chord + b * p[1] * chord for p in foil]


def gear_main():
    cx, cy, cz, r = (v / M for v in G.MAIN_WHEEL)
    part = (lambda piece: 'gear_main') if FAR else 'gear_main_{}'.format
    table = [(.440, .0060, .262, .250), (.425, .0260, .312, .212), (.392, .0500, .362, .180), (.340, .0720, .412, .155), (.260, .0950, .462, .136), (.150, .1130, .499, .125),
             (.040, .1200, .511, .122), (-.080, .1190, .504, .124), (-.200, .1080, .474, .134), (-.320, .0860, .428, .153), (-.430, .0580, .377, .180), (-.530, .0310, .331, .210), (-.600, .0120, .298, .236),
             (-.622, .0040, .272, .264)]
    out = spat(part('piston'), cx, cy, cz, r, .064, table, 0)
    out += wheel(part('wheel'), (cx, cy, cz), r, .064, -1)
    # the leg: one curved composite spring, spreading into the fuselage at its root and into the spat at its foot
    leg = Body(part('leg') + '__leg')
    path = np.array(K.spline([(cx + .125, .604, .260), (cx + .118, .596, .460), (cx + .080, .568, .720), (cx + .022, .508, 1.080), (cx + .005, .415, cz - .020)], n(4, 3)), float)
    length = np.concatenate(([0], np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))))
    rows = []
    begin = float(np.interp(.545, path[:, 2], length))          # where the path comes out of the fuselage
    for i, p in enumerate(path):
        t = path[min(i + 1, len(path) - 1)] - path[max(i - 1, 0)]
        t /= np.linalg.norm(t)
        k = (length[i] - begin) / (length[-1] - begin)
        root = np.clip(1 - (length[i] - begin) / .115, 0, 1.) ** 2
        foot = np.clip(1 - (length[-1] - .060 - length[i]) / .100, 0, 1.) ** 2
        chord = (.56 - .18 * np.clip(k, 0, 1)) * (1 + .06 * root - .12 * foot)
        thick = (.088 - .024 * np.clip(k, 0, 1)) * (1 + .75 * root + .25 * foot)
        rows.append(strut_ring(p, chord, thick, ((1, 0, 0), np.cross([1., 0, 0], t)), n(32, 14)))
    leg.ring_loft(rows, NAVY)
    out.append(leg.done(cuts=[] if FAR else [well(cx, cy, cz, r, .064, .004)]))        # its foot ends in the fairing's wall
    if not FAR:
        # a non-slip step pad on the upper face, for boarding
        pad = Body(part('leg') + '__step')
        grid = []
        picked = [i for i in range(len(path)) if begin + .17 < length[i] < begin + .50]
        for i in picked:
            ring = np.asarray(rows[i])
            centre = ring.mean(axis=0)
            up = [q for q in ring if (q - centre)[1] > 0]
            up = sorted(up, key=lambda q: -q[0])
            xs = np.linspace(cx + .125, cx - .085, 9)
            ys = np.interp(-xs, [-q[0] for q in up], [q[1] for q in up])
            zs = np.interp(-xs, [-q[0] for q in up], [q[2] for q in up])
            grid.append([(x, y + .0022, z) for x, y, z in zip(xs, ys, zs)])
        pad.grid(grid, mat('rubber'))
        out.append(pad.done(outward=False))
        if pad_normal(out[-1]) < 0:
            flip(out[-1])
    return out


def pad_normal(ob):
    return sum(p.normal.z * p.area for p in ob.data.polygons)


def flip(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()
    shade(ob)


def gear_nose():
    cx, cy, _, r = (v / M for v in G.NOSE_WHEEL)
    name = 'gear_nose'
    table = [(.332, .0060, .212, .200), (.320, .0220, .252, .172), (.294, .0400, .290, .148), (.248, .0590, .328, .128), (.180, .0780, .362, .112), (.095, .0910, .386, .103),
             (0, .0960, .393, .100), (-.100, .0920, .386, .104), (-.200, .0770, .358, .117), (-.290, .0570, .321, .137), (-.370, .0340, .282, .160), (-.430, .0130, .243, .190), (-.450, .0040, .221, .211)]
    part = (lambda piece: name) if FAR else 'gear_nose_{}'.format
    out = spat(part('piston'), cx, cy, 0, r, .050, table, 0)
    out += wheel(part('wheel'), (cx, cy, 0), r, .050, 1)
    belly = float(G.section(cx * M)[0]) / M
    strut = Body(part('piston') + '__strut')
    strut.cylinder((cx, .360, 0), (cx, belly + .06, 0), .0270, 'chrome')
    if not FAR:
        # crown fitting on the spat, steering collar and gland under the belly, torque links behind
        strut.turned([(.0560, .366), (.0560, .3930), (.0500, .3980), (.0380, .4010), (.0340, .4080), (.0275, .4085)], 'anodised', (cx, 0, 0), (0, 1, 0))
        gland = Body(name + '__gland')
        gland.turned([(.0275, belly - .032), (.0400, belly - .032), (.0440, belly - .029), (.0440, belly - .012), (.0560, belly - .008), (.0600, belly + .040)], 'anodised', (cx, 0, 0), (0, 1, 0))
        gland.screws((cx, belly - .032, 0), (0, -1, 0), .0355, 6, .0036)
        elbow = Vector((cx - .108, (belly + .384) / 2 + .002, 0))
        upper, lower = Body(part('link_upper') + '__link'), Body(part('link_lower') + '__link')
        for y, spread, link in ((belly - .020, .020, upper), (.3985, .020, lower)):
            for s in (-1, 1):
                link.cylinder((cx - .040, y, s * spread), elbow + Vector((0, 0, s * .010)), .0062, 'alloy')
            link.cylinder((cx - .040, y, -spread - .008), (cx - .040, y, spread + .008), .0072, 'steel', None, .001)
        upper.cylinder(elbow - Vector((0, 0, .020)), elbow + Vector((0, 0, .020)), .0072, 'steel', None, .001)
        out += [body.done(outward=False) for body in (gland, upper, lower)]
    out.append(strut.done(outward=False))
    if not FAR:
        boot = Body(name + '__boot')          # the moulded collar where the strut leaves the belly
        rows = []
        for y, k in ((belly + .050, 1.42), (belly + .016, 1.30), (belly - .001, 1.14), (belly - .0085, 1.02), (belly - .0100, .94), (belly + .010, .90)):
            rows.append([(cx - .012 + .118 * k * math.copysign(abs(math.cos(t)) ** .9, math.cos(t)) * (1.22 if math.cos(t) < 0 else 1), y + .018 * max(0, math.cos(t)) * 0,
                          .066 * k * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 40, endpoint=False)])
        boot.ring_loft(rows, NAVY, (False, False))
        out.append(boot.done())
        floor = Body(name + '__boot_floor')
        floor.prism([(cx - .012 + .110 * math.cos(t) * (1.22 if math.cos(t) < 0 else 1), .061 * math.sin(t)) for t in np.linspace(0, 2 * math.pi, 28, endpoint=False)],
                    'void', belly - .004, belly + .004, axes=((1, 0, 0), (0, 0, 1), (0, 1, 0)))
        out.append(floor.done())
    return out


# ---------------------------------------------------------------- small exterior equipment
def on_skin(x, y, side=1):
    """Fuselage skin point (metres) at scene units x, y on one side, with its normal."""
    z = float(G.skin_z(x, y))
    e = 2e-3
    dx = (float(G.skin_z(x + e, y)) - float(G.skin_z(x - e, y))) / (2 * e)
    dy = (float(G.skin_z(x, y + e)) - float(G.skin_z(x, y - e))) / (2 * e)
    normal = Vector((-dx, -dy, 1.)).normalized()
    return Vector((x / M, y / M, side * z / M)), Vector((normal.x, normal.y, side * normal.z))


def plate(body, x0, x1, y0, y1, corner, lift, key, side=1, rows=8, thick=.003):
    """A rounded plate laid on the fuselage's side, following its curve. Scene units; `lift` and `thick` in metres."""
    cx, cy, hx, hy = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2
    outline = []
    for sx, sy, a0 in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        for a in np.radians(np.linspace(a0, a0 + 90, 5)):
            outline.append((sx * (hx - corner) + corner * math.cos(a), sy * (hy - corner) + corner * math.sin(a)))
    rings = []
    for scale, up in ((1., lift - thick), (1., lift - .0006), (1 - .0004 / M / min(hx, hy), lift), (.45, lift)):
        ring = []
        for dx, dy in outline:
            p, normal = on_skin(cx + dx * scale, cy + dy * scale, side)
            ring.append(p + normal * up)
        rings.append(ring)
    if side > 0:
        rings = [ring[::-1] for ring in rings]
    body.ring_loft(rings, key, (False, True))


def blade_aerial(body, x, side, height, chord, key):
    """A swept blade aerial on a base plate: `side` +1 on the crown, -1 under the belly."""
    foot = float(G.section(x)[1 if side > 0 else 0]) / M
    x = x / M
    rows = []
    for k, c in ((-.10, 1.), (0, 1.), (.5, .80), (.92, .60), (1., .46)):
        rows.append(strut_ring((x - .38 * height * max(k, 0), foot + side * height * k, 0), chord * c, chord * c * .15, ((1, 0, 0), (0, 0, 1)), n(26, 12)))
    body.ring_loft(rows, key)


def details():
    """Beacons, aerials, air data probes, drain masts, static dischargers, tail light."""
    out = []
    aerials = Body('details__aerials')
    blade_aerial(aerials, -1.44, 1, .165, .19, WHITE)
    out.append(aerials.done())
    belly = Body('details__aerials_belly')
    blade_aerial(belly, -.130, -1, .150, .19, NAVY)
    blade_aerial(belly, .560, -1, .070, .11, NAVY)
    out.append(belly.done())
    lamps = Body('details__beacons')
    for x, side in ((-1.205, 1), (.700, -1)):
        foot = float(G.section(x)[1 if side > 0 else 0]) / M
        tilt = (float(G.section(x + .02)[1 if side > 0 else 0]) - float(G.section(x - .02)[1 if side > 0 else 0])) / .04
        axis = Vector((-tilt * side, 1, 0)).normalized() * side
        at = Vector((x / M, foot, 0)) - axis * .004
        lamps.turned([(0, 0), (.046, 0), (.046, .010), (.043, .0125), (.037, .0125)], 'alloy', at, axis)
        lamps.turned([(.0365, .010), (.0365, .024), (.0340, .036), (.0270, .046), (.0150, .0525), (0, .0545)], 'lamp_red', at, axis)
    # the tail light in the cone's tip
    tail = Vector((G.TAIL_X / M, 1.0545 / M, 0))
    lamps.turned([(.0230, -.006), (.0250, .0), (.0245, .0035), (.0200, .0045)], 'alloy', tail + Vector((.030, 0, 0)), (-1, 0, 0))
    lamps.turned([(.0205, 0), (.0195, .010), (.0150, .019), (.0080, .0235), (0, .0250)], 'lamp_white', tail + Vector((.030, 0, 0)), (-1, 0, 0))
    out.append(lamps.done(outward=False))
    if FAR:
        return out
    small = Body('details__small')
    for side in (1, -1):                      # heated air data probes, one either side of the nose
        p, normal = on_skin(2.300, .570, side)
        small.turned([(0, -.004), (.030, -.004), (.030, .0010), (.028, .0022), (0, .0022)], 'alloy', p, normal)
        small.screws(p + normal * .0022, normal, .0235, 4, .0030)
        arm = p + normal * .058 + Vector((.020, -.004, 0))
        small.tube(K.spline([p - normal * .002, p + normal * .030 + Vector((.004, -.001, 0)), arm + Vector((.012, 0, 0)), arm + Vector((.060, 0, 0)), arm + Vector((.165, 0, 0))], 3),
                   [.0110] * 3 + [.0095] * 3 + [.0080] * 3 + [.0072] * 4, mat('steel'), seg=9)
        small.cylinder(arm + Vector((.165, 0, 0)), arm + Vector((.1655, 0, 0)), .0040, 'void')
        # static port: a bare disc flush in the skin
        q, m = on_skin(-.700, .930, side)
        small.turned([(0, -.002), (.017, -.002), (.017, .0004), (0, .0005)], 'alloy', q, m)
        small.turned([(0, 0), (.0026, 0), (.0026, .0007), (0, .0007)], 'void', q, m)
    for x, z in ((.385, .020), (.350, -.028)):     # drain masts
        foot = float(G.section(x)[0]) / M
        small.cylinder((x / M, foot + .012, z / M), (x / M - .018, foot - .052, z / M), .0062, 'alloy')
    # static dischargers on the trailing edges of the wing tips
    for side in (1, -1):
        for z in (3.180, 3.270, 3.360):
            p = np.asarray(G.Wing.place(z, [[1., 0.]])[0]) * [1, 1, side] / M
            small.tube([p + [.010, .001, 0], p + [-.022, .001, 0], p + [-.110, -.002, 0]], [.0035, .0030, .0016], mat('graphite'), seg=6)
    # hatch fasteners, flush quarter turns
    for (x0, x1, z0, z1) in G.BELLY_HATCHES:
        for side in ((1, -1) if z0 > 0 else (1,)):
            for x in np.linspace(x0 + .016, x1 - .016, 4):
                for z in (z0 + .010, z1 - .010):
                    p, normal = under(x, side * z)
                    small.turned([(.0068, -.001), (.0068, .0005), (0, .0006)], 'alloy', p, normal, 6)
    for (x0, x1, y0, y1) in G.SIDE_HATCHES:
        for side in (1, -1):
            for x in np.linspace(x0 + .016, x1 - .016, 4):
                for y in (y0 + .010, y1 - .010):
                    p, normal = on_skin(x, y, side)
                    small.turned([(.0060, -.001), (.0060, .0005), (0, .0006)], 'alloy', p, normal, 6)
    # charge door's flush latch, port side
    x0, x1, y0, y1 = G.CHARGE_DOOR
    p, normal = on_skin((x0 + x1) / 2, y0 + .018, -1)
    small.turned([(0, -.001), (.016, -.001), (.016, .0010), (.0145, .0016), (0, .0016)], 'alloy', p, normal)
    # landing lamps: a bezel, a reflector and two LED clusters behind a flush glass
    x, z, r = G.LANDING_LIGHT
    for side in (1, -1):
        p, normal = under(x, side * z)
        k = r / M
        small.turned([(k * 1.10, -.003), (k * 1.10, .0012), (k * 1.04, .0020), (k * .98, .0012), (k * .97, -.003)], 'alloy', p, normal)
        small.turned([(k * .985, -.0002), (k * .60, -.0006), (0, -.0008)], 'lens', p, normal)
        for a in range(4):
            u, v, w = K.frame(normal)
            d = (u * math.cos(a * math.pi / 2 + .785) + v * math.sin(a * math.pi / 2 + .785)) * k * .46
            small.turned([(k * .30, -.0004), (k * .30, .0004), (0, .0006)], 'lamp_white', p + d, normal)
    out.append(small.done(outward=False))
    return out


def under(x, z):
    """Belly point (metres) at scene units x, z, with its normal."""
    yb, _, hw, yw, e = (float(v) for v in G.section(x))

    def y(x, z):
        yb, _, hw, yw, e = (float(v) for v in G.section(x))
        return yw - (yw - yb) * max(1 - (abs(z) / hw) ** e, 0) ** (1 / e)
    h = 2e-3
    normal = Vector(((y(x + h, z) - y(x - h, z)) / (2 * h), -1., (y(x, z + h) - y(x, z - h)) / (2 * h))).normalized()
    return Vector((x / M, y(x, z) / M, z / M)), normal


def door():
    """On the starboard plug door: a flush handle in its dished plate; on the body beside it: two hinge covers."""
    if FAR:
        return []
    out = []
    x0, x1, y0, y1 = G.DOOR
    handle = Body('door__handle')
    plate(handle, x0 + .030, x0 + .106, .556, .588, .0135, .0012, 'graphite')
    plate(handle, x0 + .036, x0 + .086, .561, .583, .0095, .0030, 'alloy', thick=.0045)
    plate(handle, x0 + .091, x0 + .101, .566, .578, .0045, .0022, 'alloy', thick=.0036)
    out.append(handle.done(outward=False))
    hinge = Body('hinge__covers')
    for y in (y0 + .115, y1 - .150):
        plate(hinge, x1 + .008, x1 + .032, y - .032, y + .032, .010, .0070, WHITE if y > .5 else NAVY, thick=.010)
    out.append(hinge.done(outward=False))
    return out


# ---------------------------------------------------------------- finishing and export
def paint_uv(ob):
    """Metric UVs for the paint's flake and peel maps: each face laid flat along the axis it faces."""
    me = ob.data
    layer = me.uv_layers.get('UVMap') or me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        normal = poly.normal
        k = max(range(3), key=lambda i: abs(normal[i]))
        u, v = [(1, 2), (0, 2), (0, 1)][k]
        for li in poly.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co
            layer.data[li].uv = (co[u], co[v]) if me.materials[poly.material_index].name.startswith('AMV') else (0., 0.)


def export(path):
    bpy.ops.export_scene.gltf(
        filepath=str(path), export_format='GLB', export_yup=True, export_apply=False, export_texcoords=True, export_normals=True,
        export_tangents=False, export_materials='EXPORT', export_vertex_color='NONE', export_attributes=False, export_extras=False,
        export_cameras=False, export_lights=False, export_animations=False, export_skins=False, export_morph=False,
        export_image_format='AUTO', export_draco_mesh_compression_enable=False, export_gpu_instances=False,
        export_shared_accessors=False, export_try_sparse_sk=False, check_existing=False)


MASTERS = {'joint_fixed': joint_fixed, 'nacelle_front': lambda: nacelle(True), 'nacelle_rear': lambda: nacelle(False), 'ema_body': ema_body,
           'ema_rod': ema_rod, 'hub': hub, 'gear_main': gear_main, 'gear_nose': gear_nose, 'details': details, 'door': door}


def volume(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    v = bm.calc_volume(signed=True)
    bm.free()
    return v


def build(far):
    global FAR
    FAR = far
    K.reset()
    total = 0
    for name, make in MASTERS.items():
        objects = make()
        for ob in objects:
            ob.data.validate()
            paint_uv(ob)
            bm = bmesh.new()
            bm.from_mesh(ob.data)
            bmesh.ops.triangulate(bm, faces=bm.faces)
            faces = len(bm.faces)
            bm.free()
            total += faces
            print(f"{'far ' if far else ''}{ob.name:32s} {faces:6d} triangles, volume {volume(ob) * 1e6:10.1f} cm3")
    print('total', total)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:]
    folder = Path(args[0])
    folder.mkdir(parents=True, exist_ok=True)
    build(True)
    export(folder / 'parts_far.glb')
    build(False)
    export(folder / 'parts.glb')
