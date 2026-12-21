"""Pilot a campus approach using only qualified camera targets for landing."""

from dataclasses import asdict, dataclass
from math import atan2, degrees, hypot

from .campus_observation import CampusObservationFlight
from .flight import PilotInput, clamp, number


OBSERVATION_MAX_AGE_S = .55
FINAL_VISUAL_HEIGHT_M = .95
APPROACH_PHASES = {"departure", "approach", "cruise", "approach_high"}


@dataclass(frozen=True)
class LandingTarget:
    north_m: float
    east_m: float
    source: str

    def distance_from(self, north_m, east_m):
        return hypot(self.north_m - north_m, self.east_m - east_m)


class CampusLandingFlight(CampusObservationFlight):
    allow_battery_autoland = False

    def __init__(self, *args, traffic, **kwargs):
        super().__init__(*args, **kwargs)
        self.landing_traffic = traffic
        self.visual_height_m = self.course.landing.get("approach_height_m", self.course.cruise_height_m)
        self.extended_approach = "approach_entry" in self.course.landing
        self.visual_heading_deg = self.course.heading_deg
        if self.extended_approach:
            entry, hold = self.course.points[-2:]
            self.visual_heading_deg = degrees(atan2(hold[1] - entry[1], hold[0] - entry[0])) % 360
        self.departure_scan_time = None
        self.departure_time = None
        self.approach_traffic_at = None
        self.was_airborne = False
        self.visual_phase = "departure"
        self.landing_armed = False
        self.traffic_hold = True
        self.observed_at = None
        self.target_observed_at = None
        self.landing_target = None
        self.descent_target = None
        self.hold_reference = None

    def set_input(self, axes):
        if any(vars(PilotInput.parse(axes)).values()):
            raise ValueError("카메라 착륙 시험은 자동 비행을 사용합니다.")

    def _forecast_command(self, state, memo):
        # The landing's guidance moves through its own phases as it is asked: its forecast holds the command in hand.
        return self.command

    def action(self, action, value=None):
        if action == "departure_scan":
            if self.phase != "ready" or self.departure_time is not None:
                raise ValueError("이륙 전 카메라로 주변을 살피세요.")
            if self.departure_scan_time is None:
                self.departure_scan_time = self.runtime.observe()["time_s"]
                self._event("visual_departure_scan", time_s=self.departure_scan_time)
            return
        if action == "visual_landing":
            self._accept_visual_landing(value)
            return
        if action in {"land", "return", "cancel_assist", "cruise"}:
            raise ValueError("카메라 착륙 시험의 조작을 사용하세요.")
        if action == "takeoff":
            if self.departure_time is not None:
                raise ValueError("새 착륙 시험을 시작하세요.")
            if not self._traffic_clear(self.runtime.observe()):
                raise ValueError("카메라로 이륙 구역이 비어 있는지 확인하세요.")
        super().action(action, value)
        if action == "takeoff":
            self.departure_time = self.runtime.observe()["time_s"]
            self.landing_armed = False
            self._clear_target()
        elif action == "pause" and self.visual_phase not in {"landed", "aborted"}:
            self.traffic_hold = True
            self._clear_target()

    def _clear_target(self):
        self.landing_target = self.descent_target = None
        self.target_observed_at = None

    @staticmethod
    def _fresh(exposure, now):
        return exposure is not None and -.04 <= now - exposure <= OBSERVATION_MAX_AGE_S

    def _traffic_clear(self, state):
        return not self.traffic_hold and self._fresh(self.observed_at, state["time_s"])

    def _accept_visual_landing(self, value):
        if self.visual_phase in {"landed", "aborted"}:
            return
        if isinstance(value, dict) and value.get("hold") is True:
            self.traffic_hold = True
            self._clear_target()
        if (not isinstance(value, dict) or not isinstance(value.get("armed"), bool)
                or not isinstance(value.get("hold"), bool)):
            self._clear_target()
            raise ValueError("카메라 착륙 입력 형식이 올바르지 않습니다.")
        state = self.runtime.observe()
        stop = value["hold"]
        try:
            timestamp = value.get("time_s")
            exposure = number(timestamp) if type(timestamp) in (int, float) else None
            newer = (self._fresh(exposure, state["time_s"]) and exposure >= 0
                     and (self.observed_at is None or exposure > self.observed_at))
            if not newer and not stop:
                raise ValueError("새 촬영 시각의 교통 관측이 필요합니다.")
            if self.paused:
                return
            if newer:
                self.observed_at = exposure
                self.traffic_hold = stop
            self.landing_armed = value["armed"]
            if stop:
                return
            observed = value.get("target")
            target_time = None
            if observed is not None:
                timestamp = value.get("target_time_s")
                target_time = number(timestamp) if type(timestamp) in (int, float) else None
                if not self._fresh(target_time, state["time_s"]) or not 0 <= target_time <= exposure:
                    raise ValueError("새 영상에서 확인한 착륙 목표가 필요합니다.")
            if not self.landing_armed:
                self._clear_target()
                return
            if observed is None:
                self.landing_target = None
                if not self._final_without_target(state):
                    self._clear_target()
                return
            if not isinstance(observed, dict) or observed.get("source") not in ("H", "V", "point"):
                raise ValueError("착륙 목표의 종류가 올바르지 않습니다.")
            north, east = observed.get("north_m"), observed.get("east_m")
            if type(north) not in (int, float) or type(east) not in (int, float):
                raise ValueError("착륙 목표의 좌표가 올바르지 않습니다.")
            target = LandingTarget(number(north), number(east), observed["source"])
            area = self.course.landing["area"]
            if target.distance_from(area["north_m"], area["east_m"]) > area["radius_m"]:
                raise ValueError("착륙 목표가 시험 구역 밖에 있습니다.")
            self.landing_target = target
            self.target_observed_at = target_time
        except ValueError:
            self._clear_target()
            raise

    def _final_without_target(self, state):
        return (self.visual_phase == "descending" and self.descent_target is not None
                and state["altitude_m"] <= FINAL_VISUAL_HEIGHT_M
                and self.descent_target.distance_from(state["north_m"], state["east_m"]) < .32)

    def _qualified_target(self, state):
        if self.landing_target is not None:
            return self.landing_target if self._fresh(self.target_observed_at, state["time_s"]) else None
        if self._final_without_target(state):
            return self.descent_target
        return None

    def _guidance(self, state):
        if (self.phase != "ready" and self.visual_phase in APPROACH_PHASES
                and not self._traffic_clear(state)):
            return 0., 0., 0., 0.
        return super()._guidance(state)

    def _velocity_to(self, state, north, east, height, speed, *, climb_limit=1.65, descent_limit=1., heading=None):
        dn, de = north - state["north_m"], east - state["east_m"]
        scale = min(1.60, speed / max(.001, hypot(dn, de)))
        climb = clamp((height - state["altitude_m"]) * 1.1, -descent_limit, climb_limit)
        target_heading = self.visual_heading_deg if heading is None else heading
        heading_error = (target_heading - state["heading_deg"] + 180) % 360 - 180
        return dn * scale, de * scale, climb, clamp(heading_error, -30., 30.)

    def _extended_approach_velocity(self, state):
        n, e, h = state["north_m"], state["east_m"], state["altitude_m"]
        cruise = self.course.cruise_height_m
        speed = hypot(state["north_mps"], state["east_mps"])
        if self.visual_phase == "departure":
            if h < cruise - .55:
                return self._velocity_to(state, 0., 0., cruise, 1., climb_limit=2.35,
                                         heading=self.course.heading_deg)
            self.visual_phase = "cruise"
        if self.visual_phase == "cruise":
            point = self.course.points[self.segment + 1]
            remaining = hypot(point[0] - n, point[1] - e)
            final_segment = len(self.course.points) - 2
            at_entry = self.segment + 1 == final_segment
            if remaining < (.50 if at_entry else .80) and (not at_entry or speed < .55):
                self.segment += 1
                point = self.course.points[self.segment + 1]
                remaining = hypot(point[0] - n, point[1] - e)
                if at_entry:
                    self.visual_phase = "approach_high"
            if self.visual_phase == "cruise":
                return self._follow_segment(state, clamp(cruise - h, -1.6, 2.2), remaining)

        point = self.course.points[-1]
        remaining = hypot(point[0] - n, point[1] - e)
        height = self.visual_height_m
        if self.approach_traffic_at is None and remaining < 9.5 and h < height + 7.:
            self.approach_traffic_at = state["time_s"]
        if remaining < .30 and speed < .28 and abs(h - height) < .25 and abs(state["climb_mps"]) < .33:
            self.visual_phase = "ready"
            self.hold_reference = (*point, height)
            return None
        along, _ = self._project(n, e)
        end, entry = self.course.chainage[-1], self.course.chainage[-2]
        # The final glide profile follows measured position, so an optical hold cannot
        # advance the height command into the approach corridor.
        fraction = clamp((along - entry) / (end - entry), 0., 1.)
        glide_height = cruise + (height - cruise) * fraction
        return self._velocity_to(state, *point, glide_height, 2.55, descent_limit=1.8)

    def _pilot_velocity(self, state, **options):
        if self.extended_approach and self.visual_phase in APPROACH_PHASES:
            velocity = self._extended_approach_velocity(state)
            if velocity is not None:
                return velocity
        height = self.visual_height_m
        n, e, h = state["north_m"], state["east_m"], state["altitude_m"]
        speed = hypot(state["north_mps"], state["east_mps"])
        if self.visual_phase == "departure" and h < height - .35:
            return self._velocity_to(state, 0., 0., height, 1.)
        if self.visual_phase in {"departure", "approach"}:
            point = self.course.points[-1]
            self.visual_phase = "approach"
            if hypot(n - point[0], e - point[1]) >= .30 or speed >= .28 or abs(h - height) >= .25:
                return self._velocity_to(state, *point, height, 2.7)
            self.visual_phase = "ready"
            self.hold_reference = (*point, height)

        target = self._qualified_target(state)
        if not self.landing_armed or not self._traffic_clear(state) or target is None:
            self._clear_target()
            if self.hold_reference is None:
                # Raise a low abort enough to recover the target in the downward camera.
                self.hold_reference = (n, e, max(h, 2.2))
            if self.landing_armed or self.visual_phase != "ready":
                self.visual_phase = "holding"
            return self._velocity_to(state, *self.hold_reference, 1.)

        self.hold_reference = None
        aimed = self.descent_target
        if (aimed is not None and aimed.source == target.source
                and aimed.distance_from(target.north_m, target.east_m) <= .48
                and aimed.distance_from(n, e) <= .40):
            return self._descending_velocity(state, aimed)

        if (aimed is None and target.distance_from(n, e) <= .24 and speed <= .22
                and abs(h - height) < .26 and abs(state["climb_mps"]) < .33):
            self.descent_target = target
            self.visual_phase = "descending"
            return self._descending_velocity(state, target)
        self.descent_target = None
        self.visual_phase = "aligning"
        return self._velocity_to(state, target.north_m, target.east_m, height, 1.55)

    def _descending_velocity(self, state, target):
        north, east, _, yaw = self._velocity_to(state, target.north_m, target.east_m, 0., .60)
        return north, east, -clamp(.68 * state["altitude_m"], .20, .95), yaw

    def _check_mission(self, state):
        super()._check_mission(state)
        if not state["grounded"]:
            self.was_airborne = True
            return
        if not self.was_airborne or self.visual_phase in {"landed", "aborted"}:
            return
        target = self.descent_target
        self.landing_armed, armed = False, self.landing_armed
        if (self.visual_phase == "descending" and armed and self._traffic_clear(state)
                and target is not None and self._qualified_target(state) is not None
                and target.distance_from(state["north_m"], state["east_m"]) <= .40):
            self.visual_phase = "landed"
            self.at_end = True
            self._event("visual_landing_touchdown", time_s=state["time_s"], source=target.source,
                        north_m=state["north_m"], east_m=state["east_m"],
                        error_m=target.distance_from(state["north_m"], state["east_m"]))
        else:
            self.visual_phase = "aborted"
            self._clear_target()
            self._event("visual_landing_aborted", time_s=state["time_s"], reason="unexpected_contact",
                        north_m=state["north_m"], east_m=state["east_m"])

    def snapshot(self, state=None):
        snapshot = super().snapshot(state)
        target = self.descent_target or self.landing_target
        traffic_hold = not self._traffic_clear(snapshot)
        phase = self.visual_phase
        if self.departure_time is not None and phase in APPROACH_PHASES and traffic_hold:
            phase = "holding"
        snapshot["visual_landing"] = dict(phase=phase, armed=self.landing_armed, traffic_hold=traffic_hold,
                                          time_s=self.observed_at, target_time_s=self.target_observed_at,
                                          target=asdict(target) if target else None, departure_scan_s=self.departure_scan_time)
        now = snapshot["time_s"]
        landing_clock = self.approach_traffic_at if self.extended_approach else self.departure_time
        landing_s = None if landing_clock is None else now - landing_clock
        departure_s = None if self.departure_scan_time is None else now - self.departure_scan_time
        if self.extended_approach:
            snapshot["visual_landing"]["route_phase"] = self.visual_phase
        snapshot["urban_actors"] = self.landing_traffic.sample(landing_s, departure_s=departure_s, time_s=now)
        return snapshot

    def close(self, error=None):
        super().close(error, status="aborted" if self.visual_phase == "aborted" else "completed")
