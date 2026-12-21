"""Dashboard API of MUMT · FighterSim (schema_version 1): the fighter–UAV teaming scenarios.

Reading is open to the dashboard's own pages; changing the run needs the same origin.
Decisions: project_support/docs/adr/20261120_mumt_air_teaming.md.
"""
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from communication.web.live_routes import same_origin

MAX_BODY_BYTES = 4096
NO_STORE = {'Cache-Control': 'no-store'}
ACTIONS = ('load', 'play', 'pause', 'speed', 'reset')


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


def create_mumt_air_router(session):
    router = APIRouter()

    def refused(error, status=400):
        return JSONResponse({'error': str(error)}, status_code=status, headers=NO_STORE)

    @router.get('/api/mumt/air')
    async def status():
        return JSONResponse(session.status(), headers=NO_STORE)

    @router.get('/api/mumt/air/scenarios')
    async def scenarios():
        return JSONResponse(session.scenarios(), headers=NO_STORE)

    @router.post('/api/mumt/air/{action}')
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
