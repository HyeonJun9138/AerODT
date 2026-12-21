"""Wire for the PSU lab: schema_version 1 under /api/v1/psu-lab.

The lab runs a day of point traffic with a written rulebook answering every
clash, and reports what each rule did. It reads route networks and never writes
to them or to a running scenario; the only state is the saved studies. Logic is
injected by composition.
"""
import asyncio

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

PREFIX = "/api/v1/psu-lab"


def create_psu_lab_router(lab):
    """`lab` exposes describe(), network(id), analyze(body), list(), get(id),
    create(body), update(id, body), delete(id). Callables raise
    ValueError('field: reason') for invalid input and return None (False for
    delete) for an unknown study.
    """
    router = APIRouter()
    headers = {"Cache-Control": "no-store"}

    async def body_of(request):
        try:
            return await request.json()
        except ValueError:
            raise ValueError("body: JSON object expected") from None

    def invalid(error):
        message = str(error)
        field, _, reason = message.partition(": ")
        return JSONResponse({"schema_version": 1, "error": "invalid_request",
                             "field": field if reason else None, "message": reason or message},
                            status_code=422, headers=headers)

    def unknown(identifier):
        return JSONResponse({"schema_version": 1, "error": "unknown_study", "id": identifier},
                            status_code=404, headers=headers)

    async def answer(call, *args, key=None, status=200):
        try:
            result = await asyncio.to_thread(call, *args)
        except ValueError as error:
            return invalid(error)
        return JSONResponse({"schema_version": 1, **({key: result} if key else result)}, status_code=status, headers=headers)

    @router.get(f"{PREFIX}/options")
    async def options():
        return await answer(lab.describe)

    @router.get(PREFIX + "/networks/{identifier}")
    async def network(identifier: str):
        return await answer(lab.network, identifier)

    @router.post(f"{PREFIX}/analyze")
    async def analyze(request: Request):
        try:
            body = await body_of(request)
        except ValueError as error:
            return invalid(error)
        return await answer(lab.analyze, body)

    @router.get(f"{PREFIX}/studies")
    async def list_studies():
        return await answer(lab.list, key="studies")

    @router.post(f"{PREFIX}/studies")
    async def create_study(request: Request):
        try:
            body = await body_of(request)
        except ValueError as error:
            return invalid(error)
        return await answer(lab.create, body, key="study", status=201)

    @router.get(PREFIX + "/studies/{identifier}")
    async def read_study(identifier: str):
        try:
            study = await asyncio.to_thread(lab.get, identifier)
        except ValueError as error:
            return invalid(error)
        return unknown(identifier) if study is None else JSONResponse({"schema_version": 1, "study": study}, headers=headers)

    @router.put(PREFIX + "/studies/{identifier}")
    async def update_study(identifier: str, request: Request):
        try:
            study = await asyncio.to_thread(lab.update, identifier, await body_of(request))
        except ValueError as error:
            return invalid(error)
        return unknown(identifier) if study is None else JSONResponse({"schema_version": 1, "study": study}, headers=headers)

    @router.delete(PREFIX + "/studies/{identifier}")
    async def delete_study(identifier: str):
        if not await asyncio.to_thread(lab.delete, identifier):
            return unknown(identifier)
        return JSONResponse({"schema_version": 1, "deleted": identifier}, headers=headers)

    return router
