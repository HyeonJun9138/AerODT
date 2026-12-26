"""From obstacle cells to objects: group them, measure each group, say what it is, keep it tracked.

Groups are the connected obstacle cells. Each is measured (size along its own axes, height, how full,
how much of it is only remembered, how near a structure the map knows) and classified by a rule or a
learned model. A tracker keeps the same number on the same thing from frame to frame and estimates
how it moves. The class decides which model the cabin display draws for it.
Calculated in C++: src/deck_objects.cpp, src/deck_objects_measure.cpp and src/map_structures.cpp; here are the networks' parts.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

from foundation.native import load

from .mlp import Mlp

_native = load('landing_objects')
OBJECT_CLASSES = ("person", "vehicle", "aircraft", "debris", "structure")
LABELS = {"person": "작업자", "vehicle": "지상 차량", "aircraft": "주기 기체", "debris": "낙하물",
          "structure": "시설물", "unknown": "미확인 물체"}
OBJECT_FEATURES = ("cells_log", "length", "width", "height", "height_mean", "height_std", "fill", "elongation",
                   "remembered", "near_known")
clusters = _native.clusters
measure = _native.measure
known_cell_mask = _native.known_cell_mask
structure_height_map = _native.structure_height_map
RuleObjectModel = _native.RuleObjectModel
ObjectTracker = _native.ObjectTracker


class LearnedObjectModel:
    kind = "learned"

    def __init__(self, net, mean, scale, id="learned", label="학습 모델"):
        self.net, self.mean, self.scale, self.id, self.label = net, mean, scale, id, label

    def predict(self, rows):
        if len(rows) == 0:
            return np.zeros((0, len(OBJECT_CLASSES)), np.float32)
        return self.net.forward((np.asarray(rows, np.float32) - self.mean) / self.scale)

    def describe(self):
        return {"id": self.id, "label": self.label, "kind": self.kind}

    def save(self, folder):
        np.savez(Path(folder) / "object_model.npz", mean=self.mean, scale=self.scale, sizes=np.asarray(self.net.sizes),
                 **{f"w{k}": w for k, w in enumerate(self.net.weights)})

    @classmethod
    def load(cls, folder, id="learned", label="학습 모델"):
        path = Path(folder) / "object_model.npz"
        with np.load(path) as data:
            count = len([k for k in data.files if k.startswith("w")])
            net = Mlp(data["sizes"], output="softmax", weights=[data[f"w{k}"] for k in range(count)])
            return cls(net, data["mean"], data["scale"], id=id, label=label)


def class_votes(groups, cell_class):
    """What the cells of each group say it is: the geometric mean of their class probabilities."""
    rows = []
    for group in groups:
        logs = np.log(np.clip(cell_class[np.asarray(group)], 1e-4, 1.)).mean(axis=0)
        row = np.exp(logs - logs.max())
        rows.append(row / row.sum())
    return np.asarray(rows, np.float32).reshape(len(groups), len(OBJECT_CLASSES))
