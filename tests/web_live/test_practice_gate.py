"""What every aircraft flown by hand from a vertiport has at its gate (docs/adr/20261230_gate.md)."""
import math
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.web_dashboard.domains.drone import drone_router
from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models
from solutions.aam.flight_simulation.mission.manual_gate import PracticeGateFlight, gate_service, turnaround_facts

ROOT = Path(__file__).resolve().parents[2]
SEATS = {"projectairsim_airtaxi": 2, "joby_s4": 4, "amvlab_evtol": 6, "volocity": 1}
ON_SKIDS = {"projectairsim_airtaxi", "volocity"}
STEP = .04


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path_factory.mktemp("flights"), flights_only=True))
    with TestClient(app) as client:
        return client.get("/api/v1/drone/config?site=vertiport_vp002&include_aam=true").json()["site"]


class Hand:
    """Somebody at the buttons and the sticks, who remembers what the display was told."""

    def __init__(self, site, craft, passengers):
        model = next(row for row in practice_models(ROOT) if row["id"] == craft)
        runtime = AamPractice(craft, heading_deg=site.get("heading_deg", 0.), root=ROOT, wind_ned_mps=(0., 0., 0.))
        self.flight = PracticeGateFlight(runtime, site, model, dict(id="free", waypoints=[]), mode="normal", logger=None,
                                         service=dict(passengers=passengers))
        self.now, self.seen = self.flight.snapshot(), []

    @property
    def ground(self):
        return self.now["ground_service"]

    def step(self):
        self.now = self.flight.step(STEP)
        self.seen.append(self.now)

    def until(self, wanted, seconds):
        for _ in range(round(seconds / STEP)):
            if wanted(self.now):
                return self.now
            self.step()
        raise AssertionError((self.now["time_s"], self.now["phase"], self.ground["stage"], self.ground.get("carrier")))

    def stage(self, *names, seconds=200):
        return self.until(lambda s: s["ground_service"]["stage"] in names, seconds)

    def ask(self, request):
        self.flight.action("ground", request)
        self.now = self.flight.snapshot()

    def carry(self):
        if self.flight.skid:
            self.until(lambda s: s["ground_service"]["carrier"]["phase"] != "clear", 250)
            self.ask("call_carrier")
            self.until(lambda s: s["ground_service"]["carrier"]["phase"] in ("secured", "loaded"), 250)

    def drive(self):
        for _ in range(12000):
            guide = self.ground.get("drive")
            if not guide or guide["remaining_m"] <= 1.9:  # it counts as there once the sticks are let go
                break
            turn = (guide["bearing_deg"] - self.now["heading_deg"] + 180) % 360 - 180
            back = abs(turn) > 90
            turn = (turn + 360) % 360 - 180 if back else turn
            ahead = min(.7, max(0., (guide["next_m"] - 1.) * .23)) if abs(turn) < 10 and guide["remaining_m"] > 1.9 else 0.
            self.flight.set_input(dict(forward=-ahead if back else ahead, right=turn * .35))
            self.step()
        self.flight.set_input({})
        self.until(lambda s: s["ground_service"].get("drive", {}).get("can_dock", True), 20)
        self.ask("dock")


def test_the_seats_and_the_skids_are_those_of_the_airframe():
    listed = {row["id"]: row for row in practice_models(ROOT)}
    for asset, seats in SEATS.items():
        assert turnaround_facts(asset) == dict(passenger_seats=seats, on_skids=asset in ON_SKIDS)
        assert listed[asset]["passenger_seats"] == seats
        assert gate_service(asset)["battery"]["charger_kw"] > 0


@pytest.mark.parametrize("craft", SEATS)
def test_a_hop_from_the_gate_and_back_with_passengers_and_a_charge(site, craft):
    seats = SEATS[craft]
    hand = Hand(site, craft, seats)
    try:
        with pytest.raises(ValueError):
            Hand(site, craft, seats + 1)
        hand.carry()
        hand.ask("board")
        assert len(hand.flight.walks[hand.ground["vertiport"]]["boarding"]["release_s"]) == seats
        hand.until(lambda s: s["ground_service"]["on_board"] == seats, 120)
        if hand.flight.skid:
            hand.until(lambda s: s["ground_service"]["carrier"]["phase"] == "loaded", 60)
            assert hand.ground["carrier"]["lift_m"] > .1
        hand.stage("boarded", "carrier")
        hand.ask("taxi_out")
        hand.drive()
        hand.stage("departure")
        hand.flight.action("takeoff")
        hand.until(lambda s: s["phase"] == "flying", 60)
        hand.flight.action("return")
        hand.stage("arrival")
        hand.carry()
        hand.ask("taxi_in")
        hand.drive()
        hand.stage("unload")
        hand.ask("alight")
        hand.stage("service")
        assert hand.ground["on_board"] == 0

        before = hand.now["battery_pct"]
        assert before < 100. and hand.ground["charger"]
        hand.seen.clear()
        hand.ask("charge")
        assert hand.ground["plugged"] is False
        # The cable is brought and plugged in first, then the battery fills by the rule of a day of operations.
        delay = gate_service(craft)["battery"]["connect_delay_s"]
        hand.until(lambda s: s["ground_service"].get("plugged"), delay + 1.)
        assert hand.now["battery_pct"] <= before
        hand.until(lambda s: s["battery_pct"] > min(99., before + .5), 120)
        rows = [row for state in hand.seen for row in state["ground_service"].get("crew", ()) if row["role"] == "charger"]
        assert rows and {segment["action"] for segment in rows[-1]["segments"]} >= {"walk", "plug"}
        hand.stage("charged", seconds=1800)
        assert hand.now["battery_pct"] > 99.
        hand.ask("disconnect")
        assert hand.ground["stage"] == "service"
    finally:
        hand.flight.close()


def test_the_marshaller_comes_out_for_a_taxi(site):
    hand = Hand(site, "joby_s4", 1)
    try:
        hand.ask("board")
        hand.stage("boarded")
        hand.ask("taxi_out")
        hand.seen.clear()
        hand.drive()
        told = [row["role"] for state in hand.seen for row in state["ground_service"].get("crew", ())]
        assert "marshaller" in told and "stair" not in told
        # Only what is new is sent.
        assert sum("crew" in state["ground_service"] for state in hand.seen) < len(hand.seen) / 3
    finally:
        hand.flight.close()


def test_a_flight_on_the_wing_reports_the_surfaces_of_its_flight_model():
    for craft in ("joby_s4", "amvlab_evtol", "projectairsim_airtaxi"):
        runtime = AamPractice(craft, heading_deg=0., root=ROOT, wind_ned_mps=(0., 0., 0.))
        try:
            told = runtime.observe().get("control_surface_deg")
            assert told is None or (len(told) == 4 and all(map(math.isfinite, told)))
        finally:
            runtime.close()
    runtime = AamPractice("kp2a", heading_deg=0., root=ROOT, wind_ned_mps=(0., 0., 0.))
    try:
        assert len(runtime.observe()["surface_deg"]) == 3
    finally:
        runtime.close()


def test_without_passengers_a_flight_from_a_vertiport_begins_on_the_pad(site, tmp_path):
    app = FastAPI()
    app.include_router(drone_router(ROOT, tmp_path, flights_only=True))
    start = dict(type="start", family="multirotor", model="projectairsim_airtaxi", scenario="free", site="vertiport_vp002")
    with TestClient(app) as client:
        for service, stand in ((None, False), (dict(passengers=1), True)):
            with client.websocket_connect("/api/v1/drone/flight") as ws:
                ws.send_json({**start, **({} if service is None else {"ground_service": service})})
                state = ws.receive_json()["state"]
                assert ("ground_service" in state) is stand
                assert (math.hypot(state["north_m"], state["east_m"]) > 5) is stand and state["phase"] == "ready"
