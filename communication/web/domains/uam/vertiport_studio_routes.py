"""Wire for the vertiport studio: schema_version 1 under /api/v1/vertiport-studio.

The studio draws a deck by hand, runs it full and reads the capacity. Nothing
here touches a running scenario or the stored map vertiports; the only state is
the saved studies. Logic is injected by composition.
"""
import asyncio

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

PREFIX = "/api/v1/vertiport-studio"


def create_vertiport_studio_router(studio):
    """`studio` exposes describe(), template(body), check(body), analyze(body),
    list(), get(id), create(body), update(id, body), delete(id).

    Callables raise ValueError('field: reason') for invalid input and return
    None (or False for delete) for an unknown study.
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

    async def answer(call, request, key=None, status=200):
        try:
            result = await asyncio.to_thread(call, await body_of(request))
        except ValueError as error:
            return invalid(error)
        body = {"schema_version": 1, **({key: result} if key else result)}
        return JSONResponse(body, status_code=status, headers=headers)

    @router.get(f"{PREFIX}/options")
    async def options():
        return JSONResponse(studio.describe(), headers=headers)

    # Presets: the vertiports installed on the map, each a whole study to start from (its deck, how it starts the day
    # and the passenger floor under it). Read only: the map's vertiports are copied, never written.
    @router.get(f"{PREFIX}/presets")
    async def presets():
        return JSONResponse({"schema_version": 1, "presets": await asyncio.to_thread(studio.presets)}, headers=headers)

    @router.get(PREFIX + "/presets/{identifier}")
    async def preset(identifier: str):
        try:
            found = await asyncio.to_thread(studio.preset, identifier)
        except ValueError as error:
            return invalid(error)
        if found is None:
            return JSONResponse({"schema_version": 1, "error": "unknown_preset", "id": identifier},
                                status_code=404, headers=headers)
        return JSONResponse({"schema_version": 1, **found}, headers=headers)

    @router.post(f"{PREFIX}/template")
    async def template(request: Request):
        return await answer(studio.template, request)

    @router.post(f"{PREFIX}/check")
    async def check(request: Request):
        return await answer(studio.check, request)

    # The design as the map draws a vertiport, for the studio's 3D (display only).
    @router.post(f"{PREFIX}/layout")
    async def layout(request: Request):
        return await answer(studio.layout, request)

    # The terminal floor: a starting layout, its checks, and passengers run through it (seconds: off the loop).
    @router.post(f"{PREFIX}/terminal/template")
    async def terminal_template(request: Request):
        return await answer(studio.terminal_template, request)

    @router.post(f"{PREFIX}/terminal/check")
    async def terminal_check(request: Request):
        return await answer(studio.terminal_check, request)

    @router.post(f"{PREFIX}/terminal/analyze")
    async def terminal_analyze(request: Request):
        return await answer(studio.terminal_analyze, request)

    # A full day on a large deck takes seconds: kept off the event loop.
    @router.post(f"{PREFIX}/analyze")
    async def analyze(request: Request):
        return await answer(studio.analyze, request)

    @router.get(f"{PREFIX}/studies")
    async def list_studies():
        return JSONResponse({"schema_version": 1, "studies": await asyncio.to_thread(studio.list)}, headers=headers)

    @router.post(f"{PREFIX}/studies")
    async def create_study(request: Request):
        return await answer(studio.create, request, key="study", status=201)

    @router.get(PREFIX + "/studies/{identifier}")
    async def read_study(identifier: str):
        try:
            study = await asyncio.to_thread(studio.get, identifier)
        except ValueError as error:
            return invalid(error)
        if study is None:
            return unknown(identifier)
        return JSONResponse({"schema_version": 1, "study": study}, headers=headers)

    @router.put(PREFIX + "/studies/{identifier}")
    async def update_study(identifier: str, request: Request):
        try:
            study = await asyncio.to_thread(studio.update, identifier, await body_of(request))
        except ValueError as error:
            return invalid(error)
        if study is None:
            return unknown(identifier)
        return JSONResponse({"schema_version": 1, "study": study}, headers=headers)

    @router.delete(PREFIX + "/studies/{identifier}")
    async def delete_study(identifier: str):
        if not await asyncio.to_thread(studio.delete, identifier):
            return unknown(identifier)
        return JSONResponse({"schema_version": 1, "deleted": identifier}, headers=headers)

    return router
