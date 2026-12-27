"""The role-seat Protocols say exactly what the day engine asks of each role.

Two checks keep the declaration true: the engine asks for every name the Protocol
lists and for no other, and the reference implementations provide every listed
method with the same parameter names.
"""
import inspect
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from engine.contracts import role_seats  # noqa: E402
from engine.simulation.psu_sequencing import PsuSequencer  # noqa: E402
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl  # noqa: E402
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots  # noqa: E402
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators  # noqa: E402

# Where C++ asks a seat of Python.
ADAPTERS = ROOT / "communication/python/native_module/src"
ADAPTER = {"pilots": ("python_pilot_seat.cpp", "PythonPilots"), "ground_control": ("vertiport_seats.cpp", "PythonGroundControl"),
           "vertiport_operators": ("vertiport_seats.cpp", "PythonOperators")}
# The PSU is asked in C++. Its methods have the names of the Protocol there, but for these.
PSU_CALLERS = ("engine/simulation/src", "engine/simulation/bindings", "solutions/aam/integrated_operations/mission/src")
PSU_NAMES = {"FindClearance": "clearance", "CurrentTuning": "tuning", "Stands": "_stands",
             "Reserve": "reserve_priority", "Pad": "_pads", "Pads": "_pads"}
# Declared for others than the engine.
NOT_ASKED = {"psu": {"bundle_order", "committed_arrival_earliest"}, "ground_control": {"configure_routes"}}
SEATS = {
    "psu": (role_seats.PsuSeat, PsuSequencer),
    "pilots": (role_seats.PicSeat, ScenarioPilots),
    "ground_control": (role_seats.VpGroundSeat, VertiportGroundControl),
    "vertiport_operators": (role_seats.VpResourceSeat, VertiportOperators),
}


def members(protocol):
    names = {n for n in vars(protocol) if not n.startswith("__") and callable(vars(protocol)[n])}
    names |= set(getattr(protocol, "__annotations__", {}))
    return names - {"_is_protocol", "_is_runtime_protocol"}


def asked_of_psu():
    text = "".join(path.read_text(encoding="utf-8") for folder in PSU_CALLERS for path in sorted((ROOT / folder).glob("*.[ch]pp")))
    asked = set(re.findall(r"\bpsu->([A-Z]\w+)\(", text)) - {"IsPython", "LookAtSeats"}  # how C++ is put together
    given = set(re.findall(r'psu_seat\.Given\(\)\.attr\("(\w+)"\)', text))
    return given | {PSU_NAMES.get(name) or re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower() for name in asked}


def asked_by_adapter(attribute):
    file, name = ADAPTER[attribute]
    text = (ADAPTERS / file).read_text(encoding="utf-8")
    body = text[text.index(f"class {name} "):]
    body = body[:body.index("\n};\n")]
    seat = re.search(r"py::handle (\w+_);", body).group(1)
    return set(re.findall(rf'(?:\b{seat}\.attr\(|\bMethod\(|\bcan\(|\bCallAt\(|hasattr\({seat}, )"(\w+)"', body))


@pytest.mark.parametrize("attribute", SEATS)
def test_the_engine_asks_exactly_what_the_seat_declares(attribute):
    protocol, _ = SEATS[attribute]
    asked = asked_of_psu() if attribute == "psu" else asked_by_adapter(attribute)
    declared = members(protocol) - NOT_ASKED.get(attribute, set())
    assert asked - declared == set(), f"asked of {attribute} without being declared"
    assert declared - asked == set(), f"declared for {attribute}, asked by nobody"


@pytest.mark.parametrize("attribute", SEATS)
def test_reference_role_matches_its_seat(attribute):
    protocol, implementation = SEATS[attribute]
    for name, declared in vars(protocol).items():
        if name.startswith("__") or not callable(declared):
            continue
        actual = getattr(implementation, name, None)
        assert actual is not None, f"{implementation.__name__} lacks {name}"
        want = [p for p in inspect.signature(declared).parameters if p != "self"]
        if type(actual).__name__ == "instancemethod":  # bound straight from C++: the signature stands in its text
            have = re.findall(r"[(,] (\w+):", actual.__doc__.splitlines()[0])
        else:
            have = [p for p in inspect.signature(actual).parameters if p != "self"]
        assert want == have, f"{implementation.__name__}.{name}{have} differs from seat {want}"
