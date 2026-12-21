"""The satellite stream carries what its view needs (ADR 20261120_satellite_view_detail).

With the live catalogue (16,914 objects) the satellite domain was sent ~18 MB
two or three times a second and the whole-Earth view stalled. The twin still
keeps every orbit; these tests pin what one satellite-domain stream receives.
"""
import dataclasses
import json
import time
from types import SimpleNamespace

from fastapi.testclient import TestClient

from communication.web.live_presence import ScopedWires
from communication.web.satellite_detail import GLOBAL_BUDGET, Focus, SatelliteDetail, is_global
from communication.web.wire_snapshot import COMPACT_NUMBERS, COMPACT_TEXT, compact_value, encode_snapshot
from digital_twin.contracts.live import TwinEntity
from user_application.apps.web_dashboard.application import SourceBinding, create_app

GLOBE = {"lamin": -85.0, "lamax": 85.0, "lomin": -180.0, "lomax": 180.0}
KOREA = {"lamin": 33.0, "lamax": 38.6, "lomin": 126.0, "lomax": 130.0}


def satellite(index, match="representative"):
    return SimpleNamespace(entity_id=f"celestrak:{index}", kind="satellite", visual_match=match)


@dataclasses.dataclass(frozen=True)
class Tick:
    sequence: int
    entities: tuple
    epoch: int = 0


def snapshot_of(entities):
    return Tick(1, tuple(entities))


def ids(snapshot):
    return {entity.entity_id for entity in snapshot.entities}


def test_a_view_of_the_whole_earth_or_none_is_global():
    assert is_global(None) and is_global(GLOBE)
    assert is_global({"lamin": -60.0, "lamax": 89.0, "lomin": -180.0, "lomax": 180.0})
    assert not is_global(KOREA)


def test_a_small_catalogue_is_sent_whole():
    detail = SatelliteDetail(lambda: GLOBE, global_budget=10)
    sent, options = detail(snapshot_of(satellite(i) for i in range(8)))
    assert len(sent.entities) == 8
    assert options["detail"] == {"satellite": {"shown": 8, "total": 8, "view": "global"}}
    assert options["compact_kinds"] == ("satellite",)


def test_the_whole_earth_gets_a_fixed_share_and_the_same_one_every_second():
    catalogue = [satellite(i) for i in range(500)]
    detail = SatelliteDetail(lambda: GLOBE, global_budget=100)
    first, options = detail(snapshot_of(catalogue))
    second, _ = detail(snapshot_of(reversed(catalogue)))
    assert len(first.entities) == 100 and ids(first) == ids(second), "nothing flickers"
    assert options["detail"]["satellite"] == {"shown": 100, "total": 500, "view": "global"}


def test_a_regional_view_gets_its_own_larger_budget():
    detail = SatelliteDetail(lambda: KOREA, global_budget=100, regional_budget=300)
    sent, options = detail(snapshot_of(satellite(i) for i in range(500)))
    assert len(sent.entities) == 300 and options["detail"]["satellite"]["view"] == "regional"


def test_what_the_operator_picked_and_the_modelled_ones_are_always_sent():
    focus = Focus()
    catalogue = [satellite(i) for i in range(500)] + [satellite("iss", "exact")]
    detail = SatelliteDetail(lambda: GLOBE, focus, global_budget=50)
    order = sorted(range(500), key=lambda i: detail._order(satellite(i), frozenset()))
    picked = f"celestrak:{order[-1]}"  # the one the hash puts last
    focus.note(picked)
    sent, _ = detail(snapshot_of(catalogue))
    assert picked in ids(sent) and "celestrak:iss" in ids(sent)
    assert len(sent.entities) == 50


def test_a_pick_is_forgotten_after_a_while():
    now = [0.0]
    focus = Focus(clock=lambda: now[0], seconds=60, limit=2)
    focus.note("a")
    focus.note("b")
    focus.note("c")
    assert focus.ids() == {"b", "c"}, "the oldest goes when the list is full"
    now[0] = 61
    assert focus.ids() == frozenset()


def test_other_kinds_pass_untouched():
    other = SimpleNamespace(entity_id="opensky:abc", kind="aircraft", visual_match=None)
    detail = SatelliteDetail(lambda: GLOBE, global_budget=5)
    sent, _ = detail(snapshot_of([other] + [satellite(i) for i in range(50)]))
    assert "opensky:abc" in ids(sent) and len(sent.entities) == 6


# -- the compact record ------------------------------------------------------

def live_satellite():
    return TwinEntity(entity_id="celestrak:59028", name="STARLINK-31206", kind="satellite",
                      position_ecef_m=(5384699.28294561, -2140781.306447831, -3678326.2902470217),
                      velocity_ecef_mps=(4177.299864362924, 4987.9104392526615, 3214.645303233256),
                      latitude_deg=-32.5684227837687, longitude_deg=-21.681159381805415,
                      altitude_m=491552.8524751961, heading_deg=None, state_time=1795104495.6452096,
                      observation_time=None, received_time=1795104425.1344411, orbit_epoch=1795054464.8498788,
                      derivation="gp_propagated", quality="valid", source="celestrak", model_id="sgp4_v1",
                      visual_asset_id="eo_1", provenance="live")


def test_a_compact_satellite_carries_exactly_what_the_browser_packs():
    record = compact_value(vars(live_satellite()))
    assert list(record) == list(COMPACT_TEXT) + [name for name, _ in COMPACT_NUMBERS]
    assert record["position_ecef_m"] == [5384699.3, -2140781.3, -3678326.3]
    assert record["latitude_deg"] == -32.5684228 and record["state_time"] == 1795104495.645
    assert record["heading_deg"] is None and record["discontinuity"] is False


def test_the_satellite_stream_is_compact_and_says_how_much_it_left_out():
    entity = live_satellite()
    snapshot = SimpleNamespace(schema_version=1, sequence=1, state_time=1.0, entities=(entity,), sources=(), epoch=0)
    full = encode_snapshot(snapshot, {})
    compact = encode_snapshot(snapshot, {}, compact_kinds=("satellite",),
                              detail={"satellite": {"shown": 1, "total": 1, "view": "global"}})
    one = len(json.dumps(json.loads(compact)["entities"][0], separators=(",", ":")))
    whole = len(json.dumps(json.loads(full)["entities"][0], separators=(",", ":")))
    assert one < whole * .75, (one, whole)
    decoded = json.loads(compact)
    assert decoded["detail"]["satellite"]["total"] == 1
    assert "battery_pct" not in decoded["entities"][0] and "battery_pct" in json.loads(full)["entities"][0]
    assert "detail" not in json.loads(full), "an unscoped or older wire is unchanged"


# -- once a second, not once a tick -------------------------------------------

def test_the_satellite_wire_is_rebuilt_once_a_second_not_once_a_tick():
    now = [0.0]
    encoded = []

    def encode(snapshot, rate, **options):
        encoded.append(options)
        return f"wire:{len(encoded)}"

    wires = ScopedWires(encode, present={"satellite": SatelliteDetail(lambda: GLOBE)},
                        hold_seconds={"satellite": 1.0}, clock=lambda: now[0])
    tick = Tick(1, ())
    first = wires.encode(tick, "satellite")
    now[0] = .4
    assert wires.encode(Tick(2, ()), "satellite") is first, "the same object, so the stream does not resend it"
    assert wires.encode(tick, "uam") == "wire:2", "other audiences are not held"
    now[0] = 1.01
    assert wires.encode(Tick(3, ()), "satellite") == "wire:3"
    assert encoded[0]["compact_kinds"] == ("satellite",) and encoded[1] == {}
    assert wires.encode(Tick(4, (), epoch=1), "satellite") == "wire:4", "a new clock epoch is never held"


# -- in the running server ------------------------------------------------------

def test_the_server_sends_the_satellite_audience_a_share_and_a_starting_page_nothing(tmp_path):
    from user_application.apps.web_dashboard.fixture_source import SatelliteFixture
    settings_file = tmp_path / "settings/sources.json"
    settings_file.parent.mkdir(parents=True)
    settings_file.write_text(json.dumps({"schema_version": 1, "sources": {"satellite": {"follow_view": False}}}),
                             encoding="utf-8")
    fixture = SatelliteFixture(count=GLOBAL_BUDGET + 500)
    binding = SourceBinding("fixture_satellites", "celestrak_gp", fixture.fetch, 7200, provenance="fixture")
    config = {"cache_directory": str(tmp_path), "workspace_directory": str(tmp_path), "tick_seconds": .05}
    with TestClient(create_app(config, sources=[binding])) as client:
        deadline = time.time() + 20
        while time.time() < deadline:
            whole = client.get("/api/live/snapshot").json()
            if sum(entity["kind"] == "satellite" for entity in whole["entities"]) >= GLOBAL_BUDGET + 400:
                break
            time.sleep(.2)
        assert sum(entity["kind"] == "satellite" for entity in whole["entities"]) >= GLOBAL_BUDGET + 400, \
            "the twin and the unscoped snapshot keep the whole catalogue"
        sky = client.get("/api/live/snapshot?scope=satellite").json()
        assert len(sky["entities"]) == GLOBAL_BUDGET
        assert sky["detail"]["satellite"]["total"] >= GLOBAL_BUDGET + 400
        assert "battery_pct" not in sky["entities"][0]
        start = client.get("/api/live/snapshot?scope=none").json()
        assert start["entities"] == [] and start["sources"], "a page with no domain gets the clock and sources"
        picked = sky["entities"][0]["entity_id"]
        client.get(f"/api/live/trajectory/{picked}")
        assert picked in {entity["entity_id"] for entity in client.get("/api/live/snapshot?scope=satellite").json()["entities"]}
