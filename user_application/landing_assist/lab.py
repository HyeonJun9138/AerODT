"""The landing assist lab the web page talks to: runs the cabin display's approaches in the background,
trains and verifies models as jobs, and lists what has been trained.

Episodes are computed a frame at a time on a worker thread and kept (a few, most recent first) so the
display can start playing while the rest is still being made, and go back and forth in time. Jobs run
one at a time on their own thread and report progress; each training or verification is a run under
``data/workspace/logs/runs``.
"""
from __future__ import annotations

import itertools
import json
from pathlib import Path
import threading
import time
import traceback
from collections import OrderedDict

from data.python.aerodt.data.run_logger import RunLogger
from ai_pnp.domains.uam.landing_assist.objects import LABELS as CLASS_LABELS
from digital_twin.simulation.landing_assist.scenarios import CONDITION_CHOICES, SCENARIOS, build, scenario, with_conditions
from digital_twin.simulation.landing_assist.sensors import SensorRig
from digital_twin.simulation.landing_assist.site import default_site

from .episode import Episode
from .learning import ModelStore, find_trainer, train
from .verification import CHECKS, run_suite_parallel

KEEP_EPISODES = 4


class EpisodeRun:
    def __init__(self, identifier, built, episode, model_id, model_label):
        self.id, self.built, self.episode = identifier, built, episode
        self.model_id, self.model_label = model_id, model_label
        self.frames, self.error, self.done, self.stop = [], None, False, False
        self.lock = threading.Lock()

    def work(self):
        try:
            for frame in self.episode.frames(lambda: self.stop):
                with self.lock:
                    self.frames.append(frame)
        except Exception as error:  # the page shows that it failed; the server keeps going
            self.error = f"{type(error).__name__}: {error}"
            traceback.print_exc()
        finally:
            self.done = True


class Job:
    def __init__(self, identifier, kind, request):
        self.id, self.kind, self.request = identifier, kind, request
        self.state, self.stage, self.step, self.steps = "running", "start", 0, 1
        self.history, self.result, self.error, self.stop = [], None, None, False
        self.started = time.time()
        self.run_id = None

    def describe(self):
        return {"id": self.id, "kind": self.kind, "state": self.state, "stage": self.stage, "step": self.step,
                "steps": self.steps, "history": self.history[-200:], "result": self.result, "error": self.error,
                "elapsed_s": round(time.time() - self.started, 1), "run_id": self.run_id, "request": self.request}


class LandingAssistLab:
    def __init__(self, workspace, *, site=None, rig=None):
        self.workspace = workspace
        self.site = site or default_site()
        self.rig = rig or SensorRig.load()
        self.store = ModelStore(workspace / "models/landing_assist")
        self.episodes = OrderedDict()
        self.jobs = OrderedDict()
        self.counter = itertools.count(1)
        self.lock = threading.Lock()
        self.active_job = None

    # ---- what there is
    def catalog(self):
        return {
            "schema_version": 1,
            "site": self.site.describe(),
            "sensors": self.rig.describe(),
            "rate_hz": self.rig.rate_hz,
            "envelope_radius_m": self.rig.envelope_radius_m,
            "scenarios": [item.describe() for item in SCENARIOS],
            "conditions": CONDITION_CHOICES,
            "checks": [{"id": k, "label": v} for k, v in CHECKS],
            "models": [{"id": "rule", "label": "규칙", "kind": "rule"}] + self.models(),
            "grid": {"size": 64, "cell_m": 1., "origin_m": -32.},
            "object_classes": [{"id": k, "label": v} for k, v in CLASS_LABELS.items()],
        }

    def trainer(self):
        """Where the deck-wide networks would be trained: asked for by the training page, not at start-up
        (finding it starts an interpreter)."""
        python = find_trainer()
        return {"deep": bool(python), "environment": Path(python).parent.parent.name if python else None}

    def models(self):
        return self.store.list()

    def model_card(self, identifier):
        return self.store.card(identifier)

    def _models(self, identifier):
        pair = self.store.load(identifier)
        label = "규칙" if identifier in (None, "", "rule") else self.store.card(identifier)["label"]
        return pair, label

    # ---- episodes
    def start_episode(self, request):
        spec = with_conditions(scenario(str(request.get("scenario", "clear"))), request.get("conditions") or {})
        model_id = request.get("model") or "rule"
        pair, label = self._models(model_id)
        built = build(spec, self.site)
        episode = Episode(built, self.site, self.rig, pair, seed=int(request.get("seed", 0) or 0))
        identifier = f"ep{next(self.counter)}"
        run = EpisodeRun(identifier, built, episode, model_id, label)
        with self.lock:
            self.episodes[identifier] = run
            while len(self.episodes) > KEEP_EPISODES:
                _, old = self.episodes.popitem(last=False)
                old.stop = True
        threading.Thread(target=run.work, name=f"landing-assist-{identifier}", daemon=True).start()
        approach = built.approach
        return {
            "id": identifier, "scenario": spec.describe(), "model": {"id": model_id, "label": label, **pair.describe()},
            "rate_hz": self.rig.rate_hz, "total": episode.total, "duration_s": approach.duration_s,
            "times": {"decision_s": approach.decision_s, "descent_s": approach.descent_start_s,
                      "touchdown_s": approach.touchdown_s},
            "path": [list(p) for p in approach.path(1.)],
            "decision_height_m": approach.decision_height_m,
        }

    def frames(self, identifier, start=0, count=25):
        run = self.episodes.get(identifier)
        if run is None:
            raise KeyError(identifier)
        with run.lock:
            ready = len(run.frames)
            chosen = run.frames[start:start + count]
        return {"id": identifier, "ready": ready, "total": run.episode.total, "done": run.done,
                "error": run.error, "start": start, "frames": chosen}

    # ---- jobs
    def _start(self, kind, request, work):
        with self.lock:
            if self.active_job and self.active_job.state == "running":
                raise RuntimeError("다른 작업이 진행 중입니다. 끝난 뒤 다시 시작하세요.")
            job = Job(f"job{next(self.counter)}", kind, request)
            self.jobs[job.id] = job
            while len(self.jobs) > 12:
                self.jobs.popitem(last=False)
            self.active_job = job

        def progress(stage, step, steps, row):
            job.stage, job.step, job.steps = stage, step, steps
            if stage in ("cells", "objects", "bev", "flow") and step > 0:
                job.history.append({"stage": stage, **{k: v for k, v in row.items() if isinstance(v, (int, float))}})

        def runner():
            logger = None
            try:
                logger = RunLogger(self.workspace, f"landing_assist_{kind}", dict(request))
                job.run_id = logger.run_id
                job.result = work(job, progress, logger)
                job.state = "stopped" if job.stop else ("done" if job.result is not None else "stopped")
                if logger:
                    logger.finish("completed" if job.state == "done" else "stopped")
            except Exception as error:
                job.state, job.error = "failed", f"{type(error).__name__}: {error}"
                traceback.print_exc()
                if logger:
                    logger.finish("failed", job.error)

        threading.Thread(target=runner, name=f"landing-assist-{job.id}", daemon=True).start()
        return job.describe()

    def start_training(self, request):
        episodes = int(request.get("episodes", 48)); epochs = int(request.get("epochs", 20))
        seed = int(request.get("seed", 1)); deep = bool(request.get("deep", True))

        def work(job, progress, logger):
            return train(self.site, self.rig, self.store, episodes=episodes, epochs=epochs, seed=seed, progress=progress,
                         should_stop=lambda: job.stop, logger=logger, workspace=self.workspace, deep=deep)
        return self._start("training", {"episodes": episodes, "epochs": epochs, "seed": seed, "deep": deep}, work)

    def start_verification(self, request):
        chosen = [str(item) for item in (request.get("models") or ["rule"])][:3]

        def work(job, progress, logger):
            labels = {identifier: "규칙" if identifier == "rule" else self.store.card(identifier)["label"] for identifier in chosen}
            result = run_suite_parallel(self.workspace, labels, progress=progress, should_stop=lambda: job.stop)
            if result is not None:
                (logger.run_dir / "verification.json").write_text(json.dumps(result, ensure_ascii=False, indent=1),
                                                                  encoding="utf-8")
                logger.log("verified", "검증을 마쳤습니다", data={"summary": result["summary"]})
            return result
        return self._start("verification", {"models": chosen}, work)

    def job(self, identifier):
        job = self.jobs.get(identifier)
        if job is None:
            raise KeyError(identifier)
        return job.describe()

    def stop_job(self, identifier):
        job = self.jobs.get(identifier)
        if job is None:
            raise KeyError(identifier)
        job.stop = True
        return job.describe()

    def close(self):
        for run in self.episodes.values():
            run.stop = True
        for job in self.jobs.values():
            job.stop = True
