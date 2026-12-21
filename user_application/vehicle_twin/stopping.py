"""How far each KP-2 travels from a ground speed to a stop in each return method, as measured.

The flight test braked at a distance worked out from a constant deceleration (the controller's braking limit
scaled down, 0.94 m/s^2 for the KP-2A). Once the nacelles are upright the full-size aircraft still flies on its
wing above about 45 m/s and slows by its drag alone, near 0.64 m/s^2, so it braked late and stopped 250 m past
the Yongsan pad before turning back to it; the small one's slower return methods overran by 100 to 370 m.

These tables are the distance and time to a stop from each speed, read off a reconversion flown from cruise
with the zero-velocity command it has always used (project_support/tools/calibrate_vehicle_twin_braking.py).
A flight starts braking where its table says it stops a little short (`STOP_SHARE`), then is told on the way
how fast it may still go for the distance left (`VdtProfileFlight.braking_velocity`).
"""

from bisect import bisect_left
from functools import lru_cache
import json
from math import hypot, isfinite, sqrt
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STOPPING_FILE = ROOT / "data/simulation/vehicle_twin/stopping_distances.json"
# The share of the distance left that a reconversion is planned to stop in; the rest is closed at low speed by the
# distance guidance. At 0.92 a small aircraft's attitude-holding return still ran 28 m past the pad.
STOP_SHARE = 0.85
# Short of the pad's centre the guidance aims at; the pad approach flies the last metres.
STOP_SHORT_M = 2.0
# The nacelles take a few seconds to stand up; this much of the entry speed is added before braking begins.
ENTRY_S = 1.5


class StoppingTable:
    """Distance and time to a stop by air speed, from rows of [speed m/s, distance m, time s] in rising speed."""

    def __init__(self, rows):
        self.rows = tuple((float(v), float(d), float(t)) for v, d, t in rows)
        if (len(self.rows) < 2 or self.rows[0] != (0., 0., 0.)
                or not all(isfinite(value) for row in self.rows for value in row)
                or any(a[0] >= b[0] or a[1] >= b[1] or a[2] > b[2] for a, b in zip(self.rows, self.rows[1:]))):
            raise ValueError("정지 거리표의 속도, 거리와 시간을 확인하세요.")
        self.speeds, self.distances, _ = zip(*self.rows)
        (v0, d0, _), (v1, d1, _) = self.rows[-2], self.rows[-1]
        # Above the measured speeds, the deceleration measured at the top goes on.
        self.top_deceleration = max(.1, (v1 * v1 - v0 * v0) / max(1e-6, 2 * (d1 - d0)))

    def at(self, speed):
        """(distance, time) to a stop from an air speed."""
        rows = self.rows
        if speed <= rows[0][0]:
            return 0.0, 0.0
        if speed >= rows[-1][0]:
            v, d, t = rows[-1]
            a = self.top_deceleration
            return d + (speed * speed - v * v) / (2 * a), t + (speed - v) / a
        i = bisect_left(self.speeds, speed)
        v0, d0, t0 = rows[i - 1]
        v1, d1, t1 = rows[i]
        share = (speed - v0) / (v1 - v0)
        return d0 + share * (d1 - d0), t0 + share * (t1 - t0)

    def speed_at(self, distance):
        """Exact inverse of the measured segments and the constant-deceleration extension."""
        if distance <= 0.:
            return 0.
        if distance >= self.distances[-1]:
            v, d, _ = self.rows[-1]
            return sqrt(v * v + 2 * self.top_deceleration * (distance - d))
        i = bisect_left(self.distances, distance)
        v0, d0, _ = self.rows[i - 1]
        v1, d1, _ = self.rows[i]
        return v0 + (distance - d0) * (v1 - v0) / (d1 - d0)


def ground_stop(table, ground_speed, tailwind):
    """Ground distance to a stop from a ground speed with a wind along the track (positive behind)."""
    if ground_speed <= 0.:
        return 0.
    distance, time = table.at(max(0.0, ground_speed - tailwind))
    if tailwind < 0.:
        # Ground speed reaches zero with airspeed still equal to the headwind.
        # Integrating all the way to zero airspeed would subtract a backwards leg.
        remaining, duration = table.at(-tailwind)
        distance -= remaining
        time -= duration
    return max(0.0, distance + tailwind * time)


def crosswind_reserve(table, ground_speed, tailwind, crosswind):
    """Extra ground distance if the wing keeps the entry crab while slowing."""
    along = ground_speed - tailwind
    if ground_speed <= 0. or along <= 0. or crosswind == 0.:
        return 0.
    # The measured stop is along the airflow. Scale both velocity arguments
    # so the table sees the full airspeed and the wind still acts for the
    # measured time. Project the resulting distance back onto the route.
    projection = along / hypot(along, crosswind)
    projected = projection * ground_stop(table, ground_speed / projection, tailwind / projection)
    return max(0., projected - ground_stop(table, ground_speed, tailwind))


def ground_speed_for(table, distance, tailwind, highest=150.0):
    """The ground speed from which the aircraft stops in `distance` (the inverse of ground_stop)."""
    if distance <= 0:
        return 0.0
    if tailwind == 0:
        return min(highest, table.speed_at(distance))
    low, high = 0.0, highest
    if ground_stop(table, high, tailwind) <= distance:
        return high
    for _ in range(40):
        middle = (low + high) / 2
        if ground_stop(table, middle, tailwind) < distance:
            low = middle
        else:
            high = middle
    return low


@lru_cache(maxsize=2)
def _read(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def table_key(model, engine=None):
    """The original Python drive owns the bare key. Each additional drive has its own measured coastdown."""
    return model if engine in (None, "python") else f"{model}@{engine}"


def stopping_table(model, mode, path=STOPPING_FILE, engine=None):
    """The measured table of an aircraft and return method on its dynamics executor, else its automatic one's;
    for an executor not yet measured, the earlier plant's; else None."""
    document = _read(str(path)) or {}
    models = document.get("models", {})
    methods = models.get(table_key(model, engine)) or models.get(model, {})
    entry = methods.get(mode) or methods.get("auto")
    return StoppingTable(entry["rows"]) if entry and len(entry["rows"]) >= 2 else None
