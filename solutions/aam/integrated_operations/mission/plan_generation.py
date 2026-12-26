"""User/Application: turning the multi-flight setup into a day of flights. Calculated in C++, namespace
aerodt::solutions::aam::mission: timetable_request.hpp (what is asked for), leg_timings.hpp (how long each leg takes) and
timetable_generation.hpp (demand, routes, dispatch, file).

Here is who runs it. It runs on a thread and reports how far along it is, because a day takes long enough that a screen with
nothing on it would look broken. One day is built at a time: the twin flies one day, so there is nothing to be gained by
building two.
"""
import inspect
import logging
import re
import threading
import time
from copy import deepcopy
from functools import partial
from uuid import uuid4

from foundation.native import load
from models import aam_fleet
from models.uam_energy import energy_table

from .turnaround_planning import checked_profile, timed_aircraft

SCHEMA_VERSION = 1

_native = load("plan_generation")
# Progress through the timetable: (name, label, percent at its end). Dispatch includes stand, slot and energy
# checks. Review and application also reserve time for building the first legs.
PHASES = _native.PHASES
# Every step a run goes through, in order, including the ones after the file
# is written - setting the day out on the decks, rehearsing each aircraft's
# first leg, handing the day to the twin. The status names them all so a screen
# can show the whole process, what has been done, what is being done now and
# how long each part took, rather than one bar and one sentence.
STAGES = (
    ("demand", "수요 생성"), ("routes", "항로 계산"), ("dispatch", "기체 배정"), ("file", "계획 정리"),
    ("initialize", "첫 비행 경로 확인"), ("forecast", "도착 시각 예측"), ("publish", "시뮬레이션 적용"),
)
STAGE_LABEL = dict(STAGES)
_COUNT = re.compile(r"(\d+)\s*/\s*(\d+)")


# A schedule made ready during its review is put on the decks inside the request
# that asks for it; past this the request answers "still going" and is polled.
QUICK_APPLY_WAIT_S = 5.0


class PreparationStale(Exception):
    """A day made ready beforehand no longer fits the rules it would fly. Build it again."""


class GenerationError(ValueError):
    """A request that cannot be built, naming the field that stopped it."""

    def __init__(self, message, field=""):
        super().__init__(message)
        self.field = field


def _fleet_rows(request, stands, layouts=None):
    """The request's per-deck aircraft counts as individual aircraft on stands."""
    return _native.fleet_rows(request, stands, layouts, aam_fleet.fleet_catalog)


def validate_request(raw):
    """The request as the generator needs it, or `GenerationError` naming why not."""
    return _native.validate_request(raw)


def build_timings(pairs, records, network, profile, *, on_step=None, all_options=False,
                  planning=None, survey=None):
    """One flight plan per ordered pair, as the seconds each leg takes: `(timings, notes, blocked_pairs)`."""
    return _native.build_timings(pairs, records, network, checked_profile(profile), on_step=on_step, all_options=all_options,
                                 planning=planning, survey=survey, aircraft=timed_aircraft())


def _empty_reason(summary):
    return _native.empty_reason(summary)


def generate(request, *, vertiports, network, profile=None, on_progress=None, fleet_override=None,
             capacity_cache=None, preview=False, survey_factory=None):
    """The whole run: demand, routes, dispatch, file.

    `on_progress(percent, phase, message)` is called as it goes. Returns the
    scheduler's answer with the CSV text and a summary beside it.
    """
    return _native.generate(request, vertiports=vertiports, network=network, aircraft=timed_aircraft(),
                            profile=checked_profile(profile), catalog=aam_fleet.fleet_catalog, packs=energy_table(),
                            on_progress=on_progress, fleet_override=fleet_override, capacity_cache=capacity_cache,
                            preview=preview, survey_factory=survey_factory)


class PlanGenerator:
    """One run at a time, on a thread, with something to show while it runs."""

    def __init__(self, *, vertiports, network, profile=None, apply=None, basis=None, clock=time.monotonic,
                 prepare=None, publish=None, survey_factory=None):
        self._survey_factory = survey_factory
        self._vertiports, self._network = vertiports, network
        self._profile, self._apply, self._basis, self._clock = profile, apply, basis, clock
        # `prepare` builds the day a review describes without putting it on the
        # decks and `publish` puts it there. With both, a review ends with the
        # simulation already made ready, and applying it is a swap, not a wait.
        self._prepare, self._publish_prepared = (prepare, publish) if prepare and publish else (None, None)
        self._lock = threading.Lock()
        self._thread = None
        self._jobs = {}
        self._reviews = {}
        self._capacity_cache = {}
        self._csv = ""
        self._state = {"state": "idle", "percent": 0, "phase": "", "message": "",
                       "summary": None, "error": "", "field": "", "applied": None}

    def status(self, job_id=None):
        with self._lock:
            if job_id is not None and job_id != self._state.get("job_id"):
                if job_id in self._jobs:
                    return self._jobs[job_id]
                return next((draft["completed"] for draft in self._reviews.values()
                             if draft.get("completed", {}).get("job_id") == job_id), None)
            return self._status_locked()

    def _status_locked(self):
        result = dict(self._state)
        if "started_at" in result:
            end = result.get("finished_at", self._clock())
            result["elapsed_s"] = max(0, end - result["started_at"])
            result["phase_elapsed_s"] = max(0, end - self._phase_started)
            durations = dict(self._phase_seconds)
            durations[result["phase"]] = durations.get(result["phase"], 0) + result["phase_elapsed_s"]
            result["phase_seconds"] = durations
            result["stages"] = self._stages(result, durations)
        return result

    def _stages(self, state, durations):
        """The whole process as a list: done, running or still to come."""
        current, finished = state.get("phase"), state.get("state") in ("done", "error")
        steps = STAGES
        if state.get("operation") == "capacity":
            steps = STAGES[:3]
        elif state.get("operation") == "review":
            steps = STAGES[:len(PHASES) + (2 if state.get("prepares") else 0)]
        elif state.get("operation") == "apply":
            steps = STAGES[-1:] if state.get("prepared") else STAGES[len(PHASES):]
        ids = [name for name, _label in steps]
        at = ids.index(current) if current in ids else (len(ids) if state.get("state") == "done" else -1)
        stages = []
        for index, (name, label) in enumerate(steps):
            if finished and state.get("state") == "done":
                stage_state = "done"
            elif index < at:
                stage_state = "done"
            elif index == at:
                stage_state = "error" if state.get("state") == "error" else "running"
            else:
                stage_state = "pending"
            entry = {"id": name, "label": label, "state": stage_state,
                     "seconds": round(durations.get(name, 0.0), 1) if name in durations else None}
            if stage_state == "running" and state.get("count"):
                entry["count"] = dict(state["count"])
            stages.append(entry)
        return stages

    @property
    def running(self):
        with self._lock:
            return self._state["state"] == "running"

    def close(self):
        """Release unpublished engines before the owning workspace goes away."""
        if self._thread is not None:
            self._thread.join()
        with self._lock:
            drafts = list(self._reviews.values())
            self._reviews.clear()
        self._close_prepared(drafts)

    def start(self, raw):
        """Validate and begin. Raises `GenerationError` if the request is not one."""
        request = deepcopy(validate_request(raw))
        review_only = raw.get("review_only", False)
        preview = raw.get("capacity_only", False)
        if type(preview) is not bool or (preview and (request["demand_mode"] != "capacity" or not review_only)):
            raise GenerationError("수송력 계산은 수송력 기준의 검토 요청에서만 지원합니다", "capacity_only")
        if not isinstance(review_only, bool):
            raise GenerationError("review_only는 참 또는 거짓이어야 합니다", "review_only")
        with self._lock:
            if preview:
                return self._begin("capacity", self._run, (request, True, True))
            return self._begin("review" if review_only else "generate", self._run, (request, review_only),
                               prepares=review_only and self._prepare is not None)

    def _begin(self, operation, target, args, review_id=None, **flags):
        """Start and acknowledge one identified job under the caller's lock."""
        if self._state["state"] == "running":
            raise GenerationError("다른 비행계획 작업이 진행 중입니다", "state")
        if prior := self._state.get("job_id"):
            self._jobs[prior] = self._status_locked()
            if len(self._jobs) > 16:
                del self._jobs[next(iter(self._jobs))]
        phase = ("publish" if flags.get("prepared") else "initialize") if operation == "apply" else "demand"
        self._phase_started = self._clock()
        self._phase_seconds = {}
        self._state = {"job_id": uuid4().hex, "operation": operation, "review_id": review_id,
                       "state": "running", "percent": 0, "phase": phase, "message": STAGE_LABEL[phase],
                       "summary": None, "error": "", "field": "", "applied": None,
                       "started_at": self._phase_started, **flags}
        self._thread = threading.Thread(target=target, args=args, daemon=True, name="plan-generation")
        self._thread.start()
        return self._status_locked()

    def review(self, review_id):
        with self._lock:
            draft = self._reviews.get(review_id)
            if draft is None:
                return None
            result = {**draft["review"], "applied": draft.get("completed", {}).get("applied"),
                      "prepared": draft.get("prepared") is not None}
        return deepcopy(result)

    def apply_review(self, review_id):
        with self._lock:
            draft = self._reviews.get(review_id)
            if draft is None:
                return None
            if draft.get("completed") is not None:
                return draft["completed"]
            if self._state.get("review_id") == review_id and self._state["state"] == "running":
                return self._status_locked()
            if not self._apply or not draft["summary"]["flights"]:
                raise GenerationError("적용할 수 있는 편성 항공편이 없습니다", "review")
            prepared = draft.get("prepared") is not None
            state = self._begin("apply", self._publish, (draft, draft["request"], review_id), review_id,
                                prepared=prepared)
            thread = self._thread
        if not prepared:
            return state
        # Nothing is computed for a day that is already built, so the answer to
        # this request is the applied day itself rather than a job to poll.
        thread.join(QUICK_APPLY_WAIT_S)
        return self.status(state["job_id"]) or state

    def _close_prepared(self, drafts):
        """Give back the days built for these reviews. Call without the lock."""
        for draft in drafts:
            prepared = draft.pop("prepared", None)
            if prepared is not None:
                try:
                    prepared.close()
                except Exception:  # noqa: BLE001 - a day that will not close is still discarded
                    pass

    def _prepare_review(self, draft, basis):
        """Build the day this review describes, so that applying it is a swap.

        None where the build has to wait for the apply: there is nothing to
        build with, or the shared day is in use and a second day may not be
        built beside it. Neither is a fault of the schedule, so the review
        stands and applying it says what stops the day, if anything still does.
        """
        if self._prepare is None or not draft["summary"]["flights"]:
            return None
        verify = partial(self._verify_basis, basis) if self._basis else None
        try:
            return self._prepare(draft["csv"], draft["summary"], on_progress=self._preparation,
                                 request={key: value for key, value in draft["request"].items()
                                          if key != "review_only"},
                                 verify_review=verify)
        except GenerationError:
            raise
        except Exception:  # noqa: BLE001
            logging.getLogger(__name__).exception("the day of a reviewed schedule could not be built in advance")
            return None

    def _set_progress(self, percent, phase, message):
        with self._lock:
            if self._state["state"] != "running":
                return
            if phase != self._state["phase"]:
                now = self._clock()
                previous = self._state["phase"]
                self._phase_seconds[previous] = self._phase_seconds.get(previous, 0) + max(0, now - self._phase_started)
                self._phase_started = now
                self._state.pop("count", None)
            # "24/306" in a message is how far along the stage is: kept as
            # numbers, so a screen can draw it rather than re-read the sentence.
            found = _COUNT.search(message or "")
            if found:
                self._state["count"] = {"done": int(found.group(1)), "total": int(found.group(2))}
            self._state.update(percent=max(self._state["percent"], min(99, percent)), phase=phase, message=message)

    def _progress(self, percent, phase, message):
        follows = (self._state.get("prepares") if self._state.get("operation") == "review" else self._apply)
        self._set_progress(percent * .7 if follows else percent, phase, message)

    def _preparation(self, phase, completed=0, total=0):
        fraction = max(0, min(1, completed / total)) if total else 0
        if phase == "forecast":
            self._set_progress(97 + 2 * fraction, phase,
                f"착륙장에 접근할 시각을 계산하고 있습니다. {completed}/{total}개")
        elif phase == "publish":
            self._set_progress(99, phase, "시뮬레이션에 적용하는 중입니다")
        else:
            # The session signals it started with (0, 1), before the fleet is known.
            label = "비행 경로를 준비하고 있습니다."
            if total and (completed or total > 1):
                label = f"기체별 첫 비행 경로를 확인하고 있습니다. {completed}/{total}대"
            self._set_progress(70 + 27 * fraction, "initialize", label)

    def _verify_basis(self, basis):
        if self._basis and self._basis() != basis:
            raise GenerationError("버티포트, 항로 또는 운항 설정이 바뀌었습니다. 시간표를 다시 생성하세요", "environment")

    def _matching_day(self, request, basis):
        """Only the last unpublished review can still own a prepared day.

        A seed is drawn before the comparison. Without an infrastructure
        revision even identical inputs may describe different routes.
        """
        if basis is None or self._prepare is None:
            return None
        with self._lock:
            latest = next(reversed(self._reviews.values()), None)
            if (latest and latest.get("prepared") is not None and latest.get("completed") is None
                    and latest["basis"] == basis and latest["request"] == request):
                return latest
        return None

    def _run(self, request, review_only, preview=False):
        try:
            basis = deepcopy(self._basis()) if review_only and self._basis else None
            previous = None if preview else self._matching_day(request, basis)
            fields = ("csv", "summary", "notes", "review")
            if previous is not None:
                # Preserve independent review ids and reports. The simulator
                # itself is moved only after the second basis check succeeds.
                built = deepcopy({key: previous[key] for key in fields})
            else:
                options = (dict(capacity_cache=self._capacity_cache, preview=preview)
                           if request["demand_mode"] == "capacity" else {})
                if self._survey_factory:
                    options["survey_factory"] = self._survey_factory
                built = generate(request, vertiports=self._vertiports, network=self._network,
                                 profile=self._profile() if callable(self._profile) else self._profile,
                                 on_progress=self._progress, **options)
            if preview:
                self._verify_basis(basis)
                with self._lock:
                    self._state.update(state="done", percent=100, finished_at=self._clock(),
                                       message="수송력 계산 완료", summary=built["summary"])
                return
            if review_only:
                self._verify_basis(basis)
                draft = {key: built[key] for key in fields}
                draft.update(request=request, basis=basis)
                with self._lock:
                    self._state["summary"] = built["summary"]
                prepared = self._prepare_review(draft, basis) if previous is None else None
                with self._lock:
                    if previous is not None:
                        prepared = previous.pop("prepared")
                    review_id = self._state["job_id"]
                    # One day is held ready at a time: the newest review's.
                    superseded = list(self._reviews.values()) if prepared is not None else []
                    if prepared is not None:
                        draft["prepared"] = prepared
                    self._reviews[review_id] = draft
                    if len(self._reviews) > 6:
                        superseded.append(self._reviews.pop(next(iter(self._reviews))))
                    self._csv = built["csv"]
                    self._state.update(state="done", percent=100, finished_at=self._clock(), review_id=review_id,
                                       prepares=prepared is not None, prepared=prepared is not None,
                                       message="시뮬레이션 준비 완료" if prepared is not None else "시간표 준비 완료",
                                       summary=built["summary"], notes=built["notes"][:20])
                self._close_prepared(superseded)
                return
        except GenerationError as error:
            with self._lock:
                self._state.update(finished_at=self._clock(), state="error", error=str(error), field=error.field, percent=0)
            return
        except Exception as error:  # noqa: BLE001 - a failed run must report, never vanish
            logging.getLogger(__name__).exception("the generation of a schedule failed")
            with self._lock:
                self._state.update(finished_at=self._clock(), state="error", error=str(error) or error.__class__.__name__,
                                   field="", percent=0)
            return
        # The file exists before anybody is told the run is done, so a client
        # that reads the status and asks for it cannot miss it.
        with self._lock:
            self._csv = built["csv"]
        if not built["summary"]["flights"]:
            summary = built["summary"]
            field, detail = _empty_reason(summary)
            with self._lock:
                self._state.update(finished_at=self._clock(), state="error", field=field,
                    error=f"배정 가능한 비행이 0편입니다: {detail}", summary=summary,
                    notes=built["notes"][:20])
            return
        self._publish(built, request)

    def _publish_ready(self, built, verify):
        """Put the day built during the review on the decks. None if it must be built again."""
        with self._lock:
            prepared = built.pop("prepared", None)
        if prepared is None or self._publish_prepared is None:
            self._close_prepared([{"prepared": prepared}])
            return None
        with self._lock:
            self._state["summary"] = built["summary"]
        try:
            return self._publish_prepared(prepared, **({"verify_review": verify} if verify else {}))
        except PreparationStale:
            self._close_prepared([{"prepared": prepared}])
            return None
        except Exception:
            # Refused, not broken (the shared day is in use): the built day is
            # still good for the next try.
            with self._lock:
                built["prepared"] = prepared
            raise

    def _publish(self, built, request, review_id=None):
        applied = None
        if self._apply is not None:
            try:
                verify = partial(self._verify_basis, built["basis"]) if review_id and self._basis else None
                if verify:
                    verify()
                if review_id:
                    applied = self._publish_ready(built, verify)
                if applied is not None:
                    self._finish(built, applied, review_id)
                    return
                with self._lock:
                    # From here the day is built in this job, stage by stage.
                    self._state["prepared"] = False
                self._preparation("initialize")
                with self._lock:
                    self._state["summary"] = built["summary"]
                # Opt in without retrying a callback that may already have side effects.
                try:
                    parameters = tuple(inspect.signature(self._apply).parameters.values())
                    accepts_progress = any(p.name == "on_progress" and p.kind != p.POSITIONAL_ONLY
                        or p.kind == p.VAR_KEYWORD for p in parameters)
                except (TypeError, ValueError):
                    accepts_progress, parameters = False, ()
                kwargs = {"on_progress": self._preparation} if accepts_progress else {}
                if any(p.name == "request" and p.kind != p.POSITIONAL_ONLY
                       or p.kind == p.VAR_KEYWORD for p in parameters):
                    kwargs["request"] = {key: value for key, value in request.items() if key != "review_only"}
                if verify and any(p.name == "verify_review" or p.kind == p.VAR_KEYWORD for p in parameters):
                    kwargs["verify_review"] = verify
                applied = self._apply(built["csv"], built["summary"], **kwargs)
            except Exception as error:  # noqa: BLE001
                logging.getLogger(__name__).exception("a schedule could not be applied")
                with self._lock:
                    self._state.update(finished_at=self._clock(), state="error", error=f"비행계획을 적용하지 못했습니다: {error}",
                                       field=getattr(error, "field", ""), summary=built["summary"])
                return
        self._finish(built, applied, review_id)

    def _finish(self, built, applied, review_id=None):
        self._set_progress(99, "done", "")
        with self._lock:
            self._state.update(finished_at=self._clock(), state="done", percent=100, phase="done",
                               message="비행계획을 적용했습니다" if applied else "비행계획을 만들었습니다",
                               summary=built["summary"], applied=applied,
                               notes=built["notes"][:20])
            if review_id:
                built["completed"] = self._status_locked()

    def csv(self, review_id=None):
        with self._lock:
            if review_id is None:
                return self._csv
            draft = self._reviews.get(review_id)
            return draft["csv"] if draft is not None else None
