"""models/terminal_design.py: passenger floors, valid and broken, laid out by the program or fitted to the storey of a deck."""
import copy
import json
import math

STRICT_NUMBERS = True  # the floor is stored as it is

PATTERNS = ('row', 'column', 'double', 'flank', 'split', 'radial', 'court')
KINDS = ('entrance', 'exit', 'kiosk', 'id_check', 'security_lane', 'cafe_counter', 'table_set', 'shop', 'restroom', 'lounge_seats', 'sofa', 'gate', 'info_board',
         'queue_post', 'plant', 'bin')
# Left out: a list or an object where a kind or an order belongs, a text or a filled list where a group of settings belongs, and a
# whole number beyond a double. The reference stumbles over those (TypeError, AttributeError, OverflowError); C++ refuses them in words.
ODD = (None, '', 0, 1, -0.0, 0.5, 2.5, 1e300, True, False, 'x', '12.5', math.nan, math.inf, -math.inf, 24.0, -24.01, 359.96, -360, 361, 3, 25)
LISTS = ([], [1], [1, 2], [0.5, 0], [30, -1], [None, 1], ['1', 2], [1, 2, 3], [0, 0, 0], [0.1, 0.2, 0.3], [1, True, 0], [3601, 1], [240, 240.5], {})
PEOPLE = ('arrive_before_min', 'kiosk_share', 'fnb_share', 'fnb_min', 'shop_share', 'shop_min', 'restroom_share', 'restroom_min', 'arrival_restroom_share',
          'boarding_call_min', 'screening', 'walk_mps', 'deck_walk_s')
MONEY = ('fnb_spend', 'shop_buy_share', 'shop_spend', 'staff_per_hour', 'kiosk_per_hour', 'satisfied_wait_min')
CROWD = ('weights', 'very_congested', 'space_per_person_m2', 'bin_s')


def cases(rng, count):
    yield from special()
    while True:
        what = rng.random()
        if what < .25:
            yield 'validate', (broken(rng), rng.choice((None, ['G1', 'G2'], [])))
        elif what < .50:
            yield 'check', (moved(rng), rng.choice(([], ['G1', 'G2'], ['G1', 'G9', '가'])))
        elif what < .60:
            yield 'template', ([f'G{k + 1}' for k in range(rng.randrange(0, 41))], rng.choice(('터미널', ' 가 ', 'x')))
        elif what < .92:
            yield 'fit', storey(rng)
        else:
            yield 'places', (thing(rng, 'T'), rng.randrange(12), rng.choice((0.75, 1.0, rng.uniform(.3, 2))))


def special():
    yield 'describe', None
    yield 'constants', None
    for definition in captured('vertiport_layout'):
        yield 'fit', dict(deck=definition)
    for raw in (None, [], 'x', 5, {}, dict(floor=None), dict(floor=[]), dict(floor=5), dict(floor='x'), dict(facilities=None), dict(facilities={}), dict(facilities=[1])):
        yield 'validate', (raw, None)
    base = small()
    for key in ('width_m', 'depth_m'):
        for value in (*ODD, 12, 11.99, 10, 9.99, 300, 300.01):
            yield 'validate', (dict(base, floor={key: value}, facilities=[]), None)
    for index, item in enumerate(base['facilities']):
        for key in ('id', 'x', 'y', 'heading_deg', 'service_s', 'servers', 'standing', 'stand', 'kind'):
            for value in (*ODD, *(LISTS if key != 'kind' else KINDS), '게' * 24, '게' * 25, 'IN', 'G1', 'G9'):
                raw = copy.deepcopy(base)
                raw['facilities'][index][key] = value
                yield 'validate', (raw, ['G1'])
            raw = copy.deepcopy(base)
            raw['facilities'][index].pop(key, None)
            yield 'validate', (raw, None)
    for group, keys in dict(passengers=PEOPLE, economics=MONEY, congestion=CROWD).items():
        for value in (None, {}, [], 0, '', False):
            yield 'validate', (dict(base, **{group: value}), None)
        for key in keys:
            for value in (*ODD, *(LISTS if key != 'screening' else ('after_amenities', 'before_amenities'))):
                yield 'validate', (dict(base, **{group: {key: value}}), None)
    for name in (None, 5, '', '  ', ' 이름 ', '역' * 80, '역' * 81, []):
        yield 'validate', (dict(base, name=name), None)
    for count in (400, 401):
        yield 'validate', (dict(floor=dict(width_m=300, depth_m=300), facilities=[dict(id=f'Q{k}', kind='queue_post', x=0, y=0) for k in range(count)]), None)
    for x, y, heading in ((24.0, 0, 0), (22.0, 0, 0), (22.0, 0, 90), (0, 14.7, 0), (0, 14.7, 180), (0, 14.71, 0), (0, -14.7, 0), (22.0, 14.7, 0), (30, 0, 0)):
        yield 'check', (dict(small(), facilities=[dict(id='IN', kind='entrance', x=x, y=y, heading_deg=heading)]), ['G1'])
    for x in (4.0, 3.9999995, 3.999999, 3.99, 0):  # side by side, and only just not
        yield 'check', (dict(small(), facilities=[dict(id=name, kind='entrance', x=at, y=0, heading_deg=0.0) for name, at in (('A', 0), ('B', x))]), [])
    yield 'template', ([], '터미널')
    yield 'template', (['G1'], 5)
    yield 'template', (['G1', 'G1'], '')
    yield from storeys()


def storeys():
    """Storeys with something missing: no fit-out, no cores, a core nobody has a stand for, floors smaller and larger than allowed."""
    square = lambda half, other: [[-half, -other], [half, -other], [half, other], [-half, other]]
    core = dict(id='T1', boarding='B1', gate='G1', charger='C1', center_m=[5.0, 3.0], size_m=[3.6, 2.6], deck_height_m=2.8, landing_m=[4.0, 2.0], deck_exit_m=[8.0, 4.0])
    for outline in (square(20.0, 15.0), square(3.0, 2.0), square(170.0, 160.0), square(6.0, 5.0)):
        for cores in ([], [core], [dict(core, gate='G7')], [core, dict(core, id='T2', gate='G2', center_m=[0.0, 0.0])], [{k: v for k, v in core.items() if k != 'deck_exit_m'}]):
            for stands in (['G1'], ['G1', 'G2', 'G3'], []):
                given = dict(outline_m=outline, cores=cores)
                yield 'fit', dict(storey=given, stands=stands, points={'G1': (9.0, 9.0), 'G2': (900.0, 9000.0)})
                yield 'fit', dict(storey=dict(given, plan=None), stands=stands, points=None)


def small():
    return dict(name='시험', floor=dict(width_m=48.0, depth_m=30.0), facilities=[
        dict(id='IN', kind='entrance', x=0, y=-14.7, heading_deg=0), dict(id='K', kind='kiosk', x=4, y=2, heading_deg=0, service_s=[60, 20], servers=2),
        dict(id='R', kind='restroom', x=-10, y=2, heading_deg=0, standing=3), dict(id='S', kind='shop', x=-10, y=9, heading_deg=0),
        dict(id='G', kind='gate', x=10, y=9, heading_deg=180, stand='G1')])


def thing(rng, name):
    item = dict(id=name, kind=rng.choice(KINDS), x=round(rng.uniform(-24, 24), 2), y=round(rng.uniform(-15, 15), 2), heading_deg=rng.choice((0.0, 90.0, 180.0, 270.0, round(rng.uniform(0, 360), 1))))
    if item['kind'] == 'gate':
        item['stand'] = rng.choice((None, 'G1', 'G2'))
    return item


def moved(rng):
    from models import terminal_design
    if rng.random() < .4:
        return dict(small(), facilities=[thing(rng, f'T{k}') for k in range(rng.randrange(0, 30))])
    floor = terminal_design.template([f'G{k + 1}' for k in range(rng.randrange(1, 9))])
    for _ in range(rng.randrange(6)):
        item = rng.choice(floor['facilities'])
        item['x'], item['y'], item['heading_deg'] = round(item['x'] + rng.uniform(-4, 4), 2), round(item['y'] + rng.uniform(-4, 4), 2), round(rng.uniform(0, 360), 1)
    for _ in range(rng.randrange(4)):
        floor['facilities'].pop(rng.randrange(len(floor['facilities'])))
    return floor


def broken(rng):
    raw = copy.deepcopy(small())
    raw['passengers'], raw['economics'], raw['congestion'] = {}, {}, {}
    for _ in range(rng.choice((1, 2, 3))):
        what = rng.randrange(5)
        if what < 2:
            item = rng.choice(raw['facilities'])
            item[rng.choice(('id', 'x', 'y', 'heading_deg', 'service_s', 'servers', 'standing', 'stand'))] = rng.choice((*ODD, *LISTS))
        elif what == 2:
            raw['passengers'][rng.choice([key for key in PEOPLE if key != 'screening'])] = rng.choice((*ODD, *LISTS))
        elif what == 3:
            raw['economics'][rng.choice(MONEY)] = rng.choice(ODD)
        else:
            raw['congestion'][rng.choice(CROWD)] = rng.choice((*ODD, *LISTS))
    return raw


def storey(rng):
    """The storey of a random deck, of the studio or generated."""
    deck = dict(name='시험', latitude=37.5, longitude=127, pattern=rng.choice(PATTERNS), gates=rng.randrange(1, 21), heading_deg=rng.choice((0, 30, 270, rng.uniform(-360, 360))),
                vehicle_d_m=rng.choice((8, 12, 16, rng.uniform(4, 30))), platform_height_m=rng.choice((5.2, 20, 30)), fatos=[{'role': 'both'}] * rng.randrange(1, 5))
    return dict(deck=deck, drop=rng.choice((None, None, None, 0, 1, 3)), without=rng.choice((None, None, None, 'units', 'rest', 'lounges', 'board')),
                crowd=rng.choice((None, None, 0.0, 0.05, 0.2, 0.5, rng.random())))


def run(case):
    from models import terminal_design as module
    name, given = case
    if name == 'describe':
        return module.describe(), json.dumps(module.describe(), ensure_ascii=False)
    if name == 'constants':
        return module.KINDS, list(module.KINDS)
    if name == 'fit':
        if 'deck' not in given:
            return module.fit(given['storey'], given['stands'], '터미널', given['points'])
        from models import vertiport_layout
        layout = vertiport_layout.generate_layout(vertiport_layout.validate_definition(given['deck']))
        storey, stands = layout.get('terminal'), [gate['id'] for gate in layout['gates']]
        if not storey:
            return None
        if given.get('drop') is not None:  # a stand whose core went missing
            storey['cores'] = storey['cores'][given['drop']:]
        if given.get('without'):
            storey['plan'][given['without']] = [] if given['without'] != 'board' else None
        if given.get('crowd') is not None and storey['cores']:  # cores so close that a gate has to look for its place
            first = storey['cores'][0]['center_m']
            for core in storey['cores']:
                core['center_m'] = [round(a + (b - a) * given['crowd'], 3) for a, b in zip(first, core['center_m'])]
        fitted = module.fit(storey, stands, '맞춤', {gate['id']: tuple(gate['center_m']) for gate in layout['gates']})
        return fitted, module.check(fitted, stands), module.fit(storey, stands[:2])
    if name == 'places':
        item, index, spacing = given
        serves = 'service' in module.KINDS[item['kind']]
        return module.footprint(item), serves and (module.service_point(item), module.queue_slot(item, index), module.queue_slot(item, index, spacing))
    return getattr(module, name)(*given)
