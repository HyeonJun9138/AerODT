"""solutions/aam/integrated_operations/mission/vertiport_operator.py: who stands where, what is reserved and what is closed.

A case is a conversation: some ports, then one command after the other, refused ones among them, and every report the
listeners heard. A port, a resource or a flight may be named by a number, as a schedule read from a table does.

What is not compared because no caller does it: an aircraft or a flight given as a number where the operator compared it
without making a text of it (`expected_occupant=7` never equalled the text it keeps), and a time given as a text.
"""
import math

KINDS = ('fato', 'stand', 'stand', 'charger')
STATES = ('available', 'available', 'closed', 'maintenance', 'unknown')
FLIGHTS = ('FPL000012', 'FPL000031', 'FPL000107')
AIRCRAFT = ('UAM0004', 'UAM0011')
COMMAS = True


def cases(rng, count):
    for flown in captured('vertiport_operator'):  # noqa: F821  (compare.py gives it)
        yield 'flown', *flown
    while True:
        yield rng.choice((conversation, conversation, conversation, gates))(rng)


def layout(rng):
    if rng.random() < .05:
        return rng.choice((None, {}, {'fatos': None}))
    place = {'fatos': [{'id': f'F{index}'} for index in range(1, rng.choice((2, 2, 3)))],
             'gates': [{'id': f'G{index}'} for index in rng.sample(range(1, 13), rng.choice((0, 1, 2, 4, 12)))]}
    if rng.random() < .8:
        place['chargers'] = [{'id': f'C{index}', 'gate': gate['id']} for index, gate in enumerate(place['gates'], 1)]
    if rng.random() < .2:
        place['gates'] += rng.choice(([{}], [{'id': ''}], [{'id': None}], [{'id': 0}], [{'id': 7}], place['gates'][:1], [{'id': 'G1'}, {'id': 'G 정비'}]))
    return place


def ports(rng):
    given = [{'id': f'VP{index:03d}', 'layout': layout(rng)} for index in range(1, rng.choice((2, 2, 3, 4)))]
    if rng.random() < .15:
        given.append(rng.choice(({'id': ''}, {'layout': {}}, {'id': 7, 'layout': layout(rng)}, {'id': 'VP001', 'layout': layout(rng)}, {'id': 'VP009'})))
    return given


def named(rng, given):
    """A port and something at it, mostly what is there."""
    there = [(port.get('id'), kind, item.get('id')) for port in given for kind, field in (('fato', 'fatos'), ('stand', 'gates'), ('charger', 'chargers'))
             for item in (port.get('layout') or {}).get(field) or ()]
    port, kind, identifier = rng.choice(there) if there and rng.random() < .97 else (rng.choice(given).get('id'), rng.choice(KINDS), 'G1')
    change = rng.random()
    if change < .02:
        port = rng.choice(('VP777', None, 7, ''))
    elif change < .04:
        kind = rng.choice(('gate', '', None, 'FATO', 'stand'))
    elif change < .06:
        identifier = rng.choice(('G1', 'X9', '', None, 7))
    return port, kind, identifier


def moment(rng, clock):
    clock[0] += rng.choice((0., .2, .2, 1., 4.8, 5., 7.))
    return rng.choice((clock[0],)*8 + (None, None, int(clock[0]))) if rng.random() < .99 else rng.choice((math.nan, math.inf, clock[0]-60.))


def command(rng, given, clock):
    name = rng.choice(('observe_occupancy',)*4 + ('reserve',)*4 + ('release_reservation',)*2 + ('occupy_reserved',)*2
                      + ('set_operational_state', 'heartbeat', 'heartbeat', 'publish_all', 'reset_observations', 'resource_ids', 'operator'))
    port, kind, identifier = named(rng, given)
    if name in ('heartbeat', 'publish_all', 'reset_observations'):
        now = moment(rng, clock)
        return (name, (), {}) if name != 'heartbeat' and now is None else (name, (clock[0] if now is None else now,), {})
    if name == 'operator':
        return name, (port,), {}
    if name == 'resource_ids':
        return name, (port, kind), {}
    more = {}
    if rng.random() < .8:
        more['now_s'] = moment(rng, clock)
    flight = rng.choice(FLIGHTS) if rng.random() < .97 else rng.choice((12 if name == 'reserve' else 'FPL9', None, ''))
    if name == 'observe_occupancy':
        who = rng.choice((None, None, *AIRCRAFT, *FLIGHTS)) if rng.random() < .97 else rng.choice((7, ''))
        return name, (port, kind, identifier, who), more
    if name == 'set_operational_state':
        return name, (port, kind, identifier, rng.choice(STATES) if rng.random() < .9 else rng.choice(('open', '', None))), more
    if name == 'release_reservation':
        return name, (port, kind, identifier, *rng.choice(((), (flight,), (flight,), (None,)))), more
    if rng.random() < .3:
        more['expected_revision'] = rng.choice((0, 1, 1, 2, 2, 3, 3, 4, 5, '2', 2.9, True, None)) if rng.random() < .97 else 'x'
    if name == 'occupy_reserved':
        return name, (port, kind, identifier, flight, rng.choice(AIRCRAFT)), more
    if rng.random() < .4:
        more['expected_occupant'] = rng.choice((None, *AIRCRAFT, *FLIGHTS))
    return name, (port, kind, identifier, flight), more


def conversation(rng):
    given, clock = ports(rng), [rng.choice((0., 23400., rng.uniform(0., 80000.)))]
    life = {} if rng.random() < .7 else {'report_ttl_s': rng.choice((10, 4., 0., 2.5, 60., -1., math.nan, '8'))}
    commands = [('subscribe', (rng.choice(('monitor', 'monitor', 'other', 'busy', 'broken')),), {}) for _ in range(rng.choice((0, 1, 2, 3)))]
    commands += [command(rng, given, clock) for _ in range(rng.choice((4, 12, 40)))]
    if rng.random() < .3:
        commands.insert(rng.randrange(len(commands)), ('subscribe', (rng.choice(('monitor', 'other')),), {}))
    return 'conversation', given, life, commands


def gates(rng):
    """Offers as the engine makes them: the best exit first, an exit is (somebody in the way, minus the free metres)."""
    exits = [(False, 0), (False, 0), (False, 0.), (True, -40.5), (True, -12.)]
    offers = []
    for index in range(rng.choice((0, 1, 1, 2, 3, 5, 8))):
        offers.append(dict(stand=f'G{rng.randrange(1, 7)}', exit_access=rng.choice(exits), charger_id=rng.choice((None, f'C{index+1}', f'C{index+1}')),
                           expected_taxi_s=rng.uniform(20., 90.), proposal={'route_id': f'ground:VP001:F1:G{index}:1'}))
    if rng.random() < .8:
        offers.sort(key=lambda offer: (offer['exit_access'], offer['expected_taxi_s']))
    return 'gates', offers, dict(needs_charge=rng.random() < .4, wants_charge=rng.random() < .6, reserve_arrivals=rng.choice((0, 0, 1, 2, 3, 6)))


class Listener:
    """Hears the reports of all ports. One gives back a reservation as soon as it hears of it, one breaks at its third report."""

    def __init__(self, name, operators, heard):
        self.name, self.operators, self.heard, self.count = name, operators, heard, 0

    def ingest(self, report):
        self.heard.append((self.name, report.as_dict()))
        self.count += 1
        if self.name == 'broken' and self.count == 3:
            raise RuntimeError('the listener is gone')
        if self.name == 'busy':
            for resource in report.resources:
                if resource.reservation_id == 'FPL000107':
                    self.operators.release_reservation(report.vertiport_id, resource.resource_type, resource.resource_id, 'FPL000107')


def told(answer):
    if answer is None or isinstance(answer, str):
        return answer
    if isinstance(answer, tuple):
        return tuple(map(told, answer))
    if hasattr(answer, 'as_dict'):
        return answer.as_dict()
    return answer.vertiport_id, answer.operator_id, answer.report_ttl_s


def run(case):
    from solutions.aam.integrated_operations.mission import vertiport_operator as module
    kind, *given = case
    if kind == 'gates':
        offers, wishes = given
        operators = module.VertiportOperators([{'id': 'VP001', 'layout': {}}])
        chosen = operators.recommend_arrival_gate('VP001', offers, **wishes)
        return chosen, [index for index, offer in enumerate(offers) if offer is chosen], list(chosen)
    ports, life, commands = given
    operators = module.VertiportOperators(ports, **life)
    heard, listeners, answers = [], {}, []
    for name, arguments, more in commands:
        if name == 'subscribe':
            arguments = (listeners.setdefault(arguments[0], Listener(arguments[0], operators, heard)).ingest,)
        try:
            answers.append(told(getattr(operators, name)(*arguments, **more)))
        except Exception as error:
            answers.append((type(error).__name__, str(error)))
        if kind != 'flown':
            answers.append(tuple(heard))
        heard.clear()
    try:
        module.VertiportOperator(ports[-1].get('id'), {})
    except ValueError as error:
        answers.append(str(error))
    return answers, by_itself(module), module.REPORT_TTL_S, module.HEARTBEAT_S


def by_itself(module):
    """One operator without a directory, asked with as little as it accepts."""
    alone = module.VertiportOperator('VP5', {'gates': [{'id': 'G1'}]}, operator_id='the operator', report_ttl_s=3)
    said = [alone.report(), alone.heartbeat(50.), alone.reserve('stand', 'G1', 'FPL1'), alone.occupy_reserved('stand', 'G1', 'FPL1', 'UAM1'),
            alone.reserve('stand', 'G1', 'FPL2', expected_occupant='UAM1'), alone.observe_occupancy('stand', 'G1', None),
            alone.release_reservation('stand', 'G1'), alone.set_operational_state('stand', 'G1', 'closed'), alone.reset_observations(),
            module.VertiportOperator('VP6', None).report()]
    return alone.operator_id, alone.vertiport_id, alone.resource_ids('stand'), [report.as_dict() for report in said]
