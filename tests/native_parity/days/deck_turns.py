"""A crowd arrives at two vertiports while others leave there: take-offs and landings share the air over each deck.

They wait for their turn between the real buildings, as in every session. The terrain package is not in the repository: flat ground
stands in for it."""
from pathlib import Path

from reserve_day import meet

PHYSICAL = True
MINUTES = 40
PORTS = ('VP015', 'VP001')


def given(arguments):
    from models.operations_buildings import OperationsBuildings
    meet(arguments, PORTS, 75., 300.)
    arguments['obstacles'] = OperationsBuildings(Path('data/simulation/operations_buildings.zip').resolve(), arguments['vertiports'])
    arguments['elevation'] = lambda longitude, latitude: (30., 1.)
    return arguments
