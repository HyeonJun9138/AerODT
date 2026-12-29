"""The outside of the VoloCity in Blender: cabin shell and doors, rotor rim with its joints, motor pods, hub and pylon, fins,
skids, services and lights. Called by volocity_parts.py; laid out on volocity_airframe_geometry.py. Metres, x forward,
y up, z starboard."""
import math

import bmesh
import bpy
import numpy as np

import volocity_shapes as S
from volocity_shapes import G, K

BODY = "AeroDTExport_volocity"
DOORS = {1: "Ground_door_right", -1: "Ground_door_left"}
WORDMARK = (-1.33, -.61, 1.255, 1.365)           # x from, x to, y from, y to, on the black shell
POD_SEAM = .080                                  # the pod's lid lifts off above this height over the beam line


# ---- cabin shell -------------------------------------------------------------------------------------------------------
def shell(near=True):
    """Lower body, dark upper shell and glazing, cut for the doors, each with its inner face."""
    skin = G.cabin_skin(*((104, 88) if near else (44, 36)))
    if near:                                          # round corners stay round where the glass and the doors are cut
        doors = [lambda p, side=side, g=g: G.door_field(p, side, grow=g) for side in (1, -1) for g in (-G.DOOR_GAP, G.DOOR_GAP)]
        skin = G.refine(skin, [G.glass_field, *doors], .0018, 2)
    dark, white = G.split(skin, G.shell_field(skin.p))
    glass, black = G.split(dark, G.glass_field(dark.p))
    objects = []
    if not near:
        for finish, mesh in (("white", white), ("black", black), ("glass", glass)):
            objects.append(S.from_mesh(f"{BODY}__shell_{finish}", mesh, finish))
        return objects
    inner = G.refine(G.cabin_skin(64, 56), [G.glass_field, *[lambda p, side=side: G.door_field(p, side) for side in (1, -1)]], .003, 2)
    dark2, low2 = G.split(inner, G.shell_field(inner.p))
    _, frame2 = G.split(dark2, G.glass_field(dark2.p))
    cabin = lambda m: G.split(m, G.BULKHEAD_X - m.p[:, 0])[0]          # noqa: E731  nothing behind the bulkhead shows
    kick, low2 = G.split(low2, np.maximum(.684 - low2.p[:, 0], low2.p[:, 1] - .80))        # carpet up the sides of the nose
    pieces = [("white", white, "white", 0.), ("black", black, "black", 0.), ("glass", glass, "glass", 0.),
              ("panes", glass, "glass_in", -.004), ("lining", cabin(low2), "soft:liner", -.016), ("kick", kick, "soft:carpet", -.016),
              ("frames", cabin(frame2), "soft:frame", -.016)]
    for name, mesh, finish, depth in pieces:
        rest = mesh
        for side, node in DOORS.items():
            panel, _ = G.split(rest, G.door_field(rest.p, side, grow=-G.DOOR_GAP))
            _, rest = G.split(rest, G.door_field(rest.p, side, grow=G.DOOR_GAP))
            panel = panel.offset(depth).inward() if depth else panel
            objects.append(S.from_mesh(f"{node}__{name}", panel, finish))
        rest = rest.offset(depth).inward() if depth else rest
        objects.append(S.from_mesh(f"{BODY}__{name}", rest, finish))
    return [o for o in objects if o is not None]


def _outline3(side, grow, depth, count=48, between=14):
    """The door's outline on the skin. Its four straight sides are divided too: they follow the curve of the cabin's wall."""
    corner = G.door_outline(grow, count)[:-1].reshape(4, count // 4, 2)
    t = np.linspace(0, 1, between + 2)[1:-1, None]
    o = np.vstack([np.vstack((corner[k], corner[k][-1] + (corner[(k + 1) % 4][0] - corner[k][-1]) * t)) for k in range(4)])
    z = G.skin_z(o[:, 0], o[:, 1]) - depth
    return np.column_stack((o[:, 0], o[:, 1], side * z))


def door_edges(side):
    """The jamb of the opening with its seal, and the edge of the door with the return that closes on it."""
    middle = np.array([(G.DOOR[0] + G.DOOR[1]) / 2, (G.DOOR[2] + G.DOOR[3]) / 2])
    body, door = S.K.Part(f"{BODY}__jamb_{'right' if side > 0 else 'left'}"), S.K.Part(f"{DOORS[side]}__edge")

    def band(part, rows, finish, inward):
        rows = np.asarray(rows)
        n = np.column_stack((middle - rows[0][:, :2], np.zeros(len(rows[0]))))
        n *= 1 if inward else -1
        for a, b in zip(rows[:-1], rows[1:]):
            S._facing(part, np.stack((a, b)), finish, n)
    band(body, [_outline3(side, G.DOOR_GAP, d) for d in (0., .020)], "soft:frame", True)
    S.sheet(body, [_outline3(side, G.DOOR_GAP, .020), _outline3(side, -.014, .020)], "soft:frame", cv=True, face=(0, 0, side))
    band(body, [_outline3(side, -.014, d) for d in (.020, .050)], "soft:frame", True)
    # the padded trim round the opening closes the jamb toward the cabin
    S.sheet(body, [_outline3(side, g, d) for g, d in ((-.014, .050), (-.011, .0545), (-.003, .057), (.008, .0545), (.013, .047), (.015, .0165))],
            "soft:frame", cv=True, face=(0, 0, -side))
    ring = _outline3(side, -.004, .0165)
    S.tube_loop(body, ring, .0052, "soft:rubber", 6)
    band(door, [_outline3(side, -G.DOOR_GAP, d) for d in (0., .0175)], "soft:frame", False)
    # its own seal carrier: a padded rail round the inside, and a backing that closes the joint between skin and lining
    S.sheet(door, [_outline3(side, g, d) for g, d in ((-.0045, .003), (-.034, .0135))], "soft:frame", cv=True, face=(0, 0, -side))
    S.sheet(door, [_outline3(side, g, d) for g, d in ((-.0045, .0165), (-.019, .0175), (-.020, .031), (-.0235, .0345), (-.034, .0345), (-.0385, .031),
                                                      (-.040, .0155))], "soft:frame", cv=True, face=(0, 0, -side))
    return [S.done(body), S.done(door)]


def _patch(part, side, x, y, w, h, r, lift, finish, n=4, front=False, tail=False):
    """A thin plate lying on the skin: a rounded rectangle lifted off it, its edge closed."""
    q = S.rounded(w, h, r, n) + [x, y]
    at = (lambda p, d: S.side_point(p[:, 0], p[:, 1], side, d)[0]) if not (front or tail) else \
        (lambda p, d: S.tail_point(p[:, 0], p[:, 1], d, front=front)[0])
    rim = S.dense(q, .03)
    small = S.dense(S.inset(q, min(.0015, r * .4)), .03)[:len(rim)]
    small = rim + (np.array([x, y]) - rim) * min(.0015 / min(w, h) * 2, .2)
    del q
    rows = [at(rim, -.001), at(rim, lift * .6), at(small, lift)]
    centre = np.array([[x, y]])
    out = S.side_point([x], [y], side)[1][0] if not (front or tail) else S.tail_point([x], [y], 0., front=front)[1][0]
    S.sheet(part, rows, finish, cv=True, face=out)
    # the face, ring by ring toward its middle so that it follows the curve
    inner = [rows[-1]] + [at(centre + (small - centre) * k, lift) for k in (.6, .2)]
    S.sheet(part, inner, finish, cv=True, face=out)
    S.cap(part, inner[-1], finish, out)


def _skin_seam(part, side, outline, width=.004, tail=False, front=False):
    q = S.dense(outline, .025)
    p, n = S.tail_point(q[:, 0], q[:, 1], front=front) if tail or front else S.side_point(q[:, 0], q[:, 1], side)
    S.seam(part, p, n, width)


def _skin_screws(part, side, points, size=.011, tail=False):
    for a, b in points:
        p, n = S.tail_point([a], [b]) if tail else S.side_point([a], [b], side)
        S.revolve(part, [(size / 2, 0), (size / 2, .0010), (size * .36, .0016), (0, .0016)], "metal:alloy", p[0], n[0], 8)


def door_fittings(side):
    """A flush handle, and two hinge covers whose halves meet on the door's front edge."""
    door, body = K.Part(f"{DOORS[side]}__fittings"), K.Part(f"{BODY}__hinges_{'right' if side > 0 else 'left'}")
    x, y = -.165, .985
    _skin_seam(door, side, S.rounded(.178, .050, .024, 5) + [x, y], .0035)
    _patch(door, side, x - .052, y, .058, .034, .015, .0008, "soft:void")
    _patch(door, side, x + .020, y, .110, .030, .013, .0045, "metal:alloy")
    _patch(door, side, x + .135, y, .024, .024, .0118, .0030, "metal:steel", 5)
    for hy in (.845, 1.475):
        finish = "white" if hy < 1 else "black"
        for part, x0, x1 in ((door, G.DOOR[1] - .062, G.DOOR[1] - .0015), (body, G.DOOR[1] + .0015, G.DOOR[1] + .050)):
            u = np.linspace(0, 1, 7)
            v = np.linspace(-1, 1, 9)
            rows, under = [], []
            for a in u:
                away = a if part is body else 1 - a
                rise = .013 * math.sqrt(max(0., 1 - away ** 2.2))
                yy = hy + v * .055 * (1 - .25 * away ** 2)
                lift = rise * (1 - np.abs(v) ** 4) + (-.001 if finish == "white" else .0004)
                under.append(S.side_point(np.full(9, x0 + (x1 - x0) * a), yy, side, .0003)[0])
                rows.append(S.side_point(np.full(9, x0 + (x1 - x0) * a), yy, side, 0.)[0] + S.side_point(
                    np.full(9, x0 + (x1 - x0) * a), yy, side, 0.)[1] * lift[:, None])
            S.sheet(part, rows, finish, face=(0, 0, side))
            if finish == "black":                   # this one is bonded to glass: its foot stays outside and shows through
                S.sheet(part, under, "soft:void", face=(0, 0, -side))
            # the flat end each half shows the other
            edge = rows[-1] if part is door else rows[0]
            foot = edge - [0, 0, side * .016] if finish == "white" else under[-1] if part is door else under[0]
            S.sheet(part, [edge, foot], "soft:void", face=(1 if part is door else -1, 0, 0))
    return [S.done(door), S.done(body)]


def wordmark():
    """The name on the dark shell, cut from the built-in letters and laid on the skin."""
    x0, x1, y0, y1 = WORDMARK
    curve = bpy.data.curves.new("name", "FONT")
    curve.body, curve.size, curve.space_character, curve.offset, curve.resolution_u = "VOLOCITY", 1.0, 1.12, .012, 6
    ob = K.link(bpy.data.objects.new("name", curve))
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(ob)
    bm = bmesh.new()
    bm.from_mesh(me)
    co = np.array([v.co[:2] for v in bm.verts])
    lo, hi = co.min(0), co.max(0)
    wide, tall = hi - lo
    for v in bm.verts:
        v.co = ((v.co.x - lo[0]) / wide * (x1 - x0), (v.co.y - lo[1]) / tall * (y1 - y0), 0)
    for k, reach in ((0, x1 - x0), (1, y1 - y0)):
        for c in np.arange(.045, reach, .045):
            normal = (1, 0, 0) if k == 0 else (0, 1, 0)
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=1e-6,
                                   plane_co=[c * n for n in normal], plane_no=normal)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.verts.index_update()
    flat = np.array([v.co[:2] for v in bm.verts])
    tri = np.array([[v.index for v in f.verts] for f in bm.faces])
    bm.free()
    out = []
    for side in (1, -1):
        # read from the nose to the tail on the port side and the other way round to starboard
        x = x0 + flat[:, 0] if side > 0 else x1 - flat[:, 0]
        p, n = S.side_point(x, y0 + flat[:, 1], side, .0011)
        f = tri
        q = p[f]
        c = np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0])
        f = np.where((np.sum(c * n[f[:, 0]], 1) < 0)[:, None], f[:, ::-1], f)
        out.append(S.from_mesh(f"{BODY}__name_{'right' if side > 0 else 'left'}", G.Mesh(p, n, np.zeros((len(p), 2)), f), "white"))
    return out


def services():
    """Battery hatch, cooling louvres, charging door, static ports, antennas and the lights in the skin."""
    part = K.Part(f"{BODY}__services")
    hatch = S.rounded(.70, .40, .07, 5) + [0, .925]
    _skin_seam(part, 1, hatch, .005, tail=True)
    _skin_screws(part, 1, [(-.27, .765), (.27, .765), (-.31, .93), (.31, .93), (-.27, 1.085), (.27, 1.085)], .016, tail=True)
    for z in (-.15, .15):
        _patch(part, 1, z, 1.060, .070, .022, .010, .003, "metal:alloy", tail=True)
    for side in (1, -1):
        for k in range(5):                                    # louvres: a dark slot under a raised lip
            y = .800 + .036 * k
            u = np.linspace(-1.12, -.90, 9)
            top, n = S.side_point(u, np.full(9, y + .009), side)
            slot = np.linspace(-1.115, -.905, 9)                  # its ends stay under the lip's
            over, m = S.side_point(slot, np.full(9, y + .006), side)
            low, _ = S.side_point(slot, np.full(9, y - .010), side)
            S.sheet(part, [over + m * .0006, low + m * .0006], "soft:void", face=(0, 0, side))
            ease = np.sqrt(np.clip(1 - np.abs(np.linspace(-1, 1, 9)) ** 6, 0, 1))[:, None]
            S.sheet(part, [top + [0, .010, 0] + n * .0002, top + [0, .003, 0] + n * .006 * ease, top - [0, .006, 0] + n * .010 * ease,
                           top - [0, .0055, 0] + n * .0075 * ease], "white", face=(0, 0, side))
        p, n = S.side_point([1.18], [.80], side)
        S.revolve(part, [(.016, 0), (.016, .0008), (.005, .0010), (.004, .0004), (0, .0004)], "metal:steel", p[0], n[0], 14)
    q = S.rounded(.19, .17, .03, 5) + [-.72, .84]
    _skin_seam(part, -1, q)
    _patch(part, -1, -.655, .84, .020, .050, .009, .0028, "metal:alloy")
    for x, high in ((-.38, .115), (.42, .085)):               # blade antennas under the belly
        rows = []
        base = float(G.cabin_section(x)[0])
        for h in (0., .3, .7, .93, 1.):
            chord = (.115 - .045 * h) * (1 if h < 1 else .72)
            foil = G.naca(0, .16 if h < 1 else .10, 17)[:-1]
            rows.append(np.column_stack((x + .055 - .050 * h - foil[:, 0] * chord, np.full(len(foil), base + .006 - high * h),
                                         foil[:, 1] * chord)))
        S.sheet(part, rows, "white", cv=True)
        S.cap(part, rows[-1], "white", (0, -1, 0))
        plate = S.Plane((x, base - .0004, 0), (1, 0, 0), (0, 0, 1))
        S.slab(part, plane=plate, outline=S.rounded(.16, .055, .026, 4), d0=-.004, d1=.003, finish="metal:alloy", bevel=.001)
    # landing light in the chin, behind its own window
    p, n = S.tail_point([0.], [.752], 0., front=True)
    at, axis = p[0], n[0]
    S.revolve(part, [(.046, -.006), (.046, .0012), (.043, .0024), (.037, .0024), (.0355, -.002)], "metal:dark", at, axis, 28)
    S.revolve(part, [(.0355, -.002), (.027, .0006), (.014, .0018), (0, .0022)], "light_white", at, axis, 28)
    return [S.done(part)]


def lights():
    """Position lights on the rim, each in a faired foot, and the beacon on the hub."""
    part = K.Part(f"{BODY}__lights")
    edge = G.RIM_RADIUS + G.RING_HALF[0]
    for at, axis, finish in (((0, G.BEAM_Y, -edge), (0, 0, -1), "light_red"), ((0, G.BEAM_Y, edge), (0, 0, 1), "light_green"),
                             ((-edge, G.BEAM_Y, 0), (-1, 0, 0), "light_white")):
        along = np.cross(axis, (0, 1, 0))
        plane = S.Plane(np.asarray(at, float) - np.asarray(axis) * .010, along, (0, 1, 0))
        plane.n = np.asarray(axis, float)
        S.slab(part, plane, S.rounded(.110, .050, .0249, 6), 0, .0135, "metal:dark", bevel=.004)
        t = np.linspace(0, math.pi / 2, 5)
        o = S.rounded(.066, .030, .0149, 5)
        rows = [plane.at(o * math.cos(a) if a < 1.5 else o * .02, .013 + .017 * math.sin(a)) for a in t]
        S.sheet(part, rows, finish, cv=True, away=plane.at(np.zeros(2), 0.))
    top = G.BEAM_Y + HUB_TOP
    S.revolve(part, [(.046, -.004), (.046, .006), (.043, .009), (.032, .009)], "metal:dark", (0, top, 0), seg=24)
    S.revolve(part, [(.032, .008), (.032, .024), (.028, .034), (.017, .040), (0, .042)], "light_red", (0, top, 0), seg=24)
    return [S.done(part)]


# ---- rotor rim -----------------------------------------------------------------------------------------------------------
HUB_TOP = .118


def section(half, drop, count):
    a, b = np.asarray(half[0]), np.asarray(half[1])

    def at(q):
        w, h = a + (b - a) * q
        return G.oval(w, h, count, exponent=2.25, drop=drop)[:-1]
    return at


def rim(near=True):
    """The ring in twelve spans between the outer pods, the six arms and the twelve branches: each span flares into the
    housings it stands between and carries a bonded sleeve at either end."""
    part = K.Part(f"{BODY}__rim")
    seam = "soft:seam" if near else None
    more = {} if near else {"flares": (0., .3, 1.), "sleeve": 0., "lift": 0.}
    count = 20 if near else 10
    ring = section((G.RING_HALF, G.RING_HALF), 0., count)
    R = G.RIM_RADIUS
    for k in range(12):
        a0 = math.radians(15 + 30 * k)

        def place(s, across, up, a0=a0):
            """Along the ring; close to a housing straight out of it, so that the root lies on its round wall."""
            s, span = np.asarray(s, float), math.radians(30)
            t = a0 + s / R
            p = np.column_stack(((R + across) * np.cos(t), np.zeros(len(s)), (R + across) * np.sin(t)))
            for at, off, way in ((a0, s, 1), (a0 + span, R * span - s, -1)):
                w = G.smoothstep(.36, .18, off)[:, None]
                out, along = np.array([math.cos(at), 0, math.sin(at)]), way * np.array([-math.sin(at), 0, math.cos(at)])
                p = p * (1 - w) + (np.outer(R + across, out) + np.outer(off, along)) * w
            return p + np.column_stack((np.zeros(len(s)), G.BEAM_Y + up, np.zeros(len(s))))
        S.strut(part, "white", place, R * math.radians(30), ring, (G.POD_RADIUS, .034, .010), (G.POD_RADIUS, .034, .010),
                middle=6 if near else 5, seam=seam, **{"sleeve": .11, **more})
    rotors = G.rotor_layout()
    outer = {r["azimuth_deg"] % 360: r for r in rotors if r["ring"] == "outer"}
    arm, branch = section(G.ARM_HALF, .07, count), section(G.BRANCH_HALF, .07, count)
    flat = lambda r: np.array([r["hub"][0], G.BEAM_Y, r["hub"][2]])         # noqa: E731
    for r in rotors:
        if r["ring"] != "inner":
            continue
        place, L = S.straight((0, G.BEAM_Y, 0), flat(r))
        S.strut(part, "white", place, L, arm, (G.HUB_RADIUS, .045, .016), (G.INNER_POD_RADIUS, .030, .011), middle=1,
                seam=seam, **{"sleeve": .17, **more})
        for turn in (-15, 15):
            place, L = S.straight(flat(r), flat(outer[(r["azimuth_deg"] + turn) % 360]))
            S.strut(part, "white", place, L, branch, (G.INNER_POD_RADIUS, .018, .010), (G.POD_RADIUS, .034, .010),
                    middle=1, seam=seam, **{"sleeve": .13, **more})
    return [S.done(part, 40)]


def pods(near=True):
    """Eighteen housings. A lid with a seam carries the motor's flange; the cooling air goes in under the bell and leaves
    through six slots round the belly cover."""
    part = K.Part(f"{BODY}__pods")
    seg = 36 if near else 14
    for r in G.rotor_layout():
        R = G.POD_RADIUS if r["ring"] == "outer" else G.INNER_POD_RADIUS
        at = (r["hub"][0], G.BEAM_Y, r["hub"][2])
        # past the seam the lid; its inner edge drops into the air gap round the flange
        side = [(R * .60, -.1000), (R * .82, -.0990), (R * .925, -.0950), (R * .982, -.0875), (R, -.0770)]
        if not near:
            S.revolve(part, [(0, -.1015)] + side[1:] + [(R, POD_SEAM), (R * .93, .0985), (.112, .100), (.106, .100)], "white", at, seg=seg)
            S.revolve(part, [(.106, .098), (.106, .140), (0, .140)], "metal:dark", at, seg=seg)
            continue
        S.revolve(part, side + [(R, POD_SEAM - .0014)], "white", at, seg=seg)
        S.revolve(part, [(R, POD_SEAM - .0014), (R - .0022, POD_SEAM), (R, POD_SEAM + .0014)], "soft:seam", at, seg=seg)
        S.revolve(part, [(R, POD_SEAM + .0014), (R * .985, .0895), (R * .945, .0965), (R * .90, .0990), (.1130, .0990), (.1120, .0940)],
                  "white", at, seg=seg)
        S.revolve(part, [(.1120, .0940), (.1010, .0940)], "soft:void", at, seg=seg)
        S.revolve(part, [(.1010, .0940), (.1010, .1030), (.0800, .1030)], "metal:alloy", at, seg=seg)
        # underside
        a, b = .058, R * .60
        S.slotted(part, a, b, -.1000, .012, 6, .20, "white", at, up=-1, steps=2)
        S.revolve(part, [(0, -.1030), (.050, -.1030), (.0535, -.1022), (.0540, -.1000), (a, -.1000)], "white", at, seg=24)
        S.revolve(part, [(.0535, -.1006), (.0565, -.1006)], "soft:seam", at, seg=24)
        phase = math.radians(r["azimuth_deg"])
        for k in range(4):
            t = phase + math.pi / 4 + k * math.pi / 2
            S.revolve(part, [(0, -.0014), (.0045, -.0014), (.0052, 0)], "metal:steel",
                      (at[0] + .042 * math.cos(t), at[1] - .1030, at[2] + .042 * math.sin(t)), seg=8)
    return [S.done(part, 38)]


def rotor_head(near=True):
    """What turns with the blades, about the rotor node's own origin with the blades along x: the motor's bell with its
    vents, the two clamp plates, six bolts and the cap. One geometry for all eighteen."""
    part = K.Part("RotorHead__head")
    low = G.MOTOR_TOP - G.ROTOR_PLANE                # the bell's top face
    seg = 32 if near else 12
    if not near:
        S.revolve(part, [(.110, low - .036), (.108, low), (.030, low)], "metal:dark", seg=seg)
        S.revolve(part, [(.046, low), (.044, .030), (.030, .058), (0, G.CAP_RISE)], "metal:cap", seg=10)
        return [S.done(part)]
    base = low - .0345
    S.revolve(part, [(.0985, base + .002), (.1095, base), (.1105, base + .0065), (.1088, base + .0085), (.1105, base + .0105),
                     (.1105, low - .0060), (.1070, low - .0010), (.1040, low)],
              "metal:dark", seg=seg)
    S.slotted(part, .060, .098, low, .0065, 10, .34, "metal:dark", steps=1, bottom="metal:void")
    S.revolve(part, [(.1040, low), (.098, low)], "metal:dark", seg=seg)
    S.revolve(part, [(.060, low), (.020, low)], "metal:dark", seg=24)
    plate = S.Plane((0, 0, 0), (1, 0, 0), (0, 0, -1))              # its normal is up
    o = S.rounded(.172, .086, .020, 4)
    half = G.BLADE_SEAT
    S.slab(part, plane=plate, outline=o, d0=low - .001, d1=-half, finish="metal:alloy", bevel=.001)
    S.slab(part, plane=plate, outline=o, d0=half, d1=half + .0085, finish="metal:alloy", bevel=.0014, back=True)
    top = half + .0085
    for x in (-.0685, -.0500, .0500, .0685):
        for z in ((-.0215, .0215) if abs(x) > .06 else (0.,)):
            S.revolve(part, [(.0068, 0), (.0068, .0062), (.0056, .0072), (0, .0072)], "metal:steel", (x, top, z), seg=6)
    S.revolve(part, [(.0400, top - .0005), (.0400, top + .0035), (.0385, top + .0045), (.0375, top + .0045)], "metal:alloy", seg=24)
    rise = G.CAP_RISE - top - .0040
    dome = [(.0375 * math.cos(t) ** .55, top + .0040 + rise * math.sin(t) ** 1.15) for t in np.linspace(0, math.pi / 2, 7)[:-1]]
    S.revolve(part, dome + [(0, G.CAP_RISE)], "metal:cap", seg=24)
    return [S.done(part, 34)]


def hub(near=True):
    """The drum the six arms run into, its bolted lid, and the pylon that stands it on the roof."""
    part = K.Part(f"{BODY}__hub")
    at, R, low = (0, G.BEAM_Y, 0), G.HUB_RADIUS, -.118
    seg = 56 if near else 20
    S.revolve(part, [(.10, low), (R - .040, low), (R - .014, low + .010), (R, low + .036), (R, .078), (R - .010, .099), (R - .034, .108),
                     (.310, .109)], "white", at, seg=seg)
    if near:
        S.revolve(part, [(.310, .109), (.3085, .1065), (.3055, .1065)], "soft:seam", at, seg=seg)
        S.revolve(part, [(.3055, .1065), (.3045, .1105), (.300, .1120), (.230, .1150), (.120, .1175), (0, HUB_TOP)], "white", at, seg=seg)
        part.bolts((0, G.BEAM_Y + .1128, 0), (0, 1, 0), .280, 12, .013, S.mat("metal:steel"), phase=.13)
    else:
        S.revolve(part, [(.310, .109), (.120, .1175), (0, HUB_TOP)], "white", at, seg=seg)
    # pylon: aerofoil sections flaring into the roof below and into the drum above
    under = G.BEAM_Y + low
    count = 37 if near else 15

    def ring(s, grow, height=None, drop=None):
        cx, chord, thick = -.60 + .55 * s, .92 - .38 * s, .22 - .04 * s
        t = np.linspace(0, 2 * math.pi, count)[:-1]                       # a drop, round at both ends
        o = np.column_stack((np.cos(t) * chord / 2, np.sin(t) * thick / 2 * (.94 + .30 * np.cos(t) - .12 * np.cos(2 * t))))
        o = o + S.normals2(o) * grow
        x, z = cx + o[:, 0], o[:, 1]
        roof = G.skin_top(x, z)
        if height is not None:
            y = roof + height
        elif drop is not None:
            y = np.full(len(x), under - drop)
        else:
            y = roof + .060 + (under - .055 - roof - .060) * s
        return np.column_stack((x, y, z))
    sign = 1
    flares = S.FLARE if near else (0., .3, 1.)
    rows = [ring(0, sign * .060 * float(S.flare(h * .060, .060)), height=h * .060 - .004) for h in flares]
    rows += [ring(s, 0.) for s in np.linspace(0, 1, 8 if near else 3)[1:]]
    rows += [ring(1, sign * .050 * float(S.flare(h * .050, .050)), drop=h * .050 - .003) for h in flares[::-1]]
    S.sheet(part, rows, "white", cv=True)
    if near:                                          # an access panel either side for the arm cables
        body = np.asarray(rows)
        wall = G.grid(np.concatenate((body, body[:, :1]), 1), closed_v=True)
        n = wall.n.reshape(len(rows), count, 3)[:, :-1]
        first = len(flares)

        def on(i, x, want):
            """The pylon's side at row i and station x: (point, normal)."""
            side = [j for j in range(count - 1) if body[i, j, 2] * want > .01]
            side.sort(key=lambda j: body[i, j, 0])
            at = body[i, side]
            return [np.array([np.interp(x, at[:, 0], c[:, k]) for k in range(3)]) for c in (at, n[i, side])]
        for want in (1, -1):
            xs = np.linspace(-.50, -.17, 9)
            loop = [(first, x) for x in xs] + [(first + 1, xs[-1]), (first + 2, xs[-1])] + [(first + 3, x) for x in xs[::-1]] \
                + [(first + 2, xs[0]), (first + 1, xs[0])]
            p, q = zip(*(on(i, x, want) for i, x in loop))
            S.seam(part, list(p), list(q), .0035, lift=.0008)
            for i in (first, first + 3):
                for x in (-.482, -.335, -.188):
                    a, u = on(i, x, want)
                    b = on(first + (1 if i == first else 2), x, want)[0]
                    at = a + (b - a) / np.linalg.norm(b - a) * .012
                    S.revolve(part, [(.0060, 0), (.0060, .0010), (.0045, .0016), (0, .0016)], "metal:alloy", at, u / np.linalg.norm(u), 8)
    return [S.done(part, 40)]


# ---- fins and skids ------------------------------------------------------------------------------------------------------
FIN_CANT = 12.0                   # degrees from vertical, lower edge outward


def fin(side, near=True):
    """A fixed stabiliser under the rear beam that runs fore and aft, canted a little outward: a sleeve round the beam, two
    pairs of through-bolts and a panel growing out of it."""
    part = K.Part(f"{BODY}__fin_{'right' if side > 0 else 'left'}")
    z0 = G.INNER_RADIUS * math.sin(math.radians(150))
    c = math.radians(FIN_CANT)
    down = np.array([0, -math.cos(c), side * math.sin(c)])
    thick = np.cross([1., 0, 0], down)
    count = 33 if near else 13
    rows = []
    stations = [(h * .060 / .72, .019 * float(S.flare(h * .060, .060))) for h in (S.FLARE if near else (0., .3, 1.))]
    stations += [(s, 0.) for s in (np.linspace(.12, .90, 6) if near else (.5, .9))]
    stations += [(.90 + .10 * math.sin(a), 0.) for a in np.linspace(0, math.pi / 2, 6 if near else 3)[1:]]
    for s, grow in stations:
        le, te = -2.30 - .62 * s ** 1.1, -3.52 + .02 * s
        shrink = 1.0 if s <= .9 else math.sqrt(max(1 - ((s - .9) / .1) ** 2, 0.))
        chord = (le - te) * (.62 + .38 * shrink)
        foil = G.naca(0, .042, count)[:-1]
        half = foil[:, 1] * chord * shrink + np.sign(foil[:, 1]) * .002 * foil[:, 0] * shrink      # a 4 mm trailing edge
        half += np.sign(foil[:, 1]) * grow
        root = np.array([le, G.BEAM_Y - .050, side * z0]) + down * .72 * s
        rows.append(root + np.outer(-foil[:, 0] * chord, [1, 0, 0]) + np.outer(half, thick))
    S.sheet(part, rows, "black", cv=True)
    x0, x1 = -2.235, -3.590
    o = G.oval(.058, .074, 20 if near else 10, exponent=2.4)[:-1]
    sleeve = []
    for u in (np.concatenate((np.linspace(0, .07, 5), np.linspace(.2, .8, 4), np.linspace(.93, 1, 5))) if near else (0, .06, .94, 1)):
        end = min(u, 1 - u) / .07
        k = 1. if end >= 1 else .74 + .26 * math.sqrt(1 - (1 - end) ** 2)
        sleeve.append(np.column_stack((np.full(len(o), x0 + (x1 - x0) * u), G.BEAM_Y - .008 + o[:, 1] * k, side * z0 + o[:, 0] * k)))
    S.sheet(part, sleeve, "white", cv=True)
    if near:
        for x in (-2.56, -2.68, -3.18, -3.30):
            for s in (1, -1):
                p = (x, G.BEAM_Y - .020, side * z0 + s * .0565)
                S.revolve(part, [(.0125, -.002), (.0125, .0022), (.0100, .0028)], "metal:steel", p, (0, 0, s), 12)
                S.revolve(part, [(.0088, .0024), (.0088, .0082), (.0074, .0096), (0, .0096)], "metal:steel", p, (0, 0, s), 6)
    return [S.done(part, 40)]


def skid(side, near=True):
    """One runner with its wear shoe and toe, two faired legs flaring into the belly and bolted in saddles on the runner, and
    the step under the door."""
    part = K.Part(f"{BODY}__skid_{'right' if side > 0 else 'left'}")
    z = side * .62
    n = 24 if near else 9
    x = np.concatenate((np.linspace(-1.05, 1.06, n - 10 if near else 3), 1.06 + .32 * np.sin(np.linspace(0, 1, 11 if near else 5)[1:] * math.pi / 2)))
    lift = .022 + .150 * G.smoothstep(1.03, 1.40, x) ** 1.6
    path = np.column_stack((x, lift, np.full_like(x, z)))
    o = G.oval(.046, .018, 20 if near else 10, exponent=3.2)[:-1]           # across, up
    t = np.gradient(path, axis=0)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    up = np.column_stack((-t[:, 1], t[:, 0], np.zeros(len(t))))
    ring = lambda k, g, w=1.: path[k] + np.outer(o[:, 0] * w, [0, 0, 1]) + np.outer(o[:, 1] * g, up[k])          # noqa: E731
    rows = [ring(k, 1.) for k in range(len(path))]
    rows = [ring(0, .5, .8) - [.012, 0, 0], ring(0, .9, .96) - [.005, 0, 0]] + rows + [ring(-1, .9, .95) + t[-1] * .006, ring(-1, .5, .8) + t[-1] * .014]
    S.sheet(part, rows, "white", cv=True)
    S.cap(part, rows[0], "white", (-1, 0, 0))
    S.cap(part, rows[-1], "white", t[-1])
    # wear shoe: the ground line. It follows the toe up
    k1 = len(path) - (3 if near else 2)
    shoe = [[path[k] + [0, 0, s * w] - up[k] * (.018 + d) for s, w, d in ((-1, .036, -.004), (-1, .036, .0025), (-1, .033, .004),
                                                                        (1, .033, .004), (1, .036, .0025), (1, .036, -.004))]
            for k in range(k1)]
    S.sheet(part, shoe, "metal:alloy", face=(0, -1, 0))
    if near:
        S.cap(part, np.asarray(shoe[0]), "metal:alloy", (-1, 0, 0))
        S.cap(part, np.asarray(shoe[-1]), "metal:alloy", (1, .3, 0))
    front = np.array([(.690, .62, .330), (.697, .52, .378), (.725, .375, .455), (.763, .25, .540), (.790, .13, .600), (.80, .078, .62), (.80, .046, .62)])
    rear = np.array([(-.86, .84, .36), (-.88, .72, .450), (-.80, .44, .572), (-.70, .22, .616), (-.640, .11, .62), (-.62, .075, .62), (-.62, .046, .62)])
    for finish, points, chord, thick in (("white", front, .082, .036), ("black", rear, .135, .032)):
        foil = G.naca(0, thick / chord, 33 if near else 11)[:-1]
        sec = np.column_stack(((.42 - foil[:, 0]) * chord, foil[:, 1] * chord + np.sign(foil[:, 1]) * .0015 * foil[:, 0]))
        if np.sum(sec[:, 0] * np.roll(sec[:, 1], -1) - np.roll(sec[:, 0], -1) * sec[:, 1]) < 0:
            sec = sec[::-1]
        curve = np.array([tuple(p) for p in K.spline(points * [1, 1, side], 5)])
        S.from_skin(part, finish, curve, sec, (1, 0, 0), .055, flares=S.FLARE if near else (0., .3, 1.), n=10 if near else 3,
                    foot=.020 if near else 0.)
        foot = points[-1]
        base = S.Plane((foot[0], .032, z), (1, 0, 0), (0, 0, -1))
        S.slab(part, base, S.rounded(.190 if chord > .1 else .160, .078, .022, 4 if near else 1), 0., .020, "metal:alloy" if near else "white", bevel=.004)
        if near:
            for dx in (-1, 1):
                for dz in (-1, 1):
                    q = (foot[0] + dx * (.078 if chord > .1 else .063), .052, z + dz * .024)
                    S.revolve(part, [(.0092, 0), (.0092, .0014), (.0072, .0018)], "metal:steel", q, seg=10)
                    S.revolve(part, [(.0064, .0016), (.0064, .0075), (.0054, .0088), (0, .0088)], "metal:steel", q, seg=6)
            for s in (1, -1):                               # the saddle's cheeks reach down round the runner
                cheek = S.Plane((foot[0], .030, z + s * .0455), (s, 0, 0), (0, 1, 0))
                S.slab(part, cheek, S.rounded(.110, .030, .006, 2), 0., .0045, "metal:alloy", bevel=.001)
    if near:                                               # a step under the door on two brackets from the belly
        sx, sy, sz = .18, .315, .650
        tread = S.Plane((sx, sy, side * sz), (1, 0, 0), (0, 0, -1))
        S.slab(part, tread, S.rounded(.32, .100, .030, 4), -.014, .004, "metal:dark", bevel=.003, back=True)
        for k in range(5):
            S.quad(part, tread, (0, -.030 + .015 * k), .24, .007, .0044, "soft:rubber")
        for bx in (-.09, .09):
            y0 = float(G.cabin_section(sx + bx)[0])
            arm = K.spline([(sx + bx, y0 + .040, side * .42), (sx + bx, y0 - .010, side * .47), (sx + bx, sy - .012, side * .575),
                            (sx + bx, sy - .012, side * .655)], 4)
            S.tube(part, arm, .011, "metal:dark", 10)
            q = np.array([tuple(p) for p in K.spline(arm, 6)])
            root = q[np.argmin(np.abs(S.outside(q)))]             # where it comes through the belly
            p, n = np.array([root[0], root[1], abs(root[2])]), 1e-3
            slope = (G.skin_z(np.array([p[0]]), np.array([p[1] + n])) - G.skin_z(np.array([p[0]]), np.array([p[1] - n])))[0] / (2 * n)
            axis = np.array([0, -slope, side]) / math.hypot(slope, 1)
            S.revolve(part, [(.036, -.010), (.036, .0015), (.030, .0050), (.016, .0085), (.010, .0085)], "white", root, axis, 18)
    return [S.done(part, 40)]


def build(near=True):
    out = shell(near) + rim(near) + pods(near) + hub(near)
    for side in (1, -1):
        out += fin(side, near) + skid(side, near)
        if near:
            out += door_edges(side) + door_fittings(side)
    if near:
        out += wordmark() + services() + lights()
    return out
