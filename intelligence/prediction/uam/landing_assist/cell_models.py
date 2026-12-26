"""Is there an obstacle in this cell? A rule and a learned answer, from the same grid features.

Both answer only for cells with deck returns in the remembered frames. A cell nothing reached keeps
what was said about it when it was last measured (shown as remembered), or stays unknown: neither
model is allowed to guess at it (ADR 20261123_uam_landing_assist).
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from foundation.native import load

from .mlp import Mlp

# Elevated returns at least twice, in at least two frames, and back in half the frames the cell was seen in. In C++: src/obstacle_cells.cpp.
RuleCellModel = load('observation_grid').RuleCellModel


class LearnedCellModel:
    kind = "learned"

    def __init__(self, net, mean, scale, *, id="learned", label="학습 모델", card=None):
        self.net, self.mean, self.scale = net, np.asarray(mean, np.float32), np.asarray(scale, np.float32)
        self.id, self.label, self.card = id, label, card or {}

    def predict(self, features):
        return self.net.forward((features - self.mean) / self.scale).astype(np.float32)

    def describe(self):
        return {"id": self.id, "label": self.label, "kind": self.kind,
                **{k: self.card[k] for k in ("created_at", "metrics") if k in self.card}}

    def save(self, folder, extra=None):
        folder = Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        arrays = {f"w{k}": w for k, w in enumerate(self.net.weights)}
        np.savez(folder / "cell_model.npz", mean=self.mean, scale=self.scale, sizes=np.asarray(self.net.sizes), **arrays)
        if extra:
            for name, value in extra.items():
                np.savez(folder / f"{name}.npz", **value)

    @classmethod
    def load(cls, folder, card=None):
        folder = Path(folder)
        with np.load(folder / "cell_model.npz") as data:
            count = len([k for k in data.files if k.startswith("w")])
            weights = [data[f"w{k}"] for k in range(count)]
            net = Mlp(data["sizes"], weights=weights)
            mean, scale = data["mean"], data["scale"]
        if card is None and (folder / "card.json").exists():
            card = json.loads((folder / "card.json").read_text(encoding="utf-8"))
        card = card or {}
        return cls(net, mean, scale, id=card.get("id", folder.name), label=card.get("label", folder.name), card=card)
