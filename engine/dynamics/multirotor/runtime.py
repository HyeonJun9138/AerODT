"""A multirotor flown by AeroDT's multirotor law, in the shape of DroneSim's runtime.

`MultirotorRuntime` answers what `communication.python.drone_runtime.DroneRuntime` answers, so DroneSim's flight layer can fly
it as it flies the native airframes. The flight is C++: include/aerodt/engine/dynamics/multirotor/multirotor_runtime.hpp says
how it flies. This file reads the package and puts the plant and the control law together.

What the native observation has, this one has under the same names (local north, east and up; the altitude is zero on the
skids); `rotors_rpm` has every rotor, in the package's rotor order (`model_info()["rotor_ids"]`), and `battery_pct` the
plant's state of charge. `multirotor` holds the rest: rotor by rotor thrust, torque, power and failure, the battery, the
power drawn, the wind at the aircraft now and the law's diagnostics. `wind_ned_mps` is the base wind.
"""

from foundation import native

from engine.simulation.control.simple_flight.multirotor_controller import MultirotorController

from .plant import MultirotorPlant

_native = native.load("multirotor_runtime")
WIND_PROFILES = ("steady", "gust", "veer", "natural")


class MultirotorRuntime(_native.MultirotorRuntime):
    """One independently stepped multirotor. Velocities are local north, east and up (m/s).

    `plant` is the aircraft itself (None once the runtime is closed), `controller` the law that flies it."""

    live_wind = True

    def __init__(self, model_id="volocity", *, heading_deg=0.0, home=(37.5665, 126.9780, 38.0),
                 wind_ned_mps=(0.0, 0.0, 0.0), wind_profile="steady", mass_kg=None, law_factory=None, dt=None,
                 altitude_m=0.0):
        """`altitude_m` above zero starts the flight hovering there instead of on the skids; `law_factory` builds the
        attitude law from the inertia tensor (`communication.python.vdt_control.VdtSimpleFlight` flies the C++ law)."""
        self.model_id = model_id
        self.plant = MultirotorPlant(model_id, mass_kg=mass_kg, dt=dt)
        self.airframe = self.plant.airframe
        self.profile = self.airframe.profile
        law = law_factory(tuple(self.airframe.inertia.ravel().tolist())) if law_factory else None
        self.controller = MultirotorController(self.airframe, law)
        super().__init__(self.plant, self.controller, heading_deg=heading_deg, home=home, wind_ned_mps=wind_ned_mps,
                         wind_profile=wind_profile, altitude_m=altitude_m)

    def close(self):
        self._close()
        self.plant = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
