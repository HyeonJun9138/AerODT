"""A NASA reference hull as one smooth surface, from the numbers in nasa_shapes/<aircraft>.json.

A point of the starboard half is named by a flat chart (stereographic, so nothing is singular at nose or tail). The
chart gives a direction d; the point is (centre + half * d.x, axis(x) + r * d.y, middle + r * d.z), r being a bicubic
spline over the chart and axis(x) a bent centre line. airtaxi_skin.cut triangulates it with every window, door and
paint line as an edge. glTF axes, metres. No Blender is needed here: the assembler uses the same surface.
"""
import json
import math
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent


def unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-12)


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * t * (t * (6 * t - 15) + 10)


def curve(points):
    """Smooth function through (x, y) points (monotone cubic), carried on straight outside them."""
    x, y = np.array(points, float).T
    if x[0] > x[-1]:
        x, y = x[::-1], y[::-1]
    h, d = np.diff(x), np.diff(y) / np.diff(x)
    m = np.zeros(len(x))
    for i in range(1, len(x) - 1):
        if d[i - 1] * d[i] > 0:
            a, b = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (a + b) / (a / d[i - 1] + b / d[i])
    m[0], m[-1] = d[0], d[-1]

    def f(q):
        q = np.asarray(q, float)
        i = np.clip(np.searchsorted(x, q) - 1, 0, len(h) - 1)
        t = (q - x[i]) / h[i]
        u = np.clip(t, 0, 1)
        v = ((2 * u ** 3 - 3 * u ** 2 + 1) * y[i] + (u ** 3 - 2 * u ** 2 + u) * h[i] * m[i] +
             (-2 * u ** 3 + 3 * u ** 2) * y[i + 1] + (u ** 3 - u ** 2) * h[i] * m[i + 1])
        return v + np.where(q < x[0], (q - x[0]) * m[0], 0) + np.where(q > x[-1], (q - x[-1]) * m[-1], 0)
    return f


def shapes(asset):
    return json.loads((HERE / 'nasa_shapes' / f'{asset}.json').read_text())


class Hull:
    """The bare skin, and optionally `lift(P)`, how much further from the centre line it stands (a roof fairing)."""

    def __init__(self, shape, lift=None):
        self.cx, self.cz = shape['centre']
        self.half, (self.low, self.high) = shape['half'], shape['range']
        self.coef = np.array(shape['coefficients'])
        self.axis, self.lift = curve(shape['axis']), lift

    def radius(self, X, Y):
        k = len(self.coef)
        h = (self.high - self.low) / (k - 3)

        def basis(t):
            u = (np.asarray(t, float) - self.low) / h
            i = np.clip(np.floor(u).astype(int), 0, k - 4)
            f = u - i
            return i, np.stack([(1 - f) ** 3, 3 * f ** 3 - 6 * f * f + 4, -3 * f ** 3 + 3 * f * f + 3 * f + 1, f ** 3], -1) / 6
        (i, a), (j, b) = basis(X), basis(Y)
        return sum(self.coef[i + p, j + q] * a[..., p] * b[..., q] for p in range(4) for q in range(4))

    def bare(self, X, Y):
        X, Y = np.asarray(X, float), np.asarray(Y, float)
        s = X * X + Y * Y
        dx, dy, dz = 2 * X / (1 + s), 2 * Y / (1 + s), (1 - s) / (1 + s)
        r, x = self.radius(X, Y), self.cx + self.half * dx
        return np.stack([x, self.axis(x) + r * dy, self.cz + r * dz], -1)

    @staticmethod
    def _normal(f, X, Y, e=1e-4):
        return unit(np.cross(f(X + e, Y) - f(X - e, Y), f(X, Y + e) - f(X, Y - e)))

    def point(self, X, Y):
        P = self.bare(X, Y)
        if self.lift is None:
            return P
        out = np.stack([0 * P[..., 0], P[..., 1] - self.axis(P[..., 0]), P[..., 2] - self.cz], -1)
        return P + unit(out) * self.lift(P)[..., None]

    def normal(self, X, Y):
        return self._normal(self.point, np.asarray(X, float), np.asarray(Y, float))

    def chart(self, P):
        """The chart point beside P: same x, same direction round the centre line (starboard; |z| is used)."""
        P = np.asarray(P, float)
        dx = np.clip((P[..., 0] - self.cx) / self.half, -.99999, .99999)
        y, z = P[..., 1] - self.axis(P[..., 0]), np.abs(P[..., 2] - self.cz)
        w = np.sqrt(1 - dx * dx) / np.maximum(np.hypot(y, z), 1e-9)
        k = 1 + z * w
        return dx / k, y * w / k

    def onto(self, P):
        """Nearest skin point (a few steps from the one beside P) and the normal there; port points stay port."""
        P = np.asarray(P, float)
        side = np.where(P[..., 2] < self.cz, -1., 1.)
        A = P.copy()
        A[..., 2] = self.cz + np.abs(P[..., 2] - self.cz)
        Q = A
        for _ in range(4):
            X, Y = self.chart(Q)
            S, n = self.point(X, Y), self.normal(X, Y)
            Q = A - n * np.sum((A - S) * n, -1)[..., None]              # foot on the tangent plane
        X, Y = self.chart(Q)
        S, n = self.point(X, Y), self.normal(X, Y)
        S[..., 2] = self.cz + (S[..., 2] - self.cz) * side
        n[..., 2] *= side
        return S, n

    def height(self, P):
        S, n = self.onto(P)
        return np.sum((np.asarray(P, float) - S) * n, -1)
