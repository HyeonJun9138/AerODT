"""A forecast of where an aircraft is going is served from its climb-out to the
end of its cruise, and not from the approach down: that arrival is sequenced by
the service (a holding bay, a pad slot, the descent onto it), and a model
continuing the present state does not describe it."""
import pytest
from fastapi.testclient import TestClient

from digital_twin.contracts.live import TwinEntity
from digital_twin.live_twin.composition.state_synchronization import LiveSynchronizer
from digital_twin.simulation.scenario_engine import FORECAST_PHASES, GROUND_PHASES, HOLD_PHASES
from user_application.apps.web_dashboard.application import create_app


def test_the_window_is_the_climb_out_to_the_end_of_the_cruise():
    assert FORECAST_PHASES == ("climb", "cruise")
    for phase in (*GROUND_PHASES, *HOLD_PHASES, "takeoff", "descent", "landing"):
        assert phase not in FORECAST_PHASES, phase


def uam(phase, kind="uam", entity_id="scenario:A1"):
    point = (37.552, 127.0, 300.0)
    return TwinEntity(entity_id, 'A1', kind, (6378437.0, 0.0, 0.0), (0.0, 40.0, 0.0),
                      *point, 90.0, 1000.0, 1000.0, 1000.0, None, 'simulated', 'nominal',
                      'scenario', 'asset_states', 'uam', pitch_deg=0.0, roll_deg=0.0,
                      flight_phase=phase)


PATH = {'schema_version': 1, 'kind': 'aircraft', 'entity_id': 'scenario:A1',
        'reference_frame': 'ecef_m', 'summary': {'model': 'uam_intent', 'seconds': 60},
        'points': [[1000.0, 6378437.0, 0.0, 0.0], [1060.0, 6378437.0, 2400.0, 0.0]]}


@pytest.fixture
def served(monkeypatch):
    """Every request the twin is actually asked to propagate, by phase."""
    asked = []
    def trajectory(self, entity, moment, intent=None):
        asked.append(entity.flight_phase)
        return dict(PATH, entity_id=entity.entity_id)
    monkeypatch.setattr(LiveSynchronizer, 'trajectory', trajectory)
    return asked


def showing(app, entity):
    """Hold one entity in front of the twin's readers.

    The twin's own tick keeps replacing the world with what its sources say,
    which here is nothing at all, so the entity is put in the snapshot the
    readers are handed rather than in the world the tick owns."""
    world = app.state.world
    snapshot = world.rebase((entity,), entity.state_time, ())
    app.state.world.snapshot = lambda: snapshot
    return snapshot


@pytest.mark.parametrize('phase', ['climb', 'cruise', None])
def test_inside_the_window_the_twin_is_asked_and_answers(tmp_path, served, phase):
    """`None` is a source that reports no phase at all (Physical telemetry):
    the rule does not second-guess it."""
    # One tick at start-up and no more, so the world keeps the entity this
    # test puts in it rather than the empty live one.
    app = create_app({'workspace_directory': str(tmp_path), 'tick_seconds': 3600}, sources=[])
    with TestClient(app) as client:
        entity = uam(phase)
        showing(app, entity)
        answer = client.get('/api/live/trajectory/scenario:A1')
        assert answer.status_code == 200
        assert answer.json()['points'] == PATH['points']
        assert served == [phase]


@pytest.mark.parametrize('phase', ['parked', 'charge', 'gate_out', 'takeoff', 'descent',
                                   'hold_exit', 'hold', 'hold_return', 'landing', 'gate_in'])
def test_outside_the_window_the_twin_is_never_asked(tmp_path, served, phase):
    # One tick at start-up and no more, so the world keeps the entity this
    # test puts in it rather than the empty live one.
    app = create_app({'workspace_directory': str(tmp_path), 'tick_seconds': 3600}, sources=[])
    with TestClient(app) as client:
        entity = uam(phase)
        showing(app, entity)
        assert client.get('/api/live/trajectory/scenario:A1').status_code == 404
        assert served == [], f'{phase} was propagated anyway'


def test_the_aircraft_rule_does_not_decide_for_other_kinds(tmp_path, served):
    # One tick at start-up and no more, so the world keeps the entity this
    # test puts in it rather than the empty live one.
    app = create_app({'workspace_directory': str(tmp_path), 'tick_seconds': 3600}, sources=[])
    with TestClient(app) as client:
        entity = uam('descent', kind='satellite', entity_id='sat:1')
        showing(app, entity)
        assert client.get('/api/live/trajectory/sat:1').status_code == 200
        assert served == ['descent'], 'a satellite is propagated whatever an aircraft phase field says'
