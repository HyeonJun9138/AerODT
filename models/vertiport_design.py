"""A vertiport deck drawn by hand in the vertiport studio. Calculated in C++: src/vertiport_design.cpp (the design, its taxi network
and what is wrong with it) and src/vertiport_design_layout.cpp (the deck as the map draws it)."""
from foundation.native import load

_native = load('vertiport_design')
validate = _native.validate
dimensions = _native.dimensions
points = _native.points
link_length = _native.link_length
graph = _native.graph
taxi_path = _native.taxi_path
bounds = _native.bounds
check = _native.check
from_layout = _native.from_layout
clear_bearings = _native.clear_bearings
template = _native.template
describe = _native.describe
layout = _native.layout
terminal_storey = _native.terminal_storey
links_meet = _native.links_meet
_ring_reaches = _native.ring_reaches  # for the tests

STYLES = _native.STYLES
DECK_HEIGHT = _native.DECK_HEIGHT
MAX_STANDS = _native.MAX_STANDS
