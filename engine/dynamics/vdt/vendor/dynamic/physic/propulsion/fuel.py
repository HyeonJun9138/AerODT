"""
Fuel System Module
==================
VFDS-style fuel tank and fuel-feed model for piston propulsion.

Author: LV Thang Nguyen
Date: 2026-04-27
"""

from __future__ import annotations

import csv
from dataclasses import dataclass
from typing import Dict, List, Optional

from dynamic.utils.module import Module


LB_PER_KG = 2.2046


@dataclass
class FuelTank:
    """Single liquid fuel tank state.

    Attributes:
        name: Tank identifier.
        tank_type: Tank type, normally ``FUEL``.
        feed_engine: Engine identifier fed by this tank.
        x: Structural X location (m).
        y: Structural Y location (m).
        z: Structural Z location (m).
        capacity_kg: Maximum fuel mass (kg).
        contents_kg: Current fuel mass (kg).
        density_lb_per_gal: Fuel density (lb/gal).
        unusable_kg: Unusable fuel mass (kg).
        initial_contents_kg: Database initial fuel mass (kg).
        priority: Feed priority. Zero means unselected/unavailable.
        selected: Whether the tank is selected for feed.
    """

    name: str
    tank_type: str
    feed_engine: str
    x: float
    y: float
    z: float
    capacity_kg: float
    contents_kg: float
    density_lb_per_gal: float
    unusable_kg: float
    initial_contents_kg: float
    priority: int
    selected: bool

    @property
    def usable_kg(self) -> float:
        """Return usable fuel mass above unusable fuel (kg)."""
        return max(0.0, self.contents_kg - self.unusable_kg)

    @property
    def pct_full(self) -> float:
        """Return tank fill percentage."""
        if self.capacity_kg <= 0.0:
            return 0.0
        return 100.0 * self.contents_kg / self.capacity_kg

    @property
    def contents_lb(self) -> float:
        """Return contents in pounds."""
        return self.contents_kg * LB_PER_KG

    @property
    def contents_gal(self) -> float:
        """Return contents in US gallons."""
        if self.density_lb_per_gal <= 0.0:
            return 0.0
        return self.contents_lb / self.density_lb_per_gal

    def drain(self, requested_kg: float) -> float:
        """Drain usable fuel from the tank.

        Args:
            requested_kg: Requested mass to drain (kg).

        Returns:
            Actual fuel mass drained (kg).
        """
        requested_kg = max(0.0, requested_kg)
        actual_kg = min(requested_kg, self.usable_kg)
        self.contents_kg -= actual_kg
        self.contents_kg = max(self.contents_kg, self.unusable_kg)
        return actual_kg

    def set_contents_kg(self, contents_kg: float) -> None:
        """Set tank contents, clamped to tank capacity."""
        self.contents_kg = max(self.unusable_kg, min(self.capacity_kg, contents_kg))

    def reset(self) -> None:
        """Reset contents to the database initial condition."""
        self.set_contents_kg(self.initial_contents_kg)


class FuelSystem(Module):
    """VFDS-style multi-tank fuel system.

    The system selects the lowest non-zero priority level containing usable,
    selected feed tanks, drains those tanks equally, and publishes aggregate
    and per-tank telemetry through ``vars``.
    """

    def __init__(self) -> None:
        super().__init__()
        self.dt = 0.01
        self.tanks: List[FuelTank] = []
        self.starved = True
        self.last_requested_kg = 0.0
        self.last_drained_kg = 0.0
        self.last_engine_id = "engine1"

    def load_db(self, filename: str) -> None:
        """Load tank definitions from a CSV database.

        Args:
            filename: Path to ``3_propulsion_tanks.csv``.
        """
        self.tanks = []
        with open(filename, "r", encoding="utf-8-sig") as f:
            reader = csv.DictReader(f)
            for row in reader:
                self.tanks.append(self._tank_from_row(row))
        self.starved = not self.has_fuel(self.last_engine_id)
        self.update_vars()

    def set_timestep(self, dt: float) -> None:
        """Set the fuel integration timestep (s)."""
        if dt <= 0.0:
            raise ValueError("FuelSystem timestep must be positive")
        self.dt = float(dt)

    def initialize(
        self,
        initial_contents_kg: Optional[Dict[str, float]] = None,
    ) -> None:
        """Initialize optional tank contents overrides.

        Args:
            initial_contents_kg: Mapping from tank name to contents (kg).
        """
        for tank in self.tanks:
            tank.reset()

        if initial_contents_kg:
            self.set_tank_contents(initial_contents_kg)
        self.starved = not self.has_fuel(self.last_engine_id)
        self.last_requested_kg = 0.0
        self.last_drained_kg = 0.0
        self.update_vars()

    def has_fuel(self, engine_id: str = "engine1") -> bool:
        """Return whether the engine has at least one usable feed tank."""
        return bool(self._active_feed_tanks(engine_id))

    def drain_for_engine(
        self,
        engine_id: str,
        m_dot_fuel_kg_s: float,
        dt: Optional[float] = None,
    ) -> float:
        """Drain fuel requested by an engine from active feed tanks.

        Args:
            engine_id: Engine identifier.
            m_dot_fuel_kg_s: Engine fuel mass flow (kg/s).
            dt: Optional timestep override (s).

        Returns:
            Total actual fuel drained (kg).
        """
        dt = self.dt if dt is None else float(dt)
        requested_kg = max(0.0, m_dot_fuel_kg_s) * max(0.0, dt)
        feed_tanks = self._active_feed_tanks(engine_id)

        self.last_engine_id = engine_id
        self.last_requested_kg = requested_kg
        self.last_drained_kg = 0.0

        if not feed_tanks:
            self.starved = True
            self.update_vars()
            return 0.0

        per_tank_kg = requested_kg / len(feed_tanks)
        self.last_drained_kg = sum(tank.drain(per_tank_kg) for tank in feed_tanks)
        self.starved = not self.has_fuel(engine_id)
        self.update_vars()
        return self.last_drained_kg

    def set_tank_contents(self, contents_kg: Dict[str, float]) -> None:
        """Set tank contents by tank name.

        Args:
            contents_kg: Mapping from tank name to contents (kg).
        """
        by_name = {tank.name: tank for tank in self.tanks}
        for name, contents in contents_kg.items():
            if name not in by_name:
                raise KeyError(f"Unknown fuel tank '{name}'")
            by_name[name].set_contents_kg(float(contents))
        self.starved = not self.has_fuel(self.last_engine_id)
        self.update_vars()

    def update_vars(self) -> None:
        """Publish fuel system aggregate and per-tank telemetry."""
        total_kg = sum(tank.contents_kg for tank in self.tanks)
        total_lb = total_kg * LB_PER_KG
        total_gal = sum(tank.contents_gal for tank in self.tanks)

        self.vars = {
            "total_kg": total_kg,
            "total_lb": total_lb,
            "total_gal": total_gal,
            "starved": self.starved,
            "last_requested_kg": self.last_requested_kg,
            "last_drained_kg": self.last_drained_kg,
        }

        for index, tank in enumerate(self.tanks):
            prefix = f"tank{index}"
            self.vars[f"{prefix}_name"] = tank.name
            self.vars[f"{prefix}_contents_kg"] = tank.contents_kg
            self.vars[f"{prefix}_contents_lb"] = tank.contents_lb
            self.vars[f"{prefix}_contents_gal"] = tank.contents_gal
            self.vars[f"{prefix}_pct_full"] = tank.pct_full
            self.vars[f"{prefix}_selected"] = tank.selected
            self.vars[f"{prefix}_priority"] = tank.priority
            self.vars[f"{prefix}_x"] = tank.x
            self.vars[f"{prefix}_y"] = tank.y
            self.vars[f"{prefix}_z"] = tank.z

    def _active_feed_tanks(self, engine_id: str) -> List[FuelTank]:
        """Return selected usable tanks at the current active priority."""
        candidates = [
            tank for tank in self.tanks
            if tank.tank_type == "FUEL"
            and tank.feed_engine == engine_id
            and tank.selected
            and tank.priority > 0
            and tank.usable_kg > 0.0
        ]
        if not candidates:
            return []
        priority = min(tank.priority for tank in candidates)
        return [tank for tank in candidates if tank.priority == priority]

    @staticmethod
    def _tank_from_row(row: Dict[str, str]) -> FuelTank:
        """Build a tank from a CSV row."""
        capacity_kg = FuelSystem._lb_to_kg(row.get("capacity_lb", "0"))
        contents_kg = FuelSystem._lb_to_kg(row.get("contents_lb", "0"))
        unusable_kg = FuelSystem._lb_to_kg(row.get("unusable_lb", "0"))

        return FuelTank(
            name=str(row.get("tank", "")).strip(),
            tank_type=str(row.get("type", "FUEL")).strip().upper(),
            feed_engine=str(row.get("feed_engine", "engine1")).strip(),
            x=float(row.get("x", 0.0)),
            y=float(row.get("y", 0.0)),
            z=float(row.get("z", 0.0)),
            capacity_kg=capacity_kg,
            contents_kg=max(unusable_kg, min(capacity_kg, contents_kg)),
            density_lb_per_gal=float(row.get("density_lb_per_gal", 6.02)),
            unusable_kg=unusable_kg,
            initial_contents_kg=max(unusable_kg, min(capacity_kg, contents_kg)),
            priority=int(float(row.get("priority", 1))),
            selected=FuelSystem._parse_bool(row.get("selected", "true")),
        )

    @staticmethod
    def _lb_to_kg(value: str) -> float:
        """Convert pounds mass to kilograms."""
        return float(value) / LB_PER_KG

    @staticmethod
    def _parse_bool(value: object) -> bool:
        """Parse a CSV boolean value."""
        if isinstance(value, bool):
            return value
        return str(value).strip().lower() in {"1", "true", "yes", "y"}
