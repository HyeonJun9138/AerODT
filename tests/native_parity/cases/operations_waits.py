"""The facts of a day, the times each flight was told to wait, and their sums."""
import importlib.util
import json
import math
from pathlib import Path

STRICT_NUMBERS = True


def made_days():
    """The days of the report's cases."""
    spec = importlib.util.spec_from_file_location('operations_days', Path(__file__).with_name('operations_analysis.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def on_the_edge(rng):
    """Durations whose mean lies between two printed digits: the last bit of the sum decides, and adding up plainly gives another one."""
    for _ in range(300):
        values = [rng.randrange(200)*.05 for _ in range(rng.choice((4, 6, 8, 10, 20)))]
        plain = 0.
        for value in values:
            plain += value
        if round(plain/len(values), 1) != round(math.fsum(values)/len(values), 1):
            break
    return values


def busy_flight(rng, made):
    """One flight that is told many things within a few seconds."""
    style = made.Style(rng, damaged=rng.random() < .15)
    row = made.plan(rng, style, 0, 0)
    events, at = [], 0
    for _ in range(rng.choice((2, 5, 12, 30))):
        at += rng.choice((0, 0, 1, 5, 7.5, 100))
        what = rng.random()
        if what < .45:
            events.append({**made.decision(rng, style, 'F0', at, row['origin'], row['destination']), **({'seconds': 9} if rng.random() < .1 else {})})
        elif what < .6:
            events.append(made.event_of(rng, style, 'F0', 'hold', at, seconds=rng.choice((made.MISSING, None, 0, 5, 7.5, 12, 100, 500, -1, True, 'x', float('nan'))),
                                        reason=rng.choice((made.MISSING, None, *made.REASONS))))
        elif what < .7:
            events.append(made.event_of(rng, style, 'F0', 'hold_released', at))
        elif what < .85:
            events.append(made.event_of(rng, style, 'F0', 'ground_decision', at, action=rng.choice((None, made.MISSING, *made.ACTIONS)),
                                        node=rng.choice(('ground', 'ground', 'allocate', 'terminal_departure')), vertiport='V1', fato='F1'))
        else:
            events.append(made.event_of(rng, style, 'F0', rng.choice(('off_block', 'takeoff', 'touchdown', 'in_block', 'cancelled', 'pilot_failed', 'battery_low')), at))
    if rng.random() < .1:
        rng.shuffle(events)
    if rng.random() < .2:  # one number for several
        for event in rng.sample(events, min(len(events), 3)):
            event['event_sequence'] = 1
    return dict(meta=dict(observed_s=at+rng.choice((0, 0, 3, 50.5)), engine='native'), plans=[dict(row, flight_id='F0')], events=events)


def cases(rng, count):
    made = made_days()
    for source in captured('operations_days'):
        yield 'day', source, {}
    for index in range(count):
        kind = index % 8
        if kind < 3:
            source = made.day(rng, damaged=kind == 2)
            if kind == 2 and rng.random() < .7:
                source['events'].insert(rng.randrange(len(source['events'])+1), rng.choice((
                    None, 'event', 7, ['kind'], {'flight_id': 'F0', 'time_s': 5}, {'flight_id': 'F0', 'kind': 5, 'time_s': 5}, {'flight_id': '', 'kind': 'hold'},
                    {'flight_id': 'F0', 'kind': 'psu_decision', 'time_s': 5, 'outcome': 4}, {'flight_id': 'F0', 'kind': 'ground_decision', 'time_s': 5, 'action': 4})))
            if len(source['events']) > 3 and rng.random() < .1:  # one number for several flights
                for event in rng.sample([event for event in source['events'] if isinstance(event, dict)], 3):
                    event['event_sequence'] = 10**6
            if source['events'] and rng.random() < .1:  # more than the list of issues takes
                source['events'] += [rng.choice(source['events']) for _ in range(140)]
            yield 'day', source, {'sorties': []} if kind == 2 else {}
        elif kind < 7:
            yield 'day', busy_flight(rng, made), {}
        else:
            number = lambda: rng.choice((0, 0., 1, 2.5, 7, 10.05, -4, 1e6, rng.uniform(0, 500), rng.randrange(500)))  # noqa: E731
            text = lambda: rng.choice((made.MISSING, None, *made.REASONS, *made.BLOCKERS, '대기점', '충전기 없', 5, ['terminal'], True))  # noqa: E731
            event = made.record(kind=rng.choice(('hold', 'psu_decision', 'ground_decision', 'other')), node=rng.choice((made.MISSING, None, 3, *made.NODES)),
                                reason=text(), blockers=rng.choice((made.MISSING, None, [], [made.record(reason=text())], [made.record(reason=text()) for _ in range(4)])),
                                event_sequence=rng.choice((made.MISSING, None, 0, 3)), time_s=number(), outcome=rng.choice((made.MISSING, None, 'hold')), flight_id='F1')
            yield 'parts', on_the_edge(rng) if rng.random() < .3 else [number() for _ in range(rng.choice((0, 1, 2, 5, 6, 40)))], event, rng.choice(
                (None, True, False, 'text', math.nan, math.inf, -math.inf, 3, 3.5, 0, -0., -1, [1], 10**15))


def run(case):
    from solutions.aam.integrated_operations.mission import operations_waits as module
    from solutions.aam.integrated_operations.mission.operations_analysis import build_report
    kind, *given = case
    if kind == 'parts':
        values, event, value = given
        native = getattr(module, '_native', module)
        return native.statistics(values), native.finite_time(value), native.evidence(event), native.causes(event)
    source, report = given
    try:
        facts = module.prepare_facts(source, report or {'sorties': list(build_report(source)['sorties'])})
        waits = module.analyze_waits(facts)
        rows = list(waits.values())
        summary = module.summarize_waits(rows), module.summarize_waits(rows[1::2])
    except (AttributeError, TypeError):  # which of the two, and in which words, is Python's affair
        return 'wrong kind'
    answer = dict(facts), {flight: dict(row) for flight, row in waits.items()}, summary
    return answer, json.dumps(answer)
