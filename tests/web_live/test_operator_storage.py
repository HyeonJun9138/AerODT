"""Desktop data stays on the host independently of the program checkout."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys

import pytest


def put(base, name, data):
    path = base / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def source_workspace(root):
    from data.settings.members import Members
    work = root / "data/workspace"
    users = Members(work / "settings/identity/accounts.sqlite3", None)
    with closing(sqlite3.connect(users.path)) as db, db:
        db.execute("INSERT INTO members VALUES ('owner','owner','seat1','salt','active')")
        db.execute("INSERT INTO masters VALUES ('owner',NULL,NULL)")
        db.execute("INSERT INTO members VALUES ('member','member','seat2','salt','normal')")
        db.execute("INSERT INTO challenges VALUES ('member','member','proof','set',1234)")
    put(work, "simulation/runs/leg.json", b"first")
    put(work, "cache/vworld_3d/example", b"cached")
    put(work, "settings/network_access.json", b"{}")
    put(work, "models/landing_assist/config.json", b"model")
    put(work, "terrain/radio_areas/area.json", b"area")
    put(work, "logs/runs/20261221T010101Z-fc530acd/events.jsonl", b"flight")
    put(work, "logs/runs/test-modules/secrets.txt", b"unrelated")
    put(work, "datasets/research/data", b"unrelated")
    return work


def test_operator_keeps_members_flights_and_cache_without_backup_jobs_or_admin_actions(tmp_path):
    import secrets
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from user_application.apps.simulation_host.desktop import local_portal
    from user_application.apps.simulation_host.provision import new_credentials
    from data.simulation.storage_layout import Installation
    from user_application.apps.simulation_host.storage_setup import prepare, activate

    root = tmp_path / "program"
    source_workspace(root)
    stage = prepare(Installation(root))
    activate(stage)
    app = FastAPI()
    app.state.simulation_workspaces = object()
    portal = local_portal(app, root, 8766)
    assert portal.access.members.path == stage.workspace / "settings/identity/accounts.sqlite3"
    assert portal.performance.history.path == stage.host / "logs/browser_performance.sqlite3"
    owner, password = "operator@example.test", secrets.token_hex(12) + "a1!"
    assert portal.access.members.enroll(owner, "Owner", new_credentials(password), master=True)
    origin = "http://127.0.0.1:8766"
    route = "/api/v1/host/admin/backups"
    with TestClient(portal, base_url=origin, follow_redirects=False, headers={"Origin": origin},
                    client=("127.0.0.1", 4050)) as client:
        assert client.post("/account/login", data=dict(username=owner, password=password)).status_code == 303
        panel = client.get("/account/monitor")
        assert panel.status_code == 200 and "API 관리" in panel.text
        assert "백업" not in panel.text and 'data-tab="backups"' not in panel.text
        assert client.get(route).status_code in (404, 405)
        assert client.post(route, headers={"X-AeroDT-Admin": "1"}, data={"action": "manual"}).status_code in (404, 405)
        assert not hasattr(portal.administration, "backups")
    assert (stage.workspace / "simulation/runs/leg.json").read_bytes() == b"first"
    assert (stage.cache / "vworld_3d/example").read_bytes() == b"cached"
    assert not (tmp_path / "program_Backup").exists()


def test_preparing_a_copy_is_not_cutover_and_does_not_move_the_originals(tmp_path):
    from data.simulation.storage_layout import Installation, active_storage
    from user_application.apps.simulation_host.storage_setup import prepare, activate
    root = tmp_path / "program"
    original = source_workspace(root)
    install = Installation(root)
    stage = prepare(install)
    assert active_storage(root) is None
    assert (original / "simulation/runs/leg.json").is_file()
    assert stage.workspace.parent.parent == tmp_path / "program_Data"
    assert (stage.workspace / "models/landing_assist/config.json").read_bytes() == b"model"
    assert (stage.workspace / "terrain/radio_areas/area.json").is_file()
    assert (stage.workspace / "logs/runs/20261221T010101Z-fc530acd/events.jsonl").is_file()
    assert (stage.cache / "vworld_3d/example").read_bytes() == b"cached"
    assert not (stage.workspace / "logs/runs/test-modules").exists()
    assert not (stage.workspace / "datasets").exists()
    assert (stage.host / "settings/network_access.json").is_file()
    (original / "simulation/runs/leg.json").write_bytes(b"updated")
    stage = prepare(install)
    assert (stage.workspace / "simulation/runs/leg.json").read_bytes() == b"updated"
    activate(stage)
    assert active_storage(root) == stage
    with pytest.raises(ValueError):
        prepare(install)
    assert (original / "cache/vworld_3d/example").read_bytes() == b"cached"
    assert not (stage.workspace / "cache").exists()
    (stage.workspace / "settings/identity/accounts.sqlite3").unlink()
    with pytest.raises((ValueError, FileNotFoundError)):
        active_storage(root)
    assert (original / "settings/identity/accounts.sqlite3").is_file()


def test_copy_detects_an_unexpected_target_edit_and_refuses_to_clobber(tmp_path):
    from data.simulation.storage_layout import Installation, active_storage
    from user_application.apps.simulation_host.storage_setup import prepare
    root = tmp_path / "program"
    source_workspace(root)
    stage = prepare(Installation(root))
    target = stage.workspace / "simulation/runs/leg.json"
    target.write_bytes(b"changed at destination")
    with pytest.raises(ValueError):
        prepare(Installation(root))
    assert target.read_bytes() == b"changed at destination"
    assert active_storage(root) is None


def test_installation_rejects_ambiguous_or_missing_storage(tmp_path):
    from data.simulation.storage_layout import Installation, active_storage
    root = tmp_path / "program"
    source_workspace(root)
    install = Installation(root)
    put(install.data, "active.json", b'{"workspace":"../elsewhere"}')
    with pytest.raises(ValueError):
        active_storage(root)
    (install.data / "active.json").unlink()
    put(root, "data/workspace/.aerodt-storage", b"missing")
    with pytest.raises((ValueError, FileNotFoundError)):
        active_storage(root)


def installed(tmp_path):
    from data.simulation.storage_layout import Installation
    from user_application.apps.simulation_host.storage_setup import prepare, activate
    root = tmp_path / "program"
    source_workspace(root)
    stage = prepare(Installation(root))
    activate(stage)
    return stage


def test_managed_launcher_keeps_preview_files_separate(tmp_path, monkeypatch):
    from user_application.apps.web_dashboard import launcher
    from user_application.apps.simulation_host.local_gmail import settings_path
    from data.simulation.storage_layout import active_storage
    from user_application.apps.web_dashboard import credentials
    stage = installed(tmp_path)
    monkeypatch.setattr(credentials, "LOCAL_CREDENTIAL_DIRECTORY", tmp_path / "preview")
    for name in ("configure_cesium", "configure_vworld", "configure_opensky", "configure_airspace"):
        monkeypatch.setattr(launcher, name, lambda: None)
    config = launcher.prepare_config(stage.program, 8766)
    assert Path(config["workspace_directory"]) == stage.workspace
    assert Path(config["cache_directory"]) == stage.workspace / "live_ingestion"
    assert Path(config["tile_cache_directory"]) == stage.cache
    assert Path(config["space_asset_directory"]) == stage.workspace / "space_assets/web"
    assert Path(config["orthophoto_package"]) == stage.workspace / "imagery/ngii_ortho/package/ngii_ortho.mbtiles"
    assert settings_path(stage.program) == stage.workspace / "settings/identity/gmail.dpapi"
    assert config["conditioned_dem_directory"].startswith("data/workspace/terrain/")
    other = launcher.prepare_config(stage.program, 18991)
    assert Path(other.get("workspace_directory", ".")) != stage.workspace
    assert active_storage(stage.program) == stage




def test_watchdog_tracks_the_unbuffered_desktop_launcher(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from tools import server_watch as watch

    def process(*args, folder=tmp_path):
        return SimpleNamespace(cmdline=lambda: ["python.exe", *args],
                               exe=lambda: "python.exe", cwd=lambda: str(folder))

    launcher = ("-m", watch.LAUNCHER, "--local-login")
    unbuffered = process("-u", *launcher, "--port", "8766", "--no-browser")
    regular = process(*launcher)
    other = process("-u", *launcher, "--port=8767")
    foreign = process("-u", *launcher, folder=tmp_path.parent)
    nested = process("-u", "-m", "http.server", *launcher)
    monkeypatch.setattr(watch, "ROOT", tmp_path)
    monkeypatch.setattr(watch, "PORT", 8766)
    monkeypatch.setattr(watch.psutil, "process_iter", lambda: [regular, unbuffered, other, foreign, nested])
    assert watch.servers() == [regular, unbuffered]


def test_watchdog_recognizes_a_real_migration_lease_and_ignores_a_stale_file(tmp_path):
    from tools import server_watch
    from user_application.apps.simulation_host.maintenance import _claim
    root = tmp_path / "program"
    assert not server_watch.switching_storage(root, 8766)
    with _claim(root, 8766, "cutover") as active:
        assert active
        assert server_watch.switching_storage(root, 8766)
        assert not server_watch.switching_storage(root, 8767)
    assert not server_watch.switching_storage(root, 8766)


def test_cli_paths_use_the_same_admin_profile_and_external_cache(tmp_path, monkeypatch):
    from data.simulation.storage_layout import active_storage
    from user_application.apps.simulation_host.network_access import preview_address
    from user_application.apps.web_dashboard import credentials
    from user_application.flight_lab import desain
    from tools import server_watch
    site = installed(tmp_path)
    put(site.host, "settings/network_access.json", b'{"enabled":true,"port":8766,"address":"192.0.2.17"}')
    assert preview_address(site.program, 8766) == "192.0.2.17"
    assert server_watch.network_settings(site.program)["address"] == "192.0.2.17"
    assert credentials.provider_directory(site.program) == site.workspace / "settings/providers"
    assert credentials.provider_directory(tmp_path / "clean") == tmp_path / "clean/configs/web_dashboard/credentials"
    monkeypatch.setattr(desain, "ROOT", site.program)
    assert desain.deployment_settings() == active_storage(site.program).workspace / "settings/flight_lab.json"


def test_operations_tools_follow_the_current_workspace_and_honor_explicit_arguments(tmp_path, monkeypatch):
    from tools import build_aam_watch as watch, record_aam_region as region

    site = installed(tmp_path)
    calls = []
    monkeypatch.setattr(watch, "ROOT", site.program)
    monkeypatch.setattr(region, "ROOT", site.program)
    monkeypatch.setattr(watch, "publish", lambda scenario, ports, out, **kw: calls.append((ports, out)))
    monkeypatch.setattr(region, "record", lambda workspace, *args, **kw: calls.append(workspace))
    args = [next(iter(region.EXISTING_REGIONS)), "output"]
    watch.main(["day"])
    region.main(args)
    assert calls[-2:] == [(site.workspace / "simulation/vertiports.json", site.workspace / "aam_watch"),
                          site.workspace]
    watch.main(["day", "--facilities", "chosen", "--output", "publish"])
    region.main([*args, "--workspace", "chosen"])
    assert calls[-2:] == [(Path("chosen"), Path("publish")), Path("chosen")]


def test_route_and_performance_tools_use_current_records_by_default(tmp_path, monkeypatch):
    from tools import calibrate_uam_schedule as schedule, simulation_speed_benchmark as bench
    from tools import run_front_tiltrotor_saved_route as route, evaluate_prediction_model as forecast
    from tools import calibrate_vehicle_twin_braking as braking
    from solutions.aam.aircraft_analysis.vehicle_twin import flights

    site = installed(tmp_path)
    sim = site.workspace / "simulation"
    for tool in (schedule, bench, route, forecast, braking):
        monkeypatch.setattr(tool, "ROOT", site.program, raising=False)

    calls = []
    def measure(ports, routes, profile):
        calls.append((Path(ports), Path(routes)))
        return {"scope": {}, "proposed_profile": {}}
    monkeypatch.setattr(schedule, "calibrate", measure)
    monkeypatch.setattr(sys, "argv", ["calibrate", "--output", str(tmp_path / "result.json")])
    schedule.main()
    assert calls == [(sim / "vertiports.json", sim / "routes.json")]
    argv = ["--mode", "integrated", "--aircraft", "115", "--workers", "4", "--speed", "1",
            "--output", str(tmp_path / "perf.json")]
    args = bench.parse_args(argv)
    assert (args.vertiports, args.routes) == calls[0]
    explicit = bench.parse_args([*argv, "--routes", "given.json"])
    assert explicit.routes == Path("given.json")

    # Missing records in this synthetic installation must not fall back to an old real file.
    monkeypatch.setattr(sys, "argv", ["saved-route", "--library", "unused"])
    with pytest.raises(FileNotFoundError) as missing:
        route.main()
    assert Path(missing.value.filename).parent == sim
    with pytest.raises(SystemExit) as absent:
        forecast.load_run("absent")
    assert str(sim / "runs") in str(absent.value)

    class ReachedCatalog(Exception):
        pass
    def inspect_catalog(root, workspace):
        assert workspace == site.workspace
        raise ReachedCatalog()
    monkeypatch.setattr(flights, "twin_catalog", inspect_catalog)
    with pytest.raises(ReachedCatalog):
        braking.fly("kp2a_v04", "test")


@pytest.mark.parametrize("script, output", [
    ("capture_pilot_failure", "recording/events.jsonl"),
    ("capture_holding_observations", "events_reported_aircraft.json"),
])
def test_diagnostic_tools_read_the_active_flight_and_keep_work_files_separate(tmp_path, monkeypatch, script, output):
    import io
    import runpy
    import urllib.request

    site = installed(tmp_path)
    event = {"aircraft_id": "UAM0012", "kind": "gate_out"}
    put(site.workspace, "simulation/scenarios/day/demo/events.jsonl", json.dumps(event).encode())
    path = Path("tools") / (script + ".py")
    tool = put(site.program, path, path.read_bytes())
    response = json.dumps({"date": "day", "scenario_id": "demo", "aircraft": []}).encode()
    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, **kw: io.BytesIO(response))
    monkeypatch.setattr(sys, "path", sys.path.copy())
    monkeypatch.setattr(sys, "argv", [script, "--seconds", "0"] if "holding" in script else [script])
    runpy.run_path(str(tool), run_name="__main__")
    [result] = (site.original / "logs/runs").glob("*/" + output)
    assert "UAM0012" in result.read_text(encoding="utf-8")
    assert not list((site.workspace / "logs/runs").glob("*/" + output))


def test_recent_operations_sort_by_saved_data_instead_of_folder_creation_times(tmp_path):
    import os
    from data.simulation.operations_records import OperationsRecords

    root = tmp_path / "scenarios"
    for n in range(102):
        key = f"trip-{n:03}"
        folder = root / "2026-12-21" / key
        if n == 101:
            put(folder, "flights.csv", b"")
            body = put(folder, "summary.json", b"{}")
        else:
            source = dict(schema_version=1, meta={"scenario_id": key}, plans=[], events=[])
            body = put(folder, "operations.json", json.dumps(source).encode())
        # A copy may create the folders in any order but preserves saved file times.
        os.utime(body, (1_700_000_000 + n, 1_700_000_000 + n))
        os.utime(folder, (1_700_000_000 - n, 1_700_000_000 - n))
    store = OperationsRecords(root)
    assert [s["id"] for s in store.list()] == [f"trip-{n:03}" for n in range(101, 1, -1)]
    assert store.read("trip-000")["meta"]["scenario_id"] == "trip-000"


def test_desktop_recreates_copied_operations_indexes_from_the_body_only_in_its_own_generation(tmp_path, monkeypatch):
    from data.simulation import operations_records as records
    from data.simulation.storage_layout import active_storage
    from user_application.apps.simulation_host.desktop_storage import desktop_storage
    from user_application.apps.simulation_host.storage_setup import configure_storage
    from user_application.apps.web_dashboard import launcher

    root = tmp_path / "program"
    original = source_workspace(root)
    folders = ("simulation/scenarios", "sessions/one/simulation/scenarios/2026-12-21", "physical_uam/operations")
    source = dict(schema_version=1, meta={"scenario_id": "trip", "name": "actual"}, plans=[{}], events=[])
    for prefix in folders:
        records.write_operations(original / prefix / "trip", source)
    indexes = [(original / p / "trip/operations.index.json").read_bytes() for p in folders]
    monkeypatch.setattr(launcher, "server_status", lambda port: "free")
    first = configure_storage(root, switch=True)
    for _ in range(2):
        with desktop_storage(root, 8766):
            site = active_storage(root)
            assert site == first
            with monkeypatch.context() as limited:
                original_read = records._read
                def metadata_only(path, **kwargs):
                    assert Path(path).name != "operations.json", "copied index still refers to the old file"
                    return original_read(path, **kwargs)
                limited.setattr(records, "_read", metadata_only)
                for prefix in folders:
                    local = site.workspace / prefix
                    assert records.OperationsRecords(local).list()[0]["name"] == "actual"
                    assert (local / "trip/operations.json").read_bytes() == (original / prefix / "trip/operations.json").read_bytes()
    assert [(original / p / "trip/operations.index.json").read_bytes() for p in folders] == indexes


def test_internal_apis_and_custom_workspaces_cannot_restart_the_managed_port(tmp_path, monkeypatch):
    import sys
    from user_application.apps.web_dashboard import __main__ as dashboard, launcher, server_restart
    from data.simulation.storage_layout import active_storage
    site = installed(tmp_path)
    monkeypatch.setattr(launcher, "ROOT", site.program)
    monkeypatch.setattr(launcher, "configured_host", lambda: "127.0.0.1")
    monkeypatch.setattr(launcher, "prepared_runtime", lambda argv: None)
    monkeypatch.setattr(server_restart, "restart_existing", lambda *args: pytest.fail("attempted restart"))
    with pytest.raises(SystemExit, match="2"):
        launcher.main(["--port", "8766", "--internal-api", "--no-browser", "--restart"])
    monkeypatch.setattr(dashboard, "ROOT", site.program)
    monkeypatch.setattr(dashboard, "load_config", lambda path: {"port": 8766, "workspace_directory": str(tmp_path)})
    monkeypatch.setattr(dashboard, "run_dashboard", lambda *args: pytest.fail("mixed workspaces"))
    monkeypatch.setattr(sys, "argv", ["web_dashboard"])
    with pytest.raises(SystemExit, match="2"):
        dashboard.main()
    assert active_storage(site.program) == site


def test_incremental_preparation_ignores_empty_but_never_populated_wal(tmp_path):
    from user_application.apps.simulation_host.storage_setup import _source_stamp
    original = source_workspace(tmp_path / "program")
    db = original / "settings/identity/accounts.sqlite3"
    before = _source_stamp(db)
    wal = put(original, "settings/identity/accounts.sqlite3-wal", b"")
    assert _source_stamp(db) == before
    wal.write_bytes(b"pending frames")
    assert _source_stamp(db) != before


def test_offline_switch_must_have_every_cache_file_and_late_host_update(tmp_path):
    from data.simulation.storage_layout import Installation, active_storage
    from user_application.apps.simulation_host.storage_setup import prepare, activate
    program = tmp_path / "program"
    work = source_workspace(program)
    site = Installation(program)
    stage = prepare(site, include_cache=False)
    with pytest.raises(ValueError):
        activate(stage)
    stage = prepare(site)
    cache = stage.cache / "vworld_3d/example"
    cache.write_bytes(b"broken")
    with pytest.raises(ValueError):
        activate(stage)
    cache.write_bytes(b"cached")
    stage = prepare(site)
    put(work, "imagery/vworld_z19_cache/late", b"tile")
    with pytest.raises(ValueError):
        activate(stage)
    stage = prepare(site)
    with closing(sqlite3.connect(work / "settings/web_release_8766.sqlite3")) as db:
        db.execute("CREATE TABLE deployments (number INTEGER)")
    with pytest.raises(ValueError):
        activate(stage)
    assert active_storage(program) is None
    stage = prepare(site)
    activate(stage)
    assert active_storage(program) == stage


def test_desktop_setup_refuses_online_switch_and_holds_the_migration_lease(tmp_path, monkeypatch):
    from data.simulation.storage_layout import active_storage
    from user_application.apps.simulation_host import storage_setup
    from user_application.apps.web_dashboard import launcher
    from tools.server_watch import switching_storage
    root = tmp_path / "program"
    original = source_workspace(root)
    monkeypatch.setattr(launcher, "server_status", lambda port: "ready")
    storage_setup.configure_storage(root, switch=False)
    with pytest.raises(RuntimeError):
        storage_setup.configure_storage(root, switch=True)
    assert active_storage(root) is None
    put(original, "simulation/runs/recent.json", b"flight before stop")
    def offline(port):
        assert port == 8766 and switching_storage(root, port)
        return "free"
    monkeypatch.setattr(launcher, "server_status", offline)
    storage_setup.configure_storage(root, switch=True)
    assert not switching_storage(root, 8766)
    site = active_storage(root)
    assert (site.workspace / "simulation/runs/recent.json").read_bytes() == b"flight before stop"
    with pytest.raises(ValueError):
        storage_setup.configure_storage(root, switch=False)


def test_cutover_rechecks_database_and_flight_bytes_when_file_times_are_preserved(tmp_path, monkeypatch):
    import os
    from user_application.apps.simulation_host.storage_setup import configure_storage
    from user_application.apps.web_dashboard import launcher

    root = tmp_path / "program"
    work = source_workspace(root)
    configure_storage(root, switch=False)
    account = work / "settings/identity/accounts.sqlite3"
    flight = work / "simulation/runs/leg.json"
    old = {path: path.stat() for path in (account, flight)}
    with closing(sqlite3.connect(account)) as db, db:
        db.execute("UPDATE members SET name='edited' WHERE email='member'")
    flight.write_bytes(b"later")
    for path, stamp in old.items():
        assert path.stat().st_size == stamp.st_size
        os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
    monkeypatch.setattr(launcher, "server_status", lambda port: "free")
    site = configure_storage(root, switch=True)
    with closing(sqlite3.connect(site.workspace / "settings/identity/accounts.sqlite3")) as db:
        assert db.execute("SELECT name FROM members WHERE email='member'").fetchone() == ("edited",)
    assert (site.workspace / "simulation/runs/leg.json").read_bytes() == b"later"
    assert flight.read_bytes() == b"later"


def test_cutover_does_not_overwrite_independent_edits_even_if_timestamp_is_preserved(tmp_path, monkeypatch):
    import os
    from user_application.apps.simulation_host.storage_setup import configure_storage
    from user_application.apps.web_dashboard import launcher
    from data.simulation.storage_layout import active_storage

    root = tmp_path / "program"
    work = source_workspace(root)
    stage = configure_storage(root, switch=False)
    path = stage.workspace / "simulation/runs/leg.json"
    previous = path.stat()
    path.write_bytes(b"other")
    os.utime(path, ns=(previous.st_atime_ns, previous.st_mtime_ns))
    put(work, "simulation/runs/leg.json", b"new source")
    monkeypatch.setattr(launcher, "server_status", lambda port: "free")
    with pytest.raises(ValueError):
        configure_storage(root, switch=True)
    assert active_storage(root) is None
    assert path.read_bytes() == b"other"
    assert (work / "simulation/runs/leg.json").read_bytes() == b"new source"


def test_staged_byte_changes_cannot_hide_behind_a_preserved_file_timestamp(tmp_path):
    import os
    from data.simulation.storage_layout import Installation, active_storage
    from user_application.apps.simulation_host.storage_setup import prepare, activate

    root = tmp_path / "program"
    work = source_workspace(root)
    site = prepare(Installation(root))
    target = site.workspace / "simulation/runs/leg.json"
    before = target.stat()
    target.write_bytes(b"other")
    os.utime(target, ns=(before.st_atime_ns, before.st_mtime_ns))
    with pytest.raises(ValueError):
        activate(site)
    assert active_storage(root) is None
    assert (work / "simulation/runs/leg.json").read_bytes() == b"first"


@pytest.mark.skipif(sys.platform != "win32", reason="DPAPI installation")
def test_late_provider_rotation_requires_a_fresh_protected_copy(tmp_path):
    from data.simulation.storage_layout import Installation, active_storage
    from user_application.apps.simulation_host.storage_setup import prepare, activate
    from user_application.apps.web_dashboard.protected_file import read_protected
    root = tmp_path / "program"
    source_workspace(root)
    entry = put(root, "configs/web_dashboard/credentials/vworld.json",
                json.dumps({"apiKey": "first-demo"}).encode())
    site = prepare(Installation(root))
    entry.write_bytes(json.dumps({"apiKey": "second-demo"}).encode())
    with pytest.raises(ValueError):
        activate(site)
    assert active_storage(root) is None
    site = prepare(Installation(root))
    target = site.workspace / "settings/providers/vworld.dpapi"
    assert read_protected(target) == entry.read_bytes()
    assert not (site.workspace / "settings/providers/vworld.json").exists()
    activate(site)


def test_watchdog_does_not_launch_a_server_in_the_middle_of_initial_cutover(tmp_path, monkeypatch):
    from tools import server_watch
    from user_application.apps.simulation_host.maintenance import _claim
    monkeypatch.setattr(server_watch, "ROOT", tmp_path)
    monkeypatch.setattr(server_watch, "PORT", 8766)
    monkeypatch.setattr(server_watch, "STATE", tmp_path / "watch.json")
    monkeypatch.setattr(server_watch, "settled_answer", lambda: "down")
    monkeypatch.setattr(server_watch, "servers", lambda: [])
    monkeypatch.setattr(server_watch, "held", lambda now: None)
    monkeypatch.setattr(server_watch, "note", lambda text: None)
    monkeypatch.setattr(server_watch, "update_page", lambda: False)
    monkeypatch.setattr(server_watch, "start_server", lambda **kw: pytest.fail("interrupted cutover"))
    with _claim(tmp_path, 8766, "cutover") as lock:
        assert lock and server_watch.look()["status"] == "migrating"
