"""The plants of Seoul: how each kind stands, branches and carries its leaves.

Sizes are those of planted trees thirty to fifty years old. `grown(id)` gives a Tree, the same one every time.
"""
import hashlib
import inspect
import math
import os
import pickle
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from . import growth
from .growth import Skeleton, Tree, colonise, crown_points, unit, wander


def polar(angle, rise):
    """A heading: `angle` round the trunk, `rise` above the horizon, both in degrees."""
    a, b = math.radians(angle), math.radians(rise)
    return np.array([math.cos(a) * math.cos(b), math.sin(a) * math.cos(b), math.sin(b)])


def fork(sk, trunk_top, rng, count, rise, length, spread=16, bend=0.12, tropism=(0, 0, 0.12), second=2, z_from=None):
    """The main limbs from the head of the trunk, each forking again."""
    start = rng.uniform(0, 360)
    for i in range(count):
        a = start + 360 * i / count + rng.normal(0, spread)
        at = trunk_top
        if z_from is not None:
            at = sk.nearest(np.append(np.array(sk.p[trunk_top])[:2], rng.uniform(z_from, sk.p[trunk_top][2])))
        L = length * rng.uniform(0.75, 1.15)
        limb = wander(sk.p[at], polar(a, rise + rng.normal(0, 7)), L, rng, bend=bend, tropism=tropism)
        _, end = sk.add(limb[1:], at)
        for k in range(second):
            m = end - int(rng.integers(0, max(1, len(limb) // 2)))
            b = a + (1 if k % 2 else -1) * rng.uniform(22, 48)
            sub = wander(sk.p[m], polar(b, rise + rng.uniform(-14, 12)), L * rng.uniform(0.45, 0.8), rng, bend=bend, tropism=tropism)
            sk.add(sub[1:], m)


def zelkova(kind, rng):
    """느티나무: a short trunk that opens into many slim limbs, a vase with a broad round head."""
    sk = Skeleton()
    _, top = sk.add(wander((0, 0, 0), (0.02, 0.01, 1), kind['trunk'], rng, bend=0.03))
    fork(sk, top, rng, kind.get('limbs', 6), 56, 4.2, spread=13, bend=0.10, tropism=(0, 0, 0.10), second=2, z_from=kind['trunk'] * 0.72)
    return sk


def ginkgo(kind, rng):
    """은행나무: one straight leader with stiff limbs that climb, never quite regular."""
    sk = Skeleton()
    H = kind['height']
    trunk = wander((0, 0, 0), (0.01, 0, 1), H * 0.93, rng, bend=0.03, tropism=(0, 0, 1.1))
    _, top = sk.add(trunk)
    z, a = kind['base'] * 0.92, rng.uniform(0, 360)
    while z < H * 0.86:
        t = (z - kind['base']) / (H - kind['base'])
        m = sk.nearest((0, 0, z))
        L = kind['crown'] / 2 * (1.12 - 0.72 * max(t, 0)) * rng.uniform(0.62, 1.12)
        sk.add(wander(sk.p[m], polar(a, 34 + 18 * t + rng.normal(0, 6)), L, rng, bend=0.07, tropism=(0, 0, 0.16))[1:], m)
        z += rng.uniform(0.26, 0.62)
        a += 137.5 + rng.normal(0, 24)
    return sk


def plane(kind, rng):
    """플라타너스: a heavy trunk, the limbs once cut back to knuckles, from each a sheaf of long shoots."""
    sk = Skeleton()
    _, top = sk.add(wander((0, 0, 0), (0.03, -0.02, 1), kind['trunk'], rng, bend=0.05))
    start = rng.uniform(0, 360)
    for i in range(5):
        a, rise = start + 72 * i + rng.normal(0, 14), rng.uniform(38, 66)
        limb = wander(sk.p[top], polar(a, rise), rng.uniform(2.2, 3.8), rng, bend=0.13, tropism=(0, 0, 0.05))
        _, end = sk.add(limb[1:], top)
        for k in range(int(rng.integers(4, 7))):
            m = end - int(rng.integers(0, 4))
            b = a + rng.normal(0, 46)
            sk.add(wander(sk.p[m], polar(b, rng.uniform(34, 82)), rng.uniform(2.2, 4.2), rng, bend=0.06, tropism=(0, 0, 0.14))[1:], m)
    mid = wander(sk.p[top], (0.05, 0.02, 1), 4.6, rng, bend=0.09, tropism=(0, 0, 0.1))
    _, end = sk.add(mid[1:], top)
    for k in range(7):
        m = end - int(rng.integers(0, 9))
        sk.add(wander(sk.p[m], polar(rng.uniform(0, 360), rng.uniform(30, 75)), rng.uniform(2.0, 3.6), rng, bend=0.07, tropism=(0, 0, 0.12))[1:], m)
    return sk


def oak(kind, rng):
    """참나무 of the hills: a trunk that goes on into the crown, crooked limbs, a dense lumpy head."""
    sk = Skeleton()
    H = kind['height']
    trunk = wander((0, 0, 0), (rng.normal(0, .06), rng.normal(0, .06), 1), H * 0.74, rng, bend=0.085, tropism=(0, 0, 0.10))
    sk.add(trunk)
    z, a = kind['base'] * 0.95, rng.uniform(0, 360)
    while z < H * 0.72:
        t = (z - kind['base']) / (H - kind['base'])
        m = sk.nearest((sk.p[-1][0] * 0, 0, z), 0) if False else int(np.argmin(np.abs(np.array(sk.p[:len(trunk)])[:, 2] - z)))
        L = kind['crown'] / 2 * (0.95 - 0.45 * max(t, 0)) * rng.uniform(0.6, 1.1)
        _, end = sk.add(wander(sk.p[m], polar(a, 28 + 26 * t + rng.normal(0, 9)), L, rng, bend=0.17, tropism=(0, 0, 0.14))[1:], m)
        z += rng.uniform(0.5, 1.05)
        a += 137.5 + rng.normal(0, 30)
    return sk


def cherry(kind, rng):
    """벚나무: a short dark trunk, limbs that go out wide and low and dip at their ends."""
    sk = Skeleton()
    _, top = sk.add(wander((0, 0, 0), (0.10, 0.03, 1), kind['trunk'], rng, bend=0.08))
    fork(sk, top, rng, 5, 44, 2.7, spread=16, bend=0.15, tropism=(0, 0, 0.02), second=2, z_from=kind['trunk'] * 0.75)
    return sk


def maple(kind, rng):
    """단풍나무: several stems from low down, thin limbs in tiers."""
    sk = Skeleton()
    _, top = sk.add(wander((0, 0, 0), (0.04, 0.05, 1), kind['trunk'], rng, bend=0.09))
    fork(sk, top, rng, 4, 57, 2.7, spread=18, bend=0.16, tropism=(0, 0, 0.0), second=2, z_from=kind['trunk'] * 0.55)
    return sk


def conifer(kind, rng):
    """잣나무 and 메타세쿼이아: a straight leader with whorls or a close spiral of limbs."""
    sk = Skeleton()
    H = kind['height']
    sk.add(wander((0, 0, 0), (0.005, 0, 1), H * 0.985, rng, bend=0.012, tropism=(0, 0, 0.2)))
    leader = np.array(sk.p)
    z, a = kind['base'], rng.uniform(0, 360)
    whorl, rise0, rise1, droop = kind['whorl'], *kind['rise'], kind['droop']
    while z < H * 0.955:
        t = (z - kind['base']) / (H - kind['base'])
        reach = kind['crown'] / 2 * float(kind['reach'](t))
        for i in range(whorl):
            m = int(np.argmin(np.abs(leader[:, 2] - z - rng.normal(0, 0.05))))
            L = reach * rng.uniform(0.78, 1.12) * (0.55 if rng.uniform() < 0.10 else 1)
            sk.add(wander(leader[m], polar(a + 360 * i / whorl + rng.normal(0, 9), rise0 + (rise1 - rise0) * t + rng.normal(0, 5)), max(L, 0.3), rng,
                          step=0.24, bend=0.045, tropism=(0, 0, 0), curve=lambda s, L=L: np.array([0, 0, droop[0] * (1 - s) + droop[1] * s]))[1:], m)
        z += kind['gap'] * (1 - 0.45 * t) * rng.uniform(0.85, 1.15)
        a += 360 / whorl / 2 + rng.normal(0, 16) if whorl > 1 else 137.5 + rng.normal(0, 12)
    return sk


def pine(kind, rng):
    """소나무: a red bent trunk, few crooked limbs that carry their needles in flat clouds."""
    sk = Skeleton()
    H, lean, bend = kind['height'], kind['lean'], kind['snake']
    n = int(H * 0.90 / 0.3)
    t = np.linspace(0, 1, n + 1)
    ph = rng.uniform(0, 6.28, 2)
    x = lean * t ** 1.4 + bend * np.sin(t * 5.3 + ph[0]) * t ** 0.7 * (1 - 0.35 * t)
    y = 0.4 * lean * t + bend * 0.8 * np.sin(t * 4.1 + ph[1]) * t ** 0.8 * (1 - 0.35 * t)
    trunk = np.column_stack([x - x[0], y - y[0], t * H * 0.90])
    sk.add(trunk)
    for centre, radius, thick in kind['_pads']:
        c = np.array(centre)
        low = c[2] - radius * rng.uniform(0.35, 0.65)
        m = int(np.argmin(np.abs(trunk[:, 2] - np.clip(low, kind['base'] * 0.72, H * 0.88))))
        a, b = trunk[m], c - np.array([0, 0, thick * 0.35])
        k = max(3, int(np.linalg.norm(b - a) / 0.3))
        s = np.linspace(0, 1, k + 1)[:, None]
        sag = np.sin(s * math.pi) * np.array([rng.normal(0, 0.16), rng.normal(0, 0.16), rng.uniform(-0.10, 0.18)]) * np.linalg.norm(b - a)
        kink = np.cumsum(rng.normal(0, 0.05, (k + 1, 3)), axis=0) * np.sin(s * math.pi)
        _, end = sk.add((a + (b - a) * s + sag + kink)[1:], m)
        for _ in range(4):
            g = rng.uniform(0, 360)
            sk.add(wander(sk.p[end - int(rng.integers(0, max(1, k // 3)))], polar(g, rng.uniform(4, 22)), radius * 0.62, rng, bend=0.16)[1:], end)
    return sk


def pine_pads(kind):
    """Flat clouds of needles: a few large ones low on long limbs, smaller and closer ones to the top."""
    def make(rng):
        H, R, base = kind['height'], kind['crown'] / 2, kind['base']
        pads, n = [], kind['clouds']
        a = rng.uniform(0, 360)
        for i in range(n):
            t = i / (n - 1)
            z = base + (H - base) * (0.10 + 0.84 * t ** 0.92) + rng.normal(0, 0.18)
            off = R * (0.74 * (1 - t) ** 0.62 + 0.05) * rng.uniform(0.8, 1.15)
            size = R * (0.52 - 0.16 * t) * rng.uniform(0.82, 1.18)
            s = z / (H * 0.9)
            c = polar(a, 0) * off
            pads.append(((c[0] + kind['lean'] * min(1, s) ** 1.4, c[1] + 0.4 * kind['lean'] * s, z), size, size * kind['thick']))
            a += 137.5 + rng.normal(0, 22)
        pads.append(((kind['lean'], 0.4 * kind['lean'], H - 0.25), R * 0.36, R * 0.2))
        kind['_pads'] = pads
        return pads
    return make


def shrub(kind, rng):
    """Many stems from the ground, arching out."""
    sk = Skeleton()
    _, root = sk.add([np.zeros(3), np.array([0, 0, 0.06])])
    for i in range(kind['stems']):
        a, rise = 360 * i / kind['stems'] + rng.normal(0, 20), rng.uniform(*kind['stem_rise'])
        sk.add(wander(sk.p[root], polar(a, rise), kind['stem'] * rng.uniform(0.7, 1.15), rng, step=0.10, bend=0.16,
                      tropism=(0, 0, kind.get('arch', 0)))[1:], root)
    return sk


KINDS = {
    'zelkova_a': dict(build=zelkova, seed=11, height=14.2, crown=12.6, base=3.3, trunk=2.5, limbs=7, girth=0.52, profile='vase', lobes=0.22, holes=14,
                      points=3000, tropism=(0, 0, 0.06), spray='zelkova', sprays=430, bark='zelkova'),
    'ginkgo_a': dict(build=ginkgo, seed=5, height=13.6, crown=6.6, base=2.7, girth=0.36, profile='column', lobes=0.30, holes=16, points=1900,
                     tropism=(0, 0, 0.16), inertia=0.8, jitter=0.10, spray='ginkgo', sprays=400, bark='ginkgo'),
    'plane_a': dict(build=plane, seed=21, height=15.4, crown=10.2, base=4.0, trunk=3.8, girth=0.58, profile='round', lobes=0.24, holes=15, points=2300,
                    tropism=(0, 0, 0.12), kill=0.72, spray='plane', sprays=400, bark='plane'),
    'red_pine_a': dict(build=pine, seed=33, height=9.4, crown=9.2, base=3.9, girth=0.40, lean=1.1, snake=0.42, clouds=9, thick=0.36, points=1900,
                       tropism=(0, 0, 0.16), step=0.24, kill=0.46, influence=1.7, lowest=2.6, fork=3.0, spray='pine', sprays=440, bark='pine'),
    'red_pine_b': dict(build=pine, seed=47, height=13.4, crown=7.6, base=7.6, girth=0.36, lean=0.7, snake=0.30, clouds=9, thick=0.42, points=1700,
                       tropism=(0, 0, 0.16), step=0.24, kill=0.46, influence=1.7, lowest=6.0, fork=6.6, spray='pine', sprays=400, bark='pine'),
    'korean_pine_a': dict(build=conifer, seed=8, height=13.8, crown=6.6, base=1.3, girth=0.34, whorl=5, gap=0.66, rise=(4, 48), droop=(-0.10, 0.42),
                          reach=lambda t: (1 - t) ** 0.74 * (0.80 + 0.2 * min(1, t * 6)), profile='cone', lobes=0.12, points=1500, kill=0.50, influence=1.5,
                          tropism=(0, 0, 0.10), step=0.24, lowest=0.9, fork=0.9, spray='korean_pine', sprays=460, bark='conifer'),
    'metasequoia_a': dict(build=conifer, seed=14, height=20.5, crown=7.0, base=2.2, girth=0.52, whorl=1, gap=0.20, rise=(16, 58), droop=(0.02, 0.10),
                          reach=lambda t: (1 - t ** 1.2) ** 0.92 * (0.72 + 0.28 * min(1, t * 5)), profile='spire', lobes=0.10, points=2100, kill=0.56, influence=1.6,
                          tropism=(0, 0, 0.12), step=0.26, lowest=1.7, fork=1.7, spray='metasequoia', sprays=480, bark='redwood'),
    'cherry_a': dict(build=cherry, seed=62, height=8.4, crown=10.4, base=1.9, trunk=1.7, girth=0.44, profile='dome', lobes=0.24, holes=10, points=2300,
                     tropism=(0, 0, -0.03), step=0.25, kill=0.54, spray='cherry', sprays=400, bark='cherry'),
    'oak_a': dict(build=oak, seed=71, height=14.0, crown=9.4, base=3.6, girth=0.34, profile='round', lobes=0.30, holes=12, points=2600,
                  tropism=(0, 0, 0.10), jitter=0.24, inertia=0.4, spray='oak', sprays=430, bark='oak'),
    'maple_a': dict(build=maple, seed=83, height=6.8, crown=7.4, base=1.7, trunk=1.0, girth=0.24, profile='dome', lobes=0.26, holes=13, points=1900,
                    tropism=(0, 0, 0.0), step=0.22, kill=0.46, influence=2.0, spray='maple', sprays=290, bark='maple'),
    'hedge_a': dict(build=shrub, seed=91, height=1.0, crown=1.5, base=0.10, girth=0.03, stems=9, stem=0.5, stem_rise=(25, 80), profile='dome', lobes=0.07, points=900,
                    step=0.07, kill=0.10, influence=0.6, tip=0.0015, lowest=0.02, fork=0.0, spray='hedge', sprays=190, bark='twig'),
    'shrub_a': dict(build=shrub, seed=97, height=2.1, crown=2.7, base=0.15, girth=0.035, stems=15, stem=1.5, stem_rise=(38, 80), arch=-0.35, profile='dome', lobes=0.30,
                    points=900, step=0.10, kill=0.17, influence=0.9, tip=0.0018, lowest=0.05, fork=0.1, spray='shrub', sprays=170, bark='twig'),
}
for _k in ('red_pine_a', 'red_pine_b'):
    KINDS[_k]['pads'] = pine_pads(KINDS[_k])


def recipe(kind):
    """All that the growth of a kind depends on, as one short mark."""
    leave = ('spray', 'sprays', 'spray_size', 'bark', 'bearing')
    parts = [inspect.getsource(f) for f in (growth, polar, fork, pine_pads, kind['build'])]
    parts += [f'{k}={inspect.getsource(v) if callable(v) else repr(v)}' for k, v in sorted(kind.items()) if k not in leave]
    return hashlib.sha1('\n'.join(parts).encode()).hexdigest()[:12]


def grown(name, keep=None):
    """(tree, kind, dice). A tree once grown is kept in the folder `keep` until its rules change."""
    kind = dict(KINDS[name])
    rng = np.random.default_rng(kind['seed'])
    file = keep and Path(keep) / f'tree-{name}-{recipe(kind)}.pickle'
    if file and file.exists():
        runs, rng.bit_generator.state = pickle.loads(file.read_bytes())
        return SimpleNamespace(runs=runs), kind, rng
    if 'pads' in kind:
        kind['pads'] = pine_pads(kind)
        points = crown_points(kind, rng)
        sk = kind['build'](kind, rng)
    else:
        sk = kind['build'](kind, rng)
        points = crown_points(kind, rng)
    colonise(sk, points, kind, rng)
    tree = Tree(sk, kind)
    if file:
        part = file.with_suffix('.%d' % os.getpid())
        part.write_bytes(pickle.dumps((tree.runs, rng.bit_generator.state)))
        os.replace(part, file)
    return tree, kind, rng
