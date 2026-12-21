"""Versioned predictions in original camera pixels. Both readers use only the public frame index."""
from pathlib import Path

import numpy as np

from digital_twin.contracts.landing_camera import (
    ContractError, GeometryPrediction, LABEL_VERSION, Label, Reason, SCHEMA_VERSION, SemanticPrediction,
)
from .camera_files import (atomic_writer, check_array, check_depth, fields_of, identifier, json_bytes, read_array,
                           records, store_array)
from .camera_inputs import REFERENCE_FIELDS, check_reference, reference_record


def _planes(kind):
    if kind == "semantic":
        return {"valid": "?", "reason": "u1", "labels": "u1", "confidence": "<f4"}
    if kind == "geometry":
        return {"valid": "?", "reason": "u1", "z_m": "<f4"}
    raise ContractError("prediction_kind", kind)


def _check_values(prediction, frame, kind, planes):
    for name, dtype in planes.items():
        check_array(getattr(prediction, name), frame.shape, dtype, name)
    valid, reason = prediction.valid, prediction.reason
    if not np.isin(reason, list(Reason)).all() or not np.array_equal(reason == Reason.VALID, valid):
        raise ContractError("invalid_reason", frame.key)
    if kind == "geometry":
        check_depth(prediction.z_m, valid)
        if frame.stereo is None and valid.any():
            raise ContractError("monocular_depth", frame.key)
    else:
        labels, confidence = prediction.labels, prediction.confidence
        if (not np.isin(labels, list(Label)).all() or not np.array_equal(labels != Label.IGNORE, valid)):
            raise ContractError("semantic_mask", frame.key)
        if not (((0 <= confidence[valid]) & (confidence[valid] <= 1)).all() and np.isnan(confidence[~valid]).all()):
            raise ContractError("confidence", frame.key)


def _check_sequence(key, model_version, seen, previous_version):
    identifier(model_version, "model_version")
    if previous_version is not None and previous_version != model_version:
        raise ContractError("model_version", "mixed versions in one prediction stream")
    if key in seen:
        raise ContractError("duplicate_key", key)
    seen.add(key)
    return model_version


def read_predictions(directory, kind, inputs):
    """Read independent results, checking each exposure against inputs, without opening any targets."""
    directory = Path(directory)
    planes = _planes(kind)
    names = REFERENCE_FIELDS + " model_version " + " ".join(planes)
    if kind == "semantic":
        names += " label_version"
    seen, version = set(), None
    for row in records(directory / (kind + ".jsonl")):
        fields_of(row, names)
        frame = check_reference(row, inputs)
        version = _check_sequence(frame.key, row["model_version"], seen, version)
        if kind == "semantic" and (type(row["label_version"]) is not int or row["label_version"] != LABEL_VERSION):
            raise ContractError("unsupported_label_version", row["label_version"])
        values = {name: read_array(directory, row[name], frame.shape, dtype, name) for name, dtype in planes.items()}
        cls = SemanticPrediction if kind == "semantic" else GeometryPrediction
        result = cls(frame.key, frame.capture_ns, frame.calibration_id, frame.rgb.sha256, version, **values)
        _check_values(result, frame, kind, planes)
        yield result


def write_predictions(directory, kind, predictions, inputs):
    """Publish a complete JSONL in one rename. Prior readers retain their immutable content-addressed maps."""
    directory = Path(directory)
    planes = _planes(kind)
    cls = SemanticPrediction if kind == "semantic" else GeometryPrediction
    seen, version = set(), None
    with atomic_writer(directory / (kind + ".jsonl")) as stream:
        for result in predictions:
            if type(result) is not cls:
                raise ContractError("prediction_kind", type(result).__name__)
            frame = inputs.frames.get(result.key)
            if frame is None:
                raise ContractError("frame_key", result.key)
            row = reference_record(frame)
            row.update(schema_version=SCHEMA_VERSION, model_version=result.model_version,
                       capture_ns=result.capture_ns, calibration_id=result.calibration_id, rgb_sha256=result.rgb_sha256)
            check_reference(row, inputs)
            version = _check_sequence(result.key, result.model_version, seen, version)
            _check_values(result, frame, kind, planes)
            if kind == "semantic":
                row["label_version"] = LABEL_VERSION
            for name in planes:
                row[name] = store_array(directory, getattr(result, name))
            stream.write(json_bytes(row))
