"""Flight dynamics of AeroDT: which engine flies which vehicle, and with which control law.

catalog.json is the one list of it: every engine (where its code is, how faithful it is, the screens it serves),
every control law, and for each kind of vehicle the engine and controller that fly it today and the ones that
are to fly it next. An engine marked `contract` answers to plant.Plant and is built here by `plant`; the others
are reached through their own modules until they are brought under the same contract (README.md says in what
order). Nothing chooses an engine by a path of its own: it asks here.
"""

from copy import deepcopy
from functools import lru_cache
from importlib import import_module
import json
from pathlib import Path

from .plant import FlightState, Plant

ROOT = Path(__file__).resolve().parents[2]
CATALOG = Path(__file__).with_name("catalog.json")
BUILDERS = {"vdt_python": ("digital_twin.dynamics.vdt.plant", "VdtPlant"),
            "multirotor_python": ("digital_twin.dynamics.multirotor.plant", "MultirotorPlant")}

__all__ = ["FlightState", "Plant", "binding", "catalog", "engine", "plant", "resolve_flight", "uses"]


@lru_cache(maxsize=1)
def _catalog():
    return json.loads(CATALOG.read_text(encoding="utf-8"))


def catalog():
    """A caller may annotate its own copy, never another flight's defaults."""
    return deepcopy(_catalog())


def engine(identifier):
    try:
        return deepcopy(_catalog()["engines"][identifier])
    except KeyError:
        raise ValueError(f"등록되지 않은 동역학 엔진입니다: {identifier}") from None


def binding(vehicle, which="serving"):
    """The engine, controller and model of a kind of vehicle: what flies it now, or (`which="next"`) what is to."""
    try:
        return dict(_catalog()["vehicles"][vehicle][which])
    except KeyError:
        raise ValueError(f"'{vehicle}'의 {which} 동역학이 등록되어 있지 않습니다.") from None


def resolve_flight(family, identifier, *, powertrain=None, pinned=None, use=None):
    """Resolve a civil flight without loading a DLL, a vendor FDM or a running aircraft.

    `use` says what the flight is for (catalog.json `uses`: "single", "fleet", "estimate"); the catalog's
    `aircraft` table then picks the dynamics, e.g. the VDT plant for one KP-2A and its FastPhysics extract
    for a day of many. Without `use` an AAM aircraft resolves to its installed package as before."""
    from .civil import resolve
    return resolve(family, identifier, powertrain=powertrain, pinned=pinned, use=use)


def uses(asset_id):
    """Every use of an aircraft and the dynamics that serve it: {use: reference()}."""
    from .civil import uses_of
    return uses_of(asset_id)


def plant(identifier, *args, **kwargs):
    """Build a plant of an engine that answers to the plant contract."""
    if not engine(identifier)["contract"] or identifier not in BUILDERS:
        raise ValueError(f"{identifier} 엔진은 아직 공통 플랜트 규약으로 만들 수 없습니다. 해당 모듈을 직접 사용하세요.")
    module, name = BUILDERS[identifier]
    return getattr(import_module(module), name)(*args, **kwargs)
