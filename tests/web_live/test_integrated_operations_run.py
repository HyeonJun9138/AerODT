"""The integrated operations console drives the same native pilot as a scheduled day."""

import csv
import io
import json

import pytest

from communication.python.native_model_artifacts import artifact_path
from models import flight_schedule, route_network, vehicle_flight_models, vertiport_layout
from solutions.aam.integrated_operations.mission.integrated_operations_run import OperationsRunner
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries


class _Clock:
    now = 0.0

    def __call__(self):
        return self.now


def _plan():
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
    return {
        'schedule': flight_schedule.read_schedule(source.getvalue(), vertiports=ports),
        'scenario_network': route_network.network(fixes, links, ports),
        'scenario_vertiports': ports,
        'rulebook_name': '출발 순서 시험',
        'decisions': [{'action': 'ground_delay'}],
    }


def _pilots(policy):
    return ScenarioPilots(VehiclePilotLibraries(), workers=1, policy=policy['pilot'])


def test_integrated_runner_requires_real_native_execution():
    runner = OperationsRunner(lambda _policy: None)
    with pytest.raises(RuntimeError, match='FastPhysics'):
        runner.start(_plan())
    runner.close()


def test_playback_ticks_keep_native_pilots_on_one_clock_between_polls(tmp_path):
    try:
        artifact_path('pilot', vehicle_flight_models.for_aircraft('projectairsim_airtaxi').native_variant)
    except ValueError as error:
        pytest.skip(str(error))
    clock = _Clock()
    runner = OperationsRunner(_pilots, now=clock, workspace=tmp_path)
    try:
        ready = runner.start(_plan())
        identifier, start = ready['run_id'], ready['time_s']
        runner.control(identifier, {'action': 'play'})
        clock.now += .12
        assert runner.status(identifier)['time_s'] == start
        runner.control(identifier, {'action': 'speed', 'speed': 8})
        clock.now += .01
        assert runner.status(identifier)['time_s'] == start + .2
        clock.now += .02
        runner.control(identifier, {'action': 'pause'})
        clock.now += 10
        runner.control(identifier, {'action': 'play'})
        clock.now += .005
        assert runner.status(identifier)['time_s'] == start + .4
        clock.now += .02
        runner.status(identifier)
        runner.control(identifier, {'action': 'reset'})
        runner.control(identifier, {'action': 'play'})
        clock.now += .01
        assert runner.status(identifier)['time_s'] == start
    finally:
        runner.close()


def test_reset_during_playback_after_pause_and_after_finish_replays_the_same_plan(tmp_path):
    try:
        artifact_path('pilot', vehicle_flight_models.for_aircraft('projectairsim_airtaxi').native_variant)
    except ValueError as error:
        pytest.skip(str(error))

    clock = _Clock()
    runner = OperationsRunner(_pilots, now=clock, workspace=tmp_path, max_runs=1, idle_s=60)
    plan = _plan()

    def fly(identifier, starting_altitude):
        runner.control(identifier, {'action': 'play'})
        for _ in range(20):
            clock.now += 1
            state = runner.status(identifier)
            assert state['status'] != 'error', state['problem']
            aircraft = state['aircraft'][0]
            if aircraft['airborne'] and aircraft['altitude_m'] > starting_altitude + 2:
                assert aircraft['engine'] == 'native-fastphysics-simpleflight'
                assert aircraft['velocity_ned_mps'] is not None
                assert aircraft['rotor_radps'] > 0
                observed = aircraft['actuator_observation']
                model = vehicle_flight_models.model(aircraft['flight_model'])
                assert observed['airframe'] == model.airframe
                assert len(observed['rotors']) == model.rotor_count
                assert len(observed['tilts']) == model.tilt_count
                assert len(aircraft['control_surface_deg']) == 4
                return
        pytest.fail('The native pilot did not take off during 200 scenario seconds')

    try:
        ready = runner.start(plan)
        identifier = ready['run_id']
        assert ready['status'] == 'ready'
        assert ready['summary']['flight_engine'] == 'native-fastphysics-simpleflight'
        assert ready['rulebook_name'] == '출발 순서 시험'
        assert ready['rule_application']['decision_count'] == 1
        clock.now += 30
        assert runner.status(identifier)['time_s'] == ready['time_s']
        with pytest.raises(RuntimeError, match='가득'):
            runner.start(plan)
        altitude = ready['aircraft'][0]['altitude_m']
        runner.control(identifier, {'action': 'speed', 'speed': 10})

        def reset_to_ready():
            reset = runner.control(identifier, {'action': 'reset'})
            assert reset == {**ready, 'speed': 10}
            clock.now += 30
            assert runner.status(identifier) == reset

        fly(identifier, altitude)
        reset_to_ready()
        fly(identifier, altitude)
        paused = runner.control(identifier, {'action': 'pause'})
        clock.now += 30
        assert runner.status(identifier)['time_s'] == paused['time_s']
        reset_to_ready()
        fly(identifier, altitude)
        airborne_phases = set()
        modes = []
        # At 10x the return transition can start and finish between two
        # wall-clock seconds. Observe every simulated second until parked.
        for _ in range(8000):
            clock.now += .1
            state = runner.status(identifier)
            assert state['status'] != 'error', state['problem']
            aircraft = state['aircraft'][0]
            if aircraft['airborne']:
                assert aircraft['engine'] == 'native-fastphysics-simpleflight'
                airborne_phases.add(aircraft['phase'])
                if not modes or modes[-1] != aircraft['flight_mode']:
                    modes.append(aircraft['flight_mode'])
                assert aircraft['flight_mode_label']
            if state['status'] == 'finished':
                assert state['summary']['flights_completed'] == 1
                assert aircraft['phase'] == 'parked'
                assert aircraft['longitude_deg'] == pytest.approx(126.98, abs=0.001)
                break
        else:
            pytest.fail('The native operations run did not finish')
        assert {'climb', 'cruise', 'descent', 'landing'} <= airborne_phases
        assert modes[:3] == ['multirotor', 'transition', 'fixed_wing']
        assert modes[-3:] == ['fixed_wing', 'transition', 'multirotor']
        reset_to_ready()
        fly(identifier, altitude)
        assert runner.control(identifier, {'action': 'close'})['status'] == 'closed'
        with pytest.raises(KeyError):
            runner.status(identifier)
        second = runner.start(plan)['run_id']
        assert second != identifier
        clock.now += 61
        with pytest.raises(KeyError):
            runner.status(second)
        assert runner.start(plan)['run_id'] != second
    finally:
        runner.close()

    events = tmp_path / 'logs' / 'runs' / identifier / 'events.jsonl'
    names = [json.loads(line)['event'] for line in events.read_text(encoding='utf-8').splitlines()]
    assert names.count('native_airborne') == 4

def test_private_run_preserves_weather_over_pause_and_reset():
    runner = OperationsRunner(_pilots, now=_Clock())
    weather = dict(version=1, temperature_c=-2, pressure_hpa=1010, wind_north_mps=1,
                   wind_east_mps=-1, rain_mm_h=0, snow_water_mm_h=1.5)
    try:
        view = runner.start(dict(_plan(), flight_weather=weather))
        assert view["flight_weather"] == weather
        view['flight_weather']['temperature_c'] = 35
        for action in ('play', 'pause', 'reset'):
            assert runner.control(view['run_id'], {'action': action})["flight_weather"] == weather
    finally:
        runner.close()
