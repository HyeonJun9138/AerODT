"""Administrative views on the owning PC. No file browser or arbitrary SQL."""
import asyncio
import hashlib
import hmac
import secrets
import sqlite3
import time
from contextlib import closing

import psutil
from starlette.responses import FileResponse, HTMLResponse, JSONResponse

from user_application.apps.simulation_host.access_forms import PAGES, PASSWORD_ATTRIBUTES, PASSWORD_GUIDE, PRIVATE
from user_application.apps.simulation_host.performance import DB_ERRORS
from user_application.apps.simulation_host.provision import new_credentials, password_digest, valid_new_password
from user_application.apps.simulation_host.sessions import Busy
from user_application.apps.web_dashboard import credentials


def reply(status, **values):
    return JSONResponse(values, status_code=status, headers=PRIVATE)


class Administration:
    def __init__(self, access, performance):
        self.members = access.members
        self.logins = access.logins
        self.performance = performance
        self.key = secrets.token_bytes(32)
        self.responses = self.errors = 0
        self.checking = asyncio.Lock()
        self.provider_lock = asyncio.Lock()
        self.provider_versions = {name: secrets.token_hex(12) for name in credentials.PROVIDERS}

    def check_databases(self):
        def check(path):
            try:
                with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro", uri=True, timeout=2)) as db:
                    return db.execute("PRAGMA quick_check(1)").fetchone() == ("ok",)
            except DB_ERRORS:
                return False
        return dict(accounts=check(self.members.path),
                    performance=bool(self.performance and check(self.performance.history.path)))

    def revision(self, email, seat, salt):
        data = "\0".join((email, seat, salt)).encode()
        return hmac.new(self.key, data, hashlib.sha256).hexdigest()

    def directory(self):
        return [dict(email=email, name=name, master=bool(master), setup=bool(initial),
                     revision=self.revision(email, seat, salt))
                for email, name, seat, salt, master, initial in self.members.directory()]

    def overview(self):
        memory = psutil.virtual_memory()
        disk = psutil.disk_usage(str(self.members.path.parent))
        proc = psutil.Process()
        now = time.time()
        data = dict(now=now, uptime=round(now-proc.create_time()), process=proc.memory_info().rss,
                    cpu=psutil.cpu_percent(interval=.1), ram=memory.percent, ram_total=memory.total,
                    disk_total=disk.total, disk_free=disk.free, accounts_bytes=self.members.path.stat().st_size,
                    members=len(self.members.directory()), performance_bytes=None, history=[])
        if self.performance:
            store = self.performance.history
            try:
                data.update(store.host_summary(), performance_bytes=store.path.stat().st_size)
            except DB_ERRORS:
                pass
        return data

    async def mutate(self, action, fields, session, revision=""):
        current = fields.get("current", "")
        if not 1 <= len(current) <= 256:
            return reply(400, error="현재 비밀번호를 입력해 주세요.")
        self.logins.throttle(session.username)
        actor = await asyncio.to_thread(self.members.find, session.username)
        if not actor or not actor["master"] or actor["initial"] or actor["id"] != session.operator:
            return reply(403, error="관리자 인증이 필요합니다.")
        async with self.logins.verifiers:
            digest = await asyncio.to_thread(password_digest, current, actor["salt"])
        if not secrets.compare_digest(actor["scrypt"], digest):
            return reply(403, error="현재 비밀번호가 일치하지 않습니다.")
        if action == "providers":
            name = fields.get("provider")
            if name not in self.provider_versions:
                return reply(400, error="등록할 서비스를 확인해 주세요.")
            async with self.provider_lock:
                if self.provider_versions[name] != revision:
                    return reply(409, error="설정이 바뀌었습니다. 창을 닫고 다시 열어 주세요.")
                status = await asyncio.to_thread(credentials.provider_state, name)
                if status["state"] == "external":
                    return reply(409, error="서버 환경 변수에서 관리하는 키입니다.")
                if session.revoked.is_set():
                    return reply(401, error="다시 로그인해 주세요.")
                try:
                    await asyncio.to_thread(credentials.save_provider, name, fields)
                except ValueError:
                    return reply(400, error="입력값과 공백을 확인해 주세요.")
                except OSError:
                    return reply(503, error="키를 저장하지 못했습니다. 서버 저장 권한을 확인해 주세요.")
                self.provider_versions[name] = secrets.token_hex(12)
                return reply(200, changed=True)
        if action == "password":
            password = fields.get("password", "")
            if not valid_new_password(password):
                return reply(400, error=PASSWORD_GUIDE)
            if password != fields.get("confirm"):
                return reply(400, error="두 비밀번호가 일치하지 않습니다.")
            async with self.logins.verifiers:
                verifier = await asyncio.to_thread(new_credentials, password)
            if session.revoked.is_set() or not await asyncio.to_thread(
                    self.members.rotate, session.username, actor["salt"], verifier):
                return reply(409, error="다시 로그인해 주세요.")
            self.logins.drop_user(session.username)
            return reply(200, changed=True)
        if action != "delete":
            return reply(400, error="알 수 없는 관리자 작업입니다.")
        email = fields.get("email", "")
        target = await asyncio.to_thread(self.members.find, email)
        if not target or target["master"] or email == session.username:
            return reply(409, error="삭제할 수 없는 계정입니다.")
        expected = self.revision(email, target["id"], target["salt"])
        if (session.revoked.is_set() or not secrets.compare_digest(expected.encode(), fields.get("revision", "").encode())
                or not await asyncio.to_thread(self.members.remove_member, email, target["id"], target["salt"])):
            return reply(409, error="계정이 변경되었습니다. 목록을 다시 확인해 주세요.")
        self.logins.drop_user(email)
        return reply(200, deleted=True)

    async def route(self, conn, session, form):
        path, method = conn.scope["path"], conn.scope["method"]
        if conn.scope["query_string"]:
            return reply(400, error="잘못된 요청입니다.")
        try:
            if method == "GET" and path == "/account/monitor":
                frame = (PAGES / "monitor.html").read_text(encoding="utf8")
                panel = (PAGES / "administration.html").read_text(encoding="utf8")
                panel = panel.replace("data-password-rules", PASSWORD_ATTRIBUTES)
                return HTMLResponse(frame.replace("<!--management-->", panel), headers=PRIVATE)
            if method == "GET" and path in ("/account/administration.js", "/account/administration.css",
                                             "/account/monitor.js", "/account/monitor.css"):
                return FileResponse(PAGES / path.split("/")[-1], headers=PRIVATE)
            if method == "GET" and path == "/api/v1/host/admin/overview":
                data = await asyncio.to_thread(self.overview)
                return reply(200, **data, sessions=len(self.logins.active), responses=self.responses, errors=self.errors)
            if method == "POST" and path == "/api/v1/host/admin/check" and conn.headers.get("X-AeroDT-Admin") == "1":
                if self.checking.locked():
                    return reply(409, error="이미 점검 중입니다.")
                async with self.checking:
                    return reply(200, **await asyncio.to_thread(self.check_databases))
            if method == "GET" and path == "/api/v1/host/admin/members":
                rows = await asyncio.to_thread(self.directory)
                return reply(200, accounts=rows, username=session.username)
            if path == "/api/v1/host/admin/providers":
                writable = not session.network_master or conn.scope["scheme"] == "https"
                if method == "GET":
                    async with self.provider_lock:
                        rows = await asyncio.to_thread(lambda: {
                            name: dict(credentials.provider_state(name), revision=version)
                            for name, version in self.provider_versions.items()})
                    return reply(200, providers=rows, writable=writable)
                if method == "POST" and conn.headers.get("X-AeroDT-Admin") == "1":
                    if not writable:
                        return reply(403, error="서버 PC 또는 HTTPS에서 등록해 주세요.")
                    return await self.mutate("providers", await form(), session,
                                             conn.headers.get("X-AeroDT-Revision", ""))
            if (method == "POST" and path in ("/api/v1/host/admin/delete", "/api/v1/host/admin/password")
                    and conn.headers.get("X-AeroDT-Admin") == "1"):
                return await self.mutate(path.split("/")[-1], await form(), session)
        except Busy:
            return reply(429, error="1분 후 다시 시도해 주세요.")
        except ValueError:
            return reply(400, error="입력을 확인해 주세요.")
        except (*DB_ERRORS, psutil.Error):
            return reply(503, error="저장소에 연결할 수 없습니다.")
        return reply(405, error="지원하지 않는 요청입니다.")
