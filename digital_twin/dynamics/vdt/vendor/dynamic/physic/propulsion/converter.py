"""
DC-DC Converter Module
======================
Auto-switching Buck/Boost converter model with MOSFET, diode, and inductor losses.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

from dynamic.utils.module import Module


class Converter(Module):
    """DC-DC Converter model (auto buck/boost)."""

    def __init__(self) -> None:
        super().__init__()
        self.current: float = 0.0

    def run(self, V_inp: float, V_out: float, current: float) -> None:
        """Simulate the converter for one timestep.

        Args:
            V_inp: Input voltage from battery pack [V].
            V_out: Desired output voltage [V].
            current: Operating current from motor [A].
        """
        self.current = current
        duty = 0.0
        P_loss_total = 0.0
        P_total = 0.0
        efficiency = 0.0

        if V_inp != 0:
            if V_out > V_inp:
                duty = V_inp / V_out   # Boost
            else:
                duty = V_out / V_inp   # Buck

            P_convt_elec = current * V_out
            P_loss_mosfet = duty * (current ** 2) * self.db['resistance_mosfet']
            P_loss_diode = (self.db['voltage_drop_diode'] * current * (1 - duty)
                            + self.db['resistance_diode'] * duty * (current ** 2))
            P_loss_ind = self.db['inductance'] * current ** 2

            P_loss_total = P_loss_mosfet + P_loss_diode + P_loss_ind
            P_total = P_convt_elec + P_loss_total

            if P_convt_elec != 0 and P_total != 0:
                efficiency = P_convt_elec / P_total

        self.vars = {
            'duty': duty,
            'V_inp': V_inp,
            'V_out': V_out,
            'current': current,
            'P_loss_total': P_loss_total,
            'P_total': P_total,
            'efficiency': efficiency,
        }
