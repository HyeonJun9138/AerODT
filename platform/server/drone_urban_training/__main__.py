"""One scheduled city-perception experiment with reusable data and atomic model publication."""

import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
from datetime import datetime, timezone
import uuid

from data.python.aerodt.data.run_logger import RunLogger
from intelligence.training.drone_urban.capture import collect, ROOT, CLASSES
from intelligence.training.drone_urban.training import train


def write_json(path, value):
    tmp = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


@contextlib.contextmanager
def lock(path):
    import msvcrt

    with path.open("a+b") as handle:
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        try:
            yield
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--layouts", type=int, default=30)
    parser.add_argument("--views", type=int, default=96)
    parser.add_argument("--epochs", type=int, default=32)
    parser.add_argument("--size", type=int, choices=[256, 320, 384, 448], default=384)
    parser.add_argument("--seed", type=int, default=71405)
    parser.add_argument("--semantic-only", action="store_true")
    parser.add_argument("--reuse-dataset", type=Path)
    args = parser.parse_args()
    if min(args.layouts, args.views, args.epochs) < 1:
        parser.error("positive counts required")
    workspace = ROOT / "data/workspace"
    published = workspace / "models/drone_urban"
    published.mkdir(parents=True, exist_ok=True)
    with lock(published / "training.lock"):
        logger = RunLogger(workspace, "drone_urban_training", {"seed": args.seed, "size": args.size})
        run = logger.run_dir
        state = {
            "run_id": logger.run_id,
            "size": args.size,
            "epochs": args.epochs,
            "started_at": datetime.now(timezone.utc).isoformat(),
        }

        def status(phase, **fields):
            state.update(phase=phase, updated_at=datetime.now(timezone.utc).isoformat(), **fields)
            write_json(published / "status.json", state)
            write_json(run / "status.json", state)
            logger.log(phase, phase, data=fields)

        try:
            directory = (args.reuse_dataset or workspace / "datasets/drone_urban" / logger.run_id).resolve()
            dataset_name = (
                str(directory.relative_to(workspace))
                if directory.is_relative_to(workspace)
                else directory.name
            )
            status("capture", dataset=dataset_name)
            if args.reuse_dataset:
                if (
                    not args.semantic_only
                    and json.loads((directory / "metric_calibration.json").read_text(encoding="utf-8"))["truth_revision"] != 2
                ):
                    raise ValueError("Metric captures require discrete instance IDs")
                records = json.loads((directory / "frames.json").read_text(encoding="utf-8"))
                from PIL import Image

                with Image.open(next((directory / "train").glob("*.jpg"))) as sample:
                    if sample.size != (args.size, args.size):
                        raise ValueError("unexpected data size")
            else:
                records = collect(
                    directory,
                    args.layouts,
                    args.views,
                    args.size,
                    args.seed,
                    lambda split, i, n, k: status("capture", split=split, layout=i, layouts=n, frames=k),
                    metric=not args.semantic_only,
                )
            splits = {s: {r["layout"] for r in records if r["split"] == s} for s in ("train", "val", "test")}
            if any(not v for v in splits.values()) or len(set.union(*splits.values())) != sum(
                map(len, splits.values())
            ):
                raise ValueError("layout leakage")
            counts = {s: sum(r["split"] == s for r in records) for s in splits}
            status("training", counts=counts, frames=len(records))
            metric = not args.semantic_only
            if metric:
                from intelligence.training.drone_urban.metric_training import train_metric

                fit = train_metric
            else:
                fit = train
            metrics = fit(
                directory,
                records,
                run,
                args.epochs,
                args.size,
                args.seed,
                lambda row, device: status("training", **row, device=device),
            )
            report = {
                **metrics,
                "schema_version": 2 if metric else 1,
                "run_id": logger.run_id,
                "size": args.size,
                "classes": CLASSES,
                "counts": counts,
                "layouts": {k: sorted(v) for k, v in splits.items()},
                "sha256": hashlib.sha256((run / "model.onnx").read_bytes()).hexdigest(),
            }
            write_json(run / "evaluation.json", report)
            if metric:
                from intelligence.training.drone_urban.spatial_validation import validate_spatial

                status("spatial_validation")
                spatial = validate_spatial(directory, run)
                write_json(run / "spatial_evaluation.json", {**spatial, "sha256": report["sha256"]})
            if any(v <= 0 for v in report["test"]["truth_pixels"].values()):
                raise ValueError("held-out class missing")
            # Publish only a completed model selected by independent validation.
            previous = published / "active.json"
            prior = json.loads(previous.read_text(encoding="utf-8")) if previous.exists() else None
            selected = (
                prior is None
                or report["schema_version"] > prior.get("schema_version", 1)
                or (
                    report["schema_version"] == prior.get("schema_version", 1)
                    and report["best_validation_miou"] >= prior["best_validation_miou"]
                )
            )
            if selected:
                write_json(
                    previous,
                    {
                        k: report[k]
                        for k in (
                            "run_id",
                            "size",
                            "classes",
                            "best_validation_miou",
                            "sha256",
                            "schema_version",
                        )
                    },
                )
            status("completed", test=report["test"], selected=selected)
            logger.finish("completed")
        except BaseException as exc:
            status("failed", error=str(exc))
            logger.finish("failed", str(exc))
            raise


if __name__ == "__main__":
    main()
