"""A PSU's judgement written down as rules, one ordered list a situation. Calculated in C++: src/psu_rulebook.cpp."""
from foundation.native import load

_native = load('psu_rulebook')
RulebookSeat = _native.RulebookSeat
validate = _native.validate
templates = _native.templates
describe = _native.describe
SITUATIONS = _native.SITUATIONS
