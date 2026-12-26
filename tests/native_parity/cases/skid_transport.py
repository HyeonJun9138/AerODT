"""engine/simulation/skid_transport.py: the robots that carry aircraft on skids.

A case is a question about an aircraft, the bays of a deck, one empty run, or a whole transfer that is driven step by step, with
everything that can be read of it after each step. The decks are those of the layout generator in every pattern, and the same
ones changed: one-way taxiways, an outline, a platform too small for a robot, nothing around the stands.
"""
import itertools
import math

ASSETS = ('kp2a', 'kp2a', 'kp2a', 'kp2a_skid', 'volocity', 'projectairsim_airtaxi', 'joby_s4', '', None, 'KP2A')
LETTERS = 'ABCxyz0123456789-_ :여의도잠실éßΩ中𝄞😀🛩\U0010fffd\u07ff\u0800\uffff'
PATTERNS = ('row', 'column', 'double', 'flank', 'split', 'radial', 'court')


def cases(rng, count):
    # The same seed is the same row of cases for every count: a recording keeps only the first of them.
    decks = [deck(rng) for _ in range(12)]
    yield 'constants',
    for asset in ASSETS:
        yield 'variants', asset, [''.join(rng.choice(LETTERS) for _ in range(rng.randrange(9))) for _ in range(60)]
    for layout in decks:
        yield 'bays', 'VP', layout, (0., 0.)
    for gone in (('edges',), ('fatos',), ('edges', 'fatos'), ('nodes',), ('platform', 'fatos')):  # without a taxiway nobody asks for the pads
        yield 'bays', 'VP', {k: v for k, v in decks[0].items() if k not in gone}, (0., 0.)
    for index in itertools.count():
        if index % 60 == 59 and len(decks) < 72:
            decks.append(deck(rng))
            yield 'bays', 'VP', decks[-1], (0., 0.)
        kind = rng.random()
        if kind < .11:
            yield 'bays', 'VP', drawn(rng), (0., 0.)
        elif kind < .17:
            layout = changed(rng, rng.choice(decks))
            yield 'bays', rng.choice(('VP001', '여의도', '')), layout, rng.choice(((0., 0.), (0., 0.), (rng.uniform(-900., 900.), rng.uniform(-900., 900.))))
        elif kind < .3:
            yield 'run', *empty_run(rng)
        elif kind < .45:
            yield 'job', *homeless_job(rng, decks)
        else:
            yield 'job', *job(rng, decks)


# ---------------------------------------------------------------------------------------------------------- decks
def deck(rng):
    from models.vertiport_layout import generate_layout, validate_definition
    pattern = rng.choice(PATTERNS)
    pads = rng.choice((1, 2, 2, 3, 4))
    while True:
        try:
            layout = generate_layout(validate_definition(dict(
                name='V', latitude=37.5, longitude=127., heading_deg=rng.choice((0, 53., 90, 217.4, rng.uniform(0., 360.))), pattern=pattern,
                gates=rng.choice((1, 2, 3, 4, 6, 7, 8, 12, 13)), platform_height_m=20., vehicle_class=rng.choice(('small', 'medium', 'large')),
                fatos=[dict(role=('takeoff', 'landing', 'both')[i % 3]) for i in range(pads)])))
            break
        except ValueError:  # not every pattern takes every number of stands
            pads = 1
    kept = {k: layout[k] for k in ('frame', 'platform', 'gates', 'fatos', 'chargers', 'nodes', 'edges', 'dimensions')}
    kept['boarding_points'] = [{k: p[k] for k in ('id', 'gate', 'center_m')} for p in layout.get('boarding_points', ())]
    return kept


def changed(rng, layout):
    """Another deck made of this one. The lists and dicts of the original stay as they are."""
    layout = dict(layout)
    gone_with = rng.choice((('edges',), ('fatos',), ('gates',))) if rng.random() < .03 else ()
    whole = layout['platform']  # a change may take the platform away and the next one put an outline round it
    for _ in range(rng.choice((0, 1, 1, 2))):
        change = rng.randrange(18)
        if change == 0:
            layout['edges'] = [dict(e, direction=rng.choice(('forward', 'both'))) for e in layout['edges']]
        elif change == 1:
            layout['carrier_count'] = rng.choice((None, 1, 1, 2, 3, len(layout['gates']), 0, 99, True, 1.5, 'zwei'))
        elif change == 2:  # an outline, which the pocket beside a gate looks at too
            corners = whole.get('corners_m') or [[-40., -40.], [40., -40.], [40., 40.], [-40., 40.]]
            share = rng.choice((1., .9, .7, .4))
            layout['platform'] = dict(whole, outline_m=[[x * share, y * share] for x, y in corners])
        elif change == 3:
            layout['platform'] = rng.choice(({}, dict(corners_m=[]), dict(whole, corners_m=[[x * .55, y * .55] for x, y in whole.get('corners_m', ())])))
        elif change == 4:
            layout.pop('platform', None)
        elif change == 5:
            for name in ('chargers', 'boarding_points'):
                layout[name] = [dict(p, center_m=[p['center_m'][0] + rng.uniform(-9., 9.), p['center_m'][1] + rng.uniform(-9., 9.)]) for p in layout.get(name, ())]
        elif change == 6:
            layout.pop('chargers', None)
        elif change == 7:
            layout['gates'] = [{k: v for k, v in g.items() if k != 'radius_m'} for g in layout['gates']]
        elif change == 8 and layout['edges']:
            gone = rng.choice(layout['edges'])
            layout['edges'] = [e for e in layout['edges'] if e is not gone]
        elif change == 9:
            layout['gates'] = layout['gates'][:rng.choice((0, 1, 2, 5))]
        elif change == 10:
            layout['edges'] = [{k: v for k, v in e.items() if k != 'points_m'} for e in layout['edges']]
        elif change == 12:  # things in the way of a pocket
            layout['chargers'] = [*layout.get('chargers', ()), *(dict(id=f'X{i}', center_m=[rng.uniform(-60., 60.), rng.uniform(-60., 60.)],
                                                                    radius_m=rng.choice((1., 2.24, 8.))) for i in range(rng.choice((3, 12, 40))))]
        elif change == 13:
            layout['edges'] = [dict(e, **{'from': e['to'], 'to': e['from']}) if rng.random() < .5 else e for e in layout['edges']]
        elif change == 15 and layout['edges']:  # a stand on top of its junction: no direction to leave in
            at = {n['id']: n['position_m'] for n in layout['nodes']}
            link = rng.choice(layout['edges'])
            layout['nodes'] = [dict(n, position_m=at.get(link['to'], n['position_m'])) if n['id'] == link['from'] else n for n in layout['nodes']]
        elif change == 16:  # a stand and a pad without a taxiway, a stand without a node
            name = rng.choice(('gates', 'fatos'))
            layout[name] = [*layout[name], dict(id='LONELY', center_m=[rng.uniform(-60., 60.), rng.uniform(-60., 60.)], radius_m=7.)]
            if rng.random() < .8:
                layout['nodes'] = [*layout['nodes'], dict(id='LONELY', position_m=layout[name][-1]['center_m'])]
        elif change == 14:  # whole metres: distances that are equal
            for name in ('gates', 'fatos', 'chargers', 'boarding_points'):
                layout[name] = [dict(p, center_m=[round(v) for v in p['center_m']]) for p in layout.get(name, ())]
            layout['nodes'] = [dict(n, position_m=[round(v) for v in n['position_m']]) for n in layout['nodes']]
            layout['edges'] = [dict(e, points_m=[[round(v) for v in p] for p in e.get('points_m', ())]) for e in layout['edges']]
    for name in gone_with:
        layout.pop(name, None)
    return layout


def drawn(rng):
    """A deck nobody would build: a few stands on a crooked platform just large enough, so that its edge decides where a robot fits."""
    whole = rng.random() < .5  # metres without a fraction: equal distances, corners in line with a pocket
    def place(size):
        x, y = rng.uniform(-size, size), rng.uniform(-size, size)
        return [round(x), round(y)] if whole else [x, y]
    gates = [dict(id=f'G{i}', center_m=place(25.), radius_m=rng.choice((6., 7., 7.5))) for i in range(rng.choice((1, 1, 2, 4, 5)))]
    joins = [dict(id=f'J{i}', position_m=place(30.)) for i in range(len(gates))]
    pads = [dict(id=f'P{i}', center_m=place(45.), radius_m=8.) for i in range(rng.choice((0, 1, 2)))]
    return dict(platform={rng.choice(('outline_m', 'corners_m')): crooked(rng, whole)}, gates=gates, fatos=pads,
                chargers=[dict(id=f'C{i}', center_m=place(40.), radius_m=1.) for i in range(rng.choice((0, 0, 2, 5)))],
                nodes=[*(dict(id=g['id'], position_m=g['center_m']) for g in gates), *joins],
                edges=[{'from': g['id'], 'to': j['id'], 'points_m': [g['center_m'], j['position_m']]} for g, j in zip(gates, joins)])


def crooked(rng, whole, size=(14., 48.)):
    count = rng.randrange(3, 8)
    ring = []
    for i in range(count):
        angle, reach = math.tau * (i + rng.uniform(0., .8)) / count, rng.uniform(*size)
        ring.append([reach * math.cos(angle), reach * math.sin(angle)])
    return [[round(x), round(y)] for x, y in ring] if whole else ring


# ----------------------------------------------------------------------------------------------------------- runs
def empty_run(rng):
    def point(size=60.):
        return rng.uniform(-size, size), rng.uniform(-size, size)
    route = [point() for _ in range(rng.choice((1, 2, 2, 3, 5)))]
    if rng.random() < .3:
        route.insert(1, tuple(v + rng.choice((0., .004, .0099, .0101)) for v in route[0]))
    target = point()
    if rng.random() < .2:
        target = (route[-1][0] + rng.uniform(-9., 9.), route[-1][1] + rng.uniform(-9., 9.))
    heading, bay_heading = (rng.choice((0., 90., 180., 359.9999, rng.uniform(0., 360.), rng.uniform(-400., 800.))) for _ in range(2))
    speeds = rng.choice((None, None, (4., 1.75, 3.25), (rng.uniform(.5, 9.), rng.uniform(.3, 4.), 1.), (300., 1.2, 1.)))
    times = [-1., 0., .2, *(rng.uniform(0., 90.) for _ in range(6)), 1e9]
    return route, target, heading, bay_heading, rng.random() < .5, speeds, times, traffic(rng, route)


def traffic(rng, route):
    """Who else is on the deck: places near the way, and routes that cross it."""
    others = []
    for _ in range(rng.choice((0, 1, 2, 4))):
        n, e = rng.choice(route)
        path = [(n + rng.uniform(-25., 25.), e + rng.uniform(-25., 25.)) for _ in range(rng.choice((1, 1, 2, 3)))]
        length = sum(math.dist(a, b) for a, b in zip(path, path[1:]))
        start = rng.choice((0., rng.uniform(0., length)))
        others.append((rng.choice(('KADA:VP-K01', 'UAM0001', 'UAM0002', '잠실')), path, rng.choice((7., 5.5, 7., rng.uniform(0., 12.))),
                       start, rng.choice((length, rng.uniform(start, length))) if length else 0.))
    return others


# ------------------------------------------------------------------------------------------------------ transfers
def line_between(rng, layout, inbound):
    from models.flight_plan import taxi_path
    xy = {n['id']: (n['position_m'][1], n['position_m'][0]) for n in layout['nodes']}
    xy.update((p['id'], (p['center_m'][1], p['center_m'][0])) for p in (*layout['gates'], *layout['fatos']) if p['id'] not in xy)
    gate, pad = rng.choice(layout['gates'])['id'], rng.choice(layout['fatos'])['id']
    path = taxi_path(layout, pad, gate) if inbound else taxi_path(layout, gate, pad)
    if not path:
        return [xy[pad], xy[gate]] if inbound else [xy[gate], xy[pad]]
    return [xy[k] for k in path['nodes']]


def job(rng, decks):
    whole = rng.choice(decks)
    layout = changed(rng, whole) if rng.random() < .4 else whole
    if not (layout.get('gates') and layout.get('fatos') and layout.get('edges')):
        layout = whole
    inbound = rng.random() < .5
    origin = rng.choice(((0., 0.), (0., 0.), (rng.uniform(-900., 900.), 450.25)))
    line = [(origin[0] + n, origin[1] + e) for n, e in line_between(rng, layout, inbound)]
    if rng.random() < .3:
        line[0] = (line[0][0] + rng.uniform(-2., 2.), line[0][1] + rng.uniform(-2., 2.))
    if rng.random() < .2:
        line.insert(1, tuple(v + rng.choice((0., .005, .02)) for v in line[0]))
    if rng.random() < .02:
        line = line[:rng.choice((0, 1))]
    home = rng.randrange(4)  # the first, second ... robot of the deck, as far as it has so many
    return layout, line, inbound, heading_of(rng, line), origin, home, rng.random() < .5, rng.choice((None, None, (4., 1.75, 3.25))), steps(rng, line)


def homeless_job(rng, decks):
    if rng.random() < .3:
        layout = rng.choice(({}, changed(rng, rng.choice(decks))))
    else:
        layout = dict(changed(rng, rng.choice(decks)))
        layout['platform'] = dict(layout.get('platform') or {}, outline_m=[[-90., -90.], [90., -90.], [rng.uniform(40., 90.), 90.], [-90., 90.]])
        if rng.random() < .5:  # the pockets beside the stand lie on both sides of the edge
            layout['platform']['outline_m'] = crooked(rng, rng.random() < .5, (12., 80.))
    line = [(rng.uniform(-60., 60.), rng.uniform(-60., 60.)) for _ in range(rng.choice((2, 2, 3, 4)))]
    if rng.random() < .15:
        line[-1] = (line[0][0] + rng.choice((13.99, 14.01, 5., 0.)), line[0][1])
        line = [line[0], line[-1]]
    if rng.random() < .2:
        line = [(float(round(n)), float(round(e))) for n, e in line]
    return layout, line, rng.random() < .5, heading_of(rng, line), (0., 0.), None, rng.random() < .5, None, steps(rng, line)


def heading_of(rng, line):
    along = math.degrees(math.atan2(line[1][1]-line[0][1], line[1][0]-line[0][0])) if len(line) > 1 else 0.
    return rng.choice((along % 360, along % 360, (along + 180) % 360, along + 90, along - 90, rng.uniform(0., 360.)))


def steps(rng, line):
    """What the owner does, one after the other."""
    centre = line[0] if line else (0., 0.)
    at = [(centre[0] + rng.uniform(-3., 3.), centre[1] + rng.uniform(-3., 3.)), rng.uniform(-90., 400.), rng.choice((0., rng.uniform(0., 120.)))]
    script = []
    for _ in range(rng.choice((4, 9, 16))):
        what = rng.random()
        if what < .55:
            obstacles = [((centre[0] + rng.uniform(-60., 60.), centre[1] + rng.uniform(-60., 60.)), rng.choice((5.5, 7., rng.uniform(0., 9.))))
                         for _ in range(rng.choice((0, 0, 0, 1, 3)))]
            script.append(('advance', rng.choice((.2, 1., 3., 5., 8., rng.uniform(0., 40.), 1e3)), obstacles))
        elif what < .58 and line:  # left exactly at a point of the line: its last leg has no length
            script.append(('unload', rng.uniform(0., 360.), rng.choice(line)))
        elif what < .7:
            script.append(('unload', rng.uniform(0., 360.), rng.choice((None, None, (line[-1][0] + rng.uniform(-3., 3.), line[-1][1] + rng.uniform(-3., 3.)) if line else None))))
        elif what < .8:
            script.append(('phase', rng.choice(('lift', 'parked', 'clear', 'loaded', 'secured'))))
        elif what < .85:
            script.append(('elapsed', rng.uniform(0., 30.)))
        else:
            script.append(('blocked', traffic(rng, line or [(0., 0.)])))
        script.append(('look', *at))
    return script


# --------------------------------------------------------------------------------------------------- and the answers
def run(case):
    from engine.simulation import skid_transport as skid
    kind, *given = case
    if kind == 'constants':
        pace = lambda s: (s.empty_mps, s.dock_mps, s.loaded_mps)  # noqa: E731
        return (skid.LIFT_M, skid.GRIP_S, skid.LIFT_S, skid.CLEAR_M, skid.EMPTY_MPS, skid.CARRY_MPS, skid.EMPTY_RADIUS_M, pace(skid.MANUAL_SPEEDS),
                pace(skid.CarrierSpeeds()), pace(skid.CarrierSpeeds(1., loaded_mps=2.)), issubclass(skid.CarrierRouteUnavailable, ValueError))
    if kind == 'variants':
        return [skid.skid_variant(given[0], name) for name in given[1]]
    if kind == 'bays':
        port, layout, origin = given
        if origin == (0., 0.):
            return list(skid.carrier_bays(port, layout).items())  # as the engine asks: a port in its own frame
        return list(skid.carrier_bays(port, layout, origin).items())
    if kind == 'run':
        route, target, heading, bay_heading, returning, speeds, times, others = given
        way = skid.EmptyRun(route, target, heading, bay_heading, returning, **pace_of(skid, speeds))
        return seen_of(way), [(way.at(t), way.remaining(t)) for t in times], way.blocked_by(others_of(others))
    return drive(skid, *given)


def pace_of(skid, speeds):
    return {} if speeds is None else {'speeds': skid.CarrierSpeeds(*speeds)}


def others_of(others):
    from models.ground_routes import route_geometry
    return ((key, route_geometry(tuple(path)), radius, start, end) for key, path, radius, start, end in others)


def seen_of(way):
    return (way.path, way.marks, way.target, way.heading, way.bay_heading, way.returning, way.travel, way.dock, way.duration,
            way.corridor.points, way.corridor.distances)


def drive(skid, layout, line, inbound, heading, origin, home, board, speeds, script):
    if home is not None:
        homes = list(skid.carrier_bays('VP', layout, origin).items())
        if not homes:
            return 'no robot'
        key, home = homes[home % len(homes)]
    else:
        key = 'VP-1'
    job = skid.SkidTransfer(key, line, inbound, heading, layout, origin, home=home, board=board, **pace_of(skid, speeds))
    told = [(job.equipment, job.inbound, job.board, job.reverse, job.bay, job.bearing, list(job.line), job.distance, job.speeds.empty_mps, seen_of(job.run))]
    for what, *given in script:
        if what == 'advance':
            job.advance(*given)
        elif what == 'unload':
            job.unload(given[0], position=given[1])
            told.append((list(job.line), seen_of(job.run)))
        elif what == 'blocked':
            told.append(job.run.blocked_by(others_of(given[0])))
        elif what == 'look':
            told.append((job.phase, job.elapsed, job.duration, job.sample(*given), job.deck_position(*given)))
        else:
            setattr(job, what, given[0])
    told.append(job.sample(*script[-1][1:3]))
    return told
