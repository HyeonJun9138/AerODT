"""Acquire and fit a calibrated campus camera model using the running local AI Labs scene."""

import argparse
from contextlib import contextmanager
import json
import re
import socket
import subprocess
from time import monotonic, sleep
from urllib.request import urlopen
from datetime import datetime, timezone
from pathlib import Path

from .__main__ import ROOT, RunLogger, lock, write_json
from intelligence.training.drone_urban.campus_capture import collect_campus, verify_dataset
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses


@contextmanager
def capture_origin(explicit):
    if explicit:
        yield explicit
        return
    with socket.socket() as reserved:
        reserved.bind(("127.0.0.1", 0))
        port = reserved.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    runtime = ROOT / "data/workspace/environment/web_venv/Scripts/python.exe"
    process = subprocess.Popen(
        [
            str(runtime),
            "-m",
            "user_application.apps.web_dashboard.launcher",
            "--internal-api",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--no-browser",
            "--reuse",
        ],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        deadline = monotonic() + 60
        while monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError("The local capture dashboard closed")
            try:
                with urlopen(url + "/api/v1/drone/urban/campus", timeout=2) as response:
                    if json.load(response)["site"]["id"] == "konkuk_campus":
                        break
            except OSError:
                pass
            sleep(0.3)
        else:
            raise RuntimeError("Campus imagery origin did not become ready")
        yield url
    finally:
        if process.poll() is None:
            # This PID is the private child started above. No existing dashboard is restarted.
            process.terminate()
        process.wait(timeout=15)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--base-url", help="Use an existing loopback dashboard instead of a private capture origin"
    )
    parser.add_argument("--size", type=int, choices=[256, 320, 384, 448, 640], default=384)
    parser.add_argument(
        "--views", type=int, default=6, help="Exposures per geographical block and lighting condition"
    )
    parser.add_argument(
        "--focused-views",
        type=int,
        default=4,
        help="Additional close-range actor views per training block and condition",
    )
    parser.add_argument("--epochs", type=int, default=24)
    parser.add_argument("--seed", type=int, default=92147)
    parser.add_argument("--dataset", type=Path, help="Resume or refit an existing campus capture")
    parser.add_argument("--select-checkpoint", metavar="RUN_ID",
                        help="Select and calibrate an existing fine-tuned checkpoint on its original --dataset")
    parser.add_argument("--capture-only", action="store_true")
    args = parser.parse_args()
    if min(args.views, args.epochs) < 1 or args.focused_views < 0:
        parser.error("Invalid capture or training count")
    if args.select_checkpoint and (not args.dataset or args.capture_only or
                                   not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}", args.select_checkpoint)):
        parser.error("--select-checkpoint requires a completed training run ID and its --dataset")
    workspace = ROOT / "data/workspace"
    registry = workspace / "models/drone_urban"
    registry.mkdir(parents=True, exist_ok=True)
    with lock(registry / "campus.lock"):
        logger = RunLogger(
            workspace,
            "drone_campus_perception",
            {"size": args.size, "epochs": args.epochs, "seed": args.seed},
        )
        run = logger.run_dir
        directory = args.dataset.resolve() if args.dataset else workspace / "datasets/drone_urban" / run.name
        state = dict(run_id=run.name, dataset=directory.name, size=args.size, epochs=args.epochs)

        def status(phase, **fields):
            state.update(phase=phase, updated_at=datetime.now(timezone.utc).isoformat(), **fields)
            write_json(registry / "campus_status.json", state)
            write_json(run / "status.json", state)
            logger.log(phase, phase, data=fields)

        try:
            status("capture")
            prior = directory / "campus_capture.json"
            if prior.exists():
                definition = json.loads(prior.read_bytes())
                args.seed, args.views, args.size = definition["seed"], definition["views"], definition["size"]
                args.focused_views = definition.get("focused_views", 0)
                state["size"] = args.size
            records = directory / "frames.json"
            if args.select_checkpoint and not records.is_file():
                raise ValueError("The checkpoint requires a complete existing capture")
            if not records.exists():
                site, courses = campus_courses(ROOT / "data/simulation/drone")
                with capture_origin(args.base_url) as url:
                    rows = collect_campus(
                        directory,
                        url,
                        site,
                        courses["campus_loop"],
                        args.size,
                        args.views,
                        args.seed,
                        lambda i, total, row: status(
                            "capture",
                            exposures=i,
                            total_exposures=total,
                            condition=row["condition"],
                            block=row["block"],
                        ),
                        args.focused_views,
                    )
            else:
                rows = json.loads(records.read_bytes())
            dataset_hash = verify_dataset(directory, rows)
            status("captured", exposures=len(rows), lenses=4 * len(rows))
            if not args.capture_only:
                from intelligence.training.drone_urban.campus_training import train_campus

                checkpoint = None
                if args.select_checkpoint:
                    source = run.parent / args.select_checkpoint
                    manifest = json.loads((source / "manifest.json").read_bytes())
                    previous_fit = json.loads((source / "evaluation.json").read_bytes())
                    if (manifest["status"] != "completed" or manifest["application"] != "drone_campus_perception"
                            or previous_fit["dataset_sha256"] != dataset_hash or previous_fit["size"] != args.size):
                        raise ValueError("Checkpoint provenance differs from the verified dataset")
                    checkpoint = source, previous_fit
                    state["epochs"] = len(previous_fit["history"])
                report, entry = train_campus(directory, rows, run, registry, args.epochs, args.seed, status, checkpoint)
                report["dataset_sha256"] = dataset_hash
                if entry:
                    entry["dataset_sha256"] = dataset_hash
                write_json(run / "evaluation.json", report)
                if entry:
                    write_json(registry / "campus_active.json", entry)
            status("completed")
            logger.finish("completed")
        except BaseException as exc:
            status("failed", error=str(exc))
            logger.finish("failed", str(exc))
            raise


if __name__ == "__main__":
    main()
