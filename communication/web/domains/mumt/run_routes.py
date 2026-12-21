"""Dashboard API of MUMT 임무 수행 (schema_version 1).

What DSS_KU's SIM received and published on nFusion is a call or a reading here: loading a
mission plan (0903) and moving on to the next mission (0803) are run actions; the aircraft
states (0401) and the targets (0402) are fields of the status. Reading is open to the
dashboard's own pages; changing the run needs the same origin.
Decisions: project_support/docs/adr/20261119_mumt_domain.md.
"""
from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, JSONResponse

from communication.web.live_routes import same_origin

MAX_BODY_BYTES = 65536
NO_STORE = {'Cache-Control': 'no-store'}
ACTIONS = ('load', 'play', 'pause', 'speed', 'reset', 'next', 'mode', 'answer', 'command')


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


def create_mumt_run_router(session):
    router = APIRouter()

    def refused(error, status=400):
        return JSONResponse({'error': str(error)}, status_code=status, headers=NO_STORE)

    @router.get('/api/mumt/run')
    async def status():
        return JSONResponse(session.status(), headers=NO_STORE)

    @router.get('/api/mumt/run/plan')
    async def plan():
        return JSONResponse(session.plan(), headers=NO_STORE)

    @router.get('/api/mumt/run/sources')
    async def sources():
        return JSONResponse(session.sources(), headers=NO_STORE)

    # Display models kept on this computer (the LAH's UH-60): which there are, and the file
    # itself, by kind only, so no other file can be asked for.
    @router.get('/api/mumt/run/models')
    async def models():
        return JSONResponse(session.models(), headers=NO_STORE)

    @router.get('/api/mumt/run/models/{kind}.glb')
    async def model(kind: str):
        path = session.model_file(kind)
        if path is None:
            return refused('없는 모델입니다.', 404)
        return FileResponse(path, media_type='model/gltf-binary', headers={'Cache-Control': 'private, max-age=3600'})

    @router.post('/api/mumt/run/{action}')
    async def control(action: str, request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        if action not in ACTIONS:
            return refused('모르는 동작입니다.', 404)
        try:
            value = await _body(request)
            return JSONResponse(await session.control(action, value.get('value')), headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    return router
