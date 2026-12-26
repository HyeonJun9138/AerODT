import json

import pytest

from engine.contracts.vertiport_resources import VertiportResourceReport
from engine.simulation.psu_sequencing import PsuSequencer
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
from engine.simulation.scenario_engine import ScenarioEngine
from test_scenario_engine import NETWORK, VERTIPORTS, row, schedule_of


PORTS = [
    {"id": "VP1", "layout": {
        "fatos": [{"id": "F1"}],
        "gates": [{"id": "G1"}, {"id": "G2"}],
        "chargers": [{"id": "C1", "gate": "G1"}],
    }},
    {"id": "VP2", "layout": {
        "fatos": [{"id": "F1"}],
        "gates": [{"id": "G1"}],
    }},
]


def connected():
    operators = VertiportOperators(PORTS, report_ttl_s=10)
    psu = PsuSequencer(stands=lambda port: operators.resource_ids(port, "stand"))
    psu.attach_vertiports(operators, now_s=100)
    return operators, psu


def test_each_operator_emits_a_versioned_icd_report_that_round_trips():
    operators, psu = connected()
    report = operators.observe_occupancy("VP1", "fato", "F1", "FLIGHT-1", now_s=101)
    wire = json.loads(json.dumps(report.as_dict()))
    restored = VertiportResourceReport.from_dict(wire)
    assert restored == report
    assert restored.vertiport_id == "VP1"
    assert restored.resource("fato", "F1").occupant_id == "FLIGHT-1"
    assert psu.fato_occupants(101) == {("VP1", "F1"): "FLIGHT-1"}


def test_psu_stand_decisions_are_reads_of_the_operator_report():
    operators, psu = connected()
    operators.observe_occupancy("VP1", "stand", "G1", "AIRCRAFT-1", now_s=102)
    clearance = psu.request_arrival(
        flight_id="F2", vertiport="VP1", fato="F1", stand="G1",
        earliest_s=200, now_s=102,
    )
    assert clearance.stand == "G2"
    assert psu._stands.occupant("VP1", "G1") == "AIRCRAFT-1"
    assert psu._stands.reservation("VP1", "G2") == "F2"
    assert operators.operator("VP1").report(103).resource("stand", "G2").reservation_id == "F2"


def test_closed_and_stale_resources_are_not_assumed_free():
    operators, psu = connected()
    operators.set_operational_state("VP1", "stand", "G1", "closed", now_s=104)
    assert not psu._stands.free("VP1", "G1", "F")
    assert psu._stands.free("VP1", "G2", "F")
    assert not psu.resource_monitor.usable("VP1", "stand", "G2", "F", now_s=115)
    psu.resource_monitor.advance(115)
    assert not psu._stands.free("VP1", "G2", "F")


def test_operator_prefers_working_power_for_reserve_only_with_an_equally_clear_exit():
    operators, _ = connected()
    offers = [
        {"stand": "G2", "exit_access": (False, 0), "charger_id": None},
        {"stand": "G1", "exit_access": (False, 0), "charger_id": "C1"},
    ]
    def choose(port, offers, *, needs_charge, wants_charge=False, reserve_arrivals=0):
        return operators.recommend_arrival_gate(port, offers, needs_charge=needs_charge,
                   wants_charge=wants_charge, reserve_arrivals=reserve_arrivals)
    assert choose("VP1", offers, needs_charge=False)["stand"] == "G2"
    assert choose("VP1", offers, needs_charge=True)["stand"] == "G1"
    assert choose("VP1", offers, needs_charge=False, wants_charge=True)["stand"] == "G1"
    assert choose("VP1", offers, needs_charge=False, wants_charge=True, reserve_arrivals=1)["stand"] == "G2"
    extra = dict(offers[1], stand='G3', charger_id='C3')
    assert choose("VP1", offers+[extra], needs_charge=False, wants_charge=True, reserve_arrivals=1)["stand"] == "G1"
    assert choose("VP1", offers+[offers[1]], needs_charge=False, wants_charge=True, reserve_arrivals=1)["stand"] == "G2"
    offers[1]["exit_access"] = (True, -5.)
    assert choose("VP1", offers, needs_charge=True)["stand"] == "G2"
    offers[1].update(exit_access=(False, 0), charger_id=None)
    assert choose("VP1", offers, needs_charge=True)["stand"] == "G2"


def test_reported_charger_outage_stops_current_and_rechecks_occupancy_before_reconnecting():
    from engine.simulation import scenario_energy

    operators = VertiportOperators(VERTIPORTS)
    engine = ScenarioEngine(schedule_of(row("F1", "A1", "VP1", "VP2", "06:31:00")),
                            vertiports=VERTIPORTS, network=NETWORK, vertiport_operators=operators)
    try:
        now = engine.time_s
        a = engine.aircraft["A1"]
        a.battery_pct = 10.
        a.energy.flight_id = "F1"
        a.energy.parked_at = now - a.energy.profile["connect_delay_s"] - 10.
        scenario_energy.advance(engine, a, now, 1)
        assert a.energy.connection["charger_id"] == "C1"
        assert a.energy.charge_power_kw > 0
        charged = a.energy.charged_kwh
        operators.set_operational_state("VP1", "charger", "C1", "maintenance", now_s=now+1)
        scenario_energy.advance(engine, a, now+1, 1)
        assert a.energy.connection is None and a.energy.charge_state == "unavailable"
        assert a.energy.charged_kwh == charged and a.energy.power_kw == 0
        operators.set_operational_state("VP1", "charger", "C1", "available", now_s=now+2)
        operators.reserve("VP1", "charger", "C1", "other-flight", now_s=now+2)
        scenario_energy.advance(engine, a, now+2, 1)
        assert a.energy.charged_kwh == charged
        operators.release_reservation("VP1", "charger", "C1", "other-flight", now_s=now+3)
        operators.observe_occupancy("VP1", "charger", "C1", "other-aircraft", now_s=now+3)
        scenario_energy.advance(engine, a, now+3, 1)
        assert a.energy.connection is None and a.energy.charged_kwh == charged
        operators.observe_occupancy("VP1", "charger", "C1", None, now_s=now+4)
        scenario_energy.advance(engine, a, now+20, 1)  # facility report expired
        assert a.energy.connection is None and a.energy.charged_kwh == charged
        operators.heartbeat(now+21)
        scenario_energy.advance(engine, a, now+21, 1)
        assert a.energy.connection["charger_id"] == "C1"
        assert a.energy.charged_kwh > charged
    finally:
        engine.close()


@pytest.mark.parametrize('future_soc, expect_power', [(15., False), (60., True)])
def test_landed_aircraft_uses_last_charging_gate_only_if_unallocated_inbound_reserve_allows(future_soc, expect_power):
    operators = VertiportOperators(VERTIPORTS)
    schedule = schedule_of(row('F1','A1','VP1','VP2','06:31:00', arrival_stand='G1'),
                           row('F2','A2','VP1','VP2','06:34:00', stand='G2', arrival_stand='G2'))
    engine = ScenarioEngine(schedule, vertiports=VERTIPORTS, network=NETWORK, vertiport_operators=operators)
    try:
        now = engine.time_s
        for gate in ('C1','C2','C3'):
            operators.set_operational_state('VP2', 'charger', gate, 'maintenance', now_s=now)
        for flight in engine.flights.values():
            a = engine.aircraft[flight['aircraft_id']]
            a.flight, a.route = flight, engine.route(flight)
            a.battery_pct = 70.
            a.clearance = engine.psu.request_arrival(flight_id=flight['flight_id'], vertiport='VP2',
                fato='F2', stand=flight['arrival_stand'], earliest_s=now+20, now_s=now, defer_stand=True)
        first, later = engine.aircraft['A1'], engine.aircraft['A2']
        first.index = first.route.landing_index + 1
        first.phase = 'gate_in'
        first.place(*first.route.phases[first.index].points[0], 0.)
        first.clearance.used_s = now
        later.phase = 'descent'
        later.clearance.arrival_forecast = {'touchdown_soc_pct':future_soc}
        engine._assign_landed_gates(now)
        event = next(e for e in engine.events if e['kind'] == 'arrival_gate_assigned')
        assert event['reserve_arrivals'] == (0 if expect_power else 1)
        assert (first.clearance.stand == 'G4') == expect_power
        assert (event['charger_id'] == 'C4') == expect_power
    finally:
        engine.close()


def test_one_vertiport_cannot_change_another_vertiports_resource():
    operators, _ = connected()
    with pytest.raises(KeyError):
        operators.operator("VP1").observe_occupancy("stand", "VP2:G1", "AIRCRAFT")
    assert operators.operator("VP2").report(105).resource("stand", "G1").occupant_id is None


def test_operator_rejects_a_reservation_based_on_an_obsolete_resource_revision():
    operators, psu = connected()
    seen = psu.resource_monitor.resource("VP1", "stand", "G1")
    operators.observe_occupancy("VP1", "stand", "G1", "AIRCRAFT", now_s=101)
    with pytest.raises(ValueError, match="revision"):
        operators.reserve("VP1", "stand", "G1", "F1", expected_revision=seen.revision, now_s=101)


def test_scenario_observation_reaches_psu_only_through_the_operator_report():
    operators = VertiportOperators(VERTIPORTS)
    engine = ScenarioEngine(
        schedule_of(row("F1", "A1", "VP1", "VP2", "06:31:00")),
        vertiports=VERTIPORTS, network=NETWORK, vertiport_operators=operators,
    )
    try:
        initial = engine.psu.resource_monitor.report("VP1", engine.time_s)
        assert initial.resource("stand", "G1").occupant_id == "A1"
        engine._active_pads[("VP1", "F1")] = "F1"
        observed = engine.psu.resource_monitor.report("VP1", engine.time_s)
        assert observed.resource("fato", "F1").occupant_id == "F1"
        assert engine.psu.fato_occupants(engine.time_s) == {("VP1", "F1"): "F1"}
    finally:
        engine.close()


def test_operator_fato_closure_holds_departure_until_a_new_report_reopens_it():
    operators = VertiportOperators(VERTIPORTS)
    engine = ScenarioEngine(
        schedule_of(row("F1", "A1", "VP1", "VP2", "06:30:00")),
        vertiports=VERTIPORTS, network=NETWORK, vertiport_operators=operators,
    )
    try:
        operators.set_operational_state("VP1", "fato", "F1", "closed", now_s=engine.time_s)
        engine.advance(engine.time_s + 1)
        aircraft = engine.aircraft["A1"]
        assert aircraft.phase == "parked"
        assert aircraft.instruction["action"] == "departure_wait"
        assert "FATO 사용 불가" in aircraft.instruction["reason"]

        operators.set_operational_state("VP1", "fato", "F1", "available", now_s=engine.time_s)
        engine.advance(engine.time_s + 1)
        assert aircraft.phase != "parked"
    finally:
        engine.close()


def test_a_new_day_knows_nothing_of_the_old_one_until_the_operators_report():
    operators, psu = connected()
    operators.observe_occupancy("VP1", "fato", "F1", "FLIGHT-1", now_s=101)
    psu.reset()
    assert psu.resource_monitor.report("VP1") is None and psu.fato_occupants() == {}
    operators.reset_observations(50)
    assert psu.resource_monitor.usable("VP1", "fato", "F1", "F", now_s=50)


def test_a_day_that_begins_again_has_no_aircraft_in_the_waiting_bays():
    from tests.web_live.test_fato_assignment import multi_engine
    engine, flight = multi_engine()
    try:
        aircraft = engine.aircraft['A1']
        aircraft.flight, aircraft.route = flight, engine.route(flight)
        engine._prepare_waiting_route(aircraft, engine.time_s)
        assert list(engine.psu.waiting.reservations) == ['F1']
        engine.reset()
        assert not engine.psu.waiting.reservations
    finally:
        engine.close()


def test_the_reason_for_a_stand_with_a_charger_has_a_comma():
    operators, _ = connected()
    offer = {"stand": "G1", "exit_access": (False, 0), "charger_id": "C1"}
    chosen = operators.recommend_arrival_gate("VP1", [offer], needs_charge=True, wants_charge=True, reserve_arrivals=0)
    assert chosen["service_reason"] == "예비 잔량 기준 이하, 가용 충전기 C1"


def test_a_function_on_the_table_that_only_cpp_asks_is_refused(monkeypatch):
    from engine.simulation import psu_sequencing
    monkeypatch.setattr(psu_sequencing.ReportedStandResources, "take", lambda *given: None)
    with pytest.raises(AttributeError, match="ReportedStandResources.take cannot be replaced"):
        connected()
    monkeypatch.undo()
    _, psu = connected()
    with pytest.raises(AttributeError):
        psu._stands.take = lambda *given: None
