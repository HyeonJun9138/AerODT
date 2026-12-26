"""Depth sensors that look at the deck: rays cast at the scene's shapes, with noise, gaps and clutter.

The rig comes from the model package ``landing_assist_sensors`` (mounts, fields of view, ray counts, ranges,
noise). A sweep casts every healthy sensor's rays at one time and returns what each saw as a ``SensorSweep``.
Calculated in C++: src/sensors.cpp (the sweep), src/sensors_rays.cpp, src/sensors_rig.cpp.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from foundation.native import load

DEFAULT_RIG = Path(__file__).resolve().parents[3] / "models/packages/landing_assist_sensors/v1/sensor_rig.json"

_native = load('sensors')
BODY_HEIGHT_M, DUST_HEIGHT_M = _native.BODY_HEIGHT_M, _native.DUST_HEIGHT_M
# Ids a ray can report besides an object's: the deck or the ground below it, clutter, nothing, and the vehicle itself.
SURFACE, CLUTTER, NOTHING, SELF_ID = _native.SURFACE, _native.CLUTTER, _native.NOTHING, _native.SELF_ID
self_shapes = _native.self_shapes
cast = _native.cast
sweep = _native.sweep


class SensorRig(_native.SensorRig):
    @classmethod
    def load(cls, path=DEFAULT_RIG):
        return cls(json.loads(Path(path).read_text(encoding="utf-8")))


@dataclass(frozen=True)
class Conditions:
    """What the weather, the downwash and the equipment do to a sweep."""
    fog: float = 0.          # 0..1: range shrinks to 35% and more returns are lost at 1
    dust: float = .25        # 0..1: downwash dust near the deck (a little is always there)
    rain: float = 0.         # 0..1: returns from drops in the air
    faults: tuple[str, ...] = ()
    latency_s: float = 0.    # extra processing delay on every onboard sensor
    link_lost: bool = False  # the vertiport's data link is down

    def describe(self):
        return {"fog": self.fog, "dust": self.dust, "rain": self.rain, "faults": list(self.faults),
                "latency_s": self.latency_s, "link_lost": self.link_lost}
