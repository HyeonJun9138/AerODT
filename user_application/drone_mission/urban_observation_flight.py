"""Repeatable low-altitude street pass using the existing native velocity controller."""

from math import hypot
from .flight import DroneFlight, clamp


class UrbanObservationFlight(DroneFlight):
    allow_live_wind = False

    # Local N/E/height above the synthetic level road, in metres.
    WAYPOINTS = ((4.0, 0.0, 3.3), (22.0, 0.8, 4.8), (24.0, -1.4, 4.0), (6.0, -1.4, 3.1), (0.0, 0.0, 2.5))

    def __init__(self, *args, **kwargs):
        super().__init__(*args, fixed_area=True, **kwargs)
        self.leg = 0
        self.manual = False

    def set_input(self, axes):
        super().set_input(axes)
        if any(vars(self.controls).values()) and not self.manual:
            self.manual = True
            self._event("street_pass_manual")

    def _pilot_velocity(self, state, **options):
        if self.manual:
            return super()._pilot_velocity(state, **options)
        if self.leg == len(self.WAYPOINTS):
            self.phase = "landing"
            return 0.0, 0.0, 0.0, 0.0
        north, east, alt = self.WAYPOINTS[self.leg]
        dn = north - state["north_m"]
        de = east - state["east_m"]
        dz = alt - state["altitude_m"]
        distance = hypot(dn, de)
        if distance < 0.85 and abs(dz) < 0.65:
            self.leg += 1
            self._event("street_pass_waypoint", index=self.leg)
        gain = min(0.85, 3 / max(distance, 0.01))
        heading_error = (-state["heading_deg"] + 180) % 360 - 180
        return dn * gain, de * gain, clamp(dz * 0.9, -1.2, 1.3), clamp(heading_error * 0.55, -26, 26)

    def snapshot(self, state=None):
        state = super().snapshot(state)
        state["street_pass"] = {
            "leg": self.leg,
            "legs": len(self.WAYPOINTS),
            "manual": self.manual,
            "complete": not self.manual and self.leg == len(self.WAYPOINTS) and state["grounded"],
        }
        return state
