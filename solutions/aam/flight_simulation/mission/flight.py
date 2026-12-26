"""The flight of a drone around one connection-owned native aircraft: pilot intent and mission progress, in C++ (src/drone_flight.cpp)."""

from foundation.native import load

_native = load('mission_flight')

DroneFlight = _native.DroneFlight
# A place whose ground is not level says how far it stands above or below the pad (site["terrain"], written by tools/drone_places).
# The flight keeps one level ground at the pad's height: ground up to this far above it is flown over and landed on as if it were level.
GROUND_RIDE_M = _native.GROUND_RIDE_M
# A return flies this far above whatever stands on its straight way home.
RETURN_MARGIN_M = _native.RETURN_MARGIN_M
