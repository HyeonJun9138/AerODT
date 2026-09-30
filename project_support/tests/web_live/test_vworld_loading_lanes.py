"""Cold mesh work must not starve traversal or already saved tiles."""
import asyncio
import gzip

import httpx

from communication.external.vworld import VWorldClient, _tile_record_key
from data.ingestion.vworld_tiles import VWorldTileRecords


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
