"""What an approach leaves behind for learning, and for judging what was learned.

``DatasetWriter`` keeps frames of an approach whole (every cell's features, what was measured and what
the truth was), one ``.npz`` an approach: the deck-wide networks learn from the frame as an image, the
small per-cell model from a share of its cells. ``Evaluation`` flies with a trained stack and counts,
against the truth, how each way of judging did: the rule, the per-cell model, the deck-wide network and
their mean for cells; the rule, the shape, the cells' vote and both for an object's kind; and the
generative estimate for the cells no sensor had reached.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from intelligence.prediction.uam.landing_assist.objects import OBJECT_CLASSES
from intelligence.prediction.uam.landing_assist.observation_grid import FEATURES

MEASURED, FRESH, SEEN = 1, 2, 4
EVERY_FRAMES = 3
# Near the deck (downwash dust, the last checks) more frames are kept: it is where mistakes cost most.
LOW_M, LOW_EVERY = 15., 2
# The per-cell model learns from every raised cell and this share of the flat ones.
FREE_KEEP = .04
OCCUPIED_M = .25
# How many of the generative model's draws must agree before a cell is shown as its estimate: judged at each.
SHARES = (.5, .75, 1.)


class DatasetWriter:
    def __init__(self):
        self.rows = {k: [] for k in ("features", "masks", "label_occ", "label_class", "truth_height", "memory_height",
                                     "memory_probability", "vehicle")}
        self.object_rows, self.object_classes = [], []
        self.static = None

    def __call__(self, *, index, pose, features, measured, fresh, seen, known, deck, prior, centers, label_occupied,
                 label_owner, truth_height, memory, memory_height, object_rows, object_owner, scene, **_):
        for row, owner in zip(object_rows, object_owner):
            klass = scene.by_id[owner].klass if owner >= 0 else None
            if klass in OBJECT_CLASSES:
                self.object_rows.append(row); self.object_classes.append(OBJECT_CLASSES.index(klass))
        every = LOW_EVERY if pose["z"] < LOW_M else EVERY_FRAMES
        if index % every:
            return
        if self.static is None:
            self.static = {"known": known.astype(np.uint8), "deck": deck.astype(np.uint8),
                           "prior_height": np.clip(prior * 10, 0, 255).astype(np.uint8), "centers": centers.astype(np.float32)}
        classes = np.full(len(label_owner), -1, np.int8)
        for owner in np.unique(label_owner[label_owner >= 0]):
            klass = scene.by_id[int(owner)].klass
            if klass in OBJECT_CLASSES:
                classes[label_owner == owner] = OBJECT_CLASSES.index(klass)
        rows = self.rows
        rows["features"].append(features.astype(np.float16))
        rows["masks"].append((measured * MEASURED + fresh * FRESH + seen * SEEN).astype(np.uint8))
        rows["label_occ"].append(label_occupied.astype(np.uint8))
        rows["label_class"].append(classes)
        rows["truth_height"].append(np.clip(truth_height * 10, 0, 255).astype(np.uint8))
        rows["memory_height"].append(np.clip(memory_height * 10, 0, 255).astype(np.uint8))
        rows["memory_probability"].append(np.clip(memory * 255, 0, 255).astype(np.uint8))
        rows["vehicle"].append(np.array([pose["x"], pose["y"], pose["z"]], np.float32))

    def save(self, path):
        path = Path(path)
        arrays = {k: np.stack(v) for k, v in self.rows.items()}
        partial = path.with_name(path.stem + ".part.npz")
        np.savez_compressed(partial, **arrays, **self.static,
                            object_rows=np.asarray(self.object_rows, np.float32).reshape(-1, 10),
                            object_classes=np.asarray(self.object_classes, np.int8))
        partial.replace(path)
        return len(arrays["masks"])


def cell_samples(files, seed=0, limit=3_000_000):
    """Cells for the per-cell model from whole frames: features, truth and a weight that undoes the thinning."""
    rng = np.random.default_rng(seed)
    xs, ys, ws, object_rows, object_classes = [], [], [], [], []
    z_max = FEATURES.index("z_max")
    for path in files:
        with np.load(path) as data:
            features, masks, truth = data["features"], data["masks"], data["label_occ"]
            object_rows.append(data["object_rows"]); object_classes.append(data["object_classes"])
        measured = (masks & MEASURED) > 0
        f = features[measured].astype(np.float32)
        y = truth[measured].astype(np.float32)
        raised = (y > .5) | (f[:, z_max] > .12)
        keep = raised | (rng.random(len(y)) < FREE_KEEP)
        xs.append(f[keep]); ys.append(y[keep]); ws.append(np.where(raised[keep], 1., 1. / FREE_KEEP).astype(np.float32))
    x, y, w = np.concatenate(xs), np.concatenate(ys), np.concatenate(ws)
    if len(x) > limit:
        pick = rng.choice(len(x), limit, replace=False)
        x, y, w = x[pick], y[pick], w[pick]
    return (x, y, w), (np.concatenate(object_rows).reshape(-1, 10), np.concatenate(object_classes).astype(int))


class Evaluation:
    """Counts kept while approaches are flown with a trained stack. ``result()`` is plain JSON."""
    wants_variants = True

    def __init__(self):
        self.cells = {}          # variant -> [tp, fp, fn, tn]
        self.objects = {}        # variant -> confusion (truth, predicted)
        self.blind = {f"generated_{int(s * 100)}": [0, 0, 0, 0] for s in SHARES}
        self.height_error, self.height_count = 0., 0
        self.frames = 0

    def __call__(self, *, measured, known, deck, seen, label_occupied, truth_height, objects, object_owner,
                 scene, variants, generated, **_):
        self.frames += 1
        # Cells: where something was measured that the map does not already hold.
        valid = measured & ~known
        truth = label_occupied[valid]
        for name, probability in (variants or {}).items():
            predicted = probability[valid] >= .5
            tally = self.cells.setdefault(name, [0, 0, 0, 0])
            tally[0] += int(np.sum(predicted & truth)); tally[1] += int(np.sum(predicted & ~truth))
            tally[2] += int(np.sum(~predicted & truth)); tally[3] += int(np.sum(~predicted & ~truth))
        # Objects: each group whose cells belong to something real.
        for item, owner in zip(objects, object_owner):
            klass = scene.by_id[owner].klass if owner >= 0 else None
            if klass not in OBJECT_CLASSES or "variants" not in item:
                continue
            row = OBJECT_CLASSES.index(klass)
            chosen = {**item["variants"], "tracked": OBJECT_CLASSES.index(item["class"])}
            for name, predicted in chosen.items():
                self.objects.setdefault(name, np.zeros((len(OBJECT_CLASSES),) * 2, int))[row, predicted] += 1
        # The cells no sensor has reached: the generative estimate against the truth, at each share of its draws.
        if generated is not None:
            blind = deck & ~seen & ~known
            there = truth_height[blind] >= OCCUPIED_M
            for name, guess in [(f"generated_{int(s * 100)}", generated[1][blind] >= s - 1e-6) for s in SHARES]:
                tally = self.blind[name]
                tally[0] += int(np.sum(guess & there)); tally[1] += int(np.sum(guess & ~there))
                tally[2] += int(np.sum(~guess & there)); tally[3] += int(np.sum(~guess & ~there))
            both = (generated[1][blind] >= .5) & there
            self.height_error += float(np.abs(generated[0][blind][both] - truth_height[blind][both]).sum())
            self.height_count += int(both.sum())

    def result(self):
        return {"frames": self.frames, "cells": self.cells,
                "objects": {k: v.tolist() for k, v in self.objects.items()}, "blind": self.blind,
                "height_error": self.height_error, "height_count": self.height_count}


def merge(results):
    """Add up the counts of several evaluations and turn them into rates."""
    cells, objects, blind = {}, {}, {}
    height_error, height_count, frames = 0., 0, 0
    for item in results:
        frames += item["frames"]; height_error += item["height_error"]; height_count += item["height_count"]
        for name, tally in item["cells"].items():
            cells[name] = [a + b for a, b in zip(cells.get(name, [0, 0, 0, 0]), tally)]
        for name, tally in item["blind"].items():
            blind[name] = [a + b for a, b in zip(blind.get(name, [0, 0, 0, 0]), tally)]
        for name, matrix in item["objects"].items():
            objects[name] = (np.asarray(objects[name]) + np.asarray(matrix)).tolist() if name in objects else matrix

    def rates(tally):
        tp, fp, fn, tn = tally
        precision, recall = tp / max(tp + fp, 1), tp / max(tp + fn, 1)
        return {"precision": precision, "recall": recall, "f1": 2 * precision * recall / max(precision + recall, 1e-9),
                "false_alarm": fp / max(fp + tn, 1), "iou": tp / max(tp + fp + fn, 1), "positives": tp + fn,
                "count": tp + fp + fn + tn}

    def kinds(matrix):
        m = np.asarray(matrix)
        rows = m.sum(1)
        present = rows > 0
        return {"accuracy": float(np.trace(m) / max(m.sum(), 1)),
                "balanced_accuracy": float(np.mean(np.diag(m)[present] / rows[present])) if present.any() else 0.,
                "confusion": m.tolist(), "classes": list(OBJECT_CLASSES), "count": int(m.sum())}

    return {"frames": frames, "cells": {k: rates(v) for k, v in cells.items()},
            "objects": {k: kinds(v) for k, v in objects.items()},
            "generator": {**{k: rates(v) for k, v in blind.items()},
                          "height_error_m": height_error / max(height_count, 1), "height_count": height_count}}


def write_split(folder, held_share=.25):
    files = sorted(path.name for path in Path(folder).glob("ep_*.npz") if not path.name.endswith(".part.npz"))
    held = max(1, int(round(len(files) * held_share)))
    split = {"train": files[:-held], "held": files[-held:]}
    (Path(folder) / "split.json").write_text(json.dumps(split), encoding="utf-8")
    return split
