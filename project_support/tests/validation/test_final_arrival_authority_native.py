"""Native integration: final authority precedes contact and never double-books a FATO."""
import pytest
from communication.python.native_pilot import NativePilotLibrary
from digital_twin.simulation.scenario_engine import ScenarioEngine
from project_support.tests.web_live.test_fato_assignment import multi_engine
from project_support.tests.web_live.test_scenario_engine import row, schedule_of
from project_support.tools.replay_arrival_authority import assert_unique_final_pad_owners
from user_application.uam_mission.scenario_pilots import ScenarioPilots


@pytest.mark.parametrize('workers', [2, 24])
def test_two_arrivals_land_with_exclusive_final_fato_claims(workers):
    fixture, _ = multi_engine()
    try:
        ports, network = list(fixture._vertiports.values()), fixture._network
    finally:
        fixture.close()
    schedule = schedule_of(
        row('N1', 'A1', 'VP1', 'VP2', '06:30:00', stand='G1', arrival_stand='G1'),
        row('N2', 'A2', 'VP1', 'VP2', '06:30:30', stand='G2', arrival_stand='G2'),
        vertiports=ports)
    engine = ScenarioEngine(schedule, vertiports=ports, network=network,
                            pilots=ScenarioPilots(NativePilotLibrary(), workers=workers))
    try:
        while engine.time_s < 8 * 3600 and engine.summary()['flights_completed'] < 2:
            engine.advance(engine.time_s + 2)
            assert_unique_final_pad_owners(
                engine.psu.clearances(kind='arrival', active_only=True))
        authorized = {event['flight_id'] for event in engine.events
                      if event['kind'] == 'final_arrival_authorized'}
        touchdowns = {event['flight_id'] for event in engine.events
                      if event['kind'] == 'touchdown'}
        assert touchdowns == {'N1', 'N2'}, (engine.summary(), engine.problems)
        assert touchdowns <= authorized
        assert engine.summary()['pilot_failures'] == 0
    finally:
        engine.close()
