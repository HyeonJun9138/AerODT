"""Panel faces for procedural cockpits: engraved, backlit legends on painted panels.

CockpitPaint is aircraft_textures.Paint with two more things a cockpit panel needs: words
(drawn with Pillow's built-in font, so every machine draws the same letters) and an
emission layer, the backlighting that makes legends readable at night. Legends are cut a
little into the height map, as engraved panel lettering is.

Used by build_kp2a_cockpit.py.
"""
from __future__ import annotations

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from aircraft_surfaces import encode_image
from aircraft_textures import Paint

_FONTS: dict[int, ImageFont.FreeTypeFont] = {}


def font(size):
    if size not in _FONTS:
        _FONTS[size] = ImageFont.load_default(size=size)
    return _FONTS[size]


def text_mask(text, size, rotate=0):
    """A soft mask (0..1) of `text` in the built-in font, tightly cropped."""
    f = font(size)
    left, top, right, bottom = f.getbbox(text)
    w, h = right - left + 4, bottom - top + 4
    im = Image.new('L', (max(1, w), max(1, h)), 0)
    ImageDraw.Draw(im).text((2 - left, 2 - top), text, font=f, fill=255)
    if rotate:
        im = im.rotate(rotate, expand=True, resample=Image.BICUBIC)
    return np.asarray(im, float) / 255.0


class CockpitPaint(Paint):
    def __init__(self, width, height, color, **kw):
        super().__init__(width, height, color, **kw)
        self.emit = np.zeros((height, width, 3))

    def text(self, text, x, y, size=14, color=(0.86, 0.88, 0.86), glow=(0.30, 0.34, 0.30), depth=0.35,
             rotate=0, align='center'):
        """Legend centred (or left-aligned) at pixel (x, y)."""
        m = text_mask(text, size, rotate)
        h, w = m.shape
        x0 = int(round(x - (w / 2 if align == 'center' else 0)))
        y0 = int(round(y - h / 2))
        xa, ya = max(0, x0), max(0, y0)
        xb, yb = min(self.w, x0 + w), min(self.h, y0 + h)
        if xb <= xa or yb <= ya:
            return
        sub = m[ya - y0:yb - y0, xa - x0:xb - x0]
        sl = (slice(ya, yb), slice(xa, xb))
        self.color[sl] = self.color[sl] * (1 - sub[..., None]) + np.asarray(color) * sub[..., None]
        self.height[sl] -= depth * sub
        self.rough[sl] = self.rough[sl] * (1 - sub) + 0.5 * sub
        if glow is not None:
            self.emit[sl] = np.maximum(self.emit[sl], np.asarray(glow) * sub[..., None])

    def glow_rect(self, x0, y0, x1, y1, color, feather=1.0, alpha=1.0):
        for sl, X, Y in self._window(x0, y0, x1, y1, feather + 1):
            d = self._box_sdf(X, Y, x0, y0, x1, y1, 0.0)
            a = alpha * np.clip(0.5 - d / max(feather, 1e-3), 0, 1)
            self.emit[sl] = np.maximum(self.emit[sl], np.asarray(color) * a[..., None])

    def screw(self, x, y, r=3.2):
        """A recessed panel screw: a dimple with a slot."""
        self.ellipse(x, y, r, r, feather=0.8, color=(0.33, 0.34, 0.35), rough=0.4, metal=0.6)
        for sl, X, Y in self._window(x - r, y - r, x + r, y + r, 2):
            g = np.exp(-((X - x) ** 2 + (Y - y) ** 2) / (r * 0.9) ** 2)
            self.height[sl] -= 0.5 * g
        self.line([(x - r * 0.7, y), (x + r * 0.7, y)], width=0.6, depth=0.6)

    def images_with_emission(self, normal_strength=1.2, quality=90):
        base, normal, orm = self.images(normal_strength, quality)
        emit = Image.fromarray(np.round(np.clip(self.emit, 0, 1) * 255).astype(np.uint8))
        return base, normal, orm, encode_image(emit, quality=quality)
