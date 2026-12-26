"""The decks a cockpit can stand on, as its page draws them. Checked in C++: src/manual_surfaces.cpp."""
from foundation.native import load

_native = load('manual_surfaces')
departure_surface = _native.departure_surface
contact_decks = _native.contact_decks
