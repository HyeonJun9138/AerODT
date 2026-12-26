"""Simulation Engine: runs a flight plan and produces the twin's state over time.

A plan says what a flight would be; this runs it and produces what the vehicle
*was* — a state every tick, the way the physical layer would report one if the
aircraft were real. That is the whole point of the separation: in live mode the
states come off an aircraft through the Data Layer, and in simulation mode they
come from here through the same Data Layer, and nothing downstream can tell the
difference or needs to.

The integration here is kinematic: the plan's speeds and stage powers, stepped
at a fixed rate. Anything that answers `run(plan)` with the same states can
replace it without touching storage, the wire, or the display;
`native_flight_engine` does. Calculated in C++: src/flight_simulation.cpp.
"""
from foundation.native import load

_native = load('flight_simulation')
SCHEMA_VERSION = _native.SCHEMA_VERSION
# States a second.
DEFAULT_RATE_HZ = _native.DEFAULT_RATE_HZ
RATE_RANGE_HZ = _native.RATE_RANGE_HZ
ENGINE = _native.ENGINE
along_leg = _native.along_leg
state_at = _native.state_at
mode_of = _native.mode_of
run = _native.run
