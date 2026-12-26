"""From the height a cockpit reports to the height of the fleet.

A cockpit flies over the decks as they are drawn, the day over the decks as they were calculated. What the browser adds near a
deck (deckSurfaceOffset of vertiport_layer.js) is taken back here. It is no clamp to the ground: far from a deck and high above
it nothing changes, and neither the pose of the cockpit nor what it sends is touched.

Written in C++: manual_altitude.hpp.
"""
from foundation.native import load

_native = load('manual_altitude')
fleet_altitude, registered_altitude = _native.fleet_altitude, _native.registered_altitude
