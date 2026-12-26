"""Governor and readouts for the DTHub binary's own electrical integrator.

Calculated in C++: include/aerodt/engine/simulation/vdt_original_drive.hpp. The plant is asked for its numbers as `fdm[name]`.
"""
from foundation.native import load

from .vdt_electric import drive_definition

_native = load("vdt_original_drive")
OriginalBattery = _native.OriginalBattery


class OriginalDrive(_native.OriginalDrive):
    """The drive of rotor `index` of an aircraft, 0 to 3."""

    def __init__(self, model, fdm, index):
        super().__init__(model, drive_definition(model), nominal_voltage=float(model.inverter.findtext("VoltageNominal")),
                         is_esc=model.inverter.findtext("InverterType").strip() == "ESC", fdm=fdm, index=index)
