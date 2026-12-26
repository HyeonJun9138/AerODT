"""The VDT delivery's aircraft as AeroDT's control law reads an aircraft definition.

`models.vdt_kp2.Kp2Definition` reads the earlier delivery's JSBSim XML; this reads the same
quantities from the database that the new delivery's plant flies, with the CG it flies with, so the law sees
the aircraft it is flying: mass, wing, rotor arms and turning senses, aerodynamic tables, propeller tables and
blade range. That is C++: include/aerodt/engine/dynamics/vdt/vdt_definition.hpp. The controller profile is the AeroDT
aircraft's own (vdt_kp2 profiles.json) with this plant's changes (aerodt_control.json) laid over it.
"""

from functools import lru_cache
import json
from pathlib import Path

from foundation.native import load
from models.vdt_kp2 import control_profile

from .database import DATABASES, aircraft_ids

_native = load("vdt_definition")
SETTINGS = Path(__file__).with_name("aerodt_control.json")


@lru_cache(maxsize=1)
def settings():
    return json.loads(SETTINGS.read_text(encoding="utf-8"))


def vdt_aircraft(identifier):
    """The delivery's database an AeroDT aircraft flies: the newest version of the name it is bound to."""
    prefix = settings()["aircraft"].get(identifier)
    if prefix is None:
        raise ValueError(f"신규 VDT 동역학에 연결되지 않은 기체입니다: {identifier}")
    version = _native.delivered_version(str(DATABASES), prefix)
    if version is None:
        raise ValueError(f"VDT 납품본에 '{prefix}' 기체 DB가 없습니다. (있는 기체: {', '.join(aircraft_ids())})")
    return version


def profile(identifier):
    """The controller profile for an AeroDT aircraft on this plant: its own, with this plant's values over it."""
    values = settings()
    return control_profile(identifier, {"surface_motion": values["surface_motion"],
                                        **values["profile"].get(identifier, {})})


class VdtDefinition(_native.DeliveredAircraft):
    """What the law reads of an aircraft. `identifier` is the AeroDT aircraft (kp2a_v04, kp2c_v21); `plant` the plant of the
    delivery's aircraft it is bound to, `NativeVdtPlant` or the delivery itself."""

    def __init__(self, identifier, plant):
        self.identifier = identifier
        self.profile = profile(identifier)
        motion = self.profile["surface_motion"]
        lo, hi = motion["load_ratio"]
        if not 0 < motion["rate_deg_s"] < float("inf") or not 0 <= lo < hi <= 1:
            raise ValueError("VDT 조종면의 작동 속도와 동압에 따른 가동 범위를 확인하세요.")
        folder, blend = str(plant.database), tuple(settings()["incidence_blend_deg"])
        if plant.engine == "vdt_native":
            super().__init__(folder, plant, blend)
        else:
            super().__init__(folder, plant.aircraft_id, plant.cg == "rotor_centre", blend)
        self.arms = self.rotor_arms()
        self.tables = self._tables()

    def estimated_pitch_shift(self, aero_source=None):
        """The delivery's tables are referred to its own CG and reference point: no fitted moment offset."""
        return 0.0
