"""models/vertiport_layout.py: definitions of vertiports, valid and broken, and the decks compiled from them."""
import itertools
import json
import math

STRICT_NUMBERS = True  # the JSON text of a compiled deck is hashed, so -0.0 is not 0.0 here

PATTERNS = ('row', 'column', 'double', 'flank', 'split', 'radial', 'court')
SIDES = ('front', 'back', 'left', 'right')
ROLES = ('takeoff', 'landing', 'both')
CHOICES = ('pattern', 'vehicle_class', 'ground_reference')
NUMBERS = ('latitude', 'longitude', 'altitude_m', 'heading_deg', 'vehicle_d_m', 'undercarriage_m', 'platform_height_m',
           'takeoff_height_m', 'landing_height_m')
TEXTS = ('name', 'group', 'id', 'created_at', 'updated_at')
ODD = (None, '', ' ', 0, 0.0, -0.0, 1, 5, -3, 2.5, 1e300, True, False, 'x', '12.5', ' 1e1 ', '1_0', '1__0', '１２', 'nan', 'inf', '-Infinity', '0x10', '4.0',
       ' 7 ', math.nan, math.inf, -math.inf, [], [1], ['row'], {}, {'a': "it's"}, '\u3000\xa0', 'ROW ', '\u212a')

CONSTANTS = ('PATTERNS', 'SIDED_PATTERNS', 'FATO_ROLES', 'FATO_SIDES', 'VEHICLE_CLASSES', 'LIGHTING', 'MAX_GATES', 'MAX_FATOS', 'DEFAULT_GROUP',
             'GROUP_MAX_LENGTH', 'VEHICLE_D_RANGE', 'PLATFORM_HEIGHT_RANGE', 'DEFAULT_TERMINAL_HEIGHT_M', 'TERMINAL_STOREY_M', 'BARRIER_INSET_M',
             'BOARDING_HEIGHT_M', 'LOUNGE_SIZE_M', 'LOUNGE_HEIGHT_M', 'LOUNGE_DOOR_M', 'LOUNGE_STAIR_M', 'LOUNGE_STAIR_DROP_M', 'LOUNGE_QUEUE_M',
             'LOUNGE_SEATS_M')


def cases(rng, count):
    yield from (('layout', definition) for definition in captured())  # the decks installed in the operator's program
    yield from special()
    while True:
        what = rng.random()
        if what < .40:
            yield 'layout', definition(rng)
        elif what < .72:
            yield 'validate', broken(rng)
        elif what < .77:
            yield 'generate', partial(rng)
        elif what < .84:
            yield 'studio', studio(rng)
        elif what < .92:
            yield 'storey', storey(rng)
        elif what < .94:
            yield 'text', [definition(rng) for _ in range(rng.randrange(4))]
        elif what < .97:
            yield 'dimensions', (rng.choice((8, 12.0, 16, rng.uniform(4, 30))), rng.choice((None, 0, 3, rng.uniform(.5, 9))))
        else:
            yield rng.choice((('rotate', ((rng.uniform(-90, 90), rng.uniform(-90, 90)), heading(rng))),
                              ('carriers', (rng.randrange(0, 22), rng.choice((None, None, 1, 4, 0, 2.0, True, '3', 21, 22))))))


def special():
    """Decks and definitions in turn: the recording keeps only the first few hundred cases."""
    yield 'options', None
    yield 'constants', None
    for pair in itertools.zip_longest(definitions(), decks()):
        yield from (case for case in pair if case)


def decks():
    for pattern in PATTERNS:
        for gates in range(1, 21):
            for fatos in ((1,), (2,), (4,), (3, 8))[gates % 4]:
                yield 'layout', dict(plain(pattern, gates), fatos=[{'role': ROLES[k % 3], 'side': SIDES[(k * k + gates) % 4]}
                                                                   for k in range(fatos)])
    for pattern in ('row', 'column', 'double', 'split'):
        for side in SIDES:
            for others in SIDES:
                yield 'layout', dict(plain(pattern, 5), fatos=[{'side': side}, {'side': others}, {'side': side}])
    # A FATO midway between two edges of the court; a storey exactly high enough; a deck of the smallest and largest aircraft.
    for height in (0, 4.6, 5.199999999999999, 5.2, 5.199999999999998, 60):
        yield 'layout', dict(plain('row', 4), platform_height_m=height)
    for size in (4, 30.0, 12, 11.999999):
        for pattern in PATTERNS:
            yield 'layout', dict(plain(pattern, 7), vehicle_class='custom', vehicle_d_m=size)
    for turned in (0, 90, 180, 270, 360, -90, 359.9999, -1e-18, -0.0, 45, 1e-9):
        yield 'layout', dict(plain('split', 6), heading_deg=turned)
        yield 'layout', dict(plain('radial', 6), heading_deg=turned)
    yield from storeys()


def definitions():
    base = plain('row', 4)
    for raw in (None, [], 'row', 5, {}):
        yield 'validate', raw
    for key in (*NUMBERS, *TEXTS, *CHOICES, 'gates', 'fatos', 'carrier_count'):
        for value in ODD:
            if key == 'gates' and value in (math.inf, -math.inf):
                continue  # OverflowError in the reference: a mistake of the test itself, refused with its words in C++
            yield 'validate', dict(base, **{key: value})
        yield 'validate', {k: v for k, v in base.items() if k != key}
    for key, limits in dict(latitude=(-90, 90), longitude=(-180, 180), altitude_m=(-500, 10000), heading_deg=(-360, 360), vehicle_d_m=(4, 30),
                            undercarriage_m=(.5, 30, 12), platform_height_m=(0, 60), takeoff_height_m=(1, 300), landing_height_m=(1, 300)).items():
        for limit in limits:
            for value in (limit, math.nextafter(limit, -1e9), math.nextafter(limit, 1e9)):
                yield 'validate', dict(base, vehicle_class='custom', **{'vehicle_d_m': 30, key: value})
    for size in (80, 81):
        yield 'validate', dict(base, name='역' * size)
        yield 'validate', dict(base, group='역' * (size - 40))
    for name in (3.0, 1e22, 1e-7, -0.0, True, ['가', "it's", 2, 2.5, None, False], {'가': [1], 'b': {}}, '  여의도\t', 'a\x00b', 12345678901234567):
        yield 'validate', dict(base, name=name, group=name, id=name)
    for value in (0, 21, 20, 4.9, .9, -.5, '20', '021', True):
        yield 'validate', dict(base, gates=value)
    for value in (0, 1, 4, 5, 2.0, True, '2', [], 99):
        yield 'validate', dict(base, carrier_count=value)
    for fatos in ([], [{}] * 8, [{}] * 9, ['takeoff', 'landing'], [None, 0], [['takeoff']], [{'role': ' LANDING '}, {'side': 'BACK'}], ['takeoff'],
                  [{'role': 'bac\u212a'}], [{'role': 'both', 'side': 'bac\u212a'}, {}], [{'side': 'up'}], [{}, {'side': 'center'}], [{'role': 5}], [{}, 'x'],
                  {'role': 'both'}, 'both', [{'role': 'takeoff', 'id': 'F9', 'side': 'left'}, {'role': 'landing', 'id': 'F9'}]):
        yield 'validate', dict(base, fatos=fatos)
        yield 'validate', dict(base, fatos=fatos, pattern='court')
    for extra in (dict(vehicle_class='custom'), dict(vehicle_class='custom', vehicle_d_m=9), dict(vehicle_d_m=9), dict(vehicle_class='small', vehicle_d_m=9),
                  dict(vehicle_class='large', undercarriage_m=16), dict(vehicle_class='large', undercarriage_m=15.9), dict(ground_reference='manual'),
                  dict(ground_reference='manual', altitude_m=0), dict(ground_reference=' Mean')):
        yield 'layout', dict(base, **extra)


def storeys():
    """What the vertiport studio asks: the storey under corners of its own."""
    deck = [[-40.0, -30.0], [40.0, -30.0], [40.0, 30.0], [-40.0, 30.0]]
    points = [boarding(1, 10.0, 5.0), boarding(2, -39.0, 5.0), boarding(3, 0.0, 0.0), boarding(7, 36.9, 0.0), boarding(12, -36.0, -26.0)]
    for corners in (deck, deck[::-1], deck[:2], [[0.0, 0.0]] * 4, [*deck, deck[-1]], [deck[0], [0.0, -30.0], *deck[1:]], [[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]]):
        for height in (5.6, 5.0, 5.199999999999999):
            yield 'storey', (corners, points, height, 0.0)
    yield 'storey', (deck, [{k: v for k, v in point.items() if k != 'charger'} for point in points], 20.0, 30)
    yield 'storey', (deck, [], 20.0, 30.0)
    # A floor so narrow that a step out of the stair would be a step out of the building.
    yield 'storey', ([[-40.0, -2.0], [40.0, -2.0], [40.0, 2.0], [-40.0, 2.0]], [boarding(1, 1.0, 1.0), boarding(2, 3.0, -1.5), boarding(3, -39.0, 0.5)], 20.0, 30.0)
    for gates in range(1, 21):
        yield 'carriers', (gates, None)


def plain(pattern, gates):
    return dict(name='시험', latitude=37.5, longitude=127, pattern=pattern, gates=gates)


def heading(rng):
    return rng.choice((0, 90.0, 180, 270, 45, -30, rng.randrange(0, 360), round(rng.uniform(0, 360), 2), rng.uniform(-360, 360)))


def size(rng):
    return rng.choice((dict(), dict(vehicle_class=rng.choice(('small', 'medium', 'large', ' Large '))), dict(vehicle_d_m=rng.randrange(4, 31)),
                       dict(vehicle_class='custom', vehicle_d_m=round(rng.uniform(4, 30), rng.choice((1, 2, 6))))))


def definition(rng):
    raw = dict(name=rng.choice(('여의도', ' Jamsil ', 'KADA 1')), latitude=rng.choice((37, 37.5, rng.uniform(-80, 80))), longitude=rng.uniform(-180, 180),
               pattern=rng.choice((*PATTERNS, *PATTERNS, ' RADIAL ')), gates=rng.randrange(1, 21), heading_deg=heading(rng), **size(rng))
    raw['fatos'] = [rng.choice((dict(role=rng.choice(ROLES), side=rng.choice(SIDES)), dict(role=rng.choice(ROLES), side=rng.choice(SIDES)),
                                rng.choice(ROLES), dict(side=rng.choice(SIDES)))) for _ in range(rng.choice((1, 1, 2, 2, 3, 4, 5, 6, 7, 8)))]
    for key, value in dict(altitude_m=rng.uniform(-20, 300), platform_height_m=rng.choice((1, 4, 5.2, 12.5, 30, rng.uniform(0, 60))), group='수도권',
                           undercarriage_m=rng.uniform(.5, 4), carrier_count=1, takeoff_height_m=rng.randrange(1, 300), landing_height_m=rng.uniform(1, 300),
                           ground_reference=rng.choice(('highest', 'mean', 'lowest')), id=f'VP{rng.randrange(999):03d}', created_at='2026-12-01',
                           layout={'gates': []}).items():
        if rng.random() < .35:
            raw[key] = value
    return raw


def broken(rng):
    raw = definition(rng)
    for _ in range(rng.choice((1, 1, 2, 3))):
        key = rng.choice((*NUMBERS, *TEXTS, *CHOICES, 'carrier_count', 'gates', 'fatos'))
        if key == 'fatos' and isinstance(raw.get('fatos'), list) and raw['fatos'] and rng.random() < .7:
            raw['fatos'][rng.randrange(len(raw['fatos']))] = rng.choice((*ODD, {'role': rng.choice(ODD)}, {'side': rng.choice(ODD)}))
        else:
            raw[key] = rng.choice([value for value in ODD if key != 'gates' or value not in (math.inf, -math.inf)])
    return raw


def partial(rng):
    """A definition as a tool writes it, with only what a deck needs, or with something missing."""
    raw = dict(latitude=37, longitude=127.0, heading_deg=rng.choice((0, 30, 12.5)), vehicle_d_m=rng.choice((12, 9.5)), gates=rng.choice((3, 4, 25, 0)),
               fatos=[dict(id=f'F{k}', role=rng.choice(ROLES)) for k in (2, 1, 3)[:rng.randrange(1, 4)]])
    raw.update(rng.choice((dict(), dict(pattern=rng.choice((*PATTERNS, 'star'))), dict(altitude_m=12), dict(altitude_m=None, carrier_count=2))))
    if rng.random() < .3:  # one mistake at a time: which of two is told first is no answer
        raw['gates'] = raw['gates'] or 5
        raw.pop(rng.choice(('latitude', 'longitude', 'heading_deg', 'vehicle_d_m', 'gates', 'fatos')))
    return raw


def studio(rng):
    """A deck of the vertiport studio: a template, with some of it moved or taken away by hand."""
    moves = [(rng.random(), rng.uniform(-40, 40), rng.uniform(-40, 40)) for _ in range(rng.randrange(4))]
    without = [rng.random() for _ in range(rng.randrange(3))]
    return dict(template=(rng.choice(PATTERNS), rng.randrange(1, 13), rng.randrange(1, 5), rng.choice((8.0, 12.0, 16.0))), moves=moves, without=without,
                deck_height_m=rng.choice((0.0, 5.2, 20.0)))


def boarding(number, x, y, across=(3.6, 2.6)):
    return dict(id=f'B{number}', gate=f'G{number}', charger=f'C{number}', center_m=[x, y], size_m=list(across), height_m=2.8, along='x')


def storey(rng):
    width, depth, turn = rng.uniform(10, 90), rng.uniform(10, 70), rng.uniform(0, math.tau)
    corners = [[round(x * math.cos(turn) - y * math.sin(turn), 3), round(x * math.sin(turn) + y * math.cos(turn), 3)]
               for x, y in ((-width, -depth), (width, -depth), (width, depth), (-width, depth))]
    if rng.random() < .3:
        corners = [[round(width * math.cos(math.tau * k / 16), 3), round(depth * math.sin(math.tau * k / 16), 3)] for k in range(16)]
    if rng.random() < .3:
        corners.reverse()
    points = [boarding(k, round(rng.uniform(-90, 90), 3), round(rng.uniform(-70, 70), 3), rng.choice(((3.6, 2.6), (2.6, 3.6))))
              for k in range(1, rng.randrange(2, 12))]
    return corners, points, rng.choice((5.2, 5.6, 12.0, 30, 3.0)), heading(rng)


def run(case):
    from models import vertiport_layout as module
    name, given = case
    if name == 'layout':
        definition = module.validate_definition(given)
        layout = module.generate_layout(definition)
        reread = module._native.reread(layout) if hasattr(module, '_native') else layout  # the typed layout keeps everything
        return definition, layout, json.dumps(layout, ensure_ascii=False), reread
    if name == 'validate':
        return module.validate_definition(given)
    if name == 'generate':
        return module.generate_layout(given)
    if name == 'studio':
        return studio_deck(given)
    if name == 'storey':
        return module._native.storey_under(*given) if hasattr(module, '_native') else module._terminal(*given)
    if name == 'text':
        if hasattr(module, 'layouts_text'):
            return module.layouts_text(given)
        rows = [module.validate_definition(raw) for raw in given]
        return json.dumps([dict(row, layout=module.generate_layout(row)) for row in rows], ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    if name == 'dimensions':
        return module.dimensions_for(*given)
    if name == 'rotate':
        return module.rotate(*given)
    if name == 'carriers':
        return module.carrier_count(*given)
    if name == 'options':
        return module.describe_options(), json.dumps(module.describe_options(), ensure_ascii=False)
    return {key: getattr(module, key) for key in CONSTANTS}, list(module.PATTERNS)


def studio_deck(given):
    from models import vertiport_design
    design = vertiport_design.template(*given['template'])
    design['deck_height_m'] = given['deck_height_m']
    movable = [*design['stands'], *design['nodes'], *design['fatos']]
    for which, x, y in given['moves']:
        item = movable[int(which * len(movable))]
        item['x'], item['y'] = item['x'] + x, item['y'] + y
    for which in given['without']:
        design['stands'][int(which * len(design['stands']))]['charger'] = False
    drawn = vertiport_design.layout(design)
    return drawn, vertiport_design.terminal_storey(design, drawn)
