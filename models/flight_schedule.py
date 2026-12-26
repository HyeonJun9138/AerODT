"""Model Library: a day of flights as an operator was handed it. Calculated in C++: include/aerodt/models/flight_schedule.hpp.

A day is a plain dict in Python: the session, the planner and the tests copy its rows and write into them. The engine in C++
holds the same day as a DaySchedule; a flight of it that Python looks at is a FlightRow, a live record that reads like the dict.
"""
from foundation.native import load
from models import aam_fleet
from models.uam_energy import energy_profile

_native = load("flight_schedule")

SCHEMA_VERSION = _native.SCHEMA_VERSION
REQUIRED_COLUMNS = _native.REQUIRED_COLUMNS
OPTIONAL_COLUMNS = _native.OPTIONAL_COLUMNS
TIME_COLUMNS = _native.TIME_COLUMNS
UNRESOLVED_STATUS = _native.UNRESOLVED_STATUS
READY_STATUS = _native.READY_STATUS
MAX_FLIGHTS = _native.MAX_FLIGHTS
MAX_BYTES = _native.MAX_BYTES
DAY_SECONDS = _native.DAY_SECONDS
ROLLOVER_SECONDS = _native.ROLLOVER_SECONDS

SEAT_CLASSES = _native.seat_classes(energy_profile)
SEAT_CLASS_BY_SEATS = {item["seats"]: item for item in SEAT_CLASSES}
LARGEST_SEAT_CLASS = SEAT_CLASSES[-1]

FlightRow = _native.FlightRow
clock_seconds = _native.clock_seconds
clock_text = _native.clock_text
fleet = _native.fleet
window = _native.window
initial_state = _native.initial_state


def seat_class(seats):
    """The airframe a cabin of this size flies in."""
    return SEAT_CLASS_BY_SEATS[_native.seat_class(seats)]


def read_schedule(text, *, vertiports=(), name="", schedule_id=None):
    """Parse a flight-plan file, bytes or text, into the day it describes.

    `vertiports` is what the twin actually has: records with an id and a layout. A flight to a deck we have not placed
    cannot be flown, so it is refused by name rather than half-drawn: the caller is told which ids are missing and can
    place them and load again.
    """
    if isinstance(text, bytes):
        if len(text) > MAX_BYTES:
            raise ValueError("파일이 너무 큽니다 (32 MB 한도)")
        text = text.decode("utf-8-sig", errors="replace")
    return _native.read_schedule(text, vertiports, name, schedule_id, aam_fleet.fleet_catalog)


def summary(schedule):
    """What a panel says about a loaded day before anything is flown."""
    return _native.summary(schedule, aam_fleet.fleet_catalog)
