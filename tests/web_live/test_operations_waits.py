import pytest
from diagnostics_samples import source, event, decision, plan
from solutions.aam.integrated_operations.mission.operations_analysis import build_report
from solutions.aam.integrated_operations.mission.operations_waits import prepare_facts, analyze_waits, summarize_waits


def run(data):
    return analyze_waits(prepare_facts(data, build_report(data)))


def test_overlapping_airborne_and_terminal_wait_is_counted_once():
    data = source([event('off_block', 1), event('takeoff', 5),
        decision(10, node='terminal_arrival'), event('hold', 20), event('hold', 22),
        decision(40, 'granted', node='terminal_arrival'), event('hold_released', 50)])
    row = run(data)['F']
    assert (row['total_s'], row['completed_s'], row['ongoing_s']) == (40, 40, 0)


def test_reason_switch_is_not_attributed_to_only_original_fato():
    data = source([decision(10, blockers=[{'reason': 'terminal_paths_overlap'}]),
        decision(30, node='departure_slot', reason='PSU 접근 대기점 여유 확보 대기 (GATE 유지)'),
        event('off_block', 50)])
    row = run(data)['F']
    assert row['total_s'] == 40
    assert any(i['attribution'] in ('mixed', 'last_instruction') for i in row['intervals'])
    assert row['legacy_terminal'][0]['wait_s'] == 90  # Original open-node definition, deliberately preserved.


@pytest.mark.parametrize('kind', ['off_block', 'cancelled', 'pilot_failed'])
def test_departure_wait_stops_at_terminal_milestone(kind):
    row = run(source([decision(10), event(kind, 30)]))['F']
    assert row['total_s'] == 20
    assert row['ongoing_s'] == 0


def test_completed_and_reopened_wait_are_separate():
    row = run(source([decision(10), decision(30, 'granted'), decision(60)]))['F']
    assert (row['completed_s'], row['ongoing_s']) == (20, 40)
    summary = summarize_waits([row])['wait_summary']
    assert summary['ongoing_sorties'] == 1
    assert summary['completed']['count'] == 0  # This sortie still waits; not a completed-wait sample.


def test_incheon_original_recount_and_sortie_not_aircraft_denominator():
    starts_ends = [(23460.2, None), (23640.1, None), (23700, None), (23820, None),
                   (23760.1, 24529.5), (23580, 24177.6), (23520.1, 23829.1)]
    events, plans = [], []
    for n, (start, end) in enumerate(starts_ends):
        f = f'F{n}'
        plans.append(plan(f, 'A' if n < 2 else f'A{n}'))
        events.append(decision(start, flight=f, event_sequence=2*n+1))
        if end: events.append(decision(end, 'granted', flight=f, event_sequence=2*n+2))
    rows = run(source(events, plans, 24648))
    summary = summarize_waits(list(rows.values()))
    assert sum(r['legacy_terminal'][0]['wait_s'] for r in rows.values()) == pytest.approx(5647.7)
    assert summary['wait_summary']['affected_sorties'] == 7
    assert summary['wait_summary']['affected_aircraft'] == 6
    assert summary['wait_summary']['observed']['max_s'] == 1187.8


def test_reassignment_and_same_named_pads_have_separate_identity():
    data = source([decision(10), decision(30, 'granted'), event('off_block', 40),
                   decision(50, node='terminal_arrival'), decision(70, 'granted', node='terminal_arrival')])
    pads = summarize_waits(list(run(data).values()))['fato_rows']
    assert {(p['vertiport'], p['fato'], p['operation']) for p in pads} == {('V1','F1','departure'), ('V2','F1','arrival')}


def test_empty_statistics_are_unknown_not_zero_and_charge_connection_is_not_wait():
    row = run(source([event('charging_connected', 20)]))['F']
    summary = summarize_waits([row])['wait_summary']
    assert summary['observed']['mean_s'] is None
    assert summary['total_s'] == 0


def test_finite_legacy_hold_expires_without_a_release_event():
    row=run(source([event('hold',10,seconds=5),event('touchdown',90)]))['F']
    assert row['total_s']==5
    assert row['ongoing_s']==0
    assert row['intervals'][0]['end_s']==15


@pytest.mark.parametrize('events', [
    [event('hold',10),event('hold_released',10)],
    [event('ground_decision',10,action='ground_hold'),event('ground_decision',10,action='ground_taxi')],
])
def test_unsequenced_same_tick_transition_has_no_arbitrary_array_order(events):
    results=[]
    for rows in (events,list(reversed(events))):
        data=source(rows);facts=prepare_facts(data,build_report(data))
        assert facts['quality']['counts']['ambiguous_order']==1
        results.append(analyze_waits(facts)['F']['total_s'])
    assert results==[0,0]


def test_unrelated_dense_telemetry_does_not_split_wait_intervals():
    events=[event('hold',10)]+[event('battery_sample',11+i/100) for i in range(1000)]+[event('hold_released',50)]
    row=run(source(events))['F']
    assert row['total_s']==40
    assert len(row['intervals'])==1
