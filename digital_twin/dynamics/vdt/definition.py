"""The VDT delivery's aircraft as AeroDT's control law reads an aircraft definition.

`digital_twin.model_library.vdt_kp2.Kp2Definition` reads the earlier delivery's JSBSim XML; this reads the same
quantities from the new delivery's plant as it was loaded (its database, and the CG it flies with), so the law sees
the aircraft it is flying: mass, wing, rotor arms and turning senses, aerodynamic tables, propeller tables and
blade range. The controller profile is the AeroDT aircraft's own (vdt_kp2 profiles.json) with this plant's changes
(aerodt_control.json) laid over it.
"""

from functools import lru_cache
import json
from math import hypot, isfinite, pi, sqrt
from pathlib import Path
import re

from digital_twin.model_library.vdt_kp2 import SURFACES, control_profile

from .database import aircraft_ids

SETTINGS = Path(__file__).with_name("aerodt_control.json")
G = 9.80665
RHO0 = 1.225
# The law's table names, and the delivery's for the same coefficient.
AXES = {"CL": "CL", "CD": "CD", "CS": "CS", "Cl": "CMX", "Cm": "CMY", "Cn": "CMZ"}


@lru_cache(maxsize=1)
def settings():
    return json.loads(SETTINGS.read_text(encoding="utf-8"))


def _surface_limit_deg(data, aero, name):
    """Symmetric travel covered by the physical actuator and every increment table."""
    low, high, unit, _ = data.actuators[name]
    axes = [coeff[name].x_axis for coeff in aero.coeff.values() if name in coeff]
    bounds = [-low, high]
    for axis in axes:
        bounds.extend((-axis[0], axis[-1]))
    if unit != "deg" or not axes or not all(isfinite(x) and x > 0 for x in bounds):
        raise ValueError(f"VDT {name} 구동기와 공력표의 조종면 범위를 확인하세요.")
    return float(min(bounds))


def _version(name):
    numbers = re.findall(r"\d+", name)
    return int(numbers[-1]) if numbers else -1


def vdt_aircraft(identifier):
    """The delivery's database an AeroDT aircraft flies: the newest version of the name it is bound to."""
    prefix = settings()["aircraft"].get(identifier)
    if prefix is None:
        raise ValueError(f"신규 VDT 동역학에 연결되지 않은 기체입니다: {identifier}")
    if prefix in aircraft_ids():
        return prefix
    matches = [name for name in aircraft_ids() if name.startswith(prefix)]
    if not matches:
        raise ValueError(f"VDT 납품본에 '{prefix}' 기체 DB가 없습니다. (있는 기체: {', '.join(aircraft_ids())})")
    return max(matches, key=_version)


def profile(identifier):
    """The controller profile for an AeroDT aircraft on this plant: its own, with this plant's values over it."""
    values = settings()
    return control_profile(identifier, {"surface_motion": values["surface_motion"],
                                        **values["profile"].get(identifier, {})})


class _Table2D:
    """A clean-airframe coefficient: `(alpha_deg, beta_deg)`, as the law calls the XML tables (row, column)."""

    def __init__(self, table):
        self.table = table

    def __call__(self, alpha, beta=0.0):
        return self.table.get_value(alpha, beta)


class _Table1D:
    def __init__(self, table):
        self.table = table

    def __call__(self, deflection, unused=0.0):
        return self.table.get_value(deflection)


class VdtDefinition:
    """What the law reads of an aircraft. `identifier` is the AeroDT aircraft (kp2a_v04, kp2c_v21); `plant` the
    loaded VdtPlant of the delivery's aircraft it is bound to."""

    def __init__(self, identifier, plant):
        self.identifier = identifier
        self.aircraft = plant.aircraft_id
        self.profile = profile(identifier)
        motion = self.profile["surface_motion"]
        lo, hi = motion["load_ratio"]
        if not 0 < motion["rate_deg_s"] < float("inf") or not 0 <= lo < hi <= 1:
            raise ValueError("VDT 조종면의 작동 속도와 동압에 따른 가동 범위를 확인하세요.")
        self.incidence_blend_deg = tuple(settings()["incidence_blend_deg"])
        low, high = self.incidence_blend_deg
        if not 0 <= low < high <= 90:
            raise ValueError("VDT 받음각 보간 범위를 확인하세요.")
        fdm, data = plant.fdm, plant.data
        self.mass = float(fdm.aircraft.db["weight"]["mass"])
        self.area, self.span, self.chord = data.wing_area_m2, data.span_m, data.chord_m
        geometry = fdm.aircraft.db["geometry"]
        cg = tuple(float(geometry[f"cg_{axis}"]) for axis in "xyz")
        # Structural axes to the body-frame arm from CG to aerodynamic reference point.
        self.aero_arm = (cg[0] - float(geometry["aerorp_x"]), float(geometry["aerorp_y"]) - cg[1],
                         cg[2] - float(geometry["aerorp_z"]))
        rotors = list(fdm.aircraft.rotors.values())
        # Structural axes (x aft, y right, z up) to the law's body arms (x forward, y right, z down) about the CG.
        self.arms = [(cg[0] - r["x"], r["y"] - cg[1], cg[2] - r["z"]) for r in rotors]
        # The plant turns a rotor's reaction torque with `direction` (cw +1, ccw -1) about its thrust axis; the law's
        # `sense` is the yaw that torque makes on an upright rotor, the opposite sign.
        self.senses = tuple(-int(round(r["direction"])) for r in rotors)
        self.clearance = max((float(g.r_body[2]) for g in fdm.aircraft.gears), default=0.0)
        self.gear_friction = min((float(g.mu_static) for g in fdm.aircraft.gears), default=0.)
        aero = fdm.aircraft.aero
        self.surface_limits_deg = tuple(_surface_limit_deg(data, aero, name) for name in SURFACES)
        self.tables = {}
        for name, key in AXES.items():
            for surface, table in aero.coeff[key].items():
                self.tables[name if surface == "clean" else f"{name}_{surface}"] = (
                    _Table2D(table) if surface == "clean" else _Table1D(table))
        eps = rotors[0]["eps"]
        prop = eps.propeller.db
        self.blades = int(float(prop.get("num_blades", 2)))
        self.diameter = float(prop["diameter"])
        self.gear = float(prop.get("gear_ratio") or 1.0)
        self.prop_inertia = float(prop.get("ixx", 0.0))
        self.blade_min = float(prop.get("min_pitch") or 0.0)
        self.blade_max = float(prop.get("max_pitch") or self.blade_min)
        ct, cp = eps.propeller.CT_table, eps.propeller.CP_table
        self.ct = lambda j, pitch=0.0: ct.get_value(j, pitch)
        self.cp = lambda j, pitch=0.0: cp.get_value(j, pitch)
        self.hover_rps = sqrt(self.mass * G / (4 * RHO0 * self.diameter**4 * self.ct(0.0, self.blade_min)))
        motor = eps.motor.db
        self.motor_rpm_limit = float(motor.get("rpm_max") or float(prop["max_rpm"]) * self.gear)
        self.motor, self.battery = dict(motor), dict(data.battery)
        self.inverter = dict((getattr(eps, "inverter", None) or eps.esc).db)

    def estimated_pitch_shift(self, aero_source=None):
        """The delivery's tables are referred to its own CG and reference point: no fitted moment offset."""
        return 0.0

    def surface_slopes(self):
        """Local d(coefficient)/d(normalized deflection) at neutral, as Kp2Definition.surface_slopes."""
        return [
            [
                ((t(3) - t(-3)) / 6 * angle if (t := self.tables.get(axis + "_" + suffix)) else 0.0)
                for axis in ("CD", "CS", "CL", "Cl", "Cm", "Cn")
            ]
            for suffix, angle in zip(SURFACES, self.surface_limits_deg)
        ]

    def body_surface_slopes(self, air, slopes):
        """Control increments in body axes about the CG, in the allocator's coefficient order.

        The delivery gives both forces and moments in stability axes at the
        aerodynamic reference point. Its rotation uses incidence, even with
        reversed flow as a tiltrotor slows to a hover.
        """
        u, _, w = air
        speed = hypot(u, w)
        ca, sa = (u / speed, w / speed) if speed else (1., 0.)
        x, y, z = self.aero_arm
        projected = []
        for drag, side, lift, roll, pitch, yaw in slopes:
            fx, fz = -ca * drag + sa * lift, -sa * drag - ca * lift
            projected.append((
                -fx, side, -fz,
                ca * roll - sa * yaw + (y * fz - z * side) / self.span,
                pitch + (z * fx - x * fz) / self.chord,
                sa * roll + ca * yaw + (x * side - y * fx) / self.span,
            ))
        return projected
