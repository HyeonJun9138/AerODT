"""The verification set: every named scenario flown with each model, checked against the truth.

Checks (ADR 20261123_uam_landing_assist):
1. detect — a hazard in the final approach area is reported before the decision height, and one that
   comes in later within 2.5 s;
2. false_alarm — "obstacle on the pad" while the pad is clear for under 2% of the time it was watched;
3. unknown — never "clear" while less than 95% of the touchdown area has been seen recently;
4. position — objects found within 1.0 m (plus a tenth of their length) of where they are, on average, when near;
5. latency — the data age shown is never less than the true delay;
6. decision — the advice at the decision height matches the pad as it really is (to hold over an empty pad
   that could not be confirmed counts as right, and is marked).
"""
from __future__ import annotations

import numpy as np

from engine.simulation.landing_assist.scenarios import SCENARIOS, build

from .episode import Episode

CHECKS = (
    ("detect", "위험 감지"), ("false_alarm", "거짓 경보"), ("unknown", "확인 안 된 곳"),
    ("position", "위치"), ("latency", "지연 표시"), ("decision", "결심"),
)


def evaluate(episode, should_stop=None, keep_frames=False):
    """One approach checked against the truth (in C++: src/verification.cpp). With ``keep_frames`` the frames too."""
    return episode.flight().evaluate(should_stop, keep_frames)


def run_part(site, rig, store, pairs):
    """Rows for some (scenario id, model id) pairs: what one worker process of the parallel set does."""
    by_id = {spec.id: spec for spec in SCENARIOS}
    stacks, rows = {}, []
    for scenario_id, model_id in pairs:
        if model_id not in stacks:
            stacks[model_id] = store.load(model_id)
        spec = by_id[scenario_id]
        outcome = evaluate(Episode(build(spec, site), site, rig, stacks[model_id], seed=spec.seed))
        rows.append({"scenario": spec.id, "scenario_label": spec.label, "model": model_id, **outcome})
    return rows


def summarise(rows, labels, order=None):
    """The set's rows in scenario order with each model's label, and a summary per model."""
    order = order or {spec.id: k for k, spec in enumerate(SCENARIOS)}
    models = list(labels)
    rows = sorted(rows, key=lambda row: (order[row["scenario"]], models.index(row["model"])))
    for row in rows:
        row["model_label"] = labels[row["model"]]
    summary = {}
    for model_id, label in labels.items():
        mine = [row for row in rows if row["model"] == model_id]
        per_check = {}
        for check, _ in CHECKS:
            values = [row["checks"][check]["passed"] for row in mine]
            per_check[check] = {"passed": sum(v is True for v in values), "failed": sum(v is False for v in values),
                                "skipped": sum(v is None for v in values)}
        summary[model_id] = {"label": label, "checks": per_check,
                             "episodes_passed": sum(row["passed"] for row in mine), "episodes": len(mine),
                             "cell_f1": float(np.mean([row["cells"]["f1"] for row in mine])) if mine else 0.}
    return {"checks": [{"id": k, "label": v} for k, v in CHECKS], "rows": rows, "summary": summary}


def run_suite_parallel(workspace, labels, *, progress=None, should_stop=lambda: False):
    """Every named scenario with each model in ``labels`` (id -> label), several processes at once."""
    import json
    import tempfile
    from pathlib import Path

    from .learning import _spawn, _wait, workers_for
    pairs = [f"{spec.id}:{model_id}" for spec in SCENARIOS for model_id in labels]
    count = workers_for(len(pairs))
    with tempfile.TemporaryDirectory() as folder:
        outputs = [Path(folder) / f"part_{k}.json" for k in range(count)]
        processes = [_spawn(["--workspace", str(workspace), "verify-part", "--out", str(outputs[k]), "--pairs", *pairs[k::count]])
                     for k in range(count)]
        last = [-1]

        def tick():
            done = sum(len(pairs[k::count]) for k, p in enumerate(processes) if p.poll() is not None)
            if progress and done != last[0]:
                last[0] = done
                progress("verify", done, len(pairs), {})
        if not _wait(processes, should_stop, tick):
            return None
        rows = [row for path in outputs for row in json.loads(path.read_text(encoding="utf-8"))]
    return summarise(rows, labels)
