"""engine/simulation/terminal_flow.py: passengers of made-up schedules through floors of the program and floors with something missing."""
import json
import math

KINDS = ('entrance', 'exit', 'kiosk', 'id_check', 'security_lane', 'cafe_counter', 'table_set', 'shop', 'restroom', 'lounge_seats', 'sofa', 'gate')
PATTERNS = ('row', 'column', 'double', 'flank', 'split', 'radial', 'court')


def cases(rng, count):
    yield 'constants', None
    yield from special(rng)
    for number, definition in enumerate(captured('vertiport_layout')):
        if number % 9 == 0:
            yield 'installed', (definition, schedule(rng, 3), operations(rng), dict(replications=1, seed=number + 1))
    while True:
        what = rng.random()
        if what < .10:
            yield 'floor', (terminal(rng), [(place(rng), place(rng)) for _ in range(6)])
        elif what < .15:
            floor = hall(rng)
            yield 'floor', (floor, [(place(rng), (rng.uniform(-60, 60), rng.uniform(-45, 45))) for _ in range(4)])
        elif what < .17:
            yield 'simulate', (hall(rng), schedule(rng, 3), operations(rng), dict(replications=1, seed=rng.randrange(1, 2**31)))
        else:
            yield 'simulate', (terminal(rng), schedule(rng, rng.randrange(0, 9)), operations(rng), options(rng))


def special(rng):
    from models import terminal_design
    small = terminal_design.template(['G1', 'G2', 'G3', 'G4', 'G5'])
    flights, work = schedule(rng, 6), dict(turnaround=[dict(id='deboard', seconds=100), dict(id='charge', seconds=600.0), dict(id='board', seconds=150)], seats=4, load_factor=0.75)
    # Everything of one kind missing, and everything but one kind.
    for kind in KINDS:
        yield 'simulate', (dict(small, facilities=[item for item in small['facilities'] if item['kind'] != kind]), flights, work, dict(replications=2, seed=5))
    yield 'simulate', (dict(small, facilities=[]), flights, work, dict(replications=2))
    yield 'simulate', (dict(small, facilities=[item for item in small['facilities'] if item['kind'] not in ('entrance', 'exit', 'gate', 'lounge_seats', 'sofa')]), flights, work, dict(replications=2))
    # A kiosk that is walled in, a seat under a wall, an entrance with nothing open beside it.
    wall = [dict(id=f'W{k}', kind='restroom', x=-20.0 + dx, y=-8.0 + dy, heading_deg=turn, servers=1, standing=0) for k, (dx, dy, turn) in enumerate(((0, 4.4, 0.0), (0, -4.4, 0.0), (4.4, 0, 90.0), (-3.5, 0, 90.0)))]
    yield 'simulate', (dict(small, facilities=[*small['facilities'], *wall]), flights, work, dict(replications=2, seed=9))
    yield 'floor', (dict(small, facilities=[*small['facilities'], *wall]), [((-20.0, -8.0), (10.0, 0.0)), ((10.0, 0.0), (-20.0, -8.0)), ((-20.0, -8.0), (-20.0, -8.0))])
    heap = [dict(id=f'H{k}', kind='security_lane', x=(k % 16) * 1.5 - 11, y=(k // 16) * 4.0 - 8, heading_deg=0.0, servers=1, service_s=[9.0, 1.0]) for k in range(80)]
    yield 'floor', (dict(small, facilities=heap), [((0.0, 0.0), (20.0, 14.0)), ((20.0, 14.0), (0.0, 0.0)), ((-40.0, -40.0), (40.0, 40.0)), ((-24.4, 0.0), (-24.6, 3.0))])
    # No open floor within reach of the counter or the gate: people without a seat stand where they are served.
    for kind in ('cafe_counter', 'gate'):
        walled = [dict(item, x=0.0, y=0.0) for item in small['facilities'] if item['kind'] in ('entrance', kind)]
        walled += [dict(id=f'W{k}', kind='restroom', x=(k % 9) * 1.5 - 6, y=(k // 9) * 1.5 - 6, heading_deg=0.0, servers=1, standing=0) for k in range(81)]
        yield 'simulate', (dict(small, facilities=walled, passengers=dict(small['passengers'], fnb_share=1.0, restroom_share=0.0, shop_share=0.0)), flights, work, dict(replications=2, seed=4))
    # Two targets a centimetre apart: whoever asks first decides the field of both.
    yield 'floor', (small, [((3.0, 3.0), (1.0049, 0.0)), ((3.0, 3.0), (0.9951, 0.0)), ((-9.0, 3.0), (0.9951, 0.0)), ((-9.0, 3.0), (1.0049, -0.0))])
    busy = dict(small['passengers'], arrive_before_min=[12.0, 0.0], fnb_min=[4.0, 0.0], shop_share=1.0, shop_min=[2.0, 0.0], restroom_share=1.0, restroom_min=[1.0, 0.0], kiosk_share=1.0,
                arrival_restroom_share=1.0)
    for order in ('after_amenities', 'before_amenities'):
        for call in (1.0, 10.0):
            yield 'simulate', (dict(small, passengers=dict(busy, screening=order, boarding_call_min=call, deck_walk_s=600.0)), flights, dict(work, seats=9, load_factor=1.0), dict(replications=2, seed=3))
    still = [dict(item, service_s=[30.0, 0.0]) if 'service_s' in item else item for item in small['facilities']]
    yield 'simulate', (dict(small, facilities=still, passengers=dict(busy, fnb_share=0.0)), flights, dict(work, load_factor=1.0), dict(replications=3, seed=2**31))
    # So slow at the lanes, or at the gate, that people miss their flight; and only just catch it.
    for kind, slow in (('security_lane', 900.0), ('security_lane', 200.0), ('id_check', 400.0), ('gate', 700.0), ('gate', 120.0)):
        late = [dict(item, service_s=[slow, 0.0], servers=1) if item['kind'] == kind else item for item in small['facilities']]
        yield 'simulate', (dict(small, facilities=late, passengers=dict(small['passengers'], arrive_before_min=[6.0, 0.0], screening='before_amenities')), flights, dict(work, load_factor=1.0), dict(replications=2, seed=6))
    # Less and less time before the call: who still stops for a coffee, and for how long, depends on the queues at the lanes.
    for early in (2.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0):
        hurried = dict(busy, arrive_before_min=[early, 0.0], boarding_call_min=2.0, deck_walk_s=30.0, screening='after_amenities')
        yield 'simulate', (dict(small, passengers=hurried), flights, dict(work, seats=9, load_factor=1.0), dict(replications=2, seed=7))
    # Served faster than anybody is: the shortest times of the counters and the lanes hold.
    quick = [dict(item, service_s=[0.5, 0.0]) if 'service_s' in item else item for item in small['facilities']]
    yield 'simulate', (dict(small, facilities=quick, passengers=busy), flights, dict(work, load_factor=1.0), dict(replications=2, seed=7))
    for window in ((0.0, 30.0), (0.0, 59.0), (0.0, 60.0), (0.0, 7261.5), (1800.0, 5400), (0, 0), (0.0, 1e5)):
        yield 'simulate', (small, flights, work, dict(replications=2, window=window))
    for bin_s in (10.0, 900.0, 77.7):
        yield 'simulate', (dict(small, congestion=dict(small['congestion'], bin_s=bin_s, weights=[1.0, 0.0, 0.0])), flights, work, dict(replications=2, window=(0.0, 7200.0)))
    for given in ([], [dict(flights[0], ready_s=None)], [dict(flights[0], at_stand_s=None)], [dict(flights[0], ready_s=9000)], [dict(aircraft='A', stand='G9', ready_s=4000, at_stand_s=0)],
                  [dict(flights[0], initial=True)], [dict(flights[0], landing_s=None)], [flights[0], flights[0]]):
        yield 'simulate', (small, given, work, dict(replications=2))
    for replications in (0, -3, 1, 51):
        yield 'simulate', (small, flights[:1], work, dict(replications=replications))
    for less in (dict(seats=0), dict(load_factor=0.0), dict(turnaround=[]), dict(departure_hold_s=300)):
        yield 'simulate', (small, flights, dict(work, **less), dict(replications=2))
    # A record nobody validated: the service time is missing, for the guess of the time still needed and for whoever is served.
    untimed = lambda kind: [{k: v for k, v in item.items() if k != 'service_s' or item['kind'] != kind} for item in small['facilities']]
    for kind in ('kiosk', 'id_check', 'security_lane', 'cafe_counter', 'shop', 'gate'):
        for habits in (busy, dict(busy, screening='before_amenities')):
            yield 'simulate', (dict(small, facilities=untimed(kind), passengers=habits), flights, work, dict(replications=2, seed=8))
    money = dict(small['economics'], fnb_spend=1234.5, shop_buy_share=1.0, staff_per_hour=333.3, satisfied_wait_min=0.0)
    yield 'simulate', (dict(small, economics=money, passengers=dict(busy, kiosk_share=0.5)), flights, dict(work, seats=9), dict(replications=2))


def hall(rng):
    """A floor on both sides of 8,000 m2, where the grid becomes coarser, with its facilities turned and spread, some through the wall."""
    floor = terminal(rng)
    width, depth = rng.choice(((100.0, 80.0), (100.0, 80.01), (120.0, 90.0), (round(rng.uniform(60, 160), 2), round(rng.uniform(60, 120), 2))))
    floor['floor'] = dict(floor['floor'], width_m=width, depth_m=depth)
    for item in floor['facilities']:
        if rng.random() < .6:
            item['x'], item['y'] = round(rng.uniform(-width / 2, width / 2), 2), round(rng.uniform(-depth / 2, depth / 2), 2)
            item['heading_deg'] = rng.choice((0.0, 90.0, round(rng.uniform(0, 360), 1)))
    return floor


def place(rng):
    return rng.uniform(-30, 30), rng.uniform(-17, 17)


def schedule(rng, count):
    flights = []
    for number in range(count):
        at_stand = rng.choice((float(rng.randrange(0, 7200, 60)), rng.uniform(0, 7200)))
        flights.append(dict(aircraft=f'UAM{rng.randrange(1, 7)}', stand=f'G{rng.randrange(1, 6)}', at_stand_s=at_stand, ready_s=at_stand + rng.choice((600.0, 900, rng.uniform(300, 2000))),
                            landing_s=max(0.0, at_stand - 90.0), initial=rng.random() < .25))
        if rng.random() < .08:
            flights[-1][rng.choice(('at_stand_s', 'ready_s', 'landing_s'))] = None
    return flights


def operations(rng):
    return dict(turnaround=[dict(id='deboard', seconds=rng.choice((120.0, 90))), dict(id='board', seconds=rng.choice((180.0, 240, rng.uniform(60, 300))))], seats=rng.choice((2, 4, 6)),
                load_factor=rng.choice((1.0, 0.7, rng.random())), departure_hold_s=rng.choice((0.0, 60.0)))


def options(rng):
    return dict(dict(replications=rng.choice((1, 2, 2, 3)), seed=rng.randrange(1, 2**31)), **rng.choice(({}, dict(window=(0.0, rng.choice((7200.0, 3600.0, rng.uniform(600, 9000))))))))


def terminal(rng):
    from models import terminal_design
    floor = terminal_design.template([f'G{k + 1}' for k in range(rng.choice((1, 3, 5, 5, 5, 5, 5, 5)))])
    for _ in range(rng.choice((0, 0, 1, 3))):
        item = rng.choice(floor['facilities'])
        item['x'], item['y'], item['heading_deg'] = round(item['x'] + rng.uniform(-2, 2), 2), round(item['y'] + rng.uniform(-2, 2), 2), round(rng.uniform(0, 360), 1)
    if rng.random() < .4:
        away = rng.choice(KINDS)
        floor['facilities'] = [item for item in floor['facilities'] if item['kind'] != away or rng.random() < .3]
    for item in floor['facilities']:
        if 'servers' in item and rng.random() < .2:
            item['servers'] = rng.randrange(1, 4)
    people = floor['passengers']
    people['screening'] = rng.choice(('after_amenities', 'before_amenities'))
    for key in ('kiosk_share', 'fnb_share', 'shop_share', 'restroom_share', 'arrival_restroom_share'):
        if rng.random() < .3:
            people[key] = rng.choice((0.0, 1.0, round(rng.random(), 2)))
    for key in ('arrive_before_min', 'fnb_min', 'shop_min', 'restroom_min'):
        if rng.random() < .2:
            people[key] = [rng.choice((3.0, 10.0, 25.0)), rng.choice((0.0, 4.0))]
    return floor


def run(case):
    from engine.simulation import terminal_flow as module
    name, given = case
    if name == 'constants':
        return module.GRID_M, module.GRID_COARSE_M, module.MAX_REPLICATIONS, module.STATES, list(module.STATES)
    if name == 'floor':
        terminal, walks = given
        floor = module.Floor(terminal)
        ways = [floor.path(*walk) for walk in walks]
        return floor.g, floor.nx, floor.ny, bytes(floor.blocked), floor.col(3.3), floor.row(-0.7), floor.col(-24.4), [[list(point) for point in (way[0] if type(way) is tuple else way)] for way in ways]
    if name == 'installed':
        from models import terminal_design, vertiport_layout
        definition, flights, work, chosen = given
        layout = vertiport_layout.generate_layout(vertiport_layout.validate_definition(definition))
        stands = [gate['id'] for gate in layout['gates']]
        given = terminal_design.fit(layout['terminal'], stands), flights, work, chosen
    terminal, flights, work, chosen = given
    report = module.simulate(terminal, flights, work, **chosen)
    return report, json.dumps(report, ensure_ascii=False)
