import copy
import pytest
from types import SimpleNamespace
from diagnostics_samples import source, event, decision
from solutions.aam.integrated_operations.mission.operations_analysis import build_report, capture
from solutions.aam.integrated_operations.mission.operations_waits import prepare_facts


def test_conflicting_sequence_is_excluded_and_input_is_immutable():
    data = source([decision(10, event_sequence=1), decision(10, 'granted', event_sequence=1)])
    before = copy.deepcopy(data)
    facts = prepare_facts(data, build_report(data))
    assert facts['events']['F'] == []
    assert facts['quality']['counts']['sequence_conflict'] == 1
    assert data == before


def test_duplicate_out_of_order_and_future_events():
    e = decision(10, event_sequence=1)
    data = source([event('off_block', 20), e, e.copy(), event('touchdown', 120)])
    facts = prepare_facts(data, build_report(data))
    assert [e['time_s'] for e in facts['events']['F']] == [10, 20]
    assert facts['quality']['counts']['duplicate'] == 1


@pytest.mark.parametrize('at', [True, -1, float('nan'), float('inf'), '10'])
def test_invalid_times_never_become_observations(at):
    data = source([event('hold', at)])
    facts = prepare_facts(data, {'sorties': []})
    assert facts['events']['F'] == []
    assert facts['quality']['counts']['invalid_time'] == 1


def test_missing_sequence_conflicting_same_tick_is_not_ordered_arbitrarily():
    data = source([decision(10), decision(10, 'granted')])
    facts = prepare_facts(data, build_report(data))
    assert facts['quality']['counts']['ambiguous_order'] == 1
    assert facts['events']['F'] == []


def test_capture_preserves_existing_optional_plan_fields_without_inventing_them():
    data = source()
    data['plans'][0]['turnaround_s'] = 700
    engine = SimpleNamespace(time_s=100, opens_s=0, closes_s=900, pilots=[], events=[],
                             aircraft={}, _vertiports={})
    captured = capture(engine, {'flights': data['plans']}, 's')
    assert captured['plans'][0]['turnaround_s'] == 700
    assert captured['plans'][0]['lift_off_s'] is None
    assert captured['planning_context'] is None
