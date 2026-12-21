from diagnostics_samples import source, plan, event
from solutions.aam.integrated_operations.mission.operations_analysis import build_report
from solutions.aam.integrated_operations.mission.operations_waits import prepare_facts, analyze_waits
from solutions.aam.integrated_operations.mission.operations_plan_fit import analyze_plan_fit, summarize_plan_fit


def run(data):
    facts = prepare_facts(data, build_report(data))
    return analyze_plan_fit(facts, analyze_waits(facts))


def test_matching_milestones_and_missing_ground_arrival():
    data = source([event('off_block', 130), event('touchdown', 760)],
                  [plan(off_block_s=100, touchdown_s=700, in_block_s=800)], 900)
    fit = run(data)['F']
    metric = fit['metrics']['off_block_to_touchdown']
    assert (metric['planned_s'], metric['actual_s'], metric['delta_s']) == (600, 630, 30)
    assert fit['metrics']['touchdown_to_in_block']['actual_s'] is None
    assert fit['metrics']['touchdown_to_in_block']['elapsed_lower_bound_s'] == 140


def test_incomplete_sample_is_not_in_completed_percentiles():
    rows = list(run(source([event('off_block', 10)], [plan(touchdown_s=50)], 100)).values())
    summary = summarize_plan_fit(rows)
    assert summary['groups'][0]['metrics']['off_block_to_touchdown']['actual']['count'] == 0
    assert summary['provisional'] is True


def test_repeat_connection_uses_whole_aircraft_chain_and_reports_lower_bound():
    data = source([event('off_block', 1), event('touchdown', 115), event('in_block', 130)],
        [plan(turnaround_s=110), plan('NEXT', off_block_s=120, destination='V3')], 150)
    row = run(data)['NEXT']
    assert row['connection']['previous_flight_id'] == 'F'
    assert row['connection']['planned_margin_s'] == 10
    assert row['connection']['arrival_overlap_lower_bound_s'] == 10
    assert row['connection']['actual_turnaround_ready_s'] is None


def test_midnight_and_invalid_or_missing_planned_durations():
    data = source([event('off_block', 86390), event('touchdown', 86420)],
                  [plan(off_block_s=86380, touchdown_s=86400)], 86450)
    assert run(data)['F']['metrics']['off_block_to_touchdown']['delta_s'] == 10
    data['plans'][0]['touchdown_s'] = 100
    assert run(data)['F']['metrics']['off_block_to_touchdown']['planned_s'] is None


def test_takeoff_start_is_not_assumed_to_be_planned_liftoff():
    data = source([event('off_block', 1), event('takeoff', 40)], [plan(lift_off_s=10)])
    assert 'takeoff_duration' not in run(data)['F']['metrics']


def test_failed_and_manual_samples_not_suggested_as_calibration():
    data = source([event('off_block', 1), event('pilot_failed', 20)])
    assert 'failed_or_cancelled' in run(data)['F']['exclusions']
    data = source([event('off_block', 1, manual=True), event('touchdown', 90)])
    assert 'manual' in run(data)['F']['exclusions']


def test_native_manual_observation_contract_excludes_calibration():
    data=source([event('off_block',1),event('takeoff',10,source='manual_observation'),event('touchdown',90)])
    assert 'manual' in run(data)['F']['exclusions']


def test_reversed_milestones_are_quality_error_not_ongoing_flight():
    row=run(source([event('touchdown',20),event('off_block',30)]))['F']
    assert 'milestone_order' in row['exclusions']
    assert row['quality']['milestone_order_invalid']
    assert all(m['elapsed_lower_bound_s'] is None for m in row['metrics'].values())


def test_future_unstarted_flight_is_scheduled_not_missing_telemetry():
    row=run(source([], [plan(off_block_s=200,touchdown_s=800,in_block_s=900)],100))['F']
    assert row['metrics']['block']['status']=='scheduled'


def test_changed_fato_is_separate_from_normal_calibration():
    row=run(source([event('off_block',10),event('touchdown',90,fato='F2')], [plan(arrival_fato='F1')]))['F']
    assert 'fato_reassigned' in row['exclusions']
