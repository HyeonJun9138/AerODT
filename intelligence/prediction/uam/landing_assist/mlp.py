"""A small multilayer perceptron in numpy: ReLU hidden layers, a sigmoid or softmax output, Adam.

The web environment has numpy and no deep-learning library (ADR 20261123_uam_landing_assist), and the
landing assist models are small enough that this is all they need. Weights save to and load from npz.
"""
from __future__ import annotations

import numpy as np


class Mlp:
    def __init__(self, sizes, *, output="sigmoid", seed=0, weights=None):
        self.sizes, self.output = tuple(int(v) for v in sizes), output
        if weights is not None:
            self.weights = [np.asarray(w, np.float32) for w in weights]
            return
        rng = np.random.default_rng(seed)
        self.weights = []
        for a, b in zip(self.sizes, self.sizes[1:]):
            self.weights.append((rng.normal(0, np.sqrt(2 / a), (a, b))).astype(np.float32))
            self.weights.append(np.zeros(b, np.float32))

    def forward(self, x, keep=False):
        h, cache = x.astype(np.float32, copy=False), []
        layers = len(self.weights) // 2
        for k in range(layers):
            w, b = self.weights[2 * k], self.weights[2 * k + 1]
            cache.append(h)
            h = h @ w + b
            if k < layers - 1:
                h = np.maximum(h, 0)
        if self.output == "sigmoid":
            out = 1 / (1 + np.exp(-np.clip(h[:, 0], -30, 30)))
        else:
            h = h - h.max(axis=1, keepdims=True)
            e = np.exp(h)
            out = e / e.sum(axis=1, keepdims=True)
        return (out, cache) if keep else out

    def loss_and_grads(self, x, y, sample_weight=None, l2=1e-5):
        out, cache = self.forward(x, keep=True)
        n = len(x)
        weight = np.ones(n, np.float32) if sample_weight is None else sample_weight.astype(np.float32)
        if self.output == "sigmoid":
            p = np.clip(out, 1e-6, 1 - 1e-6)
            loss = -np.sum(weight * (y * np.log(p) + (1 - y) * np.log(1 - p))) / weight.sum()
            delta = ((out - y) * weight / weight.sum())[:, None].astype(np.float32)
        else:
            p = np.clip(out[np.arange(n), y], 1e-9, 1)
            loss = -np.sum(weight * np.log(p)) / weight.sum()
            delta = out.copy()
            delta[np.arange(n), y] -= 1
            delta = (delta * (weight / weight.sum())[:, None]).astype(np.float32)
        grads = [None] * len(self.weights)
        layers = len(self.weights) // 2
        for k in range(layers - 1, -1, -1):
            h = cache[k]
            w = self.weights[2 * k]
            grads[2 * k] = h.T @ delta + l2 * w
            grads[2 * k + 1] = delta.sum(0)
            if k > 0:
                delta = (delta @ w.T) * (h > 0)
        loss += .5 * l2 * sum(float(np.sum(self.weights[2 * k] ** 2)) for k in range(layers))
        return float(loss), grads


class Adam:
    def __init__(self, weights, rate=2e-3, beta1=.9, beta2=.999):
        self.rate, self.beta1, self.beta2, self.step = rate, beta1, beta2, 0
        self.m = [np.zeros_like(w) for w in weights]
        self.v = [np.zeros_like(w) for w in weights]

    def apply(self, weights, grads):
        self.step += 1
        b1, b2 = self.beta1, self.beta2
        for k, (w, g) in enumerate(zip(weights, grads)):
            self.m[k] = b1 * self.m[k] + (1 - b1) * g
            self.v[k] = b2 * self.v[k] + (1 - b2) * g * g
            mh = self.m[k] / (1 - b1 ** self.step)
            vh = self.v[k] / (1 - b2 ** self.step)
            w -= (self.rate * mh / (np.sqrt(vh) + 1e-8)).astype(w.dtype)
