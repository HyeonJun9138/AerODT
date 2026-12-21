import copy
import json
from diagnostics_samples import source, plan, event, decision
from solutions.aam.integrated_operations.mission.operations_analysis import build_report
from solutions.aam.integrated_operations.mission.operations_diagnostics import build_diagnostics, select_diagnostics, diagnostic_export


def build(data):
    return build_diagnostics(data, build_report(data))


def test_wait_does_not_prove_facility_shortage_or_improvement():
    data = source([decision(10)])
    before = copy.deepcopy(data)
    result = select_diagnostics(build(data))
    assert result['schema_version'] == 1
    assert result['meta']['analysis_version'] == 1
    assert '_sorties' not in result
    assert all(f['effect_estimate'] is None for f in result['findings'])
    assert any(f['evidence_level'] == 'insufficient' for f in result['findings'])
    assert data == before


def test_filter_precedes_aggregation_and_pagination_and_preserves_connection():
    data = source([decision(10), decision(20, 'granted'), decision(10, flight='B')],
                  [plan(), plan('B', 'OTHER', origin='V3')])
    result = build(data)
    filtered = select_diagnostics(result, origin='V1', page_size=1)
    assert filtered['wait_summary']['total_s'] == 10
    assert filtered['pagination']['page_size'] == 1
    assert filtered['wait_summary'] == select_diagnostics(result, origin='V1', page=2, page_size=1)['wait_summary']


def test_unknown_seats_and_empty_result_are_not_silently_included():
    result = build(source([], [plan(seats=None)]))
    assert select_diagnostics(result, seats=6)['meta']['selected_sorties'] == 0
    assert select_diagnostics(result, origin='missing')['wait_summary']['observed']['mean_s'] is None


def test_export_uses_same_snapshot_and_no_private_data():
    data = build(source([decision(10)]))
    out = json.loads(diagnostic_export(data))
    assert out['meta']['snapshot_id'] == select_diagnostics(data)['meta']['snapshot_id']
    assert '_sorties' not in out


def test_insufficient_completed_sample_does_not_make_a_calibration_recommendation():
    data = source([event('off_block', 1), event('touchdown', 90)], [plan(touchdown_s=50)])
    findings = select_diagnostics(build(data))['findings']
    assert not any(f['code']=='observed_duration_overrun' for f in findings)


def test_manual_only_overruns_are_not_automatic_planning_candidates():
    plans=[plan(f'F{i}',f'A{i}',touchdown_s=50) for i in range(5)]
    events=[event(kind,at,p['flight_id'],source='manual_observation') for p in plans for kind,at in [('off_block',1),('touchdown',90)]]
    findings=select_diagnostics(build(source(events,plans)))['findings']
    assert not any(f['code']=='observed_duration_overrun' for f in findings)
