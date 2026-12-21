"""The landing judgement drawn from the grid: is the pad clear, how sure, how close is the nearest thing,
which way is the vehicle drifting, and what to advise.

The pad is clear only when the touchdown area has been seen recently enough nearly everywhere and no
obstacle cell is in the final approach area. A cell that is only remembered still counts as an obstacle
until it is seen clear. This is advice for the cabin display; it commands nothing.
"""
from __future__ import annotations

import math

import numpy as np

COVERAGE_CLEAR = .95
DECISION_PHASES = ("decision", "descent")

STATUS_TEXT = {"clear": "패드 비어 있음", "occupied": "패드에 물체", "unconfirmed": "확인 중"}
DEGRADED_TEXT = "먼지와 비로 시야 불량"
ADVICE_TEXT = {"approach": "접근 중", "land": "착륙 진행", "hold": "정지 후 확인", "go_around": "복행 권고",
               "abort": "착륙 중단 권고", "landed": "착륙 완료"}


class PadAreas:
    def __init__(self, centers, pad):
        r = np.hypot(centers[:, 0], centers[:, 1])
        self.tlof = r <= pad.tlof_radius_m
        self.fato = r <= pad.fato_radius_m
        self.safety = r <= pad.safety_radius_m


# Returns raised off the deck that do not come back to the same cell are dust or rain, not things. When
# this share of the cells round the vehicle shows them, the sensors are looking through clutter.
CLUTTER_DEGRADED = .06
CLUTTER_RADIUS_M = 14.
# In clutter, what was found while the view was clear is still believed. Something new counts against the
# pad only where the sensors are returning plenty (four returns a frame or more), a real share of them
# raised, again and again: a thing hides the deck under it, dust and rain let it show through, and a cell
# with one or two returns a frame that are mostly dust says nothing either way.
# (Tried first, 2026-11-23: "comes back nine frames in ten" dropped a person in fog; "comes back to one
# height" dropped everything in rain, whose drops return from any height; "a share raised" alone let through
# the cells under the wing that get one dust return and one real one.)
STRONG_PERSISTENCE = .8
STRONG_RAISED_SHARE = .3
STRONG_RETURNS_A_FRAME = 4.


def strong_evidence(measured, returns_a_frame, persistence, raised_share, confirmed):
    """Cells whose evidence may count while the sensors look through clutter. ``confirmed`` are the cells
    found while the view was clear; one not measured now keeps what was found of it before."""
    plenty = (returns_a_frame >= STRONG_RETURNS_A_FRAME) & (persistence >= STRONG_PERSISTENCE) & (raised_share >= STRONG_RAISED_SHARE)
    return ~measured | confirmed | plenty


def sensing(centers, pose, measured, known, persistence, last_elevated):
    """How much of what the sensors return round the vehicle is clutter, and whether that is too much."""
    near = measured & ~known & (np.hypot(centers[:, 0] - pose["x"], centers[:, 1] - pose["y"]) <= CLUTTER_RADIUS_M)
    transient = near & (last_elevated > 0) & (persistence < .6)
    clutter = float(transient.sum() / max(int(near.sum()), 1))
    return {"clutter": clutter, "degraded": clutter >= CLUTTER_DEGRADED}


# An obstacle not seen again for this long is a memory: it may have gone, it may be there.
STALE_S = 5.


def pad_status(areas, probability, fresh, seen, threshold=.5, strong=None, age=None):
    """``strong`` (when the sensors are looking through clutter) marks the cells whose evidence may count.
    ``age`` is how long ago each cell was last seen: an obstacle remembered from longer ago than ``STALE_S``
    says neither "obstacle" nor "clear" (measured 2026-11-23: with the belly camera out nothing looks at
    the pad again, and a cell wrongly found from afar read "obstacle on the pad" to the ground)."""
    occupied_cells = areas.fato & seen & (probability >= threshold)
    if age is not None:
        stale = occupied_cells & (age > STALE_S)
        occupied_cells = occupied_cells & ~stale
        if not occupied_cells.any() and stale.any():
            coverage = float(fresh[areas.tlof].mean()) if areas.tlof.any() else 0.
            return "unconfirmed", coverage, 0
    if strong is not None:
        weak = occupied_cells & ~strong
        occupied_cells = occupied_cells & strong
        if not occupied_cells.any() and weak.any():
            # Something may be there, or it is the dust: neither "clear" nor "obstacle" can be said.
            coverage = float(fresh[areas.tlof].mean()) if areas.tlof.any() else 0.
            return "unconfirmed", coverage, 0
    coverage = float(fresh[areas.tlof].mean()) if areas.tlof.any() else 0.
    if occupied_cells.any():
        status = "occupied"
    elif coverage < COVERAGE_CLEAR:
        status = "unconfirmed"
    else:
        status = "clear"
    return status, coverage, int(occupied_cells.sum())


class PadStatusFilter:
    """Steadies the pad's status across frames, as a perception output should be.

    An obstacle is reported once the evidence is there in ``rise`` of the last ``window`` frames, and
    withdrawn only after ``fall`` frames in a row without it. A pad not seen well enough is never
    "clear", whatever the history says.
    """

    def __init__(self, rise=2, window=3, fall=3):
        self.rise, self.window, self.fall = rise, window, fall
        self.evidence, self.quiet, self.occupied = [], 0, False

    def update(self, raw_status):
        evidence = raw_status == "occupied"
        self.evidence = (self.evidence + [evidence])[-self.window:]
        self.quiet = 0 if evidence else self.quiet + 1
        if not self.occupied and sum(self.evidence) >= self.rise:
            self.occupied = True
        elif self.occupied and self.quiet >= self.fall:
            self.occupied = False
        if self.occupied:
            return "occupied"
        return "unconfirmed" if raw_status == "occupied" else raw_status


def clearance(pose, centers, probability, heights, seen, envelope_m, threshold=.5):
    """Nearest obstacle to the rotor envelope: distance (m), and the cell it is in."""
    mask = seen & (probability >= threshold)
    if not mask.any():
        return None
    pts, top = centers[mask], heights[mask]
    horizontal = np.maximum(np.hypot(pts[:, 0] - pose["x"], pts[:, 1] - pose["y"]) - envelope_m, 0.)
    vertical = np.maximum(pose["z"] - top, 0.)
    distance = np.hypot(horizontal, vertical)
    k = int(np.argmin(distance))
    return {"distance_m": float(distance[k]), "x": float(pts[k, 0]), "y": float(pts[k, 1]), "top_m": float(top[k])}


def drift(pose):
    """Where the vehicle would touch down at its present drift, and the drift in its own frame."""
    vz = pose["vz"]
    height = pose["z"]
    falling = -vz > .2 and height > .05
    time_to_ground = height / -vz if falling else None
    px, py = pose["x"], pose["y"]
    if time_to_ground is not None:
        px, py = pose["x"] + pose["vx"] * min(time_to_ground, 20.), pose["y"] + pose["vy"] * min(time_to_ground, 20.)
    yaw = math.radians(pose["yaw_deg"])
    c, s = math.cos(yaw), math.sin(yaw)
    # Offset of the vehicle from the pad centre, in its own frame (forward, left).
    forward, left = c * pose["x"] + s * pose["y"], -s * pose["x"] + c * pose["y"]
    return {"touchdown_x": px, "touchdown_y": py, "offset_m": math.hypot(pose["x"], pose["y"]),
            "forward_m": forward, "left_m": left, "speed_mps": math.hypot(pose["vx"], pose["vy"]),
            "time_to_ground_s": time_to_ground}


def advice(phase, status):
    if phase == "landed":
        return "landed"
    if phase in ("approach", "reposition"):
        return "approach"
    if phase == "decision":
        return {"clear": "land", "occupied": "go_around", "unconfirmed": "hold"}[status]
    # Descending: an obstacle now is a reason to stop and climb away.
    return {"clear": "land", "occupied": "abort", "unconfirmed": "hold"}[status]


def drift_text(d):
    parts = []
    if abs(d["left_m"]) >= .3:
        parts.append(f"{'왼쪽' if d['left_m'] > 0 else '오른쪽'}으로 {abs(d['left_m']):.1f} m")
    if abs(d["forward_m"]) >= .3:
        parts.append(f"{'앞' if d['forward_m'] > 0 else '뒤'}로 {abs(d['forward_m']):.1f} m")
    return ", ".join(parts) + " 벗어남" if parts else "패드 중심 위"
