"""Versioned HTTP adapter for CommSim geographic data, calculations and study files."""
import asyncio

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse


def create_comm_studio_router(studio, geography=None):
    router = APIRouter(prefix="/api/v1/comm-studio")
    calculations = asyncio.Semaphore(2)

    def response(data, status=200):
        return JSONResponse({"schema_version": 1, **data}, status_code=status, headers={"Cache-Control": "no-store"})

    async def reply(call, *args, key=None, request=None, status=200):
        try:
            if request is not None:
                args = (*args, await request.json())
            value = await asyncio.to_thread(call, *args)
        except ValueError as exc:
            return response({"error": "invalid_request", "message": str(exc)}, 422)
        except KeyError:
            return response({"error": "unknown_area", "message": "등록되지 않은 분석 지역입니다."}, 404)
        except FileNotFoundError:
            return response({"error": "area_unavailable", "message": "분석 지역 자료가 설치되지 않았습니다. 자료 목록에서 가져오기 명령을 확인하세요."}, 503)
        except BlockingIOError as exc:
            return response({"error": "area_import_busy", "message": str(exc)}, 429)
        if value is None:
            return response({"error": "unknown_study", "message": "저장한 설계를 찾을 수 없습니다."}, 404)
        return response({key: value} if key else value, status)

    @router.get("/options")
    async def options():
        return await reply(studio.describe)

    if geography is not None:
        @router.get("/geography")
        async def places():
            return await reply(geography.describe)

        @router.post("/areas/prepare")
        async def prepare(request: Request):
            return await reply(geography.start, request=request, key="job", status=202)

        @router.post("/view/prepare")
        async def prepare_view(request: Request):
            return await reply(geography.start_view, request=request, key="job", status=202)

        @router.get("/areas/jobs/{identifier}")
        async def job(identifier: str):
            try:
                return response({"job": geography.job(identifier)})
            except KeyError:
                return response({"error": "unknown_job", "message": "지역 준비 기록을 찾을 수 없습니다."}, 404)

    @router.get("/area/{identifier}")
    async def area(identifier: str):
        return await reply(studio.area, identifier)

    @router.post("/analyze")
    async def analyze(request: Request):
        async with calculations:
            return await reply(studio.analyze, request=request)

    @router.get("/studies")
    async def list_studies():
        return await reply(studio.list, key="studies")

    @router.post("/studies")
    async def create(request: Request):
        return await reply(studio.create, request=request, key="study", status=201)

    @router.get("/studies/{identifier}")
    async def study(identifier: str):
        return await reply(studio.records.get, identifier, key="study")

    @router.put("/studies/{identifier}")
    async def update(identifier: str, request: Request):
        return await reply(studio.update, identifier, request=request, key="study")

    return router
