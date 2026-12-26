"""What a device sends about itself in the twinning test: its attitude in degrees, FRD, and what came with it. Immutable."""
from dataclasses import dataclass


@dataclass(frozen=True)
class AccelerationObservation:
    observed_at_unix_ms: int
    x_mps2: float
    y_mps2: float
    z_mps2: float
    includes_gravity: bool
    frame: str


@dataclass(frozen=True)
class GpsObservation:
    observed_at_unix_ms: int
    latitude_deg: float
    longitude_deg: float
    altitude_m: float | None
    altitude_reference: str | None
    # Accuracy is what a phone's location service reports about itself. A
    # sender that is not a phone -- a simulator feeding a position -- has no
    # such figure, and inventing one would read as a measurement.
    horizontal_accuracy_m: float | None
    vertical_accuracy_m: float | None


@dataclass(frozen=True)
class VehicleObservation:
    """What a vehicle reports about itself in one message: named raw readings
    (outputs in microseconds, shaft speeds in rpm and so on), not yet read as
    the parts of any particular airframe. `group` is the message it came in."""
    observed_at_unix_ms: int
    group: str
    readings: tuple


@dataclass(frozen=True)
class DeviceObservation:
    device_id: str
    seq: int
    sent_at_unix_ms: int
    roll_deg: float | None
    pitch_deg: float | None
    yaw_deg: float | None
    attitude_observed_at_unix_ms: int | None = None
    acceleration: AccelerationObservation | None = None
    gps: GpsObservation | None = None
    version: int = 1
    vehicle: VehicleObservation | None = None
