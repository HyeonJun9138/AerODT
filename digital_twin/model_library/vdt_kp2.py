"""Read the KP2 aircraft definitions used by both the plant and the controller."""

from bisect import bisect_right
from copy import deepcopy
from functools import lru_cache
import json
import math
from pathlib import Path
import xml.etree.ElementTree as ET

PACKAGE = Path(__file__).parent / "packages/vehicles/air/vdt_kp2/1.0.0"
_PACKAGE_PROFILES = json.loads((PACKAGE / "profiles.json").read_text(encoding="utf-8"))
PROFILES = _PACKAGE_PROFILES["models"]
TRANSITION_MODES = _PACKAGE_PROFILES["transition_modes"]
REAR_MOTOR_SCHEDULE = _PACKAGE_PROFILES["rear_motor_schedule"]
SURFACES = ("ail", "lrv", "rrv")
XML_SURFACES = ("aileron", "left-ruddervator", "right-ruddervator")
# Compatibility for readers of the original XML packages. Resolve commands from the bound model.
SURFACE_LIMIT = (20, 23, 23)


def _xml_surface_limit_deg(root, name):
    path = f".//aerosurface_scale[@name='fcs/{name}-control']/range"
    low, high = (float(root.findtext(path + "/" + key, "nan")) for key in ("min", "max"))
    # The normalized channel has one scale for both directions. An asymmetric
    # XML channel requires separate feedback and command scales.
    if not math.isfinite(high) or not 0 < high == -low:
        raise ValueError(f"KP-2 {name} 조종면의 정규화 범위를 확인하세요.")
    return high


def control_profile(identifier, overrides):
    """Layer one plant's measured/tuned differences over a private copy of the airframe defaults."""
    def apply(base, changes):
        for key, value in changes.items():
            if isinstance(value, dict) and isinstance(base.get(key), dict):
                apply(base[key], value)
            else:
                base[key] = deepcopy(value)

    merged = deepcopy(PROFILES[identifier])
    apply(merged, overrides)
    return merged


def limit(v, lo, hi):
    return max(lo, min(v, hi))


def bracket(grid, value):
    i = max(0, min(len(grid) - 2, bisect_right(grid, value) - 1))
    return i, limit((value - grid[i]) / (grid[i + 1] - grid[i]), 0.0, 1.0)


class Table:
    def __init__(self, table):
        rows = [
            list(map(float, line.split()))
            for line in table.findtext("tableData").splitlines()
            if line.strip()
        ]
        self.cols = rows.pop(0) if len(rows[0]) != len(rows[1]) else []
        self.grid = [r[0] for r in rows]
        self.values = [r[1:] for r in rows]

    def __call__(self, row, col=0):
        i, f = bracket(self.grid, row)
        a, b = self.values[i], self.values[i + 1]
        if not self.cols:
            return a[0] + f * (b[0] - a[0])
        j, g = bracket(self.cols, col)
        v, w = a[j] + g * (a[j + 1] - a[j]), b[j] + g * (b[j + 1] - b[j])
        return v + f * (w - v)


class Kp2Definition:
    def __init__(self, identifier, package=PACKAGE, *, powertrain="python"):
        self.identifier = identifier
        if powertrain not in ("python", "kfds"):
            raise ValueError("KP-2 XML에 연결할 동력계를 확인하세요.")
        overrides = _PACKAGE_PROFILES.get("powertrain_control", {}).get(powertrain, {})
        self.profile = control_profile(identifier, overrides.get(identifier, {}))
        root = ET.parse(package / "aircraft" / identifier / (identifier + ".xml"))
        self.surface_limits_deg = tuple(_xml_surface_limit_deg(root, name) for name in XML_SURFACES)
        number = lambda path: float(root.findtext(path))
        self.mass = number("mass_balance/emptywt")
        self.area, self.span, self.chord = (number("metrics/" + s) for s in ("wingarea", "wingspan", "chord"))
        locations = lambda nodes: [tuple(float(node.findtext(k)) for k in "xyz") for node in nodes]
        (cg,) = locations(root.findall("mass_balance/location[@name='CG']"))
        hubs = locations(root.findall("propulsion/engine/thruster/location"))
        self.arms = [(cg[0] - x, y - cg[1], cg[2] - z) for x, y, z in hubs]
        self.senses = tuple(int(node.text) for node in root.findall("propulsion/engine/thruster/sense"))
        self.clearance = max(
            cg[2] - p[2] for p in locations(root.findall("ground_reactions/contact/location"))
        )
        self.gear_friction = min((float(gear.findtext("static_friction", "0"))
                                  for gear in root.findall("ground_reactions/contact")), default=0.)
        self.tables = {
            elm.get("name").rsplit("/", 1)[-1]: Table(elm.find("table"))
            for elm in root.findall("aerodynamics/function")
            if elm.find("table") is not None
        }
        engine = root.find("propulsion/engine")
        component = lambda node: ET.parse(package / "engine" / (node.get("file") + ".xml")).getroot()
        self.motor = component(engine)
        self.inverter = engine.find("esc")
        self.battery = component(root.find("propulsion/battery"))
        self.capacity_ah = (float(self.battery.findtext("cell/capacity")) *
                            float(self.battery.findtext("cell_parallel")) *
                            float(self.battery.findtext("module_parallel")))
        prop = component(engine.find("thruster"))
        self.blades = int(float(prop.findtext("numblades")))
        diameter = prop.find("diameter")
        self.diameter = float(diameter.text) * (0.0254 if diameter.get("unit") == "IN" else 1)
        self.gear = float(prop.findtext("gearratio", "1"))
        self.prop_inertia = float(prop.findtext("ixx"))
        self.blade_min, self.blade_max = (float(prop.findtext(s)) for s in ("minpitch", "maxpitch"))
        self.ct, self.cp = (Table(prop.find(f"table[@name='{s}']")) for s in ("C_THRUST", "C_POWER"))
        self.hover_rps = math.sqrt(
            self.mass * 9.80665 / (4 * 1.225 * self.diameter**4 * self.ct(0, self.blade_min))
        )
        self.motor_rpm_limit = float(
            self.motor.findtext("rpm_max", str(float(prop.findtext("maxrpm")) * self.gear))
        )

    def estimated_pitch_shift(self, aero_source=None):
        """The fitted clean-wing moment offset belongs to its airframe and AeroDB together."""
        shift = self.profile.get("reference_shift_chords", 0.)
        if not shift:
            return 0.
        if aero_source is not None:
            return shift if aero_source == self.identifier else 0.
        # A detached package or an imported table may have no reliable source ID. Recognise the
        # calibrated clean lift and moment grids by their numbers, independently of the file name.
        stock = definition(self.identifier)
        if self is not stock:
            for key in ("CL", "Cm"):
                curve, reference = self.tables[key], stock.tables[key]
                if (curve.grid, curve.cols, curve.values) != (reference.grid, reference.cols, reference.values):
                    return 0.
        return shift

    def surface_slopes(self):
        # Local d(coefficient)/d(normalized deflection) at neutral.
        return [
            [
                ((t(3) - t(-3)) / 6 * angle if (t := self.tables.get(axis + "_" + suffix)) else 0.0)
                for axis in ("CD", "CS", "CL", "Cl", "Cm", "Cn")
            ]
            for suffix, angle in zip(SURFACES, self.surface_limits_deg)
        ]


@lru_cache(maxsize=6)
def definition(identifier, powertrain="python"):
    if identifier not in PROFILES:
        raise ValueError("KP-2 기체를 선택하세요.")
    return Kp2Definition(identifier, powertrain=powertrain)
