"""The reality view's 실사화 on the server: the photoreal student in a process of its own on the camera detection
Python (platform/server/web_dashboard/photoreal_process.py, intelligence/inference/drone/photoreal_view.py).

The round trip through the worker needs that Python with ONNX Runtime and the ONNX package to write a small graph;
without them it is skipped. The checks of the server's own refusals run anywhere.
"""
import hashlib
import io
import json
import os
import time
from pathlib import Path

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from user_application.apps.web_dashboard.photoreal_process import (
    PhotorealProcess, PhotorealUnavailable, add_photoreal_routes)

ROOT = Path(__file__).resolve().parents[2]
DETECTION_PYTHON = ROOT / "data/workspace/environment/camera_detection/Scripts/python.exe"


def jpeg(size=(896, 512), colour=(90, 120, 60)):
    output = io.BytesIO()
    Image.new("RGB", size, colour).save(output, "JPEG", quality=90)
    return output.getvalue()


def package_of(folder, graph, size=(320, 16), channels=3, half=None):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "student.onnx").write_bytes(graph)
    manifest = {"id": "photoreal_student_test", "artifact": "student.onnx", "sha256": hashlib.sha256(graph).hexdigest(),
                "channels": channels, "size": list(size)}
    if half is not None:
        (folder / "student_half.onnx").write_bytes(half)
        manifest["half"] = {"artifact": "student_half.onnx", "sha256": hashlib.sha256(half).hexdigest()}
    (folder / "photoreal_student.json").write_text(json.dumps(manifest), encoding="utf8")
    return folder


def identity(half=False):
    """A graph of the student's contract: (1, 3, h, w) of any size in -1..1 to the same, here the identity."""
    from onnx import TensorProto, helper
    kind = TensorProto.FLOAT16 if half else TensorProto.FLOAT
    graph = helper.make_model(helper.make_graph(
        [helper.make_node("Identity", ["picture"], ["photo"])], "student",
        [helper.make_tensor_value_info("picture", kind, [1, 3, "height", "width"])],
        [helper.make_tensor_value_info("photo", kind, [1, 3, "height", "width"])]),
        opset_imports=[helper.make_opsetid("", 17)])
    graph.ir_version = 8
    return graph.SerializeToString()


def test_without_a_student_nothing_is_offered_and_nothing_is_painted(tmp_path):
    process = PhotorealProcess(package=tmp_path / "none")
    assert process.describe()["ready"] is False
    with pytest.raises(PhotorealUnavailable):
        process.paint(jpeg())


def test_the_route_paints_only_same_site_jpegs_of_sizes_the_student_takes(tmp_path):
    process = PhotorealProcess(package=package_of(tmp_path / "package", b"graph"), python=__file__)
    app, router = FastAPI(), APIRouter(prefix="/api/v1/drone")
    add_photoreal_routes(router, process)
    app.include_router(router)
    client = TestClient(app)
    described = client.get("/api/v1/drone/urban/photoreal").json()
    assert described["ready"] is True and described["size"] == [320, 16] and described["loaded"] is False
    assert described["widths"] == [256, 1280] and described["sides"] == [256, 1280]
    url = "/api/v1/drone/urban/photoreal"
    assert client.post(url, content=jpeg((320, 16)), headers={"Content-Type": "image/png"}).status_code == 415
    assert client.post(url, content=jpeg((320, 16)), headers={"Content-Type": "image/jpeg",
                                                             "Sec-Fetch-Site": "cross-site"}).status_code == 403
    # Sides that are not multiples of 16 or out of reach, more pixels than the widest picture at the student's
    # height, or not a picture: refused before any process is started.
    for size in ((330, 16), (320, 24), (240, 16), (1296, 16), (1280, 32), (320, 1296)):
        assert client.post(url, content=jpeg(size), headers={"Content-Type": "image/jpeg"}).status_code == 422, size
    assert client.post(url, content=b"not a picture", headers={"Content-Type": "image/jpeg"}).status_code == 422
    assert process.process is None


def test_each_picture_size_gets_a_session_of_its_own_and_the_last_few_are_kept(tmp_path):
    pytest.importorskip("onnxruntime")
    pytest.importorskip("onnx")
    import numpy as np
    from intelligence.inference.drone.photoreal_view import PhotorealStudent
    student = PhotorealStudent(package_of(tmp_path / "package", identity(), half=identity(half=True)))
    # The half precision graph is DirectML's; on the CPU the full one runs.
    assert student.precision == ("half" if student.gpu else "full")
    assert list(student.sessions) == [(320, 16)], "the learned size's session is made at the start"
    for width in (256, 512, 640):
        painted = student.paint(np.full((16, width, 3), 77, np.uint8))
        assert painted.shape == (16, width, 3) and abs(int(painted[8, 8, 0]) - 77) <= 1
    assert list(student.sessions) == [(256, 16), (512, 16), (640, 16)], "the least recently used session is let go"
    student.paint(np.full((16, 512, 3), 77, np.uint8))
    assert list(student.sessions) == [(256, 16), (640, 16), (512, 16)]
    # A pane that stands upright sends a picture taller than it is wide, with no more pixels than the widest one.
    tall = student.paint(np.full((64, 320, 3), 77, np.uint8))
    assert tall.shape == (64, 320, 3) and abs(int(tall[40, 8, 0]) - 77) <= 1
    assert list(student.sessions) == [(640, 16), (512, 16), (320, 64)]
    with pytest.raises(ValueError):
        student.paint(np.full((80, 320, 3), 77, np.uint8))


def test_a_graph_of_the_picture_s_bytes_is_handed_them_as_they_are(tmp_path):
    pytest.importorskip("onnxruntime")
    pytest.importorskip("onnx")
    import numpy as np
    from onnx import TensorProto, helper
    from intelligence.inference.drone.photoreal_view import PhotorealStudent
    # photoreal_student.py export: a student of the picture alone takes and gives uint8 (1, h, w, 3) and scales them
    # in the graph itself.
    graph = helper.make_model(helper.make_graph(
        [helper.make_node("Identity", ["picture"], ["photo"])], "student",
        [helper.make_tensor_value_info("picture", TensorProto.UINT8, [1, "height", "width", 3])],
        [helper.make_tensor_value_info("photo", TensorProto.UINT8, [1, "height", "width", 3])]),
        opset_imports=[helper.make_opsetid("", 17)])
    graph.ir_version = 8
    student = PhotorealStudent(package_of(tmp_path / "package", graph.SerializeToString()))
    picture = np.random.default_rng(1).integers(0, 256, (16, 320, 3), dtype=np.uint8)
    assert student.bytes and np.array_equal(student.paint(picture), picture)


@pytest.mark.skipif(not DETECTION_PYTHON.is_file(), reason="needs the camera detection Python")
def test_a_picture_goes_through_the_worker_and_comes_back_as_its_size(tmp_path):
    pytest.importorskip("onnx")
    process = PhotorealProcess(package=package_of(tmp_path / "package", identity(), half=identity(half=True)))
    process.IDLE_S = 1.
    try:
        for size in ((320, 16), (512, 16), (256, 48)):
            painted, ms = process.paint(jpeg(size, (200, 40, 120)))
            with Image.open(io.BytesIO(painted)) as image:
                assert image.format == "JPEG" and image.size == size, "a pane of another shape keeps it"
                red, green, blue = image.convert("RGB").getpixel((16, 8))
            assert abs(red - 200) < 8 and abs(green - 40) < 8 and abs(blue - 120) < 8, "the identity gives it back"
        assert ms >= 0 and process.describe()["loaded"] and process.provider in ("DmlExecutionProvider", "CPUExecutionProvider")
        assert process.describe()["precision"] == ("half" if process.provider == "DmlExecutionProvider" else "full")
        # Left idle, the worker is let go with its share of the graphics card; the next picture starts it again.
        deadline = time.monotonic() + 5
        while (process.process is not None or process.blocks is not None) and time.monotonic() < deadline:
            time.sleep(.05)
        assert process.process is None and process.blocks is None
        assert process.paint(jpeg((320, 16)))[0][:2] == bytes((0xFF, 0xD8)), "started again, a JPEG comes back"
    finally:
        process.close()
    assert process.process is None and process.blocks is None
