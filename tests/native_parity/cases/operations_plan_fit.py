"""Planned against recorded times of each flight, and the same for each route."""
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


def cases(rng, count):
    made = made_days()
    for source in captured('operations_days'):
        yield source, 1
    for index in range(count):
        many = index % 30 == 1
        source = made.day(rng, damaged=index % 4 == 3, flights=rng.choice((25, 40)) if many else rng.choice((0, 1, 2, 4, 5, 8, 12)))
        for row in source['plans']:  # few routes, so that there is something to compare
            if many or rng.random() < .6:
                row.update(origin='V1', destination='V2', seats=4 if many else rng.choice((4, 4., 6)))
            if rng.random() < .2:
                row.update(aircraft_id='A0')
        arrivals = [event for event in source['events'] if event.get('kind') == 'in_block' and 'time_s' in event]
        if arrivals and rng.random() < .3:  # an aircraft that comes at the very moment when it should leave again
            arrival = rng.choice(arrivals)
            source['plans'].append({**source['plans'][0], 'flight_id': 'NEXT', 'off_block_s': arrival['time_s'], 'aircraft_id': next(
                (row['aircraft_id'] for row in source['plans'] if row['flight_id'] == arrival.get('flight_id')), 'A0')})
        if rng.random() < .15:  # what has happened already was planned for later
            source['meta']['observed_s'] = rng.choice((0, 2900, 3050.5))
        yield source, rng.choice((1, 2, 3))


def run(case):
    from solutions.aam.integrated_operations.mission import operations_plan_fit as module
    from solutions.aam.integrated_operations.mission.operations_analysis import build_report
    from solutions.aam.integrated_operations.mission.operations_waits import analyze_waits, prepare_facts
    source, step = case
    try:
        facts = prepare_facts(source, {'sorties': list(build_report(source)['sorties'])})
        fit = module.analyze_plan_fit(facts, analyze_waits(facts))
        rows = list(fit.values())
        answer = {flight: dict(row) for flight, row in fit.items()}, module.summarize_plan_fit(rows), module.summarize_plan_fit(rows[::step])
    except (AttributeError, TypeError):  # which of the two, and in which words, is Python's affair
        return 'wrong kind'
    return answer, json.dumps(answer)
