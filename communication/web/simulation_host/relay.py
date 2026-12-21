"""Route only operator controls, display frames and the last flight's numeric CSV."""

import asyncio
from contextlib import suppress
from hashlib import blake2s
from urllib.parse import parse_qsl, urlsplit

import httpx
from starlette.datastructures import Headers
from starlette.responses import JSONResponse, Response
from starlette.websockets import WebSocket, WebSocketDisconnect
from websockets.asyncio.client import unix_connect
from websockets.exceptions import ConnectionClosed, WebSocketException

from communication.web.simulation_workspace import PROFILE, SLOT_FORMAT

WORKSPACE = "x-aerodt-workspace"
VISIT = "x-aerodt-session-slot"
CONTROL = "/api/v1/runtime/workspace"
LOG = "/api/v1/host/flight-log"


def internal_headers(session, slot=None):
    # The browser never chooses a disk location, visit id, account or worker.
    profile = blake2s(f"{session.operator}:{session.profile}".encode(), digest_size=24).hexdigest()
    headers = {"cookie": f"{PROFILE}={profile}", "x-aerodt-visit": session.visit}
    if slot:
        headers[WORKSPACE] = slot
    return headers


class DashboardRelay:
    def __init__(self, path, origin, *, local=None):
        self.path = str(path)
        self.origin = origin
        self.host = urlsplit(origin).netloc
        self.local = local
        transport = (httpx.ASGITransport(app=local) if local else
                     httpx.AsyncHTTPTransport(uds=self.path, trust_env=False))
        self.client = httpx.AsyncClient(base_url="http://worker", transport=transport, timeout=35, trust_env=False)

    async def close(self):
        await self.client.aclose()

    async def release_idle(self, session, returned):
        pending = set(session.slots.values())
        try:
            async with asyncio.timeout(5):
                await self.client.delete(LOG, headers=internal_headers(session))
                for delay in (0, .15, .5, 1.5):
                    if not pending:
                        return
                    await asyncio.sleep(delay)
                    for slot in tuple(pending):
                        if returned():
                            return
                        response = await self.client.delete(CONTROL, headers=internal_headers(session, slot))
                        if response.status_code != 409:
                            pending.discard(slot)
        except (TimeoutError, httpx.HTTPError):
            # The normal idle timeout still applies.
            return

    async def __call__(self, scope, receive, send, session):
        if scope["type"] == "websocket":
            try:
                items = parse_qsl(scope["query_string"].decode("ascii"), max_num_fields=1, strict_parsing=True)
                handle = items[0][1] if len(items) == 1 and items[0][0] == "slot" else ""
                headers = internal_headers(session, session.slots[handle])
            except (KeyError, ValueError):
                return await send({"type": "websocket.close", "code": 1008})
            if self.local:
                trusted = dict(scope, headers=[(k.encode(), v.encode()) for k, v in headers.items()],
                               query_string=b"", visit_ended=session.revoked)
                return await self.local(trusted, receive, send)
            return await self.socket(WebSocket(scope, receive, send), "/ws/display", headers, session)
        reply = await self.request(scope, session)
        reply.headers["Cache-Control"] = "private, no-store"
        reply.headers["X-Content-Type-Options"] = "nosniff"
        return await reply(scope, receive, send)

    async def request(self, scope, session):
        method, path = scope["method"], scope["path"]
        slot = None
        if path == CONTROL:
            slots = Headers(scope=scope).getlist(WORKSPACE)
            if len(slots) != 1 or not SLOT_FORMAT.fullmatch(slots[0]):
                return JSONResponse({"error": "invalid_workspace"}, 400)
            slot = slots[0] if method == "POST" else session.slots.get(slots[0])
            if not slot:
                return JSONResponse({"error": "unknown_workspace"}, 403)
        try:
            upstream = await self.client.request(method, path, headers=internal_headers(session, slot))
        except httpx.HTTPError:
            return JSONResponse({"error": "worker_unavailable"}, 503)
        if path == LOG and upstream.status_code == 200 and upstream.headers.get("content-type", "").startswith("text/csv"):
            return Response(upstream.content, media_type="text/csv; charset=utf-8",
                            headers={"Content-Disposition": 'attachment; filename="aerodt-flight.csv"'})
        if not upstream.headers.get("content-type", "").startswith("application/json"):
            return JSONResponse({"error": "unavailable"}, 404)
        response = Response(upstream.content, media_type="application/json", status_code=upstream.status_code)
        if path == CONTROL and upstream.is_success:
            if method == "POST":
                response.headers[VISIT] = session.bind(slot)
            else:
                session.slots.pop(slots[0], None)
        return response

    async def socket(self, browser, target, headers, session):
        async def send_to_worker(worker):
            while True:
                frame = await browser.receive()
                if frame["type"] == "websocket.disconnect":
                    return 1000
                data = frame.get("bytes")
                await worker.send(data if data is not None else frame["text"])

        async def send_to_browser(worker):
            while True:
                data = await worker.recv()
                if isinstance(data, bytes):
                    await browser.send_bytes(data)
                else:
                    await browser.send_text(data)

        code = 1013
        try:
            async with unix_connect(self.path, "ws://" + self.host + target, origin=self.origin,
                                    additional_headers=headers, compression=None,
                                    max_size=8 * 1024 * 1024, close_timeout=2, open_timeout=35) as worker:
                await browser.accept()
                expiry = asyncio.create_task(session.revoked.wait())
                tasks = {expiry, asyncio.create_task(send_to_worker(worker)),
                         asyncio.create_task(send_to_browser(worker))}
                try:
                    done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                    code = 1008 if expiry in done else next(iter(done)).result()
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
        except ConnectionClosed as error:
            code = error.rcvd.code if error.rcvd else 1011
            if code in (1005, 1006, 1015):
                code = 1011
        except (OSError, WebSocketDisconnect, WebSocketException, TimeoutError):
            code = 1013
        finally:
            with suppress(RuntimeError, OSError, WebSocketDisconnect):
                await browser.close(code)
