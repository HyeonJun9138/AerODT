"""Flight tests: one plan or many, flown for their data or for the screen, and what each left behind.

A test contains independent conditions, each with its own plan, wind, varied choices and repeats.
Every combination and repeat is a case with its own record (flight_record.py). Cases are flown in
worker processes at the speed the machine allows; a test made for the screen is flown case by case
on the browser's own connection instead and keeps the same records.
Everything is kept under `<workspace>/vehicle_twin/tests/<id>/`.
"""

import csv
from datetime import datetime, timezone
from functools import lru_cache
import io
from itertools import product
import json
import logging
import re
import shutil
import threading
import time
import uuid

from models.vdt_configuration import materialize, resolve_setup
from models.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES

from .flight_profile import DEFAULT_PLAN, HEIGHT_SHAPES, PACES, check_plan
from .transition_procedures import procedure_ids, procedure_levels
from .flight_record import COLUMNS, last_flight_stage
from .flight_worker import case_summary, relabel_power_limit
from .flights import AERO_SETUPS, POWERTRAINS, RecordedFlight, make_flight, route_description, vertiport_files
from .seoul_site import DESTINATION_ID, TEST_DESTINATIONS, cached_site
from .wind_field import INTENSITIES, KINDS, check_wind
from .worker_pool import WorkerPool, default_workers

MAX_CASES = 240
MAX_REPEATS = 30
MAX_VALUES = 12
IDENT = re.compile(r"T[0-9]{8}-[0-9]{6}-[0-9a-f]{4}")
PLAN_WORDS = dict(transition_altitude_m=("천이 고도", "m"), hover_s=("호버 시간", "s"), height_shape=("천이 중 고도", ""),
                  height_change_m=("고도 변화량", "m"), method=("천이 방식", ""), pace=("천이 속도", ""),
                  cruise_altitude_m=("순항 고도", "m"), cruise_speed_mps=("순항 속도", "m/s"), return_method=("복귀 방식", ""),
                  arrival_altitude_m=("도착 고도", "m"), departure_procedure=("출발 천이", ""), arrival_procedure=("역천이", ""))
WIND_WORDS = dict(speed_mps=("풍속", "m/s"), from_deg=("풍향", "°"), kind=("바람 종류", ""), intensity=("난류 세기", ""))


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@lru_cache(maxsize=256)
def _interrupted_stage(path, modified_ns):
    """Old summaries named the previous stage. Read each matching trace once per file revision."""
    record = json.loads(path.read_text(encoding="utf-8"))
    if record.get("failure") in ("stopped", "diverged") and record.get("stages"):
        return last_flight_stage(record["stages"])
    return record.get("failed_stage")


def _word(key, value):
    """A varied choice as it is read in a list: an option by its own name, a number with what it measures."""
    scope, _, field = key.rpartition(".")
    name, unit = (WIND_WORDS if scope == "wind" else PLAN_WORDS)[field]
    if field in ("departure_procedure", "arrival_procedure"):
        return name + " " + {"custom": "직접 설정", "mirror": "출발 절차의 역순"}.get(value, value)
    if field == "height_shape":
        return HEIGHT_SHAPES[value]["name"]
    if field == "kind":
        return KINDS[value]["name"]
    if field == "pace":
        return f"{name} {PACES[value]['name']}"
    if field == "intensity":
        return f"{name} {INTENSITIES[value]['name']}"
    if field in ("method", "return_method"):
        direction = "forward" if field == "method" else "reverse"
        return f"{name} {TRANSITION_MODES[value].get(f'{direction}_name', TRANSITION_MODES[value]['name'])}"
    return f"{name} {value:g} {unit}".strip()


def expected_flight_s(site, plan, wind):
    """About how long a plan flies, for the progress bar and the time left."""
    speed = max(5.0, plan["cruise_speed_mps"] - 0.6 * wind["speed_mps"])
    departure, arrival = procedure_ids(plan)
    cruise, change = plan["cruise_altitude_m"], plan["height_change_m"]
    outbound = procedure_levels(departure, plan["transition_altitude_m"], cruise, change)
    inbound = procedure_levels(arrival, plan["arrival_altitude_m"], cruise, change)
    climb = outbound.rotor_end if outbound else plan["transition_altitude_m"]
    descent = max(0., inbound.rotor_end - plan["arrival_altitude_m"]) if inbound else 0.
    return (60 + climb / 1.9 + descent / 1.5 + plan["hover_s"] + site["route"]["length_m"] / speed + 120
            + plan["arrival_altitude_m"] / 1.1)


def expand_cases(model, base_plan, base_wind, vary, repeats):
    """Every combination of the varied choices, each `repeats` times. A repeat differs by its gust seed."""
    profile = PROFILES[model]
    if not isinstance(vary, dict) or type(repeats) is not int or not 1 <= repeats <= MAX_REPEATS:
        raise ValueError("시험 구성과 반복 횟수(1~30)를 확인하세요.")
    keys = []
    for key, values in vary.items():
        scope, _, field = key.rpartition(".")
        known = WIND_WORDS if scope == "wind" else PLAN_WORDS if not scope else {}
        if (field not in known or not isinstance(values, list) or not 1 <= len(values) <= MAX_VALUES
                or any(type(value) not in (int, float, str) for value in values) or len(set(values)) != len(values)):
            raise ValueError("조건 조합의 항목과 값을 확인하세요.")
        keys.append(key)
    count = repeats
    for key in keys:
        count *= len(vary[key])
    if count > MAX_CASES:
        raise ValueError(f"시험은 한 번에 {MAX_CASES}건까지 구성할 수 있습니다. 지금 구성은 {count}건입니다.")
    cases = []
    for values in product(*(vary[key] for key in keys)):
        changes = dict(zip(keys, values))
        plan, wind = dict(base_plan), dict(base_wind)
        for key, value in changes.items():
            scope, _, field = key.rpartition(".")
            (wind if scope == "wind" else plan)[field] = value
        plan = check_plan(profile, TRANSITION_MODES, plan)
        wind = check_wind(wind)
        label = ", ".join(_word(key, value) for key, value in changes.items())
        for repeat in range(repeats):
            seeded = dict(wind, seed=wind["seed"] + repeat)
            name = label + (f"{', ' if label else ''}{repeat + 1}회차" if repeats > 1 else "")
            cases.append(dict(index=len(cases), label=name or "기준 조건", changes=changes, plan=plan, wind=seeded, repeat=repeat,
                              status="pending"))
    return cases


def _conditions(model, body):
    """Expand each condition separately, keeping its position when cases are assigned to workers."""
    grouped = "conditions" in body
    rows = body["conditions"] if grouped else [body]
    if not isinstance(rows, list) or not 1 <= len(rows) <= MAX_CASES:
        raise ValueError(f"시험 조건을 1개 이상 {MAX_CASES}개 이하로 구성하세요.")
    conditions, cases = [], []
    for index, row in enumerate(rows):
        if not isinstance(row, dict) or grouped and row.keys() - {"name", "plan", "wind", "vary", "repeats"}:
            raise ValueError(f"조건 {index + 1}의 시험 항목을 확인하세요.")
        name = row.get("name", "") if grouped else ""
        if not isinstance(name, str) or len(name.strip()) > 80:
            raise ValueError(f"조건 {index + 1}의 이름은 80자 이내로 입력하세요.")
        name = name.strip() or f"조건 {index + 1}"
        try:
            plan = check_plan(PROFILES[model], TRANSITION_MODES, row.get("plan"))
            wind = check_wind(row.get("wind"))
            vary, repeats = row.get("vary", {}), row.get("repeats", 1)
            expanded = expand_cases(model, plan, wind, vary, repeats)
        except ValueError as error:
            raise ValueError(f"{name}: {error}" if grouped else str(error)) from error
        if len(cases) + len(expanded) > MAX_CASES:
            raise ValueError(f"전체 시험은 한 번에 {MAX_CASES}건까지 구성할 수 있습니다.")
        conditions.append(dict(name=name, plan=plan, wind=wind, vary=vary, repeats=repeats))
        for case in expanded:
            if grouped:
                case["label"] = name if case["label"] == "기준 조건" else f"{name}, {case['label']}"
            case.update(index=len(cases), condition_index=index)
            cases.append(case)
    return conditions, cases


class FlightTests:
    def __init__(self, root, workspace, catalog, controllers=None, workers=None):
        self.root, self.workspace, self.catalog, self.controllers = root, workspace, catalog, controllers
        self.folder = workspace / "vehicle_twin" / "tests"
        self.workers = workers or default_workers()
        self.lock = threading.RLock()
        self.live = {}

    @property
    def limits(self):
        return dict(workers=self.workers, max_cases=MAX_CASES, max_repeats=MAX_REPEATS, max_values=MAX_VALUES)

    # --- storage ---------------------------------------------------------------------------------------------
    def _path(self, identifier):
        if not isinstance(identifier, str) or not IDENT.fullmatch(identifier):
            raise KeyError(identifier)
        return self.folder / identifier

    def _read(self, identifier):
        try:
            return json.loads((self._path(identifier) / "test.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise KeyError(identifier) from error

    def _write(self, test):
        path = self._path(test["id"]) / "test.json"
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(test, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        temporary.replace(path)

    def _case_file(self, identifier, index):
        return self._path(identifier) / f"case_{index:04d}.json"

    # --- reading ---------------------------------------------------------------------------------------------
    def list(self):
        tests = []
        if self.folder.is_dir():
            for path in sorted(self.folder.iterdir(), reverse=True):
                if IDENT.fullmatch(path.name):
                    try:
                        tests.append(self._brief(self.get(path.name)))
                    except KeyError:
                        continue
        return tests

    @staticmethod
    def _brief(test):
        cases = test["cases"]
        return dict(id=test["id"], name=test["name"], created_at=test["created_at"], model=test["model"],
                    aero_name=test["receipt"]["aero_name"], status=test["status"], mode=test["mode"], cases=len(cases),
                    passed=sum(1 for c in cases if c.get("outcome") == "passed"),
                    failed=sum(1 for c in cases if c["status"] in ("done", "error") and c.get("outcome") != "passed"),
                    progress=test.get("progress"))

    def get(self, identifier):
        """A test with what is known of it now: stored results, and for one being flown, how far it has got."""
        with self.lock:
            live = self.live.get(identifier)
            test = live["test"] if live else self._read(identifier)
            test = json.loads(json.dumps(test))
            if live:
                test["progress"] = self._progress(live)
            elif test["status"] == "running":
                # Its flights ended with the server that was flying them.
                test["status"] = "interrupted"
            for case in test["cases"]:
                if case.get("failure") in ("stopped", "diverged"):
                    path = self._case_file(identifier, case["index"])
                    try:
                        case["failed_stage"] = _interrupted_stage(path, path.stat().st_mtime_ns)
                    except (OSError, ValueError, KeyError):
                        pass  # The summary can still be shown without its trace.
                elif not case.get("outcome") and case.get("failed_stage"):
                    case["failed_stage"] = None
            return test

    def _progress(self, live):
        cases = live["test"]["cases"]
        done = [c for c in cases if c["status"] in ("done", "error")]
        flown = sum(c.get("sim_s", 0) for c in done)
        elapsed = time.monotonic() - live["began"]
        remaining = 0.0
        shares = []
        for case in cases:
            expected = case["expected_s"]
            if case["status"] in ("done", "error"):
                shares.append(1.0)
            elif case["status"] == "running":
                share = min(0.98, live["times"].get(case["index"], 0.0) / expected)
                shares.append(share)
                flown += share * expected
                remaining += expected * (1 - share)
            else:
                shares.append(0.0)
                remaining += expected
        queued = sum(1 for c in cases if c["status"] == "pending")
        running = sum(1 for c in cases if c["status"] == "running")
        # How long it still takes is said from this test's own pace; before there is one, nothing is said.
        left = remaining * elapsed / flown if live["pool"] and flown > 0 and elapsed > 1 else None
        return dict(share=sum(shares) / len(shares) if shares else 1.0, done=len(done), total=len(cases),
                    running=running, queued=queued, workers=self.workers,
                    eta_s=None if left is None else round(left, 1), elapsed_s=round(elapsed, 1),
                    stages={str(c["index"]): live["stages"].get(c["index"]) for c in cases if c["status"] == "running"})

    def case(self, identifier, index):
        if type(index) is not int or index < 0:
            raise KeyError(index)
        try:
            record = json.loads(self._case_file(identifier, index).read_text(encoding="utf-8"))
            if record.get("failure") in ("stopped", "diverged") and record.get("stages"):
                record["failed_stage"] = last_flight_stage(record["stages"])
            return record
        except (OSError, ValueError) as error:
            raise KeyError(index) from error

    def case_csv(self, identifier, index):
        record = self.case(identifier, index)
        units = {column[0]: column[3] for column in COLUMNS}
        out = io.StringIO()
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["stage", *(f"{name} [{units[name]}]" if units.get(name) else name for name in record["columns"])])
        stages = record["stages"]
        at = 0
        for row in record["rows"]:
            while at + 1 < len(stages) and row[0] >= stages[at + 1]["start_s"]:
                at += 1
            writer.writerow([stages[at]["id"] if stages else "", *("" if value is None else value for value in row)])
        return out.getvalue()

    def summary_csv(self, identifier):
        test = self.get(identifier)
        conditions = test.get("conditions", [])
        varied = list(dict.fromkeys(key for row in conditions for key in row["vary"])) if conditions else list(test["vary"])
        if any(procedure_ids(case["plan"]) != ("custom", "custom") for case in test["cases"]):
            for field in ("departure_procedure", "arrival_procedure"):
                if field not in varied:
                    varied.append(field)
        if len(conditions) > 1:
            for scope, fields in (("plan", PLAN_WORDS), ("wind", WIND_WORDS)):
                for field in fields:
                    key = field if scope == "plan" else "wind." + field
                    if key not in varied and len({row[scope].get(field, DEFAULT_PLAN.get(field)) for row in conditions}) > 1:
                        varied.append(key)
        metrics = []
        for case in test["cases"]:
            for key in case.get("metrics", {}):
                if key not in metrics:
                    metrics.append(key)
        out = io.StringIO()
        writer = csv.writer(out, lineterminator="\n")
        group_columns = ["condition_index", "condition_name"] if conditions else []
        route = test.get("route") or self.catalog()["test"]["route"]
        writer.writerow(["case", "label", *varied, "repeat", "wind_seed", "outcome", "failure", "failed_stage", *group_columns,
                         "origin", "destination", *metrics, "wind_change_count"])
        for case in test["cases"]:
            values = [case["wind"][key[5:]] if key.startswith("wind.") else case["plan"].get(key, DEFAULT_PLAN.get(key)) for key in varied]
            index = case.get("condition_index", 0)
            group = [index + 1, conditions[index]["name"]] if conditions else []
            figures = case.get("metrics", {})
            writer.writerow([case["index"] + 1, case["label"], *values, case["repeat"] + 1, case["wind"]["seed"],
                             case.get("outcome", case["status"]), case.get("failure") or "", case.get("failed_stage") or "",
                             *group, route["origin"], route["destination"], *("" if figures.get(key) is None else figures[key] for key in metrics),
                             case.get("wind_change_count", 0)])
        return out.getvalue()

    # --- making and flying -----------------------------------------------------------------------------------
    def create(self, body):
        """Check a test and store it. One for its data starts flying at once; one for the screen waits for the browser."""
        if not isinstance(body, dict):
            raise ValueError("시험 요청 형식을 확인하세요.")
        model = body.get("model")
        if model not in PROFILES:
            raise ValueError("KP-2 기체를 선택하세요.")
        mode = body.get("mode", "data")
        drive, aero = body.get("powertrain", "python"), body.get("aero_setup", "flight_trim")
        if mode not in ("data", "visual") or drive not in POWERTRAINS or aero not in AERO_SETUPS:
            raise ValueError("실행 방식과 동역학 설정을 확인하세요.")
        if drive == "kfds" and not self.catalog()["kfds_available"]:
            raise ValueError("설치된 전동계 모델을 선택하세요.")
        resolved = resolve_setup(model, body.get("setup"))
        recipe, _, receipt = resolved
        controller = None
        if body.get("controller") not in (None, "", "standard"):
            controller = self.controllers.get(body["controller"]) if self.controllers else None
            if controller is None or controller["model"] != model:
                raise ValueError("저장된 제어기를 확인하세요.")
        conditions, cases = _conditions(model, body)
        first = conditions[0]
        destinations = TEST_DESTINATIONS[model]
        destination = body.get("destination", destinations[0])
        if destination not in destinations:
            raise ValueError("이 기체에 등록된 시험 목적지를 선택하세요.")
        site = cached_site(vertiport_files(self.root, self.workspace), destination)
        for case in cases:
            case["expected_s"] = round(expected_flight_s(site, case["plan"], case["wind"]), 1)
        stamp = datetime.now()
        identifier = f"T{stamp:%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:4]}"
        name = str(body.get("name") or "").strip()[:80] or f"{PROFILES[model]['name']} 시험 {stamp:%m-%d %H:%M}"
        folder = self._path(identifier)
        folder.mkdir(parents=True, exist_ok=False)
        package = materialize(resolved, folder / "model_package")
        (folder / "site.json").write_text(json.dumps(site, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        test = dict(schema="aerodt.vdt_flight_test.v1", id=identifier, name=name, created_at=_now(), model=model, setup=recipe,
                    receipt=receipt, controller=dict(id=controller["id"], name=controller["name"]) if controller else None,
                    powertrain=drive, aero_setup=aero, mode=mode, conditions=conditions, plan=first["plan"], wind=first["wind"],
                    vary=first["vary"], repeats=first["repeats"], status="pending", cases=cases,
                    package=None if package == PACKAGE else "model_package", route=route_description(site))
        with self.lock:
            self._write(test)
        if mode == "data":
            self.run(identifier)
        else:
            # The viewer builds the decks before opening its socket. Send its site once, outside the polled summary.
            return dict(self.get(identifier), site=site)
        return self.get(identifier)

    def _job(self, test, case, controller):
        folder = self._path(test["id"])
        return dict(kind="case", job=case["index"], index=case["index"], root=str(self.root), workspace=str(self.workspace),
                    model=test["model"], receipt=test["receipt"], package=str(folder / test["package"]) if test["package"] else None,
                    plan=case["plan"], wind=case["wind"], controller=controller, powertrain=test["powertrain"],
                    aero_setup=test["aero_setup"], label=case["label"], changes=case["changes"], repeat=case["repeat"],
                    condition_index=case.get("condition_index", 0),
                    site_file=str(folder / "site.json") if "route" in test else None,
                    destination=test.get("route", {}).get("destination", DESTINATION_ID),
                    out=str(self._case_file(test["id"], case["index"])))

    def _controller(self, test):
        if not test["controller"]:
            return None
        record = self.controllers.get(test["controller"]["id"]) if self.controllers else None
        if record is None:
            raise ValueError("이 시험의 제어기가 지워졌습니다.")
        return dict(id=record["id"], name=record["name"], preset=record["preset"])

    def run(self, identifier):
        """Fly every case that has not been flown, in worker processes."""
        with self.lock:
            if identifier in self.live and self.live[identifier]["pool"]:
                return self.get(identifier)
            test = self._read(identifier)
            waiting = [case for case in test["cases"] if case["status"] != "done" or case.get("failure") == "stopped"]
            if not waiting:
                return self.get(identifier)
            controller = self._controller(test)
            live = dict(test=test, times={}, stages={}, began=time.monotonic(), pool=None)

            def progress(job, message):
                with self.lock:
                    index = job["index"]
                    test["cases"][index]["status"] = "running"
                    live["times"][index] = message["time_s"]
                    live["stages"][index] = message["stage"]

            def done(job, result, error):
                with self.lock:
                    if self.live.get(identifier) is not live:
                        return
                    case = test["cases"][job["index"]]
                    live["times"].pop(job["index"], None)
                    if error is not None:
                        case.update(status="pending" if error == "중단" else "error", outcome=None if error == "중단" else "failed",
                                    failure=None if error == "중단" else "error", failure_name=None if error == "중단" else error,
                                    failed_stage=None if error == "중단" else live["stages"].get(job["index"]))
                    else:
                        case.update(status="done", **result)
                    if test["status"] == "running":
                        self._write(test)

            pool = live["pool"] = WorkerPool(self.workers, progress, done, log=self.folder.parent / "worker_errors.log")
            for case in waiting:
                case.update(status="pending", outcome=None, failure=None, failure_name=None, failed_stage=None)
            test.update(status="running", started_at=_now())
            self._write(test)
            self.live[identifier] = live
            for case in waiting:
                pool.submit(self._job(test, case, controller))
        threading.Thread(target=self._finish, args=(identifier, live), daemon=True, name="vdt-flight-test").start()
        return self.get(identifier)

    def _finish(self, identifier, live):
        pool = live["pool"]
        pool.wait()
        stopped = pool.stopped.is_set()
        pool.close()
        with self.lock:
            test = live["test"]
            for case in test["cases"]:
                if case["status"] == "running":
                    case["status"] = "pending"
            test.update(status="stopped" if stopped else "done", finished_at=_now())
            try:
                self._write(test)
            except OSError:
                # The file still says "running", which is shown as interrupted, and the test can be flown again.
                logging.getLogger(__name__).exception("the end of flight test %s could not be written", identifier)
            finally:
                if self.live.get(identifier) is live:
                    del self.live[identifier]

    def stop(self, identifier):
        with self.lock:
            live = self.live.get(identifier)
            if live and live["pool"]:
                live["pool"].stop()
        return self.get(identifier)

    def delete(self, identifier):
        self.stop(identifier)
        for _ in range(40):
            with self.lock:
                if identifier not in self.live:
                    break
            time.sleep(0.05)
        shutil.rmtree(self._path(identifier), ignore_errors=True)

    def open_case(self, identifier, index):
        """One case of a test made for the screen, flown on the browser's connection and kept like any other."""
        from communication.web.flight_process import open_flight_process
        with self.lock:
            try:
                test = self._read(identifier)
            except KeyError as error:
                raise ValueError("시험 번호를 확인하세요.") from error
            if identifier in self.live and self.live[identifier]["pool"]:
                raise ValueError("이 시험은 데이터 계산 중입니다.")
            if type(index) is not int or not 0 <= index < len(test["cases"]):
                raise ValueError("시험 조건 번호를 확인하세요.")
            case = test["cases"][index]
            controller = self._controller(test)
        catalog = self.catalog()
        model = next(item for item in catalog["models"] if item["id"] == test["model"])
        # A test saved before route selection always flew to Yongsan, including KP-2C tests.
        site = (json.loads((self._path(identifier) / "site.json").read_text(encoding="utf-8"))
                if "route" in test else catalog["site"])
        package = self._path(identifier) / test["package"] if test["package"] else PACKAGE
        metadata = {
            "site": site["id"], "destination": site["route"]["destination"], "model": test["model"], "scenario": "v2v_profile", "family": "vdt",
            "test": identifier, "case": index, "wind": case["wind"]}
        flight = open_flight_process(_screen_flight, self.workspace, metadata, site, model, package,
                                     wind=case["wind"], plan=case["plan"], controller=controller,
                                     powertrain=test["powertrain"], aero_setup=test["aero_setup"],
                                     receipt=test["receipt"], kfds_available=catalog["kfds_available"])
        began = time.perf_counter()

        def keep(result):
            result.update(index=index, label=case["label"], plan=case["plan"], wind=case["wind"], changes=case["changes"],
                          repeat=case["repeat"], condition_index=case.get("condition_index", 0), model=test["model"],
                          destination=site["route"]["destination"], run_id=flight.logger.run_id)
            relabel_power_limit(result)
            with self.lock:
                stored = self._read(identifier)
                # Closing the screen races the request to compute the remaining cases. The worker now owns this record.
                if identifier in self.live or stored.get("started_at") != test.get("started_at"):
                    return
                self._case_file(identifier, index).write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
                stored["cases"][index].update(status="done", **case_summary(result, time.perf_counter() - began))
                flown = all(item["status"] == "done" for item in stored["cases"])
                stored.update(status="done" if flown else "pending", finished_at=_now() if flown else None)
                self._write(stored)

        return RecordedFlight(flight, keep)


def _screen_flight(workspace, metadata, site, model, package, **options):
    """The runner owns its log. The server keeps every sampled step and commits the case once."""
    from data.python.aerodt.data.run_logger import RunLogger

    log = RunLogger(workspace, "vehicle_twin_vdt", metadata)
    try:
        return make_flight(site, model, package, logger=log, **options)
    except Exception as error:
        log.finish("failed", str(error))
        raise
