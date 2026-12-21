"""Cold mesh work must not starve traversal or already saved tiles."""
import asyncio
import gzip

import httpx
import pytest

from communication.external.vworld import VWorldClient, _tile_record_key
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
