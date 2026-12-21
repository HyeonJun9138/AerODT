"""Read a VDT aircraft database (the delivery's CSV folders) without flying it.

The plant loads a database itself; this is for everything that only needs to know the aircraft: the screens,
a controller sizing its allocation, a comparison of two deliveries. Values are as the files give them, in SI.
`snapshot` makes a copy of a database with some of its tables replaced, the way an edited model is flown
without touching the vendored original.
"""

import csv
from dataclasses import dataclass, field
from pathlib import Path
import shutil

from .loader import VENDOR

DATABASES = VENDOR / "db"


def aircraft_ids():
    return sorted(path.name for path in DATABASES.iterdir() if (path / "0_initial.csv").is_file())


def database_path(aircraft):
    path = DATABASES / aircraft
    if not (path / "0_initial.csv").is_file():
        raise ValueError(f"VDT 기체 DB가 없습니다: {aircraft} (있는 기체: {', '.join(aircraft_ids())})")
    return path


def rows(path):
    with open(path, encoding="utf-8-sig", newline="") as file:
        return [{key.strip(): (value or "").strip() for key, value in row.items() if key} for row in csv.DictReader(file)]


def parameters(path):
    """A `parameter,value,...` table as {parameter: number, or its text where it is no number}."""
    out = {}
    for row in rows(path):
        try:
            out[row["parameter"]] = float(row["value"])
        except ValueError:
            out[row["parameter"]] = row["value"]
    return out


@dataclass(frozen=True, slots=True)
class Rotor:
    id: str
    motor: str
    inverter: str
    propeller: str
    direction: str
    position_m: tuple[float, float, float]
    throttle: str
    tilt: str | None  # the actuator that tilts it, none for a fixed rotor
    hover_pitch_deg: float
    cruise_pitch_deg: float
    hover_active: bool
    cruise_active: bool


@dataclass(frozen=True, slots=True)
class AircraftData:
    id: str
    path: Path
    mass_kg: float
    inertia_kgm2: dict
    wing_area_m2: float
    span_m: float
    chord_m: float
    cg_m: tuple[float, float, float]
    aero_reference_m: tuple[float, float, float]
    rotors: tuple[Rotor, ...]
    battery: dict
    actuators: dict = field(default_factory=dict)  # name: (min, max, unit, initial)
    gear: tuple = ()

    @property
    def cells_in_series(self):
        return _layout(self.battery["module_config"])[0] * _layout(self.battery["pack_config"])[0]

    @property
    def cells_in_parallel(self):
        return _layout(self.battery["module_config"])[1] * _layout(self.battery["pack_config"])[1] * int(self.battery["pack_number"])

    @property
    def battery_energy_wh(self):
        """Nominal, at 3.6 V a cell."""
        return 3.6 * self.cells_in_series * self.cells_in_parallel * self.battery["capacity"]


def _layout(text):
    series, parallel = str(text).upper().rstrip("P").split("S")
    return int(series), int(parallel)


def read(aircraft, database=None):
    path = Path(database) if database is not None else database_path(aircraft)
    config, weight = parameters(path / "1_configuration.csv"), parameters(path / "2_weight.csv")
    points = {row["element"]: tuple(float(row[k]) for k in "xyz") for row in rows(path / "1_geometry.csv")}
    truth = lambda text: str(text).strip().lower() == "true"
    rotors = tuple(
        Rotor(id=row["element"], motor=row["motor"], inverter=row["inverter"], propeller=row["propeller"],
              direction=row["direction"], position_m=tuple(float(row[k]) for k in "xyz"), throttle=row["throttle_actuator"],
              tilt=row["tilt_actuator"] if truth(row["is_tiltable"]) and row["tilt_actuator"] != "none" else None,
              hover_pitch_deg=float(row["mc_pitch"]), cruise_pitch_deg=float(row["fw_pitch"]),
              hover_active=truth(row["mc_active"]), cruise_active=truth(row["fw_active"]))
        for row in rows(path / "3_propulsion_rotors.csv"))
    actuators = {row["actuator_name"]: (float(row["min"]), float(row["max"]), row["unit"], float(row["init_val"]))
                 for row in rows(path / "7_actuator.csv")} if (path / "7_actuator.csv").is_file() else {}
    gear = tuple(rows(path / "6_landing_gear.csv")) if (path / "6_landing_gear.csv").is_file() else ()
    return AircraftData(
        id=aircraft, path=path, mass_kg=weight.get("mtow", weight["emptywt"]),
        inertia_kgm2={key: weight[key] for key in ("ixx", "iyy", "izz", "ixy", "ixz", "iyz") if key in weight},
        wing_area_m2=config["wingarea"], span_m=config["wingspan"], chord_m=config["chord"],
        cg_m=points["cg"], aero_reference_m=points.get("aerorp", points["cg"]), rotors=rotors,
        battery=parameters(path / "3_propulsion_battery.csv"), actuators=actuators, gear=gear)


def snapshot(aircraft, destination, replacements=None):
    """A database of `aircraft` at `destination` with some tables replaced: {relative path: file or bytes}."""
    source, destination = database_path(aircraft), Path(destination)
    shutil.copytree(source, destination, dirs_exist_ok=True)
    for relative, content in (replacements or {}).items():
        target = (destination / relative).resolve()
        if destination.resolve() not in target.parents or not (source / relative).is_file():
            raise ValueError(f"이 기체 DB에 없는 표입니다: {relative}")
        target.write_bytes(content if isinstance(content, bytes) else Path(content).read_bytes())
    return destination
