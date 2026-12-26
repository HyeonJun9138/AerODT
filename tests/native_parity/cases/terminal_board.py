"""models/terminal_board.py: what a deck's departures and arrivals board reads, and its whole day."""
from collections import OrderedDict, UserDict
from itertools import product
import math

STRICT_NUMBERS = True  # a time is a float and a number of people an int, whatever the day file had

DECKS = ('VP001', 'VP002', 'VP003', 'VP010', '여의도')
PHASES = ('parked', 'gate_out', 'takeoff', 'climb', 'cruise', 'hold_exit', 'hold', 'hold_return', 'descent', 'landing',
          'gate_in', 'charge')
CARRIER_PHASES = ('approach', 'engage', 'secured', 'lift', 'loaded', 'lower', 'release', 'clear', 'parked', None)
AHEAD_S, BEHIND_S, BOARDING_OPENS_S, LATE_S = 10800, 1200, 720, 180
# Seconds from now at which a row appears, is called, is late or goes.
EDGES = (0, -AHEAD_S, AHEAD_S, BEHIND_S, -BEHIND_S, LATE_S, -LATE_S, BOARDING_OPENS_S, -BOARDING_OPENS_S)


def cases(rng, count):
    yield from captured()
    yield from errors()
    yield from every_state()
    yield from same_time()
    while True:
        now = rng.choice((rng.randrange(0, 90000), rng.uniform(0, 90000), round(rng.uniform(0, 90000), 1),
                          rng.randrange(0, 1800000) / 20, rng.randrange(0, 90000) + .5 - 1e-11, rng.uniform(-4000, 4000)))
        flights = [flight(rng, index, now) for index in range(rng.choice((0, 1, 3, 12, 40)))]
        if rng.random() < .1:
            crowd(rng, flights, now)
        live = {row['flight_id']: state(rng, row) for row in flights if rng.random() < .5}
        if rng.random() < .3:
            for _ in range(3):
                flights.insert(rng.randrange(0, len(flights) + 1), rubbish(rng))
        if rng.random() < .1 and flights:
            flights.append(flights[0])  # listed twice
        day = flights
        if rng.random() < .5:
            day = {(row.get('flight_id') if isinstance(row, dict) else None) or f'#{index}': row
                   for index, row in enumerate(flights)}
        elif rng.random() < .1:
            day = tuple(flights)
        if rng.random() < .05:  # any mapping will do
            day, live = UserDict(day) if isinstance(day, dict) else day, UserDict(live)
        deck = rng.choice((*DECKS, 'VP999'))
        what = rng.random()
        if what < .45:
            options = rng.choice(({}, {}, {}, {'rows': rng.randrange(0, 6)}, {'ahead_s': rng.randrange(0, 40000)},
                                  {'behind_s': rng.uniform(0, 40000), 'rows': 100}))
            yield 'board', (day, rng.choice((live, live, live, {}, None)), deck, now), options
        elif what < .9:
            known = [row for row in flights if isinstance(row, dict) and row.get('flight_id')]
            outcomes = {row['flight_id']: rng.choice(('in_block', 'in_block', 'cancelled', 'diverted', None))
                        for row in known if rng.random() < .4}
            times = {row['flight_id']: observed(rng, now) for row in known if rng.random() < .5}
            yield 'day_schedule', (day, live, deck, now, *rng.choice(((), (None, None), (outcomes,), (outcomes, times)))), {}
        else:
            yield 'waiting_by_gate', ([waiting_row(rng) for _ in range(rng.randrange(0, 12))],), {}


def errors():
    now = 28800
    whole = dict(flight_id='F1', origin='VP001', destination='VP002', off_block_s=now + 60, in_block_s=now + 900)
    yield 'board', (None, None, 'VP001', now), {}
    yield 'board', ({}, None, 'VP001', None), {}
    yield 'board', ([whole], None, 'VP001', float('nan')), {}
    yield 'board', ([], None, 'VP001', float('inf')), {}
    yield 'day_schedule', (None, None, 'VP001', now, None, None), {}
    yield 'day_schedule', ([whole], None, 'VP001', float('nan')), {}
    yield 'day_schedule', ([dict(whole, off_block_s=float('nan'))], None, 'VP001', now), {}
    yield 'board', ([dict(whole, off_block_s=float('nan'))], None, 'VP001', now), {}
    yield 'waiting_by_gate', (None,), {}
    for missing in ('destination', 'origin', 'off_block_s', 'in_block_s'):
        rest = {key: value for key, value in whole.items() if key != missing}
        for deck in ('VP001', 'VP002'):
            yield 'board', ([rest], {}, deck, now), {}
            yield 'day_schedule', ([rest], {}, deck, now), {}
    for unknown in ('destination', 'origin'):
        for deck in ('VP001', 'VP002'):
            yield 'board', ([dict(whole, **{unknown: None})], {}, deck, now), {}
            yield 'day_schedule', ([dict(whole, **{unknown: None})], {}, deck, now), {}
    for passengers in ('x', '4', ' 5 ', 3.9, -0.5, True, [], [1], float('nan')):
        yield 'board', ([dict(whole, passengers=passengers, seats=6)], {}, 'VP001', now), {}
        yield 'waiting_by_gate', ([dict(direction='departure', status='late', gate='G1', passengers=passengers)],), {}
    for seconds in ('07:30', True, None, [], 0):  # only a number is a time; the next one counts instead
        yield 'board', ([dict(whole, off_block_s=seconds, lift_off_s=now + 240)], {}, 'VP001', now), {}
        yield 'day_schedule', ([dict(whole, in_block_s=seconds, touchdown_s=now + 700)], {}, 'VP002', now), {}


def every_state():
    """Every phase of a flight and of its carrier at every time that changes a word, and one float before and after it.

    A flight that comes back to the deck it left shows both ends at once.
    """
    now = 28800
    moments = [math.nextafter(edge, side) for edge in (now - LATE_S, now + BOARDING_OPENS_S) for side in (edge, 1e9, -1e9)]
    states = [None, {}]
    for phase in (*PHASES, None, 'somewhere'):
        carriers = CARRIER_PHASES if phase == 'gate_out' else (None, 'secured')
        for carrier, pending, airborne, holding in product(carriers, (False, True), (False, True), (False, True)):
            states.append(dict(phase=phase, skid_carrier=carrier and dict(phase=carrier), carrier_pending=pending,
                               airborne=airborne, holding=holding))
    known = list(product(states, moments))
    for start in range(0, len(known), 150):
        part = [(f'F{index:03d}', *row) for index, row in enumerate(known[start:start + 150])]
        day = [dict(flight_id=name, origin='VP001', destination='VP001', departure_stand='G1', off_block_s=due, in_block_s=due,
                    passengers=2) for name, _, due in part]
        live = {name: state for name, state, _ in part}
        yield 'board', (day, live, 'VP001', now), {'rows': 1000}
        yield 'day_schedule', (day, live, 'VP001', now), {}


def same_time():
    """Equal to the tenth of a second the board writes: the id decides, then arrivals come first, then the order of the day."""
    now = 28800
    day = [dict(flight_id=name, origin='VP001', destination=other, departure_stand=gate, arrival_stand=gate, off_block_s=due,
                in_block_s=due, passengers=index + 1)
           for index, (name, other, gate, due) in enumerate((
               ('F3', 'VP002', 'G9', now + 60.04), ('F20', 'VP002', 'G2', now + 59.96), ('F2', 'VP001', 'G7', now + 60),
               ('F2', 'VP001', 'G1', now + 60.0), ('편1', 'VP002', 'G3', now + 59.98), ('F1', 'VP002', 'G9', now + 60.04),
               ('f1', 'VP001', 'G4', now + 59.99), ('F10', 'VP002', 'G7', now + 60.05), ('F1', 'VP002', 'G5', now + 60.01)))]
    for listed in (day, day[::-1]):
        yield 'board', (listed, {}, 'VP001', now), {}
        yield 'board', (listed, {}, 'VP001', now), {'rows': 4}
        yield 'day_schedule', (listed, {}, 'VP001', now), {}


def clock(rng, now):
    """A clock time of a day file is a whole second; a day made by a generator may carry fractions."""
    around = now + rng.choice(EDGES) + rng.choice((0, 0, 0, 1, -1, 1e-9, -1e-9, .04, .05, .5))
    late = now - LATE_S - rng.randrange(0, 20000) / 20
    return rng.choice((int(now) + rng.randrange(-1500, 11500), int(now) + rng.randrange(-1500, 11500),
                       int(now) + 60 * rng.randrange(-20, 180), around, late, now + rng.uniform(-30000, 30000), None))


def flight(rng, index, now):
    origin, destination = rng.choice(DECKS), rng.choice(DECKS)
    row = dict(flight_id=rng.choice((f'FPL{index:06d}', f'F{index}', f'편{index}')),
               aircraft_id=f'UAM{rng.randrange(1, 108):04d}', origin=origin, destination=destination,
               origin_name=origin + '역', destination_name=destination + '역', departure_stand=f'G{rng.randrange(1, 9)}',
               departure_fato=f'F{rng.randrange(1, 5)}', arrival_stand=f'G{rng.randrange(1, 9)}', arrival_fato='F2',
               off_block_s=clock(rng, now), lift_off_s=clock(rng, now), touchdown_s=clock(rng, now), in_block_s=clock(rng, now),
               passengers=rng.randrange(0, 7), seats=rng.choice((2, 4, 6)), status='ready', extra={}, route_path=None)
    for key in rng.sample(sorted(set(row) - {'flight_id', 'origin', 'destination'}), rng.choice((0, 0, 0, 2, 6))):
        if rng.random() < .4:
            del row[key]
        else:
            row[key] = (None if key.endswith('_s') or rng.random() < .5 else rng.choice((0, 3.0, 2.9, '4', True))
                        if key in ('passengers', 'seats') else '')
    return OrderedDict(row) if rng.random() < .02 else row


def crowd(rng, flights, now):
    """Many flights within one tenth of a second, some of them under one name."""
    for row in flights:
        for end in ('off_block_s', 'in_block_s'):
            row[end] = now + 60 + rng.choice((0, 0, .04, -.04, .05, -.05))
        if rng.random() < .3:
            row['flight_id'] = rng.choice(flights)['flight_id']


def state(rng, row):
    if rng.random() < .1:
        return rng.choice((None, {}))
    phase = rng.choice((*PHASES, 'gate_out', 'gate_out', 'parked'))
    found = dict(aircraft_id=rng.choice((row.get('aircraft_id'), 'UAM0999', None, '')), flight_id=row['flight_id'], phase=phase,
                 airborne=phase in PHASES[2:10] and rng.random() < .8, holding=phase.startswith('hold'))
    if rng.random() < .1:
        del found['phase']
    if phase == 'gate_out' and rng.random() < .7:
        found['carrier_pending'] = rng.random() < .3
        if rng.random() < .7:
            found['skid_carrier'] = rng.choice((None, {}, *(dict(equipment='K1', phase=name) for name in CARRIER_PHASES)))
    return found


def observed(rng, now):
    """What the record of the day saw of a flight: times of the engine's clock, a float."""
    kinds = ('off_block', 'takeoff', 'touchdown', 'in_block')
    return {kind: rng.choice((float(now), round(now - 12.3, 1), round(now + 40.2, 1), rng.randrange(0, 90000) / 1, 0.0, None))
            for kind in kinds[:rng.randrange(0, 5)]}


def rubbish(rng):
    return rng.choice((None, 7, 'FPL1', [], {}, {'origin': 'VP001'}, {'flight_id': '', 'origin': 'VP001', 'off_block_s': 1},
                       {'flight_id': None}, {'flight_id': 'F7', 'origin': 'VP001', 'destination': 'VP002'}))


def waiting_row(rng):
    row = dict(direction=rng.choice(('departure', 'departure', 'departure', 'arrival', None)),
               status=rng.choice(('boarding', 'late', 'scheduled', 'taxi', None)), gate=rng.choice(('G1', 'G2', '', None)),
               passengers=rng.choice((0, 1, 4, 6, 2.7, None)))
    for key in rng.sample(sorted(row), rng.choice((0, 0, 0, 1))):
        del row[key]
    return row


def run(case):
    from models import terminal_board
    name, arguments, options = case
    return getattr(terminal_board, name)(*arguments, **options)
