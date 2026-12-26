"""Simulation Engine: a whole day of flights, flown as the clock reaches them.

The engine, its state and every rule are C++ (`scenario_engine.hpp` says how a day is flown): `aircraft`, `events`, `psu`,
`time_s` and the rest are its members, `advance` and `advance_playback` its clocks. Here a day is put together from what the
twin has placed and what the operator has set, and the names stand that other modules know from here.

The engine owns positions and phases. It does not own the sequence: who lands next is `psu_sequencing.py`, and it asks. It does
not own the schedule either: that is `flight_schedule.py`, and it reads it. Because the three are apart, one of them can be
changed to see what happens to a day whose plan cannot be flown as written.
"""
from collections.abc import MutableMapping

from foundation.native import load
from foundation.replaceable import ReplaceableMethods
from models import uam_operating_profile
from engine.simulation import decision_policy
from engine.simulation.mission_phases import Phase, Route, _bearing  # noqa: F401
from engine.simulation.scenario_state import Aircraft  # noqa: F401

_native = load('scenario_engine')
STEP_SECONDS = _native.STEP_SECONDS
HOLD_RADIUS_M, HOLD_MIN_RADIUS_M, HOLD_TIERS, HOLD_SLOTS = (
    _native.HOLD_RADIUS_M, _native.HOLD_MIN_RADIUS_M, _native.HOLD_TIERS, _native.HOLD_SLOTS)
_arrival_ahead, _offset = _native._arrival_ahead, _native._offset
_holding_corridor_blocked, _surveyed_corridor_blocked = _native._holding_corridor_blocked, _native._surveyed_corridor_blocked

# There is no phase of an aircraft that has finished: after its last flight it stands on a deck like one whose next flight is an
# hour away. A deck that empties as the day ends would show the model and not the day.
PHASE_PARKED = 'parked'
GROUND_PHASES = ('gate_out', 'gate_in', 'charge', PHASE_PARKED)
# The legs that a wait puts into a route while it is flown; the others come from the plan.
HOLD = 'hold'
HOLD_PHASES = 'hold_exit', HOLD, 'hold_return'
# The phases in which a forecast of where an aircraft goes is served. On the ground and on the way straight up there is nothing
# to forecast. From the approach down the service puts the arrivals in order (a bay, a slot on the pad, the descent onto it), and
# a model that continues the present state does not describe that. The display follows the same rule (trajectory_layer.js,
# prediction_data.js) and does not ask for one.
FORECAST_PHASES = ('climb', 'cruise')


class _ActivePads(MutableMapping):
    """Who is on which pad, for tests that read and write it as a dict: the operators' report, or the table of a day without them."""

    def __init__(self, engine):
        self.engine = engine

    def __getitem__(self, pad):
        return dict(self.engine._active_pad_items())[pad]

    def __iter__(self):
        return iter(dict(self.engine._active_pad_items()))

    def __len__(self):
        return len(self.engine._active_pad_items())

    def __setitem__(self, pad, flight_id):
        self.engine._observe_pad_occupied(pad, flight_id, self.engine.time_s)

    def __delitem__(self, pad):
        if not self.engine._release_pad_observation(pad, now_s=self.engine.time_s):
            raise KeyError(pad)


class ScenarioEngine(ReplaceableMethods, _native.ScenarioEngine):
    """The day, and the clock that walks through it.

    `vertiports` and `network` are what the twin has placed; `elevation` answers metres above the ellipsoid under a point when
    the workspace has a terrain package. Nothing here reads a file or a socket. C++ asks a function that somebody puts in the
    place of a method by its name (`bindings/replaceable_engine.hpp` lists them).
    """

    def __init__(self, schedule, *, vertiports, network, elevation=None, sequencer=None, pilots=None, policy=None,
                 provisional_names=(), profile=None, ground_control=None, on_prepare=None,
                 vertiport_operators=None, initial_soc=None, obstacles=None):
        # The speed the pilot has set and the rules the operator has moved on the decision charts are read once: a day that
        # changed them half way would be two rehearsals.
        profile = profile() if callable(profile) else profile
        policy = decision_policy.validate(policy)
        # Keeps what it is given and calls no method.
        super().__init__(
            schedule, vertiports={record['id']: record for record in vertiports if record.get('id')}, network=network,
            elevation=elevation, sequencer=sequencer, pilots=pilots, policy=policy,
            policy_id=decision_policy.policy_id(policy),
            provisional_names=tuple(provisional_names),
            profile=uam_operating_profile.validate(profile if isinstance(profile, dict) else None),
            ground_control=ground_control, vertiport_operators=vertiport_operators, initial_soc=dict(initial_soc or {}),
            obstacles=obstacles)
        self._use_methods_of_class()
        self._set_out(on_prepare)
        if type(self) is ScenarioEngine:  # a class derived from it may have names of its own
            self._no_new_attributes()

    @classmethod
    def bare(cls, **fields):
        """An engine without a day: the rule book, no ports, no aircraft, a PSU of its own and nobody in the other seats.
        `fields` are put on it."""
        engine = cls.__new__(cls)
        _native.ScenarioEngine.__init__(engine)
        engine._use_methods_of_class()
        for name, value in fields.items():
            setattr(engine, name, value)
        engine._no_new_attributes()
        return engine

    @property
    def _active_pads(self):
        return _ActivePads(self)
