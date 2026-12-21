"""
Propeller Module
================
BEM-based propeller model using CT/CP lookup tables.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import numpy as np

from dynamic.utils.module import Module
from dynamic.utils.lookuptable import LookupTable

SEA_LEVEL_AIR_DENSITY = 1.225  # kg/m³ at sea level
AIR_DENSITY = SEA_LEVEL_AIR_DENSITY


class Propeller(Module):
    """Propeller model using CT/CP coefficient lookup tables."""

    def __init__(self) -> None:
        super().__init__()
        self.CT_table = LookupTable()
        self.CP_table = LookupTable()

    def load_tables(self, ct_file: str, cp_file: str) -> None:
        """Load CT and CP 2D lookup tables.

        Args:
            ct_file: Path to CT table CSV.
            cp_file: Path to CP table CSV.
        """
        self.CT_table.load_csv(ct_file)
        self.CP_table.load_csv(cp_file)

    def run(
        self,
        rpm: float,
        inflow: float = 0.0,
        pitch: float = 0.0,
        rho: float = SEA_LEVEL_AIR_DENSITY,
    ) -> None:
        """Calculate propeller thrust, power, and torque.

        Args:
            rpm: Rotational speed [RPM].
            inflow: Freestream inflow velocity [m/s].
            pitch: Variable blade pitch angle [deg].
            rho: Ambient air density [kg/m^3].
        """
        try:
            density = float(rho)
        except (TypeError, ValueError):
            density = SEA_LEVEL_AIR_DENSITY
        if not np.isfinite(density) or density <= 0.0:
            density = SEA_LEVEL_AIR_DENSITY

        rps = rpm / 60.0
        omega = rps * (2 * np.pi)

        # Advance ratio
        if rps == 0:
            advance_ratio = 0.0
        else:
            advance_ratio = inflow / (self.db['diameter'] * rps)

        # Lookup CT and CP (fallback to constant if tables not loaded)
        try:
            if self.CT_table.table_type is None or self.CP_table.table_type is None:
                raise ValueError("Propeller lookup tables are not loaded.")
            CT = self.CT_table.get_value(advance_ratio, pitch)
            CP = self.CP_table.get_value(advance_ratio, pitch)
        except (IndexError, AttributeError, ValueError):
            CT = self.db.get('CT', 0.0)
            CP = self.db.get('CP', 0.0)

        D = self.db['diameter']
        Thrust = CT * density * D ** 4 * rps ** 2
        Power = CP * density * D ** 5 * rps ** 3

        if rps == 0:
            Torque = 0.0
        else:
            Torque = Power / omega

        # Populate blackboard
        self.vars = {
            'rpm': rpm,
            'rps': rps,
            'omega': omega,
            'pitch': pitch,
            'inflow': inflow,
            'rho': density,
            'Thrust': Thrust,
            'Torque': Torque,
            'Power': Power,
        }
