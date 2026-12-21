"""Bounded CSV projection of the current login's last flight. Never a file browser."""

from collections import deque
import math
import time

FIELDS = ("time_s", "latitude_deg", "longitude_deg", "altitude_m", "north_m", "east_m",
          "north_mps", "east_mps", "climb_mps", "airspeed_mps", "heading_deg", "roll_deg",
          "pitch_deg", "battery_pct")
HEADER = ("flight,aircraft," + ",".join(FIELDS) + "\r\n").encode("ascii")
ALIASES = {"time_s": ("state_time", "elapsed_s", "t_s"), "latitude_deg": ("latitude", "lat"),
           "longitude_deg": ("longitude", "lon"), "altitude_m": ("height_m", "alt_m"),
           "heading_deg": ("yaw_deg",)}


def number(value):
    # Values in a sheet must not carry user-supplied formulas, paths or model metadata.
    if type(value) not in (int, float) or not -1e13 < value < 1e13 or not math.isfinite(value):
        return ""
    return format(value, ".12g")


class RecentFlight:
    def __init__(self, *, clock=time.monotonic, max_bytes=16 * 1024 * 1024):
        self.clock = clock
        self.max_bytes = max_bytes
        self.discard()

    def discard(self):
        self.mode = None
        self.flight = None
        self.rows = deque()
        self.bytes = 0
        self.ends = None
        self.truncated = False
        self.vehicles = {}
        self.times = {}

    def begin(self, mode):
        if mode not in ("drone", "vdt", "manual", "single", "multi"):
            raise ValueError("Unknown flight type")
        self.discard()
        self.mode = mode
        self.flight = object()
        return self.flight

    def append(self, flight, state, vehicle=0):
        if not flight or flight is not self.flight or self.ends is not None or not isinstance(state, dict):
            return
        if isinstance(state.get("position"), dict):
            state = {**state["position"], **state}
        velocity = state.get("velocity_ned_mps")
        if (isinstance(velocity, (list, tuple)) and len(velocity) >= 3
                and all(type(v) in (float, int) for v in velocity[:3])):
            state = {**state, "north_mps": velocity[0], "east_mps": velocity[1], "climb_mps": -velocity[2]}
        fields = []
        for key in FIELDS:
            value = state.get(key)
            for alias in ALIASES.get(key, ()):
                if value is None:
                    value = state.get(alias)
            fields.append(number(value))
        if not fields[0] or not any(fields[1:6]):
            return
        if not isinstance(vehicle, (str, int)) or self.times.get(vehicle) == fields[0]:
            return
        self.times[vehicle] = fields[0]
        ordinal = self.vehicles.setdefault(vehicle, len(self.vehicles) + 1)
        row = (self.mode + "," + str(ordinal) + "," + ",".join(fields) + "\r\n").encode("ascii")
        self.rows.append(row)
        self.bytes += len(row)
        while self.bytes > self.max_bytes:
            self.bytes -= len(self.rows.popleft())
            self.truncated = True

    def finish(self, flight):
        if flight and flight is self.flight and self.ends is None:
            self.ends = self.clock() + 1800

    def status(self):
        if self.ends is not None and self.clock() >= self.ends:
            self.discard()
        return {"available": bool(self.rows and self.ends is not None), "rows": len(self.rows),
                "truncated": self.truncated}

    def export(self):
        return HEADER + b"".join(self.rows) if self.status()["available"] else None
