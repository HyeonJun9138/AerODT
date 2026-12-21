"""
Controller Module
=================
PID-based controller for the Electric Propulsion System.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import numpy as np

from dynamic.utils.module import Module


class PID(Module):
    """Discrete PID controller."""

    def __init__(self) -> None:
        super().__init__()
        self.db = {
            'P': 0.0,
            'I': 0.0,
            'D': 0.0,
        }

        # Differential states (persist across timesteps)
        self.dt: float = 0.01
        self.integral: float = 0.0
        self.previous_error: float = 0.0

    def get_PID(self, P: float, I: float, D: float) -> None:
        """Set PID gains."""
        self.db['P'] = P
        self.db['I'] = I
        self.db['D'] = D

    def reset(self) -> None:
        """Reset the PID controller internal state."""
        super().reset()
        self.integral = 0.0
        self.previous_error = 0.0

    def run(self, setpoint: float, measured: float) -> float:
        """Run the PID controller.

        Args:
            setpoint: Desired target value.
            measured: Current measured value.

        Returns:
            Controller output.
        """
        error = setpoint - measured
        self.integral += error * self.dt
        derivative = (error - self.previous_error) / self.dt
        output = (self.db['P'] * error
                  + self.db['I'] * self.integral
                  + self.db['D'] * derivative)
        self.previous_error = error

        self.vars = {
            'setpoint': setpoint,
            'measured': measured,
            'error': error,
            'integral': self.integral,
            'derivative': derivative,
            'output': output,
        }

        return output


class Controller(Module):
    """Controller for the EPS system (throttle passthrough or RPM PID)."""

    def __init__(self) -> None:
        super().__init__()
        self.throttle: float = 0.0
        self.pitch: float = 0.0
        self.rpm: float = 0.0
        self.mixture: float = 1.0
        self.magnetos: int = 3
        self.control_rpm = PID()

    def set_timestep(self, dt: float) -> None:
        """Set timestep for the internal PID controller."""
        self.control_rpm.dt = dt

    def run_rpm_control(self, rpm_cmd: float, rpm_measured: float) -> None:
        """Run RPM closed-loop control and update throttle."""
        output = self.control_rpm.run(setpoint=rpm_cmd, measured=rpm_measured)
        self.throttle = float(np.clip(output, 0.0, 1.0))

    def update_vars(self) -> None:
        """Snapshot controller state to the blackboard."""
        self.vars = {
            'throttle': self.throttle,
            'pitch': self.pitch,
            'rpm': self.rpm,
            'mixture': self.mixture,
            'magnetos': self.magnetos,
        }
