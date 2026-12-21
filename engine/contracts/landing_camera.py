"""Offline landing-camera v1. Optical axes are right/down/forward, body axes forward/left/up."""
from __future__ import annotations

from dataclasses import dataclass, replace
from enum import IntEnum

import numpy as np


SCHEMA_VERSION = 1
LABEL_VERSION = 1


class Label(IntEnum):
    BACKGROUND = 0
    LANDING_SURFACE = 1
    MARKING = 2
    PERSON = 3
    CART = 4
    OTHER_VISIBLE_OBSTACLE = 5
    IGNORE = 255


class Reason(IntEnum):
    VALID = 0
    MISSING_MATE = 1
    EXPOSURE_SKEW = 2
    NO_CALIBRATION = 3
    LOW_TEXTURE = 4
    OCCLUDED = 5
    INVALID_DISPARITY = 6
    OUTSIDE_PROJECTION = 7
    POOR_IMAGE = 8
    ABSTAINED = 9


class ContractError(ValueError):
    """Machine-readable reason plus the offending field, frame or file."""

    def __init__(self, code: str, detail: object):
        self.code = code
        super().__init__(f"{code}: {detail}")


@dataclass(frozen=True, slots=True)
class FrameKey:
    episode_id: str
    camera_id: str
    frame_id: int


@dataclass(frozen=True, slots=True)
class Calibration:
    calibration_id: str  # versioned identity of this complete calibration
    camera_id: str
    width_px: int
    height_px: int
    fx_px: float
    fy_px: float
    cx_px: float
    cy_px: float
    lens_model: str
    distortion: tuple[float, ...]
    T_body_from_camera: tuple[tuple[float, ...], ...]

    def __post_init__(self):
        if not isinstance(self.lens_model, str) or not isinstance(self.distortion, (list, tuple)):
            raise ContractError("lens_model", self.calibration_id)
        try:
            object.__setattr__(self, "distortion", tuple(self.distortion))
            object.__setattr__(self, "T_body_from_camera", tuple(tuple(r) for r in self.T_body_from_camera))
        except TypeError as exc:
            raise ContractError("calibration", self.calibration_id) from exc
        for size in (self.width_px, self.height_px):
            if type(size) is not int or size <= 0:
                raise ContractError("calibration_size", self.calibration_id)
        optics = (self.fx_px, self.fy_px, self.cx_px, self.cy_px, *self.distortion)
        if (not all(type(v) in (float, int) and np.isfinite(v) for v in optics)
                or min(self.fx_px, self.fy_px) <= 0):
            raise ContractError("intrinsics", self.calibration_id)
        if {"pinhole": 0, "brown_conrady": 5}.get(self.lens_model) != len(self.distortion):
            raise ContractError("lens_model", self.calibration_id)
        try:
            transform = np.asarray(self.T_body_from_camera)
        except ValueError as exc:
            raise ContractError("extrinsics", self.calibration_id) from exc
        if (transform.shape != (4, 4) or transform.dtype.kind not in "ifu"
                or not np.isfinite(transform).all() or not np.array_equal(transform[3], [0, 0, 0, 1])):
            raise ContractError("extrinsics", self.calibration_id)
        rot = transform[:3, :3]
        if (not np.allclose(rot.T @ rot, np.eye(3), rtol=0, atol=1e-6)
                or abs(np.linalg.det(rot) - 1.) > 1e-6):
            raise ContractError("extrinsics", self.calibration_id)

    def project_body(self, point_m) -> tuple[float, float, float]:
        """Return continuous (u, v, optical z in m). Integer coordinates are pixel centres."""
        transform = np.asarray(self.T_body_from_camera)
        x, y, z = transform[:3, :3].T @ (np.asarray(point_m) - transform[:3, 3])
        if not np.isfinite((x, y, z)).all() or z <= 0:
            raise ContractError("projection", "point outside forward half-space")
        x, y = x / z, y / z
        if self.lens_model == "brown_conrady":
            k1, k2, p1, p2, k3 = self.distortion
            r2 = x*x + y*y
            radial = 1 + r2*(k1 + r2*(k2 + r2*k3))
            x, y = (x*radial + 2*p1*x*y + p2*(r2 + 2*x*x),
                    y*radial + p1*(r2 + 2*y*y) + 2*p2*x*y)
        return float(self.fx_px*x + self.cx_px), float(self.fy_px*y + self.cy_px), float(z)

    def crop_resize(self, crop_xywh, output_wh, calibration_id: str) -> Calibration:
        """Crop first, then resample pixel centres (half-pixel resize convention)."""
        x, y, w, h = crop_xywh
        width, height = output_wh
        if (not all(type(v) is int for v in (x, y, w, h, width, height))
                or min(w, h, width, height) <= 0 or min(x, y) < 0
                or x + w > self.width_px or y + h > self.height_px):
            raise ContractError("crop", crop_xywh)
        if not calibration_id or calibration_id == self.calibration_id:
            raise ContractError("calibration_id", "derived raster needs a new calibration ID")
        sx, sy = width / w, height / h
        return replace(self, calibration_id=calibration_id, width_px=width, height_px=height,
                       fx_px=self.fx_px*sx, fy_px=self.fy_px*sy,
                       cx_px=(self.cx_px - x + .5)*sx - .5, cy_px=(self.cy_px - y + .5)*sy - .5)


@dataclass(frozen=True, slots=True, eq=False)
class CameraInput:
    """The public model input. RGB is uint8 [height,width,3] in R,G,B order."""
    key: FrameKey
    capture_ns: int
    clock_kind: str
    quality: str
    calibration: Calibration | None
    rgb: np.ndarray


@dataclass(frozen=True, slots=True, eq=False)
class VisibleTarget:
    key: FrameKey
    labels: np.ndarray
    instances: np.ndarray
    z_m: np.ndarray | None
    depth_valid: np.ndarray | None

    @property
    def ignore(self):
        return self.labels == Label.IGNORE

    @property
    def landing_surface(self):
        return (self.labels == Label.LANDING_SURFACE) | (self.labels == Label.MARKING)


@dataclass(frozen=True, slots=True)
class VisibilityEvent:
    episode_id: str
    camera_id: str
    class_id: int
    instance_id: int
    kind: str
    start_ns: int
    end_ns: int


@dataclass(frozen=True, slots=True, eq=False)
class Prediction:
    """The original reference raster, exposure, calibration and source RGB digest bind both heads."""
    key: FrameKey
    capture_ns: int
    calibration_id: str | None
    rgb_sha256: str
    model_version: str
    valid: np.ndarray
    reason: np.ndarray


@dataclass(frozen=True, slots=True, eq=False)
class SemanticPrediction(Prediction):
    labels: np.ndarray
    confidence: np.ndarray


@dataclass(frozen=True, slots=True, eq=False)
class GeometryPrediction(Prediction):
    z_m: np.ndarray
