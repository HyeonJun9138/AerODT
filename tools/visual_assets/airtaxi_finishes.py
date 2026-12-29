"""The AirTaxi's exterior finishes: one paint material, one small picture (2048 x 1024) that holds them all.

The top 760 rows are the two livery patches (starboard, port); below them each finish has a flat cell. A second,
small picture carries clear coat (red), roughness (green) and metal (blue) on the same coordinates.
Used by the Blender script (airtaxi_parts.py, to name and preview the finishes) and by the assembler.
"""
import io
import math

# name: (sRGB, metallic, roughness, clear coat)
FINISHES = {
    'white': ((236, 238, 237), 0.0, .36, 1.0),
    'graphite': ((32, 36, 41), .05, .40, .85),
    'interior': ((118, 123, 127), 0.0, .82, 0.0),
    'liner': ((58, 64, 70), 0.0, .62, 0.0),
    'carbon': ((27, 29, 32), .10, .42, .45),
    'alloy': ((150, 157, 163), .90, .40, 0.0),
    'steel': ((196, 200, 204), 1.0, .28, 0.0),
    'titanium': ((142, 137, 131), 1.0, .38, 0.0),
    'rubber': ((22, 23, 25), 0.0, .82, 0.0),
    'erosion': ((170, 175, 179), 1.0, .34, 0.0),
    'cable': ((214, 112, 26), 0.0, .52, 0.0),
    'marking': ((228, 176, 30), 0.0, .46, .4),
    'frit': ((14, 15, 17), 0.0, .16, 1.0),
    'seam': ((112, 116, 120), 0.0, .85, 0.0),
    'shade': ((12, 13, 14), 0.0, .95, 0.0),
    'red': ((176, 22, 24), 0.0, .22, 1.0),
    'green': ((12, 122, 62), 0.0, .22, 1.0),
    'clear': ((222, 228, 232), 0.0, .12, 1.0),
}
WIDE, HIGH, PATCH = 2048, 1024, 380
CELLS = 9                                   # to a row, two rows
# The livery's place on the side of the body, file units: x from, x to, y from, y to
DECAL = (-.34, 1.06, .90, 1.28)
DECAL_PX = 1400


def cell(name):
    """Picture coordinates (glTF: v down) of a finish."""
    k = list(FINISHES).index(name)
    wide, high = WIDE / CELLS, (HIGH - 2 * PATCH) / 2
    return ((k % CELLS + .5) * wide / WIDE, (2 * PATCH + (k // CELLS + .5) * high) / HIGH)


def decal_uv(x, y, side):
    """Picture coordinates of a point of the livery on the starboard (1) or port (-1) side."""
    across = (x - DECAL[0]) / (DECAL[1] - DECAL[0])
    across = across if side > 0 else 1 - across
    down = (DECAL[3] - y) / (DECAL[3] - DECAL[2])
    return across * DECAL_PX / WIDE, (down * PATCH + (0 if side > 0 else PATCH)) / HIGH


# Letters as pen strokes in a cell one high: squared, open shapes with round joints.
_R = .16


def _round(points, r=_R, n=6):
    """The polyline with its corners rounded."""
    out = [points[0]]
    for a, b, c in zip(points, points[1:], points[2:]):
        u = [a[i] - b[i] for i in (0, 1)]
        v = [c[i] - b[i] for i in (0, 1)]
        lu, lv = math.hypot(*u), math.hypot(*v)
        k = min(r, lu / 2, lv / 2)
        p, q = [b[i] + u[i] / lu * k for i in (0, 1)], [b[i] + v[i] / lv * k for i in (0, 1)]
        for j in range(n + 1):
            t = j / n
            out.append(tuple((1 - t) ** 2 * p[i] + 2 * t * (1 - t) * b[i] + t * t * q[i] for i in (0, 1)))
    return out + [points[-1]]


LETTERS = {
    'A': (1.0, [_round([(0, 0), (0, 1), (1, 1), (1, 0)], .3), [(0, .42), (1, .42)]]),
    'I': (0.0, [[(0, 0), (0, 1)]]),
    'R': (1.0, [_round([(0, 0), (0, 1), (1, 1), (1, .42), (0, .42)], .2), [(.55, .42), (1, 0)]]),
    'T': (1.0, [[(0, 1), (1, 1)], [(.5, 1), (.5, 0)]]),
    'X': (1.0, [[(0, 0), (1, 1)], [(0, 1), (1, 0)]]),
}


def _word(text, at, high, wide, gap, stroke):
    """Strokes of a word in body units, from its left end; returns them and where it ends."""
    lines, x = [], at[0] + stroke / 2
    for ch in text:
        w, strokes = LETTERS[ch]
        lines += [[(x + p * w * wide, at[1] + stroke / 2 + q * (high - stroke)) for p, q in s] for s in strokes]
        x += w * wide + gap + stroke
    return lines, x - gap - stroke / 2


def pictures():
    """(base colour PNG, clear coat / roughness / metal PNG)."""
    from PIL import Image, ImageDraw
    up = 4
    base = Image.new('RGB', (WIDE, HIGH), FINISHES['white'][0])
    for side in (1, -1):
        art = Image.new('RGB', (DECAL_PX * up, PATCH * up), FINISHES['white'][0])
        pen = ImageDraw.Draw(art)
        unit = DECAL_PX * up / (DECAL[1] - DECAL[0])
        # along: distance from the patch's left edge as read; the door's front gap (x .35) falls between the words
        gap_at = (.35 - DECAL[0]) if side > 0 else (DECAL[1] - .35)
        high, stroke = .125, .0165
        air, end = _word('AIR', (0, 0), high, .088, .021, stroke)
        first = gap_at - .040 - end
        taxi, last = _word('TAXI', (gap_at + .040, 0), high, .088, .021, stroke)

        def line(strokes, dx, colour):
            for s in strokes:
                q = [((p[0] + dx) * unit, (DECAL[3] - DECAL[2] - (p[1] + .165)) * unit) for p in s]
                pen.line(q, fill=colour, width=round(stroke * unit), joint='curve')
                r = round(stroke * unit) / 2
                for a in (q[0], q[-1]):
                    pen.ellipse((a[0] - r, a[1] - r, a[0] + r, a[1] + r), fill=colour)
        line(air, first, (128, 134, 139))
        line(taxi, 0, (24, 26, 29))
        # the checker band under the words, from the first letter to the last
        size = (last - first) / 14
        for i in range(14):
            for j in range(2):
                if (i + j) % 2 == 0:
                    x0, y0 = first + i * size, .025 + j * size
                    pen.rectangle((x0 * unit, (DECAL[3] - DECAL[2] - y0 - size) * unit, (x0 + size) * unit - 1,
                                   (DECAL[3] - DECAL[2] - y0) * unit - 1), fill=(24, 26, 29))
        base.paste(art.resize((DECAL_PX, PATCH), Image.BOX), (0, 0 if side > 0 else PATCH))
    small = 8
    orm = Image.new('RGB', (WIDE // small, HIGH // small), (255, round(.36 * 255), 0))
    pen, fine = ImageDraw.Draw(base), ImageDraw.Draw(orm)
    wide, high = WIDE / CELLS, (HIGH - 2 * PATCH) / 2
    for k, (rgb, metal, rough, coat) in enumerate(FINISHES.values()):
        x, y = (k % CELLS) * wide, 2 * PATCH + (k // CELLS) * high
        box = (x, y, x + wide - 1, y + high - 1)
        pen.rectangle(box, fill=rgb)
        fine.rectangle([v / small for v in box], fill=(round(coat * 255), round(rough * 255), round(metal * 255)))
    out = []
    for picture in (base, orm):
        data = io.BytesIO()
        picture.save(data, 'PNG', optimize=True)
        out.append(data.getvalue())
    return out
