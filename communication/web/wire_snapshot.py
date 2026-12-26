"""JSON text of the live stream; the encoder is communication/web/src/wire_snapshot.cpp.

The text is what ``json.dumps`` makes of the dataclasses, without going through
Python for every number. C++ also writes it straight from its own records
(``EncodeSnapshot`` in the header), which the day session and the live twin use.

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
from foundation.native import load

_native = load("wire_snapshot")

COMPACT_TEXT = _native.COMPACT_TEXT
COMPACT_NUMBERS = _native.COMPACT_NUMBERS
compact_value = _native.compact_value
encode_snapshot = _native.encode_snapshot
