"""Versioned aircraft bindings. Static definitions only; no runtime creation. Calculated in C++: src/vehicle_flight_models.cpp.

Physical parameters and controller identity come from each package manifest.
An explicit binding is required for every offered aircraft, including visual
substitutes. Adding an unknown aircraft never silently selects a controller.
"""
from functools import lru_cache
from pathlib import Path

from foundation.native import load

PACKAGES = Path(__file__).parent / 'packages/vehicles/air'
_native = load('vehicle_flight_models')


@lru_cache(maxsize=1)
def catalog():
    """The installed packages, read once when somebody first asks. Native calculations take this object."""
    return _native.FlightModelCatalog(str(PACKAGES))


def model(identifier):
    return catalog().model(identifier)


def for_aircraft(asset_id=None):
    return catalog().for_aircraft(asset_id)


def for_plan(plan):
    return catalog().for_plan(plan)


def eta_performance(identifier):
    """Nominal timing data, kept separate from the saved physical model pin."""
    return catalog().eta_performance(identifier)
