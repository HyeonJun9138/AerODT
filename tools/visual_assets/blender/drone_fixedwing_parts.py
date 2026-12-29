"""The lift-and-cruise mapping drone, the high-wing trainer and the powered glider (Blender 5.3, background).

    blender -b -t 1 --factory-startup --python-exit-code 1 -P drone_fixedwing_parts.py -- <name> <out.glb> [--shots DIR]

Writes parts only, one object per rig node and kind, as drone_multirotor_parts.py does. The shapes come from
drone_kit_parts.py (motors, propellers, tubes, fasteners) and drone_wing_kit.py (wings, control surfaces, fuselages).
The parts that turn in flight (control surfaces, their pushrods, wheels) are objects of their own, drawn at rest. Their
pivots and axes stand in drone_fixedwing_spec.py; a shape that moves one of them stops here with the new figures. The flaps
stay in the airframe: the flight models of these aircraft have none.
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
import drone_wing_kit as g                              # noqa: E402
from drone_fixedwing_spec import SPECS                  # noqa: E402
from drone_wing_kit import DOWN, NOSE, PORT, TAIL, UP   # noqa: E402

STARBOARD = (-1, 0, 0)
WHITE = '#e9eeee'


def lerp_table(rows):
    f = d.table(rows)
    return lambda z: float(f(z)[0])


def nothing():
    """A kit whose mesh is thrown away: the half of a shared part that is not wanted."""
    return d.Kit('unused__x')


def axial_propeller(hub, blades, pivot, R, turn, clock, F, kind, e, boss, aft=False, **q):
    """A propeller on the centre line that pulls or pushes the aircraft forward. turn: about +Z; clock: from +X toward +Y.
    aft: the motor is ahead of it, so the hub's fixing side looks forward."""
    # with `up` on +Z and `fore` on +Y the kit's own +x is the aircraft's -X
    d.propeller(nothing() if aft else hub, blades, pivot, R, turn, math.pi - clock, F, kind=kind, e=e, boss=boss, up=NOSE, fore=UP, **q)
    if aft:
        d.propeller(hub, nothing(), pivot, R, 1, clock, F, kind=kind, e=e, boss=boss, up=TAIL, fore=UP, **q)


def lights(k, w, F, s, f=.30, size=(.0170, .0056, .0040)):
    """Position lights let into both wing tips: red to port, green to starboard."""
    for side, colour in ((1, 'red'), (-1, 'green')):
        with k.at((0, 0, 0), mirror=side < 0):
            p = (w.point(s, f, 1) + w.point(s, f, -1)) / 2
            out = w.frame(s)[2]
            d.lamp(k, p, out, size, colour, F, fore=NOSE)


def cowl_exit(k, body, z, r_in, deep, F, shell):
    """The open tail of a cowling: rolled lip, dark bore, firewall with its mesh."""
    n = 44
    ring = g.section_ring(body, z, n)
    mid = sum(ring, Vector()) / n
    k.calls += 1
    loops = [ring] + [[mid + (p - mid) * (1 + (r_in / (p - mid).length - 1) * q) + Vector((0, 0, h)) for p in ring] for q, h in
                      ((.35, -.0014), (.70, -.0012), (1, .0006))]
    k.grid(loops, shell, close_v=True, flip=True)
    bore = [[mid + (p - mid) * (r_in / (p - mid).length) + Vector((0, 0, h)) for p in ring] for h in (.0006, deep)]
    k.grid(bore, F.black, close_v=True, flip=True)
    k.revolve([(r_in, 0), (0, 0)], d.mat('mesh'), mid + Vector((0, 0, deep)), TAIL, seg=n)
    return mid


# ---------------------------------------------------------------- V / 05, 2.2 m lift-and-cruise mapping drone

def vtol_pusher():
    S, F = SPECS['vtol_pusher'], d.Finish(WHITE, '#d3dadb', accent='#1f9092')
    k, head, rig = d.Kit('Airframe__body'), d.Kit('DRONE_GIMBAL__head'), g.Movers()
    teal = F.accent
    body = g.Body([(-.690, .0445, .0765, -.0125), (-.61, .0640, .0880, -.0330), (-.41, .0980, .1040, -.0610), (-.14, .1240, .1230, -.0930),
                   (.02, .1300, .1295, -.1010), (.16, .1320, .1320, -.1030), (.36, .1150, .1185, -.0940), (.50, .0850, .0950, -.0680), (.585, .0560, .0740, -.0380)],
                  nose=(.100, .0555, .0440, .0640), tail=(.001, .0001, .0001, .0001),
                  part=lerp_table([(-.69, .032), (-.41, .021), (0, .013), (.36, .012), (.585, .028)]), squared=(2.3, 2.35))
    belt = lambda z: 63 + 4 * math.exp(-((z + .69) / .2) ** 2)
    g.skin(k, body, [(belt, F.shell), (95, teal), (180, F.dark)], along=21, ring=30)
    for s in (1, -1):                                        # moulding joint and the line above the belt
        zs = body.stations(34, -.688, .582)
        g.body_line(k, body, [(z, s * 95) for z in zs], .0013, F.seam)
        g.body_line(k, body, [(z, s * belt(z)) for z in zs], .0008, F.seam)
    # battery bay lid with its latches, label and lifting tab
    loop, on = g.pane(k, body, [(.236, 33), (.236, -33), (-.022, -33), (-.022, 33)], .022, F.dark, F, lift=.0042, edge=.0050, step=.016, rings=6)
    g.body_decal(k, body, .150, 0, (.056, .028), S['marking'], lift=.0045)
    g.body_decal(k, body, .045, 0, (.060, .022), 'release', lift=.0045)
    for s in (1, -1):
        for z in (.012, .200):
            p, n = body.point(z, s * 25), body.normal(z, s * 25)
            k.revolve([(.0085, .0035), (.0085, .0050), (.0072, .0056), (0, .0056)], F.anod, p, n, seg=24)
            k.disc(p + n * .0057, n, .0066, 'arrow', seg=20, up=(s, 0, 0))
    # equipment hatch behind the wing, receiver, beacon, aerials
    loop, on = g.pane(k, body, [(-.250, 34), (-.250, -34), (-.400, -36), (-.400, 36)], .014, F.panel, F, lift=.0006, step=.018)
    g.pane_screws(k, loop, on, body, .0070, 8, F, r=.0016)
    g.puck(k, body.point(-.325, 0) + Vector((0, .0004, 0)), .0270, F, tilt=body.normal(-.325, 0))
    d.lamp(k, body.point(-.450, 0), body.normal(-.450, 0), (.0150, .0110, .0080), 'red', F)
    g.blade_aerial(k, body.point(-.530, 0), body.normal(-.530, 0), NOSE, .046, .034, F)
    d.eye(k, (0, .0300, .5835), NOSE, .0085, F.anod)
    for s in (1, -1):
        d.eye(k, body.point(.545, s * 62), body.normal(.545, s * 62), .0060, F.anod)
        with k.at((0, 0, 0), mirror=s < 0):
            g.scoop(k, body.point(-.470, 80), body.normal(-.470, 80), NOSE, (.040, .016, .078), F, m=teal)     # motor cooling
            p, n = body.point(.330, 82), body.normal(.330, 82)
            with k.at(p - n * .0008, n, UP):
                d.slots(k, .0560, .0170, 3, F, F.black, thick=.0018)
        for z in (-.560, -.330, .430):
            g.flush_screw(k, body.point(z, s * 101), body.normal(z, s * 101), .0020, F.seam, F.steel)
    g.body_decal(k, body, -.300, 180, (.066, .025), 'plate')
    g.body_decal(k, body, .090, 180, (.066, .025), 'caution')
    d.antenna(k, body.point(-.420, 165), (.10, -.80, -.60), .080, F, r=.0042)
    d.antenna(k, body.point(-.420, -165), (-.10, -.80, -.60), .080, F, r=.0042)
    # wing
    w = g.Wing([(0, .056, .205, .42), (.52, .066, .178, .35), (.94, .104, .082, .212), (1.10, .124, .014, .12)],
               thick=lambda q: .122 - .020 * q, camber=.022, blend=.045, tip=.050, washout=2.5)
    aileron = g.Cut(.570, .900, .75, gap=.0012, movers=rig, node='DRONE_AILERON')
    bands = [(.847, F.shell), (.8745, teal), (.900, F.shell), (w.S, teal)]
    tail = g.Wing([(.360, .104, -.785, .186), (.422, .312, -.852, .134), (0, .312, -.852, .134)], thick=.105, camber=0, blend=.034, tip=0, even=False, end_even=True)
    corner = math.hypot(.062, .208)
    rudder = g.Cut(.036, .170, .65, gap=.0011, movers=rig, node='DRONE_RUDDER', way=STARBOARD)
    elevator = g.Cut(corner + .040, tail.S, .65, gap=.0011, ends=(.0011, 0), movers=rig, node='DRONE_ELEVATOR', single=True)
    for s in (1, -1):
        with k.at((0, 0, 0), mirror=s < 0):
            g.skins(k, w, bands, [aileron], F, front=10, aft=3, step=.08, marks=[(.735, .019), (.36, .036)])
            g.root_fillet(k, w, body, .026, F.shell)
            g.rib_line(k, w, .500, F.seam, width=.0016)      # outer panel joint, its bolts below
            for f in (.27, .56):
                with k.at(w.point(.488, f, -1), w.normal(.488, f, -1), NOSE):
                    k.revolve([(.0068, -.0006), (.0068, .0009), (.0058, .0013), (0, .0013)], F.anod, seg=18)
                    d.screw(k, (0, .0012, 0), UP, .0036, F.steel, proud=.45)
            g.linkage(k, w, aileron, .735, -1, F, reach=.070, size=(.036, .046), high=.0135)
            g.wrap(k, w, .505, 1.030, .016, d.mat('metal', '#a9b1b5'))     # erosion tape on the leading edge
            # booms: tube, wing saddle, motor pods, fin socket
            with k.at((.36, .083, 0)):
                k.cf_tube((0, 0, -.945), (0, 0, .500), .0230, seg=28, caps=False)
                saddle(k, F)
                pod(k, F, .48, teal, True)
                pod(k, F, -.48, teal, False)
                socket(k, F)
            g.skins(k, tail, [(.150, F.shell), (.172, teal), (.184, F.shell), (corner + .034, teal), (tail.S, F.shell)], [rudder, elevator], F, front=7, aft=2, step=.07, marks=[(.080, .014), (corner + .150, .015)])
            g.linkage(k, tail, rudder, .080, 1, F, reach=.052, size=(.026, .034), high=.0110)
            g.linkage(k, tail, elevator, corner + .150, 1, F, reach=.044, size=(.028, .030), high=.0105)
            for z in (.168, -.168):                          # bosses under the belly that carry the skid sockets
                y = body.point(z, 150).y
                k.slab((.0920, y + .0060, z), (.0560, .0300, .0480), F.dark, r=.0120, bottom=.0040, rings=2)
    # the two tail halves meet in a sleeve
    ring = [tail.point(tail.S, f, h) for f, h in [(q, 1) for q in np.linspace(.63, 0, 12)] + [(q, -1) for q in np.linspace(.03, .63, 12)]]
    k.grid([[p + Vector((x, 0, 0)) + (p - Vector((0, .312, p.z))) * .10 for p in ring] for x in (-.018, .018)], F.panel, flip=False)
    lights(k, w, F, w.S - .0010)
    y = lambda z: body.point(z, 150).y - .0115
    skid(k, F, (.0920, (y(.168), y(-.168)), .168), (.176, -.2044, .218), .285, (0, -.180, .325), .0105, S['clearance'], .0108)
    g.pitot(k, (-w.point(.690, .004, 1).x, w.point(.690, .004, 1).y - .001, w.point(.690, .004, 1).z - .006), NOSE, .105, F, r=.0030)
    # cowling, pusher motor on its firewall
    mid = cowl_exit(k, body, -.690, .0400, .0260, F, F.shell)
    turret(k, head, S['gimbal'], F, body)
    rotors = []
    for node, pivot, turn, clock, axis, R in S['rotors']:
        hub, blades = d.Kit(node + '__hub'), d.Kit(node + '__blades')
        if axis == 'y':
            d.outrunner(k, hub, pivot, .0370, .1190 - pivot[1], -.0060, F, poles=12, teeth=9, spokes=6)
            d.propeller(hub, blades, pivot, R, turn, clock, F, kind='clamp', boss=.0092, e=.0180, stations=14, n=8)
        else:
            low = -(.740 - .6655)
            k.revolve([(.0300, -.0005), (.0300, .0030), (.0265, .0030)], F.anod, (0, pivot[1], -.6640), TAIL, seg=28)
            d.outrunner(k, hub, pivot, .0330, low, -.0075, F, up=TAIL, fore=UP, poles=12, teeth=9, spokes=6)
            axial_propeller(hub, blades, pivot, R, turn, clock, F, 'clamp', .0150, .0080, aft=True, chord=.20, stations=14, n=8)
        rotors.append((hub, blades))
    return [k, head], rig, rotors


def saddle(k, F):
    """The clamp fairing that carries a boom on the wing: upper and lower shells bolted together through both spars."""
    s = g.Body([(-.265, .0262, .0262, -.0262), (-.20, .0285, .0290, -.0330), (-.09, .0325, .0330, -.0520), (.06, .0335, .0340, -.0540), (.17, .0295, .0300, -.0400), (.255, .0262, .0262, -.0262)],
               nose=(.010, .0020, .0020, .0020), tail=(.012, .0020, .0020, .0020), part=-.004, squared=(2.3, 2.3))
    g.skin(k, s, [(180, F.shell)], along=8, ring=16, caps=(F.black, F.black))
    for side in (1, -1):
        zs = s.stations(14, -.255, .245)
        g.body_line(k, s, [(z, side * 90) for z in zs], .0011, F.seam)
        for z in (.085, -.100):
            p, n = s.point(z, side * 38), s.normal(z, side * 38)
            g.flush_screw(k, p, n, .0027, F.seam, F.steel)
            p, n = s.point(z, side * 142), s.normal(z, side * 142)
            g.flush_screw(k, p, n, .0027, F.seam, F.steel)


def pod(k, F, z, m, front):
    """A lift motor's mount on the boom: a streamlined clamp with the speed controller inside, scoop, motor plate."""
    with k.at((0, 0, z)):
        rows = [(-.092, .0255, .0255, -.0255), (-.050, .0330, .0300, -.0300), (0, .0385, .0320, -.0330), (.035, .0360, .0300, -.0320)]
        rows += [(.062, .0300, .0260, -.0270)] if front else [(.078, .0255, .0255, -.0255)]
        b = g.Body(rows, nose=(.034, .0290, .0250, .0260) if front else (.010, .0022, .0022, .0022), tail=(.012, .0022, .0022, .0022), part=0.0, squared=(2.4, 2.4))
        g.skin(k, b, [(180, m)], along=7, ring=16, caps=(F.black, None if front else F.black))
        zs = b.stations(16, -.080, .058 if front else .068)
        for s in (1, -1):
            g.body_line(k, b, [(q, s * 90) for q in zs], .0010, F.seam)
            for q in (-.055, .040):
                g.flush_screw(k, b.point(q, s * 128), b.normal(q, s * 128), .0021, F.seam, F.steel)
            with k.at((0, 0, 0), mirror=s < 0):
                g.scoop(k, b.point(.018, 100), b.normal(.018, 100), NOSE, (.0200, .0080, .0340), F, m=m)
        k.revolve([(.0350, .0120), (.0352, .0290), (.0330, .0330)], m, seg=36)       # collar up to the motor plate
        k.plate(d.circle(.0345, d.segs(32), phase=.1), .0030, F.anod, bevel=.0006, y=.0330)
        with k.at((0, 0, -.052), UP, NOSE):                                          # leads leave the pod in a grommet
            k.slab((0, .0280, 0), (.0160, .0060, .0090), F.rubber, r=.0035, top=.0015, rings=1)
        d.motor_leads(k, (0, .0395, -.0290), (0, .0290, -.0520), .0014, F, side=PORT, sag=-.0030)


def socket(k, F):
    """The fin's socket on the end of the boom, closed by a white tail light."""
    b = g.Body([(-.992, .0190, .0210, -.0190), (-.955, .0265, .0290, -.0262), (-.900, .0290, .0325, -.0290), (-.815, .0285, .0315, -.0285), (-.752, .0255, .0255, -.0255)],
               nose=(.012, .0022, .0022, .0022), tail=(.028, .0130, .0140, .0130), part=0.0, squared=(2.2, 2.2))
    g.skin(k, b, [(180, F.panel)], along=7, ring=14, caps=(F.panel, F.black))
    for s in (1, -1):
        for z in (-.915, -.790):
            g.flush_screw(k, b.point(z, s * 80), b.normal(z, s * 80), .0021, F.seam, F.steel)
    d.lamp(k, (0, .0010, -.9918), TAIL, (.0080, .0080, .0035), 'white', F, fore=UP)


def skid(k, F, *a):
    from drone_multirotor_parts import skid_gear
    skid_gear(k, F, *a)


def turret(k, head, P, F, body):
    """A stabilised ball turret let into the belly: collar with its seal, pitch bearings, and the ball with a daylight zoom
    camera, a thermal camera and a range finder behind one flat front plate."""
    P = Vector(P)
    r = .0460
    k.revolve([(.0505, -.0040), (.0522, -.0056), (.0585, -.0052), (.0640, -.0012), (.0668, .0070), (.0685, .0300)], F.dark, P, UP, seg=60)
    k.revolve([(.0488, .0200), (.0488, -.0032), (.0505, -.0040)], F.rubber, P, UP, seg=60)
    for s in (1, -1):                                        # the pitch bearings reach down past the collar
        k.revolve([(.0150, -.0020), (.0150, .0040), (.0130, .0058), (0, .0058)], F.anod, P + Vector((s * .0500, 0, 0)), (s, 0, 0), seg=36)
        for y in (-.0085,):
            d.screw(k, P + Vector((s * .0558, y, 0)), (s, 0, 0), .0022, F.steel, 'torx')
    for i in range(6):
        t = d.TAU * (i + .5) / 6
        p = Vector((math.cos(t) * .0613, -.0032, math.sin(t) * .0613))
        g.flush_screw(k, P + p, Vector((math.cos(t) * .59, -.81, math.sin(t) * .59)), .0016, F.seam, F.steel)
    # the ball, drawn about the line of sight
    flat = .0310
    rim = math.sqrt(r * r - flat * flat)
    prof = [(r * math.sin(t), -r * math.cos(t)) for t in np.linspace(0, math.pi - math.asin(rim / r), 18)]
    head.revolve(prof[:10], F.dark, P, NOSE, seg=52)
    head.revolve(prof[9:], F.dark, P, NOSE, seg=52)
    head.revolve([(r * 1.0012, -.0004), (r * 1.0012, .0004)], F.seam, P, NOSE, seg=56)
    head.revolve([(rim, flat), (rim * .985, flat + .0016), (rim * .93, flat + .0018), (rim * .915, flat + .0004)], F.anod, P, NOSE, seg=56)
    head.revolve([(rim * .915, flat + .0004), (0, flat + .0004)], F.black, P, NOSE, seg=44)
    f = flat + .0004
    d.lens(head, P + Vector((0, -.0140, f)), NOSE, .0138, F, hood=.36, seg=40)     # low on the plate: it sees past the belly when level
    d.eye(head, P + Vector((.0205, -.0050, f)), NOSE, .0068, F.black, patch='thermal', seg=28, depth=.10)
    d.eye(head, P + Vector((-.0200, -.0060, f)), NOSE, .0052, F.black, depth=.10)
    d.eye(head, P + Vector((-.0085, .0130, f)), NOSE, .0040, F.black, patch='thermal', depth=.10)
    for i in range(6):
        t = d.TAU * i / 6 + .2
        d.screw(head, P + Vector((math.cos(t) * rim * .957, math.sin(t) * rim * .957, flat + .0017)), NOSE, .0009, F.steel, 'torx')


# ---------------------------------------------------------------- T / 01, 1.8 m high-wing trainer

def high_wing():
    S, F = SPECS['high_wing'], d.Finish(WHITE, '#d3dadb', accent='#d8401f')
    k, rig = d.Kit('Airframe__body'), g.Movers()
    red, ink = F.accent, d.mat('paint', '#24323b')
    body = g.Body([(-.660, .0105, .0910, .0550), (-.550, .0310, .0980, .0280), (-.400, .0460, .1020, .0040), (-.290, .0580, .1070, -.0150), (-.210, .0690, .1170, -.0330),
                   (-.120, .0820, .1460, -.0500), (-.060, .0890, .1650, -.0580), (0, .0950, .1730, -.0640), (.130, .1015, .1755, -.0690), (.195, .1010, .1720, -.0680),
                   (.250, .0980, .1520, -.0650), (.335, .0890, .1130, -.0570), (.480, .0710, .1170, -.0290), (.560, .0620, .1210, -.0060), (.608, .0590, .1180, .0020)],
                  nose=(.016, .0130, .0130, .0130), tail=(.010, .0060, .0080, .0080),
                  part=lerp_table([(-.66, .072), (-.40, .054), (-.10, .022), (.13, .016), (.30, .026), (.50, .046), (.608, .060)]),
                  squared=(lerp_table([(-.66, 2.2), (-.25, 2.7), (.10, 3.2), (.28, 3.0), (.45, 2.4), (.608, 2.05)]), lerp_table([(-.66, 2.2), (-.1, 2.8), (.2, 2.8), (.608, 2.05)])))
    old = d.table([(-.66, .073, .016), (-.55, .062, .034), (-.29, .042, .057), (-.095, .016, .071), (.13, .012, .081), (.32, .023, .082), (.48, .041, .068), (.608, .0585, .052)])
    line = lambda q: lambda z: body.degree(z, float(old(z)[0] + old(z)[1] * q))
    g.skin(k, body, [(line(.52), F.shell), (line(.27), red), (line(.09), F.shell), (line(-.20), ink), (180, F.shell)], along=40, ring=48, z=[*np.linspace(-.24, -.08, 9), *np.linspace(.18, .35, 11)], caps=(F.shell, None))
    # nose bowl: two cooling inlets beside the spinner, the motor behind it
    front = g.section_ring(body, body.z1, 48)
    with k.at((0, 0, body.z1), NOSE, UP):
        hole = lambda sx: [(sx * .0335 + x, .0600 + z) for x, z in d.rounded(.0130, .0320, .0060, 4)]
        k.plate([(-p.x, p.y) for p in front], .0060, F.shell, holes=[hole(1), hole(-1), d.circle(.0205, 32, (0, .0600))], y=-.0060, side=F.black)
        k.plate([(x, .0600 + z) for x, z in d.rounded(.0960, .0760, .0340, 6)], .0010, F.black, y=-.0180)
    if not d.LOW:
        for z in (.4850,):                                   # cowl joint, its screws and the louvres that let the air out below
            g.body_line(k, body, [(z, a) for a in range(-180, 181, 8)], .0014, F.seam)
            for a in (-150, -100, -55, -20, 20, 55, 100, 150):
                g.flush_screw(k, body.point(z + .008, a), body.normal(z + .008, a), .0017, F.seam, F.steel)
        for s in (1, -1):
            with k.at((0, 0, 0), mirror=s < 0):
                p, n = body.point(.520, 128), body.normal(.520, 128)
                with k.at(p - n * .0006, n, UP):
                    d.slots(k, .0420, .0170, 5, F, F.black, thick=.0016)
        with k.at(body.point(.500, 180) + Vector((0, .0010, 0)), body.normal(.500, 180), NOSE):
            d.slots(k, .0420, .0240, 5, F, F.black, thick=.0030)
        for a in (40, -40):
            g.scoop(k, body.point(.545, a) - body.normal(.545, a) * .0005, body.normal(.545, a), NOSE, (.0180, .0070, .0300), F, m=F.shell)
    # glazing: windscreen, two side windows and a quarter light each side, rear window
    at = lambda z, y: (z, body.degree(z, y))
    pillar = F.panel
    ws = [at(.3260, .1000), at(.2170, .1560)]
    g.pane(k, body, [ws[0], ws[1], (ws[1][0], -ws[1][1]), (ws[0][0], -ws[0][1])], .010, F.glass, F, lift=.0007, seam=.0013, gasket=F.rubber, step=.014, rings=5)
    g.pane(k, body, [(-.1290, 50), (-.2000, 54), (-.2000, -54), (-.1290, -50)], .010, F.glass, F, lift=.0007, seam=.0013, gasket=F.rubber, step=.014, rings=4)
    for s in (1, -1):
        with k.at((0, 0, 0), mirror=s < 0):
            for c in ([at(.2960, .0930), at(.1420, .0900), at(.1420, .1500), at(.2090, .1500)],
                      [at(.1240, .0900), at(.0160, .0920), at(.0300, .1490), at(.1240, .1500)],
                      [at(-.0020, .0930), at(-.0900, .0970), at(-.0560, .1330), at(.0090, .1480)]):
                g.pane(k, body, c, .0085, F.glass, F, lift=.0007, seam=.0013, gasket=F.rubber, step=.014, rings=4)
            # the cabin door: joint, hinges and handle
            door = [(.1330, .1540), (.1330, .0200), (.1330, -.0280), (.0100, -.0280), (.0060, .0200), (.0080, .0860), (.0220, .1530)]
            pts = []
            for a, b in zip(door, door[1:]):
                pts += [at(a[0] + (b[0] - a[0]) * i / 8, a[1] + (b[1] - a[1]) * i / 8) for i in range(8)]
            g.body_line(k, body, [*pts, at(*door[-1])], .0011, F.seam)
            for y in (.0650, .0000):
                p, n = body.point(*at(.1335, y)), body.normal(*at(.1335, y))
                with k.at(p, n, UP):
                    k.slab((0, .0004, 0), (.0100, .0020, .0140), F.anod, r=.0018, top=.0006, rings=1, k=2)
                    k.revolve([(.0014, -.0070), (.0014, .0070)], F.steel, (0, .0016, 0), NOSE, seg=8)
            p, n = body.point(*at(.0270, .0700)), body.normal(*at(.0270, .0700))
            with k.at(p, n, NOSE):
                k.slab((0, .0008, 0), (.0060, .0024, .0200), F.anod, r=.0028, top=.0010, rings=1, k=3)
            for z in (-.2500, -.3600, -.4700):               # frames show through the skin as screw rows
                for y in (.0100, .0850):
                    q = at(z, float(old(z)[0] + old(z)[1] * (.75 if y > .05 else -.55)))
                    g.flush_screw(k, body.point(*q), body.normal(*q), .0013, F.seam, F.steel)
    # belly: battery door with two latches
    loop, on = g.pane(k, body, [(.200, 156), (.200, 204), (.050, 204), (.050, 156)], .012, F.panel, F, lift=.0007, step=.016, rings=4)
    for z in (.085, .165):
        k.revolve([(.0070, 0), (.0070, .0016), (.0060, .0022), (0, .0022)], F.anod, body.point(z, 180), DOWN, seg=20)
        k.disc(body.point(z, 180) + Vector((0, -.0023, 0)), DOWN, .0054, 'screw', '#c9ced0', seg=16)
    g.body_decal(k, body, -.100, 180, (.058, .022), 'plate')
    g.body_decal(k, body, -.300, 90, (.060, .030), S['marking'], up=UP)
    g.body_decal(k, body, -.300, -90, (.060, .030), S['marking'], up=UP)
    g.body_decal(k, body, .415, 0, (.052, .0195), 'caution')
    g.blade_aerial(k, body.point(-.275, 0), body.normal(-.275, 0), NOSE, .040, .030, F)
    # wing on the cabin roof
    w = g.Wing([(0, .172, .195, .308), (.63, .1938, .180, .285), (.84, .201, .112, .190), (.90, .2125, .068, .115)],
               thick=lambda q: .118 - .014 * q, camber=.024, blend=.040, tip=.050, washout=2.0)
    flap = g.Cut(.118, .450, g.hinge_at_z(w, .118, .450, -.0330, -.0330), gap=.0011)
    aileron = g.Cut(.464, .790, g.hinge_at_z(w, .464, .790, -.0330, -.0330), gap=.0011, movers=rig, node='DRONE_AILERON')
    tail = g.Wing([(0, .053, -.406, .206), (.279, .070, -.450, .144), (.305, .072, -.500, .090)], thick=.095, camber=0, blend=.020, tip=.036, even=True)
    elevator = g.Cut(.036, .258, g.hinge_at_z(tail, .036, .258, -.5300, -.5300), gap=.0010, movers=rig, node='DRONE_ELEVATOR')
    fin = g.Wing([(0, .061, -.327, .300), (0, .280, -.534, .100)], thick=.095, camber=0, blend=.01, tip=.030, even=False)
    rudder = g.Cut(.046, .184, g.hinge_at_z(fin, .046, .184, -.5480, -.5740), gap=.0010, movers=rig, node='DRONE_RUDDER', single=True, way=STARBOARD)
    foot = body.point(.075, body.degree(.075, -.0340))
    for s in (1, -1):
        with k.at((0, 0, 0), mirror=s < 0):
            g.skins(k, w, [(.694, F.shell), (.716, red), (.748, F.shell), (w.S, red)], [flap, aileron], F, front=12, aft=4, marks=[(.300, .018), (.594, .013), (.640, .018)])
            g.linkage(k, w, flap, .300, -1, F, reach=.062, size=(.034, .044), high=.0125)
            g.linkage(k, w, aileron, .640, -1, F, reach=.062, size=(.034, .044), high=.0125)
            g.skins(k, tail, [(.250, F.shell), (tail.S, red)], [elevator], F, front=9, aft=4, step=.06, marks=[(.060, .008)])
            g.root_fillet(k, tail, body, .008, F.shell, n=18, rings=5)
            # struts: a lug low on the fuselage, two under the wing
            g.lug(k, foot, body.normal(.075, body.degree(.075, -.0340)), NOSE, F, size=(.018, .040))
            a = foot + body.normal(.075, body.degree(.075, -.0340)) * .0085
            for x, z, chord, thick in ((.594, .110, .0170, .0070), (.594, -.006, .0145, .0060)):
                f = (w.at(x)[0][2] - z) / w.at(x)[1]
                p, n = w.point(x, f, -1), w.normal(x, f, -1)
                g.lug(k, p, n, (1, 0, 0), F, size=(.014, .024), high=.0065)
                g.strut(k, a + Vector((0, 0, .0085 if z > .05 else -.0085)), p + n * .0080, chord, thick, F.shell, F)
            for x in (.300,):                                # jury struts steady the middle of the lift struts
                for z0, z1 in ((.110, .0835), (-.006, .0665)):
                    q = (x - a.x) / (.594 - a.x)
                    f = (w.at(x)[0][2] - (z0 + z1) / 2) / w.at(x)[1]
                    p = w.point(x, f, -1)
                    b = a + Vector((0, 0, .0085 if z0 > .05 else -.0085))
                    e = w.point(.594, (w.at(.594)[0][2] - z0) / w.at(.594)[1], -1)
                    m = b + (e - b) * q
                    k.tube([m, p], .0022, F.shell, seg=8, caps=(False, False))
                    k.revolve([(.0050, -.0012), (.0050, .0012), (.0030, .0024)], F.anod, p, w.normal(x, f, -1), seg=14)
                    k.revolve([(.0058, -.0060), (.0066, -.0040), (.0066, .0040), (.0058, .0060)], F.anod, m, (e - b), seg=14)
            # seat of the wing on the cabin
            rail = [w.point(body.side(w.point(.09, f, -1).y - .002, w.at(.09)[0][2] - f * w.at(.09)[1]) + .001, f, -1) for f in np.linspace(.10, .92, 14)]
            k.tube([p + Vector((0, .0005, 0)) for p in rail], .0024, F.rubber, seg=7)
            main_leg(k, F, body, (.147, -.079, -.042), .051, .0340, rig)
    g.rib_line(k, w, 0.0, F.seam, width=.0022, h=(1,))       # the joint of the two panels
    for x in (.026, -.026):                                  # two bolts through the trailing edge, two dowel plates in front
        for f in (.13, .69):
            p, n = w.point(abs(x), f, 1), w.normal(abs(x), f, 1)
            p.x, n.x = x, math.copysign(n.x, x) if n.x else 0
            with k.at(p, n, NOSE):
                k.slab((0, .0002, 0), (.0300, .0014, .0260), F.panel, r=.0060, top=.0004, rings=1)
                k.revolve([(.0068, .0008), (.0068, .0020), (0, .0020)], F.steel, seg=20)
                d.screw(k, (0, .0020, 0), UP, .0040, F.anod, proud=.8)
    lights(k, w, F, w.S - .0010)
    d.lamp(k, w.point(0, .42, 1), UP, (.0140, .0110, .0080), 'red', F)
    g.puck(k, w.point(0, .27, 1) + Vector((0, .0002, 0)), .0230, F)
    p = w.point(.560, .004, 1)
    g.pitot(k, (-p.x, p.y - .001, p.z - .005), NOSE, .080, F, r=.0026)
    # fin and rudder
    g.skins(k, fin, [(.146, F.shell), (.164, red), (.180, F.shell), (fin.S, red)], [rudder], F, front=10, aft=4, step=.05)
    g.fin_fillet(k, fin, body, .010, F.shell)
    d.lamp(k, (0, .0730, -.6598), TAIL, (.0080, .0080, .0040), 'white', F, fore=UP)
    for cut, surf, s, h, start, side in ((elevator, tail, .060, 1, (.0400, .0800, -.4400), 1), (rudder, fin, .070, 1, (-.0350, .0880, -.4300), -1)):
        tip = g.horn(k, surf, cut, s, h, F, .0125)
        z = start[2]
        q = body.degree(z, start[1])
        p, n = body.point(z, side * q), body.normal(z, side * q)
        g.exit_slot(k, p, n, (tip - p).normalized() * -1, F)
        g.fuselage_rod(cut.rod(k), p + n * .0010, tip, surf.frame(s)[2], F)
    # nose leg: leading fork on a sprung strut, steering arm
    nose_leg(k, F, body, (0, -.0902, .389), .0398, .0270, .3380, rig)
    rotors = []
    node, pivot, turn, clock, _, R = S['rotors'][0]
    hub, blades = d.Kit(node + '__hub'), d.Kit(node + '__blades')
    d.outrunner(k, hub, pivot, .0185, -.0560, -.0125, F, up=NOSE, fore=UP, poles=8, teeth=6, spokes=6)
    axial_propeller(hub, blades, pivot, R, turn, clock, F, 'folding', .0130, .0062, stations=20, n=11, chord=.185)
    g.spinner(hub, pivot, .0235, .0280, -.0115, F, math.pi - clock, m=F.alloy, cuff=(.0125, .0060))
    rotors.append((hub, blades))
    return [k], rig, rotors


def main_leg(k, F, body, axle, r, wide, rig):
    """One bent aluminium spring from the belly out to the axle, with its clamp plate, axle and brake-less wheel."""
    x, y, z = axle
    inner = x - wide / 2 - .0070
    keel = body.point(z, 180).y - .0024
    path = ak.spline([(0, keel, z), (.030, keel, z), (.062, keel - .0006, z), (.095, (keel + y) / 2 + .0060, z), (inner - .0040, y + .0150, z), (inner, y + .0030, z), (inner + .0004, y - .0080, z)], 2 if d.LOW else 5)
    n = len(path)
    rows = []
    for i, p in enumerate(path):
        t = (path[min(i + 1, n - 1)] - path[max(0, i - 1)]).normalized()
        up = Vector((-t.y, t.x, 0))
        half = .0150 - .0050 * i / n
        rows.append([p + up * a + Vector((0, 0, b)) for a, b in ((.0015, half - .0008), (.0015, -half + .0008), (.0008, -half), (-.0008, -half), (-.0015, -half + .0008), (-.0015, half - .0008), (-.0008, half), (.0008, half))])
    k.rings(rows, F.alloy)
    with k.at((.0190, keel - .0016, z), DOWN, NOSE):
        k.slab((0, .0004, 0), (.0300, .0024, .0400), F.anod, r=.0040, top=.0006, rings=1, k=3)
        for q in (-1, 1):
            d.screw(k, (0, .0016, q * .0125), UP, .0026, F.steel)
    k.revolve([(.0025, inner - .0060), (.0025, x + wide / 2 + .0040)], F.steel, (0, y, z), PORT, seg=12)
    k.revolve([(.0060, inner - .0052), (.0060, inner - .0016)], F.steel, (0, y, z), PORT, seg=6)
    k.revolve([(0, inner - .0052), (.0060, inner - .0052)], F.steel, (0, y, z), PORT, seg=6)
    k.revolve([(.0050, inner + .0014), (.0050, x - wide / 2 + .0006)], F.brass, (0, y, z), PORT, seg=14)
    k.revolve([(.0050, x + wide / 2 - .0002), (.0050, x + wide / 2 + .0026), (.0040, x + wide / 2 + .0034), (0, x + wide / 2 + .0034)], F.steel, (0, y, z), PORT, seg=14)
    rig.hinge('DRONE_WHEELS', (0, y, z), PORT)              # both main wheels stand on one line: one part
    g.wheel(rig.kit('DRONE_WHEELS', k), axle, r, wide, F)


def nose_leg(k, F, body, axle, r, wide, back, rig):
    """The steered nose wheel: fork legs reaching forward to the axle, crown, sprung strut in its boot, tiller."""
    _, y, z = axle
    belly = body.point(back, 180).y
    crown = Vector((0, belly - .0170, back))
    half = wide / 2 + .0060
    fixed, k = k, rig.kit('DRONE_NOSE_STEER', k)
    rig.hinge('DRONE_NOSE_STEER', crown, DOWN)              # a positive angle steers to starboard, as the rudder does
    rig.hinge('DRONE_NOSE_WHEEL', axle, PORT, 'DRONE_NOSE_STEER')
    g.wheel(rig.kit('DRONE_NOSE_WHEEL', k), axle, r, wide, F)
    for s in (1, -1):
        with k.at((0, 0, 0), mirror=s < 0):
            path = ak.spline([(half, y, z), (half, y + r * .30, z - (z - back) * .42), (half * .92, crown.y - .0030, back + .0060), (half * .45, crown.y + .0010, back)], 2 if d.LOW else 5)
            f = d.table([(0, .0026, .0062), (.5, .0026, .0056), (1, .0034, .0060)])
            k.sweep(path, lambda i: d.rounded(*(2 * v for v in f(i / (len(path) - 1))), .0022, 2), F.alloy, up=(0, .8, .6))
            k.revolve([(.0066, half - .0030), (.0066, half + .0030)], F.alloy, axle, PORT, seg=18)
            k.revolve([(0, half - .0030), (.0066, half - .0030)], F.alloy, axle, PORT, seg=18)
            k.revolve([(.0066, half + .0030), (.0046, half + .0030)], F.alloy, axle, PORT, seg=18)
            k.revolve([(.0044, half + .0030), (.0044, half + .0054), (0, half + .0054)], F.steel, axle, PORT, seg=6)
            k.revolve([(.0036, wide / 2 - .0008), (.0036, half - .0028)], F.brass, axle, PORT, seg=12)
    with k.at(crown):
        k.slab((0, 0, 0), (half * 1.30, .0110, .0150), F.alloy, r=.0050, top=.0015, bottom=.0015, rings=1, k=3)
        k.revolve([(.0046, .0050), (.0046, .0200)], F.steel, seg=16)
        if not d.LOW:                                        # rubber boot over the spring
            zig = [(.0088 if i % 2 else .0066, .0062 + i * .0014) for i in range(9)]
            k.revolve([(.0050, .0056), *zig, (.0078, .0190)], F.rubber, seg=20)
    with fixed.at((0, belly + .0008, back), DOWN, NOSE):     # bearing plate
        fixed.slab((0, .0004, 0), (.0300, .0030, .0360), F.anod, r=.0060, top=.0008, rings=1, k=3)
        for sx in (-1, 1):
            for sz in (-1, 1):
                d.screw(fixed, (sx * .0106, .0018, sz * .0130), UP, .0016, F.steel)


# ---------------------------------------------------------------- G / 01, 2.8 m touring glider

def powered_glider():
    S, F = SPECS['powered_glider'], d.Finish(WHITE, '#d3dadb', accent='#d08a24')
    k, rig = d.Kit('Airframe__body'), g.Movers()
    gold, ink = F.accent, d.mat('paint', '#24323b')
    body = g.Body([(-.725, .0085, .0810, .0630), (-.590, .0160, .0880, .0480), (-.450, .0190, .0880, .0380), (-.310, .0220, .0850, .0290), (-.150, .0340, .0820, -.0060), (-.050, .0450, .0850, -.0330),
                   (.058, .0550, .0960, -.0560), (.130, .0670, .1220, -.0660), (.270, .0810, .1495, -.0710), (.340, .0840, .1530, -.0715), (.400, .0830, .1480, -.0690), (.480, .0750, .1260, -.0560),
                   (.550, .0610, .1010, -.0370), (.610, .0475, .0820, -.0190), (.6725, .0305, .0655, .0045)],
                  nose=(.002, .0002, .0002, .0002), tail=(.012, .0050, .0060, .0060),
                  part=lerp_table([(-.725, .072), (-.30, .056), (-.05, .028), (.10, .018), (.33, .022), (.60, .032), (.6725, .035)]), squared=(2.2, 2.25))
    old = d.table([(-.725, .072, .009), (-.59, .068, .020), (-.31, .057, .028), (-.15, .034, .044), (.01, .012, .062), (.16, .011, .081), (.33, .016, .088), (.48, .020, .075), (.60, .030, .054), (.6725, .035, .0305)])
    line = lambda q: lambda z: body.degree(z, float(old(z)[0] + old(z)[1] * q))
    g.skin(k, body, [(line(.30), F.shell), (line(.03), gold), (line(-.12), ink), (180, F.shell)], along=44, ring=44, z=[*np.arange(.026, .150, .0085), *np.arange(.490, .625, .0095)], caps=(F.shell, F.black))
    # one-piece canopy: smooth outline, dark frame, hinge side to starboard, latch to port
    n = 80
    u = lambda t: .3260 + .2560 * math.cos(t)
    half = lambda t: 70 * abs(math.sin(t)) ** .62 * (1 if math.sin(t) >= 0 else -1)
    shape = [(u(t), half(t)) for t in (d.TAU * (i + .5) / n for i in range(n))]
    grown = lambda e: [(.3260 + (z - .3260) * (1 + e / .256), a * (1 + e / .085)) for z, a in shape]
    if not d.LOW:
        g.pane(k, body, grown(.0065), .01, F.panel, F, lift=.0016, rings=2, dense=True, seam=.0007, gasket=F.seam)
    g.pane(k, body, shape, .01, F.glass, F, lift=.0028, seam=.0012, gasket=F.rubber, rings=8, dense=True)
    g.body_line(k, body, [(.3300 - .0240 * abs(a) / 70, a) for a in range(-68, 69, 4)], .0055, F.dark, lift=.0031)
    for z in (.200, .440):
        p, m = body.point(z, -75), body.normal(z, -75)
        with k.at(p, m, NOSE):
            k.slab((0, .0006, 0), (.0100, .0026, .0170), F.anod, r=.0020, top=.0008, rings=1, k=3)
            k.revolve([(.0016, -.0090), (.0016, .0090)], F.steel, (0, .0022, 0), NOSE, seg=8)
    p, m = body.point(.330, 76), body.normal(.330, 76)
    with k.at(p, m, NOSE):
        k.slab((0, .0006, 0), (.0090, .0022, .0220), F.black, r=.0040, top=.0007, rings=1, k=3)
        k.slab((0, .0020, .0020), (.0040, .0020, .0120), gold, r=.0018, top=.0006, rings=1, k=3)
    # nose: motor fixing screws, cooling scoops, outlet under the wing
    if not d.LOW:
        g.body_line(k, body, [(.6320, a) for a in range(-180, 181, 10)], .0011, F.seam, lift=.0005)
        for a in (45, 135, -45, -135):
            g.flush_screw(k, body.point(.6500, a), body.normal(.6500, a), .0016, F.seam, F.steel)
    for s in (1, -1):
        with k.at((0, 0, 0), mirror=s < 0):
            g.scoop(k, body.point(.610, 150) - body.normal(.610, 150) * .0005, body.normal(.610, 150), NOSE, (.0170, .0075, .0360), F, m=F.shell)
            q = body.degree(-.030, -.012)
            p, m = body.point(-.030, q), body.normal(-.030, q)
            with k.at(p - m * .0006, m, UP):
                d.slots(k, .0340, .0110, 4, F, F.black, thick=.0014)
    loop, on = g.pane(k, body, [(.300, 158), (.300, 202), (.160, 202), (.160, 158)], .012, F.panel, F, lift=.0007, step=.016, rings=4)
    for z in (.185, .275):
        k.revolve([(.0066, 0), (.0066, .0016), (.0056, .0022), (0, .0022)], F.anod, body.point(z, 180), DOWN, seg=20)
        k.disc(body.point(z, 180) + Vector((0, -.0023, 0)), DOWN, .0050, 'screw', '#c9ced0', seg=16)
    g.body_decal(k, body, -.060, 180, (.046, .0175), 'plate')
    q = body.degree(-.120, .056)
    for s in (1, -1):
        g.body_decal(k, body, -.120, s * q, (.044, .022), S['marking'], up=UP)
    # wing
    w = g.Wing([(0, .035, .178, .214), (.64, .062, .142, .163), (1.13, .102, .083, .105), (1.34, .136, .016, .063), (1.40, .181, -.030, .045)],
               thick=lambda q: .128 - .030 * q, camber=.028, blend=.045, tip=.012, washout=2.5, edge=.0006, end=.45)
    flap = g.Cut(.105, .590, .77, gap=.0010)
    aileron = g.Cut(.692, 1.080, .75, gap=.0009, movers=rig, node='DRONE_AILERON')
    tail = g.Wing([(0, .2460, -.575, .122), (.226, .2505, -.596, .095), (.280, .2525, -.624, .050)], thick=.090, camber=0, blend=.018, tip=.030, even=True)
    elevator = g.Cut(.0150, .2240, g.hinge_at_z(tail, .0150, .2240, -.6520, -.6520), gap=.0009, movers=rig, node='DRONE_ELEVATOR')
    fin = g.Wing([(0, .066, -.446, .258), (0, .249, -.597, .104)], thick=.090, camber=0, blend=.01, tip=0, even=False)
    rudder = g.Cut(.034, .158, g.hinge_at_z(fin, .034, .158, -.6120, -.6420), gap=.0009, movers=rig, node='DRONE_RUDDER', single=True, way=STARBOARD)
    L = w.S / 1.4
    for s in (1, -1):
        with k.at((0, 0, 0), mirror=s < 0):
            g.skins(k, w, [(1.078 * L, F.shell), (1.113 * L, gold), (1.162 * L, F.shell), (w.S, gold)], [flap, aileron], F, front=12, aft=4, step=.09, marks=[(.330, .017), (.560, .006), (.880, .015)])
            g.root_fillet(k, w, body, .016, F.shell)
            g.linkage(k, w, flap, .330, -1, F, reach=.044, size=(.032, .030), high=.0105)
            g.linkage(k, w, aileron, .880, -1, F, reach=.036, size=(.028, .024), high=.0095)
            g.rib_line(k, w, .640, F.seam, width=.0013)      # outer panel plugs in here
            for a, b in (((.300, .46), (.520, .46)), ((.300, .50), (.520, .50))):         # airbrake, closed
                g.span_line(k, w, a[0], b[0], a[1], F.seam, width=.0008)
            for x in (.300, .520):
                g.strip(k, [w.point(x, f, 1) for f in (.46, .50)], [w.normal(x, f, 1) for f in (.46, .50)], .0008, F.seam)
            g.skins(k, tail, [(tail.S, F.shell)], [elevator], F, front=8, aft=3, step=.06, marks=[(.034, .008)])
            spat_leg(k, F, body, (.090, -.120 + .032, .087), .032, .0190)
    lights(k, w, F, w.S - .0005, f=.35, size=(.0130, .0044, .0034))
    d.lamp(k, body.point(-.180, 0), body.normal(-.180, 0), (.0130, .0090, .0070), 'red', F)
    g.blade_aerial(k, body.point(-.265, 0), body.normal(-.265, 0), NOSE, .034, .026, F)
    p = w.point(.560, .004, 1)
    g.pitot(k, (-p.x, p.y - .001, p.z - .004), NOSE, .070, F, r=.0022)
    # fin, rudder, and the fairing that carries the tailplane
    g.skins(k, fin, [(.128, F.shell), (.146, gold), (.158, F.shell), (fin.S, gold)], [rudder], F, front=9, aft=4, step=.05)
    g.fin_fillet(k, fin, body, .0055, F.shell)
    bullet = g.Body([(-.716, .0040, .2500, .2430), (-.690, .0085, .2555, .2350), (-.640, .0120, .2572, .2300), (-.590, .0110, .2565, .2320), (-.556, .0050, .2520, .2420)],
                    nose=(.018, .0048, .0045, .0045), tail=(.016, .0034, .0030, .0030), part=.2462, squared=(2.1, 2.1))
    g.skin(k, bullet, [(180, F.shell)], along=16, ring=20, caps=(F.shell, F.shell))
    d.screw(k, bullet.point(-.600, 0), UP, .0022, F.steel, 'torx')
    d.screw(k, bullet.point(-.632, 0), UP, .0022, F.steel, 'torx')
    d.lamp(k, (0, .0725, -.7248), TAIL, (.0070, .0070, .0035), 'white', F, fore=UP)
    tip = g.horn(k, tail, elevator, .034, -1, F, .0105)
    p = fin.point(.105, .30, -1)
    m = fin.normal(.105, .30, -1)
    g.exit_slot(k, p, m, (tip - p).normalized() * -1, F, long=.024)
    g.fuselage_rod(elevator.rod(k), p + m * .0008, tip, PORT, F)
    tip = g.horn(k, fin, rudder, .052, 1, F, .0110)
    q = body.degree(-.490, .0700)
    p, m = body.point(-.490, -q), body.normal(-.490, -q)
    g.exit_slot(k, p, m, (tip - p).normalized() * -1, F, long=.024)
    g.fuselage_rod(rudder.rod(k), p + m * .0008, tip, UP, F)
    nose_spat(k, F, body, (0, -.095, .438), .025, .0160, rig)
    rotors = []
    node, pivot, turn, clock, _, R = S['rotors'][0]
    hub, blades = d.Kit(node + '__hub'), d.Kit(node + '__blades')
    axial_propeller(hub, blades, pivot, R, turn, clock, F, 'folding', .0190, .0060, stations=20, n=11, chord=.20)
    g.spinner(hub, pivot, .0296, .0280, -.0225, F, math.pi - clock, m=F.alloy, cuff=(.0130, .0070))
    rotors.append((hub, blades))
    return [k], rig, rotors


def spat(k, F, axle, r, wide, m, long=1.62, low=.62):
    """A wheel fairing in two halves round a tyre that shows below it."""
    top, bottom = r * 1.13, -r * low
    with k.at(axle):
        b = g.Body([(-r * long * 1.25, .0020, r * .34, -r * .18), (-r * .85, wide * .62, top * .80, bottom * .92), (0, wide * .84, top, bottom), (r * .70, wide * .80, top * .86, bottom * .94), (r * long, wide * .30, r * .30, -r * .34)],
                   nose=(r * .55, wide * .28, r * .26, r * .28), tail=(r * .10, .0010, .0020, .0020), part=0.0, squared=(2.2, 3.0))
        g.skin(k, b, [(180, m)], along=18, ring=24, caps=(m, m))
        for s in (1, -1):
            g.body_line(k, b, [(z, s * 78) for z in np.linspace(-r * 1.6, r * 1.35, 16)], .0008, F.seam)
            d.screw(k, b.point(0, s * 95), (s, 0, 0), r * .085, F.steel)
    g.wheel(k, axle, r, wide, F)


def spat_leg(k, F, body, axle, r, wide):
    """A faired spring leg from the fuselage to the wheel fairing."""
    x, y, z = axle
    a = body.point(z, body.degree(z, -.0300))
    a = a - body.normal(z, body.degree(z, -.0300)) * .003
    path = ak.spline([a, a.lerp(Vector((x - wide * .5, y + r * .30, z)), .5) + Vector((0, .0035, 0)), (x - wide * .40, y + r * .30, z)], 3 if d.LOW else 6)
    sec = ak.naca(0, .3, .26, 5 if d.LOW else 9)
    n, rows = len(path), []
    for i, p in enumerate(path):
        t = (path[min(i + 1, n - 1)] - path[max(0, i - 1)]).normalized()
        up = t.cross(Vector((0, 0, 1))).normalized() * -1
        c = .0270 - .0060 * i / n
        rows.append([p + Vector((0, 0, (.40 - u) * c)) + up * v * c for u, v in sec])
    k.rings(rows, F.shell)
    # the turn of the skin where the leg leaves the fuselage
    m = body.normal(z, body.degree(z, -.0300))
    with k.at(a + m * .0032, m, NOSE):
        k.slab((0, 0, -.0020), (.0160, .0022, .0360), F.shell, r=.0078, top=.0012, rings=2, k=4)
        for s in (1, -1):
            g.flush_screw(k, (0, .0012, -.0020 + s * .0145), UP, .0013, F.seam, F.steel)
    spat(k, F, axle, r, wide, F.shell)


def nose_spat(k, F, body, axle, r, wide, rig):
    _, y, z = axle
    belly = body.point(z, 180).y
    rig.hinge('DRONE_NOSE_STEER', (0, belly, z), DOWN)
    k, fixed = rig.kit('DRONE_NOSE_STEER', k), k
    k.revolve([(.0050, y + r * .6 - belly), (.0050, .0030)], F.steel, (0, belly, z), UP, seg=14)
    fixed.revolve([(.0082, -.0050), (.0092, -.0010), (.0120, .0020)], F.rubber, (0, belly, z), UP, seg=20)
    spat(k, F, axle, r, wide, F.shell, long=1.75)


BUILD = {'vtol_pusher': vtol_pusher, 'high_wing': high_wing, 'powered_glider': powered_glider}

def as_specified(name, rig):
    """Every part that turns stands where the record says, to a hundredth of a millimetre."""
    found = [(n, parent, tuple(round(v, 5) for v in at), tuple(round(v, 6) + 0.0 for v in axis)) for n, (parent, at, axis) in rig.hinges.items()]
    wanted = {n: (parent, at, axis) for n, parent, at, axis, *_ in SPECS[name]['movers']}
    same = set(wanted) == {n for n, *_ in found} and all(
        parent == wanted[n][0] and math.dist(at, wanted[n][1]) < 2e-5 and math.dist(axis, wanted[n][2]) < 5e-6 for n, parent, at, axis in found)
    if not same:
        raise SystemExit(f'{name}: write these into drone_fixedwing_spec.py\n' + '\n'.join(repr(q) for q in found))


if __name__ == '__main__':
    a = sys.argv[sys.argv.index('--') + 1:]
    name, path = a[0], a[1]
    d.FINE = {'vtol_pusher': .62}.get(name, 1.0)
    d.start()
    still, rig, turning = BUILD[name]()
    as_specified(name, rig)
    solid = [k.object() for k in (*still, *rig.kits.values())]
    blades = []
    for h, b in turning:
        solid.append(h.object())
        blades.append(b.object())
    print('hidden faces dropped', [d.cull(o, 4) for o in solid])
    d.bake(solid, blades, distance=.075, samples=128)
    print('triangles', {n: t for n, t in ak.triangles().items() if '__' in n}, 'all', sum(ak.triangles().values()))
    if '--shots' not in a:
        d.export(path)
