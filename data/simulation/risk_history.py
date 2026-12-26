"""Bounded immutable past observations. Missing detections remain missing.

The history itself is C++: include/aerodt/data/simulation/risk_history.hpp. Its rows arrive here as RiskObservation.
"""
from dataclasses import dataclass
import math

from foundation.native import load

_native = load('risk_history')

RiskHistory, STEP = _native.RiskHistory, _native.STEP


@dataclass(frozen=True)
class RiskObservation:
    time: float
    position_ecef_m: tuple
    sigma_m: float
    covariance_basis: str
    basis: str
    age_steps: float


def finite(value):
    return isinstance(value,(int,float)) and math.isfinite(value)
