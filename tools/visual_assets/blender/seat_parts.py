"""The cabin seat shared by the AMVLab, Joby S4 and AirTaxi, modelled in Blender: contoured pan and back with sewn
channels, winged headrest, hard back shell with a literature pocket, crash-stroking legs on floor tracks, padded
arms and a four-point harness with a rotary buckle.

    blender -b -t 1 --factory-startup --python-exit-code 1 -P seat_parts.py -- parts.glb

Frame and size are those of the seat it replaces (build_realistic_cabins.py): x the way the sitter faces, y up from
the floor, z to the sitter's right; the cushion where the hips rest is .2976 high (0.62 of a .48 seat unit). Each
cabin scales it by its own seat unit. Objects are named by finish; cabin_seats.py turns those into two materials.
"""
import math, os, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import aero_kit as ak  # noqa: E402
import bpy  # noqa: E402
from mathutils import Vector as V  # noqa: E402

FINISH = ('leather', 'insert', 'stitch', 'shell', 'metal', 'dark', 'belt')


def curve(points, s):
    """Point and tangent at s (0..1 of the length) on a smoothed polyline of (x, y)."""
    line = ak.spline([(x, y, 0) for x, y in points], 12)
    acc = [0]
    for a, b in zip(line, line[1:]): acc.append(acc[-1] + (b - a).length)
    want = max(0, min(1, s)) * acc[-1]
    for i in range(len(line) - 1):
        if want <= acc[i + 1] + 1e-12:
            t = (want - acc[i]) / max(acc[i + 1] - acc[i], 1e-12)
            return line[i].lerp(line[i + 1], t), (line[min(i + 2, len(line) - 1)] - line[max(i - 1, 0)]).normalized()
    return line[-1], (line[-1] - line[-2]).normalized()


PAN = ((-.092, .262), (-.040, .254), (.030, .252), (.110, .258), (.180, .262), (.222, .252), (.243, .226))     # under the padding
BACK = ((-.108, .268), (-.112, .292), (-.118, .345), (-.124, .420), (-.142, .500), (-.151, .580), (-.161, .660), (-.170, .722))
HEAD = ((-.190, .742), (-.186, .790), (-.186, .840), (-.192, .882))


def pillow(part, mat, base, s0, s1, z0, z1, thick, nu, nv, up=1, power=5.0, channels=(), depth=.0045, wing=None, crown=0.0, edge=None):
    """Padding over a curve: a rounded cushion between s0..s1 along it and z0..z1 across, thickest `thick`."""
    rows = []
    for i in range(nu + 1):
        u = -math.cos(math.pi * i / nu) if nu < 60 else -1 + 2 * i / nu
        u = .55 * u + .45 * (-1 + 2 * i / nu)
        row = []
        p, t = curve(base, s0 + (s1 - s0) * (u + 1) / 2)
        n = V((-t.y, t.x, 0)) * up
        for j in range(nv + 1):
            v = .55 * -math.cos(math.pi * j / nv) + .45 * (-1 + 2 * j / nv)
            puff = max(0., 1 - abs(u) ** power) ** (1 / 2.2) * max(0., 1 - abs(v) ** power) ** (1 / 2.2)
            h = thick * puff * (1 - crown * v * v)
            for c, w in channels: h -= depth * puff * math.exp(-((s0 + (s1 - s0) * (u + 1) / 2 - c) / w) ** 2)
            z = z0 + (z1 - z0) * (v + 1) / 2
            if edge: z = max(-edge((u + 1) / 2), min(edge((u + 1) / 2), z)) if abs(z0 + z1) > 1e-9 else z * edge((u + 1) / 2) / z1
            q = p + n * h
            if wing: q = q + V((wing(z), 0, 0))
            row.append((q.x, q.y, z))
        rows.append(row)
    part.grid(rows, mat, flip=up > 0)
    return rows


def plate(part, mat, loop, d, normal, bevel):
    """A slab from a closed loop of points (counter-clockwise seen from `normal`), d thick with a softened edge."""
    c = sum((V(p) for p in loop), V((0, 0, 0))) / len(loop); n = V(normal)
    ring = lambda k, h: [c + (V(p) - c) * k + n * h for p in loop]
    size = max((V(p) - c).length for p in loop); b = 1 - bevel / size
    vs = part.grid([ring(b, 0), ring(1, bevel), ring(1, d - bevel), ring(b, d)], mat, close_v=True, flip=True)
    for r, back in ((vs[0], True), (vs[-1], False)):
        f = part.bm.faces.new(r[::-1] if back else r); f.material_index = part.slot(mat)


def corner(half, r, tall):
    """Half width along a cushion of length `tall` whose corners are rounded by r."""
    def at(t):
        d = min(t, 1 - t) * tall
        return half if d >= r else half - r + math.sqrt(max(0, r * r - (r - d) ** 2))
    return at


def shoulder(t):
    """Half width of the back at t of its height: narrower toward the shoulders."""
    return .200 - .046 * max(0, (t - .70) / .30) ** 2 - .010 * max(0, (.12 - t) / .12)


def seat(P, M):
    leather, insert, stitch, shell, metal, dark, belt = (P[k] for k in FINISH)
    # ---- padding: centre insert with sewn channels, bolsters either side, a welt in the seam
    pillow(insert, M['insert'], PAN, .03, .88, -.135, .135, .046, 26, 14, channels=((.30, .012), (.50, .012), (.70, .012)), crown=.12)
    pillow(insert, M['insert'], BACK, .07, .985, -.128, .128, .050, 34, 14, up=-1,
           channels=((.22, .010), (.37, .010), (.52, .010), (.67, .010), (.82, .010)), crown=.10)
    for s in (-1, 1):
        a, b = sorted((s * .126, s * .206))
        pillow(leather, M['leather'], PAN, .0, .955, a, b, .060, 22, 9, power=4.0)
        a, b = sorted((s * .120, s * .200))
        pillow(leather, M['leather'], BACK, .02, 1.0, a, b, .064, 26, 9, up=-1, power=4.0, wing=lambda z: .022 * max(0, (abs(z) - .13) / .07), edge=shoulder)
        for base, up, s0, s1, h, z in ((PAN, 1, .05, .90, .0445, .1305), (BACK, -1, .08, .97, .0475, .1240)):
            path = []
            for k in range(25):
                p, t = curve(base, s0 + (s1 - s0) * k / 24); n = V((-t.y, t.x, 0)) * up
                path.append((p.x + n.x * h, p.y + n.y * h, s * z))
            stitch.tube(path, .0022, M['stitch'], 5)
    # the padding's turn from pan to back, closed behind the hips
    leather.tube([(-.104, .268, z) for z in (-.186, -.15, -.05, .05, .15, .186)], [.012, .024, .026, .026, .024, .012], M['leather'], 12)
    # front roll of the pan
    pillow(leather, M['leather'], PAN, .86, 1.0, -.200, .200, .030, 8, 16, power=6.0)
    # headrest: one cushion with forward wings, on a closed shroud instead of bare posts
    pillow(leather, M['leather'], HEAD, 0, 1, -.142, .142, .058, 14, 22, up=-1, power=4.5, wing=lambda z: .030 * max(0, (abs(z) - .070) / .072) ** 1.5, edge=corner(.142, .040, .14))
    pillow(insert, M['insert'], HEAD, .10, .90, -.082, .082, .0610, 10, 12, up=-1, power=6.0, edge=corner(.082, .024, .112))
    pillow(leather, M['leather'], HEAD, 0, 1, -.142, .142, .012, 14, 12, up=1, power=5.0, wing=lambda z: .030 * max(0, (abs(z) - .070) / .072) ** 1.5, edge=corner(.142, .040, .14))

    # ---- hard shell: pan tray and back shell, 4 mm edges, wrapped round the padding
    def tray(x, y, w, k): return [(x, y + k * .020, -w - .006), (x, y - .004, -w), (x, y - .020, -w + .022), (x, y - .022, 0), (x, y - .020, w - .022), (x, y - .004, w), (x, y + k * .020, w + .006)]
    rows = []
    for x, w, k in ((-.118, .192, 1), (-.100, .200, 1), (-.02, .204, 1), (.10, .204, 1), (.19, .200, .6), (.232, .190, .1)):
        p, _ = curve(PAN, (x + .092) / .335 if x > -.092 else 0)
        rows.append(tray(x, p.y, w, k))
    shell.grid(rows, M['shell'], flip=False)
    # the tray and the back shell are 2 mm sheets: their inner faces show past the padding
    shell.grid([[(x, y + .002, z) for x, y, z in r] for r in rows], M['shell'], flip=True)
    shell.tube([r[0] for r in rows], .0028, M['shell'], 6); shell.tube([r[-1] for r in rows], .0028, M['shell'], 6)
    back, rim = [], []
    for i in range(15):
        t = i / 14
        p, tan = curve(BACK + ((-.176, .742),), t)
        n = V((tan.y, -tan.x, 0)) * -1                                   # aft
        w = shoulder(t)
        d = .040 + .014 * math.sin(math.pi * min(1, t * 1.15))
        row = []
        for k in range(17):
            v = -1 + k / 8
            q = p + n * (d * max(0., 1 - abs(v) ** 4.5) ** (1 / 2.0) - .010 * (abs(v) > .999))
            row.append((q.x, q.y, v * (w + .006)))
        back.append(row)
    shell.grid(back, M['shell'], flip=True)
    shell.grid([[(x + .002, y, z) for x, y, z in r[::2]] for r in back], M['shell'], flip=False)
    shell.tube([r[0] for r in back] + back[-1][1:-1] + [r[-1] for r in back][::-1], .0032, M['shell'], 6)
    # headrest shroud
    rows = []
    for y, x, w, d in ((.700, -.196, .052, .012), (.735, -.207, .056, .016), (.790, -.206, .064, .018), (.835, -.207, .060, .014), (.850, -.204, .050, .004)):
        rows.append([(x - d * max(0, 1 - abs(v) ** 4) ** .5, y, w * v) for v in [-1 + k / 5 for k in range(11)]])
    shell.grid(rows, M['shell'], flip=True)
    shell.grid([[(x + .002, y, z) for x, y, z in r[::2]] for r in rows], M['shell'], flip=False)
    # literature pocket: a sewn pouch standing off the shell, open at the top
    rows = []
    for y, off in ((.395, .0), (.400, .010), (.430, .016), (.480, .018), (.520, .018), (.523, .014)):
        p, tan = curve(BACK, max(0, (y - .285) / .437)); x = p.x - .055
        rows.append([(x - off * max(0, 1 - abs(v) ** 6) ** .5 - .001, y, .135 * v) for v in [-1 + k / 6 for k in range(13)]])
    dark.grid(rows, M['dark'], flip=True)
    dark.grid([[(x + .001, y, z) for x, y, z in r[::2]] for r in rows], M['dark'], flip=False)
    stitch.tube([(p[0] - .0006, p[1], p[2]) for p in rows[-1]], .0020, M['stitch'], 5)

    # ---- arms: padded top, side web, pivot boss
    for s in (-1, 1):
        z = s * .243
        rows = []
        for i in range(13):
            t = i / 12; x = -.118 + .262 * t
            w = .0245 * max(.05, 1 - abs(2 * t - 1) ** 7) ** .5; h = .0185 * max(.05, 1 - abs(2 * t - 1) ** 7) ** .5
            y = .4335 - .006 * t
            rows.append([(x, y + h * math.sin(a) * (1 if math.sin(a) > 0 else .62), z + w * (abs(math.cos(a)) ** .6) * (1 if math.cos(a) > 0 else -1))
                         for a in [2 * math.pi * k / 14 for k in range(14)]])
        leather.loft(rows, M['leather'])
        plate(shell, M['shell'], [(-.122, .428, z - s * .005), (-.104, .372, z - s * .005), (-.070, .350, z - s * .005), (-.030, .352, z - s * .005),
                                  (.000, .372, z - s * .005), (.090, .414, z - s * .005), (.112, .424, z - s * .005)][::s], .009, (0, 0, s), .0018)
        shell.revolve([(.026, 0), (.026, .010), (.022, .014), (0, .014)], M['shell'], (-.076, .372, z - s * .002), (0, 0, s), 20)
        metal.revolve([(.009, 0), (.009, .003), (.007, .0045), (0, .0045)], M['metal'], (-.076, .372, z + s * .012), (0, 0, s), 12)
        metal.box((-.076, .352, s * .218), (.040, .030, .052), M['metal'], .004, seg=1)

    # ---- legs: raked struts with stroking tubes, cross tubes, track fittings
    for s in (-1, 1):
        z = s * .150
        metal.box((.004, .020, z), (.330, .016, .026), M['dark'], .003, seg=1)
        metal.box((.004, .009, z), (.360, .008, .040), M['metal'], .002, seg=1)
        for x0, x1 in ((.128, .098), (-.128, -.062)):
            metal.tube([(x0, .026, z), (x1, .232, z)], .0105, M['metal'], 12)
            dark.tube([(x0 + (x1 - x0) * .30, .026 + .206 * .30, z), (x0 + (x1 - x0) * .66, .026 + .206 * .66, z)], .0140, M['dark'], 12)
            metal.box((x0, .034, z), (.040, .022, .030), M['metal'], .004, seg=1)
            metal.revolve([(.007, 0), (.007, .004), (0, .004)], M['dark'], (x0, .036, z + s * .015), (0, 0, s), 8)
        metal.tube([(.118, .070, z), (-.066, .205, z)], .0055, M['metal'], 8)
        metal.box((.018, .232, z), (.240, .014, .022), M['metal'], .003, seg=1)
    for x, y in ((.098, .224), (-.062, .224)): metal.tube([(x, y, -.176), (x, y, .176)], .0095, M['metal'], 12)
    # life-vest pouch under the pan, recline and height levers on the right
    dark.box((.050, .196, 0), (.150, .040, .220), M['dark'], .008, seg=2)
    for x in (.110, .150):
        metal.tube([(x, .214, .196), (x + .004, .212, .222), (x + .030, .214, .228)], .0042, M['metal'], 7)
        dark.tube([(x + .024, .2138, .2272), (x + .052, .2150, .2300)], .0065, M['dark'], 8)

    # ---- harness: shoulder straps from slots in the back over the padding, lap straps from the pan, rotary buckle
    def strap(points, width, across, lift=.0012):
        line = ak.spline(points, 5)
        rows = []
        for i, p in enumerate(line):
            t = (line[min(i + 1, len(line) - 1)] - line[max(i - 1, 0)]).normalized()
            a = (V(across) - t * V(across).dot(t)).normalized(); n = t.cross(a).normalized()
            w = width / 2
            rows.append([p + a * q + n * h for q, h in ((-w, -lift), (-w, lift), (w, lift), (w, -lift))])
        belt.loft(rows, M['belt'])
    def on(base, s, up, h):
        p, t = curve(base, s); n = V((-t.y, t.x, 0)) * up
        return p.x + n.x * h, p.y + n.y * h
    hub = V((.052, .3080, 0))
    for s in (-1, 1):
        run = [(*on(BACK, q, -1, h), s * z) for q, h, z in ((1.0, .012, .062), (.975, .040, .062), (.90, .0535, .062), (.70, .0530, .060), (.48, .0530, .055), (.27, .0530, .047), (.12, .0530, .039))]
        run += [(-.050, .3065, s * .030), (-.010, .3045, s * .024), (.034, .3080, s * .013)]
        strap(run, .031, (0, 0, 1))
        dark.box((run[1][0] + .003, run[1][1] + .006, s * .062), (.016, .010, .044), M['dark'], .002, seg=1)
        q = V(run[4]); metal.box((q.x + .0025, q.y, q.z), (.0045, .022, .038), M['metal'], .0012, seg=1)
        strap([(-.055, .286, s * .204), (-.030, .3185, s * .176), (.000, .3205, s * .140), (.026, .3090, s * .080), (.048, .3080, s * .018)], .030, (1, 0, -s * .35))
        metal.box((-.055, .278, s * .2055), (.030, .030, .005), M['metal'], .001, seg=1)
    metal.revolve([(.0250, -.003), (.0250, .004), (.0232, .0065), (.0185, .0065)], M['metal'], hub, (0, 1, 0), 24)
    dark.revolve([(.0185, .0050), (.0185, .0078), (.0165, .0092), (0, .0092)], M['dark'], hub, (0, 1, 0), 20)
    metal.box(hub + V((0, .0100, 0)), (.030, .0022, .0052), M['metal'], .0008, seg=1)


def main(out):
    ak.reset()
    tone = dict(leather='#2f4650', insert='#6d858c', stitch='#d8cfb8', shell='#565c61', metal='#a9adb0', dark='#1d2022', belt='#5a5e60')
    mats = {k: ak.material('seat_' + k, c, 0.0, .6) for k, c in tone.items()}
    parts = {k: ak.Part(k) for k in FINISH}
    seat(parts, mats)
    obs = [p.object(sharp=38) for p in parts.values()]
    for o in obs:                                              # metal boxes carry two finishes: tell them apart by slot
        for i, s in enumerate(o.data.materials): assert s
    count = ak.triangles(); print('TRI', count, sum(count.values()))
    if os.environ.get('AK_BAKE', '1') != '0': ak.bake_occlusion(obs, distance=.16, samples=256, low=.42)
    ak.export(out)


if __name__ == '__main__':
    main(*sys.argv[sys.argv.index('--') + 1:])
