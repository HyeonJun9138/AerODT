"""A scheduled day with native pilots goes back to its opening from any moment and then flies the same again.

Carried over from tests/web_live/test_integrated_operations_run.py (the retired operations screen), which was the only
test that resets the day engine while native pilots are in the air.
"""
import csv
import io
import json

import pytest

from communication.python.native_model_artifacts import artifact_path
from engine.simulation import decision_policy
from engine.simulation.scenario_engine import ScenarioEngine
from models import flight_schedule, route_network, vehicle_flight_models, vertiport_layout
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators

NATIVE = 'native-fastphysics-simpleflight'


def day():
    ports = []
    for identifier, name, longitude in [('VP1', '동쪽 출발', 126.88), ('VP2', '동쪽 도착', 126.98)]:
        definition = vertiport_layout.validate_definition({
            'name': name, 'latitude': 37.51, 'longitude': longitude, 'heading_deg': 90,
            'gates': 4, 'platform_height_m': 20,
            'fatos': [{'role': 'takeoff'}, {'role': 'landing'}],
        })
        ports.append({**definition, 'id': identifier, 'layout': vertiport_layout.generate_layout(definition)})
    fixes = [{'id': identifier, 'name': identifier, 'latitude': 37.51, 'longitude': longitude,
              'altitude_m': 150, 'altitude_reference': 'agl'}
             for identifier, longitude in [('WP1', 126.894), ('WP2', 126.966)]]
    path = ['fato:VP1:F1', 'WP1', 'WP2', 'fato:VP2:F2']
    links = [{'id': f'L{index}', 'from': origin, 'to': destination, 'segment': segment,
              'width_m': 300, 'name': f'L{index}'}
             for index, (origin, destination, segment) in enumerate(zip(path, path[1:], ('C', 'F', 'G')), 1)]
    row = {
        'flight_plan_id': 'F1', 'aircraft_id': 'A1', 'seat_capacity': 4, 'passenger_count': 1,
        'origin_vertiport_id': 'VP1', 'destination_vertiport_id': 'VP2',
        'departure_stand_id': 'G1', 'arrival_stand_id': 'G1',
        'departure_fato_id': 'F1', 'arrival_fato_id': 'F2',
        'off_block_time': '06:30:00', 'touchdown_time': '06:40:00',
        'flight_status': 'ready', 'scenario_date': '2026-11-18', 'route_path': json.dumps(path),
    }
    source = io.StringIO()
    writer = csv.DictWriter(source, fieldnames=list(row))
    writer.writeheader()
    writer.writerow(row)
    schedule = flight_schedule.read_schedule(source.getvalue(), vertiports=ports)
    policy = decision_policy.validate(None)
    model = vehicle_flight_models.for_aircraft(schedule['flights'][0].get('asset_id') or 'projectairsim_airtaxi')
    try:
        artifact_path('pilot', model.native_variant)
    except ValueError as error:
        pytest.skip(str(error))
    pilots = ScenarioPilots(VehiclePilotLibraries(), workers=1, policy=policy['pilot'])
    pilots.library.for_model(model.id)
    return ScenarioEngine(schedule, vertiports=ports, network=route_network.network(fixes, links, ports), policy=policy,
                          pilots=pilots, ground_control=VertiportGroundControl(),
                          vertiport_operators=VertiportOperators(ports))


def seen(engine):
    """What a screen shows of the day: every aircraft's row and the summary, as text so that equal means equal digits."""
    return json.dumps([engine.time_s, engine.states(), engine.summary()], sort_keys=True, default=str)


def fly(engine, until, seconds=8000):
    """Advance one second at a time until until(aircraft row), and return what was seen on the way."""
    track = []
    for _ in range(seconds):
        engine.advance_playback(engine.time_s + 1)
        assert not engine.problems, engine.problems
        track.append(seen(engine))
        if until(engine.states()[0]):
            return track
    pytest.fail('The native pilot did not get there')


def test_reset_from_the_air_and_after_the_landing_returns_the_opening_and_the_same_flight():
    engine = day()
    try:
        opening = seen(engine)
        floor = engine.states()[0]['altitude_m']
        airborne = lambda row: row['airborne'] and row['altitude_m'] > floor + 2
        first = fly(engine, airborne)
        row = engine.states()[0]
        assert row['engine'] == NATIVE and row['velocity_ned_mps'] is not None and row['rotor_radps'] > 0
        model = vehicle_flight_models.model(row['flight_model'])
        assert len(row['actuator_observation']['rotors']) == model.rotor_count
        assert len(row['actuator_observation']['tilts']) == model.tilt_count

        engine.reset()
        assert seen(engine) == opening, 'reset in the air'
        assert not engine.pilots.flights, 'no native pilot is left flying'
        assert fly(engine, airborne) == first, 'the second flight repeats the first'

        phases, modes = set(), []
        for _ in range(8000):
            engine.advance_playback(engine.time_s + 1)
            assert not engine.problems, engine.problems
            row = engine.states()[0]
            if row['airborne']:
                phases.add(row['phase'])
                if not modes or modes[-1] != row['flight_mode']:
                    modes.append(row['flight_mode'])
            if engine.summary()['flights_completed'] == 1 and row['phase'] == 'parked':
                break
        else:
            pytest.fail('The native flight did not finish')
        assert row['longitude_deg'] == pytest.approx(126.98, abs=.001)
        assert {'climb', 'cruise', 'descent', 'landing'} <= phases
        assert modes[:3] == ['multirotor', 'transition', 'fixed_wing']
        # On the way down its rotors stand near the border between the two names for a while.
        slows_down = modes[len(modes)-1-modes[::-1].index('fixed_wing'):]
        assert slows_down[:2] == ['fixed_wing', 'transition'] and slows_down[-1] == 'multirotor'

        engine.reset()
        assert seen(engine) == opening, 'reset after the landing'
        assert fly(engine, airborne) == first, 'the third flight repeats the first'
    finally:
        engine.close()
