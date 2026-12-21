"""
DC-AC Inverter Module (Average Model)
======================================
Average-value inverter model for simplified PMSM drive.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import numpy as np

from dynamic.utils.module import Module


class Inverter(Module):
    """Average-value DC-AC inverter model."""

    def __init__(self) -> None:
        super().__init__()

    def run(self, thr_cmd: float, V_dc: float, current: float) -> None:
        """Run the average inverter model.

        Args:
            thr_cmd: Throttle command [0..1].
            V_dc: Input DC voltage [V].
            current: Motor operating current [A].
        """
        try:
            raw_thr_cmd = float(thr_cmd)
        except (TypeError, ValueError):
            raw_thr_cmd = 0.0
        if not np.isfinite(raw_thr_cmd):
            raw_thr_cmd = 0.0
        thr_cmd = min(max(raw_thr_cmd, 0.0), 1.0)

        try:
            V_dc = float(V_dc)
        except (TypeError, ValueError):
            V_dc = 0.0
        if not np.isfinite(V_dc) or V_dc < 0.0:
            V_dc = 0.0

        try:
            current = float(current)
        except (TypeError, ValueError):
            current = 0.0
        if not np.isfinite(current) or current < 0.0:
            current = 0.0

        V_out = V_dc * thr_cmd
        modulation = V_out / V_dc if V_dc != 0 else 0.0

        I_rms = current * np.sqrt(modulation) if modulation > 0 else 0.0

        P_loss_mosfet = (self.db['voltage_drop_mosfet'] * current
                         + self.db['resistance_mosfet'] * I_rms ** 2)
        P_loss_diode = (self.db['voltage_drop_diode'] * current
                        + self.db['resistance_diode'] * I_rms ** 2)
        P_loss_cond = P_loss_mosfet + P_loss_diode
        P_loss_switch = (self.db['switch_freq']
                         * (self.db['switch_energy_on'] - self.db['switch_energy_off'])
                         * 0.001)
        P_loss_total = P_loss_cond + P_loss_switch

        self.vars = {
            'V_out': V_out,
            'V_dc': V_dc,
            'modulation': modulation,
            'throttle': thr_cmd,
            'throttle_raw': raw_thr_cmd,
            'limit_throttle_clip': raw_thr_cmd != thr_cmd,
            'P_loss_mosfet': P_loss_mosfet,
            'P_loss_diode': P_loss_diode,
            'P_loss_switch': P_loss_switch,
            'P_loss_total': P_loss_total,
        }
