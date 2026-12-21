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

import math

import numpy as np

from digital_twin.simulation.landing_assist.scenarios import SCENARIOS, build

from .episode import FRESH, Episode

CHECKS = (
    ("detect", "위험 감지"), ("false_alarm", "거짓 경보"), ("unknown", "확인 안 된 곳"),
    ("position", "위치"), ("latency", "지연 표시"), ("decision", "결심"),
)
DETECT_DELAY_S = 2.5
FALSE_ALARM_SHARE = .02
POSITION_M = 1.
GRACE_S = 2.5


def evaluate(episode, should_stop=lambda: False, keep_frames=False):
    approach = episode.built.approach
    rate = episode.rate_hz
    decision_t = approach.descent_start_s - 1 / rate
    rows, kept = [], []
    tp = fp = fn = tn = 0
    errors, misses = [], 0
    latency_ok, max_age = True, 0.
    for frame in episode.frames(should_stop):
        g, truth = frame["guidance"], frame["truth"]
        rows.append((frame["t"], g["status"], g["coverage"], g["advice"], truth["pad_occupied"], g["phase"]))
        # Cells on the map's own structures are the map, not findings: neither side is counted there.
        fresh = (frame["state"] == FRESH) & ~frame["known"]
        predicted = (frame["probability"] >= 128) & fresh
        occupied = truth["occupied"] & fresh
        tp += int(np.sum(predicted & occupied)); fp += int(np.sum(predicted & ~occupied))
        fn += int(np.sum(~predicted & occupied)); tn += int(np.sum(~predicted & ~occupied & fresh))
        for sensor in frame["sensors"]:
            if sensor["onboard"] and sensor["age_s"] is not None:
                max_age = max(max_age, sensor["age_s"])
                if sensor["age_s"] < sensor["latency_s"] - 1e-6:
                    latency_ok = False
        if g["phase"] in ("decision", "descent"):
            found = [item for item in frame["objects"] if not item["known"]]
            for item in truth["objects"]:
                if item["known"] or not item["on_deck"] or math.hypot(item["x"], item["y"]) > 30:
                    continue
                if not found:
                    misses += 1; continue
                d = min(math.hypot(o["x"] - item["x"], o["y"] - item["y"]) for o in found)
                # A large object is seen from one side first: its error is judged against its size.
                allowed = POSITION_M + .1 * item["length_m"]
                if d <= 3. * allowed:
                    errors.append(d / allowed)
                else:
                    misses += 1
        if keep_frames:
            kept.append(frame)
    if not rows:
        return None
    t = np.array([row[0] for row in rows]); status = np.array([row[1] for row in rows])
    coverage = np.array([row[2] for row in rows]); advice = np.array([row[3] for row in rows])
    truth = np.array([row[4] for row in rows])
    at_decision = int(np.searchsorted(t, decision_t, side="right") - 1)
    at_decision = min(max(at_decision, 0), len(rows) - 1)
    checks = {}

    # 1. detect
    occupied_frames = np.flatnonzero(truth)
    if occupied_frames.size == 0:
        checks["detect"] = {"passed": None, "value": "해당 없음"}
    else:
        notes, passed = [], True
        if truth[at_decision]:
            ok = status[at_decision] == "occupied"
            passed &= bool(ok)
            hit = np.flatnonzero((status == "occupied") & truth & (t <= t[at_decision]))
            notes.append(f"결심 {t[at_decision] - t[hit[0]]:.0f}초 전 감지" if ok and hit.size else "결심 때 놓침")
        rises = [k for k in range(1, len(rows)) if truth[k] and not truth[k - 1] and t[k] > t[at_decision]]
        for k in rises:
            later = np.flatnonzero((status == "occupied") & (t >= t[k]))
            delay = t[later[0]] - t[k] if later.size else math.inf
            passed &= bool(delay <= DETECT_DELAY_S)
            notes.append(f"진입 {delay:.1f}초 뒤 감지" if math.isfinite(delay) else "진입 놓침")
        if not notes:
            notes.append("결심 전 빠져나감")
        checks["detect"] = {"passed": bool(passed), "value": " · ".join(notes)}

    # 2. false alarm: from when the pad was first seen whole, with a grace after a real hazard leaves.
    watched = np.flatnonzero(coverage >= .95)
    if watched.size:
        start = watched[0]
        recent = np.zeros(len(rows), bool)
        for k in np.flatnonzero(truth):
            recent |= (t >= t[k]) & (t <= t[k] + GRACE_S)
        window = np.arange(start, len(rows))
        false = (status[window] == "occupied") & ~truth[window] & ~recent[window]
        share = float(false.mean()) if window.size else 0.
        checks["false_alarm"] = {"passed": share < FALSE_ALARM_SHARE, "value": f"{share * 100:.1f}%",
                                 "share": share, "frames": int(false.sum())}
    else:
        checks["false_alarm"] = {"passed": None, "value": "패드를 다 보지 못함"}

    # 3. unknown
    wrong = int(np.sum((status == "clear") & (coverage < .95)))
    missed = int(np.sum((status == "clear") & truth))
    checks["unknown"] = {"passed": wrong == 0, "value": f"{wrong}회", "clear_while_occupied": missed}

    # 4. position
    if errors or misses:
        mean = float(np.mean(errors)) if errors else math.inf
        matched = len(errors) / max(len(errors) + misses, 1)
        checks["position"] = {"passed": bool(mean <= 1. and matched >= .8),
                              "value": f"허용의 {mean * 100:.0f}%, 찾음 {matched * 100:.0f}%" if errors else "찾지 못함",
                              "mean_share": mean if errors else None, "matched": matched}
    else:
        checks["position"] = {"passed": None, "value": "해당 없음"}

    # 5. latency
    checks["latency"] = {"passed": latency_ok, "value": f"최대 {max_age:.1f}초"}

    # 6. decision: to go round when something is there, to land when nothing is; and where the pad could not
    # be confirmed either way, to hold is the right answer for an empty pad (never for an occupied one).
    expected = "go_around" if truth[at_decision] else "land"
    held_back = advice[at_decision] == "hold" and not truth[at_decision] and status[at_decision] == "unconfirmed"
    checks["decision"] = {"passed": bool(advice[at_decision] == expected or held_back), "held_back": bool(held_back),
                          "value": {"go_around": "복행", "land": "착륙", "hold": "정지 후 확인"}.get(advice[at_decision], advice[at_decision]),
                          "expected": expected, "t": float(t[at_decision])}

    precision = tp / max(tp + fp, 1); recall = tp / max(tp + fn, 1)
    cells = {"precision": precision, "recall": recall, "f1": 2 * precision * recall / max(precision + recall, 1e-9),
             "false_alarm": fp / max(fp + tn, 1)}
    result = {"checks": checks, "cells": cells, "decision_t": float(t[at_decision]),
              "passed": all(item["passed"] is not False for item in checks.values())}
    return (result, kept) if keep_frames else result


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


def run_suite(site, rig, models, *, scenarios=SCENARIOS, progress=None, should_stop=lambda: False):
    """The same set in this process, one approach after another. ``models`` maps a model id to
    (label, EpisodeModels): for stacks that are not in a store, and for small sets."""
    rows = []
    total = len(scenarios) * len(models)
    for spec in scenarios:
        for model_id, (_, pair) in models.items():
            if should_stop():
                return None
            outcome = evaluate(Episode(build(spec, site), site, rig, pair, seed=spec.seed), should_stop)
            if outcome is None:
                return None
            rows.append({"scenario": spec.id, "scenario_label": spec.label, "model": model_id, **outcome})
            if progress:
                progress("verify", len(rows), total, {"scenario": spec.id, "model": model_id})
    order = {spec.id: k for k, spec in enumerate(scenarios)}
    return summarise(rows, {model_id: label for model_id, (label, _) in models.items()}, order)
