"""Camera (EO/IR gimbal) operation modes: where the sensor looks on each step.

Ported from DSS_KU modules/sim/runtime/operation_mode/*.py (v1.7.69): 1 coordinate designate,
2 line search along filmingProperty.lineSearch.coordinateList at searchSpeed, 3 auto-tracking
placeholder, 4 and 6 aircraft-fixed gimbal (6 is the Type-5 fixed nadir with mode 4's
projection). CameraTask is the plain path of SimulationService._update_filming_target: no ROI
focus, target tracking or Shinil camera response. That response is off in DSS_KU, where it only
re-normalised the aim point (identical to ~1e-12 m, except that it pushed an aim point closer
than 1 m out to 1 m); here the mode's aim point is used as is.

Terrain comes from ground(lat, lon) through the context; without a value the ground is 0 m,
as in DSS_KU.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any

from .geo import GeoConverter, Ground

TargetCoord = tuple[float, float, float]


@dataclass
class OperationContext:
    """Shared dependencies passed into each filming mode."""

    geo: GeoConverter | None
    ground: Ground | None = None
    use_aircraft_attitude: bool = False

    def ground_height(self, x: float, y: float) -> float:
        if self.geo is None:
            return 0.0
        height = self.geo.ground_height(self.ground, x, y)
        return 0.0 if height is None else height

    def default_target(self, vehicle: Any) -> TargetCoord:
        """Straight down to the ground under the aircraft."""
        s = vehicle.s
        return (float(s.x), float(s.y), float(self.ground_height(s.x, s.y)))


@dataclass
class OperationResult:
    """Result of applying an operation mode for one simulation step."""

    target: TargetCoord | None
    state: Any = None
    debug: Any = None
    reset_debug: bool = False


@dataclass
class OperationMode:
    """Base class for filming operation modes."""

    mode_id: int

    def apply(
        self,
        *,
        uav: Any,
        filming_prop: dict,
        ctx: OperationContext,
        dt: float,
        current_wp_id: int | None,
        prev_state: Any,
    ) -> OperationResult:
        raise NotImplementedError


@dataclass
class ModeCoordinateDesignate(OperationMode):
    """Mode 1: look at filmingProperty.coordinateOrientation.coordinate."""

    mode_id: int = 1

    def apply(self, *, uav, filming_prop, ctx, dt, current_wp_id, prev_state) -> OperationResult:
        coord_orient = filming_prop.get("coordinateOrientation") or {}
        coord = coord_orient.get("coordinate") or {}
        lon = coord.get("longitude")
        lat = coord.get("latitude")
        alt = coord.get("altitude", 0.0)

        if lon is None or lat is None:
            return OperationResult(target=ctx.default_target(uav), state=None)

        try:
            x, y = ctx.geo.lonlat_to_xy(lon, lat)
            if alt is None or float(alt) == 0.0:
                z = ctx.ground_height(x, y)
            else:
                z = float(alt)
            return OperationResult(target=(float(x), float(y), float(z)), state=None)
        except Exception:
            return OperationResult(target=ctx.default_target(uav), state=None)


@dataclass
class ModeLineSearch(OperationMode):
    """Mode 2: sweep the aim point along lineSearch.coordinateList at searchSpeed."""

    mode_id: int = 2

    def _geometry_signature(self, line_search: dict) -> tuple[tuple[float, float, float], ...]:
        signature: list[tuple[float, float, float]] = []
        for coord in line_search.get("coordinateList") or []:
            if not isinstance(coord, dict):
                continue
            lon = coord.get("longitude")
            lat = coord.get("latitude")
            alt = coord.get("altitude", 0.0)
            if lon is None or lat is None:
                continue
            try:
                signature.append((float(lon), float(lat), float(alt or 0.0)))
            except (TypeError, ValueError):
                continue
        return tuple(signature)

    def _convert_points(self, line_search: dict, ctx: OperationContext) -> list[TargetCoord]:
        pts: list[TargetCoord] = []
        for coord in line_search.get("coordinateList") or []:
            lon = coord.get("longitude")
            lat = coord.get("latitude")
            alt = coord.get("altitude", 0.0)
            if lon is None or lat is None:
                continue
            try:
                x, y = ctx.geo.lonlat_to_xy(lon, lat)
                if alt is None or float(alt) == 0.0:
                    z = ctx.ground_height(x, y)
                else:
                    z = float(alt)
                pts.append((float(x), float(y), float(z)))
            except Exception:
                continue
        return pts

    def apply(self, *, uav, filming_prop, ctx, dt, current_wp_id, prev_state) -> OperationResult:
        line_search = filming_prop.get("lineSearch") or {}
        geometry_signature = self._geometry_signature(line_search)
        state = prev_state

        if (
            not isinstance(state, dict)
            or state.get("wp_id") != current_wp_id
            or state.get("geometry_signature") != geometry_signature
        ):
            pts = self._convert_points(line_search, ctx)
            segs = [(pts[i], pts[i + 1]) for i in range(len(pts) - 1)]
            if not segs:
                return OperationResult(target=ctx.default_target(uav), state=None, debug=None, reset_debug=True)
            state = {
                "segments": segs,
                "seg_idx": 0,
                "seg_t": 0.0,
                "speed": float(line_search.get("searchSpeed", 0.0) or 0.0),
                "wp_id": current_wp_id,
                "geometry_signature": geometry_signature,
                "seg_elapsed": 0.0,
            }

        # A plan reload may change speed or FOV while keeping the same scan geometry.
        state["speed"] = float(line_search.get("searchSpeed", 0.0) or 0.0)

        segs = state.get("segments") or []
        if not segs:
            return OperationResult(target=ctx.default_target(uav), state=None, debug=None, reset_debug=True)

        seg_idx = int(state.get("seg_idx", 0))
        seg_t = float(state.get("seg_t", 0.0))
        speed = max(0.0, float(state.get("speed", 0.0)))
        seg_elapsed = float(state.get("seg_elapsed", 0.0))

        dt_left = max(0.0, float(dt or 0.0))
        while dt_left > 0.0 and seg_idx < len(segs):
            p0, p1 = segs[seg_idx]
            seg_len = math.dist(p0, p1)
            if seg_len < 1e-6 or speed <= 0.0:
                seg_idx += 1
                seg_t = 0.0
                seg_elapsed = 0.0
                continue

            remain_dist = (1.0 - seg_t) * seg_len
            time_to_finish = remain_dist / speed
            consume_dt = min(dt_left, time_to_finish)
            seg_elapsed += consume_dt
            seg_t += (speed * consume_dt) / seg_len
            dt_left -= consume_dt

            if seg_t >= 1.0 - 1e-9:
                seg_idx += 1
                seg_t = 0.0
                seg_elapsed = 0.0

        if seg_idx >= len(segs):
            seg_idx = max(0, len(segs) - 1)
            seg_t = 1.0

        p0, p1 = segs[seg_idx]
        target = (
            p0[0] + (p1[0] - p0[0]) * seg_t,
            p0[1] + (p1[1] - p0[1]) * seg_t,
            p0[2] + (p1[2] - p0[2]) * seg_t,
        )

        state["seg_idx"] = seg_idx
        state["seg_t"] = seg_t
        state["seg_elapsed"] = seg_elapsed
        state["complete"] = bool(seg_idx >= len(segs) - 1 and seg_t >= 1.0 - 1e-9)

        seg_len = math.dist(p0, p1)
        debug = None
        if seg_len > 1e-6:
            debug = {
                "sweepDirection": [
                    float((p1[0] - p0[0]) / seg_len),
                    float((p1[1] - p0[1]) / seg_len),
                    float((p1[2] - p0[2]) / seg_len),
                ],
                "segmentIndex": int(seg_idx),
                "segmentT": float(seg_t),
            }

        return OperationResult(target=target, state=state, debug=debug)


@dataclass
class ModeAutoTracking(OperationMode):
    """Mode 3: auto-tracking placeholder (the mission loop owns target tracking)."""

    mode_id: int = 3

    def apply(self, *, uav, filming_prop, ctx, dt, current_wp_id, prev_state) -> OperationResult:
        return OperationResult(target=ctx.default_target(uav), state=None)


def _ray_intersect_ground(
    origin: tuple[float, float, float],
    direction: tuple[float, float, float],
    ground_z: float,
) -> tuple[float, float, float] | None:
    dz = direction[2]
    if abs(dz) < 1e-6:
        return None
    t = (ground_z - origin[2]) / dz
    if t <= 0:
        return None
    return (origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t)


@dataclass
class ModeAircraftFixed(OperationMode):
    """Modes 4 and 6: gimbal fixed relative to the aircraft (aircraftFixed.gimbalPitch/gimbalYaw)."""

    mode_id: int = 4

    def apply(self, *, uav, filming_prop, ctx, dt, current_wp_id, prev_state) -> OperationResult:
        aircraft_fixed = filming_prop.get("aircraftFixed") or {}
        pitch_deg = float(aircraft_fixed.get("gimbalPitch", 0.0))
        yaw_offset_deg = float(aircraft_fixed.get("gimbalYaw", 0.0))
        yaw_rad = math.radians(float(getattr(uav.s, "yaw", 0.0)))
        gimbal_pitch_rad = math.radians(pitch_deg)
        gimbal_yaw_rad = math.radians(yaw_offset_deg)
        if bool(getattr(ctx, "use_aircraft_attitude", False)):
            aircraft_pitch_rad = math.radians(float(getattr(uav.s, "pitch", 0.0)))
            aircraft_roll_rad = math.radians(float(getattr(uav.s, "roll", 0.0)))

            cy, sy = math.cos(yaw_rad), math.sin(yaw_rad)
            cp, sp = math.cos(aircraft_pitch_rad), math.sin(aircraft_pitch_rad)
            cr, sr = math.cos(aircraft_roll_rad), math.sin(aircraft_roll_rad)

            forward = (cp * cy, -cp * sy, sp)
            right_level = (-sy, -cy, 0.0)
            up_level = (-sp * cy, sp * sy, cp)
            right = tuple(right_level[i] * cr - up_level[i] * sr for i in range(3))
            up = tuple(right_level[i] * sr + up_level[i] * cr for i in range(3))

            cg, sg = math.cos(gimbal_pitch_rad), math.sin(gimbal_pitch_rad)
            cgy, sgy = math.cos(gimbal_yaw_rad), math.sin(gimbal_yaw_rad)
            direction = tuple(cg * cgy * forward[i] + cg * sgy * right[i] + sg * up[i] for i in range(3))
        else:
            yaw_with_offset = yaw_rad + gimbal_yaw_rad
            cp = math.cos(gimbal_pitch_rad)
            direction = (
                cp * math.cos(yaw_with_offset),
                -cp * math.sin(yaw_with_offset),
                math.sin(gimbal_pitch_rad),
            )
        origin = (float(uav.s.x), float(uav.s.y), float(uav.s.z))
        ground_z = ctx.ground_height(origin[0], origin[1])
        hit = _ray_intersect_ground(origin, direction, ground_z)
        if hit is not None:
            return OperationResult(target=hit, state=None)
        target = (
            origin[0] + direction[0] * 2000.0,
            origin[1] + direction[1] * 2000.0,
            origin[2] + direction[2] * 2000.0,
        )
        return OperationResult(target=target, state=None)


def build_operation_mode(mode_id: int, **_: Any) -> OperationMode:
    """Return the handler for a filmingProperty.operationMode."""
    if mode_id == 1:
        return ModeCoordinateDesignate()
    if mode_id == 2:
        return ModeLineSearch()
    if mode_id == 3:
        return ModeAutoTracking()
    if mode_id in (4, 6):
        return ModeAircraftFixed(mode_id=int(mode_id))
    raise ValueError(f"Unsupported operation mode: {mode_id}")


def filming_operation_mode(filming: Any) -> int:
    if not isinstance(filming, dict):
        return 0
    value = filming.get("operationMode")
    if value is None:
        value = filming.get("operationalMode")
    try:
        return int(value or 0)
    except Exception:
        return 0


def has_active_filming(filming: Any) -> bool:
    if not isinstance(filming, dict) or not filming:
        return False
    if filming_operation_mode(filming) > 0:
        return True
    for key in (
        "coordinateOrientation",
        "lineSearch",
        "areaSearch",
        "autoTracking",
        "aircraftFixed",
        "CoordinateOrientation",
        "LineSearch",
        "AreaSearch",
        "AutoTracking",
        "AircraftFixed",
    ):
        if isinstance(filming.get(key), dict):
            return True
    return False


def filming_fov_deg(filming: Any) -> float | None:
    """filmingProperty.fieldOfView (or fov) in degrees, when finite."""
    if not isinstance(filming, dict):
        return None
    fov = filming.get("fieldOfView")
    if fov is None:
        fov = filming.get("fov")
    try:
        value = float(fov) if fov is not None else None
    except Exception:
        return None
    return value if value is not None and math.isfinite(value) else None


class CameraTask:
    """One aircraft's camera: the current filming command, its aim point and line-search progress.

    Call update(vehicle, guidance, dt) after guidance.update(dt) and before vehicle.step(dt),
    and once with dt=0 right after the route is built. The footprint inputs are the vehicle
    position, target (aim point), fov_deg, and line_search_debug (sweepDirection, segmentIndex,
    segmentT) for the line-search footprint orientation. mode_applied and step_debug say whether
    a mode aimed the camera this step and with which debug (the SIM steers the line-search
    footprint axis from them).
    """

    def __init__(self, ctx: OperationContext) -> None:
        self.ctx = ctx
        self.filming: dict | None = None
        self.wp_id: int | None = None
        self.max_sep_m: float | None = None
        self.target: TargetCoord | None = None
        self.line_search_state: Any = None
        self.line_search_debug: Any = None
        self.mode_applied = False
        self.step_debug: Any = None
        self._handlers: dict[Any, OperationMode] = {}

    @property
    def operation_mode(self) -> int:
        return filming_operation_mode(self.filming)

    @property
    def fov_deg(self) -> float | None:
        return filming_fov_deg(self.filming)

    @property
    def line_search_complete(self) -> bool:
        state = self.line_search_state
        return isinstance(state, dict) and state.get("wp_id") == self.wp_id and state.get("complete") is True

    def _handler(self, mode_id: Any) -> OperationMode | None:
        if mode_id is None:
            return None
        handler = self._handlers.get(mode_id)
        if handler is not None:
            return handler
        try:
            handler = build_operation_mode(mode_id)
        except Exception:
            return None
        self._handlers[mode_id] = handler
        return handler

    def _hold(self, filming: dict | None, wp_id: int | None, max_sep_m: float | None, target: TargetCoord | None) -> TargetCoord | None:
        self.line_search_state = None
        self.filming = filming
        self.wp_id = wp_id
        self.max_sep_m = max_sep_m
        self.target = target
        return target

    def update(self, vehicle: Any, guidance: Any, dt: float) -> TargetCoord | None:
        """Aim the camera for this step; returns the aim point (None without a filming command)."""
        self.mode_applied = False
        self.step_debug = None
        tgt = guidance.current_target()
        filming = tgt.filming if tgt else None
        wp_id = tgt.wp_id if tgt else None
        max_sep_m = None
        try:
            if tgt is not None and getattr(tgt, "sep_m", None) is not None:
                max_sep_m = float(tgt.sep_m)
        except Exception:
            max_sep_m = None
        filming = filming if isinstance(filming, dict) else None
        wp_id = int(wp_id) if wp_id is not None else None

        if not has_active_filming(filming):
            return self._hold(None, wp_id, max_sep_m, None)

        handler = self._handler(filming.get("operationMode"))
        if handler is None:
            return self._hold(filming, wp_id, max_sep_m, self.ctx.default_target(vehicle))

        try:
            result = handler.apply(
                uav=vehicle,
                filming_prop=filming,
                ctx=self.ctx,
                dt=float(dt or 0.0),
                current_wp_id=wp_id,
                prev_state=self.line_search_state,
            )
        except Exception:
            return self._hold(filming, wp_id, max_sep_m, self.ctx.default_target(vehicle))

        self.filming = filming
        self.wp_id = wp_id
        self.max_sep_m = max_sep_m
        self.target = result.target or self.ctx.default_target(vehicle)
        self.line_search_state = result.state
        if result.reset_debug or result.debug is not None:
            self.line_search_debug = result.debug
        self.mode_applied = True
        self.step_debug = result.debug
        if result.target is not None:
            self._center_loiter_on_designated_point(vehicle, guidance, filming, result.target)
        return self.target

    @staticmethod
    def _center_loiter_on_designated_point(vehicle: Any, guidance: Any, filming: dict, aim: TargetCoord) -> None:
        # A mode-1 loiter circles the designated point at the planned flight altitude.
        try:
            if not getattr(guidance, "is_loitering", False) or int(filming.get("operationMode") or 0) != 1:
                return
            flight_alt = float("nan")
            current_center = getattr(guidance, "loiter_center", None)
            if isinstance(current_center, (list, tuple)) and len(current_center) >= 3:
                flight_alt = _float_or_nan(current_center[2])
            if not math.isfinite(flight_alt):
                current_target = guidance.current_target()
                target_pos = getattr(current_target, "pos", None) if current_target is not None else None
                if isinstance(target_pos, (list, tuple)) and len(target_pos) >= 3:
                    flight_alt = _float_or_nan(target_pos[2])
            if not math.isfinite(flight_alt):
                flight_alt = float(vehicle.s.z)
            guidance.loiter_center = (float(aim[0]), float(aim[1]), float(flight_alt))
            if not getattr(guidance, "loiter_angle_locked", False):
                guidance.loiter_angle = math.atan2(vehicle.s.y - float(aim[1]), vehicle.s.x - float(aim[0]))
                guidance.loiter_angle_locked = True
        except Exception:
            pass


def _float_or_nan(value: Any) -> float:
    try:
        return float(value)
    except Exception:
        return float("nan")
