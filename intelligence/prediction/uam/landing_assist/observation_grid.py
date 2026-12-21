"""The observation grid: what the sensors have said about each square metre of the deck, and when.

This is the encoding the cabin display and the landing judgement both read (the place Tesla's shared
vision encoder has in FSD v15). Returns are folded into cells round the pad: how many, how high, how
far from the sensor, which sensors, over the last frames, and when each cell was last seen at all.
Features for the cell classifier are made from it; nothing is filled into a cell no return reached.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

SENSOR_BITS = {"nose_down": 1, "belly": 2, "left": 4, "right": 8, "vertiport_lidar": 16}
# Returns this far below the deck surface are the ground beyond the edge (the deck is not there).
VOID_BELOW_M = -3.
# Returns higher than this above the deck are not about the deck surface (air, the vehicle's own space).
CEILING_M = 8.
# A return this high above the deck is an elevated one (the rule's threshold and a feature).
ELEVATED_M = .25
# A cell seen within this long is fresh; older is remembered.
FRESH_S = 2.
FEATURES = (
    "returns_log", "frames_seen", "persistence", "elevated_share", "z_max", "z_mean", "z_std", "z_frame_max",
    "range", "last_z_max", "last_elevated", "near_z_max", "near_persistence", "vehicle_height", "vehicle_distance",
    "age", "ground_share", "z_frame_std",
)
# Returns this low are the deck itself showing through (between dust grains, round small things).
GROUND_M = .12


@dataclass(frozen=True)
class GridSpec:
    size: int = 64
    cell_m: float = 1.
    origin_m: float = -32.

    @property
    def count(self):
        return self.size * self.size

    @property
    def centers(self):
        k = self.origin_m + self.cell_m * (np.arange(self.size) + .5)
        xx, yy = np.meshgrid(k, k)
        return np.stack([xx.ravel(), yy.ravel()], axis=1)

    def index(self, x, y):
        ix = np.floor((x - self.origin_m) / self.cell_m).astype(np.int64)
        iy = np.floor((y - self.origin_m) / self.cell_m).astype(np.int64)
        inside = (ix >= 0) & (ix < self.size) & (iy >= 0) & (iy < self.size)
        return iy * self.size + ix, inside

    def describe(self):
        return {"size": self.size, "cell_m": self.cell_m, "origin_m": self.origin_m}


def self_filter(points, pose, radius):
    """Returns inside the vehicle's own envelope (the site lidar sees the vehicle) are dropped."""
    if pose is None or len(points) == 0:
        return np.ones(len(points), dtype=bool)
    dx, dy = points[:, 0] - pose["x"], points[:, 1] - pose["y"]
    inside = (dx * dx + dy * dy < radius * radius) & (points[:, 2] > pose["z"] + .3) & (points[:, 2] < pose["z"] + 3.4)
    return ~inside


class ObservationGrid:
    def __init__(self, spec=GridSpec(), frames=10, deck_bounds=None):
        self.spec, self.frames = spec, frames
        n = spec.count
        self.centers = spec.centers
        self.deck = np.ones(n, dtype=bool)
        if deck_bounds is not None:
            x0, x1, y0, y1 = deck_bounds
            c = self.centers
            self.deck = (c[:, 0] > x0) & (c[:, 0] < x1) & (c[:, 1] > y0) & (c[:, 1] < y1)
        shape = (frames, n)
        self.count = np.zeros(shape, np.float32)
        self.elevated = np.zeros(shape, np.float32)
        self.z_max = np.full(shape, -np.inf, np.float32)
        self.z_sum = np.zeros(shape, np.float32)
        self.z_sum2 = np.zeros(shape, np.float32)
        self.range_sum = np.zeros(shape, np.float32)
        self.void = np.zeros(shape, np.float32)
        self.ground = np.zeros(shape, np.float32)
        self.sources = np.zeros(n, np.uint8)
        self.last_seen = np.full(n, -np.inf)
        self.slot = -1
        self.time = 0.

    def advance(self, t):
        """Start a new frame at time ``t`` (the oldest frame is forgotten)."""
        self.slot = (self.slot + 1) % self.frames
        k = self.slot
        self.count[k] = 0; self.elevated[k] = 0; self.z_max[k] = -np.inf; self.z_sum[k] = 0
        self.z_sum2[k] = 0; self.range_sum[k] = 0; self.void[k] = 0; self.ground[k] = 0
        self.sources[:] = 0
        self.time = t

    def add(self, sweep, pose=None, envelope_m=6.2):
        """Fold one delivered sweep into the current frame."""
        points = sweep.points
        if len(points) == 0:
            return
        keep = self_filter(points, pose, envelope_m)
        points = points[keep]
        cells, inside = self.spec.index(points[:, 0], points[:, 1])
        z = points[:, 2]
        band = inside & (z < CEILING_M)
        void = band & (z < VOID_BELOW_M)
        on = band & ~void
        k = self.slot
        origin = np.asarray(sweep.origin, dtype=np.float32)
        ranges = np.linalg.norm(points - origin[None, :], axis=1)
        c = cells[on]
        np.add.at(self.count[k], c, 1)
        np.add.at(self.elevated[k], c, (z[on] > ELEVATED_M).astype(np.float32))
        np.maximum.at(self.z_max[k], c, z[on])
        np.add.at(self.z_sum[k], c, z[on])
        np.add.at(self.z_sum2[k], c, z[on] * z[on])
        np.add.at(self.range_sum[k], c, ranges[on])
        np.add.at(self.ground[k], c, (np.abs(z[on]) < GROUND_M).astype(np.float32))
        np.add.at(self.void[k], cells[void], 1)
        seen = np.concatenate([c, cells[void]])
        self.last_seen[seen] = np.maximum(self.last_seen[seen], sweep.measured_s)
        self.sources[seen] |= SENSOR_BITS.get(sweep.sensor_id, 32)

    # ---- what the grid says
    def age(self, t=None):
        return (self.time if t is None else t) - self.last_seen

    def fresh(self):
        return self.age() <= FRESH_S

    def seen(self):
        return np.isfinite(self.last_seen)

    def features(self, pose):
        """The cell classifier's inputs, one row per cell (``FEATURES`` in order)."""
        count = self.count.sum(0)
        frames_seen = (self.count > 0).sum(0).astype(np.float32)
        frames_elevated = (self.elevated > 0).sum(0).astype(np.float32)
        elevated = self.elevated.sum(0)
        has = self.count > 0
        z_max = np.where(has, self.z_max, 0.)
        zm = np.where(frames_seen > 0, np.max(np.where(has, self.z_max, -np.inf), axis=0), 0.)
        mean = self.z_sum.sum(0) / np.maximum(count, 1)
        var = np.maximum(self.z_sum2.sum(0) / np.maximum(count, 1) - mean * mean, 0)
        frame_max = z_max.sum(0) / np.maximum(frames_seen, 1)
        frame_std = np.sqrt(np.maximum((z_max * z_max).sum(0) / np.maximum(frames_seen, 1) - frame_max * frame_max, 0))
        ground_share = self.ground.sum(0) / np.maximum(count, 1)
        last = self.slot
        last_max = z_max[last]
        last_elevated = (self.elevated[last] > 0).astype(np.float32)
        persistence = frames_elevated / np.maximum(frames_seen, 1)
        size = self.spec.size
        near_max = _neighbour(np.clip(zm, 0, 5).reshape(size, size), np.maximum).ravel()
        near_persistence = _neighbour((frames_elevated / self.frames).reshape(size, size), np.add).ravel() / 9
        if pose is not None:
            height = np.full(len(count), pose["z"] / 30., np.float32)
            distance = np.hypot(self.centers[:, 0] - pose["x"], self.centers[:, 1] - pose["y"]) / 20.
        else:
            height = np.zeros(len(count), np.float32); distance = np.zeros(len(count), np.float32)
        age = np.clip(np.nan_to_num(self.age(), posinf=10.), 0, 10) / 5.
        columns = [np.log1p(count), frames_seen / self.frames, persistence, elevated / np.maximum(count, 1),
                   np.clip(zm, -1, 5), np.clip(mean, -1, 5), np.sqrt(var), np.clip(frame_max, -1, 5),
                   self.range_sum.sum(0) / np.maximum(count, 1) / 100., np.clip(last_max, -1, 5), last_elevated,
                   near_max, near_persistence, height, distance, age, ground_share, np.clip(frame_std, 0, 3)]
        return np.stack(columns, axis=1).astype(np.float32)

    def recent_elevated(self, frames=2):
        """Cells with an elevated return in the last ``frames`` frames: where things are now, not where they were."""
        out = np.zeros(self.spec.count, bool)
        for back in range(min(frames, self.frames)):
            out |= self.elevated[(self.slot - back) % self.frames] > 0
        return out

    def dense(self, frames=1, minimum=3):
        """Cells that got at least ``minimum`` returns in one of the last ``frames`` frames: looked at closely
        enough to say what is not there. A far lidar's sparse rays pass either side of a thin thing; a cell
        it touched once has been seen, but not seen to be empty."""
        out = np.zeros(self.spec.count, bool)
        for back in range(min(frames, self.frames)):
            out |= self.count[(self.slot - back) % self.frames] >= minimum
        return out

    def returns_now(self):
        """How many returns each cell got in this frame."""
        return self.count[self.slot]

    def measured(self):
        """Cells with deck returns in the remembered frames: the ones a classifier may answer for."""
        return self.count.sum(0) > 0

    def heights(self):
        """The highest return of each cell over the remembered frames (0 where none)."""
        has = self.count > 0
        return np.where(has.any(0), np.max(np.where(has, self.z_max, -np.inf), axis=0), 0.).astype(np.float32)


def _neighbour(values, combine):
    padded = np.pad(values, 1, mode="edge")
    out = values.copy()
    h, w = values.shape
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0:
                continue
            out = combine(out, padded[1 + dy:1 + dy + h, 1 + dx:1 + dx + w])
    return out
