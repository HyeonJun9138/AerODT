"""A day of point traffic in which every clash is put to the traffic manager. Calculated in C++: src/managed_traffic.cpp (the
traffic of a day), src/managed_traffic_day.cpp (how a flight is planned) and src/managed_traffic_report.cpp (its sums).
`engine.contracts.role_seats.PsuTrafficSeat` is what is expected of a seat that is written in Python."""
from foundation.native import load

_native = load('managed_traffic')
analyze = _native.analyze
validate_traffic = _native.validate_traffic
demand = _native.demand
describe = _native.describe
DEFAULT_TRAFFIC = _native.DEFAULT_TRAFFIC
MAX_FLIGHTS = _native.MAX_FLIGHTS
MAX_EVENTS = _native.MAX_EVENTS
_Day = _native.TrafficDay
_Fato = _native.FatoCalendar
