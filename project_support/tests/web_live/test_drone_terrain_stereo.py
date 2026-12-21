import json
from pathlib import Path

import numpy as np
import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from ai_eng.drone_urban.terrain_stereo import (
    MODEL_ID,
    MODEL_NAME,
    PAIR_BYTES,
    SIDE,
    TerrainStereo,
    calibrated_views,
    wall_planes,
)
from communication.web.domains.drone.urban_routes import add_urban_routes

ROOT = Path(__file__).resolve().parents[3]
RIG = json.loads(
    (
        ROOT
        / "digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json"
    ).read_bytes()
)["models"]["camera"]["reality_cameras"]


def stereo_input():
    return {"rig": RIG, "poses": [[0, 5.5, 0, 0, 0, 0, 4], [1.4, 5.5, 0, 0, 0, 0, 4.5]], "flank": 1}


def test_calibration_uses_distinct_pupils_and_requires_finite_translated_exposures():
    meta = stereo_input()
    views, _, _ = calibrated_views(meta)
    np.testing.assert_allclose(views[0][0][1], [0, 5.45, 0], atol=1e-5)
    np.testing.assert_allclose(views[0][1][2], [-1, 0, 0], atol=1e-6)
    meta["poses"][1] = [0, 5.5, 0, 90, 0, 0, 4.5]
    assert TerrainStereo(None).estimate(bytes(PAIR_BYTES), meta)["mode"] == "insufficient_parallax"
    meta["poses"][1][2] = float("nan")
    with pytest.raises(ValueError):
        calibrated_views(meta)


def test_one_plane_with_a_large_unobserved_gap_keeps_separate_visible_faces():
    x, y = np.meshgrid(np.r_[np.arange(0, 4, 0.25), np.arange(9, 13, 0.25)], np.arange(0, 4, 0.33))
    points = np.stack((x.ravel(), y.ravel(), np.full(x.size, -4.0)), axis=1)
    walls = wall_planes(points, np.tile([0.0, 0.0, 1.0], (x.size, 1)))
    assert len(walls) == 2
    assert all(2.8 < abs(b - a) < 4 and abs(z + 4) < 0.01 and h > 3 for a, _, z, b, _, h in walls)


def test_stereo_route_bounds_bad_requests_and_reports_missing_weights():
    from types import SimpleNamespace

    def missing(body, meta):
        raise FileNotFoundError()

    router = APIRouter()
    add_urban_routes(router, SimpleNamespace(terrain_stereo=SimpleNamespace(estimate=missing)))
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    url = "/urban/terrain-stereo"
    headers = {"content-type": "application/vnd.aerodt.stereo-atlas.v1", "x-aerodt-stereo": "{}"}
    assert client.post(url, content=b"").status_code == 415
    assert (
        client.post(url, headers={**headers, "origin": "https://invalid.example"}, content=b"").status_code
        == 403
    )
    assert client.post(url, headers=headers, content=b"x" * (PAIR_BYTES * 3 // 2 + 1)).status_code == 413
    assert client.post(url, headers=headers, content=bytes(PAIR_BYTES)).status_code == 503


def test_installed_neural_stereo_recovers_an_unmapped_incline_without_scene_depth():
    weights = ROOT / "data/workspace/models/drone_urban/pretrained" / MODEL_NAME
    if not weights.is_file():
        pytest.skip("Install the pinned HITNet graph for optical integration")
    pytest.importorskip("onnxruntime")
    meta = stereo_input()
    # Raycast two fisheye RGB exposures of an infinite, textured 9-degree ramp.
    # Geometry is used only to synthesize the photographs and score the result.
    line = (np.arange(SIDE) + 0.5) * 2 / SIDE - 1
    u, v = np.meshgrid(line, -line)
    r = np.hypot(u, v)
    a = r * np.deg2rad(98)
    k = np.sin(a) / r
    atlases = []
    witness = [-1.3, 5.5, 0, 0, 0, 0, 3.5]
    for e, h, n, *_ in [*meta["poses"], witness]:
        atlas = np.zeros((2 * SIDE, 2 * SIDE), dtype=np.uint8)
        for cam, mount in enumerate(RIG["mounts"]):
            direction, up = np.array(mount["direction_frd"]), np.array(mount["image_up_frd"])
            ray = (
                np.cos(a)[..., None] * direction
                + (u * k)[..., None] * np.cross(direction, up)
                + (v * k)[..., None] * up
            )
            df, dr, dd = mount["offset_frd_m"]
            # x=east, y=height, z=south. Plane height is .45+.16*x.
            ox, oy, oz = e + dr, h - dd, -n - df
            dist = (0.45 + 0.16 * ox - oy) / np.where(
                np.abs(-ray[:, :, 2] - 0.16 * ray[:, :, 1]) < 1e-7, 1e-7, -ray[:, :, 2] - 0.16 * ray[:, :, 1]
            )
            x, z = ox + dist * ray[:, :, 1], oz - dist * ray[:, :, 0]
            shade = (
                123
                + 32 * np.sin(3 * x + 0.4 * z)
                + 31 * np.cos(2.4 * z - 0.3 * x)
                + 23 * np.sin(4.8 * x + 5.4 * z)
                + 17 * np.cos(9.2 * z - 4.1 * x)
            )
            row, col = divmod(cam, 2)
            atlas[row * SIDE : (row + 1) * SIDE, col * SIDE : (col + 1) * SIDE] = np.where(
                (r < 1) & (dist > 0), shade.clip(0, 255), 40
            )
        atlases.append(atlas.tobytes())
    estimator = TerrainStereo(weights)
    body = b"".join(atlases[:2]) + bytes(2 * 128 * 128)
    result = estimator.estimate(body, meta)
    assert result["model"] == MODEL_ID and result["mode"] == "motion"
    central = [(i + 0.5, h) for i, j, h, _ in result["cells"] if abs(i) < 5 and abs(j) < 6]
    assert len(central) > 35
    x, h = np.array(central).T
    assert np.median(np.abs(h - (0.45 + 0.16 * x))) < 0.16
    assert abs(np.polyfit(x, h, 1)[0] - 0.16) < 0.035
    verified = estimator.estimate(body + atlases[2] + bytes(128 * 128), {**meta, "witness": witness})
    assert verified["witnessed"] and len(verified["cells"]) > 35
    unmatched = estimator.estimate(
        body + bytes([100]) * (2 * SIDE) ** 2 + bytes(128 * 128), {**meta, "witness": witness}
    )
    assert unmatched["cells"] == unmatched["walls"] == []
    marked = estimator.estimate(b"".join(atlases[:2]) + bytes([1]) * (2 * 128 * 128), meta)
    assert marked["cells"] == marked["walls"] == []
