"""Which compiled flight model flies an aircraft, and the cockpit of a plan. The pilots' libraries are chosen in C++:
src/vehicle_execution.cpp."""
from pathlib import Path

from engine.contracts import flight_weather
from communication.python.manual_runtime import ManualRuntime
from communication.python.native_model_artifacts import artifact_path
from engine.dynamics.civil import aam_dynamics, aam_for_plan
from foundation.native import load
from models import vehicle_flight_models

_native = load('vehicle_execution')
_ROOT = Path(__file__).resolve().parents[4]


class VehiclePilotLibraries(_native.VehiclePilotLibraries):
    """Share loaded code only; every aircraft/forecast creates its own runtime."""

    def __init__(self, root=None):
        super().__init__(root or _ROOT, vehicle_flight_models.catalog(), aam_dynamics())


def _manual_path(binding, root):
    path = artifact_path('manual', binding.package.native_variant, root)
    probe = ManualRuntime(0., path)
    try:
        probe.step(steps=1)
        binding.check_observation(probe.actuator_observation(), first_tick=True)
    finally:
        probe.close()
    return path


def manual_for_plan(yaw, plan, root=None):
    weather = flight_weather.fields((plan.get('request') or {}).get('flight_weather'))
    binding = aam_for_plan(plan)
    runtime = ManualRuntime(yaw, _manual_path(binding, root), **weather)
    try:
        runtime.operating_speed(plan['aircraft']['cruise_speed_mps'])
        runtime.hand_turn = binding.package.hand_turn
    except BaseException:
        runtime.close()
        raise
    return runtime
