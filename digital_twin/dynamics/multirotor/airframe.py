"""A multirotor from its package: the airframe database and the control profile, and what follows from them.

The package (`model_library/packages/vehicles/air/multirotor/<id>/`) holds the physical description in the
aircraft's own reference frame (origin on the ground below the centre of the rotor array, x forward, y right, z up,
at the bottom of the skids) and the controller's profile. Everything the plant and the controller use is worked out
here: the mass, centre of gravity and inertia tensor from the item-by-item mass breakdown; the rotor hubs, thrust
axes and turning directions about the centre of gravity in the body frame (forward, right, down); the rotor,
motor and battery models; the skid contact points. `derived()` is the summary the package keeps next to its inputs
(`airframe.json` "derived"); `project_support/tools/volocity_package.py` writes it and the tests check it is current.
"""

from dataclasses import dataclass, field
from functools import lru_cache
import json
from math import cos, pi, radians, sin, sqrt
from pathlib import Path

import numpy as np

from .rotor import MotorSet, RotorSet

ROOT = Path(__file__).resolve().parents[3]
PACKAGES = ROOT / "digital_twin/model_library/packages/vehicles/air/multirotor"
G = 9.80665
RHO_SEA_LEVEL = 1.225
SPIN = {"ccw": 1.0, "cw": -1.0}  # +1: the rotor turns about its thrust axis (counter-clockwise seen from above)


def _box(mass, size):
    lx, ly, lz = size
    return np.diag([ly * ly + lz * lz, lx * lx + lz * lz, lx * lx + ly * ly]) * mass / 12.0


def _rod(mass, length, direction):
    """A thin uniform rod about its middle."""
    u = np.asarray(direction, float) / np.linalg.norm(direction)
    return mass * length * length / 12.0 * (np.eye(3) - np.outer(u, u))


def _items(entry, hubs):
    """(mass, position, inertia about its own centre) of one breakdown entry, in the aircraft frame (z up)."""
    mass, at = float(entry["kg"]), np.asarray(entry.get("at_m", (0.0, 0.0, 0.0)), float)
    shape = entry.get("shape", "point")
    if shape == "point":
        return [(mass, at, np.zeros((3, 3)))]
    if shape == "box":
        return [(mass, at, _box(mass, entry["size_m"]))]
    if shape == "ring":  # thin horizontal ring
        r = float(entry["radius_m"])
        return [(mass, at, mass * r * r * np.diag([0.5, 0.5, 1.0]))]
    if shape == "spokes":  # thin rods out from the centre in the horizontal plane
        count, inner, outer = int(entry["count"]), float(entry["from_m"]), float(entry["to_m"])
        each, middle, length = mass / count, 0.5 * (inner + outer), outer - inner
        out = []
        for k in range(count):
            angle = radians(entry.get("start_deg", 0.0) + 360.0 * k / count)
            u = (cos(angle), sin(angle), 0.0)
            out.append((each, at + middle * np.asarray(u), _rod(each, length, u)))
        return out
    if shape == "skids":  # two rods along x
        half, length = 0.5 * float(entry["track_m"]), float(entry["length_m"])
        return [(0.5 * mass, at + (0.0, side * half, 0.0), _rod(0.5 * mass, length, (1.0, 0.0, 0.0)))
                for side in (-1.0, 1.0)]
    if shape == "per_rotor":  # the same part at every hub
        each, offset = mass / len(hubs), np.asarray(entry.get("offset_m", (0.0, 0.0, 0.0)), float)
        own = np.zeros((3, 3))
        if "disc_m" in entry:  # turning blades: a rod's inertia averaged over a turn
            d = float(entry["disc_m"])
            own = each * d * d / 24.0 * np.diag([1.0, 1.0, 2.0])
        return [(each, hub + offset, own) for hub in hubs]
    raise ValueError(f"질량 항목의 모양을 확인하세요: {entry.get('name')} ({shape})")


def mass_properties(breakdown, hubs, extra=None):
    """Total mass, centre of gravity and inertia tensor about it (aircraft frame, z up) of a mass breakdown.
    `extra`: (kg, position) added as a point mass, for a mass other than the breakdown's own."""
    parts = [p for entry in breakdown for p in _items(entry, hubs)]
    if extra and extra[0]:
        parts.append((float(extra[0]), np.asarray(extra[1], float), np.zeros((3, 3))))
    mass = sum(m for m, _, _ in parts)
    cg = sum(m * r for m, r, _ in parts) / mass
    inertia = np.zeros((3, 3))
    for m, r, own in parts:
        d = r - cg
        inertia += own + m * (d @ d * np.eye(3) - np.outer(d, d))
    return mass, cg, inertia


def rotor_layout(rotors):
    """Hub positions (aircraft frame), thrust axes (aircraft frame, z up) and turning directions of the rotors."""
    hubs, axes, spin = [], [], []
    for item in rotors:
        hubs.append(item["xyz_m"] if "xyz_m" in item else (item["x_m"], item["y_m"], item["z_m"]))
        cant = radians(item.get("cant_deg", 0.0))
        toward = radians(item.get("cant_toward_deg", 0.0))  # the azimuth the thrust axis leans to
        axes.append((sin(cant) * cos(toward), sin(cant) * sin(toward), cos(cant)))
        spin.append(SPIN[item["spin"].lower()])
    return np.asarray(hubs, float), np.asarray(axes, float), np.asarray(spin, float)


@dataclass(frozen=True, eq=False)
class Airframe:
    id: str
    name: str
    package: Path
    data: dict = field(repr=False)
    profile: dict = field(repr=False)
    mass: float
    cg_m: np.ndarray  # aircraft frame (z up), from the ground below the rotor array's centre
    inertia: np.ndarray  # kg m², body frame (forward, right, down), about the centre of gravity
    rotor_ids: tuple
    hubs: np.ndarray  # rotor hubs from the centre of gravity, body frame
    axes: np.ndarray  # unit thrust axes, body frame
    spin: np.ndarray  # +1 turning about the thrust axis (counter-clockwise from above), -1 the other way
    rotors: RotorSet = field(repr=False)
    motors: MotorSet = field(repr=False)
    contacts: np.ndarray  # skid contact points from the centre of gravity, body frame
    drag_area_m2: tuple  # body x, y, z
    drag_centre: np.ndarray  # body frame, from the centre of gravity
    download_share: float
    download_fade_mps: float
    hotel_load_w: float

    @property
    def weight(self):
        return self.mass * G

    @property
    def rotor_count(self):
        return len(self.rotor_ids)

    @property
    def cg_height_m(self):
        """Height of the centre of gravity above the skid bottoms."""
        return float(self.cg_m[2])

    def hover_speed(self, rho=RHO_SEA_LEVEL):
        """Rotor speed (rad/s) when all rotors share the weight equally in still air, the airframe's download
        included."""
        each = self.weight / (self.rotor_count * (1.0 - self.download_share))
        return float(self.rotors.speed_for(np.array([each]), 0.0, 0.0, rho)[0])

    def aero_torque_coefficient(self, rho=RHO_SEA_LEVEL):
        """Rotor torque over speed squared in still air (N m s²): the torque grows with the square of the speed."""
        omega = np.array([100.0])
        return float(self.rotors.loads(omega, 0.0, 0.0, rho)[1][0] / omega[0] ** 2)

    def battery(self):
        return dict(self.data["battery"])

    def bus_voltage(self, soc):
        b = self.data["battery"]
        return float(np.interp(soc, b["soc"], b["cell_ocv_v"])) * b["cells_series"]

    def derived(self, rho=RHO_SEA_LEVEL):
        """The numbers that follow from the package, rounded as the package keeps them."""
        hover = self.hover_speed(rho)
        top = float(self.motors.top_speed(self.bus_voltage(self.data["battery"]["design_soc_for_limits"]),
                                          self.aero_torque_coefficient(rho)))
        zeros = np.zeros(1)

        def thrust_power(w):
            thrust, _, power, _ = self.rotors.loads(np.array([w]), zeros, zeros, rho)
            return float(thrust[0]), float(power[0])

        hover_thrust, hover_power = thrust_power(hover)
        top_thrust, _ = thrust_power(top)
        moments = self.inertia
        b = self.data["battery"]
        capacity = b["capacity_ah"] * b["cells_series"] * float(np.trapezoid(b["cell_ocv_v"], b["soc"])) / 1000.0
        return {
            "mass_kg": round(self.mass, 1),
            "cg_m": [round(float(v), 3) + 0.0 for v in self.cg_m],
            "inertia_kgm2": {"ixx": round(float(moments[0, 0])), "iyy": round(float(moments[1, 1])),
                             "izz": round(float(moments[2, 2])), "ixz": round(float(moments[0, 2]))},
            "disc_loading_n_m2": round(self.weight / (self.rotor_count * self.rotors.area), 1),
            "hover_rpm": round(hover * 30.0 / pi),
            "hover_tip_speed_mps": round(hover * self.rotors.radius, 1),
            "hover_thrust_per_rotor_n": round(hover_thrust, 1),
            "weight_per_rotor_n": round(self.weight / self.rotor_count, 1),
            "hover_shaft_power_kw": round(self.rotor_count * hover_power / 1000.0, 1),
            # Ideal (momentum theory) over actual power of one rotor at its hover thrust.
            "figure_of_merit": round(hover_thrust * sqrt(hover_thrust / (2.0 * rho * self.rotors.area)) / hover_power, 3),
            "top_rpm": round(top * 30.0 / pi),
            "max_thrust_per_rotor_n": round(top_thrust, 1),
            "max_thrust_to_weight": round(self.rotor_count * top_thrust / self.weight, 3),
            "max_thrust_to_weight_at_maximum_mass": round(
                self.rotor_count * top_thrust / (self.data["mass"]["maximum_kg"] * G), 3),
            "battery_kwh": round(capacity, 2),
            "battery_bus_v_full": round(self.bus_voltage(1.0), 1),
        }


def _read(path):
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=8)
def _package(model_id):
    folder = PACKAGES / model_id
    if not (folder / "airframe.json").is_file():
        raise ValueError(f"등록되지 않은 멀티로터 기체입니다: {model_id}")
    return folder, _read(folder / "airframe.json"), _read(folder / "profile.json")


def load(model_id="volocity", *, mass_kg=None):
    """The airframe of a multirotor package. `mass_kg`: fly at another mass; the difference sits with the payload
    (added or taken away at the payload's centre)."""
    folder, data, profile = _package(model_id)
    # Private copies: nothing a flight does may change the cached package.
    return build(json.loads(json.dumps(data)), json.loads(json.dumps(profile)), folder, mass_kg=mass_kg)


def build(data, profile, folder=None, *, mass_kg=None):
    """An airframe from the package's two documents as dictionaries (a package being edited, for one)."""
    hubs_up, axes_up, spin = rotor_layout(data["rotors"]["layout"])
    breakdown = data["mass"]["breakdown"]
    base, _, _ = mass_properties(breakdown, hubs_up)
    extra = None
    if mass_kg is not None:
        if not data["mass"]["empty_kg"] < mass_kg <= data["mass"]["maximum_kg"]:
            raise ValueError("비행 질량은 빈 무게보다 크고 최대 이륙 질량 이하여야 합니다.")
        payload = [e for e in breakdown if e.get("payload")]
        weight = sum(float(e["kg"]) for e in payload)
        centre = sum(float(e["kg"]) * np.asarray(e["at_m"], float) for e in payload) / weight
        extra = (mass_kg - base, centre)
    mass, cg, inertia_up = mass_properties(breakdown, hubs_up, extra)
    flip = np.diag([1.0, 1.0, -1.0])  # aircraft frame (z up) to body frame (z down)
    body = lambda points: (np.asarray(points, float) - cg) @ flip
    r = data["rotors"]
    rotor = RotorSet(diameter_m=r["diameter_m"], solidity=r["solidity"], lift_slope_per_rad=r["lift_slope_per_rad"],
                     pitch_75_rad=radians(r["pitch_75_deg"]), profile_drag=r["profile_drag"],
                     induced_factor=r["induced_power_factor"], descent_limit_mps=r["descent_limit_mps"])
    m = data["motor"]
    motor = MotorSet(rotor_inertia_kgm2=r["inertia_kgm2"] + m["rotor_inertia_kgm2"],
                     time_constant_s=m["speed_time_constant_s"], torque_constant_nm_per_a=m["torque_constant_nm_per_a"],
                     resistance_ohm=m["resistance_ohm"], peak_torque_nm=m["peak_torque_nm"],
                     modulation=m["modulation"], drag_nm_per_radps=m["drag_nm_per_radps"],
                     controller_efficiency=m["controller_efficiency"])
    skid = data["skids"]
    half = 0.5 * skid["track_m"]
    contacts_up = [(x, y, 0.0) for x in skid["contact_x_m"] for y in (-half, half)]
    drag = data["drag"]
    return Airframe(
        id=data["id"], name=data["name"], package=folder or PACKAGES / data["id"], data=data, profile=profile,
        mass=float(mass), cg_m=cg,
        inertia=flip @ inertia_up @ flip, rotor_ids=tuple(item["id"] for item in r["layout"]),
        hubs=body(hubs_up), axes=axes_up @ flip, spin=spin,
        rotors=rotor, motors=motor, contacts=body(contacts_up),
        drag_area_m2=(drag["area_x_m2"], drag["area_y_m2"], drag["area_z_m2"]),
        drag_centre=body([drag["centre_m"]])[0], download_share=float(data["download"]["share"]),
        download_fade_mps=float(data["download"]["fade_mps"]), hotel_load_w=float(data["hotel_load_w"]))
