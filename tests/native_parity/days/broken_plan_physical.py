"""The faulty plan with the flight models and a small fleet: the estimates made while the day is set out meet the faults first."""
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location('broken_plan', Path(__file__).with_name('broken_plan.py'))
plan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plan)
SCHEDULE = 'real'
PHYSICAL = True
MINUTES = 12
FLEET = 24


def given(arguments):
    arguments = plan.given(arguments)   # the six aircraft with faults are the first that leave
    schedule = arguments['schedule']
    first = sorted(schedule['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id']))[:FLEET]
    names = {row['aircraft_id'] for row in first}
    arguments['schedule'] = dict(schedule, aircraft=[row for row in schedule['aircraft'] if row['aircraft_id'] in names],
                                 flights=[row for row in schedule['flights'] if row['aircraft_id'] in names])
    return arguments
