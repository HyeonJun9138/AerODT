"""Clock-driven civilian street actors for the simulator's two camera renderers. Calculated in C++: src/campus_street_traffic*.cpp."""
from foundation.native import load

_native = load('campus_street_traffic')
# The lines of a street and its lanes.
cut_corners = _native.cut_corners
mark_ends = _native.mark_ends
StreetCircuit = _native.StreetCircuit
# Who moves on the streets, over them and across the landing areas.
CampusAirTraffic = _native.CampusAirTraffic
CampusStreetTraffic = _native.CampusStreetTraffic
CampusLandingTraffic = _native.CampusLandingTraffic
CampusLandingRouteTraffic = _native.CampusLandingRouteTraffic
