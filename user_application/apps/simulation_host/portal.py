"""Only the viewer, account forms and this login's recent flight are public."""

import asyncio
import json
import os
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from starlette.requests import HTTPConnection, Request
from starlette.websockets import WebSocket
from user_application.apps.simulation_host.release import CHANNEL, ServerNotice
from starlette.responses import FileResponse, JSONResponse, Response

from communication.web.simulation_host.relay import DashboardRelay
from data.settings.members import Members
from user_application.apps.simulation_host.access import Access
from user_application.apps.simulation_host.administration import Administration
from user_application.apps.simulation_host.access_forms import ASSETS, PAGES, PAGESPEC, PRIVATE
from user_application.apps.simulation_host.provision import SOCKET, check_accounts, valid_origin
from user_application.apps.simulation_host.sessions import Logins
from user_application.apps.simulation_host.performance import (
    DB_ERRORS, PAGES_BY_PATH, PROBE, REPORT, PerformanceMonitor, peer,
)

VIEW = {"/": "screen.html", "/view/player.js": "player.js", "/view/player.css": "player.css"}
OPERATIONS = {
    ("GET", "/api/v1/runtime"), ("POST", "/api/v1/runtime/workspace"),
    ("DELETE", "/api/v1/runtime/workspace"), ("GET", "/api/v1/host/flight-log"),
    ("GET", "/api/v1/host/flight-log/status"), ("WS", "/ws/display"),
}


async def read_form(request):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 4096:
            raise ValueError()
        body.extend(chunk)
    if not body:
        return {}
    if request.headers.get("content-type", "").partition(";")[0] != "application/x-www-form-urlencoded":
        raise ValueError()
    # Joining sends the most: a name, an address, a password and its confirmation.
    data = parse_qs(body.decode("utf-8"), strict_parsing=True, max_num_fields=4)
    if any(len(values) != 1 for values in data.values()):
        raise ValueError()
    return {k: v[0] for k, v in data.items()}


class Portal:
    def __init__(self, accounts, origin, *, storage, directory=Path(SOCKET) / "workers", lifetime=28800,
                 development=False, mail=None, local=None, performance_directory=None):
        self.origin = valid_origin(origin)
        self.host = urlsplit(self.origin).netloc
        self.local = local
        self.notice = ServerNotice()
        self.before_listen = None
        self.network_listener = None
        secure = self.origin.startswith("https://")
        if development and not self.origin.startswith(("http://127.0.0.1:", "http://localhost:")):
            raise ValueError("Developer access requires the loopback site.")
        operators, seats = {}, []
        developer = "local" if local and development else None
        self.relays = {}
        for name, account in accounts.items():
            key = account["id"]
            role = account.get("role", "operator")
            if role == "developer":
                if not development:
                    continue
                developer = key
            elif role == "signup":
                seats.append(key)
            else:
                operators[name] = account
            self.relays[key] = DashboardRelay(directory / key / "worker.sock", self.origin)
        self.cleanups = set()
        self.logins = Logins(operators, lifetime, on_revoke=self.schedule_release)
        members = Members(storage / "accounts.sqlite3", None if local else seats)
        self.access = Access(self.logins, members, secure=secure, developer=developer, mail=mail)
        self.performance = None
        if local and development and performance_directory is not None:
            try:
                self.performance = PerformanceMonitor(performance_directory)
                self.access.forms.monitor = True
            except DB_ERRORS:
                # A diagnostic store is optional. Login and rendering must still work.
                pass
        self.administration = Administration(self.access, self.performance) if local and development else None

    def relay(self, session):
        return self.local.relay if self.local else self.relays[session.operator]

    def schedule_release(self, session):
        if self.performance and (visit := self.performance.retire(session)):
            job = asyncio.create_task(self.performance.finish(visit))
            self.cleanups.add(job)
            job.add_done_callback(self.cleanups.discard)

        def returned():
            return any(active.profile == session.profile and active.operator == session.operator
                       for active in self.logins.active.values())

        if self.local:
            self.local.forget(session)
            if session.operator == "local":
                return
        task = asyncio.create_task(self.relay(session).release_idle(session, returned))
        self.cleanups.add(task)
        task.add_done_callback(self.cleanups.discard)

    async def shutdown(self):
        self.logins.close()
        if self.performance:
            await self.performance.close()
        if self.cleanups:
            await asyncio.gather(*self.cleanups, return_exceptions=True)
        for relay in self.relays.values():
            await relay.close()
        if self.local:
            await self.local.close()

    async def lifespan(self, scope, receive, send):
        if self.local:
            async def receive_local():
                event = await receive()
                if event["type"] == "lifespan.startup" and self.performance:
                    self.performance.start()
                if event["type"] == "lifespan.shutdown":
                    await self.shutdown()
                return event
            async def send_local(message):
                if message["type"] == "lifespan.startup.complete" and self.before_listen:
                    try:
                        self.before_listen()
                    except (OSError, RuntimeError) as error:
                        return await send({"type": "lifespan.startup.failed", "message": str(error)})
                await send(message)
            return await self.local.dashboard(scope, receive_local, send_local)
        await receive()
        await send({"type": "lifespan.startup.complete"})
        await receive()
        await self.shutdown()
        await send({"type": "lifespan.shutdown.complete"})

    def trusted(self, conn, safe_read, network=False):
        hosts = [self.host]
        if network:
            hosts = [f"{self.network_listener[0]}:{self.network_listener[1]}"]
        elif self.local:
            if not conn.client or conn.client.host not in ("127.0.0.1", "::1"):
                return False
            hosts.append("localhost:" + str(urlsplit(self.origin).port))
        if len(conn.headers.getlist("host")) != 1 or conn.headers["host"] not in hosts:
            return False
        origin = self.origin.split(":", 1)[0] + "://" + conn.headers["host"]
        origins = conn.headers.getlist("origin")
        arrival = safe_read and conn.scope["path"] in ("/", "/account/login", "/account")
        return ((origins == [origin] or (not origins and safe_read))
                and (arrival or conn.headers.get("sec-fetch-site", "none") in ("none", "same-origin")))

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            return await self.lifespan(scope, receive, send)
        if scope["type"] == "http" and self.administration:
            forward = send

            async def count_response(message):
                if message["type"] == "http.response.start":
                    self.administration.responses += 1
                    if 500 <= message["status"] < 600:
                        self.administration.errors += 1
                await forward(message)

            send = count_response
        conn = HTTPConnection(scope)
        ws = scope["type"] == "websocket"
        method = "WS" if ws else scope["method"]
        path = scope["path"]
        safe_read = method in ("GET", "HEAD")
        network = bool(self.local and self.network_listener and
                      tuple(scope.get("server") or ()) == self.network_listener)
        trusted = self.trusted(conn, safe_read, network)
        if ws and path == CHANNEL:
            socket = WebSocket(scope, receive, send)
            if not trusted:
                return await socket.close(code=1008)
            return await self.notice.subscribe(socket)
        session = self.logins.find(conn.cookies.get(self.access.cookie, ""))
        owner_pc = bool(self.administration and trusted and not network and peer(conn) in ("127.0.0.1", "::1"))
        # A master must authenticate separately on each listener. A network
        # login never grants local setup or developer privileges.
        network_master = bool(self.administration and trusted and network)
        if session and session.master and not (network_master if session.network_master else owner_pc):
            session = None
        administrator = session if session and session.master else None
        if self.local and self.local.internal(conn):
            return await self.local.screens.serve(self.local.dashboard, conn, receive, send)
        # Both sign-in paths on the desktop launcher use the browser's WebGL
        # view. Keep account, diagnostics and workspace controls on the portal.
        if (self.local and trusted and session and path not in ("/account", PROBE)
                and not path.startswith(("/account/", "/api/v1/host/"))
                and not (session.operator != "local" and path in ("/api/v1/runtime", "/api/v1/runtime/workspace"))):
            reporting = path == "/api/health" and self.performance and self.performance.enabled(session)
            monitor = path == "/api/health" and self.performance and self.performance.can_read(conn, session, network)
            return await self.local.native(conn, receive, send, session, reporting=reporting, monitor=monitor)
        if ws:
            if not trusted or not session or (method, path) not in OPERATIONS:
                return await send({"type": "websocket.close", "code": 1008})
            return await self.relay(session)(scope, receive, send, session)
        if path == "/healthz" and safe_read:
            response = JSONResponse({"live": True}, headers=PRIVATE)
        elif not trusted:
            response = JSONResponse({"error": "wrong_origin"}, status_code=403, headers=PRIVATE)
        elif self.local and not network and path == "/api/health" and safe_read:
            response = JSONResponse({"status": "ready", "schema_version": 1}, headers=PRIVATE)
        elif path in ASSETS and safe_read:
            response = FileResponse(ASSETS[path], headers=PRIVATE)
        elif administrator and (path.startswith("/api/v1/host/admin/") or path.startswith("/account/administration.")
                                or path in PAGES_BY_PATH):
            response = await self.administration.route(conn, administrator, lambda: read_form(Request(scope, receive)))
        elif path.startswith(("/api/v1/host/admin/", "/account/administration.")):
            response = Response(status_code=403 if session else 401, headers=PRIVATE)
        elif self.performance and (path in PAGES_BY_PATH or path in (PROBE, REPORT)):
            if not session:
                response = Response(status_code=401, headers=PRIVATE)
            else:
                response = await self.performance.route(conn, receive, session, network)
        elif path.startswith("/account/") and method == "POST":
            try:
                fields = await read_form(Request(scope, receive))
            except ValueError:
                response = Response(status_code=400)
            else:
                async def accepted(login):
                    if self.performance and login:
                        reviewer = not network and peer(conn) in ("127.0.0.1", "::1") and login.operator == "local"
                        await self.performance.opened(conn, login, fields.get("performance") != "off", reviewer)

                response = await self.access.submit(path[9:], fields, conn.cookies, on_login=accepted,
                                                    local_setup=owner_pc, network_master=network_master,
                                                    administrator=administrator)
        elif safe_read and path.startswith("/account/") and path[9:] in PAGESPEC:
            mode = path[9:]
            if mode == "password" and not await self.access.change_pending(conn.cookies, local_setup=owner_pc):
                response = self.access.redirect("/account/login")
            elif mode == "login" and session:
                response = self.access.redirect("/account")
            else:
                response = self.access.forms.form(mode, master_join=bool(administrator and mode=="join"))
        elif not session:
            if safe_read and path in ("/", "/account"):
                pending = await self.access.change_pending(conn.cookies)
                response = self.access.redirect("/account/password" if pending else "/account/login")
            else:
                response = JSONResponse({"error": "login_required"}, status_code=401, headers=PRIVATE)
        elif path == "/account" and safe_read:
            response = FileResponse(PAGES / "account.html", headers=PRIVATE)
        elif path == "/api/v1/host/session" and safe_read:
            response = JSONResponse({
                "schema_version": 1, "username": session.username,
                "master": bool(administrator),
                "monitor": bool(administrator or (self.performance and self.performance.can_read(conn, session, network))),
                "remaining_seconds": max(0, int(session.deadline - self.logins.clock())),
                "slots": [{"slot": slot, "handle": handle} for handle, slot in session.slots.items()],
            }, headers=PRIVATE)
        elif path in VIEW and safe_read:
            response = FileResponse(PAGES / VIEW[path], headers=PRIVATE)
        elif (self.performance and path == "/api/v1/runtime/workspace" and method == "POST"
              and not scope["query_string"] and self.performance.enabled(session)):
            async def allow_reporting(message):
                if message["type"] == "http.response.start" and 200 <= message["status"] < 300:
                    message.setdefault("headers", []).append((b"x-aerodt-performance", b"report"))
                await send(message)
            return await self.relay(session)(scope, receive, allow_reporting, session)
        elif (method, path) in OPERATIONS and not scope["query_string"]:
            return await self.relay(session)(scope, receive, send, session)
        else:
            response = JSONResponse({"error": "not_available"}, status_code=404, headers=PRIVATE)
        await response(scope, receive, send)


def from_environment():
    secrets = Path("/run/secrets")
    accounts = check_accounts(json.loads((secrets / "accounts").read_text(encoding="utf-8")))
    hours = int(os.environ.get("AERODT_LOGIN_HOURS", "8"))
    if not 1 <= hours <= 24:
        raise ValueError("Invalid login lifetime")
    mail = json.loads((secrets / "mail").read_text(encoding="utf-8")) if (secrets / "mail").exists() else None
    return Portal(accounts, os.environ["AERODT_ORIGIN"], storage=Path("/var/lib/aerodt"), lifetime=hours * 3600,
                  development=os.environ.get("AERODT_DEVELOPMENT") == "1", mail=mail)
