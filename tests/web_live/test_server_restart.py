import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import time
from types import SimpleNamespace

import psutil
import pytest
from server.web_dashboard import server_restart as restart
from server.simulation_host import release


def test_maintenance_serves_no_forms_and_yields_the_port(tmp_path):
    import socket
    import threading
    import json
    from urllib.request import ProxyHandler, build_opener, Request
    from urllib.error import HTTPError
    from server.simulation_host import maintenance
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    end = threading.Event()
    worker = threading.Thread(target=maintenance.serve, args=(tmp_path, port, end), daemon=True)
    worker.start()
    origin = f"http://127.0.0.1:{port}"
    client = build_opener(ProxyHandler({}))
    def check(path, method="GET"):
        for _ in range(40):
            try:
                client.open(Request(origin+path, method=method), timeout=1)
            except HTTPError as response:
                assert response.status == 503 and response.headers["Cache-Control"] == "no-store"
                assert "Set-Cookie" not in response.headers
                return response.read().decode()
            except OSError:
                time.sleep(.05)
        pytest.fail("maintenance server did not respond")
    try:
        first = json.loads(check("/healthz"))
        page = check("/account/login")
        assert "업데이트 중" in page and "<form" not in page and first["started"] in page
        assert "live" in check("/account/login", "POST")
        with maintenance.primary(tmp_path, port):
            with socket.socket() as s:
                s.bind(("127.0.0.1", port))
                s.listen()
                time.sleep(.25)
        second = json.loads(check("/healthz"))
        assert second["started"] != first["started"]
    finally:
        end.set()
        worker.join(3)
    assert not worker.is_alive()


@pytest.mark.parametrize("relative", [
    "platform/web/index.html",
    "solutions/satellite/orbit_design/ui/main.js",
    "solutions/satellite/profiles/orbit_sim/solution.json",
    "platform/modules/orbit_studio.module.json",
    "engine/contracts/include/aerodt/engine/contracts/state_snapshot.hpp",
    "data/terrain/local_dem.py",
    "third_party/pybind11/include/pybind11/pybind11.h",
])
def test_release_counts_updates_once_and_skips_restarts(tmp_path, relative):
    from server.simulation_host.release import release_version
    page = tmp_path / relative
    page.parent.mkdir(parents=True)
    page.write_text("first")
    assert release_version(tmp_path) == f"{release.BASE}.0"
    page.touch()
    assert release_version(tmp_path) == f"{release.BASE}.0"
    page.write_text("second")
    assert release_version(tmp_path) == f"{release.BASE}.1"
    assert release_version(tmp_path) == f"{release.BASE}.1"
    page.write_text("third")
    assert release_version(tmp_path) == f"{release.BASE}.2"


def test_reworded_notes_are_not_published_again(tmp_path):
    """A note is known by the checksum of its words: a server that published it before it got other words only takes the new words."""
    import hashlib
    import json
    from pathlib import Path
    import sqlite3
    from server.simulation_host.release import NOTES, register_release
    path = tmp_path / NOTES
    path.parent.mkdir(parents=True)
    path.write_bytes((Path(__file__).resolve().parents[2] / NOTES).read_bytes())
    version, shown = register_release(tmp_path)
    notes = {hashlib.sha256(json.dumps(note, sort_keys=True).encode()).hexdigest(): note for note in json.loads(path.read_bytes())}
    assert set(release._REWORDED.values()) <= set(notes)
    with sqlite3.connect(tmp_path / "data/workspace/settings/web_release_8766.sqlite3") as db:
        for old, new in release._REWORDED.items():
            db.execute("UPDATE release_history SET note='{}', note_hash=? WHERE note_hash=?", (bytes.fromhex(old), bytes.fromhex(new)))
        db.execute("UPDATE release SET digest=x'00'")
        before, = db.execute("SELECT count(*) FROM release_history").fetchone()
    after, now_shown = register_release(tmp_path)
    assert int(after.rsplit(".", 1)[1]) == int(version.rsplit(".", 1)[1]) + 1       # the build changed, no note is new
    with sqlite3.connect(tmp_path / "data/workspace/settings/web_release_8766.sqlite3") as db:
        assert db.execute("SELECT count(*) FROM release_history").fetchone() == (before + 1,)
        assert not db.execute("SELECT count(*) FROM release_history WHERE note='{}'").fetchone()[0]


def test_release_migrates_and_publishes_only_reviewed_notes(tmp_path, monkeypatch):
    monkeypatch.setattr(release, "BASE", "0.7")
    import json
    import sqlite3
    from server.simulation_host.release import NOTES, build_changed, register_release
    path = tmp_path / NOTES
    path.parent.mkdir(parents=True)
    notes = [{"ko": ["버티포트 선택"], "en": ["Choose a port"]},
             {"ko": ["장면 전환음 개선"], "en": ["New transition sound"]}]
    path.write_text(json.dumps(notes), encoding="utf-8")
    settings = tmp_path / "data/workspace/settings"
    settings.mkdir(parents=True)
    with sqlite3.connect(settings / "web_release_8766.sqlite3") as db:
        db.execute("CREATE TABLE release(base TEXT PRIMARY KEY, digest BLOB, patch INTEGER)")
        db.execute("INSERT INTO release VALUES('0.7',?,3)", (b"old",))
    db.close()
    assert build_changed(tmp_path) == {"changed": True, "version": "0.7.3"}
    version, rows = register_release(tmp_path)
    assert version == "0.7.5" and [r["version"] for r in rows] == ["0.7.5", "0.7.4"]
    assert rows[0]["en"] == notes[-1]["en"]
    assert register_release(tmp_path) == (version, rows)
    assert build_changed(tmp_path) == {"changed": False, "version": version}
    path.write_text(json.dumps([{"ko":["internal"],"en":["raw"],"password":"secret"}]))
    new, updated = register_release(tmp_path)
    assert new == "0.7.6" and updated[1:] == rows
    assert "internal" not in str(updated) and "secret" not in str(updated)


def test_release_counts_asset_content_and_deletions_without_publishing_paths(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from server.simulation_host.release import register_release, build_changed
    asset = tmp_path / "models/visual_assets/secret_name.glb"
    asset.parent.mkdir(parents=True)
    asset.write_bytes(b"abc")
    assert register_release(tmp_path)[0] == f"{release.BASE}.0"
    (tmp_path / "data/workspace/log.json").write_text("private")
    asset.touch()
    assert not build_changed(tmp_path)["changed"]
    asset.write_bytes(b"def")
    with ThreadPoolExecutor(max_workers=4) as pool:
        versions = list(pool.map(lambda _: register_release(tmp_path)[0], range(4)))
    assert versions == [f"{release.BASE}.1"] * 4
    asset.unlink()
    version, history = register_release(tmp_path)
    assert version == f"{release.BASE}.2" and len(history) == 3
    assert "3D" in history[0]["ko"][0] and "secret_name" not in str(history)
    settings = tmp_path / "configs/panel.json"
    settings.parent.mkdir(parents=True)
    for n in range(21):
        settings.write_text(str(n))
        version, history = register_release(tmp_path)
    assert version == f"{release.BASE}.23" and len(history) == 20
    assert history[0]["version"] == version and history[-1]["version"] == f"{release.BASE}.4"


@pytest.mark.parametrize("upgrade", [False, True])
def test_first_release_of_a_series_starts_at_zero_and_keeps_prior_history(tmp_path, monkeypatch, upgrade):
    import json
    source = Path(__file__).resolve().parents[2] / release.NOTES
    entries = release.public_notes(source.read_bytes())
    current = release._series_notes(entries)
    assert current and current[0][0].hex() == release._SERIES_START[release.BASE]
    boundary = len(entries) - len(current)
    assert boundary > 0
    notes = tmp_path / release.NOTES
    notes.parent.mkdir(parents=True)
    previous = []
    if upgrade:
        with monkeypatch.context() as old:
            old.setattr(release, "BASE", "0.7")
            notes.write_text(json.dumps(entries[:boundary]))
            _, previous = release.register_release(tmp_path)
    notes.write_text(json.dumps(entries[:boundary + 1]))
    version, rows = release.register_release(tmp_path)
    assert version == f"{release.BASE}.0" and rows[0]["ko"] == entries[boundary]["ko"]
    assert rows[1:] == previous[:19]
    assert release.register_release(tmp_path) == (version, rows)
    notes.write_text(json.dumps(entries[:boundary + 1] + [{"ko": ["다음 변경"], "en": ["Next change"]}]))
    assert release.register_release(tmp_path)[0] == f"{release.BASE}.1"


def test_public_update_manifest_has_unique_bilingual_entries():
    import json
    from server.simulation_host.release import NOTES, public_notes
    entries = public_notes((Path(__file__).resolve().parents[2] / NOTES).read_bytes())
    assert entries and len({json.dumps(item, sort_keys=True) for item in entries}) == len(entries)


def test_countdown_is_shared_and_no_early_exit(monkeypatch):
    import asyncio
    import uvicorn
    from server.simulation_host.release import NoticeServer, ServerNotice
    app = SimpleNamespace(notice=ServerNotice())
    server = NoticeServer(uvicorn.Config(app))
    now = [10.]
    app.notice.clock = lambda: now[0]
    server.started = True
    server.request_restart()
    assert not asyncio.run(server.on_tick(1))
    assert app.notice.snapshot()["remaining_ms"] == 10000
    now[0] += 6
    server.request_restart()
    assert not asyncio.run(server.on_tick(2))
    assert app.notice.snapshot()["remaining_ms"] == 4000
    now[0] += 4
    assert asyncio.run(server.on_tick(3))


class Process:
    pid = 987654
    def __init__(self, root, command=None):
        self.root = root
        self.command = command or ['python.exe', '-m', restart.MODULE]
        self.killed = False
    def cmdline(self): return self.command
    def exe(self): return 'python.exe'
    def cwd(self): return str(self.root)
    def is_running(self): return True
    def kill(self): self.killed = True
    def wait(self, timeout): return 0


def test_exact_module_and_checkout_required(tmp_path):
    assert restart.is_our_server(Process(tmp_path), tmp_path)
    unbuffered = ['python.exe', '-u', '-m', restart.MODULE, '--local-login', '--no-browser']
    assert restart.is_our_server(Process(tmp_path, unbuffered), tmp_path)
    assert not restart.is_our_server(Process(tmp_path / 'other', unbuffered), tmp_path)
    assert not restart.is_our_server(Process(tmp_path, ['python.exe', '-u', '-m', 'http.server', restart.MODULE]), tmp_path)
    assert not restart.is_our_server(Process(tmp_path, ['python.exe', '-c', 'pass', '-m', restart.MODULE]), tmp_path)
    assert not restart.is_our_server(Process(tmp_path / 'other'), tmp_path)
    assert not restart.is_our_server(Process(tmp_path, ['python.exe', '-m', 'http.server', restart.MODULE]), tmp_path)
    process = Process(tmp_path)
    process.pid = os.getpid()
    assert not restart.is_our_server(process, tmp_path)


def test_mixed_listener_never_partially_kills(tmp_path, monkeypatch):
    own, other = Process(tmp_path), Process(tmp_path / 'other')
    monkeypatch.setattr(restart, 'listeners', lambda *a: [own, other])
    with pytest.raises(RuntimeError, match='다른 프로그램'):
        restart.restart_existing(tmp_path, 8766, '0.0.0.0')
    assert not own.killed and not other.killed


def test_force_only_after_cooperative_timeout_and_identity_recheck(tmp_path, monkeypatch):
    process = Process(tmp_path)
    queries = iter([[process], []])
    monkeypatch.setattr(restart, 'listeners', lambda *a: next(queries))
    monkeypatch.setattr(restart, 'request_shutdown', lambda *a: True)
    waits = []
    def wait(timeout):
        waits.append(timeout)
        if len(waits) == 1: raise psutil.TimeoutExpired(timeout)
    process.wait = wait
    assert restart.restart_existing(tmp_path, 8766, '127.0.0.1', timeout=.1) == 1
    assert process.killed and waits == [.1, 5]


@pytest.mark.parametrize('argv,expected', [([], ['--restart']), (['--port','8767'], ['--restart','--port','8767']), (['--reuse'], ['--reuse'])])
def test_root_entry_defaults_to_restart(monkeypatch, argv, expected):
    spec = importlib.util.spec_from_file_location('entry_test', Path('main.py').resolve())
    entry = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(entry)
    commands = []
    monkeypatch.setattr(sys, 'argv', ['main.py', *argv])
    monkeypatch.setattr(entry.subprocess, 'call', lambda command, **kw: commands.append(command) or 0)
    assert entry.main() == 0
    assert commands[0][3:] == ['--local-login', *expected]


def test_module_entry_bootstraps_platform_with_the_callers_interpreter(tmp_path):
    root = Path(__file__).resolve().parents[2]
    environment = dict(os.environ)
    environment.pop("PYTHONPATH", None)
    process = subprocess.run([sys.executable, str(root / "main.py"), "-m",
                              "server.web_dashboard.launcher", "--help"],
                             cwd=tmp_path, env=environment, capture_output=True, timeout=60)
    assert process.returncode == 0, process.stderr
    assert b"--no-browser" in process.stdout


@pytest.mark.parametrize('cooperative', [True, False])
def test_real_local_listener_restarts_without_touching_other_checkout(tmp_path, cooperative):
    # A temporary, exact-name launcher binds an ephemeral port without API collectors.
    folder = tmp_path / 'platform/server/web_dashboard'
    folder.mkdir(parents=True)
    module_path = Path(restart.__file__).resolve()
    script = f'''import importlib.util, socket, time
from pathlib import Path
from types import SimpleNamespace
spec=importlib.util.spec_from_file_location('restart', {str(module_path)!r})
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
s=socket.socket();s.bind(('127.0.0.1',0));s.listen()
state=SimpleNamespace(should_exit=False)
close=r.watch_shutdown(state,Path.cwd()) if {cooperative!r} else lambda:None
Path('port.txt').write_text(str(s.getsockname()[1]))
try:
 while not state.should_exit:time.sleep(.02)
finally:
 s.close();close()
'''
    (folder / 'launcher.py').write_text(script, encoding='utf-8')
    environment = dict(os.environ, PYTHONPATH=str(tmp_path / "platform"))
    process = subprocess.Popen([sys.executable, '-m', restart.MODULE], cwd=tmp_path,
                               env=environment,
                               creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    try:
        deadline = time.monotonic() + 8
        while not (tmp_path / 'port.txt').exists() and time.monotonic() < deadline:
            assert process.poll() is None
            time.sleep(.05)
        port = int((tmp_path / 'port.txt').read_text())
        with pytest.raises(RuntimeError, match='다른 폴더'):
            restart.restart_existing(tmp_path / 'different', port, '127.0.0.1')
        assert process.poll() is None
        assert restart.restart_existing(tmp_path, port, '127.0.0.1', timeout=2) == 1
        process.wait(timeout=5)
        if cooperative:
            assert process.returncode == 0
        assert not restart.listeners(port, '127.0.0.1')
    finally:
        if process.poll() is None:
            process.kill()
        process.wait()


def test_restart_never_forces_termination_during_operator_data_work(tmp_path, monkeypatch):
    from server.simulation_host.maintenance import _claim
    process = Process(tmp_path)
    monkeypatch.setattr(restart, "listeners", lambda *args: [] if process.killed else [process])
    monkeypatch.setattr(restart, "request_shutdown", lambda *args: True)
    def timed_out(timeout):
        if not process.killed:
            raise psutil.TimeoutExpired(timeout)
    process.wait = timed_out
    with _claim(tmp_path, 8766, "cutover") as writing:
        assert writing
        with pytest.raises(RuntimeError):
            restart.restart_existing(tmp_path, 8766, "127.0.0.1", timeout=.1)
    assert not process.killed


@pytest.mark.skipif(os.name != 'nt', reason='the priorities of Windows')
def test_a_server_started_by_the_scheduled_look_is_no_background_program(tmp_path):
    """The scheduler runs the look below normal and behind everybody at the disk; what it starts must not stay there."""
    report = ('import ctypes; me = ctypes.c_void_p(-1); disk = ctypes.c_ulong(9); '
              'ctypes.windll.ntdll.NtQueryInformationProcess(me, 33, ctypes.byref(disk), 4, None); '
              'print(ctypes.windll.kernel32.GetPriorityClass(me), disk.value)')
    look = tmp_path / 'look.py'
    look.write_text(f'''
import sys
import psutil
sys.path.insert(0, {str(Path(__file__).resolve().parents[2])!r})
from tools import server_watch
me = psutil.Process()
me.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
me.ionice(psutil.IOPRIO_LOW)
server_watch.PYTHON = sys.executable
with open(sys.argv[1], 'wb') as output:
    started, _ = server_watch.spawn(['-S', '-c', {report!r}], output)
    started.wait(30)
''', encoding='utf-8')
    subprocess.run([sys.executable, str(look), str(tmp_path / 'answer.txt')], check=True, timeout=60)
    priority, disk = map(int, (tmp_path / 'answer.txt').read_text().split())
    assert priority not in (psutil.BELOW_NORMAL_PRIORITY_CLASS, psutil.IDLE_PRIORITY_CLASS)
    assert disk == int(psutil.IOPRIO_NORMAL)
