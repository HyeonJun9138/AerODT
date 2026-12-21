"""Reject partial measurements even when the reported frame rate looks good."""
import json
import pytest

from project_support.tools.web_visualization.ops_benchmark import (
    frame_stats, redact_profile, require_coverage, summarize_visits, replay_counts,
)


def test_sweep_needs_full_profile_and_real_frames_on_both_sides():
    marks = dict(profile_start=100, move_start=2100, move_end=10600, profile_end=15610)
    require_coverage(marks, [2000, 2300, 10400, 10610], 15500)
    for edit in [dict(profile_end=2100), dict(move_end=10590), dict(move_start=800)]:
        with pytest.raises(ValueError):
            require_coverage({**marks, **edit}, [2000, 2300, 10400, 10610], 15500)
    for frames, cpu in [([2010, 2300], 15500), ([2000, 2300, 10610], 1000)]:
        with pytest.raises(ValueError):
            require_coverage(marks, frames, cpu)


def test_report_wont_keep_raw_urls_or_file_paths():
    profile = dict(nodes=[dict(callFrame=dict(functionName="tick", url="http://local/path?q=secret")),
                          dict(callFrame=dict(url="file:///C:/private/path.js"))], samples=[1,2])
    redacted = json.dumps(redact_profile(profile))
    assert "secret" not in redacted and "private" not in redacted and "tick" in redacted


def test_stalls_are_not_removed_and_first_and_repeat_are_separate():
    stats = frame_stats([0, 10, 20, 70, 171])
    assert stats['hz'] == 23.39 and stats['p99'] == 101 and stats['gt50'] == stats['gt100'] == 1
    assert frame_stats([1]) is None
    rows = [dict(mode='visible',source='server',visit='first',ms=110),
            dict(mode='visible',source='server',visit='repeat',ms=51),
            dict(mode='headless',source='server',visit='first',ms=345),
            dict(mode='visible',source='fixed',visit='first',ms=20)]
    assert len(summarize_visits(rows)) == 4
    with pytest.raises(ValueError):
        summarize_visits(rows, minimum=5)


def test_replay_distinguishes_clock_advances_and_display_frames():
    assert replay_counts([0, .1, .2, .3], [0, .01, .05, .21, .21, .3]) == {
        'frames':6, 'source_intervals':3, 'changes':2, 'skipped':1}
    with pytest.raises(ValueError):
        replay_counts([0, .1, .2], [.2, .1])

def test_replay_requires_complete_stage_chain_and_return_to_ownship():
    from project_support.tools.web_visualization.ops_benchmark import check_chain
    times = {'first_frame':1,'takeoff':10,'climb':25,'cruise':42,'descent':85,'landing':120,'restore':124}
    check_chain(times)
    with pytest.raises(ValueError):
        check_chain({**times,'restore':100})
    with pytest.raises(ValueError):
        check_chain({**times,'climb':None})


def test_unrelated_idle_samples_cannot_stand_in_for_a_truncated_motion_profile():
    marks = dict(capture_start=0, profile_start=40000, move_start=42100, move_end=50600, profile_end=55620)
    with pytest.raises(ValueError):
        require_coverage(marks, [40200, 45100, 51000], 41000)


def test_acceptance_gate_detects_incomplete_and_duplicate_pairs():
    from project_support.tools.web_visualization.ops_benchmark import validate_pairs
    rows=[dict(mode='visible',source='server',visit=v,ms=456,pair=i) for i in range(5) for v in ['first','repeat']]
    validate_pairs(rows, 5)
    for wrong in [rows[:-1], rows[:2]*5, [r for r in rows if r['visit']=='first']]:
        with pytest.raises(ValueError):
            validate_pairs(wrong, 5)


def test_named_layer_needs_to_reach_the_screen():
    from project_support.tools.web_visualization.ops_benchmark import check_layers
    rows = [dict(name=name,aircraft=i>=1,ports=i>=2,buildings=i>=3,activePhoto=i>=3,photoTiles=80 if i>=3 else 0,clouds=i>=4)
            for i,name in enumerate(['map','aircraft','facilities','photo','clouds'])]
    check_layers(rows)
    rows[3]['photoTiles'] = 0
    with pytest.raises(ValueError):
        check_layers(rows)
    with pytest.raises(ValueError):
        check_layers(rows[:2])


def test_slow_frames_keep_only_overlapping_work_and_leave_missing_gpu_unknown():
    from project_support.tools.web_visualization.ops_benchmark import slow_frames
    frames = slow_frames([0, 30, 94, 145, 177], [
        ('gc', 23, 11), ('upload', 32, 9), ('decode', 95, 8), ('dom', 145, 30)])
    assert [r["gap"] for r in frames] == [64,51]
    assert frames[0]["overlap"] == {"upload":9,"gc":4}
    assert frames[1]["overlap"] == {"decode":8}
    assert frames[0]["gpu"] is None
    assert slow_frames([0,51], [], [[49,7.2]])[0]["gpu"]==7.2


def test_presentation_counts_single_frames_and_uses_half_open_time_windows():
    from project_support.tools.web_visualization.ops_benchmark import monitor_window
    samples = [[0, 1, 1, .02], [20, 2, 2, .01], [410, 4, 3, .03], [10000, 6, 6, 0]]
    assert monitor_window(samples,0) == dict(count=3, max_skew_s=1, max_mount_m=.03)
    assert monitor_window(samples,10000)['count']==1
    assert monitor_window([],0)==dict(count=0,max_skew_s=None,max_mount_m=None)


def test_follow_requires_a_visible_aircraft_through_each_leg():
    from project_support.tools.web_visualization.ops_benchmark import check_follow
    legs = {k: {'draws': 100, 'visible': 95} for k in ('takeoff', 'climb', 'cruise', 'descent', 'landing')}
    check_follow(legs)
    with pytest.raises(ValueError, match='cruise'):
        check_follow({**legs, 'cruise': {'draws': 100, 'visible': 1}})
    with pytest.raises(ValueError, match='climb'):
        check_follow({**legs, 'climb': {'draws': 0, 'visible': 0}})
    with pytest.raises(ValueError, match='descent'):
        check_follow({k: v for k, v in legs.items() if k != 'descent'})


def test_gaps_report_delayed_callbacks_and_slow_draws_independently():
    from project_support.tools.web_visualization.ops_benchmark import frame_gaps
    draws=[0,31,883,915,1120]
    intervals=frame_gaps(draws,[9,12,25,13,183],[0,31,844,878,910,942,1115])
    assert intervals == [
        {'end_ms':883,'gap_ms':852,'draw_ms':25,'previous_draw_ms':12,'callback_gap_ms':813},
        {'end_ms':1120,'gap_ms':205,'draw_ms':183,'previous_draw_ms':13,'callback_gap_ms':173}]
    with pytest.raises(ValueError):
        frame_gaps(draws,[14],[])
    with pytest.raises(ValueError):
        frame_gaps([80,70],[9,8],[40,70])


def test_retention_compares_first_and_last_five_minutes_without_dropping_slower_samples():
    from project_support.tools.web_visualization.ops_benchmark import retention_windows
    data=[dict(elapsed=i,heap=40 if i<60 else 50 if i<360 else 80 if i<1620 else 69,tiles=6,facade_bytes=180)
          for i in range(0,1921,3)]
    result=retention_windows(data)
    assert result['first']==dict(n=100,heap=50,tiles=6,facade_bytes=180)
    assert result['last']['heap']==69 and result['change_pct']==38.0
    with pytest.raises(ValueError):
        retention_windows(data[:45])
    with pytest.raises(ValueError):
        retention_windows(data[:70]+data[180:])
    with pytest.raises(ValueError):
        retention_windows(data[:16]+[dict(data[16],heap=0)]+data[17:])


def test_memory_counters_keep_other_processes_out_of_the_fixture_and_the_v8_result():
    from project_support.tools.web_visualization.ops_gpu_memory import device_fields
    from project_support.tools.web_visualization.ops_benchmark import retention_windows
    # A shared allocation may be counted in more than one process. The device
    # figure is read independently and may never be reconstructed by addition.
    host = {"pid_4_luid_a": 2, "pid_42_luid_a": 17, "pid_42_luid_b": 6, "pid_7_luid_a": 120}
    observed = device_fields({4, 42}, host.items(), [("pid_42_luid_a", 2)], [("gpu0", 100), ("gpu1", 4)])
    assert observed == dict(adapter_dedicated_bytes=104, browser_dedicated_bytes=25, browser_shared_bytes=2)
    data = [dict(elapsed=i, heap=300, tiles=12, facade_bytes=600, backing_store_bytes=1200, **observed)
            for i in range(0, 1921, 3)]
    for row in data[-110:]:
        row["adapter_dedicated_bytes"] = 8192
        row["backing_store_bytes"] = 1500
    result = retention_windows(data)
    assert result["change_pct"] == 0
    assert result["last"]["adapter_dedicated_bytes"] == 8192
    assert result["last"]["browser_dedicated_bytes"] == 25
    assert result["first"]["backing_store_bytes"] == 1200
    assert result["last"]["backing_store_bytes"] == 1500
    assert "browser_shared_bytes" in result["first"]
    # Missing counters are unavailable, not a zero-memory GPU.
    del data[100]["browser_shared_bytes"]
    incomplete = retention_windows(data)
    assert "browser_shared_bytes" not in incomplete["first"] and "browser_shared_bytes" not in incomplete["last"]


def test_video_counters_accept_only_positive_driver_results_and_a_real_browser_sample():
    from project_support.tools.web_visualization.ops_gpu_memory import device_fields
    for ids, marks, adapters in [({}, [("pid_5_luid_x", 1)], [("gpu0", 20)]),
                                 ({5}, [("pid_50_luid_x", 11)], [("gpu0", 20)]),
                                 ({5}, [("pid_5_luid_x", 14)], [])]:
        with pytest.raises(ValueError):
            device_fields(ids, marks, [], adapters)


def test_first_map_comparison_counts_low_resolution_or_travelling_frames_separately():
    from project_support.tools.web_visualization.ops_benchmark import entry_surface
    seat = dict(longitude=126.978, latitude=37.5665, height=120000, pixel_width=1220, scale=1)
    sample = dict(opened=4200, ms=2400, view=seat)
    result = entry_surface([sample, {**sample, "view": {**seat, "longitude": 117, "height": 1120000}},
                            {**sample, "view": {**seat, "scale": .7, "pixel_width": 854}}])
    assert result["count"] == 3
    assert result["at_home"] == 2
    assert result["full_scale"] == 2
    assert result["ready_together"] == 1
    assert result["navigation_to_map"]["median"] == 6600
    with pytest.raises(ValueError):
        entry_surface([{**sample, "view": {**seat, "height": float("nan")}}])


def test_repeated_flight_compares_each_climb_with_the_same_climb_and_keeps_the_original_end_window():
    from project_support.tools.web_visualization.ops_benchmark import retention_windows
    data = [dict(run=i // 650 + 1, elapsed=i, heap=80 + (i // 650)*2 + (20 if i % 650 > 362 else 0),
                 tiles=110, facade_bytes=250, browser_dedicated_bytes=600) for i in range(0, 1950, 3)]
    result = retention_windows(data)
    assert result["change_pct"] == 30
    assert [v["heap"] for v in result["matched"]] == [80, 82, 84]
    assert result["matched_change_pct"] == 5
    assert all(v["browser_dedicated_bytes"] == 600 for v in result["matched"])
    # Legacy single traces and short fragments carry no lap comparison.
    for row in data:
        row.pop("run")
    assert "matched" not in retention_windows(data)
    for row in data:
        row["run"] = 1 if row["elapsed"] < 1770 else 2
    assert "matched" not in retention_windows(data)

def test_startup_samples_the_enabled_day_task_in_the_current_aam_directory():
    from project_support.tools.web_visualization.ops_benchmark import TASK_DIRECTORY, DAY_TASK, START
    assert TASK_DIRECTORY == '/?diagnostics=1#/uam'
    assert DAY_TASK == '#home[open] button[data-task="uam/design_analysis/operations/multi"]'
    assert START + '/operations' == '/?diagnostics=1#/uam/design_analysis/operations'


def test_server_memory_limits_counters_to_the_listener_and_its_own_children():
    from types import SimpleNamespace
    from project_support.tools.web_visualization.ops_benchmark import server_listener, server_memory

    def listener(pid, port, ip='127.0.0.1', status='LISTEN'):
        return SimpleNamespace(pid=pid, status=status, laddr=SimpleNamespace(ip=ip, port=port))

    candidates = [listener(10, 121), listener(79, 120, '0.0.0.0'), listener(88, 120, status='ESTABLISHED'),
                  listener(23, 120)]
    assert server_listener(candidates, 120) == 23
    with pytest.raises(ValueError):
        server_listener(candidates, 122)
    with pytest.raises(ValueError):
        server_listener(candidates+[listener(24, 120)], 120)

    def process(private, rss):
        return SimpleNamespace(memory_info=lambda: SimpleNamespace(private=private, rss=rss))

    server = process(100, 82)
    server.is_running = lambda: True
    server.children = lambda recursive: [process(41, 37), process(15, 24)] if recursive else []
    counters = server_memory(server)
    assert counters == dict(server_private_bytes=100, server_rss_bytes=82, server_child_private_bytes=56,
                            server_child_count=2)
    samples = [dict(elapsed=i, heap=100, tiles=20, facade_bytes=5, **counters)
               for i in range(0, 1900, 3)]
    from project_support.tools.web_visualization.ops_benchmark import retention_windows
    assert retention_windows(samples)["first"]["server_child_private_bytes"] == 56
    del samples[130]["server_rss_bytes"]
    assert "server_rss_bytes" not in retention_windows(samples)["last"]
    server.is_running = lambda: False
    with pytest.raises(ValueError):
        server_memory(server)
