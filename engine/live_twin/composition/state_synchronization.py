"""Model-based live synchronization, independent of HTTP, storage and Cesium. Calculated in C++: src/state_synchronization*.cpp.

A tick (`LiveSynchronizer.synchronize`) runs there without the interpreter lock; the header
include/aerodt/engine/live_twin/state_synchronization.hpp says how satellites and aircraft are carried. The caller supplies
previous authoritative snapshots for late-packet handling: no current twin positions are kept here.

What stays in this class is what belongs to the application: the callables that answer what the operator has decided, reading a
new catalogue with the naming rules of the model library, and which model draws a path (one of them runs in PyTorch or ONNX).
"""
import math

from engine.live_twin.domains.aircraft.model_setup import aircraft_model, aircraft_models, estimation_policy, load_definitions
from engine.live_twin.domains.aircraft.state_estimation import read_observations
from engine.live_twin.domains.satellite.trajectory import Sgp4Orbit
from engine.live_twin.kinematics.observed_trajectory import aircraft_trajectory
from foundation.native import load
from models.ai_models import SAME_AS_ESTIMATION
from models.visual_matching import SatelliteModelMatcher

_native = load('state_synchronization')
carry_seconds = _native.carry_seconds
predicted_state = _native.predicted_state
predicted_position = _native.predicted_position
advance_previous = _native.advance_previous
blend_heading = _native.blend_heading


class LiveSynchronizer:
    def __init__(self, definitions=None, retention_seconds=300, matcher=None, view=None, sweep_seconds=20.0,
                 estimation=None, prediction_history=None, wanted=None):
        self.definitions = definitions if definitions is not None else load_definitions()
        # Whether any display may want a kind of entity, read each tick: callable(kind) -> bool,
        # supplied by composition from who is listening. Propagated satellites exist for the
        # display, so with no satellite listener the catalogue is not propagated at all.
        # None: everything is wanted.
        self.wanted = wanted
        self.retention_seconds = retention_seconds
        # What the operator decided about state estimation: a value or a
        # callable read each tick, so a change applies without a restart.
        self.estimation = estimation
        # Static model-library rules, not runtime state; the composition root
        # supplies the set of assets the library actually publishes.
        self.matcher = matcher if matcher is not None else SatelliteModelMatcher()
        # Where the display is looking, supplied by composition as a value or a
        # callable read each tick. None means no scoping: propagate everything.
        self.view = view
        # How long the catalogue may take to be examined once. A satellite that
        # rises into view is carried within this, covered by the model's margin.
        self.sweep_seconds = sweep_seconds
        # What each source delivered last, read once: source -> (record, catalogue or observations).
        self._catalogues = {}
        self._observations = {}
        # The state of the estimator between two ticks: turn rates, observed tracks, the sweep over each catalogue.
        self._tick = _native.LiveTick(prediction_history)
        self._prediction_history = prediction_history
        self._provider_gru = None

    def policy(self):
        return estimation_policy(self.estimation)

    def aircraft_model(self, policy=None):
        return aircraft_model(self.definitions, (policy or self.policy())["model"])

    def prediction_model(self, policy=None):
        """The model that draws the path, or None when the chosen one cannot run
        on what this feed delivers.

        GRU accepts an explicitly corrected provider window through the injected
        raw-report history. Availability here describes weights, not whether a
        particular aircraft currently has a valid input window.
        """
        policy = policy or self.policy()
        chosen = policy.get("prediction_model")
        if not chosen or chosen == SAME_AS_ESTIMATION:
            return self.aircraft_model(policy)
        known = {model["model_id"] for model in aircraft_models(self.definitions)}
        if chosen in known:
            return aircraft_model(self.definitions, chosen)
        if chosen == 'gru_direct_v1_1':
            from models.prediction_catalog import find_model
            delivered = find_model(chosen)
            return delivered if delivered and delivered.get('ready') else None
        return None

    def uam_prediction_model(self, policy=None):
        """The model that draws a UAM's path, or None when it cannot run here.

        The delivered UAM networks need the aircraft's attitude, its rates, the
        wind and what its controller is aiming at, along with the route it has
        left. None of that is in a twin entity, so choosing one draws nothing
        until it is fed properly - which is better than a path from invented
        input.
        """
        policy = policy or self.policy()
        chosen = policy.get("uam_prediction_model")
        from models.uam_intent_model import MODEL
        if chosen == MODEL["model_id"]:
            return dict(MODEL)
        if not chosen:
            return None
        known = {model["model_id"] for model in aircraft_models(self.definitions)}
        return aircraft_model(self.definitions, chosen) if chosen in known else None

    def turn_rate(self, entity_id, model):
        """The turn rate this model would carry for that aircraft, or None."""
        return self._tick.turn_rate(entity_id) if model.get("turn") else None

    @property
    def _turn(self):
        """The measured turn rates, by entity."""
        return self._tick.turn_rates()

    @property
    def _overhead(self):
        """The satellites that were over the view, by source."""
        return {source: set(identifiers) for source, identifiers in self._tick.overhead().items()}

    def synchronize(self, records, target_time, previous=()):
        policy = self.policy()
        satellites_wanted = self.wanted is None or bool(self.wanted("satellite"))
        sources = []
        for record in records:
            delivered = record.source, record.received_time, record.provenance
            if record.format != "celestrak_gp":
                sources.append((*delivered, self._read_once(self._observations, record, self._read_aircraft)))
            elif satellites_wanted:
                catalogue = self._read_once(self._catalogues, record, self._read_catalogue)
                view = self.view() if callable(self.view) else self.view
                sources.append((*delivered, catalogue, self._due(record.source, catalogue, target_time, view), view))
        return self._tick.synchronize(sources, target_time, previous, definitions=self.definitions, model_id=policy["model"],
                                      estimating=bool(policy["enabled"]), retention_seconds=self.retention_seconds)

    def _due(self, source, catalogue, target, view):
        """The satellites to propagate for this tick: those over the view, and the next slice of the sweep."""
        return self._tick.due(source, catalogue, target, view is not None, self.sweep_seconds)

    @staticmethod
    def _read_once(kept, record, read):
        """A record never changes: what was read from it holds as long as the source delivers the same one."""
        known = kept.get(record.source)
        if known is None or known[0] is not record:
            known = kept[record.source] = record, read(record)
        return known[1]

    @staticmethod
    def _read_aircraft(record):
        return read_observations(record.format, record.payload)

    def _read_catalogue(self, record):
        catalogue = _native.SatelliteCatalogue()
        for fields in record.payload if isinstance(record.payload, (list, tuple)) else ():
            try:
                external_id = int(fields['NORAD_CAT_ID'])
                if not 0 < external_id < 1000000000:
                    continue
                orbit = Sgp4Orbit.from_omm(fields)
                name = str(fields.get("OBJECT_NAME", fields["NORAD_CAT_ID"]))
                # Model assignment depends on the catalogue entry, not on time.
                match = self.matcher.resolve(name, norad=external_id, regime=fields.get("ORBIT_REGIME"))
                catalogue.add(str(fields["NORAD_CAT_ID"]), name, orbit, match.asset_id or "", match.quality)
            except (KeyError, ValueError, TypeError, OverflowError, AttributeError):
                continue
        return catalogue

    def trajectory(self, entity, target_time=None, *, intent=None):
        """Bounded path of one object; None when nothing can be projected for it."""
        target = entity.state_time if target_time is None else target_time
        if not math.isfinite(target):
            return None
        # A provider aircraft state carries no filed route. What can be offered
        # is where the estimation model says it is going next, for as long as
        # that model is still valid, and only when a display asked for it.
        if entity.kind == "aircraft":
            policy = self.policy()
            if not (policy["enabled"] and policy["prediction"]):
                return None
            model = self.prediction_model(policy)
            if model is None:
                return None
            if model['model_id'] == 'gru_direct_v1_1':
                if self._prediction_history is None:
                    return None
                from engine.live_twin.domains.aircraft.gru_prediction import GruTrajectoryModel
                from engine.live_twin.domains.aircraft.provider_gru import provider_trajectory
                if self._provider_gru is None:
                    self._provider_gru = GruTrajectoryModel.from_model(model)
                path = provider_trajectory(entity, self._prediction_history.read(entity.entity_id),
                    self._provider_gru, target, self.aircraft_model(policy)['max_extrapolation_seconds'],
                    policy['prediction_seconds'])
            else:
                path = aircraft_trajectory(entity, model, policy["prediction_seconds"],
                                           self.turn_rate(entity.entity_id, model), target)
        elif entity.kind == "uam":
            # A UAM the twin is flying has a route, but the route is the plan.
            # What is drawn here is where the *state* is going, so a model that
            # ignores the plan and one that uses it can be told apart on screen.
            policy = self.policy()
            if not policy.get("uam_prediction"):
                return None
            model = self.uam_prediction_model(policy)
            if model is None:
                return None
            from engine.live_twin.domains.uam.trajectory import uam_trajectory
            from models.uam_intent_model import MODEL_ID
            path = (uam_trajectory(entity, policy.get("uam_prediction_seconds", 60), intent)
                    if model["model_id"] == MODEL_ID else
                    aircraft_trajectory(entity, model, policy.get("uam_prediction_seconds", 60),
                                        self.turn_rate(entity.entity_id, model), target))
        elif entity.kind == "satellite":
            source, _, identifier = entity.entity_id.partition(":")
            catalogue = self._catalogues.get(source, (None, None))[1]
            if catalogue is None:
                return None
            path = catalogue.trajectory(identifier, target, self.definitions["satellite"]["max_epoch_age_seconds"])
        else:
            return None
        if path is None:
            return None
        return dict(path, entity_id=entity.entity_id, name=entity.name, source=entity.source,
                    provenance=entity.provenance, model_id=entity.model_id,
                    continuity_id=entity.continuity_id, flight_phase=entity.flight_phase)
