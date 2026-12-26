"""Model Library: when in the day the demand happens, and who wants to go where. Calculated in C++: src/demand_profile.cpp."""
from foundation.native import load

_native = load("demand_profile")

SCHEMA_VERSION = 1
SOURCE = _native.SOURCE
OD_REDISTRIBUTION_RATE = _native.OD_REDISTRIBUTION_RATE
HOURLY_DEPARTURE_PCT = _native.HOURLY_DEPARTURE_PCT
HOURLY_ARRIVAL_PCT = _native.HOURLY_ARRIVAL_PCT

window_hours = _native.window_hours
window_share = _native.window_share
window_demand = _native.window_demand
hourly_trips = _native.hourly_trips
od_allocation = _native.od_allocation
od_shares = _native.od_shares
demand_plan = _native.demand_plan
demand_rows = _native.demand_rows
cabin_groups = _native.cabin_groups


def describe():
    """What the curve is and where it came from, for a screen that says so."""
    return {"schema_version": SCHEMA_VERSION, "source": SOURCE,
            "hourly_departure_pct": list(HOURLY_DEPARTURE_PCT),
            "hourly_arrival_pct": list(HOURLY_ARRIVAL_PCT),
            "od_redistribution_rate": OD_REDISTRIBUTION_RATE}
