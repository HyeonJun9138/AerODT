"""
VTOL Type Abstraction
=====================
Vehicle-configuration hooks for multi-mode control.

Author: LV Thang Nguyen
Date: 2026-05-20
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class VTOLType:
    """Base vehicle-specific VTOL behavior contract."""

    rotors_config: dict[str, dict[str, Any]] = field(default_factory=dict)
    hover_tilt_deg: float = 90.0
    cruise_tilt_deg: float = 0.0

    def set_rotors_config(self, rotors_config: dict[str, Any]) -> None:
        """Store the aircraft rotor configuration from the aircraft database."""
        self.rotors_config = dict(rotors_config or {})

    def tilt_defaults(self, regime: str) -> dict[str, float]:
        """Return tilt actuator defaults for a pure VTOL regime."""
        regime = str(regime).upper()
        if regime == "VTOL_FW":
            default_pitch = self.cruise_tilt_deg
            pitch_key = "fw_pitch"
        else:
            default_pitch = self.hover_tilt_deg
            pitch_key = "mc_pitch"

        defaults: dict[str, float] = {}
        for rotor in self.rotors_config.values():
            if not bool(rotor.get("is_tiltable", False)):
                continue
            actuator = str(rotor.get("tilt_actuator", "none"))
            if actuator == "none":
                continue
            defaults[actuator] = float(rotor.get(pitch_key, default_pitch))
        return defaults

    def transition_controls(
        self,
        fdm_vars: dict[str, Any],
        setpoint: dict[str, Any],
        sim_time: float,
    ) -> dict[str, float]:
        """Placeholder for future transition-specific actuator scheduling."""
        _ = (fdm_vars, setpoint, sim_time)
        raise NotImplementedError(
            "VTOL transition control is planned for Phase 12 Task 2."
        )
