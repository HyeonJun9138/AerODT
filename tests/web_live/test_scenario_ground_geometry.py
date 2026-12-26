"""Reuse only static taxi geometry, never a live obstruction decision."""
import pytest

from engine.contracts.ground_operations import GroundObservation
from engine.simulation.scenario_engine import Aircraft, Phase, Route, ScenarioEngine


def approach():
    engine = ScenarioEngine.bare(_vertiports={
        'V': {'layout': {'frame': {'latitude': 37., 'longitude': 127.}}},
        'W': {'layout': {'frame': {'latitude': 38., 'longitude': 127.}}},
    })
    phase = Phase('gate_in', 'taxi', [(37., 127., 20.), (37.001, 127., 20.)], 30., 4.)
    aircraft = Aircraft(dict(aircraft_id='A', seats=4, type_id='a4', home='W', stand='G1', flights=[]))
    aircraft.flight, aircraft.phase = {'destination': 'V'}, 'landing'
    obstacle = GroundObservation('B', 'V', (50., 0.), 7.)
    return engine, aircraft, phase, obstacle


def test_repeated_gate_checks_do_not_reproject_an_unchanged_path(monkeypatch):
    engine, aircraft, phase, obstacle = approach()
    projected = []
    original = engine._ground_xy

    def project(port, point):
        projected.append((port, tuple(point)))
        return original(port, point)

    monkeypatch.setattr(engine, '_ground_xy', project)
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']
    # Obstruction observations remain live even though the path is reused.
    assert engine._gate_path_blockers(aircraft, phase, []) == []
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']
    assert len(projected) == len(phase.points), 'unchanged route projected more than once'


@pytest.mark.parametrize('one_by_one', [False, True])
def test_in_place_path_edits_invalidate_projection(one_by_one):
    engine, aircraft, phase, obstacle = approach()
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']
    if one_by_one:
        for index, (lat, lon, alt) in enumerate(phase.points):
            phase.points[index] = (lat, lon + .01, alt)
    else:
        phase.points[:] = [(lat, lon + .01, alt) for lat, lon, alt in phase.points]
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == []


def test_frame_change_does_not_reuse_the_previous_local_path():
    engine, aircraft, phase, obstacle = approach()
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']
    frame = engine._vertiports['V']['layout']['frame']
    frame['longitude'] += .01
    engine._vertiports = engine._vertiports
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == []
    frame['longitude'] -= .01
    engine._vertiports = engine._vertiports
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']


def test_one_phase_used_in_another_vertiport_uses_that_frame():
    engine, aircraft, phase, obstacle = approach()
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']
    aircraft.flight['destination'] = 'W'
    other = GroundObservation('B', 'W', (50., 0.), 7.)
    assert engine._gate_path_blockers(aircraft, phase, [other]) == []
    aircraft.flight['destination'] = 'V'
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']


def test_taxi_progress_is_rechecked_against_the_same_geometry():
    engine, aircraft, phase, obstacle = approach()
    phase.detail['ground_motion'] = {'times_s': [0., 10.], 'distances_m': [0., 100.],
                                     'headings_deg': [0., 0.]}
    aircraft.phase = 'gate_in'
    aircraft.route = Route('path', [phase], {}, {})
    aircraft.index = 0
    aircraft.ground = {'distance_m': 0.}
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']
    aircraft.ground['distance_m'] = 90.
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == []
    aircraft.ground['distance_m'] = 0.
    assert engine._gate_path_blockers(aircraft, phase, [obstacle]) == ['B']


def test_start_ground_preserves_authored_zero_length_knots():
    engine, aircraft, _, _ = approach()
    points = [(37., 127., 20.), (37., 127., 20.), (37.001, 127., 20.)]
    phase = Phase('gate_out', 'taxi', points, 10., 4., {
        'ground_motion': {'times_s': [0., 10.], 'distances_m': [0., 100.],
                          'headings_deg': [0., 0.]}})
    aircraft.route = Route('path', [phase], {}, {})
    aircraft.flight = {'origin': 'V', 'destination': 'W', 'flight_id': 'F'}
    aircraft.index = aircraft.gate_revision = 0
    aircraft.phase = 'gate_out'
    aircraft.latitude, aircraft.longitude, aircraft.altitude = points[0]
    aircraft.heading = 0.
    expected = tuple(engine._ground_xy('V', point) for point in points)
    engine._start_ground(aircraft, 12.)
    assert aircraft.ground['path_m'] == expected
