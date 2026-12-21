"""Read-only, shared clock and precomputed tracks. Never allocate a simulation slot."""

import asyncio
import re
import time
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, JSONResponse


def create_operations_watch_router(directory, weather, *, ulsan_weather=None):
    router = APIRouter(prefix="/api/v1/aam-watch")
    revision = re.compile(r"[a-f0-9]{20}")

    @router.get("/clock")
    def clock():
        try:
            current = (directory / "current").read_text(encoding="ascii").strip()
        except (OSError, UnicodeError):
            current = ""
        if not revision.fullmatch(current):
            raise HTTPException(503, "No representative day", headers={"Cache-Control": "no-store"})
        return JSONResponse({"schema_version": 1, "revision": current, "utc_ms": time.time_ns() // 1000000},
                            headers={"Cache-Control": "no-store"})

    @router.get("/weather")
    async def regional_conditions(region: Literal["seoul", "ulsan"] = "seoul"):
        read_weather = ulsan_weather if region == "ulsan" else weather
        result = await read_weather() if read_weather else None
        if not result:
            raise HTTPException(503, "Weather unavailable", headers={"Cache-Control": "no-store"})
        return JSONResponse(result, headers={"Cache-Control": "no-store"})

    @router.get("/{version}/{part}")
    def read(version: str, part: str):
        if not revision.fullmatch(version) or not re.fullmatch(r"day|[0-9]{1,3}", part):
            raise HTTPException(404)
        path = directory / version / f"{part}.json.gz"
        if not path.is_file() or path.resolve() != path.absolute():
            raise HTTPException(404)
        return FileResponse(path, media_type="application/json",
                            headers={"Content-Encoding": "gzip", "Cache-Control": "private, max-age=2592000, immutable"})

    return router


def watch_weather(source, read_conditions):
    lock = asyncio.Lock()
    last = None
    refresh = 0.0
    quarter = None

    async def read():
        nonlocal last, refresh, quarter
        async with lock:
            # Align both cities with the wall clock, including midnight and
            # the 06:30 KST rollover, regardless of the first visitor's time.
            current = int(time.time() // 900)
            if current != quarter or time.monotonic() >= refresh:
                try:
                    report = read_conditions(await asyncio.wait_for(source.fetch(), timeout=8), time.time())
                    if not report["points"]:
                        raise ValueError("No weather points")
                except (httpx.HTTPError, ValueError, OSError, asyncio.TimeoutError):
                    refresh = time.monotonic() + 60
                    if last:
                        last = dict(last, refresh_failed=True)
                else:
                    last = report
                    refresh = time.monotonic() + 900
                quarter = current
            return last
    return read

