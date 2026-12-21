import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from data.ingestion.vworld_tiles import MAX_TTL_SECONDS, VWorldTileRecords, HEADER


def test_restart_reuses_bytes_but_does_not_extend_expiry(tmp_path):
    clock = [100]
    records = VWorldTileRecords(tmp_path, clock=lambda: clock[0])
    records.put('v5:Seoul/parent.b3dm:overview', b'compressed-tile', ttl=10)
    clock[0] = 106
    restarted = VWorldTileRecords(tmp_path, clock=lambda: clock[0])
    assert restarted.get('v5:Seoul/parent.b3dm:overview') == (b'compressed-tile', 4)
    assert restarted.get('v5:Seoul/parent.b3dm:full') is None
    assert restarted.get('v6:Seoul/parent.b3dm:overview') is None
    clock[0] = 111
    assert restarted.get('v5:Seoul/parent.b3dm:overview') is None
    assert not list(tmp_path.glob('*.vwcache'))


def test_corrupt_and_oversized_files_are_cache_misses_not_bad_responses(tmp_path):
    records = VWorldTileRecords(tmp_path, max_entry_bytes=16)
    records.put('a', b'abc')
    path = records._path('a')
    data = path.read_bytes()
    path.write_bytes(data[:-1] + b'x')
    assert records.get('a') is None
    records.put('large', b'a' * 17)
    assert records.get('large') is None
    path.write_bytes(b'broken')
    assert records.get('a') is None


def test_byte_and_entry_limits_evict_only_owned_files(tmp_path):
    records = VWorldTileRecords(tmp_path, max_bytes=2 * (HEADER.size + 20), max_entries=2)
    unrelated = tmp_path / 'keep.txt'
    unrelated.write_text('not a tile')
    for key in ['a', 'b']:
        records.put(key, b'x' * 20)
    old = time.time() - 100
    os.utime(records._path('a'), (old, old))
    records.put('c', b'x' * 20)
    assert records.get('a') is None
    assert records.get('b')[0] == b'x' * 20
    assert sum(p.stat().st_size for p in tmp_path.glob('*.vwcache')) <= records.max_bytes
    assert unrelated.read_text() == 'not a tile'
    assert not list(tmp_path.glob('*.tmp'))


def test_arbitrary_key_cannot_escape_cache_directory(tmp_path):
    records = VWorldTileRecords(tmp_path / 'tiles')
    key = '../../project_support/outside/https://example.test/x?secret=not-a-real-key'
    records.put(key, b'data')
    path = records._path(key)
    assert path.parent == records.directory
    assert key not in path.name
    assert records.get(key)[0] == b'data'


def test_unwritable_cache_is_optional(tmp_path):
    file = tmp_path / 'not-a-directory'
    file.write_text('keep')
    records = VWorldTileRecords(file)
    records.put('a', b'data')
    assert records.get('a') is None
    assert file.read_text() == 'keep'


def test_saved_buildings_still_load_during_first_write_scan(tmp_path, monkeypatch):
    VWorldTileRecords(tmp_path).put('seoul', b'resident')
    records = VWorldTileRecords(tmp_path)
    started, finish = threading.Event(), threading.Event()
    scandir = os.scandir

    def slow_scan(path):
        started.set()
        assert finish.wait(5)
        return scandir(path)

    monkeypatch.setattr(os, 'scandir', slow_scan)
    with ThreadPoolExecutor(max_workers=3) as pool:
        writer = pool.submit(records.put, 'new', b'downloaded')
        try:
            assert started.wait(3)
            assert pool.submit(records.get, 'seoul').result(timeout=1)[0] == b'resident'
            assert pool.submit(records.has, 'seoul').result(timeout=1)
        finally:
            finish.set()
        writer.result()
    assert records.get('new')[0] == b'downloaded'


def test_a_failed_lru_touch_does_not_force_another_download(tmp_path, monkeypatch):
    records = VWorldTileRecords(tmp_path)
    records.put('yeouido', b'display')

    def locked(*args, **kwargs):
        raise PermissionError('locked timestamp')

    monkeypatch.setattr(os, 'utime', locked)
    assert records.get('yeouido')[0] == b'display'


def test_city_revisit_cache_has_a_bounded_server_sized_budget(tmp_path):
    records = VWorldTileRecords(tmp_path)
    assert records.max_bytes == 256 * 1024 * 1024 * 1024
    assert records.max_entries == 1_048_576


def test_new_tiles_last_one_year_and_keep_their_deadline_over_restarts(tmp_path):
    clock = [1000.0]
    records = VWorldTileRecords(tmp_path, clock=lambda: clock[0])
    day = 24 * 3600
    assert MAX_TTL_SECONDS == 365 * day
    records.put('year', b'tile')
    records.put('prior', b'previous', ttl=60 * day)
    clock[0] += 59 * day
    records = VWorldTileRecords(tmp_path, clock=lambda: clock[0])
    assert records.get('prior') == (b'previous', day)
    clock[0] += day
    assert not records.has('prior') and records.get('prior') is None
    clock[0] += 304 * day
    assert records.has('year') and records.get('year') == (b'tile', day)
    clock[0] += 24 * 3600
    assert not records.has('year') and records.get('year') is None
    records.put('too-long', b'tile', ttl=MAX_TTL_SECONDS + 1)
    assert records.get('too-long') is None


def test_eviction_scan_reuses_directory_metadata(tmp_path, monkeypatch):
    from pathlib import Path
    records = VWorldTileRecords(tmp_path)
    records.put('first', b'one')
    original = Path.stat
    def no_per_tile_stat(path, *args, **kwargs):
        assert path.suffix != '.vwcache', 'Do not reopen every cache file for every write'
        return original(path, *args, **kwargs)
    monkeypatch.setattr(Path, 'stat', no_per_tile_stat)
    records.put('second', b'two')
    assert records._path('second').read_bytes()[HEADER.size:] == b'two'


def test_scan_cleans_only_stale_staging_and_ignores_directories(tmp_path):
    records = VWorldTileRecords(tmp_path)
    stale = tmp_path / 'vworld_tile_old.tmp'
    fresh = tmp_path / 'vworld_tile_fresh.tmp'
    unrelated = tmp_path / 'unrelated.tmp'
    for path in (stale, fresh, unrelated):
        path.write_bytes(b'keep')
    os.utime(stale, (time.time()-7200, time.time()-7200))
    fake = tmp_path / ('a'*64 + '.vwcache')
    fake.mkdir()
    records.put('tile', b'content')
    assert not stale.exists()
    assert fresh.exists() and unrelated.exists() and fake.is_dir()
    assert records.get('tile')[0] == b'content'


def test_a_full_cache_does_not_rescan_the_directory_on_every_write(tmp_path, monkeypatch):
    records = VWorldTileRecords(tmp_path, max_bytes=10 ** 9, max_entries=1000)
    scans = []
    real = os.scandir
    monkeypatch.setattr(os, 'scandir', lambda path: scans.append(path) or real(path))
    for i in range(1000):
        records.put(f'k{i}', b'x' * 10)
    assert len(scans) == 1, 'only the first write learns what is on disk'
    records.put('k1000', b'x' * 10)
    # Count the files with the uninstrumented function. Path.glob may itself
    # call os.scandir, which would be mistaken for a third scan by the cache.
    with real(tmp_path) as files:
        assert sum(item.name.endswith('.vwcache') for item in files) == 950, 'over the limit: evict to 95%'
    assert len(scans) == 2
    records.put('k41', b'x' * 10)
    records.put('k41', b'y' * 10)
    assert len(scans) == 2, 'room left and a rewrite counts once'
    assert records.get('k41')[0] == b'y' * 10
