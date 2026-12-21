"""MumtRun: one MUMT mission plan carried out the way DSS_KU's SIM carried it out.

Ported from DSS_KU modules/sim/runtime/sim_service.py (v1.7.69, SimulationService): loading a
mission plan (_load_mission_serialized, _build_vehicles), the step (_step_once), camera aim and
the terrain-projected footprint, target detection and automatic tracking, LAH attack popups,
the air-defence threat model, target motion, input-mission boundaries (0803,
advance_input_mission) and the contents of 0401 (agentStateList) and 0402 (targetList). The
aircraft and their guidance are digital_twin/simulation/mumt. The run owns its state; snapshot()
hands out fresh JSON-ready copies.

Two things DSS_KU did outside the SIM can be asked for: assign_attack() is the in-flight attack
replan MMR sent an LAH by 0903 (the planner's low-level leg to the popup base and the armed
waypoint there), and lah_auto_attack is the SIM's own SIM_LAH_AUTO_ATTACK switch (off by default,
as in DSS_KU), with its missiles flown to their target and their hit rolled on arrival.

The operator's controls: next_mission() and repeat_mission() answer a finished input mission
(snapshot missionComplete, DSS_KU's 0503) with 0803 execute 1 or 2; command() is the 0802 forced
command (hold, RTB, resume); ignore_target() is the targetInfo ignore. Each target carries its
stage in the engagement (DSS_KU's ENGAGE tab).

Not ported: nFusion, UDP, speed holds, the Shinil profile, forced commands (hold, RTB, orbit
fault), ROI mocks, the threat heat map, history frames, datalink and update_agent_state
overrides, communication links, auto target placement, virtual targets from targetInfo, the
flight of a commanded attack's round (its target dies when it is fired) and enemy fire, inert at
DSS_KU's default SIM_ENEMY_HIT_SCALE=0. Of the planner's attack path only the straight low-level
leg is made: no tactical cover, no detour through low ground, no smoothing for climb rates.

Changed: terrain is a ground(lat, lon) callable (no DEM rasters), so the footprint rays march at
DSS_KU's no-raster step (20 m) and lines of sight use the SIM's own fallback kernel
(common/terrain_los) instead of the planner's native-raster kernel. targetInfo.json is an
in-memory table seeded from the targets given at load and updated where the SIM wrote it. A
target's 0402 report ID is its scenario targetID. DSS_KU's monitoring process decided when to
move on to the next input mission (0803, then the planner's next-mission plan); here the run
moves on when every aircraft on its input mission holds at that mission's end, and only those
aircraft move on. An aircraft whose route has gone past a mission's end without holding there
(a tracking that ended on its last waypoint) is on the next mission at once, where DSS_KU set
that right only at the next 0803.
"""
from __future__ import annotations

import copy
import math
import random
from dataclasses import dataclass
from typing import Any, Callable, Optional

from digital_twin.contracts.mumt import MANNED_AIRCRAFT, TARGET_TYPES, UNMANNED_AIRCRAFT, now_ms_2000
from digital_twin.simulation.mumt import parameters
from digital_twin.simulation.mumt.camera_modes import (
    CameraTask,
    OperationContext,
    filming_operation_mode,
    has_active_filming,
)
from digital_twin.simulation.mumt.flight_path import (
    boundary_guard_contract,
    donut_loop_contract,
    extract_waypoints,
    is_executable_route,
    is_post_attack_assignment_hold,
    order_waypoints,
    place_at_route_start,
    targets_from_flight_path,
    waypoint_lonlats,
)
from digital_twin.simulation.mumt.geo import GeoConverter, yaw_to_nav_heading_deg
from digital_twin.simulation.mumt.lah import LAH, LAHParams
from digital_twin.simulation.mumt.lah_guidance import LAHGuidance
from digital_twin.simulation.mumt.targets import (
    MAX_THREAT_RANGE_M,
    TARGET_TYPE_CONFIG,
    GroundTarget,
    ThreatState,
    build_ground_target,
    step_ground_target,
)
from digital_twin.simulation.mumt.uav import UAV
from digital_twin.simulation.mumt.waypoint_guidance import WaypointGuidance, WaypointTarget

Ground = Callable[[float, float], Optional[float]]

# sim/config.py defaults (SIM_*) and SimulationService constants.
POS_TOL_M = 30.0
UAV_SPEED_TARGET_MPS = 90.0
LAH_SPEED_TARGET_MPS = 60.0
UAV_GROUND_CLEARANCE_M = 60.0
LAH_GROUND_CLEARANCE_M = 30.0
GAIN_TIME_SCALE = 20.0
TRACK_LOITER_RADIUS_M = 900.0
TRACK_LOITER_SPEED_MPS = 70.0
TRACK_ALT_BUFFER_M = 80.0
AUTO_TRACK_ALWAYS = True
AUTO_TRACK_TAKEOVER = True
INPUT_ADVANCE_GUARD_S = 10.0
MULTI_TARGET_PREVIEW_S = 1.0
ENEMY_HIT_SCALE = 0.0
TELEMETRY_STALENESS_MS = 167
REPORT_0402_INTERVAL_S = 0.2
FIRST_REPORT_TARGET_ID = 7
FUEL_FULL = 15.0
FUEL_ENDURANCE_S = 3.0 * 3600.0
LAH_WEAPON_INVENTORY = {"type1": 5, "type2": 10, "type3": 100}
LAH_WEAPON_INVENTORY_MAX = 1000
# ICD weaponType: 1 rocket, 2 guided missile, 3 gun.
FRIENDLY_WEAPONS = {
    1: {"range": 10000.0, "reload": 4.0, "kind": "missile"},
    2: {"range": 9000.0, "reload": 4.0, "kind": "missile"},
    3: {"range": 3000.0, "reload": 0.25, "kind": "gun"},
}
# SIM_LAH_AUTO_ATTACK: every LAH fires this missile at the nearest live target it can see.
LAH_AUTO_ATTACK_WEAPON = {"range": 8000.0, "reload": 4.0, "speed": 900.0, "hit_radius": 35.0, "kind": "missile"}
FRIENDLY_HIT_SCALE = 0.4  # SIM_FRIENDLY_HIT_SCALE
FRIENDLY_ATTACK_HIT_PROBABILITY_SCALE = 2.0
FRIENDLY_FORCED_HIT_SHOT = 10  # the 10th shot of one LAH at one target always hits
PROJECTILE_MAX = 120

# Where DSS_KU's planner (mission_planning, MMR) put an LAH attack: target type -> preferred
# weaponType, the weapon ranges and standoffs it planned with, and the low popup base.
ATTACK_WEAPON_FOR_TARGET_TYPE = {1: 2, 2: 2, 3: 1, 4: 1, 5: 2, 6: 3}
ATTACK_DEFAULT_WEAPON_TYPE = 2
ATTACK_WEAPON_RANGE_M = {1: 10_000.0, 2: 9_000.0, 3: 3_000.0}
ATTACK_WEAPON_MAX_CLOSURE_M = 2_000.0
ATTACK_MIN_STANDOFF_M = 3_000.0
ATTACK_PREFERRED_STANDOFF_M = 9_000.0
ATTACK_LOW_LEVEL_CLEARANCE_M = 30.0
ATTACK_SPEED_MPS = round(260.0 / 3.6, 2)  # the planner's LAH envelope VNE, 260 km/h
EARTH_RADIUS_M = 6_371_000.0
# Forced commands (0802 mandatoryType, apply_force_command): 1 임무 대기 = hold, a 50 s loiter of
# 300 m radius where the aircraft is; 2 귀환 = RTB to the plan's RTB coordinate; 3 임무 복귀 =
# resume the mission. 0401 flightMode while forced: 8 loiter for a hold, 5 return for RTB.
FORCE_COMMAND_TYPES = {"hold": 1, "rtb": 2, "resume": 3}
FORCED_HOLD_DURATION_S = 50.0
FORCED_HOLD_RADIUS_M = 300.0
FORCED_FLIGHT_MODE = {"hold": 8, "rtb": 5}
# DSS_KU's ENGAGE tab: the order an LAH's attack waypoints are listed in for a target, and the
# engagement stage (발견 found / 추적 tracked / 공격 할당 assigned / 타격 destroyed) of each
# engagementState; every state not named is an attack assignment.
ATTACK_STATUS_PRIORITY = {
    "los_blocked": 0, "popup_climb": 1, "attack_hold": 2, "approaching": 3, "queued": 4, "returning_after_shot": 5, "passed": 6,
}
ENGAGEMENT_STAGES = {
    "undetected": "hidden", "detected_unassigned": "found", "tracking_without_attack": "tracked",
    "attack_completed": "destroyed", "destroyed_without_attack_evidence": "destroyed",
}
# The planner's low-level LAH leg (lah_terrain_path.build_lah_terrain_following_path).
LAH_TERRAIN_SAMPLE_SPACING_M = 20.0
LAH_TERRAIN_MAX_WAYPOINT_SPACING_M = 750.0
LAH_TERRAIN_MAX_PROFILE_EXCESS_M = 35.0
LAH_TERRAIN_MAX_OUTPUT_WAYPOINTS = 64
TARGET_INFO_MATCH_RADIUS_M = 2000.0
TARGET_INFO_VISIBILITY_MATCH_RADIUS_M = 100.0
ATTACK_LOS_CLIMB_RATE_MPS = 125.0
ATTACK_LOS_FORCE_FIRE_CLIMB_M = 3_000.0
ATTACK_LOS_DESCENT_RATE_MPS = 250.0
ATTACK_LOS_ALTITUDE_TOLERANCE_M = 0.25
ATTACK_POPUP_CAPTURE_RADIUS_M = 75.0
THREAT_LOS_REFRESH_S = 0.5
THREAT_LOS_MOVE_TOLERANCE_M = 25.0
SPAWN_HEIGHT_ABOVE_GROUND_M = {1: 310.0, 2: 320.0, 3: 330.0, 4: 1000.0, 5: 1010.0, 6: 1020.0}

FOOTPRINT_ASPECT = 16.0 / 9.0
FOOTPRINT_RAY_STEP_M = 20.0
FOOTPRINT_RAY_BINARY_STEPS = 45
FOOTPRINT_RAY_TOLERANCE_M = 1e-4
FOOTPRINT_MIN_RAY_STEP_M = 1.0
FOOTPRINT_MAX_DISTANCE_M = 50_000.0
FOOTPRINT_LINE_AXIS_RATE_DPS = 30.0
FOOTPRINT_LINE_AXIS_MAX_BIAS_DEG = 18.0
FOOTPRINT_MIN_PREFERRED_RIGHT_PROJECTION = 0.20
FOOTPRINT_CORNERS = ((-1.0, 1.0), (1.0, 1.0), (1.0, -1.0), (-1.0, -1.0))
FOOTPRINT_BOUNDARY = ((-1.0, 1.0), (0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (1.0, -1.0), (0.0, -1.0), (-1.0, -1.0), (-1.0, 0.0))

# modules/common/terrain_los.py policy, with SimulationService's no-raster sampling.
LOS_CLEARANCE_M = 1.0
LOS_SAMPLES_PER_CELL = 1.2
LOS_SAMPLE_STEP_M = 10.0
EFFECTIVE_EARTH_RADIUS_M = 6_371_000.0 * 4.0 / 3.0
ENEMY_OBSERVER_HEIGHT_M = 5.0

# Detection only computes a footprint when a target could lie under it; the bound assumes no
# terrain below this (the lowest land on Earth is -430 m), lowered if the ground reports less.
TERRAIN_FLOOR_M = -500.0
_MISSING = object()


# ----------------------------------------------------------------------------- coercion


def _coerce_int(value: Any, default: Any) -> Any:
    try:
        return int(value)
    except Exception:
        return default


def _coerce_float(value: Any, default: Any) -> Any:
    try:
        return float(value)
    except Exception:
        return default


def _coerce_bool(value: Any, default: bool) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    if isinstance(value, (int, float)):
        return bool(int(value))
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("1", "true", "yes", "y", "on"):
            return True
        if lowered in ("0", "false", "no", "n", "off"):
            return False
    return default


def _get_ci(mapping: Any, *keys: str) -> Any:
    if not isinstance(mapping, dict):
        return None
    for key in keys:
        if key in mapping:
            return mapping[key]
    lowered = {str(k).lower(): v for k, v in mapping.items()}
    for key in keys:
        value = lowered.get(str(key).lower())
        if value is not None:
            return value
    return None


def _agent_label(aircraft_id: int) -> str:
    if aircraft_id in MANNED_AIRCRAFT:
        return f"LAH{aircraft_id}"
    if aircraft_id in UNMANNED_AIRCRAFT:
        return f"UAV{aircraft_id - 3}"
    return f"AC{aircraft_id}"


def _airframe_type(aircraft_id: int) -> str:
    return "lah" if aircraft_id in MANNED_AIRCRAFT else "uav"


def _label_to_aircraft_id(label: str) -> int | None:
    text = str(label or "").strip().upper()
    for prefix, offset in (("LAH", 0), ("UAV", 3)):
        if text.startswith(prefix):
            index = _coerce_int(text[len(prefix):], None)
            return index + offset if index is not None and 1 <= index <= 3 else None
    return None


# ------------------------------------------------------------------------------- vectors


def _norm3(x: float, y: float, z: float) -> float:
    return math.sqrt((x * x) + (y * y) + (z * z))


def _normalize3(x: float, y: float, z: float) -> tuple[float, float, float]:
    norm = _norm3(x, y, z)
    if norm < 1e-9:
        raise ValueError("Zero-length vector")
    return (x / norm, y / norm, z / norm)


def _dot3(ax: float, ay: float, az: float, bx: float, by: float, bz: float) -> float:
    return (ax * bx) + (ay * by) + (az * bz)


def _cross3(ax: float, ay: float, az: float, bx: float, by: float, bz: float) -> tuple[float, float, float]:
    return ((ay * bz) - (az * by), (az * bx) - (ax * bz), (ax * by) - (ay * bx))


# ----------------------------------------------------------------------------- footprint


def _fov_components(fov_value_deg: float) -> tuple[float, float]:
    """Horizontal and vertical FOV of a 16:9 sensor whose fieldOfView is the full diagonal."""
    tan_half = math.tan(math.radians(float(fov_value_deg)) / 2.0)
    denom = math.sqrt(1.0 + (FOOTPRINT_ASPECT * FOOTPRINT_ASPECT))
    vertical = 2.0 * math.atan(tan_half / denom)
    horizontal = 2.0 * math.atan((FOOTPRINT_ASPECT * tan_half) / denom)
    return math.degrees(horizontal), math.degrees(vertical)


def _camera_axes(origin, focus, fallback_right=None, preferred_right=None):
    fwd_x = float(focus[0] - origin[0])
    fwd_y = float(focus[1] - origin[1])
    fwd_z = float(focus[2] - origin[2])
    forward = _normalize3(fwd_x, fwd_y, fwd_z)
    right = (0.0, 0.0, 0.0)
    if preferred_right is not None:
        dot = _dot3(preferred_right[0], preferred_right[1], preferred_right[2], forward[0], forward[1], forward[2])
        right = (
            preferred_right[0] - (dot * forward[0]),
            preferred_right[1] - (dot * forward[1]),
            preferred_right[2] - (dot * forward[2]),
        )
    if _norm3(*right) < float(FOOTPRINT_MIN_PREFERRED_RIGHT_PROJECTION):
        right = _cross3(forward[0], forward[1], forward[2], 0.0, 0.0, 1.0)
    if _norm3(*right) < 1e-8:
        if fallback_right is not None:
            dot = _dot3(fallback_right[0], fallback_right[1], fallback_right[2], forward[0], forward[1], forward[2])
            right = (
                fallback_right[0] - (dot * forward[0]),
                fallback_right[1] - (dot * forward[1]),
                fallback_right[2] - (dot * forward[2]),
            )
        if _norm3(*right) < 1e-8:
            right = (1.0, 0.0, 0.0)
    right = _normalize3(*right)
    up = _normalize3(*_cross3(right[0], right[1], right[2], forward[0], forward[1], forward[2]))
    return forward, right, up, _norm3(fwd_x, fwd_y, fwd_z)


def _sensor_direction(forward, right, up, tan_h, tan_v, sensor_x, sensor_y):
    dir_x = forward[0] + (sensor_x * tan_h * right[0]) + (sensor_y * tan_v * up[0])
    dir_y = forward[1] + (sensor_x * tan_h * right[1]) + (sensor_y * tan_v * up[1])
    dir_z = forward[2] + (sensor_x * tan_h * right[2]) + (sensor_y * tan_v * up[2])
    return _normalize3(dir_x, dir_y, dir_z)


def _intersect_ray(height_at, ox, oy, oz, dx, dy, dz, initial_t, step_m):
    """First crossing of a view ray with the terrain (SimulationService._intersect_view_ray_with_terrain)."""
    if abs(dz) < 1e-9:
        return None
    step_distance = max(float(FOOTPRINT_MIN_RAY_STEP_M), float(step_m))
    max_range = float(FOOTPRINT_MAX_DISTANCE_M)
    origin_ground = height_at(ox, oy)
    if oz <= origin_ground:
        return None

    def diff_at(distance_m: float) -> float:
        px = ox + dx * distance_m
        py = oy + dy * distance_m
        pz = oz + dz * distance_m
        return pz - height_at(px, py)

    lower = 0.0
    lower_diff = oz - origin_ground
    guess = max(float(initial_t), step_distance)
    upper = guess
    upper_diff = diff_at(upper)
    if upper_diff > 0.0:
        step = max(step_distance, guess * 0.25)
        lower = upper
        lower_diff = upper_diff
        while upper < max_range:
            upper = min(max_range, upper + step)
            upper_diff = diff_at(upper)
            if upper_diff <= 0.0:
                break
            lower = upper
            lower_diff = upper_diff
        if upper_diff > 0.0:
            return None
    if lower_diff <= 0.0:
        lower = 0.0
        lower_diff = oz - origin_ground
        if lower_diff <= 0.0:
            return None
    for _ in range(FOOTPRINT_RAY_BINARY_STEPS):
        if upper - lower <= FOOTPRINT_RAY_TOLERANCE_M:
            break
        mid = 0.5 * (lower + upper)
        if diff_at(mid) > 0.0:
            lower = mid
        else:
            upper = mid
    hit_x = ox + dx * upper
    hit_y = oy + dy * upper
    return float(hit_x), float(hit_y), float(height_at(hit_x, hit_y))


def _point_in_poly(x: float, y: float, poly) -> bool:
    inside = False
    n = len(poly)
    if n < 3:
        return False
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        edge_dx = float(xj - xi)
        edge_dy = float(yj - yi)
        edge_length_sq = (edge_dx * edge_dx) + (edge_dy * edge_dy)
        if edge_length_sq > 1e-12:
            edge_t = max(0.0, min(1.0, (((float(x) - xi) * edge_dx) + ((float(y) - yi) * edge_dy)) / edge_length_sq))
            if math.hypot(float(x) - (xi + edge_t * edge_dx), float(y) - (yi + edge_t * edge_dy)) <= 0.01:
                return True
        if (yi > y) != (yj > y):
            x_at_y = (xj - xi) * (y - yi) / (yj - yi + 1e-9) + xi
            if x < x_at_y:
                inside = not inside
        j = i
    return inside


def _convex_hull_xy(points) -> list[tuple[float, float]]:
    normalized = sorted({(float(p[0]), float(p[1])) for p in points if math.isfinite(p[0]) and math.isfinite(p[1])})
    if len(normalized) <= 2:
        return normalized

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[tuple[float, float]] = []
    for point in normalized:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], point) <= 0.0:
            lower.pop()
        lower.append(point)
    upper: list[tuple[float, float]] = []
    for point in reversed(normalized):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], point) <= 0.0:
            upper.pop()
        upper.append(point)
    return lower[:-1] + upper[:-1]


def _inside_convex(hull, x: float, y: float, margin: float = 1.0) -> bool:
    """Whether (x, y) is inside a counter-clockwise convex hull or within `margin` of it."""
    n = len(hull)
    if n < 3:
        return True
    for i in range(n):
        ax, ay = hull[i]
        bx, by = hull[(i + 1) % n]
        ex, ey = bx - ax, by - ay
        if ex * (y - ay) - ey * (x - ax) < -margin * math.hypot(ex, ey):
            return False
    return True


def _terrain_los_visible(sx, sy, sz, tx, ty, tz, height_at, cell_m, target_height_m, clearance_m, samples_per_cell) -> bool:
    """modules/common/terrain_los.terrain_los_visible: does a straight ray clear the terrain."""
    values = (sx, sy, sz, tx, ty, tz, cell_m, target_height_m, clearance_m, samples_per_cell)
    if not all(math.isfinite(float(value)) for value in values):
        return False
    source_ground_m = float(height_at(sx, sy))
    target_ground_m = float(height_at(tx, ty))
    if not math.isfinite(source_ground_m) or not math.isfinite(target_ground_m):
        return False
    target_ray_altitude_m = max(float(tz), target_ground_m + max(0.0, float(target_height_m)))
    endpoint_clearance_m = max(0.0, float(clearance_m))
    if sz <= source_ground_m + endpoint_clearance_m or target_ray_altitude_m <= target_ground_m + endpoint_clearance_m:
        return False
    dx = tx - sx
    dy = ty - sy
    horizontal_m = math.hypot(dx, dy)
    if horizontal_m <= 1.0e-9:
        return True
    cell = max(1.0, float(cell_m))
    samples = max(1.0, float(samples_per_cell))
    sample_count = max(2, int(math.ceil(horizontal_m * samples / cell)) + 1)
    clearance = max(0.0, float(clearance_m))
    curvature_denominator = 2.0 * float(EFFECTIVE_EARTH_RADIUS_M)
    # height_at always answers a finite height (0 m where there is none), so the kernel's
    # non-finite check cannot fire; each comparison is the kernel's own arithmetic, in its order.
    last = float(sample_count - 1)
    rise = target_ray_altitude_m - sz
    for index in range(1, sample_count - 1):
        fraction = index / last
        along_m = horizontal_m * fraction
        if height_at(sx + (dx * fraction), sy + (dy * fraction)) - (along_m * along_m) / curvature_denominator > sz + (rise * fraction) + clearance:
            return False
    return True


def _no_ground(x: float, y: float) -> float:
    return 0.0


def _camera_response_target(state: Any, desired: Any) -> Any:
    """The aim point after DSS_KU's camera line-of-sight response with the Shinil profile off
    (ShinilCameraLosResponse.resolve, which the SIM always ran): rebuilt from its direction and
    range from the aircraft, which moves it by rounding only."""
    if desired is None:
        return None
    ox, oy, oz = float(state.x), float(state.y), float(state.z)
    dx, dy, dz = float(desired[0]) - ox, float(desired[1]) - oy, float(desired[2]) - oz
    distance = math.sqrt(dx * dx + dy * dy + dz * dz)
    if not math.isfinite(distance) or distance <= 1e-6:
        return desired
    reach = max(1.0, float(distance))
    return (ox + (dx / distance) * reach, oy + (dy / distance) * reach, oz + (dz / distance) * reach)


# ----------------------------------------------------------------------------- records


@dataclass(frozen=True)
class _Formation:
    leader_id: int
    dx: float
    dy: float
    dz: float
    is_leader: bool


@dataclass
class _Vehicle:
    label: str
    aircraft_id: int
    airframe: str
    vehicle: Any
    controller: Any
    camera: CameraTask
    formation: _Formation | None = None
    alive: bool = True


@dataclass
class _Tracking:
    target_id: int
    target: GroundTarget
    saved_controller: Any
    saved_wp_id: int | None
    tracking_controller: Any
    loiter_wp: WaypointTarget
    fov_deg: float
    stage: int
    start_step: int
    last_seen: float
    filming_prop: dict | None
    end_time: float | None
    advance_on_complete: bool
    manual: bool
    track_radius: float | None
    track_speed: float | None
    override_seq: int | None = None


@dataclass
class _Preview:
    target_ids: list[int]
    chosen_target_id: int
    fov_deg: float
    filming_prop: dict | None
    start_time: float
    end_time: float


@dataclass
class _Footprint:
    corners: list
    boundary: list
    center_hit: Any = _MISSING


@dataclass
class _Projectile:
    """A friendly round in flight; only where and whether it lands counts."""

    source_label: str
    target_id: int
    kind: str
    target_x: float
    target_y: float
    target_z: float
    x: float
    y: float
    z: float
    vx: float
    vy: float
    vz: float
    speed: float
    ttl: float
    hit_radius: float
    p_hit: float | None


def _parse_formation_spec(data: dict, aircraft_id: int) -> _Formation | None:
    if not _coerce_bool(_get_ci(data, "isFormationFlight"), False):
        return None
    info = _get_ci(data, "formationInfo")
    if not isinstance(info, dict):
        return None
    leader_id = _coerce_int(_get_ci(info, "leaderAircraftID"), 0)
    if leader_id <= 0:
        return None
    formation = _get_ci(info, "formation")
    if not isinstance(formation, dict):
        formation = {}
    return _Formation(
        leader_id=int(leader_id),
        dx=float(_coerce_float(_get_ci(formation, "dX", "dx", "x"), 0.0)),
        dy=float(_coerce_float(_get_ci(formation, "dY", "dy", "y"), 0.0)),
        dz=float(_coerce_float(_get_ci(formation, "dZ", "dz", "z"), 0.0)),
        is_leader=int(leader_id) == int(aircraft_id),
    )


def _execution_blocked_for_load(mission: dict, *, input_mission_id, start_input_mission_id) -> bool:
    if not _coerce_bool(_get_ci(mission, "executionBlockedUntilNextCollab", "ExecutionBlockedUntilNextCollab"), False):
        return False
    return not (
        input_mission_id is not None
        and start_input_mission_id is not None
        and int(input_mission_id) == int(start_input_mission_id)
    )


def _resolve_boundary_guard_sequence_contracts(aircraft_id: int, sequence: list, flight_by_path: dict) -> dict:
    """One boundary-guard cycle across consecutive child FlightPaths (sim_service)."""
    groups: dict = {}
    for ordinal, item in enumerate(sequence):
        path_id = _coerce_int(item.get("path_id"), None)
        if path_id is None:
            continue
        data = flight_by_path.get(int(path_id))
        if not isinstance(data, dict):
            continue
        contract = boundary_guard_contract(data, item)
        fallback = (
            not bool(contract.get("loop_present"))
            and _coerce_int(item.get("package_type"), None) in {2, 3}
            and _coerce_int(item.get("input_mission_type"), None) == 3
            and _coerce_int(item.get("region_type"), None) == 7
        )
        if not bool(contract.get("loop", False)) and not fallback:
            continue
        input_id = _coerce_int(item.get("input_mission_id"), None)
        set_id = str(contract.get("set_id") or "").strip() or f"boundary-guard:{int(aircraft_id)}:{int(input_id or 0)}"
        groups.setdefault((input_id, set_id), []).append(
            {"ordinal": int(ordinal), "path_id": int(path_id), "contract": contract, "data": data}
        )
    resolved: dict = {}
    for (_input_id, set_id), members in groups.items():
        sequences = [_coerce_int(member["contract"].get("sequence"), None) for member in members]
        if all(value is not None and int(value) > 0 for value in sequences) and len({int(v) for v in sequences}) == len(members):
            members.sort(key=lambda member: int(member["contract"].get("sequence")))
        else:
            members.sort(key=lambda member: int(member["ordinal"]))
        waypoint_ids: list[int] = []
        for member in members:
            for wp in order_waypoints(extract_waypoints(member["data"])):
                wp_id = _coerce_int(_get_ci(wp, "waypointID", "WaypointID"), None) if isinstance(wp, dict) else None
                if wp_id is not None and int(wp_id) > 0:
                    waypoint_ids.append(int(wp_id))
        if not waypoint_ids:
            continue
        explicit_first = _coerce_int(members[0]["contract"].get("cycle_first_wp_id"), None)
        explicit_last = _coerce_int(members[-1]["contract"].get("cycle_last_wp_id"), None)
        first_wp_id = int(explicit_first) if explicit_first is not None and int(explicit_first) in waypoint_ids else waypoint_ids[0]
        last_wp_id = int(explicit_last) if explicit_last is not None and int(explicit_last) in waypoint_ids else waypoint_ids[-1]
        duration_s = next(
            (float(m["contract"]["duration_s"]) for m in members if m["contract"].get("duration_s") is not None), None
        )
        for sequence_idx, member in enumerate(members, start=1):
            resolved[int(member["path_id"])] = {
                "loop_present": True,
                "loop": True,
                "loop_version": int(_coerce_int(member["contract"].get("loop_version"), 1) or 1),
                "set_id": str(set_id),
                "sequence": int(sequence_idx),
                "sequence_count": len(members),
                "duration_s": duration_s,
                "cycle_first_wp_id": int(first_wp_id),
                "cycle_last_wp_id": int(last_wp_id),
            }
    return resolved


def _tracking_override(filming_prop: Any, loiter_prop: Any) -> dict | None:
    """A planned auto-tracking camera command (operationMode 3 with autoTracking.targetID)."""
    if not isinstance(filming_prop, dict):
        return None
    if _coerce_int(filming_prop.get("operationMode") or filming_prop.get("operationalMode") or 0, 0) != 3:
        return None
    auto = filming_prop.get("autoTracking") or filming_prop.get("AutoTracking")
    if not isinstance(auto, dict):
        return None
    target_id = _coerce_int(auto.get("targetID") or auto.get("TargetID") or auto.get("targetId"), 0)
    if target_id <= 0:
        return None
    duration = None
    if isinstance(loiter_prop, dict):
        duration = _coerce_float(loiter_prop.get("time") or 0.0, None)
        if duration is not None and duration <= 0.0:
            duration = None
    return {
        "target_id": int(target_id),
        "filming": dict(filming_prop),
        "loiter": dict(loiter_prop) if isinstance(loiter_prop, dict) else None,
        "duration": duration,
        "fov_deg": float(_tracking_fov(filming_prop)),
    }


def _tracking_fov(filming_prop: Any) -> float:
    if not isinstance(filming_prop, dict):
        return 60.0
    fov = _coerce_float(filming_prop.get("fieldOfView") or filming_prop.get("fov"), 60.0)
    return max(5.0, min(160.0, fov))


def _tracking_filming_property(filming_prop: Any, fov_deg: float) -> dict:
    normalized = dict(filming_prop) if isinstance(filming_prop, dict) else {}
    normalized["operationMode"] = 3
    normalized.setdefault("sensorType", 1)
    normalized["fieldOfView"] = float(fov_deg)
    return normalized


def _is_direct_nadir_filming(filming_prop: Any) -> bool:
    if not isinstance(filming_prop, dict) or filming_operation_mode(filming_prop) not in (4, 6):
        return False
    aircraft_fixed = filming_prop.get("aircraftFixed")
    if not isinstance(aircraft_fixed, dict):
        aircraft_fixed = filming_prop.get("AircraftFixed")
    if not isinstance(aircraft_fixed, dict):
        return False
    pitch = aircraft_fixed.get("gimbalPitch")
    if pitch is None:
        pitch = aircraft_fixed.get("GimbalPitch")
    try:
        return math.isclose(float(pitch), -90.0, abs_tol=1e-3)
    except (TypeError, ValueError):
        return False


# --------------------------------------------------------------- attack planning (MMR)


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi, dlambda = math.radians(lat2 - lat1), math.radians(lon2 - lon1)
    a_val = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return EARTH_RADIUS_M * 2.0 * math.atan2(math.sqrt(a_val), math.sqrt(1.0 - a_val))


def _bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_lambda = math.radians(lon2 - lon1)
    y = math.sin(d_lambda) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(d_lambda)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def _project_latlon(lat: float, lon: float, heading_deg: float, distance_m: float) -> tuple[float, float]:
    lat_rad, lon_rad = math.radians(lat), math.radians(lon)
    heading_rad = math.radians(heading_deg)
    angular = distance_m / EARTH_RADIUS_M
    new_lat = math.asin(math.sin(lat_rad) * math.cos(angular) + math.cos(lat_rad) * math.sin(angular) * math.cos(heading_rad))
    new_lon = lon_rad + math.atan2(
        math.sin(heading_rad) * math.sin(angular) * math.cos(lat_rad),
        math.cos(angular) - math.sin(lat_rad) * math.sin(new_lat),
    )
    return math.degrees(new_lat), math.degrees(new_lon)


def _choose_attack_weapon(preferred: int, inventory: dict, distance_m: float | None) -> tuple[int, float | None] | None:
    """mission_planning choose_attack_weapon_type_with_closure: the weapon an attack plan carried
    and the firing standoff cap it implied, or None when no armed weapon is within reach.

    Weapons go in the preference order of the target type's weapon, skipping one that is out of
    ammunition or would need more than 2 km of closure to reach its firing standoff.
    """
    preferred = preferred if preferred in (1, 2, 3) else 3
    order = {1: (1, 2, 3), 2: (2, 3, 1), 3: (3, 2, 1)}[preferred]
    evaluation = None
    if distance_m is not None and math.isfinite(distance_m) and distance_m >= 0.0:
        evaluation = min(float(distance_m), max(ATTACK_WEAPON_RANGE_M.values()))
    closure: dict[int, float | None] = {}
    for weapon_type in (1, 2, 3):
        nominal = max(0.0, min(ATTACK_PREFERRED_STANDOFF_M, ATTACK_WEAPON_RANGE_M[weapon_type]))
        if evaluation is None:
            closure[weapon_type] = None
        elif evaluation < ATTACK_MIN_STANDOFF_M:
            closure[weapon_type] = 0.0
        else:
            closure[weapon_type] = max(0.0, evaluation - nominal)
    for weapon_type in order:
        required = closure[weapon_type]
        if required is not None and required > ATTACK_WEAPON_MAX_CLOSURE_M + 1e-6:
            continue
        if _coerce_int(inventory.get(f"type{weapon_type}"), 0) <= 0:
            continue
        cap = ATTACK_WEAPON_RANGE_M[weapon_type] if required is not None and required > 1e-6 else None
        return weapon_type, cap
    return None


def _attack_standoff_latlon(friendly: tuple[float, float], enemy: tuple[float, float], cap_m: float | None) -> tuple[float, float]:
    """Where the planner put the attack on the line from the target to the LAH
    (_compute_attack_point without terrain rasters: _select_attack_standoff_inside_constraints).

    Inside the minimum standoff the LAH attacks from where it is; otherwise from the preferred
    standoff, or halfway into the band when the LAH is nearer than that. A weapon that needed
    closing in caps the standoff at its range.
    """
    min_m, preferred_m = ATTACK_MIN_STANDOFF_M, ATTACK_PREFERRED_STANDOFF_M
    if cap_m is not None and cap_m > 0.0:
        preferred_m = min(preferred_m, cap_m)
        min_m = min(min_m, preferred_m)
    current = _haversine_m(friendly[0], friendly[1], enemy[0], enemy[1])
    if current < min_m:
        return friendly
    maximum_between = max(0.0, current - 1.0)
    if maximum_between + 1e-6 < min_m:
        ratio = max(0.0, min(1.0, (current - preferred_m) / current)) if current > 1.0 else 0.0
        return (friendly[0] + (enemy[0] - friendly[0]) * ratio, friendly[1] + (enemy[1] - friendly[1]) * ratio)
    preferred_m = max(min_m, preferred_m)
    desired = (min_m + maximum_between) * 0.5 if preferred_m >= maximum_between else preferred_m
    bearing = _bearing_deg(enemy[0], enemy[1], friendly[0], friendly[1])
    return _project_latlon(enemy[0], enemy[1], bearing, round(float(desired), 6))


def _route_distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lon1 = map(math.radians, a)
    lat2, lon2 = map(math.radians, b)
    value = math.sin((lat2 - lat1) / 2.0) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_M * math.asin(math.sqrt(max(0.0, min(1.0, value))))


def _simplify_profile_interval(cum: list, required: list, start: int, end: int) -> list[int]:
    """lah_terrain_path._simplify_profile_interval: split where the straight 3-D chord would cut
    into the clearance, float more than 35 m above it, or run longer than 750 m."""
    if end <= start:
        return [start]
    selected = {start, end}
    pending = [(start, end)]
    while pending:
        left, right = pending.pop()
        if right - left <= 1:
            continue
        start_distance, end_distance = float(cum[left]), float(cum[right])
        segment = end_distance - start_distance
        if segment <= 1e-6:
            continue
        start_alt, end_alt = float(required[left]), float(required[right])
        worst_deficit, deficit_index, worst_excess, excess_index = 0.0, None, 0.0, None
        for index in range(left + 1, right):
            line_alt = start_alt + (end_alt - start_alt) * ((float(cum[index]) - start_distance) / segment)
            delta = float(required[index]) - line_alt
            if delta > worst_deficit:
                worst_deficit, deficit_index = delta, index
            if -delta > worst_excess:
                worst_excess, excess_index = -delta, index
        split = None
        if deficit_index is not None and worst_deficit > 0.01:
            split = deficit_index
        elif excess_index is not None and worst_excess > LAH_TERRAIN_MAX_PROFILE_EXCESS_M:
            split = excess_index
        elif segment > LAH_TERRAIN_MAX_WAYPOINT_SPACING_M:
            midpoint = start_distance + segment / 2.0
            split = min(range(left + 1, right), key=lambda index: abs(float(cum[index]) - midpoint))
        if split is None or split <= left or split >= right:
            continue
        selected.add(split)
        pending.append((left, split))
        pending.append((split, right))
    return sorted(selected)


def _limit_profile_indices(cum: list, selected: list[int], anchors: list[int]) -> list[int]:
    """lah_terrain_path._limit_adaptive_profile_indices: at most 64 waypoints, none over 750 m apart."""
    selected = sorted(set(selected))
    if len(selected) <= LAH_TERRAIN_MAX_OUTPUT_WAYPOINTS:
        return selected
    retained = {index for index in anchors if index in set(selected)} | {selected[0], selected[-1]}
    budget = max(2, LAH_TERRAIN_MAX_OUTPUT_WAYPOINTS, len(retained))
    while True:
        ordered = sorted(retained)
        gap = max(((float(cum[r]) - float(cum[l]), l, r) for l, r in zip(ordered, ordered[1:])), default=(0.0, selected[0], selected[-1]))
        if len(retained) >= budget and gap[0] <= LAH_TERRAIN_MAX_WAYPOINT_SPACING_M + 1e-6:
            break
        _, left, right = gap
        candidates = [index for index in selected if left < index < right and index not in retained]
        if not candidates:
            break
        midpoint = (float(cum[left]) + float(cum[right])) / 2.0
        retained.add(min(candidates, key=lambda index: abs(float(cum[index]) - midpoint)))
    return sorted(retained)


# ------------------------------------------------------------------------------- the run


class MumtRun:
    """A MUMT mission plan carried out step by step (STEP_S of simulated time per step)."""

    STEP_S = 1.0 / 15.0

    def __init__(
        self, ground: Ground | None = None, *, seed: int = 0, auto_advance: bool = True, lah_auto_attack: bool = False
    ) -> None:
        self.ground = ground
        self.seed = int(seed)
        self.auto_advance = bool(auto_advance)
        # DSS_KU's SIM_LAH_AUTO_ATTACK (off there by default): LAHs fire on their own at any live
        # target they can see within 8 km, outside any attack plan.
        self.lah_auto_attack = bool(lah_auto_attack)
        self.name = ""
        self._source: tuple[dict, str, list] | None = None
        self._timestamp_anchor_ms = 0
        self._reset_state()

    # ------------------------------------------------------------------- lifecycle

    def load(self, payload: dict, *, name: str = "", targets=()) -> None:
        """Load a mission plan payload (plan_payload.build_payload's shape) and its targets."""
        if not isinstance(payload, dict):
            raise ValueError("mission plan payload must be a dict")
        source = (copy.deepcopy(payload), str(name or ""), copy.deepcopy([t for t in (targets or []) if isinstance(t, dict)]))
        previous = (self._source, self._timestamp_anchor_ms)
        self._source = source
        self._timestamp_anchor_ms = int(now_ms_2000())
        try:
            self._build()
        except Exception:
            self._source, self._timestamp_anchor_ms = previous
            self._reset_state()
            raise

    def reset(self) -> None:
        """Back to the state right after load (same seed, same run)."""
        if self._source is None:
            self._reset_state()
            return
        self._build()

    @property
    def sim_time_s(self) -> float:
        return float(self.sim_time)

    @property
    def finished(self) -> bool:
        if not self.vehicles:
            return self._source is not None
        if self._pending_input_advances:
            return False
        return all(self._aircraft_done(simv) for simv in self.vehicles.values())

    def step(self) -> None:
        """Advance exactly one STEP_S."""
        if not self.vehicles:
            return
        dt = self.STEP_S
        self._step_once(dt)
        self.sim_time += dt
        self.step_count += 1
        self._maybe_push_0402()
        if self.auto_advance:
            self._auto_advance()

    def next_mission(self, aircraft_id: int | None = None) -> int:
        """0803: move on to the next input mission; returns how many aircraft moved on.

        Without an aircraft the run moves on from its current input mission: every aircraft on
        that mission goes to its next one, now if it is held at the mission's end or else when it
        gets there. An aircraft already on a later mission stays where it is, as in DSS_KU every
        aircraft entered the same next mission. With an aircraft it is DSS_KU's per-aircraft
        advance_input_mission (a UAV takes the manned package with it).
        """
        if aircraft_id is not None:
            return self.advance_input_mission(aircraft_id)
        return self._advance_run_mission()

    def assign_attack(self, aircraft_id: int, target_id: int, weapon_type: int | None = None) -> bool:
        """An in-flight attack replan of one LAH, as an MMR attack plan delivered by 0903 was.

        An armed waypoint goes in ahead of the LAH's current one, where DSS_KU's planner put it:
        on the line from the target to the LAH inside the weapon standoff, a low popup base 30 m
        above the ground, attack {targetID, weaponType}. The run flies there, climbs until its own
        line of sight opens, fires and comes back down, then the LAH carries on with the rest of
        its route. weapon_type None chooses as the planner did (target type, ammunition, range).
        target_id is the 0402 targetID. Returns False, changing nothing, when the LAH cannot take
        the order: not an LAH of this run, already on an attack, no ammunition, or the target is
        unknown or destroyed.
        """
        if self.geo is None:
            return False
        aid = _coerce_int(aircraft_id, None)
        simv = self.vehicles.get(_agent_label(aid)) if aid is not None else None
        if simv is None or simv.airframe != "lah" or not simv.alive:
            return False
        if simv.label in self._attack_holds or self._current_attack_command(simv) is not None or self._attack_order_pending(simv):
            return False
        if self._active_formation_spec(simv) is not None or simv.label in self._forced:
            return False
        report_id = _coerce_int(target_id, 0)
        if report_id <= 0 or self._attack_target_is_confirmed_destroyed(report_id) or self._target_is_ignored_in_info(report_id):
            return False
        target = self._target_for_report_id(report_id)
        if target is None or not target.alive:
            return False
        inventory = self._weapons.get(simv.label, {})
        s = simv.vehicle.s
        lah_lon, lah_lat = self.geo.xy_to_lonlat(float(s.x), float(s.y))
        tgt_lon, tgt_lat = self.geo.xy_to_lonlat(float(target.x), float(target.y))
        distance_m = _haversine_m(lah_lat, lah_lon, tgt_lat, tgt_lon)
        if weapon_type is None:
            preferred = ATTACK_WEAPON_FOR_TARGET_TYPE.get(int(target.type_id or 0), ATTACK_DEFAULT_WEAPON_TYPE)
            choice = _choose_attack_weapon(preferred, inventory, distance_m)
            if choice is None:
                return False
            selected, cap_m = choice
        else:
            selected = _coerce_int(weapon_type, 0)
            if selected not in ATTACK_WEAPON_RANGE_M:
                return False
            if not any(_coerce_int(inventory.get(f"type{wt}"), 0) > 0 for wt in ATTACK_WEAPON_RANGE_M):
                return False
            nominal = min(ATTACK_PREFERRED_STANDOFF_M, ATTACK_WEAPON_RANGE_M[selected])
            cap_m = ATTACK_WEAPON_RANGE_M[selected] if distance_m >= ATTACK_MIN_STANDOFF_M and distance_m > nominal + 1e-6 else None
        attack_lat, attack_lon = _attack_standoff_latlon((lah_lat, lah_lon), (tgt_lat, tgt_lon), cap_m)
        base_altitude = int(math.ceil(self._ground_latlon(attack_lat, attack_lon) + ATTACK_LOW_LEVEL_CLEARANCE_M))
        # The planner's attack path: from where the LAH is (at its altitude) down to the low-level
        # leg, along the terrain at 30 m to the attack point, then the armed waypoint there.
        legs = self._low_level_profile((lah_lat, lah_lon), (attack_lat, attack_lon), ATTACK_LOW_LEVEL_CLEARANCE_M)
        reported_altitude = int(round(float(s.z)))  # as 0401 reported it, which the planner started from
        if legs and reported_altitude > 0 and abs(reported_altitude - legs[0][2]) >= 1:
            legs.insert(0, (lah_lat, lah_lon, reported_altitude))
        legs.append((attack_lat, attack_lon, base_altitude))
        ctrl = simv.controller
        index = min(int(ctrl.curr_idx), len(ctrl.targets))
        if ctrl.finished and ctrl.current_target() is None:
            index = len(ctrl.targets)
        neighbour = ctrl.targets[index] if index < len(ctrl.targets) else (ctrl.targets[-1] if ctrl.targets else None)
        first_id = max((int(t.wp_id) for t in ctrl.targets if t.wp_id is not None), default=0) + 1
        resume_id = int(neighbour.wp_id) if neighbour is not None and neighbour.wp_id is not None and index < len(ctrl.targets) else 0
        waypoints = []
        for number, (lat, lon, altitude) in enumerate(legs):
            armed = number == len(legs) - 1
            waypoints.append({
                "waypointID": first_id + number,
                "coordinate": {"latitude": round(lat, 7), "longitude": round(lon, 7), "altitude": int(altitude)},
                "speed": ATTACK_SPEED_MPS,
                "nextWaypointID": resume_id if armed else first_id + number + 1,
                "hovering": {"time": 0},
                "loiter": {"radius": 0, "direction": 0, "time": 0, "speed": 0},
                "attack": {"targetID": int(report_id) if armed else 0, "weaponType": int(selected) if armed else 0},
            })
        meta = {}
        if neighbour is not None:
            meta = {
                "input_mission_id": neighbour.input_mission_id,
                "input_mission_type": neighbour.input_mission_type,
                "region_type": neighbour.region_type,
            }
        route = targets_from_flight_path(
            {"aircraftID": simv.aircraft_id, "lahWaypointList": waypoints}, self.geo, airframe="lah",
            ground=self.ground, mission_meta=meta,
        )
        self._insert_route_waypoints(simv, index, route)
        self._attack_orders[simv.label] = route[-1]
        return True

    def ignore_target(self, target_id: int) -> bool:
        """DSS_KU's targetInfo ignore (isIgnored=1, the operator's call through monitoring).

        As in DSS_KU's SIM: a UAV following the target stops at its next step and moves on past
        the waypoint it was flying to; no camera picks the target (or an unreported target within
        100 m of it) up again, and no tracking command or attack plan is taken for it. Unlike
        DSS_KU, whose auto-attack fired at ignored targets too, the LAH auto-attack leaves it alone.
        The target stays listed (detected stays as it was). target_id is the 0402 targetID;
        False for an unknown or destroyed target.
        """
        report_id = _coerce_int(target_id, 0)
        target = self._target_for_report_id(report_id) if report_id > 0 else None
        if target is None or not target.alive or self._target_is_destroyed_in_info(report_id):
            return False
        rows = [entry for entry in self._info.values() if _coerce_int(entry.get("targetID", -1), -1) == report_id]
        for entry in rows:
            entry["isIgnored"] = 1
        if not rows:
            entry = {
                "targetID": report_id, "targetType": int(target.type_id or 0), "coordinate": self._target_coordinate(target),
                "isIgnored": 1, "isDestroyed": False, "isUsed": 0, "threat": 0.0, "targetInFrame": False,
            }
            watcher = self._target_watcher_0402.get(int(target.id))
            if watcher is not None:
                entry["watcherID"] = int(watcher)
            self._info[f"{report_id}-{watcher}" if watcher is not None else str(report_id)] = entry
        self._info_context_cache = None
        return True

    def repeat_mission(self) -> int:
        """0803 execute=2, 현재 임무 재수행: the run's input mission flown again; returns how many
        aircraft go round again.

        Every aircraft with waypoints in that mission that is on it (or already past it) goes
        back to the mission's first waypoint, with the hold at the mission's end armed again; its
        line search, boundary-guard counts and the ordered attack legs it has already flown start
        afresh. A UAV following a target keeps following it. DSS_KU instead sent the mission to the
        planner again (a copy under a new input mission ID, 0201) and flew the new plan from where
        the aircraft were.
        """
        mission = self._run_input_mission()
        if mission is None:
            return 0
        position = self._input_position(mission)
        repeated = 0
        for simv in self.vehicles.values():
            aid = simv.aircraft_id
            order = self.input_mission_order_by_aircraft.get(aid) or []
            current = self._current_input_mission_id_for(aid)
            if not simv.alive or mission not in order or current is None or self._input_position(current) < position:
                continue
            ctrl = self._mission_controller(simv)
            indices = [index for index, wp in enumerate(ctrl.targets) if _coerce_int(wp.input_mission_id, None) == int(mission)]
            if not indices:
                continue
            self._rewind_route(simv, ctrl, indices)
            self.current_input_mission_idx_by_aircraft[aid] = order.index(mission)
            self._pending_input_advances.pop(aid, None)
            repeated += 1
        return repeated

    def _mission_controller(self, simv: _Vehicle) -> Any:
        """The controller that holds the aircraft's route, under a tracking or a forced command."""
        tracking = self._tracking.get(simv.label)
        if tracking is not None:
            return tracking.saved_controller
        forced = self._forced.get(simv.label)
        if forced is not None:
            return forced["saved_controller"]
        return simv.controller

    def _rewind_route(self, simv: _Vehicle, ctrl: Any, indices: list[int]) -> None:
        first = indices[0]
        flown = set(range(first, int(ctrl.curr_idx)))
        for index in indices:
            wp = ctrl.targets[index]
            if index in flown and id(wp) in self._inserted_waypoints:
                wp.is_done = True  # an ordered attack already carried out is not flown again
            if wp.boundary_guard_set_id:
                ctrl.boundary_guard_cycle_counts.pop(str(wp.boundary_guard_set_id), None)
        ctrl.curr_idx = int(first)
        ctrl.finished = False
        ctrl._completion_hold = False
        ctrl.blocked = False
        ctrl.blocked_input_id = None
        ctrl._blocked_idx = None
        ctrl.force_hover = False
        ctrl.is_hovering = False
        ctrl.hover_timer = 0.0
        ctrl.is_loitering = False
        ctrl.loiter_timer = 0.0
        ctrl.loiter_angle_locked = False
        ctrl._static_loiter_acquired = False
        ctrl._assignment_loiter_idx = None
        ctrl._assignment_loiter_remaining_s = None
        ctrl._forced_advance_reason = None
        ctrl.yaw_int = ctrl.alt_int = ctrl.speed_int = 0.0
        ctrl._skip_done_targets()
        ctrl._closest_wp_idx = int(ctrl.curr_idx)
        ctrl._closest_wp_dist_xy = float("inf")
        ctrl.just_advanced = False
        ctrl.advance_reason = None
        simv.camera.line_search_state = None
        simv.camera.line_search_debug = None
        self._line_axis.pop(simv.label, None)
        self._detection_history.pop(simv.label, None)

    # ------------------------------------------------------------ forced commands

    def command(self, aircraft_id: int, kind: Any) -> bool:
        """A forced command (0802, DSS_KU apply_force_command): 'hold' (임무 대기, mandatoryType 1),
        'rtb' (귀환, 2) or 'resume' (임무 복귀, 3); the 0802 numbers are taken too.

        hold: a UAV following a target lets it go (without moving on); the aircraft circles 300 m
        round where it is for 50 s, then goes back to its mission by itself. rtb: it flies to the
        plan's first RTB coordinate at that altitude and then down to 0 m, and no 0803 moves it
        on until it is resumed; refused when the plan has no RTB coordinate. resume: back on the
        mission now; True also when nothing was in force (DSS_KU's alreadyReleased). A hold or
        RTB replaces a command already in force. False for an unknown aircraft or kind.
        """
        aid = _coerce_int(aircraft_id, None)
        simv = self.vehicles.get(_agent_label(aid)) if aid is not None else None
        if simv is None or isinstance(kind, bool):
            return False
        mandatory_type = FORCE_COMMAND_TYPES.get(kind.strip().lower()) if isinstance(kind, str) else _coerce_int(kind, 0)
        if mandatory_type == 1:
            return self._force_hold(simv)
        if mandatory_type == 2:
            return self._force_rtb(simv)
        if mandatory_type == 3:
            return True if simv.label not in self._forced else self._force_resume(simv)
        return False

    def _clear_forced(self, simv: _Vehicle, *, restore: bool) -> None:
        entry = self._forced.pop(simv.label, None)
        if entry and restore and isinstance(entry.get("saved_controller"), WaypointGuidance):
            simv.controller = entry["saved_controller"]

    def _forced_controller(self, simv: _Vehicle, waypoints: list[WaypointTarget], speed: float) -> WaypointGuidance:
        """SimulationService._make_loiter_controller / _make_rtb_controller."""
        base = simv.controller
        controller_cls = LAHGuidance if simv.airframe == "lah" else WaypointGuidance
        return controller_cls(
            simv.vehicle, waypoints, gains=base.gains, speed_target=float(speed), pos_tol=POS_TOL_M, name=base.name,
            ground_clearance=float(base.ground_clearance), allow_hover=bool(base.allow_hover), geo=self.geo,
        )

    def _force_hold(self, simv: _Vehicle) -> bool:
        if simv.label in self._tracking:
            self._stop_tracking(simv)
        self._previews.pop(simv.label, None)
        self._clear_forced(simv, restore=True)
        s = simv.vehicle.s
        base = simv.controller
        speed = float(base.speed_target)
        center = (float(s.x), float(s.y), float(s.z))
        loiter = {"time": FORCED_HOLD_DURATION_S, "radius": FORCED_HOLD_RADIUS_M, "speed": speed, "direction": 1}
        hold = self._forced_controller(simv, [WaypointTarget(pos=center, speed=speed, loiter=loiter, filming=None)], speed)
        hold.is_hovering = False
        hold.force_hover = False
        hold.is_loitering = True
        hold.loiter_timer = FORCED_HOLD_DURATION_S
        hold.loiter_center = center
        hold.loiter_radius = FORCED_HOLD_RADIUS_M
        hold.loiter_speed = speed
        hold.loiter_angle = math.atan2(s.y - center[1], s.x - center[0])
        simv.controller = hold
        self._forced[simv.label] = {
            "type": "hold", "saved_controller": base, "controller": hold, "end_time": float(self.sim_time) + FORCED_HOLD_DURATION_S,
            "flight_mode": FORCED_FLIGHT_MODE["hold"], "block_mission": False,
        }
        return True

    def _force_rtb(self, simv: _Vehicle) -> bool:
        if simv.label in self._tracking:
            self._stop_tracking(simv)
        self._previews.pop(simv.label, None)
        self._clear_forced(simv, restore=True)
        if self._rtb_coordinate is None or self.geo is None:
            return False
        lat, lon, altitude = self._rtb_coordinate
        x, y = self.geo.lonlat_to_xy(lon, lat)
        base = simv.controller
        speed = float(base.speed_target)
        rtb = self._forced_controller(
            simv, [WaypointTarget(pos=(float(x), float(y), float(altitude)), speed=speed, filming=None),
                   WaypointTarget(pos=(float(x), float(y), 0.0), speed=speed, filming=None)], speed,
        )
        simv.controller = rtb
        self._forced[simv.label] = {
            "type": "rtb", "saved_controller": base, "controller": rtb, "end_time": None,
            "flight_mode": FORCED_FLIGHT_MODE["rtb"], "block_mission": True, "completed": False,
        }
        return True

    def _force_resume(self, simv: _Vehicle) -> bool:
        if not self._forced.get(simv.label):
            return False
        self._clear_forced(simv, restore=True)
        return True

    def _apply_forced_state(self, simv: _Vehicle) -> bool:
        """Whether a forced command flies the aircraft this step (a hold ends by itself)."""
        forced = self._forced.get(simv.label)
        if not forced:
            return False
        if forced["type"] == "hold":
            end_time = forced.get("end_time")
            if end_time is not None and float(self.sim_time) >= float(end_time):
                self._clear_forced(simv, restore=True)
                return False
            return True
        if forced["type"] == "rtb":
            if simv.controller.finished:
                forced["completed"] = True
            return True
        return False

    def _low_level_profile(self, start: tuple[float, float], end: tuple[float, float], clearance_m: float) -> list[tuple[float, float, int]]:
        """lah_terrain_path.build_lah_terrain_following_path for one straight leg: (lat, lon,
        altitude) points that keep clearance_m over the ground sampled every 20 m. Not ported: the
        detour through low ground beside the leg and the smoothing for vertical rates."""
        route = [start]
        if _route_distance_m(start, end) > 0.01:
            route.append(end)
        samples = [(start[0], start[1], 0.0)]
        anchors = [0]
        if len(route) == 2:
            leg = _route_distance_m(start, end)
            parts = max(1, int(math.ceil(leg / max(5.0, LAH_TERRAIN_SAMPLE_SPACING_M))))
            for part in range(1, parts + 1):
                fraction = float(part) / float(parts)
                samples.append((start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction, leg * fraction))
            anchors.append(len(samples) - 1)
        cum = [sample[2] for sample in samples]
        required = [self._ground_latlon(lat, lon) + float(clearance_m) for lat, lon, _ in samples]
        if len(anchors) == 1:
            selected = [anchors[0]]
        else:
            selected = _simplify_profile_interval(cum, required, anchors[0], anchors[1])
        selected = _limit_profile_indices(cum, selected, anchors)
        altitudes = {index: float(required[index]) for index in selected}
        for left, right in zip(selected, selected[1:]):
            peak = max(required[left:right + 1])
            altitudes[left] = max(altitudes[left], float(peak))
            altitudes[right] = max(altitudes[right], float(peak))
        return [(round(samples[i][0], 7), round(samples[i][1], 7), int(math.ceil(altitudes[i]))) for i in selected]

    # ---------------------------------------------------------------- state

    def _reset_state(self) -> None:
        self.sim_time = 0.0
        self.step_count = 0
        self.geo: GeoConverter | None = None
        self._height_xy: Callable[[float, float], float] = _no_ground
        self.vehicles: dict[str, _Vehicle] = {}
        self.targets: list[GroundTarget] = []
        self._rng = random.Random(self.seed)
        self._input_order: list[int] = []
        self.input_mission_order_by_aircraft: dict[int, list[int]] = {}
        self.current_input_mission_idx_by_aircraft: dict[int, int] = {}
        self._block_indices: dict[int, dict[int, int]] = {}
        self._pending_input_advances: dict[int, int] = {}
        self._input_advance_guard_until: dict[str, float] = {}
        self._formation_by_path_id: dict[int, _Formation] = {}
        self._loaded_mission_plan_id: int | None = None
        self._tracking: dict[str, _Tracking] = {}
        self._previews: dict[str, _Preview] = {}
        self._tracking_target_owner: dict[int, str] = {}
        self._tracking_overrides: dict[str, dict] = {}
        self._tracking_override_seq = 0
        self._line_axis: dict[str, tuple[float, float, float]] = {}
        self._detection_history: dict[str, dict] = {}
        self._footprints: dict = {}
        self._bounds: dict = {}
        self._terrain_floor_m = TERRAIN_FLOOR_M
        self._terrain_los_cache: dict = {}
        self._threat_pair_state: dict = {}
        self._threat_los_cache: dict = {}
        self._last_enemy_fire: dict[int, float] = {}
        self._last_vehicle_fire: dict[str, float] = {}
        self._friendly_attack_attempts: dict[tuple[str, int], int] = {}
        self._projectiles: list[_Projectile] = []
        self._attack_orders: dict[str, WaypointTarget] = {}
        self._attack_los_blocks: dict[str, int] = {}
        self._forced: dict[str, dict] = {}
        self._rtb_coordinate: tuple[float, float, float] | None = None
        self._inserted_waypoints: dict[int, WaypointTarget] = {}
        self._attack_holds: dict[str, dict] = {}
        self._weapons: dict[str, dict[str, int]] = {}
        self._on_mission_pulse: dict[str, float] = {}
        self._filming_pulse: dict[str, float] = {}
        self._target_id_map_0402: dict[int, int] = {}
        self._target_id_seq_0402 = FIRST_REPORT_TARGET_ID
        self._target_watcher_0402: dict[int, int] = {}
        self._discovered_raw_target_ids: set[int] = set()
        self._reported_0402_list: set[tuple[int, int]] = set()
        self._reported_0402_destroyed: set[int] = set()
        self._target_snapshot_0402: dict[int, dict] = {}
        self._last_0402_sim_time: float | None = None
        self._destroyed_raw_target_ids: set[int] = set()
        self._destroyed_report_target_ids: set[int] = set()
        self._info: dict[str, dict] = {}
        self._info_context_cache: dict | None = None

    def _build(self) -> None:
        payload, name, targets = copy.deepcopy(self._source)
        self._reset_state()
        self.name = name
        self._load_plan(payload)
        self._add_targets(targets)

    # ---------------------------------------------------------------- terrain

    def _set_geo(self, geo: GeoConverter) -> None:
        """The plan's local frame, and _height_xy(x, y) in it: the ground height under local
        (x, y), 0 m where the ground has no value (DSS_KU). Bound once here because lines of sight
        and camera rays ask for thousands of heights a step."""
        self.geo = geo
        ground = self.ground
        if ground is None:
            self._height_xy = _no_ground
            return
        ref_lat, ref_lon = geo.ref_lat, geo.ref_lon
        m_per_deg_lat, m_per_deg_lon = geo.m_per_deg_lat, geo.m_per_deg_lon
        isfinite = math.isfinite
        run = self

        def height_xy(x: float, y: float) -> float:
            value = ground(ref_lat + y / m_per_deg_lat, ref_lon + x / m_per_deg_lon)
            if value is None:
                return 0.0
            value = float(value)
            if not isfinite(value):
                return 0.0
            if value < run._terrain_floor_m:
                run._terrain_floor_m = value - 1.0
            return value

        self._height_xy = height_xy

    def _ground_latlon(self, lat: float, lon: float) -> float:
        if self.ground is None:
            return 0.0
        value = self.ground(float(lat), float(lon))
        try:
            value = float(value)
        except (TypeError, ValueError):
            return 0.0
        return value if math.isfinite(value) else 0.0

    # ---------------------------------------------------------------- loading

    def _load_plan(self, payload: dict) -> None:
        mission_plan_id = _coerce_int(
            payload.get("missionPlanID") or payload.get("MissionPlanID") or payload.get("missionPlanId"), None
        )
        start_input_mission_id = _coerce_int(
            payload.get("startInputMissionID") or payload.get("start_input_mission_id"), None
        )
        # DSS_KU's RTB went to the first rtbCoordinateList entry of a MissionReferenceInfo (one
        # fixed scenario file); here it is the loaded plan's own reference (0203).
        rtb_list = payload.get("rtbCoordinateList") or payload.get("RTBCoordinateList") or []
        first_rtb = rtb_list[0] if isinstance(rtb_list, list) and rtb_list and isinstance(rtb_list[0], dict) else None
        if first_rtb is not None:
            rtb_lat = _coerce_float(first_rtb.get("latitude"), None)
            rtb_lon = _coerce_float(first_rtb.get("longitude"), None)
            rtb_alt = _coerce_float(first_rtb.get("altitude") or 0.0, None)
            if None not in (rtb_lat, rtb_lon, rtb_alt) and all(math.isfinite(v) for v in (rtb_lat, rtb_lon, rtb_alt)):
                self._rtb_coordinate = (float(rtb_lat), float(rtb_lon), float(rtb_alt))
        flight_paths = payload.get("flightPaths") or payload.get("paths") or payload.get("flightpaths")
        if not isinstance(flight_paths, list):
            raise ValueError("flightPaths list required")
        input_mission_plans = [plan for plan in payload.get("inputMissionPlans") or [] if isinstance(plan, dict)]
        individual_mission_plans = [plan for plan in payload.get("individualMissionPlans") or [] if isinstance(plan, dict)]

        input_meta_by_id: dict[int, dict] = {}
        for plan in sorted(input_mission_plans, key=lambda item: _coerce_float(item.get("timestamp"), 0.0)):
            package_type = _coerce_int(
                _get_ci(plan, "inputMissionPackageType", "InputMissionPackageType", "packageType"), None
            )
            for mission in plan.get("inputMissionList") or []:
                if not isinstance(mission, dict):
                    continue
                input_id = _coerce_int(_get_ci(mission, "inputMissionID", "InputMissionID"), None)
                if input_id is None:
                    continue
                input_meta_by_id[int(input_id)] = {
                    "input_mission_type": _coerce_int(_get_ci(mission, "inputMissionType", "InputMissionType"), None),
                    "region_type": _coerce_int(_get_ci(mission, "regionType", "RegionType"), None),
                    "package_type": package_type,
                }

        path_sep_by_id: dict[int, float] = {}
        mission_meta_by_path: dict[int, dict] = {}
        for entry in individual_mission_plans:
            for im in entry.get("individualMissionList") or []:
                if not isinstance(im, dict):
                    continue
                path_id = _coerce_int(im.get("pathID"), None)
                info = im.get("individualMissionInfo") or {}
                info = info if isinstance(info, dict) else {}
                rel = im.get("relatedMission") or im.get("RelatedMission") or {}
                input_id = _coerce_int(
                    _get_ci(rel, "inputMissionID", "InputMissionID") or _get_ci(im, "inputMissionID", "InputMissionID"), None
                )
                sep_m = _coerce_float(info.get("SEP"), None)
                if path_id is not None and sep_m is not None and sep_m > 0.0:
                    path_sep_by_id[int(path_id)] = float(sep_m)
                if path_id is not None:
                    input_meta = input_meta_by_id.get(int(input_id), {}) if input_id is not None else {}
                    mission_meta_by_path[int(path_id)] = {
                        "input_mission_id": input_id,
                        "input_mission_type": input_meta.get("input_mission_type"),
                        "region_type": input_meta.get("region_type"),
                        "package_type": input_meta.get("package_type"),
                        "individual_mission_id": _coerce_int(_get_ci(im, "individualMissionID", "IndividualMissionID"), None),
                        "individual_mission_type": _coerce_int(
                            _get_ci(info, "individualMissionType", "IndividualMissionType"), None
                        ),
                        "pattern_type": _coerce_int(_get_ci(info, "patternType", "PatternType"), None),
                        "complete_loiter_after_assignment": is_post_attack_assignment_hold(im),
                        **boundary_guard_contract(im, info, rel),
                        **donut_loop_contract(im, info),
                    }

        def path_data(entry: dict) -> dict | None:
            data = entry.get("data") if isinstance(entry.get("data"), dict) else entry
            return data if isinstance(data, dict) else None

        formation_leader_waypoints: dict[int, list] = {}
        for entry in flight_paths:
            if not isinstance(entry, dict) or path_data(entry) is None:
                continue
            data = path_data(entry)
            aircraft_id = _coerce_int(data.get("aircraftID") or data.get("AircraftID") or entry.get("aircraftID"), -1)
            spec = _parse_formation_spec(data, aircraft_id)
            if spec is None or not spec.is_leader:
                continue
            waypoints_raw = extract_waypoints(data)
            if waypoints_raw:
                formation_leader_waypoints[int(spec.leader_id)] = list(waypoints_raw)

        flight_by_path: dict[int, dict] = {}
        flight_by_aircraft: dict[int, list[int]] = {}
        formation_by_path_id: dict[int, _Formation] = {}
        initial_paths: list[tuple[int, list]] = []
        all_lonlats: list[tuple[float, float]] = []
        for entry in flight_paths:
            if not isinstance(entry, dict) or path_data(entry) is None:
                continue
            data = path_data(entry)
            aircraft_id = _coerce_int(data.get("aircraftID") or data.get("AircraftID") or entry.get("aircraftID"), -1)
            path_id = _coerce_int(data.get("pathID") or data.get("PathID") or entry.get("pathID"), None)
            spec = _parse_formation_spec(data, aircraft_id)
            if spec is not None and path_id is not None:
                formation_by_path_id[int(path_id)] = spec
            waypoints_raw = extract_waypoints(data)
            if not waypoints_raw and spec is not None and not spec.is_leader:
                waypoints_raw = list(formation_leader_waypoints.get(int(spec.leader_id)) or [])
            if not waypoints_raw:
                continue
            if not extract_waypoints(data):
                data = dict(data)
                data["waypointList"] = list(waypoints_raw)
            if path_id is not None:
                flight_by_path[int(path_id)] = data
                if aircraft_id > 0:
                    flight_by_aircraft.setdefault(aircraft_id, []).append(int(path_id))
            meta = mission_meta_by_path.get(int(path_id), {}) if path_id is not None else {}
            lonlats = waypoint_lonlats(data)
            all_lonlats.extend(lonlats)
            segment = (data, meta, boundary_guard_contract(data, meta), path_sep_by_id.get(path_id) if path_id is not None else None, lonlats)
            initial_paths.append((aircraft_id, [segment]))

        seq_by_aircraft: dict[int, list[dict]] = {}
        for entry in individual_mission_plans:
            aircraft_id = _coerce_int(entry.get("aircraftID", 0), 0)
            if not aircraft_id:
                continue
            seq = seq_by_aircraft.setdefault(aircraft_id, [])
            for im in entry.get("individualMissionList") or []:
                if not isinstance(im, dict):
                    continue
                rel = im.get("relatedMission") or im.get("RelatedMission") or {}
                input_id = _coerce_int(
                    _get_ci(rel, "inputMissionID", "InputMissionID") or _get_ci(im, "inputMissionID", "InputMissionID"), None
                )
                if _execution_blocked_for_load(im, input_mission_id=input_id, start_input_mission_id=start_input_mission_id):
                    continue
                path_id = _coerce_int(im.get("pathID"), None)
                if _coerce_bool(im.get("isDone"), False):
                    continue
                if path_id is None:
                    continue
                info = im.get("individualMissionInfo") or {}
                info = info if isinstance(info, dict) else {}
                input_meta = input_meta_by_id.get(int(input_id), {}) if input_id is not None else {}
                seq.append({
                    "input_mission_id": input_id,
                    "path_id": path_id,
                    "individual_mission_id": _coerce_int(im.get("individualMissionID"), None),
                    "input_mission_type": input_meta.get("input_mission_type"),
                    "region_type": input_meta.get("region_type"),
                    "package_type": input_meta.get("package_type"),
                    "individual_mission_type": _coerce_int(_get_ci(info, "individualMissionType", "IndividualMissionType"), None),
                    "pattern_type": _coerce_int(_get_ci(info, "patternType", "PatternType"), None),
                    "complete_loiter_after_assignment": is_post_attack_assignment_hold(im),
                    **boundary_guard_contract(im, info, rel),
                    **donut_loop_contract(im, info),
                })

        input_order: list[int] = []
        if input_mission_plans:
            latest = input_mission_plans[0]
            latest_ts = _coerce_float(latest.get("timestamp") or 0, 0.0)
            for plan in input_mission_plans:
                ts = _coerce_float(plan.get("timestamp") or 0, 0.0)
                if ts >= latest_ts:
                    latest, latest_ts = plan, ts
            for item in latest.get("inputMissionList") or []:
                mid = _coerce_int(item.get("inputMissionID") if isinstance(item, dict) else None, None)
                if mid is not None:
                    input_order.append(mid)
        order_per_aircraft: dict[int, list[int]] = {}
        if not input_order and seq_by_aircraft:
            for seq in seq_by_aircraft.values():
                for entry in seq:
                    mid = entry.get("input_mission_id")
                    if mid is not None and mid not in input_order:
                        input_order.append(mid)
        for aircraft_id, seq in seq_by_aircraft.items():
            order: list[int] = []
            for entry in seq:
                mid = entry.get("input_mission_id")
                if mid is not None and mid not in order:
                    order.append(mid)
            order_per_aircraft[aircraft_id] = order
        if input_order:
            for aircraft_id in list(order_per_aircraft):
                if not order_per_aircraft.get(aircraft_id):
                    order_per_aircraft[aircraft_id] = list(input_order)
            if not order_per_aircraft:
                for aircraft_id in flight_by_aircraft:
                    order_per_aircraft[aircraft_id] = list(input_order)

        # Every aircraft's route: its paths in individual-mission order, held at the end of each
        # input mission but its last (block indices); or, without plans, by pathID prefix.
        routes: list[tuple[int, list, dict[int, int]]] = []
        lonlats_for_geo = all_lonlats
        if seq_by_aircraft:
            ordered_lonlats: list[tuple[float, float]] = []
            for aircraft_id, seq in seq_by_aircraft.items():
                guard_by_path = _resolve_boundary_guard_sequence_contracts(int(aircraft_id), seq, flight_by_path)
                order_list = order_per_aircraft.get(aircraft_id) or []
                last_input = order_list[-1] if order_list else None
                last_path_for_input = {
                    entry["input_mission_id"]: entry["path_id"]
                    for entry in seq
                    if entry.get("input_mission_id") is not None and entry.get("path_id") is not None
                }
                segments = []
                for entry in seq:
                    pid = entry.get("path_id")
                    data = flight_by_path.get(pid) if pid is not None else None
                    if not isinstance(data, dict) or not extract_waypoints(data):
                        continue
                    lonlats = waypoint_lonlats(data)
                    ordered_lonlats.extend(lonlats)
                    mid = entry.get("input_mission_id")
                    blocks_at_end = bool(
                        mid is not None and last_path_for_input.get(mid) == pid and (last_input is None or mid != last_input)
                    )
                    segments.append((data, entry, guard_by_path.get(int(pid), {}), path_sep_by_id.get(int(pid)), lonlats, blocks_at_end))
                routes.append((aircraft_id, segments, {}))
            lonlats_for_geo = ordered_lonlats
        else:
            fallback_sequences: dict[int, list[dict]] = {}
            for raw_pid in flight_by_path:
                prefix = _coerce_int(str(raw_pid)[0], None)
                if prefix is not None and 1 <= prefix <= 6:
                    fallback_sequences.setdefault(prefix, []).append({"path_id": int(raw_pid), **mission_meta_by_path.get(int(raw_pid), {})})
            fallback_guards = {
                aid: _resolve_boundary_guard_sequence_contracts(int(aid), sequence, flight_by_path)
                for aid, sequence in fallback_sequences.items()
            }
            segments_by_aircraft: dict[int, list] = {}
            for pid, data in flight_by_path.items():
                prefix = _coerce_int(str(pid)[0], None)
                if prefix is None or not 1 <= prefix <= 6 or not extract_waypoints(data):
                    continue
                meta = {k: v for k, v in mission_meta_by_path.get(int(pid), {}).items() if str(k).startswith("donut_loop")}
                lonlats = waypoint_lonlats(data)
                all_lonlats.extend(lonlats)
                segments_by_aircraft.setdefault(prefix, []).append(
                    (data, meta, fallback_guards.get(prefix, {}).get(int(pid), {}), path_sep_by_id.get(int(pid)), lonlats, False)
                )
            routes = [(aid, segments, {}) for aid, segments in segments_by_aircraft.items()]
            lonlats_for_geo = all_lonlats

        if not lonlats_for_geo:
            raise ValueError("waypoints missing coordinates")
        self._set_geo(GeoConverter(
            sum(lon for lon, _ in lonlats_for_geo) / len(lonlats_for_geo),
            sum(lat for _, lat in lonlats_for_geo) / len(lonlats_for_geo),
        ))
        paths = self._route_targets(routes)
        if not paths and seq_by_aircraft:
            # The planner's sequences gave nothing executable: DSS_KU then runs each FlightPath.
            self._set_geo(GeoConverter(
                sum(lon for lon, _ in all_lonlats) / len(all_lonlats), sum(lat for _, lat in all_lonlats) / len(all_lonlats)
            ))
            paths = self._route_targets([(aid, [(*segment, False) for segment in segments], {}) for aid, segments in initial_paths])
            seq_by_aircraft = {}
        if not paths:
            raise ValueError("no valid flight paths")

        if seq_by_aircraft:
            self.input_mission_order_by_aircraft = order_per_aircraft
            self.current_input_mission_idx_by_aircraft = {aid: 0 for aid in order_per_aircraft}
            self._block_indices = {aid: dict(blocks) for aid, _label, _airframe, _targets, blocks, _first in paths}
        self._input_order = list(input_order)
        self._formation_by_path_id = formation_by_path_id
        self._loaded_mission_plan_id = mission_plan_id
        self._build_vehicles(paths)
        if seq_by_aircraft:
            for simv in self.vehicles.values():
                self._sync_current_input_idx_to_controller_target(simv)
        overrides: dict[str, dict] = {}
        for aircraft_id, label, _airframe, targets, _blocks, _first in paths:
            if aircraft_id < 4:
                continue
            for target in targets:
                if target.is_done:
                    continue
                override = _tracking_override(target.filming, target.loiter)
                if override:
                    override.update(
                        {"mission_plan_id": mission_plan_id, "individual_mission_id": target.individual_mission_id, "path_id": target.path_id}
                    )
                    overrides[label] = override
        if overrides:
            self._tracking_override_seq += 1
            self._tracking_overrides = {label: {**override, "seq": self._tracking_override_seq} for label, override in overrides.items()}

    def _route_targets(self, routes: list) -> list:
        """(aircraft, label, airframe, targets, block indices, first waypoint lat/lon) per route."""
        paths = []
        for aircraft_id, segments, _blocks in routes:
            airframe = _airframe_type(int(aircraft_id))
            combined: list[WaypointTarget] = []
            blocks: dict[int, int] = {}
            first: tuple[float, float] | None = None
            for data, meta, guard, sep_m, lonlats, blocks_at_end in segments:
                start_idx = len(combined)
                combined.extend(
                    targets_from_flight_path(
                        data, self.geo, airframe=airframe, ground=self.ground, sep_m=sep_m, mission_meta=meta, guard_contract=guard
                    )
                )
                if first is None and lonlats:
                    first = lonlats[0]
                end_idx = len(combined) - 1
                if blocks_at_end and end_idx >= start_idx:
                    blocks[end_idx] = meta.get("input_mission_id")
            if not is_executable_route(combined):
                continue
            paths.append((int(aircraft_id), _agent_label(int(aircraft_id)), airframe, combined, blocks, first))
        return paths

    def _build_vehicles(self, paths: list) -> None:
        geo = self.geo
        vehicles: dict[str, _Vehicle] = {}
        for aircraft_id, label, airframe, targets, blocks, first in paths:
            spawn = None
            if first is not None:
                lon, lat = first
                altitude = float(targets[0].pos[2])
                if not altitude > 0.0:
                    altitude = self._ground_latlon(lat, lon) + SPAWN_HEIGHT_ABOVE_GROUND_M.get(int(aircraft_id), 0.0)
                x, y = geo.lonlat_to_xy(lon, lat)
                spawn = (x, y, altitude)
            if airframe == "lah":
                vehicle = LAH(LAHParams())
                controller = LAHGuidance(
                    vehicle, targets, speed_target=LAH_SPEED_TARGET_MPS, pos_tol=POS_TOL_M, name=label,
                    ground_clearance=LAH_GROUND_CLEARANCE_M, allow_hover=True, hold_on_complete=False, geo=geo,
                )
                self._weapons[label] = dict(LAH_WEAPON_INVENTORY)
            else:
                vehicle = UAV(parameters.load_uav_params(int(aircraft_id)))
                controller = WaypointGuidance(
                    vehicle, targets, gains=parameters.uav_guidance_gains(GAIN_TIME_SCALE), speed_target=UAV_SPEED_TARGET_MPS,
                    pos_tol=POS_TOL_M, name=label, ground_clearance=UAV_GROUND_CLEARANCE_M, allow_hover=False,
                    hold_on_complete=True, geo=geo,
                )
            place_at_route_start(controller, spawn=spawn)
            if blocks:
                controller.set_block_indices(blocks)
            camera = CameraTask(OperationContext(geo, self.ground))
            vehicles[label] = _Vehicle(label, int(aircraft_id), airframe, vehicle, controller, camera)
        self.vehicles = vehicles
        for simv in self.vehicles.values():
            self._update_filming_target(simv, 0.0)

    def _add_targets(self, items: list) -> None:
        """Ground targets from TargetInfo entries (location) or targetInfo.json rows (coordinate)."""
        rows_by_id: dict[int, list[dict]] = {}
        next_id = 1 + max([_coerce_int(item.get("targetID"), 0) or 0 for item in items] + [0])
        for item in items:
            target_id = _coerce_int(item.get("targetID"), 0) or 0
            if target_id <= 0:
                target_id, next_id = next_id, next_id + 1
            rows_by_id.setdefault(int(target_id), []).append(item)
        counts: dict[int, int] = {}
        for target_id, rows in rows_by_id.items():
            first = rows[0]
            location = first.get("location") or first.get("coordinate") or first.get("Coordinate")
            if not isinstance(location, dict) and "lat" in first:
                location = {"latitude": first.get("lat"), "longitude": first.get("lon", first.get("lng")), "altitude": first.get("alt")}
            if not isinstance(location, dict):
                continue
            lat = _coerce_float(location.get("latitude", location.get("Latitude")), None)
            lon = _coerce_float(location.get("longitude", location.get("Longitude")), None)
            if lat is None or lon is None or not (math.isfinite(lat) and math.isfinite(lon)):
                continue
            altitude = _coerce_float(location.get("altitude", location.get("Altitude")), 0.0) or 0.0
            type_id = _coerce_int(first.get("targetType", first.get("type")), 0)
            if type_id not in TARGET_TYPE_CONFIG:
                continue
            counts[type_id] = counts.get(type_id, 0) + 1
            x, y = self.geo.lonlat_to_xy(lon, lat)
            target = build_ground_target(
                type_id, target_id=target_id, x=x, y=y, z=altitude, rng=self._rng, geo=self.geo, ground=self.ground,
                name=f"{TARGET_TYPES[type_id]}_{counts[type_id]}",
            )
            self.targets.append(target)
            self._target_id_map_0402[target_id] = target_id
            info_rows = [row for row in rows if "location" not in row and isinstance(row.get("coordinate", row.get("Coordinate")), dict)]
            for index, row in enumerate(info_rows):
                watcher = _coerce_int(row.get("watcherID"), None)
                key = f"{target_id}-{watcher}" if watcher is not None else (str(target_id) if index == 0 else f"{target_id}#{index}")
                self._info[key] = copy.deepcopy(row)
            if info_rows and all(_coerce_bool(row.get("isDestroyed"), False) for row in info_rows):
                target.alive = False
                if target.threat is not None:
                    target.threat.reset()
                self._destroyed_raw_target_ids.add(target_id)
                self._destroyed_report_target_ids.add(target_id)
        self._info_context_cache = None
        if self._target_id_map_0402:
            self._target_id_seq_0402 = max(FIRST_REPORT_TARGET_ID, max(self._target_id_map_0402) + 1)

    # ---------------------------------------------------------------- input missions

    def _current_input_mission_id_for(self, aircraft_id: int) -> int | None:
        order = self.input_mission_order_by_aircraft.get(aircraft_id) or []
        idx = self.current_input_mission_idx_by_aircraft.get(aircraft_id, 0)
        return order[idx] if 0 <= idx < len(order) else None

    def _next_input_mission_id_for(self, aircraft_id: int) -> int | None:
        order = self.input_mission_order_by_aircraft.get(aircraft_id) or []
        idx = self.current_input_mission_idx_by_aircraft.get(aircraft_id, 0) + 1
        return order[idx] if 0 <= idx < len(order) else None

    def _set_current_input_idx_for_id(self, aircraft_id: int, input_id: int | None) -> bool:
        if input_id is None:
            return False
        for idx, mid in enumerate(self.input_mission_order_by_aircraft.get(int(aircraft_id)) or []):
            if int(mid) == int(input_id):
                self.current_input_mission_idx_by_aircraft[int(aircraft_id)] = idx
                return True
        return False

    def _sync_current_input_idx_to_controller_target(self, simv: _Vehicle) -> bool:
        target = simv.controller.current_target()
        return self._set_current_input_idx_for_id(simv.aircraft_id, _coerce_int(getattr(target, "input_mission_id", None), None))

    def _advance_current_input_idx_from_id(self, aircraft_id: int, input_id: int | None) -> None:
        order = self.input_mission_order_by_aircraft.get(int(aircraft_id)) or []
        if input_id is None or not order:
            return
        for idx, mid in enumerate(order):
            if int(mid) == int(input_id):
                self.current_input_mission_idx_by_aircraft[int(aircraft_id)] = min(idx + 1, len(order) - 1)
                return

    def _block_end_index(self, simv: _Vehicle, input_id: int | None) -> int | None:
        if input_id is None:
            return None
        for idx, mid in (self._block_indices.get(simv.aircraft_id) or {}).items():
            if mid is not None and int(mid) == int(input_id):
                return int(idx)
        return None

    def _blocked_input_has_next_target(self, simv: _Vehicle, input_id: int | None) -> bool:
        end_idx = self._block_end_index(simv, input_id)
        targets = getattr(simv.controller, "targets", None)
        return end_idx is not None and isinstance(targets, list) and end_idx + 1 < len(targets)

    def _resolve_input_mission_targets(self, aircraft_id: int | None) -> list[int]:
        targets = [aircraft_id] if aircraft_id is not None else sorted(self.input_mission_order_by_aircraft)
        if aircraft_id is not None and _airframe_type(int(aircraft_id)) == "uav":
            # The manned package moves on with the UAV input mission.
            targets.extend(aid for aid in MANNED_AIRCRAFT if aid in self.input_mission_order_by_aircraft)
        return sorted({int(t) for t in targets if t is not None})

    def _arm_input_advance_guard(self, aircraft_id: int) -> None:
        label = _agent_label(int(aircraft_id))
        until = float(self.sim_time) + INPUT_ADVANCE_GUARD_S
        previous = self._input_advance_guard_until.get(label)
        if previous is None or previous < until:
            self._input_advance_guard_until[label] = until

    def _commit_passed_input_mission_boundary(self, simv: _Vehicle, cur_id: int) -> bool:
        end_idx = self._block_end_index(simv, cur_id)
        if end_idx is None:
            return False
        curr_idx = simv.controller.curr_idx
        current = simv.controller.current_target()
        target_input_id = _coerce_int(getattr(current, "input_mission_id", None), None)
        if target_input_id is not None and int(target_input_id) != int(cur_id):
            return True
        if bool(simv.controller.finished) and int(curr_idx) >= end_idx:
            return True
        return int(curr_idx) > end_idx

    def _skip_to_next_input_mission(self, simv: _Vehicle, cur_id: int) -> bool:
        end_idx = self._block_end_index(simv, cur_id)
        ctrl = simv.controller
        targets = ctrl.targets
        if end_idx is None or not targets:
            return False
        next_idx = min(end_idx + 1, len(targets) - 1)
        if next_idx <= int(ctrl.curr_idx):
            return False
        ctrl.blocked = False
        ctrl.blocked_input_id = None
        ctrl._blocked_idx = None
        ctrl.is_loitering = False
        ctrl.is_hovering = False
        ctrl.force_hover = False
        ctrl.loiter_timer = 0.0
        ctrl.hover_timer = 0.0
        ctrl.curr_idx = next_idx
        ctrl._skip_done_targets()
        ctrl.finished = False
        ctrl.yaw_int = 0.0
        ctrl.alt_int = 0.0
        ctrl.speed_int = 0.0
        ctrl.just_advanced = True
        ctrl.advance_reason = "skip"
        return True

    def _advance_input_mission_for_aircraft(self, aid: int, *, allow_queue: bool) -> bool:
        cur_id = self._current_input_mission_id_for(aid)
        simv = self.vehicles.get(_agent_label(aid))
        if simv is None:
            self._pending_input_advances.pop(int(aid), None)
            self._input_advance_guard_until.pop(_agent_label(aid), None)
            return False
        forced = self._forced.get(simv.label)
        if forced and forced.get("block_mission"):
            return False
        ap = simv.controller
        blocked_id = _coerce_int(getattr(ap, "blocked_input_id", None), None)
        if blocked_id is not None and cur_id != blocked_id and self._blocked_input_has_next_target(simv, blocked_id):
            cur_id = int(blocked_id)
            self._set_current_input_idx_for_id(aid, cur_id)
        if cur_id is None:
            self._pending_input_advances.pop(int(aid), None)
            self._input_advance_guard_until.pop(_agent_label(aid), None)
            return False
        has_next_by_order = self._next_input_mission_id_for(aid) is not None
        has_next_by_block = blocked_id is not None and int(blocked_id) == int(cur_id) and self._blocked_input_has_next_target(simv, cur_id)
        if not has_next_by_order and not has_next_by_block:
            self._pending_input_advances.pop(int(aid), None)
            self._input_advance_guard_until.pop(_agent_label(aid), None)
            return False
        if getattr(ap, "blocked_input_id", None) != cur_id:
            if self._commit_passed_input_mission_boundary(simv, cur_id) or (
                simv.airframe == "lah" and self._skip_to_next_input_mission(simv, cur_id)
            ):
                self._advance_current_input_idx_from_id(aid, cur_id)
                self._pending_input_advances.pop(int(aid), None)
                self._arm_input_advance_guard(aid)
                return True
            if allow_queue:
                self._pending_input_advances[int(aid)] = int(cur_id)
            return False
        if not ap.release_block():
            if allow_queue:
                self._pending_input_advances[int(aid)] = int(cur_id)
            return False
        self._advance_current_input_idx_from_id(aid, cur_id)
        self._pending_input_advances.pop(int(aid), None)
        self._arm_input_advance_guard(aid)
        return True

    def _apply_pending_input_advances(self) -> int:
        advanced = 0
        for aid, expected in list(self._pending_input_advances.items()):
            current = self._current_input_mission_id_for(int(aid))
            if current is None or int(current) != int(expected):
                simv = self.vehicles.get(_agent_label(int(aid)))
                blocked_id = _coerce_int(getattr(simv.controller, "blocked_input_id", None), None) if simv else None
                if blocked_id is not None and int(blocked_id) == int(expected):
                    if self._advance_input_mission_for_aircraft(int(aid), allow_queue=False):
                        advanced += 1
                        continue
                self._pending_input_advances.pop(int(aid), None)
                self._input_advance_guard_until.pop(_agent_label(int(aid)), None)
                continue
            if self._advance_input_mission_for_aircraft(int(aid), allow_queue=False):
                advanced += 1
        return advanced

    def advance_input_mission(self, aircraft_id: int | None = None) -> int:
        advanced = 0
        for aid in self._resolve_input_mission_targets(aircraft_id):
            if self._current_input_mission_id_for(aid) is not None and self._next_input_mission_id_for(aid) is not None:
                self._arm_input_advance_guard(aid)
            if self._advance_input_mission_for_aircraft(aid, allow_queue=True):
                advanced += 1
        return advanced

    def _route_controller(self, simv: _Vehicle) -> Any:
        tracking = self._tracking.get(simv.label)
        return tracking.saved_controller if tracking is not None else simv.controller

    def _aircraft_done(self, simv: _Vehicle) -> bool:
        forced = self._forced.get(simv.label)
        if forced is not None and forced.get("type") == "hold":
            return False  # a forced hold hands the aircraft back to its mission when it ends
        return (not simv.alive) or bool(self._route_controller(simv).finished)

    def _input_position(self, mission_id: int) -> int:
        try:
            return self._input_order.index(mission_id)
        except ValueError:
            return len(self._input_order)

    def _run_input_mission(self) -> int | None:
        """The input mission the run is on: the earliest one an aircraft is still flying."""
        active, every = [], []
        for simv in self.vehicles.values():
            current = self._current_input_mission_id_for(simv.aircraft_id)
            if current is None:
                continue
            every.append(current)
            if not self._aircraft_done(simv):
                active.append(current)
        if active:
            return min(active, key=self._input_position)
        return max(every, key=self._input_position) if every else None

    def _sync_input_missions_forward(self) -> None:
        """An aircraft is on the input mission its route has reached. A route can pass a mission's
        end without holding there (a tracking that ends on the mission's last waypoint advances
        past it, DSS_KU _stop_tracking); the aircraft's mission then moves on with it. DSS_KU set
        it right only at the next 0803. Never moves back."""
        for simv in self.vehicles.values():
            aid = simv.aircraft_id
            order = self.input_mission_order_by_aircraft.get(aid)
            if not order:
                continue
            ctrl = self._route_controller(simv)
            if ctrl.blocked:
                reached = _coerce_int(ctrl.blocked_input_id, None)
            else:
                target = ctrl.current_target()
                reached = _coerce_int(getattr(target, "input_mission_id", None), None) if target is not None else None
            if reached is None or reached not in order:
                continue
            index = order.index(reached)
            if index > self.current_input_mission_idx_by_aircraft.get(aid, 0):
                self.current_input_mission_idx_by_aircraft[aid] = index
                self._pending_input_advances.pop(aid, None)

    def _advance_run_mission(self) -> int:
        mission = self._run_input_mission()
        if mission is None:
            return 0
        advanced = 0
        for aid in sorted(self.input_mission_order_by_aircraft):
            if self._current_input_mission_id_for(aid) != mission:
                continue
            if self._next_input_mission_id_for(aid) is not None:
                self._arm_input_advance_guard(aid)
            if self._advance_input_mission_for_aircraft(aid, allow_queue=True):
                advanced += 1
        return advanced

    def _mission_holders(self, mission: int) -> list[_Vehicle]:
        """The aircraft still flying the input mission: not done, and on it."""
        return [
            simv for simv in self.vehicles.values()
            if not self._aircraft_done(simv) and self._current_input_mission_id_for(simv.aircraft_id) == mission
        ]

    def _held_at_end(self, simv: _Vehicle, mission: int) -> bool:
        ctrl = self._route_controller(simv)
        return bool(ctrl.blocked and _coerce_int(ctrl.blocked_input_id, None) == mission)

    def _mission_complete(self) -> bool:
        """Every aircraft still on the run's input mission holds at its end (true once all are done)."""
        mission = self._run_input_mission()
        if mission is None:
            return False
        return all(self._held_at_end(simv, mission) for simv in self._mission_holders(mission))

    def _auto_advance(self) -> None:
        """Move on once every aircraft still on the run's input mission is held at its end."""
        mission = self._run_input_mission()
        if mission is None:
            return
        holders = self._mission_holders(mission)
        if holders and all(self._held_at_end(simv, mission) for simv in holders):
            self._advance_run_mission()

    # ---------------------------------------------------------------- the step

    def _step_once(self, dt: float) -> None:
        self._terrain_los_cache.clear()
        for simv in self.vehicles.values():
            if not simv.alive:
                continue
            if simv.airframe == "uav":
                self._sync_type4_donut_capture_barrier(simv)
            if self._apply_forced_state(simv):
                simv.controller.update(dt)
                self._update_filming_target(simv, dt)
                if not getattr(simv.controller, "updates_vehicle_state_directly", False):
                    simv.vehicle.step(dt)
                continue
            spec = self._active_formation_spec(simv)
            if spec is not None and not spec.is_leader:
                self._sync_formation_follower_to_leader(simv)
                self._update_filming_target(simv, dt)
                continue
            self._update_tracking(simv, dt)
            if simv.airframe == "lah":
                command = self._current_attack_command(simv)
                wp = command.get("wp") if command else None
                if isinstance(wp, WaypointTarget):
                    self._ensure_attack_hold(simv, wp)
            prev_target = simv.controller.current_target() if simv.airframe == "uav" else None
            simv.controller.update(dt)
            if simv.airframe == "uav":
                ctrl = simv.controller
                if ctrl.just_advanced and ctrl.advance_reason == "boundary_guard_loop":
                    simv.camera.line_search_state = None
                if ctrl.just_advanced and ctrl.advance_reason == "loiter":
                    self._on_mission_pulse[simv.label] = float(self.sim_time) + max(0.25, dt)
                if ctrl.just_advanced and self._target_filming_complete_for_pulse(simv, prev_target):
                    self._filming_pulse[simv.label] = float(self.sim_time) + max(0.25, dt)
            else:
                wp = simv.controller.current_target()
                attack = getattr(wp, "attack", None) if wp is not None else None
                if isinstance(attack, dict):
                    target_id = _coerce_int(attack.get("targetID") or attack.get("TargetID") or attack.get("targetId"), 0)
                    if target_id > 0 and self._at_attack_popup_position(simv, wp):
                        self._ensure_attack_hold(simv, wp)
                        vehicle = simv.vehicle
                        vehicle.s.u = 0.0
                        vehicle.hover_mode = True
                        vehicle.cmd_vertical_speed = 0.0
                        vehicle.cmd_throttle = 0.0
                        vehicle.cmd_yaw_rate = 0.0
                        vehicle.cmd_pitch_rate = 0.0
                        vehicle.cmd_roll_rate = 0.0
            self._update_filming_target(simv, dt)
            if not getattr(simv.controller, "updates_vehicle_state_directly", False):
                simv.vehicle.step(dt)
        for target in self.targets:
            step_ground_target(target, dt, geo=self.geo, ground=self.ground)
        self._evaluate_vehicle_attacks(dt)
        self._evaluate_threats(dt)
        self._step_projectiles(dt)
        self._apply_pending_input_advances()
        self._sync_input_missions_forward()

    def _sync_type4_donut_capture_barrier(self, simv: _Vehicle) -> bool:
        """A Type-4 carrier stays current until its lineSearch has swept its last coordinate."""
        controller = simv.controller
        target = controller.current_target()
        filming = getattr(target, "filming", None) if target is not None else None
        is_donut_scan = bool(
            target is not None
            and bool(getattr(target, "donut_loop", False))
            and isinstance(filming, dict)
            and filming_operation_mode(filming) == 2
            and isinstance(filming.get("lineSearch"), dict)
            and bool(filming["lineSearch"].get("coordinateList"))
        )
        blocked = False
        if is_donut_scan:
            state = simv.camera.line_search_state
            blocked = not (isinstance(state, dict) and state.get("wp_id") == target.wp_id and state.get("complete") is True)
        controller.sensor_advance_blocked = bool(blocked)
        return bool(blocked)

    def _line_search_complete(self, simv: _Vehicle) -> bool:
        state = simv.camera.line_search_state
        if not isinstance(state, dict):
            return False
        if bool(state.get("complete")):
            return True
        segments = state.get("segments") or []
        if not segments:
            return False
        return int(state.get("seg_idx", 0)) >= len(segments) - 1 and float(state.get("seg_t", 0.0)) >= 1.0 - 1e-6

    def _target_filming_complete_for_pulse(self, simv: _Vehicle, target: Any) -> bool:
        filming = getattr(target, "filming", None) if target is not None else None
        if not has_active_filming(filming) or _is_direct_nadir_filming(filming):
            return False
        if filming_operation_mode(filming) == 2:
            return self._line_search_complete(simv)
        return True

    # ---------------------------------------------------------------- formation

    def _active_formation_spec(self, simv: _Vehicle) -> _Formation | None:
        target = simv.controller.current_target()
        spec = None
        if target is not None:
            path_id = _coerce_int(getattr(target, "path_id", None), None)
            if path_id is not None:
                spec = self._formation_by_path_id.get(int(path_id))
        simv.formation = spec
        return spec

    def _formation_segment_indices(self, controller: Any, *, input_id: int | None, path_id: int | None) -> list[int]:
        targets = controller.targets
        if input_id is not None:
            indices = [i for i, t in enumerate(targets) if _coerce_int(t.input_mission_id, None) == int(input_id)]
            if indices:
                return indices
        if path_id is not None:
            return [i for i, t in enumerate(targets) if _coerce_int(t.path_id, None) == int(path_id)]
        return []

    def _sync_formation_follower_to_leader(self, simv: _Vehicle) -> bool:
        spec = self._active_formation_spec(simv)
        if spec is None or spec.is_leader:
            return False
        leader = self.vehicles.get(_agent_label(int(spec.leader_id)))
        if leader is None or not leader.alive:
            return False
        leader_spec = self._active_formation_spec(leader)
        if leader_spec is None or int(leader_spec.leader_id) != int(spec.leader_id):
            return False
        follower_ctrl, leader_ctrl = simv.controller, leader.controller
        follower_target, leader_target = follower_ctrl.current_target(), leader_ctrl.current_target()
        if follower_target is not None and leader_target is not None:
            follower_input = _coerce_int(follower_target.input_mission_id, None)
            leader_input = _coerce_int(leader_target.input_mission_id, None)
            common_input = leader_input if leader_input is not None and leader_input == follower_input else None
            leader_indices = self._formation_segment_indices(leader_ctrl, input_id=common_input, path_id=_coerce_int(leader_target.path_id, None))
            follower_indices = self._formation_segment_indices(follower_ctrl, input_id=common_input, path_id=_coerce_int(follower_target.path_id, None))
            if leader_indices and follower_indices:
                leader_offset = max(0, min(len(leader_indices) - 1, int(leader_ctrl.curr_idx) - leader_indices[0]))
                desired_idx = follower_indices[min(leader_offset, len(follower_indices) - 1)]
                if int(follower_ctrl.curr_idx) != int(desired_idx):
                    follower_ctrl.curr_idx = int(desired_idx)
                    follower_ctrl._closest_wp_idx = int(desired_idx)
                    follower_ctrl._closest_wp_dist_xy = float("inf")
                    follower_ctrl.just_advanced = True
                    follower_ctrl.advance_reason = "formation"
                follower_ctrl.finished = bool(leader_ctrl.finished)
                follower_ctrl.blocked = bool(leader_ctrl.blocked)
                follower_ctrl.blocked_input_id = leader_ctrl.blocked_input_id
                follower_ctrl.is_loitering = bool(leader_ctrl.is_loitering)
                follower_ctrl.is_hovering = bool(leader_ctrl.is_hovering)
                follower_ctrl.loiter_timer = float(leader_ctrl.loiter_timer)
                follower_ctrl.hover_timer = float(leader_ctrl.hover_timer)
        ls = leader.vehicle.s
        yaw = math.radians(float(ls.yaw))
        tx = float(ls.x) + (math.cos(yaw) * float(spec.dx)) + (-math.sin(yaw) * float(spec.dy))
        ty = float(ls.y) + (-math.sin(yaw) * float(spec.dx)) + (-math.cos(yaw) * float(spec.dy))
        tz = float(ls.z) + float(spec.dz)
        fs = simv.vehicle.s
        fs.x, fs.y, fs.z = float(tx), float(ty), float(tz)
        for attr in ("yaw", "pitch", "roll", "u", "p", "q", "r"):
            setattr(fs, attr, float(getattr(ls, attr)))
        for attr in ("cmd_yaw_rate", "cmd_pitch_rate", "cmd_roll_rate", "cmd_throttle"):
            setattr(simv.vehicle, attr, float(getattr(leader.vehicle, attr, 0.0)))
        target = simv.controller.current_target()
        if target is not None:
            target.pos = (float(tx), float(ty), float(tz))
        if simv.controller.is_loitering:
            simv.controller.loiter_center = (float(tx), float(ty), float(tz))
        return True

    # ---------------------------------------------------------------- camera

    def _default_target(self, simv: _Vehicle) -> tuple[float, float, float]:
        s = simv.vehicle.s
        return (float(s.x), float(s.y), float(self._height_xy(s.x, s.y)))

    def _update_filming_target(self, simv: _Vehicle, dt: float) -> None:
        label = simv.label
        camera = simv.camera
        tracking = self._tracking.get(label)
        if tracking is not None and tracking.target.alive:
            target = tracking.target
            camera.line_search_state = None
            camera.filming = tracking.filming_prop
            camera.wp_id = tracking.saved_wp_id
            camera.max_sep_m = None
            camera.target = (float(target.x), float(target.y), float(target.z))
            camera.mode_applied = False
            camera.step_debug = None
            self._line_axis.pop(label, None)
            return
        camera.update(simv.vehicle, simv.controller, dt)
        if not camera.mode_applied:
            self._line_axis.pop(label, None)
            return
        camera.target = _camera_response_target(simv.vehicle.s, camera.target)
        if filming_operation_mode(camera.filming) == 2:
            self._update_line_axis(label, self._line_search_debug_axis(simv, camera.step_debug), dt)
        else:
            self._line_axis.pop(label, None)
        if tracking is not None:
            target = tracking.target
            altitude = max(float(simv.vehicle.s.z), float(target.z) + TRACK_ALT_BUFFER_M)
            camera.target = (float(target.x), float(target.y), float(altitude))
            if tracking.filming_prop is not None:
                camera.filming = tracking.filming_prop

    def _body_right_axis(self, simv: _Vehicle) -> tuple[float, float, float]:
        yaw = math.radians(float(simv.vehicle.s.yaw))
        return (-math.sin(yaw), -math.cos(yaw), 0.0)

    def _line_search_debug_axis(self, simv: _Vehicle, debug: Any) -> tuple[float, float, float] | None:
        if not isinstance(debug, dict):
            return None
        seg_t = _coerce_float(debug.get("segmentT", 0.5), 0.5)
        seg_t = max(0.0, min(1.0, seg_t))
        axis = self._body_right_axis(simv)
        angle = math.radians((0.5 - seg_t) * 2.0 * FOOTPRINT_LINE_AXIS_MAX_BIAS_DEG)
        c, s = math.cos(angle), math.sin(angle)
        return ((axis[0] * c) - (axis[1] * s), (axis[0] * s) + (axis[1] * c), 0.0)

    def _update_line_axis(self, label: str, target_axis, dt: float) -> None:
        if target_axis is None:
            self._line_axis.pop(label, None)
            return
        previous = self._line_axis.get(label)
        if previous is None or float(dt or 0.0) <= 0.0:
            self._line_axis[label] = target_axis
            return
        prev_ang = math.atan2(float(previous[1]), float(previous[0]))
        target_ang = math.atan2(float(target_axis[1]), float(target_axis[0]))
        delta = ((target_ang - prev_ang + math.pi) % (math.pi * 2.0)) - math.pi
        max_delta = math.radians(FOOTPRINT_LINE_AXIS_RATE_DPS) * max(0.0, float(dt or 0.0))
        new_ang = target_ang if max_delta <= 0.0 or abs(delta) <= max_delta else prev_ang + math.copysign(max_delta, delta)
        self._line_axis[label] = (math.cos(new_ang), math.sin(new_ang), 0.0)

    def _line_search_right_axis(self, simv: _Vehicle) -> tuple[float, float, float] | None:
        filming = simv.camera.filming
        if not isinstance(filming, dict):
            return None
        if _coerce_int(filming.get("operationMode") or filming.get("operationalMode") or 0, 0) != 2:
            return None
        axis = self._line_axis.get(simv.label)
        if axis is not None:
            return axis
        return self._line_search_debug_axis(simv, simv.camera.line_search_debug)

    # ------------------------------------------------------- footprint on the terrain

    def _footprint_key(self, simv: _Vehicle, focus, fov_deg: float) -> tuple:
        s = simv.vehicle.s
        preferred = self._line_search_right_axis(simv)
        return (
            (float(s.x), float(s.y), float(s.z)),
            (float(focus[0]), float(focus[1]), float(focus[2])),
            float(fov_deg),
            tuple(float(v) for v in self._body_right_axis(simv)),
            tuple(float(v) for v in preferred) if preferred is not None else None,
        )

    def _footprint(self, key: tuple, *, with_center: bool) -> _Footprint | None:
        """SimulationService._resolve_footprint_projection for one camera pose (cached)."""
        footprint = self._footprints.get(key, _MISSING)
        if footprint is _MISSING:
            if len(self._footprints) > 256:
                self._footprints.clear()
            footprint = self._footprint_boundary(key)
            self._footprints[key] = footprint
        if footprint is None:
            return None
        if with_center and footprint.center_hit is _MISSING:
            footprint.center_hit = self._view_center_hit(key[0], key[1])
        if with_center and footprint.center_hit is None:
            return None
        return footprint

    def _footprint_boundary(self, key: tuple) -> _Footprint | None:
        origin, focus, fov_deg, body_right, preferred_right = key
        if fov_deg <= 0.0:
            return None
        try:
            horizontal_fov, vertical_fov = _fov_components(fov_deg)
            forward, right, up, fwd_len = _camera_axes(origin, focus, fallback_right=body_right, preferred_right=preferred_right)
        except Exception:
            return None
        tan_h = math.tan(math.radians(horizontal_fov) / 2.0)
        tan_v = math.tan(math.radians(vertical_fov) / 2.0)
        boundary, hits = [], {}
        for sensor in FOOTPRINT_BOUNDARY:
            try:
                d = _sensor_direction(forward, right, up, tan_h, tan_v, sensor[0], sensor[1])
            except ValueError:
                hit = None
            else:
                initial_t = float(fwd_len / max(1e-3, _dot3(d[0], d[1], d[2], forward[0], forward[1], forward[2])))
                hit = _intersect_ray(self._height_xy, origin[0], origin[1], origin[2], d[0], d[1], d[2], initial_t, FOOTPRINT_RAY_STEP_M)
            if hit is None:
                if sensor in FOOTPRINT_CORNERS:
                    return None
                continue
            hits[sensor] = hit
            boundary.append(hit)
        return _Footprint(corners=[hits[corner] for corner in FOOTPRINT_CORNERS], boundary=boundary)

    def _view_center_hit(self, origin, focus):
        try:
            forward, _right, _up, fwd_len = _camera_axes(origin, focus)
        except ValueError:
            return None
        hit = _intersect_ray(self._height_xy, origin[0], origin[1], origin[2], forward[0], forward[1], forward[2], float(fwd_len), FOOTPRINT_RAY_STEP_M)
        if hit is not None:
            return hit
        return (float(focus[0]), float(focus[1]), float(self._height_xy(focus[0], focus[1])))

    def _footprint_polygon(self, key: tuple | None) -> list[tuple[float, float]] | None:
        if key is None:
            return None
        footprint = self._footprint(key, with_center=False)
        if footprint is None:
            return None
        points = footprint.boundary if len(footprint.boundary) >= 4 else footprint.corners
        return [(float(px), float(py)) for px, py, _pz in points]

    def _footprint_bound(self, key: tuple) -> list | None:
        """A convex region (counter-clockwise) that holds every point the footprint can cover.

        Each boundary hit lies on its ray no further than the ray's descent below the terrain
        floor (or the 50 km march limit), so the hull of the camera and those far points holds
        the footprint. None: the camera cannot see the ground.
        """
        bound = self._bounds.get(key, _MISSING)
        if bound is not _MISSING:
            return bound
        if len(self._bounds) > 256:
            self._bounds.clear()
        origin, focus, fov_deg, body_right, preferred_right = key
        bound = None
        try:
            horizontal_fov, vertical_fov = _fov_components(fov_deg)
            forward, right, up, fwd_len = _camera_axes(origin, focus, fallback_right=body_right, preferred_right=preferred_right)
        except Exception:
            forward = None
        if forward is not None and fov_deg > 0.0:
            tan_h = math.tan(math.radians(horizontal_fov) / 2.0)
            tan_v = math.tan(math.radians(vertical_fov) / 2.0)
            ox, oy, oz = origin
            floor = self._terrain_floor_m
            points = [(ox, oy)]
            for sensor in FOOTPRINT_BOUNDARY:
                try:
                    d = _sensor_direction(forward, right, up, tan_h, tan_v, sensor[0], sensor[1])
                except ValueError:
                    continue
                initial_t = float(fwd_len / max(1e-3, _dot3(d[0], d[1], d[2], forward[0], forward[1], forward[2])))
                guess = max(initial_t, FOOTPRINT_RAY_STEP_M)
                reach = FOOTPRINT_MAX_DISTANCE_M
                if d[2] < -1e-9:
                    reach = min(reach, (oz - floor) / -d[2] + max(FOOTPRINT_RAY_STEP_M, guess * 0.25))
                reach = max(guess, reach)
                points.append((ox + d[0] * reach, oy + d[1] * reach))
            bound = _convex_hull_xy(points)
        self._bounds[key] = bound
        return bound

    def _reported_footprint(self, simv: _Vehicle, focus, fov_deg: float) -> _Footprint | None:
        if fov_deg <= 0.0:
            return None
        return self._footprint(self._footprint_key(simv, focus, fov_deg), with_center=True)

    # ---------------------------------------------------------------- detection

    def _camera_detection_keys(self, simv: _Vehicle, fov_deg: float) -> tuple[tuple, tuple | None]:
        """SimulationService._camera_detection_polygons: this step's footprint, and the previous
        step's for the swept hull of a line search (kept as camera poses, projected on demand)."""
        camera = simv.camera
        focus = camera.target if camera.target is not None else self._default_target(simv)
        key = self._footprint_key(simv, focus, fov_deg)
        filming = camera.filming
        operation_mode = filming_operation_mode(filming)
        signature = (camera.wp_id, int(operation_mode), id(filming) if isinstance(filming, dict) else None)
        step = int(self.step_count)
        previous = self._detection_history.get(simv.label)
        previous_key = None
        if operation_mode == 2 and isinstance(previous, dict) and previous.get("signature") == signature:
            if previous.get("step") == step:
                previous_key = previous.get("previous")
            elif previous.get("step") == step - 1:
                previous_key = previous.get("current")
        self._detection_history[simv.label] = {"signature": signature, "step": step, "previous": previous_key, "current": key}
        return key, previous_key if operation_mode == 2 else None

    def _in_camera_view(self, keys: tuple, x: float, y: float, polygons: dict) -> bool:
        key, previous_key = keys
        bound = self._footprint_bound(key)
        if bound is None:
            return False
        if _inside_convex(bound, x, y):
            current = polygons.setdefault("current", self._footprint_polygon(key))
            if not current:
                return False
            if _point_in_poly(x, y, current):
                return True
        if previous_key is None:
            return False
        previous_bound = self._footprint_bound(previous_key)
        if previous_bound is None or not _inside_convex(_convex_hull_xy(list(bound) + list(previous_bound)), x, y):
            return False
        current = polygons.setdefault("current", self._footprint_polygon(key))
        previous = polygons.setdefault("previous", self._footprint_polygon(previous_key))
        if not current or not previous:
            return False
        hull = polygons.setdefault("hull", _convex_hull_xy(previous + current))
        return len(hull) >= 3 and _point_in_poly(x, y, hull)

    def _info_context(self) -> dict:
        if self._info_context_cache is not None:
            return self._info_context_cache
        entries_by_id: dict[int, list[dict]] = {}
        ignored_ids: set[int] = set()
        ignored_xy: list[tuple[float, float]] = []
        destroyed_xy: list[tuple[float, float]] = []
        for entry in self._info.values():
            entry_id = _coerce_int(entry.get("targetID", -1), -1)
            if entry_id > 0:
                entries_by_id.setdefault(entry_id, []).append(entry)
            coord = entry.get("coordinate")
            coord_xy = None
            if isinstance(coord, dict) and self.geo is not None:
                lat = _coerce_float(coord.get("latitude"), None)
                lon = _coerce_float(coord.get("longitude"), None)
                if lat is not None and lon is not None:
                    coord_xy = self.geo.lonlat_to_xy(lon, lat)
            if _coerce_int(entry.get("isIgnored") or 0, 0) != 0:
                if entry_id > 0:
                    ignored_ids.add(entry_id)
                if coord_xy is not None:
                    ignored_xy.append(coord_xy)
            if _coerce_bool(entry.get("isDestroyed"), False) and coord_xy is not None:
                destroyed_xy.append(coord_xy)
        self._info_context_cache = {
            "entries_by_id": entries_by_id, "ignored_ids": ignored_ids, "ignored_xy": ignored_xy, "destroyed_xy": destroyed_xy,
        }
        return self._info_context_cache

    def _target_is_ignored_in_info(self, target_id: int) -> bool:
        target_id = _coerce_int(target_id, 0)
        if target_id <= 0:
            return False
        return any(_coerce_int(entry.get("isIgnored") or 0, 0) != 0 for entry in self._info_context()["entries_by_id"].get(target_id, []))

    def _target_is_destroyed_in_info(self, target_id: int) -> bool:
        target_id = _coerce_int(target_id, 0)
        if target_id <= 0:
            return False
        if target_id in self._destroyed_report_target_ids:
            return True
        rows = self._info_context()["entries_by_id"].get(target_id, [])
        return bool(rows) and all(_coerce_bool(entry.get("isDestroyed"), False) for entry in rows)

    def _near_any(self, target: GroundTarget, points) -> bool:
        return any(math.hypot(float(target.x - x), float(target.y - y)) <= TARGET_INFO_VISIBILITY_MATCH_RADIUS_M for x, y in points)

    def _ground_target_is_ignored(self, target: GroundTarget) -> bool:
        assigned = self._target_id_map_0402.get(int(target.id))
        if assigned is not None and self._target_is_ignored_in_info(int(assigned)):
            return True
        return self._near_any(target, self._info_context()["ignored_xy"])

    def _ground_target_is_destroyed(self, target: GroundTarget) -> bool:
        raw_id = int(target.id)
        if raw_id > 0 and raw_id in self._destroyed_raw_target_ids:
            return True
        assigned = self._target_id_map_0402.get(raw_id) if raw_id > 0 else None
        if assigned is not None and int(assigned) > 0:
            if int(assigned) in self._destroyed_report_target_ids or self._target_is_destroyed_in_info(int(assigned)):
                return True
        return self._near_any(target, self._info_context()["destroyed_xy"])

    def _visible_tracking_targets(self, simv: _Vehicle, fov_deg: float, *, candidate_ids: set[int] | None = None) -> list[GroundTarget]:
        """SimulationService._visible_tracking_targets: targets under the camera's footprint."""
        if not self.targets:
            return []
        if float(fov_deg) <= 0.0:
            return []
        keys = self._camera_detection_keys(simv, float(fov_deg))
        context = self._info_context()
        entries_by_id = context["entries_by_id"]
        s = simv.vehicle.s
        polygons: dict = {}
        visible = []
        for tgt in self.targets:
            if not tgt.alive:
                continue
            raw_id = int(tgt.id)
            assigned = self._target_id_map_0402.get(raw_id) if raw_id > 0 else None
            if (assigned is not None and int(assigned) in context["ignored_ids"]) or self._near_any(tgt, context["ignored_xy"]):
                continue
            if raw_id > 0 and raw_id in self._destroyed_raw_target_ids:
                continue
            if assigned is not None and assigned in self._destroyed_report_target_ids:
                continue
            if assigned is None or int(assigned) <= 0:
                if self._near_any(tgt, context["destroyed_xy"]):
                    continue
            else:
                rows = entries_by_id.get(int(assigned), [])
                if rows and all(_coerce_bool(entry.get("isDestroyed"), False) for entry in rows):
                    continue
            if candidate_ids is not None and raw_id not in candidate_ids:
                continue
            if candidate_ids is None and raw_id > 0:
                watcher = self._target_watcher_0402.get(raw_id)
                if watcher is not None and int(watcher) != int(simv.aircraft_id):
                    continue
            owner = self._tracking_target_owner.get(raw_id)
            if owner and owner != simv.label:
                continue
            if not self._in_camera_view(keys, float(tgt.x), float(tgt.y), polygons):
                continue
            dx, dy, dz = float(tgt.x - s.x), float(tgt.y - s.y), float(tgt.z - s.z)
            visible.append((math.sqrt(dx * dx + dy * dy + dz * dz), raw_id, tgt))
        visible.sort(key=lambda item: (item[0], item[1]))
        return [tgt for _dist, _raw, tgt in visible]

    # ---------------------------------------------------------------- tracking

    def _record_target_first_tracking(self, target: GroundTarget, aircraft_id: int | None) -> None:
        if target.first_tracked_sim_time is not None:
            return
        target.first_tracked_sim_time = max(0.0, float(self.sim_time))
        target.first_tracked_by = int(aircraft_id) if aircraft_id is not None and aircraft_id > 0 else None

    def _start_tracking(self, simv: _Vehicle, target_id: int, target: GroundTarget, filming_prop: Any, fov_deg: float, *,
                        loiter_prop: dict | None = None, duration: float | None = None, manual: bool = False,
                        advance_on_complete: bool = False) -> None:
        self._previews.pop(simv.label, None)
        if simv.label in self._tracking:
            return
        owner = self._tracking_target_owner.get(int(target.id))
        if owner and owner != simv.label:
            return
        self._record_target_first_tracking(target, simv.aircraft_id)
        if int(target.id) > 0 and simv.aircraft_id > 0:
            self._target_watcher_0402[int(target.id)] = simv.aircraft_id
        tracking_film = _tracking_filming_property(filming_prop, fov_deg)
        if manual and int(target.id) > 0:
            self._target_id_map_0402[int(target.id)] = int(target_id)
            if self._target_id_seq_0402 <= int(target_id):
                self._target_id_seq_0402 = int(target_id) + 1
        saved_controller = simv.controller
        saved_target = saved_controller.current_target()
        saved_wp_id = int(saved_target.wp_id) if saved_target is not None and saved_target.wp_id is not None else None
        radius = max(50.0, TRACK_LOITER_RADIUS_M)
        speed = TRACK_LOITER_SPEED_MPS
        if speed <= 0.0:
            speed = float(saved_controller.speed_target)
        source_loiter = loiter_prop if isinstance(loiter_prop, dict) else None
        if source_loiter is not None:
            lp_radius = _coerce_float(source_loiter.get("radius", radius) or radius, radius)
            if lp_radius > 1.0:
                radius = max(50.0, lp_radius)
            lp_speed = _coerce_float(source_loiter.get("speed", speed) or speed, speed)
            if lp_speed > 0.0:
                speed = lp_speed
        track_end = None
        if duration is not None:
            duration_s = _coerce_float(duration, 0.0)
            if duration_s > 0.0:
                track_end = float(self.sim_time) + duration_s
        altitude = max(float(simv.vehicle.s.z), float(target.z) + TRACK_ALT_BUFFER_M)
        loiter_wp = WaypointTarget(
            pos=(float(target.x), float(target.y), float(altitude)),
            speed=float(speed),
            loiter={"time": 1e9, "radius": radius, "speed": speed, "direction": 1},
            filming=tracking_film,
        )
        controller_cls = LAHGuidance if simv.airframe == "lah" else WaypointGuidance
        tracking_controller = controller_cls(
            simv.vehicle, [loiter_wp], gains=saved_controller.gains, speed_target=float(speed), pos_tol=POS_TOL_M,
            name=f"{simv.label}-track", ground_clearance=float(saved_controller.ground_clearance), allow_hover=False, geo=self.geo,
        )
        tracking_controller.is_loitering = True
        tracking_controller.loiter_timer = math.inf
        tracking_controller.loiter_center = (float(target.x), float(target.y), float(altitude))
        tracking_controller.loiter_radius = radius
        tracking_controller.loiter_speed = float(speed)
        direction = _coerce_int(source_loiter.get("direction", 1) or 1, 1) if source_loiter is not None else 1
        tracking_controller.loiter_dir = -1.0 if direction == 1 else 1.0
        tracking_controller.loiter_angle = math.atan2(simv.vehicle.s.y - target.y, simv.vehicle.s.x - target.x)
        simv.controller = tracking_controller
        self._tracking[simv.label] = _Tracking(
            target_id=int(target_id), target=target, saved_controller=saved_controller, saved_wp_id=saved_wp_id,
            tracking_controller=tracking_controller, loiter_wp=loiter_wp, fov_deg=float(fov_deg),
            stage=1 if manual else 0, start_step=int(self.step_count), last_seen=float(self.sim_time),
            filming_prop=tracking_film, end_time=track_end, advance_on_complete=bool(advance_on_complete),
            manual=bool(manual), track_radius=radius, track_speed=float(speed),
        )
        self._tracking_target_owner[int(target.id)] = simv.label

    def _stop_tracking(self, simv: _Vehicle, *, advance: bool = False) -> None:
        state = self._tracking.pop(simv.label, None)
        if state is None:
            return
        if self._tracking_target_owner.get(int(state.target.id)) == simv.label:
            del self._tracking_target_owner[int(state.target.id)]
        if advance:
            if simv.airframe == "uav":
                self._on_mission_pulse[simv.label] = float(self.sim_time) + max(0.25, self.STEP_S)
                self._filming_pulse[simv.label] = float(self.sim_time) + max(0.25, self.STEP_S)
            current = state.saved_controller.current_target()
            if current is not None and state.saved_wp_id is not None:
                if current.wp_id == state.saved_wp_id:
                    state.saved_controller._advance_wp()
            elif current is not None and state.saved_wp_id is None:
                state.saved_controller._advance_wp()
        simv.controller = state.saved_controller

    def _update_tracking_center(self, state: _Tracking, simv: _Vehicle) -> None:
        target = state.target
        if not target.alive:
            return
        center = (float(target.x), float(target.y), max(float(simv.vehicle.s.z), float(target.z) + TRACK_ALT_BUFFER_M))
        state.loiter_wp.pos = center
        ctrl = state.tracking_controller
        ctrl.loiter_center = center
        ctrl.loiter_radius = max(50.0, float(state.track_radius if state.track_radius is not None else TRACK_LOITER_RADIUS_M))
        speed = TRACK_LOITER_SPEED_MPS if TRACK_LOITER_SPEED_MPS > 0.0 else float(state.saved_controller.speed_target)
        ctrl.loiter_speed = float(state.track_speed) if state.track_speed is not None and state.track_speed > 0.0 else speed

    def _tracking_override_matches_current_plan_row(self, simv: _Vehicle, override: dict) -> bool:
        override_plan_id = _coerce_int(override.get("mission_plan_id"), None)
        override_mission_id = _coerce_int(override.get("individual_mission_id"), None)
        if override_plan_id is None and override_mission_id is None:
            return True
        loaded_plan_id = _coerce_int(self._loaded_mission_plan_id, None)
        if loaded_plan_id is None or override_plan_id is None or override_plan_id != loaded_plan_id or override_mission_id is None:
            return False
        tracking = self._tracking.get(simv.label)
        controller = tracking.saved_controller if tracking is not None and tracking.stage >= 1 else simv.controller
        current = controller.current_target()
        return _coerce_int(getattr(current, "individual_mission_id", None), None) == override_mission_id

    def _resolve_tracking_target(self, target_id: int) -> GroundTarget | None:
        target = self._resolve_attack_target(target_id)
        if target is None:
            return None
        if self._target_is_destroyed_in_info(int(target_id)):
            return None
        if int(target.id) > 0 and int(target.id) in self._destroyed_raw_target_ids:
            return None
        return target if target.alive else None

    def _apply_tracking_override(self, simv: _Vehicle, state: _Tracking | None, override: dict) -> bool:
        target_id = _coerce_int(override.get("target_id"), 0)
        if target_id <= 0:
            return False
        if self._target_is_ignored_in_info(target_id) or self._target_is_destroyed_in_info(target_id):
            self._tracking_overrides.pop(simv.label, None)
            return False
        target = self._resolve_tracking_target(target_id)
        if target is None or not target.alive:
            return False
        filming_prop = override.get("filming") if isinstance(override.get("filming"), dict) else {}
        loiter_prop = override.get("loiter") if isinstance(override.get("loiter"), dict) else None
        duration = override.get("duration")
        fov_deg = float(override.get("fov_deg") or _tracking_fov(filming_prop))
        if state is None:
            self._start_tracking(
                simv, target_id, target, filming_prop, fov_deg, loiter_prop=loiter_prop,
                duration=duration if isinstance(duration, (int, float)) else None, manual=True, advance_on_complete=True,
            )
            new_state = self._tracking.get(simv.label)
            if new_state is not None:
                new_state.override_seq = override.get("seq")
            return new_state is not None
        old_target_id = int(state.target.id)
        if old_target_id != int(target.id) and self._tracking_target_owner.get(old_target_id) == simv.label:
            del self._tracking_target_owner[old_target_id]
        self._tracking_target_owner[int(target.id)] = simv.label
        state.target = target
        state.target_id = int(target_id)
        state.manual = True
        state.stage = 1
        state.fov_deg = float(fov_deg)
        state.advance_on_complete = True
        state.filming_prop = _tracking_filming_property(filming_prop, fov_deg)
        state.loiter_wp.filming = state.filming_prop
        radius = state.track_radius if state.track_radius is not None else TRACK_LOITER_RADIUS_M
        speed = state.track_speed if state.track_speed is not None else TRACK_LOITER_SPEED_MPS
        direction = None
        if loiter_prop is not None:
            radius = _coerce_float(loiter_prop.get("radius", radius) or radius, radius)
            speed = _coerce_float(loiter_prop.get("speed", speed) or speed, speed)
            direction = _coerce_int(loiter_prop.get("direction", 1) or 1, 1)
        radius = max(50.0, float(radius))
        if speed <= 0.0:
            speed = float(state.saved_controller.speed_target)
        state.track_radius = radius
        state.track_speed = float(speed)
        ctrl = state.tracking_controller
        ctrl.loiter_radius = float(radius)
        ctrl.loiter_speed = float(speed)
        if direction is not None:
            ctrl.loiter_dir = -1.0 if int(direction) == 1 else 1.0
        state.end_time = float(self.sim_time) + float(duration) if isinstance(duration, (int, float)) and duration > 0.0 else None
        state.override_seq = override.get("seq")
        self._update_tracking_center(state, simv)
        return True

    def _start_tracking_preview(self, simv: _Vehicle, targets: list[GroundTarget], filming_prop: Any, fov_deg: float) -> bool:
        if MULTI_TARGET_PREVIEW_S <= 0.0:
            return False
        target_ids: list[int] = []
        for target in targets:
            raw_id = int(target.id)
            if raw_id > 0 and raw_id not in target_ids:
                target_ids.append(raw_id)
        if len(target_ids) < 2:
            return False
        for raw_id in target_ids:
            self._target_watcher_0402[raw_id] = simv.aircraft_id
        self._previews[simv.label] = _Preview(
            target_ids=target_ids, chosen_target_id=target_ids[0], fov_deg=float(fov_deg),
            filming_prop=dict(filming_prop) if isinstance(filming_prop, dict) else None,
            start_time=float(self.sim_time), end_time=float(self.sim_time) + MULTI_TARGET_PREVIEW_S,
        )
        return True

    def _update_tracking(self, simv: _Vehicle, dt: float) -> None:
        label = simv.label
        state = self._tracking.get(label)
        override = self._tracking_overrides.get(label)
        if isinstance(override, dict) and not self._tracking_override_matches_current_plan_row(simv, override):
            if state is not None:
                self._stop_tracking(simv, advance=False)
            self._previews.pop(label, None)
            return
        if override and (state is None or override.get("seq") != state.override_seq):
            if self._apply_tracking_override(simv, state, override):
                return
        if state is not None:
            ignored = self._target_is_ignored_in_info(state.target_id) if state.manual else self._ground_target_is_ignored(state.target)
            if ignored:
                self._tracking_overrides.pop(label, None)
                self._stop_tracking(simv, advance=True)
                return
            destroyed = self._target_is_destroyed_in_info(state.target_id) if state.manual else self._ground_target_is_destroyed(state.target)
            if destroyed:
                self._tracking_overrides.pop(label, None)
                self._stop_tracking(simv, advance=state.advance_on_complete)
                return
            if not state.target.alive:
                self._stop_tracking(simv, advance=state.advance_on_complete)
                return
            # Tracking ends when the target does, not on a timer (DSS_KU).
            state.last_seen = float(self.sim_time)
            if not state.manual and state.stage == 0 and int(self.step_count) > int(state.start_step):
                state.stage = 1
                state.fov_deg = 2.0
                state.filming_prop = _tracking_filming_property(state.filming_prop, state.fov_deg)
                state.loiter_wp.filming = state.filming_prop
                self._record_0402_target_list(simv, state.target)
            self._update_tracking_center(state, simv)
            return
        if simv.airframe != "uav":
            return
        current = simv.controller.current_target()
        filming_prop = current.filming if current else None
        if not has_active_filming(filming_prop):
            self._previews.pop(label, None)
            return
        operation_mode = _coerce_int(filming_prop.get("operationMode") or filming_prop.get("operationalMode") or 0, 0)
        auto = filming_prop.get("autoTracking") or filming_prop.get("AutoTracking")
        if isinstance(auto, dict) and operation_mode == 3 and current is not None:
            target_id = _coerce_int(auto.get("targetID") or auto.get("TargetID") or auto.get("targetId"), 0)
            if target_id > 0:
                target = self._resolve_tracking_target(target_id)
                if target is not None and target.alive:
                    loiter_prop = current.loiter if isinstance(current.loiter, dict) else None
                    duration = None
                    if loiter_prop is not None:
                        duration = _coerce_float(loiter_prop.get("time") or 0.0, None)
                        if duration is not None and duration <= 0.0:
                            duration = None
                    self._start_tracking(
                        simv, target_id, target, filming_prop, _tracking_fov(filming_prop), loiter_prop=loiter_prop,
                        duration=duration, manual=True, advance_on_complete=True,
                    )
                    return
        preview = self._previews.get(label)
        if preview is not None:
            preview_targets = self._visible_tracking_targets(simv, float(preview.fov_deg), candidate_ids=set(preview.target_ids))
            if float(self.sim_time) < float(preview.end_time):
                if preview_targets:
                    return
                self._previews.pop(label, None)
            else:
                self._previews.pop(label, None)
                chosen = next((t for t in preview_targets if int(t.id) == int(preview.chosen_target_id)), None)
                if chosen is None and preview_targets:
                    chosen = preview_targets[0]
                if chosen is not None and int(chosen.id) > 0:
                    self._start_tracking(simv, int(chosen.id), chosen, preview.filming_prop, float(preview.fov_deg))
                    return
        if not AUTO_TRACK_ALWAYS and operation_mode != 3:
            return
        fov_deg = _tracking_fov(filming_prop)
        visible = self._visible_tracking_targets(simv, fov_deg)
        if not visible:
            return
        if not AUTO_TRACK_TAKEOVER:
            self._previews.pop(label, None)
            self._record_0402_target_list(simv, visible[0])
            return
        if len(visible) >= 2 and self._start_tracking_preview(simv, visible, filming_prop, fov_deg):
            return
        target = visible[0]
        if int(target.id) > 0:
            self._start_tracking(simv, int(target.id), target, filming_prop, fov_deg)

    # ------------------------------------------------------------ 0402 reports

    def _assign_0402_target_id(self, target: GroundTarget) -> int:
        raw_id = int(target.id)
        if raw_id <= 0:
            return 0
        if raw_id in self._target_id_map_0402:
            return self._target_id_map_0402[raw_id]
        assigned = int(self._target_id_seq_0402)
        while assigned in self._destroyed_report_target_ids:
            assigned += 1
        self._target_id_seq_0402 = assigned + 1
        self._target_id_map_0402[raw_id] = assigned
        return assigned

    def _target_coordinate(self, target: GroundTarget) -> dict:
        lon, lat = self.geo.xy_to_lonlat(float(target.x), float(target.y))
        return {"latitude": float(lat), "longitude": float(lon), "altitude": int(round(float(target.z)))}

    def _report_entry(self, target: GroundTarget, *, watcher_id: int | None, in_frame: int, destroyed: int, threat: float) -> dict:
        entry = {
            "targetID": int(self._assign_0402_target_id(target)),
            "targetType": int(target.type_id or 0),
            "coordinate": self._target_coordinate(target),
            "targetInFrame": int(in_frame),
            "isDestroyed": int(destroyed),
            "threat": float(threat),
        }
        if watcher_id is not None:
            entry["watcher"] = {"aircraftID": int(watcher_id)}
        return entry

    def _emit_0402(self, entries: list[dict]) -> None:
        """What publishing a 0402 changed in the SIM: discovery and the sticky target table."""
        report_to_raw = {int(report): int(raw) for raw, report in self._target_id_map_0402.items()}
        for entry in entries:
            report_id = _coerce_int(entry.get("targetID", 0) or 0, 0)
            if report_id <= 0:
                continue
            raw_id = report_to_raw.get(report_id)
            if raw_id is not None and raw_id > 0:
                self._discovered_raw_target_ids.add(raw_id)
            previous = self._target_snapshot_0402.get(report_id)
            merged = copy.deepcopy(previous) if isinstance(previous, dict) else {}
            merged.update(copy.deepcopy(entry))
            terminal = bool((previous or {}).get("isDestroyed")) or bool(entry.get("isDestroyed"))
            merged["targetID"] = int(report_id)
            merged["isDestroyed"] = int(terminal)
            if terminal:
                merged["targetInFrame"] = 0
            self._target_snapshot_0402[report_id] = merged

    def _record_0402_target_list(self, simv: _Vehicle, target: GroundTarget) -> None:
        key = (simv.aircraft_id, int(target.id))
        if key in self._reported_0402_list:
            return
        entry = self._report_entry(target, watcher_id=simv.aircraft_id, in_frame=1, destroyed=0, threat=100.0)
        if int(target.id) > 0:
            self._target_watcher_0402[int(target.id)] = simv.aircraft_id
        self._emit_0402([entry])
        self._reported_0402_list.add(key)

    def _record_0402_target_destroyed(self, target: GroundTarget, watcher_id: int | None) -> None:
        target_id = int(target.id)
        if target_id <= 0:
            return
        if watcher_id is None:
            owner = self._tracking_target_owner.get(target_id)
            if owner:
                watcher_id = _label_to_aircraft_id(owner)
        entry = self._report_entry(target, watcher_id=watcher_id, in_frame=0, destroyed=1, threat=0.0)
        if watcher_id is not None:
            self._target_watcher_0402[target_id] = int(watcher_id)
        self._emit_0402([entry])
        self._reported_0402_destroyed.add(target_id)

    def _push_0402_updates_once(self) -> None:
        for label, preview in list(self._previews.items()):
            simv = self.vehicles.get(label)
            if simv is None or not simv.alive or label in self._tracking:
                self._previews.pop(label, None)
                continue
            entries = []
            for target in self._visible_tracking_targets(simv, float(preview.fov_deg), candidate_ids=set(preview.target_ids)):
                entries.append(self._report_entry(target, watcher_id=simv.aircraft_id, in_frame=1, destroyed=0, threat=100.0))
                if int(target.id) > 0:
                    self._target_watcher_0402[int(target.id)] = simv.aircraft_id
            if entries:
                self._emit_0402(entries)
        for label, state in list(self._tracking.items()):
            simv = self.vehicles.get(label)
            if simv is None or not simv.alive or state.target is None or not state.target.alive:
                continue
            if int(state.target.id) > 0:
                self._target_watcher_0402[int(state.target.id)] = simv.aircraft_id
            self._emit_0402([self._report_entry(state.target, watcher_id=simv.aircraft_id, in_frame=1, destroyed=0, threat=100.0)])
        for target in self.targets:
            raw_id = int(target.id)
            if target.alive or raw_id <= 0 or raw_id in self._reported_0402_destroyed:
                continue
            watcher_id = self._target_watcher_0402.get(raw_id)
            if watcher_id is None:
                owner = self._tracking_target_owner.get(raw_id)
                if owner:
                    watcher_id = _label_to_aircraft_id(owner)
            self._emit_0402([self._report_entry(target, watcher_id=watcher_id, in_frame=0, destroyed=1, threat=0.0)])
            self._reported_0402_destroyed.add(raw_id)

    def _maybe_push_0402(self) -> None:
        if self._last_0402_sim_time is None or (self.sim_time - self._last_0402_sim_time) >= REPORT_0402_INTERVAL_S:
            self._last_0402_sim_time = float(self.sim_time)
            self._push_0402_updates_once()

    def _update_target_info_destroyed(self, target: GroundTarget, watcher_id: int | None) -> None:
        """SIM's own targetInfo write: the target is destroyed (keyed by its report ID)."""
        raw_id = int(target.id)
        if raw_id <= 0:
            return
        assigned = int(self._assign_0402_target_id(target) or 0)
        info_id = assigned if assigned > 0 else raw_id
        updated = False
        normalized = dict(self._info)
        for key, entry in list(self._info.items()):
            if _coerce_int(entry.get("targetID", -1), -1) != info_id:
                continue
            merged = dict(entry)
            merged.update({"targetID": info_id, "isDestroyed": True, "threat": 0, "targetInFrame": False})
            final_watcher = _coerce_int(merged.get("watcherID"), 0)
            if watcher_id is not None and final_watcher <= 0:
                final_watcher = int(watcher_id)
                merged["watcherID"] = int(watcher_id)
            desired_key = f"{info_id}-{final_watcher}" if final_watcher > 0 else str(info_id)
            existing = normalized.get(desired_key)
            if isinstance(existing, dict):
                combined = dict(existing)
                combined.update({name: value for name, value in merged.items() if value is not None})
                normalized[desired_key] = combined
            else:
                normalized[desired_key] = merged
            if desired_key != str(key):
                normalized.pop(str(key), None)
            updated = True
        if not updated:
            new_entry = {
                "targetID": info_id, "targetType": int(target.type_id or 0), "isDestroyed": True, "targetInFrame": False,
                "threat": 0.0, "isUsed": 0, "isIgnored": 0, "coordinate": self._target_coordinate(target),
            }
            if watcher_id is not None:
                new_entry["watcherID"] = int(watcher_id)
            normalized[f"{info_id}-{int(watcher_id)}" if watcher_id is not None else str(info_id)] = new_entry
        self._info = normalized
        self._info_context_cache = None

    def _stop_tracking_for_destroyed_target_ids(self, target_ids: set[int]) -> None:
        ids = {int(v) for v in target_ids if _coerce_int(v, 0) > 0}
        if not ids:
            return
        for label, preview in list(self._previews.items()):
            if (set(preview.target_ids) | {int(preview.chosen_target_id)}) & ids:
                self._previews.pop(label, None)
        for label, override in list(self._tracking_overrides.items()):
            if _coerce_int(override.get("target_id") or 0, 0) in ids:
                self._tracking_overrides.pop(label, None)
        for label, state in list(self._tracking.items()):
            related = {int(state.target_id), int(state.target.id)}
            mapped = self._target_id_map_0402.get(int(state.target.id))
            if mapped:
                related.add(int(mapped))
            if not related & ids:
                continue
            self._tracking_overrides.pop(label, None)
            self._previews.pop(label, None)
            simv = self.vehicles.get(label)
            if simv is None:
                self._tracking.pop(label, None)
                continue
            self._stop_tracking(simv, advance=True)
        for tracked_id in list(self._tracking_target_owner):
            if int(tracked_id) in ids:
                self._tracking_target_owner.pop(tracked_id, None)

    def _handle_target_destroyed(self, target: GroundTarget, watcher_id: int | None) -> None:
        target_id = int(target.id)
        if target_id <= 0:
            return
        for key in [key for key in self._friendly_attack_attempts if int(key[1]) == target_id]:
            self._friendly_attack_attempts.pop(key, None)
        if target_id in self._destroyed_raw_target_ids:
            return
        report_id = int(self._assign_0402_target_id(target) or 0)
        if target.attacked_sim_time is None:
            target.attacked_sim_time = max(0.0, float(self.sim_time))
            target.attacked_by = int(watcher_id) if watcher_id is not None and watcher_id > 0 else None
        self._destroyed_raw_target_ids.add(target_id)
        if report_id > 0:
            self._destroyed_report_target_ids.add(report_id)
        target.alive = False
        self._stop_tracking_for_destroyed_target_ids({target_id, report_id})
        self._update_target_info_destroyed(target, watcher_id)
        self._record_0402_target_destroyed(target, watcher_id)

    # ---------------------------------------------------------------- LAH attacks

    def _current_attack_command(self, simv: _Vehicle) -> dict | None:
        target = simv.controller.current_target()
        attack = getattr(target, "attack", None) if target is not None else None
        if not isinstance(attack, dict):
            return None
        target_id = _coerce_int(attack.get("targetID") or attack.get("TargetID") or attack.get("targetId"), None)
        if target_id is None or target_id <= 0:
            return None
        weapon_type = attack.get("weaponType") or attack.get("WeaponType") or attack.get("weapon_type")
        weapon_type = _coerce_int(weapon_type, 1) if weapon_type is not None else 1
        return {"target_id": int(target_id), "weapon_type": int(weapon_type), "wp": target, "wp_id": target.wp_id}

    def _at_attack_popup_position(self, simv: _Vehicle, wp: WaypointTarget) -> bool:
        s = simv.vehicle.s
        return (
            math.hypot(float(wp.pos[0] - s.x), float(wp.pos[1] - s.y)) <= max(POS_TOL_M, ATTACK_POPUP_CAPTURE_RADIUS_M)
            and float(s.z) >= float(wp.pos[2]) - POS_TOL_M * 0.6
        )

    def _ensure_attack_hold(self, simv: _Vehicle, wp: WaypointTarget | None) -> None:
        if wp is None:
            return
        state = self._attack_holds.get(simv.label)
        if state is None or state.get("wp") is not wp:
            self._attack_holds[simv.label] = {
                "wp": wp, "hover_time": wp.hover_time, "hover_end": None, "restore_hover": wp.hover_time, "loiter": wp.loiter,
                "phase": "armed", "baseAltitudeM": float(wp.pos[2]), "peakAltitudeM": float(wp.pos[2]), "climbedM": 0.0,
                "shotFired": False,
            }
            if wp.loiter is not None:
                wp.loiter = None
        ctrl = simv.controller
        if ctrl.is_loitering:
            ctrl.is_loitering = False
            ctrl.loiter_timer = 0.0
        if wp.hover_time is None or float(wp.hover_time) < 1e8:
            wp.hover_time = 1e9

    def _clear_attack_hold(self, simv: _Vehicle, wp: WaypointTarget | None = None) -> None:
        state = self._attack_holds.get(simv.label)
        if not state:
            return
        saved_wp = state.get("wp")
        if wp is not None and saved_wp is not wp:
            return
        if saved_wp is not None:
            restore = _coerce_float(state.get("restore_hover", state.get("hover_time")), None)
            saved_wp.hover_time = restore if restore is not None and restore > 0.0 else None
            saved_wp.loiter = state.get("loiter")
        ctrl = simv.controller
        ctrl.is_hovering = False
        ctrl.hover_timer = 0.0
        ctrl.force_hover = False
        self._attack_holds.pop(simv.label, None)

    def _begin_attack_descent(self, simv: _Vehicle, wp: WaypointTarget | None, *, reason: str, shot_fired: bool) -> None:
        self._ensure_attack_hold(simv, wp)
        state = self._attack_holds.get(simv.label)
        if state is None:
            return
        current = float(simv.vehicle.s.z)
        base = float(state.get("baseAltitudeM", float(wp.pos[2]) if wp is not None else current))
        state["phase"] = "descending_after_attack"
        state["completionReason"] = str(reason)
        state["shotFired"] = bool(shot_fired or state.get("shotFired"))
        state["peakAltitudeM"] = max(float(state.get("peakAltitudeM", current)), current)
        state["climbedM"] = max(0.0, current - base)

    def _step_attack_descent(self, simv: _Vehicle, wp: WaypointTarget | None, dt: float) -> bool:
        state = self._attack_holds.get(simv.label)
        if state is None or state.get("phase") != "descending_after_attack":
            return False
        current = float(simv.vehicle.s.z)
        base = float(state.get("baseAltitudeM", float(wp.pos[2]) if wp is not None else current))
        if current > base + ATTACK_LOS_ALTITUDE_TOLERANCE_M:
            simv.vehicle.s.z = max(base, current - ATTACK_LOS_DESCENT_RATE_MPS * max(0.0, float(dt)))
            state["climbedM"] = max(0.0, float(simv.vehicle.s.z) - base)
            if float(simv.vehicle.s.z) > base + ATTACK_LOS_ALTITUDE_TOLERANCE_M:
                return True
        simv.vehicle.s.z = float(base)
        state["climbedM"] = 0.0
        self._clear_attack_hold(simv, wp)
        if wp is not None and simv.controller.current_target() is wp:
            simv.controller._advance_wp()
        return True

    def _attack_target_is_confirmed_destroyed(self, target_id: int) -> bool:
        if target_id <= 0:
            return False
        if target_id in self._destroyed_report_target_ids:
            return True
        for raw_id, report_id in self._target_id_map_0402.items():
            if int(report_id) == target_id and int(raw_id) in self._destroyed_raw_target_ids:
                return True
        return self._target_is_destroyed_in_info(target_id)

    def _resolve_actual_target_from_info(self, target_id: int) -> GroundTarget | None:
        if self.geo is None or not self.targets or self._target_is_destroyed_in_info(target_id):
            return None
        coord = None
        for entry in self._info_context()["entries_by_id"].get(int(target_id), []):
            if _coerce_bool(entry.get("isDestroyed"), False):
                continue
            if self._target_is_ignored_in_info(target_id):
                return None
            coord = entry.get("coordinate")
            if isinstance(coord, dict):
                break
        if not isinstance(coord, dict):
            return None
        lat = _coerce_float(coord.get("latitude"), None)
        lon = _coerce_float(coord.get("longitude"), None)
        if lat is None or lon is None:
            return None
        x, y = self.geo.lonlat_to_xy(lon, lat)
        best, best_dist = None, float("inf")
        for tgt in self.targets:
            if not tgt.alive:
                continue
            dist = math.hypot(float(tgt.x - x), float(tgt.y - y))
            if dist < best_dist:
                best, best_dist = tgt, dist
        if best is None or best_dist > TARGET_INFO_MATCH_RADIUS_M:
            return None
        self._target_id_map_0402[int(best.id)] = int(target_id)
        if self._target_id_seq_0402 <= int(target_id):
            self._target_id_seq_0402 = int(target_id) + 1
        return best

    def _resolve_attack_target(self, target_id: int) -> GroundTarget | None:
        target_id = _coerce_int(target_id, None)
        if target_id is None:
            return None
        mapped = self._resolve_actual_target_from_info(target_id)
        if mapped is not None:
            return mapped
        for label, tracking in list(self._tracking.items()):
            raw_id = int(tracking.target.id)
            mapped_report = _coerce_int(self._target_id_map_0402.get(raw_id) if raw_id > 0 else None, 0) or 0
            override = self._tracking_overrides.get(label)
            override_id = _coerce_int(override.get("target_id"), 0) or 0 if isinstance(override, dict) else 0
            if not ((tracking.manual and int(tracking.target_id) == target_id) or override_id == target_id or mapped_report == target_id):
                continue
            if raw_id > 0:
                self._target_id_map_0402[raw_id] = target_id
            if self._target_id_seq_0402 <= target_id:
                self._target_id_seq_0402 = target_id + 1
            return tracking.target
        for raw, assigned in self._target_id_map_0402.items():
            if int(assigned) == target_id:
                for tgt in self.targets:
                    if int(tgt.id) == int(raw):
                        return tgt
                break
        for tgt in self.targets:
            if int(tgt.id) == target_id:
                return tgt
        return None

    def _attack_order_pending(self, simv: _Vehicle) -> bool:
        """Whether the LAH is still on its way to the armed waypoint of an assign_attack order."""
        ordered = self._attack_orders.get(simv.label)
        if ordered is None:
            return False
        ctrl = simv.controller
        return any(wp is ordered for wp in ctrl.targets[int(ctrl.curr_idx):])

    def _target_for_report_id(self, report_id: int) -> GroundTarget | None:
        for raw_id, assigned in self._target_id_map_0402.items():
            if int(assigned) == int(report_id):
                return next((tgt for tgt in self.targets if int(tgt.id) == int(raw_id)), None)
        return next((tgt for tgt in self.targets if int(tgt.id) == int(report_id)), None)

    def _insert_route_waypoints(self, simv: _Vehicle, index: int, waypoints: list[WaypointTarget]) -> None:
        """Put waypoints into an LAH's route at index and make the first current; the waypoints
        after them, and the input-mission holds among those, move down."""
        ctrl = simv.controller
        count = len(waypoints)

        def shifted(blocks: dict) -> dict:
            return {(int(idx) + count if int(idx) >= index else int(idx)): mid for idx, mid in blocks.items()}

        ctrl.targets[index:index] = list(waypoints)
        self._inserted_waypoints.update((id(wp), wp) for wp in waypoints)
        ctrl.block_indices = shifted(ctrl.block_indices)
        if simv.aircraft_id in self._block_indices:
            self._block_indices[simv.aircraft_id] = shifted(self._block_indices[simv.aircraft_id])
        if ctrl._plan_entry_idx is not None and int(ctrl._plan_entry_idx) >= index:
            ctrl._plan_entry_idx = int(ctrl._plan_entry_idx) + count
        ctrl.curr_idx = int(index)
        ctrl.finished = False
        ctrl._completion_hold = False
        ctrl.blocked = False
        ctrl.blocked_input_id = None
        ctrl._blocked_idx = None
        ctrl.force_hover = False
        ctrl.is_hovering = False
        ctrl.hover_timer = 0.0
        ctrl.is_loitering = False
        ctrl.loiter_timer = 0.0
        ctrl.loiter_angle_locked = False
        ctrl._static_loiter_acquired = False
        ctrl._assignment_loiter_idx = None
        ctrl._assignment_loiter_remaining_s = None
        ctrl._forced_advance_reason = None
        ctrl._closest_wp_idx = int(index)
        ctrl._closest_wp_dist_xy = float("inf")
        ctrl.just_advanced = False
        ctrl.advance_reason = None

    def _friendly_attack_probability(self, simv: _Vehicle, target_id: int, kind: str, dist: float, max_range: float) -> tuple[float | None, bool]:
        base = None
        if kind == "missile" and max_range > 0.0:
            ratio = max(0.0, min(1.0, float(dist) / float(max_range)))
            base = 0.25 + 0.7 * (1.0 - ratio)
        elif kind == "gun":
            base = 0.6
        if base is not None:
            base = max(0.0, min(1.0, float(base) * FRIENDLY_ATTACK_HIT_PROBABILITY_SCALE))
        if int(target_id) > 0:
            key = (simv.label, int(target_id))
            shots = int(self._friendly_attack_attempts.get(key, 0)) + 1
            self._friendly_attack_attempts[key] = shots
            if shots >= FRIENDLY_FORCED_HIT_SHOT:
                return 1.0, True
        return base, False

    def _spawn_projectile(self, simv: _Vehicle, target: GroundTarget, weapon: dict, p_hit: float | None, force_hit: bool) -> None:
        if len(self._projectiles) >= PROJECTILE_MAX:
            return
        s = simv.vehicle.s
        sx, sy, sz = float(s.x), float(s.y), float(s.z)
        tx, ty, tz = float(target.x), float(target.y), float(target.z)
        dx, dy, dz = tx - sx, ty - sy, tz - sz
        dist = math.sqrt(dx * dx + dy * dy + dz * dz)
        if dist <= 1e-6:
            return
        speed = max(1.0, float(weapon["speed"]))
        kind = str(weapon["kind"])
        max_range = float(weapon["range"])
        if p_hit is None and kind == "missile" and max_range > 0:
            p_hit = 0.25 + 0.7 * (1.0 - max(0.0, min(1.0, dist / max_range)))
        if p_hit is None and kind == "gun":
            p_hit = 0.6
        if force_hit:
            p_hit = 1.0
        if p_hit is not None:
            if not force_hit:
                p_hit = float(p_hit) * FRIENDLY_HIT_SCALE
            p_hit = max(0.0, min(1.0, float(p_hit)))
        ttl = max(0.5, max_range / speed + 1.0)
        if kind == "missile":
            ttl = max(ttl, max_range / speed + 4.0)
        self._projectiles.append(
            _Projectile(
                source_label=simv.label, target_id=int(target.id), kind=kind, target_x=tx, target_y=ty, target_z=tz,
                x=sx, y=sy, z=sz, vx=dx / dist * speed, vy=dy / dist * speed, vz=dz / dist * speed, speed=speed,
                ttl=float(ttl), hit_radius=float(weapon["hit_radius"]), p_hit=p_hit,
            )
        )

    def _auto_attack(self, simv: _Vehicle) -> None:
        """SIM_LAH_AUTO_ATTACK: a missile at the nearest live target within 8 km the LAH can see."""
        weapon = LAH_AUTO_ATTACK_WEAPON
        if (self.sim_time - self._last_vehicle_fire.get(simv.label, -1e9)) < max(0.2, float(weapon["reload"])):
            return
        s = simv.vehicle.s
        max_range = float(weapon["range"])
        in_range = []
        for tgt in self.targets:
            if not tgt.alive:
                continue
            if self._target_id_map_0402.get(int(tgt.id), int(tgt.id)) in self._info_context()["ignored_ids"]:
                continue  # not in DSS_KU, whose auto-attack fired at ignored targets too
            dx, dy, dz = tgt.x - s.x, tgt.y - s.y, tgt.z - s.z
            dist = math.sqrt(dx * dx + dy * dy + dz * dz)
            if dist <= 0.0 or dist > max_range:
                continue
            in_range.append((dist, tgt))
        in_range.sort(key=lambda row: (float(row[0]), int(row[1].id)))
        for dist, tgt in in_range:
            if self._threat_pair_terrain_los(tgt, simv, s):
                p_hit, force_hit = self._friendly_attack_probability(simv, int(tgt.id), str(weapon["kind"]), float(dist), max_range)
                self._spawn_projectile(simv, tgt, weapon, p_hit, force_hit)
                self._last_vehicle_fire[simv.label] = float(self.sim_time)
                return

    def _step_projectiles(self, dt: float) -> None:
        """Rounds fly (missiles home on their target); one that reaches it rolls its hit chance."""
        if not self._projectiles:
            return
        by_id = {int(tgt.id): tgt for tgt in self.targets}
        remaining = []
        for proj in self._projectiles:
            proj.ttl -= float(dt)
            if proj.ttl <= 0.0:
                continue
            tgt = by_id.get(proj.target_id)
            if tgt is not None and tgt.alive:
                tx, ty, tz = float(tgt.x), float(tgt.y), float(tgt.z)
                proj.target_x, proj.target_y, proj.target_z = tx, ty, tz
            else:
                tx, ty, tz = proj.target_x, proj.target_y, proj.target_z
            snap_hit = False
            dx, dy, dz = tx - proj.x, ty - proj.y, tz - proj.z
            dist = math.sqrt(dx * dx + dy * dy + dz * dz)
            if dist > 1e-6:
                speed = max(1.0, float(proj.speed))
                if dist <= speed * float(dt):
                    proj.x, proj.y, proj.z = tx, ty, tz
                    snap_hit = True
                elif proj.kind == "missile":
                    proj.vx, proj.vy, proj.vz = dx / dist * speed, dy / dist * speed, dz / dist * speed
            if not snap_hit:
                proj.x += proj.vx * float(dt)
                proj.y += proj.vy * float(dt)
                proj.z += proj.vz * float(dt)
            if tgt is None or not tgt.alive:
                continue
            dx, dy, dz = proj.x - tgt.x, proj.y - tgt.y, proj.z - tgt.z
            if snap_hit or math.sqrt(dx * dx + dy * dy + dz * dz) <= proj.hit_radius:
                if proj.p_hit is None or self._rng.random() < proj.p_hit:
                    tgt.alive = False
                    if tgt.threat is not None:
                        tgt.threat.reset()
                    self._forget_threat_pairs_for_target(tgt)
                    self._handle_target_destroyed(tgt, _label_to_aircraft_id(proj.source_label))
                continue
            remaining.append(proj)
        self._projectiles = remaining

    def _evaluate_vehicle_attacks(self, dt: float) -> None:
        for simv in self.vehicles.values():
            if not simv.alive or simv.airframe != "lah":
                continue
            pending = self._attack_holds.get(simv.label)
            if isinstance(pending, dict) and pending.get("phase") == "descending_after_attack":
                self._attack_los_blocks.pop(simv.label, None)
                saved_wp = pending.get("wp")
                self._step_attack_descent(simv, saved_wp if isinstance(saved_wp, WaypointTarget) else None, dt)
                continue
            command = self._current_attack_command(simv)
            if command is None:
                self._attack_los_blocks.pop(simv.label, None)
                if self.lah_auto_attack:
                    self._auto_attack(simv)
                else:
                    self._clear_attack_hold(simv)
                continue
            s = simv.vehicle.s
            wp = command.get("wp") if isinstance(command.get("wp"), WaypointTarget) else None
            target_id = int(command["target_id"])
            self._ensure_attack_hold(simv, wp)
            if (self._attack_holds.get(simv.label) or {}).get("phase") == "descending_after_attack":
                self._step_attack_descent(simv, wp, dt)
                continue
            if self._attack_target_is_confirmed_destroyed(target_id):
                self._begin_attack_descent(simv, wp, reason="target_already_destroyed", shot_fired=False)
                self._step_attack_descent(simv, wp, dt)
                continue
            attack_target = self._resolve_attack_target(target_id)
            if attack_target is None:
                continue
            if not attack_target.alive:
                self._begin_attack_descent(simv, wp, reason="target_destroyed", shot_fired=False)
                self._step_attack_descent(simv, wp, dt)
                continue
            climbing_for_los = (self._attack_holds.get(simv.label) or {}).get("phase") == "climbing_for_los"
            if wp is not None and not climbing_for_los and not self._at_attack_popup_position(simv, wp):
                continue
            los_open = self._threat_pair_terrain_los(attack_target, simv, s)
            if wp is not None and not los_open:
                self._ensure_attack_hold(simv, wp)
                state = self._attack_holds.get(simv.label)
                if state is not None and state.get("hover_end") is None:
                    hover = _coerce_float(state.get("hover_time"), 0.0) if state.get("hover_time") is not None else 0.0
                    state["hover_end"] = float(self.sim_time) + hover if hover > 0.0 else float(self.sim_time)
                    state["restore_hover"] = 0.0
                if state is not None and state.get("hover_end") is not None and float(self.sim_time) < float(state["hover_end"]):
                    continue
            force_fire = False
            if not los_open:
                state = self._attack_holds.get(simv.label)
                if state is None:
                    continue
                state["phase"] = "climbing_for_los"
                base = float(state.get("baseAltitudeM", wp.pos[2] if wp else s.z))
                current = float(s.z)
                next_altitude = max(current, min(current + ATTACK_LOS_CLIMB_RATE_MPS * max(0.0, float(dt)), base + ATTACK_LOS_FORCE_FIRE_CLIMB_M))
                simv.vehicle.s.z = float(next_altitude)
                climbed = max(0.0, next_altitude - base)
                state["climbedM"] = float(climbed)
                state["peakAltitudeM"] = max(float(state.get("peakAltitudeM", next_altitude)), float(next_altitude))
                los_open = self._threat_pair_terrain_los(attack_target, simv, simv.vehicle.s)
                if not los_open:
                    force_fire = climbed >= ATTACK_LOS_FORCE_FIRE_CLIMB_M - ATTACK_LOS_ALTITUDE_TOLERANCE_M
                    if not force_fire:
                        self._attack_los_blocks[simv.label] = target_id
                        continue
                    state["forcedLosFire"] = True
                    state["forcedLosFireClimbedM"] = float(climbed)
            self._attack_los_blocks.pop(simv.label, None)
            weapon_type, slot, ammo = None, None, None
            requested = int(command["weapon_type"])
            preference = {1: (1, 2, 3), 2: (2, 3, 1), 3: (3, 2, 1)}.get(requested, (3, 2, 1))
            for candidate in preference:
                slot = f"type{candidate}"
                ammo = self._weapons.get(simv.label, {}).get(slot, 0)
                if ammo > 0:
                    weapon_type = candidate
                    break
            if weapon_type is None or ammo is None or ammo <= 0:
                self._begin_attack_descent(simv, wp, reason="weapon_unavailable", shot_fired=False)
                self._step_attack_descent(simv, wp, dt)
                continue
            weapon = FRIENDLY_WEAPONS[weapon_type]
            dx, dy, dz = attack_target.x - s.x, attack_target.y - s.y, attack_target.z - s.z
            if math.sqrt(dx * dx + dy * dy + dz * dz) <= 0.0:
                continue
            if (self.sim_time - self._last_vehicle_fire.get(simv.label, -1e9)) < max(0.2, float(weapon["reload"])):
                continue
            # A commanded attack is a guaranteed one-hit kill once fired through open LOS.
            attack_target.alive = False
            if attack_target.threat is not None:
                attack_target.threat.reset()
            self._forget_threat_pairs_for_target(attack_target)
            self._last_vehicle_fire[simv.label] = float(self.sim_time)
            self._weapons[simv.label][slot] = max(0, min(LAH_WEAPON_INVENTORY_MAX, ammo - 1))
            self._handle_target_destroyed(attack_target, _label_to_aircraft_id(simv.label))
            self._begin_attack_descent(
                simv, wp, reason="forced_shot_at_los_climb_limit" if force_fire else "shot_fired", shot_fired=True
            )
            self._step_attack_descent(simv, wp, dt)

    # ---------------------------------------------------------------- threats

    def _check_los_terrain(self, sx: float, sy: float, sz: float, tx: float, ty: float, tz: float) -> bool:
        key = (sx, sy, sz, tx, ty, tz)
        cached = self._terrain_los_cache.get(key)
        if cached is not None:
            return cached
        visible = _terrain_los_visible(
            sx, sy, sz, tx, ty, tz, self._height_xy, FOOTPRINT_RAY_STEP_M, ENEMY_OBSERVER_HEIGHT_M, LOS_CLEARANCE_M,
            max(LOS_SAMPLES_PER_CELL, FOOTPRINT_RAY_STEP_M / LOS_SAMPLE_STEP_M),
        )
        if len(self._terrain_los_cache) >= 256:
            self._terrain_los_cache.clear()
        self._terrain_los_cache[key] = bool(visible)
        return bool(visible)

    def _threat_pair_terrain_los(self, tgt: GroundTarget, simv: _Vehicle, state: Any) -> bool:
        key = (int(tgt.id), simv.label)
        sx, sy, sz = float(state.x), float(state.y), float(state.z)
        tx, ty, tz = float(tgt.x), float(tgt.y), float(tgt.z)
        cached = self._threat_los_cache.get(key)
        if cached is not None:
            evaluated_at, csx, csy, csz, ctx, cty, ctz, visible = cached
            aged_s = float(self.sim_time) - float(evaluated_at)
            if (
                0.0 <= aged_s < THREAT_LOS_REFRESH_S
                and math.dist((sx, sy, sz), (csx, csy, csz)) <= THREAT_LOS_MOVE_TOLERANCE_M
                and math.dist((tx, ty, tz), (ctx, cty, ctz)) <= THREAT_LOS_MOVE_TOLERANCE_M
            ):
                return bool(visible)
        visible = bool(self._check_los_terrain(sx, sy, sz, tx, ty, tz))
        self._threat_los_cache[key] = (float(self.sim_time), sx, sy, sz, tx, ty, tz, visible)
        return visible

    def _threat_pair_state_for(self, tgt: GroundTarget, label: str) -> ThreatState:
        key = (int(tgt.id), str(label))
        state = self._threat_pair_state.get(key)
        if state is None:
            state = ThreatState()
            self._threat_pair_state[key] = state
        return state

    def _forget_threat_pairs_for_target(self, tgt: GroundTarget) -> None:
        for store in (self._threat_pair_state, self._threat_los_cache):
            for key in [key for key in store if int(key[0]) == int(tgt.id)]:
                store.pop(key, None)

    def _evaluate_threats(self, dt: float) -> None:
        if not self.targets or not self.vehicles:
            return
        for tgt in self.targets:
            if not tgt.alive or tgt.threat is None or tgt.threat.weapon is None:
                continue
            max_range = float(tgt.threat.weapon.a_range or 0.0)
            if max_range <= 0.0:
                continue
            candidates = []
            for simv in self.vehicles.values():
                if not simv.alive:
                    continue
                s = simv.vehicle.s
                dx, dy, dz = tgt.x - s.x, tgt.y - s.y, tgt.z - s.z
                dist = math.sqrt(dx * dx + dy * dy + dz * dz)
                if dist <= 0.0 or dist > MAX_THREAT_RANGE_M:
                    continue
                candidates.append((dist, simv, s))
            if not candidates:
                continue
            candidates.sort(key=lambda row: (float(row[0]), str(row[1].label)))
            best, best_dist, aim = None, float("inf"), None
            for dist, simv, s in candidates:
                los = self._threat_pair_terrain_los(tgt, simv, s)
                pair_state = self._threat_pair_state_for(tgt, simv.label)
                tgt.threat.state = pair_state
                tgt.threat.detection_prob(dist, los, dt)
                if not los:
                    continue
                if aim is None:
                    aim = (float(s.x), float(s.y))
                if not pair_state.detected:
                    continue
                if best is None and dist <= max_range:
                    best, best_dist = simv, float(dist)
            if not tgt.moving and aim is not None:
                tgt.heading = math.degrees(math.atan2(aim[1] - tgt.y, aim[0] - tgt.x)) % 360.0
                tgt.heading_rate = 0.0
            if best is None:
                continue
            tgt.threat.state = self._threat_pair_state_for(tgt, best.label)
            reload_time = max(0.2, float(tgt.threat.weapon.reload or 0.0))
            if (self.sim_time - self._last_enemy_fire.get(int(tgt.id), -1e9)) < reload_time:
                continue
            p_hit = tgt.threat.kill_prob(best_dist, max(float(dt or 0.0), reload_time))
            if p_hit * ENEMY_HIT_SCALE <= 0.0:
                continue  # enemy fire is inert at DSS_KU's default SIM_ENEMY_HIT_SCALE=0 and is not ported

    # ---------------------------------------------------------------- 0401

    def _sim_timestamp_ms(self) -> int:
        return int(round(self._timestamp_anchor_ms + max(0.0, float(self.sim_time)) * 1000.0))

    def _on_mission_for(self, simv: _Vehicle) -> int:
        if simv.airframe != "uav":
            return 0
        pending = self._pending_input_advances.get(simv.aircraft_id)
        if pending is not None and self._current_input_mission_id_for(simv.aircraft_id) == pending:
            return 1
        guard_until = self._input_advance_guard_until.get(simv.label)
        if guard_until is not None and float(self.sim_time) < float(guard_until):
            return 1
        pulse = self._on_mission_pulse.get(simv.label)
        if pulse is not None and float(self.sim_time) < float(pulse):
            return 2
        tracking = self._tracking.get(simv.label)
        if tracking is not None and tracking.stage >= 1:
            return 1
        forced = self._forced.get(simv.label)
        if forced and forced.get("type") in ("hold", "rtb"):
            return 1
        ctrl = simv.controller
        if ctrl.blocked or ctrl.finished:
            return 2
        if ctrl.is_loitering:
            loiter_timer = _coerce_float(ctrl.loiter_timer, None)
            if loiter_timer is not None and math.isfinite(loiter_timer) and loiter_timer > 0.0:
                return 1
            if ctrl.targets and int(ctrl.curr_idx) >= len(ctrl.targets) - 1:
                return 2
        return 1

    def _flight_mode_for(self, simv: _Vehicle) -> int:
        forced = self._forced.get(simv.label)
        if forced and "flight_mode" in forced:
            return int(forced.get("flight_mode") or 0)
        tracking = self._tracking.get(simv.label)
        if tracking is not None and tracking.stage >= 1:
            return 9
        if self._active_formation_spec(simv) is not None:
            return 6
        ctrl = simv.controller
        current = ctrl.current_target()
        if current is not None and isinstance(current.loiter, dict):
            loiter = current.loiter
            if (loiter.get("time") or 0) or (loiter.get("radius") or 0) or (loiter.get("speed") or 0):
                return 8
        if ctrl.finished or ctrl.is_loitering:
            return 8
        return 7

    def _filming_status_for(self, simv: _Vehicle, filming_prop: Any, flying: int) -> int:
        if simv.airframe != "uav":
            return 0
        if has_active_filming(filming_prop):
            operation_mode = filming_operation_mode(filming_prop)
            if operation_mode == 2:
                return 2 if self._line_search_complete(simv) else 1
            if operation_mode == 3:
                tracking = self._tracking.get(simv.label)
                if tracking is not None and tracking.stage >= 1:
                    return 1
            if _is_direct_nadir_filming(filming_prop):
                return 1
            return 2 if int(flying) == 2 else 1
        pulse = self._filming_pulse.get(simv.label)
        return 2 if pulse is not None and float(self.sim_time) < float(pulse) else 0

    def _reported_current_waypoint_id(self, simv: _Vehicle, tracking: _Tracking | None) -> int | None:
        if tracking is not None and tracking.stage >= 1:
            return None
        current_wp = 0
        if tracking is not None and tracking.saved_wp_id is not None:
            current_wp = int(tracking.saved_wp_id)
        else:
            target = simv.controller.current_target()
            if target is not None and target.wp_id is not None:
                current_wp = _coerce_int(target.wp_id, 0)
        if tracking is None and simv.controller.finished:
            current_wp = 0
        return int(current_wp)

    def _boundary_guard_status(self, simv: _Vehicle, tracking: _Tracking | None) -> dict:
        controller = tracking.saved_controller if tracking is not None and tracking.stage >= 1 else simv.controller
        target = controller.current_target()
        active = bool(target is not None and target.boundary_guard_loop and not controller.finished)
        set_id = str(target.boundary_guard_set_id or "").strip() if active else ""
        cycle_count = max(0, _coerce_int(controller.boundary_guard_cycle_counts.get(set_id), 0)) if set_id else 0
        return {
            "boundaryGuardSetID": set_id or None,
            "boundaryGuardCycleCount": int(cycle_count),
            "boundaryGuardLoopActive": bool(active),
            "boundaryGuardSequence": _coerce_int(target.boundary_guard_sequence, None) if active else None,
            "boundaryGuardSequenceCount": _coerce_int(target.boundary_guard_sequence_count, None) if active else None,
            "boundaryGuardDurationS": _coerce_float(target.boundary_guard_duration_s, 0.0) if active else None,
        }

    def _phase(self, simv: _Vehicle) -> str:
        if self._aircraft_done(simv):
            return "done"
        controller = self._route_controller(simv)
        forced = self._forced.get(simv.label)
        if forced is not None:
            return "rtb" if forced.get("type") == "rtb" else "hold"
        if controller.blocked:
            return "hold"
        if simv.label in self._attack_holds or self._attack_order_pending(simv):
            return "attack"
        if simv.label in self._tracking:
            return "track"
        if simv.formation is not None or self._formation_by_path_id.get(_coerce_int(getattr(controller.current_target(), "path_id", None), -1)):
            return "formation"
        if controller.is_hovering:
            return "hover"
        if controller.is_loitering:
            return "loiter"
        return "route"

    def _agent_state(self, simv: _Vehicle, timestamp: int) -> dict:
        """SimulationService._build_agent_state_0401, plus the display fields phase and inputMissionID."""
        s = simv.vehicle.s
        lon, lat = self.geo.xy_to_lonlat(float(s.x), float(s.y))
        reported_pitch = simv.vehicle.reported_pitch_deg() if hasattr(simv.vehicle, "reported_pitch_deg") else float(s.pitch)
        heading = yaw_to_nav_heading_deg(float(s.yaw))
        agent: dict[str, Any] = {
            "aircraftID": int(simv.aircraft_id),
            "isUnmanned": simv.airframe == "uav",
            "coordinate": {"latitude": float(lat), "longitude": float(lon), "altitude": int(round(float(s.z)))},
            "velocity": {"speed": float(s.u), "heading": heading},
            "attitude": {
                "roll": max(-180.0, min(180.0, float(s.roll))),
                "pitch": max(-90.0, min(90.0, float(reported_pitch))),
                "yaw": heading,
            },
            "fuel": float(max(0.0, FUEL_FULL * (1.0 - max(0.0, float(self.sim_time)) / FUEL_ENDURANCE_S))),
            "health": 1 if simv.alive else 2,
            "lastSignalTime": int(timestamp - TELEMETRY_STALENESS_MS),
        }
        if simv.airframe == "uav":
            tracking = self._tracking.get(simv.label)
            target_id = self._assign_0402_target_id(tracking.target) if tracking and tracking.stage >= 1 and tracking.target.alive else 0
            flight_mode = int(self._flight_mode_for(simv))
            flying = int(self._on_mission_for(simv))
            camera = simv.camera
            filming_prop = camera.filming
            current_wp = self._reported_current_waypoint_id(simv, tracking)
            unmanned: dict[str, Any] = {
                "currentWaypointID": {"waypointID": int(current_wp)} if current_wp is not None else None,
                "flightMode": flight_mode,
                "targetFollowing": {"targetID": int(target_id)} if target_id > 0 else None,
                "payloadHealth": 1,
                "fuelWarning": 0,
                "flying": flying,
            }
            unmanned.update(self._boundary_guard_status(simv, tracking))
            if flight_mode == 8:
                ctrl = simv.controller
                center = ctrl.loiter_center if ctrl.is_loitering else None
                current = ctrl.current_target()
                if center is None and current is not None:
                    center = current.pos
                if center is None:
                    center = (float(s.x), float(s.y), float(s.z))
                c_lon, c_lat = self.geo.xy_to_lonlat(float(center[0]), float(center[1]))
                unmanned["loiterCoordinate"] = {"latitude": float(c_lat), "longitude": float(c_lon), "altitude": int(round(float(center[2])))}
            sensor: dict[str, Any] = {"filming": int(self._filming_status_for(simv, filming_prop, flying))}
            if has_active_filming(filming_prop):
                operation_mode = _coerce_int(filming_prop.get("operationMode") or filming_prop.get("operationalMode"), None)
                sensor_type = _coerce_int(filming_prop.get("sensorType"), None) if filming_prop.get("sensorType") is not None else None
                fov = filming_prop.get("fieldOfView") or filming_prop.get("fov")
                fov = _coerce_float(fov, None) if fov is not None else None
                if operation_mode is not None:
                    sensor["operationalMode"] = int(operation_mode)
                if sensor_type is not None:
                    sensor["sensorType"] = int(sensor_type)
                if fov is not None:
                    sensor["fov"] = float(fov)
                center = camera.target if camera.target is not None else self._default_target(simv)
                center_point = (float(center[0]), float(center[1]), float(center[2]))
                footprint = None
                if fov is not None and fov > 0.0:
                    footprint = self._reported_footprint(simv, center, float(fov))
                    if footprint is not None:
                        center_point = footprint.center_hit
                c_lon, c_lat = self.geo.xy_to_lonlat(float(center_point[0]), float(center_point[1]))
                sensor["centerCoordinate"] = {"latitude": float(c_lat), "longitude": float(c_lon), "altitude": int(round(float(center_point[2])))}
                if footprint is not None and footprint.corners:
                    corners = []
                    for px, py, pz in footprint.corners:
                        p_lon, p_lat = self.geo.xy_to_lonlat(float(px), float(py))
                        corners.append({"latitude": float(p_lat), "longitude": float(p_lon), "altitude": int(round(float(pz)))})
                    sensor["footprintCornerList"] = corners
            unmanned["sensorInfo"] = sensor
            agent["unmannedInfo"] = unmanned
        else:
            agent["mannedInfo"] = {
                "weapons": dict(self._weapons.get(simv.label, LAH_WEAPON_INVENTORY)),
                "datalinkStatus": {"isConnectedToUAV1": True, "isConnectedToUAV2": True, "isConnectedToUAV3": True},
            }
        agent["phase"] = self._phase(simv)
        agent["inputMissionID"] = self._current_input_mission_id_for(simv.aircraft_id)
        forced = self._forced.get(simv.label)
        agent["command"] = forced["type"] if forced else None
        if simv.airframe == "lah":
            agent["attackTargetID"] = self._attack_target_of(simv)
        return agent

    def _attack_target_of(self, simv: _Vehicle) -> int | None:
        """The 0402 targetID of the attack the LAH is on: armed, popping up, descending after the
        shot, or on its way to the armed waypoint of an assign_attack order."""
        hold = self._attack_holds.get(simv.label)
        wp = hold.get("wp") if isinstance(hold, dict) else None
        if not isinstance(wp, WaypointTarget):
            command = self._current_attack_command(simv)
            if command is not None:
                return int(command["target_id"])
            wp = self._attack_orders.get(simv.label) if self._attack_order_pending(simv) else None
        attack = wp.attack if wp is not None and isinstance(wp.attack, dict) else None
        target_id = _coerce_int(attack.get("targetID") or attack.get("TargetID") or attack.get("targetId"), None) if attack else None
        return int(target_id) if target_id is not None and target_id > 0 else None

    def _attack_assignments(self) -> dict[int, list[dict]]:
        """SimulationService._collect_target_attack_assignments: every attack waypoint of every LAH
        route, by target, the most urgent first."""
        assignments: dict[int, list[dict]] = {}
        for simv in self.vehicles.values():
            if not simv.alive or simv.airframe != "lah":
                continue
            ctrl = simv.controller
            current = ctrl.current_target()
            curr_idx = int(ctrl.curr_idx)
            hold = self._attack_holds.get(simv.label)
            los_block = self._attack_los_blocks.get(simv.label)
            for index, wp in enumerate(ctrl.targets):
                attack = wp.attack if isinstance(wp.attack, dict) else None
                target_id = _coerce_int(attack.get("targetID") or attack.get("TargetID") or attack.get("targetId"), None) if attack else None
                if target_id is None or target_id <= 0:
                    continue
                status = "queued"
                if wp.is_done or index < curr_idx:
                    status = "passed"
                elif wp is current or index == curr_idx:
                    status = "approaching"
                if isinstance(hold, dict) and hold.get("wp") is wp:
                    if str(hold.get("phase") or "armed") == "descending_after_attack":
                        status = "returning_after_shot"
                    elif los_block is not None and int(los_block) == int(target_id):
                        status = "los_blocked"
                    elif float(hold.get("climbedM", 0.0) or 0.0) > 0.5:
                        status = "popup_climb"
                    else:
                        status = "attack_hold"
                assignments.setdefault(int(target_id), []).append(
                    {"aircraftID": int(simv.aircraft_id), "status": status, "queuePosition": max(0, index - curr_idx)}
                )
        for rows in assignments.values():
            rows.sort(key=lambda row: (ATTACK_STATUS_PRIORITY.get(row["status"], 99), row["queuePosition"], row["aircraftID"]))
        return assignments

    def _engagement_state(self, target: GroundTarget, assignments: list[dict]) -> str:
        """SimulationService._target_to_dict engagementState (the ENGAGE tab), without the
        monitoring process's destroyed_verification_pending."""
        if target.attacked_sim_time is not None and math.isfinite(float(target.attacked_sim_time)):
            return "attack_completed"
        if not target.alive:
            return "destroyed_without_attack_evidence"
        if assignments and all(row["status"] == "passed" for row in assignments):
            return "attack_passed_target_alive"
        if assignments:
            return str(assignments[0]["status"])
        if self._tracking_target_owner.get(int(target.id)):
            return "tracking_without_attack"
        if target.first_tracked_sim_time is not None:
            return "detected_unassigned"
        return "undetected"

    def _target_state(self, target: GroundTarget, assignments: dict[int, list[dict]] | None = None) -> dict:
        """One 0402 targetList row for every target, from the table the SIM published, with where
        it stands in the engagement (DSS_KU's ENGAGE tab)."""
        raw_id = int(target.id)
        report_id = self._target_id_map_0402.get(raw_id, raw_id)
        published = self._target_snapshot_0402.get(int(report_id))
        entry: dict[str, Any] = {
            "targetID": int(report_id),
            "targetType": int(target.type_id or 0),
            "coordinate": self._target_coordinate(target),
            "targetInFrame": int(published.get("targetInFrame") or 0) if published else 0,
            "isDestroyed": int(published.get("isDestroyed") or 0) if published else int(not target.alive),
            "threat": float(published.get("threat") or 0.0) if published else 0.0,
        }
        watcher = published.get("watcher") if published else None
        if isinstance(watcher, dict) and watcher.get("aircraftID") is not None:
            entry["watcher"] = {"aircraftID": int(watcher["aircraftID"])}
        entry["detected"] = raw_id in self._discovered_raw_target_ids
        rows = (assignments or {}).get(int(report_id), [])
        state = self._engagement_state(target, rows)
        entry["engagement"] = ENGAGEMENT_STAGES.get(state, "assigned")
        entry["engagementState"] = state
        entry["trackedBy"] = _label_to_aircraft_id(self._tracking_target_owner.get(raw_id) or "")
        entry["assignedTo"] = int(rows[0]["aircraftID"]) if rows else None
        entry["ignored"] = self._target_is_ignored_in_info(int(report_id))
        return entry

    def snapshot(self) -> dict:
        """The run now: 0401 agentStateList and 0402 targetList (fresh dicts every call).

        missionComplete: every aircraft still on the run's input mission holds at its end (what the
        run moves on from, and what DSS_KU's 0503 announced); allMissionsComplete: every route is
        over (finished).
        """
        timestamp = self._sim_timestamp_ms()
        assignments = self._attack_assignments() if self.targets else {}
        return {
            "simTimeS": float(self.sim_time),
            "timestamp": int(timestamp),
            "finished": bool(self.finished),
            "currentInputMissionID": self._run_input_mission(),
            "inputMissionIDs": list(self._input_order),
            "missionComplete": bool(self._mission_complete()),
            "allMissionsComplete": bool(self.finished),
            "agentStateList": [self._agent_state(simv, timestamp) for simv in self.vehicles.values()] if self.geo else [],
            "targetList": [self._target_state(target, assignments) for target in self.targets] if self.geo else [],
        }
