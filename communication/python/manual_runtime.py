"""The aircraft of a cockpit: a compiled flight model that follows a stick. Flown in C++: src/manual_runtime.cpp.

Each aircraft model has a library of its own. The library owns the whole state of a flight.
"""
import os

from communication.python.native_model_artifacts import artifact_path
from engine.contracts.pilot_vehicle import PilotVehicleCommand
from foundation.native import load

_native = load('manual_runtime')


def standard_library(root=None):
    """The library of a cockpit that names none: AERODT_UAM_MANUAL_LIBRARY, or the four-tilt aircraft of 1,600 kg."""
    return os.environ.get('AERODT_UAM_MANUAL_LIBRARY') or artifact_path('manual', 'conventional1600', root)


class ManualRuntime(_native.ManualRuntime):
    hand_turn = None  # what the autopilot may ask of this aircraft (m/s2, m/s); None is the turn every aircraft can fly

    def __init__(self, yaw=0, path=None, *, flight_weather=None):
        super().__init__(yaw, str(path or standard_library()), flight_weather)

    def apply_pilot_command(self, command, steps=12):
        """Translate one typed Pilot command at the Runtime technology edge."""
        if not isinstance(command, PilotVehicleCommand):
            raise TypeError('PilotVehicleCommand required')
        goal = command.guidance
        self.direct_power(command.direct_power)
        self.guidance(goal is not None, goal.heading_deg if goal else 0, goal.down_m if goal else 0, goal.speed_mps if goal else 0)
        return self.step(command.throttle, command.roll, command.pitch, command.flight_mode == 'fixed_wing', steps, yaw=command.yaw)
