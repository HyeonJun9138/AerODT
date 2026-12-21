"""Immutable measured actuator values, separate from navigation estimation."""
from dataclasses import dataclass


@dataclass(frozen=True)
class RotorObservation:
    id: str
    thrust_n: float
    speed_radps: float
    tilt_actual_rad: float


@dataclass(frozen=True)
class TiltObservation:
    id: str
    rotor_id: str
    command: float
    actual_rad: float
    target_rad: float | None = None
    rate_radps: float | None = None


@dataclass(frozen=True)
class SurfaceObservation:
    id: str
    actual_rad: float


@dataclass(frozen=True)
class ActuatorObservation:
    schema_version: int
    package_id: str
    package_version: str
    airframe: str
    physics_time_s: float
    rotors: tuple[RotorObservation, ...]
    tilts: tuple[TiltObservation, ...]
    surfaces: tuple[SurfaceObservation, ...]
    controller_id: str | None = None
    mass_kg: float | None = None
    manual_speed_limit_mps: float | None = None
    manual_operating_speed_mps: float | None = None
    commanded_speed_mps: float | None = None

    @classmethod
    def from_wire(cls, value):
        if value is None:
            return None
        return cls(value['schema_version'], value['package_id'], value['package_version'],
                   value['airframe'], value['physics_time_s'],
                   tuple(RotorObservation(id=key, **item) for key,item in value['rotors'].items()),
                   tuple(TiltObservation(id=key, **item) for key,item in value['tilts'].items()),
                   tuple(SurfaceObservation(id=key, **item) for key,item in value['surfaces'].items()),
                   value.get('controller_id'), value.get('mass_kg'), value.get('manual_speed_limit_mps'),
                   value.get('manual_operating_speed_mps'), value.get('commanded_speed_mps'))
