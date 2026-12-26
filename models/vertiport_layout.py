"""Vertiport definition and generated ground layout. Calculated in C++: src/vertiport_definition.cpp (what an author may say),
src/generated_layout*.cpp (the deck compiled from it) and src/deck_service.cpp (what stands on it for people)."""
from foundation.native import load

_native = load('vertiport_layout')
validate_definition = _native.validate_definition
generate_layout = _native.generate_layout
layouts_text = _native.layouts_text
describe_options = _native.describe_options
dimensions_for = _native.dimensions_for
carrier_count = _native.carrier_count
rotate = _native.rotate

PATTERNS = _native.PATTERNS
SIDED_PATTERNS = _native.SIDED_PATTERNS
FATO_ROLES = _native.FATO_ROLES
FATO_SIDES = _native.FATO_SIDES
VEHICLE_CLASSES = _native.VEHICLE_CLASSES
LIGHTING = _native.LIGHTING
MAX_GATES = _native.MAX_GATES
MAX_FATOS = _native.MAX_FATOS
DEFAULT_GROUP = _native.DEFAULT_GROUP
GROUP_MAX_LENGTH = _native.GROUP_MAX_LENGTH
VEHICLE_D_RANGE = _native.VEHICLE_D_RANGE
PLATFORM_HEIGHT_RANGE = _native.PLATFORM_HEIGHT_RANGE
DEFAULT_TERMINAL_HEIGHT_M = _native.DEFAULT_TERMINAL_HEIGHT_M
TERMINAL_STOREY_M = _native.TERMINAL_STOREY_M
BARRIER_INSET_M = _native.BARRIER_INSET_M
BOARDING_HEIGHT_M = _native.BOARDING_HEIGHT_M
LOUNGE_SIZE_M = _native.LOUNGE_SIZE_M
LOUNGE_HEIGHT_M = _native.LOUNGE_HEIGHT_M
LOUNGE_DOOR_M = _native.LOUNGE_DOOR_M
LOUNGE_STAIR_M = _native.LOUNGE_STAIR_M
LOUNGE_STAIR_DROP_M = _native.LOUNGE_STAIR_DROP_M
LOUNGE_QUEUE_M = _native.LOUNGE_QUEUE_M
LOUNGE_SEATS_M = _native.LOUNGE_SEATS_M
