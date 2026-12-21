"""The approach a scenario flies: a decelerating glide, a stop over the pad, a vertical descent.

This is a kinematic profile, not FastPhysics (ADR 20261123_uam_landing_assist): the landing display
needs a pose and a velocity at each moment, and a profile is enough to look at a deck from the way
an eVTOL would. Wind pushes the vehicle off the line and a correction brings it back, so there is a
drift to show. Everything is in the deck frame.
"""
from __future__ import annotations

import math
from dataclasses import dataclass


def _smooth(k):
    k = min(max(k, 0.), 1.)
    return k * k * (3 - 2 * k)


@dataclass(frozen=True)
class ApproachProfile:
    course_deg: float = 0.        # direction of travel in the deck frame (0 = along +x)
    start_distance_m: float = 400.
    start_height_m: float = 70.
    start_speed_mps: float = 22.
    decision_height_m: float = 30.  # where it stops over the pad and the landing is decided
    glide_end_m: float = 12.        # how short of the pad the glide ends
    glide_end_speed_mps: float = 2.5
    hover_s: float = 4.
    descent_mps: float = 1.5
    flare_height_m: float = 5.
    flare_mps: float = .6
    after_s: float = 2.
    wind_mps: float = 0.             # strength of the gusts the hold has to fight
    wind_phase: float = 0.

    # ---- phase times
    @property
    def glide_length_m(self):
        return math.hypot(self.start_distance_m - self.glide_end_m, self.start_height_m - self.decision_height_m)

    @property
    def glide_s(self):
        return 2 * self.glide_length_m / (self.start_speed_mps + self.glide_end_speed_mps)

    @property
    def reposition_s(self):
        return 2 * self.glide_end_m / self.glide_end_speed_mps

    @property
    def decision_s(self):
        """When it is stopped over the pad at the decision height."""
        return self.glide_s + self.reposition_s

    @property
    def descent_start_s(self):
        return self.decision_s + self.hover_s

    @property
    def touchdown_s(self):
        fast = max(self.decision_height_m - self.flare_height_m, 0.) / self.descent_mps
        return self.descent_start_s + fast + self.flare_height_m / self.flare_mps

    @property
    def duration_s(self):
        return self.touchdown_s + self.after_s

    # ---- the nominal path
    def _nominal(self, t):
        c, s = math.cos(math.radians(self.course_deg)), math.sin(math.radians(self.course_deg))
        if t <= self.glide_s:
            v0, v1, span = self.start_speed_mps, self.glide_end_speed_mps, self.glide_s
            a = (v0 - v1) / span
            k = (v0 * t - .5 * a * t * t) / self.glide_length_m
            along = -self.start_distance_m + (self.start_distance_m - self.glide_end_m) * k
            height = self.start_height_m + (self.decision_height_m - self.start_height_m) * k
        elif t <= self.decision_s:
            k = (t - self.glide_s) / self.reposition_s
            # Decelerating from the glide's end speed to a stop: s(k) = 2k - k^2 of the distance.
            along = -self.glide_end_m + self.glide_end_m * (2 * k - k * k)
            height = self.decision_height_m
        elif t <= self.descent_start_s:
            along, height = 0., self.decision_height_m
        else:
            fall = t - self.descent_start_s
            fast_s = max(self.decision_height_m - self.flare_height_m, 0.) / self.descent_mps
            if fall <= fast_s:
                height = self.decision_height_m - self.descent_mps * fall
            else:
                height = max(self.flare_height_m - self.flare_mps * (fall - fast_s), 0.)
            along = 0.
        return along * c, along * s, height

    def _wind(self, t):
        """The part of the position the wind has put off the line: lateral and along."""
        if self.wind_mps <= 0:
            return 0., 0.
        # Gusts matter most once slow; on the glide the vehicle crabs and holds the line well.
        slow = _smooth((t - self.glide_s * .7) / (self.glide_s * .3 + 1e-9))
        settled = 1 - _smooth((t - self.touchdown_s + 1.5) / 1.5)
        amplitude = .45 * self.wind_mps * slow * settled
        p = self.wind_phase
        lateral = amplitude * (math.sin(.21 * t + p) + .45 * math.sin(.57 * t + 2.1 * p))
        along = .5 * amplitude * math.sin(.33 * t + 1.3 * p + .7)
        return lateral, along

    def position(self, t):
        x, y, z = self._nominal(t)
        lateral, along = self._wind(t)
        c, s = math.cos(math.radians(self.course_deg)), math.sin(math.radians(self.course_deg))
        return x + along * c - lateral * s, y + along * s + lateral * c, z

    def pose(self, t, dt=.05):
        """Position, velocity and attitude (yaw along the course, pitch from deceleration, roll from turns)."""
        t = min(max(t, 0.), self.duration_s)
        x, y, z = self.position(t)
        xa, ya, za = self.position(max(t - dt, 0.))
        xb, yb, zb = self.position(min(t + dt, self.duration_s))
        span = max(min(t + dt, self.duration_s) - max(t - dt, 0.), 1e-6)
        vx, vy, vz = (xb - xa) / span, (yb - ya) / span, (zb - za) / span
        x0, y0, _ = self.position(max(t - 2 * dt, 0.))
        x1, y1, _ = self.position(min(t + 2 * dt, self.duration_s))
        ax = (x1 - 2 * x + x0) / (4 * dt * dt)
        ay = (y1 - 2 * y + y0) / (4 * dt * dt)
        c, s = math.cos(math.radians(self.course_deg)), math.sin(math.radians(self.course_deg))
        along_accel, side_accel = ax * c + ay * s, -ax * s + ay * c
        pitch = max(min(-math.degrees(math.atan2(along_accel, 9.81)) * 1.2, 12.), -8.)
        roll = max(min(math.degrees(math.atan2(side_accel, 9.81)) * 1.2, 15.), -15.)
        grounded = t >= self.touchdown_s - 1e-6
        if grounded:
            pitch = roll = 0.
            vx = vy = vz = 0.
        return {"t": float(t), "x": float(x), "y": float(y), "z": float(z), "vx": float(vx), "vy": float(vy),
                "vz": float(vz), "yaw_deg": float(self.course_deg), "pitch_deg": float(pitch), "roll_deg": float(roll),
                "phase": self.phase(t), "grounded": bool(grounded)}

    def phase(self, t):
        if t < self.glide_s:
            return "approach"
        if t < self.decision_s:
            return "reposition"
        if t < self.descent_start_s:
            return "decision"
        if t < self.touchdown_s:
            return "descent"
        return "landed"

    def path(self, step_s=1.):
        """The nominal track as points (for the guidance ribbon): x, y, z."""
        points, t = [], 0.
        while t < self.touchdown_s:
            points.append(self._nominal(t)); t += step_s
        points.append(self._nominal(self.touchdown_s))
        return points
