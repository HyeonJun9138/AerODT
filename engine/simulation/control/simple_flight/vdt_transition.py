"""KP-2 conversion references. The controller still owns stability and allocation.

The motion of the hinges and the scenarios are C++: include/aerodt/engine/control/vdt_transition.hpp.
"""

from foundation.native import load
from models.vdt_kp2 import TRANSITION_MODES

_native = load('vdt_transition')
smooth_progress = _native.smooth_progress
NacellePair = _native.NacellePair


def transition_options(direction):
    """The scenarios of one direction with their names for the screen."""
    return [
        dict(id=key, name=item.get(f"{direction}_name", item["name"]),
             name_en=item.get(f"{direction}_name_en", item["name_en"]))
        for key, item in TRANSITION_MODES.items() if not (direction == "forward" and item.get("reverse_only"))
    ]


class Kp2Transition(_native.Kp2Transition):
    """`tuning` is the `transition_tuning` of the aircraft's profile, which the law and the routes read as well."""

    def __init__(self, tuning):
        super().__init__(tuning)
        self.tuning = tuning
