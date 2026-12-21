"""The operating day flies every seat class with the dynamics of its own airframe shape.

A two-port mini-day on native physics: each aircraft flies out and back, so both
FATOs, both stands and the full phase sequence are exercised with the selected
pilot library (ADR 20261125_amvlab_eight_tilt).
"""
import time
from pathlib import Path

import pytest

from digital_twin.model_library import flight_schedule, vehicle_flight_models
from digital_twin.model_library.route_network import network as build_network
from digital_twin.simulation.scenario_engine import ScenarioEngine
from project_support.tests.web_live.test_scenario_engine import row, schedule_of, vertiport
from user_application.uam_mission.ground_control import VertiportGroundControl
from user_application.uam_mission.scenario_pilots import ScenarioPilots
from user_application.uam_mission.vehicle_execution import VehiclePilotLibraries
from user_application.uam_mission.vertiport_operator import VertiportOperators

ROOT = Path(__file__).resolve().parents[3]
FLOWN = ['gate_out', 'takeoff', 'climb', 'cruise', 'descent', 'landing', 'gate_in', 'parked']


def mini_day(seats):
    coordinates = [(37.5, 127.0), (37.5, 127.035)]
    ports = [vertiport(f'VP{i+1}', f'시험 {i+1}', lat, lon, gates=1) for i, (lat, lon) in enumerate(coordinates)]
    nodes, links = [], []
    for i, origin in enumerate(ports):
        destination = ports[(i + 1) % 2]
        ids = []
        for j, portion in enumerate((.3, .7)):
            ident = f'R{i+1}W{j+1}'
            # Separate north/south corridors, as in the native GATE exchange test.
            lateral = .008 if i == 0 else -.008
            nodes.append(dict(id=ident, name=ident, altitude_m=304.8, altitude_reference='agl',
                latitude=origin['latitude']*(1-portion)+destination['latitude']*portion+lateral,
                longitude=origin['longitude']*(1-portion)+destination['longitude']*portion))
            ids.append(ident)
        ends = [f"fato:{origin['id']}:F1", *ids, f"fato:{destination['id']}:F2"]
        for j, segment in enumerate(('C', 'F', 'G')):
            links.append(dict(id=f'R{i+1}L{j+1}', name=f'R{i+1}L{j+1}', **{'from': ends[j], 'to': ends[j+1]},
                              segment=segment, width_m=300.0 if segment == 'F' else None))
    rows = []
    for i, origin in enumerate(ports):
        destination = ports[(i + 1) % 2]
        rows.append(row(f'N{i+1}', f'A{i+1}', origin['id'], destination['id'], '06:30:00',
                        stand='G1', arrival_stand='G1', seats=seats[i]))
        rows.append(row(f'R{i+1}', f'A{i+1}', destination['id'], origin['id'], '06:31:00',
                        stand='G1', arrival_stand='G1', seats=seats[i]))
    return ports, build_network(nodes, links, ports), rows


# The largest and the smallest cabin since 2026-12-14: AMVLab six, the air taxi two.
@pytest.mark.parametrize('seats', [(6, 2)])
def test_each_seat_class_flies_its_own_shape_dynamics_through_a_native_day(seats):
    ports, network, rows = mini_day(seats)
    engine = ScenarioEngine(schedule_of(*rows, vertiports=ports), vertiports=ports, network=network,
                            pilots=ScenarioPilots(VehiclePilotLibraries(ROOT), workers=2),
                            ground_control=VertiportGroundControl(), vertiport_operators=VertiportOperators(ports))
    try:
        for flight_id, flight in engine.flights.items():
            expected = vehicle_flight_models.for_aircraft(flight_schedule.seat_class(flight['seats'])['asset_id'])
            assert engine.route(flight).flight_model == expected.id
        assert {engine.route(f).flight_model for f in engine.flights.values()} == {'amvlab_tilt8', 'quad_tilt1600'}
        phases = {}
        deadline = time.perf_counter() + 600
        while engine.summary()['flights_completed'] < len(rows):
            assert time.perf_counter() < deadline, 'bounded native test wall deadline exceeded'
            assert engine.time_s < engine.opens_s + 5400, 'the mini-day finishes inside ninety minutes'
            engine.advance(engine.time_s + 1)
            for state in engine.states():
                seen = phases.setdefault(state['aircraft_id'], [])
                if not seen or seen[-1] != state['phase']:
                    seen.append(state['phase'])
        summary = engine.summary()
        assert summary['flights_completed'] == len(rows)
        assert not summary.get('pilot_failures')
        for aircraft, seen in phases.items():
            assert seen == FLOWN + FLOWN, (aircraft, seen)
    finally:
        engine.close()
