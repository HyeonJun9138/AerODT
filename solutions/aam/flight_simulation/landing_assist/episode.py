"""One approach, frame by frame: the scene, the sensors, the perception, the judgement, and the truth.

Each frame (five a second, the sensors' rate) holds what the cabin display draws: the vehicle's pose,
the grid's state for every cell (unknown, remembered, fresh, off the deck) with its obstacle
probability and height, the returns delivered in that frame, the objects, the guidance, each sensor's
state and data age, the alerts, and the simulation's truth for comparison and verification.
Sweeps reach perception only when their latency has passed.
Calculated in C++: src/episode.cpp. The networks and the collector of an approach are Python objects it calls.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from foundation.native import load
from intelligence.prediction.uam.landing_assist.cell_models import RuleCellModel
from intelligence.prediction.uam.landing_assist.objects import RuleObjectModel, class_votes

_native = load('landing_episode')
UNKNOWN, REMEMBERED, FRESH, OFF_DECK = _native.UNKNOWN, _native.REMEMBERED, _native.FRESH, _native.OFF_DECK
MAX_POINTS = _native.MAX_POINTS
STABLE_FRAMES, CLEAR_FRAMES, CLEAR_RETURNS = _native.STABLE_FRAMES, _native.CLEAR_FRAMES, _native.CLEAR_RETURNS


@dataclass
class EpisodeModels:
    """The perception stack an approach is flown with.

    ``cells`` judges each measured cell from its own figures (the rule or the small learned model) and
    ``objects`` a group of cells from its shape. ``bev`` is the deck-wide network (obstacle and kind for
    every cell at once) and ``flow`` the generative one that estimates what was not seen; either may be
    missing. ``cell_mode`` says whose obstacle probability is used ("cell", "bev" or "ensemble", their
    mean) and ``class_mode`` whose kind ("cluster", "vote" or "combined").
    """
    cells: object
    objects: object
    bev: object = None
    flow: object = None
    cell_mode: str = "cell"
    class_mode: str = "cluster"
    generated_share: float = .5      # the share of the generative model's draws that must agree to show a cell

    @classmethod
    def rule(cls):
        return cls(RuleCellModel(), RuleObjectModel())

    def describe(self):
        parts = [self.cells.label]
        if self.bev is not None and self.cell_mode != "cell":
            parts = ["BEV 합성곱"] if self.cell_mode == "bev" else [self.cells.label, "BEV 합성곱"]
        return {"cells": " + ".join(parts), "cell_mode": self.cell_mode, "class_mode": self.class_mode,
                "bev": self.bev is not None, "flow": self.flow is not None,
                "flow_steps": getattr(self.flow, "steps", None), "flow_samples": getattr(self.flow, "samples", None)}


class Episode:
    """Runs a built scenario. Iterate ``frames()``; ``collect`` (if given) gets what each frame knew
    and the truth, for a training set or an evaluation (``dataset.py``)."""

    def __init__(self, built, site, rig, models=None, *, seed=0, collect=None):
        self.built, self.site, self.rig = built, site, rig
        self.models = models or EpisodeModels.rule()
        self.seed, self.collect = seed, collect
        self.rate_hz = rig.rate_hz
        self.duration_s = built.approach.duration_s
        self.total = _native.frame_count(built.approach, rig)
        self.structures = site.describe()["structures"]

    def flight(self):
        """The approach from its start, with the models as they are now."""
        return _native.LandingFlight(self.built, self.site, self.rig, self.models, seed=self.seed, collect=self.collect,
                                     votes=class_votes, draw=np.random.default_rng(self.seed + _native.DRAW_SEED_OFFSET))

    def frames(self, should_stop=lambda: False):
        flight = self.flight()
        for _ in range(self.total):
            if should_stop():
                return
            yield flight.next()
