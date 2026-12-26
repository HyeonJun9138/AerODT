"""Whole operating days for the daily report: plans, events and energy as capture() hands them over, tidy and damaged.

The other cases of the analysis (decisions, waits, plan fit, diagnostics) take their days from here: `days(rng)`.
"""
import json
import math

COMMAS = True

STRICT_NUMBERS = True  # the report is JSON, and there 0 and 0.0 are two texts

PORTS = ('V1', 'V2', 'VP3', '강남', 'Ångström')
NAMES = {'V1': '강남 Port', 'V2': '천호', 'VP3': 'STRASSE ß', '강남': 'İstanbul ﬁ', 'Ångström': 'ΣΊΣΥΦΟΣ'}
PADS = ('F1', 'F2', 'FATO-3')
REASONS = ('', 'crossing', '착륙 순서 대기', 'PSU 접근 대기점 여유 확보 대기 (GATE 유지)', '충전기 없음', '충전기 대기', '충전기 점검',
           'terminal busy', '기타')
BLOCKERS = ('terminal_paths_overlap', 'pad_busy', 'fato_reserved', 'ground_conflict', 'stand_taken', 'gate_taken', 'traffic_near',
            'separation', 'weather', 'terminal_pad', 'pad_ground', 'ground_stand', 'stand_traffic', '')
NODES = ('terminal_departure', 'terminal_arrival', 'departure_slot', 'slot_arrival', 'arrival_gate_after_touchdown', 'allocate',
         'arrival_allocate', 'final_pad', 'ground')
OUTCOMES = ('hold', 'hold', 'granted', 'released', 'holding', 'assigned', 'selected', 'reported')
ACTIONS = ('ground_hold', 'hold', 'ground_wait', 'ground_taxi', 'taxi', 'ground_move', 'ground_push')
DELAYS = (-50, -.04, 0, 0., .06, 10.25, 299.94, 300, 300.0, 300.06, 301, 900, 900.1, 1800, 1800.1, 5000)
SHARES = ((23, 80), (49, 80), (51, 80), (69, 240), (115, 400))  # 100*a/b and 100*(a/b) are rounded to two percentages
MISSING = object()


def record(**values):
    """A dict without the members that are MISSING."""
    return {name: value for name, value in values.items() if value is not MISSING}


class Style:
    """How one day writes its numbers and how much of it is damaged."""
    def __init__(self, rng, damaged=False):
        self.rng, self.damaged = rng, damaged
        self.numbers = rng.choice(('whole', 'real', 'real', 'mixed', 'fine'))
        self.sequences = rng.choice(('all', 'all', 'all', 'none', 'some', 'odd' if damaged else 'all'))
        self.last = 0

    def number(self, value):
        kind = self.numbers if self.numbers != 'mixed' else self.rng.choice(('whole', 'real', 'fine'))
        if kind == 'fine':  # with more digits than the answers show
            return value+self.rng.choice((.05, .15, .25, .45, .123456, 0., self.rng.random()))
        return int(value) if kind == 'whole' else round(float(value), 1)

    def maybe(self, value, chance=.12, others=(None, MISSING)):
        """The value, now and then nothing or something else."""
        return self.rng.choice(others) if self.rng.random() < chance else value

    def loose(self, value, chance=.05):
        """The value, in a damaged day now and then one of a kind nobody expects there."""
        if self.damaged and self.rng.random() < chance:
            # Not a number, and every time another one: the same object would be equal to itself in a tuple.
            return self.rng.choice((None, True, False, 'text', '12', float('nan'), math.inf, -math.inf, -1, -1.5, 0, 0., 7, 2.5, MISSING))
        return value

    def sequence(self):
        self.last += 1
        if self.sequences == 'none' or self.sequences == 'some' and self.rng.random() < .3:
            return MISSING
        if self.sequences == 'odd' and self.rng.random() < .3:
            return self.rng.choice((None, 0, -1, True, 1.5, '7', self.last-1, self.last-1, 1))
        return self.last


def plan(rng, style, index, base):
    off = base+rng.choice((0, 50, 100, 100.5, 3500))
    flown = rng.choice((600, 700, 700.25, 1500))
    where = rng.choice(PORTS)
    to = rng.choice([port for port in PORTS if port != where] if rng.random() < .95 else PORTS)
    return record(
        flight_id=f'F{index}' if rng.random() < .97 else rng.choice(('F0', 'F10', '비행 7', 'f2')), aircraft_id=f'A{rng.randrange(4)}',
        seats=style.loose(style.maybe(rng.choice((2, 4, 4, 6, 6, 6., 8, 0)))), passengers=style.maybe(rng.choice((0, 1, 3, 3, 4, 2.5)), .06),
        origin=where, destination=to,
        origin_name=style.maybe(NAMES[where], .5, (None, '', MISSING, MISSING)),
        destination_name=style.maybe(NAMES[to], .5, (None, '', MISSING, MISSING)),
        off_block_s=style.loose(style.maybe(style.number(off), .05)), touchdown_s=style.loose(style.maybe(style.number(off+flown), .05)),
        in_block_s=style.loose(style.maybe(style.number(off+flown+rng.choice((0, 80, -20))), .2)),
        departure_stand=style.maybe('S1'), arrival_stand=style.maybe('S2'),
        departure_fato=style.maybe(rng.choice(PADS), .15, (None, '', MISSING)), arrival_fato=style.maybe(rng.choice(PADS), .15, (None, '', MISSING)),
        turnaround_s=style.loose(style.maybe(style.number(off+flown+rng.choice((80, 200, 900))), .2)),
        manual=style.maybe(MISSING, .05, (True, False, 1)))


def energy(rng, style):
    return record(soc_pct=rng.choice((80, 55.5, 20, 20.0, 0, 0.0, 12.25)), flight_used_kwh=style.maybe(rng.choice((10.5, 0, 0., 33))),
                  flight_deficit_kwh=style.maybe(rng.choice((0., 1.5))), flight_grid_kwh=style.maybe(rng.choice((0, 21.7))))


def event_of(rng, style, flight, kind, at, **details):
    return record(**{'event_sequence': style.sequence(), 'time_s': style.loose(style.number(at), .02), 'kind': kind, 'flight_id': flight, **details})


def decision(rng, style, flight, at, origin, destination, node=None, outcome=None):
    node = node or rng.choice(NODES)
    blockers = MISSING
    if rng.random() < .3:
        blockers = [record(reason=style.maybe(rng.choice(BLOCKERS), .1), aircraft_id='A9') for _ in range(rng.randrange(1, 4))]
        if rng.random() < .1:
            blockers = rng.choice((None, [], {}, {'reason': 'pad'}, 'terminal', [None, 'pad', 3, ['terminal']], [{'reason': ['terminal']}]))
    nothing = (None, MISSING) if style.damaged and rng.random() < .2 else (MISSING,)
    return event_of(rng, style, flight, 'psu_decision', at, node=style.maybe(node, .03, nothing), outcome=style.maybe(outcome or rng.choice(OUTCOMES), .03),
                    vertiport=style.maybe(destination if 'arrival' in node else origin, .08, (None, '', MISSING, 'V9')),
                    fato=style.maybe(rng.choice(PADS), .08, (None, '', MISSING)),
                    reason=style.maybe(rng.choice(REASONS), .1), blockers=blockers,
                    target=style.maybe(MISSING, .1, ((37.5, 127., 50.),)))  # a place is a tuple, and the report shows the event itself


def flight_events(rng, style, row, everything):
    """What happened to one flight, in the order of its time."""
    number = lambda value: value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None  # noqa: E731
    flight = row.get('flight_id')
    off = number(row.get('off_block_s'))
    off = (3000 if off is None else off)+rng.choice(DELAYS)
    touch = number(row.get('touchdown_s'))
    touch = max(off, (off+700 if touch is None else touch)+rng.choice(DELAYS))
    block = touch+rng.choice((0, 30, 80.5, 400))
    origin, destination = row.get('origin'), row.get('destination')
    add = lambda kind, at, **details: everything.append(event_of(rng, style, flight, kind, at, **details))  # noqa: E731
    ask = lambda at, *given: everything.append(decision(rng, style, flight, at, origin, destination, *given))  # noqa: E731
    fate = rng.random()
    # before the departure
    for _ in range(rng.choice((0, 0, 1, 1, 2, 3))):
        ask(off-rng.choice((600, 300.5, 60, 60, 1, 0)))
    if rng.random() < .3:
        at = off-rng.choice((200, 100))
        ask(at, 'terminal_departure', 'hold')
        if rng.random() < .8:
            ask(at+rng.choice((0, 50, 99.5)), 'terminal_departure', rng.choice(('granted', 'granted', 'released', 'selected')))
    if rng.random() < .15:
        add('ground_decision', off-rng.choice((90, 30)), action=style.maybe(rng.choice(ACTIONS), .1), reason=style.maybe(rng.choice(REASONS), .3))
    if fate < .08:
        add('cancelled', off-rng.choice((0, 100)), reason=style.maybe(rng.choice(REASONS), .2))
        if rng.random() < .7:
            return
    if fate < .18:
        return
    pads = record(departure_fato=style.maybe(rng.choice(PADS), .2, (None, '', MISSING)), arrival_fato=style.maybe(rng.choice(PADS), .2, (None, '', MISSING)))
    add('off_block', off, **pads, energy=style.maybe(MISSING, .4, (energy(rng, style), {} if style.damaged and rng.random() < .1 else MISSING, None)),
        manual=style.maybe(MISSING, .04, (True, False)), source=style.maybe(MISSING, .06, ('manual_observation', 'recorded', None)))
    if fate < .28:
        return
    if rng.random() < .8:
        add('takeoff', off+rng.choice((0, 40, 45.5)), **pads, fato=style.maybe(MISSING, .3, (*PADS, None)),
            source=style.maybe(MISSING, .05, ('manual_observation', 'pilot')))
    # on the way
    middle = (off+touch)/2
    if rng.random() < .5:
        at = middle-rng.choice((0, 100))
        ask(at, 'terminal_arrival', 'hold')
        if rng.random() < .7:
            ask(at+rng.choice((0, 20, 150)), 'terminal_arrival', rng.choice(('granted', 'granted', 'released')))
            ask(touch+rng.choice((-10, 5)), 'terminal_arrival', rng.choice(('released', 'released', 'hold')))
    for _ in range(rng.choice((0, 0, 1, 1, 2))):
        at = middle+rng.choice((-50, 0, 0, 25, 60))
        add('hold', at, seconds=style.maybe(MISSING, .4, (0, 5, 30.5, None, -3, 200)) if not style.damaged else rng.choice(
            (MISSING, MISSING, 0, 5, 30.5, None, -3, math.nan, math.inf, True, '5')), reason=style.maybe(rng.choice(REASONS), .3))
        if rng.random() < .7:
            add('hold_released', at+rng.choice((0, 0, 30, 70.25, 4000)), hold_s=style.maybe(MISSING, .1, (0, 77.7)))
    if rng.random() < .1:  # around the full hour
        hour = (off//3600+1)*3600
        add('hold', hour-rng.choice((10, 1, 0)))
        add('hold_released', hour+rng.choice((0, 0, 1, 10)))
    if rng.random() < .2:
        ask(middle+rng.choice((0, 25)))
    if rng.random() < .25:
        add(rng.choice(('battery_low', 'battery_critical', 'battery_depleted', 'battery_sample')), middle, energy=energy(rng, style))
    if rng.random() < .3:
        add('arrival_request', middle, sequence=style.maybe(rng.choice((1, 2, 3)), .2))
    if rng.random() < .1:
        add(rng.choice(('manual_control', 'gate_reassigned', 'traffic_advisory')), middle, stand='S9')
    if fate < .36:
        add(rng.choice(('pilot_failed', 'pilot_failed', 'cancelled')), middle+rng.choice((0, 10)), reason=style.maybe(rng.choice(REASONS), .2))
        if rng.random() < .6:
            return
    if fate < .46:
        return
    held = lambda: style.loose(style.maybe(style.number(rng.choice((0, 0, .4, 12.5, 200, 1187.8))), .4))  # noqa: E731
    add('touchdown', touch, **pads, fato=style.maybe(MISSING, .3, PADS), hold_s=held(), energy=style.maybe(MISSING, .4, (energy(rng, style), MISSING)))
    if rng.random() < .3:
        ask(touch+rng.choice((0, 10)), 'arrival_gate_after_touchdown', rng.choice(OUTCOMES))
    if rng.random() < .75:
        add('in_block', block, stand=style.maybe('S7', .4, (None, '', MISSING)), hold_s=held())


def day(rng, damaged=False, flights=None):
    """One day as the session hands it over."""
    style = Style(rng, damaged)
    count = rng.choice((0, 1, 2, 3, 5, 8, 12)) if flights is None else flights
    base = rng.choice((0, 2900, 3000, 3600, 7199, 86000))
    plans = [plan(rng, style, index, base+rng.choice((0, 100, 100, 400))*index) for index in range(count)]
    if rng.random() < .15:  # everybody waits at one place
        for row in plans:
            row['destination'] = 'V2'
    events = []
    for row in plans:
        flight_events(rng, style, row, events)
    if rng.random() < .15:  # nobody wrote that down
        gone = rng.choice(('off_block', 'off_block', 'touchdown', 'takeoff'))
        events = [event for event in events if event['kind'] != gone or rng.random() < .3]
    if rng.random() < .7:
        events.sort(key=lambda e: e['time_s'] if isinstance(e.get('time_s'), (int, float)) and e['time_s'] == e['time_s'] else 0)
    if rng.random() < .3 and events:  # the same fact twice, once in a while under a number that is taken
        for event in rng.sample(events, min(len(events), rng.choice((1, 1, 2, 4)))):
            again = dict(event if rng.random() < .6 else reversed(event.items()))
            if rng.random() < .3:
                again['event_sequence'] = rng.choice((again.get('event_sequence'), 1, 2, None))
            if rng.random() < .3:
                again['reason'] = 'another reason'
            events.insert(rng.randrange(len(events)+1), again)
    if events and rng.random() < .3:  # another event of the same flight at the same moment under the same number: only the kind tells them apart
        one = rng.choice(events)
        events.insert(rng.randrange(len(events)+1), {**one, 'kind': rng.choice(('hold', 'off_block', 'touchdown', 'battery_low'))})
    if rng.random() < .2:
        events.append(event_of(rng, style, rng.choice(('UNKNOWN', '', None, 5)), 'off_block', base))
    if damaged and rng.random() < .3:
        events.insert(rng.randrange(len(events)+1), rng.choice((
            {}, {'flight_id': 'F0'}, {'kind': 'hold', 'time_s': 3000}, {'flight_id': 'F0', 'kind': '', 'time_s': 1},
            {'flight_id': 'F0', 'kind': 'psu_decision', 'time_s': 3000, 'node': 4, 'outcome': 'granted'},
            {'flight_id': 'F0', 'kind': 'psu_decision', 'time_s': 3000, 'node': 'slot_1', 'outcome': 4, 'event_sequence': 70},
            {'flight_id': 'F0', 'kind': 'ground_decision', 'time_s': 3000, 'action': ['x']})))
    times = [e['time_s'] for e in events if isinstance(e.get('time_s'), (int, float)) and not isinstance(e['time_s'], bool) and math.isfinite(e['time_s'])]
    observed = style.number(max(times, default=3000)+rng.choice((0, 0, 10, 4000)) if rng.random() < .6 else rng.choice(times or [3000]))
    names = [row.get('flight_id') for row in plans]
    source = record(
        schema_version=1,
        meta=record(scenario_id=rng.choice(('day-1', 'day-2', None)), schedule_id='plan', name='비행계획', date='2026-12-24', state='playing',
                    observed_s=style.loose(observed, .15), start_s=style.loose(style.maybe(style.number(base), .3, (0, None, MISSING, -1800)), .1),
                    planned_end_s=style.loose(style.maybe(style.number(base+rng.choice((0, 3600, 9000, 40000, 900000))), .2, (0, None, MISSING)), .1),
                    engine=rng.choice(('native', 'native', 'native', 'rehearsal', 'legacy', MISSING)), problem_count=0,
                    legacy=style.maybe(False, .2, (True, MISSING, 1)), recorded=style.maybe(MISSING, .3, (True, False)),
                    reconstructed_through_s=style.maybe(MISSING, .2, (None, 3000, 0)),
                    scope=style.maybe(MISSING, .1, ('old',)), on_time_seconds=style.maybe(MISSING, .1, (60,))),
        plans=plans, planning_context=rng.choice((MISSING, None, {'flights': 3, 'seed': 42, 'rate': 1.0})), events=events,
        energy_models={'4': {'charge_efficiency': .92}},
        energy_current=rng.choice((MISSING, {}, {name: rng.choice((energy(rng, style), energy(rng, style), {}, None)) for name in names[:3]})),
        active=rng.choice((MISSING, None, {}, {name: rng.choice((record(hold_s=style.loose(style.maybe(rng.choice((0, 0., 30, 300., 12.25)))),
                                                                       phase=style.maybe('hold', .3), failed=rng.random() < .1),
                                                                {}, {'phase': 'cruise'})) for name in names if rng.random() < .3})),
        fatos=rng.choice((MISSING, None, {}, {port: [record(id=pad, role=style.maybe(rng.choice(('departure', 'arrival', 'both')), .3, (None, MISSING)))
                                                     for pad in rng.sample(PADS, rng.randrange(1, 4))] for port in rng.sample(PORTS, 2)})),
        facilities=rng.choice((MISSING, None, {}, {port: NAMES[port] for port in rng.sample(PORTS, 3)}, {**NAMES, 'UNUSED': '없는 곳'})))
    return source


def damaged_beyond_reading(rng):
    """A document that cannot be evaluated: the error is the answer."""
    source = day(rng, flights=rng.choice((1, 2, 5)))
    flight = source['plans'][0]['flight_id']
    held = {'flight_id': flight, 'kind': 'psu_decision', 'time_s': 0, 'node': 'terminal_arrival', 'outcome': 'hold', 'vertiport': 'V1', 'fato': 'F1'}
    source['meta']['observed_s'] = 9e5
    what = rng.randrange(22)
    if what == 0: del source['meta']
    elif what == 1: del source['plans']
    elif what in (2, 3, 4, 5): del source['plans'][-1][('flight_id', 'aircraft_id', 'origin', 'destination')[what-2]]
    elif what == 6: source['events'].append({'flight_id': flight, 'time_s': 0})
    elif what == 7: source['events'] = None
    elif what == 8: source['plans'] = None
    elif what == 9: source['events'].append(None)
    elif what == 10: source['plans'].append(None)
    elif what == 11: source['active'] = {flight: None}
    elif what == 12: source['energy_current'] = None
    elif what == 13: source['fatos'] = {'V1': [{'role': 'both'}]}
    elif what == 14: source['fatos'] = {'V1': [{'id': ''}]}
    elif what == 15: source['events'].append({'flight_id': [flight], 'kind': 'hold', 'time_s': 1})
    elif what == 16: source['plans'][0]['passengers'] = 'three'
    elif what == 17: source['events'].append({'flight_id': flight, 'kind': 'touchdown', 'time_s': 1}) or source['plans'][0].update(seats='four')
    elif what == 18: source['events'].append({**held, 'node': None})
    elif what == 19: source['events'].append({**held, 'kind': 'battery_low', 'energy': {'flight_used_kwh': 3}})
    elif what == 20: source['meta'] = None
    else: source['events'].append({**held, 'kind': 'battery_low', 'energy': {'soc_pct': None}}) or source['events'].append({**held, 'kind': 'battery_low', 'energy': {'soc_pct': 4}})
    return source


def days(rng, count):
    """Days of every kind for the other modules of the analysis."""
    for index in range(count):
        yield day(rng, damaged=index % 4 == 3, flights=60 if index % 150 == 149 else None)


def filters(rng, source):
    """What a person chooses in the list of flights."""
    chosen = {}
    options = dict(
        vertiport=(*PORTS, 'V9'), aircraft=('A0', 'A1', 'A2', 'a1'), status=('held', 'completed', 'active', 'cancelled', 'failed', 'overdue', 'scheduled', 'x'),
        query=('f1', ' F1 ', 'A2', '강남', 'v1 v', 'ISTANBUL', 'i̇stanbul', 'strasse SS', 'FI', 'σίσυφος', 'ångström', '비행', 'none', ' '),
        fato=PADS, decision_reason=REASONS[1:], hour=(0, 1, 2, 24, 25), hold_hour=(0, 1, 24), delay_bin=(0, 1, 2, 3, 4, 5),
        page=(0, 1, 2, 3, 99, -1), page_size=(0, 1, 2, 3, 10, 100, 101, 1000, -5))
    for name in rng.sample(sorted(options), rng.choice((0, 1, 1, 1, 2, 2, 3))):
        chosen[name] = rng.choice(options[name])
    return chosen


def cases(rng, count):
    for source in captured('operations_days'):
        yield 'report', source
        yield 'select', source, [{}, {'query': 'vp1'}, {'status': 'held', 'page': 2}]
    for index in range(count):
        kind = index % 10
        if kind < 5:
            yield 'report', day(rng, damaged=kind == 4)
        elif kind < 8:
            source = day(rng, flights=rng.choice((2, 5, 8, 12, 30)))
            yield 'select', source, [filters(rng, source) for _ in range(12)]
        elif kind == 8:
            yield 'broken', damaged_beyond_reading(rng)
        else:
            pick = lambda: rng.choice((0, 0., 1, 2.5, 3, 7, 10.05, 10.15, .25, 1e6, -4, -.5, 299.95, rng.uniform(-10, 1000), rng.randrange(1000)))  # noqa: E731
            values = [pick() for _ in range(rng.choice((0, 1, 2, 3, 4, 10, 11, 101)))]
            yield 'numbers', values, rng.choice((.5, .8, .95, 0., 1., .333)), *(rng.choice(SHARES) if rng.random() < .3 else (pick(), pick())), rng.choice(
                (None, True, False, 'text', math.nan, math.inf, 3, 3.5, 0, -0., [1], 10**30))


def whole(report):
    """The report with its rows, and the text a browser gets."""
    full = {key: list(value) if key == 'sorties' else value for key, value in report.items()}
    return full, json.dumps(full), json.dumps({key: value for key, value in report.items() if key != 'sorties'}, ensure_ascii=False)


def run(case):
    from solutions.aam.integrated_operations.mission import operations_analysis as module
    kind, given, *more = case
    if kind in ('report', 'broken'):
        try:
            report = module.build_report(given)
        except (AttributeError, TypeError):  # which of the two, and in which words, is Python's affair
            return 'wrong kind'
        assert len(report['sorties']) == len(given['plans'])
        own = {id(event) for event in given.get('events') or []}
        shown = [event for row in report['sorties'] for event in row['events']]+report['decisions']['recent']
        return whole(report), any(id(event) in own for event in shown)
    if kind == 'select':
        try:
            report = module.build_report(given)
        except (AttributeError, TypeError):
            return 'wrong kind'
        return [(answer, json.dumps(answer)) for answer in (module.select_sorties(report, **chosen) for chosen in more[0])]
    share, a, b, odd = more
    native = getattr(module, '_native', module)
    return native.percentile(given, share), native.ratio(a, b), native.number(odd), native.number(a)
