"""The photoreal student as a live view: the flight picture in, the same picture as a photograph out.

The student (intelligence/training/drone_urban/photoreal_student.py, exported to ONNX) learned SDXL's repainting of the reality
view's 3D flight picture, so where each road user, building and the lake stand is the 3D scene's and only the look is
the photograph's. This worker runs in the camera detection environment (ONNX Runtime with DirectML, no image
libraries): the server decodes the browser's JPEG and hands the pixels over shared memory, one picture at a time.

    python -m intelligence.inference.drone.photoreal_view <input block> <output block> [package folder]

Each line on stdin, {"width": w, "height": h}, says a w x h RGB picture (uint8) stands at the start of the input block;
the photograph is written at the start of the output block and the line
{"result": {"ms": ..., "provider": ..., "precision": "half" or "full"}} answers it ({"error": ...} when it cannot).
The picture has the shape of the place it fills on the viewer's screen (the operator's reconstruction stands in a
pane that is as often tall as wide): each side a multiple of 16 from `SIDES[0]` to `SIDES[1]`, and no more pixels
than a picture `WIDTHS[1]` wide at the height the student learned at.
"""
import hashlib
import json
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
PACKAGE = ROOT / "models/visual_models/photoreal_student_v1"
MANIFEST = "photoreal_student.json"
WIDTHS = (256, 1280)
SIDES = (256, 1280)


def fits(width, height, student_height):
    """Whether a picture of this size can be painted: sides of multiples of 16 within `SIDES` (a student that learned
    at a lower height paints from that height), and no more pixels than the widest picture at the student's height."""
    return (width % 16 == 0 and height % 16 == 0 and SIDES[0] <= width <= SIDES[1]
            and min(SIDES[0], student_height) <= height <= SIDES[1] and width * height <= WIDTHS[1] * student_height)


def read_manifest(package=PACKAGE):
    return json.loads((package / MANIFEST).read_text(encoding="utf-8"))


class PhotorealStudent:
    """The student's ONNX sessions, on the GPU through DirectML where the runtime sees one.

    The graph takes any height and width, but DirectML plans and fuses it only for the sizes it is told when a session
    is made, and a session handed a second size keeps planning again. So each size the viewers' windows send gets a
    session of its own, made for that size in a fraction of a second, and the last few are kept. On DirectML the
    package's half precision graph is used where it has one: its photographs differ from the full precision graph's
    by at most one grey level in 255, and it paints a 896 x 512 picture in about half the time.
    """

    KEEP = 3

    def __init__(self, package=PACKAGE):
        import onnxruntime as ort
        self.ort = ort
        self.manifest = read_manifest(package)
        self.gpu = "DmlExecutionProvider" in ort.get_available_providers()
        half = self.manifest.get("half") if self.gpu else None
        chosen = half or self.manifest
        self.graph = (package / chosen["artifact"]).read_bytes()
        if hashlib.sha256(self.graph).hexdigest() != chosen["sha256"]:
            raise RuntimeError("Photoreal student checksum mismatch")
        if self.manifest["channels"] != 3:
            raise RuntimeError("A live view reads the picture alone: the student must not need a class map")
        self.dtype = np.float16 if half else np.float32
        self.precision = "half" if half else "full"
        self.width, self.height = self.manifest["size"]
        self.sessions = {}
        # The session of the learned size is made at once, so a graph or runtime that cannot run shows at the start.
        session = self.session_for(self.width, self.height)
        self.provider = session.get_providers()[0]
        self.input = session.get_inputs()[0].name
        # A graph of the picture's own bytes (uint8, h x w x 3 in and out) scales them itself, on the GPU; an older
        # one takes -1..1 floats, channel first.
        self.bytes = session.get_inputs()[0].type == "tensor(uint8)"

    def session_for(self, width, height):
        """The session planned for pictures of this size, the least recently used let go."""
        session = self.sessions.pop((width, height), None)
        if session is None:
            options = self.ort.SessionOptions()
            providers = ["CPUExecutionProvider"]
            if self.gpu:
                # DirectML runs a graph of fixed shapes in sequence without the memory pattern.
                options.enable_mem_pattern = False
                options.execution_mode = self.ort.ExecutionMode.ORT_SEQUENTIAL
                providers = ["DmlExecutionProvider", "CPUExecutionProvider"]
            # The free sides of the exported graph are named so (photoreal_student.py export).
            options.add_free_dimension_override_by_name("height", height)
            options.add_free_dimension_override_by_name("width", width)
            session = self.ort.InferenceSession(self.graph, options, providers=providers)
            while len(self.sessions) >= self.KEEP:
                self.sessions.pop(next(iter(self.sessions)))
        self.sessions[(width, height)] = session
        return session

    def paint(self, rgb):
        """A uint8 (h, w, 3) picture of a size that `fits` to its photograph, uint8 (h, w, 3)."""
        if rgb.ndim != 3 or rgb.shape[2] != 3 or not fits(rgb.shape[1], rgb.shape[0], self.height):
            raise ValueError("Unexpected picture size")
        session = self.session_for(rgb.shape[1], rgb.shape[0])
        if self.bytes:
            return session.run(None, {self.input: rgb[None]})[0][0]
        x = ((rgb.astype(np.float32).transpose(2, 0, 1)[None] / 127.5) - 1).astype(self.dtype)
        y = session.run(None, {self.input: x})[0][0].astype(np.float32)
        return np.clip((y + 1) * 127.5 + .5, 0, 255).astype(np.uint8).transpose(1, 2, 0)


def _worker():
    from multiprocessing import shared_memory
    blocks = [shared_memory.SharedMemory(name=name) for name in sys.argv[1:3]]
    try:
        student = PhotorealStudent(Path(sys.argv[3]) if len(sys.argv) > 3 else PACKAGE)
        for line in sys.stdin:
            try:
                request = json.loads(line)
                width, height = int(request["width"]), int(request["height"])
                if width * height * 3 > min(block.size for block in blocks):
                    raise ValueError("Picture larger than the shared blocks")
                started = time.perf_counter()
                picture = np.ndarray((height, width, 3), np.uint8, buffer=blocks[0].buf)
                painted = student.paint(picture)
                np.ndarray((height, width, 3), np.uint8, buffer=blocks[1].buf)[:] = painted
                answer = {"result": {"ms": (time.perf_counter() - started) * 1000, "provider": student.provider,
                                     "precision": student.precision}}
            except ValueError as error:
                answer = {"error": "invalid_picture", "detail": str(error)}
            except Exception as error:  # noqa: BLE001 - the server is told and the worker goes on
                answer = {"error": "model_unavailable", "detail": str(error)[:200]}
            print(json.dumps(answer), flush=True)
    finally:
        for block in blocks:
            block.close()


if __name__ == "__main__":
    _worker()
