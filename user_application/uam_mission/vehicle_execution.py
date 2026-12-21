"""Assemble aircraft-specific native execution from immutable model selections."""
from threading import Lock

from digital_twin.contracts import flight_weather
from communication.python.manual_runtime import ManualRuntime
from communication.python.native_pilot import NativePilotLibrary
from communication.python.native_model_artifacts import artifact_path
from digital_twin.dynamics.civil import aam_for_plan, aam_model


class VehiclePilotLibraries:
    """Share loaded code only; every aircraft/forecast creates its own runtime."""
    tunable = True

    def __init__(self, root=None, *, weather=False):
        self.weather = weather
        self.root = root
        self._libraries = {}
        self._lock = Lock()

    def for_weather(self, enabled):
        # Keep the per-package probes and loaded DLLs scoped to their ABI.
        return self if self.weather == enabled else VehiclePilotLibraries(self.root, weather=enabled)

    def for_model(self, identifier):
        binding = aam_model(identifier)
        selected = binding.package
        with self._lock:
            if selected.cache_key not in self._libraries:
                path = artifact_path('pilot', selected.native_variant, self.root, weather=self.weather)
                library = NativePilotLibrary(path)
                # Test the actual binary once, on a disposable handle. No live clock is advanced.
                probe = library.create([(0, 0, -10, 2, 0, 3)], 0., 0.)
                try:
                    probe.advance(binding.step_s)
                    binding.check_observation(probe.actuator_observation(), first_tick=True)
                finally:
                    probe.close()
                self._libraries[selected.cache_key] = library
            return self._libraries[selected.cache_key]


def _manual_path(binding, root, *, weather=False):
    path = artifact_path('manual', binding.package.native_variant, root, weather=weather)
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
    path = _manual_path(binding, root, weather=True) if weather else _manual_path(binding, root)
    runtime = ManualRuntime(yaw, path, **weather)
    try:
        runtime.operating_speed(plan['aircraft']['cruise_speed_mps'])
    except BaseException:
        runtime.close()
        raise
    return runtime
