"""Civil fixed-wing turn checks between the Gwangnaru and Jamsil simulation pads.

The course is C++: include/aerodt/solutions/aam/flight_simulation/vdt_turn_course.hpp.
"""

from foundation.native import load

_native = load('vdt_turn_course')
turn_waypoints = _native.turn_waypoints
plot_path = _native.plot_path
turn_leg = _native.turn_leg
