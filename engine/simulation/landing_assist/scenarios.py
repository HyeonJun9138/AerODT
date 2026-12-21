"""The landing scenarios: who and what is on the deck, how the approach is flown, what the weather does.

Named scenarios are for the cabin display and the verification set; ``random_scenario`` draws the
varied ones training learns from. A scenario is a description (``ScenarioSpec``); ``build`` turns it
into the scene, the approach and the conditions for one run.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field, replace

import numpy as np

from .approach import ApproachProfile
from .scene import DeckScene, debris, drone, ground_vehicle, parked_aircraft, person, structure_object
from .sensors import Conditions


@dataclass(frozen=True)
class ScenarioSpec:
    id: str
    label: str
    line: str
    hazards: tuple[dict, ...] = ()      # objects placed by makers below, as plain dictionaries
    course_deg: float = 0.
    wind_mps: float = 3.
    conditions: Conditions = field(default_factory=Conditions)
    seed: int = 0

    def describe(self):
        return {"id": self.id, "label": self.label, "line": self.line, "course_deg": self.course_deg,
                "wind_mps": self.wind_mps, "conditions": self.conditions.describe(),
                "hazards": [dict(item) for item in self.hazards]}


SCENARIOS = (
    ScenarioSpec("clear", "정상 접근", "패드가 비어 있는 평소의 접근"),
    ScenarioSpec("crew_on_pad", "패드 위 작업자", "패드 위 작업자가 결심 고도 전에 빠져나감",
                 hazards=({"kind": "person", "path": [[0, 3.5, 2.0, 0, 0], [27, 3.5, 2.0, 0, 0], [37, 3.5, 17.0, 0, 90]]},)),
    ScenarioSpec("debris", "패드 위 낙하물", "TLOF 안에 작은 낙하물(높이 0.3 m)",
                 hazards=({"kind": "debris", "x": -2.2, "y": 1.6},)),
    ScenarioSpec("cart_incursion", "지상 차량 진입", "하강 중에 지상 차량이 FATO로 들어옴",
                 hazards=({"kind": "vehicle", "path": [[0, 8.0, -26.0, 0, 90], [50, 8.0, -26.0, 0, 90], [60, 6.0, -6.0, 0, 95]]},)),
    ScenarioSpec("parked_close", "옆 스탠드 주기 기체", "가까운 스탠드에 기체가 서 있음(패드는 비어 있음)",
                 hazards=({"kind": "aircraft", "x": 9.0, "y": -21.0, "yaw": 90},)),
    ScenarioSpec("dust", "하강풍 먼지", "착륙 직전 먼지가 크게 일어남(패드는 비어 있음)",
                 conditions=Conditions(dust=1.)),
    ScenarioSpec("left_fault", "좌측 카메라 고장", "좌측 카메라가 꺼진 채 접근, 패드 왼쪽에 작업자",
                 hazards=({"kind": "person", "path": [[0, -1.0, 4.5, 0, 0]]},),
                 conditions=Conditions(faults=("left",))),
    ScenarioSpec("latency", "관측 지연", "기체 센서 처리 0.6 초 지연",
                 hazards=({"kind": "debris", "x": 1.0, "y": -3.0, "size": [.7, .5, .4]},),
                 conditions=Conditions(latency_s=.6)),
    ScenarioSpec("fog", "안개", "가시 거리 감소로 센서 거리가 줄어듦",
                 hazards=({"kind": "person", "path": [[0, 5.0, -2.0, 0, 0]]},),
                 conditions=Conditions(fog=.8, rain=.3)),
    ScenarioSpec("link_lost", "버티포트 링크 끊김", "버티포트 라이다 자료 없이 접근, 착륙 직전 패드에 낙하물",
                 hazards=({"kind": "debris", "x": 3.0, "y": 2.4, "appear_s": 50.0},),
                 conditions=Conditions(link_lost=True)),
)
BY_ID = {item.id: item for item in SCENARIOS}

CONDITION_CHOICES = {
    "fog": "안개", "rain": "비", "dust": "하강풍 먼지", "latency_s": "처리 지연", "link_lost": "버티포트 링크 끊김",
    "faults": "센서 고장",
}


def scenario(identifier):
    try:
        return BY_ID[identifier]
    except KeyError:
        raise ValueError(f"알 수 없는 시나리오입니다: {identifier}") from None


def with_conditions(spec, overrides):
    """The scenario with some conditions replaced (from the display's switches)."""
    if not overrides:
        return spec
    current = spec.conditions
    values = {}
    for key in ("fog", "rain", "dust", "latency_s"):
        if key in overrides and overrides[key] is not None:
            values[key] = float(min(max(float(overrides[key]), 0.), 2. if key == "latency_s" else 1.))
    if "link_lost" in overrides and overrides["link_lost"] is not None:
        values["link_lost"] = bool(overrides["link_lost"])
    if "faults" in overrides and overrides["faults"] is not None:
        values["faults"] = tuple(str(item) for item in overrides["faults"])
    return replace(spec, conditions=replace(current, **values))


def _hazard(identifier, item):
    kind = item["kind"]
    appear = float(item.get("appear_s", -math.inf))
    vanish = float(item.get("vanish_s", math.inf))
    if kind == "person":
        return person(identifier, [tuple(row) for row in item["path"]], appear_s=appear, vanish_s=vanish)
    if kind == "vehicle":
        return ground_vehicle(identifier, [tuple(row) for row in item["path"]], appear_s=appear, vanish_s=vanish)
    if kind == "aircraft":
        return parked_aircraft(identifier, float(item["x"]), float(item["y"]), float(item.get("yaw", 0.)))
    if kind == "debris":
        size = tuple(item.get("size", (.55, .42, .3)))
        return debris(identifier, float(item["x"]), float(item["y"]), size=size,
                      yaw_deg=float(item.get("yaw", 20.)), appear_s=appear)
    if kind == "drone":
        return drone(identifier, [tuple(row) for row in item["path"]], appear_s=appear, vanish_s=vanish)
    raise ValueError(f"알 수 없는 물체 종류입니다: {kind}")


@dataclass(frozen=True)
class BuiltScenario:
    spec: ScenarioSpec
    scene: DeckScene
    approach: ApproachProfile
    conditions: Conditions


def build(spec, site):
    rng = np.random.default_rng(spec.seed)
    objects = [structure_object(100 + k, item) for k, item in enumerate(site.structures)]
    objects += [_hazard(1 + k, item) for k, item in enumerate(spec.hazards)]
    approach = ApproachProfile(course_deg=spec.course_deg, wind_mps=spec.wind_mps,
                               wind_phase=float(rng.uniform(0, 2 * math.pi)))
    return BuiltScenario(spec, DeckScene(site, objects), approach, spec.conditions)


def random_scenario(seed, site):
    """A varied scenario for training: hazards, approach and weather drawn at random."""
    rng = np.random.default_rng(seed)
    d = site.pad.vehicle_d_m
    hazards = []

    def spot(radius):
        r = radius * math.sqrt(rng.uniform(0, 1)); a = rng.uniform(0, 2 * math.pi)
        return r * math.cos(a), r * math.sin(a)

    for _ in range(rng.integers(0, 3)):
        x, y = spot(site.pad.safety_radius_m * 1.2)
        if rng.random() < .5:
            hazards.append({"kind": "person", "path": [[0, x, y, 0, 0]]})
        else:
            x2, y2 = spot(site.pad.safety_radius_m * 1.4)
            t0 = float(rng.uniform(10, 60))
            hazards.append({"kind": "person", "path": [[0, x, y, 0, 0], [t0, x, y, 0, 0], [t0 + 12, x2, y2, 0, 0]]})
    for _ in range(rng.integers(0, 3)):
        x, y = spot(site.pad.fato_radius_m * 1.1)
        size = [float(rng.uniform(.3, .9)), float(rng.uniform(.25, .7)), float(rng.uniform(.22, .5))]
        hazards.append({"kind": "debris", "x": x, "y": y, "size": size, "yaw": float(rng.uniform(0, 180))})
    if rng.random() < .45:
        x0 = float(rng.uniform(-20, 20))
        t0 = float(rng.uniform(5, 55))
        x1, y1 = spot(site.pad.fato_radius_m)
        hazards.append({"kind": "vehicle", "path": [[0, x0, -26., 0, 90], [t0, x0, -26., 0, 90], [t0 + 12, x1, y1, 0, 70]]})
    if rng.random() < .5:
        stand = site.stands[int(rng.integers(len(site.stands)))]
        hazards.append({"kind": "aircraft", "x": stand[0] + float(rng.uniform(-1, 1)),
                        "y": stand[1] + float(rng.uniform(0, 7)), "yaw": stand[2] + float(rng.uniform(-10, 10))})
    faults = ()
    if rng.random() < .2:
        faults = (str(rng.choice(["left", "right", "nose_down", "belly"])),)
    conditions = Conditions(fog=float(rng.choice([0., 0., 0., .5, .9])), dust=float(rng.uniform(.1, 1.)),
                            rain=float(rng.choice([0., 0., .3, .8])), faults=faults,
                            latency_s=float(rng.choice([0., 0., .3, .6])), link_lost=bool(rng.random() < .25))
    return ScenarioSpec(f"random_{seed}", "학습용", "", hazards=tuple(hazards),
                        course_deg=float(rng.uniform(-50, 50)), wind_mps=float(rng.uniform(0, 7)),
                        conditions=conditions, seed=int(seed))
