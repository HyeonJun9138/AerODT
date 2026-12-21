"""Paint for procedural aircraft: base colour, normal and occlusion-roughness-metallic images.

A Paint is a set of layers over one texture: colour (sRGB, 0..1), height (panel lines and
fasteners are cut into it; the normal map is its slope), roughness, metallic and occlusion.
Shapes are drawn in pixels with soft edges, so nothing aliases when the image is filtered.
Everything is drawn from a seeded generator: the same seed paints the same bytes.

Used by build_mumt_uav_models.py.
"""
from __future__ import annotations

import numpy as np
from PIL import Image

from aircraft_surfaces import encode_image


class Paint:
    def __init__(self, width, height, color, *, roughness=0.55, metallic=0.0, seed=0, wrap_y=False):
        self.w, self.h = width, height
        self.color = np.empty((height, width, 3))
        self.color[:] = color
        self.height = np.zeros((height, width))
        self.rough = np.full((height, width), float(roughness))
        self.metal = np.full((height, width), float(metallic))
        self.ao = np.ones((height, width))
        self.rng = np.random.default_rng(seed)
        self.wrap_y = wrap_y

    # ---- noise ------------------------------------------------------------------------

    def noise(self, cell, octaves=3, aspect=1.0):
        """Smooth value noise in [-1, 1]: cells of `cell` pixels (wider by `aspect` along x)."""
        total = np.zeros((self.h, self.w))
        amp, norm = 1.0, 0.0
        for k in range(octaves):
            c = max(2.0, cell / 2 ** k)
            gw = max(2, int(self.w / (c * aspect)) + 3)
            gh = max(2, int(self.h / c) + 3)
            g = self.rng.random((gh, gw)).astype(np.float32)
            img = Image.fromarray(g).resize((self.w, self.h), Image.BICUBIC)
            total += amp * (np.asarray(img, float) * 2 - 1)
            norm += amp
            amp *= 0.5
        return np.clip(total / norm, -1, 1)

    def mottle(self, amount=0.04, cell=96, octaves=4, rough=0.06):
        n = self.noise(cell, octaves)
        self.color *= (1 + amount * n)[..., None]
        self.rough += rough * self.noise(cell * 0.6, 3)

    def streaks(self, amount=0.05, length=60, width=3, darker=True, mask=None):
        """Grime carried aft by the airflow: noise stretched along x."""
        n = self.noise(width, 2, aspect=length / width)
        n = np.clip(n * 2.2 - 0.6, 0, 1)
        if mask is not None:
            n *= mask
        self.color *= (1 - amount * n)[..., None] if darker else (1 + amount * n)[..., None]
        self.rough += 0.03 * n

    # ---- shapes -----------------------------------------------------------------------

    def _window(self, x0, y0, x1, y1, pad):
        xa, xb = int(max(0, np.floor(min(x0, x1) - pad))), int(min(self.w, np.ceil(max(x0, x1) + pad) + 1))
        offsets = [0.0]
        if self.wrap_y:
            offsets = [o for o in (0.0, -self.h, self.h) if min(y0, y1) + o - pad < self.h and max(y0, y1) + o + pad > 0]
        out = []
        for o in offsets:
            ya, yb = int(max(0, np.floor(min(y0, y1) + o - pad))), int(min(self.h, np.ceil(max(y0, y1) + o + pad) + 1))
            if xb > xa and yb > ya:
                X, Y = np.meshgrid(np.arange(xa, xb) + 0.5, np.arange(ya, yb) + 0.5 - o)
                out.append(((slice(ya, yb), slice(xa, xb)), X, Y))
        return out

    @staticmethod
    def _box_sdf(X, Y, x0, y0, x1, y1, r):
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        hx, hy = abs(x1 - x0) / 2, abs(y1 - y0) / 2
        r = min(r, hx, hy)
        qx, qy = np.abs(X - cx) - (hx - r), np.abs(Y - cy) - (hy - r)
        return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r

    def _apply(self, sl, a, color=None, rough=None, metal=None, ao=None, height=None):
        if color is not None:
            c = np.asarray(color, float)
            self.color[sl] = self.color[sl] * (1 - a[..., None]) + c * a[..., None]
        if rough is not None:
            self.rough[sl] = self.rough[sl] * (1 - a) + rough * a
        if metal is not None:
            self.metal[sl] = self.metal[sl] * (1 - a) + metal * a
        if ao is not None:
            self.ao[sl] = self.ao[sl] * (1 - a) + ao * a
        if height is not None:
            self.height[sl] += height * a

    def rect(self, x0, y0, x1, y1, *, radius=0.0, feather=1.0, alpha=1.0, **layers):
        for sl, X, Y in self._window(x0, y0, x1, y1, feather + 1):
            d = self._box_sdf(X, Y, x0, y0, x1, y1, radius)
            self._apply(sl, alpha * np.clip(0.5 - d / max(feather, 1e-3), 0, 1), **layers)

    def ellipse(self, cx, cy, rx, ry, *, feather=1.0, alpha=1.0, **layers):
        for sl, X, Y in self._window(cx - rx, cy - ry, cx + rx, cy + ry, feather + 1):
            d = (np.hypot((X - cx) / rx, (Y - cy) / ry) - 1) * min(rx, ry)
            self._apply(sl, alpha * np.clip(0.5 - d / max(feather, 1e-3), 0, 1), **layers)

    def polygon(self, pts, *, feather=1.0, alpha=1.0, **layers):
        pts = np.asarray(pts, float)
        for sl, X, Y in self._window(pts[:, 0].min(), pts[:, 1].min(), pts[:, 0].max(), pts[:, 1].max(), feather + 1):
            inside = np.zeros(X.shape, bool)
            d = np.full(X.shape, np.inf)
            for (ax, ay), (bx, by) in zip(pts, np.roll(pts, -1, axis=0)):
                cond = ((ay > Y) != (by > Y)) & (X < (bx - ax) * (Y - ay) / np.where(by == ay, 1e-9, by - ay) + ax)
                inside ^= cond
                d = np.minimum(d, _segment_distance(X, Y, ax, ay, bx, by))
            sd = np.where(inside, -d, d)
            self._apply(sl, alpha * np.clip(0.5 - sd / max(feather, 1e-3), 0, 1), **layers)

    def line(self, pts, *, width=1.2, depth=1.0, closed=False, color=None, alpha=0.0):
        """A panel line: a groove cut into the height along the polyline (and a faint shade)."""
        pts = np.asarray(pts, float)
        if closed:
            pts = np.vstack([pts, pts[:1]])
        pad = width * 3
        for sl, X, Y in self._window(pts[:, 0].min(), pts[:, 1].min(), pts[:, 0].max(), pts[:, 1].max(), pad):
            d = np.full(X.shape, np.inf)
            for (ax, ay), (bx, by) in zip(pts[:-1], pts[1:]):
                d = np.minimum(d, _segment_distance(X, Y, ax, ay, bx, by))
            g = np.exp(-(d / width) ** 2)
            self.height[sl] -= depth * g
            self.ao[sl] *= 1 - 0.35 * depth * g
            if color is not None and alpha:
                self._apply(sl, alpha * g, color=color)

    def panel(self, x0, y0, x1, y1, *, radius=3.0, width=1.1, depth=1.0, fasteners=None, inset=3.0,
              tint=None, rough=None):
        """An access panel: rounded outline cut in, fasteners round its edge, a slight tint."""
        if rough is not None:
            self.rect(x0, y0, x1, y1, radius=radius, rough=rough)
        if tint is not None:
            for sl, X, Y in self._window(x0, y0, x1, y1, 2):
                a = np.clip(0.5 - self._box_sdf(X, Y, x0, y0, x1, y1, radius), 0, 1)
                self.color[sl] *= (1 + tint * a)[..., None]
        for sl, X, Y in self._window(x0, y0, x1, y1, width * 3):
            d = np.abs(self._box_sdf(X, Y, x0, y0, x1, y1, radius))
            g = np.exp(-(d / width) ** 2)
            self.height[sl] -= depth * g
            self.ao[sl] *= 1 - 0.35 * depth * g
        if fasteners:
            self.fasteners_on_box(x0 + inset, y0 + inset, x1 - inset, y1 - inset, fasteners)

    def fasteners_on_box(self, x0, y0, x1, y1, spacing, radius=0.9, depth=0.6):
        pts = []
        for (ax, ay), (bx, by) in (((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0))):
            n = max(1, int(np.hypot(bx - ax, by - ay) / spacing))
            for k in range(n):
                f = k / n
                pts.append((ax + (bx - ax) * f, ay + (by - ay) * f))
        self.dimples(pts, radius, depth)

    def rivets(self, pts, spacing, radius=0.8, depth=0.35):
        pts = np.asarray(pts, float)
        out = []
        for (ax, ay), (bx, by) in zip(pts[:-1], pts[1:]):
            n = max(1, int(np.hypot(bx - ax, by - ay) / spacing))
            out += [(ax + (bx - ax) * k / n, ay + (by - ay) * k / n) for k in range(n)]
        self.dimples(out, radius, depth)

    def dimples(self, pts, radius, depth):
        for cx, cy in pts:
            for sl, X, Y in self._window(cx - radius, cy - radius, cx + radius, cy + radius, radius * 2):
                g = np.exp(-((X - cx) ** 2 + (Y - cy) ** 2) / radius ** 2)
                self.height[sl] -= depth * g
                self.ao[sl] *= 1 - 0.2 * depth * g

    def sawtooth(self, x0, y0, x1, y1, teeth, amplitude, *, width=1.1, depth=1.0):
        """A low-observable door edge: a zigzag from (x0, y0) to (x1, y1)."""
        a, b = np.array([x0, y0], float), np.array([x1, y1], float)
        t = b - a
        n = np.array([-t[1], t[0]]) / max(np.linalg.norm(t), 1e-9)
        pts = [a + t * (k / (2 * teeth)) + n * (amplitude if k % 2 else 0) for k in range(2 * teeth + 1)]
        self.line(pts, width=width, depth=depth)

    def roundel(self, cx, cy, r, *, ry=None, low_vis=None):
        """The ROK Air Force roundel: a taegeuk (red over blue) in white within a blue ring.
        `low_vis` draws it in two greys instead (a tone darker and lighter than the paint)."""
        blue, red, white = (0.0, 0.2, 0.47), (0.78, 0.06, 0.18), (0.94, 0.94, 0.92)
        if low_vis is not None:
            dark, light = low_vis
            blue, red, white = dark, light, None
        ry = r if ry is None else ry
        for sl, X, Y in self._window(cx - r, cy - ry, cx + r, cy + ry, 2):
            dx, dy = X - cx, (Y - cy) * r / ry
            rr = np.hypot(dx, dy)
            ring = np.clip(0.5 - (rr - r), 0, 1)
            inner = np.clip(0.5 - (rr - 0.78 * r), 0, 1)
            core = np.clip(0.5 - (rr - 0.5 * r), 0, 1)
            if white is not None:
                self._apply(sl, ring, color=blue)
                self._apply(sl, inner, color=white)
            else:
                self._apply(sl, ring * (1 - inner) * 0.85, color=blue)
            # Taegeuk: red on top, blue below, divided by an S of two half circles.
            s = 0.5 * r
            up = dy < 0
            top_small = np.hypot(dx + s / 2, dy) < s / 2
            bottom_small = np.hypot(dx - s / 2, dy) < s / 2
            is_red = (up & ~bottom_small) | top_small
            self._apply(sl, core * is_red, color=red)
            self._apply(sl, core * ~is_red, color=blue)

    # ---- output -----------------------------------------------------------------------

    def images(self, normal_strength=1.0, quality=88):
        """(base colour, normal, occlusion-roughness-metallic) as encoded image bytes."""
        h = self.height
        if self.wrap_y:
            gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / 2
        else:
            gy = np.gradient(h, axis=0)
        gx = np.gradient(h, axis=1)
        # glTF normal maps: +X toward increasing u (right), +Y toward the top of the image.
        n = np.stack([-gx * normal_strength, gy * normal_strength, np.ones_like(h)], -1)
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        normal = Image.fromarray(np.round((n * 0.5 + 0.5) * 255).astype(np.uint8))
        base = Image.fromarray(np.round(np.clip(self.color, 0, 1) * 255).astype(np.uint8))
        orm = np.stack([np.clip(self.ao, 0, 1), np.clip(self.rough, 0.04, 1), np.clip(self.metal, 0, 1)], -1)
        orm = Image.fromarray(np.round(orm * 255).astype(np.uint8))
        return (encode_image(base, quality=quality), encode_image(normal, quality=92),
                encode_image(orm, quality=quality))


def _segment_distance(X, Y, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy
    t = np.clip(((X - ax) * dx + (Y - ay) * dy) / L2, 0, 1) if L2 > 0 else 0.0
    return np.hypot(X - (ax + t * dx), Y - (ay + t * dy))
