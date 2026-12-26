"""AeroDT's control law flying the VDT delivery's plant, as one connection's aircraft.

The flight is C++: include/aerodt/engine/dynamics/vdt/vdt_runtime.hpp. It answers what `engine.runtime.vdt_kp2.Kp2Runtime`
answers (step, observe, set_cruise, the controller and the aircraft definition), so the flights built on that runtime
(VehicleTwin's tests and manual flight, DroneSim's VDT) fly this plant unchanged.
"""

from math import radians

from engine.runtime.vdt_kp2 import ticks_per_control
from engine.simulation.control.simple_flight.vdt_controller import Kp2Controller
from foundation.native import load

from .definition import VdtDefinition, vdt_aircraft
from .native_plant import NativeVdtPlant

_flown = load("flown_kp2")
_native = load("vdt_runtime")


class VdtRuntime(_native.VdtRuntime):
    """`plant` is the aircraft itself, `model` how the law reads it, `controller` the law that flies it."""

    def __init__(self, identifier, control_factory, *, heading_deg=0.0, home=(37.0, 127.0, 0.0),
                 wind_ned_mps=(0.0, 0.0, 0.0), wind_profile="steady", wind_field=None, dt=0.01, **unused):
        # `unused`: what Kp2Runtime also takes for the earlier delivery (package, aero_setup, aero_source,
        # original_fdm); this plant flies the delivery's database as it is.
        wind = _flown.Kp2Wind(wind_ned_mps, wind_profile, wind_field)
        control_ticks = ticks_per_control(dt)
        self.plant = NativeVdtPlant(vdt_aircraft(identifier), dt=dt, cg="database", drive_substeps="auto", ground_substeps="auto")
        self.model = m = VdtDefinition(identifier, self.plant)
        self.home = tuple(float(v) for v in home)
        law = control_factory(m.inertia)
        stand = _native.VdtStand(self.plant, m, home=self.home, heading_deg=heading_deg, wind=wind)
        self.controller = Kp2Controller(m, law, radians(heading_deg), control_ticks=control_ticks)
        super().__init__(stand, identifier=identifier, profile=m.profile, plant=self.plant, model=m, controller=self.controller,
                         wind=wind)
        self.catalog = frozenset(self._properties())

    def feedback(self):
        """What the control law gets to see of this moment, and what its rotors can give."""
        return dict(self._feedback(), available_rps=self._available_rps, thrust_capacity=self._thrust_capacity,
                    rotor_blade=self._rotor_blade)

    def close(self):
        self._close()
        self.plant = None
