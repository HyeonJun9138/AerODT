"""What the pads did and why flights were told to wait: rows of the report and rows put together by hand."""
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


def by_hand(rng, made, source):
    """Rows as the report makes them, but with every event the day has and members that do not fit each other."""
    rows = []
    timed = lambda event: isinstance(event.get('time_s'), (int, float)) and not isinstance(event['time_s'], bool) and math.isfinite(event['time_s'])  # noqa: E731
    for plan in source['plans']:
        events = [event for event in source['events'] if event.get('flight_id') == plan['flight_id'] and 'kind' in event and timed(event)]
        if rng.random() < .4:  # out of order, or all within a second
            events = [{**event, 'time_s': rng.choice((event['time_s'], 5000, 5000., 5000.4, 4999.7))} for event in rng.sample(events, len(events))]
        pad = lambda: rng.choice((*made.PADS, *made.PADS, None, ''))  # noqa: E731
        rows.append(made.record(
            origin=plan['origin'], destination=rng.choice((plan['destination'], plan['origin'])), actual_departure_s=rng.choice((None, 3000., 0)),
            planned_departure_fato=rng.choice((pad(), made.MISSING)), planned_arrival_fato=pad(),
            departure_fato=pad(), arrival_fato=rng.choice((pad(), made.MISSING)), events=events))
    if rows and rng.random() < .05:
        del rows[0][rng.choice(('origin', 'destination', 'events'))]
    return rows


def cases(rng, count):
    made = made_days()
    for index in range(count):
        # now and then more decisions than are listed
        source = made.day(rng, damaged=index % 5 == 4, flights=90 if index % 60 == 7 else rng.choice((0, 1, 3, 6, 10)))
        if rng.random() < .2:
            source['meta']['observed_s'] = rng.choice((None, None, 0, 4000, 4000.5, True, 'text', float('nan'), float('inf'), -5))
        yield source, None if index % 3 else by_hand(rng, made, source)


def run(case):
    from solutions.aam.integrated_operations.mission.operations_analysis import build_report
    from solutions.aam.integrated_operations.mission.operations_decisions import summarize
    source, rows = case
    try:
        answer = summarize(source, list(build_report(source)['sorties']) if rows is None else rows)
    except (AttributeError, TypeError):  # which of the two, and in which words, is Python's affair
        return 'wrong kind'
    return json.dumps(answer)  # the text, because a place in an event is a tuple here and a list there; the report's cases look at the events themselves
