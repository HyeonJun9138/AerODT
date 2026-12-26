"""The diagnostics of a day: its identity, what a selection of flights shows, every flight, and the file of it all."""
import copy
import importlib.util
import json
from pathlib import Path

STRICT_NUMBERS = True


def made_days():
    """The days of the report's cases."""
    spec = importlib.util.spec_from_file_location('operations_days', Path(__file__).with_name('operations_analysis.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def regular_day(rng, made):
    """One route flown again and again, nearly always later than planned. Now and then a flight that must not be compared, later still."""
    style = made.Style(rng)
    plans, events = [], []
    late, odd = rng.choice((0, .04, 30, 30, 61.5, -20)), rng.choice((0, .1, .5))
    for index in range(rng.choice((4, 5, 6, 12, 30))):
        off = style.number(3000+index*400)
        plans.append(dict(flight_id=f'F{index}', aircraft_id=f'A{index % 3}', origin=rng.choice(('V1', 'V1', 'V1', 'VP3')), destination='V2', seats=rng.choice((4, 4, 4, 6)),
                          passengers=3, off_block_s=off, touchdown_s=off+700, in_block_s=off+800, turnaround_s=off+rng.choice((900, 1300)), departure_fato='F1'))
        why = rng.choice(('manual', 'flown by hand', 'cancelled', 'pilot_failed', 'another pad', 'number taken')) if rng.random() < odd else ''
        landing = off+700+late+rng.choice((0, .1, 12, -3))+(150 if why else 0)
        for kind, at in (('off_block', off), ('takeoff', off+40), ('touchdown', landing), ('in_block', off+rng.choice((1000, 1050, 1700)))):
            if rng.random() < .97:
                events.append(made.event_of(rng, style, f'F{index}', kind, at))
        if why == 'manual':
            plans[-1]['manual'] = True
        elif why == 'number taken':
            events.append({**events[-1], 'kind': 'gate_reassigned'})
        elif why:
            kind, details = {'flown by hand': ('manual_control', {}), 'another pad': ('takeoff', {'fato': 'F2'})}.get(why, (why, {}))
            events.append(made.event_of(rng, style, f'F{index}', kind, off+300, **details))
    meta = dict(scenario_id='regular', observed_s=style.number(rng.choice((9000, 20000))), engine='native' if rng.random() < .9 else 'rehearsal', state='finished')
    return dict(meta=meta, plans=plans, events=events,
                planning_context={'demand': [1, 2.5, None]}, facilities={'V1': '강남', 'V2': '천호'})


def cases(rng, count):
    made = made_days()
    for source in captured('operations_days'):
        yield source, [{}, {'page': 2, 'page_size': 5}], 'same'
    for index in range(count):
        source = regular_day(rng, made) if index % 3 == 0 else made.day(rng, damaged=index % 3 == 2, flights=rng.choice((0, 1, 3, 6, 12, 130 if index % 60 == 1 else 8)))
        if index % 60 == 1:  # more routes and connections than one answer shows
            for at, row in enumerate(source['plans']):
                row['destination'] = f'P{at % 110}'
        choices = [{}, {'page': 2, 'page_size': 2}]
        for _ in range(3):
            options = dict(vertiport=(*made.PORTS, 'V9'), aircraft=('A0', 'A1', 'A9'), origin=made.PORTS, destination=('V2', 'V1', 'V9'), seats=(4, 6, 6., None, 9),
                           page=(0, 1, 2, 3, 99, -1), page_size=(0, 1, 2, 5, 25, 100, 101, -1))
            choices.append({name: rng.choice(options[name]) for name in rng.sample(sorted(options), rng.choice((1, 1, 2, 3)))})
        # The report is of the same document, of a copy of it, or of what it was before one more event came in.
        yield source, choices, rng.choice(('same', 'same', 'copy', 'earlier'))


def run(case):
    from solutions.aam.integrated_operations.mission import operations_diagnostics as module
    from solutions.aam.integrated_operations.mission.operations_analysis import build_report
    source, choices, reported = case
    source = dict(source)
    try:
        report = build_report(copy.deepcopy(source) if reported == 'copy' else source)
        if reported == 'earlier' and source['plans']:
            source['events'] = [*source['events'], {'kind': 'hold', 'flight_id': source['plans'][0]['flight_id'], 'time_s': 12.5, 'event_sequence': 10**6}]
        result = module.build_diagnostics(source, report)
        parts = {key: result[key] for key in ('meta', 'quality', 'facilities', 'planning_context')}
        selections = [module.select_diagnostics(result, **chosen) for chosen in choices]
        sorties = [module.diagnostic_sortie(result, flight) for flight in (*(row['flight_id'] for row in source['plans']), 'none')]
    except (AttributeError, TypeError):  # which of the two, and in which words, is Python's affair
        return 'wrong kind'
    exports = []
    for chosen in choices:
        chosen = {name: value for name, value in chosen.items() if name not in ('page', 'page_size')}
        try:
            exports.append(module.diagnostic_export(result, **chosen))
        except ValueError as error:  # a number JSON has no word for
            exports.append(str(error))
    return parts, selections, sorties, exports, json.dumps([parts, selections, sorties])
