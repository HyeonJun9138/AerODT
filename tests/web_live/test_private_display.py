"""Renderer input, visit-local export and deployment checks. No engine or provider needed."""

import asyncio
import csv
import json
from pathlib import Path
import secrets

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from communication.web.simulation_host.display_input import viewport, point
from data.simulation.recent_flight import RecentFlight
from tools.package_dashboard import context_sources, handoff, stage
from user_application.apps.simulation_host.display import LOG, Screens
from user_application.apps.simulation_host.flight_capture import FlightCapture, CONTROL, STATUS, RUN, FLIGHTS
from user_application.apps.simulation_host.provision import configure, verify
from user_application.apps.simulation_host.worker import RenderWorker

STATE = {"time_s": 1.25, "north_m": 12, "east_m": 41, "velocity_ned_mps": [0, 0.3, -4],
         "model": "private.glb", "serial": "=command", "altitude_m": "+not-a-number"}


def test_export_has_no_path_or_text_and_only_the_last_finished_flight():
    now = [0]
    record = RecentFlight(clock=lambda: now[0], max_bytes=120)
    previous = record.begin("manual")
    record.append(previous, STATE)
    assert record.export() is None
    record.finish(previous)
    assert record.export().count(b"\n") == 2
    current = record.begin("drone")
    assert record.export() is None
    for i in range(12):
        record.append(current, {**STATE, "time_s": i}, "=a-fleet-id")
    record.append(previous, STATE)
    record.finish(previous)
    assert record.export() is None
    record.finish(current)
    payload = record.export()
    assert record.status()["truncated"]
    assert b"=" not in payload and b"private" not in payload and b"+" not in payload
    rows = list(csv.DictReader(payload.decode().splitlines()))
    assert all(row["flight"] == "drone" and row["aircraft"] == "1" for row in rows)
    assert rows[-1]["time_s"] == "11" and rows[-1]["climb_mps"] == "4"
    now[0] = 1800
    assert record.export() is None and record.bytes == 0


async def pass_through(capture, path, *, action=None, result=None, code=200, method="POST", frames=()):
    delivered = []
    scope = {"path": path, "type": "websocket"} if frames else {"type": "http", "method": method, "path": path}
    messages = [{"type": "websocket.send", "text": json.dumps(frame)} for frame in frames] if frames else [
        {"type": "http.response.start", "status": code},
        {"type": "http.response.body", "body": json.dumps(result).encode()}]

    async def receive():
        return {"type": "http.request", "body": json.dumps({"action": action}).encode()}

    async def send(message):
        delivered.append(message)

    async def dashboard(scope, receive, send):
        if action:
            await receive()
        for message in messages:
            await send(message)

    await capture.serve(dashboard, scope, receive, send)
    assert delivered == messages


@pytest.mark.parametrize("path,mode", FLIGHTS.items())
def test_only_current_user_flight_packets_are_projected(path, mode):
    log = RecentFlight()
    capture = FlightCapture(log)
    asyncio.run(pass_through(capture, path, frames=[{"type": "ready"}, {"type": "state",
                             "sample" if mode == "manual" else "state": STATE}]))
    export = log.export()
    assert log.status()["rows"] == 1 and mode.encode() + b",1,1.25," in export
    asyncio.run(pass_through(capture, RUN + "/old-run/states", method="GET", result={"states": [STATE]}))
    asyncio.run(pass_through(capture, RUN, code=422, result={"states": [STATE]}))
    assert log.export() == export


def test_multi_excludes_live_aircraft_and_repeated_pause_then_finishes_and_yields_to_new_single():
    async def check():
        log = RecentFlight()
        capture = FlightCapture(log)
        await pass_through(capture, CONTROL, action="play", result={"scenario_id": "trial"})
        snapshot = {"entities": [
            {"state_time": 122, "latitude_deg": 37, "entity_id": "real", "source": "physical_uam"},
            {"state_time": 122, "latitude_deg": 37, "entity_id": "private", "source": "scenario"}]}
        await pass_through(capture, "/ws/live", frames=[snapshot, snapshot])
        await pass_through(capture, CONTROL, action="pause")
        await pass_through(capture, STATUS, method="GET", result={"state": "finished", "scenario_id": "previous"})
        assert log.export() is None and log.status()["rows"] == 1
        await pass_through(capture, STATUS, method="GET", result={"state": "finished", "scenario_id": "trial"})
        assert b"multi,1,122,37" in log.export() and b"private" not in log.export()
        await pass_through(capture, RUN, code=201, result={"states": [STATE]})
        assert b"single,1,1.25" in log.export() and b"multi" not in log.export()
        await pass_through(capture, CONTROL, action="play")
        assert log.export() is None
        await pass_through(capture, "/ws/live", frames=[snapshot])
        await pass_through(capture, CONTROL, action="stop")
        assert log.status()["available"]

    asyncio.run(check())


def test_only_current_visit_can_fetch_a_record_and_logout_discards_it():
    dashboard = FastAPI()
    screens = Screens("http://127.0.0.1")
    screens.install(dashboard)
    first, other = (secrets.token_hex(24) for _ in range(2))
    log = screens.logs[first] = RecentFlight()
    flight = log.begin("vdt")
    log.append(flight, STATE)
    log.finish(flight)
    headers = {"x-aerodt-visit": first}
    with TestClient(dashboard) as client:
        assert client.get(LOG, headers={"x-aerodt-visit": other}).status_code == 404
        assert client.get(LOG, headers=headers).content == log.export()
        assert client.delete(LOG, headers=headers).status_code == 204
        assert client.get(LOG, headers=headers).status_code == 404


def test_worker_loopback_requires_private_browser_cookie():
    dashboard = FastAPI()
    worker = RenderWorker(dashboard, "http://127.0.0.1")

    @dashboard.get("/private")
    def private():
        return {"ok": True}

    with TestClient(worker, base_url="http://127.0.0.1", client=("127.0.0.1", 1234)) as client:
        assert client.get("/private").status_code == 404
        token = secrets.token_urlsafe(32)
        worker.screens.tokens[token] = FlightCapture(RecentFlight())
        client.cookies.set("aerodt_internal", token)
        assert client.get("/private").status_code == 200
        worker.screens.tokens.clear()
        assert client.get("/private").status_code == 404


def test_resize_and_point_are_bounded():
    size = {"width": 1280, "height": 720}
    assert viewport({"type": "size", **size}) == size
    assert point({"x": 1, "y": 1}, size) == (1279, 719)
    for invalid in [True, -1, 1.5, 10000000, float("nan"), "file:"]:
        assert viewport({"type": "size", "width": invalid, "height": 720}) is None
        assert point({"x": invalid, "y": 0}, size) is None


def test_compose_separates_limits_disks_and_secrets_and_never_publishes_workers(tmp_path):
    password = secrets.token_urlsafe(16) + "a1!"
    configure(tmp_path, "init", username="owner", password=password, profile="integrated",
              development=True, seats=1)
    registry = json.loads((tmp_path / "secrets/accounts.json").read_text())
    identifier = registry["owner"]["id"]
    assert password not in (tmp_path / "secrets/accounts.json").read_text()
    (tmp_path / "secrets/cesium.json").write_text("{}")
    configure(tmp_path, "profile", username="owner", profile="drone")
    raw = (tmp_path / "compose.yaml").read_text()
    plan = json.loads(raw)
    assert password not in raw and "scrypt" not in raw and "docker.sock" not in raw
    portal = plan["services"].pop("portal")
    assert portal["ports"] == ["127.0.0.1:8767:8080"] and portal["secrets"] == ["accounts"]
    assert len(plan["services"]) == 3 and plan["services"][identifier]["cpus"] == 2
    for key, worker in plan["services"].items():
        assert not {"ports", "privileged", "network_mode", "gpus"} & worker.keys()
        assert worker["read_only"] and worker["cap_drop"] == ["ALL"] and worker["secrets"] == ["cesium"]
        assert worker["volumes"][0].startswith(key + "_data:")
        assert all("_data:" not in v for v in portal["volumes"])
        assert any(key + "_run:" in v and v.endswith(":ro") for v in portal["volumes"])
    settings = json.loads((tmp_path / "deployment.json").read_text())
    settings["origin"] = "https://flight.example.test"
    (tmp_path / "deployment.json").write_text(json.dumps(settings))
    with pytest.raises(ValueError):
        configure(tmp_path, "render")
    settings.update(development=False, graphics="gpu")
    (tmp_path / "deployment.json").write_text(json.dumps(settings))
    configure(tmp_path, "render")
    services = json.loads((tmp_path / "compose.yaml").read_text())["services"]
    assert len(services) == 3 and services[identifier]["gpus"] == "all" and "gpus" not in services["portal"]
    # Research is opt-in, mounted as a worker secret instead of a browser or portal setting.
    from user_application.apps.simulation_host.research_pin import configure as configure_research
    configure_research(tmp_path / "secrets/research_pin.json", f"{secrets.randbelow(10000):04}")
    settings["graphics"] = "wsl"
    (tmp_path / "deployment.json").write_text(json.dumps(settings))
    configure(tmp_path, "render")
    services = json.loads((tmp_path / "compose.yaml").read_text())["services"]
    assert services[identifier]["devices"] == ["/dev/dxg:/dev/dxg"]
    assert services[identifier]["environment"]["EGL_PLATFORM"] == "surfaceless"
    assert "devices" not in services["portal"]
    assert services["portal"]["secrets"] == ["accounts"]
    assert all("research_pin" in s["secrets"] for k, s in services.items() if k != "portal")
    assert "scrypt" not in (tmp_path / "compose.yaml").read_text()


def test_stage_excludes_live_secret_and_workspace_even_if_they_are_next_to_configs(tmp_path):
    root = tmp_path / "source"
    deployment = Path("tools/deployment/dashboard")
    (root / deployment).mkdir(parents=True)
    for filename in ("Dockerfile.dockerignore","Dockerfile"):
        source = Path(__file__).resolve().parents[2] / deployment / filename
        (root / deployment / filename).write_bytes(source.read_bytes())
    for relative in ("data/workspace/settings/research_pin.json", "data/workspace/settings/flight_lab.json",
                     "data/workspace/settings/identity/accounts.sqlite3", "configs/web_dashboard/extra.json",
                     "configs/web_dashboard/credentials/vworld.json", "communication/.env",
                     "platform/server/cache/test.key", "data/settings/__pycache__/code.pyc",
                     "solutions/satellite/credentials/provider.json", "solutions/satellite/tests/test_example.py",
                     "platform/modules/local_settings.json", "platform/web/credentials/draft.js"):
        item = root / relative
        item.parent.mkdir(exist_ok=True, parents=True)
        item.write_text("never-stage")
    source_files = {
        "data/settings/valid.py": "public",
        "user_application/apps/__init__.py": "application import compatibility",
        "user_application/flight_lab/hangar.py": "public module",
        "platform/server/simulation_host/release.py": 'BASE = "0.8"',
        "engine/contracts/CMakeLists.txt": "add_library(contracts INTERFACE)",
        "engine/contracts/include/aerodt/engine/contracts/state_snapshot.hpp": "",
        "solutions/satellite/orbit_design/analysis.py": "pass",
        "solutions/satellite/orbit_design/ui/main.js": "export {}",
        "solutions/satellite/profiles/orbit_sim/solution.json": "{}",
        "platform/modules/orbit_studio.module.json": "{}",
    }
    for relative, content in source_files.items():
        item = root / relative
        item.parent.mkdir(exist_ok=True, parents=True)
        item.write_text(content, encoding="utf-8")
    files = tuple(context_sources(root))
    assert not any(p.read_text(encoding="utf-8") == "never-stage" for p in files)
    output = tmp_path / "build"
    stage(root, output)
    for relative, content in source_files.items():
        assert (output / relative).read_text(encoding="utf-8") == content
    with pytest.raises(ValueError):
        stage(root, output)


def test_handoff_detects_missing_or_changed_assets_and_refuses_lived_in_folder(tmp_path):
    root = Path(__file__).resolve().parents[2]
    source = tmp_path / "inputs/data/workspace/simulation"
    (source / "examples").mkdir(parents=True)
    for name in ("routes.json", "vertiports.json", "examples/fpl_all.csv"):
        (source / name).write_bytes(b"example")
    destination = tmp_path / "new"
    stage(tmp_path / "inputs", destination / "assets", ("network",))
    (destination / "aerodt-dashboard.tar.gz").write_bytes(b"image for checksum test")
    handoff(root, destination)
    assert verify(destination) == 8
    (destination / "assets/simulation/routes.json").write_bytes(b"wrong")
    with pytest.raises(ValueError, match="SHA-256 mismatch"):
        verify(destination)
    with pytest.raises(ValueError, match="fresh directory"):
        handoff(root, destination)
