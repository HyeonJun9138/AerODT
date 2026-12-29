"""The X-57's finishes: one paint material and one small palette picture for everything opaque.

Each finish has a flat cell; a second picture holds clear coat (red), roughness (green) and metal (blue) on the same
coordinates. The paint's factor is PEARL, so the palette is stored divided by it. Used by the Blender script (names)
and by the assembler."""
import io

PEARL = (.92, .94, .96)                     # linear, the material's own factor
# name: (sRGB, metallic, roughness, clear coat)
FINISHES = {
    'white': ((240, 242, 243), 0.0, .34, 1.0),
    'slate': ((58, 74, 92), .05, .36, 1.0),
    'mist': ((176, 186, 195), 0.0, .36, 1.0),
    'matte': ((44, 48, 53), 0.0, .78, 0.0),
    'carbon': ((27, 29, 32), 0.0, .62, .30),
    'alloy': ((156, 162, 168), .90, .38, 0.0),
    'steel': ((198, 202, 206), 1.0, .26, 0.0),
    'dark': ((46, 50, 55), .35, .48, 0.0),
    'rubber': ((24, 25, 27), 0.0, .84, 0.0),
    'cable': ((214, 112, 26), 0.0, .50, 0.0),
    'seam': ((120, 125, 130), 0.0, .80, 0.0),
    'shade': ((13, 14, 15), 0.0, .95, 0.0),
    'liner': ((206, 208, 206), 0.0, .80, 0.0),
    'trim': ((92, 98, 104), 0.0, .72, 0.0),
    'carpet': ((66, 71, 77), 0.0, .95, 0.0),
    'leather': ((74, 88, 100), 0.0, .60, .12),
    'leather_light': ((150, 158, 163), 0.0, .62, .12),
    'belt': ((40, 44, 50), 0.0, .78, 0.0),
    'screen': ((8, 10, 12), 0.0, .14, 1.0),
    'marking': ((232, 234, 234), 0.0, .46, .4),
    'red': ((186, 20, 22), 0.0, .20, 1.0),
    'green': ((10, 128, 62), 0.0, .20, 1.0),
    'clear': ((226, 232, 236), 0.0, .10, 1.0),
    'amber': ((222, 146, 32), 0.0, .40, .3),
}
COLUMNS, ROWS, PIXELS = 8, 3, 8


def linear(v):
    v = v / 255
    return v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4


def cell(name):
    """Picture coordinates (glTF: v down) of a finish."""
    k = list(FINISHES).index(name)
    return (k % COLUMNS + .5) / COLUMNS, (k // COLUMNS + .5) / ROWS


def pictures():
    """(base colour, surface) as PNG bytes."""
    import numpy as np
    from PIL import Image
    back = lambda v: 255 * (12.92 * v if v <= .0031308 else 1.055 * v ** (1 / 2.4) - .055)
    colour, surface = (np.zeros((ROWS * PIXELS, COLUMNS * PIXELS, 3), np.uint8) for _ in range(2))
    for k, (rgb, metal, rough, coat) in enumerate(FINISHES.values()):
        at = np.s_[k // COLUMNS * PIXELS:(k // COLUMNS + 1) * PIXELS, k % COLUMNS * PIXELS:(k % COLUMNS + 1) * PIXELS]
        colour[at] = [round(back(min(1, linear(c) / f))) for c, f in zip(rgb, PEARL)]
        surface[at] = [round(255 * v) for v in (coat, rough, metal)]
    out = []
    for picture in (colour, surface):
        data = io.BytesIO()
        Image.fromarray(picture).save(data, 'PNG', optimize=True)
        out.append(data.getvalue())
    return out
