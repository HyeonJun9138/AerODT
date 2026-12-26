"""How far each KP-2 travels from a ground speed to a stop in each return method, as measured.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/stopping.hpp says what the tables are and how a
flight brakes by them. Here only their file is read (tools/calibrate_vehicle_twin_braking.py writes it).
"""

from functools import lru_cache
import json
from pathlib import Path

from foundation.native import load

_native = load("stopping")
STOP_SHARE, STOP_SHORT_M, ENTRY_S = _native.STOP_SHARE, _native.STOP_SHORT_M, _native.ENTRY_S
StoppingTable = _native.StoppingTable
ground_stop = _native.ground_stop
crosswind_reserve = _native.crosswind_reserve
ground_speed_for = _native.ground_speed_for
table_key = _native.table_key

ROOT = Path(__file__).resolve().parents[4]
STOPPING_FILE = ROOT / "data/simulation/vehicle_twin/stopping_distances.json"


@lru_cache(maxsize=2)
def _read(path):
    try:
        return _native.StoppingDistances(json.loads(Path(path).read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return None


def stopping_distances(path=STOPPING_FILE):
    """Every measured table, for a flight in C++; None without the file."""
    return _read(str(path))


def stopping_table(model, mode, path=STOPPING_FILE, engine=None):
    """The measured table of an aircraft and return method on its dynamics executor, else its automatic one's;
    for an executor not yet measured, the earlier plant's; else None."""
    measured = _read(str(path))
    return measured.table_of(model, mode, engine) if measured else None
