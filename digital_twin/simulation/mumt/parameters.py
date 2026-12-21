"""Loads the MUMT parameter packages: the UAV dynamics profile and the guidance gain tables.

Ported from DSS_KU modules/common/turn_profile.py (profile selection by aircraft) and the
loaders in modules/sim/runtime/uav.py and controllers/waypoint_pid.py (v1.7.69). The files live
in digital_twin/model_library/packages/vehicles/air/mumt_uav/1.0.0 and mumt_lah/1.0.0. Each file
is parsed once per process (DSS_KU re-read the gain table on every vehicle build and re-checked
the profile's mtime); callers get fresh dataclass instances.
"""
from __future__ import annotations

import copy
import json
import math
from functools import lru_cache
from pathlib import Path
from typing import Any

from .uav import UAVParams, merge_uav_params
from .waypoint_guidance import DEFAULT_TUNED_GAINS, PIDGains

PACKAGE_ROOT = Path(__file__).resolve().parents[2] / "model_library" / "packages" / "vehicles" / "air"
UAV_PACKAGE = PACKAGE_ROOT / "mumt_uav" / "1.0.0"
LAH_PACKAGE = PACKAGE_ROOT / "mumt_lah" / "1.0.0"
UAV_DYNAMICS_PROFILE = UAV_PACKAGE / "uav_dynamics_profile.json"
UAV_GAIN_TABLE = UAV_PACKAGE / "uav_pid_db.json"
LAH_GAIN_TABLE = LAH_PACKAGE / "lah_pid_db.json"

# The playback multiplier whose gain record the DSS_KU SIM selects (SIM_TIME_SCALE).
DEFAULT_TIME_SCALE = 20.0


@lru_cache(maxsize=None)
def _parsed(path: str) -> Any:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _load(path: str | Path) -> Any:
    return _parsed(str(Path(path).resolve()))


def _enabled(value: Any) -> bool:
    if isinstance(value, str):
        return value.strip().casefold() not in {"", "0", "false", "no", "off"}
    return bool(value)


def _enabled_profile(path: str | Path | None) -> dict[str, Any]:
    loaded = _load(path if path is not None else UAV_DYNAMICS_PROFILE)
    if isinstance(loaded, dict) and _enabled(loaded.get("enabled", False)):
        return loaded
    return {}


def uav_dynamics_profile(path: str | Path | None = None) -> dict[str, Any]:
    """The enabled dynamics profile document (a copy), or {} when it is missing or disabled."""
    return copy.deepcopy(_enabled_profile(path))


def _profile_applies_to_aircraft(payload: dict[str, Any], aircraft_id: int | None) -> bool:
    if aircraft_id is None:
        return True
    overrides = payload.get("aircraft_overrides")
    if not isinstance(overrides, dict):
        overrides = payload.get("aircraftOverrides")
    if isinstance(overrides, dict) and str(int(aircraft_id)) in overrides:
        return True
    raw_ids = payload.get("applies_to_aircraft_ids")
    if raw_ids is None:
        raw_ids = payload.get("appliesToAircraftIDs")
    if not isinstance(raw_ids, (list, tuple, set)):
        return True
    applicable: set[int] = set()
    for raw_id in raw_ids:
        try:
            applicable.add(int(raw_id))
        except (TypeError, ValueError, OverflowError):
            continue
    return int(aircraft_id) in applicable


def uav_dynamics_params(aircraft_id: int | None = None, *, path: str | Path | None = None) -> dict[str, Any]:
    """Profile parameters merged with one aircraft's override; {} for aircraft it does not cover."""
    payload = _enabled_profile(path)
    if not _profile_applies_to_aircraft(payload, aircraft_id):
        return {}
    params = payload.get("params")
    merged = copy.deepcopy(params) if isinstance(params, dict) else {}

    overrides = payload.get("aircraft_overrides")
    if not isinstance(overrides, dict):
        overrides = payload.get("aircraftOverrides")
    if aircraft_id is None or not isinstance(overrides, dict):
        return merged

    override = overrides.get(str(int(aircraft_id)))
    if isinstance(override, dict) and isinstance(override.get("params"), dict):
        override = override["params"]
    if isinstance(override, dict):
        merged.update(copy.deepcopy(override))
    return merged


def load_uav_params(
    aircraft_id: int | None = None,
    *,
    fallback: UAVParams | None = None,
    path: str | Path | None = None,
) -> UAVParams:
    """UAVParams for an aircraft: the fallback (default UAVParams()) overlaid with the profile."""
    params = fallback or UAVParams()
    profile_path = Path(path) if path is not None else UAV_DYNAMICS_PROFILE
    if not profile_path.exists():
        return params
    merged: dict[str, object] = dict(params.__dict__)
    merge_uav_params(merged, uav_dynamics_params(aircraft_id, path=profile_path))
    return UAVParams(**merged)


def _merge_gains(data: dict, fallback: PIDGains) -> PIDGains:
    merged = {**fallback.__dict__}
    for key in PIDGains.__dataclass_fields__:
        if key in data:
            merged[key] = data[key]
    return PIDGains(**merged)


def load_pid_gains_for_time_scale(
    table_path: str | Path | None,
    time_scale: float,
    *,
    fallback: PIDGains | None = None,
) -> PIDGains:
    """Gains of the record whose time_scale is nearest (first on ties), over the fallback."""
    fallback = DEFAULT_TUNED_GAINS if fallback is None else fallback
    if not table_path:
        return fallback
    data = _load(table_path)
    records = data.get("records") if isinstance(data, dict) else None
    if not isinstance(records, list) or not records:
        return fallback
    best = None
    best_diff = math.inf
    for rec in records:
        try:
            ts = float(rec.get("time_scale"))
        except Exception:
            continue
        diff = abs(ts - float(time_scale))
        if diff < best_diff:
            best = rec
            best_diff = diff
    gains_dict = best.get("gains") if isinstance(best, dict) else None
    if not isinstance(gains_dict, dict):
        return fallback
    return _merge_gains(gains_dict, fallback)


def uav_guidance_gains(time_scale: float = DEFAULT_TIME_SCALE) -> PIDGains:
    return load_pid_gains_for_time_scale(UAV_GAIN_TABLE, time_scale)


def lah_guidance_gains(time_scale: float = DEFAULT_TIME_SCALE) -> PIDGains:
    """The LAH PID table; LAHGuidance (what the SIM runs for the LAH) does not use gains."""
    return load_pid_gains_for_time_scale(LAH_GAIN_TABLE, time_scale)
