"""From obstacle cells to objects: group them, measure each group, say what it is, keep it tracked.

Groups are the connected obstacle cells. Each is measured (size along its own axes, height, how full,
how much of it is only remembered, how near a structure the map knows) and classified by a rule or a
learned model. A tracker keeps the same number on the same thing from frame to frame and estimates
how it moves. The class decides which model the cabin display draws for it.
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np

from .mlp import Mlp

OBJECT_CLASSES = ("person", "vehicle", "aircraft", "debris", "structure")
LABELS = {"person": "작업자", "vehicle": "지상 차량", "aircraft": "주기 기체", "debris": "낙하물",
          "structure": "시설물", "unknown": "미확인 물체"}
OBJECT_FEATURES = ("cells_log", "length", "width", "height", "height_mean", "height_std", "fill", "elongation",
                   "remembered", "near_known")


def clusters(mask, size):
    """Connected groups (eight neighbours) of the cells in ``mask``: lists of flat indices."""
    remaining = set(np.flatnonzero(mask).tolist())
    groups = []
    while remaining:
        seed = remaining.pop()
        group, stack = [seed], [seed]
        while stack:
            cell = stack.pop()
            y, x = divmod(cell, size)
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if dx == 0 and dy == 0:
                        continue
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < size and 0 <= ny < size:
                        other = ny * size + nx
                        if other in remaining:
                            remaining.remove(other); group.append(other); stack.append(other)
        groups.append(group)
    return groups


def known_distance(x, y, structures):
    """How far a point is from the nearest footprint of a structure the map knows (m)."""
    best = math.inf
    for item in structures:
        if item["kind"] == "box":
            yaw = math.radians(item.get("yaw_deg", 0.))
            c, s = math.cos(yaw), math.sin(yaw)
            dx, dy = x - item["x"], y - item["y"]
            u, v = c * dx + s * dy, -s * dx + c * dy
            lx, ly = item["size"][0] / 2, item["size"][1] / 2
            d = math.hypot(max(abs(u) - lx, 0), max(abs(v) - ly, 0))
        else:
            d = max(math.hypot(x - item["x"], y - item["y"]) - item["size"][0], 0)
        best = min(best, d)
    return best


def known_cell_mask(centers, structures, margin=1.6):
    """Cells on or within ``margin`` of a structure the vertiport's own map knows. Those are the map, not
    something found on the deck: they are left out of the groups perception reports as objects. The margin
    is wide because a return that grazes a rail's face is shifted along its ray by the range noise, which
    puts raised returns in the cells beside it."""
    mask = np.zeros(len(centers), bool)
    for item in structures:
        dx, dy = centers[:, 0] - item["x"], centers[:, 1] - item["y"]
        if item["kind"] == "box":
            yaw = math.radians(item.get("yaw_deg", 0.))
            c, s = math.cos(yaw), math.sin(yaw)
            u, v = c * dx + s * dy, -s * dx + c * dy
            mask |= (np.abs(u) <= item["size"][0] / 2 + margin) & (np.abs(v) <= item["size"][1] / 2 + margin)
        else:
            mask |= np.hypot(dx, dy) <= item["size"][0] + margin
    return mask


def measure(group, centers, heights, fresh, cell_m, structures):
    """Shape of one group: a feature row and the plain figures the display shows."""
    idx = np.asarray(group)
    pts = centers[idx]
    h = heights[idx]
    cx, cy = float(pts[:, 0].mean()), float(pts[:, 1].mean())
    if len(idx) >= 2:
        cov = np.cov((pts - pts.mean(0)).T)
        values, vectors = np.linalg.eigh(cov)
        major = vectors[:, 1]
        yaw = math.atan2(major[1], major[0])
        u = (pts - pts.mean(0)) @ major
        v = (pts - pts.mean(0)) @ vectors[:, 0]
        # A group of cells reaches from the first cell's centre to the last; the object fills about half
        # of each end cell, not all of it.
        length, width = float(u.max() - u.min() + .5 * cell_m), float(v.max() - v.min() + .5 * cell_m)
        # The box's centre is the middle of its extent, not the mean of its cells.
        mid_u, mid_v = (u.max() + u.min()) / 2, (v.max() + v.min()) / 2
        cx, cy = cx + mid_u * major[0] + mid_v * vectors[0, 0], cy + mid_u * major[1] + mid_v * vectors[1, 0]
    else:
        yaw, length, width = 0., .5 * cell_m, .5 * cell_m
    top = float(np.percentile(h, 95))
    remembered = float(1 - fresh[idx].mean())
    near = known_distance(cx, cy, structures)
    row = [math.log1p(len(idx)), length, width, min(max(top, 0), 6), float(np.clip(h, 0, 6).mean()),
           float(np.clip(h, 0, 6).std()), len(idx) * cell_m * cell_m / max(length * width, 1e-6),
           length / max(width, .5), remembered, min(near, 10.) / 10.]
    shape = {"x": cx, "y": cy, "yaw_deg": math.degrees(yaw), "length_m": length, "width_m": width,
             "height_m": top, "cells": int(len(idx)), "remembered": remembered, "near_known_m": near}
    return np.asarray(row, np.float32), shape


class RuleObjectModel:
    id, label, kind = "rule", "규칙", "rule"

    def predict(self, rows):
        out = np.full((len(rows), len(OBJECT_CLASSES)), .05, np.float32)
        for k, row in enumerate(rows):
            length, width, height, near = row[1], row[2], row[3], row[9] * 10
            if near < 1.:
                c = "structure"
            elif length >= 5.5 or length * width >= 18:
                c = "aircraft"
            elif height < .75:
                c = "debris"
            elif length <= 1.6 and width <= 1.6 and height >= 1.1:
                c = "person"
            elif length <= 4.6:
                c = "vehicle"
            else:
                c = "structure"
            out[k, OBJECT_CLASSES.index(c)] = .8
        return out / out.sum(1, keepdims=True)

    def describe(self):
        return {"id": self.id, "label": self.label, "kind": self.kind}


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


class ObjectTracker:
    """Keeps a number on each object across frames and estimates how it moves."""

    def __init__(self, gate_m=2.5):
        self.gate_m, self.tracks, self.next_id = gate_m, {}, 1

    def update(self, t, found):
        """``found`` is a list of dicts with x, y; each gets ``track`` and ``vx``, ``vy``, ``seen_s``."""
        pairs = []
        for k, item in enumerate(found):
            for track_id, track in self.tracks.items():
                d = math.hypot(item["x"] - track["x"], item["y"] - track["y"])
                if d <= self.gate_m + .5 * max(item["length_m"], track["length_m"]):
                    pairs.append((d, k, track_id))
        pairs.sort()
        taken_found, taken_track, kept = set(), set(), {}
        for d, k, track_id in pairs:
            if k in taken_found or track_id in taken_track:
                continue
            taken_found.add(k); taken_track.add(track_id)
            track, item = self.tracks[track_id], found[k]
            dt = max(t - track["t"], 1e-3)
            k_v = .35
            item["vx"] = (1 - k_v) * track["vx"] + k_v * (item["x"] - track["x"]) / dt
            item["vy"] = (1 - k_v) * track["vy"] + k_v * (item["y"] - track["y"]) / dt
            # A class that flickers between two answers keeps the steadier one.
            votes = dict(track["votes"]); votes[item["class"]] = votes.get(item["class"], 0) + item["confidence"]
            item["class"] = max(votes, key=votes.get)
            item["track"], item["since_s"] = track_id, track["since"]
            kept[track_id] = {"x": item["x"], "y": item["y"], "vx": item["vx"], "vy": item["vy"], "t": t,
                              "length_m": item["length_m"], "since": track["since"],
                              "votes": {c: v * .9 for c, v in votes.items()}}
        for k, item in enumerate(found):
            if k in taken_found:
                continue
            track_id = self.next_id; self.next_id += 1
            item.update(track=track_id, vx=0., vy=0., since_s=t)
            kept[track_id] = {"x": item["x"], "y": item["y"], "vx": 0., "vy": 0., "t": t, "length_m": item["length_m"],
                              "since": t, "votes": {item["class"]: item["confidence"]}}
        self.tracks = kept
        for item in found:
            item["speed_mps"] = math.hypot(item["vx"], item["vy"])
            if item["speed_mps"] < .25:
                item["vx"] = item["vy"] = 0.; item["speed_mps"] = 0.
        return found


def structure_height_map(centers, structures, cell_m=1.):
    """The height (m) the vertiport's own map gives each cell: its structures, drawn into the grid."""
    height = np.zeros(len(centers), np.float32)
    half = cell_m / 2
    for item in structures:
        dx, dy = centers[:, 0] - item["x"], centers[:, 1] - item["y"]
        if item["kind"] == "box":
            yaw = math.radians(item.get("yaw_deg", 0.))
            c, s = math.cos(yaw), math.sin(yaw)
            u, v = c * dx + s * dy, -s * dx + c * dy
            inside = (np.abs(u) <= item["size"][0] / 2 + half) & (np.abs(v) <= item["size"][1] / 2 + half)
            top = item.get("base_z", 0.) + item["size"][2]
        else:
            r = item["size"][0]
            inside = np.maximum(np.abs(dx) - half, 0) ** 2 + np.maximum(np.abs(dy) - half, 0) ** 2 <= r * r
            top = item.get("base_z", 0.) + item["size"][1]
        height = np.where(inside & (top > height), top, height).astype(np.float32)
    return height


def class_votes(groups, cell_class):
    """What the cells of each group say it is: the geometric mean of their class probabilities."""
    rows = []
    for group in groups:
        logs = np.log(np.clip(cell_class[np.asarray(group)], 1e-4, 1.)).mean(axis=0)
        row = np.exp(logs - logs.max())
        rows.append(row / row.sum())
    return np.asarray(rows, np.float32).reshape(len(groups), len(OBJECT_CLASSES))


def objects_from_grid(t, grid, probability, model, structures, tracker, pad, threshold=.5, known=None, persistence=None,
                      min_persistence=.4, cell_class=None, class_mode="cluster", want_variants=False, strong=None):
    """The objects the obstacle cells make up, classified and tracked, nearest to the pad first.

    A group is classified from its shape by ``model`` (``cluster``), from what a deck-wide network says
    of its cells (``vote``, when ``cell_class`` is given), or from both multiplied (``combined``).
    """
    mask = (probability >= threshold) & grid.deck
    if known is not None:
        mask &= ~known
    # A cell seen in the last two seconds is part of an object only if it has had a raised return in the last
    # two frames: a thing that moved on does not leave a smear behind. A cell not looked at closely keeps its memory.
    # Nor does a cell that was only brushed by a far sensor's sparse rays drop out: it was not seen to be empty.
    mask &= grid.recent_elevated(2) | ~grid.dense(2)
    groups = clusters(mask, grid.spec.size)
    if persistence is not None:
        # Dust and rain are raised returns that do not come back in the same place: not objects. Judged only
        # on cells being looked at closely now; a remembered cell has no returns to count.
        looked_at = grid.dense(2)
        trusted = np.where(looked_at, persistence, 1.)
        groups = [group for group in groups if float(np.mean(trusted[group])) >= min_persistence]
        if strong is not None:
            # In clutter, a group is a thing if any of its cells has evidence that counts (guidance.strong_evidence).
            groups = [group for group in groups if bool(strong[group].any())]
    if not groups:
        tracker.update(t, [])
        return [], np.zeros((0, len(OBJECT_FEATURES)), np.float32), []
    heights, fresh = grid.heights(), grid.fresh()
    rows, shapes = [], []
    for group in groups:
        row, shape = measure(group, grid.centers, heights, fresh, grid.spec.cell_m, structures)
        rows.append(row); shapes.append(shape)
    rows = np.asarray(rows, np.float32)
    by_mode = {"cluster": model.predict(rows)}
    if cell_class is not None:
        by_mode["vote"] = class_votes(groups, cell_class)
        both = by_mode["cluster"] * by_mode["vote"]
        by_mode["combined"] = both / np.maximum(both.sum(axis=1, keepdims=True), 1e-9)
    if want_variants:
        by_mode["rule"] = RuleObjectModel().predict(rows)
    scores = by_mode.get(class_mode, by_mode["cluster"])
    found = []
    for k, shape in enumerate(shapes):
        best = int(np.argmax(scores[k]))
        klass = OBJECT_CLASSES[best]
        confidence = float(scores[k, best])
        mean_p = float(np.mean(probability[groups[k]]))
        distance = math.hypot(shape["x"], shape["y"])
        reach = distance - .5 * math.hypot(shape["length_m"], shape["width_m"])
        item = {**shape, "class": klass, "confidence": confidence * mean_p, "probability": mean_p,
                "label": LABELS[klass], "distance_m": distance, "on_fato": reach <= pad.fato_radius_m,
                "on_tlof": reach <= pad.tlof_radius_m, "known": shape["near_known_m"] < 1.,
                "scores": [float(v) for v in scores[k]]}
        if want_variants:
            item["variants"] = {name: int(np.argmax(values[k])) for name, values in by_mode.items()}
        found.append(item)
    tracker.update(t, found)
    for item in found:
        item["label"] = LABELS.get(item["class"], LABELS["unknown"])
    order = np.argsort([item["distance_m"] for item in found])
    return [found[k] for k in order], rows[order], [groups[k] for k in order]
