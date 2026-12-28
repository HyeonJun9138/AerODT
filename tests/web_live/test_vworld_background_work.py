"""What the relay does behind its answers: keeping copies, keeping a converter, and
fetching a new place's documents before the page knows their names."""
import asyncio
import gzip
import json
import os
import threading

import httpx
import pytest

from communication.external import vworld
from communication.external.vworld import VWorldClient, _tile_record_key
from communication.external.vworld_prefetch import ROOT
from communication.external.vworld_texture_worker import TextureWorkerPool
from data.ingestion.vworld_tiles import MAX_TTL_SECONDS, VWorldTileRecords
from tests.web_live.test_vworld_prefetch import SEOUL, offset, region_around


# ------------------------------------------------------------ copies on disk
def test_a_copy_taken_for_later_is_known_at_once_and_a_file_once_it_is_written(tmp_path):
    records = VWorldTileRecords(tmp_path)
    assert records.put_later('a', b'first') and records.put_later('b', b'second')
    assert records.has('a') and records.get('b') == (b'second', MAX_TTL_SECONDS)
    assert records.waiting() == 2 and not list(tmp_path.glob('*')), 'nothing has touched the disk yet'
    records.write_waiting()
    assert records.waiting() == 0 and records._handed_bytes == 0
    restarted = VWorldTileRecords(tmp_path)
    assert restarted.get('a')[0] == b'first' and restarted.get('b')[0] == b'second'
    assert not list(tmp_path.glob('*.tmp'))


def test_the_line_of_copies_is_bounded_by_bytes_and_by_number(tmp_path):
    records = VWorldTileRecords(tmp_path, waiting_bytes=10, waiting_entries=3)
    assert records.put_later('large', b'x' * 40), 'one alone always goes, or it could never be kept'
    assert not records.put_later('next', b'x')
    records.write_waiting()
    assert records.put_later('a', b'xxxx') and records.put_later('b', b'xxxx')
    assert not records.put_later('c', b'xxxx'), 'more bytes than may wait'
    assert records.put_later('c', b'x') and not records.put_later('d', b'x'), 'more copies than may wait'
    assert records.put_later('a', b'xx') and records._handed_bytes == 7, 'the same tile again takes no second place'
    records.write_waiting()
    assert [records.get(key)[0] for key in ('large', 'a', 'b', 'c')] == [b'x' * 40, b'xx', b'xxxx', b'x']
    assert records.get('d') is None


def test_an_older_copy_never_lands_on_a_newer_one(tmp_path, monkeypatch):
    records = VWorldTileRecords(tmp_path)
    records.put_later('a', b'old')
    records.put('a', b'new')
    records.write_waiting()
    assert VWorldTileRecords(tmp_path).get('a')[0] == b'new'
    # The same while the writer already holds the older copy and only waits for its turn.
    records.put_later('b', b'old')
    write, begun = records._write, threading.Event()

    def slow(key, data, ttl, **options):
        if options.get('handed') and data == b'old':
            begun.set()
            assert newer.wait(5)
        write(key, data, ttl, **options)

    newer = threading.Event()
    monkeypatch.setattr(records, '_write', slow)
    writer = threading.Thread(target=records.write_waiting)
    writer.start()
    assert begun.wait(5)
    records.put('b', b'new')
    newer.set()
    writer.join(5)
    assert VWorldTileRecords(tmp_path).get('b')[0] == b'new' and records.waiting() == 0


def test_a_copy_the_disk_refuses_does_not_hold_up_the_others(tmp_path):
    records = VWorldTileRecords(tmp_path, max_entry_bytes=4)
    records.put_later('too large', b'x' * 5)
    records.put_later('fits', b'xxxx')
    records.write_waiting()
    assert records.waiting() == 0 and records.get('too large') is None and records.get('fits')[0] == b'xxxx'
    blocked = tmp_path / 'file'
    blocked.write_text('in the way')
    unwritable = VWorldTileRecords(blocked / 'cache')
    unwritable.put_later('a', b'x')
    unwritable.write_waiting()
    assert unwritable.waiting() == 0 and unwritable.get('a') is None


def test_the_folder_is_counted_before_the_first_tile_needs_it(tmp_path, monkeypatch):
    first = VWorldTileRecords(tmp_path)
    for index in range(4):
        first.put(f'{index}', b'x' * 10)
    scans, scandir = [], os.scandir
    monkeypatch.setattr(os, 'scandir', lambda path: scans.append(path) or scandir(path))
    records = VWorldTileRecords(tmp_path)
    records.learn_usage()
    counted = records._usage
    assert len(scans) == 1 and counted == first._usage
    records.put('4', b'x' * 10)
    records.learn_usage()
    assert len(scans) == 1 and records._usage == (counted[0] * 5 // 4, 5), 'no write had to count, and nothing is counted twice'
    VWorldTileRecords(tmp_path / 'missing').learn_usage()
    assert not (tmp_path / 'missing').exists(), 'counting makes no folder'


def document(children=()):
    return {'asset': {'version': '1.0'}, 'geometricError': 100, 'root': {
        'boundingVolume': {'region': region_around(*SEOUL, 3000)}, 'geometricError': 100, 'children': list(children)}}


def child(uri, place, half_m=200):
    return {'boundingVolume': {'region': region_around(*place, half_m)}, 'geometricError': 10, 'content': {'uri': uri}}


class SlowDisk(VWorldTileRecords):
    """A store whose writes wait until the test lets them go."""

    def __init__(self, *args, **options):
        super().__init__(*args, **options)
        self.go, self.writes = threading.Event(), []

    def _write(self, key, data, ttl, **options):
        self.writes.append(key)
        assert self.go.wait(10)
        super()._write(key, data, ttl, **options)


def test_a_cold_tile_answers_before_its_copy_is_a_file_and_an_orderly_stop_writes_it(tmp_path):
    asked = []

    def upstream(request):
        asked.append(request.url.path)
        return httpx.Response(200, content=b'\xff\xd8photo')

    async def run():
        records = SlowDisk(tmp_path)
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=records, transport=httpx.MockTransport(upstream))
        answers = [await asyncio.wait_for(client.tiles3d_payload(f'Seoul/{index}.jpg'), 2) for index in range(3)]
        assert records.waiting() == 3 and not list(tmp_path.glob('*.vwcache'))
        # Pushed out of memory meanwhile: the store still has it, the provider is not asked again.
        client._tiles.clear()
        client.tiles_cache_bytes = 0
        again = await asyncio.wait_for(client.tiles3d_payload('Seoul/0.jpg'), 2)
        assert again.content == answers[0].content and len(asked) == 3
        stop = asyncio.create_task(client.aclose())
        await asyncio.sleep(.05)
        assert not stop.done(), 'the stop waits for the copies'
        records.go.set()
        await asyncio.wait_for(stop, 5)
        assert records.waiting() == 0
        return answers

    answers = asyncio.run(run())
    saved = VWorldTileRecords(tmp_path)
    for index, answer in enumerate(answers):
        assert saved.get(_tile_record_key(f'Seoul/{index}.jpg', 'full'))[0] == answer.content


def test_with_too_many_copies_waiting_a_tile_waits_for_the_disk_as_before(tmp_path):
    async def run():
        records = SlowDisk(tmp_path, waiting_entries=1)
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=records,
                              transport=httpx.MockTransport(lambda request: httpx.Response(200, content=b'\xff\xd8photo')))
        await client.tiles3d_payload('Seoul/0.jpg')
        second = asyncio.create_task(client.tiles3d_payload('Seoul/1.jpg'))
        await asyncio.sleep(.1)
        assert not second.done() and records.waiting() == 1
        records.go.set()
        await asyncio.wait_for(second, 5)
        await client.aclose()
        assert len(list(tmp_path.glob('*.vwcache'))) == 2

    asyncio.run(run())


def test_the_idle_preparation_goes_no_faster_than_the_disk(tmp_path):
    async def run():
        records = VWorldTileRecords(tmp_path)
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=records,
                              transport=httpx.MockTransport(lambda request: httpx.Response(200, json=document())))
        assert await client.prefetch_tile3d('Seoul/tileset.json', codec='bc') == 'fetched'
        assert records.waiting() == 0 and len(list(tmp_path.glob('*.vwcache'))) == 1
        await client.aclose()

    asyncio.run(run())


# ------------------------------------------------------------ one file, two forms
def test_a_coarsest_mesh_is_downloaded_once_for_its_stand_in_and_its_photo_copy(tmp_path, monkeypatch):
    from tests.web_live.test_vworld_far import box, tile
    now, asked, answer = [100], [], [tile(box(0, 0, 20, 20, 0, 30), painted=False)]

    def upstream(request):
        asked.append(request.url.path.rsplit('/', 1)[1])
        return httpx.Response(200, content=answer[0])

    async def run():
        client = VWorldClient(None, '', public_tiles_only=True, clock=lambda: now[0], transport=httpx.MockTransport(upstream))
        stand_in = await client.tiles3d_payload('Seoul/B_0_1_1.b3dm', texture='far', codec='bc')
        photo = await client.tiles3d_payload('Seoul/B_0_1_1.b3dm', texture='overview', codec='bc')
        assert asked == ['B_0_1_1.b3dm'] and stand_in.content != photo.content
        assert not client._sources and client._sources_bytes == 0, 'nothing is kept after the second form'
        # A finer mesh has one form only; a first form without a second one is let go by age and by size.
        await client.tiles3d_payload('Seoul/B_4_1.b3dm', codec='bc')
        assert not client._sources
        await client.tiles3d_payload('Seoul/B_0_2_2.b3dm', texture='far', codec='bc')
        now[0] += vworld.SOURCE_SECONDS
        await client.tiles3d_payload('Seoul/B_0_2_2.b3dm', texture='overview', codec='bc')
        assert asked.count('B_0_2_2.b3dm') == 2
        now[0] += vworld.SOURCE_SECONDS
        await client.tiles3d_payload('Seoul/B_0_2_3.b3dm', texture='far', codec='bc')
        assert list(client._sources) == ['Seoul/B_0_2_3.b3dm'], 'the old ones go with the next download'
        monkeypatch.setattr(vworld, 'SOURCE_BYTES', 2 * len(answer[0]))
        for index in range(5):
            await client.tiles3d_payload(f'Seoul/B_0_3_{index}.b3dm', texture='far', codec='bc')
        assert list(client._sources) == ['Seoul/B_0_3_3.b3dm', 'Seoul/B_0_3_4.b3dm']
        assert client._sources_bytes == sum(len(content) for _, content in client._sources.values())
        # A file that could not be used is not tried a second time either.
        answer[0] = b'broken'
        for texture in ('far', 'overview'):
            with pytest.raises(vworld.TileUnavailable):
                await client.tiles3d_payload('Seoul/B_0_4_4.b3dm', texture=texture, codec='bc')
        assert asked.count('B_0_4_4.b3dm') == 2
        await client.aclose()
        assert not client._sources and client._sources_bytes == 0

    asyncio.run(run())


# ------------------------------------------------------------ converters
class CountingPool:
    size = 4

    def __init__(self):
        self.started, self.kept, self.closed = [], [], False

    def warm(self, most=None):
        self.started.append(most)

    def retire_idle(self, keep=0):
        self.kept.append(keep)
        return True

    def close(self):
        self.closed = True


def test_one_converter_waits_while_a_map_is_open_and_none_after_the_last_page(tmp_path, monkeypatch):
    monkeypatch.setattr(vworld, 'TILE_WORKER_IDLE_SECONDS', .02)
    pages = [1]

    async def run():
        pool = CountingPool()
        client = VWorldClient(None, '', public_tiles_only=True, texture_workers=pool, tile_records=VWorldTileRecords(tmp_path),
                              attended=lambda: bool(pages), transport=httpx.MockTransport(lambda request: httpx.Response(404)))
        await client.tile_index(12698, 3756, 'bc')
        while len(pool.kept) < 3:
            await asyncio.sleep(.01)
        assert pool.started[0] == 1, 'a page that has just come gets one, not all of them'
        assert set(pool.kept) == {1} and not client._workers_retiring.done()
        pages.clear()
        await asyncio.wait_for(asyncio.shield(client._workers_retiring), 5)
        assert pool.kept[-1] == 0
        await client.aclose()
        assert pool.closed

    asyncio.run(run())


def test_without_word_of_open_pages_the_converters_go_as_they_always_did(tmp_path, monkeypatch):
    monkeypatch.setattr(vworld, 'TILE_WORKER_IDLE_SECONDS', .02)

    async def run():
        pool = CountingPool()
        client = VWorldClient(None, '', public_tiles_only=True, texture_workers=pool, tile_records=VWorldTileRecords(tmp_path),
                              transport=httpx.MockTransport(lambda request: httpx.Response(404)))
        assert await client.tile_index(12698, 3756, 'webp') is None
        await asyncio.gather(*client._walks.values(), return_exceptions=True)
        await asyncio.wait_for(asyncio.shield(client._workers_retiring), 5)
        assert pool.kept == [0] and pool.started == [None], 'only a document that had to be made started them'
        await client.aclose()

    asyncio.run(run())


def test_the_pool_keeps_exactly_as_many_as_it_is_told():
    pool = TextureWorkerPool(2)
    try:
        assert pool.warm(1) == 1 and pool.warm(1) == 0
        assert pool.warm() == 1 and pool._created == 2
        assert pool.retire_idle(1) and pool._created == 1 and pool._idle.qsize() == 1
        kept = pool._take()
        assert kept.process.poll() is None and not pool.retire_idle(1), 'one in use is not an idle one'
        pool._release(kept)
        assert pool.retire_idle() and pool._created == 0 and kept.process.poll() is not None
    finally:
        pool.close()


# ------------------------------------------------------------ a place nobody has been to
def new_place():
    """{path: document} of a provider: a district near, another out of reach, one that is not there."""
    far = offset(*SEOUL, 12000)
    return {
        ROOT: document([child('Seoul/tileset.json', SEOUL, 3000), child('Far/tileset.json', far)]),
        'Seoul/tileset.json': document([child('near.json', SEOUL), child('next.json', offset(*SEOUL, 900)),
                                        child('gone.json', offset(*SEOUL, 1200)), child('B_4_1.b3dm', SEOUL)]),
        'Seoul/near.json': document([child('deeper.json', SEOUL), child('B_4_2.b3dm', SEOUL)]),
        'Seoul/deeper.json': document([child('B_4_3.b3dm', SEOUL)]),
        'Seoul/next.json': document([child('B_4_4.b3dm', offset(*SEOUL, 900))]),
        'Far/tileset.json': document([child('B_4_5.b3dm', far)])}


def provider(documents, asked, wait=None):
    async def upstream(request):
        path = str(request.url).split(vworld.TILES3D_URL)[1]
        asked.append(path)
        if wait is not None:
            await wait(path)
        return httpx.Response(200, json=documents[path]) if path in documents else httpx.Response(404)
    return httpx.MockTransport(upstream)


def test_the_first_look_at_a_new_place_starts_a_walk_of_its_documents(tmp_path):
    asked = []

    async def run():
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=VWorldTileRecords(tmp_path),
                              transport=provider(new_place(), asked))
        assert await asyncio.wait_for(client.tile_index(12698, 3756, 'bc'), 2) is None, 'the page is not made to wait for it'
        await asyncio.wait_for(asyncio.gather(*client._walks.values()), 5)
        assert asked == [ROOT, 'Seoul/tileset.json', 'Seoul/near.json', 'Seoul/deeper.json', 'Seoul/next.json', 'Seoul/gone.json'], \
            'nearest first, down to the last part, without the district out of reach and without a single mesh'
        ready = json.loads(gzip.decompress((await client.tile_index(12698, 3756, 'bc')).content))
        assert [url.split('?')[0].split('/3d/')[1] for url in ready] == [ROOT, 'Seoul/tileset.json', 'Seoul/near.json',
                                                                         'Seoul/next.json', 'Seoul/deeper.json']
        assert len(asked) == 6 and not client._walks, 'what a walk has just not found is not asked for at every look'
        before = list(asked)
        for path in new_place():
            if path != 'Far/tileset.json':
                await client.tiles3d_payload(path, codec='bc')
        assert asked == before, 'the page finds every document it comes to'
        await client.aclose()

    asyncio.run(run())


def test_a_walk_takes_one_lane_and_shares_its_requests_with_the_page(tmp_path):
    asked, active = [], []

    async def run():
        release = asyncio.Event()

        async def wait(path):
            active.append(path)
            peak.append(len(active))
            await release.wait()
            active.remove(path)

        peak = []
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=VWorldTileRecords(tmp_path),
                              transport=provider(new_place(), asked, wait))
        for east in (12698, 12699, 12700):
            assert await client.tile_index(east, 3756, 'bc') is None
        assert len(client._walks) == 2, 'two places at a time are enough'
        while not asked:
            await asyncio.sleep(0)
        page = asyncio.create_task(client.tiles3d_payload(ROOT, codec='bc'))
        await asyncio.sleep(.02)
        assert asked == [ROOT], 'both walks and the page wait for the one request'
        assert client.live_tile_requests() > 0, 'the idle preparation stays away meanwhile'
        release.set()
        assert (await asyncio.wait_for(page, 5)).kind == 'application/json'
        await asyncio.wait_for(asyncio.gather(*client._walks.values()), 5)
        assert max(peak) <= 2 and len(set(asked)) == len(asked)
        await client.aclose()

    asyncio.run(run())


def test_a_walk_asks_for_nothing_more_once_the_provider_wants_a_pause(tmp_path):
    asked, documents = [], new_place()

    def upstream(request):
        path = str(request.url).split(vworld.TILES3D_URL)[1]
        asked.append(path)
        return httpx.Response(429) if path == 'Seoul/near.json' else httpx.Response(200, json=documents[path])

    async def run():
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=VWorldTileRecords(tmp_path),
                              transport=httpx.MockTransport(upstream))
        await client.tile_index(12698, 3756, 'bc')
        await asyncio.wait_for(asyncio.gather(*client._walks.values()), 5)
        assert asked == [ROOT, 'Seoul/tileset.json', 'Seoul/near.json'], 'its neighbours were only a guess'
        await client.tile_index(12699, 3756, 'bc')
        await asyncio.wait_for(asyncio.gather(*client._walks.values()), 5)
        assert len(asked) == 3, 'nor does a walk of another place'
        await client.tiles3d_payload('Seoul/next.json', codec='bc')
        assert asked[3:] == ['Seoul/next.json'], 'a page still gets what it asks for itself'
        await client.aclose()

    asyncio.run(run())


def test_a_stop_ends_a_walk(tmp_path):
    asked = []

    async def run():
        async def never(path):
            await asyncio.Event().wait()

        client = VWorldClient(None, '', public_tiles_only=True, tile_records=VWorldTileRecords(tmp_path),
                              transport=provider(new_place(), asked, never))
        await client.tile_index(12698, 3756, 'bc')
        while not asked:
            await asyncio.sleep(0)
        await asyncio.wait_for(client.aclose(), 5)
        assert not client._walks and not client._tiles_pending and asked == [ROOT]
        await client.tile_index(12698, 3756, 'bc')
        assert not client._walks, 'and none begins after it'

    asyncio.run(run())


@pytest.mark.parametrize('broken', [{'root': None}, {'root': {'children': [{'content': {'uri': 'https://elsewhere.test/a.json'}}]}}])
def test_a_walk_ends_quietly_at_a_document_it_cannot_read(tmp_path, broken):
    async def run():
        client = VWorldClient(None, '', public_tiles_only=True, tile_records=VWorldTileRecords(tmp_path),
                              transport=provider({ROOT: broken}, []))
        assert await client.tile_index(12698, 3756, 'bc') is None
        assert await asyncio.gather(*client._walks.values()) == [None]
        await client.aclose()

    asyncio.run(run())
