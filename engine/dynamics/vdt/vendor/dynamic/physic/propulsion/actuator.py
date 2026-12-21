"""
Actuator Dynamics Module
========================
Discretized 1st, 2nd, and 3rd order actuator dynamics models.
Refactored for step-by-step Runge-Kutta numerical integration
compatible with the EPS timestep loop.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

from typing import Optional

from dynamic.utils.module import Module


class Actuator(Module):
    """Actuator dynamic response model (1st, 2nd, or 3rd order)."""

    def __init__(self, order: int = 2) -> None:
        """
        Args:
            order: The dynamic order of the actuator (1, 2, or 3). Default is 2.
        """
        super().__init__()
        self.orderChoice = order
        self.dt: float = 0.01

        # Base configuration parameters (DB)
        self.db = {
            'K': 1.0,         # Gain
            'tau': 0.2,       # Time constant (used for 1st order)
            'zeta': 0.5,      # Damping ratio (dominant)
            'zeta2': 0.5,     # Secondary damping ratio (3rd order only)
            'wn': 5.0,        # Natural frequency
        }

        # Differential States
        self.y: float = 0.0
        self.ydot: float = 0.0
        self.yddot: float = 0.0

    def set_parameters(self, K: float = 1.0, tau: float = 0.2,
                       zeta: float = 0.5, wn: Optional[float] = None,
                       zeta2: Optional[float] = None) -> None:
        """Configure actuator dynamics manually without a CSV DB."""
        self.db['K'] = K
        self.db['tau'] = tau
        self.db['zeta'] = zeta
        self.db['zeta2'] = zeta2 if zeta2 is not None else zeta

        if wn is not None:
            self.db['wn'] = wn
        else:
            if tau != 0:
                self.db['wn'] = 1.0 / tau
            else:
                self.db['wn'] = 100.0

    def reset(self) -> None:
        """Reset internal state vectors."""
        super().reset()
        self.y = 0.0
        self.ydot = 0.0
        self.yddot = 0.0

    def run(self, input_val: float) -> None:
        """Advance the actuator state by one timestep.

        Args:
            input_val: Target command value.
        """
        if self.orderChoice == 1:
            self._dynamic_1rd(input_val)
        elif self.orderChoice == 2:
            self._dynamic_2rd(input_val)
        elif self.orderChoice == 3:
            self._dynamic_3rd(input_val)
        else:
            raise ValueError(f"Unsupported actuator order: {self.orderChoice}")

        self.vars = {
            'input': input_val,
            'y': self.y,
            'ydot': self.ydot,
            'yddot': self.yddot,
            'error': input_val - self.y,
        }

    def _dynamic_1rd(self, u: float) -> None:
        """Step integration for 1st order system using RK4."""
        tau = self.db['tau']
        K = self.db['K']

        def deriv(y_val):
            return (-y_val + K * u) / tau

        k1 = deriv(self.y)
        k2 = deriv(self.y + 0.5 * self.dt * k1)
        k3 = deriv(self.y + 0.5 * self.dt * k2)
        k4 = deriv(self.y + self.dt * k3)

        self.y += (self.dt / 6.0) * (k1 + 2*k2 + 2*k3 + k4)
        self.ydot = deriv(self.y)

    def _dynamic_2rd(self, u: float) -> None:
        """Step integration for 2nd order system using RK4."""
        K = self.db['K']
        zeta = self.db['zeta']
        wn = self.db['wn']

        def derivatives(state):
            y, ydot = state
            yddot = -2 * zeta * wn * ydot - (wn ** 2) * y + K * (wn ** 2) * u
            return ydot, yddot

        s0 = (self.y, self.ydot)

        k1 = derivatives(s0)
        k2 = derivatives((s0[0] + 0.5 * self.dt * k1[0], s0[1] + 0.5 * self.dt * k1[1]))
        k3 = derivatives((s0[0] + 0.5 * self.dt * k2[0], s0[1] + 0.5 * self.dt * k2[1]))
        k4 = derivatives((s0[0] + self.dt * k3[0], s0[1] + self.dt * k3[1]))

        self.y += (self.dt / 6.0) * (k1[0] + 2*k2[0] + 2*k3[0] + k4[0])
        self.ydot += (self.dt / 6.0) * (k1[1] + 2*k2[1] + 2*k3[1] + k4[1])
        _, self.yddot = derivatives((self.y, self.ydot))

    def _dynamic_3rd(self, u: float) -> None:
        """Step integration for 3rd order system using RK4."""
        K = self.db['K']
        zeta1 = self.db['zeta']
        zeta2 = self.db['zeta2']
        wn = self.db['wn']

        def derivatives(state):
            y, ydot, yddot = state
            dx3dt = -2 * zeta2 * wn * yddot - 2 * zeta1 * (wn ** 2) * ydot - (wn ** 3) * y + K * (wn ** 3) * u
            return ydot, yddot, dx3dt

        s0 = (self.y, self.ydot, self.yddot)

        k1 = derivatives(s0)
        s1 = tuple(s0[i] + 0.5 * self.dt * k1[i] for i in range(3))
        k2 = derivatives(s1)
        s2 = tuple(s0[i] + 0.5 * self.dt * k2[i] for i in range(3))
        k3 = derivatives(s2)
        s3 = tuple(s0[i] + self.dt * k3[i] for i in range(3))
        k4 = derivatives(s3)

        self.y += (self.dt / 6.0) * (k1[0] + 2*k2[0] + 2*k3[0] + k4[0])
        self.ydot += (self.dt / 6.0) * (k1[1] + 2*k2[1] + 2*k3[1] + k4[1])
        self.yddot += (self.dt / 6.0) * (k1[2] + 2*k2[2] + 2*k3[2] + k4[2])
