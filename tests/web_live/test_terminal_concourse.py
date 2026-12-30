"""Terminal projections share the deck's timetable, passenger groups and installed geometry."""
from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.operating_context_routes import create_operating_context_router
from engine.simulation import terminal_flow
from models import flight_plan, passenger_boarding
from models.vertiport_layout import PATTERNS
from server.web_dashboard.operating_context import OperatingContext
from tests.web_live.test_terminal_plan import port
from tools.record_aam_region import remember_boarding

DEPARTURE = dict(direction="departure", time_s=36000, flight_id="A", gate="G1", passengers=4)
ARRIVAL = dict(direction="arrival", time_s=36100, flight_id="B", gate="G2", passengers=3, ata_s=36400)
URL = "/api/operations/context/vertiports/VP001/terminal"


def activities(result, person):
    return [result["actions"][i] for i in person["track"][3::5]]


def context(layout):
    installed = [dict(id="VP001", layout=layout)]
    return OperatingContext(None, SimpleNamespace(selected=False), lambda: installed, None, None, None, None)


@pytest.mark.parametrize("pattern", PATTERNS)
def test_each_installed_floor_joins_the_assigned_lift_in_both_directions(pattern):
    terminal = port(pattern=pattern)["terminal"]
    result = terminal_flow.concourse(terminal, [DEPARTURE, ARRIVAL])
    assert result["lanes"] == len(terminal["plan"]["security"]["lanes"])
    assert len(result["tracks"]) == 7
    assert result["tight"] == result["unrouted"] == result["unassigned"] == 0
    for p in result["tracks"]:
        timeline = p["track"][::5]
        assert timeline == sorted(timeline)
        actions = activities(result, p)
        assert len(timeline) == len(actions) and actions[-1] == "gone"
        if p["inbound"]:
            assert p["gate"] == "G2" and timeline[0] > ARRIVAL["ata_s"]
            assert actions[0] == "lift" and "exit" in actions and "screen" not in actions
        else:
            assert p["gate"] == "G1" and timeline[0] < DEPARTURE["time_s"] - passenger_boarding.GATHER_S
            assert [a for a in actions if a in ("id", "screen", "gate", "lift")] == ["id", "screen", "gate", "lift"]


def test_dispatch_wait_after_gathering_preserves_every_arrival_and_the_two_lift_loads():
    layout = port()
    before = deepcopy(layout)
    ctx = context(layout)
    pose = flight_plan.taxi_path(layout, "G1", "F1")["points"][0]
    late = dict(DEPARTURE, gather_s=36000, boarding_s=36202.4, atd_s=36230,
                asset="kp2a", pose=[pose[1], pose[0], 0.])
    on_time = dict(late, boarding_s=36000, atd_s=36031)
    first = ctx.terminal("VP001", [on_time])
    second = ctx.terminal("VP001", [late])
    assert layout == before and first["tracks"] == second["tracks"]
    transfer, = second["walks"]
    assert transfer["gather_s"] == 36000 and transfer["start_s"] == 36202.4
    assert len(transfer["walk"]["release_s"]) == 4
    ends = {p["number"]: p["track"][-5] for p in second["tracks"]}
    for i, gather in enumerate(transfer["walk"]["lounge"]["gather"]):
        assert ends[i] == pytest.approx(transfer["gather_s"] + gather["appear_s"], abs=.001)
    assert ends[3] - ends[0] == passenger_boarding.GATHER_GAP_S
    later = ctx.terminal("VP001", [dict(late, gather_s=36101)])
    assert {p["number"]: p["track"][0] for p in later["tracks"]} == {
        p["number"]: p["track"][0] for p in first["tracks"]}
    assert all(p["track"][-5] == ends[p["number"]] + 101 for p in later["tracks"])


def test_alighting_uses_a_separate_exit_time_for_every_stair_or_lift_user():
    layout = port(heading_deg=104)
    lat, lon = flight_plan.taxi_path(layout, "G2", "F1")["points"][0]
    result = context(layout).terminal("VP001", [dict(ARRIVAL, pose=[lon, lat, 0], asset="kp2a")])
    item, = result["walks"]
    walk = item["walk"]
    assert walk["alighting"] and walk["lounge"]["down"][:2] == ["stair", "lift"]
    for person in result["tracks"]:
        i = person["number"]
        route = walk["passenger_routes"][i] if walk.get("passenger_routes") else walk
        lounge = walk["lounge"]
        ride = lounge["down"][i] == "lift"
        path = lounge["lift_path"] if ride else lounge
        end = (item["start_s"] + (walk.get("crew") or {}).get("hold_s", 0)
               + walk["release_s"][i] + route["walk_s"] + path["distances_m"][-1] / walk["walk_mps"]
               + (lounge["lift"]["close_s"] if ride else 0))
        assert person["track"][0] == pytest.approx(end + passenger_boarding.LIFT_CLOSE_S, abs=.005)


def test_delayed_party_does_not_get_rebooked_or_made_up():
    t = port()["terminal"]
    rows = [dict(DEPARTURE, gate=""), dict(DEPARTURE, status="cancelled", flight_id="C"),
            dict(DEPARTURE, passengers=0, flight_id="F"), dict(ARRIVAL, ata_s=None)]
    answer = terminal_flow.concourse(t, rows)
    assert answer["unassigned"] == 4 and not answer["walks"]
    for p in answer["tracks"]:
        assert p["flight"] == "A" and not p["gate"]
        assert "lift" not in activities(answer, p) and p["track"][-5] > 36000
    assert terminal_flow.concourse(t, [])["tracks"] == []


def test_congestion_retains_the_full_manifest_and_charges_real_service_times():
    t = port()["terminal"]
    pressure = [dict(DEPARTURE, flight_id=f"F{i}", passengers=6, gate=f"G{i % 8+1}") for i in range(28)]
    result = terminal_flow.concourse(t, pressure)
    assert len(result["tracks"]) == 168
    assert result["tight"] > 0 and not result["unrouted"]
    seen = set()
    for p in result["tracks"]:
        actions = activities(result, p)
        seen.update(actions)
        for start, finish, name in zip(p["track"][::5], p["track"][5::5], actions):
            if name in ("id", "screen", "gate"):
                assert finish - start >= 1.999
    assert seen >= {"queue", "sit", "food", "shop", "restroom"}


def test_taxi_request_does_not_start_the_clock_before_skids_are_secured():
    observed = {}
    aircraft = SimpleNamespace(phase="gate_out", flight={"flight_id": "A", "off_block_s": 24300}, ready_s=24400)
    engine = SimpleNamespace(time_s=24498, _passenger_flow=lambda *_: None)
    remember_boarding(engine, aircraft, observed)
    assert not observed
    engine.time_s = 24504
    engine._passenger_flow = lambda *_: {"phase": "boarding", "elapsed_s": 1.6}
    remember_boarding(engine, aircraft, observed)
    engine.time_s += 9
    remember_boarding(engine, aircraft, observed)
    assert observed == {"A": {"boarding_s": 24502.4, "gather_s": 24400}}


def test_endpoint_cannot_replace_the_installed_room_or_advance_the_day():
    layout = port()
    ctx = context(layout)
    app = FastAPI()
    app.include_router(create_operating_context_router(ctx))
    with TestClient(app) as client:
        data = {"movements": [DEPARTURE], "fittings": {"blocks_m": [], "kiosks_m": []}}
        response = client.post(URL, json=data)
        assert response.headers["cache-control"] == "no-store"
        answer = response.json()
        assert answer["vertiport_id"] == "VP001" and len(answer["tracks"]) == 4
        assert "fittings" not in layout["terminal"]
        assert client.post(URL.replace("VP001", "VP404"), json=data).status_code == 404
        for change in (dict(passengers=33), dict(passengers=-1), dict(passengers=True),
                       dict(time_s=-1), dict(direction="start"), dict(pose=[190, 40, 0]),
                       dict(pose=[0, 0, 0]), dict(descent_s=[1800]),
                       dict(gather_s=24700., boarding_s=24200.)):
            assert client.post(URL, json=dict(movements=[dict(DEPARTURE, **change)])).status_code == 422
        assert client.post(URL, json=dict(movements=[DEPARTURE, DEPARTURE])).status_code == 422
        riders = [dict(DEPARTURE, flight_id=str(i), passengers=32) for i in range(188)]
        assert client.post(URL, json=dict(movements=riders)).status_code == 422
        pair = [DEPARTURE, dict(ARRIVAL, flight_id=DEPARTURE["flight_id"])]
        assert client.post(URL, json=dict(movements=pair)).status_code == 200
        assert client.post(URL, json=dict(movements=[DEPARTURE]*769)).status_code == 422
        assert client.post(URL, json=dict(movements=[])).json()["tracks"] == []
