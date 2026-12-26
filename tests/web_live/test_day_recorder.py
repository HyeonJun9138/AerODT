"""The thread that writes the day (mission/day_recorder.hpp): opening, errors, ending. The lines themselves are compared in
tests/native_parity/cases/day_recorder.py."""
import gc
import json
import logging
from pathlib import Path
import random
import subprocess
import sys
import threading
import time
import weakref

import pytest

from solutions.aam.integrated_operations.mission.scenario_session import HeartbeatTiming, ScenarioRecorder

ROOT = Path(__file__).resolve().parents[2]
ROW = {'aircraft_id': 'A1', 'flight_id': 'F1', 'phase': 'cruise', 'latitude_deg': 37.5, 'longitude_deg': 127.0, 'altitude_m': 300.0,
       'heading_deg': 90.0, 'speed_mps': 40.0, 'holding': False}


def writers():
    return [thread for thread in threading.enumerate() if thread.name == 'scenario-recorder']


def lines(recorder, name):
    return (recorder.directory / name).read_text(encoding='utf-8').splitlines()


def test_a_recorder_nobody_writes_to_has_no_thread_and_no_folder(tmp_path):
    recorder = ScenarioRecorder(tmp_path, 'quiet')
    recorder._wait()
    recorder.close()
    assert not writers() and not recorder.directory.exists()


def test_an_opening_that_fails_is_the_callers_error_and_the_next_call_tries_again(tmp_path):
    (tmp_path / 'day').write_text('a file where the folder should be')
    recorder = ScenarioRecorder(tmp_path, 'day')
    try:
        for _ in range(2):
            with pytest.raises(OSError):
                recorder.track(1.0, [ROW])
        with pytest.raises(OSError):
            recorder.event({'kind': 'x'})
        assert (recorder.rows, recorder.events, recorder.write_errors) == (0, 0, 0), 'what the caller was told is not counted'
        (tmp_path / 'day').unlink()
        recorder.track(1.0, [ROW])
        recorder._wait()
        assert recorder.rows == 1 and len(lines(recorder, 'tracks.jsonl')) == 1
    finally:
        recorder.close()


def test_a_file_that_cannot_be_opened_is_told_and_makes_no_second_run(tmp_path):
    recorder = ScenarioRecorder(tmp_path, 'day')
    (recorder.directory / 'events.jsonl').mkdir(parents=True)
    try:
        with pytest.raises(OSError):
            recorder.event({'kind': 'x'})
        first = recorder._proximity
        (recorder.directory / 'events.jsonl').rmdir()
        recorder.event({'kind': 'x'})
        recorder._wait()
        assert recorder._proximity is first and lines(recorder, 'events.jsonl') == ['{"kind": "x"}']
    finally:
        recorder.close()


def test_what_cannot_be_written_is_counted_and_logged_once(tmp_path, caplog):
    recorder = ScenarioRecorder(tmp_path, 'day')
    with caplog.at_level(logging.ERROR):
        recorder.diagnostic({'bad': object()})
        recorder.event({'bad': {1, 2}})
        recorder.track(1.0, [ROW, {'aircraft_id': 'A2', 'flight_id': 'F2'}, ROW])
        recorder.event({'kind': 'good'})
        recorder.close()
    assert (recorder.rows, recorder.events, recorder.write_errors) == (3, 2, 3)
    assert len(lines(recorder, 'tracks.jsonl')) == 1 and lines(recorder, 'events.jsonl') == ['{"kind": "good"}']
    told = [record for record in caplog.records if record.message == 'scenario recorder write failed']
    assert len(told) == 1 and told[0].exc_info[0] is TypeError


@pytest.mark.skipif(sys.platform != 'win32', reason='the lock that stands for a full disk is one of Windows')
def test_what_a_full_disk_does_not_take_goes_first_when_there_is_room_again(tmp_path):
    import msvcrt
    recorder = ScenarioRecorder(tmp_path, 'day')
    try:
        for count in (1, 2, 3):  # the second time nothing gets behind the end of the files
            if count == 2:
                held = [(recorder.directory / name).open('r+b') for name in ('tracks.jsonl', 'events.jsonl', 'diagnostics.jsonl')]
                for file in held:
                    file.seek(0, 2)
                    msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1 << 20)
            recorder.track(float(count), [ROW, ROW])
            recorder.event({'n': count})
            recorder.diagnostic({'n': count})
            recorder._wait()
            assert recorder.write_errors == (0 if count == 1 else 3), 'one for each piece, however often somebody waits'
            if count == 2:
                for file in held:
                    msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK, 1 << 20)
                    file.close()
        assert [json.loads(line)['t'] for line in lines(recorder, 'tracks.jsonl')] == [1.0, 1.0, 2.0, 2.0, 3.0, 3.0]
        for name in ('events.jsonl', 'diagnostics.jsonl'):
            assert lines(recorder, name) == ['{"n": 1}', '{"n": 2}', '{"n": 3}']
    finally:
        recorder.close()


def test_a_recorder_that_was_closed_adds_to_its_files(tmp_path):
    recorder = ScenarioRecorder(tmp_path, 'day', workspace=tmp_path / 'runs')
    runs = []
    for moment in (1.0, 2.0):
        recorder.track(moment, [ROW])
        recorder.event({'kind': 'at', 'time_s': moment})
        recorder.close()
        assert not writers()
        runs.append(recorder._proximity.directory)
    assert [json.loads(line)['t'] for line in lines(recorder, 'tracks.jsonl')] == [1.0, 2.0]
    assert len(lines(recorder, 'events.jsonl')) == 2 and recorder.rows == 2
    assert runs[0] != runs[1] and all((run / 'proximity.json').exists() for run in runs)


def test_the_file_of_distances_says_all_that_was_asked_for(tmp_path):
    recorder = ScenarioRecorder(tmp_path, 'day', workspace=tmp_path / 'runs')
    try:
        recorder.track(1.0, [ROW | {'airborne': True}, ROW | {'aircraft_id': 'A2', 'flight_id': None, 'latitude_deg': 37.6}])
        recorder.flush()
        report = json.loads((recorder._proximity.directory / 'proximity.json').read_text(encoding='utf-8'))
        assert len(report['pairs']) == 1
    finally:
        recorder.close()


def test_the_time_of_the_thread_is_a_row_of_the_heartbeat(tmp_path):
    timing = HeartbeatTiming()
    try:
        recorder = ScenarioRecorder(tmp_path, 'day', timing=timing)
        for moment in range(5):
            recorder.track(float(moment), [ROW])
        recorder._wait()
        recorder.close()
        count, total, longest = timing.take()['rows']['recorder.writer']
        assert count == 5 and total >= longest > 0
        assert 'recorder.writer' not in timing.take()['rows']
    finally:
        timing.close()


def test_two_hundred_recorders_come_and_go(tmp_path):
    rng = random.Random(7)
    left = []

    def one(name):
        recorder = ScenarioRecorder(tmp_path, name, workspace=tmp_path / 'runs')
        for moment in range(rng.randrange(4)):
            recorder.track(float(moment), [ROW])
            recorder.event({'kind': 'x', 'n': moment})
            if rng.random() < .3:
                time.sleep(rng.random() * .003)
        asked = recorder.rows
        recorder.close()
        written = len(lines(recorder, 'tracks.jsonl')) if asked else 0
        left.append((asked, written, recorder.write_errors, weakref.ref(recorder)))

    for start in range(0, 200, 8):
        threads = [threading.Thread(target=one, args=(f'day-{start + i}',)) for i in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
            assert not thread.is_alive()
    gc.collect()
    assert len(left) == 200 and all(asked == written and not errors for asked, written, errors, _ in left)
    assert not writers() and all(known() is None for *_, known in left), 'nobody keeps a recorder that was closed'
    assert not [thread for thread in threading.enumerate() if thread.name.startswith('Dummy')]


def test_a_program_that_never_closes_its_recorder_ends_and_has_written_everything(tmp_path):
    program = (f'import sys; sys.path[:0] = [{str(ROOT)!r}, {str(ROOT / "platform")!r}]\n'
               'from solutions.aam.integrated_operations.mission.scenario_session import ScenarioRecorder\n'
               f'row = {ROW!r}\n'
               f'kept = ScenarioRecorder({str(tmp_path)!r}, "day")\n'
               'for moment in range(400): kept.track(float(moment), [row] * 30)\n'
               f'dropped = ScenarioRecorder({str(tmp_path)!r}, "other"); dropped.track(1.0, [row]); del dropped\n')
    done = subprocess.run([sys.executable, '-c', program], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stderr
    assert 'Exception' not in done.stderr
    assert len((tmp_path / 'day' / 'tracks.jsonl').read_text(encoding='utf-8').splitlines()) == 12000
    assert len((tmp_path / 'other' / 'tracks.jsonl').read_text(encoding='utf-8').splitlines()) == 1
