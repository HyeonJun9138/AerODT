"""Select the dashboard tab's simulation before HTTP or socket handlers run."""

import hashlib
import re
import secrets

from starlette.datastructures import MutableHeaders
from starlette.requests import HTTPConnection
from starlette.responses import JSONResponse


PROFILE = "aerodt_profile"
PROFILE_FORMAT = re.compile(r"[0-9a-f]{48}")
SLOT_FORMAT = re.compile(r"t[0-9]{1,4}|[0-9a-f]{32}")


class WorkspaceUnavailable(Exception):
    """No instance can be leased without displacing another user."""


def workspace_key(profile, slot):
    if not PROFILE_FORMAT.fullmatch(profile) or not SLOT_FORMAT.fullmatch(slot):
        raise ValueError("Invalid simulation workspace identity")
    return hashlib.blake2s(f"{profile}:{slot}".encode("ascii"), digest_size=16).hexdigest()


def set_dashboard_profile(request, response):
    # Only the slot is ever put into a WebSocket or download URL.
    if not PROFILE_FORMAT.fullmatch(request.cookies.get(PROFILE, "")):
        response.set_cookie(PROFILE, secrets.token_hex(24), max_age=365 * 86400,
                            httponly=True, samesite="strict", secure=request.url.scheme == "https")
    return response


def _simulation_path(path):
    if path in ("/ws/live", "/api/health"):
        return True
    if not path.startswith("/api/"):
        return False
    if path.startswith(("/api/v1/drone/urban/", "/api/v1/drone/camera-renderer/",
                        "/api/v1/drone/camera-jpeg/", "/api/live/weather")):
        return False
    family, _, resource = path[5:].partition("/")
    if family == "v1":
        return resource.partition("/")[0] in {
            "drone", "uam", "integrated-operations", "comm-studio",
            "psu-lab", "vertiport-studio", "route-studio",
        }
    return family in {
        "simulation", "operations", "decisions", "library", "live", "sdc",
        "twinning-test", "camera", "landing-assist", "perception", "prediction",
    }


class SimulationWorkspaceRouting:
    def __init__(self, app, pool):
        self.app = app
        self.pool = pool

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket") or not _simulation_path(scope["path"]):
            return await self.app(scope, receive, send)
        request = HTTPConnection(scope)
        slots = request.headers.getlist("x-aerodt-workspace") + request.query_params.getlist("adt_workspace")

        async def refuse(status, reason):
            if scope["type"] == "websocket":
                return await send({"type": "websocket.close", "code": 1013 if status == 503 else 1008})
            response = JSONResponse({"error": "simulation_workspace", "message": reason},
                                    status_code=status, headers={"Cache-Control": "no-store"})
            return await response(scope, receive, send)

        if not slots:
            # SDK/CLI clients keep their existing explicitly shared server.
            if (scope.get("aerodt_member") or (scope["path"] != "/api/health" and PROFILE in request.cookies
                    and ("sec-fetch-site" in request.headers or "origin" in request.headers))):
                return await refuse(400, "시뮬레이션 창 정보가 없습니다. 새로고침해 주세요.")
            return await self.app(scope, receive, send)
        if len(set(slots)) != 1 or not SLOT_FORMAT.fullmatch(slots[0]):
            return await refuse(400, "시뮬레이션 창 정보가 잘못되었습니다.")
        profile = request.cookies.get(PROFILE, "")
        if not PROFILE_FORMAT.fullmatch(profile):
            return await refuse(403, "시뮬레이션 세션을 확인할 수 없습니다. 새로고침해 주세요.")
        # 128 bits, fixed width. Keep room for atomic analysis filenames on Windows.
        key = workspace_key(profile, slots[0])

        async def private_send(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "private, no-store"
                if scope["path"] == "/api/health":
                    headers["X-AeroDT-Workspace"] = slots[0]
            await send(message)

        try:
            async with self.pool.lease(key) as simulation:
                await simulation(dict(scope), receive, private_send)
        except WorkspaceUnavailable:
            return await refuse(503, "현재 새 시뮬레이션을 열 수 없습니다. 잠시 후 다시 시도해 주세요.")
