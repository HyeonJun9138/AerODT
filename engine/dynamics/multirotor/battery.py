"""The battery: open-circuit voltage against state of charge and an internal resistance, as one pack.

The packs of the aircraft (nine swappable packs on the VoloCity) are taken together: the cells in series give the
bus voltage, the parallel strings the capacity and a lower resistance. Drawing a power at the terminals takes the
current that gives it there (V_oc I - R I^2 = P); the charge it takes lowers the state of charge, and the energy
that leaves the cells (V_oc I, the internal loss included) is what the flight has used.
"""

from math import sqrt

import numpy as np


class Battery:
    def __init__(self, *, cells_series, parallel_strings, capacity_ah, cell_resistance_ohm, cutoff_cell_v, soc,
                 cell_ocv_v, **_):
        self.cells = int(cells_series)
        self.capacity_ah = float(capacity_ah)
        self.resistance = float(cell_resistance_ohm) * cells_series / parallel_strings
        self.cutoff_v = float(cutoff_cell_v)
        self.table = np.asarray(soc, float), np.asarray(cell_ocv_v, float)
        self.reset()

    def reset(self, soc=1.0):
        self.soc = float(soc)
        self.energy_wh = 0.0
        self.charge_ah = 0.0
        self.current_a = 0.0
        self.power_w = 0.0
        self.voltage_v = self.ocv()

    def copy(self):
        other = object.__new__(Battery)
        other.__dict__.update(self.__dict__)
        return other

    def ocv(self, soc=None):
        """Open-circuit voltage of the pack (V)."""
        return float(np.interp(self.soc if soc is None else soc, *self.table)) * self.cells

    def nominal_kwh(self):
        soc, cell = self.table
        return self.capacity_ah * self.cells * float(np.trapezoid(cell, soc)) / 1000.0

    def draw(self, power_w, dt):
        """Give `power_w` at the terminals for `dt` seconds."""
        ocv = self.ocv()
        disc = ocv * ocv - 4.0 * self.resistance * power_w
        current = (ocv - sqrt(max(disc, 0.0))) / (2.0 * self.resistance) if self.soc > 0.0 else 0.0
        self.current_a, self.power_w = current, power_w
        self.voltage_v = max(ocv - current * self.resistance, 0.0)
        self.charge_ah += current * dt / 3600.0
        self.energy_wh += ocv * current * dt / 3600.0
        self.soc = max(0.0, self.soc - current * dt / 3600.0 / self.capacity_ah)

    @property
    def cell_v(self):
        return self.voltage_v / self.cells

    @property
    def enabled(self):
        return self.soc > 0.0 and self.cell_v > self.cutoff_v
