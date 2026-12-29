"""The finishes of the NASA reference aircraft: one small picture that holds them all, so an aircraft needs few draws.

Every finish is a flat cell of a palette; a second picture on the same coordinates carries clear coat (red), roughness
(green) and metal (blue). The skin itself is the plain material NASA_Livery_body, whose colour factor is the livery's
body colour: the records and tests read it there. Everything else is NASA_Livery_paint with these two pictures.
Used by the Blender library (blender/nasa_family.py, to name and preview the finishes) and by build_nasa_aircraft.py.
"""
import io

# name: (sRGB colour or the livery key it follows, metallic, roughness, clear coat)
FINISHES = {
    'body': ('body', .03, .34, 1.0),
    'belly': ('belly', .03, .36, 1.0),
    'stripe': ('stripe', .03, .34, 1.0),
    'accent': ('accent', .03, .34, 1.0),
    'boom': ('boom', .03, .34, 1.0),
    'nacelle': ('nacelle', .10, .40, .8),
    'duct_in': ((44, 49, 54), 0.0, .56, 0.0),
    'rub': ((92, 98, 104), .30, .52, 0.0),
    'carbon': ((27, 29, 32), .10, .40, .5),
    'tip': ((228, 176, 30), 0.0, .46, .4),
    'erosion': ((176, 181, 185), 1.0, .32, 0.0),
    'alloy': ((150, 157, 163), .90, .40, 0.0),
    'steel': ((196, 200, 204), 1.0, .28, 0.0),
    'titanium': ((142, 137, 131), 1.0, .38, 0.0),
    'bronze': ((150, 118, 70), 1.0, .40, 0.0),
    'dark_metal': ((66, 72, 78), .60, .46, 0.0),
    'rubber': ((22, 23, 25), 0.0, .82, 0.0),
    'tyre': ((30, 31, 33), 0.0, .88, 0.0),
    'cable': ((214, 112, 26), 0.0, .52, 0.0),
    'frit': ((14, 15, 17), 0.0, .16, 1.0),
    'seam': ((126, 130, 134), 0.0, .80, 0.0),
    'shade': ((12, 13, 14), 0.0, .95, 0.0),
    'red_line': ((168, 34, 30), 0.0, .40, .6),
    'lens': ((222, 228, 232), 0.0, .10, 1.0),
    'mesh': ((52, 56, 60), .50, .60, 0.0),
    'lining': ((176, 178, 178), 0.0, .84, 0.0),
    'lining_low': ((108, 114, 120), 0.0, .86, 0.0),
    'carpet': ((44, 50, 57), 0.0, .96, 0.0),
    'ledge': ((70, 77, 84), 0.0, .70, 0.0),
    'cabin_light': ((250, 244, 232), 0.0, .60, 0.0),
    'cabin_metal': ((150, 154, 158), .60, .42, 0.0),
    'pad': ((52, 66, 74), 0.0, .72, 0.0),
    'lamp_red': ((200, 30, 18), 0.0, .25, .6),            # lights where an own emissive draw is not worth it (far)
    'lamp_green': ((20, 170, 70), 0.0, .25, .6),
    'leather': ((98, 116, 124), 0.0, .62, 0.0),
    'insert': ((136, 150, 154), 0.0, .74, 0.0),
    'belt': ((96, 98, 99), 0.0, .82, 0.0),
    'shell': ((92, 97, 102), .10, .44, 0.0),
}
COLUMNS, ROWS, CELL = 8, 5, 32


def cell(name):
    """Picture coordinates (glTF: v down) of the middle of a finish."""
    k = list(FINISHES).index(name)
    return (k % COLUMNS + .5) / COLUMNS, (k // COLUMNS + .5) / ROWS


def rgb(name, livery):
    """sRGB 0..255 of a finish under a livery ({'body': '#f4f6f6', ...})."""
    colour = FINISHES[name][0]
    if isinstance(colour, str):
        h = livery[colour].lstrip('#')
        colour = tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
    return colour


def linear(value):
    c = value / 255
    return ((c + .055) / 1.055) ** 2.4 if c > .04045 else c / 12.92


def pictures(livery):
    """(base colour PNG, clear coat / roughness / metal PNG) of a livery."""
    from PIL import Image, ImageDraw
    base = Image.new('RGB', (COLUMNS * CELL, ROWS * CELL), (255, 255, 255))
    orm = Image.new('RGB', base.size, (0, 128, 0))
    a, b = ImageDraw.Draw(base), ImageDraw.Draw(orm)
    for k, (name, (_, metal, rough, coat)) in enumerate(FINISHES.items()):
        x, y = (k % COLUMNS) * CELL, (k // COLUMNS) * CELL
        box = (x, y, x + CELL - 1, y + CELL - 1)
        a.rectangle(box, fill=tuple(rgb(name, livery)))
        b.rectangle(box, fill=(round(coat * 255), round(rough * 255), round(metal * 255)))
    out = []
    for picture in (base, orm):
        data = io.BytesIO()
        picture.save(data, 'PNG', optimize=True)
        out.append(data.getvalue())
    return out
