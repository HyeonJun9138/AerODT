"""Application boundaries for the opt-in Linux / Docker runtime."""

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest

from user_application.apps.web_dashboard.simulation_workspaces import SimulationWorkspaces
from user_application.apps.web_dashboard.resource_budget import constrained_capacity, MIB


def test_cpu_and_memory_account_for_the_container_limits(tmp_path):
    (tmp_path / 'cpu.max').write_text('150000 100000')
    (tmp_path / 'memory.max').write_text(str(2 * 1024 * MIB))
    (tmp_path / 'memory.current').write_text(str(700 * MIB))
    host = 32, 128 * 1024 * MIB, 96 * 1024 * MIB
    assert constrained_capacity(host, tmp_path) == (1, 2048 * MIB, 1348 * MIB)
    (tmp_path / 'cpu.max').write_text('max 100000')
    (tmp_path / 'memory.max').write_text('max')
    assert constrained_capacity(host, tmp_path) == host
    (tmp_path / 'cpu.max').write_text('50000 100000')
    (tmp_path / 'memory.max').write_text('unavailable')
    assert constrained_capacity(host, tmp_path) == (1, *host[1:])
    assert constrained_capacity(host, tmp_path / 'missing') == host


def test_release_refuses_live_sockets_and_background_jobs_and_only_stops_own_world():
    busy = set()
    stopped = []

    def build(key):
        @asynccontextmanager
        async def lifespan(app):
            yield
            stopped.append(key)
        return SimpleNamespace(router=SimpleNamespace(lifespan_context=lifespan),
                               state=SimpleNamespace(has_background_jobs=lambda: key in busy))

    async def exercise():
        pool = SimulationWorkspaces(build, limit=2)
        async with pool.lease("other"):
            async with pool.lease("own"):
                assert await pool.release("own") == "busy"
            busy.add("own")
            assert await pool.release("own") == "busy"
            busy.clear()
            assert await pool.release("own") == "released"
            assert await pool.release("own") == "absent"
            assert stopped == ["own"]
            assert pool.describe()["allocated"] == 1
        await pool.close()
        assert stopped == ["own", "other"]

    asyncio.run(exercise())
