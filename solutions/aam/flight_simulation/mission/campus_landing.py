"""Pilot a campus approach using only qualified camera targets for landing.

The flight is C++ (include/aerodt/solutions/aam/flight_simulation/campus_landing_flight.hpp).
"""
from foundation.native import load
from .flight_forecast import FlightResponse

_native = load("campus_landing")


class CampusLandingFlight(_native.CampusLandingFlight):
    """With the response fitted for its airframe, where there is one (flight_forecast.py)."""

    def __init__(self, runtime, site, profile, scenario, **options):
        super().__init__(runtime, site, profile, scenario, response=FlightResponse.of(profile.get("id")), **options)
