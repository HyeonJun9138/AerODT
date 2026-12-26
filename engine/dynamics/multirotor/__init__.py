"""Fixed-pitch multirotors on their own six-degree-of-freedom plant (engine `multirotor_python` in catalog.json).

The plant is calculated in C++ (include/ and src/); the Python files of the same names read the package and hand the
C++ on:

    airframe.py   the package (`models/packages/vehicles/air/multirotor/<id>/`): mass, inertia, rotors, motors,
                  battery, drag, skids, and the control profile
    rotor.py      fixed-pitch rotors (blade element with axial momentum) and their motors
    battery.py    the battery: open-circuit voltage and an internal resistance
    plant.py      MultirotorPlant: the plant contract (engine/dynamics/plant.py), commanded by rotor speeds
    runtime.py    MultirotorRuntime: DroneSim's runtime shape, flown by AeroDT's multirotor law
                  (engine/simulation/control/simple_flight/multirotor_controller.py)
    performance.py  endurance and range from the measured power
"""

from .airframe import Airframe, load
from .plant import MultirotorPlant

__all__ = ["Airframe", "MultirotorPlant", "load"]
