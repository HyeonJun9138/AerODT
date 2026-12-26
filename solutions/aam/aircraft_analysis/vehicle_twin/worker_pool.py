"""A few flight worker processes, kept for the length of one batch of jobs."""

import json
import logging
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading

from .flight_worker import MARK

ROOT = Path(__file__).resolve().parents[4]


def default_workers():
    """Flights are one thread each; leave the rest of the machine for the server and the screen."""
    return max(1, min(10, (os.cpu_count() or 4) // 3))


class WorkerPool:
    """Jobs go to whichever process is free. `on_progress(job, message)` and `on_done(job, result, error)` are
    called from the pool's threads; `stop()` ends the processes and fails what was still waiting. An error in
    either is logged and costs only that one report: the job counts as answered and the next one is flown."""

    def __init__(self, size=None, on_progress=None, on_done=None, log=None):
        self.size = size or default_workers()
        # Where the processes' own complaints go (a path); nowhere when it is not given.
        self.log = log
        self.on_progress, self.on_done = on_progress or (lambda *a: None), on_done or (lambda *a: None)
        self.jobs = queue.Queue()
        self.stopped = threading.Event()
        self.threads, self.processes = [], []
        self.lock = threading.Lock()
        self.pending = 0
        self.idle = threading.Condition(self.lock)

    def submit(self, job):
        with self.lock:
            self.pending += 1
            if len(self.threads) < min(self.size, self.pending):
                thread = threading.Thread(target=self._serve, daemon=True, name="vdt-flight-worker")
                self.threads.append(thread)
                thread.start()
        self.jobs.put(job)

    def wait(self):
        """Until every submitted job has been answered or the pool was stopped."""
        with self.idle:
            while self.pending and not self.stopped.is_set():
                self.idle.wait(0.5)

    def stop(self):
        self.stopped.set()
        with self.lock:
            processes = list(self.processes)
        for process in processes:
            try:
                process.kill()
            except OSError:
                pass
        with self.idle:
            self.idle.notify_all()

    def close(self):
        """Ask the processes to leave once the jobs are done."""
        for _ in self.threads:
            self.jobs.put(None)

    def _start(self):
        environment = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        errors = subprocess.DEVNULL
        if self.log is not None:
            self.log.parent.mkdir(parents=True, exist_ok=True)
            errors = self.log.open("ab")
        try:
            process = subprocess.Popen([sys.executable, "-m", "solutions.aam.aircraft_analysis.vehicle_twin.flight_worker"], cwd=str(ROOT),
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors,
                                       text=True, encoding="utf-8", env=environment, creationflags=flags)
        finally:
            if errors is not subprocess.DEVNULL:
                errors.close()
        with self.lock:
            self.processes.append(process)
            if self.stopped.is_set() and process.poll() is None:
                process.kill()
        return process

    @staticmethod
    def _report(listener, *arguments):
        """Tell the owner of the pool; what goes wrong there must not end the thread that flies the next jobs."""
        try:
            listener(*arguments)
        except Exception:
            logging.getLogger(__name__).exception("a flight worker's report could not be taken in")

    def _answer(self, job, result, error):
        try:
            self._report(self.on_done, job, result, error)
        finally:
            with self.idle:
                self.pending -= 1
                self.idle.notify_all()

    def _fly(self, process, job):
        """Give one job to a process and read its answer: (result, error, whether the process ended under it)."""
        try:
            process.stdin.write(json.dumps(job, ensure_ascii=False) + "\n")
            process.stdin.flush()
            while True:
                line = process.stdout.readline()
                if not line:
                    return None, "중단" if self.stopped.is_set() else "비행 계산 프로세스가 종료됐습니다.", True
                if not line.startswith(MARK):
                    continue
                message = json.loads(line[len(MARK):])
                if message["kind"] == "progress":
                    self._report(self.on_progress, job, message)
                elif message["kind"] == "result":
                    return message["result"], None, False
                elif message["kind"] == "error":
                    return None, message["message"], False
        except (OSError, ValueError) as failure:
            return None, "중단" if self.stopped.is_set() else str(failure), True

    def _serve(self):
        process = None
        try:
            while not self.stopped.is_set():
                try:
                    job = self.jobs.get(timeout=0.5)
                except queue.Empty:
                    continue
                if job is None:
                    break
                result = error = None
                # A process that ends under a job is started again and given the job once more; a second
                # end is the job's own failure.
                for attempt in (1, 2):
                    if process is None or process.poll() is not None:
                        try:
                            process = self._start()
                        except OSError as failure:
                            error = "중단" if self.stopped.is_set() else str(failure)
                            if self.stopped.is_set():
                                break
                            continue
                    result, error, ended = self._fly(process, job)
                    if ended:
                        try:
                            process.kill()
                        except OSError:
                            pass
                        process = None
                    if not ended or self.stopped.is_set() or attempt == 2:
                        break
                self._answer(job, result, error)
        finally:
            if process is not None and process.poll() is None:
                try:
                    process.stdin.write('{"kind":"exit"}\n')
                    process.stdin.flush()
                    process.wait(timeout=3)
                except (OSError, ValueError, subprocess.TimeoutExpired):
                    process.kill()
