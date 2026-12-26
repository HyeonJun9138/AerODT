"""The electric design wire contract, v1. No file paths or owner IDs come from the caller."""
import asyncio
from hashlib import blake2s
import json
from threading import Event
from urllib.parse import urlsplit

from fastapi import APIRouter, Request
from starlette.requests import HTTPConnection
from starlette.responses import JSONResponse, Response, StreamingResponse

from communication.web.simulation_workspace import PROFILE, PROFILE_FORMAT


class DesignIdentity:
    """A tab owns a running simulation. Its authenticated account owns its designs."""
    def __init__(self, app, *, owner, private_worker=False):
        self.app, self.owner, self.private_worker = app, owner, private_worker

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket") or not scope["path"].startswith(("/api/", "/ws/")):
            return await self.app(scope, receive, send)
        if self.private_worker:
            # Each worker already has its own exclusively mounted operator volume.
            owner = "operator"
        elif scope.get("aerodt_design_owner"):
            owner = scope["aerodt_design_owner"]
        else:
            profile = HTTPConnection(scope).cookies.get(PROFILE, "")
            owner = (blake2s(("local:"+profile).encode(), digest_size=16).hexdigest()
                     if PROFILE_FORMAT.fullmatch(profile) else "")
        token = self.owner.set(owner)
        try:
            await self.app(scope, receive, send)
        finally:
            self.owner.reset(token)


_PRIVATE = {"Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff",
            "Cross-Origin-Resource-Policy":"same-origin"}


def _result(fn, args, content_type):
    try:
        result = fn(*args)
        if content_type:
            return Response(result, media_type=content_type, headers=_PRIVATE)
        return Response(json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False,
                                   default=lambda x:x.item()), media_type="application/json", headers=_PRIVATE)
    except LookupError:
        code, error = 404, "설계를 찾을 수 없습니다."
    except PermissionError:
        code, error = 403, "처음 화면부터 다시 열어 주세요."
    except FileExistsError as exc:
        code, error = 409, str(exc)
    except BlockingIOError as exc:
        code, error = 429, str(exc)
    except (ValueError, ArithmeticError) as exc:
        code, error = 422, str(exc) if isinstance(exc,ValueError) else "계산 범위를 벗어났습니다."
    return JSONResponse({"detail":error}, code, headers=_PRIVATE)


async def _study_events(hangar, action, body):
    """Opt-in, request-scoped progress. No saved jobs or shared subscriber lists."""
    loop = asyncio.get_running_loop()
    events = asyncio.Queue()
    stopped = Event()

    def advance(event):
        if stopped.is_set():
            raise ValueError("시험을 중단했습니다.")
        loop.call_soon_threadsafe(events.put_nowait, event)

    async def run():
        try:
            result = await asyncio.to_thread(_result, hangar.compute, (action, body, advance), None)
            await events.put(result)
        except Exception:
            await events.put(JSONResponse({"detail": "시험실 계산을 완료하지 못했습니다."}, 500))

    worker = asyncio.create_task(run())
    try:
        while True:
            event = await events.get()
            if isinstance(event, Response):
                key = b'result' if event.status_code == 200 else b'error'
                yield b'{"' + key + b'":' + event.body + b'}\n'
                break
            yield (json.dumps(event, separators=(",", ":")) + "\n").encode()
    finally:
        stopped.set()
        worker.cancel()


def create_flight_lab_router(hangar):
    router = APIRouter(prefix="/api/v1/flight-lab")

    @router.get("/catalog")
    def catalog():
        return _result(hangar.catalog, (), None)

    @router.get("/controllers")
    def controllers():
        return _result(hangar.controllers.status, (), None)

    @router.get("/controllers/{key}")
    def controller_result(key: str):
        return _result(hangar.controllers.result, (key,), None)

    @router.get("/designs")
    def designs():
        return _result(hangar.listing, (), None)

    @router.get("/designs/{key}/tests")
    def history(key: str):
        return _result(hangar.tests, (key,), None)

    @router.get("/presets/{key}.png")
    def example(key: str):
        return _result(hangar.image, (key, "preset"), "image/png")

    @router.get("/models/{key}.png")
    def thumbnail(key: str):
        return _result(hangar.image, (key, "png"), "image/png")

    @router.get("/models/{key}.glb")
    def model(key: str, request: Request):
        if request.headers.get("sec-fetch-mode") == "navigate":
            return Response(status_code=404)
        return _result(hangar.image, (key, "glb"), "model/gltf-binary")

    @router.post("/{action}")
    async def run(action: str, request: Request):
        if action not in ("examine", "preview", "portrait", "save", "archive", "avl", "model", "optimize", "suggest", "response", "trial", "tune", "qualify"):
            return Response(status_code=404)
        origin = request.headers.get("origin")
        if origin and urlsplit(origin).netloc != request.headers.get("host"):
            return Response(status_code=403)
        if request.headers.get("content-type","").split(";")[0].strip().lower() != "application/json":
            return Response(status_code=415)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw)+len(chunk)>16384:
                return Response(status_code=413)
            raw.extend(chunk)
        try:
            body = json.loads(raw)
            if not isinstance(body, dict):
                raise ValueError
        except (ValueError, RecursionError):
            return JSONResponse({"detail":"JSON object required"}, status_code=400)
        if action == "qualify":
            return await asyncio.to_thread(_result, hangar.controllers.enqueue, (body.get("id"),), None)
        if action == "archive":
            return await asyncio.to_thread(_result, hangar.archive, (body.get("id"),), None)
        if action in ("tune", "optimize") and request.headers.get("accept") == "application/x-ndjson":
            return StreamingResponse(_study_events(hangar, action, body), media_type="application/x-ndjson",
                                     headers={**_PRIVATE, "X-Accel-Buffering": "no"})
        mime = {"preview": "model/gltf-binary", "portrait": "image/png"}.get(action)
        return await asyncio.to_thread(_result, hangar.compute, (action,body), mime)

    return router
