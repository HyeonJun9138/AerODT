"""The aircraft of the VDT delivery in C++ (include/aerodt/engine/dynamics/vdt/vdt_plant.hpp), as AerODT flies it.

It answers what `plant.VdtPlant` answers, the delivery itself in Python, against which it is proved. What a flight needs beyond the
delivery is a stage of this plant instead of a replaced method: `use_hub_flow` and `use_rate_axis_blend`.
"""

from pathlib import Path

from foundation.native import load

from ..plant import FlightState
from .database import database_path, read

_native = load("vdt_plant")


def _count(value, refusal):
    """None: as many as it takes."""
    if value == "auto":
        return None
    if not isinstance(value, int) or value < 1:
        raise ValueError(refusal)
    return value


class NativeVdtPlant(_native.Plant):
    engine = "vdt_native"

    def __init__(self, aircraft, *, dt=0.01, database=None, cg="rotor_centre", drive_substeps=1, ground_substeps=1):
        if cg not in ("rotor_centre", "database"):
            raise ValueError("무게중심 기준은 rotor_centre 또는 database입니다.")
        self.database = Path(database) if database is not None else database_path(aircraft)
        self.cg = cg
        super().__init__(str(self.database), aircraft, dt=float(dt), centre_on_rotors=cg == "rotor_centre",
                         drive_substeps=_count(drive_substeps, "전동계 분할 수는 1 이상의 정수 또는 auto입니다."),
                         ground_substeps=_count(ground_substeps, "접지 분할 수는 1 이상의 정수 또는 auto입니다."))

    @property
    def data(self):
        """The database as the screens read it."""
        return read(self.aircraft_id, self.database)

    def state(self):
        return FlightState(*self._state())
