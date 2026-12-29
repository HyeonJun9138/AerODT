"""The near and the middle trees: the same limbs and the same sprays as in the far pictures, but every spray is a small
bent card with its own photograph. Cards follow the outline of the spray, so little of what is drawn is empty."""
import math

import numpy as np
from scipy.cluster.vq import kmeans2
from scipy.spatial import cKDTree

from . import sprays as sp
from .growth import UP, smooth, spline, tube, unit

STRIP = 2.0                    # metres of bark from the top of a strip to its foot


def outline(cover, box, windows, solid=0.12):
    """Sections across a spray: x, lower and upper edge in metres, so that everything seen lies between them."""
    x0, x1, y0, y1 = box
    h, w = cover.shape
    seen = cover > solid
    cols = np.flatnonzero(seen.any(0))
    a, b = cols[0], cols[-1] + 1
    lo = np.array([np.flatnonzero(seen[:, c])[-1] + 1 if seen[:, c].any() else np.nan for c in range(w)], float)      # rows run down
    hi = np.array([np.flatnonzero(seen[:, c])[0] if seen[:, c].any() else np.nan for c in range(w)], float)
    cut = np.linspace(a, b, windows + 1)
    L, H = np.full(windows + 1, np.nan), np.full(windows + 1, np.nan)
    for i, c in enumerate(cut):
        s = slice(int(max(a, c - (b - a) / windows * 0.35)), int(min(b, c + (b - a) / windows * 0.35)) + 1)
        L[i], H[i] = np.nanmax(lo[s]), np.nanmin(hi[s])
    for _ in range(3):
        for i in range(windows):
            s = np.arange(int(cut[i]), min(int(cut[i + 1]) + 1, w))
            t = (s - cut[i]) / (cut[i + 1] - cut[i])
            over = np.nanmax(lo[s] - (L[i] * (1 - t) + L[i + 1] * t))
            under = np.nanmin(hi[s] - (H[i] * (1 - t) + H[i + 1] * t))
            if over > 0:
                L[i] += over * 0.7
                L[i + 1] += over * 0.7
            if under < 0:
                H[i] += under * 0.7
                H[i + 1] += under * 0.7
    L, H = np.minimum(L + 0.5, h), np.maximum(H - 0.5, 0)
    return x0 + cut / w * (x1 - x0), y1 - L / h * (y1 - y0), y1 - H / h * (y1 - y0)


def card(sprite, points, windows, fold=True):
    """A bent card for a sprite: vertices in the spray's frame, uv inside the sprite 0..1 (v down), triangles.
    points: where the leaves of the spray are; the card lies through their middle."""
    x, lo, hi = outline(sprite['cover'], sprite['box'], windows)
    x0, x1, y0, y1 = sprite['box']
    span = (x[-1] - x[0]) / windows

    def height(cx, cy, wide):
        d = np.exp(-((points[:, 0] - cx) / (span * 0.6)) ** 2 - ((points[:, 1] - cy) / wide) ** 2)
        return float((d * points[:, 2]).sum() / max(d.sum(), 1e-6))
    pos, tri = [], []
    for i in range(windows + 1):
        mid = (lo[i] + hi[i]) / 2
        half = max(hi[i] - lo[i], 0.05) / 2
        row = (lo[i], mid, hi[i]) if fold else (lo[i], hi[i])
        for y in row:
            pos.append((x[i], y, height(x[i], y * 0.8 + mid * 0.2, half * 0.6)))
    n = 3 if fold else 2
    for i in range(windows):
        for j in range(n - 1):
            a, b, c, d = i * n + j, (i + 1) * n + j, (i + 1) * n + j + 1, i * n + j + 1
            tri += [[a, b, c], [a, c, d]]
    pos = np.array(pos)
    uv = np.column_stack([(pos[:, 0] - x0) / (x1 - x0), (y1 - pos[:, 1]) / (y1 - y0)])
    return pos, uv.clip(0, 1), np.array(tri)


def cross(pos, uv, tri, narrow):
    """The same card turned on its edge, slimmer: the depth of a spray seen from the side."""
    q = pos.copy()
    axis = (pos[:, 1:2] * 0)
    q[:, 1] = pos[:, 2] * 0.3 + axis[:, 0]
    q[:, 2] = pos[:, 1] * narrow + pos[:, 2].mean()
    return q, uv, tri


def wood(tree, kind, thin, sides, spacing, rect):
    """Trunk and limbs thicker than `thin` (radius), with the strip of bark folded round and along them."""
    P, N, U, T, R, base = [], [], [], [], [], 0
    tall = kind['height'] > 3
    for pts, r in tree.runs:
        if r[min(1, len(r) - 1)] < thin:
            continue
        q, rq = spline(pts, r, spacing if tall else spacing * 0.2)
        keep = np.flatnonzero(rq >= thin * 0.55)
        last = min(len(q), keep[-1] + 2) if len(keep) else 2
        q, rq = q[:max(2, last)].copy(), rq[:max(2, last)].copy()
        if pts[0][2] < 0.05 and tall:
            q = np.concatenate([[[q[0, 0], q[0, 1], -0.25]], [[q[0, 0], q[0, 1], 0.10]], q[1:]])
            rq = np.concatenate([[rq[0] * 1.62], [rq[0] * 1.36], rq[1:]])
        n = next(s for low, s in sides if rq.max() >= low)
        pos, nor, uv, tri = tube(q, rq, n)
        ring = np.repeat(np.arange(len(q)), n + 1) * (spacing if tall else spacing * 0.2)
        if kind['bark'] == 'pine':          # dark plates at the foot of the trunk, red above: the upper part of the strip repeats
            foot = 0.46 * kind['height'] if pts[0][2] < 0.05 else 0
            fold = np.where(ring < foot, 1 - 0.62 * ring / max(foot, 1e-6), 0.38 * np.abs(((ring - foot) / (0.38 * STRIP)) % 2 - 1))
        else:
            fold = np.abs((ring / STRIP + 0.13 * base) % 2 - 1)
        round_ = np.abs((uv[:, 0] * 2 + 0.31 * base) % 2 - 1)
        x, y, w, h = rect
        P.append(pos), N.append(nor), R.append(np.repeat(rq, n + 1)), T.append(tri + sum(map(len, P[:-1])))
        U.append(np.column_stack([x + 0.5 + round_ * (w - 1), y + 0.5 + fold * (h - 1)]))
        base += 1
    return np.concatenate(P), np.concatenate(N), np.concatenate(U), np.concatenate(T), np.concatenate(R)


def turned(placed, light, length, share, loose, rng):
    """The sprays rolled about their own axis, part of the way to face out of the crown and a little at random: cards
    that all lie flat on their branch would vanish together when the eye is level with them."""
    F = placed['frame']
    size = np.linalg.norm(F, axis=1)
    x, z = unit(F[:, :, 0]), unit(F[:, :, 2])
    to = z * (1 - share) + unit(light.sample(light.normal, placed['at'] + F[:, :, 0] * length * 0.6)) * share
    to = unit(to - x * np.sum(to * x, 1, keepdims=True) + 1e-6)
    a = rng.normal(0, loose, len(x))[:, None]
    to = unit(to * np.cos(a) + np.cross(x, to) * np.sin(a))
    y = np.cross(to, x) * np.asarray(placed['flip'], float)[:, None]
    return dict(placed, frame=np.stack([x * size[:, :1], y * size[:, 1:2], to * size[:, 2:]], 2))


def limbs(room, thinnest, *rest):
    """The wood of a tree down to the thinnest limbs that `room` triangles allow, and how thin that is."""
    for thin in thinnest:
        made = wood(*rest[:2], thin, *rest[2:])
        if len(made[3]) <= room:
            break
    return made, thin


def lonely(placed, length):
    """How far each spray stands from its neighbours, against the usual, and how many hang below it."""
    mid = placed['at'] + placed['frame'][:, :, 0] * length * 0.5
    alone = cKDTree(mid).query(mid, 4)[0][:, 3]
    beside = cKDTree(mid[:, :2]).query_ball_point(mid[:, :2], 0.8 * length)
    return alone / np.median(alone), np.array([(mid[m, 2] < mid[i, 2] - 0.15).sum() for i, m in enumerate(beside)])


def settled(placed, tree, length, base):
    """The sprays as they can be seen from close by: single ones that look stuck on the trunk or a thick limb are left
    out, and those under the crown reach outwards instead of hanging straight down like the leaf of a pot plant."""
    where, r = (np.concatenate([np.asarray(run[k]) for run in tree.runs]) for k in (0, 1))
    near = cKDTree(where[r > 0.05]).query(placed['at'])[0]
    alone, under = lonely(placed, length)
    keep = ((near > 0.25) | (alone < 1)) & ~((near < 1.2) & (alone > 1.12) & (under == 0))
    keep &= (placed['at'][:, 2] > base) | (under > 0) | (alone < 0.9)
    drawn = where[r > 0.012]
    off = placed['at'] - drawn[cKDTree(drawn).query(placed['at'])[1]]
    keep &= (off[:, 2] > -0.25) | (np.hypot(off[:, 0], off[:, 1]) > -0.7 * off[:, 2]) | (under > 1)      # straight below their branch, nothing around
    placed = {k: v[keep] for k, v in placed.items()}
    F = placed['frame']
    size = np.linalg.norm(F, axis=1)
    x, z = unit(F[:, :, 0]), unit(F[:, :, 2])
    x = unit(x * np.column_stack([np.ones((len(x), 2)), np.where(x[:, 2] < -0.25, 0.30, 1)]))
    z = unit(z - x * np.sum(z * x, 1, keepdims=True) + 1e-6)
    y = np.cross(z, x) * np.asarray(placed['flip'], float)[:, None]
    return dict(placed, frame=np.stack([x * size[:, :1], y * size[:, 1:2], z * size[:, 2:]], 2))


STALK = 18                     # triangles of one


def stalks(placed, tree, thin, length, rect, most):
    """Twigs for sprays at the foot of the crown whose own branch is too thin to be drawn: there nothing hides that they
    would hang on nothing. Each follows the grown branch back to the wood that is drawn."""
    where = np.concatenate([p for p, _ in tree.runs])
    run = np.repeat(np.arange(len(tree.runs)), [len(p) for p, _ in tree.runs])
    step = np.concatenate([np.arange(len(p)) for p, _ in tree.runs])
    solid = np.concatenate([(r >= thin * 0.55) & (r[min(1, len(r) - 1)] >= thin) for _, r in tree.runs])
    near = cKDTree(where)
    bare = cKDTree(where[solid]).query(placed['at'])[0]
    alone, under = lonely(placed, length)
    P, N, U, T, count = [], [], [], [], 0
    x, y, w, h = rect
    for i in np.argsort(-alone * (bare > 0.2) / (1 + 2.0 * under))[:most]:
        if bare[i] <= 0.2:
            break
        path, k = [placed['at'][i]], int(near.query(placed['at'][i])[1])
        for _ in range(12):                                       # down to the foot of this branch, then on along the one that bears it
            first = k - step[k]
            back = np.arange(k, first - 1, -1)
            end = np.flatnonzero(solid[back])
            path += list(where[back[:end[0] + 1] if len(end) else back])
            if len(end):
                break
            same = [j for j in near.query_ball_point(where[first], 1e-4) if run[j] != run[k] and step[j] > 0]
            if not same:
                break
            k = same[0]
        q = np.array(path[::-1])
        q = q[np.concatenate([[True], np.linalg.norm(np.diff(q, axis=0), axis=1) > 1e-3])]
        if len(q) < 2:
            continue
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(q, axis=0), axis=1))])
        t = np.linspace(0, s[-1], 4)
        q = np.column_stack([np.interp(t, s, q[:, a]) for a in range(3)])
        pos, nor, uv, tri = tube(q, np.linspace(min(thin * 0.6, 0.013), 0.006, 4), 3)
        P.append(pos), N.append(nor), T.append(tri + count)
        U.append(np.column_stack([x + 0.5 + uv[:, 0] * 0.4 * (w - 1), y + 0.5 + (0.1 + 0.8 * uv[:, 1] / max(uv[-1, 1], STRIP)) * (h - 1)]))
        count += len(pos)
    return [np.concatenate(a) for a in (P, N, U, T)] if P else None


def clothed(placed, sprites, light):
    """Every spray of the tree as its card(s): vertices, uv in pixels of the atlas, normals of the crown, openness."""
    P, U, T, count = [], [], [], 0
    for i in range(len(placed['at'])):
        s = sprites[placed['variant'][i]]
        F, at = placed['frame'][i], placed['at'][i]
        for pos, uv, tri in s['cards']:
            P.append(pos @ F.T + at)
            U.append(np.column_stack([s['x'] + uv[:, 0] * s['w'], s['y'] + uv[:, 1] * s['h']]))
            T.append((tri if placed['flip'][i] > 0 else tri[:, ::-1]) + count)
            count += len(pos)
    P, U, T = np.concatenate(P), np.concatenate(U), np.concatenate(T)
    return P, unit(light.sample(light.normal, P)), U, T, light.free(P)


def gathered(placed, sprites, light, count, length, rng, full=0.86):
    """The middle tree: neighbouring sprays joined into fewer, larger cards, together as much leaf as `full` of theirs."""
    mid = placed['at'] + placed['frame'][:, :, 0] * length * 0.5
    z = unit(placed['frame'][:, :, 2])
    x = unit(placed['frame'][:, :, 0])
    where = np.column_stack([mid, z * 0.5])
    label = kmeans2(where, int(count * 0.7), seed=3, minit='++')[1]
    tall, reach = mid[:, 2], np.linalg.norm(mid[:, :2], axis=1)
    band = max(np.ptp(tall) / 14, 0.15)
    wide = lambda h: max(np.quantile(reach[np.abs(tall - h) < band], 0.85), 0.35) if (np.abs(tall - h) < band).any() else 0.35

    def crowded(k):                     # how much larger than the crown's own breadth there
        m = np.flatnonzero(label == k)
        if len(m) < 2:
            return 0
        c = mid[m].mean(0)
        return (np.linalg.norm(mid[m] - c, axis=1).max() + length * 0.3) / min(wide(c[2]) + 0.35, 2.4)
    worth = {k: crowded(k) for k in range(label.max() + 1)}
    while len(worth) < count:           # split where a card would stand out most
        k = max(worth, key=worth.get)
        m, new = np.flatnonzero(label == k), len(worth)
        d = mid[m] - mid[m].mean(0)
        half = d @ np.linalg.svd(d, full_matrices=False)[2][0] > 0
        label[m[half]] = new
        worth[k], worth[new] = crowded(k), crowded(new)
    at, frame, variant, flip, room = [], [], [], [], []
    for k in range(count):
        m = np.flatnonzero(label == k)
        if not len(m):
            continue
        c = mid[m].mean(0)
        up = unit(z[m].mean(0) + 1e-6)
        ax = x[m].mean(0)
        ax = unit(ax - up * (ax @ up) + 1e-6)
        y = np.cross(up, ax)
        d = mid[m] - c
        # as wide as the sprays it stands for
        lx, ly = (np.abs(d @ ax)).max() + length * 0.52, (np.abs(d @ y)).max() + length * 0.40
        sx, sy = lx * 2 / length * 0.88, ly * 2 / length * 1.12
        s = math.sqrt(sx * sy)
        sx, sy = np.clip(sx, s * 0.8, s * 1.25), np.clip(sy, s * 0.8, s * 1.25)
        room.append(max(2.3 * wide(c[2]) / length, 0.9) / max(sx, sy))
        f = 1.0 if rng.uniform() < 0.5 else -1.0
        frame.append(np.stack([ax * sx, y * f * sy, up * s], 1))
        at.append(c - ax * sx * length * 0.5)
        variant.append(int(rng.integers(0, len(sprites))))
        flip.append(f)
    at, frame = np.array(at), np.array(frame)
    have = lambda f: np.linalg.norm(np.cross(f[:, :, 0], f[:, :, 1]), axis=1).sum()
    k = math.sqrt(full * have(placed['frame']) / have(frame))
    middle = at + frame[:, :, 0] * length * 0.5
    frame = frame * np.minimum(k, room)[:, None, None]
    return dict(at=middle - frame[:, :, 0] * length * 0.5, frame=frame, variant=np.array(variant), flip=np.array(flip))


def pack(pos, normal, uv, light, size):
    """20 bytes a vertex: position float32 x 3, normal int8 x 4 (w = openness), uv uint16 x 2."""
    v = np.zeros(len(pos), dtype=[('p', '<f4', 3), ('n', 'i1', 4), ('t', '<u2', 2)])
    v['p'] = pos
    v['n'][:, :3] = np.round(unit(normal) * 127)
    v['n'][:, 3] = np.round(np.clip(light, 0, 1) * 127)
    v['t'] = np.round(np.clip(uv / np.array(size), 0, 1) * 65535)
    return v
