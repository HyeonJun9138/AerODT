"""A finite fleet flying a requested day of traffic between vertiports through a drawn network. Calculated in C++:
src/route_traffic.cpp (what is asked for), src/route_traffic_day.cpp (how the day is planned) and
src/route_traffic_report.cpp (its sums)."""
from foundation.native import load

_native = load('route_traffic')
analyze = _native.analyze
validate_traffic = _native.validate_traffic
demand = _native.demand
describe = _native.describe

SCHEMA_VERSION = _native.SCHEMA_VERSION
ARRIVAL_MANAGEMENT = _native.ARRIVAL_MANAGEMENT
DEFAULT_TRAFFIC = _native.DEFAULT_TRAFFIC
MAX_FLIGHTS = _native.MAX_FLIGHTS
REPLAY_FLIGHTS = _native.REPLAY_FLIGHTS
