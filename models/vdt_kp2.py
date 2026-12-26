"""Read the KP2 aircraft definitions used by both the plant and the controller.

The files of a package are read here. The tables and the aircraft model made of them are C++, and so is everything
calculated with them: include/aerodt/models/models_vdt_kp2.hpp.
"""

from copy import deepcopy
from functools import lru_cache
import json
import math
from pathlib import Path
import xml.etree.ElementTree as ET

from foundation.native import load

_native = load('models_vdt_kp2')
bracket = _native.bracket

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


def limit(v, lo, hi):
    """models::Limit for the law and the electric drive while they are Python: five hundred calls in a control step, each
    of which would take longer on its way into C++ than in here."""
    return max(lo, min(v, hi))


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


class Table(_native.BlendTable):
    """A `table` element of the XML files. Call it with the place on its rows and, if it has any, its columns."""

    def __init__(self, table):
        super().__init__([list(map(float, line.split()))
                          for line in table.findtext("tableData").splitlines() if line.strip()])


class Kp2Definition(_native.Kp2AircraftModel):
    """The aircraft of a package: the C++ model, with the profile of its controller and the elements of its electric drive."""

    def __init__(self, identifier, package=PACKAGE, *, powertrain="python"):
        self.identifier = identifier
        if powertrain not in ("python", "kfds"):
            raise ValueError("KP-2 XML에 연결할 동력계를 확인하세요.")
        overrides = _PACKAGE_PROFILES.get("powertrain_control", {}).get(powertrain, {})
        self.profile = control_profile(identifier, overrides.get(identifier, {}))
        root = ET.parse(package / "aircraft" / identifier / (identifier + ".xml"))
        self.surface_limits_deg = tuple(_xml_surface_limit_deg(root, name) for name in XML_SURFACES)
        number = lambda path: float(root.findtext(path))
        locations = lambda nodes: [tuple(float(node.findtext(k)) for k in "xyz") for node in nodes]
        (cg,) = locations(root.findall("mass_balance/location[@name='CG']"))
        self.senses = tuple(int(node.text) for node in root.findall("propulsion/engine/thruster/sense"))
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
        prop = component(engine.find("thruster"))
        diameter = prop.find("diameter")
        gear = float(prop.findtext("gearratio", "1"))
        self.ct, self.cp = (Table(prop.find(f"table[@name='{s}']")) for s in ("C_THRUST", "C_POWER"))
        super().__init__(
            mass=number("mass_balance/emptywt"),
            area=number("metrics/wingarea"),
            span=number("metrics/wingspan"),
            chord=number("metrics/chord"),
            centre_of_gravity=cg,
            hubs=locations(root.findall("propulsion/engine/thruster/location")),
            senses=self.senses,
            wheels=locations(root.findall("ground_reactions/contact/location")),
            gear_friction=min((float(wheel.findtext("static_friction", "0"))
                               for wheel in root.findall("ground_reactions/contact")), default=0.),
            surface_limits_deg=self.surface_limits_deg,
            tables=self.tables,
            blades=int(float(prop.findtext("numblades"))),
            diameter=float(diameter.text) * (0.0254 if diameter.get("unit") == "IN" else 1),
            gear=gear,
            prop_inertia=float(prop.findtext("ixx")),
            blade_min=float(prop.findtext("minpitch")),
            blade_max=float(prop.findtext("maxpitch")),
            ct=self.ct,
            cp=self.cp,
            motor_rpm_limit=float(self.motor.findtext("rpm_max", str(float(prop.findtext("maxrpm")) * gear))),
            capacity_ah=(float(self.battery.findtext("cell/capacity")) *
                         float(self.battery.findtext("cell_parallel")) *
                         float(self.battery.findtext("module_parallel"))),
        )
        self.arms = self.rotor_arms()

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


@lru_cache(maxsize=6)
def definition(identifier, powertrain="python"):
    if identifier not in PROFILES:
        raise ValueError("KP-2 기체를 선택하세요.")
    return Kp2Definition(identifier, powertrain=powertrain)
