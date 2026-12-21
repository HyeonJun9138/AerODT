"""What stands and moves on the deck, as simple shapes a ray can hit.

Every object is made of parts (boxes, upright cylinders, spheres) placed in its own frame, and moves
along keyframes. Structures the vertiport's twin knows are objects too, marked ``known``: they are
the map. The scene answers two questions for a time: the shapes to cast rays at, and the truth a
perception is checked against (which deck cells are occupied, by what, and how high).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

# An object counts as on the deck, and so in the deck's occupancy, when its lowest part is this low.
ON_DECK_M = .5
# The height above the deck surface from which something is an obstacle to land on.
OBSTACLE_M = .2

LABELS = {
    "person": "작업자", "vehicle": "지상 차량", "aircraft": "주기 기체", "debris": "낙하물",
    "structure": "시설물", "drone": "소형 드론",
}
CLASSES = ("person", "vehicle", "aircraft", "debris", "structure", "drone")


@dataclass(frozen=True)
class Part:
    kind: str                    # box: size (l, w, h); cylinder: (radius, h); sphere: (radius,)
    offset: tuple[float, float, float]  # x, y in the object frame; z of the part's base (centre for a sphere)
    size: tuple[float, ...]


@dataclass(frozen=True)
class SceneObject:
    id: int
    klass: str
    label: str
    parts: tuple[Part, ...]
    path: tuple[tuple[float, float, float, float, float], ...]  # (t, x, y, z, yaw_deg)
    appear_s: float = -math.inf
    vanish_s: float = math.inf
    known: bool = False
    source: str = ""             # the structure id it came from, for known objects

    def present(self, t):
        return self.appear_s <= t < self.vanish_s

    def pose(self, t):
        """x, y, z, yaw (rad), vx, vy at time ``t`` (linear between keyframes, held at the ends)."""
        path = self.path
        if len(path) == 1 or t <= path[0][0]:
            row = path[0]
            return row[1], row[2], row[3], math.radians(row[4]), 0., 0.
        if t >= path[-1][0]:
            row = path[-1]
            return row[1], row[2], row[3], math.radians(row[4]), 0., 0.
        for a, b in zip(path, path[1:]):
            if a[0] <= t <= b[0]:
                span = max(b[0] - a[0], 1e-9)
                k = (t - a[0]) / span
                yaw = a[4] + ((b[4] - a[4] + 180) % 360 - 180) * k
                return (a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k,
                        math.radians(yaw), (b[1] - a[1]) / span, (b[2] - a[2]) / span)
        row = path[-1]
        return row[1], row[2], row[3], math.radians(row[4]), 0., 0.

    def extent(self):
        """Footprint length, width and top height of the object in its own frame."""
        xs, ys, top = [], [], 0.
        for part in self.parts:
            ox, oy, oz = part.offset
            if part.kind == "box":
                lx, ly, h = part.size
                xs += [ox - lx / 2, ox + lx / 2]; ys += [oy - ly / 2, oy + ly / 2]; top = max(top, oz + h)
            elif part.kind == "cylinder":
                r, h = part.size
                xs += [ox - r, ox + r]; ys += [oy - r, oy + r]; top = max(top, oz + h)
            else:
                r = part.size[0]
                xs += [ox - r, ox + r]; ys += [oy - r, oy + r]; top = max(top, oz + r)
        return max(xs) - min(xs), max(ys) - min(ys), top

    @property
    def on_deck(self):
        return self.path[0][3] < ON_DECK_M and self.klass != "drone"


@dataclass
class ShapeArrays:
    """All parts present at one time, in deck coordinates, grouped by kind for vectorised casting."""
    box_center: np.ndarray = field(default_factory=lambda: np.zeros((0, 3)))
    box_half: np.ndarray = field(default_factory=lambda: np.zeros((0, 3)))
    box_cos: np.ndarray = field(default_factory=lambda: np.zeros(0))
    box_sin: np.ndarray = field(default_factory=lambda: np.zeros(0))
    box_id: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=np.int32))
    cyl_xy: np.ndarray = field(default_factory=lambda: np.zeros((0, 2)))
    cyl_z: np.ndarray = field(default_factory=lambda: np.zeros((0, 2)))
    cyl_r: np.ndarray = field(default_factory=lambda: np.zeros(0))
    cyl_id: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=np.int32))
    sph_center: np.ndarray = field(default_factory=lambda: np.zeros((0, 3)))
    sph_r: np.ndarray = field(default_factory=lambda: np.zeros(0))
    sph_id: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=np.int32))


class DeckScene:
    """The objects of one scenario on one deck."""

    def __init__(self, site, objects):
        self.site = site
        self.objects = tuple(objects)
        self.by_id = {item.id: item for item in self.objects}

    def shapes(self, t):
        boxes, cylinders, spheres = [], [], []
        for item in self.objects:
            if not item.present(t):
                continue
            x, y, z, yaw, _, _ = item.pose(t)
            c, s = math.cos(yaw), math.sin(yaw)
            for part in item.parts:
                ox, oy, oz = part.offset
                px, py = x + c * ox - s * oy, y + s * ox + c * oy
                if part.kind == "box":
                    lx, ly, h = part.size
                    boxes.append((px, py, z + oz + h / 2, lx / 2, ly / 2, h / 2, c, s, item.id))
                elif part.kind == "cylinder":
                    r, h = part.size
                    cylinders.append((px, py, z + oz, z + oz + h, r, item.id))
                else:
                    spheres.append((px, py, z + oz, part.size[0], item.id))
        out = ShapeArrays()
        if boxes:
            b = np.asarray(boxes, dtype=float)
            out.box_center, out.box_half = b[:, 0:3], b[:, 3:6]
            out.box_cos, out.box_sin, out.box_id = b[:, 6], b[:, 7], b[:, 8].astype(np.int32)
        if cylinders:
            k = np.asarray(cylinders, dtype=float)
            out.cyl_xy, out.cyl_z, out.cyl_r, out.cyl_id = k[:, 0:2], k[:, 2:4], k[:, 4], k[:, 5].astype(np.int32)
        if spheres:
            p = np.asarray(spheres, dtype=float)
            out.sph_center, out.sph_r, out.sph_id = p[:, 0:3], p[:, 3], p[:, 4].astype(np.int32)
        return out

    def truth_grid(self, t, grid):
        """Top height above the deck (m) and the object id occupying each cell, for objects on the deck.

        ``grid`` gives ``centers`` (n, 2) and ``cell_m``. A cell is occupied by a part whose footprint
        reaches into it (the centre test is widened by half a cell so that small objects still fill one).
        """
        centers, half = grid.centers, grid.cell_m / 2
        height = np.zeros(len(centers), dtype=np.float32)
        owner = np.full(len(centers), -1, dtype=np.int32)
        for item in self.objects:
            if not item.present(t) or not item.on_deck:
                continue
            x, y, z, yaw, _, _ = item.pose(t)
            c, s = math.cos(yaw), math.sin(yaw)
            for part in item.parts:
                ox, oy, oz = part.offset
                px, py = x + c * ox - s * oy, y + s * ox + c * oy
                dx, dy = centers[:, 0] - px, centers[:, 1] - py
                if part.kind == "box":
                    lx, ly, h = part.size
                    u, v = c * dx + s * dy, -s * dx + c * dy
                    inside = (np.abs(u) <= lx / 2 + half) & (np.abs(v) <= ly / 2 + half)
                    top = z + oz + h
                elif part.kind == "cylinder":
                    r, h = part.size
                    inside = np.maximum(np.abs(dx) - half, 0) ** 2 + np.maximum(np.abs(dy) - half, 0) ** 2 <= r * r
                    top = z + oz + h
                else:
                    continue
                if top < OBSTACLE_M:
                    continue
                higher = inside & (top > height)
                height[higher] = top
                owner[higher] = item.id
        return height, owner

    def truth_objects(self, t):
        """The objects present at ``t``, as perception would ideally report them."""
        rows = []
        for item in self.objects:
            if not item.present(t):
                continue
            x, y, z, yaw, vx, vy = item.pose(t)
            length, width, top = item.extent()
            rows.append({"id": item.id, "class": item.klass, "label": item.label, "x": x, "y": y, "z": z,
                         "yaw_deg": math.degrees(yaw), "length_m": length, "width_m": width, "height_m": top,
                         "vx": vx, "vy": vy, "known": item.known, "on_deck": item.on_deck})
        return rows


# ---- makers for the objects scenarios place

def structure_object(identifier, structure):
    if structure.kind == "box":
        part = Part("box", (0., 0., structure.base_z), tuple(structure.size))
    else:
        part = Part("cylinder", (0., 0., structure.base_z), tuple(structure.size))
    return SceneObject(identifier, "structure", structure.label, (part,),
                       ((0., structure.x, structure.y, 0., structure.yaw_deg),), known=True, source=structure.id)


def person(identifier, path, *, appear_s=-math.inf, vanish_s=math.inf, height=1.75):
    parts = (Part("cylinder", (0., 0., 0.), (.24, height - .25)), Part("sphere", (0., 0., height - .13), (.13,)))
    return SceneObject(identifier, "person", LABELS["person"], parts, tuple(path), appear_s, vanish_s)


def ground_vehicle(identifier, path, *, appear_s=-math.inf, vanish_s=math.inf):
    parts = (Part("box", (0., 0., 0.), (2.6, 1.4, 1.25)), Part("box", (-.5, 0., 1.25), (1.2, 1.3, .55)))
    return SceneObject(identifier, "vehicle", LABELS["vehicle"], parts, tuple(path), appear_s, vanish_s)


def parked_aircraft(identifier, x, y, yaw_deg):
    parts = (Part("box", (0., 0., .55), (8.6, 1.9, 2.0)),
             Part("box", (.4, 0., 2.25), (1.7, 11.6, .3)),
             Part("box", (-3.8, 0., 2.0), (1.0, 4.2, .25)),
             Part("box", (0., 0., 0.), (2.4, 2.2, .55)))
    return SceneObject(identifier, "aircraft", LABELS["aircraft"], parts, ((0., x, y, 0., yaw_deg),))


def debris(identifier, x, y, *, size=(.55, .42, .3), yaw_deg=20., appear_s=-math.inf):
    return SceneObject(identifier, "debris", LABELS["debris"], (Part("box", (0., 0., 0.), size),),
                       ((0., x, y, 0., yaw_deg),), appear_s)


def drone(identifier, path, *, appear_s=-math.inf, vanish_s=math.inf):
    return SceneObject(identifier, "drone", LABELS["drone"], (Part("sphere", (0., 0., 0.), (.45,)),),
                       tuple(path), appear_s, vanish_s)
