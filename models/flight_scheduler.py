"""Model Library: a day of flights as the file the twin reads back. Written in C++: include/aerodt/models/flight_scheduler.hpp.

`flight_schedule` reads what a day *is*. This writes one. Which aircraft carries which load, from which stand and at what time
is decided by `rotation_dispatch`.
"""
from foundation.native import load

from .rotation_estimate import block_seconds as _block_seconds  # noqa: F401  the planner of integrated operations asks for it here

_native = load("flight_scheduler")

# The columns written, in the order the twin's own example file has them. Every
# one of them is a column `flight_schedule` knows.
COLUMNS = _native.COLUMNS


def to_csv(answer):
    """The day as the file the twin reads back. A day with no flights still gets its columns."""
    return _native.schedule_text(answer.get("flights") or (), str(answer.get("scenario_id") or ""),
                                 str(answer.get("scenario_date") or ""))
