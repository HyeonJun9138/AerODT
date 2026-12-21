"""
Tiltrotor VTOL Type
===================
kp2b-style tiltrotor hooks for the top-level VTOL controller.

Author: LV Thang Nguyen
Date: 2026-05-20
"""

from __future__ import annotations

from kafc.vtol.vtol_type import VTOLType


class TiltrotorVTOL(VTOLType):
    """Tiltrotor configuration contract for front tilting rotors."""

    def tilt_from_lambda(self, transition_lambda: float) -> float:
        """Return nacelle angle in degrees for a normalized transition weight."""
        lam = max(0.0, min(1.0, float(transition_lambda)))
        return self.hover_tilt_deg * (1.0 - lam) + self.cruise_tilt_deg * lam
