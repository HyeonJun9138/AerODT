"""A process that flies what it is asked to and answers with the result, one job after another.

Flight tests and controller tuning fly many flights at once. Each runs in a process of its own, so a
flight that fails takes nothing else with it and the server's own loop stays free. Jobs arrive as one
JSON line each on standard input; every line this process writes for its caller starts with MARK (the
flight dynamics library prints its own banner on the same stream).

    python -m solutions.aam.aircraft_analysis.vehicle_twin.flight_worker
"""

import json
import os
from pathlib import Path
import sys
import time
import traceback

from foundation.native import load

_native = load("flight_worker")
MARK = "@@aerodt "
STEP_S = _native.STEP_S


def say(**message):
    sys.stdout.write(MARK + json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


class Workshop:
    """What one process keeps between jobs: the site and the aircraft, read once."""

    def __init__(self):
        self.catalogs = {}

    def catalog(self, root, workspace):
        from .flights import twin_catalog
        key = (root, workspace)
        if key not in self.catalogs:
            self.catalogs[key] = twin_catalog(Path(root), Path(workspace))
        return self.catalogs[key]

    def flight(self, job, plan):
        from communication.python.vdt_kfds import available
        from models.vdt_kp2 import PACKAGE
        from .flights import make_flight, vertiport_files
        from .seoul_site import TEST_DESTINATIONS, cached_site
        catalog = self.catalog(job["root"], job["workspace"])
        model = next(item for item in catalog["models"] if item["id"] == job["model"])
        package = Path(job["package"]) if job.get("package") else PACKAGE
        powertrain = job.get("powertrain", "python")
        site = catalog["site"]
        if job.get("site_file"):
            site = json.loads(Path(job["site_file"]).read_text(encoding="utf-8"))
        elif plan is not None:
            destination = job.get("destination", TEST_DESTINATIONS[model["id"]][0])
            site = cached_site(vertiport_files(Path(job["root"]), Path(job["workspace"])), destination)
        return make_flight(site, model, package, wind=job["wind"], plan=plan, controller=job.get("controller"),
                           powertrain=powertrain, aero_setup=job.get("aero_setup", "flight_trim"), receipt=job.get("receipt"),
                           kfds_available=powertrain == "kfds" and available())

    def case(self, job):
        """Fly one test case to its end and store its record. Answers the case's short result."""
        from .flight_record import FlightRecord
        flight = self.flight(job, job["plan"])
        record = FlightRecord(flight.profile["mass_kg"])
        began, started_ms = time.perf_counter(), time.time_ns() // 1_000_000
        tell = lambda time_s, stage: say(kind="progress", job=job["job"], time_s=round(time_s, 1), stage=stage)
        try:
            mission, diverged = _native.fly_case(flight, record, tell)
            execution = dict(worker_pid=os.getpid(), started_ms=started_ms, finished_ms=time.time_ns() // 1_000_000)
            result = record.result(dict(mission=mission), dict(index=job["index"], label=job.get("label", ""), plan=job["plan"], wind=job["wind"],
                                               changes=job.get("changes", {}), repeat=job.get("repeat", 0), model=job["model"],
                                               condition_index=job.get("condition_index", 0), destination=flight.site["route"]["destination"],
                                               execution=execution, note=job.get("note") if diverged is None else diverged))
            relabel_power_limit(result)
            Path(job["out"]).write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            return dict(case_summary(result, time.perf_counter() - began), execution=execution)
        finally:
            flight.close()

    def evaluate(self, job):
        from .tuning_course import fly_course
        flight = self.flight(job, None)
        try:
            return fly_course(flight, job["segments"], job.get("preset"))
        finally:
            flight.close()


def relabel_power_limit(result):
    """A flight that sank to the ground with its drives at their limits ran out of power, and is said so."""
    if result["failure"] != "unexpected_ground" or not result["rows"]:
        return
    if _native.sank_at_drive_limits(result["rows"], result["columns"].index("drives_limited")):
        result["failure"], result["failure_name"] = "power_limit", "출력 한계로 강하"


def case_summary(result, wall_s):
    """What the list of cases shows for one of them: its outcome and its figures by name."""
    return dict(outcome=result["outcome"], failure=result["failure"], failure_name=result["failure_name"],
                wind_change_count=len(result.get("wind_changes", ())),
                failed_stage=result["failed_stage"], sim_s=result["rows"][-1][0] if result["rows"] else 0.0, wall_s=round(wall_s, 2),
                metrics={item["id"]: item["value"] for item in result["metrics"]})


def main():
    shop = Workshop()
    say(kind="ready")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        job = json.loads(line)
        if job.get("kind") == "exit":
            break
        try:
            answer = shop.case(job) if job["kind"] == "case" else shop.evaluate(job)
            say(kind="result", job=job["job"], result=answer)
        except Exception as error:  # the caller is told; the process lives on for the next job
            say(kind="error", job=job.get("job"), message=str(error) or type(error).__name__,
                trace=traceback.format_exc(limit=6))


if __name__ == "__main__":
    main()
