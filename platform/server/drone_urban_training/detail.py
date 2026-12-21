"""Train and publish native bird detail as an independently versioned model."""

import hashlib
import argparse
import json
from datetime import datetime, timezone
from .__main__ import ROOT, RunLogger, lock, write_json
from intelligence.training.drone_urban.bird_detail_training import capture_native, fit_native, validation_population


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--sampling", type=int, choices=(1, 2), default=1)
    parser.add_argument("--reuse-active-capture", action="store_true",
                        help="Refit the native classifier on the active model's immutable patch capture.")
    parser.add_argument("--deeper", action="store_true", help="Fit a larger native-patch classification forest.")
    args = parser.parse_args()
    name = "detail"
    workspace = ROOT / "data/workspace"
    registry = workspace / "models/drone_urban"
    registry.mkdir(parents=True, exist_ok=True)
    with lock(registry / (name + ".lock")):
        capture_settings = {"sensor_px": 2048}
        if args.reuse_active_capture:
            capture_settings["sampling_source"] = "active_capture"
        else:
            capture_settings["sampling"] = args.sampling
        log = RunLogger(workspace, "drone_native_bird_detail", capture_settings)
        run = log.run_dir

        def status(phase, **info):
            state = dict(
                run_id=log.run_id, phase=phase, updated_at=datetime.now(timezone.utc).isoformat(), **info
            )
            write_json(registry / (name + "_status.json"), state)
            log.log(phase, phase, data=info)

        try:
            active_path = registry / (name + "_active.json")
            incumbent = json.loads(active_path.read_text(encoding="utf8")) if active_path.exists() else None
            previous = None
            if incumbent:
                previous = json.loads((run.parent / incumbent["run_id"] / "evaluation.json").read_text(encoding="utf8"))
            dataset_id = log.run_id
            if args.reuse_active_capture:
                if not incumbent or incumbent.get("truth_revision") != 2:
                    raise ValueError("A calibrated native capture is required")
                dataset_id = previous.get("dataset_run_id", incumbent["run_id"])
                args.sampling = previous.get("sampling", 1)
            directory = workspace / "datasets/drone_urban" / dataset_id
            if not args.reuse_active_capture:
                directory.mkdir(parents=True)
            status("capture", dataset_run_id=dataset_id)
            patches = directory / "native_patches.jsonl"
            if args.reuse_active_capture:
                with patches.open(encoding="utf8") as src:
                    rows = [json.loads(line) for line in src]
            else:
                rows = capture_native(directory, lambda **s: status("capture", **s), args.sampling)
            splits = [{r["layout"] for r in rows if r["split"] == split} for split in ("train", "val", "test")]
            if not all(splits) or len(set.union(*splits)) != sum(map(len, splits)):
                raise ValueError("Invalid native layout splits")
            status("training")
            model, report = fit_native(rows, previous["validation"]["precision"] if previous else 0.,
                                       deeper=args.deeper)
            model["sampling"] = report["sampling"] = args.sampling
            report.update(dataset_run_id=dataset_id, dataset_sha256=hashlib.sha256(patches.read_bytes()).hexdigest())
            report["validation_population_sha256"] = validation_population(rows)
            if not report["test"]["tp"]:
                raise ValueError("No independently detected birds")
            model_path = run / (name + "_model.json")
            write_json(model_path, model)
            write_json(run / "evaluation.json", report)
            selected = True
            if incumbent:
                old, new = previous["validation"], report["validation"]
                signature = previous.get("validation_population_sha256")
                if signature is None:
                    old_id = previous.get("dataset_run_id", incumbent["run_id"])
                    old_capture = workspace / "datasets/drone_urban" / old_id / "native_patches.jsonl"
                    with old_capture.open(encoding="utf8") as source:
                        signature = validation_population(json.loads(line) for line in source)
                if signature != report["validation_population_sha256"] or old["tp"] + old["fn"] != new["tp"] + new["fn"]:
                    raise ValueError("Bird validation populations differ")
                def f1(row):
                    return 2 * row["tp"] / max(1, 2 * row["tp"] + row["fp"] + row["fn"])
                selected = new["precision"] >= old["precision"] and f1(new) > f1(old)
            if selected:
                write_json(active_path, dict(
                    run_id=log.run_id,
                    truth_revision=2,
                    sha256=hashlib.sha256(model_path.read_bytes()).hexdigest(),
                ))
            decision = dict(selected=selected, incumbent=incumbent["run_id"] if incumbent else None)
            write_json(run / "selection.json", decision)
            status("completed", test=report["test"], **decision)
            log.finish("completed")
        except BaseException as exc:
            status("failed", error=str(exc))
            log.finish("failed", str(exc))
            raise


if __name__ == "__main__":
    main()
