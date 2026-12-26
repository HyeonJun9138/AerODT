"""OperationsHistory of data/simulation/operations_records.py: the whole day out of the engine's short list of events."""
import math

# The rows go into files and into a digest: 151 and 151.0 are two answers there.
STRICT_NUMBERS = True
KINDS = ('off_block', 'takeoff', 'touchdown', 'in_block', 'cancelled', 'hold', '이륙 지연', None)


def cases(rng, count):
    yield [('observe',), ('add', [event(rng, 0)]), ('observe',), ('observe',)]
    yield [('add', [event(rng, k) for k in range(20)]), ('observe',), ('observe',), ('cut', 5), ('add', [event(rng, k) for k in range(5)]), ('observe',),
           ('add', [event(rng, 9)]), ('observe',)]
    # Looked at while it is empty, the list is new from its beginning.
    yield [('add', [event(rng, k) for k in range(3)]), ('observe',), ('set aside',), ('observe',), ('put back',), ('observe',)]
    yield [('add', ['no event']), ('observe',)]
    yield [('add', [None]), ('observe',)]
    for given in captured():  # the events of a flown day, as the engine cuts them
        yield given
    while True:
        yield list(steps(rng))


def steps(rng):
    size = 0
    for number in range(rng.choice((2, 6, 15, 40))):
        pick = rng.random()
        if pick < .45:
            yield 'observe',
        elif pick < .80:
            added = [event(rng, number) for _ in range(rng.choice((0, 1, 1, 2, 5, 12)))]
            size += len(added)
            yield 'add', added
        elif pick < .88 and size:
            gone = rng.choice((1, size, rng.randint(1, size), max(1, size // 4)))
            size -= gone
            yield 'cut', gone
        elif pick < .91 and size:
            yield 'again', rng.randrange(size)  # one and the same event a second time
            size += 1
        elif pick < .94 and size:
            yield 'edit', rng.randrange(size)  # what the engine writes later does not reach the history
        elif pick < .96:
            yield 'copy',  # the same events in new dicts
        elif pick < .97 and size:
            yield 'drop last',
            size -= 1
        elif pick < .98:
            yield 'foreign',
    yield 'observe',


def event(rng, number):
    if rng.random() < .03:
        return {}
    row = {'event_sequence': number, 'departure_fato': rng.choice((None, '1')), 'time_s': moment(rng), 'clock': '06:0' + str(rng.randrange(10)), 'kind': rng.choice(KINDS),
           'flight_id': rng.choice(('F1', 'F2', 'F3', 'F3', '비행', '', None, False)), 'aircraft_id': f'UAM{rng.randrange(4)}'}
    if rng.random() < .3:
        row['energy'] = {'power_kw': rng.uniform(0, 400), 'soc_pct': rng.choice((80, 80., 79.5)), 'cells': [1, 2., None, {'deep': [True, -0.]}], 'none': {}}
    for name in ('time_s', 'kind', 'flight_id'):
        if rng.random() < .05:
            del row[name]
    return row


def moment(rng):
    if rng.random() < .15:
        return rng.choice((None, math.nan, math.inf, -math.inf, -1, -.1, -0., True, False, '600', [600]))
    return rng.choice((0, 0., 600, 600., rng.randrange(90000), round(rng.uniform(0, 9e4), 1)))


def run(case):
    from data.simulation.operations_records import OperationsHistory
    history, events, aside, answers = OperationsHistory(), [], [], []
    kept = history.events
    for name, *arguments in case:
        if name == 'observe':
            told = history.observe(events)
            answers.append((told is kept, history.events is kept, len(told), [dict(row) for row in told[-12:]], picture(history)))
        elif name == 'add':
            events.extend(arguments[0])
        elif name == 'cut':
            del events[:arguments[0]]
        elif name == 'again':
            events.append(events[arguments[0]])
        elif name == 'edit':
            events[arguments[0]]['flight_id'] = 'F9'
            events[arguments[0]].setdefault('energy', {})['later'] = 1
        elif name == 'copy':
            events = [dict(row) for row in events]
        elif name == 'drop last':
            events.pop()
        elif name == 'set aside':
            aside, events = events, []
        elif name == 'put back':
            events = aside
        elif name == 'foreign':
            kept.append({'kind': 'by a reader'})
    # Two readers of one row see one dict, and it is not the engine's.
    answers.append([(row is again, any(row is mine for mine in events)) for row, again in zip(history.events[:5], history.events[:5])])
    return answers, list(kept)


def picture(history):
    return list(history.flight_outcomes.items()), [(flight, sorted(times.items())) for flight, times in history.flight_times.items()]
