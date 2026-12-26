"""The operator's day with the flight models over buildings and hills, as the program composes it: waiting bays are surveyed places."""
import math

SCHEDULE = 'real'
PHYSICAL = True
MINUTES = 10


def given(arguments):
    from pathlib import Path
    from models.operations_buildings import OperationsBuildings
    # The building heights are in the repository. The terrain package is not: gentle hills stand in for it.
    arguments['obstacles'] = OperationsBuildings(Path('data/simulation/operations_buildings.zip').resolve(), arguments['vertiports'])
    arguments['elevation'] = lambda longitude, latitude: (30.+18.*math.sin(longitude*431.)*math.cos(latitude*389.), 1.)
    return arguments
