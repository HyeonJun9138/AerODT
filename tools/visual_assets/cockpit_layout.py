"""Where everything stands in the shared cockpit module, in metres (no Blender, no numpy arrays of geometry here).

One frame for every aircraft: origin at the centre of the NAV display's glass, x toward the nose, y up, z to the
pilot's right. The panel leans back TILT, so a place on it is (a, b, d): `a` up the face, `b` to the right, `d`
out of the face toward the pilot. blender/cockpit_parts.py models from these numbers, cockpit_module.py paints the
legends with them and writes the records from them, and visualization/web/cockpit_keys.js holds the same places in the
KP-2A's file units (M metres each), which is what `KEY` below is checked against.
"""
import math

M = 1.360197                       # metres per KP-2A file unit: the unit cockpit_keys.js and the page use
TILT = math.radians(12)
UP = (math.sin(TILT), math.cos(TILT), 0.0)
TOWARD = (-math.cos(TILT), math.sin(TILT), 0.0)
VERSION = 'kp2a_cockpit_20261229'


def face(a, b, d=0.0):
    return (a * UP[0] + d * TOWARD[0], a * UP[1] + d * TOWARD[1], b)


# ---- instrument panel -------------------------------------------------------------------------
SCREEN = (0.184 * M, 0.144 * M)                         # visible glass, as recorded since 2026-11-21
SCREEN_B = {'pfd': -0.207 * M, 'nav': 0.0, 'system': 0.207 * M}
PANEL_HALF = 0.4965                                     # half width of the face
PANEL_FOOT, PANEL_TOP = -0.2790, 0.1580
DEPTH = 0.205                                           # panel body from its face toward the windscreen
HOOD = 0.034                                            # padded brow over the guidance unit
GAP = 0.0018                                            # between neighbouring units
PLATE = 0.0030                                          # the units' faces stand this far off the panel structure
# rows of the face, bottom to top: lower units, displays with their key rows, guidance unit
ROW_LOW = (-0.2760, -0.1312)
ROW_DISPLAY = (-0.1294, 0.1085)
ROW_GUIDE = (0.1103, 0.1555)
DISPLAY_HALF = 0.1400                                   # half width of a display unit
COLUMN = (0.4245, 0.4945)                               # the lamp and clock columns beside them
MISSION = dict(a=-0.2040, b=0.1035 * M, half=(0.184 * M, 0.036 * M))
STANDBY = dict(a=-0.2040, b=-0.4330, half=(0.031 * M, 0.029 * M))
LOW_SPLIT = -0.1945                                     # between the switch unit and the mission display unit
CLOCK = dict(a=0.024 * M, b=0.3375 * M, half=(0.0137 * M, 0.0147 * M))
GLASS_DROP = 0.0040                                     # glass behind the front of its bezel
BEZEL = 0.0110                                          # bezel front off the panel structure
GUIDE_HALF = 0.2700

# Working switches: a, b, width, height in KP-2A file units, exactly the rows of cockpit_keys.js.
KEY = {
    'ap': (.0978, -.172, .030, .018), 'hover': (.0978, -.134, .030, .018), 'alt': (.0978, -.096, .030, .018),
    'hdg': (.0978, .172, .030, .018),
    'dim': (-.045, -.3375, .031, .033), 'panel': (-.045, .3375, .031, .033),
    'units': (-.0835, -.2535, .026, .012), 'cam': (-.0835, .1295, .026, .012), 'epu': (-.0835, .1605, .026, .012),
    'batt': (-.0835, .1915, .026, .012), 'tilt': (-.0835, .2225, .026, .012),
    'test': (-.176, -.2620, .026, .026),
}
SELECTORS = (('ALT', -0.0690), ('V/S', 0.0085), ('SPD', 0.0860), ('HDG', 0.1635))   # window above, knob below
SELECTOR_WINDOW = dict(a=0.1452, half=(0.0190, 0.0056))
SELECTOR_KNOB = dict(a=0.1245, radius=0.0082)
SOFT_KEYS = tuple((-0.0775 + 0.031 * k) * M for k in range(6))
SWITCHES = (                                            # lower unit: a, b, legend, guarded
    (-0.1660, -0.3560, 'EMER BATT', True), (-0.1660, -0.2960, 'ELT', True), (-0.1660, -0.2360, 'BRK HOLD', False),
    (-0.2400, -0.2960, 'HORN', False), (-0.2400, -0.2360, 'PITOT', False))
VENTS = 0.3850                                          # round air outlets either side of the guidance unit
WARNING = dict(b=-0.3375 * M, a=(0.045 * M, 0.004 * M), size=(0.0480, 0.0340))

# ---- side consoles, inceptors, pedals ---------------------------------------------------------
CONSOLE_TOP = (0.800 - 1.087) * M
CONSOLE_X = (-0.8160, -0.2000)
CONSOLE_Z = (0.3470, 0.6000)                            # the outer wall is moved to the aircraft's own side wall
CONSOLE_FIXED = 0.5300                                  # nothing but that wall stands outside this
CONSOLE_FOOT = -0.7000
STICK = ((1.905 - 2.300) * M, CONSOLE_TOP + 0.0180, 0.305 * M)
THROTTLE = ((1.905 - 2.300) * M, CONSOLE_TOP + 0.0180, -0.305 * M)
PEDAL_Z = 0.112 * M
PEDAL_HINGE = (-0.3170, -0.5640)
FLOOR = -0.7300                                         # the KP-2A's floor under the pilot; others are re-footed

# ---- overhead panel (KP-2A only), in its own frame: x forward, z right, from (0, face, 0) ------
OVERHEAD = dict(at=((1.842 + .130 - 2.300) * M, (1.350 + .105 - 1.087) * M, 0.0), x=(-0.042 * M, 0.148 * M), z=0.205 * M,
                roof=0.045 * M)
OVERHEAD_LEVERS = (('nav', 'NAV', -.175), ('strobe', 'STROBE', -.145), ('ldg', 'LDG', -.115), ('taxi', 'TAXI', -.085),
                   ('defog', 'DEFOG', .145))            # z in KP-2A file units, x = 0
OVERHEAD_KNOBS = (('fan', 'FAN', .085), ('temp', 'TEMP', .115))
OVERHEAD_ROW = .060                                     # the second row, forward of the first
ANNUNCIATOR = (-.1830, -.1495, -.1160, -.0825)          # four caution lights along the forward edge
OVERHEAD_GUARDED = (('HV A', -.175), ('HV B', -.145), ('DC BUS', -.115), ('AVIONICS', -.085),
                    ('EPU 1', .085), ('EPU 2', .115), ('EPU 3', .145), ('EPU 4', .175))

# ---- the one painted atlas ----------------------------------------------------------------------
ATLAS = 2048
# name: x, y, width, height in pixels; the painted faces are drawn at 3 to 3.6 pixels per millimetre
REGION = {
    'guide': (4, 4, 1944, 164),
    'low': (4, 176, 1086, 522), 'lamps': (1098, 176, 252, 856), 'clock': (1358, 176, 252, 856),
    'keys_pfd': (4, 706, 1008, 76), 'keys_nav': (4, 790, 1008, 76), 'keys_system': (4, 874, 1008, 76),
    'overhead': (4, 1040, 1610, 746), 'thrust': (1622, 176, 420, 620), 'stick': (1622, 804, 420, 420),
    'brake': (1622, 1232, 420, 300), 'radio': (1622, 1540, 420, 440), 'compass': (4, 1794, 512, 200),
    'tread': (524, 1794, 200, 200), 'chute': (732, 1794, 300, 200), 'swatch': (1040, 1794, 512, 128),
}
SWATCHES = ('fascia', 'bezel', 'black', 'metal', 'chrome', 'red', 'yellow', 'lens', 'glass', 'led', 'amber', 'warn',
            'brass', 'label', 'white', 'rubber')


def swatch(name):
    x, y, w, h = REGION['swatch']
    k = SWATCHES.index(name)
    return ((x + (k % 8 + .5) * w / 8) / ATLAS, (y + (k // 8 + .5) * h / 2) / ATLAS)


# What of the atlas each painted face shows: a0, a1 up the face and b0, b1 across it, at the region's bottom/top, left/right.
FACE = {
    'guide': (*ROW_GUIDE, -GUIDE_HALF, GUIDE_HALF),
    'low': (*ROW_LOW, -COLUMN[1], LOW_SPLIT - GAP),
    'lamps': (*ROW_DISPLAY, -COLUMN[1], -COLUMN[0]), 'clock': (*ROW_DISPLAY, COLUMN[0], COLUMN[1]),
    **{'keys_' + k: (-0.1294, -0.1085, b - DISPLAY_HALF, b + DISPLAY_HALF) for k, b in SCREEN_B.items()},
}


def atlas_uv(region, s, t):
    """s across 0..1, t up 0..1 -> glTF texture coordinates (origin top left)."""
    x, y, w, h = REGION[region]
    return ((x + s * w) / ATLAS, (y + (1 - t) * h) / ATLAS)


# ---- units on the console rails: x from, x to; all stand between the two rails ------------------
RAIL_Z = (0.3620, 0.5080)                               # Dzus rail centres, 146 mm apart as in service aircraft
UNIT_Z = (0.3675, 0.5025)
UNITS = {1: {'stick': (-0.6135, -0.4610), 'radio': (-0.4590, -0.3090)},
         -1: {'thrust': (-0.6370, -0.4375), 'brake': (-0.4355, -0.3355)}}
UNIT_TOP = 0.0055                                       # a unit's face above the console top
ARMREST = dict(x=(-0.8080, -0.6420), z=(0.3750, 0.5150), top=0.0340)
CHUTE = dict(half=0.0700, head=((-0.0600, -0.2900), (-0.1200, -0.3650)))      # sloped head of the centre pedestal: top, foot


def unit_uv(name, side, x, z):
    x0, x1 = UNITS[side][name]
    across = (z - UNIT_Z[0]) / (UNIT_Z[1] - UNIT_Z[0]) if side > 0 else (z + UNIT_Z[1]) / (UNIT_Z[1] - UNIT_Z[0])
    return atlas_uv(name, across, (x - x0) / (x1 - x0))


def overhead_uv(x, z):
    # The pilot reads it looking up and forward: the aft edge is the top of the picture.
    o = OVERHEAD
    return atlas_uv('overhead', (z + o['z']) / (2 * o['z']), 1 - (x - o['x'][0]) / (o['x'][1] - o['x'][0]))
