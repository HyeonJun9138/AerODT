"""Wire for the route studio: schema_version 1 under /api/v1/route-studio.

The studio draws a route network between vertiports and runs a day of point
traffic over it. Reading the stored map network copies it; nothing here writes
to it or touches a running scenario. The only state is the saved studies.
Logic is injected by composition.
"""
import asyncio

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

PREFIX = "/api/v1/route-studio"


def create_route_studio_router(studio):
    """`studio` exposes describe(), check(body), analyze(body), existing(),
    export(body), list(), get(id), create(body), update(id, body), delete(id).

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
        return JSONResponse({"schema_version": 1, **({key: result} if key else result)}, status_code=status, headers=headers)

    @router.get(f"{PREFIX}/options")
    async def options():
        return JSONResponse(studio.describe(), headers=headers)

    @router.get(f"{PREFIX}/existing")
    async def existing():
        try:
            return JSONResponse({"schema_version": 1, **await asyncio.to_thread(studio.existing)}, headers=headers)
        except ValueError as error:
            return invalid(error)

    @router.get(f"{PREFIX}/catalog")
    async def catalog(source: str = "active"):
        try:
            return JSONResponse({"schema_version": 1, **await asyncio.to_thread(studio.catalog, source)}, headers=headers)
        except ValueError as error:
            return invalid(error)

    @router.post(f"{PREFIX}/catalog/import")
    async def import_facilities(request: Request):
        return await answer(studio.import_facilities, request)

    @router.post(f"{PREFIX}/footprint")
    async def footprint(request: Request):
        return await answer(studio.footprint, request)

    @router.post(f"{PREFIX}/check")
    async def check(request: Request):
        return await answer(studio.check, request)

    @router.post(f"{PREFIX}/analyze")
    async def analyze(request: Request):
        return await answer(studio.analyze, request)

    @router.post(f"{PREFIX}/export")
    async def export(request: Request):
        return await answer(studio.export, request)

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
