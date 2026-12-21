"""Landing assist over HTTP (ADR 20261123_uam_landing_assist). Wire only: the lab does the work.

Frames carry the grid as byte planes (state, obstacle probability, height in decimetres, sensors that
saw the cell this frame, the model's evidence before it is held steady, and the generative estimate's
height and share for cells not being seen) and the delivered returns as centimetre int16 triples, each
compressed with zlib and sent as base64. A frame's floats are rounded to millimetres; nothing else is rounded.
"""
import base64
import math
import zlib

import numpy as np
from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from communication.web.live_routes import same_origin

MAX_BODY = 16 * 1024
MAX_FRAMES = 60


def _bytes(array):
    return base64.b64encode(zlib.compress(np.ascontiguousarray(array).tobytes(), 6)).decode("ascii")


def _clean(value, digits=None):
    """JSON-safe values: numpy scalars to Python, infinities to null; floats rounded only when asked."""
    if isinstance(value, dict):
        return {str(k): _clean(v, digits) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_clean(v, digits) for v in value]
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)):
        return int(value)
    if isinstance(value, (float, np.floating)):
        value = float(value)
        if not math.isfinite(value):
            return None
        return round(value, digits) if digits is not None else value
    if isinstance(value, np.ndarray):
        return _clean(value.tolist(), digits)
    return value


def wire_frame(frame):
    points = np.round(np.asarray(frame["points"], np.float32) * 100).clip(-32000, 32000).astype("<i2")
    truth = frame["truth"]
    return {
        "i": frame["index"], "t": round(float(frame["t"]), 3), "pose": _clean(frame["pose"], 3),
        "grid": {"state": _bytes(frame["state"].astype(np.uint8)), "probability": _bytes(frame["probability"]),
                 "height": _bytes(frame["height"]), "sources": _bytes(frame["sources"]),
                 "evidence": _bytes(frame["evidence"]), "generated_height": _bytes(frame["generated_height"]),
                 "generated_share": _bytes(frame["generated_share"])},
        "points": _bytes(points), "point_count": int(len(points)), "point_sources": _bytes(frame["point_sources"]),
        "objects": _clean(frame["objects"], 3), "guidance": _clean(frame["guidance"], 3),
        "sensors": _clean(frame["sensors"], 3), "alerts": _clean(frame["alerts"]), "ai": _clean(frame["ai"], 2),
        "truth": {"pad_occupied": bool(truth["pad_occupied"]), "hazards": _clean(truth["hazards"]),
                  "objects": _clean(truth["objects"], 3), "occupied": _bytes(truth["occupied"].astype(np.uint8))},
    }


def create_landing_assist_router(lab):
    router = APIRouter()

    def response(value, status=200):
        return JSONResponse(_clean(value), status_code=status, headers={"Cache-Control": "no-store"})

    async def body(request):
        if not same_origin(request):
            return None, response({"message": "같은 화면에서만 사용할 수 있습니다."}, 403)
        raw = await request.body()
        if len(raw) > MAX_BODY:
            return None, response({"message": "요청이 너무 큽니다."}, 413)
        try:
            value = await request.json() if raw else {}
        except ValueError:
            return None, response({"message": "JSON 본문이 필요합니다."}, 422)
        if not isinstance(value, dict):
            return None, response({"message": "JSON 객체가 필요합니다."}, 422)
        return value, None

    @router.get("/api/landing-assist/catalog")
    async def catalog():
        return response(lab.catalog())

    @router.get("/api/landing-assist/trainer")
    async def trainer():
        return response(await run_in_threadpool(lab.trainer))

    @router.get("/api/landing-assist/models")
    async def models():
        return response({"models": lab.models()})

    @router.get("/api/landing-assist/models/{identifier}")
    async def model(identifier: str):
        try:
            return response(lab.model_card(identifier))
        except (ValueError, OSError):
            return response({"message": "모델을 찾을 수 없습니다."}, 404)

    @router.post("/api/landing-assist/episodes")
    async def start_episode(request: Request):
        value, failed = await body(request)
        if failed:
            return failed
        try:
            return response(lab.start_episode(value))
        except (ValueError, KeyError, OSError) as error:
            return response({"message": str(error) or "에피소드를 시작하지 못했습니다."}, 422)

    @router.get("/api/landing-assist/episodes/{identifier}/frames")
    async def frames(identifier: str, start: int = 0, count: int = 25):
        try:
            chunk = lab.frames(identifier, max(int(start), 0), min(max(int(count), 1), MAX_FRAMES))
        except KeyError:
            return response({"message": "에피소드가 없습니다. 다시 시작하세요."}, 404)
        chunk = dict(chunk)
        chunk["frames"] = [wire_frame(frame) for frame in chunk["frames"]]
        return response(chunk)

    @router.post("/api/landing-assist/training")
    async def start_training(request: Request):
        value, failed = await body(request)
        if failed:
            return failed
        try:
            return response(lab.start_training(value))
        except RuntimeError as error:
            return response({"message": str(error)}, 409)
        except (ValueError, TypeError) as error:
            return response({"message": str(error) or "학습 설정을 확인하세요."}, 422)

    @router.post("/api/landing-assist/verification")
    async def start_verification(request: Request):
        value, failed = await body(request)
        if failed:
            return failed
        try:
            return response(lab.start_verification(value))
        except RuntimeError as error:
            return response({"message": str(error)}, 409)
        except (ValueError, TypeError) as error:
            return response({"message": str(error) or "검증 설정을 확인하세요."}, 422)

    @router.get("/api/landing-assist/jobs/{identifier}")
    async def job(identifier: str):
        try:
            return response(lab.job(identifier))
        except KeyError:
            return response({"message": "작업이 없습니다."}, 404)

    @router.post("/api/landing-assist/jobs/{identifier}/stop")
    async def stop_job(identifier: str, request: Request):
        if not same_origin(request):
            return response({"message": "같은 화면에서만 사용할 수 있습니다."}, 403)
        try:
            return response(lab.stop_job(identifier))
        except KeyError:
            return response({"message": "작업이 없습니다."}, 404)

    return router
