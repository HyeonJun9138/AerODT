"""Versioned representative energy parameters, independent of runtime state. Calculated in C++: src/models_uam_energy.cpp.

The numbers have one source, energy.json of the airframe, which is read here once.
"""
import json
from functools import lru_cache
from pathlib import Path

from foundation.native import load

_native = load('models_uam_energy')
charge_step = _native.charge_step


@lru_cache(maxsize=1)
def energy_table():
    path = Path(__file__).parent / 'packages/vehicles/air/tiltrotor_uam/aerodt_airtaxi/energy.json'
    return _native.EnergyTable(json.loads(path.read_text(encoding='utf-8')))


def energy_profile(seats=4):
    """The pack of the airframe that seats this many: the smallest class that does, else the largest."""
    return energy_table().profile(seats)
