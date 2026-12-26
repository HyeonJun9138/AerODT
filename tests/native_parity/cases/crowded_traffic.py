"""managed_traffic.py on days so crowded that the list of its events is full (30,000) long before the last flight.

A case takes seconds, so nothing of it is recorded: --count 3.
"""
import importlib.util
from pathlib import Path
import sys


def neighbour(name):
    known = f'parity_{name}'
    if known not in sys.modules:
        spec = importlib.util.spec_from_file_location(known, Path(__file__).with_name(f'{name}.py'))
        module = sys.modules[known] = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return sys.modules[known]


traffic = neighbour('managed_traffic')


def cases(rng, count):
    for index in range(count):
        network = traffic.city(rng, 5, busy=3)
        yield 'day', (network, {'daily_flights': 1, 'altitude_levels': 1 + index % 3, 'departure_separation_s': 60, 'arrival_separation_s': 60, 'endurance_s': 36000, 'late_s': 14400},
                      ('template', 0), None, traffic.requests_of(rng, network, 6000))


def run(case):
    answer = traffic.run(case)
    assert answer[0]['totals']['events_truncated'], answer[0]['totals']
    return answer
