"""Dashboard API of the SDC verification environment (schema_version 1).

Reading is open to the dashboard's own pages. Anything that changes the run needs the same
origin. Naming an execution target makes this server open a connection to another machine,
so that, and sending to it, are accepted only from this PC itself, as with the operations
source of the UAM twin. Decisions: project_support/docs/adr/20261119_sdc_verification_twin.md.
"""
import asyncio
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, PlainTextResponse

from communication.web.live_routes import same_origin

MAX_BODY_BYTES = 65536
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


def _local(request):
    return bool(request.client) and request.client.host in ('127.0.0.1', '::1') and same_origin(request)


def create_sdc_router(session, analyse_design, functions_source: Path, missions=None):
    """`missions`, when given, answers the representative missions document
    (digital_twin/simulation/sdc/missions.py run_missions)."""
    router = APIRouter()

    def refused(error, status=400):
        return JSONResponse({'error': str(error)}, status_code=status, headers=NO_STORE)

    @router.get('/api/sdc')
    async def status():
        return JSONResponse(session.status(), headers=NO_STORE)

    if missions is not None:
        played, playing = {}, asyncio.Lock()

        @router.get('/api/sdc/missions')
        async def representative_missions():
            # The same every time and apart from the session's run: played once, off the event
            # loop, and kept; a request that comes while it is being played waits for it.
            async with playing:
                if 'document' not in played:
                    played['document'] = await asyncio.to_thread(missions)
            return JSONResponse(played['document'], headers=NO_STORE)

    @router.get('/api/sdc/configuration')
    async def configuration():
        return JSONResponse(session.configuration(), headers=NO_STORE)

    @router.put('/api/sdc/configuration')
    async def configure(request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            value = await _body(request)
            if value.get('bindings') and not request.scope.get('aerodt_research', True):
                return refused('research_locked', 403)
            if value.get('bindings') and not _local(request):
                return refused('local_only', 403)
            return JSONResponse(await session.configure(value), headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.put('/api/sdc/scenario')
    async def choose(request: Request):
        # {"id": "n2"} starts over from that scenario, {"id": null} from 자유 운용.
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            value = await _body(request)
            scenario = value.get('id')
            if scenario is not None and not isinstance(scenario, str):
                raise ValueError('시나리오 ID가 올바르지 않습니다.')
            return JSONResponse(await session.choose(scenario), headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.post('/api/sdc/run/{action}')
    async def control(action: str, request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            value = await _body(request)
            return JSONResponse(await session.control(action, value.get('value')), headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.post('/api/sdc/faults')
    async def fault(request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            value = await _body(request)
            return JSONResponse(await session.fault(value.get('kind'), value.get('target'), value.get('duration_s')),
                                headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.delete('/api/sdc/faults/{fault_id}')
    async def clear_fault(fault_id: str, request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            return JSONResponse(await session.clear_fault(fault_id), headers=NO_STORE)
        except ValueError as error:
            return refused(error, 404)

    @router.put('/api/sdc/targets/{satellite}')
    async def bind(satellite: str, request: Request):
        if not _local(request):
            return refused('local_only', 403)
        try:
            value = await _body(request)
            return JSONResponse(await session.bind(satellite, value.get('kind'), value.get('host'), value.get('port')),
                                headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.delete('/api/sdc/targets/{satellite}')
    async def unbind(satellite: str, request: Request):
        if not _local(request):
            return refused('local_only', 403)
        return JSONResponse(await session.unbind(satellite), headers=NO_STORE)

    @router.post('/api/sdc/targets/{satellite}/inject')
    async def inject(satellite: str, request: Request):
        if not _local(request):
            return refused('local_only', 403)
        try:
            return JSONResponse(await session.inject(satellite, await _body(request)), headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.post('/api/sdc/orbit-design')
    async def orbit_design(request: Request):
        if not same_origin(request):
            return refused('same_origin_required', 403)
        try:
            design = await _body(request)
            # A day of geometry for a hundred satellites takes seconds: keep the server answering.
            return JSONResponse(await asyncio.to_thread(analyse_design, design), headers=NO_STORE)
        except ValueError as error:
            return refused(error)

    @router.get('/api/sdc/record')
    async def record():
        document = session.record()
        return JSONResponse(document, headers={**NO_STORE, 'Content-Disposition':
                                               f'attachment; filename="{document["run_id"]}.json"'})

    @router.get('/api/sdc/kit/sdc_operating_functions.py')
    async def kit_functions():
        # The stand-in rules themselves, handed out so a target can run the same ones.
        return PlainTextResponse(functions_source.read_text(encoding='utf-8'), headers={
            **NO_STORE, 'Content-Disposition': 'attachment; filename="sdc_operating_functions.py"'})

    return router
