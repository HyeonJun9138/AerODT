"""How many aircraft a vertiport deck can turn around, found by running it full. Calculated in C++: src/vertiport_capacity.cpp (the
schedule and what it adds up to), src/vertiport_capacity_deck.cpp (the taxi paths and when what is taken) and
src/vertiport_capacity_procedure.cpp (the operating procedure and the fees)."""
from foundation.native import load

_native = load('vertiport_capacity')
analyze = _native.analyze
validate_operations = _native.validate_operations
validate_fees = _native.validate_fees
describe = _native.describe

PRIORITIES = _native.PRIORITIES
GROUND_RULES = _native.GROUND_RULES
FATO_RULES = _native.FATO_RULES
