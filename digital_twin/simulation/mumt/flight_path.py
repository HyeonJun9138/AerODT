"""Reads an ICD FlightPath into WaypointTargets and places a vehicle at the start of its route.

Ported from DSS_KU modules/sim/runtime/sim_service.py (v1.7.69): the per-waypoint parsing of
load_mission and the per-path part of _build_vehicles. Waypoints keep the ICD keys (waypointID,
coordinate{latitude,longitude,altitude}, speed, waypointPassType, loiter, hovering,
filmingProperty, attack, isDone, nextWaypointID). Mission-level work (ordering paths across
IndividualMissionPlans, input-mission blocks, the boundary-guard set across child paths,
tracking overrides) belongs to the mission loop, which passes its results in as mission_meta
and guard_contract. An invalid LAH altitude falls back to ground + 200 m as in DSS_KU.
"""
from __future__ import annotations

import math
from typing import Any, Iterable

from .geo import GeoConverter, Ground
from .waypoint_guidance import WaypointGuidance, WaypointTarget

LAH_FALLBACK_HEIGHT_ABOVE_GROUND_M = 200.0

_BOUNDARY_GUARD_CONTRACT_FIELDS: dict[str, tuple[str, ...]] = {
    "loop": ("boundaryGuardLoop", "boundary_guard_loop"),
    "loop_version": ("boundaryGuardLoopVersion", "boundary_guard_loop_version"),
    "set_id": ("boundaryGuardSetID", "boundary_guard_set_id"),
    "sequence": ("boundaryGuardSequence", "boundary_guard_sequence"),
    "sequence_count": ("boundaryGuardSequenceCount", "boundary_guard_sequence_count"),
    "duration_s": ("boundaryGuardDurationS", "boundary_guard_duration_s"),
    "cycle_first_wp_id": ("boundaryGuardCycleFirstWaypointID", "boundary_guard_cycle_first_wp_id"),
    "cycle_last_wp_id": ("boundaryGuardCycleLastWaypointID", "boundary_guard_cycle_last_wp_id"),
}

_DONUT_LOOP_CONTRACT_FIELDS: dict[str, tuple[str, ...]] = {
    "donut_loop": ("donutLoop", "donut_loop"),
    "donut_loop_version": ("donutLoopVersion", "donut_loop_version"),
    "donut_loop_set_id": ("donutLoopSetID", "donut_loop_set_id"),
    "donut_loop_lap_id": ("donutLoopLapID", "donut_loop_lap_id"),
    "donut_loop_pass_index": ("donutLoopPassIndex", "donut_loop_pass_index"),
    "donut_loop_pass_count": ("donutLoopPassCount", "donut_loop_pass_count"),
    "donut_loop_duration_s": ("donutLoopDurationS", "donut_loop_duration_s"),
    "donut_loop_rotation_direction": ("donutLoopRotationDirection", "donut_loop_rotation_direction"),
}


def _coerce_int(value: Any, default: int | None) -> int | None:
    try:
        return int(value)
    except Exception:
        return default


def _coerce_float(value: Any, default: float | None) -> float | None:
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


def _get_ci_present(mapping: Any, *keys: str) -> tuple[bool, Any]:
    """Case-insensitive lookup that keeps an explicit False."""
    if not isinstance(mapping, dict):
        return False, None
    for key in keys:
        if key in mapping:
            return True, mapping[key]
    lowered = {str(key).lower(): value for key, value in mapping.items()}
    for key in keys:
        lowered_key = str(key).lower()
        if lowered_key in lowered:
            return True, lowered[lowered_key]
    return False, None


def airframe_for_aircraft(aircraft_id: int) -> str:
    """aircraftID 1-3 are LAH, everything else flies as a UAV."""
    return "lah" if 1 <= int(aircraft_id) <= 3 else "uav"


def extract_waypoints(flight_path: dict) -> list[dict]:
    for key in ("lahWaypointList", "uavWaypointList", "waypointList"):
        lst = flight_path.get(key)
        if isinstance(lst, list):
            return lst
    return []


def order_waypoints(raw: list[dict]) -> list[dict]:
    """Follow nextWaypointID from the waypoint nobody points at; leftovers keep their order."""
    if not raw:
        return []
    by_id: dict[int, dict] = {}
    next_ids: set[int] = set()
    for wp in raw:
        if not isinstance(wp, dict):
            continue
        wid = wp.get("waypointID") or wp.get("WaypointID")
        if wid is None:
            continue
        try:
            wid_i = int(wid)
        except Exception:
            continue
        by_id[wid_i] = wp
        nxt = wp.get("nextWaypointID") or wp.get("NextWaypointID")
        if nxt is None:
            continue
        try:
            nxt_i = int(nxt)
        except Exception:
            continue
        if nxt_i > 0:
            next_ids.add(nxt_i)

    if not by_id:
        return list(raw)

    start_id = next((wid for wid in by_id if wid not in next_ids), None)
    ordered: list[dict] = []
    visited: set[int] = set()
    if start_id is not None:
        curr = start_id
        while curr and curr in by_id and curr not in visited:
            wp = by_id[curr]
            ordered.append(wp)
            visited.add(curr)
            nxt = wp.get("nextWaypointID") or wp.get("NextWaypointID")
            try:
                curr = int(nxt)
            except Exception:
                break
            if curr == 0:
                break

    for wp in raw:
        if not isinstance(wp, dict):
            continue
        wid = wp.get("waypointID") or wp.get("WaypointID")
        if wid is None:
            ordered.append(wp)
            continue
        try:
            wid_i = int(wid)
        except Exception:
            ordered.append(wp)
            continue
        if wid_i not in visited:
            ordered.append(wp)
    return ordered


def _extract_coord(item: dict) -> tuple[float, float, float | None] | None:
    coord = item.get("coordinate") or item.get("Coordinate")
    if not isinstance(coord, dict):
        return None
    lat = coord.get("latitude") if "latitude" in coord else coord.get("Latitude")
    lon = coord.get("longitude") if "longitude" in coord else coord.get("Longitude")
    alt = coord.get("altitude") if "altitude" in coord else coord.get("Altitude")
    if lat is None or lon is None:
        return None
    try:
        return float(lat), float(lon), (float(alt) if alt is not None else None)
    except Exception:
        return None


def _pass_type(item: dict) -> int | None:
    pass_type = item.get("waypointPassType") or item.get("WaypointPassType")
    try:
        return int(pass_type) if pass_type is not None else None
    except Exception:
        return None


def _override_coord_for_loiter(
    wp: dict, coord: tuple[float, float, float | None]
) -> tuple[float, float, float | None]:
    """A loiter (pass type 2) that designates a point (mode 1) circles that point at flight altitude."""
    if (_pass_type(wp) or 0) != 2:
        return coord
    filming = wp.get("filmingProperty")
    if not isinstance(filming, dict):
        return coord
    try:
        op_mode_val = int(filming.get("operationMode") or filming.get("operationalMode"))
    except Exception:
        op_mode_val = 0
    if op_mode_val != 1:
        return coord
    coord_orient = filming.get("coordinateOrientation") or filming.get("CoordinateOrientation")
    if not isinstance(coord_orient, dict):
        return coord
    coord_item = coord_orient.get("coordinate") or coord_orient.get("Coordinate")
    if not isinstance(coord_item, dict):
        return coord
    lat = coord_item.get("latitude") if "latitude" in coord_item else coord_item.get("Latitude")
    lon = coord_item.get("longitude") if "longitude" in coord_item else coord_item.get("Longitude")
    alt = coord_item.get("altitude") if "altitude" in coord_item else coord_item.get("Altitude")
    if lat is None or lon is None:
        return coord
    try:
        lat_v = float(lat)
        lon_v = float(lon)
        alt_v = coord[2] if coord[2] is not None else (float(alt) if alt is not None else None)
    except Exception:
        return coord
    return lat_v, lon_v, alt_v


def _extract_hover_time(item: dict) -> float | None:
    hover = item.get("hovering") or item.get("Hovering") or item.get("hover_prop") or item.get("hoveringProperty") or {}
    if isinstance(hover, dict):
        val = hover.get("time") or hover.get("Time")
        if val is not None:
            try:
                return float(val)
            except Exception:
                return None
    for key in ("hover_time", "hoverTime", "hover"):
        if key in item and item[key] is not None:
            try:
                return float(item[key])
            except Exception:
                return None
    return None


def _extract_loiter(item: dict) -> dict | None:
    loiter = (
        item.get("loiter")
        or item.get("Loiter")
        or item.get("loiterProperty")
        or item.get("LoiterProperty")
        or item.get("loiter_prop")
    )
    return loiter if isinstance(loiter, dict) else None


def _normalize_loiter(item: dict) -> dict | None:
    """Pass type 2 always loiters: fill radius 400 m, 30 s, 30 m/s, direction 1 where missing."""
    loiter = _extract_loiter(item)
    if _pass_type(item) != 2:
        return loiter
    loiter = dict(loiter) if isinstance(loiter, dict) else {}
    loiter.setdefault("radius", 400)
    loiter.setdefault("time", 30)
    loiter.setdefault("speed", 30)
    loiter.setdefault("direction", 1)
    return loiter


def is_post_attack_assignment_hold(*sources: Any) -> bool:
    for source in sources:
        if not isinstance(source, dict):
            continue
        if _coerce_bool(
            _get_ci(
                source,
                "postAttackBoundaryHold",
                "post_attack_boundary_hold",
                "postAttackStationHold",
                "post_attack_station_hold",
                "attackCompletionBoundaryHold",
                "attack_completion_boundary_hold",
                "complete_loiter_after_assignment",
            ),
            False,
        ):
            return True
    return False


def _post_attack_assignment_seconds(*sources: Any) -> float | None:
    if not is_post_attack_assignment_hold(*sources):
        return None
    for source in sources:
        if not isinstance(source, dict):
            continue
        loiter = _extract_loiter(source)
        if isinstance(loiter, dict):
            duration = _coerce_float(_get_ci(loiter, "time"), 0.0)
            if math.isfinite(duration) and duration > 0.0:
                return float(duration)
    for source in sources:
        if not isinstance(source, dict):
            continue
        duration = _coerce_float(_get_ci(source, "eta", "ETA"), 0.0)
        if math.isfinite(duration) and duration > 0.0:
            return float(duration)
    return None


def boundary_guard_contract(*sources: Any) -> dict[str, Any]:
    """The boundary-loop contract in wire names; earlier sources win, an explicit False counts."""
    result: dict[str, Any] = {"loop_present": False}
    for source in sources:
        if not isinstance(source, dict):
            continue
        nested = _get_ci(source, "boundaryGuard", "boundary_guard")
        candidates = (source, nested) if isinstance(nested, dict) else (source,)
        for candidate in candidates:
            for name, aliases in _BOUNDARY_GUARD_CONTRACT_FIELDS.items():
                if name in result:
                    continue
                present, value = _get_ci_present(candidate, *aliases)
                if not present:
                    continue
                if name == "loop":
                    result[name] = _coerce_bool(value, False)
                    result["loop_present"] = True
                elif name == "set_id":
                    result[name] = str(value or "").strip() or None
                elif name == "duration_s":
                    parsed = _coerce_float(value, 0.0)
                    result[name] = parsed if parsed > 0.0 else None
                else:
                    result[name] = _coerce_int(value, None)
    return result


def boundary_guard_wp_fields(wp: dict, contract: dict | None) -> dict[str, Any]:
    """WaypointTarget boundary-guard fields from a waypoint and its resolved path contract."""
    resolved = dict(contract or {})
    wp_contract = boundary_guard_contract(wp)
    for name in _BOUNDARY_GUARD_CONTRACT_FIELDS:
        if name in wp_contract:
            resolved[name] = wp_contract[name]
    if bool(wp_contract.get("loop_present")):
        resolved["loop_present"] = True
    return {
        "next_wp_id": _coerce_int(_get_ci(wp, "nextWaypointID", "NextWaypointID"), None),
        "boundary_guard_loop": bool(resolved.get("loop", False)),
        "boundary_guard_loop_version": resolved.get("loop_version"),
        "boundary_guard_set_id": resolved.get("set_id"),
        "boundary_guard_sequence": resolved.get("sequence"),
        "boundary_guard_sequence_count": resolved.get("sequence_count"),
        "boundary_guard_duration_s": resolved.get("duration_s"),
        "boundary_guard_cycle_first_wp_id": resolved.get("cycle_first_wp_id"),
        "boundary_guard_cycle_last_wp_id": resolved.get("cycle_last_wp_id"),
    }


def donut_loop_contract(*sources: Any) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for source in sources:
        if not isinstance(source, dict):
            continue
        for name, aliases in _DONUT_LOOP_CONTRACT_FIELDS.items():
            if name in result:
                continue
            present, value = _get_ci_present(source, *aliases)
            if not present:
                continue
            if name == "donut_loop":
                result[name] = _coerce_bool(value, False)
            elif name in {"donut_loop_set_id", "donut_loop_lap_id", "donut_loop_rotation_direction"}:
                result[name] = str(value or "").strip() or None
            elif name == "donut_loop_duration_s":
                result[name] = _coerce_float(value, None)
            else:
                result[name] = _coerce_int(value, None)
    return result


def _lah_altitude(lat: float, lon: float, alt: float | None, ground: Ground | None) -> float:
    """Keep a valid planner MSL altitude; recover a missing or invalid one from the terrain."""
    try:
        altitude_msl = float(alt) if alt is not None else float("nan")
    except (TypeError, ValueError):
        altitude_msl = float("nan")
    if math.isfinite(altitude_msl) and altitude_msl > 0.0:
        return altitude_msl
    height = ground(lat, lon) if ground is not None else None
    ground_m = float(height) if height is not None and math.isfinite(float(height)) else 0.0
    return ground_m + LAH_FALLBACK_HEIGHT_ABOVE_GROUND_M


def waypoint_lonlats(flight_path: dict) -> list[tuple[float, float]]:
    """(lon, lat) of the waypoints targets_from_flight_path keeps, in route order (DSS_KU averages
    these over a whole plan for its local frame before converting any waypoint)."""
    out: list[tuple[float, float]] = []
    for wp in order_waypoints(extract_waypoints(flight_path)):
        if not isinstance(wp, dict):
            continue
        coord = _extract_coord(wp)
        if coord is None:
            continue
        lat, lon, _alt = _override_coord_for_loiter(wp, coord)
        out.append((lon, lat))
    return out


def targets_from_flight_path(
    flight_path: dict,
    geo: GeoConverter,
    *,
    airframe: str | None = None,
    ground: Ground | None = None,
    sep_m: float | None = None,
    mission_meta: dict | None = None,
    guard_contract: dict | None = None,
) -> list[WaypointTarget]:
    """The WaypointTargets of one FlightPath (its waypointList, uavWaypointList or lahWaypointList).

    airframe defaults from aircraftID (or the pathID's leading digit). mission_meta carries the
    IndividualMissionPlan entry (input_mission_id, ..., complete_loiter_after_assignment) and
    guard_contract the boundary-guard contract resolved across the set's child paths.
    """
    meta = mission_meta if isinstance(mission_meta, dict) else {}
    path_id = _coerce_int(flight_path.get("pathID"), None)
    if airframe is None:
        aircraft_id = _coerce_int(flight_path.get("aircraftID"), None)
        if aircraft_id is None and path_id is not None:
            aircraft_id = _coerce_int(str(path_id)[0], 0)
        airframe = airframe_for_aircraft(aircraft_id or 0)
    waypoints = order_waypoints(extract_waypoints(flight_path))
    targets: list[WaypointTarget] = []
    for wp_index, wp in enumerate(waypoints):
        if not isinstance(wp, dict):
            continue
        coord = _extract_coord(wp)
        if coord is None:
            continue
        lat, lon, alt = _override_coord_for_loiter(wp, coord)
        speed = _coerce_float(wp.get("speed"), None) if wp.get("speed") is not None else None
        wp_id = wp.get("waypointID") or wp.get("WaypointID")
        wp_id = _coerce_int(wp_id, None) if wp_id is not None else None
        attack = wp.get("attack") or wp.get("Attack") or wp.get("attackProperty") or wp.get("attack_prop")
        if airframe == "lah":
            alt = _lah_altitude(lat, lon, alt, ground)
        is_terminal = wp_index == len(waypoints) - 1
        assignment_hold = bool(
            is_post_attack_assignment_hold(wp)
            or (is_terminal and (meta.get("complete_loiter_after_assignment") or is_post_attack_assignment_hold(flight_path)))
        )
        x, y = geo.lonlat_to_xy(lon, lat)
        targets.append(
            WaypointTarget(
                pos=(x, y, float(alt) if alt is not None else 0.0),
                speed=speed,
                filming=wp.get("filmingProperty"),
                wp_id=wp_id,
                is_done=_coerce_bool(wp.get("isDone"), False),
                hover_time=_extract_hover_time(wp),
                loiter=_normalize_loiter(wp),
                attack=attack if isinstance(attack, dict) else None,
                input_mission_id=meta.get("input_mission_id"),
                input_mission_type=meta.get("input_mission_type"),
                region_type=meta.get("region_type"),
                individual_mission_id=meta.get("individual_mission_id"),
                individual_mission_type=meta.get("individual_mission_type"),
                pattern_type=meta.get("pattern_type"),
                path_id=path_id,
                pass_type=_pass_type(wp),
                sep_m=sep_m,
                area_coverage_pass=wp.get("areaCoveragePass") or wp.get("AreaCoveragePass"),
                area_coverage_turn_phase=(
                    wp.get("areaTurnPhase")
                    or wp.get("AreaTurnPhase")
                    or wp.get("areaCoverageTurnPhase")
                    or wp.get("AreaCoverageTurnPhase")
                ),
                area_turn_role=wp.get("areaTurnRole") or wp.get("AreaTurnRole"),
                complete_loiter_after_assignment=assignment_hold,
                assignment_completion_seconds=(
                    _post_attack_assignment_seconds(meta, flight_path, wp) if assignment_hold else None
                ),
                **donut_loop_contract(wp, flight_path, meta),
                **boundary_guard_wp_fields(wp, guard_contract),
            )
        )
    return targets


def is_executable_single_waypoint_path(targets: Iterable[WaypointTarget]) -> bool:
    """A one-waypoint route still runs when it holds (pass type 2 loiter, post-attack hold) or sweeps."""
    targets = list(targets)
    if len(targets) != 1:
        return False
    waypoint = targets[0]
    if bool(waypoint.is_done):
        return False
    if _coerce_int(waypoint.pass_type, 0) == 2 and isinstance(waypoint.loiter, dict):
        return True
    if bool(waypoint.complete_loiter_after_assignment):
        return True
    filming = waypoint.filming
    if not isinstance(filming, dict):
        return False
    line_search = filming.get("lineSearch") or filming.get("LineSearch")
    if not isinstance(line_search, dict):
        return False
    sweep_coordinates = line_search.get("coordinateList") or line_search.get("CoordinateList")
    return bool(isinstance(sweep_coordinates, list) and sweep_coordinates)


def is_executable_route(targets: Iterable[WaypointTarget]) -> bool:
    """DSS_KU builds a vehicle for a route of two or more waypoints, or one executable waypoint."""
    targets = list(targets)
    return len(targets) >= 2 or is_executable_single_waypoint_path(targets)


def place_at_route_start(guidance: WaypointGuidance, *, spawn: tuple[float, float, float] | None = None) -> None:
    """Put the vehicle at its spawn (or the first waypoint), facing along the route, at the first
    waypoint's speed, and make the first not-done waypoint current (DSS_KU _build_vehicles)."""
    targets = guidance.targets
    if not targets:
        return
    state = guidance.uav.s
    first = targets[0].pos

    def face(dx: float, dy: float) -> bool:
        if abs(dx) + abs(dy) > 1e-6:
            state.yaw = (math.degrees(math.atan2(-dy, dx)) + 360.0) % 360.0
            return True
        return False

    if spawn is not None:
        state.x, state.y, state.z = float(spawn[0]), float(spawn[1]), float(spawn[2])
        if not face(first[0] - state.x, first[1] - state.y) and len(targets) >= 2:
            face(targets[1].pos[0] - first[0], targets[1].pos[1] - first[1])
    else:
        state.x, state.y, state.z = float(first[0]), float(first[1]), float(first[2])
        if len(targets) >= 2:
            face(targets[1].pos[0] - first[0], targets[1].pos[1] - first[1])
    init_speed = targets[0].speed if targets[0].speed is not None else guidance.speed_target
    if init_speed is not None:
        try:
            state.u = float(init_speed)
        except Exception:
            pass
    first_active_idx = next((idx for idx, target in enumerate(targets) if not target.is_done), 0)
    guidance.curr_idx = int(first_active_idx)
    guidance._closest_wp_idx = int(first_active_idx)
