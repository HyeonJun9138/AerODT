"""Arrivals without prediction: a landing waits for the cleared time (scenario_engine.py 2570-2573), so the stand must be known before touchdown.

With `assign_gate_after_touchdown` left on nobody landed until 2026-12-27 (real_low_battery, section 15.5 of the card). Without operators, as in
real_early_gates: with them the review of arrivals stops the tick with a TypeError (arrival_allocation.py 98 and 106).
"""
SCHEDULE = 'real'
PHYSICAL = True
OPERATORS = False
POLICY = {'psu': {'predictive_arrivals': False, 'assign_gate_after_touchdown': False}}
MINUTES = 35
FLEET = 24


def given(arguments):
    schedule = arguments['schedule']
    first = sorted(schedule['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id']))[:FLEET]
    names = [row['aircraft_id'] for row in first]
    arguments['schedule'] = dict(schedule, aircraft=[row for row in schedule['aircraft'] if row['aircraft_id'] in names],
                                 flights=[row for row in schedule['flights'] if row['aircraft_id'] in names])
    return arguments
