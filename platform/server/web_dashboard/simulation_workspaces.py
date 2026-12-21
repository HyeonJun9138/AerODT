"""Own the lifetimes of dashboard simulation instances on one ASGI event loop."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
import logging
import time

from communication.web.simulation_workspace import WorkspaceUnavailable


LOGGER = logging.getLogger(__name__)

@dataclass
class _Instance:
    ready: asyncio.Future
    stop: asyncio.Event
    task: asyncio.Task | None = None
    leases: int = 0
    released: float = 0.0


class SimulationWorkspaces:
    def __init__(self, build, *, limit=16, idle_seconds=1800, clock=time.monotonic):
        self.build = build
        self.limit = max(1, int(limit))
        self.idle_seconds = max(1, float(idle_seconds))
        self.clock = clock
        self.instances = {}
        self.closing = False
        # Route/schema construction holds the GIL. Queue cold starts instead of
        # filling the same executor that advances every active flight.
        self._build_slot = asyncio.Semaphore(1)

    async def _run(self, key, entry):
        # Startup and shutdown must run on the same task, including the
        # lifespans of nested routers. A cancelled first request is harmless.
        try:
            async with self._build_slot:
                if entry.stop.is_set():
                    return
                app = await asyncio.to_thread(self.build, key)
            async with app.router.lifespan_context(app):
                entry.ready.set_result(app)
                await entry.stop.wait()
        except Exception:
            LOGGER.exception("Dashboard simulation lifecycle failed")
        finally:
            if not entry.ready.done():
                entry.ready.set_result(None)
            self.instances.pop(key, None)

    @asynccontextmanager
    async def lease(self, key):
        # Lookup, reserve and pin before yielding to the event loop. A lease
        # spans the whole response, including a stream or WebSocket.
        if self.closing:
            raise WorkspaceUnavailable
        entry = self.instances.get(key)
        if entry is None:
            if len(self.instances) >= self.limit:
                raise WorkspaceUnavailable
            entry = _Instance(asyncio.get_running_loop().create_future(), asyncio.Event())
            self.instances[key] = entry
            entry.task = asyncio.create_task(self._run(key, entry))
        if entry.stop.is_set():
            raise WorkspaceUnavailable
        entry.leases += 1
        try:
            app = await asyncio.shield(entry.ready)
            if app is None:
                raise WorkspaceUnavailable
            yield app
        finally:
            entry.leases -= 1
            entry.released = self.clock()

    def unattended(self, key):
        """No socket or HTTP request on this event loop, including a short reconnect grace."""
        entry = self.instances.get(key)
        return bool(entry and not entry.leases and entry.ready.done()
                    and self.clock() - entry.released >= 2.)

    async def expire(self):
        now = self.clock()
        expired = []
        for entry in self.instances.values():
            if entry.leases or now - entry.released < self.idle_seconds:
                continue
            if entry.ready.done() and entry.ready.result().state.has_background_jobs():
                entry.released = now
                continue
            entry.stop.set()
            expired.append(entry.task)
        if expired:
            await asyncio.shield(asyncio.gather(*expired))

    def describe(self):
        return {
            "limit": self.limit,
            "allocated": len(self.instances),
            "idle_seconds": self.idle_seconds,
            "in_use": sum(bool(entry.leases) for entry in self.instances.values()),
        }

    async def release(self, key):
        """Retire an idle instance without touching its files or any live connection."""
        entry = self.instances.get(key)
        if entry is None:
            return "absent"
        if entry.leases or not entry.ready.done() or entry.stop.is_set():
            return "busy"
        app = entry.ready.result()
        if app is not None:
            state = app.state
            if (state.has_background_jobs() or getattr(getattr(state, "sdc_session", None), "playing", False)
                    or getattr(getattr(state, "scenario_session", None), "state", None) in ("playing", "paused")):
                return "busy"
        # Reserve the close before yielding. lease() rejects a concurrent reopen.
        entry.stop.set()
        await asyncio.shield(entry.task)
        return "released"

    async def reap(self):
        while True:
            await asyncio.sleep(min(30, self.idle_seconds))
            await self.expire()

    async def close(self):
        self.closing = True
        entries = tuple(self.instances.values())
        for entry in entries:
            entry.stop.set()
        await asyncio.gather(*(entry.task for entry in entries))
