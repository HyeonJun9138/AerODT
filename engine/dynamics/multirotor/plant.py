"""A multirotor's six degrees of freedom, with every rotor, motor and the battery.

Calculated in C++ (src/multirotor_plant.cpp, whose header describes the model); this file reads the package and
answers as the plant contract (`engine/dynamics/plant.py`) asks.

Commands are rotor speeds (`{"rotor_speed_radps": [...]}`, rad/s). Units SI, NED, body forward-right-down.
"""

from foundation import native

from ..plant import FlightState
from .airframe import load
from .battery import Battery

_native = native.load("multirotor_plant")


class MultirotorPlant(_native.MultirotorPlant):
    engine = _native.ENGINE_ID

    def __init__(self, model_id="volocity", *, dt=None, mass_kg=None, airframe=None):
        a = airframe if airframe is not None else load(model_id, mass_kg=mass_kg)
        super().__init__(a, float(dt if dt is not None else a.profile["step_s"]), Battery(**a.data["battery"]))

    def state(self):
        return FlightState(*self._state())
