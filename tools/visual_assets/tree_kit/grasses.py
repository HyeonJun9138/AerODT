"""Silver grass, reeds and meadow grass: blades that rise and arch over, plumes that catch the light."""
import math

import numpy as np

from .growth import merge, unit

GRASSES = {
    'silver_grass_a': dict(height=1.95, crown=2.1, base=0.0, blades=250, length=(0.95, 1.72), width=0.015, arch=(0.5, 1.35), foot=0.17, culms=30, culm=(1.20, 1.90), plume='silver', seed=3),
    'reed_a': dict(height=2.5, crown=1.6, base=0.0, blades=0, length=(0.3, 0.5), width=0.022, arch=(0.5, 1.0), foot=0.42, culms=46, culm=(1.7, 2.45), plume='brown', seed=9),
    'grass_a': dict(height=0.42, crown=0.62, base=0.0, blades=170, length=(0.18, 0.46), width=0.0055, arch=(0.5, 1.5), foot=0.10, culms=9, culm=(0.30, 0.44), plume='seed', seed=15),
}


def openness(t):
    """How open a tuft is to the sky at the share t of its height: never wholly, blades and plumes let light through."""
    s = np.clip(np.asarray(t) / 0.55, 0, 1)
    return 0.30 + 0.42 * s * s * (3 - 2 * s)


def plumed(colour, mesh):
    """Plumes are paler than the blades but take the season's tint with them: green in summer, straw in winter. A dry
    colour of their own would mix with the blades beside them into neither leaf nor wood."""
    return colour * np.where(mesh['pale'][:, None] > 0.7, 1.45, np.where(mesh['pale'][:, None] > 0.4, 1.12, 1))


def ribbon(start, heading, length, width, arch, rng, n=6, twist=0.5):
    """Blades: n x (points) strips that rise along their heading and fall over by `arch` radians."""
    m = len(start)
    t = np.linspace(0, 1, n + 1)
    out = unit(heading * np.array([1, 1, 0]) + 1e-6)
    rise = np.arcsin(np.clip(heading[:, 2], -1, 1))
    ang = rise[:, None] - arch[:, None] * t[None] ** 1.6
    step = length[:, None] / n
    x = np.cumsum(np.cos(ang) * step, axis=1) - np.cos(ang[:, :1]) * step
    z = np.cumsum(np.sin(ang) * step, axis=1) - np.sin(ang[:, :1]) * step
    p = start[:, None] + out[:, None] * x[..., None] + np.array([0, 0, 1.0]) * z[..., None]
    side = np.cross(out, np.array([0, 0, 1.0]))
    roll = rng.uniform(-twist, twist, m)[:, None] * t[None]
    normal = -out[:, None] * np.sin(ang)[..., None] + np.array([0, 0, 1.0]) * np.cos(ang)[..., None]
    s = side[:, None] * np.cos(roll)[..., None] + normal * np.sin(roll)[..., None]
    w = (np.asarray(width)[:, None] if np.ndim(width) else width) * (np.minimum(1, 0.55 + 2 * t) * np.clip(1 - t ** 2.6, 0.03, 1))[None] / 2
    pos = np.stack([p - s * w[..., None], p + s * w[..., None]], axis=2).reshape(m, -1, 3)
    k = np.arange(n) * 2
    tri = np.concatenate([np.column_stack([k, k + 1, k + 3]), np.column_stack([k, k + 3, k + 2])])
    tri = (tri[None] + (np.arange(m) * 2 * (n + 1))[:, None, None]).reshape(-1, 3)
    return pos.reshape(-1, 3), tri, np.tile(np.repeat(t, 2), m), p


def tuft(name, seed=0, share=1.0):
    """Returns the mesh: pos, tri, colour strength `shade` (1 = the leaf), `pale` (1 = plume)."""
    g = GRASSES[name]
    rng = np.random.default_rng([g['seed'], seed])
    parts = []

    def leafy(start, heading, length, width, arch, tone, pale=0.0, n=6, tip=0.12):
        pos, tri, t, line = ribbon(start, heading, length, width, arch, rng, n)
        shade = np.repeat(tone, 2 * (n + 1)) * (0.80 + 0.34 * np.minimum(1, 2.2 * t) + tip * t ** 3)
        parts.append(dict(pos=pos, shade=shade, pale=np.full(len(pos), pale), tri=tri))
        return line
    n = int(g['blades'] * share)
    if n:
        a, r = rng.uniform(0, 2 * math.pi, n), g['foot'] * np.sqrt(rng.uniform(0, 1, n))
        lean = np.radians(90 - np.abs(rng.normal(0, 12, n)).clip(0, 26) - 18 * r / g['foot'])
        b = a + rng.normal(0, 0.5, n)
        h = np.column_stack([np.cos(b) * np.cos(lean), np.sin(b) * np.cos(lean), np.sin(lean)])
        leafy(np.column_stack([r * np.cos(a), r * np.sin(a), 0 * a]), h, rng.uniform(*g['length'], n), g['width'] * rng.uniform(0.7, 1.2, n), rng.uniform(*g['arch'], n),
              np.exp(rng.normal(0, 0.17, n)), n=7)
    m = max(1, int(g['culms'] * share))
    a, r = rng.uniform(0, 2 * math.pi, m), g['foot'] * np.sqrt(rng.uniform(0, 1, m))
    lean = np.radians(90 - np.abs(rng.normal(0, 7, m)) - 9 * r / g['foot'])
    b = a + rng.normal(0, 0.5, m)
    h = np.column_stack([np.cos(b) * np.cos(lean), np.sin(b) * np.cos(lean), np.sin(lean)])
    tall = rng.uniform(*g['culm'], m)
    line = leafy(np.column_stack([r * np.cos(a), r * np.sin(a), 0 * a]), h, tall, 0.0100 if g['height'] > 1 else 0.0026, rng.uniform(0.05, 0.28, m), np.exp(rng.normal(-0.05, 0.1, m)), n=6)
    if g['plume'] == 'brown':                      # reeds carry their leaves on the stem, left and right
        for f in np.linspace(0.16, 0.80, 8):
            i = min(5, int(f * 6))
            q = line[:, i] + (line[:, i + 1] - line[:, i]) * (f * 6 - i)
            c = rng.uniform(0, 2 * math.pi, m)
            up = np.radians(rng.uniform(38, 66, m))
            leafy(q, np.column_stack([np.cos(c) * np.cos(up), np.sin(c) * np.cos(up), np.sin(up)]), rng.uniform(*g['length'], m), g['width'], rng.uniform(0.6, 1.5, m),
                  np.exp(rng.normal(0, 0.15, m)), n=5)
    top, dir_ = line[:, -1], unit(line[:, -1] - line[:, -2])
    rays, size, wide, droop, pale = {'silver': (24, 0.27, 0.0062, (0.6, 1.7), 1.0), 'brown': (34, 0.17, 0.0075, (0.8, 2.1), 0.45), 'seed': (9, 0.075, 0.0032, (0.2, 0.9), 0.35)}[g['plume']]
    c = (np.arange(rays)[None] * 2.4 + rng.uniform(0, 6, (m, 1))).ravel()
    q = np.repeat(top, rays, 0) - np.repeat(dir_, rays, 0) * (np.tile(np.linspace(0, 1, rays), m) * size * 0.8)[:, None]
    up = np.radians(rng.uniform(48, 84, m * rays))
    wind = np.array([0.35, 0.12])
    hd = unit(np.column_stack([np.cos(c) * np.cos(up) + wind[0], np.sin(c) * np.cos(up) + wind[1], np.sin(up)]) + np.repeat(dir_, rays, 0) * 0.6)
    leafy(q, hd, size * rng.uniform(0.7, 1.2, m * rays), wide * rng.uniform(0.7, 1.3, m * rays), rng.uniform(*droop, m * rays), np.exp(rng.normal(0, 0.14, m * rays)), pale=pale, n=5, tip=0.3)
    return merge(parts)
