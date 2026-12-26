"""Height landmarks for a rotor-to-wing procedure. Read the same landmarks backwards on arrival.

Calculated in C++: src/transition_procedures.cpp, which also holds the procedures and their words. Here only the shapes
the rest of the program reads: a named tuple, and the presets as the setup form shows them.
"""

from typing import NamedTuple

from foundation.native import load

_native = load("transition_procedures")
PROCEDURES = _native.PROCEDURES
procedure_ids = _native.procedure_ids
tilt_height = _native.tilt_height


class ProcedureLevels(NamedTuple):
    hover: float
    rotor_end: float
    wing_entry: float


PRESETS = {key: dict(name=f"{key} {name}", name_en=f"{key} {english}", reverse_name=f"{key} {reverse_name}", levels=levels,
                     tip=departure, reverse_tip=arrival, plan=dict(departure_procedure=key))
           for key, (name, english, reverse_name, levels, departure, arrival) in PROCEDURES.items()}


def procedure_levels(procedure, low, cruise, change):
    levels = _native.procedure_levels(procedure, low, cruise, change)
    return levels and ProcedureLevels(*levels)
