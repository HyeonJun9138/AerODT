"""
VTOL Mode Manager
=================
State holder for VTOL regime, blend, and safety telemetry.

Author: LV Thang Nguyen
Date: 2026-05-20
"""

from __future__ import annotations

from dataclasses import dataclass


VTOL_MC = "VTOL_MC"
VTOL_TRANS_FW = "VTOL_TRANS_FW"
VTOL_FW = "VTOL_FW"
VTOL_TRANS_MC = "VTOL_TRANS_MC"
VTOL_MODES = frozenset({VTOL_MC, VTOL_TRANS_FW, VTOL_FW, VTOL_TRANS_MC})
TRANSITION_MODES = frozenset({VTOL_TRANS_FW, VTOL_TRANS_MC})


@dataclass
class VTOLManager:
    """Own the physical VTOL regime state and public telemetry."""

    vtol_mode: str = VTOL_MC
    transition_lambda: float = 0.0
    tilt_angle_deg: float = 90.0
    quadchute_active: bool = False
    transition_start_time: float | None = None
    transition_elapsed_s: float = 0.0
    transition_reason: str = ""

    def reset(self) -> None:
        """Return to pure multicopter hover configuration."""
        self.vtol_mode = VTOL_MC
        self.transition_lambda = 0.0
        self.tilt_angle_deg = 90.0
        self.quadchute_active = False
        self.transition_start_time = None
        self.transition_elapsed_s = 0.0
        self.transition_reason = ""

    def set_mode(self, mode: str) -> None:
        """Validate and set the physical VTOL regime."""
        mode = str(mode).upper()
        if mode not in VTOL_MODES:
            raise ValueError(f"Unknown VTOL mode: {mode}")
        self.vtol_mode = mode

    def request_transition(self, mode: str, sim_time: float) -> None:
        """Enter or continue a transition regime without resetting its timer."""
        mode = str(mode).upper()
        if mode not in TRANSITION_MODES:
            raise ValueError(f"Transition mode expected, got: {mode}")
        if self.vtol_mode != mode or self.transition_start_time is None:
            self.vtol_mode = mode
            self.transition_start_time = float(sim_time)
            self.transition_elapsed_s = 0.0
            self.transition_reason = mode
            self.quadchute_active = False

    def update_transition(
        self,
        transition_lambda: float,
        tilt_angle_deg: float,
        sim_time: float,
        reason: str = "",
    ) -> None:
        """Publish transition blend and timing telemetry."""
        self.transition_lambda = self._clamp01(transition_lambda)
        self.tilt_angle_deg = float(tilt_angle_deg)
        if self.transition_start_time is None:
            self.transition_start_time = float(sim_time)
        self.transition_elapsed_s = max(
            0.0,
            float(sim_time) - float(self.transition_start_time),
        )
        if reason:
            self.transition_reason = str(reason)

    def complete_transition(self, mode: str, tilt_angle_deg: float) -> None:
        """Finalize a transition into a pure VTOL regime."""
        mode = str(mode).upper()
        if mode == VTOL_MC:
            self.vtol_mode = VTOL_MC
            self.transition_lambda = 0.0
        elif mode == VTOL_FW:
            self.vtol_mode = VTOL_FW
            self.transition_lambda = 1.0
        else:
            raise ValueError(f"Pure VTOL mode expected, got: {mode}")
        self.tilt_angle_deg = float(tilt_angle_deg)
        self.transition_start_time = None
        self.transition_elapsed_s = 0.0
        self.transition_reason = ""
        self.quadchute_active = False

    def activate_quadchute(self, sim_time: float, tilt_angle_deg: float) -> None:
        """Force an emergency reversion to rotor-borne multicopter mode."""
        self.vtol_mode = VTOL_MC
        self.transition_lambda = 0.0
        self.tilt_angle_deg = float(tilt_angle_deg)
        self.quadchute_active = True
        self.transition_start_time = float(sim_time)
        self.transition_elapsed_s = 0.0
        self.transition_reason = "QUADCHUTE"

    def set_pure_backend(self, backend: str, tilt_angle_deg: float) -> None:
        """Publish deterministic telemetry for pure MC or FW backend control."""
        backend = str(backend).upper()
        if backend == "MC":
            self.vtol_mode = VTOL_MC
            self.transition_lambda = 0.0
        elif backend == "FW":
            self.vtol_mode = VTOL_FW
            self.transition_lambda = 1.0
        else:
            raise ValueError(f"Unknown backend: {backend}")
        self.tilt_angle_deg = float(tilt_angle_deg)
        self.quadchute_active = False
        self.transition_start_time = None
        self.transition_elapsed_s = 0.0
        self.transition_reason = ""

    def as_dict(self) -> dict[str, object]:
        """Return blackboard-safe VTOL telemetry."""
        return {
            "vtol_mode": self.vtol_mode,
            "transition_lambda": float(self.transition_lambda),
            "tilt_angle_deg": float(self.tilt_angle_deg),
            "quadchute_active": bool(self.quadchute_active),
            "transition_elapsed_s": float(self.transition_elapsed_s),
            "transition_reason": self.transition_reason,
        }

    @staticmethod
    def _clamp01(value: float) -> float:
        return max(0.0, min(1.0, float(value)))
