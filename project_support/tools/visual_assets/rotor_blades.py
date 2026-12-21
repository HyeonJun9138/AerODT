"""Rotor, propeller and fan geometry drawn from design rules rather than copied shapes (2026-11-30).

A rotor here is laid out the way its designer would size it, from a few numbers per kind of rotor:

  solidity  sigma = B c / (pi R), the blade area over the disc. It sets the chord: a helicopter rotor is about 0.075,
            a lift propeller 0.11, a tiltrotor's proprotor 0.10, a ducted fan 0.5 and more.
  chord     helicopters and large multirotors keep one chord out to a swept, tapered tip; propellers and proprotors
            follow the ideal hover distribution (wider inboard, c ~ r^-n) and end in a rounded tip; a ducted fan's
            blade keeps its chord to a square tip that runs close to the duct wall.
  twist     propellers, proprotors and fans have the ideal twist of one geometric pitch, tan(theta) ~ 1/r (high at
            the root, low at the tip); helicopter blades have a linear twist of about -10 degrees, root to tip.
  section   a four-digit NACA section, thick and cambered at the root and thin at the tip (symmetric for a helicopter).
  root      the section turns into a round shank that enters the spinner or the blade grip.
  edges     a metal erosion strip on the leading edge of the outer blade, as on real composite blades; a painted tip
            band where the operator would paint one.

Each blade is drawn with its leading edge into the turn and raised by its pitch, so the rotor pushes along +Y of its
own frame. Nothing here is an aerodynamic model: it is the shape such a design would have, for drawing.
"""
from __future__ import annotations

import math

import numpy as np

# sigma: solidity at 3/4 radius; taper: chord ~ (0.75 R / r) ** taper inboard; pitch75 and twist in degrees;
# t_root / t_tip: thickness over chord; camber: max camber over chord; tip: 'round', 'square', 'swept', 'scimitar'
KINDS = {
    'lift': dict(sigma=.11, taper=.55, helix=True, pitch75=12, t_root=.22, t_tip=.08, camber=.045, tip='round',
                 shank=.11, strip=.30),
    'cruise': dict(sigma=.13, taper=.4, helix=True, pitch75=28, t_root=.22, t_tip=.07, camber=.04, tip='scimitar',
                   shank=.13, strip=.30),
    'proprotor': dict(sigma=.10, taper=.5, helix=True, pitch75=18, t_root=.22, t_tip=.08, camber=.04, tip='round',
                      shank=.12, strip=.30),
    'fan': dict(sigma=.55, taper=.12, helix=True, pitch75=30, t_root=.12, t_tip=.06, camber=.05, tip='square',
                shank=0.0, strip=.0),
    'multirotor': dict(sigma=.085, taper=0, helix=False, pitch75=8, twist=-10, t_root=.14, t_tip=.10, camber=.02,
                       tip='swept', shank=.08, strip=.25),
    'multirotor_fixed': dict(sigma=.085, taper=.15, helix=True, pitch75=10, t_root=.16, t_tip=.10, camber=.03,
                             tip='swept', shank=.08, strip=.25),
    'heli': dict(sigma=.075, taper=0, helix=False, pitch75=8, twist=-10, t_root=.12, t_tip=.10, camber=.02,
                 tip='swept', shank=.07, strip=.2),
}


def naca(points: int, thickness: float, camber: float, camber_at: float = .4):
    """Closed section: upper surface trailing edge -> leading edge, then lower surface back. (x, z) chord
    fractions, x 0 at the leading edge, cosine spaced so the nose is round. Finite trailing edge."""
    beta = np.linspace(0, math.pi, points)
    x = (1 - np.cos(beta)) / 2
    yt = 5 * thickness * (.2969 * np.sqrt(x) - .126 * x - .3516 * x ** 2 + .2843 * x ** 3 - .1015 * x ** 4)
    if camber:
        p = camber_at
        yc = np.where(x < p, camber / p ** 2 * (2 * p * x - x ** 2), camber / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * x - x ** 2))
    else:
        yc = np.zeros_like(x)
    upper = np.c_[x, yc + yt][::-1]          # TE .. LE
    lower = np.c_[x, yc - yt][1:-1]          # LE+ .. TE-
    return np.r_[upper, lower]


def ring(points: int):
    """The same number of points round a circle, in the order of naca(): from the trailing edge over the top."""
    n = 2 * points - 2
    a = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return np.c_[(1 + np.cos(a)) / 2, np.sin(a) / 2]       # x 1 at the 'trailing edge', round to 0 at the 'leading'


def design(kind: str, radius: float, blades: int):
    """The kind's numbers and its chord at 3/4 radius. A proprotor or propeller with many blades carries more
    solidity (0.025 a blade, as on multi-blade turboprop and tiltrotor propellers), else its blades would be slivers."""
    k = dict(KINDS[kind])
    if kind in ('proprotor', 'cruise', 'lift'):
        k['sigma'] = max(k['sigma'], .025 * blades)
    c75 = k['sigma'] * math.pi * radius / blades
    return k, c75


def blade(kind: str, radius: float, blades: int, azimuth: float, turn: int, *, root: float, hub: float,
          stations: int = 22, points: int = 13, tip_band: float = 0.0):
    """One blade in its rotor's frame (shaft +Y, hub at the origin).

    root  where the airfoil starts (m from the axis): inboard of it the shank, from `hub` (inside the spinner or the
          grip) out to it.
    Returns vertices and a dict of triangle lists by part: 'blade', 'strip' (leading-edge erosion strip), 'tip'
    (painted tip band, if `tip_band` > 0 as a fraction of the radius)."""
    k, c75 = design(kind, radius, blades)
    # spanwise stations: shank (3), then the airfoil, closer towards the tip
    shank = [hub, hub + .35 * (root - hub), root] if k['shank'] and root > hub else [root]
    s = np.linspace(0, 1, stations)
    span = root + (radius - root) * np.sin(s * math.pi / 2) ** 1.2
    radii = np.r_[shank[:-1], span]
    f = radii / radius
    # chord
    if k['taper']:
        # the ideal hover chord, wider inboard, held to 1.35 x the 3/4-radius chord (a real blade's widest point)
        chord = c75 * np.clip((.75 / np.maximum(f, .05)) ** k['taper'], 0, 1.35)
    else:
        chord = np.full_like(f, c75)
    tip = k['tip']
    if tip == 'round':
        chord = np.where(f > .86, chord * np.sqrt(np.clip(1 - ((f - .86) / .14) ** 2, .22, 1)), chord)
    elif tip == 'scimitar':
        chord = np.where(f > .8, chord * np.sqrt(np.clip(1 - ((f - .8) / .2) ** 2, .2, 1)), chord)
    elif tip == 'swept':
        chord = np.where(f > .93, chord * (1 - .45 * (f - .93) / .07), chord)
    # sweep of the quarter chord, aft, as a fraction of the local chord
    if tip == 'swept':
        sweep = (np.clip(f - .93, 0, None) / .07) ** 1.3 * .55
    elif tip == 'scimitar':
        sweep = .9 * np.clip((f - .45) / .55, 0, 1) ** 2 - .15 * np.clip((f - .2) / .3, 0, 1)
    elif tip == 'square':
        sweep = .12 * np.clip((f - .4) / .6, 0, 1)
    else:
        sweep = np.zeros_like(f)
    # pitch
    if k['helix']:
        pitch = np.degrees(np.arctan(math.tan(math.radians(k['pitch75'])) * .75 / np.maximum(f, .08)))
        pitch = np.minimum(pitch, 62)
    else:
        pitch = k['pitch75'] + k['twist'] * (f - .75)
    thick = np.interp(f, [radii[len(shank) - 1] / radius, 1], [k['t_root'], k['t_tip']])
    e_r = np.array([math.cos(azimuth), 0, math.sin(azimuth)])
    up = np.array([0, 1.0, 0])
    forward = turn * np.cross(up, e_r)            # the way this blade moves
    rings = []
    shank_r = .5 * k['t_root'] * chord[len(shank) - 1] if k['shank'] else 0
    for i, r in enumerate(radii):
        foil = naca(points, thick[i], k['camber'] * min(1, f[i] / .5))
        if i < len(shank) - 1:                    # the round shank, turning into the root section
            blend = i / (len(shank) - 1)
            circle = ring(points) * [2 * shank_r / max(chord[i], 1e-9), 2 * shank_r / max(chord[i], 1e-9)]
            circle[:, 0] += .25 - shank_r / max(chord[i], 1e-9)      # centred on the quarter chord
            foil = circle * (1 - blend) + foil * blend
        x = (.25 - foil[:, 0]) * chord[i] - sweep[i] * chord[i]       # + towards the leading edge
        z = foil[:, 1] * chord[i]
        a = math.radians(pitch[i])
        rings.append(r * e_r + np.outer(x * math.cos(a) - z * math.sin(a), forward)
                     + np.outer(x * math.sin(a) + z * math.cos(a), up))
    rings = np.array(rings)
    n = rings.shape[1]
    vertices = rings.reshape(-1, 3)
    # which ring points are on the leading edge (x within 7 % of the chord)
    xs = naca(points, .1, 0)[:, 0]
    nose = xs < .07
    parts = {'blade': [], 'strip': [], 'tip': []}
    band_from = 1 - tip_band if tip_band else 2
    for i in range(len(radii) - 1):
        for j in range(n):
            a, b = i * n + j, i * n + (j + 1) % n
            c, d = a + n, b + n
            if tip_band and f[i] >= band_from - 1e-9:
                part = 'tip'
            elif k['strip'] and f[i] >= k['strip'] and nose[j] and nose[(j + 1) % n]:
                part = 'strip'
            else:
                part = 'blade'
            parts[part] += [[a, b, d], [a, d, c]]
    centre_root = len(vertices)
    centre_tip = centre_root + 1
    vertices = np.r_[vertices, [rings[0].mean(0)], [rings[-1].mean(0)]]
    for j in range(n):
        parts['blade'].append([centre_root, (j + 1) % n, j])
        a, b = (len(radii) - 1) * n + j, (len(radii) - 1) * n + (j + 1) % n
        parts['tip' if tip_band else 'blade'].append([centre_tip, a, b])
    tris = {key: np.array(v, int).reshape(-1, 3) for key, v in parts.items()}
    every = np.concatenate([t for t in tris.values() if len(t)])
    if signed_volume(vertices, every) < 0:
        tris = {key: t[:, ::-1] for key, t in tris.items()}
    return vertices, tris


def signed_volume(v, t):
    return float(np.einsum('ij,ij->i', v[t[:, 0]], np.cross(v[t[:, 1]], v[t[:, 2]])).sum()) / 6


def lathe(profile, segments=28):
    """A closed body of revolution about +Y from (radius, height) pairs, bottom to top."""
    profile = np.asarray(profile, float)
    angles = np.linspace(0, 2 * math.pi, segments, endpoint=False)
    vertices = np.array([[rad * math.cos(a), h, rad * math.sin(a)] for rad, h in profile for a in angles])
    tris = []
    for i in range(len(profile) - 1):
        for j in range(segments):
            a, b = i * segments + j, i * segments + (j + 1) % segments
            c, d = a + segments, b + segments
            tris += [[a, c, b], [b, c, d]]
    bottom, top = len(vertices), len(vertices) + 1
    vertices = np.r_[vertices, [[0, profile[0, 1], 0]], [[0, profile[-1, 1], 0]]]
    last = (len(profile) - 1) * segments
    for j in range(segments):
        tris.append([bottom, j, (j + 1) % segments])
        tris.append([top, last + (j + 1) % segments, last + j])
    tris = np.array(tris, int)
    return vertices, (tris if signed_volume(vertices, tris) >= 0 else tris[:, ::-1])


def along(vertices, origin, axis):
    """Lay a lathe body (built about +Y from the origin) along `axis` from `origin`."""
    axis = np.asarray(axis, float) / np.linalg.norm(axis)
    helper = np.array([0, 1.0, 0]) if abs(axis[1]) < .9 else np.array([1.0, 0, 0])
    side = np.cross(helper, axis)
    side /= np.linalg.norm(side)
    third = np.cross(axis, side)
    m = np.c_[side, axis, third]
    return vertices @ m.T + origin


def spinner(radius: float, length: float, base: float = -.35, segments: int = 32):
    """An ogive spinner of `radius` at the blade plane, `length` above it, a short skirt below."""
    profile = [(0, base * radius), (radius * .9, base * radius), (radius, base * .5 * radius), (radius, 0)]
    for t in np.linspace(.08, 1, 10):
        # tangent ogive: r = R * sqrt(1 - (h/L)^2) gives a soft, slightly pointed nose
        h = length * t
        profile.append((radius * math.sqrt(max(0, 1 - t ** 2)) * (1 - .12 * t ** 4), h))
    profile[-1] = (0, length)
    return lathe(profile, segments)


def rotor_head(radius: float, blades: int, phase: float, root: float, turn: int):
    """A helicopter or large multirotor head, all of it turning with the rotor: a hub plate, a grip out to each
    blade root with its pitch horn, a pitch link down to the rotating swashplate ring, and a beanie on top.
    Returns {part: (vertices, triangles)} in the rotor frame."""
    hub_r = max(.045 * radius, root * .45)
    parts = {}
    plate_v, plate_t = lathe([(0, -.12 * hub_r), (hub_r, -.12 * hub_r), (hub_r * 1.05, 0), (hub_r, .12 * hub_r),
                              (0, .12 * hub_r)], 32)
    beanie_v, beanie_t = lathe([(0, .1 * hub_r), (hub_r * .95, .12 * hub_r)] +
                               [(hub_r * .95 * math.cos(t), .12 * hub_r + .55 * hub_r * math.sin(t))
                                for t in np.linspace(.15, math.pi / 2, 7)], 32)
    swash_v, swash_t = lathe([(.55 * hub_r, -1.05 * hub_r), (.95 * hub_r, -1.05 * hub_r), (.95 * hub_r, -.9 * hub_r),
                              (.55 * hub_r, -.9 * hub_r)], 32)
    grips, links = [], []
    for b in range(blades):
        a = phase + 2 * math.pi * b / blades
        e_r = np.array([math.cos(a), 0, math.sin(a)])
        lead = turn * np.cross([0, 1, 0], e_r)
        gv, gt = lathe([(0, 0), (.16 * hub_r, 0), (.2 * hub_r, .4 * (root - .6 * hub_r)), (.17 * hub_r, root - .6 * hub_r),
                        (0, root - .6 * hub_r)], 12)
        grips.append((along(gv, e_r * .6 * hub_r, e_r), gt))
        # pitch horn: a short arm from the grip to the leading side; the link runs down from it to the swashplate
        horn_at = e_r * (.95 * hub_r) + lead * .35 * hub_r
        hv, ht = lathe([(0, 0), (.05 * hub_r, 0), (.05 * hub_r, .35 * hub_r), (0, .35 * hub_r)], 8)
        grips.append((along(hv, e_r * (.95 * hub_r), lead), ht))
        lv, lt = lathe([(0, 0), (.035 * hub_r, 0), (.035 * hub_r, .95 * hub_r), (0, .95 * hub_r)], 8)
        links.append((along(lv, horn_at + [0, -.95 * hub_r, 0], [0, 1, 0]), lt))
    parts['hub'] = merge([(plate_v, plate_t), (swash_v, swash_t)])
    parts['beanie'] = (beanie_v, beanie_t)
    parts['grip'] = merge(grips)
    parts['link'] = merge(links)
    return parts


def merge(items):
    vs, ts, base = [], [], 0
    for v, t in items:
        vs.append(v)
        ts.append(t + base)
        base += len(v)
    return np.concatenate(vs), np.concatenate(ts)
