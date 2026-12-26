"""A trusted dashboard renders in a disposable browser, publishing only JPEG frames."""

import asyncio
import base64
from contextlib import suppress
import json
import os
import secrets
import sys
from urllib.parse import urlsplit

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.websockets import WebSocket, WebSocketDisconnect

from communication.web.simulation_host.display_input import DisplayInput, viewport
from communication.web.simulation_workspace import PROFILE, PROFILE_FORMAT, SLOT_FORMAT
from data.simulation.recent_flight import RecentFlight
from server.simulation_host.flight_capture import FlightCapture

RENDER_COOKIE = "aerodt_internal"
LOG = "/api/v1/host/flight-log"
FLIGHT_PATH = "/ws/display"
# Only existing, read-only navigation choices. No parameter may specify a URL or a run.
ENTRY_ROUTES = frozenset({
    # The first is where a single flight stood before 26 December 2026; it leads to 비행 시뮬레이션 now (shell/route.js).
    "#/uam/design_analysis/operations/single", "#/uam/design_analysis/operations/multi",
    "#/uam/flight_map/plan", "#/uam/flight_map/records", "#/drone",
    "#/uam/flight_test_twin/vdt", "#/drone/flight_sim/fly", "#/drone/flight_sim/conventional",
    "#/drone/ai_labs/reality_view",
})
# Only locally hosted documents may take over a rendered tab.
DOCUMENTS = {
    "/", "/api/v1/comm-studio/globe",
    "/solutions/aam/flight_simulation/ui/reality_view/receiver.html",
    "/solutions/satellite/verification/ui/isdc_concept/isdc_node_dt_scenarios.html",
    "/static/domains/drone/reality_view/receiver.html",
    "/static/domains/satellite/isdc_concept/isdc_node_dt_scenarios.html",
}
DISPLAY_SCRIPT = r"""
  Object.defineProperty(window, 'aerodtRenderSlot', {value: SLOT});
  Object.defineProperty(window, 'aerodtSoftware', {value: SOFTWARE});
  const fileLabel = /내려받기|다운로드|내보내기|CSV 저장|데이터 저장|파일로 저장|Download|Export/i;
  document.addEventListener('click', e => {
    const target = e.target.closest?.('a,button,[role=button]');
    if (!target) return;
    const label = [target.textContent, target.title, target.getAttribute('aria-label')].join(' ');
    if (target.hasAttribute('download') || fileLabel.test(label)) {
      e.preventDefault(); e.stopImmediatePropagation();
    }
  }, true);
  document.addEventListener('DOMContentLoaded', () => {
    const css=document.createElement('style');
    css.textContent='a[download],.oa-export,[data-action="export"]{display:none!important}';
    document.head.append(css);
  });
"""


class Screens:
    def __init__(self, origin, *, desktop=False):
        self.origin = origin
        self.desktop = desktop
        self.graphics = "desktop" if desktop else os.environ.get("AERODT_GRAPHICS", "cpu")
        self.software = self.graphics == "cpu"
        self.tokens = {}
        self.logs = {}
        self.active = {}
        self.startup = asyncio.Lock()
        self.browser = None
        self.driver = None
        self.idle = None

    def internal(self, connection):
        return (connection.client and connection.client.host == "127.0.0.1"
                and connection.cookies.get(RENDER_COOKIE) in self.tokens)

    async def serve(self, app, conn, receive, send):
        capture = self.tokens[conn.cookies[RENDER_COOKIE]]
        return await capture.serve(app, conn.scope, receive, send)

    async def start(self):
        from playwright.async_api import async_playwright

        async with self.startup:
            if self.idle:
                self.idle.cancel()
                self.idle = None
            if not self.driver:
                self.driver = await async_playwright().start()
            if not self.browser or not self.browser.is_connected():
                flags = ["--disable-background-timer-throttling", "--disable-renderer-backgrounding",
                         "--disable-backgrounding-occluded-windows", "--enable-webgl", "--mute-audio"]
                if self.desktop:
                    flags += ["--enable-gpu"]
                elif self.graphics == "wsl":
                    flags += ["--enable-gpu", "--use-gl=angle", "--use-angle=gl-egl", "--ozone-platform=headless",
                              "--ignore-gpu-blocklist", "--disable-software-rasterizer"]
                elif self.graphics == "gpu":
                    flags += ["--enable-gpu", "--use-gl=angle", "--use-angle=vulkan"]
                else:
                    flags += ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
                env = {k: v for k, v in os.environ.items() if not k.startswith("AERODT_")}
                self.browser = await self.driver.chromium.launch(
                    headless=True, args=flags, env=env, channel="chrome" if self.desktop and sys.platform == "win32" else None)
            return self.browser

    async def close(self):
        async with self.startup:
            if self.idle:
                self.idle.cancel()
                self.idle = None
            if self.browser:
                await self.browser.close()
                self.browser = None
            if self.driver:
                await self.driver.stop()
                self.driver = None

    def install(self, app):
        app.add_api_websocket_route(FLIGHT_PATH, self.view)
        app.add_api_route(LOG + "/status", self.log_status, methods=["GET"], include_in_schema=False)
        app.add_api_route(LOG, self.log_request, methods=["GET", "DELETE"], include_in_schema=False)

    async def log_status(self, request: Request):
        log = self.logs.get(request.headers.get("x-aerodt-visit"))
        return JSONResponse(log.status() if log else {"available": False})

    async def log_request(self, request: Request):
        visit = request.headers.get("x-aerodt-visit")
        log = self.logs.get(visit)
        if request.method == "DELETE":
            if log:
                self.logs.pop(visit).discard()
            return Response(status_code=204)
        data = log.export() if log else None
        if data is None:
            return JSONResponse({"error": "no_recent_flight"}, 404)
        return Response(data, media_type="text/csv")

    async def view(self, socket: WebSocket):
        from playwright.async_api import Error as BrowserError

        visit = socket.headers.get("x-aerodt-visit", "")
        profile = socket.cookies.get(PROFILE, "")
        slot = socket.headers.get("x-aerodt-workspace", "")
        if (not PROFILE_FORMAT.fullmatch(profile) or not PROFILE_FORMAT.fullmatch(visit)
                or not SLOT_FORMAT.fullmatch(slot)):
            await socket.close(1008)
            return
        key = profile, slot
        if previous := self.active.get(key):
            try:
                await asyncio.wait_for(previous.wait(), 2)
            except TimeoutError:
                pass
            if key in self.active:
                await socket.close(1013)
                return
        self.active[key] = asyncio.Event()
        token = secrets.token_urlsafe(32)
        capture = FlightCapture(self.logs.setdefault(visit, RecentFlight()))
        self.tokens[token] = capture
        context = None
        try:
            await socket.accept()
            opening = await asyncio.wait_for(socket.receive_json(), 10)
            size = viewport(opening)
            if not size:
                await socket.close(1008)
                return
            browser = await self.start()
            touch = opening.get("touch") is True
            context = await browser.new_context(viewport=size, locale="ko-KR", timezone_id="Asia/Seoul",
                                                has_touch=touch, is_mobile=touch,
                                                accept_downloads=False, service_workers="block",
                                                reduced_motion="no-preference")
            await context.add_cookies([{"name": key, "value": value, "url": self.origin,
                                        "httpOnly": True, "sameSite": "Strict"}
                                       for key, value in ((PROFILE, profile), (RENDER_COOKIE, token))])
            await context.add_init_script(script=DISPLAY_SCRIPT.replace("SLOT", json.dumps(slot))
                                          .replace("SOFTWARE", json.dumps(self.software)))
            await context.route("**/*", self._route)
            route = opening.get("route")
            destination = self.origin + "/" + (route if isinstance(route, str) and route in ENTRY_ROUTES else "")
            await Stream(socket, context).run(destination)
        except (BrowserError, OSError, ValueError, WebSocketDisconnect, TimeoutError):
            with suppress(RuntimeError, OSError, WebSocketDisconnect):
                await socket.close(1011)
        finally:
            if context:
                with suppress(BrowserError):
                    await context.close()
            capture.close()
            self.tokens.pop(token, None)
            self.active.pop(key).set()
            if not self.active and not self.idle:
                self.idle = asyncio.get_running_loop().call_later(45, lambda: asyncio.create_task(self.close()))

    async def _route(self, route):
        request = route.request
        url = urlsplit(request.url)
        if request.is_navigation_request():
            if not request.url.startswith(self.origin + "/") or url.path not in DOCUMENTS:
                return await route.abort()
        elif not request.url.startswith(self.origin + "/"):
            # Do not let a rendered page fetch arbitrary local files, hosts or scripts.
            if url.scheme != "https" or not any(
                    url.hostname == host or (url.hostname or "").endswith("." + host)
                    for host in ("cesium.com", "jsdelivr.net", "arcgisonline.com", "arcgis.com", "cesiumjs.org")):
                return await route.abort()
        await route.continue_()


class Stream:
    def __init__(self, socket, context):
        self.socket = socket
        self.context = context
        self.pages = []
        self.selected = None
        self.input = None
        self.changed = asyncio.Event()
        self.received = asyncio.Event()
        self.received.set()

    def opened(self, page):
        self.pages.append(page)
        page.on("close", lambda *_: self.closed(page))
        self.selected = page
        self.changed.set()

    def closed(self, page):
        self.pages.remove(page)
        if self.selected is page:
            self.selected = self.pages[-1] if self.pages else None
        self.changed.set()

    async def run(self, origin):
        self.context.on("page", self.opened)
        first = await self.context.new_page()
        await first.goto(origin, wait_until="commit", timeout=30000)
        tasks = [asyncio.create_task(self.read()), asyncio.create_task(self.show())]
        if ended := self.socket.scope.get("visit_ended"):
            tasks.append(asyncio.create_task(ended.wait()))
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        with suppress(RuntimeError, WebSocketDisconnect):
            await self.socket.close(1000)

    async def read(self):
        while True:
            raw = await self.socket.receive_text()
            if len(raw) > 2048:
                raise ValueError("oversized command")
            message = json.loads(raw)
            if not isinstance(message, dict):
                continue
            kind = message.get("type")
            if kind == "drawn":
                self.received.set()
            elif kind == "select":
                index = message.get("index")
                if type(index) is int and 0 <= index < len(self.pages):
                    self.selected = self.pages[index]
                    self.changed.set()
            elif kind == "close" and self.selected and self.selected is not self.pages[0]:
                await self.selected.close()
            elif self.input and not self.changed.is_set():
                await self.input.accept(message)

    async def show(self):
        from playwright.async_api import Error as BrowserError

        while self.selected:
            self.changed.clear()
            page = self.selected
            cdp = await self.context.new_cdp_session(page)
            await page.bring_to_front()
            self.input = DisplayInput(page, cdp)
            await self.socket.send_json({"type": "tabs", "count": len(self.pages), "index": self.pages.index(page)})
            queue = asyncio.Queue(maxsize=1)

            async def receive_frame(frame):
                if queue.full():
                    queue.get_nowait()
                queue.put_nowait(frame["data"])
                with suppress(BrowserError):
                    await cdp.send("Page.screencastFrameAck", {"sessionId": frame["sessionId"]})

            cdp.on("Page.screencastFrame", receive_frame)
            await cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 86,
                           "maxWidth": 1920, "maxHeight": 1080, "everyNthFrame": 1})
            change = asyncio.create_task(self.changed.wait())
            frames = asyncio.create_task(self.frames(queue))
            try:
                done, _ = await asyncio.wait((change, frames), return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    task.result()
            finally:
                self.input = None
                frames.cancel()
                change.cancel()
                await asyncio.gather(frames, change, return_exceptions=True)
                with suppress(BrowserError):
                    await cdp.detach()

    async def frames(self, queue):
        while True:
            # One outstanding frame. Drop stale paints instead of growing latency or buffers.
            await self.received.wait()
            frame = await queue.get()
            self.received.clear()
            await self.socket.send_bytes(base64.b64decode(frame))
