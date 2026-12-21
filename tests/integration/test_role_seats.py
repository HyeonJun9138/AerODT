"""The role-seat Protocols say exactly what the day engine asks of each role.

Two checks keep the declaration true: the engine calls nothing on a seat that
the Protocol does not list, and the reference implementations provide every
listed method with the same parameter names.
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

ENGINE = ROOT / "engine/simulation/scenario_engine.py"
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


@pytest.mark.parametrize("attribute", SEATS)
def test_engine_calls_nothing_the_seat_does_not_declare(attribute):
    protocol, _ = SEATS[attribute]
    used = set(re.findall(rf"self\.{attribute}\.([A-Za-z_][A-Za-z0-9_]*)", ENGINE.read_text(encoding="utf-8")))
    assert used <= members(protocol), f"engine uses undeclared {attribute} members: {sorted(used - members(protocol))}"


@pytest.mark.parametrize("attribute", SEATS)
def test_reference_role_matches_its_seat(attribute):
    protocol, implementation = SEATS[attribute]
    for name, declared in vars(protocol).items():
        if name.startswith("__") or not callable(declared):
            continue
        actual = getattr(implementation, name, None)
        assert actual is not None, f"{implementation.__name__} lacks {name}"
        want = [p for p in inspect.signature(declared).parameters if p != "self"]
        have = [p for p in inspect.signature(actual).parameters if p != "self"]
        assert want == have, f"{implementation.__name__}.{name}{have} differs from seat {want}"
