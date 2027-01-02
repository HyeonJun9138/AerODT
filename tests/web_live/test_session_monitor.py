"""Developer access records must never become a cross-browser public directory."""
import json
import secrets
import sqlite3
from contextlib import closing

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from data.simulation.browser_performance import BrowserPerformance
from server.simulation_host.desktop import local_portal
from server.simulation_host.release import BASE
from server.simulation_host.provision import new_credentials, password_digest

HERE = "http://127.0.0.1:8766"
REMOTE = "http://192.0.2.11:8766"
MONITOR = "/api/v1/host/performance"
APP = "/account/monitor"
USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"
SAMPLE = dict(version=1, page="167af89471ca00fd", scene="vdt", standalone=True,
              width=844, height=390, dpr=3, fps=21.5, frame_p95=83, gaps=4, packet_p95=120,
              rtt=54.1, frames=98, duration=4558, active=True)


@pytest.fixture
def portal(tmp_path):
    app = FastAPI()
    app.state.simulation_workspaces = object()

    @app.get("/api/health")
    async def ready():
        return {"ok": True}

    server = local_portal(app, tmp_path, 8766)
    server.network_listener = ("192.0.2.11", 8766)
    return server


def site(server, local=False):
    url = HERE if local else REMOTE
    return TestClient(server, base_url=url, follow_redirects=False, headers={
        "Origin": url, "User-Agent": USER_AGENT,
    }, client=("127.0.0.1" if local else "192.0.2.38", 4050))


def sign_in(client, data=None):
    assert client.post("/account/developer", data=data).status_code == 303


def test_local_master_bootstrap_is_first_only_and_never_promotes_a_member(portal):
    accounts = portal.access.members
    verifier = new_credentials(secrets.token_hex(12) + "a1!")
    assert accounts.enroll("member@example.test", "Member", verifier)
    assert not accounts.enroll("member@example.test", "Master", verifier, master=True, first_master=True)
    assert not accounts.find("member@example.test")["master"]
    assert accounts.enroll("first@example.test", "Master", verifier, master=True, first_master=True)
    assert not accounts.enroll("next@example.test", "Second", verifier, master=True, first_master=True)
    assert not accounts.find("next@example.test")


def test_provider_keys_are_master_only_and_never_returned(portal, tmp_path, monkeypatch):
    from server.web_dashboard import credentials
    directory = tmp_path / "credentials"
    monkeypatch.setattr(credentials, "LOCAL_CREDENTIAL_DIRECTORY", directory)
    for name in credentials.PROVIDERS.values():
        for variable in name.values():
            monkeypatch.delenv(variable, raising=False)
    directory.mkdir()
    old = secrets.token_hex(20)
    legacy = directory / "vworld.json"
    legacy.write_text(json.dumps({"apiKey": old}))
    owner, password = "keys@example.test", secrets.token_hex(10) + "b2!"
    assert portal.access.members.enroll(owner, "Owner", new_credentials(password), master=True)
    api = "/api/v1/host/admin/providers"
    value = secrets.token_hex(24)
    form = dict(provider="vworld", current=password, value=value)
    headers = {"X-AeroDT-Admin": "1"}
    login = dict(username=owner, password=password)
    with site(portal, True) as client:
        assert client.get(api).status_code == 401
        sign_in(client)
        assert client.get(api).status_code == client.post(api, data=form, headers=headers).status_code == 403
        assert client.post("/account/login", data=login).status_code == 303
        assert 'data-tab="providers"' in client.get(APP).text
        initial = client.get(api)
        assert "no-store" in initial.headers["cache-control"] and old not in initial.text
        assert initial.json()["writable"]
        rows = initial.json()["providers"]
        assert len(rows) == 4 and rows["vworld"]["state"] == "saved"
        assert rows["opensky"]["state"] == "missing"
        assert client.post(api, data=form).status_code == 405
        assert client.post(api, data=form, headers={**headers, "Origin": REMOTE}).status_code == 403
        assert client.post(api+"?key=invalid", data=form, headers=headers).status_code == 400
        headers["X-AeroDT-Revision"] = rows["vworld"]["revision"]
        assert client.post(api, data=dict(form, current="incorrect"), headers=headers).status_code == 403
        assert client.post(api, data=dict(form, provider="../vworld"), headers=headers).status_code == 400
        response = client.post(api, data=form, headers=headers)
        assert response.status_code == 200 and response.json()["changed"]
        after = client.get(api)
        assert after.json()["providers"]["vworld"]["pending"]
        assert all(x not in response.text + after.text for x in (old, password, value))
        assert client.post(api, data=dict(form, value=old), headers=headers).status_code == 409
        assert old in legacy.read_text()
        env = {}
        credentials.configure_vworld(environ=env)
        assert env["AERODT_VWORLD_API_KEY"] == value
    with site(portal) as net:
        assert net.post("/account/login", data=login).status_code == 303
        assert not net.get(api).json()["writable"]
        assert net.post(api, data=form, headers=headers).status_code == 403


def test_master_setup_privilege_boundaries_and_account_lifecycle(portal):
    accounts = portal.access.members
    user, owner = "test@example.test", "owner@example.test"
    current = secrets.token_hex(3) + "ab1!"
    initial, salt = secrets.token_hex(2), secrets.token_hex(16)
    assert accounts.enroll(owner, "Owner", new_credentials(secrets.token_urlsafe(20) + "a1!"), master=True,
                           initial={"salt": salt, "scrypt": password_digest(initial, salt)})
    api = "/api/v1/host/admin/"
    admin = {"X-AeroDT-Admin": "1"}
    signup = dict(email=user, name="Test", password=current, confirm=current)
    extra = dict(signup, email="second@example.test.master")
    with site(portal, True) as client:
        async def remote_setup():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=portal,
                    client=("192.0.2.38", 4000)), base_url=REMOTE, headers={"Origin": REMOTE}) as net:
                assert (await net.post("/account/login", data=dict(username=owner,password=initial))).status_code == 401
                assert (await net.post("/account/join", data=extra)).status_code == 403
        client.portal.call(remote_setup)
        assert client.get(api+"members").status_code == 401
        sign_in(client)
        assert client.get(api+"overview").status_code == 403
        assert client.get("/account/administration.js").status_code == 403
        assert client.post("/account/join", data=extra).status_code == 403
        assert client.post("/account/forgot", data={"email":owner}).status_code == 409
        assert client.post("/account/join", data=signup).status_code == 200
        assert client.post("/account/login", data=dict(username=user, password=current)).status_code == 303
        token = client.cookies.get(portal.access.cookie)
        assert client.get(api+"members").status_code == 403
        assert client.post("/account/join", data=extra).status_code == 403
        client.cookies.clear()
        assert client.post("/account/login", data=dict(username=owner, password=initial)).headers["location"] == "/account/password"
        assert client.get(api+"members").status_code == 401
        assert client.post("/account/password", data=dict(password=initial,confirm=initial)).status_code == 400
        assert client.post("/account/password", data=dict(password=current, confirm=current)).status_code == 200
        assert client.post("/account/login", data=dict(username=owner, password=initial)).status_code == 401
        assert client.post("/account/login", data=dict(username=owner, password=current)).headers["location"] == APP
        assert "계정 관리" in client.get(APP).text
        overview=client.get(api+"overview").json()
        assert overview["members"] == 2 and overview["responses"] > 0
        assert client.post(api+"check",headers=admin).json()=={"accounts":True,"performance":True}
        assert client.get(MONITOR).status_code == 200
        assert client.get(api+"members", headers={"origin": REMOTE}).status_code == 403
        assert client.post("/account/join", data=extra).status_code == 303
        assert accounts.find("second@example.test")["master"] and not accounts.find(extra["email"])
        assert client.post("/account/join", data=dict(signup, email=user+".master")).status_code == 409
        result=client.get(api+"members")
        assert all(word not in result.text for word in (current, "scrypt", "salt", "verifier", token))
        rows={r["email"]: r for r in result.json()["accounts"]}
        for master in (owner,"second@example.test"):
            assert client.post(api+"delete", data=dict(current=current, email=master,
                revision=rows[master]["revision"]), headers=admin).status_code == 409
        params=dict(current=current,email=user,revision=rows[user]["revision"])
        assert client.post(api+"delete", data=params).status_code == 405
        assert client.post(api+"delete", data=dict(params,current="wrong"),headers=admin).status_code == 403
        assert accounts.issue_recovery(user, "reset-test")
        assert client.post(api+"delete", data=params,headers=admin).status_code == 200
        assert not accounts.find(user) and not portal.logins.find(token)
        assert not accounts.exchange(user,"reset-test")
        assert accounts.enroll(user, "Different", new_credentials(current))
        # The eight attempts above include reauthentication. Exercise the existing one-minute throttle.
        assert client.post(api+"delete", data=params,headers=admin).status_code == 429
        previous_clock = portal.logins.clock
        portal.logins.clock = lambda: previous_clock()+61
        assert client.post(api+"delete", data=params,headers=admin).status_code == 409
        weak = secrets.token_hex(16)
        assert client.post(api+"password", data=dict(current=current, password=weak, confirm=weak),
                           headers=admin).status_code == 400
        new = secrets.token_hex(3) + "cd2@"
        assert client.post(api+"password", data=dict(current=current,password=new,confirm=new),headers=admin).status_code == 200
        assert client.get(api+"members").status_code == 401


def test_public_restart_notice_is_read_only_and_same_origin(portal):
    from starlette.websockets import WebSocketDisconnect
    with site(portal) as client:
        url = REMOTE.replace("http:", "ws:") + "/ws/server-notice"
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(url, headers={"Origin": HERE}):
                pass
        portal.notice.history = [dict(version=portal.notice.version, date="2026-12-18", ko=["화면"], en=["Screen"])]
        with client.websocket_connect(url + "?updates=1", headers={"Origin": REMOTE}) as home:
            assert home.receive_json()["updates"] == portal.notice.history
        with client.websocket_connect(url, headers={"Origin": REMOTE}) as ws:
            ready = ws.receive_json()
            assert "updates" not in ready
            assert ready["version"] == f"{BASE}.0" and ready["state"] == "ready"
            client.portal.call(portal.notice.begin, "restart")
            change = ws.receive_json()
            assert change["state"] == "restart" and 9000 < change["remaining_ms"] <= 10000
            with client.websocket_connect(url, headers={"Origin": REMOTE}) as late:
                assert late.receive_json()["remaining_ms"] <= change["remaining_ms"]


def test_configured_master_can_administer_from_the_enabled_network_listener(portal):
    owner = "configured@example.test"
    password = secrets.token_hex(10) + "b2!"
    accounts = portal.access.members
    assert accounts.enroll(owner, "Owner", new_credentials(password), master=True)
    credentials = dict(username=owner, password=password)
    api = "/api/v1/host/admin/"
    with site(portal) as net:
        assert net.post("/account/login", data={**credentials, "password": "wrong"}).status_code == 401
        assert net.get(APP).status_code == 401
        assert net.post("/account/login", data=credentials, headers={"Origin": HERE}).status_code == 403
        reply = net.post("/account/login", data=credentials)
        assert reply.status_code == 303 and reply.headers["location"] == APP
        assert "계정 관리" in net.get(APP).text
        session = net.get("/api/v1/host/session").json()
        assert session["master"] and session["monitor"]
        for path in [MONITOR, api+"overview", api+"members", "/account/administration.js"]:
            assert net.get(path).status_code == 200
            assert net.get(path, headers={"Origin": HERE}).status_code == 403
        async def local_replay():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=portal,
                    client=("127.0.0.1", 4001)), base_url=HERE, headers={"Origin": HERE}) as local:
                local.cookies.set(portal.access.cookie, net.cookies.get(portal.access.cookie))
                assert (await local.get(APP)).status_code == 401
        net.portal.call(local_replay)
        same = dict(current=password, password=password, confirm=password)
        headers = {"X-AeroDT-Admin": "1"}
        assert net.post(api+"password", data={**same, "current": "wrong"}, headers=headers).status_code == 403
        assert net.post(api+"password", data=same, headers=headers).status_code == 200
        assert net.get(APP).status_code == 401
        assert net.post("/account/login", data=credentials).status_code == 303
        assert net.post("/account/logout").status_code == 303
        assert net.get(MONITOR).status_code == 401


def test_server_load_history_is_bounded_and_tabs_do_not_inflate_login_counts(tmp_path):
    now=120
    store=BrowserPerformance(tmp_path/"load.sqlite3",clock=lambda:now)
    environment=dict(ip="127.0.0.1",device="PC",kind="member",os="Windows",browser="Edge",enabled=True)
    store.record("first","first",environment)
    store.record("tab","first",environment)
    store.sample_host(10,20,30,1400)
    store.sample_host(15,25,35,1500)
    assert store.host_summary()["history"] == [dict(minute=2,logins=1,cpu=15,memory=25,disk=35,process_bytes=1500)]
    now+=24*3600+1
    assert not store.host_summary()["history"]


def test_remote_developer_can_report_but_never_read_other_clients(portal):
    with site(portal, True) as owner:
        assert owner.get(APP).status_code == 401
        assert owner.post(MONITOR, json=SAMPLE).status_code == 401
        assert '성능' in owner.get('/account/login').text
        sign_in(owner)
        assert owner.get(APP).status_code == 200
        assert owner.get("/api/v1/host/session").json()["monitor"] is True
        # Send the same portal requests from the phone listener in this event loop.
        async def run():
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=portal,
                    client=("192.0.2.38", 4000)), base_url=REMOTE, headers={
                    "Origin": REMOTE, "User-Agent": USER_AGENT, "X-Forwarded-For": "127.0.0.1"}) as remote:
                assert (await remote.post("/account/developer")).status_code == 303
                assert (await remote.get("/api/health")).headers.get("X-AeroDT-Performance") == "report"
                assert not (await remote.get("/api/v1/host/session")).json()["monitor"]
                for path in (MONITOR, APP, APP+".js"):
                    assert (await remote.get(path)).status_code == 403
                assert (await remote.post(MONITOR, json=SAMPLE)).status_code == 204
                assert (await remote.post(MONITOR, json={**SAMPLE, "page": "f"*16, "scene":"fleet"})).status_code == 204
                assert (await remote.post("/account/logout")).status_code == 303
                assert (await remote.post(MONITOR, json=SAMPLE)).status_code == 401
        owner.portal.call(run)
        response = owner.get(MONITOR)
        assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
        records = [r for r in response.json()["connections"] if r["ip"] == "192.0.2.38"]
        assert len(records) == 2 and {r["latest"]["scene"] for r in records} == {"fleet","vdt"}
        row = records[0]
        assert row["device"] == "iPhone" and row["os"].startswith("iOS 18") and row["ended"]
        assert row["latest"]["fps"] == 21.5 and row["latest"]["standalone"]
        report = owner.get(MONITOR, params={"id":row["id"]}).json()
        assert report["samples"][-1]["rtt"] == 54.1
        for secret in (USER_AGENT, SAMPLE["page"], *owner.cookies.values()):
            assert secret not in response.text and secret not in json.dumps(report)
        assert owner.get(MONITOR, headers={"Origin":REMOTE}).status_code == 403
        assert owner.post("/account/logout").status_code == 303
        assert owner.get(MONITOR).status_code == 401


def test_quality_history_is_bounded_and_round_trips_through_the_monitor(portal):
    step = dict(scene="drone", quality="high", duration=728, frames=13, render_width=1734,
                render_height=1234, end_ago_ms=215)
    with site(portal, True) as phone:
        sign_in(phone)
        for steps in ([], [step]*9, "high", [{**step, "url": "private"}], [{**step, "frames": True}],
                      [{**step, "scene": "stream"}], [{**step, "quality": "custom"}],
                      [{**step, "duration": -1}], [{**step, "preset": "other"}]):
            assert phone.post(MONITOR, json={**SAMPLE, "quality_steps": steps}).status_code == 400
        steps = [step, {**step, "scene": "map", "quality": "auto", "preset": "quality", "end_ago_ms": 0}]
        row = {**SAMPLE, "quality_steps": steps, "quality_omitted": 2, "report_error": "network"}
        assert phone.post(MONITOR, json=row).status_code == 204
        visit = phone.get(MONITOR).json()["connections"][0]
        assert visit["latest"]["quality_steps"] == steps
        saved = phone.get(MONITOR, params={"id": visit["id"]}).json()["samples"][-1]
        assert saved["quality_steps"] == steps and saved["quality_omitted"] == 2
        assert saved["report_error"] == "network"


def test_compatible_monitor_advertises_only_bounded_city_texture_measurements(portal):
    with site(portal, True) as phone:
        sign_in(phone)
        for fields in ({"city_codec": "private"}, {"city_codec": []}, {"city_texture_mib": -1},
                       {"city_texture_mib": 32769}, {"city_paced_frames": True}):
            assert phone.post(MONITOR, json={**SAMPLE, **fields}).status_code == 400
        fields = {"city_codec": "astc", "city_texture_mib": 9.5, "city_paced_frames": 18}
        response = phone.post(MONITOR, json={**SAMPLE, **fields})
        assert response.status_code == 204 and response.headers["x-aerodt-city-stats"] == "1"
        result = phone.get(MONITOR).json()["connections"][0]["latest"]
        assert {k: result[k] for k in fields} == fields


def test_longest_frame_is_told_in_numbers_and_one_bare_file_name(portal):
    with site(portal, True) as phone:
        sign_in(phone)
        for fields in ({"long_ms": -1}, {"long_draw": True}, {"long_script": "12"}, {"long_style": 60001},
                       {"long_setup": False}, {"long_gpu": -1}, {"long_weather_age": 5001}, {"gaps100": "1"},
                       {"long_tiles": 1000001}, {"long_file": 3}, {"long_file": []}, {"long_file": "a" * 60 + ".js"},
                       *({"long_file": name} for name in (
                           "/visualization/globe.js", "globe.js?at=126.97", "http://host/globe.js", "..js/x.js", "globe",
                           "globe.js\n", "=globe.js", "globe.js,1", "지도.js", "globe.css", ".js", ""))):
            assert phone.post(MONITOR, json={**SAMPLE, **fields}).status_code == 400, fields
        fields = {"long_ms": 118.4, "long_draw": 41, "long_script": 52.5, "long_style": 12, "long_tiles": 7,
                  "long_file": "three.module.min.js", "long_gpu": 21.2, "long_setup": 5, "long_weather_age": 13, "gaps100": 1}
        response = phone.post(MONITOR, json={**SAMPLE, **fields})
        assert response.status_code == 204 and response.headers["x-aerodt-longest-frame"] == "1"
        assert response.headers["x-aerodt-frame-phases"] == "1"
        result = phone.get(MONITOR).json()["connections"][0]["latest"]
        assert {k: result[k] for k in fields} == fields


def test_sample_is_small_typed_and_not_a_client_chosen_identity(portal):
    with site(portal) as phone:
        sign_in(phone)
        for bad in [{"ip":"1.2.3.4"},{"page":"not a tab"},{"fps":True},{"duration":-1},
                    {"scene":"<tag>"},{"width":1e20},{"version":2},{"standalone":1}]:
            assert phone.post(MONITOR, json={**SAMPLE,**bad}).status_code == 400
        assert phone.post(MONITOR,content=b'{}').status_code == 400
        assert phone.post(MONITOR,content=b' '*4097,headers={"Content-Type":"application/json"}).status_code == 400
        assert phone.post(MONITOR,json=SAMPLE,headers={"Origin":HERE}).status_code == 403
        for invalid in [{"model":{"count":2, "url":"/private"}}, {"terrain":None},
                        {"tile":{"count":1}}, {"city":{"count":2,"ttfb":-1}}]:
            assert phone.post(MONITOR,json={**SAMPLE,"resources":invalid}).status_code == 400
        assert phone.post(MONITOR,json={**SAMPLE,"ground_peak":81,"city_ms":1700,"commands":180,
                          "resources":{"model":{"count":1,"p95":558,"bytes":3000}}}).status_code == 204
        assert phone.post(MONITOR,json=SAMPLE).status_code == 429


def test_can_skip_frame_statistics_and_member_cannot_inspect(portal):
    with site(portal,True) as owner:
        sign_in(owner, {"performance":"off"})
        assert "X-AeroDT-Performance" not in owner.get("/api/health").headers
        assert owner.post(MONITOR,json=SAMPLE).status_code == 403
        assert owner.get(MONITOR).json()["connections"][0]["enabled"] is False
        assert owner.get("/view/frame_probe.js").status_code == 403
        assert owner.get(MONITOR,params={"before":"100"}).status_code == 400
        assert owner.get(MONITOR,params={"id":"f"*16,"before":"nan"}).status_code == 400
        assert owner.get(MONITOR,params={"id":"f"*16,"before":"100.1"}).json()["samples"] == []


def test_native_member_reports_scene_but_cannot_inspect_even_on_the_reviewers_pc(portal):
    secret = secrets.token_urlsafe(24) + "a1!"
    email = "monitor-trial@example.org"
    with site(portal,True) as browser:
        assert browser.post("/account/join",data={"email":email, "name":"Test", "password":secret,
                                                  "confirm":secret}).status_code == 200
        assert browser.post("/account/login",data={"username":email,"password":secret}).status_code == 303
        assert browser.get(APP).status_code == browser.get(MONITOR).status_code == 403
        assert not browser.get("/api/v1/host/session").json()["monitor"]
        assert browser.get("/view/frame_probe.js").status_code == 200
        health=browser.get("/api/health")
        assert health.headers["X-AeroDT-Performance"] == "report"
        assert "X-AeroDT-Monitor" not in health.headers
        assert browser.post(MONITOR,json={**SAMPLE,"scene":"stream"}).status_code == 400
        steps = [{"scene":"vdt", "quality":quality, "duration":2279, "end_ago_ms":age, "frames":49}
                 for quality, age in (("low", 2279), ("high", 0))]
        assert browser.post(MONITOR,json={**SAMPLE,"quality":"high","quality_steps":steps}).status_code == 204
        assert browser.post("/account/logout").status_code == 303
        sign_in(browser)
        response=browser.get(MONITOR)
        assert email not in response.text and secret not in response.text
        assert any(r["kind"]=="member" and r["latest"]["scene"]=="vdt" and r["latest"]["quality_steps"]==steps
                   for r in response.json()["connections"])


def test_history_caps_expiry_and_process_restart(tmp_path):
    now = 0
    path = tmp_path / "visits.sqlite3"
    history = BrowserPerformance(path, clock=lambda: now)
    history.SAMPLES, history.CONNECTIONS = 4, 2
    details = dict(ip="192.0.2.18", kind="developer", device="iPhone",
                   os="iOS", browser="WebKit", enabled=True)
    for page in ["one", "two", "three"]:
        history.record(page, "visit", details)
        now += 1
    for i in range(8):
        history.record("three", "visit", details, {"fps": i})
        now += 1
    assert [r["id"] for r in history.read()["connections"]] == ["three", "two"]
    assert [s["fps"] for s in history.read("three")["samples"]] == [4, 5, 6, 7]
    history = BrowserPerformance(path, clock=lambda: now)
    assert all(r["ended"] == r["seen"] for r in history.read()["connections"])
    now += 24*3600
    history.expire()
    assert not history.read("three")["connections"] and not history.read("three")["samples"]
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("SELECT count(*) FROM samples").fetchone()[0] == 0
        assert db.execute("SELECT count(*) FROM connections").fetchone()[0] == 0


def test_older_windows_are_exclusive_and_only_for_the_requested_page(tmp_path):
    now = 10
    db = BrowserPerformance(tmp_path / "visits.sqlite3", clock=lambda: now)
    details = dict(ip="::1", kind="developer", device="PC", os="Windows", browser="Edge", enabled=True)
    for i in range(122):
        now += 5
        db.record("alpha", "visit", details, {"fps": i})
    db.record("beta", "visit", details, {"fps": 777})
    page = db.read("alpha")
    assert page["older"] and len(page["samples"]) == 120
    previous = db.read("alpha", page["samples"][0]["seen"])
    assert not previous["older"] and [s["fps"] for s in previous["samples"]] == [0, 1]
