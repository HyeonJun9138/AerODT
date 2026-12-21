"""Landing assist: what a sweep of the landing sensors hands perception, and the pad it looks at.

The simulation fills these; the perception in ``intelligence.prediction.uam.landing_assist`` reads them.
Coordinates are the deck frame (ADR 20261123_uam_landing_assist): origin at the centre of the
touchdown and lift-off area (TLOF) on the deck surface, x along the vertiport heading, y to its
left, z up, in metres.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np


@dataclass(frozen=True)
class PadGeometry:
    """The pad and the deck round it, as the map (the vertiport's own twin) knows them."""
    tlof_radius_m: float
    fato_radius_m: float
    safety_radius_m: float
    deck_bounds_m: tuple[float, float, float, float]  # x_min, x_max, y_min, y_max
    deck_height_m: float
    vehicle_d_m: float


@dataclass(frozen=True)
class SensorSweep:
    """One sensor's returns from one sample time.

    ``measured_s`` is when the sensor sampled the scene, ``delivered_s`` when perception may use it
    (later by any latency or data-link delay). ``points`` are the returns in the deck frame and
    ``origin`` where the sensor stood. ``truth_ids`` exists only in simulation (what each ray hit,
    -1 the deck or ground, -2 clutter); perception never reads it, training does.
    """
    sensor_id: str
    measured_s: float
    delivered_s: float
    origin: tuple[float, float, float]
    points: np.ndarray
    truth_ids: np.ndarray | None = field(default=None, compare=False)


@dataclass(frozen=True)
class SensorState:
    """What a sensor is doing at a frame, for the observation panel."""
    sensor_id: str
    label: str
    status: str  # "ok", "fault", "delayed", "link_lost"
    latency_s: float
    returns: int
