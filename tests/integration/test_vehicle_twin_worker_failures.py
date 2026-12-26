"""What a failed write or two requests at the same moment may do to the flight tests and the controller tuning."""

import threading
import time
from types import SimpleNamespace

import pytest

from models.vdt_kp2 import PACKAGE, PROFILES
from solutions.aam.aircraft_analysis.vehicle_twin import controller_tuning, flight_tests, worker_pool
from solutions.aam.aircraft_analysis.vehicle_twin.flight_worker import MARK


def wait_until(condition, seconds=5):
    ends = time.monotonic() + seconds
    while not condition() and time.monotonic() < ends:
        time.sleep(0.01)
    return condition()


def waited(pool, seconds=5):
    """Whether `pool.wait()` returns; the pool is stopped when it does not, so that no thread stays."""
    waiting = threading.Thread(target=pool.wait, daemon=True)
    waiting.start()
    waiting.join(seconds)
    returned = not waiting.is_alive()
    if not returned:
        pool.stop()
    return returned


class NoProcess:
    """Stands where a flight process would; the pool only asks it whether it is alive and tells it to leave."""

    def __init__(self):
        self.stdin = SimpleNamespace(write=lambda text: None, flush=lambda: None)

    def poll(self):
        return None

    def wait(self, timeout=None):
        return 0

    def kill(self):
        pass


@pytest.mark.filterwarnings("ignore::pytest.PytestUnhandledThreadExceptionWarning")
def test_a_result_that_cannot_be_kept_does_not_hold_up_the_other_jobs(monkeypatch, caplog):
    answered = []

    def keep(job, result, error):
        if job == 0:
            raise OSError("no room on the disk")
        answered.append((job, result, error))

    monkeypatch.setattr(worker_pool.WorkerPool, "_start", lambda self: NoProcess())
    monkeypatch.setattr(worker_pool.WorkerPool, "_fly", lambda self, process, job: (f"flown {job}", None, False))
    pool = worker_pool.WorkerPool(1, on_done=keep)
    for job in range(3):
        pool.submit(job)
    assert waited(pool)
    pool.close()
    assert answered == [(1, "flown 1", None), (2, "flown 2", None)]
    assert "no room on the disk" in caplog.text


@pytest.mark.parametrize("failure", [OSError("held open"), KeyError("time_s")])
def test_progress_that_cannot_be_reported_does_not_end_the_flight(failure, caplog):
    """An error of the listener is not one of the flight process: the flight goes on and its result is kept."""
    lines = [MARK + '{"kind": "progress"}\n', MARK + '{"kind": "result", "result": {"outcome": "passed"}}\n']
    process = NoProcess()
    process.stdout = SimpleNamespace(readline=lambda: lines.pop(0))

    def report(job, message):
        raise failure

    pool = worker_pool.WorkerPool(1, on_progress=report)
    assert pool._fly(process, dict(index=0)) == ({"outcome": "passed"}, None, False)
    assert str(failure) in caplog.text


class AnsweringPool:
    """A pool whose flights are over at once."""

    def __init__(self, size, on_progress, on_done, log=None):
        self.on_done, self.stopped = on_done, threading.Event()

    def submit(self, job):
        pass

    def wait(self):
        pass

    def close(self):
        pass


@pytest.mark.filterwarnings("ignore::pytest.PytestUnhandledThreadExceptionWarning")
def test_a_flight_test_whose_end_could_not_be_written_can_be_flown_again(tmp_path, monkeypatch):
    monkeypatch.setattr(flight_tests, "WorkerPool", AnsweringPool)
    runs = flight_tests.FlightTests(tmp_path, tmp_path, catalog=lambda: {})
    identifier = "T20261225-120000-abcd"
    runs._path(identifier).mkdir(parents=True)
    runs._write(dict(id=identifier, name="시험", model="kp2a", receipt={}, package=None, controller=None, powertrain="python",
                     aero_setup="flight_trim", mode="data", status="pending",
                     cases=[dict(index=0, label="1", status="pending", plan={}, wind={}, changes={}, repeat=0, expected_s=1.0)]))
    write, failed = runs._write, []

    def write_or_fail(test):
        if test["status"] == "done" and not failed:
            failed.append(test["id"])
            raise OSError("no room on the disk")
        write(test)

    monkeypatch.setattr(runs, "_write", write_or_fail)
    runs.run(identifier)
    assert wait_until(lambda: failed)
    assert wait_until(lambda: identifier not in runs.live)
    assert runs.get(identifier)["status"] == "interrupted"
    runs.run(identifier)
    assert wait_until(lambda: runs.get(identifier)["status"] == "done")


def tuning(tmp_path, monkeypatch, materialize):
    monkeypatch.setattr(controller_tuning, "materialize", materialize)
    monkeypatch.setattr(controller_tuning.ControllerTuning, "_run", lambda self, *arguments: None)
    choice = dict(model=next(iter(PROFILES)), segments=[next(iter(controller_tuning.SEGMENTS))], winds=[controller_tuning.WIND_CHOICES[0]["id"]])
    return controller_tuning.ControllerTuning(tmp_path, tmp_path, store=None, workers=1), choice


def test_the_second_of_two_tunings_asked_for_together_is_refused(tmp_path, monkeypatch):
    preparing, go_on = threading.Event(), threading.Event()

    def slow(resolved, folder):
        preparing.set()
        assert go_on.wait(10)
        return PACKAGE

    tunings, choice = tuning(tmp_path, monkeypatch, slow)
    started = []
    first = threading.Thread(target=lambda: started.append(tunings.start(choice)), daemon=True)
    first.start()
    assert preparing.wait(10)
    threading.Timer(0.5, go_on.set).start()  # Lets a second tuning that was not refused come to its end as well.
    with pytest.raises(ValueError, match="진행 중인 튜닝"):
        tunings.start(choice)
    first.join(10)
    assert [job["id"] for job in started] == list(tunings.jobs)


def test_a_tuning_that_could_not_be_prepared_does_not_block_the_next(tmp_path, monkeypatch):
    answers = [OSError("no room on the disk"), PACKAGE]

    def once_failing(resolved, folder):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    tunings, choice = tuning(tmp_path, monkeypatch, once_failing)
    with pytest.raises(ValueError, match="구간"):
        tunings.start(dict(choice, segments=[]))
    with pytest.raises(OSError):
        tunings.start(choice)
    assert tunings.start(choice)["status"] == "running"
