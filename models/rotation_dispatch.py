"""Bounded rolling search for passenger-carrying flights on shared UAM resources. Calculated in C++: src/rotation_dispatch.cpp."""
from foundation.native import load

from . import aam_fleet

_native = load('rotation_dispatch')
WAVE_S, LOOKAHEAD_S, GROUP_TRIALS = _native.WAVE_S, _native.LOOKAHEAD_S, _native.GROUP_TRIALS
_cycles = _native.rotations


def optimize(model, *, fleet, stands, demand, start_minutes, end_minutes, seed,
             names=None, scenario_date='', on_progress=None, charger_gates=None,
             demand_release='hour_start', manual_preference=None, passenger_limits=None,
             objective='max_flights'):
    """Replay the same releases under two rankings, keep the best feasible day. `model` is a network_slots.Network."""
    day = _native.optimize(model, aam_fleet.fleet_catalog, fleet=fleet, stands=stands, demand=demand,
                           start_minutes=start_minutes, end_minutes=end_minutes, seed=seed, names=names or {},
                           scenario_date=scenario_date, on_progress=on_progress, charger_gates=charger_gates or {},
                           demand_release=demand_release, manual_preference=manual_preference,
                           passenger_limits=passenger_limits, objective=objective)
    # The route of a flight is that of its option, the same tuple or list.
    paths = {tuple(option['route_path']): option['route_path'] for options in model.timings.values() for option in options}
    for flight in day['flights']:
        flight['route_path'] = paths[tuple(flight['route_path'])]
    return day
