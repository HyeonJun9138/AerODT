"""One approach, frame by frame: the scene, the sensors, the perception, the judgement, and the truth.

Each frame (five a second, the sensors' rate) holds what the cabin display draws: the vehicle's pose,
the grid's state for every cell (unknown, remembered, fresh, off the deck) with its obstacle
probability and height, the returns delivered in that frame, the objects, the guidance, each sensor's
state and data age, the alerts, and the simulation's truth for comparison and verification.
Sweeps reach perception only when their latency has passed.
"""
from __future__ import annotations

import math
import time
from dataclasses import dataclass

import numpy as np

from intelligence.prediction.uam.landing_assist.cell_models import RuleCellModel
from intelligence.prediction.uam.landing_assist.guidance import (ADVICE_TEXT, DEGRADED_TEXT, STATUS_TEXT, PadAreas, PadStatusFilter, advice,
                                                         clearance, drift, drift_text, pad_status, sensing, strong_evidence)
from intelligence.prediction.uam.landing_assist.guidance import STALE_S
from intelligence.prediction.uam.landing_assist.objects import (RuleObjectModel, ObjectTracker, known_cell_mask, objects_from_grid,
                                                        structure_height_map)
from intelligence.prediction.uam.landing_assist.observation_grid import FEATURES, GridSpec, ObservationGrid
from engine.simulation.landing_assist.scene import OBSTACLE_M
from engine.simulation.landing_assist.sensors import sweep

UNKNOWN, REMEMBERED, FRESH, OFF_DECK = 0, 1, 2, 3
MAX_POINTS = 1600
# A cell is reported as an obstacle only after this many frames in a row (0.4 s at 5 Hz) of being judged one:
# dust and rain make a cell look raised for a frame or two, a real object stays.
STABLE_FRAMES = 3
# ...and once reported it is withdrawn only when enough has been seen of the cell without it: this many
# frames judged empty, and this many returns in them. A close look gives that in half a second; a far
# sensor's sparse rays, which pass either side of a thin thing, take seconds to add up to it; a cell no
# sensor returns from keeps what was found there. (Tried first, 2026-11-23: frames alone lost a person the
# moment only the far lidar could see his cell; "only a close look clears" kept false cells for good
# wherever the belly camera was out, 54% and 99% false alarm on two held approaches.)
CLEAR_FRAMES = 3
CLEAR_RETURNS = 15


# The generative model is run once a second (every fifth frame): what it draws changes slowly.
GENERATE_EVERY = 5
F = {name: k for k, name in enumerate(FEATURES)}
RULE_CELLS = RuleCellModel()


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


def pad_truth(scene, t, grid, areas):
    height, owner = scene.truth_grid(t, grid.spec)
    occupied = height >= OBSTACLE_M
    ids = {int(v) for v in np.unique(owner[areas.fato & occupied]) if v >= 0}
    hazards = {i for i in ids if not scene.by_id[i].known}
    return height, owner, occupied, hazards


class Episode:
    """Runs a built scenario. Iterate ``frames()``; ``collect`` (if given) gets what each frame knew
    and the truth, for a training set or an evaluation (``dataset.py``)."""

    def __init__(self, built, site, rig, models=None, *, seed=0, collect=None):
        self.built, self.site, self.rig = built, site, rig
        self.models = models or EpisodeModels.rule()
        self.seed, self.collect = seed, collect
        self.rate_hz = rig.rate_hz
        self.duration_s = built.approach.duration_s
        self.total = int(math.floor(self.duration_s * self.rate_hz)) + 1
        self.structures = [item for item in site.describe()["structures"]]

    def frames(self, should_stop=lambda: False):
        built, site, rig, pad, stack = self.built, self.site, self.rig, self.site.pad, self.models
        rng = np.random.default_rng(self.seed + 7919)
        draw = np.random.default_rng(self.seed + 104729)
        grid = ObservationGrid(GridSpec(), frames=10, deck_bounds=pad.deck_bounds_m)
        count = grid.spec.count
        areas = PadAreas(grid.centers, pad)
        known = known_cell_mask(grid.centers, self.structures)
        prior = structure_height_map(grid.centers, self.structures, grid.spec.cell_m)
        radial = (np.hypot(grid.centers[:, 0], grid.centers[:, 1]) / 32.).astype(np.float32)
        memory = np.zeros(count, np.float32)
        memory_height = np.zeros(count, np.float32)
        class_memory = np.full((count, 5), .2, np.float32)
        run = np.zeros(count, np.int16)
        quiet = np.zeros(count, np.int16)
        quiet_returns = np.zeros(count, np.float32)
        held = np.zeros(count, bool)
        held_probability = np.zeros(count, np.float32)
        confirmed = np.zeros(count, bool)      # held cells that were found while the view was clear
        generated = None
        generate_ms = 0.
        tracker = ObjectTracker()
        steady = PadStatusFilter()
        queue, latest = [], {}
        latency_onboard = built.conditions.latency_s
        wants_variants = bool(getattr(self.collect, "wants_variants", False))
        clock = time.perf_counter
        for index in range(self.total):
            if should_stop():
                return
            t = index / self.rate_hz
            pose = built.approach.pose(t)
            t0 = clock()
            sweeps, states = sweep(rig, built.scene, pose, t, rng, built.conditions, pad)
            queue.extend(sweeps)
            t1 = clock()
            grid.advance(t)
            delivered = [item for item in queue if item.delivered_s <= t + 1e-9]
            queue = [item for item in queue if item.delivered_s > t + 1e-9]
            for item in delivered:
                grid.add(item, built.approach.pose(item.measured_s), rig.envelope_radius_m)
                latest[item.sensor_id] = item.measured_s
            features = grid.features(pose)
            measured = grid.measured() & grid.deck
            seen, fresh = grid.seen() & grid.deck, grid.fresh() & grid.deck
            heights = grid.heights()
            t2 = clock()

            # ---- obstacle and kind for each measured cell
            by_model = {"cell": np.zeros(count, np.float32)}
            if measured.any():
                by_model["cell"][measured] = stack.cells.predict(features[measured])
            if stack.bev is not None:
                context = {"measured": measured, "fresh": fresh, "seen": seen, "known": known, "deck": grid.deck,
                           "radial": radial, "vehicle_height": pose["z"] / 30.,
                           "vehicle_distance": features[:, F["vehicle_distance"]]}
                by_model["bev"], class_now, _ = stack.bev.predict(features, context)
                by_model["ensemble"] = .5 * (by_model["cell"] + by_model["bev"])
                class_memory[measured] = class_now[measured]
            chosen = by_model.get(stack.cell_mode, by_model["cell"])
            memory[measured] = chosen[measured]
            memory_height[measured] = heights[measured]
            run = np.where(memory >= .5, run + 1, 0).astype(np.int16)
            # A cell is quiet for each frame it is measured and judged empty, by as many returns as it got.
            empty = measured & (memory < .5)
            quiet = np.where(memory >= .5, 0, np.where(empty, quiet + 1, quiet)).astype(np.int16)
            quiet_returns = np.where(memory >= .5, 0., np.where(empty, quiet_returns + grid.returns_now(), quiet_returns)).astype(np.float32)
            held = (held | (run >= STABLE_FRAMES)) & ~((quiet >= CLEAR_FRAMES) & (quiet_returns >= CLEAR_RETURNS))
            held_probability = np.where(memory >= .5, memory, np.where(held, np.maximum(held_probability, .5), 0.)).astype(np.float32)
            probability = np.where(seen & held, held_probability, 0.)
            t3 = clock()
            persistence = features[:, F["persistence"]]
            quality = sensing(grid.centers, pose, measured, known, persistence, features[:, F["last_elevated"]])
            confirmed = held & (confirmed | ~np.bool_(quality["degraded"]))
            strong = None
            if quality["degraded"]:
                returns_a_frame = np.expm1(features[:, F["returns_log"]]) / np.maximum(features[:, F["frames_seen"]] * grid.frames, 1.)
                strong = strong_evidence(measured, returns_a_frame, persistence, features[:, F["elevated_share"]], confirmed)
            objects, object_rows, groups = objects_from_grid(
                t, grid, probability, stack.objects, self.structures, tracker, pad, known=known,
                persistence=persistence, strong=strong,
                cell_class=class_memory if stack.bev is not None else None,
                class_mode=stack.class_mode, want_variants=wants_variants)
            t4 = clock()

            # ---- the estimate of what was not seen: drawn once a second, shown until the next
            fresh_draw = False
            if stack.flow is not None and index % GENERATE_EVERY == 0:
                g0 = clock()
                condition = stack.flow.condition({
                    "memory_height": np.where(seen, memory_height, 0.) / 2.5, "memory_probability": np.where(seen, memory, 0.),
                    "persistence": features[:, F["persistence"]] * measured, "elevated_share": features[:, F["elevated_share"]] * measured,
                    "returns": features[:, F["returns_log"]] / 5. * measured, "measured": measured, "fresh": fresh, "seen": seen,
                    "age": features[:, F["age"]] / 2., "prior_height": prior / 5., "deck": grid.deck, "radial": radial,
                    "vehicle_height": np.full(count, pose["z"] / 30., np.float32),
                    "vehicle_distance": features[:, F["vehicle_distance"]]})
                generated = stack.flow.estimate(condition, draw)
                generate_ms, fresh_draw = (clock() - g0) * 1000, True

            raw_status, coverage, occupied_cells = pad_status(areas, probability, fresh, seen, strong=strong, age=grid.age())
            unseen_again = bool((areas.fato & seen & (probability >= .5) & (grid.age() > STALE_S)).any())
            status = steady.update(raw_status)
            near = clearance(pose, grid.centers, probability, heights, seen, rig.envelope_radius_m)
            d = drift(pose)
            phase = pose["phase"]
            advised = advice(phase, status)
            truth_height, owner, truth_occupied, hazards = pad_truth(built.scene, t, grid, areas)
            if self.collect is not None:
                label_owner, label_occupied = owner, truth_occupied
                if latency_onboard:
                    _, label_owner, label_occupied, _ = pad_truth(built.scene, max(t - latency_onboard, 0.), grid, areas)
                variants = None
                if wants_variants:
                    variants = {"rule": np.zeros(count, np.float32), **{("mlp" if k == "cell" else k): v for k, v in by_model.items()}}
                    if measured.any():
                        variants["rule"][measured] = RULE_CELLS.predict(features[measured])
                    if stack.cells.kind == "rule":
                        variants.pop("mlp", None)
                self.collect(index=index, pose=pose, features=features, measured=measured, fresh=fresh, seen=seen,
                             known=known, deck=grid.deck, prior=prior, centers=grid.centers,
                             label_occupied=label_occupied, label_owner=label_owner, truth_height=truth_height,
                             memory=np.where(seen, memory, 0.), memory_height=np.where(seen, memory_height, 0.),
                             object_rows=object_rows, object_owner=[_majority(label_owner, group) for group in groups],
                             objects=objects, scene=built.scene, variants=variants,
                             generated=generated if fresh_draw else None)
            state = np.full(count, UNKNOWN, np.uint8)
            state[seen] = REMEMBERED
            state[fresh] = FRESH
            state[~grid.deck] = OFF_DECK
            sensors = []
            for spec, status_s, latency, returns in states:
                last = latest.get(spec.id)
                age = None if last is None else t - last
                if status_s == "ok" and age is not None and age > latency + .25:
                    shown = "delayed"
                else:
                    shown = status_s
                sensors.append({"id": spec.id, "label": spec.label, "status": shown, "latency_s": latency,
                                "age_s": age, "returns": returns, "onboard": spec.onboard})
            points, sources = _points(delivered)
            blind = grid.deck & ~fresh & ~known
            if generated is not None:
                # Shown only for cells no sensor has ever reached, and never over the map's own structures.
                # Measured on held approaches (2026-11-23): there three in four of the cells it shows are
                # truly occupied; for cells seen empty earlier it is one in four, so those keep their memory.
                unseen = grid.deck & ~seen & ~known
                generated_height = np.clip(np.where(unseen, generated[0], 0.) * 10, 0, 255).astype(np.uint8)
                agreed = unseen & (generated[1] >= stack.generated_share - 1e-6)
                generated_height = np.where(agreed, generated_height, 0).astype(np.uint8)
                generated_share = np.clip(np.where(agreed, generated[1], 0.) * 255, 0, 255).astype(np.uint8)
            else:
                generated_height = generated_share = np.zeros(count, np.uint8)
            shown_probability = np.where(known, 0., probability)
            frame = {
                "index": index, "t": t, "pose": pose,
                # The map's own structures are drawn as the map, not as obstacles found.
                "state": state, "probability": np.clip(shown_probability * 255, 0, 255).astype(np.uint8),
                # What the model makes of each measured cell before it is held to three frames: its thinking.
                "evidence": np.clip(np.where(known | ~seen, 0., memory) * 255, 0, 255).astype(np.uint8),
                "height": np.clip(np.where(seen, heights, 0) * 10, 0, 255).astype(np.uint8),
                "generated_height": generated_height, "generated_share": generated_share,
                "sources": grid.sources.copy(), "points": points, "point_sources": sources, "known": known,
                "objects": [_object_row(item) for item in objects],
                "guidance": {
                    "phase": phase, "status": status, "status_text": STATUS_TEXT[status], "coverage": coverage,
                    "occupied_cells": occupied_cells, "advice": advised, "advice_text": ADVICE_TEXT[advised],
                    "clearance": near, "drift": d, "drift_text": drift_text(d), "height_m": pose["z"],
                    "decision_height_m": built.approach.decision_height_m,
                    "sensing": quality,
                },
                "sensors": sensors,
                "alerts": _alerts(status, advised, objects, sensors, coverage, phase, quality, unseen_again),
                "ai": {
                    "returns": int(sum(len(item.points) for item in delivered)),
                    "cells_measured": int(measured.sum()), "cells_fresh": int(fresh.sum()),
                    "cells_blind": int(blind.sum()),
                    "cells_evidence": int(((memory >= .5) & seen & ~known).sum()),
                    "cells_obstacle": int((shown_probability >= .5).sum()),
                    "objects": int(sum(1 for item in objects if not item["known"])),
                    "cells_generated": int((generated_share >= 128).sum()), "clutter": quality["clutter"],
                    "ms": {"sensors": (t1 - t0) * 1000, "grid": (t2 - t1) * 1000, "cells": (t3 - t2) * 1000,
                           "objects": (t4 - t3) * 1000, "generate": generate_ms},
                },
                "truth": {"pad_occupied": bool(hazards), "hazards": sorted(hazards),
                          "objects": built.scene.truth_objects(t),
                          "occupied": truth_occupied},
            }
            yield frame


def _majority(owner, group):
    values = owner[np.asarray(group)]
    values = values[values >= 0]
    if len(values) == 0:
        return -1
    ids, counts = np.unique(values, return_counts=True)
    return int(ids[np.argmax(counts)])


def _points(delivered):
    if not delivered:
        return np.zeros((0, 3), np.float32), np.zeros(0, np.uint8)
    bits = {"nose_down": 1, "belly": 2, "left": 3, "right": 4, "vertiport_lidar": 5}
    pts = np.concatenate([item.points for item in delivered])
    src = np.concatenate([np.full(len(item.points), bits.get(item.sensor_id, 0), np.uint8) for item in delivered])
    keep = (pts[:, 2] > -1.5) & (pts[:, 2] < 14) & (np.abs(pts[:, 0]) < 60) & (np.abs(pts[:, 1]) < 60)
    pts, src = pts[keep], src[keep]
    if len(pts) > MAX_POINTS:
        pick = np.linspace(0, len(pts) - 1, MAX_POINTS).astype(int)
        pts, src = pts[pick], src[pick]
    return pts.astype(np.float32), src


def _object_row(item):
    keys = ("track", "class", "label", "confidence", "probability", "x", "y", "yaw_deg", "length_m", "width_m",
            "height_m", "cells", "remembered", "distance_m", "on_fato", "on_tlof", "known", "vx", "vy", "speed_mps",
            "since_s", "scores")
    return {k: (float(item[k]) if isinstance(item[k], (np.floating,)) else item[k]) for k in keys if k in item}


def _alerts(status, advised, objects, sensors, coverage, phase, quality=None, unseen_again=False):
    alerts = []
    if unseen_again and status == "unconfirmed":
        alerts.append({"level": "caution", "text": "전에 본 물체 재확인 실패"})
    if quality and quality["degraded"]:
        alerts.append({"level": "caution", "text": DEGRADED_TEXT})
    if advised in ("go_around", "abort"):
        hazard = next((item for item in objects if item["on_fato"] and not item["known"]), None)
        what = hazard["label"] if hazard else "물체"
        alerts.append({"level": "warning", "text": f"패드에 {what} — {ADVICE_TEXT[advised]}"})
    elif status == "occupied" and phase in ("approach", "reposition"):
        alerts.append({"level": "caution", "text": "패드에 물체 있음"})
    if status == "unconfirmed" and phase in ("decision", "descent"):
        alerts.append({"level": "caution", "text": f"패드 관측 {coverage * 100:.0f}%, 미확인 구역 있음"})
    for item in sensors:
        if item["status"] == "fault":
            alerts.append({"level": "caution", "text": f"{item['label']} 센서 고장"})
        elif item["status"] == "link_lost":
            alerts.append({"level": "caution", "text": f"{item['label']} 링크 끊김"})
        elif item["status"] == "delayed" or (item["age_s"] is not None and item["age_s"] > .5 and item["onboard"]):
            alerts.append({"level": "advisory", "text": f"{item['label']} 자료 {item['age_s']:.1f}초 전"})
    return alerts
