"""The reality view's 실사화: the flight picture repainted as a photograph by the photoreal student, live.

The student runs in a process of its own on the camera detection Python (ONNX Runtime with DirectML), started the
first time a picture is asked for (intelligence/inference/drone/photoreal_view.py). This server decodes the browser's JPEG,
hands the pixels over two shared memory blocks and encodes the answer: the worker needs no image library. One picture
is painted at a time; a request that finds the student busy is refused (429) and the browser sends the next one.
"""
import io
import json
import os
import queue
import subprocess
import threading
import time
from multiprocessing import shared_memory
from pathlib import Path

from intelligence.inference.drone.photoreal_view import SIDES, WIDTHS, fits

ROOT = Path(__file__).resolve().parents[3]
PACKAGE = ROOT / "models/visual_models/photoreal_student_v1"
MAX_JPEG = 2 * 1024 * 1024


class PhotorealBusy(RuntimeError):
    pass


class PhotorealUnavailable(RuntimeError):
    pass


class PhotorealProcess:
    # A student left idle this long is let go, and with it its share of the graphics card; the next picture starts it
    # again (about a second).
    IDLE_S = 120.

    def __init__(self, python=None, package=PACKAGE):
        self.python = str(python or ROOT / "data/workspace/environment/camera_detection/Scripts/python.exe")
        self.package = package
        self.process = None
        self.blocks = None
        self.responses = None
        self.provider = None
        self.precision = None
        self.used = 0.
        self.lock = threading.Lock()

    def manifest(self):
        path = self.package / "photoreal_student.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None

    def describe(self):
        """The student's learned size, and the sizes a picture may have (intelligence photoreal_view.fits): each side within
        `sides`, and no more pixels than a picture of the widest of `widths` at the learned height."""
        manifest = self.manifest()
        ready = bool(manifest) and (self.package / manifest["artifact"]).is_file() and os.path.isfile(self.python)
        return dict(model_id=manifest.get("id") if manifest else None, ready=ready,
                    size=manifest.get("size") if manifest else None, widths=list(WIDTHS), sides=list(SIDES),
                    provider=self.provider,
                    precision=self.precision,
                    loaded=self.process is not None and self.process.poll() is None)

    def _start(self, size):
        if self.process is not None and self.process.poll() is None:
            return
        self.close()
        height = size[1]
        self.blocks = [shared_memory.SharedMemory(create=True, size=WIDTHS[1] * height * 3) for _ in range(2)]
        self.responses = queue.Queue(maxsize=1)
        self.process = subprocess.Popen(
            [self.python, "-u", "-m", "intelligence.inference.drone.photoreal_view", *(block.name for block in self.blocks),
             str(self.package)],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
            encoding="utf-8", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

        def read(process, responses):
            for line in process.stdout:
                responses.put(line)
            responses.put("")
        threading.Thread(target=read, args=(self.process, self.responses), daemon=True).start()
        threading.Thread(target=self._watch_idle, args=(self.process,), daemon=True).start()

    def _watch_idle(self, process):
        while process.poll() is None and self.process is process:
            time.sleep(min(10., self.IDLE_S / 4))
            if time.monotonic() - self.used > self.IDLE_S and self.lock.acquire(blocking=False):
                try:
                    if self.process is process and time.monotonic() - self.used > self.IDLE_S:
                        self.close()
                finally:
                    self.lock.release()

    def paint(self, jpeg):
        """A JPEG of a size the student paints to the JPEG of its photograph, with the worker's milliseconds.

        The pictures are decoded and encoded outside the student's turn, so a second request is made ready while the
        first is painted; it waits for its turn up to `WAIT_S` and is refused after that.
        """
        import numpy as np
        from PIL import Image
        manifest = self.manifest()
        if not manifest:
            raise PhotorealUnavailable("No photoreal student installed")
        if not 0 < len(jpeg) <= MAX_JPEG:
            raise ValueError("Unexpected picture size")
        try:
            with Image.open(io.BytesIO(jpeg)) as image:
                if image.format != "JPEG" or not fits(*image.size, manifest["size"][1]):
                    raise ValueError("Expected a JPEG with sides of multiples of 16, within the student's pixels")
                rgb = np.asarray(image.convert("RGB"))
        except OSError as error:
            raise ValueError("Invalid picture") from error
        painted, ms = self._turn(rgb, manifest["size"])
        output = io.BytesIO()
        Image.fromarray(painted).save(output, "JPEG", quality=88)
        return output.getvalue(), ms

    WAIT_S = 1.

    def _turn(self, rgb, size):
        import numpy as np
        if not self.lock.acquire(timeout=self.WAIT_S):
            raise PhotorealBusy("Photoreal student busy")
        try:
            self.used = time.monotonic()
            self._start(size)
            height, width = rgb.shape[:2]
            np.ndarray(rgb.shape, np.uint8, buffer=self.blocks[0].buf)[:] = rgb
            self.process.stdin.write(json.dumps({"width": width, "height": height}) + "\n")
            self.process.stdin.flush()
            try:
                line = self.responses.get(timeout=30)
            except queue.Empty:
                self.close()
                raise PhotorealUnavailable("Photoreal student timed out")
            if not line:
                self.close()
                raise PhotorealUnavailable("Photoreal student stopped")
            answer = json.loads(line)
            if "error" in answer:
                raise (ValueError if answer["error"] == "invalid_picture" else PhotorealUnavailable)(answer.get("detail", ""))
            self.provider = answer["result"]["provider"]
            self.precision = answer["result"].get("precision")
            return np.ndarray(rgb.shape, np.uint8, buffer=self.blocks[1].buf).copy(), answer["result"]["ms"]
        except (OSError, json.JSONDecodeError) as error:
            self.close()
            raise PhotorealUnavailable("Photoreal student stopped") from error
        finally:
            self.lock.release()

    def close(self):
        process, self.process = self.process, None
        if process is not None:
            try:
                process.stdin.close()
                process.wait(timeout=5)
            except Exception:  # noqa: BLE001
                process.kill()
        blocks, self.blocks = self.blocks, None
        for block in blocks or ():
            block.close()
            block.unlink()


def add_photoreal_routes(router, photoreal):
    from fastapi import HTTPException, Request
    from fastapi.responses import Response
    from starlette.concurrency import run_in_threadpool

    @router.get("/urban/photoreal")
    def describe():
        return photoreal.describe()

    @router.post("/urban/photoreal")
    async def paint(request: Request):
        if request.headers.get("sec-fetch-site") == "cross-site" or (
            request.headers.get("origin") and request.headers["origin"] != str(request.base_url).rstrip("/")
        ):
            raise HTTPException(403)
        if request.headers.get("content-type") != "image/jpeg":
            raise HTTPException(415)
        body = await request.body()
        try:
            picture, ms = await run_in_threadpool(photoreal.paint, body)
        except PhotorealBusy as error:
            raise HTTPException(429, str(error)) from error
        except PhotorealUnavailable as error:
            raise HTTPException(503, str(error)) from error
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        return Response(picture, media_type="image/jpeg", headers={"X-Photoreal-Ms": f"{ms:.1f}", "Cache-Control": "no-store"})
