"""Rules of the taxi, the robots and the holds that a flown day hardly ever comes to."""
from copy import deepcopy

import pytest

from engine.simulation import scenario_engine
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from test_scenario_engine import engine_of, row


@pytest.fixture
def engine():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    engine.ground_control = VertiportGroundControl()
    engine._configure_ground_routes()
    yield engine
    engine.close()


def with_deck(engine, port, **changes):
    ports = {name: dict(record) for name, record in engine._vertiports.items()}
    ports[port]['layout'] = dict(deepcopy(dict(ports[port]['layout'])), **changes)
    engine._vertiports = ports


def departing(engine):
    aircraft = engine.aircraft['A1']
    engine._maybe_depart(aircraft, engine.time_s)
    assert aircraft.phase == 'gate_out'
    return aircraft


def test_nobody_in_the_place_of_an_aircraft_is_an_error(engine):
    now = engine.time_s
    for ask in (lambda: engine._fly(None, now, .2), lambda: engine._fly_native(None, now, .2), lambda: engine._arrive(None, now),
                lambda: engine._start_ground(None, now), lambda: engine._fly_ground(None, now, .2),
                lambda: engine._observe_ground_departure(None, now),
                lambda: engine._hold_phases(None, None, now), lambda: engine._service_skids(None, now, .2, ())):
        with pytest.raises((TypeError, AttributeError)):
            ask()


def test_a_stand_that_the_deck_does_not_have_stops_the_departure(engine):
    aircraft = departing(engine)
    with_deck(engine, 'VP1', gates=[])
    with pytest.raises(ValueError, match='VP1: Gate G1가 실제 레이아웃에 없습니다'):
        engine._observe_ground_departure(aircraft, engine.time_s)


def test_a_port_with_corridors_all_around_has_no_place_to_wait(engine):
    port = engine._vertiports['VP2']
    engine._corridors['VP2'] = set(range(0, 360, 30))
    with pytest.raises(ValueError, match='접근 회랑과 분리된 대기 구역이 없습니다'):
        engine._holding_fix('VP2', (port['latitude'], port['longitude'], 300.))


def test_a_full_ring_is_followed_by_a_wider_one(engine):
    port = engine._vertiports['VP2']
    entry, slots = (port['latitude'], port['longitude'] + .01, 300.), []
    engine._corridors['VP2'] = {180, 210, 240, 270, 300, 330, 0}
    for index in range(60):
        fix, slot = engine._holding_fix('VP2', entry)
        engine._holds.setdefault('VP2', {})[f'H{index}'] = {'fix': fix, 'slot': slot, 'entered_s': 0.}
        slots.append(tuple(slot))
    assert len(set(slots)) == 60 and {slot[2] for slot in slots} >= {0, 1}


def test_a_taxi_of_one_point_takes_the_time_of_the_plan(engine):
    aircraft = departing(engine)
    engine._start_ground(aircraft, engine.time_s)
    phase = aircraft.route.phases[0]
    engine._replace_ground_phase(aircraft, scenario_engine.Phase('gate_out', phase.label, phase.points, 1., phase.speed_mps, {}))
    aircraft.ground.pop('carrier_gate')  # it rolls by itself
    engine._ground_permissions(engine.time_s)
    for _ in range(3):
        engine._fly_ground(aircraft, engine.time_s, .4)
        if aircraft.phase != 'gate_out':
            break
    assert aircraft.phase == 'takeoff' and aircraft.ground is None


def test_a_job_without_a_grant_waits(engine):
    aircraft = departing(engine)
    engine._start_ground(aircraft, engine.time_s)
    before = aircraft.elapsed, aircraft.ground['ready_s']
    engine._fly_ground(aircraft, engine.time_s, .4)
    assert (aircraft.elapsed, aircraft.ground['ready_s']) == before


def test_without_flight_models_a_landing_waits_for_its_gate(engine):
    aircraft = departing(engine)
    route = aircraft.route
    hold = next(p for p in route.phases if p.stage == 'cruise')
    phases = [scenario_engine.Phase('hold', 'x', hold.points, 5., 0., {}) if p is hold else p for p in route.phases]
    aircraft.route = scenario_engine.Route(route.key, phases, route.arrival, route.departure, route.flight_model)
    aircraft.index, aircraft.phase, aircraft.elapsed = phases.index(phases[route.phases.index(hold)]), 'hold', 4.9
    aircraft.clearance = engine.psu.request_arrival(flight_id='F1', vertiport='VP2', fato='F1', stand='G1',
                                                    earliest_s=engine.time_s+100, now_s=engine.time_s)
    ready = []
    engine._ask_psu = lambda *args: None
    engine._ensure_arrival_gate = lambda *args, **named: ready.append(1) and False
    aircraft.clearance.gate_reason = 'full'
    engine._fly(aircraft, engine.time_s, .2)
    assert ready and aircraft.phase == 'hold' and aircraft.elapsed == 5. and aircraft.hold_seconds == .2
    assert dict(aircraft.instruction) == {'clearance': 'hold', 'clearance_reason': 'full'}
