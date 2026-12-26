"""A route network drawn in the route studio: vertiports, waypoints and links. Calculated in C++: src/route_design.cpp (what a
network may be), src/route_design_deck.cpp (the decks in it), src/route_design_graph.cpp (the ways through it) and
src/route_design_catalog.cpp (networks made of stored ones)."""
from foundation.native import load
from models import route_network  # noqa: F401  (route_design.route_network.fato_id)

_native = load('route_design')
validate = _native.validate
check = _native.check
endpoints = _native.endpoints
graph = _native.graph
paths_from = _native.paths_from
distance_m = _native.distance_m
deck_outline = _native.deck_outline
facility_deck = _native.facility_deck
from_existing = _native.from_existing
to_existing = _native.to_existing
catalog_subset = _native.catalog_subset
import_catalog = _native.import_catalog
describe = _native.describe

SCHEMA_VERSION = _native.SCHEMA_VERSION
MAX_VERTIPORTS = _native.MAX_VERTIPORTS
MAX_NODES = _native.MAX_NODES
MAX_LINKS = _native.MAX_LINKS
MAX_STANDS = _native.MAX_STANDS
MAX_FATOS = _native.MAX_FATOS
SEGMENTS = _native.SEGMENTS
FIX_ROLES = _native.FIX_ROLES
DEFAULT_ALTITUDE_M = _native.DEFAULT_ALTITUDE_M
DEFAULT_WIDTH_M = _native.DEFAULT_WIDTH_M
EARTH_RADIUS_M = _native.EARTH_RADIUS_M
