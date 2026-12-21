"""Offline landing camera v1. The numbers below are independent of the example renderer."""
import hashlib
import json
from dataclasses import FrozenInstanceError, fields, replace

import numpy as np
import pytest

from engine.contracts.landing_camera import ContractError, FrameKey, Label, Reason
from user_application.apps.landing_assist.camera_example import make_example, predict_example
from solutions.aam.flight_simulation.landing_assist.camera_files import file_sha256, store_array
from solutions.aam.flight_simulation.landing_assist.camera_inputs import open_inputs
from solutions.aam.flight_simulation.landing_assist.camera_targets import (
    open_scoring_targets, open_training_targets, read_dataset, verify_dataset,
)
from solutions.aam.flight_simulation.landing_assist.camera_predictions import read_predictions, write_predictions


LEFT = FrameKey("e01", "left", 10)
RIGHT = FrameKey("e01", "right", 20)
MONO = FrameKey("e03", "mono", 7)


@pytest.fixture
def bundle(tmp_path):
    path = tmp_path / "dataset"
    make_example(path)
    return path


def rows(path):
    return [json.loads(line) for line in path.read_text(encoding="utf8").splitlines()]


def save_rows(path, records):
    path.write_text("".join(json.dumps(row) + "\n" for row in records), encoding="utf8")


def test_hand_projection_depth_and_crop_then_resize(bundle):
    inputs = open_inputs(bundle / "inputs")
    left, right = inputs.read(LEFT), inputs.read(RIGHT)
    assert inputs.mate(LEFT) == RIGHT and inputs.mate(RIGHT) == LEFT
    assert 0 < right.capture_ns - left.capture_ns <= 1_000_000
    # In left optical coordinates (0.4, 0.2, 4). Right camera is 0.4 m to its right.
    point = (4., -.4, -.2)
    for frame, u in ((left, 17), (right, 15)):
        assert frame.rgb.shape == (24, 32, 3)
        assert tuple(frame.rgb[12, u]) == (245, 36, 62)
        assert frame.calibration.project_body(point) == pytest.approx((u, 12., 4.))
        cropped = frame.calibration.crop_resize((3, 2, 24, 18), (48, 36), "crop-v1")
        assert cropped.project_body(point) == pytest.approx((2*(u - 3 + .5) - .5, 20.5, 4.))
        assert cropped.fx_px == 40 and cropped.fy_px == 40
    assert 20 * .4 / (17 - 15) == 4.
    assert left.capture_ns == 100_000_000 and left.clock_kind == "simulation"
    assert open_inputs(bundle / "inputs").read(MONO).calibration is None
    assert inputs.mate(MONO) is None
    with pytest.raises(FrozenInstanceError):
        left.capture_ns = 0
    with pytest.raises(ValueError):
        left.rgb[0, 0, 0] = 0


def test_split_truth_and_visibility(bundle):
    inputs = open_inputs(bundle / "inputs")
    train = open_training_targets(bundle, "train", inputs)
    truth = train.read(LEFT)
    assert set(np.unique(truth.labels)) == {0, 1, 2, 3, 4, 5, 255}
    assert np.array_equal(truth.landing_surface, np.isin(truth.labels, (1, 2)))
    assert np.array_equal(truth.ignore, truth.labels == 255)
    assert np.all(truth.instances[truth.labels == 3] == 11)
    assert np.all(truth.instances[truth.labels == 4] == 12)
    assert truth.z_m[12, 17] == 4 and truth.depth_valid[12, 17]
    validation = open_training_targets(bundle, "validation", inputs)
    hidden = next(e for e in validation.events if e.kind == "occluded")
    key = next(k for k in validation.keys if k.camera_id == hidden.camera_id)
    assert hidden.start_ns <= inputs.frames[key].capture_ns < hidden.end_ns
    assert hidden.instance_id == 11 and hidden.class_id == 3
    assert 11 not in validation.read(key).instances
    with pytest.raises(ContractError, match="training_split"):
        open_training_targets(bundle, "test", inputs)
    with pytest.raises(ContractError, match="frame_key"):
        train.read(MONO)
    held = open_scoring_targets(bundle, "test", inputs).read(MONO)
    assert held.z_m is None and held.depth_valid is None


def test_generator_and_model_input_are_independent_of_truth(bundle, tmp_path):
    second = tmp_path / "second"
    make_example(second)
    assert verify_dataset(bundle) == verify_dataset(second)
    inputs = open_inputs(bundle / "inputs")
    captures = {k: inputs.read(k).rgb.tobytes() for k in inputs.frames}
    before, after = tmp_path / "before", tmp_path / "after"
    predict_example(inputs, before)
    (bundle / "targets").rename(tmp_path / "sealed")
    (bundle / "dataset.json").unlink()
    (bundle / "splits.json").unlink()
    reopened = open_inputs(bundle / "inputs")
    frame = reopened.read(LEFT)
    assert {f.name for f in fields(frame)} == {
        "key", "capture_ns", "clock_kind", "quality", "calibration", "rgb"}
    assert {k: reopened.read(k).rgb.tobytes() for k in reopened.frames} == captures
    predict_example(reopened, after)
    def fingerprints(folder):
        return {p.relative_to(folder): file_sha256(p) for p in folder.rglob("*") if p.is_file()}
    assert fingerprints(before) == fingerprints(after)
    sem = {p.key: p for p in read_predictions(after, "semantic", reopened)}
    geo = {p.key: p for p in read_predictions(after, "geometry", reopened)}
    assert sem[MONO].valid.any() and sem[LEFT].labels[12, 17] == 3
    assert geo[LEFT].valid[12, 17] and geo[LEFT].z_m[12, 17] == pytest.approx(4.)
    assert not geo[MONO].valid.any() and np.isnan(geo[MONO].z_m).all()
    assert (geo[MONO].reason == Reason.MISSING_MATE).all()


@pytest.mark.parametrize("fault,code", [
    ("duplicate", "duplicate_key"), ("backwards", "capture_order"), ("clock", "clock_kind"),
    ("size", "calibration_size"), ("swapped", "calibration_camera"), ("mate", "stereo_pair"),
    ("one_side", "stereo_pair"), ("skew", "stereo_skew"), ("version", "unsupported_version"),
    ("future_trajectory", "unexpected_field"), ("path", "asset_path"),
])
def test_input_manifest_errors_are_distinct(bundle, fault, code):
    path = bundle / "inputs/frames.jsonl"
    data = rows(path)
    first, other = data[:2]
    if fault == "duplicate":
        data.append(dict(first))
    elif fault == "backwards":
        data.append(dict(first, frame_id=11, capture_ns=first["capture_ns"]-1, stereo=None))
    elif fault == "clock":
        other["clock_kind"] = "monotonic"
    elif fault == "size":
        first["width_px"] += 1
    elif fault == "swapped":
        first["calibration_id"] = other["calibration_id"]
    elif fault == "mate":
        first["stereo"]["mate_frame_id"] += 1
    elif fault == "one_side":
        data.remove(other)
    elif fault == "skew":
        other["capture_ns"] += 1_000_000
    elif fault == "version":
        first["schema_version"] = 99
    elif fault == "future_trajectory":
        first["future_trajectory"] = [[0, 0, 1]]
    elif fault == "path":
        first["rgb"]["path"] = "../targets/train/labels.png"
    save_rows(path, data)
    with pytest.raises(ContractError, match=code):
        open_inputs(bundle / "inputs")


def test_checksum_and_pixel_size_are_checked_on_read(bundle):
    path = bundle / "inputs/frames.jsonl"
    data = rows(path)
    asset = bundle / "inputs" / data[0]["rgb"]["path"]
    original = asset.read_bytes()
    asset.write_bytes(original[:-2])
    with pytest.raises(ContractError, match="checksum"):
        open_inputs(bundle / "inputs").read(LEFT)
    from PIL import Image
    Image.new("RGB", (31, 24)).save(asset, format="PNG")
    data[0]["rgb"]["sha256"] = file_sha256(asset)
    save_rows(path, data)
    with pytest.raises(ContractError, match="image_size"):
        open_inputs(bundle / "inputs").read(LEFT)


@pytest.mark.parametrize("kind", ["semantic", "geometry"])
def test_prediction_rejects_truth_coordinates_and_wrong_reference(bundle, tmp_path, kind):
    inputs = open_inputs(bundle / "inputs")
    directory = tmp_path / "predictions"
    predict_example(inputs, directory)
    path = directory / (kind + ".jsonl")
    data = rows(path)
    data[0]["ground_truth_xyz_m"] = [4., -.4, -.2]
    save_rows(path, data)
    with pytest.raises(ContractError, match="unexpected_field"):
        list(read_predictions(directory, kind, inputs))
    del data[0]["ground_truth_xyz_m"]
    data[0]["capture_ns"] += 1
    save_rows(path, data)
    with pytest.raises(ContractError, match="frame_reference"):
        list(read_predictions(directory, kind, inputs))


def test_invalid_depth_and_an_interrupted_prediction_write(bundle, tmp_path):
    inputs = open_inputs(bundle / "inputs")
    output = tmp_path / "predictions"
    predict_example(inputs, output)
    path = output / "geometry.jsonl"
    before = file_sha256(path)
    records = list(read_predictions(output, "geometry", inputs))
    wrong = np.zeros_like(records[-1].z_m)
    with pytest.raises(ContractError, match="depth"):
        write_predictions(output, "geometry", [records[0], replace(records[-1], z_m=wrong)], inputs)
    assert file_sha256(path) == before
    assert len(list(read_predictions(output, "geometry", inputs))) == len(records)


def test_dataset_digest_and_group_leak(bundle):
    metadata = read_dataset(bundle)
    assert metadata.content_sha256 == verify_dataset(bundle)
    assert set(metadata.episodes_for("train")) == {"e01"}
    assert set(metadata.episodes_for("test")) == {"e03"}
    path = bundle / "splits.json"
    split = json.loads(path.read_text(encoding="utf8"))
    split["groups"]["test"].extend(split["groups"]["train"])
    path.write_text(json.dumps(split), encoding="utf8")
    with pytest.raises(ContractError, match="split_group"):
        read_dataset(bundle)


def test_calibration_is_frozen_and_distortion_uses_optical_coordinates(bundle):
    left = open_inputs(bundle / "inputs").read(LEFT).calibration
    distortion = [.1, 0., .01, 0., 0.]
    matrix = [list(row) for row in left.T_body_from_camera]
    distorted = replace(left, lens_model="brown_conrady", distortion=distortion, T_body_from_camera=matrix)
    distortion[0], matrix[0][3] = 3., 2.
    # x=.1, y=.05, r²=.0125. Radial scale 1.00125; tangential dx=.0001, dy=.000175.
    assert distorted.project_body((4., -.4, -.2)) == pytest.approx((17.0045, 12.00475, 4.))
    with pytest.raises(ContractError, match="extrinsics"):
        replace(left, T_body_from_camera=((0, 0, -1, 0), *left.T_body_from_camera[1:]))
    with pytest.raises(ContractError, match="lens_model"):
        replace(left, distortion=(.1,))
    with pytest.raises(ContractError, match="projection"):
        left.project_body((-1., 0., 0.))


@pytest.mark.parametrize("change,code", [
    ("rig_order", "stereo_rig"), ("pair_reuse", "stereo_pair"), ("pair_id", "stereo_pair"),
    ("no_cal", "stereo_pair"), ("nested_truth", "unexpected_field"),
])
def test_pair_identity_calibration_and_nested_metadata(bundle, change, code):
    path = bundle / "inputs/frames.jsonl"
    data = rows(path)
    if change == "rig_order":
        document = bundle / "inputs/calibration.json"
        calibration = json.loads(document.read_bytes())
        rig = calibration["stereo_rigs"][0]
        rig["left_calibration_id"], rig["right_calibration_id"] = rig["right_calibration_id"], rig["left_calibration_id"]
        document.write_text(json.dumps(calibration), encoding="utf8")
    elif change == "pair_reuse":
        for frame in data[:2]:
            duplicate = dict(frame, frame_id=frame["frame_id"]+1, capture_ns=frame["capture_ns"]+2_000_000)
            duplicate["stereo"] = dict(frame["stereo"], mate_frame_id=frame["stereo"]["mate_frame_id"]+1)
            data.append(duplicate)
    elif change == "pair_id":
        data[1]["stereo"]["pair_id"] = "other"
    elif change == "no_cal":
        data[0]["calibration_id"] = None
    else:
        data[0]["rgb"]["truth_pose"] = {"x": 4}
    save_rows(path, data)
    with pytest.raises(ContractError, match=code):
        open_inputs(bundle / "inputs")


def test_skew_at_exact_tolerance_is_valid(bundle):
    path = bundle / "inputs/frames.jsonl"
    data = rows(path)
    data[1]["capture_ns"] = data[0]["capture_ns"] + 1_000_000
    save_rows(path, data)
    assert open_inputs(bundle / "inputs").mate(LEFT) == RIGHT


@pytest.mark.parametrize("fault,code", [
    ("visible_occluded", "visibility_mask"), ("wrong_class", "instance_class"),
    ("bad_size", "map_format"), ("label", "class_id"), ("depth", "depth"),
])
def test_targets_are_visible_instances_in_original_pixels(bundle, fault, code):
    inputs = open_inputs(bundle / "inputs")
    split = "validation" if fault == "visible_occluded" else "train"
    directory = bundle / "targets" / split
    path = directory / "frames.jsonl"
    data = rows(path)
    key = next(k for k in inputs.frames if k.episode_id == data[0]["episode_id"])
    target = open_training_targets(bundle, split, inputs).read(key)
    labels, instances = target.labels.copy(), target.instances.copy()
    if fault == "visible_occluded":
        labels[12, 17], instances[12, 17] = Label.PERSON, 11
        data[0]["labels"] = store_array(directory, labels)
        data[0]["instances"] = store_array(directory, instances)
    elif fault == "wrong_class":
        instances[labels == Label.PERSON] = 12
        data[0]["instances"] = store_array(directory, instances)
    elif fault == "bad_size":
        data[0]["labels"] = store_array(directory, labels[:-1])
    elif fault == "label":
        labels[3, 3] = 6
        data[0]["labels"] = store_array(directory, labels)
    else:
        z_m = target.z_m.copy()
        z_m[target.depth_valid] = -1.
        data[0]["z_m"] = store_array(directory, z_m)
    save_rows(path, data)
    with pytest.raises(ContractError, match=code):
        open_training_targets(bundle, split, inputs).read(key)


def test_dataset_hash_covers_paths_provenance_and_split_bytes(bundle):
    metadata = json.loads((bundle / "dataset.json").read_bytes())
    digest = metadata.pop("content_sha256")
    # Independent implementation of the public digest, including canonical header and POSIX file names.
    header = (json.dumps(metadata, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode()
    content = {"dataset.json": header}
    for path in bundle.rglob("*"):
        if path.is_file() and path.name != "dataset.json":
            content[path.relative_to(bundle).as_posix()] = path.read_bytes()
    encoded = b"".join(k.encode() + b"\0" + hashlib.sha256(v).digest() for k, v in sorted(content.items()))
    assert hashlib.sha256(encoded).hexdigest() == digest
    metadata["episodes"][0]["annotation_source"] = "another-annotator"
    (bundle / "dataset.json").write_text(json.dumps(dict(metadata, content_sha256=digest)), encoding="utf8")
    with pytest.raises(ContractError, match="dataset_checksum"):
        verify_dataset(bundle)


def test_unknown_semantics_and_nested_prediction_payload_are_explicit(bundle, tmp_path):
    inputs = open_inputs(bundle / "inputs")
    directory = tmp_path / "predictions"
    predict_example(inputs, directory)
    mono = next(row for row in read_predictions(directory, "semantic", inputs) if row.key == MONO)
    assert mono.labels[0, 0] == Label.IGNORE and not mono.valid[0, 0]
    assert mono.reason[0, 0] == Reason.POOR_IMAGE and np.isnan(mono.confidence[0, 0])
    path = directory / "geometry.jsonl"
    data = rows(path)
    data[0]["z_m"]["truth_xyz_m"] = [4., -.4, -.2]
    save_rows(path, data)
    with pytest.raises(ContractError, match="unexpected_field"):
        list(read_predictions(directory, "geometry", inputs))
