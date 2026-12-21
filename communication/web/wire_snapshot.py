"""JSON encoding for v1 wire values, without recursive deepcopy/asdict cost.

A compact entity (``compact_kinds``, ADR 20261120_satellite_view_detail) carries
the fields the browser transport packs - the twelve descriptive ones and the
numeric ones (communication/browser/snapshot_codec.js FIELDS, STATIC_NAMES) -
and leaves out the rest, which for a satellite are UAM-only and always empty
(battery, rotor, charging, ground action ...). Numbers are rounded to what a
map can show: 0.1 m in ECEF, millimetre per second, 1e-7 degree, millisecond.
A satellite goes from about 1.05 KB to about 0.73 KB, and every entity of a
compact stream takes the browser decoder's fast path (all twelve descriptive
and all numeric fields present, nothing else).
"""
import json
import math

# The descriptive fields the browser keeps per entity (snapshot_codec.js STATIC_NAMES).
COMPACT_TEXT = ("entity_id", "name", "kind", "derivation", "quality", "source", "model_id",
                "visual_asset_id", "provenance", "orientation_source", "visual_match", "flight_phase")
# The numeric fields the browser packs (snapshot_codec.js FIELDS), with their rounding.
COMPACT_NUMBERS = (("position_ecef_m", 1), ("velocity_ecef_mps", 3), ("latitude_deg", 7),
                   ("longitude_deg", 7), ("altitude_m", 1), ("heading_deg", 2), ("state_time", 3),
                   ("observation_time", 3), ("received_time", 3), ("orbit_epoch", 3), ("valid_until", 3),
                   ("discontinuity", None), ("continuity_id", None), ("pitch_deg", 2), ("roll_deg", 2),
                   ("tilt_deg", 2), ("rotor_radps", 2))


def public_value(value):
    fields=vars(value)
    return {key:item for key,item in fields.items() if key!='estimation_state'} if 'estimation_state' in fields else fields


def _rounded(value, digits):
    if digits is None or value is None or isinstance(value, bool):
        return value
    if isinstance(value, (list, tuple)):
        return [round(item, digits) if isinstance(item, float) and math.isfinite(item) else item for item in value]
    return round(value, digits) if isinstance(value, float) and math.isfinite(value) else value


def compact_value(fields):
    entity = {name: fields.get(name) for name in COMPACT_TEXT}
    for name, digits in COMPACT_NUMBERS:
        entity[name] = _rounded(fields.get(name), digits)
    return entity


def encode_snapshot(snapshot, capabilities, clock_rate=None, *, compact_kinds=(), detail=None):
    # Snapshot input is an injected read-only value, not a runtime dependency.
    payload = dict(vars(snapshot), capabilities=capabilities)
    if clock_rate is not None:
        payload["clock_rate"] = clock_rate
    if detail is not None:
        payload["detail"] = detail
    default = public_value
    if compact_kinds:
        kinds = frozenset(compact_kinds)

        def default(value):
            fields = vars(value)
            if fields.get("kind") in kinds and "entity_id" in fields:
                return compact_value(fields)
            return public_value(value)
    return json.dumps(payload, default=default, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
