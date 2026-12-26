"""The compiled flight models (aerodt_uam_pilot_*) and one flight in one of them.

The calls into the libraries are C++ (`native_pilot.hpp`), and the day engine makes them there. Tests and tools fly through
the names below. A flight has one owner and one caller at a time and ends with `close`.
"""
from pathlib import Path

from foundation.native import load

_native = load('native_pilot')
_ROOT = Path(__file__).resolve().parents[2]

NativePilot = _native.NativePilot
TUNING_ORDER = _native.TUNING_ORDER
tuning_array = _native.tuning_array


class NativePilotLibrary(_native.NativePilotLibrary):
    """The flight model in `path`, in AERODT_UAM_PILOT_LIBRARY, or the four-tilt aircraft of 1,600 kg."""

    def __init__(self, path=None):
        super().__init__(path or _native.standard_library(_ROOT))
