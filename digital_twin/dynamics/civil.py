"""Resolve the installed civil aircraft before creating a runtime.

The family is part of the key. A KP-2 Mini on its wheels and the same
exterior in the VTOL room do not have the same active axes or physics clock.
Only immutable package descriptions are cached here.
"""

from dataclasses import dataclass
from functools import lru_cache

from digital_twin.model_library import vehicle_flight_models as models
from digital_twin.model_library.compiler.compile_uam_package import load_jsonc
from . import _catalog, binding


@dataclass(frozen=True, slots=True)
class FlightBinding:
    engine: str
    controller: str
    model: str
    airframe: str
    rotor_count: int
    tilt_count: int
    step_s: float

    def reference(self):
        return dict(engine=self.engine, controller=self.controller, model=self.model, airframe=self.airframe,
                    rotor_count=self.rotor_count, tilt_count=self.tilt_count, step_s=self.step_s)


@dataclass(frozen=True, slots=True)
class DroneBinding(FlightBinding):
    mass_kg: float
    powered_rotor_count: int

    def reference(self):
        return dict(FlightBinding.reference(self), powered_rotor_count=self.powered_rotor_count)

    def check_native(self, actual):
        expected = dict(model=self.model, airframe=self.airframe, step_ns=round(self.step_s * 1e9),
                        mass_kg=self.mass_kg, powered_rotor_count=self.powered_rotor_count, tilt_count=self.tilt_count)
        if not isinstance(actual, dict) or any(actual.get(k) != v for k, v in expected.items()):
            raise ValueError(f"flight_model: {self.model} 드론 패키지와 실행 파일의 구성이 다릅니다.")


class AamBinding(FlightBinding):
    __slots__ = ()

    @property
    def package(self):
        return models.model(self.model)

    def check_observation(self, actual, *, first_tick=False):
        """A renamed DLL must not fly another aircraft under the requested model's label."""
        expected = self.package
        fields = ("package_id", "package_version", "controller_id", "airframe", "mass_kg")
        if (not isinstance(actual, dict) or actual.get("schema_version") != 1
                or any(actual.get(k) != getattr(expected, k) for k in fields)
                or not self._matches_actuators(actual.get("rotors"), actual.get("tilts"))
                or (first_tick and actual.get("physics_time_s") != self.step_s)):
            raise ValueError(f"flight_model: {self.model} 모델 패키지와 실행 파일이 일치하지 않습니다.")

    def _matches_actuators(self, rotors, tilts):
        expected = self.package
        if (not isinstance(rotors, dict) or rotors.keys() != expected.rotor_ids
                or not isinstance(tilts, dict) or len(tilts) != self.tilt_count):
            return False
        remaining = set(expected.tilting_rotor_ids)
        for hinge in tilts.values():
            key = hinge.get("rotor_id") if isinstance(hinge, dict) else None
            if not isinstance(key, str) or key not in remaining:
                return False
            remaining.remove(key)
            # These fields come from the same sample, including negative rear hinges.
            if (not isinstance(rotors[key], dict) or hinge.get("actual_rad") is None
                    or hinge["actual_rad"] != rotors[key].get("tilt_actual_rad")):
                return False
        return not remaining


def _choice(vehicle, which="serving"):
    entry = binding(vehicle, which)
    registered = _catalog()["engines"].get(entry["engine"])
    if not registered or entry["controller"] not in registered["controllers"]:
        raise ValueError(f"기체와 동역학 제어기 연결을 확인하세요. {vehicle}")
    return entry


@lru_cache(maxsize=1)
def _drone_packages():
    root = models.PACKAGES / "multirotor"
    quads = load_jsonc(root / "aerodt_quadrotor/civil_profiles.json")["models"]
    result = {}
    rotor = _choice("drone.multirotor")
    for path in sorted(root.glob("*/manifest.jsonc")):
        package = load_jsonc(path)
        body = load_jsonc(path.parent / package["model"])
        step_ns = load_jsonc(path.parent / package["scene"])["clock"]["step-ns"]
        if (package["airframe"] != body["controller"]["airframe-setup"] or step_ns <= 0
                or package["physics"] != "fast-physics" or package["controller"] != "simple-flight"):
            raise ValueError(f"드론 기체 구성 불일치 {package['package-id']}")
        actuators = [a["type"] for a in body["actuators"] if a.get("enabled", True)]
        count = actuators.count("rotor")
        names = quads if path.parent.name == "aerodt_quadrotor" else (path.parent.name,)
        for name in names:
            mass = quads[name]["mass_kg"] if name in quads else body["links"][0]["inertial"]["mass"]
            result["multirotor", name] = DroneBinding(
                rotor["engine"], rotor["controller"], name, package["airframe"],
                count, actuators.count("tilt"), step_ns / 1e9, mass, count)
    runway = _choice("drone.fixed_wing")
    for name, profile in load_jsonc(models.PACKAGES / runway["profiles"])["models"].items():
        # This flight mode locks both nacelles forward and stops the rear pair.
        count = profile["prop_count"]
        layout = profile.get("runway_actuators")
        powered = len(layout["powered_rotors"]) if layout else count
        if layout and (len(set(layout["rotor_order"])) != count or len(layout["rotor_order"]) != count
                       or not 0 < powered == len(set(layout["powered_rotors"]))
                       or not set(layout["powered_rotors"]) <= set(layout["rotor_order"])):
            raise ValueError(f"활주 기체의 구동 로터 구성을 확인하세요. {name}")
        result["conventional", name] = DroneBinding(
            runway["engine"], runway["controller"], name, "fixed-wing", count, 0, runway["step_s"],
            profile["mass_kg"], powered)
    return result


@lru_cache(maxsize=8)
def _kp2(identifier, powertrain):
    executor = _catalog()["vdt_executors"].get(powertrain)
    if not executor:
        raise ValueError("설치된 전동계 모델을 선택하세요.")
    for vehicle, entries in _catalog()["vehicles"].items():
        if vehicle.startswith("vdt.") and entries["serving"]["model"] == identifier:
            item = _choice(vehicle, executor["binding"])
            model = item["model"]
            if item["engine"] == "vdt_python":
                # The delivery updater can install a later database version.
                from .vdt.definition import vdt_aircraft
                model = vdt_aircraft(identifier)
            return FlightBinding(item["engine"], item["controller"], model,
                                 "vtol-front-tiltrotor", 4, 2, executor["step_s"])
    raise ValueError("KP-2 기체를 선택하세요.")


@lru_cache(maxsize=16)
def aam_model(model_id):
    package = models.model(model_id)
    item = _choice("aam.tiltrotor")
    if item["engine"] != "native_rigid_body" or item["controller"] != "simple_flight":
        raise ValueError("flight_model: AAM 실행기와 제어기 연결을 확인하세요.")
    return AamBinding(item["engine"], package.controller_id, package.id, package.airframe,
                      package.rotor_count, package.tilt_count, item["step_s"])


def aam_for_plan(plan):
    return aam_model(models.for_plan(plan).id)


def _use_entry(asset_id, use):
    """What an aircraft's catalogue entry says serves this use, or None (its AAM package)."""
    uses = _catalog().get("uses", {})
    if use not in uses:
        raise ValueError(f"동역학 쓰임새를 확인하세요: {use}")
    table = _catalog().get("aircraft", {})
    entry = table.get(asset_id) or {}
    if "same_as" in entry:
        entry = table[entry["same_as"]]
    return entry.get(use)


def _flies_as(asset_id):
    """The aircraft whose dynamics an exterior shares (catalogue `same_as`, KP-2A-SKID as KP-2A)."""
    return (_catalog().get("aircraft", {}).get(asset_id) or {}).get("same_as", asset_id)


def _for_use(asset_id, use, pinned):
    item = _use_entry(asset_id, use)
    family = (item or {}).get("family", "aam")
    if family == "aam":
        selected = aam_for_plan({"aircraft": {"asset_id": _flies_as(asset_id), "flight_model": pinned}})
        # The catalogue and the package bindings name the same model, or neither is believed.
        if pinned is None and item and item.get("model") not in (None, selected.model):
            raise ValueError(f"{asset_id}: catalog.json과 flight_model_bindings.json의 모델이 다릅니다.")
        return selected
    if family == "vdt" and pinned is None:
        return _kp2(item["model"], item.get("powertrain", "python"))
    if family == "multirotor_python" and pinned is None:
        return _python_multirotor(item["model"])
    raise ValueError(f"{asset_id}의 {use} 동역학 연결을 확인하세요.")


@lru_cache(maxsize=4)
def _python_multirotor(model_id):
    """A multirotor on the Python plant (VoloCity): the engine and law of its catalogue vehicle, rotors from its
    package (digital_twin/dynamics/multirotor)."""
    vehicle = next((name for name, entries in _catalog()["vehicles"].items()
                    if entries.get("serving", {}).get("engine") == "multirotor_python"
                    and entries["serving"].get("model") == model_id), None)
    if vehicle is None:
        raise ValueError(f"멀티로터 기체 연결을 확인하세요: {model_id}")
    item = _choice(vehicle)
    from .multirotor.airframe import load
    airframe = load(model_id)
    return FlightBinding(item["engine"], item["controller"], model_id, f"multirotor-{airframe.rotor_count}",
                         airframe.rotor_count, 0, float(item.get("step_s", airframe.profile["step_s"])))


def uses_of(asset_id):
    """{use: reference()} for every use the catalogue names, with what flies each."""
    return {use: _for_use(asset_id, use, None).reference() for use in _catalog().get("uses", {})}


def resolve(family, identifier, *, powertrain=None, pinned=None, use=None):
    if not isinstance(identifier, str) or not identifier:
        raise ValueError("기체를 선택하세요.")
    if powertrain is not None and (family != "vdt" or not isinstance(powertrain, str)):
        raise ValueError("전동계와 비행 방식을 확인하세요.")
    if pinned is not None and family != "aam":
        raise ValueError("flight_model: 다른 비행 방식의 기체 설정입니다.")
    if use is not None:
        if family != "aam":
            raise ValueError("쓰임새로 고르는 기체는 AAM 기체입니다.")
        return _for_use(identifier, use, pinned)
    if family == "aam":
        return aam_for_plan({"aircraft": {"asset_id": identifier, "flight_model": pinned}})
    if family == "vdt":
        return _kp2(identifier, "python" if powertrain is None else powertrain)
    if family in ("multirotor", "conventional"):
        selected = _drone_packages().get((family, identifier))
        if selected:
            return selected
    raise ValueError(f"비행 방식에 등록되지 않은 기체입니다. {family} / {identifier}")
