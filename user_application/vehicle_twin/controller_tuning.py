"""Controllers tuned to a model configuration, kept on this computer, and the search that makes them.

A controller here is a tuning of the KP-2 control law (its gains and two of its hold limits), the
same kind of thing as a package tuning preset. It is found for one model configuration (its AeroDB,
masses and drive data, named by the configuration's revision) by flying a fixed course
(tuning_course.py) in the chosen winds with many candidates and keeping the one that follows its
commands best without any part getting much worse than the untuned controller. The result is flown
once more along the whole test route before it is kept.
Stored under `<workspace>/vehicle_twin/controllers/<id>.json`; the file is what the download gives.
"""

from datetime import datetime, timezone
import json
from math import exp, log
from random import Random
import re
import threading
import time
import uuid

from digital_twin.model_library.vdt_configuration import materialize, resolve_setup
from digital_twin.model_library.vdt_kp2 import PACKAGE, PROFILES, TRANSITION_MODES, definition
from digital_twin.simulation.control.simple_flight.vdt_controller import LIMITS, Kp2Controller

from .flight_profile import check_plan
from .flights import GAINS, HOLDS
from .tuning_course import SEGMENTS, course_cost
from .wind_field import check_wind
from .worker_pool import WorkerPool, default_workers

SCHEMA = "aerodt.vdt_controller.v1"
IDENT = re.compile(r"C[0-9]{8}-[0-9]{6}-[0-9a-f]{4}")
# What the search may change, each as a share of the aircraft's own value: the control law's gains, and how hard
# a captured height and a hands-off hover position are held.
GAIN_WORDS = dict(attitude_radps="자세 응답", yaw_radps="요 응답", damping="감쇠", velocity_gain="속도 이득",
                  vertical_gain="수직 이득", altitude_hold_gain_per_s="고도 유지", position_hold_gain_per_s="위치 유지")
LOW, HIGH = 0.55, 1.8
EFFORTS = {
    "quick": dict(name="빠르게", name_en="Quick", generations=3, candidates=8, tip="후보 8개씩 3세대"),
    "standard": dict(name="표준", name_en="Standard", generations=5, candidates=12, tip="후보 12개씩 5세대"),
    "thorough": dict(name="정밀", name_en="Thorough", generations=8, candidates=16, tip="후보 16개씩 8세대"),
}
WIND_CHOICES = [
    dict(id="calm", name="무풍", name_en="Calm", wind=dict(speed_mps=0)),
    dict(id="steady6", name="일정풍 6 m/s", name_en="Steady 6 m/s", wind=dict(speed_mps=6, from_deg=30)),
    dict(id="turbulence6", name="난류 6 m/s", name_en="Turbulence 6 m/s", wind=dict(speed_mps=6, from_deg=30, kind="turbulence", intensity="moderate", seed=11)),
    dict(id="turbulence9", name="강한 난류 9 m/s", name_en="Severe turbulence 9 m/s", wind=dict(speed_mps=9, from_deg=300, kind="turbulence", intensity="severe", seed=23)),
    dict(id="gust9", name="돌풍 9 m/s", name_en="Gusts 9 m/s", wind=dict(speed_mps=9, from_deg=120, kind="gust")),
]
ASSUMED_EVALUATION_S = 7.0


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def tuning_options():
    named = lambda table: [dict(id=key, name=item["name"], name_en=item["name_en"], tip=item.get("tip", "")) for key, item in table.items()]
    return dict(segments=named(SEGMENTS), efforts=named(EFFORTS),
                winds=[dict(id=item["id"], name=item["name"], name_en=item["name_en"]) for item in WIND_CHOICES],
                parameters=[dict(id=key, name=GAIN_WORDS[key]) for key in (*GAINS, *HOLDS)],
                default=dict(segments=list(SEGMENTS), winds=["calm", "turbulence6"], effort="standard"))


def preset_of(model, factors):
    """The tuning a set of factors stands for, in the control law's own terms."""
    profile = PROFILES[model]
    return dict(gains={key: profile[key] * factors[key] for key in GAINS},
                limits={key: LIMITS[key] * factors[key] for key in HOLDS})


def check_preset(model, preset):
    """Refuse a tuning the control law would refuse, with its reason."""
    return Kp2Controller(definition(model), None, 0.0).check_tuning(preset)


class ControllerStore:
    def __init__(self, workspace):
        self.folder = workspace / "vehicle_twin" / "controllers"

    def _path(self, identifier):
        if not isinstance(identifier, str) or not IDENT.fullmatch(identifier):
            raise KeyError(identifier)
        return self.folder / (identifier + ".json")

    def get(self, identifier):
        try:
            return json.loads(self._path(identifier).read_text(encoding="utf-8"))
        except (OSError, ValueError, KeyError):
            return None

    def list(self, model=None, revision=None):
        """Stored controllers, newest first. With a revision, each says whether it was tuned to that configuration."""
        found = []
        if self.folder.is_dir():
            for path in sorted(self.folder.glob("C*.json"), reverse=True):
                record = self.get(path.stem)
                if record is None or (model and record["model"] != model):
                    continue
                found.append(dict(id=record["id"], name=record["name"], model=record["model"], created_at=record["created_at"],
                                  aero_name=record["aero_name"], setup_revision=record["setup_revision"],
                                  matches=revision is not None and record["setup_revision"] == revision,
                                  conditions=record.get("conditions"), score=record.get("score"), preset=record["preset"]))
        return found

    def save(self, record):
        self.folder.mkdir(parents=True, exist_ok=True)
        self._path(record["id"]).write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")
        return record

    def delete(self, identifier):
        self._path(identifier).unlink(missing_ok=True)

    def rename(self, identifier, name):
        record = self.get(identifier)
        name = str(name or "").strip()[:80]
        if record is None or not name:
            raise ValueError("제어기 이름을 확인하세요.")
        record["name"] = name
        return self.save(record)

    def import_file(self, body):
        """Take in a downloaded controller file. It is checked as the control law would check it and stored as new."""
        if not isinstance(body, dict) or body.get("schema") != SCHEMA or body.get("model") not in PROFILES:
            raise ValueError("AeroDT 제어기 파일이 아닙니다.")
        preset = body.get("preset")
        check_preset(body["model"], preset)
        stamp = datetime.now()
        record = dict(schema=SCHEMA, id=f"C{stamp:%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:4]}",
                      name=str(body.get("name") or "가져온 제어기").strip()[:80], model=body["model"],
                      setup_revision=str(body.get("setup_revision") or ""), aero_name=str(body.get("aero_name") or ""),
                      created_at=_now(), imported=True, conditions=body.get("conditions"), score=body.get("score"),
                      preset={key: preset[key] for key in ("gains", "limits", "profile", "handling") if preset.get(key)})
        return self.save(record)


class ControllerTuning:
    """The tunings under way and just finished. One at a time: each uses all the worker processes."""

    def __init__(self, root, workspace, store, workers=None):
        self.root, self.workspace, self.store = root, workspace, store
        self.workers = workers or default_workers()
        self.jobs = {}
        self.lock = threading.RLock()

    def get(self, identifier):
        with self.lock:
            job = self.jobs.get(identifier)
            if job is None:
                raise KeyError(identifier)
            public = {key: value for key, value in job.items() if not key.startswith("_")}
            if job["status"] == "running":
                done, total = job["evaluations_done"], job["evaluations"]
                spent = time.monotonic() - job["_began"]
                # Flights a second, from this tuning's own so far; before that, from what one flight usually takes.
                rate = done / spent if done >= 4 and spent > 1 else self.workers / ASSUMED_EVALUATION_S
                public.update(share=min(0.99, done / total), elapsed_s=round(spent, 1), eta_s=round((total - done) / rate + 8, 1))
            return public

    def stop(self, identifier):
        with self.lock:
            job = self.jobs.get(identifier)
            if job and job["status"] == "running":
                job["_stop"].set()
                if job.get("_pool"):
                    job["_pool"].stop()
        return self.get(identifier)

    def start(self, body):
        if not isinstance(body, dict) or body.get("model") not in PROFILES:
            raise ValueError("KP-2 기체를 선택하세요.")
        with self.lock:
            if any(job["status"] == "running" for job in self.jobs.values()):
                raise ValueError("진행 중인 튜닝이 끝난 뒤 시작하세요.")
        model = body["model"]
        segments = [key for key in SEGMENTS if key in (body.get("segments") or [])]
        winds = [item for item in WIND_CHOICES if item["id"] in (body.get("winds") or [])]
        effort = body.get("effort", "standard")
        if not segments or not winds or effort not in EFFORTS:
            raise ValueError("튜닝할 비행 구간, 바람 조건, 탐색 수준을 고르세요.")
        resolved = resolve_setup(model, body.get("setup"))
        recipe, _, receipt = resolved
        stamp = datetime.now()
        identifier = f"C{stamp:%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:4]}"
        folder = self.workspace / "vehicle_twin" / "tuning" / identifier
        folder.mkdir(parents=True, exist_ok=True)
        package = materialize(resolved, folder / "model_package")
        level = EFFORTS[effort]
        name = str(body.get("name") or "").strip()[:80] or f"{receipt['aero_name']} {stamp:%m-%d %H:%M}"
        job = dict(id=identifier, name=name, model=model, status="running", stage="baseline", stage_name="기본 제어기 측정",
                   segments=segments, winds=[item["id"] for item in winds], effort=effort, receipt=receipt,
                   generations=level["generations"], generation=0, history=[],
                   evaluations=(1 + level["generations"] * level["candidates"]) * len(winds) + 2, evaluations_done=0,
                   best=None, baseline=None, controller=None, message=None, started_at=_now(),
                   _began=time.monotonic(), _stop=threading.Event(), _pool=None)
        with self.lock:
            self.jobs[identifier] = job
        spec = dict(root=str(self.root), workspace=str(self.workspace), model=model,
                    package=None if package == PACKAGE else str(package), receipt=receipt, powertrain="python",
                    aero_setup=body.get("aero_setup", "flight_trim"))
        threading.Thread(target=self._run, args=(job, spec, recipe, winds, level), daemon=True, name="vdt-tuning").start()
        return self.get(identifier)

    # --- the search ------------------------------------------------------------------------------------------
    def _evaluate(self, job, spec, winds, candidates):
        """Fly every candidate in every wind. Answers, for each candidate, its results in the winds' order."""
        results = [[None] * len(winds) for _ in candidates]

        def done(task, result, error):
            results[task["candidate"]][task["wind_index"]] = result if error is None else dict(metrics={}, failed=error, sim_s=0)
            with self.lock:
                job["evaluations_done"] += 1

        pool = WorkerPool(self.workers, on_done=done, log=self.workspace / "vehicle_twin" / "worker_errors.log")
        with self.lock:
            job["_pool"] = pool
        for at, preset in enumerate(candidates):
            for wind_at, item in enumerate(winds):
                pool.submit(dict(spec, kind="evaluate", job=f"{at}:{wind_at}", candidate=at, wind_index=wind_at,
                                 wind=check_wind(item["wind"]), segments=job["segments"], preset=preset))
        pool.wait()
        pool.close()
        if job["_stop"].is_set():
            raise InterruptedError
        return results

    @staticmethod
    def _cost(results, baseline):
        costs = []
        for result, reference in zip(results, baseline):
            if result is None or result["failed"]:
                costs.append(50.0)
            else:
                costs.append(course_cost(result["metrics"], reference["metrics"]))
        return sum(costs) / len(costs)

    def _run(self, job, spec, recipe, winds, level):
        model, random = job["model"], Random(20261203)
        keys = (*GAINS, *HOLDS)
        try:
            untuned = baseline = self._evaluate(job, spec, winds, [None])[0]
            if any(result["failed"] for result in untuned):
                # The untuned controller does not fly this configuration. Candidates are then measured against
                # how it flies the package's own, and one that flies at all is already the better.
                baseline = self._evaluate(job, dict(spec, package=None, receipt=None), winds, [None])[0]
                with self.lock:
                    job["evaluations"] += len(winds)
                if any(result["failed"] for result in baseline):
                    raise ValueError("기본 구성으로도 평가 비행을 마치지 못했습니다.")
            first_cost = self._cost(untuned, baseline)
            best_factors, best_cost = {key: 1.0 for key in keys}, first_cost
            with self.lock:
                job.update(stage="search", stage_name="후보 탐색", untuned_flies=first_cost < 40,
                           baseline={item["id"]: result["metrics"] for item, result in zip(winds, untuned)})
            spread = 0.22
            for generation in range(level["generations"]):
                # Each candidate moves a few of the values and leaves the rest: near a good tuning most
                # all-at-once moves make something worse.
                tried = []
                for _ in range(level["candidates"]):
                    moved = [key for key in keys if random.random() < 0.4] or [random.choice(keys)]
                    factors = dict(best_factors)
                    for key in moved:
                        factors[key] = min(HIGH, max(LOW, exp(log(best_factors[key]) + spread * random.gauss(0, 1))))
                    tried.append(factors)
                results = self._evaluate(job, spec, winds, [preset_of(model, factors) for factors in tried])
                costs = [self._cost(result, baseline) for result in results]
                at = min(range(len(costs)), key=costs.__getitem__)
                if costs[at] < best_cost:
                    best_factors, best_cost = tried[at], costs[at]
                    with self.lock:
                        job["best"] = dict(cost=round(best_cost, 4), factors={k: round(v, 3) for k, v in best_factors.items()},
                                           by_wind={item["id"]: result["metrics"] for item, result in zip(winds, results[at])})
                else:
                    spread *= 0.7
                spread = max(0.05, spread * 0.85)
                with self.lock:
                    job["generation"] = generation + 1
                    job["history"].append(round(best_cost, 4))
            with self.lock:
                job.update(stage="verify", stage_name="검증 비행")
            preset = preset_of(model, best_factors)
            improved = best_cost < 0.99 * first_cost
            flown = self._verify(job, spec, preset) if improved else True
            with self.lock:
                job["evaluations_done"] = job["evaluations"]
            if not improved or not flown:
                with self.lock:
                    job.update(status="done", stage="done", stage_name="완료", finished_at=_now(),
                               message="기본 제어기보다 나은 후보 없음" if not improved else "검증 비행 실패, 기본 제어기 유지")
                return
            record = dict(schema=SCHEMA, id=job["id"], name=job["name"], model=model, setup_revision=job["receipt"]["revision"],
                          aero_name=job["receipt"]["aero_name"], created_at=_now(), setup=recipe,
                          conditions=dict(segments=job["segments"], winds=job["winds"], effort=job["effort"]),
                          score=dict(cost=round(best_cost, 4), improvement_pct=round(100 * (1 - best_cost / first_cost), 1),
                                     untuned_flies=first_cost < 40, history=job["history"],
                                     factors={k: round(v, 3) for k, v in best_factors.items()},
                                     baseline=job["baseline"], tuned=job["best"]["by_wind"]),
                          preset=preset)
            self.store.save(record)
            with self.lock:
                job.update(status="done", stage="done", stage_name="완료", controller=record["id"], finished_at=_now())
        except InterruptedError:
            with self.lock:
                job.update(status="stopped", stage="stopped", stage_name="중단", finished_at=_now())
        except Exception as error:  # the job carries its reason to the screen
            with self.lock:
                job.update(status="failed", stage="failed", stage_name="실패", message=str(error) or type(error).__name__, finished_at=_now())

    def _verify(self, job, spec, preset):
        """The tuned controller must fly the whole test route, in calm air and in the hardest wind it was tuned in."""
        folder = self.workspace / "vehicle_twin" / "tuning" / job["id"]
        plan = check_plan(PROFILES[job["model"]], TRANSITION_MODES, None)
        hardest = max((item for item in WIND_CHOICES if item["id"] in job["winds"]), key=lambda item: item["wind"]["speed_mps"])
        outcomes = []

        def done(task, result, error):
            outcomes.append(error is None and result["outcome"] == "passed")
            with self.lock:
                job["evaluations_done"] += 1

        pool = WorkerPool(2, on_done=done, log=self.workspace / "vehicle_twin" / "worker_errors.log")
        with self.lock:
            job["_pool"] = pool
        controller = dict(id=job["id"], name=job["name"], preset=preset)
        for index, wind in enumerate({json.dumps(w, sort_keys=True): w for w in (dict(speed_mps=0), hardest["wind"])}.values()):
            pool.submit(dict(spec, kind="case", job=index, index=index, plan=plan, wind=check_wind(wind), controller=controller,
                             out=str(folder / f"verify_{index}.json")))
        pool.wait()
        pool.close()
        if job["_stop"].is_set():
            raise InterruptedError
        return bool(outcomes) and all(outcomes)
