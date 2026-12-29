"""The ends of the branches: one twig of each kind with its side twigs, buds, leaves, needles or blossom, in 3D.

A spray grows along x from 0, spreads in y, and its leaves look up along z. Metres. A tree is a few hundred of them; the
picture atlas of the near trees shows the same ones from above, so that near trees and far pictures agree.
"""
import math

import numpy as np

from . import leaves as leaf
from .growth import merge, tube, unit

SHAPES = leaf.shapes()

# length of the spray, side twigs: spacing, reach against the length left, angle; leaf: size, spacing along a twig
SPRAYS = {
    'zelkova': dict(length=1.45, gap=0.085, reach=0.50, angle=52, droop=0.20, zig=0.10, arrange='flat', leaf='zelkova', size=0.082, every=0.026, stalk=0.004, sub=3, twig=0.0026),
    'oak': dict(length=1.30, gap=0.120, reach=0.52, angle=50, droop=0.08, zig=0.16, arrange='tip', leaf='oak', size=0.132, every=0.026, stalk=0.012, sub=1, twig=0.0034),
    'cherry': dict(length=1.45, gap=0.115, reach=0.46, angle=50, droop=0.16, zig=0.09, arrange='hang', leaf='cherry', size=0.106, every=0.031, stalk=0.022, sub=1, twig=0.0030),
    'maple': dict(length=1.20, gap=0.120, reach=0.56, angle=46, droop=0.12, zig=0.05, arrange='pairs', leaf='maple', size=0.078, every=0.055, stalk=0.034, sub=1, twig=0.0024),
    'plane': dict(length=1.55, gap=0.190, reach=0.44, angle=50, droop=0.10, zig=0.14, arrange='broad', leaf='plane', size=0.170, every=0.085, stalk=0.055, sub=0, twig=0.0040),
    'ginkgo': dict(length=1.35, gap=0.210, reach=0.38, angle=48, droop=0.04, zig=0.05, arrange='spur', leaf='ginkgo', size=0.066, every=0.045, stalk=0.040, sub=0, twig=0.0036),
    'hedge': dict(length=0.34, gap=0.030, reach=0.55, angle=48, droop=0.02, zig=0.10, arrange='round', leaf='round', size=0.034, every=0.0095, stalk=0.002, sub=0, twig=0.0013),
    'shrub': dict(length=0.72, gap=0.055, reach=0.42, angle=50, droop=0.28, zig=0.08, arrange='round', leaf='zelkova', size=0.062, every=0.014, stalk=0.004, sub=1, twig=0.0018),
    'pine': dict(length=1.05, needle=0.098, tufts=19),
    'korean_pine': dict(length=1.15, needle=0.092, tufts=22),
    'metasequoia': dict(length=1.10, gap=0.042, reach=0.44, angle=58),
}


def twigs(s, rng):
    """The wood of a broadleaved spray: runs of points with radii, and the order of each run."""
    L = s['length']

    def run(start, heading, length, girth, zig, droop):
        n = max(3, int(length / 0.07))
        t = np.linspace(0, 1, n + 1)
        side = np.array([-heading[1], heading[0], 0])
        side = side / max(np.linalg.norm(side), 1e-6)
        wob = zig * 0.07 * np.where(np.arange(n + 1) % 2, 1, -1) + np.cumsum(rng.normal(0, 0.010 * length ** 0.5, n + 1))
        p = start + heading * (t * length)[:, None] + side * (wob * np.minimum(1, t * 4))[:, None]
        p[:, 2] += -droop * length * t ** 2 + rng.normal(0, 0.03) * length * t
        return p, girth * (1 - 0.72 * t) + 0.0006

    main, r = run(np.zeros(3), np.array([1.0, 0, 0.06]), L, s['twig'] * 2.3, s['zig'], s['droop'])
    runs = [(main, r, 0)]
    x, turn = L * 0.10, 1 if rng.uniform() < 0.5 else -1
    while x < L * 0.97:
        t = x / L
        reach = L * s['reach'] * (1 - 0.62 * t ** 1.4) * rng.uniform(0.62, 1.12) * min(1, 0.45 + 2.2 * t)
        for k in ((1, -1) if s['arrange'] == 'pairs' else (turn,)):
            i = min(len(main) - 1, int(t * (len(main) - 1)))
            a = math.radians(s['angle'] * (1 - 0.35 * t) + rng.normal(0, 7))
            h = unit(np.array([math.cos(a), k * math.sin(a), rng.normal(0.10, 0.20)]))
            p, r2 = run(main[i], h, reach, s['twig'] * (1.25 - 0.4 * t), s['zig'], s['droop'] * rng.uniform(0.6, 1.5))
            runs.append((p, r2, 1))
            for _ in range(s['sub']):
                j = int(rng.integers(1, max(2, len(p) - 1)))
                b = a * k + (1 if rng.uniform() < 0.5 else -1) * math.radians(rng.uniform(28, 55))
                h2 = unit(np.array([math.cos(b), math.sin(b), rng.normal(0.08, 0.22)]))
                q, r3 = run(p[j], h2, reach * rng.uniform(0.32, 0.62), s['twig'] * 0.8, s['zig'], s['droop'])
                runs.append((q, r3, 2))
        turn = -turn
        x += s['gap'] * rng.uniform(0.75, 1.3)
    return runs


def along(p, every, rng, first=0.0):
    """Points every so often along a run, with the heading there."""
    d = np.diff(p, axis=0)
    l = np.linalg.norm(d, axis=1)
    s = np.concatenate([[0], np.cumsum(l)])
    at = np.arange(first * s[-1] + every * rng.uniform(0.2, 0.8), s[-1] + every * 0.3, every)
    at = np.clip(at + rng.normal(0, every * 0.12, len(at)), 0, s[-1])
    i = np.clip(np.searchsorted(s, at) - 1, 0, len(d) - 1)
    return p[i] + d[i] * ((at - s[i]) / np.maximum(l[i], 1e-9))[:, None], unit(d[i]), at / s[-1]


def broadleaf(name, rng):
    s = SPRAYS[name]
    runs = twigs(s, rng)
    base, axis, up, size = [], [], [], []
    how = s['arrange']
    for p, r, order in runs:
        first = {0: 0.45, 1: 0.12, 2: 0.0}[order]
        if how == 'tip':
            first = {0: 0.72, 1: 0.34, 2: 0.15}[order]
        at, d, t = along(p, s['every'], rng, first)
        n = len(at)
        if not n:
            continue
        side = unit(np.cross(np.array([0, 0, 1.0]), d))
        turn = np.where(np.arange(n) % 2, 1, -1)[:, None]
        if how in ('flat', 'hang', 'broad', 'tip', 'pairs'):
            if how == 'pairs':
                at, d, side, t = np.repeat(at, 2, 0), np.repeat(d, 2, 0), np.repeat(side, 2, 0), np.repeat(t, 2)
                n *= 2
                turn = np.where(np.arange(n) % 2, 1, -1)[:, None]
            spread = {'flat': 0.95, 'hang': 0.85, 'broad': 1.0, 'tip': 0.9, 'pairs': 0.95}[how]
            ax = unit(d * 0.62 + side * turn * spread + rng.normal(0, 0.24, (n, 3)))
            ax[:, 2] += {'flat': -0.10, 'hang': -0.62, 'broad': -0.22, 'tip': -0.12, 'pairs': -0.28}[how]
            u = np.array([0, 0, 1.0]) + rng.normal(0, {'flat': 0.24, 'hang': 0.42, 'broad': 0.34, 'tip': 0.38, 'pairs': 0.22}[how], (n, 3))
        elif how == 'round':
            a = np.arange(n) * 2.4 + rng.uniform(0, 6)
            ring = side * np.cos(a)[:, None] + np.cross(d, side) * np.sin(a)[:, None]
            ax = unit(d * 0.75 + ring * 0.85 + rng.normal(0, 0.15, (n, 3)))
            u = d + np.array([0, 0, 0.7])
        else:                      # spur: tufts of fans on short shoots all along the twig
            k = rng.integers(4, 7, n)
            at, d, t = np.repeat(at, k, 0), np.repeat(d, k, 0), np.repeat(t, k)
            n = len(at)
            out = unit(rng.normal(0, 1, (n, 3)) * np.array([1, 1, 0.8]) + np.array([0, 0, 0.55]))
            ax = unit(out - d * (np.sum(out * d, axis=1, keepdims=True)) * 0.6)
            u = np.array([0, 0, 1.0]) + rng.normal(0, 0.45, (n, 3))
        base.append(at + unit(ax) * s['stalk'])
        axis.append(ax)
        up.append(u)
        size.append(s['size'] * rng.normal(1, 0.14, n).clip(0.55, 1.4) * (1.08 - 0.30 * t))
    return runs, dict(shape=s['leaf'], base=np.concatenate(base), axis=np.concatenate(axis), up=np.concatenate(up), size=np.concatenate(size))


def blossom(runs, rng):
    """벚꽃: bunches of flowers all along last year's wood, before the leaves."""
    base = []
    for p, r, order in runs:
        at, d, t = along(p, 0.030, rng, {0: 0.1, 1: 0.0, 2: 0.0}[order])
        k = rng.integers(3, 8, len(at))
        q = np.repeat(at, k, 0)
        base.append(q + rng.normal(0, 0.026, q.shape))
    base = np.concatenate(base)
    n = len(base)
    face = unit(rng.normal(0, 1, (n, 3)) + np.array([0, 0, 0.35]))
    return dict(base=base, face=face, size=0.0185 * rng.normal(1, 0.12, n).clip(0.7, 1.3))


def flowers(f, tone, fine):
    """Five petals round a rosy middle; for whole trees a flower is one small face."""
    k = 10 if fine else 5
    n = len(f['base'])
    a = np.linspace(0, 2 * math.pi, k, endpoint=False)
    ref = np.where(np.abs(f['face'][:, 2:3]) < 0.9, np.array([[0, 0, 1.0]]), np.array([[1.0, 0, 0]]))
    x = unit(np.cross(f['face'], ref))
    y = np.cross(f['face'], x)
    r = np.where(np.arange(k) % 2 == 0, 1.0, 0.62) if fine else np.ones(k)
    s = f['size'][:, None, None] * (1 if fine else 1.05)
    ring = f['base'][:, None] + s * (r * np.cos(a))[None, :, None] * x[:, None] + s * (r * np.sin(a))[None, :, None] * y[:, None] + f['face'][:, None] * s * 0.25
    pos = np.concatenate([f['base'][:, None], ring], axis=1)
    tri = np.array([[0, 1 + i, 1 + (i + 1) % k] for i in range(k)])
    m = k + 1
    return dict(pos=pos.reshape(-1, 3), shade=(np.concatenate([[0.72], np.ones(k)])[None] * tone[:, None]).ravel(),
                centre=np.repeat(f['base'], m, axis=0), tri=(tri[None] + (np.arange(n) * m)[:, None, None]).reshape(-1, 3))


def pine(name, rng):
    """Shoots that all end in a brush of long needles turned up to the light."""
    s = SPRAYS[name]
    L = s['length']
    white = name == 'korean_pine'
    t = np.linspace(0, 1, 9)
    main = np.column_stack([t * L, np.cumsum(rng.normal(0, 0.012, 9)), (0.10 if white else 0.16) * L * t ** 2])
    runs = [(main, 0.0095 * (1 - 0.6 * t) + 0.001, 0)]
    ends = [(main[-1], unit(main[-1] - main[-3]), 1.1)]
    for i in range(s['tufts']):
        at = rng.uniform(0.22, 0.97) if not white else 0.15 + 0.82 * ((i // 4) / (s['tufts'] / 4) + rng.uniform(0, 0.08))
        p = main[min(8, int(at * 8))] + (main[min(8, int(at * 8) + 1)] - main[min(8, int(at * 8))]) * (at * 8 % 1)
        k = 1 if i % 2 else -1
        a = math.radians(rng.uniform(26, 62))
        h = unit(np.array([math.cos(a), k * math.sin(a), rng.uniform(0.02, 0.55)]))
        l = L * (0.46 - 0.26 * at) * rng.uniform(0.6, 1.15)
        u = np.linspace(0, 1, 5)[:, None]
        q = p + h * l * u + np.array([0, 0, 0.14 * l]) * u ** 2
        runs.append((q, 0.0052 * (1 - 0.5 * u[:, 0]) + 0.0006, 1))
        ends.append((q[-1], unit(q[-1] - q[-2]), 1.0))
        if rng.uniform() < 0.8:
            b = a * k + (1 if rng.uniform() < 0.5 else -1) * rng.uniform(0.5, 0.9)
            h2 = unit(np.array([math.cos(b), math.sin(b), rng.uniform(0.15, 0.7)]))
            q2 = q[2] + h2 * l * 0.55 * u
            runs.append((q2, 0.0040 * (1 - 0.5 * u[:, 0]) + 0.0006, 2))
            ends.append((q2[-1], h2, 0.85))
    base, axis, length = [], [], []
    for p, h, big in ends:
        n = int((150 if white else 150) * big)
        back = rng.uniform(0, 1, n) ** 1.1 * (0.19 if white else 0.17)
        base.append(p - h * back[:, None])
        tilt = rng.uniform(0.28, 1.18 if not white else 1.05, n) * (0.75 + 2.2 * back)
        a = rng.uniform(0, 2 * math.pi, n)
        x = unit(np.cross(h, np.array([0.1, 0.2, 1.0])))
        y = np.cross(h, x)
        d = h * np.cos(tilt)[:, None] + (x * np.cos(a)[:, None] + y * np.sin(a)[:, None]) * np.sin(tilt)[:, None] + np.array([0, 0, 0.22])
        axis.append(unit(d))
        length.append(s['needle'] * big ** 0.5 * rng.normal(1, 0.10, n))
    return runs, dict(shape='needle', base=np.concatenate(base), axis=np.concatenate(axis), size=np.concatenate(length))


def metasequoia(name, rng):
    """메타세쿼이아: feathers of soft flat needles in two ranks on hanging twigs; the feathers fall in winter with the leaves."""
    s = SPRAYS[name]
    L = s['length']
    t = np.linspace(0, 1, 10)
    main = np.column_stack([t * L, np.cumsum(rng.normal(0, 0.010, 10)), 0.10 * L * t - 0.16 * L * t ** 2])
    runs = [(main, 0.0062 * (1 - 0.7 * t) + 0.0008, 0)]
    base, axis, size, up = [], [], [], []
    x, k = L * 0.08, 1
    while x < L:
        f = x / L
        i = min(8, int(f * 9))
        a = math.radians(s['angle'] * (1 - 0.3 * f) + rng.normal(0, 6))
        h = unit(np.array([math.cos(a), k * math.sin(a), rng.normal(-0.02, 0.16)]))
        l = L * s['reach'] * (1 - 0.68 * f) * rng.uniform(0.7, 1.15)
        u = np.linspace(0, 1, 6)
        q = main[i] + h * (l * u)[:, None] + np.array([0, 0, -0.16 * l]) * (u ** 2)[:, None]
        runs.append((q, 0.0019 * (1 - 0.6 * u) + 0.0005, 1))
        at, d, _ = along(q, 0.021, rng)
        n = len(at)
        side = unit(np.cross(np.array([0, 0, 1.0]), d))
        turn = np.where(np.arange(n) % 2, 1, -1)[:, None]
        base.append(at)
        axis.append(unit(d * 0.75 + side * turn * 0.8 + rng.normal(0, 0.12, (n, 3)) + np.array([0, 0, -0.12])))
        up.append(np.array([0, 0, 1.0]) + rng.normal(0, 0.22, (n, 3)))
        size.append(0.090 * rng.normal(1, 0.12, n))
        x += s['gap'] * rng.uniform(0.7, 1.3)
        k = -k
    return runs, dict(shape='feather', base=np.concatenate(base), axis=np.concatenate(axis), up=np.concatenate(up), size=np.concatenate(size))


def feathers(l, tone, fine):
    """A short shoot with needles left and right, as a comb of slim blades (fine) or one lance (plain)."""
    if not fine:
        return leaf.place(leaf.blade(lambda t: 0.19 * np.sin(math.pi * np.clip(t, 0, 1) ** 0.8) ** 0.7, 2, fold=0.1), l['base'], l['axis'], l['up'], l['size'], tone)
    m = 11
    ax = unit(l['axis'])
    side = unit(np.cross(l['up'], ax))
    f = np.linspace(0.06, 0.97, m)
    base, axis, size, tn = [], [], [], []
    for k in (1, -1):
        for g in f:
            base.append(l['base'] + ax * (l['size'] * g)[:, None])
            axis.append(ax * 0.45 + side * k + np.array([0, 0, -0.08]))
            size.append(l['size'] * 0.24 * math.sin(math.pi * (0.12 + 0.80 * g)) ** 0.6)
            tn.append(tone)
    return leaf.place(leaf.blade(lambda t: 0.15 * np.sin(math.pi * np.clip(t, 0.02, 1) ** 0.6) ** 0.5, 2, fold=0.05, rib=0.05), np.concatenate(base), np.concatenate(axis),
                      np.tile(np.asarray(l['up']), (2 * m, 1)), np.concatenate(size), np.concatenate(tn))


def spray(name, variant):
    """(wood runs, leaves) of a spray, the same every time."""
    rng = np.random.default_rng([sorted(SPRAYS).index(name), variant, 77])
    if name in ('pine', 'korean_pine'):
        return pine(name, rng)
    if name == 'metasequoia':
        return metasequoia(name, rng)
    return broadleaf(name, rng)


def leaf_mesh(l, rng, fine):
    n = len(l['base'])
    # light and dark leaves, a few of them yellowing
    tone = np.exp(rng.normal(0, 0.27 if fine else 0.16, n))         # close by every leaf takes the light its own way
    if l['shape'] == 'needle':
        return leaf.needles(l['base'], l['axis'], l['size'], 0.0026, tone, plain=not fine)
    if l['shape'] == 'feather':
        return feathers(l, tone, fine)
    return leaf.place(SHAPES[l['shape']][0 if fine else 1], l['base'], l['axis'], l['up'], l['size'] * (1.0 if fine else 1.06), tone)


def wood_mesh(runs, sides=(5, 4, 3), thicker=1.0):
    parts = []
    for p, r, order in runs:
        pos, nor, uv, tri = tube(p, np.asarray(r) * thicker, sides[min(order, 2)])
        parts.append(dict(pos=pos, uv=uv, radius=np.repeat(r, sides[min(order, 2)] + 1), tri=tri))
    return merge(parts)
