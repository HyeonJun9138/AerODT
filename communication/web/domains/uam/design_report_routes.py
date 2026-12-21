"""Version 1 HTTP contract for read-only design-report generation/downloads."""
import asyncio
import logging
from typing import Literal

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, FileResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

HEADERS = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}
MAX_BODY = 64 * 1024 * 1024
LOGGER = logging.getLogger('aerodt.design_reports')


class Selection(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal['combined', 'vertiports', 'routes'] = 'combined'
    title: str = Field(default='', max_length=100)
    port_ids: list[str] | None = Field(default=None, max_length=64)


class Build(Selection):
    revision: str = Field(pattern=r'^[a-f0-9]{64}$')
    images: dict[str, str] = Field(default_factory=dict, max_length=64)


def create_design_report_router(reports):
    router = APIRouter(prefix='/api/simulation/design-reports')

    def failure(error):
        return JSONResponse({'schema_version': 1, 'message': str(error)},
                            status_code=getattr(error, 'status_code', 422), headers=HEADERS)

    @router.get('/catalog')
    async def catalog():
        try:
            return JSONResponse(await asyncio.to_thread(reports.catalog), headers=HEADERS)
        except ValueError as error:
            return failure(error)

    @router.post('/snapshot')
    async def snapshot(selection: Selection):
        try:
            return JSONResponse(await asyncio.to_thread(reports.snapshot, selection.model_dump()), headers=HEADERS)
        except ValueError as error:
            return failure(error)

    @router.post('/build')
    async def build(request: Request):
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_BODY:
                return JSONResponse({'message': '그림 용량이 64 MiB를 초과했습니다. 시설을 나누어 생성해 주세요.'}, status_code=413, headers=HEADERS)
            body.extend(chunk)
        try:
            payload = Build.model_validate_json(body)
        except ValidationError:
            return JSONResponse({'message': '보고서 요청 형식이 올바르지 않습니다.'}, status_code=422, headers=HEADERS)
        try:
            result = await asyncio.to_thread(reports.build, payload.model_dump(exclude={'revision', 'images'}), payload.revision, payload.images)
            return JSONResponse(result, headers=HEADERS)
        except ValueError as error:
            return failure(error)
        except ImportError:
            return JSONResponse({'message': '서버의 보고서 의존성이 준비되지 않았습니다. 웹 대시보드 requirements를 설치해 주세요.'}, status_code=503, headers=HEADERS)
        except Exception:
            LOGGER.exception('Design report generation failed')
            return JSONResponse({'message': '보고서를 만들지 못했습니다. 다시 시도해 주세요.'}, status_code=500, headers=HEADERS)

    @router.get('/{identifier}/{kind}')
    async def download(identifier: str, kind: str):
        path = reports.files.download(identifier, kind)
        if path is None:
            return JSONResponse({'message': '완성된 보고서 파일을 찾을 수 없습니다.'}, status_code=404, headers=HEADERS)
        extension = 'docx' if kind == 'word' else 'zip'
        media = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' if kind == 'word' else 'application/zip'
        return FileResponse(path, filename=f'aerodt-design-{identifier[:8]}.{extension}', media_type=media, headers=HEADERS)

    return router
