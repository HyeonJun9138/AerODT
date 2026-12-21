"""Direction-finding geolocation of an emitting radar by the swarm.

Each drone measures the bearing of the radar's emission once a second, with σ = 2° of noise from
the run's seeded random numbers. The bearings of the last 60 s are fitted by weighted least
squares: every bearing is a line through the drone along the measured direction, and the fix is
the point nearest all the lines, each weighted by 1/(σ r)^2 with r the drone's range to the
previous fix (a bearing's cross-range error grows with range). Bearings are treated as
independent from second to second.

A drone draws its lines from where it believes it is. On GNSS that is within a few metres; a
drone on its INS (GNSS jammed) is off by its drift, the same way for all its bearings, so the fix
moves with it and averaging does not remove it. The error radius reported is 2·DRMS (about
95 %) of the covariance

    P = A^-1  +  Σ_i (e_i^2 / 2) · M_i M_i^T

- A = Σ w n n^T over all bearings (n the unit normal of a bearing line): the bearing noise part.
- M_i = A^-1 S_i: how the fix follows drone i's position, S_i the part of A from its bearings.
- e_i: drone i's own position uncertainty (its GNSS/INS error), isotropic.

Lines that cross at wide angles (drones spread around the emitter, low GDOP) pin the fix down;
nearly parallel lines (drones bunched together) leave it loose along the line of sight. So the
error falls as the swarm spreads out, and rises when the drones' own positions drift.
"""
from __future__ import annotations

import math
from collections import deque

DF_SIGMA_DEG = 2.0
DF_WINDOW_S = 60.0
NOMINAL_RANGE_M = 20_000.0
MIN_RANGE_M = 500.0


class BearingFix:
    """Bearings of one emitter from several observers and the least-squares fix they give."""

    __slots__ = ('window_s', 'sigma_rad', 'records', 'x', 'y', 'error_m', 'first_error_m', 'first_t', 'observers')

    def __init__(self, window_s: float = DF_WINDOW_S, sigma_deg: float = DF_SIGMA_DEG) -> None:
        self.window_s = float(window_s)
        self.sigma_rad = math.radians(float(sigma_deg))
        self.records: deque = deque()
        self.x: float | None = None
        self.y: float | None = None
        self.error_m: float | None = None
        self.first_error_m: float | None = None
        self.first_t: float | None = None
        self.observers = 0

    def add(self, t: float, observer: str, px: float, py: float, bearing_rad: float, position_error_m: float) -> None:
        """A bearing (navigation, radians) measured at time t from where the observer believes it is."""
        nx, ny = math.cos(bearing_rad), -math.sin(bearing_rad)
        self.records.append((float(t), observer, float(px), float(py), nx, ny, nx * px + ny * py, float(position_error_m)))

    def solve(self, t: float, min_observers: int = 2, min_records: int = 6, min_span_s: float = 0.0) -> bool:
        """Refit with the bearings of the window ending at t; False when there is no fix.

        The first fix waits until the bearings span min_span_s (a fix from a second of bearings
        is not one an operator would report)."""
        records = self.records
        horizon = float(t) - self.window_s
        while records and records[0][0] < horizon:
            records.popleft()
        observers = {record[1] for record in records}
        self.observers = len(observers)
        if len(observers) < min_observers or len(records) < min_records:
            return False
        if self.x is None and records[-1][0] - records[0][0] < min_span_s:
            return False
        ref = (self.x, self.y) if self.x is not None else None
        fix = self._fit(ref)
        if fix is None:
            return False
        if ref is None:
            refit = self._fit(fix[:2])
            fix = refit if refit is not None else fix
        x, y, error = fix
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(error)):
            return False
        self.x, self.y, self.error_m = x, y, error
        if self.first_error_m is None:
            self.first_error_m, self.first_t = error, float(t)
        return True

    def _fit(self, ref):
        inv_sigma2 = 1.0 / (self.sigma_rad * self.sigma_rad)
        a11 = a12 = a22 = b1 = b2 = 0.0
        parts: dict = {}
        for _t, observer, px, py, nx, ny, d, position_error in self.records:
            if ref is None:
                r = NOMINAL_RANGE_M
            else:
                r = math.hypot(ref[0] - px, ref[1] - py)
                if r < MIN_RANGE_M:
                    r = MIN_RANGE_M
            w = inv_sigma2 / (r * r)
            wxx, wxy, wyy = w * nx * nx, w * nx * ny, w * ny * ny
            a11 += wxx
            a12 += wxy
            a22 += wyy
            b1 += w * nx * d
            b2 += w * ny * d
            part = parts.get(observer)
            if part is None:
                parts[observer] = [wxx, wxy, wyy, position_error]
            else:
                part[0] += wxx
                part[1] += wxy
                part[2] += wyy
                part[3] = position_error
        det = a11 * a22 - a12 * a12
        if det <= 1e-18 * max(1e-30, a11 * a22):
            return None
        i11, i12, i22 = a22 / det, -a12 / det, a11 / det
        x = i11 * b1 + i12 * b2
        y = i12 * b1 + i22 * b2
        trace = i11 + i22
        for s11, s12, s22, position_error in parts.values():
            if position_error <= 0.0:
                continue
            m11 = i11 * s11 + i12 * s12
            m12 = i11 * s12 + i12 * s22
            m21 = i12 * s11 + i22 * s12
            m22 = i12 * s12 + i22 * s22
            trace += 0.5 * position_error * position_error * (m11 * m11 + m12 * m12 + m21 * m21 + m22 * m22)
        return x, y, 2.0 * math.sqrt(max(0.0, trace))
