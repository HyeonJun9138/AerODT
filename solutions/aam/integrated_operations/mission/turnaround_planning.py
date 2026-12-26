"""Static route and ground service estimates for FM and integrated UAM scheduling. Calculated in C++:
include/aerodt/solutions/aam/mission/turnaround_planning.hpp.
"""
from functools import lru_cache

from foundation.native import load
from models import aam_fleet, flight_plan, passenger_boarding, uam_operating_profile, vehicle_flight_models

_native = load("turnaround_planning")


@lru_cache(maxsize=1)
def timed_aircraft():
    """The aircraft that the times of a route are worked out for: the representative air taxi."""
    visual = flight_plan.visual_model()
    model = vehicle_flight_models.for_aircraft(visual["id"])
    return _native.TimedAircraft(
        flight_plan.AIRCRAFT,
        {"asset_id": visual["id"], "name": visual["name"], "flight_model": model.reference(), "flight_model_label": model.label},
        passenger_boarding.door_spec(visual["id"]))


def checked_profile(profile):
    """The speeds of a pilot, or the operating figures' own."""
    return uam_operating_profile.validate(profile if isinstance(profile, dict) else None)


class PlanningSurvey(_native.PlanningSurvey):
    """Survey a lane once per plan, before assigning stands or charging windows."""

    def __init__(self, records, elevation, obstacles, pilot, profile=None):
        self.profile = profile
        super().__init__(records, elevation, obstacles, pilot, checked_profile(profile), timed_aircraft())


class GroundVisits(_native.GroundVisits):
    """How long people walk and carriers drive at the stands."""

    def __init__(self, layouts):
        super().__init__(layouts, aam_fleet.fleet_catalog)
