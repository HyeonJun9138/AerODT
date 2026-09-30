"""A replay must rebuild the exact planned fleet without contacting the live app."""
from types import SimpleNamespace

import pytest
from digital_twin.model_library import flight_schedule
from project_support.tests.web_live.test_scenario_engine import VERTIPORTS, row, schedule_of
from project_support.tools.replay_arrival_authority import (
    assert_unique_final_pad_owners, reconstruct_snapshot,
    sample_airborne_pair_separation)


def test_reconstruct_uses_original_flight_order_and_initial_placements():
    original=schedule_of(row('F1','A1','VP1','VP2','06:31:00'))
    inventory={p['id']:[g['id'] for g in p['layout']['gates']] for p in VERTIPORTS}
    snapshot={'schedule':{'schedule_id':original['schedule_id']},
              'flights':original['flights'],
              'initial_state':flight_schedule.initial_state(original,inventory)}
    rebuilt=reconstruct_snapshot(snapshot,VERTIPORTS)
    assert rebuilt['schedule_id']==original['schedule_id']
    assert rebuilt['flights']==original['flights']
    assert rebuilt['window']==original['window']
    assert flight_schedule.initial_state(rebuilt,inventory)==snapshot['initial_state']


def test_reconstruct_rejects_changed_initial_placement():
    original = schedule_of(row('F1', 'A1', 'VP1', 'VP2', '06:31:00'))
    snapshot = {'schedule': {'schedule_id': original['schedule_id']},
                'flights': original['flights'], 'initial_state': {'placements': []}}
    with pytest.raises(ValueError, match='placement'):
        reconstruct_snapshot(snapshot, VERTIPORTS)


def test_landed_final_claim_still_counts_until_release():
    landed = SimpleNamespace(vertiport='VP2', fato='F1', flight_id='F1',
                             final_authorized_s=100, used_s=110)
    following = SimpleNamespace(vertiport='VP2', fato='F1', flight_id='F2',
                                final_authorized_s=120, used_s=None)
    with pytest.raises(AssertionError, match='Simultaneous'):
        assert_unique_final_pad_owners([landed, following])


def test_close_airborne_pairs_are_identified_for_audit():
    def aircraft(identifier, latitude):
        return SimpleNamespace(aircraft_id=identifier, airborne=True, failed=False,
                               flight={'flight_id': identifier}, latitude=latitude,
                               longitude=126.0, altitude=100.0, phase='landing')
    sample = sample_airborne_pair_separation(
        [aircraft('A', 37.0), aircraft('B', 37.0001)])
    assert sample['breaches'] == 1
    assert sample['pairs'][0]['aircraft_ids'] == ['A', 'B']
    assert sample['pairs'][0]['phases'] == ['landing', 'landing']
