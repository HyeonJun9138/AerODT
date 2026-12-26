"""Native full-deck exchanges: admission changes intent, never occupied GATEs.

These small synthetic routes test facility admission and actual execution, not
the long-running Ulsan scenario's recovery or complete separation compliance.
"""
import hashlib
import inspect
import json
from pathlib import Path
import time

import pytest

from communication.python.native_model_artifacts import artifact_path
from data.python.aerodt.data.run_logger import RunLogger
from models import flight_plan, vehicle_flight_models
from models.route_network import network as build_network
from engine.simulation.scenario_engine import ScenarioEngine
from foundation.plain import plain
from tests.web_live.test_scenario_engine import (
    HEADER, row, schedule_of, vertiport,
)
from tools.replay_arrival_authority import assert_unique_final_pad_owners
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators


ROOT = Path(__file__).resolve().parents[2]


def fixture_inputs(count):
    coordinates = [(37.5, 127.0), (37.5, 127.035), (37.53, 127.0175)]
    ports = [vertiport(f'VP{i+1}', f'교환 시험 {i+1}', lat, lon, gates=1)
             for i, (lat, lon) in enumerate(coordinates[:count])]
    nodes, links = [], []
    for i, origin in enumerate(ports):
        destination = ports[(i+1) % count]
        ids = []
        for j, portion in enumerate((.3, .7)):
            identifier = f'R{i+1}W{j+1}'
            # The two-port case has separate north/south en-route corridors.
            lateral = (.008 if i == 0 else -.008) if count == 2 else 0.0
            nodes.append(dict(id=identifier, name=identifier,
                latitude=origin['latitude']*(1-portion)+destination['latitude']*portion+lateral,
                longitude=origin['longitude']*(1-portion)+destination['longitude']*portion,
                altitude_m=304.8, altitude_reference='agl'))
            ids.append(identifier)
        endpoints = [f"fato:{origin['id']}:F1", *ids, f"fato:{destination['id']}:F2"]
        for j, segment in enumerate(('C', 'F', 'G')):
            links.append(dict(id=f'R{i+1}L{j+1}', name=f'R{i+1}L{j+1}',
                **{'from': endpoints[j], 'to': endpoints[j+1]},
                segment=segment, width_m=300.0 if segment == 'F' else None))
    network = build_network(nodes, links, ports)
    rows = []
    for i, origin in enumerate(ports):
        destination = ports[(i+1) % count]
        # KP-2A (4 seats) and the air taxi (2 seats) since 2026-12-14; the 6 and 4 of the old seat table.
        seats = 4 if i == 1 else 2
        rows.append(row(f'N{i+1}', f'A{i+1}', origin['id'], destination['id'],
                        '06:30:00', stand='G1', arrival_stand='G1', seats=seats))
        if count == 2:
            # The scheduled time may mature while the first flight is active;
            # real arrival/unloading/turnaround still determine readiness.
            rows.append(row(f'R{i+1}', f'A{i+1}', destination['id'], origin['id'],
                            '06:31:00', stand='G1', arrival_stand='G1', seats=seats))
    return ports, network, rows, schedule_of(*rows, vertiports=ports)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=plain), encoding='utf-8')


@pytest.mark.parametrize('port_count,closure_s,expected_flights', [(2, 0, 4), (3, 180, 3)])
def test_native_full_gate_exchange_keeps_observed_occupancy(port_count, closure_s, expected_flights):
    ports, network, rows, schedule = fixture_inputs(port_count)
    models = [vehicle_flight_models.for_aircraft(asset)
              for asset in ('projectairsim_airtaxi', 'kp2a')]
    binaries = {model.id: artifact_path('pilot', model.native_variant, ROOT) for model in models}
    logger = RunLogger(ROOT/'data/workspace', 'gate_admission_native', {
        'port_count': port_count, 'closure_s': closure_s, 'expected_flights': expected_flights,
        'models': [model.reference() for model in models],
        'native_sha256': {key: hashlib.sha256(path.read_bytes()).hexdigest()
                          for key, path in binaries.items()},
        'engine_source': inspect.getfile(ScenarioEngine),
        'source_sha256': hashlib.sha256(Path(inspect.getfile(ScenarioEngine)).read_bytes()).hexdigest(),
        'test_source_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'physics_step_s': .004, 'maximum_logical_step_s': .2,
        'observation_interval_s': 1, 'wall_limit_s': 240,
    })
    (logger.run_dir/'schedule.csv').write_text('\n'.join([HEADER, *rows])+'\n', encoding='utf-8')
    write_json(logger.run_dir/'ports.json', ports)
    write_json(logger.run_dir/'network.json', network)
    operators = VertiportOperators(ports)
    engine = None
    cleared = []
    observed_models = set()
    last_event = last_diagnostic = 0
    deadline = time.perf_counter()+240
    try:
        engine = ScenarioEngine(schedule, vertiports=ports, network=network,
            pilots=ScenarioPilots(VehiclePilotLibraries(ROOT), workers=port_count),
            ground_control=VertiportGroundControl(), vertiport_operators=operators)
        initial = {a.aircraft_id: (a.vertiport, a.stand, a.latitude, a.longitude)
                   for a in engine.aircraft.values()}
        assert len(initial) == sum(len(p['layout']['gates']) for p in ports)
        assert all(engine.psu._stands.occupant(a.vertiport, a.stand) == a.aircraft_id
                   for a in engine.aircraft.values())

        leave_stand = engine.psu.leave_stand

        def observed_release(port, stand, aircraft_id=None):
            aircraft = engine.aircraft[aircraft_id]
            spot = engine._stand_place(port, stand)
            distance = flight_plan.haversine_m(spot[:2], (aircraft.latitude, aircraft.longitude))
            gate = next(g for g in engine._layout(port)['gates'] if g['id'] == stand)
            required = float(gate.get('radius_m', 7.2))+engine._ground_radius(aircraft)
            assert aircraft.phase == 'gate_out' and aircraft.flight is not None
            assert engine.psu._stands.occupant(port, stand) == aircraft_id
            assert distance >= required, (port, stand, distance, required)
            observation = dict(time_s=engine.time_s, aircraft_id=aircraft_id,
                flight_id=aircraft.flight['flight_id'], port=port, stand=stand,
                distance_m=distance, required_m=required,
                latitude=aircraft.latitude, longitude=aircraft.longitude)
            cleared.append(observation)
            logger.log('observed_stand_release', 'physical exit before GATE release', data=observation)
            return leave_stand(port, stand, aircraft_id)

        engine.psu.leave_stand = observed_release
        reopen_s = engine.opens_s+closure_s
        if closure_s:
            operators.set_operational_state('VP3', 'fato', 'F1', 'closed', now_s=engine.time_s)
        while engine.time_s < engine.opens_s+5400:
            assert time.perf_counter() < deadline, 'bounded native test wall deadline exceeded'
            if closure_s and engine.time_s >= reopen_s:
                operators.set_operational_state('VP3', 'fato', 'F1', 'available', now_s=engine.time_s)
                logger.log('facility_reopened', 'authored restriction ended', data={'time_s':engine.time_s})
                closure_s = 0
            engine.advance(engine.time_s+1)
            events = [e for e in engine.events if e['event_sequence'] > last_event]
            for event in events:
                logger.log('scenario_event', 'unmodified scenario event', data=event)
                last_event = event['event_sequence']
            diagnostics = [d for d in engine.diagnostics if d['diagnostic_sequence'] > last_diagnostic]
            for diagnostic in diagnostics:
                logger.log('scenario_diagnostic', 'unmodified decision record', data=diagnostic)
                last_diagnostic = diagnostic['diagnostic_sequence']
            states = engine.states()
            logger.log('observation', 'normal simulation advance', data={'time_s':engine.time_s, 'states':states})
            for state in states:
                observed = state.get('actuator_observation') or {}
                if observed:
                    selected = vehicle_flight_models.for_aircraft(state['asset_id'])
                    assert observed['mass_kg'] == selected.mass_kg in (1600, 2192.76)
                    assert observed['controller_id'] == selected.controller_id
                    observed_models.add(selected.id)
            assert_unique_final_pad_owners(engine.psu.clearances(kind='arrival', active_only=True))
            assert not engine.problems, engine.problems
            assert engine.summary()['pilot_failures'] == 0
            if engine.time_s < reopen_s:
                assert not any(e['kind'] == 'taxi_requested' for e in engine.events), engine.summary()
                for identifier, (port, stand, lat, lon) in initial.items():
                    aircraft = engine.aircraft[identifier]
                    assert aircraft.flight is None and aircraft.phase == 'parked'
                    assert (aircraft.latitude, aircraft.longitude) == (lat, lon)
                    assert engine.psu._stands.occupant(port, stand) == identifier
            if engine.summary()['flights_completed'] == expected_flights:
                break
        expected = {f['flight_id'] for f in schedule['flights']}
        by_kind = {kind: {e['flight_id']: e for e in engine.events if e['kind'] == kind}
                   for kind in ('taxi_requested', 'stand_cleared', 'final_arrival_authorized', 'touchdown', 'in_block')}
        assert engine.summary()['flights_completed'] == expected_flights, engine.summary()
        assert observed_models == {model.id for model in models}
        assert len(cleared) == expected_flights
        assert all(set(events) == expected for events in by_kind.values())
        for identifier in expected:
            event_times = [by_kind[kind][identifier]['time_s'] for kind in by_kind]
            assert event_times == sorted(event_times), (identifier, event_times)
        for port in ports:
            occupants = [a for a in engine.aircraft.values() if a.vertiport == port['id']]
            assert len(occupants) == 1
            aircraft = occupants[0]
            assert not aircraft.airborne and aircraft.flight is None
            assert engine.psu._stands.occupant(port['id'], 'G1') == aircraft.aircraft_id
        write_json(logger.run_dir/'result.json', {'summary':engine.summary(), 'releases':cleared,
            'events':engine.events, 'diagnostics':engine.diagnostics})
        logger.finish('passed')
    except BaseException as exc:
        if engine is not None:
            write_json(logger.run_dir/'failure.json', {'summary':engine.summary(), 'problems':engine.problems,
                'states':engine.states(), 'events':engine.events, 'diagnostics':engine.diagnostics})
        logger.finish('failed', str(exc))
        raise
    finally:
        if engine is not None:
            engine.close()
        print('GATE_ADMISSION_RUN='+str(logger.run_dir))
