"""Simulation runs over the wire: fly a plan, list what was flown, replay it.

The display asks for a run and reads its states back; it never computes them.
That is what keeps simulation mode and live mode the same shape downstream —
in both, the User Layer reads states the Data Layer holds.
"""
import threading

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

_NO_STORE = {"Cache-Control": "no-store"}


def create_run_router(runs, replay_prediction=None):
    """`runs` exposes list(), get(id), plan(id), states(id, since, until),
    fly(body) and delete(id). fly raises ValueError('field: reason')."""
    router = APIRouter()
    # Files are read away from the event loop, which also sends the live positions. No run is deleted while files are read:
    # Windows keeps a file that is open, and half of the run would stay.
    files_in_use = threading.Lock()

    def invalid(error):
        message = str(error)
        field, _, reason = message.partition(": ")
        return JSONResponse({"schema_version": 1, "error": "invalid_run",
                             "field": field if reason else None, "message": message},
                            status_code=422, headers=_NO_STORE)

    def unknown():
        return JSONResponse({"schema_version": 1, "error": "unknown_run"}, status_code=404, headers=_NO_STORE)

    @router.get("/api/simulation/runs")
    async def list_runs():
        def read():
            with files_in_use:
                return runs.list()

        return JSONResponse({"schema_version": 1, "runs": await run_in_threadpool(read)}, headers=_NO_STORE)

    @router.post("/api/simulation/runs", status_code=201)
    async def fly(request: Request):
        try:
            body = await request.json()
        except ValueError:
            return invalid(ValueError("run: JSON object expected"))
        try:
            result = await run_in_threadpool(runs.fly, body)
            return JSONResponse({"schema_version": 1, **result}, status_code=201, headers=_NO_STORE)
        except BlockingIOError:
            return JSONResponse({"schema_version": 1, "error": "run_busy",
                                 "message": "다른 비행 계산 중, 완료 후 재실행 가능"},
                                status_code=409, headers=_NO_STORE)
        except ValueError as error:
            return invalid(error)

    @router.get("/api/simulation/runs/{run_id}")
    async def one(run_id: str):
        def answer():
            with files_in_use:
                found = runs.get(run_id)
                if found is None:
                    return unknown()
                plan = runs.plan(run_id)
            return JSONResponse({"schema_version": 1, "run": found, "plan": plan}, headers=_NO_STORE)

        return await run_in_threadpool(answer)

    @router.get("/api/simulation/runs/{run_id}/states")
    async def states(run_id: str, since: float = Query(None), until: float = Query(None)):
        def answer():
            with files_in_use:
                if runs.get(run_id) is None:
                    return unknown()
                found = runs.states(run_id, since=since, until=until)
            return JSONResponse({"schema_version": 1, "run_id": run_id, "states": found}, headers=_NO_STORE)

        return await run_in_threadpool(answer)

    @router.get("/api/simulation/runs/{run_id}/prediction")
    async def prediction(run_id: str, seconds: float = Query(..., ge=0), epoch: int = Query(0, ge=0)):
        if replay_prediction is None:
            return JSONResponse({"error":"replay_prediction_unavailable"},status_code=503,headers=_NO_STORE)
        try:
            result = await run_in_threadpool(replay_prediction.predict, run_id, seconds, epoch)
        except ValueError as error:
            return invalid(error)
        return unknown() if result is None else JSONResponse(result,headers=_NO_STORE)

    @router.post("/api/simulation/runs/{run_id}/prediction")
    async def placed_prediction(run_id: str, request: Request):
        if replay_prediction is None:
            return JSONResponse({"error":"replay_prediction_unavailable"},status_code=503,headers=_NO_STORE)
        try:
            body=await request.json()
            if not isinstance(body,dict) or set(body)-{'seconds','epoch','heights'}:
                raise ValueError('prediction: invalid request')
            seconds=body.get('seconds')
            if not isinstance(seconds,(int,float)):
                raise ValueError('seconds: finite number required')
            result=await run_in_threadpool(replay_prediction.predict,run_id,seconds,body.get('epoch',0),body.get('heights'))
        except (ValueError,TypeError) as error:
            return invalid(error)
        return unknown() if result is None else JSONResponse(result,headers=_NO_STORE)

    @router.delete("/api/simulation/runs/{run_id}", status_code=204)
    async def remove(run_id: str):
        def delete():
            with files_in_use:
                return runs.delete(run_id)

        if not await run_in_threadpool(delete):
            return unknown()
        return Response(status_code=204, headers=_NO_STORE)

    return router
