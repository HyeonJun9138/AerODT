"""V-World precise 3D prefetch around vertiports: what it saves, in what order,
and that it never gets in the way of a browser."""
import asyncio
import gzip
import json
import math
import threading
import time

import httpx
import pytest

from communication.external.vworld import VWorldClient, _tile_record_key
from communication.external.vworld_prefetch import RELAY, VWorldPrefetch, _Nearest, points_along, region_distance_m
from data.ingestion.vworld_tiles import VWorldTileRecords
from tests.web_live.test_vworld_texture import make_tile

SEOUL = (126.98, 37.56)


def test_dashboard_prepares_places_from_both_flight_choosers(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from data.simulation.vertiport_records import VertiportRecords
    from server.web_dashboard.application import ROOT, create_app
    from solutions.aam.flight_simulation.mission.places import place_summaries

    captured, ready = [], threading.Event()

    async def record(self, places, ways=(), *, go_on=None):
        captured.extend(places)
        assert not ways and go_on(), 'no routes are saved here, and nothing has changed'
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


@pytest.mark.parametrize('routes', (True, False))
def test_the_dashboard_prepares_a_new_route_without_a_restart_where_routes_are_asked_for(tmp_path, monkeypatch, routes):
    from fastapi.testclient import TestClient
    from server.web_dashboard.application import create_app
    passes, map_open = [], []

    async def record(self, places, ways=(), *, go_on=None):
        self.sleep = lambda seconds: asyncio.sleep(.01)
        map_open.append(self.client.attended())
        passes.append((len(places), list(ways)))
        return self.status

    def next_pass(wanted):
        for _ in range(500):
            if passes and wanted(*passes[-1]):
                return passes[-1]
            time.sleep(.01)
        raise AssertionError(passes[-3:])

    monkeypatch.setattr(VWorldPrefetch, 'run', record)
    app = create_app({'workspace_directory': str(tmp_path), 'cache_directory': str(tmp_path), 'vworld_prefetch_delay_s': 0,
                      'place_names_enabled': False, 'saved_satellites': '', **({'vworld_prefetch_routes': True} if routes else {})}, sources=[])
    with TestClient(app) as web:
        sites, ways = next_pass(lambda places, ways: True)
        assert not ways and map_open == [False], 'no route yet, and nobody has a map open'
        port = web.post('/api/simulation/vertiports', json={'name': '여의도', 'latitude': 37.53, 'longitude': 126.93, 'gates': 2,
                                                            'fatos': [{'role': 'takeoff'}, {'role': 'landing'}]}).json()['vertiport']
        next_pass(lambda places, ways: places == sites + 1)
        with web.websocket_connect('/ws/live?scope=uam') as page:
            page.receive_text()
            point = web.post('/api/simulation/routes/nodes', json={'latitude': 37.53, 'longitude': 126.98, 'place_name': '이촌동'}).json()['node']
            link = web.post('/api/simulation/routes/links', json={'from': f"fato:{port['id']}:F1", 'to': point['id'], 'segment': 'C'})
            assert link.status_code == 201
            if not routes:  # hours of requests and tens of gigabytes: nobody has it by default
                time.sleep(.3)
                assert not any(ways for _, ways in passes)
                return
            _, ways = next_pass(lambda places, ways: ways)
            assert map_open[-1] is True
        assert (126.98, 37.53) in ways and 5 <= len(ways) <= 7, 'a point a kilometre from the deck to the waypoint'
        assert all(126.92 < lon <= 126.98 for lon, _ in ways)
        time.sleep(.3)  # thirty looks at a network that rests
        assert len(passes) <= 4, 'one pass after the start and one for the vertiport, the waypoint and the link'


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
    from tests.web_live.test_vworld import app_with
    from communication.external.vworld import TILE_BC_URL_VERSIONS
    from communication.external.vworld_prefetch import ROOT
    asked = []

    def upstream(request):
        asked.append(request.url.path.rsplit('/', 1)[1])
        return httpx.Response(404)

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
    # The answer holds what the disk has and waits for nothing else. Behind it the documents it had
    # to leave out are asked for, once: no mesh, and nothing of the district out of reach.
    assert sorted(set(asked)) == sorted(asked) and set(asked) <= {'missing.json', ROOT}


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

    async def saved_document(self, path, codec):
        return None

    async def saved_tiles(self, wanted):
        return [False] * len(wanted)

    def provider_wants_rest(self):
        return False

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
    assert VWorldPrefetch(client, radius_m=1500, far_radius_m=0).far_radius_m == 1500


class Saved(FakeClient):
    """A client whose disk holds some tiles already."""

    def __init__(self, documents, there=()):
        super().__init__(documents)
        self.there, self.looked = set(there), []

    async def saved_document(self, path, codec):
        self.asked.append((path, codec))
        return Payload(self.documents[path]).content

    async def tiles3d_payload(self, path, *, texture="full", codec="webp"):
        raise AssertionError('a saved document takes no place among the visitors requests')

    async def saved_tiles(self, wanted):
        self.looked.append(len(wanted))
        return [tile in self.there for tile in wanted]

    async def prefetch_tile3d(self, path, *, texture="full", codec="webp", local_only=False):
        assert (path, texture, codec) not in self.there, 'a tile that is there costs one look, no more'
        self.saved.append((path, texture, codec))
        self.there.add((path, texture, codec))
        return "fetched"


def quick(client, **options):
    return VWorldPrefetch(client, concurrency=1, pace_s=0, sleep=lambda _: asyncio.sleep(0), **options)


def test_the_ways_come_after_the_places_and_their_stand_ins_and_the_copies_for_phones_stay_round_the_places():
    beside, way, beyond, ring = offset(*SEOUL, 100), offset(*SEOUL, 6000), offset(*SEOUL, 4000), offset(*SEOUL, 15000)
    client = Saved({"vworld_3d_facility.json": {"root": {"children": [
        mesh("Seoul/way_far_end.b3dm?v=6&codec=bc", *offset(*SEOUL, 9000)),
        mesh("Seoul/way.b3dm?v=6&codec=bc", *way),
        mesh("Seoul/beside_no_way.b3dm?v=6&codec=bc", *offset(SEOUL[0], SEOUL[1] + .05, 5000)),
        mesh("Seoul/B_0_7_7.b3dm?v=6&codec=bc&texture=far", *ring),
        mesh("Seoul/before_the_way.b3dm?v=6&codec=bc", *beyond),
        mesh("Seoul/place.b3dm?v=6&codec=bc", *beside)]}}})
    status = asyncio.run(quick(client, radius_m=1500, webp_radius_m=1500, astc_radius_m=1500).run(
        [SEOUL], points_along([(SEOUL, offset(*SEOUL, 10000))])))
    assert client.saved == [
        ("Seoul/place.b3dm", "full", "bc"), ("Seoul/B_0_7_7.b3dm", "far", "bc"),
        ("Seoul/place.b3dm", "full", "astc"), ("Seoul/place.b3dm", "full", "webp"),
        ("Seoul/before_the_way.b3dm", "full", "bc"), ("Seoul/way.b3dm", "full", "bc"), ("Seoul/way_far_end.b3dm", "full", "bc")]
    assert status["state"] == "done" and status["tiles"] == 5 and status["way_points"] == 11
    assert status["astc_converted"] == status["webp_converted"] == 1
    # The next pass finds all of it: a few looks at the disk, and nothing is asked for or made again.
    client.saved.clear()
    client.looked.clear()
    status = asyncio.run(quick(client, radius_m=1500, webp_radius_m=1500, astc_radius_m=1500).run(
        [SEOUL], points_along([(SEOUL, offset(*SEOUL, 10000))])))
    assert not client.saved and status["cached"] == 5 and status["astc_cached"] == status["webp_cached"] == 1
    assert client.looked == [2, 2, 3], 'many tiles to a look'


def test_points_lie_along_every_way_once_and_close_enough_to_leave_no_gap():
    a, b, c = SEOUL, offset(*SEOUL, 4300), offset(*SEOUL, 300)
    points = points_along([(a, b), (b, a), (a, c)])
    assert len(points) == len(set(points)) == 6 + 1 and {a, b, c} <= set(points), 'there and back is one way'
    line = sorted(point[0] for point in points if point != c)
    steps = [(east - west) * math.radians(1) * 6378137.0 * math.cos(math.radians(SEOUL[1])) for west, east in zip(line, line[1:])]
    assert all(800 < step <= 1000 for step in steps)
    assert points_along([]) == [] and points_along([(a, a)]) == [a]


def test_the_nearest_of_many_points_is_what_the_distance_to_each_says():
    points = [offset(*SEOUL, 700 * step) for step in range(-9, 10)] + [(127.3, 37.2), (129.3, 35.5)]
    nearest = _Nearest(points)
    for place in (SEOUL, (127.1, 37.4), (128.0, 36.4), (129.31, 35.52)):
        region = region_around(*place, 150)
        assert math.isclose(nearest(region), min(region_distance_m(region, *point) for point in points), abs_tol=1e-6)
    assert nearest(None) == 0.0 and _Nearest([])(region) == math.inf


def test_an_edit_ends_the_pass_and_starts_the_next_one_when_the_network_rests():
    client = Saved({"vworld_3d_facility.json": {"root": {"children": [
        mesh(f"Seoul/{index}.b3dm?v=6&codec=bc", *offset(*SEOUL, 10 * index)) for index in range(40)]}}})
    version, reports, waits = [0], [], []

    class Edited(Exception):
        pass

    async def run():
        async def report(event, data):
            reports.append((event, data.get('state'), data['places']))

        async def sleep(seconds):
            if seconds != 60:
                return
            waits.append(version[0])
            if len(waits) == 3:
                version[0] = 2
            if len(waits) == 5:
                raise Edited

        fetch = client.prefetch_tile3d

        async def edited_meanwhile(*args, **options):
            if len(client.saved) == 5:
                version[0] = 1
            return await fetch(*args, **options)

        client.prefetch_tile3d = edited_meanwhile
        prefetch = VWorldPrefetch(client, concurrency=1, pace_s=0, sleep=sleep)
        try:
            await prefetch.follow(lambda: version[0], lambda: ([SEOUL] * (1 + version[0]), []), report=report)
        except Edited:
            pass

    asyncio.run(run())
    assert reports == [('started', None, 1), ('finished', 'stopped', 1), ('started', None, 2), ('finished', 'done', 2),
                       ('started', None, 3), ('finished', 'done', 3)]
    assert waits == [1, 1, 1, 2, 2], 'and while nothing changes it only looks'
    assert len(client.saved) == 40, 'what the first pass had saved is not fetched again'


def test_the_preparation_leaves_the_last_of_the_disk_alone(tmp_path):
    client = Saved({"vworld_3d_facility.json": {"root": {"children": [
        mesh(f"Seoul/{index}.b3dm?v=6&codec=bc", *SEOUL) for index in range(40)]}}})
    status = asyncio.run(quick(client).run([SEOUL], go_on=lambda: len(client.saved) < 7))
    assert status["state"] == "stopped" and len(client.saved) == 7
    records = VWorldTileRecords(tmp_path / 'not' / 'there yet')
    assert records.free_bytes() > 0 and not (tmp_path / 'not').exists()


def places_of(count):
    """A district document with as many houses round SEOUL."""
    return {'asset': {'version': '1.0'}, 'geometricError': 10, 'root': {
        'boundingVolume': {'region': region_around(*SEOUL, 900)}, 'geometricError': 10, 'children': [
            {'boundingVolume': {'region': region_around(*offset(*SEOUL, 10 * index), 5)}, 'geometricError': 0,
             'content': {'uri': f'Seoul/{index}.b3dm'}} for index in range(count)]}}


def test_a_quota_stops_the_whole_preparation_and_not_one_tile_after_the_other(tmp_path):
    from communication.external import vworld
    now, asked, waits = [1000], [], []

    def upstream(request):
        asked.append(request.url.path.rsplit('/', 1)[1])
        if asked[-1] == 'vworld_3d_facility.json':
            return httpx.Response(200, json=places_of(20))
        if len(asked) == 4:
            return httpx.Response(429, headers={'Retry-After': '45'})
        return httpx.Response(200, content=make_tile())

    async def run():
        client = VWorldClient(None, '', public_tiles_only=True, clock=lambda: now[0], tile_records=VWorldTileRecords(tmp_path),
                              transport=httpx.MockTransport(upstream))

        async def sleep(seconds):
            waits.append((seconds, len(asked)))
            now[0] += seconds

        status = await VWorldPrefetch(client, concurrency=1, pace_s=0, idle_wait_s=5, sleep=sleep).run([SEOUL])
        await client.aclose()
        return status

    status = asyncio.run(run())
    assert status['failed'] == 1 and status['fetched'] == 19 and len(asked) == 21
    resting = [count for seconds, count in waits if seconds == 5]
    assert resting == [4] * (vworld.PREPARATION_REST_SECONDS // 5), 'not one more tile while the provider rests'


def test_a_provider_that_is_away_is_not_asked_for_everything_in_vain():
    class Away(FakeClient):
        async def prefetch_tile3d(self, path, *, texture="full", codec="webp"):
            self.saved.append(path)
            return "failed" if len(self.saved) <= 20 else "fetched"

    client, waits = Away({"vworld_3d_facility.json": {"root": {"children": [
        mesh(f"Seoul/{index}.b3dm?v=6&codec=bc", *SEOUL) for index in range(40)]}}}), []

    async def sleep(seconds):
        waits.append((seconds, len(client.saved)))

    status = asyncio.run(VWorldPrefetch(client, concurrency=1, pace_s=0, sleep=sleep).run([SEOUL]))
    assert [count for seconds, count in waits if seconds == 60] == [8, 16], 'eight tiles a minute until it is back'
    assert status['failed'] == 20 and status['fetched'] == 20


def test_the_stand_ins_are_saved_as_far_out_as_the_page_draws_them():
    import re
    from pathlib import Path
    source = (Path(__file__).parents[2] / 'visualization/web/building_streaming.js').read_text(encoding='utf-8')
    drawn = float(re.search(r'FAR_RANGE_CEILING=(\d+)', source).group(1))
    assert VWorldPrefetch(FakeClient({}), radius_m=1500).far_radius_m == drawn


def test_a_stand_in_is_saved_once_whatever_codec_the_page_carries(tmp_path):
    from tests.web_live.test_vworld_far import box, paint, tile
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
