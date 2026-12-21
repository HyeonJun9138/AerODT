"""Metrology of the fixed civilian library meshes, in their native length units.

Coordinate order is forward, up, starboard. Reference measurements only locate
pivots and seams. Configured SI dimensions are supplied by the electric package.
"""
from math import cos, pi, radians, sin, tan

MULTI = {
    # body length, beam, diagonal rotor station, forward station, mast height, skid drop
    "camera": (.265, .135, .60, .187734, .036, .096),
    "compact": (.16, .074, .35, .105, .021, .0525),
    "hex": (.410, .292, 1.20, .519615, .067, .28),
}
_KP_A = dict(span=7.35188, length=5.02, beam=1.162, height=1.226,
             center=.162, root=1.615, belly=0., front=2.14694, rear=-1.26346,
             forward_up=1.68404, aft_up=1.75361, boom=1.6253, shaft=.05713)
JOINED = {
    "kp2a": _KP_A,
    "kp2a_skid": dict(_KP_A, belly=-.00256),
    "kp2c": dict(span=2.4, length=1.6512, beam=.381, height=.389,
                 center=-.1317, root=.357, belly=-.17, front=.52223, rear=-.59108,
                 forward_up=.37975, aft_up=.40246, boom=.5306, shaft=.01865),
}
CONFIG = {**dict.fromkeys(JOINED, "vtol-front-tiltrotor"),
          "camera": "quadrotor-x", "compact": "quadrotor-x", "hex": "hexarotor-x"}


def boom_fit(d, lateral):
    """Return the KP-2A cross-section scale and wing datum above the root.

    Every station on a given rail shares one horizontal datum. The local
    wing camber at 35% chord lies inside the original KP-2A lower spar.
    """
    b = d["span_m"]
    scale = min(b/_KP_A["span"], .5*d["diameter_m"]/.83384)
    chord = d["area_m2"]/b*(1.28-1.12*abs(lateral)/b)
    camber = .02*(1.-(.05/.4)**2)-.10*sin(radians(d["incidence_deg"]))
    return scale, abs(lateral)*tan(radians(d["dihedral_deg"]))+chord*camber


def dimensions(d):
    key = d["shell"]
    if key in MULTI:
        _, w, _, _, _, clearance = MULTI[key]
        return d["width_m"]*.79, clearance*d["width_m"]/w
    p = JOINED[key]
    k = d["width_m"]/p["beam"]
    return p["height"]*k, (p["root"]-.43*p["height"]-p["belly"])*k


def boom_offsets(d):
    """Retain the motor stations unless the displaced spar leaves its saddle."""
    p = JOINED[d["shell"]]
    station = p["boom"]*d["span_m"]/p["span"]
    dx = (.32-d["wing_pct"]*.01)*d["length_m"] - station*(tan(radians(d["sweep_deg"]))-tan(radians(12)))
    return dx - max(-.258*d["length_m"], min(.127*d["length_m"], dx)), station*tan(radians(d["dihedral_deg"]))


def stations(d, wing_z):
    key = d["shell"]
    b = d["span_m"]
    if key in MULTI:
        _, w, arm, x, y, _ = MULTI[key]
        n = 6 if key=="hex" else 4
        for i in range(n):
            a = (i+.5)*2*pi/n
            fx = .5*cos(a) if n==6 else (1 if cos(a)>0 else -1)*x/arm
            fy = .5*sin(a) if n==6 else (1 if sin(a)>0 else -1)*(.25-fx*fx)**.5
            yield dict(x=fx*b, y=fy*b, z=y*d["width_m"]/w, spin=1 if i%2==0 else -1,
                       tilt=False, pusher=False, disk_up_m=0.)
        return
    p = JOINED[key]
    scale = b/p["span"]
    dx, dz = boom_offsets(d)
    for front in (True, False):
        for side in (-1, 1):
            up = p["forward_up" if front else "aft_up"]
            x = p["front" if front else "rear"]-p["center"]
            yield dict(x=x*d["length_m"]/p["length"]+dx, y=side*p["boom"]*scale,
                       z=wing_z+dz+(up-p["root"])*scale, spin=side if front else -side,
                       tilt=front, pusher=False, shaft_x_m=p["shaft"]*scale if front else 0.,
                       disk_up_m=(.40 if front else .19)*scale if key!="kp2c" else (.121 if front else .059)*scale)
