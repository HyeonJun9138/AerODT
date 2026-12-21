"""Development login and native WebGL on the existing desktop launcher."""

import asyncio
from hashlib import blake2s
from contextlib import suppress
from email.message import EmailMessage
from html import escape
import json
import os
from pathlib import Path

import psutil
from starlette.datastructures import Headers
from starlette.responses import Response
from starlette.websockets import WebSocketDisconnect

from communication.web.simulation_host.relay import DashboardRelay, internal_headers
from communication.web.simulation_workspace import SLOT_FORMAT
from communication.web.simulation_host.runtime_routes import install_runtime_routes
from data.simulation.recent_flight import RecentFlight
from data.simulation.storage_layout import active_storage
from user_application.apps.simulation_host.display import Screens
from user_application.apps.simulation_host.flight_capture import FlightCapture, CONTROL, RUN, STATUS, FLIGHTS
from user_application.apps.simulation_host.portal import Portal
from user_application.apps.simulation_host.local_gmail import read_gmail, settings_path


class Desktop:
    def __init__(self, dashboard, origin):
        self.dashboard = dashboard
        self.screens = Screens(origin, desktop=True)
        self.screens.install(dashboard)
        self.relay = DashboardRelay(None, origin, local=dashboard)
        self.captures = {}
        process = psutil.Process()

        def resources():
            return {"profile": "local", "usage": {"cpu_limit": None, "memory_limit_bytes": None,
                    "memory_used_bytes": process.memory_info().rss}}

        install_runtime_routes(dashboard, resources)

    def internal(self, connection):
        return self.screens.internal(connection)

    def forget(self, session):
        self.captures.pop(session.visit, None)
        if record := self.screens.logs.pop(session.visit, None):
            record.discard()

    async def native(self, conn, receive, send, session, *, reporting=False, monitor=False):
        """Both development URLs serve this same WebGL application. Never installed by Docker."""
        scope = conn.scope
        path = scope["path"]
        ws = scope["type"] == "websocket"
        lower = path.lower()
        # A native WebGL view necessarily receives the rendered models. Keep DBs, weights
        # and file-export handlers out of the development URLs.
        blocked = lower.endswith((".db", ".sqlite", ".sqlite3", ".mbtiles", ".onnx", ".pt", ".pth",
                                 ".ckpt", ".safetensors", ".zip", ".tar", ".pkl", ".pmtiles"))
        if lower.endswith((".glb", ".gltf", ".b3dm", ".obj", ".fbx")):
            blocked = (conn.headers.get("sec-fetch-mode") == "navigate"
                       or not conn.headers.get("referer", "").startswith("http://" + conn.headers["host"] + "/"))
        if blocked or path in ("/openapi.json", "/docs", "/redoc", "/readyz"):
            if ws:
                return await send({"type": "websocket.close", "code": 1008})
            return await Response(status_code=404)(scope, receive, send)

        member = session.operator != "local"
        # Authentication establishes this private ASGI value. Never trust an HTTP owner header.
        shelf = "member:"+session.operator if member else "developer:shared"
        scope = dict(scope, aerodt_design_owner=blake2s(shelf.encode(), digest_size=16).hexdigest(),
                     aerodt_research_visit=session.visit)
        if member:
            # Use the same account + browser profile as the portal's release
            # and log handlers. Never forward a login cookie to the dashboard.
            headers = [(k, v) for k, v in scope["headers"] if k.lower() not in (b"cookie", b"x-aerodt-visit")]
            headers.extend((k.encode(), v.encode()) for k, v in internal_headers(session).items())
            scope = dict(scope, headers=headers, aerodt_member=True)

        excluded = False

        async def forward(message):
            nonlocal excluded
            if message["type"] == "http.response.start":
                if path == "/api/health":
                    if member:
                        message["headers"].append((b"x-aerodt-member", b"native"))
                        slot = Headers(scope=message).get("x-aerodt-workspace", "")
                        if (message["status"] == 200 and SLOT_FORMAT.fullmatch(slot)
                                and not session.revoked.is_set() and len(session.slots) < 128):
                            session.bind(slot)
                    else:
                        message["headers"].append((b"x-aerodt-developer", b"local"))
                    if reporting:
                        message["headers"].append((b"x-aerodt-performance", b"report"))
                    if monitor:
                        message["headers"].append((b"x-aerodt-monitor", b"available"))
                if "attachment" in Headers(scope=message).get("content-disposition", "").lower():
                    excluded = True
                    return await Response(status_code=404)(scope, receive, send)
            if not excluded:
                await send(message)

        async def serve():
            if path in FLIGHTS or path in ("/ws/live", CONTROL, RUN, STATUS):
                if session.visit not in self.captures:
                    record = self.screens.logs[session.visit] = RecentFlight()
                    self.captures[session.visit] = FlightCapture(record)
                return await self.captures[session.visit].serve(self.dashboard, scope, receive, forward)
            await self.dashboard(scope, receive, forward)

        if not ws:
            return await serve()
        if path == "/ws/display":
            return await send({"type": "websocket.close", "code": 1008})
        stream = asyncio.create_task(serve())
        expiry = asyncio.create_task(session.revoked.wait())
        try:
            done, _ = await asyncio.wait((stream, expiry), return_when=asyncio.FIRST_COMPLETED)
            if stream in done:
                return stream.result()
            with suppress(RuntimeError, WebSocketDisconnect, OSError):
                await send({"type": "websocket.close", "code": 1008})
        finally:
            expiry.cancel()
            stream.cancel()
            await asyncio.gather(expiry, stream, return_exceptions=True)

    async def close(self):
        await self.relay.close()
        await self.screens.close()


def controller_letter(access, job, report):
    # The authenticated shelf is the only recipient key. No browser-provided
    # address or personal information is kept with a controller study.
    owner = job["owner"]
    if owner == blake2s(b"developer:shared",digest_size=16).hexdigest():
        return "shared"
    recipient = next((email for email, _, seat, *_ in access.members.directory()
                      if blake2s(("member:"+seat).encode(),digest_size=16).hexdigest() == owner), None)
    if not recipient:
        return "unavailable"
    mail = access.mail_settings()
    if not mail:
        return "unavailable"
    from communication.web.simulation_host.mail import deliver
    title = f'{job["name"]} · R{job["revision"]}'
    if not report:
        rows = ["계산이 중단됐습니다. 비행체 분석에서 다시 요청할 수 있습니다."]
    else:
        checks = report["checks"]
        rows = [f'{report["runs"]}회 비행 · {round(report["elapsed_s"])}초 소요',
                "검증을 통과한 후보가 없습니다." if report["selected"] is None else
                f'종합 비용 {report["before"]:.3f} → {report["after"]:.3f} · 검증 {sum(x["passed"] for x in checks)}/{len(checks)}',
                "비행체 분석의 제어 탭에서 결과를 확인하고 적용하세요. 기존 기체는 그대로 유지됩니다."]
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = mail["sender"], recipient, "AerODT · 제어기 튜닝 결과"
    msg.set_content("\n".join([title,*rows]))
    msg.add_alternative('<div style="max-width:460px;padding:24px;border:1px solid #cedce5;border-radius:12px;color:#162f46">'
        '<b>AerODT · 제어기 튜닝</b><h2>'+escape(title)+'</h2>'+''.join('<p>'+escape(s)+'</p>' for s in rows)+'</div>',subtype="html")
    deliver(mail,msg)
    return "sent"


def local_portal(app, root: Path, port):
    origin = f"http://127.0.0.1:{port}"
    mail_file = os.environ.get("AERODT_MAIL_FILE")
    # A supplied SMTP file keeps precedence. The local setup can rotate the
    # encrypted Gmail credential between requests, without restarting a flight.
    mail = json.loads(Path(mail_file).read_text(encoding="utf-8")) if mail_file else lambda: read_gmail(settings_path(root))
    site = active_storage(root)
    workspace = diagnostics = root / "data/workspace"
    if site:
        workspace = site.workspace if port == 8766 else site.host / "previews" / str(port)
        diagnostics = site.host if port == 8766 else workspace
    portal = Portal({}, origin, storage=workspace / "settings/identity",
                    performance_directory=diagnostics / "logs",
                    development=True, local=Desktop(app, origin), mail=mail)
    # Browser cookies are shared by ports on one host, but each process owns its
    # sessions. A parallel preview must not replace a running flight's login.
    controller = getattr(getattr(app, "state", None), "controller_server", None)
    if controller:
        controller.notify = lambda job, report: controller_letter(portal.access, job, report)
    if port != 8766:
        portal.access.cookie += f"_{port}"
        portal.access.change += f"_{port}"
    return portal
