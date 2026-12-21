"""Browser-facing privacy and enrollment, without real email or an active simulator."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from email import message_from_bytes, policy
import json
import os
from pathlib import Path
import re
import secrets
import smtplib
from unittest.mock import MagicMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest
from starlette.websockets import WebSocketDisconnect

from communication.web.simulation_host.mail import deliver
from user_application.apps.simulation_host.account_letters import recovery, welcome
from communication.web.simulation_host.relay import internal_headers
from data.settings.members import Members
from user_application.apps.simulation_host import access, account_letters, local_gmail
from user_application.apps.simulation_host.desktop import local_portal
from user_application.apps.simulation_host.network_access import preview_address
from user_application.apps.simulation_host.portal import Portal
from user_application.apps.simulation_host.provision import configure
from user_application.apps.simulation_host.sessions import Busy, Logins

LOCAL = "http://127.0.0.1:8767"
SITE = "https://flight.example.test"
EMAIL = "pilot@example.test"


def chosen_password():
    return secrets.token_hex(16) + "a1!"


def site(tmp_path, *, production=False, mail=None, seats=1):
    origin = SITE if production else LOCAL
    password = chosen_password()
    configure(tmp_path, "init", username="captain", password=password, origin=origin,
              development=not production, seats=seats)
    registry = json.loads((tmp_path / "secrets/accounts.json").read_text())
    server = Portal(registry, origin, storage=tmp_path / "store", directory=tmp_path / "private",
                    development=not production, mail=mail)
    client = TestClient(server, base_url=origin, headers={"Origin": origin}, follow_redirects=False)
    return server, client, password


def join(client, password, *, name="김 시험", email=EMAIL.upper(), confirm=None):
    """The member chooses the password while joining (2026-12-16): no mail, no temporary password."""
    return client.post("/account/join", data={"name": name, "email": email, "password": password,
                                              "confirm": password if confirm is None else confirm})


def issue(client):
    """비밀번호 찾기: the one-time proof, read from the developer's mailbox page."""
    reply = client.post("/account/forgot", data={"email": EMAIL})
    assert reply.status_code == 200 and "개발용 메일함" in reply.text
    assert "no-store" in reply.headers["cache-control"]
    return re.search(r"<output>([^<]+)</output>", reply.text).group(1)


def login(client, password, username=EMAIL):
    return client.post("/account/login", data={"username": username, "password": password})


def change(client, password):
    return client.post("/account/password", data={"password": password, "confirm": password})


@pytest.mark.parametrize("portrait_units", [False, True])
def test_mobile_login_cover_fills_the_width_before_and_after_resize(tmp_path, portrait_units):
    """A short first viewport must not turn the Seoul photo into a thumbnail under the logo."""
    playwright = pytest.importorskip("playwright.sync_api")
    with playwright.sync_playwright() as pw:
        engine = next((b for b in (pw.webkit, pw.chromium) if Path(b.executable_path).is_file()), None)
        if not engine:
            pytest.skip("Requires a Playwright WebKit or Chromium browser")
        browser = engine.launch()
        server, client, _ = site(tmp_path)
        server.access.forms.monitor = True
        with client:
            def serve(route):
                response = client.get(route.request.url)
                content = response.content
                if portrait_units and route.request.url.endswith("/account/style.css"):
                    # Reproduce the standalone iPhone capture: layout and media queries
                    # rotate, but vw dimensions still refer to the 466px portrait width
                    # and vh, dvh and svh to its 678px height.
                    content = re.sub(rb"(\d*\.?\d+)vw\b", lambda m: f"{float(m[1])*4.66:g}px".encode(), content)
                    content = re.sub(rb"(\d*\.?\d+)[dsl]?vh\b", lambda m: f"{float(m[1])*6.78:g}px".encode(), content)
                    assert content.count(b"(display-mode:standalone)") == 1
                    content = content.replace(b"(display-mode:standalone)", b" all")
                route.fulfill(status=response.status_code, content_type=response.headers.get("content-type"),
                              body=content)

            page = browser.new_page(is_mobile=True, has_touch=True, viewport={"width": 382, "height": 330})
            page.add_init_script("Object.defineProperty(navigator, 'standalone', {value: true})")
            page.route("**/*", serve)
            page.goto(LOCAL + "/account/login")
            aspect = page.evaluate("""async () => {
                const photo = new Image();
                photo.src = '/account/cover.png';
                await photo.decode();
                return photo.naturalWidth / photo.naturalHeight;
            }""")
            for width, height, stacked in [(382, 330, True), (382, 678, True), (466, 870, True), (669, 869, True),
                                           (867, 669, False), (867, 587, False), (667, 375, False),
                                           (844, 390, False), (390, 844, True)]:
                page.set_viewport_size({"width": width, "height": height})
                # WebKit can return the previous layout's computed style before
                # it has painted the resize. Keep all assertions on the new frame.
                page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
                size = page.evaluate("getComputedStyle(document.body).backgroundSize")
                assert page.evaluate("document.documentElement.scrollWidth") <= width
                # the page itself reaches the window's lower edge; under it only the root's white shows
                assert page.evaluate("document.body.getBoundingClientRect().bottom") >= height
                header = page.locator(".masthead").bounding_box()
                card = page.locator(".access").bounding_box()
                assert header["y"] + header["height"] <= card["y"]
                if stacked:
                    photo_height = float(size.split()[1].removesuffix("px"))
                    assert photo_height * aspect >= width
                    assert card["y"] < photo_height
                else:
                    assert size == "cover"
                    assert card["width"] >= 340
                    assert page.locator("#username").bounding_box()["width"] >= 284
                    assert page.locator(".access nav").bounding_box()["height"] <= 44
                    submit = page.locator(".access .primary").bounding_box()
                    assert submit["y"] + submit["height"] <= height
                    if height >= 587:
                        assert card["y"] + card["height"] <= height
            page.goto(LOCAL + "/account/join")
            assert page.evaluate("document.documentElement.scrollWidth") <= 390
            password = page.locator("#password")
            for value, valid in (("a" * 8 + "1!", True), ("A" * 8 + "1_", True),
                                 ("a" * 7 + "1!", False), ("a" * 10 + "1", False),
                                 ("a" * 10 + "!", False), ("1" * 10 + "!", False)):
                password.fill(value)
                assert password.evaluate("input => input.checkValidity()") == valid
        browser.close()


def test_password_requirements_apply_to_new_passwords_only(tmp_path):
    server, client, _ = site(tmp_path)
    with client:
        assert 'minlength="10"' not in client.get("/account/login").text
        assert 'minlength="10"' in client.get("/account/join").text
        for invalid in ("a" * 7 + "1!", "1" * 11 + "!", "a" * 11 + "!", "a" * 11 + "1",
                        "a" * 10 + " 1", "a" * 10 + "한1", "a" * 7 + "1! ", "a" * 255 + "1!"):
            assert join(client, invalid).status_code == 400
        legacy = secrets.token_hex(12)
        salt = secrets.token_hex(16)
        assert server.access.members.enroll(EMAIL, "Pilot", dict(
            salt=salt, scrypt=access.password_digest(legacy, salt)))
        assert login(client, legacy).status_code == 303


def test_sign_up_with_a_chosen_password_then_reset_requires_mail_and_revokes_previous_session(tmp_path):
    server, client, _ = site(tmp_path)
    with client:
        assert client.get("/").headers["location"] == "/account/login"
        page = client.get("/account/login")
        assert "개발자 버전" in page.text and "회원가입" in page.text and "비밀번호 찾기" in page.text
        # Joining asks for the password itself: a temporary one by mail is for 비밀번호 찾기 only.
        signup = client.get("/account/join").text
        assert re.findall(r'<input[^>]+ name="([^"]+)"', signup) == ["name", "email", "password", "confirm"]
        assert "임시 비밀번호" not in signup and "가입하기" in signup
        old, new = secrets.token_hex(4) + "a1!", secrets.token_hex(3) + "ab2_"
        assert join(client, old, email="not an email").status_code == 400
        assert join(client, old, name=" ").status_code == 400
        assert join(client, old, confirm=old + "x").status_code == 400
        assert join(client, "short").status_code == 400
        assert client.post("/account/join", data={"name": "이름", "email": EMAIL}).status_code == 400
        assert client.post("/account/login", content=b"x" * 4097).status_code == 400
        assert server.access.members.find(EMAIL) is None
        reply = join(client, old)
        assert reply.status_code == 200 and "가입 완료" in reply.text
        assert "<output>" not in reply.text and old not in reply.text and "no-store" in reply.headers["cache-control"]
        member = server.access.members.find(EMAIL)
        assert member["name"] == "김 시험" and member["id"] in server.access.members.seats
        assert old.encode() not in server.access.members.path.read_bytes()
        # Joining does not sign anyone in, and never changes an account that exists.
        assert client.get("/api/v1/host/session").status_code == 401
        assert change(client, secrets.token_urlsafe()).status_code == 401
        assert join(client, chosen_password(), name="기존").status_code == 409
        assert login(client, secrets.token_urlsafe()).status_code == 401
        assert login(client, old).headers["location"] == "/"
        reset = issue(client)
        assert login(client, old).status_code == 303  # mail alone cannot lock out the recipient
        active = client.cookies[server.access.cookie]
        assert login(client, reset).headers["location"] == "/account/password"
        assert login(client, reset).status_code == 401
        assert change(client, "short").status_code == 400
        assert change(client, secrets.token_hex(16)).status_code == 400
        assert change(client, new).status_code == 200
        assert server.logins.find(active) is None
        assert login(client, old).status_code == 401
        assert login(client, new).headers["location"] == "/"
        assert server.access.members.find(EMAIL)["id"] == member["id"]
        assert client.get("/api/v1/host/session").json()["username"] == EMAIL
        assert client.post("/account/logout").status_code == 303
        assert client.get("/api/v1/host/session").status_code == 401


def test_hosted_login_cannot_return_application_data_or_an_unscoped_socket(tmp_path):
    server, client, _ = site(tmp_path)
    denied = ("/api/assets", "/models/test.glb", "/static/app.js", "/api/health", "/visualization/globe.js",
              "/static/models/vehicle.gltf", "/openapi.json", "/data/workspace/settings/identity/accounts.sqlite3",
              "/api/simulation/runs", "/api/v1/drone/urban/models/test.onnx", "/api/simulation/scenario",
              "/api/v1/host/flight-log?run=someone-else", "/api/v1/host/flight-log/previous")
    with client:
        for path in denied:
            assert client.get(path).status_code == 401
        assert client.post("/account/developer", headers={"origin": SITE}).status_code == 403
        assert client.post("/account/developer", headers={"sec-fetch-site": "cross-site"}).status_code == 403
        assert client.get("/account/login", headers={"host": "untrusted.test"}).status_code == 403
        assert client.post("/account/developer").status_code == 303
        assert "canvas" in client.get("/").text
        token = client.cookies[server.access.cookie]
        identity = server.logins.find(token)
        assert identity.operator != "local"
        for path in denied:
            assert client.get(path).status_code == 404
        assert client.post("/api/v1/runtime/workspace", headers={"X-AeroDT-Workspace": "invalid"}).status_code == 400
        assert client.delete("/api/v1/runtime/workspace", headers={"X-AeroDT-Workspace": "t0"}).status_code == 403
        for path in ("/ws/live", "/api/v1/drone/flight", "/ws/display?slot=invented"):
            with pytest.raises(WebSocketDisconnect), client.websocket_connect(path, headers={"Origin": LOCAL}):
                pytest.fail("Only this login's active display handle should reach the renderer")
        assert client.post("/account/logout").status_code == 303
        assert identity.revoked.is_set() and server.logins.find(token) is None


def test_production_requires_mail_and_never_presents_a_developer_shortcut(tmp_path):
    server, client, password = site(tmp_path, production=True)
    # Exercise a failed upstream on every OS. Windows has no asyncio Unix transport.
    def unavailable(request):
        raise httpx.ConnectError("worker offline", request=request)

    relay = server.relays[server.logins.accounts["captain"]["id"]]
    asyncio.run(relay.close())
    relay.client = httpx.AsyncClient(base_url="http://worker", transport=httpx.MockTransport(unavailable))
    with client:
        assert "개발자 버전" not in client.get("/account/login").text
        assert client.post("/account/developer").status_code == 403
        assert client.post("/account/forgot", data={"email": EMAIL}).status_code == 503
        # Joining needs no mail: the member's own password is set there and then.
        chosen = chosen_password()
        assert join(client, chosen).status_code == 200 and server.access.members.find(EMAIL) is not None
        assert join(client, chosen_password(), email="second@example.test").status_code == 409  # one seat
        response = login(client, password, "captain")
        header = response.headers.get_list("set-cookie")[0].lower()
        assert response.status_code == 303 and "__host-" in header and "httponly" in header
        assert "secure" in header and "samesite=strict" in header
        assert client.get("/api/v1/host/session").json()["username"] == "captain"
        assert client.get("/static/app.js").status_code == 404
        assert client.get("/api/v1/runtime").status_code == 503
    with pytest.raises(ValueError):
        Portal({}, SITE, storage=tmp_path, development=True)


def test_production_sends_one_use_proof_not_current_password(monkeypatch, tmp_path):
    sent = []
    monkeypatch.setattr(access, "deliver", lambda mail, message: sent.append(message))
    server, client, _ = site(tmp_path, production=True, mail={"sender": "support@example.test"})
    with client:
        password = chosen_password()
        reply = join(client, password, name="Pilot", email=EMAIL)
        assert reply.status_code == 200 and len(sent) == 1
        greeting = sent[0]
        assert greeting["To"] == EMAIL and greeting["Reply-To"] == "support@example.test"
        for subtype in ("plain", "html"):
            content = greeting.get_body(preferencelist=(subtype,)).get_content()
            assert "Pilot님" in content and "Welcome to AeroDT" in content
            assert "ID" in content and EMAIL in content and "PW" in content
            assert password not in content and "support@example.test" in content
        assert join(client, password, name="Duplicate").status_code == 409 and len(sent) == 1
        assert password not in reply.text and "<output>" not in reply.text
        assert login(client, password).headers["location"] == "/"
        unknown = client.post("/account/forgot", data={"email": "unknown@example.test"})
        reply = client.post("/account/forgot", data={"email": EMAIL})
        assert unknown.text == reply.text and unknown.status_code == reply.status_code
        # What recovery mails is a one-use proof: the password itself is kept only as a verifier and cannot be sent.
        assert len(sent) == 2 and sent[1]["To"] == EMAIL
        plain = sent[1].get_body(preferencelist=("plain",)).get_content()
        assert "10자 이상" in plain and "10 characters" in plain
        code = re.search(r"^PW +([A-Za-z0-9_-]+)$", plain, re.M).group(1)
        assert "Pilot님" in plain and code != password and password not in plain
        assert code not in reply.text and password not in reply.text
        assert login(client, code).headers["location"] == "/account/password"
        assert server.access.cookie not in client.cookies
        assert client.get("/api/v1/host/session").status_code == 401
        assert client.get("/").headers["location"] == "/account/password"
        assert client.get("/account").headers["location"] == "/account/password"
        page = client.get("/account/password")
        assert page.status_code == 200 and "새 비밀번호 설정" in page.text
        assert 'autocomplete="new-password"' in page.text
        assert change(client, chosen_password()).status_code == 200
        assert client.get("/account/password").headers["location"] == "/account/login"
        assert server.access.members.find(EMAIL) is not None


def test_expired_consumed_and_parallel_proofs(tmp_path):
    now = [1000]
    members = Members(tmp_path / "users.db", ["only"], clock=lambda: now[0])
    assert members.issue(EMAIL, "Pilot", "code", reset=False)
    now[0] += 900
    assert not members.exchange(EMAIL, "code")
    assert members.issue(EMAIL, "Pilot", "second", reset=False)
    proof = members.exchange(EMAIL, "second")
    now[0] += 600
    assert members.complete(proof, {}) is None
    assert members.issue(EMAIL, "Pilot", "third", reset=False)
    with ThreadPoolExecutor(max_workers=4) as pool:
        tickets = list(pool.map(lambda _: members.exchange(EMAIL, "third"), range(4)))
    assert sum(bool(t) for t in tickets) == 1
    verifier = dict(salt="salt", scrypt="test")
    ticket = next(t for t in tickets if t)
    assert members.complete(ticket, verifier) == EMAIL
    assert members.complete(ticket, verifier) is None
    assert members.issue("second@example.test", "New", "another", reset=False)
    with pytest.raises(OverflowError):
        members.complete(members.exchange("second@example.test", "another"), verifier)
    assert members.find(EMAIL)["id"] == "only" and members.find("second@example.test") is None


def test_enrollment_with_a_chosen_password_is_one_step_and_keeps_the_seats(tmp_path):
    members = Members(tmp_path / "users.db", ["a", "b"])
    verifier = dict(salt="salt", scrypt="chosen")
    # Several presses of 가입하기 at once make one member.
    with ThreadPoolExecutor(max_workers=4) as pool:
        made = list(pool.map(lambda _: members.enroll(EMAIL, "Pilot", verifier), range(4)))
    assert sum(made) == 1
    first = members.find(EMAIL)
    assert first["name"] == "Pilot" and first["id"] in ("a", "b") and first["scrypt"] == "chosen"
    # Joining never changes an account that exists, and a recovery on its way for a new address is void.
    assert members.enroll(EMAIL, "Other", dict(salt="s", scrypt="other")) is False
    assert members.find(EMAIL)["scrypt"] == "chosen"
    assert members.issue("second@example.test", "New", "code", reset=False)
    assert members.enroll("second@example.test", "New", verifier)
    assert not members.exchange("second@example.test", "code")
    with pytest.raises(OverflowError):
        members.enroll("third@example.test", "Late", verifier)
    assert members.find("third@example.test") is None
    # Recovery by mail still works for a member who joined this way, and keeps the seat.
    assert members.issue(EMAIL, "", "reset", reset=True)
    assert members.complete(members.exchange(EMAIL, "reset"), dict(salt="n", scrypt="new")) == EMAIL
    assert members.find(EMAIL)["scrypt"] == "new" and members.find(EMAIL)["id"] == first["id"]
    # A local portal has no fixed seats: every member gets one of their own.
    local = Members(tmp_path / "local.db", None)
    assert local.enroll(EMAIL, "Pilot", verifier) and local.find(EMAIL)["id"].startswith("w")


def test_visits_get_separate_handles_and_expire():
    async def check():
        now = [0]
        registry = Logins({}, lifetime=60, clock=lambda: now[0])
        profile = secrets.token_hex(24)
        first = registry.open("one", "a", profile, None)
        second = registry.open("two", "b", profile, None)
        one, two = registry.find(first), registry.find(second)
        a, b = one.bind("t0"), two.bind("t0")
        assert a != b and a not in two.slots and b not in one.slots
        assert one.bind("t0") == a
        assert internal_headers(one, "t0")["cookie"] != internal_headers(two, "t0")["cookie"]
        assert one.visit != two.visit
        for _ in range(8):
            registry.throttle("one")
        with pytest.raises(Busy):
            registry.throttle("one")
        now[0] = 60
        registry.throttle("one")
        assert registry.find(first) is None and one.revoked.is_set()
        registry.close()

    asyncio.run(check())


def test_phone_address_is_explicit_and_never_changes_the_internal_listener(tmp_path):
    assert preview_address(tmp_path, 8766) is None
    path = tmp_path / "data/workspace/settings/network_access.json"
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps(dict(enabled=True, port=8766, address="192.0.2.11")))
    assert preview_address(tmp_path, 8766) == "192.0.2.11"
    assert preview_address(tmp_path, 8767) is None
    assert preview_address(tmp_path, 8766, local_only=True) is None
    for address in ("127.0.0.1", "0.0.0.0", "::", "localhost", "224.0.0.1"):
        with pytest.raises(ValueError):
            preview_address(tmp_path, 8766, address=address)


def test_desktop_preview_preserves_primary_login_on_the_same_browser(tmp_path):
    def portal(port):
        app = FastAPI()
        app.state.simulation_workspaces = object()

        @app.get("/")
        def home():
            return {"port": port}

        return local_portal(app, tmp_path, port)

    main, preview = portal(8766), portal(18788)
    assert main.access.cookie != preview.access.cookie and main.access.change != preview.access.change
    def browser(server):
        return TestClient(server, base_url=server.origin, client=("127.0.0.1", 3427),
                          headers={"Origin": server.origin}, follow_redirects=False)

    with browser(main) as a, browser(preview) as b:
        for client, server in ((a, main), (b, preview)):
            if client is b:
                b.cookies.update(a.cookies)
            result = client.post("/account/developer")
            assert result.status_code == 303 and server.access.cookie in client.cookies
        a.cookies.update(b.cookies)
        assert a.get("/").json() == {"port": 8766}
        assert b.get("/").json() == {"port": 18788}


def test_network_uses_the_shared_login_and_native_developer_entry(tmp_path):
    app = FastAPI()
    app.state.simulation_workspaces = object()

    @app.get("/static/test.glb")
    def private_file():
        return {"internal": True}

    @app.get("/")
    def page():
        return {"mode": "native"}

    @app.get("/export")
    def export():
        from fastapi.responses import Response
        return Response("not-public", headers={"Content-Disposition": "attachment; filename=test.db"})

    portal = local_portal(app, tmp_path, 8766)
    phone = "http://192.0.2.11:8766"
    other = "http://192.0.2.12:8766"
    portal.network_listener = ("192.0.2.11", 8766)
    with TestClient(portal, base_url=phone, headers={"Origin": phone},
                    client=("192.0.2.12", 3425), follow_redirects=False) as client:
        assert client.get("/").headers["location"] == "/account/login"
        page = client.get("/account/login").text
        assert all(s in page for s in ("개발자 버전", "회원가입", "비밀번호 찾기"))
        assert client.get("/static/test.glb").status_code == 401
        assert client.post("/account/developer").status_code == 303
        assert client.get("/").json() == {"mode": "native"}
        assert client.get("/api/v1/host/session").json()["slots"] == []
        assert client.get("/export").status_code == 404
        assert client.get("/static/test.glb").status_code == 404
        assert client.get("/static/test.glb", headers={"referer": phone + "/"}).status_code == 200
        assert client.get("/static/test.glb", headers={"referer": phone + "/",
                                                      "sec-fetch-mode": "navigate"}).status_code == 404
        assert client.get("/", headers={"host": "127.0.0.1:8766"}).status_code == 403
        assert client.get(other+"/", headers={"origin": other}).status_code == 403
        assert client.get("/api/v1/host/session", headers={"origin": other}).status_code == 403
        assert client.post("/account/logout").status_code == 303
        assert client.get("/api/v1/host/session").status_code == 401
        assert client.get("/").status_code == 303
        chosen = chosen_password()
        assert join(client, chosen).status_code == 200
        assert portal.access.members.find(EMAIL) is not None
        assert login(client, chosen).headers["location"] == "/"
        assert client.get("/").json() == {"mode": "native"}
        assert client.get("/export").status_code == 404
        assert client.get("/static/test.glb").status_code == 404
        assert client.get("/static/test.glb", headers={"referer": phone + "/"}).status_code == 200
        assert client.get("/account/monitor").status_code == 403
        assert client.get("/api/v1/host/admin/members").status_code == 403
        assert client.get("/view/player.js").status_code == 404
        assert client.post("/account/logout").status_code == 303
        proof = issue(client)
        assert login(client, proof).headers["location"] == "/account/password"
        assert change(client, chosen_password()).status_code == 200


def test_native_members_reuse_own_workspace_without_sharing_a_browser_profile(tmp_path, monkeypatch):
    from fastapi import Request, Response, WebSocket
    from communication.web.simulation_workspace import PROFILE
    from unittest.mock import AsyncMock

    monkeypatch.delenv("AERODT_MAIL_FILE", raising=False)
    app = FastAPI()
    app.state.simulation_workspaces = MagicMock(release=AsyncMock(return_value="released"))
    profiles = []

    @app.get("/api/health")
    def health(request: Request):
        profiles.append(request.cookies[PROFILE])
        return Response(headers={"X-AeroDT-Workspace": request.headers["X-AeroDT-Workspace"]})

    @app.websocket("/ws/live")
    async def live(socket: WebSocket):
        profiles.append(socket.cookies[PROFILE])
        await socket.accept()
        await socket.send_json({"ok": True})

    server = local_portal(app, tmp_path, 8767)
    with TestClient(server, base_url=LOCAL, headers={"Origin": LOCAL}, client=("127.0.0.1", 3427),
                    follow_redirects=False) as client:
        password = chosen_password()
        for email in [EMAIL, "next@example.test"]:
            assert join(client, password, email=email).status_code == 200
        for email in [EMAIL, "next@example.test", EMAIL]:
            assert login(client, password, email).status_code == 303
            session = server.logins.find(client.cookies[server.access.cookie])
            assert not session.master and session.operator != "local"
            health = client.get("/api/health", headers={"X-AeroDT-Workspace":"t0"})
            assert health.headers["x-aerodt-member"] == "native"
            assert "x-aerodt-developer" not in health.headers and "x-aerodt-monitor" not in health.headers
            assert profiles[-1] != client.cookies[PROFILE]
            assert internal_headers(session)["cookie"] == f"{PROFILE}={profiles[-1]}"
            assert list(session.slots.values()) == ["t0"]
            with client.websocket_connect("ws://127.0.0.1:8767/ws/live?adt_workspace=t0") as socket:
                assert socket.receive_json()["ok"]
            assert profiles[-1] == profiles[-2]
            assert client.post("/account/logout").status_code == 303
            assert session.revoked.is_set()
        assert profiles[0] != profiles[2] and profiles[0] == profiles[4]


def test_same_membership_and_password_revocation_across_two_addresses(tmp_path):
    async def exercise():
        app = FastAPI()
        app.state.simulation_workspaces = object()
        portal = local_portal(app, tmp_path, 8766)
        portal.network_listener = ("192.0.2.11", 8766)

        def browser(url, ip):
            transport = httpx.ASGITransport(app=portal, client=(ip, 49000))
            return httpx.AsyncClient(base_url=url, headers={"Origin": url}, transport=transport)

        async def authenticate(c, secret):
            return await c.post("/account/login", data={"username": EMAIL, "password": secret})

        async def change_to(c, reply, value):
            proof = re.search(r"<output>([^<]+)</output>", reply.text).group(1)
            assert (await authenticate(c, proof)).headers["location"] == "/account/password"
            r = await c.post("/account/password", data={"password": value, "confirm": value})
            assert r.status_code == 200

        old, new = chosen_password(), chosen_password()
        async with browser("http://127.0.0.1:8766", "127.0.0.1") as pc, \
                browser("http://192.0.2.11:8766", "192.0.2.12") as phone:
            assert (await pc.get("/account/login")).content == (await phone.get("/account/login")).content
            joined = await pc.post("/account/join", data={"email": EMAIL, "name": "Pilot", "password": old, "confirm": old})
            assert joined.status_code == 200 and "가입 완료" in joined.text
            for client in (pc, phone):
                assert (await authenticate(client, old)).status_code == 303
                assert (await client.get("/api/v1/host/session")).json()["username"] == EMAIL
            assert pc.cookies[portal.access.cookie] != phone.cookies[portal.access.cookie]
            await change_to(phone, await phone.post("/account/forgot", data={"email": EMAIL}), new)
            assert (await pc.get("/api/v1/host/session")).status_code == 401
            assert (await authenticate(pc, old)).status_code == 401
            assert (await authenticate(pc, new)).status_code == 303
        await portal.shutdown()
        assert len(list((tmp_path / "data/workspace/settings/identity").glob("*.sqlite3"))) == 1

    asyncio.run(exercise())


@pytest.mark.parametrize("protocol", ["ssl", "starttls"])
def test_smtp_uses_tls_before_credentials_and_a_private_message(monkeypatch, protocol):
    steps = []

    class Mail:
        def __init__(self, host, port, **kwargs):
            if protocol == "ssl":
                assert kwargs["context"].check_hostname
                steps.append("tls")

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def starttls(self, context):
            assert context.check_hostname
            steps.append("tls")

        def login(self, name, password):
            assert name == "mailer" and password
            steps.append("auth")

        def send_message(self, message):
            assert message["To"] == EMAIL and "proof" in message.get_body(("plain",)).get_content()
            steps.append("sent")

    monkeypatch.setattr("smtplib.SMTP_SSL" if protocol == "ssl" else "smtplib.SMTP", Mail)
    settings = dict(host="mail.example.test", port=465, username="mailer", password=secrets.token_urlsafe(),
                    sender="sender@example.test", tls=protocol)
    message = recovery(settings["sender"], EMAIL, "Pilot", "proof")
    deliver(settings, message)
    assert steps == ["tls", "auth", "sent"]
    with pytest.raises(ValueError):
        deliver({**settings, "tls": "disabled"}, message)


def test_gmail_setup_rejects_invalid_input_and_preserves_previous_file_on_login_error(tmp_path, monkeypatch):
    path = local_gmail.settings_path(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_bytes(b"prior")
    session = MagicMock(side_effect=smtplib.SMTPAuthenticationError(535, b"invalid"))
    monkeypatch.setattr(local_gmail, "authenticated_smtp", session)
    with pytest.raises(ValueError):
        local_gmail.connect_and_save(path, EMAIL, "123456")
    session.assert_not_called()
    with pytest.raises(smtplib.SMTPAuthenticationError):
        local_gmail.connect_and_save(path, EMAIL, secrets.token_hex(8))
    assert path.read_bytes() == b"prior"


@pytest.mark.skipif(os.name != "nt", reason="Requires Windows current-user DPAPI")
def test_windows_gmail_auth_only_and_recovery_without_preview(tmp_path, monkeypatch):
    monkeypatch.delenv("AERODT_MAIL_FILE", raising=False)
    smtp = MagicMock()
    monkeypatch.setattr(smtplib, "SMTP", smtp)
    app = FastAPI()
    app.state.simulation_workspaces = object()
    portal = local_portal(app, tmp_path, 8767)
    path = local_gmail.settings_path(tmp_path)
    key = secrets.token_hex(8)
    assert local_gmail.read_gmail(path) is None
    with TestClient(portal, base_url=LOCAL, headers={"Origin": LOCAL}, client=("127.0.0.1", 3427),
                    follow_redirects=False) as client:
        assert join(client, chosen_password()).status_code == 200
        smtp.assert_not_called()
        local_gmail.connect_and_save(path, "sender@example.org", " ".join(key[i:i+4] for i in range(0, 16, 4)))
        smtp.assert_called_once_with("smtp.gmail.com", 587, timeout=12)
        smtp.return_value.starttls.assert_called_once()
        smtp.return_value.login.assert_called_once_with("sender@example.org", key)
        smtp.return_value.send_message.assert_not_called()
        assert key.encode() not in path.read_bytes() and b"sender@example.org" not in path.read_bytes()
        reply = client.post("/account/forgot", data={"email": EMAIL})
        assert reply.status_code == 200 and "<output>" not in reply.text and key not in reply.text
        message = smtp.return_value.send_message.call_args.args[0]
        assert str(message["To"]) == EMAIL
        assert message["From"].addresses[0].addr_spec == "sender@example.org"
        assert message["From"].addresses[0].display_name == "AeroDT"
        assert key not in message.get_body(("plain",)).get_content()
        path.write_bytes(b"unreadable")
        failed = client.post("/account/forgot", data={"email": EMAIL})
        assert failed.status_code == 503 and "<output>" not in failed.text
        assert smtp.return_value.send_message.call_count == 1

def _check_alternatives(message, *, inline=False):
    # Check the transmitted structure and each reference after SMTP folding.
    parsed = message_from_bytes(message.as_bytes(policy=policy.SMTP), policy=policy.default)
    assert parsed["Date"].datetime.tzinfo and parsed["Message-ID"]
    assert parsed.get_content_type() == "multipart/alternative"
    assert not list(parsed.iter_attachments())
    for part in parsed.walk():
        assert not part.defects and not part.get_filename() and not part.is_attachment()
    html = parsed.get_body(("html",)).get_content()
    assert "data:image" not in html and "display:none" not in html
    types = [part.get_content_type() for part in parsed.walk()]
    if inline:
        assert types == ["multipart/alternative", "text/plain", "multipart/related",
                         "text/html", "image/jpeg", "image/jpeg"]
        related = parsed.get_body(("related",))
        assert related.get_param("type") == "text/html"
        body, top, bottom = related.iter_parts()
        assert body is parsed.get_body(("html",))
        refs = re.findall(r'<img src="cid:([^"]+)"', html)
        assert len(set(refs)) == 2 and html.count("<img") == 2
        assert html.count('alt=""') == 2
        for part, ref, file in zip((top, bottom), refs, ("mail_header.jpg", "mail_footer.jpg"), strict=True):
            assert part["Content-ID"] == f"<{ref}>"
            assert part.get_content_disposition() == "inline"
            assert part.get_payload(decode=True) == (account_letters.PAGES / file).read_bytes()
    else:
        assert types == ["multipart/alternative", "text/plain", "text/html"]
        assert "cid:" not in html and not any(part["Content-ID"] for part in parsed.walk())
    return parsed.get_body(("plain",)).get_content(), html


def test_bilingual_messages_embed_both_banners_and_escape_dynamic_fields(monkeypatch):
    monkeypatch.delenv("AERODT_MAIL_IMAGE_BASE_URL", raising=False)
    recipient = "kim+test@example.org"
    name = 'A & <img src="bad">'
    for message in (welcome(EMAIL, recipient, name, support="help@example.org"),
                    recovery(EMAIL, recipient, name, "example_One-Time", support="help@example.org")):
        assert message["Reply-To"] == "help@example.org"
        plain, html = _check_alternatives(message, inline=True)
        assert name not in html and "&lt;img" in html and name in plain
        assert "mailto:help@example.org" in html and "help@example.org" in plain
        assert "계정 문의" in html and "Account support" in html
        assert recipient in plain and recipient in html
        assert "AeroDT" in html and "http://" not in html and "https://" not in html
    for content in (plain, html):
        assert "example_One-Time" in content and "15분" in content and "15 minutes" in content


def test_missing_mail_photo_keeps_account_instructions_without_broken_references(monkeypatch, tmp_path):
    monkeypatch.delenv("AERODT_MAIL_IMAGE_BASE_URL", raising=False)
    for asset in ("account_mail.html", "mail_header.jpg"):
        (tmp_path / asset).write_bytes((account_letters.PAGES / asset).read_bytes())
    monkeypatch.setattr(account_letters, "PAGES", tmp_path)
    plain, html = _check_alternatives(recovery(EMAIL, EMAIL, "Test", "example_code"))
    assert "example_code" in plain and "example_code" in html
    assert "<img" not in html and "AeroDT" in html


def test_optional_mail_images_use_only_static_https_urls(monkeypatch):
    base = "https://assets.example.org/aerodt/mail"
    monkeypatch.setenv("AERODT_MAIL_IMAGE_BASE_URL", base + "/")
    for message in (welcome(EMAIL, EMAIL, "Test"), recovery(EMAIL, EMAIL, "Test", "sample_code")):
        _, html = _check_alternatives(message)
        assert re.findall(r'<img src="([^"]+)"', html) == [
            base + "/mail_header.jpg", base + "/mail_footer.jpg"]
    for invalid in ("http://example.org", "https://localhost", "https://127.0.0.1",
                    "https://user:pw@example.org", base + "?q=1", base + "#top",
                    base + '/" onerror="bad', "https://[", base + "/../admin"):
        monkeypatch.setenv("AERODT_MAIL_IMAGE_BASE_URL", invalid)
        _, html = _check_alternatives(welcome(EMAIL, EMAIL, "Test"))
        assert "<img" not in html and "AeroDT" in html


def test_initial_welcome_resend_refers_to_the_original_code_without_issuing_another(monkeypatch):
    monkeypatch.delenv("AERODT_MAIL_IMAGE_BASE_URL", raising=False)
    first = welcome(EMAIL, "pilot@example.org", "Test", initial=True)
    second = welcome(EMAIL, "pilot@example.org", "Test", initial=True)
    assert first["Message-ID"] != second["Message-ID"]
    first_ids = {p["Content-ID"] for p in first.walk() if p["Content-ID"]}
    assert len(first_ids) == 2 and first_ids.isdisjoint(p["Content-ID"] for p in second.walk())
    for text in _check_alternatives(first, inline=True):
        assert "앞서 안내받은 일회용 비밀번호" in text and "비밀번호 찾기" in text
        assert "가입할 때 설정한" not in text and "15분" not in text


def test_welcome_failure_does_not_revoke_registration_or_retry_duplicate(tmp_path, monkeypatch):
    failed = MagicMock(side_effect=smtplib.SMTPException("Unavailable"))
    monkeypatch.setattr(access, "deliver", failed)
    _, client, _ = site(tmp_path, production=True, mail={"sender": "support@example.test"})
    with client:
        password = chosen_password()
        assert join(client, password).status_code == 200
        assert join(client, password).status_code == 409
        failed.assert_called_once()
        assert login(client, password).status_code == 303
        assert client.post("/account/forgot", data={"email": EMAIL}).status_code == 503

