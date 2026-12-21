"""Access checks for the research directory and its dedicated HTTP endpoints."""
from urllib.parse import urlsplit
import json
from starlette.requests import HTTPConnection, Request
from starlette.responses import JSONResponse

from communication.web.simulation_workspace import PROFILE, PROFILE_FORMAT, SLOT_FORMAT

_UNLOCK = "/api/v1/research/unlock"
_LOCK = "/api/v1/research/lock"
_DEDICATED = ("/api/twinning-test","/api/live/uam","/api/landing-assist",
              "/api/v1/drone/urban","/api/sdc/targets","/api/sdc/kit")


def _private(connection):
    visit = connection.scope.get("aerodt_research_visit")
    profile = connection.cookies.get(PROFILE,"")
    account = visit or (profile if PROFILE_FORMAT.fullmatch(profile) else "")
    if not account:
        return None
    slots = connection.headers.getlist("x-aerodt-workspace") + connection.query_params.getlist("adt_workspace")
    if slots and (len(set(slots)) != 1 or not SLOT_FORMAT.fullmatch(slots[0])):
        return None
    return (account, slots[0] if slots else "")


class ResearchAccess:
    def __init__(self,app,*,pin,required=False):
        self.app,self.pin,self.required = app,pin,required

    async def __call__(self,scope,receive,send):
        if scope["type"] not in ("http","websocket"):
            return await self.app(scope,receive,send)
        path = scope["path"]
        if path in (_UNLOCK, _LOCK) and scope["type"]=="http":
            request = Request(scope,receive)
            status = 403
            origin = request.headers.get("origin")
            if (request.method=="POST" and request.headers.get("content-type","").split(";")[0]=="application/json"
                    and (not origin or urlsplit(origin).netloc==request.headers.get("host"))):
                raw = bytearray()
                async for chunk in request.stream():
                    if len(raw)+len(chunk)>96:
                        status = 413
                        break
                    raw.extend(chunk)
                if len(raw)<=96 and status!=413:
                    try:
                        obj = json.loads(raw)
                    except ValueError:
                        obj = {}
                    if path == _LOCK:
                        self.pin.lock(_private(request))
                        status = 200
                    else:
                        source = request.client.host if request.client else "local"
                        status = await self.pin.check(_private(request),source,obj.get("pin") if isinstance(obj,dict) else None)
            reply = JSONResponse({"open":path==_UNLOCK and status==200},status,headers={"Cache-Control":"no-store"})
            return await reply(scope,receive,send)
        protected = any(path==root or path.startswith(root+"/") for root in _DEDICATED)
        shared = path=="/api/sdc/configuration" or path=="/api/v1/drone/flight"
        if (protected or shared) and (scope.get("aerodt_research_visit") or self.required):
            allowed = self.pin.valid(_private(HTTPConnection(scope)))
            if protected and not allowed:
                if scope["type"]=="websocket":
                    return await send({"type":"websocket.close","code":1008})
                return await JSONResponse({"error":"research_locked"},403,headers={"Cache-Control":"no-store"})(scope,receive,send)
            scope = dict(scope,aerodt_research=allowed)
        await self.app(scope,receive,send)
