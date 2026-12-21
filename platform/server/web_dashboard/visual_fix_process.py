"""The reality view's GPS 끊김 시험: where the down lens's pictures put the aircraft once GPS is lost, live.

The visual position fix (intelligence/training/drone_urban/visual_fix) runs in a process of its own on the urban training Python
(PyTorch with CUDA, OpenCV), started the first time a picture is sent (intelligence/inference/drone/visual_fix_view.py) and
let go when no flight has used it for a while. This server checks what the page sends and hands it over a line at a
time: one picture is placed at a time, and a picture that finds the worker busy for long is refused (429), as the page
sends the next one.
"""
import base64
import json
import math
import os
import queue
import subprocess
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE = ROOT / "models/visual_models/visual_fix_v1"
MANIFEST = "visual_fix.json"
MAX_JPEG = 1024 * 1024


class VisualFixBusy(RuntimeError):
    pass


class VisualFixUnavailable(RuntimeError):
    pass


class VisualFixProcess:
    # A worker no flight has used for this long is let go, and with it its share of the graphics card.
    IDLE_S = 180.
    # The first picture waits for the worker to load its matchers and maps (about 3 s with a GPU).
    START_S = 90.
    WAIT_S = 1.5
    ANSWER_S = 20.

    def __init__(self, python=None, package=PACKAGE, log=None):
        self.python = str(python or ROOT / "data/workspace/environment/urban_training/Scripts/python.exe")
        self.package = Path(package)
        self.log = Path(log) if log else None
        self.process = None
        self.responses = None
        self.ready = None
        self.failure = None
        self.used = 0.
        self.lock = threading.Lock()

    def manifest(self):
        path = self.package / MANIFEST
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None

    def describe(self):
        manifest = self.manifest()
        matchers = (manifest or {}).get("matchers", [])
        ready = (bool(manifest) and bool(matchers) and os.path.isfile(self.python)
                 and all((self.package / row["checkpoint"]).is_file() for row in matchers)
                 and (ROOT / manifest.get("maps_folder", "") / "map.json").is_file())
        loaded = self.process is not None and self.process.poll() is None
        return dict(model_id=manifest.get("id") if manifest else None, ready=ready, loaded=loaded,
                    maps=[row.get("map") for row in matchers],
                    device=(self.ready or {}).get("device") if loaded else None, failure=self.failure)

    def _start(self):
        if self.process is not None and self.process.poll() is None:
            return
        self.close()
        if not os.path.isfile(self.python):
            raise VisualFixUnavailable("No urban training Python")
        self.responses = queue.Queue()
        stderr = subprocess.DEVNULL
        if self.log:
            self.log.parent.mkdir(parents=True, exist_ok=True)
            stderr = self.log.open("w", encoding="utf-8")
        try:
            self.process = subprocess.Popen(
                [self.python, "-u", "-m", "intelligence.inference.drone.visual_fix_view", str(self.package)],
                cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr, text=True, encoding="utf-8",
                env={**os.environ, "PYTHONIOENCODING": "utf-8"}, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        finally:
            if stderr is not subprocess.DEVNULL:
                stderr.close()

        def read(process, responses):
            for line in process.stdout:
                responses.put(line)
            responses.put("")
        threading.Thread(target=read, args=(self.process, self.responses), daemon=True).start()
        try:
            line = self.responses.get(timeout=self.START_S)
        except queue.Empty:
            self.close()
            raise VisualFixUnavailable("Visual fix worker did not start")
        answer = json.loads(line) if line.strip() else {"error": "model_unavailable", "detail": "Worker stopped"}
        if "ready" not in answer:
            self.failure = answer.get("detail") or answer.get("error")
            self.close()
            raise VisualFixUnavailable(self.failure or "Visual fix worker unavailable")
        self.ready, self.failure = answer["ready"], None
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

    def _ask(self, request, wait=WAIT_S):
        if not self.lock.acquire(timeout=wait):
            raise VisualFixBusy("Visual fix busy")
        try:
            self.used = time.monotonic()
            self._start()
            self.process.stdin.write(json.dumps(request) + "\n")
            self.process.stdin.flush()
            try:
                line = self.responses.get(timeout=self.ANSWER_S)
            except queue.Empty:
                self.close()
                raise VisualFixUnavailable("Visual fix worker timed out")
            if not line:
                self.close()
                raise VisualFixUnavailable("Visual fix worker stopped")
            answer = json.loads(line)
            if "error" in answer:
                raise (ValueError if answer["error"] == "invalid_request" else VisualFixUnavailable)(answer.get("detail", ""))
            self.used = time.monotonic()
            return answer["result"]
        except (OSError, json.JSONDecodeError) as error:
            self.close()
            raise VisualFixUnavailable("Visual fix worker stopped") from error
        finally:
            self.lock.release()

    def step(self, session, jpeg, *, time_s, heading_deg, pitch_deg, roll_deg, altitude_m, north_m, east_m, start=False):
        """Where the down lens picture (`jpeg`) taken at `time_s` puts the aircraft, by the session's filter (begun
        anew with `start`, from the true position: where GPS last had it). Site north and east, metres."""
        if not self.manifest():
            raise VisualFixUnavailable("No visual fix package installed")
        if not 0 < len(jpeg) <= MAX_JPEG or jpeg[:3] != b"\xff\xd8\xff":
            raise ValueError("Expected a JPEG picture")
        values = [time_s, heading_deg, pitch_deg, roll_deg, altitude_m, north_m, east_m]
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in values):
            raise ValueError("Invalid pose")
        request = dict(session=session, start=bool(start), time_s=time_s, truth=[north_m, east_m],
                       pose=dict(heading_deg=heading_deg, pitch_deg=pitch_deg, roll_deg=roll_deg, altitude_m=altitude_m),
                       picture=base64.b64encode(jpeg).decode("ascii"))
        # A first picture may wait for the worker to start; later ones wait a little for their turn.
        loaded = self.process is not None and self.process.poll() is None
        return self._ask(request, wait=self.WAIT_S if loaded else self.START_S)

    def end(self, session):
        if self.process is None or self.process.poll() is not None:
            return dict(ended=True)
        return self._ask(dict(session=session, end=True))

    def close(self):
        process, self.process = self.process, None
        if process is not None:
            try:
                process.stdin.close()
                process.wait(timeout=5)
            except Exception:  # noqa: BLE001
                process.kill()


def add_visual_fix_routes(router, fix):
    from fastapi import HTTPException, Request
    from fastapi.responses import JSONResponse
    from starlette.concurrency import run_in_threadpool

    def same_origin(request):
        if request.headers.get("sec-fetch-site") == "cross-site" or (
            request.headers.get("origin") and request.headers["origin"] != str(request.base_url).rstrip("/")
        ):
            raise HTTPException(403)

    def session_of(value):
        if not value or len(value) > 80 or not all(c.isalnum() or c in "-_." for c in value):
            raise HTTPException(422, "Invalid session")
        return value

    @router.get("/urban/visual-fix")
    def describe():
        return fix.describe()

    @router.post("/urban/visual-fix")
    async def step(request: Request, session: str, time_s: float, heading_deg: float, altitude_m: float,
                   north_m: float, east_m: float, pitch_deg: float = 0., roll_deg: float = 0., start: bool = False):
        same_origin(request)
        if request.headers.get("content-type") != "image/jpeg":
            raise HTTPException(415)
        body = await request.body()
        try:
            result = await run_in_threadpool(
                fix.step, session_of(session), body, time_s=time_s, heading_deg=heading_deg, pitch_deg=pitch_deg,
                roll_deg=roll_deg, altitude_m=altitude_m, north_m=north_m, east_m=east_m, start=start)
        except VisualFixBusy as error:
            raise HTTPException(429, str(error)) from error
        except VisualFixUnavailable as error:
            raise HTTPException(503, str(error)) from error
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @router.delete("/urban/visual-fix")
    async def end(request: Request, session: str):
        same_origin(request)
        try:
            return await run_in_threadpool(fix.end, session_of(session))
        except (VisualFixBusy, VisualFixUnavailable, ValueError) as error:
            raise HTTPException(409, str(error)) from error
