"""The KF-21 display model's paint: one texture atlas baked from the airframe's own 3D shape.

Every textured part (kf21_airframe.Piece) brings its unwrapped chart; the charts are laid out on
one square atlas, every texel is traced back to the point of the airframe it covers, and the paint
is worked out there in 3D, so it runs on across the seams between charts:

- the prototypes' two-tone grey: soft-edged darker patches over a light grey on the top and sides,
  a lighter grey underneath; a darker radome and leading-edge bands;
- panel lines, control surfaces, gear and engine-bay doors, grilles and the gun port, drawn on a
  few projections of the airframe (top, bottom, either side, each wing, stabilator and fin);
- low-visibility markings: the ROKAF roundel on the intakes and wings, KF-21 on the fins,
  rescue and warning stencils, formation-light strips, the refuelling receptacle's guide lines;
- the intake ducts darkening inward, the hot metal round the nozzles;
- occlusion: how much of the sky each point sees (rays through a voxel shell of the whole model),
  multiplied into the colour because AeroDT draws aircraft without an environment map.

Base colour is a JPEG, metallic-roughness a PNG, both 2048 square. Deterministic: the same code,
NumPy and Pillow give the same bytes (Pillow's own font is used for the stencils).
"""
from __future__ import annotations

import io
import math
import warnings

import numpy as np
from PIL import Image, ImageDraw, ImageFont

import kf21_airframe as af

SIZE = 2048
PAD = 6                                    # texels round each chart
RASTER = 160                               # pixels a metre on the projections

LIGHT = np.array([154, 161, 167], float)  # light ghost grey
DARK = np.array([113, 121, 129], float)   # the darker patches
UNDER = np.array([163, 169, 174], float)
RADOME = np.array([138, 144, 150], float)
EDGE = np.array([128, 135, 142], float)   # leading edges and lips
MARK = np.array([104, 111, 118], float)   # low-visibility markings
STENCIL = np.array([214, 216, 214], float)
FORMATION = np.array([178, 190, 150], float)
INTAKE_WHITE = np.array([206, 208, 206], float)
HOT = np.array([92, 86, 80], float)


def rgba(colour, alpha=255):
    return tuple(int(round(v)) for v in (*colour, alpha))


# ---- layout ----------------------------------------------------------------------------------------

def layout(pieces, size=SIZE, pad=PAD):
    """Lay every chart on the atlas at one scale (texels a metre), as large as fits, each chart
    turned to lie long side across; set each piece's `atlas` coordinates (0-1, v down from the
    top as glTF has it). Returns the scale."""
    grouped = {}
    for piece in pieces:
        grouped.setdefault(piece.chart, []).append(piece)
    boxes = {}
    for key, group in grouped.items():
        uv = np.concatenate([p.uv for p in group])
        lo, hi = uv.min(0), uv.max(0)
        boxes[key] = (lo, hi - lo)
    order = sorted(boxes, key=lambda k: (-min(boxes[k][1]), k))

    def pack(scale):
        placed, x, y, row = {}, 0, 0, 0
        for key in order:
            extent = boxes[key][1]
            turn = bool(extent[1] > extent[0])
            w, h = (extent[::-1] if turn else extent) * scale
            w, h = int(math.ceil(w)) + 2 * pad, int(math.ceil(h)) + 2 * pad
            if w > size:
                return None
            if x + w > size:
                x, y, row = 0, y + row, 0
            if y + h > size:
                return None
            placed[key] = (x, y, turn)
            x, row = x + w, max(row, h)
        return placed

    low, high = 10.0, 400.0
    for _ in range(40):
        mid = (low + high) / 2
        low, high = (mid, high) if pack(mid) else (low, mid)
    scale = math.floor(low * 100) / 100
    placed = pack(scale)
    for key, group in grouped.items():
        x, y, turn = placed[key]
        lo, extent = boxes[key]
        for piece in group:
            local = piece.uv - lo
            if turn:
                local = np.stack([local[:, 1], extent[0] - local[:, 0]], -1)
            piece.atlas = np.stack([(x + pad + local[:, 0] * scale) / size,
                                    (y + pad + local[:, 1] * scale) / size], -1)
    return scale


# ---- tracing texels back to the airframe ----------------------------------------------------------

def trace(pieces, size=SIZE):
    """For every texel a triangle covers: its build-axis position (s, y, z), normal and piece."""
    corners, positions, normals, owner = [], [], [], []
    for k, piece in enumerate(pieces):
        corners.append(piece.atlas[piece.i] * size)
        positions.append(piece.p[piece.i])
        normals.append(piece.n[piece.i])
        owner.append(np.full(len(piece.i), k))
    corners, positions = np.concatenate(corners), np.concatenate(positions)
    normals, owner = np.concatenate(normals), np.concatenate(owner)
    ids = Image.new('I', (size, size), 0)
    draw = ImageDraw.Draw(ids)
    for t, tri in enumerate(corners):
        draw.polygon([tuple(v) for v in tri], fill=t + 1)
    ids = np.asarray(ids, np.int64)
    rows, cols = np.nonzero(ids)
    tri = ids[rows, cols] - 1
    a, b, c = corners[tri, 0], corners[tri, 1], corners[tri, 2]
    point = np.stack([cols + 0.5, rows + 0.5], -1)
    v0, v1, v2 = b - a, c - a, point - a
    den = v0[:, 0] * v1[:, 1] - v1[:, 0] * v0[:, 1]
    den = np.where(np.abs(den) < 1e-12, 1e-12, den)
    w1 = (v2[:, 0] * v1[:, 1] - v1[:, 0] * v2[:, 1]) / den
    w2 = (v0[:, 0] * v2[:, 1] - v2[:, 0] * v0[:, 1]) / den
    bary = np.clip(np.stack([1 - w1 - w2, w1, w2], -1), 0, 1)
    bary /= np.maximum(bary.sum(1, keepdims=True), 1e-9)
    gl = np.einsum('nk,nkj->nj', bary, positions[tri])
    nrm = np.einsum('nk,nkj->nj', bary, normals[tri])
    nrm /= np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-9)
    build = np.stack([-gl[:, 0], gl[:, 1], gl[:, 2]], -1)
    build_n = np.stack([-nrm[:, 0], nrm[:, 1], nrm[:, 2]], -1)
    return rows, cols, build, build_n, owner[tri]


# ---- noise -----------------------------------------------------------------------------------------

LATTICE = np.random.default_rng(2126).random((64, 64, 64))


def value_noise(p, cell, shift=0.0):
    q = np.asarray(p, float) / cell + shift
    i = np.floor(q).astype(np.int64)
    f = q - i
    f = f * f * (3 - 2 * f)
    total = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = ((f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1])
                     * (f[:, 2] if dz else 1 - f[:, 2]))
                total = total + w * LATTICE[(i[:, 0] + dx) % 64, (i[:, 1] + dy) % 64, (i[:, 2] + dz) % 64]
    return total


def camouflage(p):
    """Where the darker grey lies: large soft-edged patches (0-1)."""
    warp = np.stack([value_noise(p, 3.1, 11.3), value_noise(p, 3.1, 27.9), value_noise(p, 3.1, 41.7)], -1) - 0.5
    q = p + 1.3 * warp
    n = 0.62 * value_noise(q, 2.6) + 0.28 * value_noise(q, 1.25, 5.1) + 0.10 * value_noise(q, 0.55, 9.7)
    return af.smoothstep(0.515, 0.545, n)


# ---- projections -----------------------------------------------------------------------------------

def font(size_px):
    return ImageFont.load_default(size=max(6, int(size_px)))


class Projection:
    """A plane the paint is drawn on, in metres (a across the image, b down it): a line layer
    (panel lines) and a colour layer (markings), drawn at twice the size and reduced."""

    def __init__(self, a0, a1, b0, b1, px=RASTER):
        self.a0, self.b0, self.px = a0, b0, px
        self.w, self.h = int(math.ceil((a1 - a0) * px)), int(math.ceil((b1 - b0) * px))
        self.lines = Image.new('L', (2 * self.w, 2 * self.h), 0)
        self.marks = Image.new('RGBA', (2 * self.w, 2 * self.h), (0, 0, 0, 0))
        self.draw_lines = ImageDraw.Draw(self.lines)
        self.draw_marks = ImageDraw.Draw(self.marks)

    def xy(self, a, b):
        return (2 * (a - self.a0) * self.px, 2 * (b - self.b0) * self.px)

    def line(self, points, width=0.009, value=255):
        self.draw_lines.line([self.xy(a, b) for a, b in points], fill=value,
                             width=max(1, int(round(2 * width * self.px))), joint='curve')

    def rect(self, a0, b0, a1, b1, width=0.009, value=255):
        self.line([(a0, b0), (a1, b0), (a1, b1), (a0, b1), (a0, b0)], width, value)

    def zigzag(self, a0, b0, a1, b1, teeth, width=0.009):
        """A line from (a0, b0) to (a1, b1) drawn as a saw-tooth edge."""
        n = 2 * teeth
        a, b = np.linspace(a0, a1, n + 1), np.linspace(b0, b1, n + 1)
        along = np.array([a1 - a0, b1 - b0])
        normal = np.array([-along[1], along[0]]) / max(np.linalg.norm(along), 1e-9)
        offset = np.where(np.arange(n + 1) % 2, 0.7 * np.linalg.norm(along) / n, 0.0)
        self.line(list(zip(a + normal[0] * offset, b + normal[1] * offset)), width)

    def polygon(self, points, colour):
        self.draw_marks.polygon([self.xy(a, b) for a, b in points], fill=colour)

    def image(self, picture, a, b, width_m, flip=False):
        """Paste an RGBA picture with its top-left corner at (a, b), `width_m` metres wide."""
        w = max(1, int(round(2 * width_m * self.px)))
        h = max(1, int(round(picture.height * w / picture.width)))
        picture = picture.resize((w, h), Image.LANCZOS)
        if flip:
            picture = picture.transpose(Image.FLIP_LEFT_RIGHT)
        x, y = (int(round(v)) for v in self.xy(a, b))
        layer = Image.new('RGBA', self.marks.size, (0, 0, 0, 0))
        layer.paste(picture, (x, y))
        self.marks = Image.alpha_composite(self.marks, layer)
        self.draw_marks = ImageDraw.Draw(self.marks)

    def finish(self):
        self.L = np.asarray(self.lines.resize((self.w, self.h), Image.BOX), np.float32) / 255
        self.M = np.asarray(self.marks.convert('RGBa').resize((self.w, self.h), Image.BOX), np.float32) / 255
        del self.lines, self.marks, self.draw_lines, self.draw_marks

    def sample(self, a, b):
        """Line strength and premultiplied marking colour at (a, b), bilinear."""
        x = (np.asarray(a, float) - self.a0) * self.px - 0.5
        y = (np.asarray(b, float) - self.b0) * self.px - 0.5
        x0, y0 = np.floor(x).astype(np.int64), np.floor(y).astype(np.int64)
        fx, fy = x - x0, y - y0
        out_l, out_m = 0.0, 0.0
        for dx, dy, w in ((0, 0, (1 - fx) * (1 - fy)), (1, 0, fx * (1 - fy)), (0, 1, (1 - fx) * fy), (1, 1, fx * fy)):
            xi, yi = x0 + dx, y0 + dy
            inside = (xi >= 0) & (xi < self.w) & (yi >= 0) & (yi < self.h)
            xi, yi = np.clip(xi, 0, self.w - 1), np.clip(yi, 0, self.h - 1)
            w = w * inside
            out_l = out_l + w * self.L[yi, xi]
            out_m = out_m + w[:, None] * self.M[yi, xi]
        return out_l, out_m


def text_picture(text, height_px, colour, stroke=0, spacing=0):
    f = font(height_px)
    box = f.getbbox(text, stroke_width=stroke)
    width = int(sum(f.getlength(ch) for ch in text) + spacing * len(text) + 2 * stroke + 6)
    picture = Image.new('RGBA', (width, box[3] - box[1] + 2 * stroke + 6), (0, 0, 0, 0))
    draw = ImageDraw.Draw(picture)
    x = 3 + stroke - box[0]
    for ch in text:
        draw.text((x, 3 + stroke - box[1]), ch, font=f, fill=colour, stroke_width=stroke, stroke_fill=colour)
        x += f.getlength(ch) + spacing
    return picture


def roundel(diameter_px, colour, line):
    """The ROKAF roundel in low visibility, as on the prototypes: a disc with the taegeuk's
    dividing curve and three bars either side; 2.6 discs wide."""
    d = diameter_px
    picture = Image.new('RGBA', (int(2.6 * d) + 4, d + 4), (0, 0, 0, 0))
    draw = ImageDraw.Draw(picture)
    cx, cy = picture.width / 2, picture.height / 2
    draw.ellipse((cx - d / 2, cy - d / 2, cx + d / 2, cy + d / 2), fill=colour)
    r = d / 4
    t = np.linspace(0, math.pi, 48)
    curve = ([(cx - r + r * math.cos(math.pi - a), cy - r * math.sin(a)) for a in t]
             + [(cx + r + r * math.cos(math.pi - a), cy + r * math.sin(a)) for a in t])
    draw.line(curve, fill=line, width=max(1, int(d * 0.03)))
    bar_w, bar_h, gap = 0.62 * d, 0.085 * d, 0.16 * d
    for side in (-1, 1):
        x0 = cx + side * 0.57 * d
        x1 = x0 + side * bar_w
        for k in (-1, 0, 1):
            y = cy + k * gap
            draw.rectangle((min(x0, x1), y - bar_h / 2, max(x0, x1), y + bar_h / 2), fill=colour)
    return picture


def rescue_picture(point_left):
    """RESCUE in an arrow outline pointing aft, read the right way up from where it is seen."""
    picture = Image.new('RGBA', (480, 120), (0, 0, 0, 0))
    draw = ImageDraw.Draw(picture)
    arrow = [(6, 24), (380, 24), (380, 6), (474, 60), (380, 114), (380, 96), (6, 96)]
    if point_left:
        arrow = [(480 - x, y) for x, y in arrow]
    draw.polygon(arrow, outline=rgba(STENCIL, 230), width=7)
    draw.text((140 if point_left else 40, 30), 'RESCUE', font=font(56), fill=rgba(STENCIL, 230))
    return picture


# ---- what is drawn where ---------------------------------------------------------------------------

def body_projections(body):
    """Top and bottom (a = s, b = z) and either side (a = s, b = -y, so pictures stand upright).
    The right side is seen with the nose to the right, so what is read there is pasted mirrored."""
    top = Projection(-0.05, 16.6, -2.0, 2.0)
    bottom = Projection(-0.05, 16.6, -2.0, 2.0)
    side = {name: Projection(-0.05, 16.6, -1.3, 1.3) for name in ('right', 'left')}

    for p in (top, bottom):                                                                # radome joint
        p.line([(1.46, -0.8), (1.46, 0.8)], 0.011)
    for p in side.values():
        p.line([(1.46, -0.9), (1.46, 0.9)], 0.011)

    # ---- top: decks, spine, engine bays
    for z in (1, -1):
        def edge(s, z=z):
            return z * (body.w(s) - 0.06)
        top.line([(4.35, z * 0.55), (4.75, edge(4.75)), (8.2, edge(8.2))])
        for s in (5.35, 6.45, 7.55):
            top.line([(s, z * 0.56), (s, edge(s))])
        top.line([(4.75, z * 1.08), (8.25, z * 1.08)])
        top.rect(5.55, z * 0.66, 6.2, z * 0.96)
        top.rect(6.7, z * 0.7, 7.35, z * 0.98)
        top.line([(8.2, z * 0.64), (13.4, z * 0.64)])
        top.line([(8.2, edge(8.2)), (13.2, z * (body.w(13.2) - 0.05))])
        top.rect(10.9, z * 0.28, 13.75, z * 1.02)
        top.line([(12.3, z * 0.28), (12.3, z * 1.02)])
        top.rect(9.2, z * 0.7, 10.6, z * 1.25)
        for s0, s1 in ((4.95, 5.3), (5.95, 6.28)):                                         # bleed-air grilles
            z0, z1 = sorted((z * 0.6, z * 0.8))
            top.polygon([(s0, z0), (s1, z0), (s1, z1), (s0, z1)], rgba((60, 64, 68)))
            for k in np.linspace(s0 + 0.03, s1 - 0.03, 7):
                top.polygon([(k - 0.008, z0 + 0.015), (k + 0.008, z0 + 0.015), (k + 0.008, z1 - 0.015),
                             (k - 0.008, z1 - 0.015)], rgba((118, 124, 130)))
    for s in (7.9, 9.4, 10.9):
        top.line([(s, -0.64), (s, 0.64)])
    top.line([(4.9, 0.0), (13.6, 0.0)], 0.007)
    # Refuelling receptacle: the door and the boom operator's guide lines behind it.
    top.rect(6.0, -0.14, 6.5, 0.14, 0.012)
    for k in (1, -1):
        top.polygon([(6.52, k * 0.13), (8.1, k * 0.035), (8.1, k * 0.022), (6.52, k * 0.11)], rgba(STENCIL, 215))
    top.polygon([(6.55, -0.012), (8.3, -0.012), (8.3, 0.012), (6.55, 0.012)], rgba(STENCIL, 215))
    # The gun port on the port LERX, soot behind it.
    top.polygon([(5.05, -1.02), (5.55, -1.0), (5.55, -0.94), (5.05, -0.96)], rgba((40, 40, 42)))
    top.polygon([(5.55, -1.04), (6.25, -1.04), (6.25, -0.9), (5.55, -0.92)], rgba((70, 70, 70), 110))
    top.rect(4.9, -1.1, 5.75, -0.88, 0.008)

    # ---- underneath
    bottom.rect(2.0, -0.17, 3.95, 0.17, 0.011)                                             # nose gear doors
    bottom.line([(2.0, 0.0), (3.95, 0.0)], 0.011)
    for z in (1, -1):
        lo, hi = sorted((z * 1.0, z * 1.62))
        bottom.rect(8.05, lo, 10.35, hi, 0.011)                                              # main gear doors
        bottom.zigzag(8.05, lo, 8.05, hi, 3, 0.011)
        bottom.line([(10.35, z * 0.96), (13.6, z * 0.96)])
        lo, hi = sorted((z * 0.3, z * 0.92))
        bottom.rect(11.2, lo, 13.6, hi)                                                      # engine-bay doors
        bottom.line([(4.6, z * 0.62), (7.2, z * 0.62)])
        for s in (5.3, 6.4):
            bottom.line([(s, z * 0.25), (s, z * 0.62)])
        for zm in (0.3, 0.86):                                                               # long-range missile stations
            lo, hi = sorted((z * (zm - 0.13), z * (zm + 0.13)))
            bottom.rect(7.42, lo, 11.32, hi, 0.009)
    for s in (4.3, 7.3, 11.2, 13.6):
        bottom.line([(s, -1.62), (s, 1.62)])
    bottom.line([(4.35, 0.0), (13.6, 0.0)], 0.007)
    bottom.polygon([(13.7, -0.07), (14.6, -0.07), (14.6, 0.07), (13.7, 0.07)], rgba((52, 52, 54)))   # hook

    # ---- the sides (b = -y)
    for name, p in side.items():
        mirror = name == 'right'
        p.line([(1.46, 0.36), (4.25, 0.36)])                                                # avionics bays
        p.rect(1.62, 0.16, 2.55, 0.58)
        p.rect(2.7, 0.16, 3.75, 0.62)
        p.line([(4.15, 0.05), (4.15, 0.75)])
        for s in (5.6, 6.85, 7.95):                                                          # intake ducts
            p.line([(s, 0.06), (s, 1.02)])
        p.line([(5.6, 0.55), (13.4, 0.55)])
        for s in (9.1, 10.5, 12.0, 13.3):
            p.line([(s, 0.06), (s, 1.02)])
        p.rect(9.2, 0.62, 10.4, 0.95)
        # Under the canopy: formation light, the rescue arrow, the canopy warning, KF-21.
        p.polygon([(2.95, 0.32), (3.6, 0.32), (3.6, 0.355), (2.95, 0.355)], rgba(FORMATION))
        p.image(rescue_picture(mirror), 2.25, 0.1, 0.6, mirror)
        p.image(text_picture('WARNING - CANOPY JETTISON', 40, rgba(STENCIL, 200)), 2.95, 0.12, 0.62, mirror)
        p.image(text_picture('KF-21', 44, rgba(STENCIL, 210)), 3.0, 0.2, 0.2, mirror)
        # The roundel on the intake, a danger mark by the lip.
        p.image(roundel(260, rgba(MARK), rgba(MARK * 0.8)), 5.65, 0.27, 1.3, mirror)
        p.polygon([(5.32, 0.16), (5.5, 0.16), (5.41, 0.31)], rgba((178, 52, 46), 225))
    for p in (top, bottom, *side.values()):
        p.finish()
    return top, bottom, side


def wing_projections():
    """Each wing seen from above and from below in the same frame (a = s, b = z)."""
    out = {}
    le, te = af.wing_le, af.wing_te
    for name in ('right', 'left'):
        z = 1 if name == 'right' else -1
        planes = {face: Projection(6.0, 13.8, -5.8, 5.8) for face in ('top', 'bottom')}
        for face, p in planes.items():
            f0, f1, mid = 1.95, 5.35, 3.6
            p.line([(le(f0) + 0.55, z * f0), (le(f1) + 0.2, z * f1)])                       # leading-edge flap
            p.line([(le(f0), z * f0), (le(f0) + 0.55, z * f0)])
            p.line([(le(f1), z * f1), (le(f1) + 0.2, z * f1)])
            p.line([(le(mid) + 0.375, z * mid), (le(mid), z * mid)])
            p.line([(te(f0) - 0.62, z * f0), (te(mid) - 0.5, z * mid)])                      # flaperon
            p.line([(te(mid) - 0.48, z * (mid + 0.03)), (te(5.3) - 0.36, z * 5.3)])           # aileron
            for zz in (f0, mid, 5.3):
                p.line([(te(zz) - 0.62 + 0.12 * (zz - f0) / 3.35, z * zz), (te(zz) + 0.02, z * zz)])
            for zz in (2.65, 4.4):
                p.line([(le(zz) + 0.5, z * zz), (te(zz) - 0.7, z * zz)])
            p.line([(le(2.2) + 0.9, z * 2.2), (le(5.0) + 0.45, z * 5.0)])                     # front spar
            lo, hi = sorted((z * 2.35, z * 2.95))
            p.rect(le(2.5) + 1.1, lo, le(2.5) + 1.7, hi)
            lo, hi = sorted((z * 3.6, z * 4.0))
            p.rect(le(3.7) + 0.8, lo, le(3.7) + 1.2, hi)
            p.line([(le(5.45), z * 5.45), (te(5.45), z * 5.45)])                              # tip
            if face == 'bottom':
                lo, hi = sorted((z * (af.PYLON_Z - 0.12), z * (af.PYLON_Z + 0.12)))
                p.rect(le(af.PYLON_Z) + 0.15, lo, te(af.PYLON_Z) - 0.5, hi)
                lo, hi = sorted((z * 2.7, z * 3.1))
                p.rect(le(2.9) + 1.0, lo, le(2.9) + 2.2, hi)
            if (face == 'top' and name == 'left') or (face == 'bottom' and name == 'right'):
                # Upper left, lower right; its top toward the nose.
                picture = roundel(300, rgba(MARK), rgba(MARK * 0.8)).rotate(90, expand=True)
                if face == 'bottom':
                    picture = picture.transpose(Image.FLIP_TOP_BOTTOM)
                p.image(picture, 10.67, z * 3.55 - 0.86, 0.66)
            p.finish()
        out[name] = planes
    return out


def stab_projections():
    out = {}
    for name in ('right', 'left'):
        z = 1 if name == 'right' else -1
        planes = {face: Projection(13.2, 17.2, -4.4, 4.4) for face in ('top', 'bottom')}
        for p in planes.values():
            p.line([(af.stab_le(1.55) + 0.25, z * 1.55), (af.stab_le(4.0) + 0.12, z * 4.0)])
            p.line([(af.stab_le(1.55) + 1.7, z * 1.55), (af.stab_te(1.55) - 0.05, z * 1.55)])
            p.line([(af.stab_le(2.7) + 0.6, z * 2.7), (af.stab_te(2.7) - 0.3, z * 2.7)])
            p.line([(af.stab_le(3.95), z * 3.95), (af.stab_te(3.95), z * 3.95)])
            p.finish()
        out[name] = planes
    return out


def fin_le(d):
    f = np.asarray(d) / af.FIN_SPAN
    return af.FIN['root_le'] + (af.FIN['tip_le'] - af.FIN['root_le']) * f


def fin_te(d):
    f = np.asarray(d) / af.FIN_SPAN
    return af.FIN['root_te'] + (af.FIN['tip_te'] - af.FIN['root_te']) * f


def fin_projections():
    """Each fin's faces in its own plane: a = s, b = metres up the span from the root. A fin is
    seen tip up: the right fin's outside with the nose to the right, the left fin's to the left;
    pictures are pasted turned and mirrored to read the right way up from there."""
    out = {}
    for name in ('right', 'left'):
        planes = {face: Projection(11.4, 15.4, -0.2, 2.9) for face in ('outer', 'inner')}
        for face, p in planes.items():
            mirror = (name == 'right') == (face == 'outer')
            r0, r1 = 0.2, 1.78                                                                # rudder
            chord = lambda d: fin_te(d) - fin_le(d)
            p.line([(fin_te(r0) - 0.32 * chord(r0), r0), (fin_te(r1) - 0.3 * chord(r1), r1)])
            for d in (r0, r1):
                p.line([(fin_te(d) - 0.32 * chord(d), d), (fin_te(d), d)])
            tip = af.FIN_SPAN - 0.16
            p.line([(fin_le(tip), tip), (fin_te(tip), tip)])
            p.line([(fin_le(0.15) + 0.32, 0.15), (fin_le(2.3) + 0.2, 2.3)])
            p.rect(12.4, 0.35, 13.1, 0.75)
            p.line([(fin_le(1.1) + 0.3, 1.1), (fin_te(1.1) - 0.95, 1.1)])
            if face == 'outer':
                d = 2.2
                p.polygon([(fin_le(d) + 0.3, d - 0.02), (fin_le(d) + 0.95, d - 0.02), (fin_le(d) + 0.95, d + 0.02),
                           (fin_le(d) + 0.3, d + 0.02)], rgba(FORMATION))
                logo = text_picture('KF-21', 120, rgba(MARK), stroke=2, spacing=6).transpose(Image.FLIP_TOP_BOTTOM)
                p.image(logo, 12.55, 0.62, 1.05, mirror)
            p.finish()
        out[name] = planes
    return out


# ---- occlusion -------------------------------------------------------------------------------------

def occlusion(model, points, normals, cell=0.04, reach=1.4, rays=28):
    """How much of the sky each point sees (1 open, 0 shut), from rays through a voxel shell of
    the whole model (every part, glass and stores too). Build axes in, glTF's for the model."""
    surface = []
    for node in model.nodes.values():
        for parts in node.values():
            for part in parts:
                tri = part.p[part.i]
                area = np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1) / 2
                count = np.clip(np.ceil(area / (cell * cell * 0.25)), 1, 400).astype(int)
                for k in np.unique(count):
                    sel = count == k
                    g = int(math.ceil(math.sqrt(2 * k)))
                    u, v = np.meshgrid(np.linspace(0, 1, g + 1), np.linspace(0, 1, g + 1))
                    keep = (u + v) <= 1 + 1e-9
                    u, v = u[keep], v[keep]
                    t = tri[sel]
                    pts = (t[:, None, 0] + u[None, :, None] * (t[:, None, 1] - t[:, None, 0])
                           + v[None, :, None] * (t[:, None, 2] - t[:, None, 0]))
                    surface.append(pts.reshape(-1, 3))
    surface = np.concatenate(surface)
    lo = surface.min(0) - reach - 2 * cell
    shape = np.ceil((surface.max(0) + reach + 2 * cell - lo) / cell).astype(int) + 1
    grid = np.zeros(shape, bool)
    idx = np.floor((surface - lo) / cell).astype(int)
    grid[idx[:, 0], idx[:, 1], idx[:, 2]] = True
    k = np.arange(rays * 2) + 0.5
    phi = np.arccos(1 - 2 * k / (rays * 2))
    theta = math.pi * (1 + 5 ** 0.5) * k
    dirs = np.stack([np.cos(theta) * np.sin(phi), np.cos(phi), np.sin(theta) * np.sin(phi)], -1)
    P = np.stack([-points[:, 0], points[:, 1], points[:, 2]], -1)
    N = np.stack([-normals[:, 0], normals[:, 1], normals[:, 2]], -1)
    seen, weight = np.zeros(len(P)), np.zeros(len(P))
    steps = np.arange(1.5, reach / cell) * cell
    for d in dirs:
        cos = N @ d
        ok = np.nonzero(cos > 0.05)[0]
        for chunk in np.array_split(ok, max(1, len(ok) // 200000)):
            start = P[chunk] + N[chunk] * (cell * 1.1)
            hit = np.zeros(len(chunk), bool)
            for t in steps:
                q = np.floor((start + d * t - lo) / cell).astype(np.int64)
                hit |= grid[q[:, 0], q[:, 1], q[:, 2]]
            seen[chunk] += cos[chunk] * ~hit
            weight[chunk] += cos[chunk]
    return np.where(weight > 0, seen / np.maximum(weight, 1e-9), 1.0)


def fill_gaps(grid, rounds):
    """Fill empty cells (NaN) from their neighbours, a ring at a time."""
    for _ in range(rounds):
        gaps = np.isnan(grid)
        if not gaps.any():
            break
        padded = np.pad(grid, 1, constant_values=np.nan)
        stack = np.stack([padded[1 + dy:padded.shape[0] - 1 + dy, 1 + dx:padded.shape[1] - 1 + dx]
                          for dy in (-1, 0, 1) for dx in (-1, 0, 1)])
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', RuntimeWarning)
            mean = np.nanmean(stack, axis=0)
        grid = np.where(gaps, mean, grid)
    return grid


def bilinear(grid, r, c):
    r0, c0 = np.floor(r).astype(np.int64), np.floor(c).astype(np.int64)
    fr, fc = r - r0, c - c0
    h, w = grid.shape
    out = 0.0
    for dr, dc, wt in ((0, 0, (1 - fr) * (1 - fc)), (1, 0, fr * (1 - fc)), (0, 1, (1 - fr) * fc), (1, 1, fr * fc)):
        out = out + wt * grid[np.clip(r0 + dr, 0, h - 1), np.clip(c0 + dc, 0, w - 1)]
    return out


def dilate(image, covered, rounds):
    """Spread the edge texels of every chart outward so filtering and mipmaps never reach the
    empty atlas between charts."""
    image, covered = image.copy(), covered.copy()
    for _ in range(rounds):
        total = np.zeros_like(image)
        count = np.zeros(covered.shape)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dx == dy == 0:
                    continue
                shifted = np.roll(np.roll(covered, dy, 0), dx, 1)
                total += np.roll(np.roll(image, dy, 0), dx, 1) * shifted[..., None]
                count += shifted
        grow = ~covered & (count > 0)
        image[grow] = total[grow] / count[grow, None]
        covered |= grow
    return image


def encode(image, kind):
    picture = Image.fromarray(np.clip(np.round(image), 0, 255).astype(np.uint8))
    out = io.BytesIO()
    if kind == 'JPEG':
        picture.save(out, 'JPEG', quality=90, optimize=True, subsampling=0)
    else:
        picture.save(out, 'PNG', optimize=True)
    return out.getvalue()


# ---- the paint -------------------------------------------------------------------------------------

def paint(model, body, size=SIZE):
    """Lay out and paint the model's 'airframe' pieces; put the images on the model and point the
    material at them. Returns what was measured."""
    pieces = [part for node in model.nodes.values() for material, parts in node.items() if material == 'airframe'
              for part in parts]
    scale = layout(pieces, size)
    rows, cols, p, n, owner = trace(pieces, size)
    tag = np.array([piece.tag for piece in pieces], dtype=object)[owner].astype(str)
    s, y, z = p[:, 0], p[:, 1], p[:, 2]
    ny, nz = n[:, 1], n[:, 2]

    def starts(prefix):
        return np.char.startswith(tag, prefix)

    def blend(index, value, amount):
        amount = np.asarray(amount, float)[:, None]
        colour[index] = colour[index] * (1 - amount) + np.asarray(value, float) * amount

    duct = starts('intake_duct') | starts('intake_face')
    body_like = (np.isin(tag, ['fuselage', 'fuselage_end']) | starts('intake_right') | starts('intake_left')
                 | starts('intake_lip') | starts('boom') | starts('nacelle'))

    # Two-tone grey on the top and sides, lighter underneath, a little mottled.
    up = af.smoothstep(-0.55, -0.15, ny)
    dark = camouflage(p) * up
    colour = (LIGHT[None] * (1 - dark[:, None]) + DARK[None] * dark[:, None]) * up[:, None] \
        + UNDER[None] * (1 - up[:, None])
    mottle = 1 + 0.05 * (value_noise(p, 0.35, 3.3) - 0.5) + 0.03 * (value_noise(p, 0.09, 7.7) - 0.5)
    rough = 0.62 + 0.06 * (value_noise(p, 0.6, 1.9) - 0.5)
    metal = np.zeros(len(p))
    radome = body_like & (s < 1.46)
    colour[radome] = RADOME
    rough[radome] = 0.5
    colour *= mottle[:, None]

    lines = np.zeros(len(p))
    marks = np.zeros((len(p), 4))
    top, bottom, side = body_projections(body)
    wt, wb, ws = np.maximum(ny, 0) ** 3, np.maximum(-ny, 0) ** 3, np.abs(nz) ** 3
    total = wt + wb + ws + 1e-6
    idx = np.nonzero(body_like)[0]
    for proj, w, b in ((top, wt, z), (bottom, wb, z)):
        l, m = proj.sample(s[idx], b[idx])
        share = w[idx] / total[idx]
        lines[idx] += l * share
        marks[idx] += m * share[:, None]
    for name, proj in side.items():
        mine = (z[idx] > 0) if name == 'right' else (z[idx] <= 0)
        l, m = proj.sample(s[idx], -y[idx])
        share = ws[idx] / total[idx] * mine
        lines[idx] += l * share
        marks[idx] += m * share[:, None]

    for prefix, planes_of, leading in (('wing', wing_projections(), af.wing_le), ('stabilator', stab_projections(), af.stab_le)):
        for name, planes in planes_of.items():
            idx = np.nonzero(tag == f'{prefix}_{name}')[0]
            if not len(idx):
                continue
            lt, mt = planes['top'].sample(s[idx], z[idx])
            lb, mb = planes['bottom'].sample(s[idx], z[idx])
            upper = ny[idx] >= 0
            lines[idx] = np.where(upper, lt, lb)
            marks[idx] = np.where(upper[:, None], mt, mb)
            lead = s[idx] - leading(np.abs(z[idx]))
            blend(idx, EDGE, 1 - af.smoothstep(0.05, 0.085, lead))
    span_dir, thick_dir = af.fin_frame()
    root_y = af.fin_root_y(body)
    for name, planes in fin_projections().items():
        idx = np.nonzero(tag == f'fin_{name}')[0]
        if not len(idx):
            continue
        mirror = 1 if name == 'right' else -1
        d = (y[idx] - root_y) * span_dir[1] + (z[idx] * mirror - af.FIN_ROOT_Z) * span_dir[2]
        outside = (ny[idx] * thick_dir[1] + nz[idx] * mirror * thick_dir[2]) >= 0
        lo_, mo_ = planes['outer'].sample(s[idx], d)
        li_, mi_ = planes['inner'].sample(s[idx], d)
        lines[idx] = np.where(outside, lo_, li_)
        marks[idx] = np.where(outside[:, None], mo_, mi_)
        lead = s[idx] - fin_le(np.clip(d, 0, af.FIN_SPAN))
        blend(idx, EDGE, 1 - af.smoothstep(0.05, 0.08, lead))

    # Panel lines darken and roughen; markings are painted over.
    lines = np.clip(lines, 0, 1)
    colour *= (1 - 0.3 * lines)[:, None]
    rough += 0.12 * lines
    alpha = np.clip(marks[:, 3:4], 0, 1)
    colour = colour * (1 - alpha) + np.clip(marks[:, :3], 0, 1) * 255          # premultiplied

    # Intake lips a little darker; the ducts white at the mouth, dark inside.
    colour[starts('intake_lip')] = EDGE * 0.95
    if duct.any():
        depth = s[duct] - af.intake_rake(np.abs(z[duct]), y[duct])
        fade = af.smoothstep(0.05, 0.85, depth)[:, None]
        colour[duct] = INTAKE_WHITE[None] * (1 - fade) + np.array([24, 25, 27.0])[None] * fade
        rough[duct] = 0.75
    colour[starts('intake_face')] = np.array([20, 21, 23.0])
    inside = np.nonzero((tag == 'fuselage') & (s > 1.88) & (s < 4.74))[0]
    half = np.interp(s[inside], [c[0] for c in af.CANOPY], [c[1] for c in af.CANOPY])
    under = inside[(np.abs(z[inside]) < half - 0.015) & (y[inside] > 0.12) & (ny[inside] > -0.2)]
    colour[under] = np.array([68, 70, 72.0])
    rough[under] = 0.8
    # Hot metal round the nozzles; the tail booms' tips.
    end = tag == 'fuselage_end'
    colour[end] = np.array([48, 47, 46.0])
    metal[end], rough[end] = 0.55, 0.5
    hot = np.nonzero(starts('nacelle') & (s > 13.7))[0]
    heat = af.smoothstep(13.7, 14.4, s[hot])
    blend(hot, HOT, heat)
    metal[hot] = 0.6 * heat
    colour[starts('boom') & (s > 16.15)] *= 0.55

    # Occlusion on every fourth texel each way, spread, multiplied into the colour.
    pick = (rows % 4 == 0) & (cols % 4 == 0)
    grid = np.full((size // 4, size // 4), np.nan)
    grid[rows[pick] // 4, cols[pick] // 4] = occlusion(model, p[pick], n[pick])
    grid = fill_gaps(grid, 4)
    grid = np.where(np.isnan(grid), 1.0, grid)
    open_sky = bilinear(grid, (rows + 0.5) / 4 - 0.5, (cols + 0.5) / 4 - 0.5)
    colour *= (0.42 + 0.58 * open_sky ** 0.8)[:, None]

    base = np.zeros((size, size, 3))
    base[rows, cols] = np.clip(colour, 0, 255)
    mr = np.zeros((size, size, 3))
    mr[rows, cols, 0] = 255
    mr[rows, cols, 1] = np.clip(rough, 0.05, 1) * 255
    mr[rows, cols, 2] = np.clip(metal, 0, 1) * 255
    covered = np.zeros((size, size), bool)
    covered[rows, cols] = True
    base, mr = dilate(base, covered, 12), dilate(mr, covered, 12)
    model.textures = {'airframe_colour': (encode(base, 'JPEG'), 'image/jpeg'),
                      'airframe_metal_rough': (encode(mr, 'PNG'), 'image/png')}
    model.materials['airframe'].update(color=(1.0, 1.0, 1.0), metal=1.0, rough=1.0, base_texture='airframe_colour',
                                       metal_rough_texture='airframe_metal_rough')
    return {'texels_a_metre': scale, 'atlas_covered': round(float(covered.mean()), 3),
            'open_sky_mean': round(float(open_sky.mean()), 3)}
