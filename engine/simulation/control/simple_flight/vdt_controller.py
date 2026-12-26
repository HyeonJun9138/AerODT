"""The control law that flies a KP-2: from its wheels into a hover, onto the wing and back.

The law is C++: include/aerodt/engine/control/vdt_controller.hpp. The runtimes hand it what they measured and read what the
actuators get.
"""

from foundation.native import load
from models.vdt_kp2 import REAR_MOTOR_SCHEDULE

from .vdt_transition import Kp2Transition

_native = load('vdt_controller')
approach = _native.approach
# The control law's fixed numbers that a tuning preset may change (profiles.json `tuning_presets`), described in `ControlLimits`.
LIMITS = _native.LIMITS
# After a touchdown: how long the collective comes down onto the wheels and the rotors run at idle, and with which share of the weight.
GROUND_LOWER_S, GROUND_IDLE_S = _native.GROUND_LOWER_S, _native.GROUND_IDLE_S
GROUND_LOAD_SHARE, GROUND_IDLE_SHARE = _native.GROUND_LOAD_SHARE, _native.GROUND_IDLE_SHARE


class Kp2Controller(_native.Kp2Controller):
    """`law` is the airframe's attitude law (VdtSimpleFlight). None makes a controller that only checks presets."""

    def __init__(self, model, law, heading, *, control_ticks=1):
        self.model, self.law, self.profile = model, law, model.profile
        self.transition = Kp2Transition(self.profile["transition_tuning"])
        self.slopes = model.surface_slopes()
        super().__init__(model, law and law.inertia, self.profile, REAR_MOTOR_SCHEDULE, self.transition, heading, control_ticks)
        self._rollout_trim = self.profile.get("ground_wind_trim")

    @property
    def rollout_trim(self):
        """How the tail holds the aircraft after a touchdown, at first `ground_wind_trim` of the profile."""
        return self._rollout_trim

    @rollout_trim.setter
    def rollout_trim(self, trim):
        self._set_rollout_trim(trim)
        self._rollout_trim = trim

    def cfg(self, key, default=None):
        """A profile value, as the active preset sets it."""
        tuned = self._tuned(key)
        return self.profile.get(key, default) if tuned is None else tuned

    def handling(self, mode):
        """A manual mode's handling limits, as the active preset sets them."""
        return {**self.profile["handling"][mode], **self.handling_tuning.get(mode, {})}

    def _allocation_slopes(self, state):
        """The delivered surface authority as the wing hands lift back to the rotors."""
        projected = self._projected_slopes(state)
        return self.slopes if projected is None else projected
