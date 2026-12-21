"""V-World precise 3D prefetch around vertiports: what it saves, in what order,
and that it never gets in the way of a browser."""
import asyncio
import gzip
import json
import math
import threading

import httpx

from communication.external.vworld import VWorldClient, _tile_record_key
from communication.external.vworld_prefetch import RELAY, VWorldPrefetch, region_distance_m
from data.ingestion.vworld_tiles import VWorldTileRecords

SEOUL = (126.98, 37.56)


def test_dashboard_prepares_places_from_both_flight_choosers(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from data.simulation.vertiport_records import VertiportRecords
    from user_application.apps.web_dashboard.application import ROOT, create_app
    from user_application.drone_mission.places import place_summaries

    captured, ready = [], threading.Event()

    async def record(self, places):
        captured.extend(places)
        ready.set()
        return self.status

    monkeypatch.setattr(VWorldPrefetch, 'run', record)
    fields = place_summaries(ROOT / 'data/simulation/drone')
    ports = [dict(latitude=37.5, longitude=127.0), fields[0]]
    app = create_app({'workspace_directory': str(tmp_path), 'vworld_prefetch_delay_s': 0,
                      'saved_satellites': ''}, sources=())
    monkeypatch.setattr(VertiportRecords, 'list', lambda _: ports)
    with TestClient(app):
        assert ready.wait(5)
    assert len(set(captured)) == len(captured)
    assert set(captured) == {(r['longitude'], r['latitude']) for r in [*ports, *fields]}


def test_background_work_also_yields_to_live_imagery():
    client = VWorldClient(None, '', public_tiles_only=True)
    client._imagery_pending[('Satellite', 16, 1, 2)] = object()
    assert client.live_tile_requests() == 1


def test_mobile_warmup_uses_only_nearby_facades_after_the_main_pass():
    class LocalOnly(FakeClient):
        async def prefetch_tile3d(self, path, *, texture, codec, local_only=False):
            self.saved.append((path, codec, local_only))
            return 'fetched'

    client = LocalOnly({"vworld_3d_facility.json": {"root": {"children": [
        mesh("Seoul/launch.b3dm?v=6&codec=bc", *SEOUL),
        mesh("Seoul/sky.b3dm?v=6&codec=bc&texture=far", *SEOUL),
        mesh("Seoul/later.b3dm?v=6&codec=bc", *offset(*SEOUL, 900))]}}})
    status = asyncio.run(VWorldPrefetch(client, webp_radius_m=500, pace_s=0).run([SEOUL]))
    assert status['tiles'] == 3 and status['webp_converted'] == 1
    assert [row for row in client.saved if row[2]] == [('Seoul/launch.b3dm', 'webp', True)]
    assert client.saved[-1][2]

    client.saved.clear()
    status = asyncio.run(VWorldPrefetch(client, webp_radius_m=500, astc_radius_m=500, pace_s=0).run([SEOUL]))
    assert status['tiles'] == 3 and status['astc_converted'] == status['webp_converted'] == 1
    assert [row for row in client.saved if row[2]] == [('Seoul/launch.b3dm', 'astc', True),
                                                       ('Seoul/launch.b3dm', 'webp', True)]


def test_mobile_prewarm_miss_never_falls_through_to_a_download(tmp_path):
    seen = []

    async def run():
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=VWorldTileRecords(tmp_path),
                              transport=httpx.MockTransport(lambda request: seen.append(request)))
        try:
            assert await client.prefetch_tile3d('Seoul/missing.b3dm', codec='webp', local_only=True) == 'failed'
            assert not client._tiles_retry and not seen
        finally:
            await client.aclose()

    asyncio.run(run())


def region_around(lon, lat, half_m):
    dlat = half_m / 6378137.0
    dlon = half_m / (6378137.0 * math.cos(math.radians(lat)))
    return [math.radians(lon) - dlon, math.radians(lat) - dlat, math.radians(lon) + dlon, math.radians(lat) + dlat, 0, 50]


def test_an_empty_browser_can_get_a_small_local_traversal_index_in_one_response(tmp_path):
    from fastapi.testclient import TestClient
    from project_support.tests.web_live.test_vworld import app_with
    from communication.external.vworld import TILE_BC_URL_VERSIONS
    from communication.external.vworld_prefetch import ROOT

    def upstream(request):
        raise AssertionError('an index may only read the disk cache')

    records = VWorldTileRecords(tmp_path)
    client = VWorldClient(None, '', public_tiles_only=True, tile_records=records, transport=httpx.MockTransport(upstream))
    suffix = '?v=' + TILE_BC_URL_VERSIONS['json'] + '&codec=bc'

    def save(path, children):
        text = json.dumps({'root': {'children': children}})
        records.put(_tile_record_key(path, 'full', 'bc'), gzip.compress(text.encode()))
        return text

    root = save(ROOT, [mesh('Seoul/near.json' + suffix, *SEOUL),
                       mesh('Seoul/far.json' + suffix, *offset(*SEOUL, 12000)),
                       mesh('Seoul/missing.json' + suffix, *SEOUL)])
    child = save('Seoul/near.json', [mesh('Seoul/next.json' + suffix, *SEOUL)])
    last = save('Seoul/next.json', [mesh('Seoul/a.b3dm?v=6&codec=bc', *SEOUL), mesh(ROOT + suffix, *SEOUL)])
    save('Seoul/far.json', [])
    url = '/api/visualization/vworld/3d-index/12698/3756.json?codec=bc'
    with TestClient(app_with(client)) as web:
        assert web.get(url, headers={'Origin': 'https://other.test'}).status_code == 403
        assert web.get(url.replace('bc', 'invalid')).status_code == 400
        assert web.get(url.replace('3756', '9900')).status_code == 400
        assert web.get(url.replace('bc', 'webp')).status_code == 204
        ready = web.get(url)
        assert ready.status_code == 200 and ready.headers['content-encoding'] == 'gzip'
        assert ready.json() == {RELAY + name + suffix: text for name, text in
                                [(ROOT, root), ('Seoul/near.json', child), ('Seoul/next.json', last)]}
        assert web.get(url, headers={'Accept-Encoding': 'identity'}).json() == ready.json()
        assert web.get(url, headers={'If-None-Match': ready.headers['etag']}).status_code == 304


def offset(lon, lat, east_m):
    return lon + math.degrees(east_m / (6378137.0 * math.cos(math.radians(lat)))), lat


class Payload:
    def __init__(self, document):
        self.content = gzip.compress(json.dumps(document).encode())


class FakeClient:
    def __init__(self, documents, busy=()):
        self.documents, self.busy, self.saved, self.asked = documents, list(busy), [], []

    async def tiles3d_payload(self, path, *, texture="full", codec="webp"):
        self.asked.append((path, codec))
        return Payload(self.documents[path])

    def live_tile_requests(self, own=0):
        return self.busy.pop(0) if self.busy else 0

    async def prefetch_tile3d(self, path, *, texture="full", codec="webp"):
        self.saved.append((path, texture, codec))
        return "cached" if path.endswith("cached.b3dm") else "fetched"


def mesh(uri, lon, lat, half_m=40):
    return {"boundingVolume": {"region": region_around(lon, lat, half_m)}, "content": {"uri": RELAY + uri}}


def test_it_saves_what_a_browser_would_ask_for_within_the_radius_nearest_first():
    near = offset(*SEOUL, 300)
    nearer = offset(*SEOUL, 50)
    far = offset(*SEOUL, 5000)
    documents = {
        "vworld_3d_facility.json": {"root": {"boundingVolume": {"region": region_around(*SEOUL, 20000)}, "children": [
            {"boundingVolume": {"region": region_around(*SEOUL, 3000)},
             "content": {"uri": RELAY + "Seoul/tileset.json?v=7&codec=bc"}},
            {"boundingVolume": {"region": region_around(*far, 500)},
             "content": {"uri": RELAY + "Far/tileset.json?v=7&codec=bc"}}]}},
        "Seoul/tileset.json": {"root": {"boundingVolume": {"region": region_around(*SEOUL, 3000)}, "children": [
            {**mesh("Seoul/B_0.b3dm?v=6&codec=bc&texture=overview", *SEOUL, 900), "children": [
                mesh("Seoul/B_4_near.b3dm?v=6&codec=bc", *near),
                mesh("Seoul/B_4_nearer.b3dm?v=6&codec=bc", *nearer),
                mesh("Seoul/B_4_cached.b3dm?v=6&codec=bc", *near)]},
            mesh("Seoul/B_4_far.b3dm?v=6&codec=bc", *far)]}},
    }
    client = FakeClient(documents)
    prefetch = VWorldPrefetch(client, radius_m=1000, far_radius_m=0, concurrency=1, sleep=lambda _: asyncio.sleep(0))
    status = asyncio.run(prefetch.run([SEOUL]))
    assert [path for path, _ in client.asked] == ["vworld_3d_facility.json", "Seoul/tileset.json"], "the far district is never opened"
    assert client.saved[0] == ("Seoul/B_0.b3dm", "overview", "bc"), "the variant a browser asks for, parents included"
    assert [path for path, _, _ in client.saved[1:]] == ["Seoul/B_4_nearer.b3dm", "Seoul/B_4_cached.b3dm", "Seoul/B_4_near.b3dm"] \
        or [path for path, _, _ in client.saved[1:]] == ["Seoul/B_4_nearer.b3dm", "Seoul/B_4_near.b3dm", "Seoul/B_4_cached.b3dm"]
    assert all(codec == "bc" for _, _, codec in client.saved)
    assert "Seoul/B_4_far.b3dm" not in [path for path, _, _ in client.saved]
    assert status["state"] == "done" and status["tiles"] == 4 and status["fetched"] == 3 and status["cached"] == 1
    assert region_distance_m(region_around(*SEOUL, 100), *SEOUL) == 0.0


def test_it_waits_while_a_browser_is_loading_tiles():
    documents = {"vworld_3d_facility.json": {"root": mesh("a.b3dm?v=6&codec=bc", *SEOUL)}}
    client = FakeClient(documents, busy=[3, 2, 1, 0])
    waits = []

    async def sleep(seconds):
        waits.append(seconds)

    prefetch = VWorldPrefetch(client, radius_m=500, far_radius_m=0, sleep=sleep)
    asyncio.run(prefetch.run([SEOUL]))
    assert [wait for wait in waits if wait == 0.5] == [0.5, 0.5, 0.5], "one wait per poll while the browser had tiles in flight"
    assert waits.count(prefetch.pace_s) == 1, "and a pause after the one document walked"
    assert client.saved == [("a.b3dm", "full", "bc")]


def test_documents_wait_for_the_browser_too():
    documents = {"vworld_3d_facility.json": {"root": {"boundingVolume": {"region": region_around(*SEOUL, 3000)}, "children": [
        {"boundingVolume": {"region": region_around(*SEOUL, 900)}, "content": {"uri": RELAY + "Seoul/tileset.json?v=8&codec=bc"}}]}},
        "Seoul/tileset.json": {"root": mesh("Seoul/a.b3dm?v=6&codec=bc", *SEOUL)}}

    class Watched(FakeClient):
        async def tiles3d_payload(self, path, *, texture="full", codec="webp"):
            self.asked.append((path, len(self.busy)))
            return Payload(self.documents[path])
    client = Watched(documents, busy=[2, 1, 0, 4, 0])

    async def sleep(seconds):
        pass
    asyncio.run(VWorldPrefetch(client, radius_m=500, far_radius_m=0, sleep=sleep).run([SEOUL]))
    assert client.asked == [("vworld_3d_facility.json", 2), ("Seoul/tileset.json", 0)], \
        "each document is asked for only once the browser has no tile in flight"
    assert client.saved == [("Seoul/a.b3dm", "full", "bc")]


def test_client_prefetch_saves_to_disk_only_and_knows_what_is_saved(tmp_path):
    seen = []

    def handle(request):
        seen.append(request.url.path)
        return httpx.Response(200, content=b"\xff\xd8photo")
    records = VWorldTileRecords(tmp_path)
    client = VWorldClient(None, "", public_tiles_only=True, transport=httpx.MockTransport(handle), tile_records=records)

    async def run():
        first = await client.prefetch_tile3d("Seoul/facade.jpg")
        second = await client.prefetch_tile3d("Seoul/facade.jpg")
        assert client.live_tile_requests() == 0
        await client.aclose()
        return first, second
    assert asyncio.run(run()) == ("fetched", "cached")
    assert len(seen) == 1
    key = _tile_record_key("Seoul/facade.jpg", "full")
    assert records.has(key) and records.get(key)[0], "saved to disk"
    assert not client._tiles, "a prefetch never pushes the flown view out of the memory cache"
    assert not records.has("missing")


def test_further_out_only_the_far_stand_ins_are_saved_and_nothing_under_them_is_opened():
    def stand_in(name, place, children):
        return {**mesh(f"Seoul/{name}.b3dm?v=6&codec=bc&texture=far", *place, 300), "children": [
            {**mesh(f"Seoul/{name}.b3dm?v=6&codec=bc&texture=overview", *place, 300), "children": children}]}
    near, ring, beyond = offset(*SEOUL, 200), offset(*SEOUL, 3000), offset(*SEOUL, 9000)
    documents = {
        "vworld_3d_facility.json": {"root": {"boundingVolume": {"region": region_around(*SEOUL, 20000)}, "children": [
            {"boundingVolume": {"region": region_around(*SEOUL, 12000)}, "content": {"uri": RELAY + "Seoul/tileset.json?v=9&codec=bc"}}]}},
        "Seoul/tileset.json": {"root": {"boundingVolume": {"region": region_around(*SEOUL, 12000)}, "children": [
            stand_in("B_0_1_1", near, [mesh("Seoul/B_4_near.b3dm?v=6&codec=bc", *near)]),
            stand_in("B_0_2_2", ring, [mesh("Seoul/B_4_ring.b3dm?v=6&codec=bc", *ring),
                                       {**mesh("Seoul/unused.b3dm", *ring), "content": {"uri": RELAY + "Seoul/tileset.aerodtpart1.json?v=9&codec=bc"}}]),
            stand_in("B_0_3_3", beyond, []),
            mesh("Seoul-bridge/B_0_9_9.b3dm?v=6&codec=bc&texture=overview", *ring, 300)]}},
    }
    client = FakeClient(documents)
    prefetch = VWorldPrefetch(client, radius_m=1000, far_radius_m=5000, concurrency=1, sleep=lambda _: asyncio.sleep(0))
    status = asyncio.run(prefetch.run([SEOUL]))
    assert [path for path, _ in client.asked] == ["vworld_3d_facility.json", "Seoul/tileset.json"], "the part under a distant stand-in is not opened"
    assert client.saved == [("Seoul/B_0_1_1.b3dm", "far", "bc"), ("Seoul/B_0_1_1.b3dm", "overview", "bc"), ("Seoul/B_4_near.b3dm", "full", "bc"),
                            ("Seoul/B_0_2_2.b3dm", "far", "bc")] or sorted(client.saved) == sorted([
        ("Seoul/B_0_1_1.b3dm", "far", "bc"), ("Seoul/B_0_1_1.b3dm", "overview", "bc"), ("Seoul/B_4_near.b3dm", "full", "bc"), ("Seoul/B_0_2_2.b3dm", "far", "bc")])
    assert client.saved[-1] == ("Seoul/B_0_2_2.b3dm", "far", "bc"), "nearest first: the ring comes after the circle"
    assert status["tiles"] == 4
    assert VWorldPrefetch(client, radius_m=1500).far_radius_m == 6000 and VWorldPrefetch(client, radius_m=1500, far_radius_m=0).far_radius_m == 1500


def test_a_stand_in_is_saved_once_whatever_codec_the_page_carries(tmp_path):
    from project_support.tests.web_live.test_vworld_far import box, paint, tile
    from communication.external import vworld_far
    source, seen = tile(box(0, 0, 20, 20, 0, 30), painted=False), []

    def handle(request):
        seen.append(request.url.path)
        return httpx.Response(200, content=source)
    records = VWorldTileRecords(tmp_path)
    client = VWorldClient(None, "", public_tiles_only=True, transport=httpx.MockTransport(handle), tile_records=records)

    async def run():
        assert await client.prefetch_tile3d("Seoul/B_0_1_1.b3dm", texture="far", codec="bc") == "fetched"
        assert await client.prefetch_tile3d("Seoul/B_0_1_1.b3dm", texture="far", codec="webp") == "cached"
        assert records.get(_tile_record_key("Seoul/B_0_1_1.b3dm", "far")) is not None and len(seen) == 1
        try:
            await client.prefetch_tile3d("Seoul/tileset.json", texture="far")
        except ValueError:
            return True
    assert asyncio.run(run()), "a stand-in is of a mesh, never of a document"
