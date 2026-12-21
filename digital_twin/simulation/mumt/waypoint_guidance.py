"""Fixed-wing UAV waypoint guidance and the waypoint state machine LAHGuidance builds on.

Ported from DSS_KU modules/sim/runtime/controllers/waypoint_pid.py (v1.7.69), where it is
WaypointPIDController: lookahead heading PI with roll/yaw-lag braking, corner anticipation,
Fly-by/Fly-over acceptance, in-flight plan-entry reacquisition, loiter and hover, the endless
completion loiter, input-mission blocks, boundary-guard cycles and the command dead time of
in-flight replans.

Changes from DSS_KU: terrain is a ground(lat, lon) callable passed to update() (it needs the
guidance geo); the 0401 report-before-advance handshake is an explicit option, off by default,
and the caller acknowledges with mark_current_waypoint_reported(); the unused wall_dt argument,
the unused line-search predicate and the single-file gain loader are gone (gain tables load in
parameters.py).
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterable, Sequence, Tuple

from .geo import GeoConverter, Ground, wrap_deg
from .turn_dynamics import (
    bank_angle_for_turn_rate_deg,
    clamp,
    interpolate_reference_turn_radius,
    turn_radius_from_rate_m,
    turn_rate_for_radius_rad_s,
)

# Vendor autopilot dead time between accepting a 0602 pathFollowing command and the airframe
# reacting (Sacheon field log: 0.45 s p50 minus telemetry staleness and 5 Hz quantisation).
# DSS_KU applies it only to a replan handed to an aircraft already flying.
COMMAND_DEAD_TIME_S = 0.19

# Fly-over (waypointPassType 3) pass radius: the minimum turn radius at maximum speed.
FLYOVER_PASS_RADIUS_M = float(interpolate_reference_turn_radius(50.0))
FIXED_WING_CAPTURE_RADIUS_MAX_M = 240.0
FLYOVER_PASS_RADIUS_MAX_M = 700.0


@dataclass
class PIDGains:
    yaw: float = 0.9
    yaw_i: float = 0.0
    pitch_rate: float = 1.4
    pitch_damp: float = 1.0
    alt_pitch: float = 0.03
    alt_i: float = 0.0
    throttle: float = 0.1
    throttle_alt: float = 0.0008
    throttle_i: float = 0.0
    lookahead_m: float = 120.0
    freeze_yaw_dist: float = 50.0
    freeze_alt_ratio: float = 0.5


DEFAULT_TUNED_GAINS = PIDGains(
    yaw=0.7034928181628536,
    yaw_i=0.024126824285276113,
    pitch_rate=3.2,
    pitch_damp=0.2,
    alt_pitch=0.09,
    alt_i=0.2,
    throttle=0.02,
    throttle_alt=0.0025000000000000005,
    throttle_i=0.026169406198635482,
    lookahead_m=196.375,
    freeze_yaw_dist=62.604277298027895,
    freeze_alt_ratio=0.5,
)


@dataclass
class WaypointTarget:
    """One executable waypoint in the local frame, with the ICD actions it carries."""

    pos: Tuple[float, float, float]
    speed: float | None = None
    filming: dict | None = None
    wp_id: int | None = None
    is_done: bool = False
    hover_time: float | None = None
    loiter: dict | None = None
    attack: dict | None = None
    input_mission_id: int | None = None
    input_mission_type: int | None = None
    region_type: int | None = None
    individual_mission_id: int | None = None
    individual_mission_type: int | None = None
    pattern_type: int | None = None
    path_id: int | None = None
    pass_type: int | None = None
    sep_m: float | None = None
    area_coverage_pass: str | None = None
    area_coverage_turn_phase: str | None = None
    area_turn_role: str | None = None
    complete_loiter_after_assignment: bool = False
    assignment_completion_seconds: float | None = None
    next_wp_id: int | None = None
    boundary_guard_loop: bool = False
    boundary_guard_loop_version: int | None = None
    boundary_guard_set_id: str | None = None
    boundary_guard_sequence: int | None = None
    boundary_guard_sequence_count: int | None = None
    boundary_guard_duration_s: float | None = None
    boundary_guard_cycle_first_wp_id: int | None = None
    boundary_guard_cycle_last_wp_id: int | None = None
    donut_loop: bool = False
    donut_loop_version: int | None = None
    donut_loop_set_id: str | None = None
    donut_loop_lap_id: str | None = None
    donut_loop_pass_index: int | None = None
    donut_loop_pass_count: int | None = None
    donut_loop_duration_s: float | None = None
    donut_loop_rotation_direction: str | None = None


_INT_FIELDS = (
    "wp_id",
    "input_mission_id",
    "input_mission_type",
    "region_type",
    "individual_mission_id",
    "individual_mission_type",
    "pattern_type",
    "path_id",
    "pass_type",
    "next_wp_id",
    "boundary_guard_loop_version",
    "boundary_guard_sequence",
    "boundary_guard_sequence_count",
    "boundary_guard_cycle_first_wp_id",
    "boundary_guard_cycle_last_wp_id",
)
_FLOAT_FIELDS = ("hover_time", "sep_m", "assignment_completion_seconds", "boundary_guard_duration_s")
_STR_FIELDS = ("area_coverage_pass", "area_coverage_turn_phase", "area_turn_role", "boundary_guard_set_id")
_FLAG_FIELDS = ("is_done", "complete_loiter_after_assignment", "boundary_guard_loop")


def _is_retired_reverse_pass(coverage_pass: object, turn_role: object) -> bool:
    # Legacy logs can still carry the retired AREA return pass; only the first traversal runs.
    return (
        str(coverage_pass or "").strip().lower() == "reverse"
        or str(turn_role or "").strip().lower() == "reciprocal_turn"
    )


def _target_from_mapping(wp: dict) -> WaypointTarget | None:
    if _is_retired_reverse_pass(wp.get("area_coverage_pass"), wp.get("area_turn_role")):
        return None
    pos = wp["pos"]
    if not isinstance(pos, (list, tuple)) or len(pos) != 3:
        return None
    attack = wp.get("attack")
    fields: dict[str, object] = {
        "pos": (float(pos[0]), float(pos[1]), float(pos[2])),
        "speed": wp.get("speed"),
        "filming": wp.get("filming"),
        "loiter": wp.get("loiter"),
        "attack": attack if isinstance(attack, dict) else None,
    }
    for name in _FLAG_FIELDS:
        fields[name] = bool(wp.get(name, False))
    for names, convert in ((_INT_FIELDS, int), (_FLOAT_FIELDS, float), (_STR_FIELDS, str)):
        for name in names:
            value = wp.get(name)
            fields[name] = convert(value) if value is not None else None
    return WaypointTarget(**fields)


class WaypointGuidance:
    """Waypoint guidance writing yaw/pitch/roll-rate and throttle commands to a UAV.

    Each tick: update(dt) then vehicle.step(dt). current_target() is the active waypoint
    (None once a route without a completion hold has finished).
    """

    updates_vehicle_state_directly = False

    def __init__(
        self,
        uav,
        waypoints: Sequence[WaypointTarget] | Iterable[Tuple[float, float, float]],
        *,
        gains: PIDGains | None = None,
        speed_target: float = 90.0,
        pos_tol: float = 30.0,
        name: str | None = None,
        ground_clearance: float = 60.0,
        allow_hover: bool = False,
        hold_on_complete: bool = False,
        command_dead_time_s: float = 0.0,
        require_waypoint_report: bool = False,
        geo: GeoConverter | None = None,
    ):
        self.uav = uav
        self.gains = gains or DEFAULT_TUNED_GAINS
        self.speed_target = speed_target
        self.pos_tol = pos_tol
        self.name = name or "uav"
        self.ground_clearance = ground_clearance
        self.allow_hover = allow_hover
        self.geo = geo

        self.targets: list[WaypointTarget] = []
        for wp in waypoints:
            if isinstance(wp, WaypointTarget):
                if not _is_retired_reverse_pass(wp.area_coverage_pass, wp.area_turn_role):
                    self.targets.append(wp)
            elif isinstance(wp, dict) and "pos" in wp:
                target = _target_from_mapping(wp)
                if target is not None:
                    self.targets.append(target)
            elif isinstance(wp, (list, tuple)) and len(wp) == 3:
                self.targets.append(WaypointTarget(pos=(float(wp[0]), float(wp[1]), float(wp[2]))))

        self.curr_idx = 0
        self.finished = False
        self.just_advanced = False
        self.advance_reason: str | None = None
        self.block_indices: dict[int, int] = {}
        self.blocked = False
        # Raised by the caller while a Type-4 donut carrier's lineSearch is unfinished: the
        # aircraft keeps guiding to the carrier but may not consume it.
        self.sensor_advance_blocked = False
        self.blocked_input_id: int | None = None
        self._blocked_idx: int | None = None
        self.input_ids: set[int] = set()
        self.default_loiter_radius = 160.0 if self.allow_hover else 300.0
        self.force_hover = False
        self.hold_on_complete = bool(hold_on_complete)
        self._completion_hold = False

        self.yaw_int = 0.0
        self.alt_int = 0.0
        self.speed_int = 0.0
        self.yaw_int_max = 100.0
        self.alt_int_max = 10.0
        self.speed_int_max = 10.0
        self.hover_timer = 0.0
        self.is_hovering = False
        self.is_loitering = False
        self.loiter_timer = 0.0
        self.loiter_center = (0.0, 0.0, 0.0)
        self.loiter_radius = 0.0
        self.loiter_speed = 0.0
        self.loiter_dir = 1.0
        self.loiter_angle = 0.0
        self.loiter_angle_locked = False
        self._closest_wp_dist_xy = float("inf")
        self._closest_wp_idx = self.curr_idx
        self._forced_advance_reason: str | None = None
        self._waypoint_report_required = False
        self._waypoint_report_idx: int | None = None
        self._waypoint_reported = True
        self._plan_entry_idx: int | None = None
        self._plan_entry_reacquire_pending: bool | None = None
        self._assignment_loiter_idx: int | None = None
        self._assignment_loiter_remaining_s: float | None = None
        self.boundary_guard_cycle_counts: dict[str, int] = {}
        try:
            dead_time = float(command_dead_time_s)
        except (TypeError, ValueError):
            dead_time = 0.0
        if not math.isfinite(dead_time) or dead_time <= 0.0:
            dead_time = 0.0
        self._command_dead_time_remaining_s = dead_time
        if require_waypoint_report:
            self.set_waypoint_report_required(True)

    # ------------------------------------------------------------------ route state

    def current_target(self) -> WaypointTarget | None:
        if (self.finished and not self.is_loitering) or not self.targets:
            return None
        if self.curr_idx >= len(self.targets):
            return None
        return self.targets[self.curr_idx]

    def _terrain_height(self, ground: Ground | None, x: float, y: float) -> float | None:
        if ground is None:
            return None
        if self.geo is None:
            raise ValueError("terrain lookups need the guidance geo converter")
        return self.geo.ground_height(ground, x, y)

    def _boundary_guard_cycle_successor_index(self) -> int | None:
        """The set-first target for the current set tail, if the guard-set contract allows it."""
        if not self.targets or not (0 <= int(self.curr_idx) < len(self.targets)):
            return None
        target = self.targets[int(self.curr_idx)]
        if not bool(getattr(target, "boundary_guard_loop", False)):
            return None
        try:
            current_wp_id = int(getattr(target, "wp_id", None))
            next_wp_id = int(getattr(target, "next_wp_id", None))
            first_wp_id = int(getattr(target, "boundary_guard_cycle_first_wp_id", None))
            last_wp_id = int(getattr(target, "boundary_guard_cycle_last_wp_id", None))
        except (TypeError, ValueError):
            return None
        if current_wp_id != last_wp_id or next_wp_id != first_wp_id:
            return None
        set_id = str(getattr(target, "boundary_guard_set_id", "") or "")
        if not set_id:
            return None
        for idx, candidate in enumerate(self.targets):
            try:
                candidate_wp_id = int(getattr(candidate, "wp_id", None))
            except (TypeError, ValueError):
                continue
            if candidate_wp_id != first_wp_id:
                continue
            if not bool(getattr(candidate, "boundary_guard_loop", False)):
                continue
            if str(getattr(candidate, "boundary_guard_set_id", "") or "") != set_id:
                continue
            return int(idx)
        return None

    def _should_enter_input_block(self) -> bool:
        return int(self.curr_idx) in self.block_indices and self._boundary_guard_cycle_successor_index() is None

    def _assignment_loiter_duration_s(self, target: WaypointTarget) -> float | None:
        if not bool(getattr(target, "complete_loiter_after_assignment", False)):
            return None
        try:
            explicit_duration = float(getattr(target, "assignment_completion_seconds", None) or 0.0)
        except Exception:
            explicit_duration = 0.0
        if math.isfinite(explicit_duration) and explicit_duration > 0.0:
            return float(explicit_duration)
        loiter_prop = target.loiter if isinstance(target.loiter, dict) else None
        if not isinstance(loiter_prop, dict):
            return None
        try:
            duration = float(loiter_prop.get("time", 0.0) or 0.0)
        except Exception:
            return None
        if not math.isfinite(duration) or duration <= 0.0:
            return None
        return float(duration)

    def _assignment_loiter_completed(self, target: WaypointTarget, *, dt: float, tx: float, ty: float, tz: float) -> bool:
        """Complete a post-attack boundary hold by time since the target became current."""
        duration = self._assignment_loiter_duration_s(target)
        if duration is None or self.blocked:
            self._assignment_loiter_idx = None
            self._assignment_loiter_remaining_s = None
            return False
        if self._assignment_loiter_idx != int(self.curr_idx):
            self._assignment_loiter_idx = int(self.curr_idx)
            self._assignment_loiter_remaining_s = float(duration)
        remaining = self._assignment_loiter_remaining_s
        if remaining is None:
            remaining = float(duration)
        remaining = max(0.0, float(remaining) - max(0.0, float(dt)))
        self._assignment_loiter_remaining_s = remaining
        if remaining > 0.0:
            return False

        if self._should_enter_input_block():
            self._enter_block(tx, ty, tz, target)
        else:
            self._advance_wp()
            self.advance_reason = "loiter"
        return True

    def _skip_done_targets(self) -> bool:
        start_idx = int(self.curr_idx)
        while self.curr_idx < len(self.targets):
            target = self.targets[self.curr_idx]
            if not bool(getattr(target, "is_done", False)):
                break
            self.curr_idx += 1
        if self.curr_idx == start_idx:
            return False
        self._closest_wp_dist_xy = float("inf")
        self._closest_wp_idx = self.curr_idx
        self._arm_current_waypoint_report()
        return True

    # ------------------------------------------------------- report-before-advance option

    def _arm_current_waypoint_report(self) -> None:
        if not self._waypoint_report_required or not (0 <= int(self.curr_idx) < len(self.targets)):
            self._waypoint_report_idx = None
            self._waypoint_reported = True
            return
        self._waypoint_report_idx = int(self.curr_idx)
        self._waypoint_reported = False

    def set_waypoint_report_required(self, required: bool) -> None:
        """Hold each waypoint until its ID has been reported once (DSS_KU's 0401 handshake)."""
        self._waypoint_report_required = bool(required)
        self._arm_current_waypoint_report()

    def mark_current_waypoint_reported(self, wp_id: int | None) -> bool:
        """Acknowledge that a status report carried the current waypoint ID."""
        if not self._waypoint_report_required:
            return False
        if self._waypoint_report_idx != int(self.curr_idx):
            self._arm_current_waypoint_report()
        target = self.current_target()
        if target is None:
            return False
        try:
            expected_wp_id = int(target.wp_id or 0)
            reported_wp_id = int(wp_id or 0)
        except (TypeError, ValueError):
            return False
        if reported_wp_id != expected_wp_id:
            return False
        self._waypoint_reported = True
        return True

    def _current_waypoint_reported_for_advance(self) -> bool:
        if not self._waypoint_report_required:
            return True
        if self._waypoint_report_idx != int(self.curr_idx):
            self._arm_current_waypoint_report()
        return self._waypoint_report_idx == int(self.curr_idx) and bool(self._waypoint_reported)

    # --------------------------------------------------------- plan and mission control

    def arm_plan_entry(self, index: int | None = None) -> None:
        """Make an in-flight plan's first executable waypoint a fresh acquisition."""
        entry_idx = int(self.curr_idx if index is None else index)
        if not (0 <= entry_idx < len(self.targets)):
            self._plan_entry_idx = None
            self._plan_entry_reacquire_pending = None
            return
        self._plan_entry_idx = entry_idx
        self._plan_entry_reacquire_pending = None

    def set_block_indices(self, block_indices: dict[int, int] | None = None) -> None:
        self.block_indices = dict(block_indices or {})
        self.input_ids = {int(v) for v in self.block_indices.values() if v is not None}

    def has_input_mission(self, input_id: int | None) -> bool:
        if input_id is None:
            return False
        return input_id in self.input_ids

    def release_block(self) -> bool:
        if not self.blocked:
            return False
        self.blocked = False
        self.blocked_input_id = None
        self._blocked_idx = None
        self.is_loitering = False
        self.is_hovering = False
        self.force_hover = False
        self.loiter_timer = 0.0
        self.hover_timer = 0.0
        self._advance_wp()
        return True

    def _enter_block(self, tx: float, ty: float, tz: float, target: WaypointTarget) -> None:
        self.blocked = True
        self._blocked_idx = self.curr_idx
        self.blocked_input_id = self.block_indices.get(self.curr_idx)
        self.force_hover = False
        self.is_hovering = False
        self.hover_timer = 0.0
        self.just_advanced = False
        self.advance_reason = None
        self.is_loitering = True
        self.loiter_timer = math.inf
        self.loiter_center = (tx, ty, tz)
        loiter_prop = target.loiter if isinstance(target.loiter, dict) else None
        try:
            self.loiter_radius = float(loiter_prop.get("radius", 0.0) or 0.0) if loiter_prop else 0.0
        except Exception:
            self.loiter_radius = 0.0
        if self.loiter_radius <= 1.0:
            self.loiter_radius = self.default_loiter_radius
        try:
            self.loiter_speed = float(loiter_prop.get("speed", 0.0) or 0.0) if loiter_prop else 0.0
        except Exception:
            self.loiter_speed = 0.0
        if self.loiter_speed <= 0.0:
            self.loiter_speed = target.speed or self.speed_target
        direction = (loiter_prop or {}).get("direction", 1)
        self.loiter_dir = -1.0 if direction == 1 else 1.0
        self.loiter_angle = math.atan2(self.uav.s.y - ty, self.uav.s.x - tx)
        self.loiter_angle_locked = True

    def _heading_to_target(self, dx: float, dy: float) -> float:
        return wrap_deg(math.degrees(math.atan2(-dy, dx)))

    def _advance_wp(self):
        if not self._current_waypoint_reported_for_advance():
            self.just_advanced = False
            self.advance_reason = None
            return False
        prev_loitering = bool(self.is_loitering)
        prev_hovering = bool(self.is_hovering)
        leaving_plan_entry = self._plan_entry_idx == int(self.curr_idx)
        boundary_guard_successor = self._boundary_guard_cycle_successor_index()
        boundary_guard_target = self.targets[int(self.curr_idx)] if boundary_guard_successor is not None else None
        if boundary_guard_successor is None:
            self.curr_idx += 1
        else:
            self.curr_idx = int(boundary_guard_successor)
            set_id = str(getattr(boundary_guard_target, "boundary_guard_set_id", "") or "")
            # A guard loop starts a new coverage pass: reopen every target of this owner set.
            for candidate in self.targets:
                if not bool(getattr(candidate, "boundary_guard_loop", False)):
                    continue
                if str(getattr(candidate, "boundary_guard_set_id", "") or "") != set_id:
                    continue
                candidate.is_done = False
        self._completion_hold = False
        self._skip_done_targets()
        self.yaw_int = 0.0
        self.alt_int = 0.0
        self.speed_int = 0.0
        self.is_hovering = False
        self.hover_timer = 0.0
        self.is_loitering = False
        self.loiter_timer = 0.0
        self.loiter_angle_locked = False
        self._closest_wp_dist_xy = float("inf")
        self._closest_wp_idx = self.curr_idx
        self._forced_advance_reason = None
        if leaving_plan_entry:
            self._plan_entry_idx = None
            self._plan_entry_reacquire_pending = None
        self._arm_current_waypoint_report()
        self.just_advanced = True
        if boundary_guard_successor is not None:
            set_id = str(getattr(boundary_guard_target, "boundary_guard_set_id", "") or "")
            if set_id:
                self.boundary_guard_cycle_counts[set_id] = int(self.boundary_guard_cycle_counts.get(set_id, 0)) + 1
            self.finished = False
            self.advance_reason = "boundary_guard_loop"
            return True
        if prev_loitering:
            self.advance_reason = "loiter"
        elif prev_hovering:
            self.advance_reason = "hover"
        else:
            self.advance_reason = "move"
        if self.curr_idx >= len(self.targets):
            self.finished = True
            if self._enter_completion_hold():
                return True
            self._apply_hold()
            return True
        return True

    def _enter_completion_hold(self) -> bool:
        """Park the airframe in an endless loiter over the last waypoint (hold_on_complete)."""
        if not self.hold_on_complete or not self.targets:
            return False
        last_idx = max(0, len(self.targets) - 1)
        self.curr_idx = last_idx
        last = self.targets[last_idx]
        self.is_loitering = True
        self._completion_hold = True
        self.loiter_timer = math.inf
        self.loiter_center = (float(last.pos[0]), float(last.pos[1]), float(last.pos[2]))
        self.loiter_radius = self.default_loiter_radius
        self.loiter_speed = last.speed or self.speed_target
        self.loiter_dir = 1.0
        self.loiter_angle = math.atan2(self.uav.s.y - float(last.pos[1]), self.uav.s.x - float(last.pos[0]))
        self.loiter_angle_locked = True
        self.advance_reason = "loiter"
        return True

    # ------------------------------------------------------------------- commands

    def _apply_hold(self):
        self._set_hover_mode(False)
        self._set_vertical_speed_command(0.0)
        self.uav.cmd_yaw_rate = 0.0
        self.uav.cmd_pitch_rate = -self.uav.s.pitch * 1.0
        self.uav.cmd_roll_rate = -self.uav.s.roll * 1.5
        self.uav.cmd_throttle = -0.2

    def _set_hover_mode(self, enabled: bool) -> None:
        if not hasattr(self.uav, "hover_mode"):
            return
        try:
            self.uav.hover_mode = bool(enabled)
        except Exception:
            pass

    def _set_vertical_speed_command(self, value: float) -> None:
        if not hasattr(self.uav, "cmd_vertical_speed"):
            return
        try:
            self.uav.cmd_vertical_speed = float(value)
        except Exception:
            pass

    def _yaw_rate_limit(self) -> float:
        limit_fn = getattr(self.uav, "turn_rate_limit_dps", None)
        if callable(limit_fn):
            try:
                return clamp(float(limit_fn()), 0.0, float(self.uav.p.max_yaw_rate_dps))
            except Exception:
                pass
        return float(self.uav.p.max_yaw_rate_dps)

    def _apply_turn_roll_guidance(self, yaw_rate_limit: float) -> None:
        uav = self.uav
        if self.allow_hover:
            uav.cmd_roll_rate = clamp(-uav.s.roll * 1.5, -uav.p.max_roll_rate_dps, uav.p.max_roll_rate_dps)
            return

        bank_limit = min(
            abs(float(getattr(uav.p, "roll_limit_deg", 0.0))),
            abs(float(getattr(uav.p, "turn_bank_limit_deg", getattr(uav.p, "roll_limit_deg", 0.0)))),
        )
        if yaw_rate_limit <= 1e-6 or bank_limit <= 0.1:
            roll_target = 0.0
        else:
            speed_fn = getattr(uav, "horizontal_speed_mps", None)
            if callable(speed_fn):
                speed_xy = float(speed_fn())
            else:
                pitch_rad = math.radians(float(getattr(uav.s, "pitch", 0.0)))
                speed_xy = abs(float(getattr(uav.s, "u", 0.0)) * math.cos(pitch_rad))
            speed_xy = max(1.0, speed_xy)
            predicted_bank = bank_angle_for_turn_rate_deg(
                speed_xy,
                float(uav.cmd_yaw_rate),
                turn_rate_scale=getattr(uav.p, "coordinated_turn_rate_scale", 1.0),
                turn_rate_scale_table_mps=getattr(uav.p, "coordinated_turn_rate_scale_table_mps", ()),
            )
            roll_target = clamp(float(predicted_bank or 0.0), -bank_limit, bank_limit)
        # The roll response is a time constant; the gain derives from it so the airframe and
        # the turn predictor share one roll model.
        roll_tau = float(getattr(uav.p, "roll_time_constant_s", 0.0) or 0.0)
        if roll_tau > 0.0:
            roll_gain = 1.0 / roll_tau
        else:
            roll_gain = float(getattr(uav.p, "turn_roll_gain", 2.0))
        roll_gain = max(0.5, roll_gain)
        roll_err = roll_target - float(uav.s.roll)
        uav.cmd_roll_rate = clamp(roll_err * roll_gain, -uav.p.max_roll_rate_dps, uav.p.max_roll_rate_dps)

    # ------------------------------------------------------------ waypoint geometry

    def _target_pass_type(self, target: WaypointTarget | None) -> int:
        try:
            return int(target.pass_type or 0) if target is not None else 0
        except Exception:
            return 0

    def _is_flyover_target(self, target: WaypointTarget | None) -> bool:
        return (not self.allow_hover) and self._target_pass_type(target) == 3

    def _fixed_wing_guidance_target(
        self, tx: float, ty: float, tz: float, dist_xy: float, gains: PIDGains
    ) -> tuple[float, float, float]:
        if self.allow_hover or self.is_loitering or self.curr_idx == 0 or self.curr_idx + 1 >= len(self.targets):
            return tx, ty, tz
        if self._is_flyover_target(self.targets[self.curr_idx]):
            return tx, ty, tz

        speed_fn = getattr(self.uav, "horizontal_speed_mps", None)
        if callable(speed_fn):
            try:
                speed_xy = max(0.0, float(speed_fn()))
            except Exception:
                speed_xy = max(0.0, float(getattr(self.uav.s, "u", 0.0)))
        else:
            speed_xy = max(0.0, float(getattr(self.uav.s, "u", 0.0)))

        yaw_rate_limit = self._yaw_rate_limit()
        if speed_xy <= 1e-3 or yaw_rate_limit <= 1e-3:
            return tx, ty, tz

        turn_radius = turn_radius_from_rate_m(speed_xy, yaw_rate_limit) or float(gains.lookahead_m)
        anticipation_dist = max(float(gains.lookahead_m), float(self.pos_tol) * 2.0, turn_radius * 0.45)
        if dist_xy >= anticipation_dist:
            return tx, ty, tz

        next_target = self.targets[self.curr_idx + 1]
        nx = float(next_target.pos[0]) - float(tx)
        ny = float(next_target.pos[1]) - float(ty)
        nz = float(next_target.pos[2]) - float(tz)
        next_dist = math.hypot(nx, ny)
        if next_dist <= 1e-6:
            return tx, ty, tz

        lead_dist = clamp(anticipation_dist - dist_xy, 0.0, next_dist)
        blend = clamp(lead_dist / next_dist, 0.0, 1.0)
        return (
            float(tx) + nx / next_dist * lead_dist,
            float(ty) + ny / next_dist * lead_dist,
            float(tz) + nz * blend,
        )

    def _fixed_wing_capture_radius(self, gains: PIDGains) -> float:
        if self.allow_hover:
            return float(self.pos_tol)
        # A navigation/sensor tolerance, not the airframe's manoeuvre radius.
        return max(
            float(self.pos_tol),
            min(FIXED_WING_CAPTURE_RADIUS_MAX_M, max(float(self.pos_tol) * 2.0, float(gains.lookahead_m) * 1.5)),
        )

    def _flyover_pass_radius_m(self) -> float:
        reference_radius_fn = getattr(self.uav, "reference_turn_radius_m", None)
        reference_radius_m = 0.0
        if callable(reference_radius_fn):
            try:
                reference_radius_m = max(0.0, float(reference_radius_fn()))
            except Exception:
                reference_radius_m = 0.0
        return min(FLYOVER_PASS_RADIUS_MAX_M, max(float(FLYOVER_PASS_RADIUS_M), reference_radius_m))

    def _has_passed_waypoint(self, tx: float, ty: float) -> bool:
        if not self.targets:
            return False

        rel_x = float(self.uav.s.x) - float(tx)
        rel_y = float(self.uav.s.y) - float(ty)

        if self.curr_idx + 1 < len(self.targets):
            next_target = self.targets[self.curr_idx + 1]
            out_x = float(next_target.pos[0]) - float(tx)
            out_y = float(next_target.pos[1]) - float(ty)
            out_norm = math.hypot(out_x, out_y)
            if out_norm > 1e-6 and (rel_x * out_x + rel_y * out_y) >= 0.0:
                return True

        if self.curr_idx > 0:
            prev_target = self.targets[self.curr_idx - 1]
            in_x = float(tx) - float(prev_target.pos[0])
            in_y = float(ty) - float(prev_target.pos[1])
            in_norm = math.hypot(in_x, in_y)
            if in_norm > 1e-6 and (rel_x * in_x + rel_y * in_y) >= 0.0:
                return True

        return False

    def _has_crossed_flyover_plane(self, tx: float, ty: float) -> bool:
        rel_x = float(self.uav.s.x) - float(tx)
        rel_y = float(self.uav.s.y) - float(ty)

        if self.curr_idx > 0:
            prev_target = self.targets[self.curr_idx - 1]
            axis_x = float(tx) - float(prev_target.pos[0])
            axis_y = float(ty) - float(prev_target.pos[1])
        elif self.curr_idx + 1 < len(self.targets):
            next_target = self.targets[self.curr_idx + 1]
            axis_x = float(next_target.pos[0]) - float(tx)
            axis_y = float(next_target.pos[1]) - float(ty)
        else:
            return False

        axis_norm = math.hypot(axis_x, axis_y)
        if axis_norm <= 1e-6:
            return False
        return (rel_x * axis_x + rel_y * axis_y) >= 0.0

    def _can_bypass_passed_waypoint_altitude(self, target: WaypointTarget) -> bool:
        if self.allow_hover or self.is_loitering or self.curr_idx in self.block_indices:
            return False
        return self._target_pass_type(target) in (1, 3) and not target.loiter and not target.attack

    def _should_force_waypoint_advance(
        self, target: WaypointTarget, tx: float, ty: float, dist_xy: float, gains: PIDGains
    ) -> bool:
        self._forced_advance_reason = None
        if self.allow_hover or self.is_loitering:
            return False

        if self._closest_wp_idx != self.curr_idx:
            self._closest_wp_idx = self.curr_idx
            self._closest_wp_dist_xy = float(dist_xy)
        else:
            self._closest_wp_dist_xy = min(float(self._closest_wp_dist_xy), float(dist_xy))

        capture_radius = self._fixed_wing_capture_radius(gains)
        is_flyover = self._is_flyover_target(target)
        is_plan_entry = self._plan_entry_idx == int(self.curr_idx)
        if is_plan_entry:
            # Plan-entry ownership is decided on the incoming leg's plane for every pass type.
            passed_entry_plane = self._has_crossed_flyover_plane(tx, ty)
            if self._plan_entry_reacquire_pending is None:
                self._plan_entry_reacquire_pending = bool(passed_entry_plane and float(dist_xy) >= float(self.pos_tol))
            if self._plan_entry_reacquire_pending:
                if not passed_entry_plane:
                    self._plan_entry_reacquire_pending = False
                elif float(dist_xy) >= float(self.pos_tol):
                    return False
        if is_flyover:
            # Fly-over: crossed the waypoint's pass plane within the pass radius.
            flyover_radius = self._flyover_pass_radius_m()
            passed = dist_xy <= flyover_radius and self._has_crossed_flyover_plane(tx, ty)
            if passed:
                self._forced_advance_reason = "flyover_plane"
                return True

            # A one-point route has no leg to build a pass plane from: use closest approach.
            if len(self.targets) == 1:
                grow_margin = max(4.0, float(flyover_radius) * 0.08)
                passed = float(self._closest_wp_dist_xy) <= float(flyover_radius) and float(dist_xy) > float(
                    self._closest_wp_dist_xy
                ) + float(grow_margin)
                if passed:
                    self._forced_advance_reason = "terminal_flyover_closest_approach"
                return passed
            return False

        if self._closest_wp_dist_xy > capture_radius:
            return False

        grow_margin = max(4.0, capture_radius * 0.08)
        if dist_xy <= self._closest_wp_dist_xy + grow_margin:
            return False

        passed = self._has_passed_waypoint(tx, ty)
        if passed:
            self._forced_advance_reason = "passed_plane"
        return passed

    def _apply_hover_control(self, tx: float, ty: float, tz: float, gains: PIDGains, dt: float) -> bool:
        uav = self.uav
        dx = tx - uav.s.x
        dy = ty - uav.s.y
        dz = tz - uav.s.z
        dist_xy = math.hypot(dx, dy)
        capture_radius = max(self.pos_tol * 1.25, 40.0)
        hold_xy = dist_xy <= capture_radius

        self._set_hover_mode(True)
        self.yaw_int = 0.0
        self.alt_int = 0.0
        self.speed_int = 0.0

        max_hover_yaw = uav.p.max_yaw_rate_dps * (0.25 if hold_xy else 0.35)
        if hold_xy or dist_xy <= 1e-3:
            uav.cmd_yaw_rate = clamp(-uav.s.r * 0.8, -max_hover_yaw, max_hover_yaw)
        else:
            desired_yaw = self._heading_to_target(dx, dy)
            yaw_err = ((desired_yaw - uav.s.yaw + 540.0) % 360.0) - 180.0
            yaw_err = clamp(yaw_err, -25.0, 25.0)
            yaw_gain = min(max(float(gains.yaw), 0.3), 0.9)
            uav.cmd_yaw_rate = clamp(yaw_err * yaw_gain, -max_hover_yaw, max_hover_yaw)

        uav.cmd_roll_rate = clamp(-uav.s.roll * 2.0, -uav.p.max_roll_rate_dps, uav.p.max_roll_rate_dps)

        if hasattr(uav, "cmd_vertical_speed"):
            uav.cmd_pitch_rate = clamp(
                -uav.s.pitch * max(1.2, float(gains.pitch_damp) + 0.4),
                -uav.p.max_pitch_rate_dps,
                uav.p.max_pitch_rate_dps,
            )
            max_vz = float(getattr(uav.p, "max_vertical_speed_mps", 6.0))
            vz_gain = 0.12 if hold_xy else 0.08
            vz_cmd = clamp(dz * vz_gain, -max_vz, max_vz)
            if abs(dz) < max(2.0, self.pos_tol * 0.15):
                vz_cmd = 0.0
            self._set_vertical_speed_command(vz_cmd)
        else:
            alt_err = tz - uav.s.z
            uav.cmd_pitch_rate = clamp(alt_err * gains.pitch_rate, -uav.p.max_pitch_rate_dps, uav.p.max_pitch_rate_dps)

        desired_speed = 0.0 if hold_xy else min(max(2.0, dist_xy * 0.08), max(4.0, self.speed_target * 0.2))
        speed_err = desired_speed - uav.s.u
        throttle_cmd = speed_err * gains.throttle
        if hold_xy:
            throttle_cmd = min(throttle_cmd, 0.0)
        uav.cmd_throttle = clamp(throttle_cmd, -1.0, 0.35)
        return True

    # ------------------------------------------------------------------- the step

    def update(self, dt: float, ground: Ground | None = None) -> bool:
        """Advance the waypoint logic and write commands; False once the route is over."""
        if (self.finished and not self.is_loitering) or not self.targets:
            return False

        dt = clamp(dt, 0.001, 0.5)
        if self._command_dead_time_remaining_s > 0.0:
            # The plan is accepted but the autopilot has not acted on it yet.
            self._command_dead_time_remaining_s -= dt
            return True
        self._set_hover_mode(False)
        self._set_vertical_speed_command(0.0)
        if not self._completion_hold and self.curr_idx < len(self.targets) and self._skip_done_targets():
            self.just_advanced = True
            self.advance_reason = "done"
        if self.curr_idx >= len(self.targets):
            self.finished = True
            if not self._enter_completion_hold():
                self._apply_hold()
                return False
        self.just_advanced = False

        target = self.targets[self.curr_idx]
        uav = self.uav
        gains = self.gains
        tx, ty, tz = target.pos

        if ground is not None:
            ground_at_target = self._terrain_height(ground, tx, ty)
            if ground_at_target is not None:
                tz = max(tz, ground_at_target + self.ground_clearance)

        if not self._completion_hold and self._assignment_loiter_completed(target, dt=dt, tx=tx, ty=ty, tz=tz):
            return not self.finished

        dx = tx - self.uav.s.x
        dy = ty - self.uav.s.y
        dz = tz - self.uav.s.z
        dist_xy = math.hypot(dx, dy)

        target_hover = float(target.hover_time) if (self.allow_hover and target and target.hover_time) else 0.0
        if self.blocked and (self.allow_hover or self.force_hover):
            target_hover = max(target_hover, 1.0)
            if not self.is_hovering:
                self.is_hovering = True
                self.hover_timer = math.inf
        if (self.allow_hover or self.force_hover) and self.is_hovering and target_hover > 0.0:
            self.hover_timer = max(0.0, self.hover_timer - dt)
            if self.hover_timer <= 0.0:
                self.is_hovering = False
                self.force_hover = False
                self._advance_wp()
                return not self.finished
            return self._apply_hover_control(tx, ty, tz, gains, dt)

        if self.is_loitering:
            self.loiter_timer = max(0.0, self.loiter_timer - dt)
            if self.loiter_timer <= 0.0:
                self.is_loitering = False
                self._advance_wp()
                return not self.finished
            radius = max(1.0, self.loiter_radius)
            speed = max(0.0, self.loiter_speed if self.loiter_speed > 0 else (target.speed or self.speed_target))
            ang_rate = turn_rate_for_radius_rad_s(speed, radius) or 0.0
            self.loiter_angle += self.loiter_dir * ang_rate * dt
            tx = self.loiter_center[0] + radius * math.cos(self.loiter_angle)
            ty = self.loiter_center[1] + radius * math.sin(self.loiter_angle)
            tz = self.loiter_center[2]
            dx = tx - uav.s.x
            dy = ty - uav.s.y
            dz = tz - uav.s.z
            dist_xy = math.hypot(dx, dy)

        hover_capture_radius = max(self.pos_tol * 1.25, 40.0)
        if self.allow_hover and not self.is_loitering and dist_xy <= hover_capture_radius and abs(dz) > self.pos_tol * 0.6:
            return self._apply_hover_control(tx, ty, tz, gains, dt)

        entered_loiter = False
        forced_advance = self._should_force_waypoint_advance(target, tx, ty, dist_xy, gains)
        reached_target = dist_xy < self.pos_tol or forced_advance
        altitude_reached = abs(dz) < self.pos_tol * 0.6
        if forced_advance and self._can_bypass_passed_waypoint_altitude(target):
            # A fixed wing cannot return to a waypoint whose pass plane it has crossed; the
            # altitude correction continues on the next leg.
            altitude_reached = True
        if not self.is_loitering and reached_target and altitude_reached:
            if not self.blocked and self._should_enter_input_block():
                self._enter_block(tx, ty, tz, target)
            loiter_prop = target.loiter if isinstance(target.loiter, dict) else None
            if loiter_prop is None and int(target.pass_type or 0) == 2:
                loiter_prop = {
                    "radius": self.default_loiter_radius,
                    "direction": 1,
                    "time": 30.0,
                    "speed": target.speed or self.speed_target,
                }
                target.loiter = loiter_prop
            loiter_time = 0.0
            if loiter_prop and not self.blocked:
                try:
                    loiter_time = float(loiter_prop.get("time", 0.0) or 0.0)
                except Exception:
                    loiter_time = 0.0
                if loiter_time <= 0.0 and int(target.pass_type or 0) == 2:
                    loiter_time = 30.0
            if loiter_time > 0.0 and loiter_prop:
                self.is_loitering = True
                self.loiter_timer = loiter_time
                self.loiter_center = (tx, ty, tz)
                try:
                    self.loiter_radius = float(loiter_prop.get("radius", 0.0) or 0.0)
                except Exception:
                    self.loiter_radius = 0.0
                try:
                    self.loiter_speed = float(loiter_prop.get("speed", 0.0) or (target.speed or self.speed_target))
                except Exception:
                    self.loiter_speed = target.speed or self.speed_target
                direction = loiter_prop.get("direction", 1)
                self.loiter_dir = -1.0 if direction == 1 else 1.0
                self.loiter_angle = math.atan2(uav.s.y - ty, uav.s.x - tx)
                self.loiter_angle_locked = True
                radius = max(1.0, self.loiter_radius)
                speed = max(0.0, self.loiter_speed if self.loiter_speed > 0 else (target.speed or self.speed_target))
                ang_rate = turn_rate_for_radius_rad_s(speed, radius) or 0.0
                self.loiter_angle += self.loiter_dir * ang_rate * dt
                tx = self.loiter_center[0] + radius * math.cos(self.loiter_angle)
                ty = self.loiter_center[1] + radius * math.sin(self.loiter_angle)
                tz = self.loiter_center[2]
                dx = tx - uav.s.x
                dy = ty - uav.s.y
                dz = tz - uav.s.z
                dist_xy = math.hypot(dx, dy)
                entered_loiter = True
            if self.allow_hover and target_hover > 0.0:
                if not self.is_hovering:
                    self.hover_timer = target_hover
                    self.is_hovering = True
                else:
                    self.hover_timer = max(0.0, self.hover_timer - dt)
                if self.hover_timer <= 0.0:
                    self.is_hovering = False
                    self._advance_wp()
                    return not self.finished
                return self._apply_hover_control(tx, ty, tz, gains, dt)
            if not self.blocked and not self.sensor_advance_blocked and not entered_loiter:
                self._advance_wp()
                return not self.finished

        guidance_tx, guidance_ty, guidance_tz = self._fixed_wing_guidance_target(tx, ty, tz, dist_xy, gains)
        guidance_dx = guidance_tx - uav.s.x
        guidance_dy = guidance_ty - uav.s.y
        guidance_dist_xy = math.hypot(guidance_dx, guidance_dy)

        if guidance_dist_xy > 1e-3 and gains.lookahead_m > 0.0:
            lx = uav.s.x + guidance_dx / guidance_dist_xy * gains.lookahead_m
            ly = uav.s.y + guidance_dy / guidance_dist_xy * gains.lookahead_m
            desired_yaw = self._heading_to_target(lx - uav.s.x, ly - uav.s.y)
        else:
            desired_yaw = self._heading_to_target(guidance_dx, guidance_dy)

        yaw_rate_limit = self._yaw_rate_limit()
        freeze_yaw = dist_xy < gains.freeze_yaw_dist and abs(dz) > self.pos_tol * gains.freeze_alt_ratio
        if freeze_yaw:
            uav.cmd_yaw_rate = clamp(-uav.s.r * 0.5, -yaw_rate_limit, yaw_rate_limit)
        else:
            yaw_err = ((desired_yaw - uav.s.yaw + 540.0) % 360.0) - 180.0
            yaw_err = clamp(yaw_err, -60.0, 60.0)

            # Brake the existing bank/yaw rotation before the heading is reached, using the
            # airframe's response times (not the playback multiplier).
            response_s = 0.0
            if not self.allow_hover and bool(getattr(uav.p, "banked_turn_enabled", False)):
                roll_tau = float(getattr(uav.p, "roll_time_constant_s", 0.0) or 0.0)
                if roll_tau <= 0.0:
                    roll_tau = 1.0 / max(0.5, float(getattr(uav.p, "turn_roll_gain", 2.0)))
                yaw_tau = max(0.0, float(getattr(uav.p, "turn_rate_time_constant_s", 0.0)))
                bank_blend = clamp(float(getattr(uav.p, "bank_yaw_rate_blend", 1.0)), 0.0, 1.0)
                response_s = (roll_tau + yaw_tau) * bank_blend
            yaw_command = gains.yaw * (yaw_err - response_s * uav.s.r)

            # No wind/trim bias to retain: drop the integral on an error reversal and do not
            # wind it up while the requested turn is saturated.
            if self.yaw_int * yaw_err <= 0.0:
                self.yaw_int = 0.0
            candidate_int = clamp(self.yaw_int + yaw_err * dt, -self.yaw_int_max, self.yaw_int_max)
            requested_rate = yaw_command + candidate_int * gains.yaw_i
            if abs(requested_rate) <= yaw_rate_limit or requested_rate * yaw_err < 0.0:
                self.yaw_int = candidate_int
            uav.cmd_yaw_rate = clamp(yaw_command + self.yaw_int * gains.yaw_i, -yaw_rate_limit, yaw_rate_limit)

        desired_pitch = clamp(dz * gains.alt_pitch, -uav.p.pitch_limit_deg * 0.7, uav.p.pitch_limit_deg * 0.7)
        # Keeping the climb integral across the requested altitude caused climb/descent cycling.
        if self.alt_int * dz <= 0.0:
            self.alt_int = 0.0
        self.alt_int = clamp(self.alt_int + dz * dt, -self.alt_int_max, self.alt_int_max)
        pitch_err = desired_pitch + self.alt_int * gains.alt_i - uav.s.pitch
        pitch_cmd = pitch_err * gains.pitch_rate - uav.s.q * gains.pitch_damp
        uav.cmd_pitch_rate = clamp(pitch_cmd, -uav.p.max_pitch_rate_dps, uav.p.max_pitch_rate_dps)

        self._apply_turn_roll_guidance(yaw_rate_limit)

        target_speed = target.speed if target.speed is not None else self.speed_target
        local_speed_target = target_speed * clamp(dist_xy / 300.0, 0.5, 1.0)
        if self.allow_hover:
            try:
                self.uav.p.max_speed = max(float(target_speed), float(self.uav.p.min_speed))
            except Exception:
                pass
        speed_err = local_speed_target - uav.s.u
        self.speed_int = clamp(self.speed_int + speed_err * dt, -self.speed_int_max, self.speed_int_max)
        alt_bias = dz * gains.throttle_alt
        if not self.allow_hover:
            # Climb is commanded by pitch in this model; a positive altitude throttle bias would
            # overspeed capture legs on rising terrain.
            alt_bias = min(float(alt_bias), 0.0)
        else:
            alt_bias = clamp(alt_bias, -0.3, 0.3)

        throttle_cmd = speed_err * gains.throttle + self.speed_int * gains.throttle_i + alt_bias
        if self.allow_hover and dist_xy > self.pos_tol:
            throttle_cmd = max(throttle_cmd, 0.05)
        uav.cmd_throttle = clamp(throttle_cmd, -1.0, 1.0)

        return True
