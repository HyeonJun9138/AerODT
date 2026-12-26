"""Digital-side telemetry and validated, persisted sensor-alignment settings."""
import asyncio
import ipaddress
import re
from fastapi import APIRouter,Request
from fastapi.responses import JSONResponse
from communication.web.live_routes import same_origin


# Where the Twin may be told to read observations from: this PC, or an address
# on a private network or VPN. The address is typed by the operator at this PC's
# own screen and the path asked of it is fixed, so the Twin cannot be pointed at
# a name, another scheme, a public host or a cloud metadata address.
SOURCE_NETWORKS=tuple(ipaddress.ip_network(block) for block in
    ('127.0.0.0/8','10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','100.64.0.0/10'))


def source_address(url):
    match=re.fullmatch(r'http://(\d{1,3}(?:\.\d{1,3}){3}):([0-9]{1,5})',url) if isinstance(url,str) else None
    if not match or not 1024<=int(match[2])<=65535:
        raise ValueError('http://IPv4주소:포트(1024~65535) 형식으로 입력해 주세요.')
    try:address=ipaddress.IPv4Address(match[1])
    except ValueError:raise ValueError('IPv4 주소를 확인해 주세요.') from None
    if not any(address in block for block in SOURCE_NETWORKS):
        raise ValueError('이 PC이거나 내부망과 VPN 주소여야 합니다.')
    return f'http://{address}:{int(match[2])}'


def create_physical_uam_router(feed):
    router=APIRouter()
    @router.get('/api/live/uam')
    async def status():
        # The day's status may wait for the step that is being flown, so a worker thread asks for it. The rest is written by
        # the event loop and read on it.
        ask=getattr(feed,'operation_status',None)
        operations=await asyncio.to_thread(ask) if ask else None
        return JSONResponse(feed.describe(operations),headers={'Cache-Control':'no-store'})
    @router.get('/api/live/uam/calibration-example')
    async def calibration_example():return JSONResponse(feed.calibration_example(),headers={'Cache-Control':'no-store'})
    @router.get('/api/live/uam/alignment')
    async def alignment():return JSONResponse(feed.alignment_status(),headers={'Cache-Control':'no-store'})
    @router.put('/api/live/uam/alignment')
    async def configure_alignment(request:Request):
        if not same_origin(request):return JSONResponse({'error':'same_origin_required'},403)
        try:
            import json
            raw=bytearray()
            async for part in request.stream():
                raw.extend(part)
                if len(raw)>4096:raise ValueError('설정이 너무 큽니다.')
            return feed.configure_alignment(json.loads(raw))
        except (ValueError,TypeError) as error:return JSONResponse({'error':'invalid','message':str(error)},422)
    @router.put('/api/live/uam/source')
    async def source(request:Request):
        # Only the authenticated SSH forward or this Twin's local console may administer the source.
        if not request.client or request.client.host not in ('127.0.0.1','::1') or not same_origin(request):
            return JSONResponse({'error':'local_only'},403)
        try:
            raw=bytearray()
            async for chunk in request.stream():
                raw.extend(chunk)
                if len(raw)>2048:raise ValueError('설정이 너무 큽니다.')
            import json
            value=json.loads(raw)
            return feed.set_source(source_address(value.get('source_url') if isinstance(value,dict) else None))
        except (ValueError,TypeError) as error:return JSONResponse({'error':'invalid','message':str(error)},422)
    @router.delete('/api/live/uam/source')
    async def forget_source(request:Request):
        # The same hands that may set the source may take it away: reception ends and nothing is asked for.
        if not request.client or request.client.host not in ('127.0.0.1','::1') or not same_origin(request):
            return JSONResponse({'error':'local_only'},403)
        return feed.set_source('')
    @router.get('/api/live/uam/{entity_id}')
    async def detail(entity_id:str):
        result=feed.detail(entity_id)
        return JSONResponse(result if result else {'error':'not_found'},status_code=200 if result else 404,headers={'Cache-Control':'no-store'})
    @router.get('/api/live/uam/{entity_id}/track')
    async def track(entity_id:str):
        result=feed.track(entity_id)
        return JSONResponse(result if result else {'error':'not_found'},status_code=200 if result else 404,headers={'Cache-Control':'no-store'})
    return router
