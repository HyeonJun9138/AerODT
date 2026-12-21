"""
Fixed-Wing Control Allocator
============================
Maps normalized fixed-wing control demands to Dynamic actuator commands.

Author: LV Thang Nguyen
Date: 2026-05-16
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class FixedWingActuatorLimits:
    """Physical actuator limits for the fixed-wing allocator."""

    surface_limit_deg: float = 20.0
    throttle_min: float = 0.0
    throttle_max: float = 1.0


class ControlAllocatorFW:
    """Allocate generalized fixed-wing demands to surface commands.

    The kp2b fixed-wing actuator convention is:
    positive roll demand -> negative ``ail`` command,
    positive pitch demand -> negative symmetric ruddervator,
    positive yaw demand -> left ruddervator down / right ruddervator up.
    """

    def __init__(self, limits: FixedWingActuatorLimits | None = None, rotors_config: dict | None = None) -> None:
        self.limits = limits or FixedWingActuatorLimits()
        self.rotors_config = rotors_config or {}
        self.status = {
            "surface_saturated": False,
            "throttle_saturated": False,
        }

    def allocate(
        self,
        roll: float,
        pitch: float,
        yaw: float,
        throttle: float,
    ) -> dict[str, float]:
        """Return an FDM-compatible actuator dictionary.

        Args:
            roll: Normalized roll moment demand ``[-1, 1]``.
            pitch: Normalized pitch moment demand ``[-1, 1]``.
            yaw: Normalized yaw moment demand ``[-1, 1]``.
            throttle: Normalized pusher throttle demand ``[0, 1]``.

        Returns:
            FDM actuator command dictionary.
        """
        roll_cmd = self._clamp(float(roll), -1.0, 1.0)
        pitch_cmd = self._clamp(float(pitch), -1.0, 1.0)
        yaw_cmd = self._clamp(float(yaw), -1.0, 1.0)
        throttle_cmd = self._clamp(
            float(throttle),
            self.limits.throttle_min,
            self.limits.throttle_max,
        )

        limit = abs(float(self.limits.surface_limit_deg))
        ail = -roll_cmd * limit
        elevator = -pitch_cmd * limit
        rudder = yaw_cmd * limit
        lrv = self._clamp(elevator - rudder, -limit, limit)
        rrv = self._clamp(elevator + rudder, -limit, limit)

        self.status = {
            "surface_saturated": any(
                abs(value) >= limit - 1e-9 for value in (ail, lrv, rrv)
            ),
            "throttle_saturated": (
                abs(throttle_cmd - float(throttle)) > 1e-9
            ),
        }

        actuators = {
            "lrv": lrv,
            "rrv": rrv,
            "ail": ail,
        }

        if self.rotors_config:
            for r_id, r_data in self.rotors_config.items():
                throttle_act = r_data.get('throttle_actuator', f"throttle{r_id[-1]}")
                if r_data.get('fw_active', False):
                    actuators[throttle_act] = throttle_cmd
                else:
                    actuators[throttle_act] = 0.0
                
                if r_data.get('is_tiltable', False):
                    tilt_act = r_data.get('tilt_actuator', 'none')
                    if tilt_act != 'none':
                        actuators[tilt_act] = float(r_data.get('fw_pitch', 0.0))
        else:
            actuators.update({
                "throttle1": throttle_cmd,
                "throttle2": 0.0,
                "throttle3": throttle_cmd,
                "throttle4": 0.0,
                "tilt_L": 0.0,
                "tilt_R": 0.0,
            })

        return actuators

    def get_status(self) -> dict[str, bool]:
        """Return allocator saturation flags from the latest allocation."""
        return dict(self.status)

    @staticmethod
    def _clamp(value: float, lo: float, hi: float) -> float:
        return max(lo, min(hi, value))
