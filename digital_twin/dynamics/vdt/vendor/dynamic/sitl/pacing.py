"""Pace fixed-step simulation without changing controller or physics time.

Human author: LGM (project owner)
Implementation assistance: Codex
Date: 2026-11-13
"""

from __future__ import annotations

import math
import time
from typing import Any


def validate_simulation_speed(value: Any) -> float:
    """Accept only the supported numerical wall-clock speed factors."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("Simulation speed must be 1, 2 or 4")
    speed = float(value)
    if not math.isfinite(speed) or speed not in (1.0, 2.0, 4.0):
        raise ValueError("Simulation speed must be 1, 2 or 4")
    return speed


class SimulationPacer:
    """Keep all integration steps, including when a target speed is unattainable."""

    def __init__(self, dt: float, speed: float = 1.0) -> None:
        if not math.isfinite(dt) or dt <= 0:
            raise ValueError("dt must be finite and greater than zero")
        self.dt = dt
        self.speed = validate_simulation_speed(speed)
        self.next_step = time.monotonic()
        self.effective_speed = 0.0
        self._meter_wall = self.next_step
        self._meter_sim = 0.0

    @property
    def wall_step(self) -> float:
        return self.dt / self.speed

    def reset(self, sim_time: float, now: float | None = None) -> None:
        """Rebase on commands, pause/resume and mission resets, without a jump."""
        stamp = time.monotonic() if now is None else now
        self.next_step = stamp
        self._meter_wall = stamp
        self._meter_sim = sim_time
        self.effective_speed = 0.0

    def set_speed(self, speed: float, sim_time: float,
                  now: float | None = None) -> None:
        self.speed = validate_simulation_speed(speed)
        self.reset(sim_time, now)

    def steps_due(self, now: float) -> int:
        if now < self.next_step:
            return 0
        # Limit a batch so that command processing remains responsive. The
        # unprocessed backlog stays in next_step; no physics step is dropped.
        return min(int((now - self.next_step) / self.wall_step) + 1,
                   max(1, math.ceil(0.1 / self.dt)))

    def advance(self) -> None:
        self.next_step += self.wall_step

    def measure(self, sim_time: float, now: float) -> float:
        elapsed = now - self._meter_wall
        if elapsed >= 1.0:
            self.effective_speed = max(0.0, (sim_time - self._meter_sim) / elapsed)
            self._meter_wall, self._meter_sim = now, sim_time
        return self.effective_speed
