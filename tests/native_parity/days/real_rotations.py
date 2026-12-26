"""A small fleet flown long enough to turn round: second and third departures, pushback, charging, full stands, over buildings and hills."""
import math

SCHEDULE = 'real'
PHYSICAL = True
MINUTES = 90
FLEET = 24


def given(arguments):
    """The aircraft that leave first and nobody else, so that ninety minutes stay quick."""
    from pathlib import Path
    from models.operations_buildings import OperationsBuildings
    schedule = arguments['schedule']
    first = sorted(schedule['aircraft'], key=lambda row: (row['first_off_block_s'], row['aircraft_id']))[:FLEET]
    names = {row['aircraft_id'] for row in first}
    arguments['schedule'] = dict(schedule, aircraft=[row for row in schedule['aircraft'] if row['aircraft_id'] in names],
                                 flights=[row for row in schedule['flights'] if row['aircraft_id'] in names])
    # The building heights are in the repository. The terrain package is not: gentle hills stand in for it.
    arguments['obstacles'] = OperationsBuildings(Path('data/simulation/operations_buildings.zip').resolve(), arguments['vertiports'])
    arguments['elevation'] = lambda longitude, latitude: (30.+18.*math.sin(longitude*431.)*math.cos(latitude*389.), 1.)
    return arguments
