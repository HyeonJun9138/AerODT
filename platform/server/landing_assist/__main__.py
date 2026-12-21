"""Landing assist from the command line: train a stack, verify stacks, or fly one approach.

    python -m user_application.apps.landing_assist train --episodes 96 --epochs 20
    python -m user_application.apps.landing_assist verify --models rule la-20261123-031500
    python -m user_application.apps.landing_assist fly --scenario debris --model rule

Models go to data/workspace/models/landing_assist and runs to data/workspace/logs/runs, the same
places the web page uses (ADR 20261123_uam_landing_assist). ``gather`` and ``evaluate`` are the
worker commands training starts several of at once; they are not meant to be typed.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from data.python.aerodt.data.run_logger import RunLogger
from engine.simulation.landing_assist.scenarios import SCENARIOS, build, random_scenario, scenario
from engine.simulation.landing_assist.sensors import SensorRig
from engine.simulation.landing_assist.site import default_site
from solutions.aam.flight_simulation.landing_assist.dataset import DatasetWriter, Evaluation
from solutions.aam.flight_simulation.landing_assist.episode import Episode, EpisodeModels
from solutions.aam.flight_simulation.landing_assist.learning import ModelStore, find_trainer, train
from solutions.aam.flight_simulation.landing_assist.verification import evaluate, run_part, run_suite_parallel

ROOT = Path(__file__).resolve().parents[3]


def _plain(value):
    """numpy scalars and infinities out of a result, so that it is JSON."""
    import math

    import numpy as np
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(v) for v in value]
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, (float, np.floating)):
        return float(value) if math.isfinite(value) else None
    return value


def main(argv=None):
    parser = argparse.ArgumentParser(prog="landing_assist")
    from data.simulation.storage_layout import operator_workspace
    parser.add_argument("--workspace", type=Path, default=operator_workspace(ROOT))
    sub = parser.add_subparsers(dest="command", required=True)
    t = sub.add_parser("train")
    t.add_argument("--episodes", type=int, default=48)
    t.add_argument("--epochs", type=int, default=20)
    t.add_argument("--seed", type=int, default=1)
    t.add_argument("--small", action="store_true", help="the two small models only, no torch")
    v = sub.add_parser("verify")
    v.add_argument("--models", nargs="+", default=["rule"])
    f = sub.add_parser("fly")
    f.add_argument("--scenario", default="clear", choices=[item.id for item in SCENARIOS])
    f.add_argument("--model", default="rule")
    g = sub.add_parser("gather")
    g.add_argument("--out", type=Path, required=True)
    g.add_argument("--seeds", type=int, nargs="+", required=True)
    p = sub.add_parser("verify-part")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--pairs", nargs="+", required=True)
    e = sub.add_parser("evaluate")
    e.add_argument("--model-folder", type=Path, required=True)
    e.add_argument("--out", type=Path, required=True)
    e.add_argument("--seeds", type=int, nargs="+", required=True)
    args = parser.parse_args(argv)

    site, rig = default_site(), SensorRig.load()
    store = ModelStore(args.workspace / "models/landing_assist")

    def progress(stage, step, steps, row):
        print(f"{stage} {step}/{steps} " + " ".join(f"{k}={v:.4f}" if isinstance(v, float) else f"{k}={v}"
                                                   for k, v in row.items() if not isinstance(v, (dict, list))), flush=True)

    if args.command == "gather":
        for seed in args.seeds:
            writer = DatasetWriter()
            built = build(random_scenario(seed, site), site)
            for _ in Episode(built, site, rig, EpisodeModels.rule(), seed=seed, collect=writer).frames():
                pass
            writer.save(args.out / f"ep_{seed}.npz")
        return 0
    if args.command == "verify-part":
        rows = run_part(site, rig, store, [tuple(item.split(":", 1)) for item in args.pairs])
        args.out.write_text(json.dumps(_plain(rows), ensure_ascii=False), encoding="utf-8")
        return 0
    if args.command == "evaluate":
        stack = ModelStore.load_folder(args.model_folder)
        counted = Evaluation()
        for seed in args.seeds:
            built = build(random_scenario(seed, site), site)
            for _ in Episode(built, site, rig, stack, seed=seed, collect=counted).frames():
                pass
        args.out.write_text(json.dumps(counted.result()), encoding="utf-8")
        return 0
    if args.command == "train":
        logger = RunLogger(args.workspace, "landing_assist_training",
                           {"episodes": args.episodes, "epochs": args.epochs, "seed": args.seed, "from": "cli"})
        print("trainer:", "numpy only" if args.small else (find_trainer() or "numpy only (no torch environment found)"), flush=True)
        card = train(site, rig, store, episodes=args.episodes, epochs=args.epochs, seed=args.seed, progress=progress,
                     logger=logger, workspace=args.workspace, deep=not args.small)
        logger.finish("completed" if card else "stopped")
        print(json.dumps({"model": card["id"], "modes": card["modes"], "seconds": card["seconds"],
                          "cells": card["metrics"]["cells"], "generator": card["metrics"]["generator"],
                          "objects": {k: v["balanced_accuracy"] for k, v in card["metrics"]["objects"].items() if v},
                          "trainer": card["trainer"]}, ensure_ascii=False, indent=1))
        return 0
    if args.command == "verify":
        labels = {identifier: "규칙" if identifier == "rule" else store.card(identifier)["label"] for identifier in args.models}
        logger = RunLogger(args.workspace, "landing_assist_verification", {"models": args.models, "from": "cli"})
        result = run_suite_parallel(args.workspace, labels, progress=progress)
        (logger.run_dir / "verification.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
        logger.finish("completed")
        print(json.dumps(result["summary"], ensure_ascii=False, indent=1))
        return 0 if all(item["episodes_passed"] == item["episodes"] for item in result["summary"].values()) else 1
    built = build(scenario(args.scenario), site)
    outcome = evaluate(Episode(built, site, rig, store.load(args.model)))
    print(json.dumps(outcome, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
