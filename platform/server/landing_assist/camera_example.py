"""Generate and read the camera v1 contract fixture. Run with -m and --with-tests for a full handoff."""
import argparse
from dataclasses import asdict
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

import numpy as np
from PIL import Image

from data.python.aerodt.data.run_logger import RunLogger
from engine.contracts.landing_camera import (
    Calibration, ContractError, GeometryPrediction, LABEL_VERSION, Label, Reason, SCHEMA_VERSION, SemanticPrediction,
)
from solutions.aam.flight_simulation.landing_assist.camera_files import file_sha256, json_bytes, store_array, store_asset
from solutions.aam.flight_simulation.landing_assist.camera_inputs import open_inputs, reference_record
from solutions.aam.flight_simulation.landing_assist.camera_predictions import read_predictions, write_predictions
from solutions.aam.flight_simulation.landing_assist.camera_targets import SPLITS, dataset_digest, verify_dataset


ROOT = Path(__file__).resolve().parents[3]
MODULE = "user_application.apps.landing_assist.camera_example"
TEST = "tests/integration/landing_camera/test_contracts.py"
WEB_CHECK = "tests/integration/landing_camera/check_example_web.cjs"
SWATCH = (245, 36, 62)


def _calibration(camera_id, lateral_m):
    # Columns are the optical x,y,z basis vectors in body FLU; final column is the camera centre.
    transform = ((0, 0, 1, 0), (-1, 0, 0, lateral_m), (0, -1, 0, 0), (0, 0, 0, 1))
    return Calibration(camera_id + "-v1", camera_id, 32, 24, 20., 20., 15., 11., "pinhole", (), transform)


def _raster(episode, shift):
    """Small painted planes for coordinate and visibility checks; colours and masks are separate assets."""
    v, u = np.indices((24, 32))
    x = u + shift
    variation = {"e01": 12, "e02": 29, "e03": 47}[episode]
    rgb = np.stack((x + variation, v + 60, (x + v) % 17 + 85), axis=-1).astype("u1")
    labels = np.full(x.shape, Label.BACKGROUND, "u1")
    instances = np.zeros(x.shape, "<u2")
    surface = (v >= 7) & (x >= 3) & (x < 29)
    rgb[surface] = (96, 109, 103)
    labels[surface] = Label.LANDING_SURFACE
    stripe = surface & (x == 7)
    rgb[stripe] = (229, 225, 188)
    labels[stripe] = Label.MARKING
    cart = (x >= 21) & (x < 24) & (v >= 10) & (v < 12)
    rgb[cart] = (80, 142, 180)
    labels[cart], instances[cart] = Label.CART, 12
    post = (x == 14) & (v >= 8) & (v <= 15)
    person = (x == 17) & (v == 12)
    if episode == "e02":
        post = post | ((x >= 15) & (x <= 18) & (v >= 8) & (v <= 15))
    else:
        rgb[person] = SWATCH
        labels[person], instances[person] = Label.PERSON, 11
    rgb[post] = (111, 110, 114)
    labels[post] = Label.OTHER_VISIBLE_OBSTACLE
    rgb[0, 0] = (0, 0, 0)
    labels[0] = Label.IGNORE
    valid = (labels != Label.IGNORE) & (labels != Label.BACKGROUND)
    depth = np.where(valid, 4., np.nan).astype("<f4")
    return rgb, labels, instances, depth, valid


def _write_fixture(root):
    inputs_dir = root / "inputs"
    inputs_dir.mkdir(parents=True)
    cameras = [_calibration("left", 0.), _calibration("right", -.4)]
    rig = {"rig_id": "rig-v1", "left_calibration_id": "left-v1",
           "right_calibration_id": "right-v1", "max_skew_ns": 1_000_000}
    (inputs_dir / "calibration.json").write_bytes(json_bytes({
        "schema_version": SCHEMA_VERSION, "cameras": [asdict(c) for c in cameras], "stereo_rigs": [rig]}))
    frame_rows, split_groups, episodes = [], {}, []
    target_rows = {}
    for episode, split in zip(("e01", "e02", "e03"), SPLITS):
        group = "g" + episode[1:]
        split_groups[split] = [group]
        episodes.append({"episode_id": episode, "group_id": group, "source": "fixture",
                         "source_ref": "contract-fixture/" + group, "annotation_source": "fixture-raster-v1"})
        directory = root / "targets" / split
        directory.mkdir(parents=True)
        actors = [{"episode_id": episode, "class_id": int(label), "instance_id": actor}
                  for actor, label in ((11, Label.PERSON), (12, Label.CART))]
        (directory / "instances.json").write_bytes(json_bytes({"schema_version": SCHEMA_VERSION, "instances": actors}))
        mono = episode == "e03"
        views = (("mono", 7, 0),) if mono else (("left", 10, 0), ("right", 20, 2))
        events = []
        for camera, seq, shift in views:
            capture = 100_000_000 + (500_000 if camera == "right" else 0)
            rgb, labels, instances, depth, valid = _raster(episode, shift)
            buffer = BytesIO()
            Image.fromarray(rgb).save(buffer, format="PNG", compress_level=0)
            image = store_asset(inputs_dir, "rgb", "png", buffer.getvalue())
            pair = None
            if not mono:
                partner, partner_seq = ("left", 10) if camera == "right" else ("right", 20)
                pair = {"rig_id": "rig-v1", "pair_id": "p01", "mate_camera_id": partner, "mate_frame_id": partner_seq}
            frame_rows.append({"schema_version": SCHEMA_VERSION, "episode_id": episode, "camera_id": camera,
                               "frame_id": seq, "capture_ns": capture, "clock_kind": "simulation",
                               "width_px": 32, "height_px": 24, "pixel_order": "RGB", "quality": "nominal",
                               "calibration_id": None if mono else camera + "-v1", "stereo": pair, "rgb": image})
            target_rows[episode, camera] = {
                "labels": store_array(directory, labels), "instances": store_array(directory, instances),
                "z_m": None if mono else store_array(directory, depth),
                "depth_valid": None if mono else store_array(directory, valid)}
            events.append(dict(actors[0], schema_version=SCHEMA_VERSION, camera_id=camera,
                               kind="occluded" if episode == "e02" else "visible",
                               start_ns=capture, end_ns=capture + 1_000_000))
        (directory / "events.jsonl").write_bytes(b"".join(map(json_bytes, events)))
    (inputs_dir / "frames.jsonl").write_bytes(b"".join(map(json_bytes, frame_rows)))
    inputs = open_inputs(inputs_dir)
    for episode, split in zip(episodes, SPLITS):
        with (root / "targets" / split / "frames.jsonl").open("wb") as stream:
            for key, frame in inputs.frames.items():
                if key.episode_id == episode["episode_id"]:
                    stream.write(json_bytes(dict(reference_record(frame), schema_version=SCHEMA_VERSION,
                                                 **target_rows[key.episode_id, key.camera_id])))
    (root / "splits.json").write_bytes(json_bytes({"schema_version": SCHEMA_VERSION, "groups": split_groups}))
    metadata = {"schema_version": SCHEMA_VERSION, "label_version": LABEL_VERSION,
                "dataset_id": "camera-contract-example", "dataset_version": "1.0",
                "episodes": episodes, "calibration_sources": {
                    c.calibration_id: "platform/server/landing_assist/camera_example.py#_calibration"
                    for c in cameras}}
    metadata["content_sha256"] = dataset_digest(root, metadata)
    (root / "dataset.json").write_bytes(json_bytes(metadata))


def make_example(directory):
    """Generate into a new directory, publishing its manifest and all assets together."""
    directory = Path(directory)
    directory.parent.mkdir(parents=True, exist_ok=True)
    if directory.exists():
        raise FileExistsError(directory)
    with TemporaryDirectory(dir=directory.parent) as staging:
        pending = Path(staging) / "dataset"
        _write_fixture(pending)
        pending.rename(directory)


def _predictions(inputs, kind):
    """Deliberately simple fixture reader: locate one coloured swatch in the actual PNG pixels."""
    for key, record in inputs.frames.items():
        frame = inputs.read(key)
        swatch = np.all(frame.rgb == SWATCH, axis=2)
        model = "swatch-v1" if kind == "semantic" else "rectified-swatch-v1"
        ref = key, frame.capture_ns, record.calibration_id, record.rgb.sha256, model
        if kind == "semantic":
            valid = np.any(frame.rgb != 0, axis=2)
            labels = np.where(swatch, Label.PERSON, Label.BACKGROUND).astype("u1")
            labels[~valid] = Label.IGNORE
            yield SemanticPrediction(*ref, valid, np.where(valid, Reason.VALID, Reason.POOR_IMAGE).astype("u1"),
                                     labels, np.where(valid, 1., np.nan).astype("<f4"))
            continue
        valid = np.zeros(record.shape, "?")
        depth = np.full(record.shape, np.nan, "<f4")
        reason = np.full(record.shape, Reason.ABSTAINED, "u1")
        mate = inputs.mate(key)
        if mate is None:
            reason.fill(Reason.MISSING_MATE)
        elif swatch.sum() == 1:
            peer = inputs.read(mate)
            y, x = np.argwhere(swatch)[0]
            other_x = np.flatnonzero(np.all(peer.rgb[y] == SWATCH, axis=1))
            # The fixture cameras are rectified. In each reference camera the
            # signed baseline and signed disparity have matching signs.
            transform = np.asarray(frame.calibration.T_body_from_camera)
            other = np.asarray(peer.calibration.T_body_from_camera)
            baseline = transform[:3, 0] @ (other[:3, 3] - transform[:3, 3])
            if len(other_x) == 1 and baseline * (x - other_x[0]) > 0:
                depth[y, x] = frame.calibration.fx_px * baseline / (x - other_x[0])
                valid[y, x], reason[y, x] = True, Reason.VALID
        yield GeometryPrediction(*ref, valid, reason, depth)


def predict_example(inputs, directory):
    for kind in ("semantic", "geometry"):
        write_predictions(directory, kind, _predictions(inputs, kind), inputs)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    from data.simulation.storage_layout import operator_workspace
    parser.add_argument("--workspace", type=Path, default=operator_workspace(ROOT))
    parser.add_argument("--with-tests", action="store_true", help="run the session 1 contract suite and save JUnit XML")
    parser.add_argument("--with-web", action="store_true", help="decode the fixture with the project's local Edge and Playwright")
    options = parser.parse_args(argv)
    run = RunLogger(options.workspace, "landing_camera_contracts", {
        "session": 1, "schema_version": SCHEMA_VERSION, "dataset": "dataset/dataset.json", "handoff": "handoff.json"})
    try:
        directory, predictions = run.run_dir / "dataset", run.run_dir / "predictions"
        make_example(directory)
        inputs = open_inputs(directory / "inputs")
        predict_example(inputs, predictions)
        for kind in ("semantic", "geometry"):
            if {item.key for item in read_predictions(predictions, kind, inputs)} != inputs.frames.keys():
                raise ContractError("missing_prediction", kind)
        digest = verify_dataset(directory)
        run.log("fixture_verified", "Verified RGB, predictions and three target splits", data={"frames": len(inputs.frames)})
        command = f"python -m {MODULE}" + (" --with-tests" if options.with_tests else "")
        tests = {"status": "not_run", "passed": 0, "failed": 0, "skipped": 0}
        if options.with_tests:
            report = run.run_dir.resolve() / "contract_tests.xml"
            args = [sys.executable, "-m", "pytest", "-q", TEST, "--junitxml", str(report)]
            job = subprocess.run(args, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            (run.run_dir / "contract_tests.txt").write_bytes(job.stdout)
            job.check_returncode()
            cases = ElementTree.parse(report).findall(".//testcase")
            skipped = sum(case.find("skipped") is not None for case in cases)
            tests.update(status="passed", passed=len(cases)-skipped, skipped=skipped,
                         command=f"python -m pytest -q {TEST}", report="contract_tests.xml")
        if options.with_web:
            subprocess.run(["node", WEB_CHECK, str(run.run_dir.resolve())], cwd=ROOT, check=True)
            command += " --with-web"
        sources = [Path(__file__).resolve(), ROOT / "engine/contracts/landing_camera.py", ROOT / TEST]
        sources.extend(ROOT / f"solutions/aam/flight_simulation/landing_assist/camera_{name}.py"
                       for name in ("files", "inputs", "targets", "predictions"))
        artifacts = [p for tree in (directory, predictions) for p in tree.rglob("*") if p.is_file()]
        if options.with_tests:
            artifacts.extend([report, run.run_dir / "contract_tests.txt"])
        if options.with_web:
            sources.append(ROOT / WEB_CHECK)
            artifacts.extend(run.run_dir / name for name in ("browser_rgb.json", "browser_rgb.png"))
        handoff = {"session": 1, "run_id": run.run_id, "format_version": SCHEMA_VERSION,
                   "label_version": LABEL_VERSION, "dataset_sha256": digest, "frames": len(inputs.frames),
                   "reproduce": command, "tests": tests,
                   "web_check": "browser_rgb.json" if options.with_web else None,
                   "inputs": {p.relative_to(ROOT).as_posix(): file_sha256(p) for p in sources if p.is_file()},
                   "outputs": {p.resolve().relative_to(run.run_dir.resolve()).as_posix(): file_sha256(p) for p in artifacts},
                   "unmeasured": ["recorded camera performance", "model accuracy", "operational latency"]}
        (run.run_dir / "handoff.json").write_bytes(json_bytes(handoff))
        run.finish("passed")
    except BaseException as exc:
        run.finish("failed", str(exc))
        raise
    print(json.dumps({"run_id": run.run_id, "handoff": str(run.run_dir / "handoff.json"),
                      "dataset_sha256": digest, "tests": tests}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
