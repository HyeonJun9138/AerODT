"""Shared operation of the KADA carriers on the scheduled fleet's real taxi legs."""
from copy import deepcopy
from dataclasses import asdict
import math

import pytest

from engine.contracts.ground_operations import GroundObservation, GroundRequest, MovementAuthority
from models.ground_routes import route_geometry
from models.vertiport_layout import carrier_count
from engine.simulation.scenario_engine import Aircraft, ScenarioEngine
from engine.simulation.skid_transport import (
    CARRY_MPS, EMPTY_RADIUS_M, LIFT_M, CarrierRouteUnavailable, EmptyRun, SkidTransfer, carrier_bays, skid_variant,
)
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.scenario_observation import ScenarioObservation
from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
from test_scenario_engine import NETWORK, VERTIPORTS, row, schedule_of


def test_two_skids_one_wheeled_across_both_decks():
    ids = ["S1", "S2", "S3"]
    assert [skid_variant("kp2a", key) for key in ids] == [True, False, True]
    assert skid_variant("kp2a_skid", "S2") and not skid_variant("drone_kp2_mini", "S1")
    schedule = schedule_of(*(row("K"+key, key, "VP1", "VP2", "06:10:00", stand=f"G{i}", arrival_stand=f"G{i}")
                             for i, key in enumerate(ids, 1)))
    engine = ScenarioEngine(schedule, vertiports=VERTIPORTS, network=NETWORK, ground_control=VertiportGroundControl())
    session = ScenarioSession.bare(engine=engine)
    stages = {}
    for _ in range(1100):
        engine.advance(engine.time_s+1.)
        equipment = set()
        for state in engine.states():
            key, phase = state["aircraft_id"], state["phase"]
            pose = state.get("skid_carrier")
            if key == "S2" or phase not in ("gate_in", "gate_out"):
                assert not pose
                continue
            if not pose:
                assert state["speed_mps"] < .01
                continue
            assert asdict(session._entity(state, engine.time_s).skid_carrier) == pose
            assert pose["equipment"] not in equipment
            equipment.add(pose["equipment"])
            seen = stages.setdefault((key, phase), [])
            if not seen or seen[-1] != pose["phase"]:
                seen.append(pose["phase"])
            if state["speed_mps"] > .01:
                assert pose["phase"] == "loaded" and pose["lift_m"] == LIFT_M
                assert state["speed_mps"] <= CARRY_MPS + .01
                assert math.hypot(pose["north_m"],pose["east_m"]) == 0
        if all(a.completed for a in engine.aircraft.values()):
            break
    assert all(a.completed for a in engine.aircraft.values())
    assert len(stages) == 4
    for (_, direction), phases in stages.items():
        expected = ["approach", "engage"] + (["secured"] if direction == "gate_out" else [])
        expected += ["lift", "loaded", "lower", "release", "clear"]
        assert phases[:len(expected)] == expected
    engine.reset()
    assert not any(s.get("skid_carrier") for s in engine.states())


@pytest.mark.parametrize("returning", [False, True])
def test_docking_end_uses_the_same_length_as_the_reserved_corridor(returning):
    run = EmptyRun([(0., 0.), (25., 38.)], (40., 50.), 173., 0., returning)
    start, end = run.remaining(0 if returning else run.duration)
    assert 0 <= start <= end <= run.corridor.length_m
    assert (start, end) == (0. if returning else run.corridor.length_m, run.corridor.length_m)


def test_unladen_turns_stop_for_obstacles_and_finish_at_the_bay():
    job = SkidTransfer("VP-1", [(0.,0.), (15.,0.), (15.,20.), (35.,20.)], True, 170., {})
    target = job.line[-1]
    job.advance(.1, [(job.bay, 3.)])
    assert job.elapsed == 0.
    positions = []
    while job.phase != "loaded":
        p = job.sample(target, 170.)
        positions.append((p["north_m"], p["east_m"]))
        assert not p["lift_m"] or p["grip"] == 1.
        job.advance(.05)
    assert max(math.dist(a,b) for a,b in zip(positions,positions[1:])) <= .151
    assert positions[-1] == pytest.approx((0.,0.))
    job.unload(0.)
    while job.phase != "parked":
        job.advance(.05)
    assert job.run.at(job.run.duration)[0] == pytest.approx(job.bay)


def test_gate_count_and_aircraft_gear_select_the_shared_pool():
    assert [carrier_count(n) for n in (1, 3, 4, 6, 7, 12, 13, 20)] == [1, 1, 2, 2, 3, 3, 4, 4]
    assert carrier_count(8, 1) == 1
    for bad in (0, 9, True, 1.5):
        with pytest.raises(ValueError):
            carrier_count(8, bad)
    assert all(skid_variant(k, "B") for k in ("volocity", "projectairsim_airtaxi", "kp2a_skid"))
    assert not skid_variant("joby_s4", "B")


def test_shared_unit_queue_delays_actual_departure_and_holds_the_door_until_secured():
    ports = deepcopy(VERTIPORTS)
    for p in ports:
        p["layout"]["carrier_count"] = 1
    rows = [row("T"+key, key, "VP1", "VP2", "06:10:00", stand=f"G{i}", arrival_stand=f"G{i}", seats=2)
            for i, key in enumerate(["B1", "B2"], 1)]
    engine = ScenarioEngine(schedule_of(*rows), vertiports=ports, network=NETWORK, ground_control=VertiportGroundControl())
    session = ScenarioObservation()
    session.engine = engine
    seen = set()
    for _ in range(1200):
        engine.advance(engine.time_s+1.)
        report = engine.carrier_status("VP1")
        assert len(report["units"]) == 1
        if report["queue"]:
            assert report["queue"][0]["aircraft_id"] == "B2"
            if report["queue"][0]["wait_s"] > 10:
                assert session.vertiport("VP1")["carriers"] == report
                seen.add("queue")
        for s in engine.states():
            if s["phase"] != "gate_out":
                continue
            p = s.get("skid_carrier") or {}
            if p.get("phase") in (None, "approach", "engage"):
                assert s["door_state"] == "CLOSED" and not s["passenger_flow"]
            if p.get("phase") == "secured":
                assert p["grip"] == 1. and p["lift_m"] == 0.
                if s["door_state"] == "OPEN":
                    seen.add("board")
            if p.get("phase") == "lift":
                assert s["door_state"] == "CLOSED"
                seen.add("lift")
        if all(a.completed for a in engine.aircraft.values()):
            break
    assert seen == {"queue", "board", "lift"}
    assert all(a.completed for a in engine.aircraft.values())
    departures = [e for e in engine.events if e["kind"] == "off_block"]
    assert len(departures) == 2 and departures[0]["equipment"] == departures[1]["equipment"]
    assert departures[1]["delay_s"] >= departures[1]["carrier_wait_s"] > 10
    engine.reset()
    reset = engine.carrier_status("VP1")
    assert not reset["queue"] and len(reset["units"]) == 1
    idle = reset["units"][0]
    assert (idle["equipment"], idle["phase"]) == ("VP1-K01", "parked")
    assert idle["position_m"] == idle["home_m"] and not idle["remaining_m"]


def test_touchdown_precedes_an_older_departure_and_uses_the_nearest_free_bay():
    engine = ScenarioEngine.bare(_vertiports={p["id"]:p for p in VERTIPORTS})
    engine._record = lambda *args, **kw: None
    def request(key, inbound):
        route = ((14.69,18.), (-4.51,18.), (-4.51,30.6), (-18.91,30.6))
        aircraft = Aircraft(dict(aircraft_id=key, seats=4, type_id="a4", home="VP1", stand="G4", flights=[key]))
        aircraft.phase, aircraft.heading, aircraft.flight = "gate_in" if inbound else "gate_out", 180., {"flight_id":key}
        aircraft.ground = dict(vertiport="VP1", carrier_gate="G4",
            requested_s=10. if inbound else 1., authority=MovementAuthority(0., 0.), carrier_wait_s=0., boarding_s=0.,
            path_m=route if inbound else route[::-1])
        return aircraft
    landing, departure = request("L",True), request("D",False)
    engine.aircraft={"D":departure, "L":landing}
    engine._dispatch_carriers(12., ())
    assert landing.ground["equipment"] == "VP1-K02"
    assert "equipment" not in departure.ground  # the second vehicle would cross the entered lane
    assert departure.instruction["blocked_by"] == ["KADA:VP1-K02"]


def test_empty_carrier_respects_the_return_direction_of_a_one_way_fato_branch():
    layout = deepcopy(VERTIPORTS[0]["layout"])
    for edge in layout["edges"]:
        if "F1" in (edge["from"], edge["to"]):
            if edge["to"] == "F1":
                edge["from"], edge["to"] = edge["to"], edge["from"]
            edge["direction"] = "forward"
    key, home = next(iter(carrier_bays("VP1", layout).items()))
    route = [(-18.91, -30.6), (-4.51, -30.6), (-4.51, -18.), (14.69, -18.)]
    job = SkidTransfer(key, route, False, 0., layout, home=home)
    job.unload(0.)
    assert job.run.at(job.run.duration)[0] == home[0]
    with pytest.raises(CarrierRouteUnavailable):
        SkidTransfer(key, route[::-1], True, 180., layout, home=home)


@pytest.mark.parametrize("returning", [False, True])
def test_first_to_enter_crossing_holds_it_only_until_clear(returning):
    run = EmptyRun([(0., 0.), (33., 0.)], (40., 0.), 180., 180., returning)
    taxi = route_geometry(((20., -30.), (20., 30.)))
    # The aircraft is still 30 m from the crossing, but its permission covers it.
    assert run.blocked_by([("A", taxi, 7., 0., 60.)]) == ("A",)
    assert not run.blocked_by([("A", taxi, 7., 0., 15.)])
    assert not run.blocked_by([("A", taxi, 7., 45., 60.)])
    control = VertiportGroundControl()
    request = GroundRequest("A", "F", "VP1", "taxi", taxi.points, 0., 0., 3., 7., 0.)

    def authority(t):
        robot = GroundObservation("KADA:G1", "VP1", run.at(t)[0], EMPTY_RADIUS_M,
                                  run.corridor.points, *run.remaining(t))
        return control.authorize([request], [robot], t)["A"]

    held = authority(0.)
    assert 0. < held.stop_distance_m < 30.-7.-EMPTY_RADIUS_M
    assert held.blocked_by == ("KADA:G1",)
    assert authority(run.duration-.1).stop_distance_m == pytest.approx(taxi.length_m)


def test_long_step_cannot_skip_over_a_ground_obstacle():
    job = SkidTransfer("VP-1", [(0., 0.), (65., 0.)], True, 180., {})
    obstacle = job.run.at(.5 * job.run.travel)[0]
    assert math.dist(obstacle, job.run.target) > EMPTY_RADIUS_M + 7.
    job.advance(job.duration, [(obstacle, 7.)])
    assert job.phase == "approach" and job.elapsed == 0.


def test_four_simultaneous_departures_clear_without_blocking_the_arriving_aircraft():
    schedule = schedule_of(*(row("T"+key, key, "VP1", "VP2", "06:10:00", stand=f"G{i}", arrival_stand=f"G{i}")
                             for i, key in enumerate(["S1", "S2", "S4", "S3"], 1)))
    engine = ScenarioEngine(schedule, vertiports=VERTIPORTS, network=NETWORK, ground_control=VertiportGroundControl())
    seen = set()
    for _ in range(4500):
        engine.advance(engine.time_s + .2)
        # The deck has one arrival pad. Waiting for the carrier there
        # must exclude a second landing even when its ETA slot is due.
        final = [a for a in engine.aircraft.values() if a.phase in ('landing', 'gate_in')]
        assert len(final) <= 1
        if final:
            assert final[0].clearance.final_authorized_s is not None
            assert engine._active_pad_owner(('VP2', 'F2')) == final[0].flight['flight_id']
        robots = []
        for a in engine.aircraft.values():
            job = a.ground and a.ground.get("carrier")
            if not job or job.phase not in ("approach", "clear"):
                continue
            port = a.ground["vertiport"]
            seen.add((port, job.phase))
            pos = job.run.at(job.elapsed)[0]
            unit = next(u for u in engine.carrier_status(port)["units"] if u["equipment"] == job.equipment)
            assert unit["position_m"] == pytest.approx(pos[::-1])
            assert unit["home_m"] == pytest.approx(job.bay[::-1])
            if unit["remaining_m"]:
                target = job.bay if job.phase == "clear" else job.run.target
                assert unit["remaining_m"][-1] == pytest.approx(target[::-1])
            for vp, other in robots:
                if port == vp:
                    assert math.dist(pos, other) > 2 * EMPTY_RADIUS_M
            robots.append((port, pos))
            for o in engine._ground_observations_now():
                if o.vertiport_id == port and o.aircraft_id != a.aircraft_id:
                    assert math.dist(pos, o.point_m) > EMPTY_RADIUS_M + o.radius_m
                    other = engine.aircraft[o.aircraft_id].ground
                    if other and other.get("taxi_grant"):
                        assert not route_geometry(other["path_m"]).occupied_intervals(
                            route_geometry((pos,)), EMPTY_RADIUS_M + o.radius_m, *other["taxi_grant"])
        if all(a.completed for a in engine.aircraft.values()):
            break
    assert len(seen) == 4
    assert all(a.completed for a in engine.aircraft.values())
