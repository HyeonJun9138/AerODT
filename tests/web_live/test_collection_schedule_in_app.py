"""The collector honours the shared schedule, not just its own timer.

The guard is only worth having if the running server actually asks it before
every request, keeps a stop across a restart, and treats "not modified" as the
good answer it is.
"""
import json
import time

import httpx
from fastapi.testclient import TestClient

from communication.external.satellite.celestrak_source import NotModified
from data.ingestion.collection_guard import CollectionGuard
from server.web_dashboard.application import SourceBinding, create_app


def settings(tmp_path, **extra):
    return {"cache_directory": str(tmp_path), "workspace_directory": str(tmp_path),
            "tick_seconds": .02, **extra}


def guard_of(tmp_path):
    return CollectionGuard(tmp_path / "collection/guard.json")


def status_of(client, source_id):
    return next(item for item in client.get("/api/live/snapshot").json()["sources"] if item["id"] == source_id)


def test_a_restart_does_not_buy_another_request(tmp_path):
    """Restarting the server used to ask the provider again straight away. With
    a two hour interval and a debugging session, that is a lot of requests."""
    calls = []

    async def fetch():
        calls.append(time.time())
        return [{"id": "AB", "latitude": 37.5, "longitude": 127.0}]

    for _ in range(3):
        binding = SourceBinding("aircraft_probe", "aircraft_v1", fetch, 3600)
        with TestClient(create_app(settings(tmp_path), sources=[binding])):
            time.sleep(.15)
    assert len(calls) == 1, f"asked {len(calls)} times across three runs"
    assert guard_of(tmp_path).seconds_until_allowed("aircraft_probe") > 3000


def test_an_answer_that_will_not_change_stops_the_source_until_the_operator_looks(tmp_path):
    attempts = []

    async def forbidden():
        attempts.append(1)
        request = httpx.Request("GET", "https://celestrak.org/NORAD/elements/gp.php")
        raise httpx.HTTPStatusError("blocked", request=request, response=httpx.Response(403, request=request))

    binding = SourceBinding("blocked_probe", "celestrak_gp", forbidden, 1)
    with TestClient(create_app(settings(tmp_path), sources=[binding])) as client:
        time.sleep(.4)
        status = status_of(client, "blocked_probe")
        assert status["status"] == "stopped"
        assert "403" in status["message"] and "재연결" in status["message"]
    assert attempts == [1], "one refusal, then it stops asking"
    assert guard_of(tmp_path).stopped("blocked_probe") == "HTTP 403"

    # And it is still stopped in the next run: the process is not the client.
    with TestClient(create_app(settings(tmp_path), sources=[binding])):
        time.sleep(.3)
    assert attempts == [1]


def test_not_modified_is_a_success_and_keeps_what_we_hold(tmp_path):
    answers = []

    async def fetch():
        if answers:
            raise NotModified("Mon, 08 Sep 2026 10:00:00 GMT")
        answers.append(1)
        return [{"id": "AB", "latitude": 37.5, "longitude": 127.0}]

    binding = SourceBinding("conditional_probe", "aircraft_v1", fetch, .05)
    with TestClient(create_app(settings(tmp_path), sources=[binding])) as client:
        time.sleep(.4)
        status = status_of(client, "conditional_probe")
        assert status["status"] == "ready"
        assert status["message"] in ("외부 자료 수신", "공급자 확인: 변경 없음")
        assert status["updated_at"], "the copy we hold keeps its collection time"
    entries = guard_of(tmp_path).journal()
    assert [entry["outcome"] for entry in entries].count("failure") == 0


def test_a_fixture_source_is_not_written_to_the_schedule(tmp_path):
    async def fetch():
        return [{"id": "AB", "latitude": 37.5, "longitude": 127.0}]

    binding = SourceBinding("fixture_probe", "aircraft_v1", fetch, .02, provenance="fixture")
    with TestClient(create_app(settings(tmp_path), sources=[binding])):
        time.sleep(.2)
    path = tmp_path / "collection/guard.json"
    if path.exists():
        assert "fixture_probe" not in json.loads(path.read_text(encoding="utf-8"))["sources"]


# -- CelesTrak's spacing in the running server (ADR 20261120_provider_request_guard)

def celestrak_binding(calls, persist=False):
    from server.web_dashboard.fixture_source import SatelliteFixture
    elements = SatelliteFixture(count=2)

    async def fetch():
        calls.append(time.time())
        return await elements.fetch()

    return SourceBinding("celestrak", "celestrak_gp", fetch, 7200, persist=persist)


def switch_satellites(client, enabled):
    answer = client.put("/api/library/sources", json={"sources": {"satellite": {"enabled": enabled}}})
    assert answer.status_code == 200, answer.text


def wait_for(condition, seconds=4.0):
    deadline = time.time() + seconds
    while time.time() < deadline and not condition():
        time.sleep(.05)
    return condition()


def test_switching_satellites_off_and_on_does_not_ask_celestrak_twice_inside_two_hours(tmp_path):
    """The hole behind the second request: a run that starts with satellites off
    and is then switched on cleared the shared wait, however recently another
    run (or this one before a restart) had asked."""
    calls = []
    with TestClient(create_app(settings(tmp_path), sources=[celestrak_binding(calls)])) as client:
        switch_satellites(client, True)
        assert wait_for(lambda: len(calls) == 1), "switched on, it asks once"
        switch_satellites(client, False)
    with TestClient(create_app(settings(tmp_path), sources=[celestrak_binding(calls)])) as client:
        switch_satellites(client, True)
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "waiting")
        time.sleep(1.2)
        assert "다음 시도까지" in status_of(client, "celestrak")["message"]
    assert len(calls) == 1, f"asked {len(calls)} times"
    assert guard_of(tmp_path).seconds_until_allowed("celestrak") > 7000


def test_a_saved_catalogue_stands_for_the_request_a_lost_schedule_forgot(tmp_path):
    """The schedule was deleted (a cleanup) but the copy it produced was not:
    the copy's own collection time is enough to keep the provider's interval."""
    settings_file = tmp_path / "settings/sources.json"
    settings_file.parent.mkdir(parents=True)
    # follow_view off: the two test orbits are drawn wherever they are, not only over Korea.
    settings_file.write_text(json.dumps({"schema_version": 1, "sources": {
        "satellite": {"enabled": True, "follow_view": False}}}), encoding="utf-8")
    from data.ingestion.source_records import SourceRecords
    import asyncio
    from server.web_dashboard.fixture_source import SatelliteFixture
    payload = asyncio.run(SatelliteFixture(count=2).fetch())
    SourceRecords(tmp_path).register("celestrak", payload, time.time() - 600, format="celestrak_gp", persist=True)
    calls = []
    with TestClient(create_app(settings(tmp_path), sources=[celestrak_binding(calls, persist=True)])) as client:
        assert wait_for(lambda: status_of(client, "celestrak")["status"] in ("waiting", "stale"))
        time.sleep(1.0)
        assert any(entity["kind"] == "satellite" for entity in client.get("/api/live/snapshot").json()["entities"]), \
            "the saved copy is drawn meanwhile"
    assert calls == []
    assert 6000 < guard_of(tmp_path).seconds_until_allowed("celestrak") <= 6600


# -- 재연결: the operator asks a stopped source again from the page (2026-12-19)

def stopped_schedule(tmp_path, hours_ago, source="celestrak"):
    """A schedule as CelesTrak's 403 of 2026-11-26 left it: stopped, satellites switched on in Library."""
    then = time.time() - hours_ago * 3600
    (tmp_path / "collection").mkdir(parents=True, exist_ok=True)
    (tmp_path / "collection/guard.json").write_text(json.dumps({"schema_version": 1, "journal": [], "sources": {source: {
        "stopped_reason": "HTTP 403", "failures": 1, "last_code": 403, "last_attempt": then, "last_failure": then,
        "next_allowed": then + 7200}}}), encoding="utf-8")
    (tmp_path / "settings").mkdir(parents=True, exist_ok=True)
    (tmp_path / "settings/sources.json").write_text(json.dumps({"schema_version": 1, "sources": {
        "satellite": {"enabled": True, "follow_view": False}}}), encoding="utf-8")


def test_reconnect_from_a_browser_tab_clears_the_stop_and_asks_the_provider_once(tmp_path):
    """The stop stood for three weeks because nothing on the page could clear it: a browser's Library requests go
    to that tab's own simulation workspace, whose switch is its own setting, and only the host collects."""
    stopped_schedule(tmp_path, hours_ago=10)
    calls = []
    with TestClient(create_app(settings(tmp_path), sources=[celestrak_binding(calls)])) as client:
        client.get("/")  # the browser's profile, as a page load sets it
        tab = {"X-AeroDT-Workspace": "t0"}
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "stopped")
        assert "재연결" in status_of(client, "celestrak")["message"]
        # What the page had: the tab's own Library switch, off and on. It is written to the tab's workspace and the
        # collector's setting is not touched.
        before = (tmp_path / "settings/sources.json").read_text(encoding="utf-8")
        for enabled in (False, True):
            answer = client.put("/api/library/sources", json={"sources": {"satellite": {"enabled": enabled}}}, headers=tab)
            assert answer.status_code == 200, answer.text
        assert (tmp_path / "settings/sources.json").read_text(encoding="utf-8") == before
        assert calls == [] and guard_of(tmp_path).stopped("celestrak") == "HTTP 403"

        answer = client.post("/api/library/sources/celestrak/retry", json={}, headers=tab)
        assert answer.status_code == 200, answer.text
        assert wait_for(lambda: len(calls) == 1), "asked at once, not at the stopped loop's next look"
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "ready")
        assert guard_of(tmp_path).stopped("celestrak") is None
        # A second press when nothing is stopped asks nothing; by the library source's name it is the same request.
        assert client.post("/api/library/sources/satellite/retry", json={}, headers=tab).status_code == 200
        time.sleep(.3)
        assert client.post("/api/library/sources/nothing/retry", json={}, headers=tab).status_code == 422
    assert len(calls) == 1, f"asked {len(calls)} times"


def test_reconnect_inside_the_providers_interval_waits_instead_of_asking(tmp_path):
    """재연결 says a person has looked. It is not a way to ask CelesTrak twice inside two hours."""
    stopped_schedule(tmp_path, hours_ago=.25)
    calls = []
    with TestClient(create_app(settings(tmp_path), sources=[celestrak_binding(calls)])) as client:
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "stopped")
        assert client.post("/api/library/sources/celestrak/retry", json={}).status_code == 200
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "waiting")
        assert "다음 시도까지" in status_of(client, "celestrak")["message"]
        time.sleep(.3)
    assert calls == []
    assert guard_of(tmp_path).stopped("celestrak") is None
    assert 6000 < guard_of(tmp_path).seconds_until_allowed("celestrak") <= 6300


# -- one address, one request: many people, many processes (2026-12-19)

def satellites_on(folder):
    (folder / "settings").mkdir(parents=True, exist_ok=True)
    (folder / "settings/sources.json").write_text(json.dumps({"schema_version": 1, "sources": {
        "satellite": {"enabled": True, "follow_view": False}}}), encoding="utf-8")


def test_many_people_on_the_server_and_all_of_them_pressing_is_still_one_request(tmp_path):
    """However many browsers are open, only the host asks the provider, and what it got is what each of them is
    shown. Each of them pressing 재연결, more than once, does not ask again either."""
    stopped_schedule(tmp_path, hours_ago=10)
    calls = []
    with TestClient(create_app(settings(tmp_path), sources=[celestrak_binding(calls)])) as client:
        client.get("/")
        tabs = [{"X-AeroDT-Workspace": f"t{index}"} for index in range(3)]

        def shown(tab):
            # A tab's workspace is made on its first request and has the host's sources from its first tick.
            sources = client.get("/api/live/snapshot", headers=tab).json()["sources"]
            return next((item for item in sources if item["id"] == "celestrak"), {"status": "", "updated_at": None})

        assert wait_for(lambda: all(shown(tab)["status"] == "stopped" for tab in tabs), 20)
        for _ in range(3):
            for tab in tabs:
                assert client.post("/api/library/sources/celestrak/retry", json={}, headers=tab).status_code == 200
        assert wait_for(lambda: all(shown(tab)["status"] == "ready" for tab in tabs), 8)
        assert len({shown(tab)["updated_at"] for tab in tabs}) == 1, "one download, shown to everyone"
        time.sleep(.5)
    assert len(calls) == 1, f"asked {len(calls)} times"


def test_a_run_with_a_workspace_of_its_own_asks_celestrak_on_the_computers_one_schedule(tmp_path, monkeypatch):
    """A check server or a second dashboard keeps another workspace and is still the same address. It used to keep
    a schedule of its own as well, so it asked beside the server that was already asking."""
    from server.web_dashboard import application
    from server.web_dashboard.fixture_source import SatelliteFixture
    from server.web_dashboard.library_settings import PROVIDER_SPACING
    asked = []

    class Provider:
        last_modified = ""
        last_transfer = {"bytes": 2_600_000, "wire_bytes": 900_000, "format": "CSV", "records": 2}

        def __init__(self, group="active", validator=None):
            pass

        async def fetch(self):
            asked.append(time.time())
            return await SatelliteFixture(count=2).fetch()

    class Weather:
        def __init__(self, bounds):
            pass

        async def fetch(self):
            raise NotModified("")

    monkeypatch.setenv("AERODT_CELESTRAK", "on")
    monkeypatch.setattr(application, "CelesTrakSource", Provider)
    monkeypatch.setattr(application, "OpenMeteoSource", Weather)
    shared = (tmp_path / "machine/guard.json", tmp_path / "checkout/guard.json")
    monkeypatch.setattr(application, "address_schedule_paths", lambda: shared)

    def run(name):
        folder = tmp_path / name
        satellites_on(folder)
        return TestClient(create_app({"workspace_directory": str(folder), "cache_directory": str(folder / "cache"),
                                      "tick_seconds": .02, "vworld_prefetch_radius_m": 0, "saved_satellites": "",
                                      "opensky_enabled": False}))

    with run("first") as client:
        assert wait_for(lambda: len(asked) == 1, 10)
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "ready")
    with run("second") as client:
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "waiting", 10)
        time.sleep(.5)
    assert len(asked) == 1, f"asked {len(asked)} times from two workspaces"
    for path in shared:
        schedule = CollectionGuard(path, spacing=PROVIDER_SPACING)
        assert schedule.seconds_until_allowed("celestrak") > 7000, "both copies of the computer's schedule hold the claim"
        assert schedule.received_bytes("celestrak") == 2_600_000, "and what the download weighed"
    for name in ("first", "second"):
        own = tmp_path / name / "collection/guard.json"
        assert not own.exists() or "celestrak" not in json.loads(own.read_text(encoding="utf-8"))["sources"]


def test_the_tests_themselves_never_ask_celestrak(tmp_path, monkeypatch):
    """The defaults turn the provider on. An app built without naming its sources, as several tests build it, sent a
    real request on every run whose saved copy was more than two hours old (conftest.py, AERODT_CELESTRAK)."""
    import os
    from server.web_dashboard import application
    assert os.environ.get("AERODT_CELESTRAK") == "off"
    built = []
    monkeypatch.setattr(application, "CelesTrakSource", lambda *args, **kwargs: built.append(1))
    app = create_app({"workspace_directory": str(tmp_path), "cache_directory": str(tmp_path / "cache"),
                      "vworld_prefetch_radius_m": 0, "saved_satellites": ""})
    assert built == [] and app is not None


def test_a_process_that_never_asks_draws_the_satellites_an_earlier_run_saved(tmp_path):
    """AERODT_CELESTRAK=off (conftest.py): a trial beside the server in use shows the satellites of the copy it was given."""
    from data.ingestion.source_records import SourceRecords
    from server.web_dashboard.fixture_source import SatelliteFixture
    import asyncio
    satellites_on(tmp_path)
    given = {"workspace_directory": str(tmp_path), "cache_directory": str(tmp_path / "live_ingestion"),
             "tick_seconds": .02, "vworld_prefetch_radius_m": 0, "saved_satellites": ""}
    with TestClient(create_app(dict(given))) as client:
        assert status_of(client, "celestrak")["status"] == "disabled"
    rows, received = asyncio.run(SatelliteFixture(count=6).fetch()), time.time() - 3 * 3600
    SourceRecords(tmp_path / "live_ingestion").register("celestrak", rows, received, format="celestrak_gp", persist=True)
    with TestClient(create_app(dict(given))) as client:
        said = status_of(client, "celestrak")
        assert said["status"] == "cached" and abs(said["updated_at"] - received) < 1 and "API 요청 중지" in said["message"]
        assert wait_for(lambda: sum(entity["kind"] == "satellite" for entity in
                                    client.get("/api/live/snapshot").json()["entities"]) == 6, 10)
    (tmp_path / "live_ingestion/celestrak.json").write_text("{broken", encoding="utf-8")
    for old in (tmp_path / "live_ingestion/archive").glob("*"):
        old.unlink()
    with TestClient(create_app(dict(given))) as client:
        assert status_of(client, "celestrak")["status"] == "disabled", "a damaged copy never stops a start"


def test_a_process_that_did_not_get_the_slot_draws_from_what_the_other_one_downloaded(tmp_path):
    """Two servers on one computer share the schedule, so one of them downloads each update. The other went on
    drawing its older copy until it won a slot itself, which it might never do."""
    import asyncio
    from data.ingestion.source_records import SourceRecords
    from server.web_dashboard.fixture_source import SatelliteFixture
    satellites_on(tmp_path)
    schedule = CollectionGuard(tmp_path / "collection/guard.json", spacing={"celestrak": 7200})
    assert schedule.claim("celestrak", 7200), "the other process has the slot"
    calls = []

    def satellites(client):
        return [entity for entity in client.get("/api/live/snapshot").json()["entities"] if entity["kind"] == "satellite"]

    with TestClient(create_app(settings(tmp_path), sources=[celestrak_binding(calls, persist=True)])) as client:
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "waiting")
        assert satellites(client) == []
        payload = asyncio.run(SatelliteFixture(count=2).fetch())
        received = time.time()
        SourceRecords(tmp_path).register("celestrak", payload, received, format="celestrak_gp", persist=True)
        schedule.record_success("celestrak", 7200)
        assert wait_for(lambda: status_of(client, "celestrak")["status"] == "ready", 9)
        status = status_of(client, "celestrak")
        assert "다른 실행" in status["message"] and abs(status["updated_at"] - received) < 1
        assert wait_for(lambda: len(satellites(client)) == 2, 4)
    assert calls == [], "nothing was asked of the provider for it"
