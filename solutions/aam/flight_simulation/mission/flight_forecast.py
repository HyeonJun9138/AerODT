"""Where a multirotor flight goes over the next seconds: the airframe's response model flown ahead of the flight.

The calculation is C++ (include/aerodt/solutions/aam/flight_simulation/flight_forecast.hpp says how it goes): `PilotLayer` is
followed beside the flight, `FlightForecast` flies on from there. The figures of the response are kept here. They are fitted
to the native airframe (flight_response.json, written by data/workspace/logs/runs/20261212-weekend/tools/forecast_fit.py) and
checked against it (tests/integration/test_drone_flight_forecast.py).
"""
from dataclasses import dataclass
import json
from pathlib import Path

from foundation.native import load

_native = load("flight_forecast")
PilotLayer = _native.PilotLayer
FlightForecast = _native.FlightForecast
HEADING_LEAD_RAD = _native.HEADING_LEAD_RAD
GRAVITY_MPS2 = _native.GRAVITY_MPS2

RESPONSES = Path(__file__).with_name("flight_response.json")


@dataclass(frozen=True)
class FlightResponse:
    """One airframe's response to a velocity command.

    The first four are the pilot layer's own limits (the airframe package's pilot-response) and `max_tilt_deg` its
    tilt limit. The rest are fitted: `response_s` the pilot layer's own figure for how long the velocity loop takes
    (what it previews and stops by), `velocity_s` the time the velocity loop takes to close an error, `attitude_s`
    the lag of the tilt behind what is asked, `drag_per_s` and `drag_per_m` the deceleration per m/s and per (m/s)
    squared of speed through the air, `climb_s` the lag of the climb, `heading_radps` and `heading_damping` the
    natural frequency and damping of the heading.
    """
    acceleration_mps2: float
    brake_mps2: float
    vertical_mps2: float
    yaw_acceleration_deg_s2: float
    max_tilt_deg: float
    response_s: float = .6
    velocity_s: float = .6
    attitude_s: float = .15
    drag_per_s: float = .03
    drag_per_m: float = .002
    climb_s: float = .25
    heading_radps: float = 6.6
    heading_damping: float = .42

    @classmethod
    def of(cls, model_id, path=RESPONSES):
        """The fitted response of a model, or None when none was fitted for it."""
        if not path.is_file():
            return None
        row = json.loads(path.read_text(encoding="utf-8"))["models"].get(model_id)
        return cls(**row["response"]) if row else None
