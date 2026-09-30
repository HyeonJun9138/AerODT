"""V-World precise 3D prefetch around vertiports: what it saves, in what order,
and that it never gets in the way of a browser."""
import asyncio
import gzip
import json
import math

import httpx

from communication.external.vworld import VWorldClient, _tile_record_key
from communication.external.vworld_prefetch import RELAY, VWorldPrefetch, region_distance_m
from data.ingestion.vworld_tiles import VWorldTileRecords

SEOUL = (126.98, 37.56)


def region_around(lon, lat, half_m):
    dlat = half_m / 6378137.0
    dlon = half_m / (6378137.0 * math.cos(math.radians(lat)))
    return [math.radians(lon) - dlon, math.radians(lat) - dlat, math.radians(lon) + dlon, math.radians(lat) + dlat, 0, 50]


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
    prefetch = VWorldPrefetch(client, radius_m=1000, concurrency=1, sleep=lambda _: asyncio.sleep(0))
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

    prefetch = VWorldPrefetch(client, radius_m=500, sleep=sleep)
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
    asyncio.run(VWorldPrefetch(client, radius_m=500, sleep=sleep).run([SEOUL]))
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
