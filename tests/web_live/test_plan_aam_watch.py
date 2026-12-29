"""The fleet of the representative day that the live monitoring replays (tools/plan_aam_watch.py): the KP-2A carries it.
And the rules that day is planned and recorded by (tools/record_aam_region.py)."""

import copy
import json
from collections import Counter
from types import SimpleNamespace

import pytest

from data.settings.decision_settings import DecisionSettings
from tools import plan_aam_watch as watch, record_aam_region as region


def test_the_cabins_of_a_region_keep_their_ratio_over_vertiports_of_any_size():
    placed, whole = 0, Counter()
    for stands in (4, 3, 7, 2, 5, 9, 1, 6, 3, 8):
        here = watch.cabins(placed, stands)
        assert sum(here.values()) == stands and min(here.values()) >= 0
        whole.update(here)
        placed += stands
    assert whole == Counter(seat2=3, seat4=27, seat6=18)


def test_two_of_three_four_seaters_are_kp2a_and_nothing_else_changes():
    others = ["joby_s4", "x_57"]
    fleet = [dict(aircraft_id=f"A{i}", seats=4, asset_id="kp2a" if i % 2 else others[i // 2 % 2]) for i in range(60)]
    fleet += [dict(aircraft_id="B0", seats=6, asset_id="amvlab_evtol"), dict(aircraft_id="B1", seats=2, asset_id="nasa_quadrotor_collflap"),
              dict(aircraft_id="B2", seats=4, asset_id="kp2a_skid")]
    made = watch.with_kp2a_in_front(fleet)
    assert [r["aircraft_id"] for r in made] == [r["aircraft_id"] for r in fleet]
    four = Counter(r["asset_id"] for r in made[:60])
    assert four["kp2a"] == 40 and four["joby_s4"] + four["x_57"] == 20 and min(four["joby_s4"], four["x_57"]) >= 6
    assert made[60:] == fleet[60:]
    assert Counter(r["asset_id"] for r in fleet[:60])["kp2a"] == 30, "the rows given are left as they are"


def test_every_vertiport_keeps_a_stand_open_for_who_arrives():
    layout = dict(gates=[dict(id=f"G{i}") for i in range(1, 6)], fatos=[dict(id="F1", role="both")])
    ports = [dict(id=f"VP{i}", name=f"VP{i}", group="서울", latitude=37.5 + i / 100, longitude=127., layout=layout) for i in range(3)]
    asked = watch.request(ports, people=45_000, seed=42)
    assert [sum(row["aircraft_by_class"].values()) for row in asked["fleet"]] == [4, 4, 4]
    assert asked["seed"] == dict(mode="fixed", value=42) and asked["demand"]["window_trips"] == 45_000
    assert len(asked["pairs"]) == 3 and asked["fleet_policy"] == "aam_mix"
    assert asked["demand"]["mode"] == "window" and asked["demand_release"] == "spread", "an hour is filled to its last minute"
    assert set(watch.ASKING) == set(watch.EXISTING_REGIONS)


def test_the_rules_an_operator_keeps_never_enter_the_day(tmp_path, monkeypatch):
    """The recorder is run up to its engine in a workspace whose own rules say something else."""
    own = copy.deepcopy(region.day_rules())
    own["psu"]["entry_spacing_s"] += 90.
    (tmp_path / "settings").mkdir()
    (tmp_path / "settings/decisions.json").write_text(json.dumps(own), encoding="utf-8")
    assert DecisionSettings(tmp_path / "settings/decisions.json").read()["psu"] == own["psu"] != region.day_rules()["psu"]
    plan = tmp_path / "plan.json"
    plan.write_text(json.dumps(dict(schedule=dict(flights=[1], problems=[]), scenario_network={}, scenario_vertiports=[
        dict(id="VP1", group=region.EXISTING_REGIONS["seoul"][1][0])])), encoding="utf-8")
    read = []

    class Reached(Exception):
        pass

    def engine(*args, policy, **kw):
        read.append(policy)
        raise Reached

    pilots = SimpleNamespace(mode="none", workers=0, close=lambda: None)
    monkeypatch.setattr(region, "write_dispatch", lambda *a: None)
    monkeypatch.setattr(region, "OperationsBuildings", lambda *a: None)
    monkeypatch.setattr(region, "VertiportOperators", lambda *a: None)
    monkeypatch.setattr(region, "ScenarioEngine", engine)
    monkeypatch.setattr(region.ScenarioPilots, "for_operating_day", lambda libraries, budgets, rules: read.append(rules) or pilots)
    with pytest.raises(Reached):
        region.record(tmp_path, tmp_path / "runs", "seoul", 1, 6, plan_file=plan)
    assert read == [region.day_rules()["pilot"], region.day_rules()]
    assert watch.day_rules is region.day_rules, "the plan is made with the same"
