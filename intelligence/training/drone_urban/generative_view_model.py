"""The generative view's network: a small video transformer that draws the flight scene from lens features.

It handles the latents of C context frames and K frames to draw at once. Every frame has a noise time of its own
(t = 0 clean, t = 1 noise) and an earlier time r. With r = t the network answers with the velocity at t (flow
matching); with r < t it answers with the mean velocity from t back to r (MeanFlow), so the same network draws in
many steps or in one. A frame to draw looks at the tokens of the six lenses of its own exposure, and what the
aircraft did since the exposure before conditions every layer. Context frames look at no lens: they are pictures
already drawn.

The arrangement follows the camera-conditioned video transformer of the book 테슬라 리얼리티뷰 따라하기 (chapter 05),
with the lens tokens and the motion of this aircraft.
"""
import math

import torch
from torch import nn
import torch.nn.functional as F

SIZES = {"S": (384, 12, 6), "B": (768, 12, 12)}  # width, layers, heads
# Metres forward, left and up and degrees turned in one exposure, then pitch, roll (degrees) and height (m).
MOTION_SCALE = (.5, .5, .5, 5., 10., 10., 10.)
# The fused attention kernel has no forward-mode derivative; MeanFlow's training turns it off while it takes one.
ATTENTION = {"fused": True}


def time_code(value, width=256):
    half = width // 2
    kind = torch.float64 if value.dtype == torch.float64 else torch.float32
    rates = torch.exp(-math.log(10000.) * torch.arange(half, device=value.device, dtype=kind) / half)
    angle = value.to(kind)[..., None] * 1000. * rates
    return torch.cat([angle.cos(), angle.sin()], -1)


class Attention(nn.Module):
    def __init__(self, width, heads, source=None):
        super().__init__()
        self.heads = heads
        self.query = nn.Linear(width, width)
        self.key_value = nn.Linear(source or width, 2 * width)
        self.out = nn.Linear(width, width)
        self.query_norm = nn.LayerNorm(width // heads, elementwise_affine=False)
        self.key_norm = nn.LayerNorm(width // heads, elementwise_affine=False)

    def forward(self, x, source=None):
        batch, count, width = x.shape
        source = x if source is None else source
        q = self.query_norm(self.query(x).view(batch, count, self.heads, -1).transpose(1, 2))
        k, v = self.key_value(source).view(batch, source.shape[1], 2, self.heads, -1).permute(2, 0, 3, 1, 4)
        k = self.key_norm(k)
        if ATTENTION["fused"]:
            y = F.scaled_dot_product_attention(q, k, v)
        else:
            y = ((q @ k.transpose(-1, -2)) * q.shape[-1] ** -.5).softmax(-1) @ v
        return self.out(y.transpose(1, 2).reshape(batch, count, width))


class Layer(nn.Module):
    def __init__(self, width, heads):
        super().__init__()
        self.norms = nn.ModuleList(nn.LayerNorm(width, elementwise_affine=False) for _ in range(3))
        self.frames, self.lenses = Attention(width, heads), Attention(width, heads)
        self.mlp = nn.Sequential(nn.Linear(width, 4 * width), nn.GELU(approximate="tanh"), nn.Linear(4 * width, width))
        self.adapt = nn.Linear(width, 9 * width)
        nn.init.zeros_(self.adapt.weight)
        nn.init.zeros_(self.adapt.bias)

    def forward(self, x, condition, lenses):
        """x (B, F, T, W) tokens by frame, condition (B, F, 1, W), lenses (B*K, M, W) for the last K frames."""
        batch, frames, tokens, width = x.shape
        s1, b1, g1, s2, b2, g2, s3, b3, g3 = self.adapt(F.silu(condition)).chunk(9, -1)
        # Every token of every frame attends to all of them: space and time together.
        h = (self.norms[0](x) * (1 + s1) + b1).reshape(batch, frames * tokens, width)
        x = x + g1 * self.frames(h).reshape(batch, frames, tokens, width)
        drawn = lenses.shape[0] // batch
        tail = x[:, -drawn:]
        h = (self.norms[1](tail) * (1 + s2[:, -drawn:]) + b2[:, -drawn:]).reshape(batch * drawn, tokens, width)
        tail = tail + g2[:, -drawn:] * self.lenses(h, lenses).reshape(batch, drawn, tokens, width)
        x = torch.cat([x[:, :-drawn], tail], 1)
        return x + g3 * self.mlp(self.norms[2](x) * (1 + s3) + b3)


class GenerativeView(nn.Module):
    def __init__(self, size="S", channels=4, latent=(18, 32), patch=2, feature_width=384, lens_tokens=256, lenses=6,
                 motion=len(MOTION_SCALE), longest=16):
        super().__init__()
        width, layers, heads = SIZES[size]
        self.definition = dict(size=size, channels=channels, latent=list(latent), patch=patch, feature_width=feature_width,
                               lens_tokens=lens_tokens, lenses=lenses, motion=motion, longest=longest)
        self.patch, self.channels = patch, channels
        self.rows, self.columns = latent[0] // patch, latent[1] // patch
        self.tokens = self.rows * self.columns
        self.enter = nn.Linear(channels * patch * patch, width)
        self.place = nn.Parameter(torch.randn(1, 1, self.tokens, width) * .02)
        self.order = nn.Parameter(torch.randn(1, longest, 1, width) * .02)
        self.time = nn.Sequential(nn.Linear(256, width), nn.SiLU(), nn.Linear(width, width))
        self.interval = nn.Sequential(nn.Linear(256, width), nn.SiLU(), nn.Linear(width, width))
        self.moved = nn.Sequential(nn.Linear(motion, width), nn.SiLU(), nn.Linear(width, width))
        self.register_buffer("motion_scale", torch.tensor(MOTION_SCALE[:motion]), persistent=False)
        self.lens_enter = nn.Sequential(nn.LayerNorm(feature_width), nn.Linear(feature_width, width))
        self.lens_place = nn.Parameter(torch.randn(1, lenses * lens_tokens, width) * .02)
        self.layers = nn.ModuleList(Layer(width, heads) for _ in range(layers))
        self.last_norm = nn.LayerNorm(width, elementwise_affine=False)
        self.last_adapt = nn.Linear(width, 2 * width)
        self.leave = nn.Linear(width, channels * patch * patch)
        for module in (self.last_adapt, self.leave):
            nn.init.zeros_(module.weight)
            nn.init.zeros_(module.bias)

    def patches(self, z):
        batch, frames, channels, height, width = z.shape
        p = self.patch
        z = z.reshape(batch, frames, channels, height // p, p, width // p, p).permute(0, 1, 3, 5, 2, 4, 6)
        return z.reshape(batch, frames, self.tokens, channels * p * p)

    def pictures(self, x):
        batch, frames = x.shape[:2]
        p = self.patch
        x = x.reshape(batch, frames, self.rows, self.columns, self.channels, p, p).permute(0, 1, 4, 2, 5, 3, 6)
        return x.reshape(batch, frames, self.channels, self.rows * p, self.columns * p)

    def forward(self, z, t, r, features, motion):
        """The velocity (r = t) or the mean velocity back to r (r < t) of every frame.

        z (B, F, C, H, W): the latents of the context frames, then of the K frames to draw. t, r (B, F): their times.
        features (B, K, lenses, tokens, width): the lens tokens of the frames to draw. motion (B, F, 7).
        What is returned for the context frames is not used.
        """
        batch, frames = z.shape[:2]
        x = self.enter(self.patches(z)) + self.place + self.order[:, :frames]
        kind = self.enter.weight.dtype
        condition = (self.time(time_code(t).to(kind)) + self.interval(time_code(t - r).to(kind))
                     + self.moved(motion / self.motion_scale))[:, :, None]
        drawn = features.shape[1]
        lenses = self.lens_enter(features.reshape(batch * drawn, -1, features.shape[-1])) + self.lens_place
        for layer in self.layers:
            x = layer(x, condition, lenses)
        scale, shift = self.last_adapt(F.silu(condition)).chunk(2, -1)
        return self.pictures(self.leave(self.last_norm(x) * (1 + scale) + shift))


@torch.no_grad()
def draw(model, context, context_time, features, motion, steps=1, mean=True, noise=None):
    """The next K frames after the context, in `steps` evaluations from noise (t = 1) to the picture (t = 0).

    mean: each step asks for the mean velocity over its own interval, which a MeanFlow network has learnt, so one
    step can be enough. Without it each step asks for the velocity at its start (flow matching, Euler's method).
    """
    batch, held = context.shape[:2]
    drawn = features.shape[1]
    z = torch.randn((batch, drawn) + context.shape[2:], device=context.device) if noise is None else noise
    marks = torch.linspace(1., 0., steps + 1, device=context.device)
    for now, then in zip(marks[:-1], marks[1:]):
        t = torch.cat([context_time, now.expand(batch, drawn)], 1)
        r = torch.cat([context_time, (then if mean else now).expand(batch, drawn)], 1)
        z = z - (now - then) * model(torch.cat([context, z], 1), t, r, features, motion)[:, held:].float()
    return z
