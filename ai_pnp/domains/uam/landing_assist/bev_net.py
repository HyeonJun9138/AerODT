"""The two networks that look at the whole deck at once, run in numpy.

``BevNet`` reads the observation grid as an image (every cell's features, with what was measured, what
is fresh, what the map knows) and answers three things for each cell: is there an obstacle, of what
kind, how high. Where the per-cell model judges a cell from its own figures and its eight neighbours,
this one sees shapes: a scatter of dust is not the outline of a person.

``SceneFlow`` is the generative one. Given what has been observed it draws a whole height map of the
deck, including the cells no sensor reached, by carrying noise to a scene along a learned flow in a few
steps (flow matching, the family MeanFlow belongs to). Drawn several times, the draws agree where the
evidence decides and differ where it does not; that spread is its uncertainty. What it draws for unseen
cells is an estimate and is shown as one: the landing judgement never reads it
(ADR 20261123_uam_landing_assist).

Both are trained with torch where an environment has it (``torch_training.py``) and stored as plain
arrays; this file has no dependency but numpy, and the trainer imports it by path to check that the
numpy forward gives what torch gives.
"""
from __future__ import annotations

import math

import numpy as np

GRID = 64
FEATURE_COUNT = 18
OBJECT_CLASS_COUNT = 5
# What BevNet is given per cell besides the 18 grid features (which are standardised and zeroed where
# nothing was measured): measured, fresh, seen, known structure, on the deck, distance from the pad
# centre, the vehicle's height and its distance from the cell.
BEV_EXTRA = ("measured", "fresh", "seen", "known", "deck", "radial", "vehicle_height", "vehicle_distance")
BEV_CHANNELS = FEATURE_COUNT + len(BEV_EXTRA)
# What SceneFlow is conditioned on.
FLOW_CONDITION = ("memory_height", "memory_probability", "persistence", "elevated_share", "returns", "measured",
                  "fresh", "seen", "age", "prior_height", "deck", "radial", "vehicle_height", "vehicle_distance")
FLOW_CHANNELS = len(FLOW_CONDITION) + 2          # the noisy map and the time
HEIGHT_SCALE_M = 2.5                               # BevNet's height head: metres / 2.5
# SceneFlow's map is not metres but a code that spreads the low heights out: 0 m is -1, 0.25 m is -1/3,
# 0.5 m is 0, 2 m is 0.6. A little noise left near -1 is then a few centimetres, not an obstacle.
HEIGHT_HALF_M = .5
CODE_MAX = .9


def encode_height(h):
    return 2. * h / (h + HEIGHT_HALF_M) - 1.


def decode_height(code):
    code = np.clip(code, -1., CODE_MAX)
    return HEIGHT_HALF_M * (1. + code) / (1. - code)
TIME_FREQUENCIES = 8
OCCUPIED_M = .25

BEV_LAYERS = (  # name, in, out, kernel, stride
    ("e1", BEV_CHANNELS, 32, 3, 1), ("e1b", 32, 32, 3, 1), ("e2", 32, 64, 3, 2), ("e2b", 64, 64, 3, 1),
    ("e3", 64, 96, 3, 2), ("e3b", 96, 96, 3, 1), ("d2r", 160, 64, 1, 1), ("d2", 64, 64, 3, 1),
    ("d1r", 96, 32, 1, 1), ("d1", 32, 32, 3, 1), ("occ", 32, 1, 1, 1), ("cls", 32, OBJECT_CLASS_COUNT, 1, 1),
    ("hgt", 32, 1, 1, 1),
)
FLOW_LAYERS = (
    ("s1", FLOW_CHANNELS, 24, 3, 2), ("s1b", 24, 48, 3, 1), ("s2", 48, 96, 3, 2), ("s2b", 96, 96, 3, 1),
    ("u1r", 144, 48, 1, 1), ("u1", 48, 48, 3, 1), ("u0r", 48 + FLOW_CHANNELS, 24, 1, 1), ("u0", 24, 24, 3, 1),
    ("out", 24, 1, 1, 1),
)
FLOW_FILM = (("f1", 48), ("f2", 96))               # the time, added to the channels of s1b and s2b


def conv2d(x, w, b, stride=1):
    """Cross-correlation as torch's Conv2d does it: x (B, C, H, W), w (O, C, k, k), same padding."""
    batch, channels, height, width = x.shape
    out, _, k, _ = w.shape
    if k == 1:
        y = np.tensordot(x, w[:, :, 0, 0], axes=([1], [1])).transpose(0, 3, 1, 2) + b[None, :, None, None]
        return y[:, :, ::stride, ::stride] if stride > 1 else y
    pad = k // 2
    padded = np.pad(x, ((0, 0), (0, 0), (pad, pad), (pad, pad)))
    windows = np.lib.stride_tricks.sliding_window_view(padded, (k, k), axis=(2, 3))[:, :, ::stride, ::stride]
    rows, cols = windows.shape[2], windows.shape[3]
    flat = np.ascontiguousarray(windows.transpose(0, 2, 3, 1, 4, 5)).reshape(batch * rows * cols, channels * k * k)
    y = flat @ w.reshape(out, -1).T + b
    return y.reshape(batch, rows, cols, out).transpose(0, 3, 1, 2)


def silu(x):
    return x / (1. + np.exp(-np.clip(x, -30., 30.)))


def upsample(x):
    return x.repeat(2, axis=2).repeat(2, axis=3)


def time_embedding(t):
    """t (B,) in 0..1 to (B, 2 * TIME_FREQUENCIES): sines and cosines at doubling rates."""
    rates = (2. ** np.arange(TIME_FREQUENCIES, dtype=np.float32)) * math.pi
    angles = np.asarray(t, np.float32)[:, None] * rates[None, :]
    return np.concatenate([np.sin(angles), np.cos(angles)], axis=1).astype(np.float32)


def parameter_count(weights):
    return int(sum(int(np.prod(value.shape)) for value in weights.values()))


class BevNet:
    def __init__(self, weights, mean, scale):
        self.w = {k: np.asarray(v, np.float32) for k, v in weights.items()}
        self.mean, self.scale = np.asarray(mean, np.float32), np.asarray(scale, np.float32)

    def planes(self, features, ctx):
        """The input image from the grid's features (cells, 18) and the masks in ``ctx`` (each (cells,))."""
        measured = ctx["measured"].astype(np.float32)
        standard = (features - self.mean) / self.scale * measured[:, None]
        extra = np.stack([measured, ctx["fresh"].astype(np.float32), ctx["seen"].astype(np.float32),
                          ctx["known"].astype(np.float32), ctx["deck"].astype(np.float32), ctx["radial"],
                          np.full(len(measured), ctx["vehicle_height"], np.float32), ctx["vehicle_distance"]], axis=1)
        image = np.concatenate([standard, extra.astype(np.float32)], axis=1)
        return image.T.reshape(1, BEV_CHANNELS, GRID, GRID).astype(np.float32)

    def forward(self, x):
        w = self.w
        c = lambda name, value, stride=1: conv2d(value, w[name + ".w"], w[name + ".b"], stride)
        e1 = silu(c("e1b", silu(c("e1", x))))
        e2 = silu(c("e2b", silu(c("e2", e1, 2))))
        e3 = silu(c("e3b", silu(c("e3", e2, 2))))
        d2 = silu(c("d2", silu(c("d2r", np.concatenate([upsample(e3), e2], axis=1)))))
        d1 = silu(c("d1", silu(c("d1r", np.concatenate([upsample(d2), e1], axis=1)))))
        return c("occ", d1), c("cls", d1), c("hgt", d1)

    def predict(self, features, ctx):
        """Obstacle probability (cells,), class probabilities (cells, 5) and height in metres (cells,)."""
        occ, cls, hgt = self.forward(self.planes(features, ctx))
        probability = 1. / (1. + np.exp(-np.clip(occ[0, 0].ravel(), -30, 30)))
        logits = cls[0].reshape(OBJECT_CLASS_COUNT, -1).T
        logits = logits - logits.max(axis=1, keepdims=True)
        classes = np.exp(logits)
        classes /= classes.sum(axis=1, keepdims=True)
        return probability.astype(np.float32), classes.astype(np.float32), np.maximum(hgt[0, 0].ravel(), 0.) * HEIGHT_SCALE_M


class SceneFlow:
    def __init__(self, weights, steps=4, samples=8):
        self.w = {k: np.asarray(v, np.float32) for k, v in weights.items()}
        self.steps, self.samples = int(steps), int(samples)

    @staticmethod
    def condition(ctx):
        """The conditioning image (1, channels, 64, 64) from per-cell arrays named in FLOW_CONDITION."""
        planes = [np.asarray(ctx[name], np.float32) for name in FLOW_CONDITION]
        return np.stack(planes, axis=0).reshape(1, len(FLOW_CONDITION), GRID, GRID)

    def velocity(self, x, t, condition):
        w = self.w
        c = lambda name, value, stride=1: conv2d(value, w[name + ".w"], w[name + ".b"], stride)
        batch = x.shape[0]
        emb = time_embedding(t)
        film = lambda name: (emb @ w[name + ".w"].T + w[name + ".b"])[:, :, None, None]
        tplane = np.broadcast_to(np.asarray(t, np.float32)[:, None, None, None], (batch, 1, GRID, GRID))
        inp = np.concatenate([x, np.broadcast_to(condition, (batch, condition.shape[1], GRID, GRID)), tplane], axis=1)
        s1 = silu(c("s1", inp, 2))
        s1 = silu(c("s1b", s1) + film("f1"))
        s2 = silu(c("s2", s1, 2))
        s2 = silu(c("s2b", s2) + film("f2"))
        u1 = silu(c("u1", silu(c("u1r", np.concatenate([upsample(s2), s1], axis=1)))))
        u0 = silu(c("u0", silu(c("u0r", np.concatenate([upsample(u1), inp], axis=1)))))
        return c("out", u0)

    def sample(self, condition, rng, samples=None, steps=None):
        """Height maps in metres, (samples, cells): noise carried along the flow in ``steps`` Euler steps."""
        samples, steps = samples or self.samples, steps or self.steps
        x = rng.standard_normal((samples, 1, GRID, GRID)).astype(np.float32)
        for k in range(steps):
            t = np.full(samples, k / steps, np.float32)
            x = x + self.velocity(x, t, condition) / steps
        return decode_height(x[:, 0].reshape(samples, -1))

    def estimate(self, condition, rng):
        """What the draws say: mean height (m), the share of draws with something there, and their spread (m)."""
        heights = self.sample(condition, rng)
        return heights.mean(axis=0), (heights > OCCUPIED_M).mean(axis=0), heights.std(axis=0)


def describe():
    """The two networks as blocks, for the page's picture of them."""
    def blocks(layers):
        return [{"name": name, "in": cin, "out": cout, "kernel": k, "stride": stride,
                 "parameters": cin * cout * k * k + cout} for name, cin, cout, k, stride in layers]
    bev, flow = blocks(BEV_LAYERS), blocks(FLOW_LAYERS)
    film = [{"name": name, "in": 2 * TIME_FREQUENCIES, "out": channels, "kernel": 0, "stride": 0,
             "parameters": 2 * TIME_FREQUENCIES * channels + channels} for name, channels in FLOW_FILM]
    return {
        "bev": {"label": "BEV 합성곱 인식망", "input": [BEV_CHANNELS, GRID, GRID], "layers": bev,
                "parameters": sum(item["parameters"] for item in bev),
                "heads": ["장애물 확률", "종류 5가지", "높이"]},
        "flow": {"label": "장면 생성 모델 (흐름 정합)", "input": [FLOW_CHANNELS, GRID, GRID], "layers": flow + film,
                 "parameters": sum(item["parameters"] for item in flow + film),
                 "heads": ["높이 지도의 속도장"]},
    }


def save(path, weights, **extra):
    np.savez(path, **{f"w:{k}": v for k, v in weights.items()}, **extra)


def load(path):
    with np.load(path) as data:
        weights = {k[2:]: data[k] for k in data.files if k.startswith("w:")}
        extra = {k: data[k] for k in data.files if not k.startswith("w:")}
    return weights, extra
