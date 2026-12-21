"""MUMT mission planning API (schema_version 1): the codes a plan is written in, the ground
height under a point, and the saved plans (0201, 0203 and TargetInfo documents).

Reading is open to the dashboard's own pages; saving, opening files and deleting need the same
origin. Decisions: project_support/docs/adr/20261119_mumt_domain.md.
"""
import asyncio
import math

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from communication.web.live_routes import same_origin

MAX_BODY_BYTES = 4 * 1024 * 1024
NO_STORE = {'Cache-Control': 'no-store'}


async def _body(request):
    if int(request.headers.get('content-length', '0') or 0) > MAX_BODY_BYTES:
        raise ValueError('요청이 너무 큽니다.')
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        raise ValueError('요청이 너무 큽니다.')
    value = await request.json() if raw else {}
    if not isinstance(value, dict):
        raise ValueError('요청이 객체가 아닙니다.')
    return value


def create_mumt_mission_router(planning):
    router = APIRouter()

    def refused(error, status=400):
        return JSONResponse({'error': str(error)}, status_code=status, headers=NO_STORE)

    @router.get('/api/mumt/catalog')
    async def catalog():
        return JSONResponse(planning.catalog(), headers=NO_STORE)

    @router.get('/api/mumt/elevation')
    async def elevation(lat: float, lon: float):
        if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
            return refused('위경도가 범위를 벗어났습니다.')
        return JSONResponse({'ground': planning.ground(lat, lon)}, headers=NO_STORE)

    @router.get('/api/mumt/plans')
    async def plans():
        return JSONResponse({'plans': await asyncio.to_thread(planning.list)}, headers=NO_STORE)

    @router.post('/api/mumt/plans/documents')
    async def from_documents(request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            value = await _body(request)
            return JSONResponse(await asyncio.to_thread(planning.from_documents, value.get('documents')), headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.get('/api/mumt/plans/{key:path}')
    async def plan(key: str):
        try:
            return JSONResponse(await asyncio.to_thread(planning.open, key), headers=NO_STORE)
        except ValueError as error:
            return refused(error, 404)

    @router.post('/api/mumt/plans')
    async def save(request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            value = await _body(request)
            return JSONResponse(await asyncio.to_thread(planning.save, value.get('name'), value.get('state')), headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.delete('/api/mumt/plans/{key:path}')
    async def delete(key: str, request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            await asyncio.to_thread(planning.delete, key)
            return JSONResponse({'deleted': key}, headers=NO_STORE)
        except ValueError as error:
            return refused(error, 404)

    return router
