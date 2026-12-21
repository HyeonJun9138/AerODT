"""The one contract a flight-dynamics engine answers to, whatever flies behind it.

An engine advances a vehicle by its own fixed step from actuator commands and says where the vehicle is in SI
units: metres, seconds, radians, in a north-east-down frame from the engine's origin and a forward-right-down
body frame. What is particular to an engine (rotor speeds, battery, aerodynamic angles table by table) is its
telemetry, read by those who know the engine; a consumer that only flies the vehicle needs `FlightState` alone.
"""

from dataclasses import dataclass
from typing import Mapping, Protocol, runtime_checkable


@dataclass(frozen=True, slots=True)
class FlightState:
    time_s: float
    position_ned_m: tuple[float, float, float]
    velocity_ned_mps: tuple[float, float, float]
    velocity_body_mps: tuple[float, float, float]
    attitude_rad: tuple[float, float, float]  # roll, pitch, yaw
    rates_radps: tuple[float, float, float]  # p, q, r
    airspeed_mps: float
    alpha_rad: float
    beta_rad: float
    on_ground: bool

    @property
    def altitude_m(self):
        return -self.position_ned_m[2]


@runtime_checkable
class Plant(Protocol):
    """`engine` is the engine's id in catalog.json; `dt` the step, in seconds, `step` advances by."""

    engine: str
    dt: float

    def reset(self, **initial) -> None: ...

    def step(self, controls: Mapping[str, float] | None = None) -> None: ...

    def state(self) -> FlightState: ...

    def telemetry(self) -> Mapping: ...
