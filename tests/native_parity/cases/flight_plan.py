"""models/flight_plan.py: a deck's taxiways, the air network, and one whole flight from the stand to the charger.

Real calls of a flown day: captured/flight_plan, {'world': {'records', 'network'}, 'calls': [(name, args, kwargs)]}. The decks and the
network are kept once there, a call names them: ('world', 'network'), ('world', ('layout', 'VP001')). Where they are, made questions are asked
about them too; what such a call takes from the module itself is named as well: ('way', start, goal), ('proposal', port, gate, pad).
"""
import copy
import math

STRICT_NUMBERS = True  # a plan is stored and hashed as JSON: 0 and 0.0 are two texts there

VISUALS = ('projectairsim_airtaxi', 'kp2a', 'kp2a_skid', 'joby_s4', 'amvlab_evtol', 'x_57', 'nasa_qsmr', 'nasa_quadrotor_rpm')
REAL = {}
MADE = []  # decks of the layout generator, made once: lounges, lifts and cabinets for the passengers


def cases(rng, count):
    stored = captured()
    if stored:
        REAL.update(stored['world'], ports={record['id']: record for record in stored['world']['records']})
        yield from (('real', *call) for call in stored['calls'])
    yield 'constants', ('SCHEMA_VERSION', 'HOVER_CAPTURE_M', 'ROUTE_CAPTURE_M', 'MAXIMUM_SEATS', 'DEFAULT_BATTERY_START_PCT', 'DEFAULT_CHARGE_TARGET_PCT',
                        'GATE_HOLD_SECONDS', 'STAGES', 'STAGE_IDS', 'AIRCRAFT', 'VISUAL_MODELS', 'MSL'), {}
    kinds = {capture: 4, distance: 5, place: 5, way: 14, joined: 16, graph: 3, air: 12, pads: 4, pad: 4, ground: 3, options: 3, asked: 5, flight: 27}
    if stored:
        kinds.update({real_flight: 25, real_deck: 25, real_network: 12})
    while True:
        yield rng.choices(list(kinds), list(kinds.values()))[0](rng)


# ------------------------------------------------------------------------------------------------------ the deck

def frame(rng):
    found = {'latitude': rng.choice((37.5, 37, -33.8688, 89.9999, round(rng.uniform(37.3, 37.7), 7))),
             'longitude': rng.choice((127., 127, -0.5, 179.99999, round(rng.uniform(126.7, 127.3), 7))),
             'altitude_m': rng.choice((None, 20.)), 'heading_deg': rng.choice((0., 0, None, rng.uniform(0., 360.)))}
    if rng.random() < .05:
        del found[rng.choice(('altitude_m', 'heading_deg'))]
    return found


def layout_of(rng):
    """A deck of stands, pads and junctions. On a grid many ways round are equally long; one deck in six has something odd."""
    gates, pads = [f'G{k + 1}' for k in range(rng.choice((1, 2, 3, 5, 11)))], [f'F{k + 1}' for k in range(rng.choice((1, 2, 2, 3)))]
    grid = rng.random() < .5
    nodes = [{'id': name, 'kind': kind, 'position_m': [rng.randrange(-3, 4) * 10., rng.randrange(-3, 4) * 10.] if grid else
              [round(rng.uniform(-70, 70), 3), round(rng.uniform(-70, 70), 3)]}
             for kind, names in (('gate', gates), ('fato', pads), ('junction', [f'J{k + 1}' for k in range(rng.randrange(0, 12))]))
             for name in names]
    if len(nodes) > 1 and rng.random() < .15:  # a step from one to the other
        nodes[-1]['position_m'] = [nodes[0]['position_m'][0] + .3, nodes[0]['position_m'][1]]
    if rng.random() < .5:
        rng.shuffle(nodes)
    edges = []

    def join(a, b):
        length = rng.choice((10., 20, 10, 30.)) if grid else round(math.dist(a['position_m'], b['position_m']), 3)
        if rng.random() < .03:
            length = rng.choice((0, .3, -5., None))
        edges.append({'id': f'E{len(edges) + 1}', 'from': a['id'], 'to': b['id'], 'kind': 'taxiway', 'length_m': length, 'width_m': 4.})
        if rng.random() < .15:
            edges[-1]['direction'] = rng.choice(('forward', 'forward', 'both', None))

    for index in range(1, len(nodes)):
        if rng.random() < .96:
            join(nodes[index], nodes[rng.randrange(index)])
    for _ in range(rng.randrange(0, 2 + len(nodes))):
        join(rng.choice(nodes), rng.choice(nodes))
    rng.shuffle(edges)
    layout = {'schema_version': 3, 'frame': frame(rng), 'platform': {'corners_m': [], 'height_m': rng.choice((20., 20, 4.5, 0, None))},
              'fatos': [{'id': name, 'role': rng.choice(('both', 'both', 'takeoff', 'landing')), 'center_m': [0., 0.]} for name in pads],
              'gates': [{'id': name, 'center_m': [1., 2.], 'radius_m': 9.6} for name in gates],
              'chargers': [{'id': f'C{k + 1}', 'gate': name} for k, name in enumerate(gates) if rng.random() < .85], 'nodes': nodes, 'edges': edges}
    odd = rng.randrange(6 * 16)
    if odd == 0:
        layout['edges'] = rng.choice((None, []))
    elif odd == 1:
        del layout[rng.choice(('edges', 'platform', 'chargers', 'gates'))]
    elif odd == 2:
        layout['nodes'] = rng.choice((None, []))
    elif odd == 3 and edges:
        rng.choice(edges).update(rng.choice(({'length_m': None}, {'length_m': 0}, {'length_m': -5.}, {'from': 'nowhere'}, {'to': None}, {'to': ''}, {'from': 7})))
    elif odd == 4 and edges:
        rng.choice(edges).pop(rng.choice(('from', 'to', 'length_m')))
    elif odd == 5:
        layout['frame'] = rng.choice(({}, None))
    elif odd == 6:
        nodes.append(dict(rng.choice(nodes), position_m=[5., 5.]))  # the second of one name counts
    elif odd == 7:
        rng.choice(layout['fatos']).pop('role')
    elif odd == 8:
        layout['platform'] = rng.choice((None, {}))
    elif odd == 9 and layout['chargers']:
        rng.choice(layout['chargers']).pop('gate')
    elif odd == 10:
        layout['fatos'] = []
    elif odd == 11:
        layout['gates'] = []
    elif odd == 12:
        rng.choice(nodes).pop('position_m')
    elif odd == 13:  # the first of two pads with one name says what it is for, the network's own choice does not
        layout['fatos'].insert(rng.randrange(len(pads) + 1), {'id': rng.choice(pads), 'role': rng.choice(('takeoff', 'landing', None)), 'center_m': [3., 0.]})
    elif odd == 14 and layout['chargers']:
        rng.choice(layout['chargers'])['gate'] = rng.choice((None, 5, gates[0]))
    elif odd == 15:
        rng.choice(nodes)['id'] = ''
    if rng.random() < .04:
        layout.pop(rng.choice(('platform', 'chargers')), None)
    return layout


def deck_of_generator(rng):
    from models.vertiport_layout import PATTERNS, generate_layout, validate_definition
    if not MADE:
        for pattern in PATTERNS:
            for gates, heading in ((1, 0), (2, 37.5), (4, -90)):
                definition = validate_definition({
                    'name': f'{pattern} {gates}', 'latitude': 37.5 + .01 * len(MADE), 'longitude': 127. - .013 * len(MADE), 'heading_deg': heading,
                    'gates': gates, 'pattern': pattern, 'platform_height_m': 20 + len(MADE), 'takeoff_height_m': 30 + len(MADE),
                    'fatos': [{'role': role} for role in (('takeoff', 'landing') if gates != 2 else ('both',))]})
                layout = generate_layout(definition)
                for part in ('terminal', 'lighting', 'barrier', 'name_area', 'dimensions', 'note'):  # nobody reads them here
                    layout.pop(part, None)
                MADE.append({**definition, 'layout': layout})
    return copy.deepcopy(rng.choice(MADE))


def names_in(rng, layout):
    names = [node['id'] for node in layout.get('nodes') or ()]
    return rng.choice(names) if names and rng.random() < .97 else rng.choice(('nowhere', None, 'G99'))


# ----------------------------------------------------------------------------------------------- small questions

def capture(rng):
    rise = rng.choice((0., 0, -30., 30., 25., 133.3, 134., .0005, .3, 12., rng.uniform(-50, 200)))
    limits = rng.choice(({}, {}, {'hover_m': 5.}, {'route_m': 60.}, {'hover_m': 1.2, 'route_m': 10.}))
    return 'waypoint_capture_m', (rng.random() < .7, rise), limits


def somewhere(rng):
    near = rng.choice((0., 1e-9, 1e-5, .01, 5.))
    return rng.choice((37.5, 0., 90., -89.9, 37.5 + rng.uniform(-near, near))), rng.choice((127., 180., -180., 127. + rng.uniform(-near, near)))


def distance(rng):
    a, b = somewhere(rng), somewhere(rng)
    return 'haversine_m', (rng.choice((a, list(a), (*a, 120.))), rng.choice((b, a, [*b, 3.]))), {}


def place(rng):
    given = frame(rng) if rng.random() < .97 else rng.choice(({}, {'latitude': 37.5}))
    metres = [rng.choice((0., 0, 12.5, 1e-9, rng.uniform(-400, 400))) for _ in range(2)]
    return '_local_to_global', (given, *metres), {}


def way(rng):
    layout = deck_of_generator(rng)['layout'] if rng.random() < .15 else layout_of(rng)
    start = names_in(rng, layout)
    return 'taxi_path', (layout, start, start if rng.random() < .04 else names_in(rng, layout)), {}


def graph(rng):
    return 'deck_graph', (layout_of(rng),), {}


def joined(rng):
    """Somewhere beside a taxiway, on it, at its end, or away from all of them."""
    layout = deck_of_generator(rng)['layout'] if rng.random() < .15 else layout_of(rng)
    centre, nodes = layout.get('frame') or {}, [node for node in layout.get('nodes') or () if 'position_m' in node]
    edges = [edge for edge in layout.get('edges') or () if edge.get('from') and edge.get('to')]
    places = {node['id']: node['position_m'] for node in nodes}
    east, north = (rng.uniform(-60, 60), rng.uniform(-60, 60))
    if nodes and rng.random() < .3:
        east, north = rng.choice(nodes)['position_m']
    elif edges and rng.random() < .95:
        edge = rng.choice(edges)
        a, b = places.get(edge['from'], (0., 0.)), places.get(edge['to'], (0., 0.))
        share = rng.choice((0., .5, 1., rng.uniform(-.05, 1.05)))
        east, north = (a[k] + (b[k] - a[k]) * share for k in (0, 1))
    aside = rng.choice((0., 0., 1e-4, .5, 2.4, 2.6, rng.uniform(2.49, 2.51)))
    angle = rng.uniform(0, 2 * math.pi)
    latitude, longitude = float(centre.get('latitude', 37.5)), float(centre.get('longitude', 127.))
    north, east = north + aside * math.sin(angle), east + aside * math.cos(angle)
    position = (latitude + north / 111320., longitude + east / (111320. * math.cos(math.radians(latitude))))
    if rng.random() < .3:
        position = tuple(round(value, 7) for value in position)
    limit = {} if rng.random() < .8 else {'max_join_m': rng.choice((0., 1., 25., 25))}
    return 'taxi_path_from_position', (layout, position, names_in(rng, layout)), limit


# ------------------------------------------------------------------------------------------------------- the air

def record_of(rng, identifier, generated):
    if generated:
        record = {**deck_of_generator(rng), 'id': identifier}
    else:
        record = {'id': identifier, 'name': rng.choice(('여의도', '봉천', "O'Hare", 'Deck "A"')), 'latitude': 37.5, 'longitude': 127, 'layout': layout_of(rng)}
        for holder in (record, record['layout']):
            for key in ('takeoff_height_m', 'landing_height_m'):
                if rng.random() < .6:
                    holder[key] = rng.choice((30., 45, 60.5, 33.337, 0))
    if rng.random() < .03:
        record.pop('name')
    return record


def network_of(rng, records):
    """Waypoints between the decks. Half of the drawings are symmetric about a meridian, so that both ways round are equally far."""
    even = rng.random() < .5
    nodes = []
    for index in range(rng.choice((0, 1, 2, 3, 4, 6, 9))):
        spot = (37.5 + rng.randrange(-3, 4) / 64, 127. + rng.randrange(-2, 3) / 64) if even else (rng.uniform(37.4, 37.6), rng.uniform(126.8, 127.2))
        nodes.append({'id': f'WP{index + 1}', 'name': rng.choice((f'지점 {index + 1}', '한강', '', None)), 'latitude': spot[0], 'longitude': spot[1],
                      'altitude_m': rng.choice((304.8, 457.2, 300, None, 0)), 'altitude_reference': rng.choice(('agl', 'agl', 'msl', None))})
        if rng.random() < .1:
            nodes[-1].pop(rng.choice(('name', 'altitude_m', 'altitude_reference')))
        if rng.random() < .05:
            nodes[-1].update(rng.choice(({'longitude': 127}, {'latitude': 37}, {'id': 'WP1'})))
    fatos = []
    for number, record in enumerate(records):
        for pad in (record.get('layout') or {}).get('fatos') or ():
            spot = (37.5 + (number * 2 - 1) / 16, 127.) if even else (rng.uniform(37.4, 37.6), rng.uniform(126.8, 127.2))
            fatos.append({'id': f'fato:{record["id"]}:{pad["id"]}', 'kind': 'fato', 'name': f'{record.get("name")} {pad["id"]}', 'vertiport': record['id'],
                          'fato': pad['id'], 'role': pad.get('role'), 'latitude': spot[0], 'longitude': spot[1], 'platform_height_m': 20.,
                          'takeoff_height_m': 30., 'landing_height_m': rng.choice((30., 55)), 'hover_m': rng.choice((30., 30., 45))})
            for key in ('takeoff_height_m', 'landing_height_m', 'hover_m', 'name'):
                if rng.random() < .2:
                    fatos[-1].pop(key)
            if rng.random() < .05:
                fatos[-1].update(rng.choice(({'latitude': 37}, {'longitude': 127})))
    links = []

    def link(start, end, segment):
        links.append({'id': f'L{len(links) + 1}', 'name': f'{start} → {end}', 'from': start, 'to': end, 'segment': segment,
                      'width_m': rng.choice((None, 300., 150, 0))})
        if rng.random() < .1:
            links[-1]['direction'] = rng.choice(('forward', 'forward', 'both', None))
        if rng.random() < .08:
            links[-1].update(rng.choice(({'problem': 'invalid'}, {'problem': ''}, {'segment': 'f'}, {'segment': None}, {'segment': ''}, {'segment': 'c'},
                                         {'segment': 7}, {'from': 'gone'}, {'to': None}, {'from': 3}, {'id': 7}, {'id': None})))
        if rng.random() < .02:
            links[-1].pop(rng.choice(('from', 'to', 'segment', 'width_m')))

    points = [node['id'] for node in nodes]
    for a, b in zip(points, points[1:]):
        if rng.random() < .9:
            link(*((a, b) if rng.random() < .6 else (b, a)), 'F')
    for _ in range(rng.randrange(0, 2 + len(points))):
        if points:
            link(rng.choice(points), rng.choice(points), rng.choice(('F', 'F', 'F', 'C', 'G', 'D')))
    for pad in fatos:
        if points and rng.random() < .85:
            link(pad['id'], rng.choice(points), 'C')
        if points and rng.random() < .85:
            link(rng.choice(points), pad['id'], 'G')
        if rng.random() < .15:
            link(*rng.choice(((pad['id'], rng.choice(points or ['gone'])), (rng.choice(points or ['gone']), pad['id']), (pad['id'], rng.choice(fatos)['id']))),
                 rng.choice(('F', 'F', 'C')))
    rng.shuffle(links)
    network = {'nodes': nodes, 'fatos': fatos, 'links': links}
    odd = rng.randrange(60)
    if odd < 3:
        network.pop(('nodes', 'fatos', 'links')[odd])
    elif odd < 6:
        network[('nodes', 'fatos', 'links')[odd - 3]] = None
    return network


def world(rng, count=None, generated=.4):
    generated = rng.random() < generated
    records = [record_of(rng, f'VP{index + 1}', generated) for index in range(count or rng.choice((2, 2, 3)))]
    return records, network_of(rng, records)


def endpoint(rng, network):
    names = [item['id'] for part in ('fatos', 'nodes') for item in network.get(part) or ()]
    return rng.choice(names) if names and rng.random() < .97 else 'gone'


def air(rng):
    records, network = world(rng, 2, 0)
    pads = [pad['id'] for pad in network.get('fatos') or ()]
    ends = (rng.choice(pads), rng.choice(pads)) if pads and rng.random() < .6 else (endpoint(rng, network), endpoint(rng, network))
    return 'air_path', (network if rng.random() < .98 else None, *ends), {}


def pads(rng):
    _, network = world(rng, 2, 0)
    if rng.random() < .1:
        network = rng.choice((None, {}, {'links': None}))
    return 'linked_fatos', (network, rng.choice(('VP1', 'VP2', 'VP')), rng.choice(('takeoff', 'landing', 'both'))), {}


def pad(rng):
    layout = layout_of(rng)
    names = ('F1', 'F2', 'F3')
    return '_fato_for', (layout, rng.choice(('takeoff', 'landing'))), {
        'wanted': rng.choice((None, None, *names)), 'connected': rng.choice((None, set(), {rng.choice(names)}, set(names[1:])))}


# ------------------------------------------------------------------------------------------------------ the plan

def ground(rng):
    """One taxi leg by itself, as tests and the tools make it."""
    if rng.random() < .3:
        layout = deck_of_generator(rng)['layout']
        points = [(37.5 + node['position_m'][0] * 1e-5, 127. + node['position_m'][1] * 1e-5) for node in rng.sample(layout['nodes'], 3)]
        taxi = {'nodes': ['G1', 'J1', 'F1'], 'points': points, 'distance_m': 12.3456}
    else:
        taxi = proposal(rng, None, 'G1', 'F1')
        taxi['nodes'] = taxi['nodes'] or []
        taxi.setdefault('distance_m', 12.5)  # every way has its length
    if rng.random() < .2:
        taxi['points'] = taxi['points'][:1] * rng.choice((0, 1, 2))  # nowhere to go
    speed = rng.choice(((), (), (None,), (0.,), (3.5,), (rng.uniform(.5, 12.),)))
    stage, datum, aircraft = rng.choice(('gate_out', 'gate_in', 'charge')), rng.choice(('deck:VP1', 'agl')), {'taxi_speed_mps': rng.choice((4., 2.25))}
    return '_ground_leg', (stage, 'G1 → F1', taxi, datum, aircraft, *speed), {}


def options(rng):
    records, network = world(rng)
    if rng.random() < .2:
        records.append(rng.choice(({'id': None, 'layout': {}}, {'id': '', 'layout': {}}, {'id': 'VP9'}, dict(records[0]), dict(records[0], id=''),
                                   dict(records[0], id=None))))
    return 'plan_options', (records if rng.random() < .97 else None, network if rng.random() < .97 else None), {}


def asked(rng):
    ports = [{'id': name, 'name': name, 'gates': ['G1']} for name in ('VP1', 'VP2')]
    raw = {'from_vertiport': rng.choice(('VP1', 'VP1', 'VP1', ' VP1 ', 'VP9', None, '')), 'to_vertiport': rng.choice(('VP2', 'VP2', 'VP2', 'VP1', 'VP9', 3))}
    for key, values in {'visual_asset_id': (None, '', 'gone', *VISUALS), 'from_gate': (None, 'G1', ' G2 ', '', 0), 'to_gate': ('G2', None),
                        'seat_capacity': (None, 4, '6', 0, 21, 'x', 4.9, True), 'passengers': (0, 1, 2, '2', 9, None, -1, 2.7, '셋', []),
                        'battery_start_pct': (100, 95.5, '80', 140, None, -1, 'x', float('nan')), 'charge_target_pct': (80, 100.),
                        'flight_weather': (None, 5, {'version': 1}, {'version': 1, 'temperature_c': 25, 'pressure_hpa': 1013.25, 'wind_north_mps': 2,
                                                                     'wind_east_mps': 0, 'rain_mm_h': 10, 'snow_water_mm_h': 0}),
                        'unknown': (1,)}.items():
        if rng.random() < .35:
            raw[key] = rng.choice(values)
    electric = {} if rng.random() < .9 else {'electric': {'id': 'lab_1', 'name': 'Lab', 'passenger_capacity': rng.choice((0, 3))}}
    return 'validate_request', (raw if rng.random() < .97 else rng.choice((None, [], 'plan')), {'vertiports': ports, 'defaults': {'passengers': 2}}), electric


def supplied(rng, start, end, network):
    """A way a schedule named, as scheduled_route.resolve gives it."""
    middle = [f'WP{k + 1}' for k in range(rng.choice((0, 1, 1, 2, 3)))]
    nodes = [start, *middle, end]
    points = [(rng.uniform(37.4, 37.6), rng.uniform(126.8, 127.2)) for _ in nodes]
    ground = [{'altitude_m': rng.choice((30., 304.8, 300, 457.2)), 'datum': rng.choice(('agl', 'msl', 'deck:VP1')), 'kind': 'node', 'name': f'지점 {k}'}
              for k in range(len(nodes))]
    links = [{'from': a, 'to': b, 'segment': 'C' if k == 0 else 'G' if k == len(nodes) - 2 else 'F', 'width_m': 300., 'source': 'supplied-flight-plan',
              'network_link': None} for k, (a, b) in enumerate(zip(nodes, nodes[1:]))]
    if rng.random() < .1:
        nodes[rng.choice((0, -1))] = 'fato:VP1:F9'
    if rng.random() < .15:
        rng.choice(links)['segment'] = rng.choice(('c', 'g', 'F', 'D', '', None, 7))
    elif rng.random() < .03:
        rng.choice(links).pop('segment')
    elif rng.random() < .05:
        links = links[:-1] if rng.random() < .5 else [*links, dict(rng.choice(links))]
    return {'nodes': nodes, 'points': points, 'ground': ground, 'links': links, 'distance_m': 1000., 'supplied': True, 'direct': False,
            'provisional_waypoints': []}


def proposal(rng, record, gate, pad):
    """What a vertiport's ground control proposes for the way out."""
    nodes = [gate, 'J1', pad]
    if rng.random() < .12:
        nodes = rng.choice(([], [gate], ['J1', pad], [pad, gate], None))
    points = [(37.5 + rng.uniform(-4e-4, 4e-4), 127. + rng.uniform(-4e-4, 4e-4)) for _ in range(rng.choice((2, 3, 4, 6)))]
    found = {'route_id': 'VP1-G1-F1-1', 'rank': rng.choice((0, 1)), 'nodes': nodes, 'points': points, 'distance_m': rng.uniform(10, 200),
             'clear_distance_m': rng.uniform(0, 100), 'blocked_by': rng.choice(([], ['UAM0001', 'UAM0002']))}
    for key in ('route_id', 'rank', 'clear_distance_m', 'blocked_by'):
        if rng.random() < .1:
            found.pop(key)
    if rng.random() < .05:
        found.pop('distance_m')
    return found


def flight(rng):
    records, network = world(rng, generated=.45)
    start, end = rng.sample([record['id'] for record in records], 2)
    by_id = {record['id']: record for record in records}

    def some(record, part):
        names = [item['id'] for item in (record.get('layout') or {}).get(part) or ()]
        return rng.choice((None, None, *names, 'X9')) if rng.random() < .97 or not names else names[0]

    request = {'from_vertiport': start, 'to_vertiport': end, 'passengers': rng.choice((0, 0, 1, 2, 3, 6)),
               'battery_start_pct': rng.choice((100., 100, 95.5, 87.654321, 12, 0, '80')),
               'charge_target_pct': rng.choice((100., 80, 5., 100, '80', rng.uniform(60., 100.)))}
    for key, value in {'from_gate': some(by_id[start], 'gates'), 'to_gate': some(by_id[end], 'gates'), 'seat_capacity': rng.choice((2, 4, 6)),
                       'visual_asset_id': rng.choice((*VISUALS, None)), 'extra': {'kept': [1, 2.]}}.items():
        if rng.random() < .6:
            request[key] = value
    if rng.random() < .35:
        request.update(from_fato=rng.choice(('F1', 'F1', 'F2', None, 'F9')), to_fato=rng.choice(('F1', 'F2', 'F2', None, 'F9')))
    odd = rng.randrange(120)
    if odd < 5:
        request.pop(('from_vertiport', 'to_vertiport', 'passengers', 'battery_start_pct', 'charge_target_pct')[odd])
    elif odd < 9:
        request.update((dict(from_vertiport='VP9'), dict(to_vertiport='VP9'), dict(visual_asset_id='gone'), dict(to_vertiport=start))[odd - 5])
    elif odd in (9, 10):
        by_id[(start, end)[odd - 9]].pop('layout')
    elif odd in (11, 12):  # the last of two with one name counts
        records.insert(rng.randrange(len(records) + 1), dict(rng.choice(records), id=rng.choice((start, end)), name='twice'))
    elif odd == 13:
        records.append(rng.choice(({'id': None}, {'id': ''}, {'id': 5}, {'name': 'nameless'})))
    elif odd == 14:
        records = rng.choice((None, [], tuple(records)))
    elif odd == 15:
        network = rng.choice((None, {}))
        if rng.random() < .6:  # with both pads named, nothing misses the network before the way through it is asked for
            request.update(from_gate='G1', to_gate='G1', from_fato='F1', to_fato='F1')
    named = {}
    if rng.random() < .3:
        pads_of = {name: [pad['id'] for pad in (by_id[name].get('layout') or {}).get('fatos') or ()] or ['F1'] for name in (start, end)}
        ends = [f'fato:{name}:{request.get(key) or rng.choice(pads_of[name])}' for name, key in ((start, 'from_fato'), (end, 'to_fato'))]
        named['supplied_air_path'] = supplied(rng, *ends, network)
    if rng.random() < .3:
        named['profile'] = rng.choice((None, {}, 'fast', {'cruise_kt': 100}, {'cruise_kt': 160., 'taxi_out_kt': 4, 'taxi_in_kt': 2.},
                                       {'vertical_speed_fpm': 300, 'landing_vertical_fpm': 700., 'stall_kt': 60}, {'cruise_kt': 41., 'stall_kt': 100.},
                                       {'cruise_kt': 1.}, {'gone': 1}, {'cruise_kt': 'x'}))
    if rng.random() < .25:
        layout = by_id[start].get('layout') or {}
        first = [item['id'] for item in layout.get('gates') or ()] or ['G1']
        wanted = request.get('from_gate')
        usable = [item['id'] for item in layout.get('fatos') or () if item.get('role') in ('takeoff', 'both')] or ['F1']
        named['departure_taxi'] = proposal(rng, by_id[start], wanted if wanted in first else first[0], request.get('from_fato') or usable[0])
    if rng.random() < .04:
        named.update(design={'name': 'Lab', 'airframe': 'quad', 'cruise_mps': rng.choice((20., 60., 95.)), 'battery_kwh': rng.choice((40., 500., 0.))},
                     electric={'id': 'lab_1', 'name': 'Lab 1', 'flight_model': {'id': 'lab', 'mass_kg': 900.}, 'passenger_capacity': 3})
    return 'build_plan', (request, records, network), named


# ------------------------------------------------------------------------------------ made questions about real decks

def wired(use):
    """The real pads that a link leaves (takeoff) or arrives at (landing), by their deck."""
    if use not in REAL:
        found = REAL.setdefault(use, {})
        for link in REAL['network']['links']:
            part, *place = link['from' if use == 'takeoff' else 'to'].split(':')
            if part == 'fato':
                found.setdefault(place[0], set()).add(place[1])
        REAL[use] = {port: sorted(pads) for port, pads in sorted(found.items())}
    return REAL[use]


def real_flight(rng):
    start, end = rng.choice(list(wired('takeoff'))), rng.choice(list(wired('landing')))
    gates = [[gate['id'] for gate in REAL['ports'][port]['layout']['gates']] for port in (start, end)]
    request = {'from_vertiport': start, 'to_vertiport': end, 'from_gate': rng.choice((None, *gates[0])), 'to_gate': rng.choice((None, *gates[1])),
               'visual_asset_id': rng.choice(VISUALS), 'seat_capacity': rng.choice((2, 4, 6, 20)), 'passengers': rng.choice((0, 1, 2, 3, 4, 5, 6, 9, 20)),
               'battery_start_pct': rng.choice((100., rng.uniform(5., 100.))), 'charge_target_pct': rng.choice((100., 80., rng.uniform(0., 100.)))}
    named = {'profile': rng.choice((None, None, {'cruise_kt': 95.}, {'taxi_out_kt': 6., 'taxi_in_kt': 1.5}, {'vertical_speed_fpm': 700.}))}
    if rng.random() < .85:
        request.update(from_fato=rng.choice(wired('takeoff')[start]), to_fato=rng.choice(wired('landing')[end]))
        ends = [f'fato:{port}:{request[key]}' for port, key in ((start, 'from_fato'), (end, 'to_fato'))]
        if rng.random() < .3 and start != end:
            named['supplied_air_path'] = ('way', *ends)
        if rng.random() < .5 and request['from_gate']:
            named['departure_taxi'] = ('proposal', start, request['from_gate'], request['from_fato'])
    return 'real', 'build_plan', (request, ('world', 'records'), ('world', 'network')), named


def real_deck(rng):
    port = rng.choice(list(REAL['ports']))
    layout = REAL['ports'][port]['layout']
    nodes = {node['id']: node['position_m'] for node in layout['nodes']}
    named = ('world', ('layout', port))
    if rng.random() < .4:
        return 'real', 'taxi_path', (named, rng.choice(list(nodes)), rng.choice(list(nodes))), {}
    edge = rng.choice(layout['edges'])
    a, b, share = nodes[edge['from']], nodes[edge['to']], rng.choice((0., 1., .5, rng.random()))
    east, north = (a[k] + (b[k] - a[k]) * share + rng.choice((0., rng.uniform(-2., 2.), rng.uniform(-3., 3.))) for k in (0, 1))
    latitude, longitude = layout['frame']['latitude'], layout['frame']['longitude']
    position = (latitude + north / 111320., longitude + east / (111320. * math.cos(math.radians(latitude))))
    if rng.random() < .3:
        position = tuple(round(value, 7) for value in position)
    return 'real', 'taxi_path_from_position', (named, position, rng.choice(layout['gates'])['id']), {}


def real_network(rng):
    start, end = rng.choice(list(wired('takeoff'))), rng.choice(list(wired('landing')))
    network, asked = ('world', 'network'), rng.random()
    if asked < .6:
        ends = [f'fato:{start}:{rng.choice(wired("takeoff")[start])}', f'fato:{end}:{rng.choice(wired("landing")[end])}']
        if rng.random() < .2:
            ends[rng.randrange(2)] = rng.choice(REAL['network']['nodes'])['id']
        return 'real', 'air_path', (network, *ends), {}
    if asked < .8:
        return 'real', 'linked_fatos', (network, start, rng.choice(('takeoff', 'landing'))), {}
    if asked < .82:
        return 'real', 'plan_options', (('world', 'records'), network), {}
    (a, b) = (rng.choice(REAL['network'][rng.choice(('nodes', 'fatos'))]) for _ in range(2))
    return 'real', 'haversine_m', ((a['latitude'], a['longitude']), (b['latitude'], b['longitude'])), {}


# ------------------------------------------------------------------------------------------------------- the call

def placed(value):
    from models import flight_plan
    if type(value) is tuple and len(value) == 3 and value[0] == 'way':
        return flight_plan.air_path(REAL['network'], *value[1:])
    if type(value) is tuple and len(value) == 4 and value[0] == 'proposal':
        found = flight_plan.taxi_path(REAL['ports'][value[1]]['layout'], *value[2:])
        return found and {'route_id': ':'.join(value), 'rank': 1, **found, 'clear_distance_m': found['distance_m'] / 2, 'blocked_by': ['UAM001']}
    if type(value) is tuple and len(value) == 2 and value[0] == 'world':
        if type(value[1]) is str:
            return REAL[value[1]]
        part, port = value[1]
        record = REAL['ports'][port]
        return record if part == 'record' else record['layout'] if part == 'layout' else record['layout']['frame']
    return rebuild(value)


def run(case):
    from models import flight_plan
    if case[0] == 'real':
        _, name, given, named = case
        given, named = [placed(value) for value in given], {key: placed(value) for key, value in named.items()}
    else:
        name, given, named = case
    if name == 'constants':
        return [getattr(flight_plan, constant) for constant in given]
    if name == 'waypoint_capture_m':
        return float(flight_plan.waypoint_capture_m(*given, **named))
    if named.get('design'):  # the Flight Lab's own figures are not the matter here
        from models.packages.electric_lab import design
        named, before = dict(named), design.report
        design.report = lambda given: {'hover_kw': 180. + given['battery_kwh'], 'cruise_kw': 77.7}
        try:
            return flight_plan.build_plan(*given, **named)
        finally:
            design.report = before
    return getattr(flight_plan, name)(*given, **named)
