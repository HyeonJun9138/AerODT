"""Cold mesh work must not starve traversal or already saved tiles."""
import asyncio
import gzip
import json
import re
from pathlib import Path

import httpx
import pytest

from communication.external import vworld
from communication.external.vworld import TileUnavailable, VWorldClient, _tile_record_key
from data.ingestion.vworld_tiles import VWorldTileRecords


@pytest.mark.parametrize("interruption", ["read", "short_503"])
def test_same_3d_tile_survives_one_interruption_for_all_waiting_viewers(interruption):
    calls = []

    def handle(request):
        calls.append(request.url.path)
        if len(calls) == 1:
            if interruption == "read":
                raise httpx.ReadError("connection interrupted")
            return httpx.Response(503)
        return httpx.Response(200, json={"asset": {"version": "1.0"}, "root": {"geometricError": 1}})

    async def run():
        client = VWorldClient(None, "", public_tiles_only=True, transport=httpx.MockTransport(handle))
        payloads = await asyncio.gather(*(client.tiles3d_payload("index.json") for _ in range(8)))
        assert len(calls) == 2 and all(payload is payloads[0] for payload in payloads)
        assert await client.tiles3d_payload("index.json") is payloads[0] and len(calls) == 2
        await client.aclose()
    asyncio.run(run())


@pytest.mark.parametrize(("status", "headers", "expected"), [(404, {}, 1), (429, {}, 1),
                                                            (503, {"Retry-After": "120"}, 1), (502, {}, 2)])
def test_3d_tile_exhaustion_and_provider_limits_keep_the_existing_cooldown(status, headers, expected):
    calls = []

    def handle(request):
        calls.append(request.url.path)
        return httpx.Response(status, headers=headers)

    async def run():
        client = VWorldClient(None, "", public_tiles_only=True, transport=httpx.MockTransport(handle))
        for _ in range(2):
            with pytest.raises(RuntimeError, match="unavailable"):
                await client.tiles3d_payload("index.json")
        assert len(calls) == expected
        await client.aclose()
    asyncio.run(run())


def document(request=None):
    return httpx.Response(200, json={'asset': {'version': '1.0'}, 'root': {}})


@pytest.mark.parametrize(("answer", "pauses"), [("broken", (1, 5, 40, 40)), (503, (1, 5, 40, 40)), (404, (60, 60))])
def test_a_broken_line_is_forgiven_sooner_than_a_missing_tile(monkeypatch, answer, pauses):
    monkeypatch.setattr(vworld, "SECOND_TRY_SECONDS", 0)
    now, calls = [100], []

    def handle(request):
        calls.append(request.url.path)
        if answer == "broken":
            raise httpx.ReadError("connection interrupted")
        return httpx.Response(answer)

    async def run():
        client = VWorldClient(None, "", public_tiles_only=True, clock=lambda: now[0], transport=httpx.MockTransport(handle))
        for pause in pauses:
            before = len(calls)
            for elapsed in (0, pause - 1):
                now[0] += elapsed
                with pytest.raises(TileUnavailable, match="unavailable") as failure:
                    await client.tiles3d_payload("index.json")
                assert failure.value.retry_after == pause - elapsed
            assert len(calls) == before + (1 if answer == 404 else 2), "nobody asks while it rests"
            now[0] += 1
        await client.aclose()
    asyncio.run(run())


@pytest.mark.parametrize(("name", "places"), [("{}.b3dm", vworld.TILE_LINE), ("{}.json", vworld.DOCUMENT_LINE)])
def test_one_tile_too_many_waits_for_a_place_instead_of_becoming_a_hole(name, places):
    async def run():
        release, asked = asyncio.Event(), []

        async def handle(request):
            asked.append(request.url.path)
            await release.wait()
            return httpx.Response(404)

        client = VWorldClient(None, '', public_tiles_only=True, transport=httpx.MockTransport(handle))
        callers = [asyncio.create_task(client.tiles3d_payload(name.format(i))) for i in range(places + 3)]
        for _ in range(5):
            await asyncio.sleep(0)
        assert len(client._tiles_pending) == places and not any(caller.done() for caller in callers)
        release.set()
        results = await asyncio.wait_for(asyncio.gather(*callers, return_exceptions=True), 5)
        assert all("unavailable" in str(result) for result in results), "each got the provider's own answer, none a refusal here"
        assert len(asked) == places + 3
        # Every place is given back, whatever became of its tile.
        assert not client._tiles_pending
        assert client._tile_line._value == vworld.TILE_LINE and client._document_line._value == vworld.DOCUMENT_LINE
        await client.aclose()
    asyncio.run(run())


def test_a_wait_has_an_end_and_says_when_to_ask_again(monkeypatch):
    monkeypatch.setattr(vworld, "TILE_PATIENCE_SECONDS", .05)

    async def run():
        client = VWorldClient(None, '', public_tiles_only=True, transport=httpx.MockTransport(document))
        for _ in range(8):
            await client._tile_slots.acquire()
        callers = [asyncio.create_task(client.tiles3d_payload(f'{i}.b3dm')) for i in range(64)]
        await asyncio.sleep(0)
        with pytest.raises(TileUnavailable, match="busy") as limit:
            await client.tiles3d_payload('64.b3dm')
        assert limit.value.retry_after == vworld.TILE_BUSY_SECONDS and not client._tiles_retry
        assert len(client._tiles_pending) == 64
        await client.aclose()
        await asyncio.gather(*callers, return_exceptions=True)
    asyncio.run(run())


def test_a_place_goes_past_a_viewer_who_has_left_and_to_nobody_after_the_end():
    async def run():
        release, asked = asyncio.Event(), []

        async def handle(request):
            asked.append(request.url.path.rsplit('/', 1)[1])
            await release.wait()
            return document()

        async def gone():
            return True

        async def looking():
            return False

        client = VWorldClient(None, '', public_tiles_only=True, transport=httpx.MockTransport(handle))
        first = [asyncio.create_task(client.tiles3d_payload(f'{i}.json')) for i in range(16)]
        await asyncio.sleep(0)
        left = asyncio.create_task(client.tiles3d_payload('left.json', gone=gone))
        stays = asyncio.create_task(client.tiles3d_payload('stays.json', gone=looking))
        await asyncio.sleep(0)
        release.set()
        assert (await asyncio.wait_for(stays, 5)).kind == 'application/json'
        with pytest.raises(TileUnavailable, match="no longer wanted"):
            await left
        await asyncio.gather(*first)
        assert 'stays.json' in asked and 'left.json' not in asked and not client._tiles_retry

        release.clear()
        again = [asyncio.create_task(client.tiles3d_payload(f'later{i}.json')) for i in range(17)]
        await asyncio.sleep(0)
        await client.aclose()
        results = await asyncio.gather(*again, return_exceptions=True)
        assert [type(result) for result in results] == [asyncio.CancelledError] * 16 + [TileUnavailable]
        assert not client._tiles_pending, "a stopped relay starts nothing for those who still waited"
    asyncio.run(run())


def test_a_viewer_cut_off_while_waiting_or_being_asked_keeps_no_place():
    async def run():
        release, asking = asyncio.Event(), asyncio.Event()

        async def handle(request):
            await release.wait()
            return document()

        async def gone():
            asking.set()
            await asyncio.Event().wait()  # cut off before there is an answer

        client = VWorldClient(None, '', public_tiles_only=True, transport=httpx.MockTransport(handle))
        first = [asyncio.create_task(client.tiles3d_payload(f'{i}.json')) for i in range(16)]
        await asyncio.sleep(0)
        waiting = asyncio.create_task(client.tiles3d_payload('waiting.json'))
        asked = asyncio.create_task(client.tiles3d_payload('asked.json', gone=gone))
        await asyncio.sleep(0)
        waiting.cancel()
        release.set()
        await asyncio.wait_for(asking.wait(), 5)
        asked.cancel()
        assert [type(result) for result in await asyncio.gather(waiting, asked, return_exceptions=True)] == [asyncio.CancelledError] * 2
        await asyncio.gather(*first)
        assert client._document_line._value == vworld.DOCUMENT_LINE
        await client.aclose()
    asyncio.run(run())


def test_a_refused_tile_tells_the_page_when_to_ask_again():
    from fastapi.testclient import TestClient
    from tests.web_live.test_vworld import app_with
    client = VWorldClient(None, '', public_tiles_only=True, transport=httpx.MockTransport(lambda request: httpx.Response(404)))
    with TestClient(app_with(client)) as web:
        answer = web.get('/api/visualization/vworld/3d/Seoul/a.b3dm')
        assert answer.status_code == 503 and answer.headers['cache-control'] == 'no-store'
        assert answer.headers['retry-after'] == str(vworld.TILE_MISSING_SECONDS)


def test_every_pause_is_over_when_the_page_asks_again():
    page = (Path(__file__).parents[2] / 'visualization/web/city_requests.js').read_text(encoding='utf-8')
    waits = json.loads(re.search(r'RETRY_AFTER_MS = (\[[0-9, ]+\])', page)[1])
    earliest = float(re.search(r'RETRY_AFTER_MS\[tried\] \* \((\.[0-9]+) \+', page)[1])
    assert len(waits) == len(vworld.TILE_PAUSES) and 0 < earliest <= 1
    assert all(pause < earliest * wait / 1000 for pause, wait in zip(vworld.TILE_PAUSES, waits))
    assert vworld.TILE_BUSY_SECONDS <= waits[0] / 1000


def test_metadata_finishes_while_all_mesh_slots_are_busy():
    async def run():
        client = VWorldClient(None, '', public_tiles_only=True,
            transport=httpx.MockTransport(lambda request: httpx.Response(200,
                json={'asset': {'version': '1.0'}, 'root': {}})))
        for _ in range(8):
            await client._tile_slots.acquire()
        try:
            payload = await asyncio.wait_for(client.tiles3d_payload('index.json'), 2)
            assert payload.kind == 'application/json'
        finally:
            for _ in range(8):
                client._tile_slots.release()
            await client.aclose()
    asyncio.run(run())


def test_saved_mesh_finishes_without_waiting_for_network_slot(tmp_path):
    async def run():
        records = VWorldTileRecords(tmp_path)
        encoded = gzip.compress(b'resident-mesh')
        records.put(_tile_record_key('saved.b3dm', 'full'), encoded)
        def unexpected(request):
            raise AssertionError('disk cache hit must not request upstream')
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=records,
                              transport=httpx.MockTransport(unexpected))
        for _ in range(8):
            await client._tile_slots.acquire()
        try:
            payload = await asyncio.wait_for(client.tiles3d_payload('saved.b3dm'), 2)
            assert payload.content == encoded
        finally:
            for _ in range(8):
                client._tile_slots.release()
            await client.aclose()
    asyncio.run(run())


def test_full_mesh_queue_still_admits_traversal_metadata():
    async def run():
        client = VWorldClient(None, '', public_tiles_only=True,
            transport=httpx.MockTransport(lambda request: httpx.Response(200,
                json={'asset': {'version': '1.0'}, 'root': {}})))
        for _ in range(8):
            await client._tile_slots.acquire()
        callers = [asyncio.create_task(client.tiles3d_payload(f'{i}.b3dm')) for i in range(64)]
        await asyncio.sleep(0)
        assert len(client._tiles_pending) == 64
        try:
            payload = await asyncio.wait_for(client.tiles3d_payload('index.json'), 2)
            assert payload.kind == 'application/json'
        finally:
            await client.aclose()
            await asyncio.gather(*callers, return_exceptions=True)
    asyncio.run(run())
