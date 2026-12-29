"""The one picture each deck facility is painted from, and the finishes that point into it.

A lounge or a charger is one opaque primitive whatever it is made of, because a deck has a stand for every gate and
each primitive is a draw command of its own. So every finish is a patch of one atlas, a tint in the vertex colour and
a finish number for the page's shader (visualization/web/vertiport_facilities.js). The Blender script reads this table
to lay out the texture coordinates, the publishing step reads it to paint the picture: neither holds a copy.

Pure Python, no downloads: the same bytes every time. Base colour is sRGB, normal and occlusion-roughness-metal linear.
"""
import io

import numpy as np

# The number the page's shader knows a finish by (TEXCOORD_1.x).
FINISH = {'cladding': 1, 'anodized': 2, 'limestone': 3, 'timber': 4, 'rubber': 5, 'glass': 6, 'signal': 7, 'screen': 8, 'soft': 9}
KIND = {'charger': 0, 'boarding': 1, 'lounge': 2}
# TEXCOORD_1.y of the lift's two leaves: still a lounge (above 1.5), and which way each slides.
LIFT_LEAF = {'lift_left': 3, 'lift_right': 4}

# region: (x, y, width, height in pixels, metres across it, roughness, metalness)
LOUNGE = {
    'oak': (0, 0, 256, 256, 1.0, .56, 0), 'tile': (256, 0, 256, 256, .6, .42, 0), 'perf': (512, 0, 256, 256, .6, .60, 0),
    'fabric': (768, 0, 256, 256, .28, .92, 0),
    'panel': (0, 256, 128, 128, 1.2, .46, .05), 'anod': (128, 256, 128, 128, .9, .38, .22), 'stone': (256, 256, 128, 128, .9, .80, 0),
    'membrane': (384, 256, 128, 128, 1.2, .74, 0), 'rib': (512, 256, 128, 128, .16, .90, 0), 'leaf': (640, 256, 128, 128, .5, .62, 0),
    'tactile': (768, 256, 128, 128, .3, .66, 0), 'plain': (896, 256, 64, 64, .5, .50, 0), 'steel': (960, 256, 64, 64, .5, .30, .30),
    'soil': (896, 320, 64, 64, .4, .95, 0),
    'warm': (960, 320, 32, 32, 1, .5, 0), 'white': (992, 320, 32, 32, 1, .5, 0), 'teal': (960, 352, 32, 32, 1, .5, 0), 'red': (992, 352, 32, 32, 1, .5, 0),
    'board': (0, 400, 512, 288, 1.22, .2, 0), 'fascia': (512, 400, 512, 120, 2.1, .3, 0),
    'reader': (512, 528, 128, 96, .2, .2, 0), 'liftsign': (640, 528, 160, 48, .3, .2, 0), 'call': (640, 584, 64, 104, .1, .3, 0),
    'exit': (800, 528, 224, 96, .4, .3, 0), 'manifest': (704, 584, 88, 104, .4, .4, 0), 'bins': (800, 632, 224, 56, .5, .4, 0),
    'notice': (0, 696, 176, 240, .5, .4, 0), 'extinguisher': (184, 696, 96, 96, .15, .4, 0), 'aed': (184, 800, 96, 96, .3, .4, 0),
    'pv': (816, 696, 128, 128, 1.0, .22, .1), 'stair': (288, 768, 256, 80, .4, .3, 0), 'desk': (552, 696, 256, 80, .6, .4, 0),
}
CHARGER = {
    'panel': (0, 0, 128, 128, 1.2, .42, .05), 'anod': (128, 0, 128, 128, .9, .36, .22), 'stone': (256, 0, 128, 128, .9, .82, 0),
    'mesh': (384, 0, 128, 128, .12, .60, .15), 'plain': (0, 128, 64, 64, .5, .48, 0), 'steel': (64, 128, 64, 64, .5, .28, .30),
    'rib': (128, 128, 64, 64, .08, .88, 0),
    'teal': (192, 128, 32, 32, 1, .4, 0), 'white': (224, 128, 32, 32, 1, .4, 0), 'red': (192, 160, 32, 32, 1, .4, 0), 'warm': (224, 160, 32, 32, 1, .4, 0),
    'hazard': (256, 128, 128, 32, .5, .5, 0), 'estop': (256, 160, 64, 32, .2, .5, 0), 'extinguisher': (384, 128, 64, 64, .15, .4, 0),
    'voltage': (448, 128, 64, 64, .15, .4, 0), 'screen': (0, 192, 320, 200, .42, .18, 0), 'rating': (328, 192, 96, 64, .14, .4, .1),
    'reader': (328, 264, 64, 88, .09, .3, 0), 'plug': (400, 264, 96, 88, .16, .4, 0), 'fascia': (0, 400, 384, 72, 1.0, .4, 0),
}
ATLAS = {'lounge': (1024, 1024, LOUNGE), 'charger': (512, 512, CHARGER)}

# finish name: (region, tint, what the shader takes it for). The tint multiplies a near-white patch, so a new colour
# costs a line here and nothing on the graphics card. Metals keep a low metalness: decks reflect no surroundings and a
# true metal would be drawn black (docs in RUN dossier, section A9).
MATERIALS = {
    # structure and shell
    'frame': ('anod', '#7d878c', 'anodized'), 'frame_dark': ('anod', '#3f484d', 'anodized'), 'alloy': ('anod', '#b9c0c3', 'anodized'),
    'steel': ('steel', '#d0d5d8', 'anodized'), 'white_metal': ('panel', '#f1f3f1', 'cladding'), 'grey_metal': ('panel', '#b4bbbd', 'cladding'),
    'graphite': ('panel', '#4b555b', 'cladding'), 'core': ('panel', '#dfe3e1', 'cladding'), 'roof': ('membrane', '#c3c9ca', 'rubber'),
    'stone': ('stone', '#c9c4ba', 'limestone'), 'plinth': ('stone', '#a9a8a3', 'limestone'), 'tile': ('tile', '#ddd8ce', 'limestone'),
    'gasket': ('plain', '#1d2225', 'rubber'), 'rubber': ('rib', '#33393c', 'rubber'), 'tactile': ('tactile', '#e0b83a', 'rubber'),
    # inside
    'oak': ('oak', '#ffffff', 'timber'), 'oak_dark': ('oak', '#b99a80', 'timber'), 'perf': ('perf', '#f3f4f1', 'cladding'),
    'fabric': ('fabric', '#4c8a94', 'soft'), 'fabric_dark': ('fabric', '#37606c', 'soft'), 'leaf': ('leaf', '#ffffff', 'soft'),
    'soil': ('soil', '#ffffff', 'soft'), 'void': ('plain', '#15191b', 'rubber'), 'solid_white': ('plain', '#f2f3f0', 'cladding'),
    'solid_black': ('plain', '#24292c', 'cladding'),
    # colour that means something
    'yellow': ('plain', '#f0b91c', 'cladding'), 'red': ('plain', '#c02a22', 'cladding'), 'green': ('plain', '#1c8a55', 'cladding'),
    'cable': ('plain', '#22272a', 'rubber'), 'cable_hv': ('plain', '#df7a1d', 'rubber'), 'band': ('plain', '#fbfbf6', 'cladding'),
    'mesh': ('mesh', '#8b9498', 'anodized'), 'pv': ('pv', '#ffffff', 'cladding'),
    # the lift's leaves, told apart so that the page can part them
    'lift_left': ('anod', '#c3cacd', 'anodized'), 'lift_right': ('anod', '#c3cacd', 'anodized'),
    # light
    'lamp': ('warm', '#ffffff', 'signal'), 'lamp_white': ('white', '#ffffff', 'signal'), 'lamp_teal': ('teal', '#ffffff', 'signal'),
    'lamp_red': ('red', '#ffffff', 'signal'),
    # glass is a primitive of its own
    'clear': (None, '#d3e3e6', 'glass'),
}
# Pictures are finishes too: `art:board` is the region of that name, drawn as a display (lit) or a printed sign.
LIT_ART = {'board', 'fascia', 'reader', 'liftsign', 'call', 'exit', 'screen'}


def finish_of(name):
    """(region, tint, shader finish) of a Blender material name."""
    if name.startswith('art:'):
        region = name[4:]
        return region, '#ffffff', 'screen' if region in LIT_ART else 'cladding'
    return MATERIALS[name]


def linear(hexadecimal):
    c = [int(hexadecimal[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in c]


INK, AQUA, DIM, NIGHT = '#eef7f6', '#69d8c7', '#54748a', '#10232f'


def _art(name, width, height):
    """A sign or a screen, drawn four times over and reduced. Wayfinding only: flight times belong to the page."""
    from PIL import Image, ImageDraw, ImageFont      # Blender reads the table with a Python that has no PIL
    k = 3
    image = Image.new('RGB', (width * k, height * k), NIGHT)
    d = ImageDraw.Draw(image)

    def text(x, y, words, size, fill=INK, anchor='lm'):
        d.text((x * k, y * k), words, font=ImageFont.load_default(size=size * k), fill=fill, anchor=anchor)

    def line(points, fill, wide):
        d.line([(x * k, y * k) for x, y in points], fill=fill, width=max(1, round(wide * k)), joint='curve')

    def rect(x0, y0, x1, y1, fill=None, outline=None, wide=1, radius=0):
        d.rounded_rectangle((x0 * k, y0 * k, x1 * k, y1 * k), radius * k, fill=fill, outline=outline, width=max(1, round(wide * k)))

    def poly(points, fill):
        d.polygon([(x * k, y * k) for x, y in points], fill=fill)

    def disc(x, y, r, fill=None, outline=None, wide=1):
        d.ellipse(((x - r) * k, (y - r) * k, (x + r) * k, (y + r) * k), fill=fill, outline=outline, width=max(1, round(wide * k)))

    def arrow(x, y, size, way, fill=AQUA, wide=4):
        s = size
        ends = {'left': (-1, 0), 'right': (1, 0), 'up': (0, -1), 'down': (0, 1)}[way]
        tip, tail = (x + ends[0] * s, y + ends[1] * s), (x - ends[0] * s, y - ends[1] * s)
        across = (-ends[1], ends[0])
        line([tail, tip], fill, wide)
        for side in (-1, 1):
            line([tip, (tip[0] - ends[0] * s * .75 + across[0] * side * s * .75, tip[1] - ends[1] * s * .75 + across[1] * side * s * .75)], fill, wide)

    def bolt(x, y, s, fill):
        poly([(x + .10 * s, y - s), (x - .62 * s, y + .16 * s), (x - .08 * s, y + .16 * s), (x - .26 * s, y + s), (x + .60 * s, y - .22 * s), (x + .06 * s, y - .22 * s)], fill)

    def person(x, y, s, fill):
        disc(x, y - .78 * s, .20 * s, fill)
        rect(x - .24 * s, y - .54 * s, x + .24 * s, y + .22 * s, fill, radius=.1 * s)
        rect(x - .20 * s, y + .1 * s, x - .03 * s, y + s, fill, radius=.06 * s)
        rect(x + .03 * s, y + .1 * s, x + .20 * s, y + s, fill, radius=.06 * s)

    if name == 'board':
        text(28, 38, 'DEPARTURES', 30)
        text(484, 38, 'GATE LOUNGE', 15, AQUA, 'rm')
        rect(28, 64, 484, 67, AQUA)
        for i, (title, note, way) in enumerate([('BOARDING', 'Glass doors, when your group is called', 'right'),
                                                ('LIFT', 'Terminal and arrivals', 'left'), ('STAIRS', 'Terminal and arrivals', 'left')]):
            y = 104 + i * 54
            text(28, y - 8, title, 22)
            text(28, y + 13, note, 13, '#9fc0cc')
            arrow(462, y, 11, way)
            if i < 2:
                rect(28, y + 28, 484, y + 29, '#27414f')
        text(28, 268, 'Please keep the walkway to the doors clear', 13, '#9fc0cc')
    elif name == 'fascia' and width > 400:
        arrow(62, 60, 26, 'left', AQUA, 8)
        text(120, 60, 'LOUNGE', 58)
        person(438, 60, 34, INK)
        rect(476, 22, 479, 98, DIM)
    elif name == 'fascia':
        rect(0, 0, width, height, '#e8ecea')
        bolt(38, 36, 24, '#0f7f73')
        text(74, 36, 'DC FAST CHARGING', 28, '#26333a')
    elif name == 'reader' and width > 100:
        rect(4, 4, 124, 92, '#16313f', DIM, 1, 6)
        rect(40, 18, 88, 66, INK, radius=3)
        rng = np.random.default_rng(7)
        for i in range(9):
            for j in range(9):
                if rng.random() < .5 or (i < 3 and (j < 3 or j > 5)) or (i > 5 and j < 3):
                    rect(43 + j * 4.7, 21 + i * 4.7, 43 + j * 4.7 + 4, 21 + i * 4.7 + 4, NIGHT)
        text(64, 80, 'SCAN PASS', 12, AQUA, 'mm')
    elif name == 'reader':
        rect(3, 3, width - 3, height - 3, '#1b2c35', DIM, 1, 5)
        for r in (8, 15, 22):
            d.arc(((32 - r) * k, (36 - r) * k, (32 + r) * k, (36 + r) * k), 215, 325, fill=AQUA, width=3 * k)
        disc(32, 38, 3, AQUA)
        text(32, 66, 'CARD', 13, INK, 'mm')
    elif name == 'liftsign':
        text(80, 24, 'LIFT', 28, INK, 'mm')
        arrow(26, 24, 9, 'down', AQUA, 4)
        arrow(134, 24, 9, 'down', AQUA, 4)
    elif name == 'call':
        rect(2, 2, 62, 102, '#1c2d36', DIM, 1, 6)
        disc(32, 40, 15, None, AQUA, 3)
        poly([(32, 49), (24, 34), (40, 34)], AQUA)
        for i in range(5):
            disc(16 + i * 8, 78, 2, INK)
    elif name == 'exit':
        rect(0, 0, width, height, '#0b7a48')
        person(44, 50, 32, '#ffffff')
        text(80, 48, 'EXIT', 44, '#ffffff')
        arrow(200, 48, 14, 'down', '#ffffff', 5)
    elif name == 'manifest':
        rect(0, 0, width, height, '#f1f3f0')
        text(10, 16, 'GROUND CREW', 9, '#26333a')
        for i in range(8):
            rect(10, 28 + i * 9, 16, 34 + i * 9, None, '#6f7f86', .8)
            rect(22, 30 + i * 9, 50 + (i * 17) % 28, 32 + i * 9, '#93a1a6')
    elif name == 'bins':
        rect(0, 0, width, height, '#e8ecea')
        for i, (words, colour) in enumerate([('PAPER', '#2f6f9f'), ('CANS', '#c78a1c'), ('GENERAL', '#56636a')]):
            rect(4 + i * 74, 4, 72 + i * 74, 52, colour, radius=4)
            text(38 + i * 74, 28, words, 12, '#ffffff', 'mm')
    elif name == 'notice':
        rect(0, 0, width, height, '#f4f5f2')
        rect(0, 0, width, 34, '#1b4a57')
        text(12, 17, 'ON THE DECK', 15, '#ffffff')
        for i, words in enumerate(['Walk with the crew', 'Stay on the green path', 'Hold hats and papers', 'Keep clear of rotors']):
            y = 62 + i * 44
            disc(26, y, 13, '#0f7f73')
            text(26, y, str(i + 1), 14, '#ffffff', 'mm')
            text(48, y, words, 11, '#26333a')
    elif name == 'extinguisher':
        s = width / 96
        rect(0, 0, width, height, '#b9241d')
        rect(34 * s, 34 * s, 62 * s, 86 * s, '#ffffff', radius=8 * s)
        rect(42 * s, 22 * s, 54 * s, 36 * s, '#ffffff')
        line([(48 * s, 24 * s), (72 * s, 18 * s)], '#ffffff', 5 * s)
        line([(44 * s, 26 * s), (24 * s, 40 * s), (22 * s, 58 * s)], '#ffffff', 5 * s)
    elif name == 'aed':
        rect(0, 0, width, height, '#0b7a48')
        poly([(48, 80), (16, 48), (16, 32), (30, 20), (48, 32), (66, 20), (80, 32), (80, 48)], '#ffffff')
        bolt(48, 46, 22, '#0b7a48')
    elif name == 'stair':
        rect(0, 0, width, height, '#1b4a57')
        line([(20, 60), (40, 60), (40, 46), (60, 46), (60, 32), (80, 32), (80, 18), (98, 18)], '#ffffff', 5)
        text(116, 40, 'STAIRS', 32, '#ffffff')
    elif name == 'desk':
        rect(0, 0, width, height, '#f0f2ef')
        text(128, 40, 'BOARDING', 38, '#1b4a57', 'mm')
    elif name == 'screen':
        rect(3, 3, width - 4, height - 4, '#0f2734', DIM, 2, 10)
        text(20, 26, 'DC CHARGER', 21)
        text(300, 26, 'AIRCRAFT', 12, AQUA, 'rm')
        rect(20, 44, 300, 46, '#27414f')
        rect(24, 62, 96, 166, None, DIM, 3, 8)
        rect(48, 54, 72, 62, DIM)
        bolt(60, 114, 34, AQUA)
        for i, (title, note) in enumerate([('CONNECT', 'Seat the connector in the port'), ('START', 'Present the crew card'), ('RELEASE', 'Return the connector')]):
            y = 72 + i * 37
            disc(124, y, 10, None, AQUA, 2)
            text(124, y, str(i + 1), 13, INK, 'mm')
            text(144, y - 6, title, 14)
            text(144, y + 9, note, 10, '#9fc0cc')
        text(20, 184, 'Emergency: press the red button', 11, '#9fc0cc')
    elif name == 'rating':
        rect(0, 0, width, height, '#c9ced0')
        rect(3, 3, width - 3, height - 3, None, '#5c676c', 1)
        for i in range(6):
            rect(8, 11 + i * 8, 34, 13 + i * 8, '#5c676c')
            rect(42, 11 + i * 8, 62 + (i * 13) % 24, 13 + i * 8, '#39444a')
    elif name == 'plug':
        rect(0, 0, width, height, '#e8ecea')
        disc(30, 40, 12, None, '#0f7f73', 4)
        disc(62, 40, 12, None, '#0f7f73', 4)
        text(46, 72, 'CONNECTOR', 11, '#26333a', 'mm')
    elif name == 'estop':
        rect(0, 0, width, height, '#f0b91c')
        text(32, 16, 'E-STOP', 14, '#20262a', 'mm')
    elif name == 'hazard':
        rect(0, 0, width, height, '#f0b91c')
        for i in range(-2, 10):
            poly([(i * 16, 32), (i * 16 + 8, 32), (i * 16 + 24, 0), (i * 16 + 16, 0)], '#20262a')
    elif name == 'voltage':
        rect(0, 0, width, height, '#e8ecea')
        poly([(32, 5), (4, 56), (60, 56)], '#20262a')
        poly([(32, 11), (9.5, 52.5), (54.5, 52.5)], '#f5c31f')
        bolt(32, 36, 14, '#20262a')
    return image.resize((width, height), Image.Resampling.LANCZOS)


def _patch(name, width, height):
    """(colour 0..1 sRGB, height for the normal map) of a plain finish."""
    rng = np.random.default_rng(4200 + sum(map(ord, name)))
    y, x = np.mgrid[0:height, 0:width]
    u, v = (x + .5) / width, (y + .5) / height

    def noise(cells_x, cells_y):
        # Coarse noise that repeats at the edges, so neighbouring pieces show no seam.
        grid = rng.random((cells_y, cells_x))
        grid = np.pad(grid, ((0, 1), (0, 1)), mode='wrap')
        gx, gy = u * cells_x, v * cells_y
        i, j = gx.astype(int), gy.astype(int)
        fx, fy = gx - i, gy - j
        fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
        return (grid[j, i] * (1 - fx) + grid[j, i + 1] * fx) * (1 - fy) + (grid[j + 1, i] * (1 - fx) + grid[j + 1, i + 1] * fx) * fy

    fine = noise(width // 2, height // 2) - .5
    broad = noise(5, 5) - .5
    shade, bump, colour = 1 + broad * .02, np.zeros((height, width)), None
    if name == 'oak':
        # Four boards of one tree each: straight grain, a few cathedrals, a dark line where they meet.
        board = (u * 4).astype(int)
        tone = np.array([.0, .055, -.045, .025])[board]
        warp = noise(4, 3) * 2.2 + noise(9, 4) * .5
        rings = np.sin((u * 46 + warp * 1.6 + board * 1.7) * 2 * np.pi * .55)
        pores = (noise(110, 7) - .5)
        shade = .93 + tone + .045 * rings + .11 * pores + .03 * fine
        edge = np.abs((u * 4) % 1 - .5) > .488
        shade = np.where(edge, shade * .72, shade)
        colour = shade[..., None] * np.array([.80, .635, .455])
        bump = pores * .5 + np.where(edge, -.8, 0)
    elif name == 'tile':
        speck = noise(120, 120)
        shade = .955 + broad * .05 + fine * .035 + (speck > .86) * .03 - (speck < .10) * .055
        edge = np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v)) * width
        shade = np.where(edge < 1.6, shade * .70, shade)
        bump = np.clip(edge / 2.2, 0, 1) * 1.2
    elif name == 'perf':
        pitch = 8
        r = np.hypot((x % pitch) - pitch / 2 + .5, (y % pitch) - pitch / 2 + .5)
        rim = np.minimum(np.minimum(x, width - 1 - x), np.minimum(y, height - 1 - y))
        hole = (r < 2.1) & (rim > 13)
        shade = np.where(hole, .62, .985)
        shade = np.where(rim < 2, .74, shade)
        bump = np.where(hole, -.8, 0) + np.clip(rim / 3, 0, 1)
    elif name == 'fabric':
        a, b = np.sin(x * np.pi / 4), np.sin(y * np.pi / 4)
        over = ((x // 4 + y // 4) % 2) * 1.0
        shade = .86 + .10 * np.where(over > 0, np.abs(a), np.abs(b)) + .05 * fine + .04 * broad
        bump = np.where(over > 0, np.abs(a), np.abs(b)) * .8
    elif name in ('anod', 'steel'):
        streak = np.repeat(noise(width, 1)[:1], height, 0) - .5
        shade = .955 + streak * .07 + fine * .015
    elif name in ('stone', 'soil'):
        speck = noise(width // 2, height // 2)
        shade = .94 + broad * .09 + fine * .07 - (speck < .08) * .10
        bump = fine * .5
        if name == 'soil':
            colour = (shade[..., None] - .25 * (speck[..., None] < .4)) * np.array([.34, .26, .20])
    elif name == 'membrane':
        shade = .95 + broad * .06 + fine * .05
    elif name == 'rib':
        shade = np.where((x % 16) < 6, .62, 1.0) + fine * .04
        bump = np.where((x % 16) < 6, 0, 1.0)
    elif name == 'tactile':
        r = np.hypot((x % 32) - 15.5, (y % 32) - 15.5)
        shade = np.where(r < 9, 1.0, .82) + fine * .03
        bump = np.clip((10 - r) / 4, 0, 1) * 1.4
    elif name == 'leaf':
        rib = np.abs(u - .5)
        vein = np.abs(((v + rib * .9) * 9) % 1 - .5)
        shade = .80 + .16 * (1 - v) + .05 * broad - .14 * (rib < .02) - .05 * (vein > .45)
        colour = shade[..., None] * np.array([.36, .52, .29])
    elif name == 'mesh':
        shade = np.where(((x % 8) < 2) | ((y % 8) < 2), 1.0, .24)
        bump = np.where(((x % 8) < 2) | ((y % 8) < 2), 1.0, 0)
    elif name == 'pv':
        # Half-cut cells under glass: dark blue, a pale gap between cells, three fine busbars each.
        cx, cy = x % 32, y % 16
        shade = np.where((cx < 1) | (cy < 1), .42, np.where(cx % 10 == 5, .20, .115))
        colour = shade[..., None] * np.array([.62, .84, 1.25])
    elif name == 'warm':
        colour = np.ones((height, width, 1)) * np.array([1., .93, .80])
    elif name == 'white':
        colour = np.ones((height, width, 1)) * np.array([.97, .99, 1.])
    elif name == 'teal':
        colour = np.ones((height, width, 1)) * np.array([.36, .90, .82])
    elif name == 'red':
        colour = np.ones((height, width, 1)) * np.array([.95, .24, .18])
    if colour is None:
        colour = np.repeat(shade[..., None], 3, 2)
    return np.clip(colour, 0, 1), bump


ART = {'board', 'fascia', 'reader', 'liftsign', 'call', 'exit', 'manifest', 'bins', 'notice', 'extinguisher', 'aed', 'stair', 'desk',
       'screen', 'rating', 'plug', 'estop', 'hazard', 'voltage'}
LAMPS = {'warm', 'white', 'teal', 'red'}


def _png(image):
    out = io.BytesIO()
    image.save(out, format='PNG', optimize=True)
    return out.getvalue()


def paint(asset):
    """The atlas as PNG bytes: base colour, occlusion-roughness-metal, normal, emission."""
    from PIL import Image
    width, height, regions = ATLAS[asset]
    base = np.full((height, width, 3), .5)
    bump = np.zeros((height, width))
    orm = np.zeros((height, width, 3))
    orm[..., 0], orm[..., 1] = 1, .6
    glow = np.zeros((height, width, 3))
    for name, (x, y, w, h, metres, rough, metal) in regions.items():
        if name in ART:
            picture = np.asarray(_art(name, w, h), float) / 255
            base[y:y + h, x:x + w] = picture
            if name in LIT_ART:
                glow[y:y + h, x:x + w] = picture
        else:
            colour, relief = _patch(name, w, h)
            base[y:y + h, x:x + w] = colour
            bump[y:y + h, x:x + w] = relief
            if name in LAMPS:
                glow[y:y + h, x:x + w] = colour
        orm[y:y + h, x:x + w, 1:] = rough, metal
    # Sixty-odd levels are enough under this much noise, and halve the file.
    base = np.round(base * 63) / 63
    dx = (np.roll(bump, -1, 1) - np.roll(bump, 1, 1)) * .55
    dy = (np.roll(bump, -1, 0) - np.roll(bump, 1, 0)) * .55
    normal = np.stack([-dx, dy, np.ones_like(dx)], 2)
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)

    def shrink(values, factor):
        h, w, c = values.shape
        return values.reshape(h // factor, factor, w // factor, factor, c).mean((1, 3))
    normal = shrink(normal, 2)
    normal = np.round((normal / np.linalg.norm(normal, axis=2, keepdims=True) * .5 + .5) * 84) / 84
    as_image = lambda values: Image.fromarray((np.clip(values, 0, 1) * 255 + .5).astype('uint8'))
    return [_png(as_image(base)), _png(as_image(shrink(orm, 8))), _png(as_image(normal)), _png(as_image(shrink(glow, 4)))]


if __name__ == '__main__':
    import sys
    for asset in ATLAS:
        for role, raw in zip(('base', 'orm', 'normal', 'glow'), paint(asset)):
            open(f'{sys.argv[1]}/{asset}_{role}.png', 'wb').write(raw)
            print(asset, role, len(raw))
