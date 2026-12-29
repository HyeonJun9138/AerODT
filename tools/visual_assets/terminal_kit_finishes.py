"""What the parts of the terminal kit are made of, shared by the script that models them
(blender/terminal_kit_parts.py) and the one that publishes them (build_terminal_kit.py).

Two families. The rooms under the deck carry their colour and a finish number with every vertex, because one
material draws the whole floor (visualization/web/terminal_interior.js reads the numbers). The building outside is
drawn in the colours of its character, so an outside part carries only the name of what it is made of and the page
looks the colour up (visualization/web/vertiport_base.js, vertiport_massing.js).
"""

# name: (number, sRGB colour, light it gives off 0..1)
FINISH = {'paint': 0, 'matte': 1, 'steel': 2, 'chrome': 3, 'wood': 4, 'stone': 5, 'fabric': 6, 'rubber': 7,
          'gloss': 8, 'glow': 9, 'sign': 10, 'floor': 11, 'ceiling': 12, 'panel': 13, 'leaf': 14, 'glass': 16, 'frost': 17}

INSIDE = {
    'White': ('paint', '#eceeee', 0), 'Pale': ('paint', '#d6d9da', 0), 'Graphite': ('paint', '#3a4046', 0),
    'Teal': ('paint', '#2f6f78', 0), 'Red': ('paint', '#b3322b', 0), 'Yellow': ('paint', '#e0b13a', 0),
    'Black': ('matte', '#22262a', 0), 'Plaster': ('matte', '#dedfdc', 0), 'Soil': ('matte', '#4a3f34', 0),
    'Aluminium': ('steel', '#bcc2c6', 0), 'Steel': ('steel', '#a4abb0', 0), 'DarkSteel': ('steel', '#646c73', 0),
    'Chrome': ('chrome', '#d9dcdf', 0), 'Oak': ('wood', '#b98c5e', 0), 'OakDark': ('wood', '#8d6743', 0),
    'Quartz': ('stone', '#e6e3dc', 0), 'Terrazzo': ('stone', '#c4c1ba', 0), 'Fabric': ('fabric', '#4d6470', 0),
    'Rubber': ('rubber', '#2a2d30', 0), 'Step': ('rubber', '#565d62', 0), 'Screen': ('gloss', '#10171c', 0),
    'Lamp': ('glow', '#fff6e6', 1), 'Cove': ('glow', '#ffe9c8', .8), 'Blue': ('glow', '#69b4ff', .8),
    'Green': ('glow', '#48d68c', .8), 'Amber': ('glow', '#ffbe55', .8),
    'Sign': ('sign', '#ffffff', 1), 'Leaf': ('leaf', '#4f7a43', 0), 'LeafPale': ('leaf', '#7c9c58', 0),
    'Bark': ('matte', '#6d5b49', 0), 'Glass': ('glass', '#d7e8ea', 0), 'Frost': ('frost', '#e9f1f1', 0),
}

# Outside: the names the building's own palettes have a colour for (SITE_COLOURS, FRONTAGES, STRUCTURE).
OUTSIDE = ('frame', 'sill', 'lintel', 'steel', 'canopy', 'soffit', 'support', 'trim', 'glass', 'door', 'downlight',
           'letters', 'planter', 'soil', 'foliage', 'foliageTop', 'bark', 'bench', 'bollard', 'bollardCap', 'curb',
           'threshold', 'serviceDoor', 'core', 'coreTrim', 'mullion', 'reveal', 'cap', 'roof', 'cab', 'slot', 'mast', 'lamp',
           'rail', 'post', 'shoe', 'strut', 'carPaint', 'tyre', 'tail', 'signBoard', 'signBlue', 'skin', 'hair', 'clothTop',
           'clothLeg', 'clothShoe')
OUTSIDE_SHOWN = {'glass': '#4d6a72', 'door': '#263b41', 'downlight': '#ffe5bd', 'lamp': '#f3efd2', 'soil': '#53543f',
                 'foliage': '#596c47', 'foliageTop': '#6e8055', 'bark': '#6b5b48', 'canopy': '#4c595e',
                 'trim': '#947966', 'bench': '#816b51', 'letters': '#f1f4f4', 'cab': '#2f464e', 'slot': '#2f464e', 'core': '#848b8c',
                 'carPaint': '#c9ced1', 'tyre': '#24282a', 'tail': '#a92d28', 'signBoard': '#2b3539', 'signBlue': '#24688a', 'skin': '#d3a283',
                 'hair': '#2d2521', 'clothTop': '#6f8794', 'clothLeg': '#39424c', 'clothShoe': '#2b2d30', 'reveal': '#424e53', 'steel': '#7d878b'}

# The outside parts that stand in the forecourt and round the building: a page module of their own (vertiport_street_data.js).
STREET = ('car', 'taxi', 'shuttle', 'bikes', 'street_lamp', 'totem', 'shelter', 'plaza_tree', 'hedge_out', 'plant_unit', 'suitcase',
          'person_a', 'person_b', 'person_c', 'person_d', 'person_e', 'person_f')


def rgb8(css):
    return tuple(int(css[i:i + 2], 16) for i in (1, 3, 5))
