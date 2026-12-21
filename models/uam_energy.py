"""Versioned representative energy parameters, independent of runtime state."""
import json
import math
from functools import lru_cache
from pathlib import Path
from copy import deepcopy


@lru_cache(maxsize=1)
def _definition():
    path = Path(__file__).parent / 'packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi/energy.json'
    return json.loads(path.read_text(encoding='utf-8'))


def energy_profile(seats=4):
    """The pack of the airframe that seats this many: the smallest class that does, else the largest."""
    profile = deepcopy(_definition())
    sizes = sorted(int(size) for size in profile['capacity_kwh_by_seats'])
    cabin = next((size for size in sizes if size >= seats), sizes[-1])
    profile['capacity_kwh'] = profile['capacity_kwh_by_seats'][str(cabin)]
    return profile


def charge_step(profile, soc, seconds, target=None):
    """Pure SOC/charger curve shared by planning and scenario accounting."""
    target = profile['charge_target_pct'] if target is None else min(100, max(0, target))
    if seconds <= 0 or soc >= target:
        return soc, 0.0
    capacity, eta = profile['capacity_kwh'], profile['charge_efficiency']
    gross = min(profile['charger_kw'] * eta, capacity * profile['max_charge_c'])
    aux = profile['auxiliary_kw']
    if gross * profile['taper_end_fraction'] <= aux:
        return soc, 0.0
    rate = 100/(capacity*3600)
    start, active_s = soc, 0.0
    knee = profile['taper_start_pct']
    if soc < knee:
        dt = min(seconds, (min(knee, target)-soc)/(rate*(gross-aux)))
        soc += dt*rate*(gross-aux)
        seconds -= dt
        active_s += dt
    if seconds > 0 and soc < target:
        slope = (1-profile['taper_end_fraction'])/(100-knee)
        equilibrium = knee+(1-aux/gross)/slope
        k = rate*gross*slope
        dt = min(seconds, math.log((equilibrium-soc)/(equilibrium-target))/k)
        soc = equilibrium-(equilibrium-soc)*math.exp(-k*dt)
        active_s += dt
    soc = min(target, soc)
    grid_kwh = ((soc-start)/100*capacity+aux*active_s/3600)/eta
    return soc, grid_kwh
