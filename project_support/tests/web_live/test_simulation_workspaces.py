"""Dashboard clients get independent simulation owners on the same listener."""

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from shutil import copytree
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from communication.web.simulation_workspace import WorkspaceUnavailable
from user_application.apps.web_dashboard.application import ROOT, create_app
from user_application.apps.web_dashboard.simulation_workspaces import SimulationWorkspaces


def tab(slot):
    return {"X-AeroDT-Workspace": slot}


@pytest.fixture
def dashboard(tmp_path):
    app = create_app({"workspace_directory": str(tmp_path), "vworld_prefetch_radius_m": 0,
                      "tick_seconds": .05, "saved_satellites": ""}, sources=())
    with TestClient(app) as client:
        client.get("/")
        yield client


def test_two_tabs_and_a_second_profile_never_share_state(dashboard):
    client = dashboard
    assert client.get("/api/health", headers=tab("t0")).headers["X-AeroDT-Workspace"] == "t0"
    step = "/api/sdc/run/step"
    assert client.post(step, json={"value": 3}, headers=tab("t0")).json()["run"]["sequence"] == 3
    assert client.post(step, json={"value": 2}, headers=tab("t1")).json()["run"]["sequence"] == 2
    client.get("/")
    assert client.get("/api/sdc", headers=tab("t0")).json()["run"]["sequence"] == 3
    client.cookies.clear()
    client.get("/")
    assert client.get("/api/sdc", headers=tab("t0")).json()["run"]["sequence"] == 0


def test_private_design_does_not_replace_the_next_tabs_routes(dashboard):
    client = dashboard
    path = "/api/simulation/vertiports"
    definition = dict(name="Hub A", latitude=37.5, longitude=127.0, heading_deg=0,
                      gates=4, fatos=[{"role": "both"}])
    client.post(path, json=definition, headers=tab("t0")).raise_for_status()
    assert client.get(path, headers=tab("t1")).json()["vertiports"] == []
    assert client.get(path).json()["vertiports"] == []
    assert len(client.get(path, headers=tab("t0")).json()["vertiports"]) == 1


def test_missing_or_mixed_identity_cannot_fall_back_to_shared_controls(dashboard):
    client = dashboard
    assert client.get("/api/sdc", headers=tab("../bad")).status_code == 400
    assert client.get("/api/sdc?adt_workspace=t1", headers=tab("t0")).status_code == 400
    client.cookies.clear()
    assert client.get("/api/sdc", headers=tab("t0")).status_code == 403
    with pytest.raises(WebSocketDisconnect) as error:
        with client.websocket_connect("/ws/live?adt_workspace=t0"):
            pass
    assert error.value.code == 1008


def test_two_days_isolate_custody_clock_aircraft_and_saved_analysis():
    base = "/api/simulation/scenario"
    seed = ROOT / "data/simulation/examples/seoul_uam"
    rows = (seed / "examples/fpl_all.csv").read_bytes().splitlines()
    with TemporaryDirectory() as folder:
        copytree(seed, Path(folder) / "simulation")
        app = create_app({"workspace_directory": folder, "vworld_prefetch_radius_m": 0,
                          "tick_seconds": .05, "saved_satellites": ""}, sources=())
        with TestClient(app) as client:
            def drive(slot, action, **options):
                r = client.post(base + "/control", headers={**tab(slot), "X-AeroDT-Console": "same-console"},
                                json={"action": action, **options})
                r.raise_for_status()
                return r.json()

            def status(slot):
                return client.get(base + "/status", headers=tab(slot)).json()

            client.get("/")
            ids = {}
            for i, slot in enumerate(("t0", "t1")):
                loaded = client.post(base, headers=tab(slot), content=b"\n".join([rows[0], rows[i+1]]))
                loaded.raise_for_status()
                ids[slot] = loaded.json()["scenario_id"]
                drive(slot, "open_control")
                drive(slot, "play", speed=1 if i == 0 else 4)
            assert ids["t0"] != ids["t1"]
            drive("t0", "pause")
            first, second = status("t0"), status("t1")
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and status("t1")["epoch_time"] <= second["epoch_time"]:
                time.sleep(.05)
            assert status("t1")["epoch_time"] > second["epoch_time"]
            assert status("t0")["epoch_time"] == first["epoch_time"]
            for slot, aircraft in [("t0", "UAM0001"), ("t1", "UAM0019")]:
                with client.websocket_connect(f"/ws/live?scope=uam&adt_workspace={slot}") as ws:
                    entities = ws.receive_json()["entities"]
                    assert [row["entity_id"] for row in entities] == ["scenario:" + aircraft]
            drive("t0", "close_control")
            assert status("t1")["state"] == "playing" and status("t1")["speed"] == 4
            drive("t1", "close_control")
            for slot in ids:
                rows = client.get("/api/simulation/analysis/records", headers=tab(slot)).json()["records"]
                assert [item["scenario_id"] for item in rows] == [ids[slot]]
        assert not app.state.simulation_workspaces.instances


def test_identical_camera_pair_names_are_local_to_each_tab(dashboard):
    from project_support.tests.web_live.test_drone_camera_stream import frame, url

    def peer(role, slot):
        return dashboard.websocket_connect(url(role) + "?adt_workspace=" + slot)

    with peer("publisher", "t0") as a, peer("publisher", "t1") as b:
        with peer("receiver", "t1") as rb, peer("receiver", "t0") as ra:
            assert ra.receive_text() == rb.receive_text() == "online"
            ra.send_text("next")
            rb.send_text("next")
            assert a.receive_text() == b.receive_text() == "next"
            a.send_bytes(frame(1))
            b.send_bytes(frame(2))
            assert ra.receive_bytes() == frame(1)
            assert rb.receive_bytes() == frame(2)


def test_vehicle_trials_and_single_flight_plans_cannot_be_opened_by_another_tab(dashboard, tmp_path):
    copytree(ROOT / "data/simulation/examples/seoul_uam", tmp_path / "simulation", dirs_exist_ok=True)
    trials = "/api/v1/uam/vehicle-twin/vdt/tests"
    plans = "/api/simulation/plans"
    for path, request, field in (
        (trials, {"name": "KP2", "model": "kp2a_v04", "mode": "visual"}, "id"),
        (plans, {"from_vertiport": "VP001", "to_vertiport": "VP013", "passengers": 2}, "plan_id"),
    ):
        result = dashboard.post(path, json=request, headers=tab("t0"))
        result.raise_for_status()
        item = path + "/" + result.json()[field]
        assert dashboard.get(item, headers=tab("t0")).status_code == 200
        assert dashboard.get(item, headers=tab("t1")).status_code == 404


def test_idle_cleanup_keeps_disk_edits_and_refuses_overflow(dashboard):
    pool = dashboard.app.state.simulation_workspaces
    pool.limit = 1
    path = "/api/simulation/vertiports"
    definition = dict(name="Seoul", latitude=37.5, longitude=127.0, heading_deg=0,
                      gates=4, fatos=[{"role": "both"}])
    dashboard.post(path, headers=tab("t0"), json=definition).raise_for_status()
    assert dashboard.get("/api/health", headers=tab("t1")).status_code == 503
    assert dashboard.get("/api/health", headers=tab("t0")).status_code == 200
    previous = pool.clock
    pool.clock = lambda: previous() + pool.idle_seconds + 1
    dashboard.portal.call(pool.expire)
    assert not pool.instances
    reopened = dashboard.get(path, headers=tab("t0")).json()["vertiports"]
    assert [item["name"] for item in reopened] == ["Seoul"]


def test_pool_single_start_pins_active_socket_and_cleans_idle_lifespans():
    async def verify():
        now, events = [1], []
        busy = [False]

        @asynccontextmanager
        async def lifecycle(app):
            events.append("start")
            try:
                yield
            finally:
                events.append("stop")

        def build(key):
            return SimpleNamespace(router=SimpleNamespace(lifespan_context=lifecycle),
                                   state=SimpleNamespace(has_background_jobs=lambda: busy[0]))

        pool = SimulationWorkspaces(build, limit=1, idle_seconds=2, clock=lambda: now[0])

        async def first_load():
            async with pool.lease("a") as instance:
                return instance

        copies = await asyncio.gather(*(first_load() for _ in range(10)))
        assert events == ["start"] and all(app is copies[0] for app in copies)
        async with pool.lease("a"):
            now[0] += 3
            assert not pool.unattended("a")
            await pool.expire()
            with pytest.raises(WorkspaceUnavailable):
                async with pool.lease("b"):
                    pytest.fail("must not evict a running simulation")
        assert not pool.unattended("a"), "give a reconnect time to arrive"
        busy[0] = True
        now[0] += 3
        assert pool.unattended("a")
        async with pool.lease("a"):
            assert not pool.unattended("a"), "a single HTTP request wakes the view too"
        assert not pool.unattended("a")
        now[0] += 3
        await pool.expire()
        assert events == ["start"]
        busy[0] = False
        now[0] += 3
        await pool.expire()
        assert events == ["start", "stop"]
        async with pool.lease("b"):
            assert events[-1] == "start"
        await pool.close()
        assert events == ["start", "stop", "start", "stop"]

    asyncio.run(verify())
