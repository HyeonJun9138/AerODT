"""Read only inputs/calibration.json, inputs/frames.jsonl and their RGB assets."""
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from types import MappingProxyType

import numpy as np
from PIL import Image

from digital_twin.contracts.landing_camera import Calibration, CameraInput, ContractError, FrameKey
from .camera_files import Asset, KEY_FIELDS, checksum, fields_of, frame_key, identifier, integer, read_json, records


@dataclass(frozen=True, slots=True)
class StereoRig:
    rig_id: str
    left_calibration_id: str
    right_calibration_id: str
    max_skew_ns: int


@dataclass(frozen=True, slots=True)
class StereoExposure:
    rig_id: str
    pair_id: str
    mate: FrameKey


@dataclass(frozen=True, slots=True)
class FrameRecord:
    key: FrameKey
    capture_ns: int
    clock_kind: str
    width_px: int
    height_px: int
    calibration_id: str | None
    quality: str
    stereo: StereoExposure | None
    rgb: Asset

    @property
    def shape(self):
        return self.height_px, self.width_px


REFERENCE_FIELDS = KEY_FIELDS + " capture_ns calibration_id width_px height_px rgb_sha256"


def reference_record(frame):
    key = frame.key
    return {"episode_id": key.episode_id, "camera_id": key.camera_id, "frame_id": key.frame_id,
            "capture_ns": frame.capture_ns, "calibration_id": frame.calibration_id,
            "width_px": frame.width_px, "height_px": frame.height_px, "rgb_sha256": frame.rgb.sha256}


def check_reference(row, inputs):
    key = frame_key(row)
    frame = inputs.frames.get(key)
    if frame is None:
        raise ContractError("frame_key", key)
    if (integer(row["capture_ns"], "capture_ns") != frame.capture_ns or row["calibration_id"] != frame.calibration_id
            or integer(row["height_px"], "image_size", 1) != frame.height_px
            or integer(row["width_px"], "image_size", 1) != frame.width_px
            or checksum(row["rgb_sha256"]) != frame.rgb.sha256):
        raise ContractError("frame_reference", key)
    return frame


def _calibrations(path):
    data = read_json(path)
    fields_of(data, "cameras stereo_rigs")
    if not isinstance(data["cameras"], list) or not isinstance(data["stereo_rigs"], list):
        raise ContractError("calibration", path)
    cameras, rigs = {}, {}
    for row in data["cameras"]:
        fields_of(row, "calibration_id camera_id width_px height_px fx_px fy_px cx_px cy_px "
                       "lens_model distortion T_body_from_camera", versioned=False)
        cid = identifier(row["calibration_id"], "calibration_id")
        identifier(row["camera_id"], "camera_id")
        if cid in cameras:
            raise ContractError("calibration_id", f"duplicate {cid}")
        try:
            cameras[cid] = Calibration(**row)
        except ContractError:
            raise
        except (TypeError, ValueError) as exc:
            raise ContractError("calibration", cid) from exc
    for row in data["stereo_rigs"]:
        fields_of(row, "rig_id left_calibration_id right_calibration_id max_skew_ns", versioned=False)
        rig = StereoRig(**row)
        identifier(rig.rig_id, "rig_id")
        integer(rig.max_skew_ns, "max_skew_ns")
        left = cameras.get(identifier(rig.left_calibration_id, "calibration_id"))
        right = cameras.get(identifier(rig.right_calibration_id, "calibration_id"))
        if not left or not right or left.camera_id == right.camera_id or rig.rig_id in rigs:
            raise ContractError("stereo_rig", rig.rig_id)
        # v1 uses a left/right rig. The right centre lies on the positive
        # optical-x side of the left camera, including for unrectified pairs.
        a, b = np.asarray(left.T_body_from_camera), np.asarray(right.T_body_from_camera)
        if a[:3, 0] @ (b[:3, 3] - a[:3, 3]) <= 0:
            raise ContractError("stereo_rig", f"reversed or zero baseline in {rig.rig_id}")
        rigs[rig.rig_id] = rig
    return cameras, rigs


def _frame(row, directory, cameras):
    fields_of(row, KEY_FIELDS + " capture_ns clock_kind width_px height_px pixel_order "
                               "quality calibration_id stereo rgb")
    key = frame_key(row)
    capture = integer(row["capture_ns"], "capture_ns")
    width = integer(row["width_px"], "image_size", 1)
    height = integer(row["height_px"], "image_size", 1)
    if row["pixel_order"] != "RGB":
        raise ContractError("pixel_order", key)
    if row["clock_kind"] not in ("simulation", "monotonic", "utc"):
        raise ContractError("clock_kind", key)
    if row["quality"] not in ("nominal", "degraded", "placeholder"):
        raise ContractError("quality", key)
    cid = row["calibration_id"]
    if cid is not None:
        camera = cameras.get(identifier(cid, "calibration_id"))
        if camera is None or camera.camera_id != key.camera_id:
            raise ContractError("calibration_camera", key)
        if (width, height) != (camera.width_px, camera.height_px):
            raise ContractError("calibration_size", key)
    pair = row["stereo"]
    if pair is not None:
        fields_of(pair, "rig_id pair_id mate_camera_id mate_frame_id", versioned=False)
        mate = FrameKey(key.episode_id, identifier(pair["mate_camera_id"], "camera_id"),
                        integer(pair["mate_frame_id"], "frame_id"))
        pair = StereoExposure(identifier(pair["rig_id"], "rig_id"), identifier(pair["pair_id"], "pair_id"), mate)
    return FrameRecord(key, capture, row["clock_kind"], width, height, cid, row["quality"],
                       pair, Asset.parse(row["rgb"], directory, "rgb"))


def _check_pairs(frames, rigs):
    pairs = set()
    for frame in frames.values():
        pair = frame.stereo
        if pair is None:
            continue
        rig, other = rigs.get(pair.rig_id), frames.get(pair.mate)
        if (rig is None or other is None or other.stereo is None or other.stereo.mate != frame.key
                or other.stereo.pair_id != pair.pair_id or other.stereo.rig_id != pair.rig_id
                or {frame.calibration_id, other.calibration_id} !=
                   {rig.left_calibration_id, rig.right_calibration_id}):
            raise ContractError("stereo_pair", frame.key)
        if abs(frame.capture_ns - other.capture_ns) > rig.max_skew_ns:
            raise ContractError("stereo_skew", frame.key)
        if frame.calibration_id == rig.left_calibration_id:
            pair_key = frame.key.episode_id, pair.pair_id
            if pair_key in pairs:
                raise ContractError("stereo_pair", f"reused {pair_key}")
            pairs.add(pair_key)


class InputSequence:
    def __init__(self, directory, frames, cameras, rigs):
        self._directory = directory
        self.frames = MappingProxyType(frames)
        self.calibrations = MappingProxyType(cameras)
        self.rigs = MappingProxyType(rigs)

    def mate(self, key):
        stereo = self.frames[key].stereo
        return None if stereo is None else stereo.mate

    def read(self, key) -> CameraInput:
        frame = self.frames[key]
        encoded = frame.rgb.read(self._directory, "rgb")
        try:
            with Image.open(BytesIO(encoded)) as image:
                # Pillow also exposes 16-bit truecolour PNGs as RGB after conversion.
                if (image.format != "PNG" or encoded[24:26] != bytes((8, 2)) or image.mode != "RGB"
                        or "transparency" in image.info or getattr(image, "n_frames", 1) != 1):
                    raise ContractError("pixel_order", key)
                if image.size != (frame.width_px, frame.height_px):
                    raise ContractError("image_size", key)
                rgb = np.asarray(image)
        except OSError as exc:
            raise ContractError("image_decode", key) from exc
        return CameraInput(key, frame.capture_ns, frame.clock_kind, frame.quality,
                           self.calibrations.get(frame.calibration_id), rgb)


def open_inputs(directory) -> InputSequence:
    """Check the full index/pairs now, verify and decode only each requested image on read."""
    directory = Path(directory)
    cameras, rigs = _calibrations(directory / "calibration.json")
    frames, last, clocks = {}, {}, {}
    for row in records(directory / "frames.jsonl"):
        frame = _frame(row, directory, cameras)
        key = frame.key
        if key in frames:
            raise ContractError("duplicate_key", key)
        if clocks.setdefault(key.episode_id, frame.clock_kind) != frame.clock_kind:
            raise ContractError("clock_kind", key.episode_id)
        stream = key.episode_id, key.camera_id
        if frame.capture_ns <= last.get(stream, -1):
            raise ContractError("capture_order", key)
        last[stream] = frame.capture_ns
        frames[key] = frame
    _check_pairs(frames, rigs)
    return InputSequence(directory, frames, cameras, rigs)
