import gzip
import json
import pytest
from user_application.apps.web_dashboard import launcher


def test_prepared_runtime_keeps_a_complete_environment(monkeypatch):
    monkeypatch.setattr(launcher.importlib.util, 'find_spec', lambda name: object())
    monkeypatch.setattr(launcher.subprocess, 'call', lambda *a, **k: pytest.fail('no delegation'))
    assert launcher.prepared_runtime(['--restart']) is None


def test_missing_sgp4_delegates_all_options_before_touching_the_server(tmp_path, monkeypatch):
    monkeypatch.setattr(launcher, 'ROOT', tmp_path)
    monkeypatch.setattr(launcher.importlib.util, 'find_spec', lambda name: None)
    monkeypatch.setattr(launcher.sys, 'prefix', str(tmp_path / 'base'))
    environment = tmp_path / 'project_support/environment/web_venv'
    interpreter = environment / ('Scripts/python.exe' if launcher.sys.platform == 'win32' else 'bin/python')
    interpreter.parent.mkdir(parents=True)
    interpreter.touch()
    calls = []
    monkeypatch.setattr(launcher.subprocess, 'call', lambda command, **kwargs: calls.append((command, kwargs)) or 7)
    monkeypatch.setattr(launcher, 'configured_host', lambda: pytest.fail('delegation must precede server actions'))
    options = ['--restart', '--no-browser', '--host', '127.0.0.1', '--port', '8767']
    assert launcher.main(options) == 7
    assert calls == [([str(interpreter), '-m', 'user_application.apps.web_dashboard.launcher', *options], {'cwd': tmp_path})]


@pytest.mark.parametrize('prepared_exists', [False, True])
def test_missing_dependency_without_a_usable_fallback_fails_without_recursion(tmp_path, monkeypatch, prepared_exists):
    monkeypatch.setattr(launcher, 'ROOT', tmp_path)
    monkeypatch.setattr(launcher.importlib.util, 'find_spec', lambda name: None)
    environment = tmp_path / 'project_support/environment/web_venv'
    monkeypatch.setattr(launcher.sys, 'prefix', str(environment if prepared_exists else tmp_path / 'base'))
    if prepared_exists:
        interpreter = environment / ('Scripts/python.exe' if launcher.sys.platform == 'win32' else 'bin/python')
        interpreter.parent.mkdir(parents=True)
        interpreter.touch()
    monkeypatch.setattr(launcher.subprocess, 'call', lambda *a, **k: pytest.fail('must not recurse'))
    assert launcher.prepared_runtime([]) == 1


def test_default_launch_polls_celestrak_and_tolerates_missing_credentials(tmp_path,monkeypatch):
    # The loader reads the deployment's own directory first and falls back to the
    # profile, so a test for "no credentials anywhere" has to isolate both.
    from user_application.apps.web_dashboard import credentials
    monkeypatch.setattr(credentials,'LOCAL_CREDENTIAL_DIRECTORY',tmp_path/'deployment')
    monkeypatch.setenv('LOCALAPPDATA',str(tmp_path))
    monkeypatch.setenv('USERPROFILE',str(tmp_path))
    monkeypatch.setenv('HOMEDRIVE',tmp_path.drive)
    monkeypatch.setenv('HOMEPATH',str(tmp_path)[len(tmp_path.drive):])
    for key in ['AERODT_OPENSKY_CLIENT_ID','AERODT_OPENSKY_CLIENT_SECRET','AERODT_CESIUM_ION_TOKEN','AERODT_VWORLD_API_KEY']:
        monkeypatch.delenv(key,raising=False)
    config=launcher.prepare_config(tmp_path,8766)
    assert config['vworld_enabled'] is False, 'no key, no V-World relay'
    assert config['celestrak_enabled'] is True, 'satellites come from the live provider'
    assert config['opensky_enabled'] is False
    assert config['buildings_enabled'] is False
    assert 'saved_satellites' not in config


def test_launcher_reuses_saved_gp_and_existing_credentials(tmp_path,monkeypatch):
    monkeypatch.setenv('AERODT_OPENSKY_CLIENT_ID','test-id')
    monkeypatch.setenv('AERODT_OPENSKY_CLIENT_SECRET','test-secret')
    monkeypatch.setenv('AERODT_CESIUM_ION_TOKEN','test-token')
    monkeypatch.setenv('AERODT_VWORLD_API_KEY','test-vworld')
    directory=tmp_path/'data/workspace/live_ingestion/imports';directory.mkdir(parents=True)
    path=directory/'saved.json.gz'
    with gzip.open(path,'wt') as stream:
        json.dump({'fetched_at':'2026-09-07T00:00:00Z','items':[{'NORAD_CAT_ID':25544}]},stream)
    config=launcher.prepare_config(tmp_path,8767)
    # The saved GP is the startup bootstrap; the live record replaces it.
    assert config['saved_satellites']==str(path)
    assert config['celestrak_enabled'] is True
    assert config['opensky_enabled'] and config['buildings_enabled'] and config['vworld_enabled']
    assert 'test-secret' not in str(config) and 'test-token' not in str(config) and 'test-vworld' not in str(config)


def test_already_running_gui_is_not_started_twice(monkeypatch):
    opened=[]
    monkeypatch.setattr(launcher,'configured_host',lambda *args,**kwargs:'127.0.0.1')
    monkeypatch.setattr(launcher,'server_status',lambda port,host='127.0.0.1':'ready')
    monkeypatch.setattr(launcher.webbrowser,'open',lambda url:opened.append(url))
    monkeypatch.setattr(launcher,'prepare_config',lambda *args:(_ for _ in ()).throw(AssertionError('no second server')))
    assert launcher.main([])==0
    assert opened==['http://127.0.0.1:8766/']


def test_drone_reality_view_opens_its_browser_against_the_existing_server(monkeypatch):
    from urllib.parse import parse_qs, urlsplit
    from user_application.apps.web_dashboard.domains import drone_reality_browser
    requested = []
    monkeypatch.setattr(launcher, 'prepared_runtime', lambda argv: None)
    monkeypatch.setattr(launcher, 'configured_host', lambda: '127.0.0.1')
    monkeypatch.setattr(launcher, 'server_status', lambda port, host: 'ready')
    monkeypatch.setattr(launcher.subprocess, 'Popen', lambda command, **kwargs: requested.append(command))
    monkeypatch.setattr(launcher.webbrowser, 'open', lambda url: pytest.fail('separate drone browser expected'))
    assert launcher.main(['--port', '19142', '--drone-reality-view']) == 0
    assert requested == [[launcher.sys.executable, '-m',
                          'user_application.apps.web_dashboard.domains.drone_reality_browser',
                          'http://127.0.0.1:19142/', str(launcher.ROOT / 'data/workspace')]]
    destination = urlsplit(requested[0][-2] + drone_reality_browser.VIEW)
    assert destination.fragment == '/drone/ai_labs/reality_view'
    assert parse_qs(destination.query)['layout'] == ['service']


def test_other_service_port_is_not_killed_or_reused(monkeypatch):
    monkeypatch.setattr(launcher,'configured_host',lambda *args,**kwargs:'127.0.0.1')
    monkeypatch.setattr(launcher,'server_status',lambda port,host='127.0.0.1':'busy')
    assert launcher.main(['--no-browser'])==1


def test_the_config_file_owns_the_address_and_the_command_line_overrides_it(tmp_path,monkeypatch):
    """Editing default.json used to change nothing: the launcher overwrote host
    with its own default on every run."""
    monkeypatch.setattr(launcher,'load_config',lambda:{'host':'10.1.2.3','port':8766})
    assert launcher.configured_host()=='10.1.2.3'
    assert launcher.prepare_config(tmp_path,8766)['host']=='10.1.2.3', 'the file is followed'
    assert launcher.prepare_config(tmp_path,8766,'0.0.0.0')['host']=='0.0.0.0', '--host wins for one run'
    monkeypatch.setattr(launcher,'load_config',lambda:{'port':8766})
    assert launcher.configured_host()=='127.0.0.1', 'no host in the file: this machine only'
    assert launcher.prepare_config(tmp_path,8766)['host']=='127.0.0.1'


def test_the_browser_opens_the_address_the_server_actually_answers_on(monkeypatch):
    assert launcher.browse_url('10.1.2.3',8766)=='http://10.1.2.3:8766/'
    assert launcher.browse_url('0.0.0.0',8766)=='http://127.0.0.1:8766/', 'every interface includes this one'
    assert launcher.browse_url('127.0.0.1',8767)=='http://127.0.0.1:8767/'
    asked=[]
    monkeypatch.setattr(launcher,'configured_host',lambda *args,**kwargs:'10.1.2.3')
    monkeypatch.setattr(launcher,'server_status',lambda port,host='127.0.0.1':asked.append((port,host)) or 'ready')
    monkeypatch.setattr(launcher.webbrowser,'open',lambda url:asked.append(url))
    assert launcher.main([])==0
    assert asked==[(8766,'127.0.0.1'),'http://127.0.0.1:8766/'], 'legacy LAN defaults must not publish the developer login'


def test_legacy_wildcard_in_config_uses_loopback_only(monkeypatch):
    monkeypatch.setattr(launcher, 'load_config', lambda: {'host': '0.0.0.0', 'port': 8766})
    asked = []
    monkeypatch.setattr(launcher, 'server_status', lambda port, host: asked.append(host) or 'ready')
    assert launcher.main(['--no-browser']) == 0
    assert asked == ['127.0.0.1']


@pytest.mark.parametrize("address", ["0.0.0.0", "10.1.2.3", "::", "lab.example"])
@pytest.mark.parametrize("profile", [[], ["--internal-api"], ["--local-login"]])
def test_no_development_profile_can_publish_assets_over_lan(monkeypatch, profile, address):
    monkeypatch.setattr(launcher, "server_status", lambda *args: pytest.fail("must reject before binding"))
    with pytest.raises(SystemExit):
        launcher.main(["--no-browser", "--host", address, *profile])


def test_local_login_is_default_and_internal_capture_is_explicit():
    parse = launcher.build_parser().parse_args
    assert parse([]).local_login and parse(["--no-browser"]).local_login
    assert not parse(["--no-browser", "--internal-api"]).local_login
    with pytest.raises(SystemExit):
        parse(["--local-login", "--internal-api"])


@pytest.mark.parametrize(("extra", "expected"), [
    ([], "192.0.2.11"),
    (["--local-only"], None),
    (["--host", "127.0.0.1"], None),
    (["--network-address", "192.0.2.12"], "192.0.2.12"),
    (["--port", "8767"], None),
])
def test_direct_dashboard_uses_the_same_explicit_network_settings(tmp_path, monkeypatch, extra, expected):
    from contextlib import closing
    from types import SimpleNamespace
    from user_application.apps.web_dashboard import __main__ as direct
    from user_application.apps.simulation_host import network_access

    path = tmp_path / "data/workspace/settings/network_access.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(dict(enabled=True, port=8766, address="192.0.2.11")))
    bound, closed, served = [], [], []
    app = SimpleNamespace(network_listener=None)

    def socket():
        return closing(SimpleNamespace(bind=bound.append, close=lambda: closed.append(True)))

    def run(server, sockets=None):
        assert server.config.app is app and server.config.host == "127.0.0.1"
        assert not server.config.proxy_headers
        server.started = True
        served.append((app.network_listener, len(sockets or [])))

    monkeypatch.setattr(direct, "ROOT", tmp_path)
    monkeypatch.setattr(direct, "load_config", lambda path: {"port": 8766, "host": "0.0.0.0"})
    monkeypatch.setattr(direct, "create_app", lambda config: object())
    monkeypatch.setattr(direct, "local_portal", lambda *args: app)
    monkeypatch.setattr(direct.uvicorn.Server, "run", run)
    monkeypatch.setattr(network_access, "socket", SimpleNamespace(socket=socket))
    monkeypatch.setattr(launcher.sys, "argv", ["dashboard", *extra])
    direct.main()
    assert served == ([((expected, 8766), 2)] if expected else [(None, 0)])
    assert bound == ([(expected, 8766), ("127.0.0.1", 8766)] if expected else [])
    assert len(closed) == len(bound) and app.network_listener is None


def test_static_modules_always_revalidate():
    """Modules import each other by bare path: a cached importer beside an edited
    dependency fails the boot, so every static file must be revalidated (ETag 304)."""
    from fastapi.testclient import TestClient
    from user_application.apps.web_dashboard.application import create_app
    app = create_app({'fixture_mode': True, 'celestrak_enabled': False, 'opensky_enabled': False})
    with TestClient(app) as client:
        for path in ('/visualization/globe.js', '/static/app.js', '/communication/tracking_client.js'):
            response = client.get(path)
            assert response.status_code == 200, path
            assert response.headers.get('cache-control') == 'no-cache', path
            assert response.headers.get('etag'), path


def test_aircraft_polling_stays_inside_the_provider_daily_budget():
    """OpenSky bills per request and charges the most for an unbounded area; the
    shipped defaults must not exhaust the day's credits as the 15 s global poll
    did (measured: HTTP 429 with 18,081 s of lockout remaining)."""
    from user_application.apps.web_dashboard.application import load_config
    config = load_config()
    bounds = config['aircraft_bounds']
    assert set(bounds) == {'lamin', 'lamax', 'lomin', 'lomax'}, 'a bounded request is the cheaper tier'
    span = (bounds['lamax'] - bounds['lamin']) * (bounds['lomax'] - bounds['lomin'])
    assert 0 < span <= 25, f'{span} square degrees leaves the cheapest tier'
    for name, latitude, longitude in [('Jeju', 33.51, 126.53), ('Busan', 35.18, 129.08),
                                      ('Incheon', 37.46, 126.44), ('Seoul', 37.57, 126.98)]:
        assert bounds['lamin'] <= latitude <= bounds['lamax'], name
        assert bounds['lomin'] <= longitude <= bounds['lomax'], name
    # Sized against the pessimistic reading of the provider's tiers, so a wrong
    # guess about the cost of this area still cannot exhaust the day.
    daily = 86400 / config['aircraft_poll_seconds'] * 2
    assert daily <= 4000, f'{daily:.0f} credits a day exceeds the authenticated budget'


def test_a_live_source_replaces_the_bootstrap_it_supersedes():
    """Both the saved GP and the live GP carry the same satellites; keeping both
    registered would show every object twice."""
    from data.ingestion.source_records import SourceRecords
    records = SourceRecords()
    records.register('celestrak_saved', [{'NORAD_CAT_ID': 25544}], 1.0, format='celestrak_gp')
    records.register('celestrak', [{'NORAD_CAT_ID': 25544}], 2.0, format='celestrak_gp')
    assert len(records.records()) == 2
    assert records.discard('celestrak_saved') is True
    assert [record.source for record in records.records()] == ['celestrak']
    assert records.discard('celestrak_saved') is False, 'dropping twice is not an error'

@pytest.mark.parametrize("page,health,expected", [
    (None, b'{"status":"ready","schema_version":1}', "ready"),
    ("<title>AERODT — Live Twin</title>".encode(), b'{"status":"ready","schema_version":1}', "ready"),
    ("<title>AeroDT — Live Earth</title>".encode(), b'{"status":"ready","schema_version":1}', "ready"),
    (b"<title>AERODT</title>", b'{"status":"starting","schema_version":1}', "busy"),
    (b"<title>Some app</title>AERODT", b'{"status":"ready","schema_version":1}', "busy"),
    (b"<title>AERODT</title>", b'[]', "busy"),
])
def test_reuse_checks_the_shipped_home_page_and_a_ready_dashboard(monkeypatch, page, health, expected):
    from contextlib import nullcontext
    from io import BytesIO
    if page is None:
        # The launcher's small read can end in the middle of a Korean character.
        page = (launcher.ROOT / 'user_application/web/index.html').read_bytes()[:2048].ljust(8191, b' ') + '한'.encode()
    class Local:
        def open(self, url, timeout):
            return BytesIO(health if url.endswith('/api/health') else page)
    monkeypatch.setattr(launcher.socket, "create_connection", lambda *a, **kw: nullcontext())
    monkeypatch.setattr(launcher, "build_opener", lambda *args: Local())
    assert launcher.server_status(8766) == expected
