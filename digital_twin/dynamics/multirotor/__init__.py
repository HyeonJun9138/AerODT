"""Fixed-pitch multirotors on a Python six-degree-of-freedom plant (`multirotor_python` in catalog.json).

    airframe.py   the package (`model_library/packages/vehicles/air/multirotor/<id>/`): mass, inertia, rotors,
                  motors, battery, drag, skids, and the control profile
    rotor.py      fixed-pitch rotors (blade element with axial momentum) and their motors, all at once in numpy
    plant.py      MultirotorPlant: the plant contract (plant.Plant), commanded by rotor speeds
    runtime.py    MultirotorRuntime: DroneSim's runtime shape, flown by AeroDT's multirotor law
                  (digital_twin/simulation/control/simple_flight/multirotor_controller.py)
"""

from .airframe import Airframe, load
from .plant import MultirotorPlant

__all__ = ["Airframe", "MultirotorPlant", "load"]
