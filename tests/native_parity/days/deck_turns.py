"""A crowd arrives at two vertiports while others leave there: take-offs and landings share the air over each deck."""
from reserve_day import meet

PHYSICAL = True
MINUTES = 40
PORTS = ('VP015', 'VP001')


def given(arguments):
    meet(arguments, PORTS, 75., 300.)
    return arguments
