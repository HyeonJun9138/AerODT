"""The live stream carries the domain a page shows, and nobody's view stops anything."""
import asyncio
import json
import time
from dataclasses import dataclass

from fastapi.testclient import TestClient

from communication.web.live_presence import (GRACE_SECONDS, LivePresence, SCOPE_KINDS, ScopedWires, parse_scope,
                                             scoped_snapshot)


@dataclass(frozen=True)
class Entity:
    entity_id: str
    kind: str


@dataclass(frozen=True)
class Snapshot:
    sequence: int
    entities: tuple


SNAPSHOT = Snapshot(7, (Entity("a", "aircraft"), Entity("u", "uam"), Entity("s", "satellite"), Entity("b", "bird")))


def test_a_scope_is_one_of_the_dashboard_domains_or_everything():
    assert parse_scope("uam") == "uam" and parse_scope("satellite") == "satellite" and parse_scope("none") == "none"
    assert parse_scope(None) is None and parse_scope("") is None and parse_scope("../uam") is None
    assert SCOPE_KINDS["uam"] == {"uam", "aircraft", "bird", "drone"}, "the kinds domain_catalog.js draws for UAM"
    assert SCOPE_KINDS["satellite"] == {"satellite"}


def test_each_audience_gets_its_own_kinds():
    assert scoped_snapshot(SNAPSHOT, None) is SNAPSHOT
    assert [e.entity_id for e in scoped_snapshot(SNAPSHOT, "uam").entities] == ["a", "u", "b"]
    assert [e.entity_id for e in scoped_snapshot(SNAPSHOT, "satellite").entities] == ["s"]
    assert scoped_snapshot(SNAPSHOT, "none").entities == ()
    assert scoped_snapshot(SNAPSHOT, "uam").sequence == 7, "the rest of the snapshot is untouched"


def test_satellites_are_wanted_only_while_someone_may_watch_them():
    now = [0.0]
    presence = LivePresence(clock=lambda: now[0])
    assert presence.wanted("satellite"), "before any page has said what it shows, tools see everything"
    presence.enter("uam")
    assert not presence.wanted("satellite") and presence.wanted("aircraft")
    presence.enter("satellite")
    assert presence.wanted("satellite")
    presence.leave("satellite")
    now[0] += GRACE_SECONDS - 1
    assert presence.wanted("satellite"), "a page reloading into the same domain keeps it"
    now[0] += 2
    assert not presence.wanted("satellite")
    presence.enter(None)
    assert presence.wanted("satellite"), "an unscoped stream (an older page, a tool) wants everything"
    presence.leave(None)
    presence.leave("uam")
    now[0] += GRACE_SECONDS + 1
    assert presence.scopes() == () and not presence.wanted("uam"), "nobody listening, nothing wanted"
    presence.enter("none")
    assert presence.counts() == {"none": 1} and not presence.wanted("aircraft")


def test_personal_workspaces_do_not_start_orbit_catalogues_for_flights():
    presence = LivePresence(eager=False)
    assert not presence.wanted("satellite")
    assert parse_scope("drone") == "drone"
    assert scoped_snapshot(SNAPSHOT, "drone").entities == ()
    for scope in ("none", "drone", "uam"):
        presence.enter(scope)
        assert not presence.wanted("satellite")
        presence.leave(scope)
    presence.enter("satellite")
    assert presence.wanted("satellite")
    all_domains = LivePresence(eager=False)
    all_domains.enter(None)
    assert all_domains.wanted("satellite")


def test_wires_are_encoded_once_per_snapshot_and_audience():
    encoded = []

    def encode(snapshot, rate):
        encoded.append((len(snapshot.entities), rate))
        return f"{snapshot.sequence}:{len(snapshot.entities)}:{rate}"

    wires = ScopedWires(encode)
    wires.publish(SNAPSHOT, 2.0, {"uam": wires.encode(SNAPSHOT, "uam", 2.0)})
    first = wires.payload("uam")
    assert first == "7:3:2.0" and wires.payload("uam") is first, "the same object until the next publish"
    assert wires.payload("satellite") == "7:1:2.0", "an audience that arrived between ticks is encoded on demand"
    assert wires.payload() == "7:4:2.0"
    assert len(encoded) == 3
    assert wires.payload("satellite") == "7:1:2.0" and len(encoded) == 3, "and kept for that snapshot"
    wires.publish(Snapshot(8, ()), None, {})
    assert wires.payload("uam") == "8:0:None"


def test_identical_scheduled_steps_share_one_wire_until_the_repeat_deadline():
    from digital_twin.contracts.live import Snapshot as WorldSnapshot
    now, encoded = [1.], []

    def encode(snapshot, rate):
        encoded.append(snapshot.sequence)
        return f"{snapshot.sequence}:{len(snapshot.entities)}:{rate}"

    wires = ScopedWires(encode, repeat_seconds={"uam": .5}, clock=lambda: now[0])

    def step(n, *, t=10., name="u", rate=1., epoch=0, sources=()):
        view = WorldSnapshot(1, n, t, (Entity(name, "uam"),), sources, epoch)
        wires.publish(view, rate, {"uam": wires.encode(view, "uam", rate)})
        return wires.payload("uam")

    first = step(1)
    now[0] += .1
    assert step(2) is first and encoded == [1]
    assert wires.payload().startswith("2:"), "unscoped snapshots always carry the latest sequence"
    now[0] = 1.5
    assert step(3).startswith("3:"), "repeats do not extend the deadline"
    assert step(4, t=10.2).startswith("4:")
    assert step(5, t=10.2, rate=0.).startswith("5:")
    assert step(6, t=10.2, rate=0., name="changed").startswith("6:"), "a pilot can move while paused"
    assert step(7, t=10.2, rate=0., name="changed", epoch=1).startswith("7:")
    assert step(8, t=10.2, rate=0., name="changed", epoch=1, sources=("error",)).startswith("8:")
    assert step(9, rate=None).startswith("9:")
    assert step(10, rate=None).startswith("10:"), "leave live traffic on its original cadence"


def test_without_a_satellite_listener_the_catalogue_is_not_propagated():
    from data.ingestion.source_records import SourceRecords
    from digital_twin.live_twin.composition.state_synchronization import LiveSynchronizer
    from user_application.apps.web_dashboard.fixture_source import SatelliteFixture
    store = SourceRecords()
    store.register("fixture_satellites", asyncio.run(SatelliteFixture(now=lambda: 1788858053).fetch()), 1788858053,
                   format="celestrak_gp", provenance="fixture")
    assert LiveSynchronizer(wanted=lambda kind: kind != "satellite").synchronize(store.records(), 1788858054) == ()
    assert len(LiveSynchronizer(wanted=lambda kind: True).synchronize(store.records(), 1788858054)) == 24
    assert len(LiveSynchronizer().synchronize(store.records(), 1788858054)) == 24, "no presence: as before"


def test_a_page_receives_only_the_domain_it_shows(tmp_path):
    from user_application.apps.web_dashboard.application import SourceBinding, create_app
    from user_application.apps.web_dashboard.fixture_source import AircraftFixture, SatelliteFixture
    sources = [SourceBinding("fixture_aircraft", "aircraft_v1", AircraftFixture().fetch, 60, provenance="fixture"),
               SourceBinding("fixture_satellites", "celestrak_gp", SatelliteFixture(count=6).fetch, 7200, provenance="fixture")]
    # Every orbit, not only the sky over the configured area: with six test orbits
    # whether one is over Korea depends on the time of day the test runs.
    settings_file = tmp_path / "settings/sources.json"
    settings_file.parent.mkdir(parents=True, exist_ok=True)
    settings_file.write_text(json.dumps({"schema_version": 1, "sources": {"satellite": {"follow_view": False}}}),
                             encoding="utf-8")
    app = create_app({"cache_directory": str(tmp_path), "workspace_directory": str(tmp_path), "tick_seconds": .05},
                     sources=sources)

    def kinds(socket, until, attempts=200):
        seen = set()
        for _ in range(attempts):
            seen = {entity["kind"] for entity in socket.receive_json()["entities"]}
            if until(seen):
                break
        return seen

    with TestClient(app) as client:
        with client.websocket_connect("/ws/live?scope=satellite") as satellite:
            assert kinds(satellite, lambda seen: "satellite" in seen) == {"satellite"}
            with client.websocket_connect("/ws/live?scope=uam") as uam:
                assert "satellite" not in kinds(uam, lambda seen: "aircraft" in seen)
            with client.websocket_connect("/ws/live?scope=none") as none:
                streamed = none.receive_json()
                assert streamed["entities"] == [] and streamed["sources"], "the clock and the sources only"
            with client.websocket_connect("/ws/live") as everything:
                assert kinds(everything, lambda seen: {"aircraft", "satellite"} <= seen) >= {"aircraft", "satellite"}
        snapshot = client.get("/api/live/snapshot").json()
        assert snapshot["schema_version"] == 1 and "entities" in snapshot
        deadline = time.monotonic() + 5
        while app.state.ingestion.latest("fixture_aircraft") is None and time.monotonic() < deadline:
            time.sleep(.05)
        assert app.state.ingestion.latest("fixture_satellites") is not None, "collection itself never stopped"
