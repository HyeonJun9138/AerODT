"""Same-origin diagnostics for the desktop test site and its phones."""
import asyncio
from ipaddress import ip_address
import json
import math
import re
import secrets
import sqlite3
import time

import psutil

from starlette.requests import ClientDisconnect, Request
from starlette.responses import FileResponse, JSONResponse, Response

from data.simulation.browser_performance import BrowserPerformance
from server.simulation_host.access_forms import PAGES, PRIVATE, WEB

REPORT = "/api/v1/host/performance"
PROBE = "/view/frame_probe.js"
PAGES_BY_PATH = {"/account/monitor": "monitor.html", "/account/monitor.css": "monitor.css",
                 "/account/monitor.js": "monitor.js"}
SCENES = {"home", "map", "fleet", "flight", "vdt", "drone", "runway", "stream", "other"}
NUMBERS = {
    "width": 32768, "height": 32768, "dpr": 16, "frames": 36000, "duration": 60000,
    "fps": 1000, "frame_p95": 60000, "frame_max": 60000, "gaps": 36000, "draw_p95": 60000,
    "input_p95": 60000, "packet_p95": 60000, "packet_max": 60000, "packets": 36000,
    "stops": 36000, "jumps": 36000, "rtt": 60000, "lost": 100, "downlink": 100000,
    "render_width": 32768, "render_height": 32768, "tiles": 1000000,
    "ground_peak": 1000000, "ground_ms": 60000, "city_peak": 1000000, "processing_peak": 1000000,
    "city_ms": 60000, "city_ready": 1000000, "city_failed": 1000000, "city_evicted": 1000000,
    "city_texture_mib": 32768, "city_paced_frames": 36000,
    "model_peak": 10000, "model_ready": 10000, "model_failed": 10000, "model_p95": 60000,
    "commands": 1000000, "rested": 36000,
    # What the longest frame of the report was made of (frame_probe.js LongestFrame).
    "long_ms": 60000, "long_draw": 60000, "long_script": 60000, "long_style": 60000, "long_tiles": 1000000,
    "long_setup": 60000, "long_gpu": 60000, "long_weather_age": 5000, "gaps100": 1000000,
}
ASSETS = {"model", "imagery", "terrain", "city", "texture"}
TIMINGS = {"count": 1000000, "bytes": 2**40, "cached": 1000000, "errors": 1000000,
           "p95": 60000, "maximum": 60000, "ttfb": 60000, "body": 60000, "slow": 1000000}
CHOICES = {"network": {"slow-2g", "2g", "3g", "4g"}, "quality": {"auto", "high", "low", "medium"},
           "city_codec": {"astc", "bc", "webp"},
           "report_error": {"timeout", "rate", "format", "unavailable", "http", "network"}}
STEP_SCENES = SCENES - {"stream", "home"}
STEP_FIELDS = {"scene", "quality", "duration", "frames", "end_ago_ms"}
STEP_LIMITS = {**{k: NUMBERS[k] for k in ("duration", "frames", "render_width", "render_height")},
               "end_ago_ms": 60000}
REQUIRED = {"version", "page", "scene", "standalone", "active", "duration", "frames", "width", "height", "dpr"}
CODE = re.compile("[0-9a-f]{16}")
# The file name of a script of the page: no address, no parameters.
SCRIPT = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,47}\.m?js")
DB_ERRORS = (sqlite3.Error, OSError)


def peer(conn):
    try:
        return str(ip_address(conn.client.host)) if conn.client else ""
    except ValueError:
        return ""


def device_info(agent):
    """Only a family and major version may leave this function."""
    device, system = "기타", "기타"
    for token, label, os_name, pattern in (
        ("iPhone", "iPhone", "iOS", r"OS (\d+)"),
        ("iPad", "iPad", "iPadOS", r"OS (\d+)"),
        ("Android", "Android", "Android", r"Android (\d+)"),
        ("Windows", "PC", "Windows", None),
        ("Macintosh", "Mac", "macOS", r"Mac OS X (\d+)"),
        ("Linux", "PC", "Linux", None),
    ):
        if token in agent:
            major = re.search(pattern, agent) if pattern else None
            device, system = label, os_name + (" " + major[1][:3] if major else "")
            break
    for prefix, name in (("Edg(?:A|iOS)?", "Edge"), ("SamsungBrowser", "Samsung Internet"),
                         ("Firefox|FxiOS", "Firefox"), ("Chrome|CriOS", "Chrome"), ("Version", "Safari")):
        match = re.search(r"(?:" + prefix + r")/(\d{1,3})", agent)
        if match:
            return device, system, name + " " + match[1]
    return device, system, "WebKit" if "AppleWebKit" in agent else "기타"


def number(value, limit):
    return type(value) in (int, float) and 0 <= value <= limit and math.isfinite(value)


def valid_resources(groups):
    return (isinstance(groups, dict) and groups.keys() <= ASSETS and
            all(isinstance(group, dict) and "count" in group and
                all(key in TIMINGS and number(value, TIMINGS[key]) for key, value in group.items())
                for group in groups.values()))


def valid_quality_steps(steps):
    if not isinstance(steps, list) or not 1 <= len(steps) <= 8:
        return False
    for step in steps:
        if not isinstance(step, dict) or not STEP_FIELDS <= step.keys():
            return False
        if not isinstance(step["scene"], str) or step["scene"] not in STEP_SCENES:
            return False
        if not isinstance(step["quality"], str) or step["quality"] not in CHOICES["quality"]:
            return False
        for field, value in step.items():
            if field in ("scene", "quality"):
                continue
            if field == "preset":
                if value not in ("balanced", "quality", "fleet", "custom"):
                    return False
            elif field not in STEP_LIMITS or type(value) is not int or not 0 <= value <= STEP_LIMITS[field]:
                return False
    return True


async def read_sample(request):
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/json":
        raise ValueError()
    body = bytearray()
    async for part in request.stream():
        if len(body) + len(part) > 4096:
            raise ValueError()
        body.extend(part)
    values = json.loads(body.decode("utf-8"))
    if not isinstance(values, dict) or not REQUIRED <= values.keys():
        raise ValueError()
    version = values.pop("version")
    if type(version) is not int or version != 1:
        raise ValueError()
    key = values.pop("page")
    if not isinstance(key, str) or not CODE.fullmatch(key):
        raise ValueError()
    scene = values.get("scene")
    if not isinstance(scene, str) or scene not in SCENES:
        raise ValueError()
    for field, value in values.items():
        if field == "scene":
            continue
        if field in ("standalone", "active"):
            valid = type(value) is bool
        elif field == "resources":
            valid = valid_resources(value)
        elif field == "quality_steps":
            valid = scene != "stream" and valid_quality_steps(value)
        elif field == "quality_omitted":
            valid = "quality_steps" in values and type(value) is int and 0 < value <= 1000000
        elif field in CHOICES:
            valid = isinstance(value, str) and value in CHOICES[field]
        elif field == "long_file":
            valid = isinstance(value, str) and bool(SCRIPT.fullmatch(value))
        else:
            valid = field in NUMBERS and number(value, NUMBERS[field])
        if not valid:
            raise ValueError()
    return key, values


class Visit:
    def __init__(self, conn, session, enabled, reviewer):
        self.id = secrets.token_hex(8)  # display identifier, unrelated to cookies and workspace handles
        self.pages = {}
        self.lock = asyncio.Lock()
        self.enabled = enabled
        self.reviewer = reviewer
        self.last_new = -math.inf
        device, os_name, browser = device_info(conn.headers.get("user-agent", "")[:512])
        self.environment = dict(ip=peer(conn), kind="developer" if session.operator == "local" else "member",
                                enabled=enabled, device=device, os=os_name, browser=browser)


class PerformanceMonitor:
    def __init__(self, storage):
        self.visits = {}
        self.history = BrowserPerformance(storage / "browser_performance.sqlite3")
        self.cleanup = None

    def start(self):
        if self.cleanup is None:
            self.cleanup = asyncio.create_task(self.expire_idle())

    async def expire_idle(self):
        while True:
            try:
                await asyncio.to_thread(self.sample_host)
            except (*DB_ERRORS, psutil.Error):
                pass
            await asyncio.sleep(60)

    def sample_host(self):
        self.history.expire()
        self.history.sample_host(psutil.cpu_percent(interval=.1), psutil.virtual_memory().percent,
                                 psutil.disk_usage(str(self.history.path.parent)).percent,
                                 psutil.Process().memory_info().rss)

    async def close(self):
        if self.cleanup:
            self.cleanup.cancel()
            await asyncio.gather(self.cleanup, return_exceptions=True)
            self.cleanup = None

    async def opened(self, conn, session, enabled, reviewer):
        visit = Visit(conn, session, enabled, reviewer)
        self.visits[session.visit] = visit
        try:
            async with visit.lock:
                await asyncio.to_thread(self.history.record, visit.id, visit.id, visit.environment)
        except DB_ERRORS:
            pass  # An unavailable diagnostics disk cannot take down sign-in.

    def retire(self, session):
        return self.visits.pop(session.visit, None)

    async def finish(self, visit):
        try:
            async with visit.lock:
                await asyncio.to_thread(self.history.end, visit.id)
        except DB_ERRORS:
            pass

    def can_read(self, conn, session, network):
        if network:
            return session.master and session.network_master
        visit = self.visits.get(session.visit)
        return bool(((session.master and not session.network_master) or (visit and visit.reviewer and session.operator == "local"))
                    and peer(conn) in ("127.0.0.1", "::1"))

    def enabled(self, session):
        visit = self.visits.get(session.visit)
        return bool(visit and visit.enabled)

    async def receive(self, conn, receive, session):
        visit = self.visits.get(session.visit)
        if not visit or not visit.enabled or conn.scope["query_string"]:
            return Response(status_code=403, headers=PRIVATE)
        try:
            page, sample = await read_sample(Request(conn.scope, receive))
        except (ValueError, RecursionError, ClientDisconnect):
            return Response(status_code=400, headers=PRIVATE)
        # The monitor is installed on the desktop portal only. Both local
        # developers and signed-in members now report the rendered scene.
        if sample["scene"] == "stream":
            return Response(status_code=400, headers=PRIVATE)
        async with visit.lock:
            if session.revoked.is_set():
                return Response(status_code=401, headers=PRIVATE)
            now = time.monotonic()
            if page not in visit.pages:
                # Limit new tab identities as well as writes to an existing one.
                if len(visit.pages) >= 64 or now - visit.last_new < .25 and len(visit.pages) >= 4:
                    return Response(status_code=429, headers=PRIVATE)
                visit.last_new = now
                visit.pages[page] = (secrets.token_hex(8) if visit.pages else visit.id, -math.inf, None)
            identity, last, active = visit.pages[page]
            if now - last < (2 if active == sample["active"] else .25):
                return Response(status_code=429, headers=PRIVATE)
            visit.pages[page] = (identity, now, sample["active"])
            await asyncio.to_thread(self.history.record, identity, visit.id,
                                    {**visit.environment, "ip": peer(conn)}, sample)
        return Response(status_code=204, headers={**PRIVATE, "X-AeroDT-City-Stats": "1",
                                                 "X-AeroDT-Longest-Frame": "1", "X-AeroDT-Frame-Phases": "1"})

    async def route(self, conn, receive, session, network):
        path = conn.scope["path"]
        try:
            if path == REPORT and conn.scope["method"] == "POST":
                return await self.receive(conn, receive, session)
            if conn.scope["method"] != "GET":
                return Response(status_code=405, headers=PRIVATE)
            if path == PROBE:
                if not self.enabled(session):
                    return Response(status_code=403, headers=PRIVATE)
                return FileResponse(WEB / "shell/frame_probe.js", headers=PRIVATE, media_type="text/javascript")
            if not self.can_read(conn, session, network):
                return Response(status_code=403, headers=PRIVATE)
            if path in PAGES_BY_PATH:
                return FileResponse(PAGES / PAGES_BY_PATH[path], headers=PRIVATE)
            if path != REPORT:
                return Response(status_code=404, headers=PRIVATE)
            key = conn.query_params.get("id")
            query = conn.query_params
            if (len(query.multi_items()) != len(query) or set(query) - {"id", "before"}
                    or (conn.scope["query_string"] and not CODE.fullmatch(key or ""))):
                return Response(status_code=400, headers=PRIVATE)
            before = query.get("before")
            if before is not None and not re.fullmatch(r"\d{1,11}(?:\.\d{1,9})?", before):
                return Response(status_code=400, headers=PRIVATE)
            data = await asyncio.to_thread(self.history.read, key, float(before) if before else None)
            return JSONResponse(data, headers=PRIVATE)
        except DB_ERRORS:
            return Response(status_code=503, headers=PRIVATE)
