"""Bounded saved public display tiles, never credentials or current twin state.

Communication supplies an opaque versioned key and already-compressed bytes.
Data owns atomic files, expiry, corruption checks and disk eviction. Call these
blocking methods from a worker, not the web event loop.
"""
import hashlib
import os
import re
import shutil
import stat
import struct
import tempfile
import threading
import time
from collections import OrderedDict
from pathlib import Path

HEADER = struct.Struct("<8sdI32s")
MAGIC = b"AEROVW1\0"
# Public, versioned 3D tiles only. Reuse a year's worth of visits on the
# larger server. Existing records keep their original absolute deadline.
MAX_TTL_SECONDS = 365 * 24 * 3600
NAME = re.compile(r"[0-9a-f]{64}\.vwcache")


class VWorldTileRecords:
    def __init__(self, directory, *, max_bytes=256 * 1024 * 1024 * 1024, max_entries=1_048_576,
                 max_entry_bytes=48 * 1024 * 1024, clock=time.time, waiting_bytes=64 * 1024 * 1024, waiting_entries=256):
        self.directory = Path(directory).resolve()
        self.max_bytes = max_bytes
        self.max_entries = max_entries
        self.max_entry_bytes = max_entry_bytes
        self.clock = clock
        self._writer = threading.Lock()
        # A reader only competes with operations on its bucket, never the
        # directory scan. A writer takes at most one bucket, after _writer.
        self._entries = tuple(threading.Lock() for _ in range(64))
        # (bytes, entries) on disk as of the last scan plus this process's own
        # writes. A write scans the directory only when this passes a limit
        # (or for the first write), then evicts to 95%: at 262,144 files a
        # scan per write would stall subsequent downloads for seconds.
        self._usage = None
        # Copies taken by `put_later` that no file holds yet, the oldest first.
        self.waiting_bytes = waiting_bytes
        self.waiting_entries = waiting_entries
        self._handed = OrderedDict()
        self._handed_bytes = 0
        self._handed_lock = threading.Lock()

    def _path(self, key):
        return self.directory / (hashlib.sha256(key.encode()).hexdigest() + ".vwcache")

    def _entry_lock(self, path):
        return self._entries[int(path.name[:2], 16) % len(self._entries)]

    def _remove(self, path):
        # Only files owned by this cache; never follow links or delete trees.
        if path.parent.resolve() == self.directory and NAME.fullmatch(path.name) and not path.is_symlink():
            path.unlink(missing_ok=True)

    def put_later(self, key, data):
        """Take a copy for `write_waiting` to write; False when too many are waiting already.

        `get` and `has` know the copy from here on. Quick enough for the event loop. A crash loses
        what is waiting, and it is fetched again; an orderly stop writes it first."""
        with self._handed_lock:
            size = len(data) - len(self._handed.get(key, b""))
            if self._handed and (self._handed_bytes + size > self.waiting_bytes
                                 or key not in self._handed and len(self._handed) >= self.waiting_entries):
                return False
            self._handed[key] = data
            self._handed_bytes += size
        return True

    def waiting(self):
        """How many copies no file holds yet."""
        return len(self._handed)

    def _written(self, key):
        self._handed_bytes -= len(self._handed.pop(key))

    def write_waiting(self):
        """Write every copy taken by `put_later`, the oldest first; returns when none is left."""
        while True:
            with self._handed_lock:
                if not self._handed:
                    return
                key, data = next(iter(self._handed.items()))
            try:
                self._write(key, data, MAX_TTL_SECONDS, handed=True)
            finally:
                with self._handed_lock:
                    # It can have been handed over anew, or put directly, while this one was written.
                    if self._handed.get(key) is data:
                        self._written(key)

    def get(self, key):
        with self._handed_lock:
            handed = self._handed.get(key)
        if handed is not None:
            return handed, MAX_TTL_SECONDS
        path = self._path(key)
        try:
            with self._entry_lock(path):
                if path.is_symlink():
                    return None
                with path.open("rb") as stream:
                    magic, expires, size, digest = HEADER.unpack(stream.read(HEADER.size))
                    remaining = expires - self.clock()
                    valid = magic == MAGIC and 0 < remaining <= MAX_TTL_SECONDS and size <= self.max_entry_bytes
                    data = stream.read(size + 1) if valid else b""
                if not valid or len(data) != size or hashlib.sha256(data).digest() != digest:
                    self._remove(path)
                    return None
                try:
                    os.utime(path, None)  # LRU; expiry remains in the header.
                except OSError:
                    pass  # A read-only file is still a valid hit.
                return data, remaining
        except (OSError, ValueError, struct.error):
            return None

    def has(self, key):
        """Whether a live, well-formed entry exists; reads the header only."""
        if key in self._handed:
            return True
        path = self._path(key)
        try:
            with self._entry_lock(path):
                info = os.stat(path, follow_symlinks=False)
                if not stat.S_ISREG(info.st_mode):
                    return False
                with path.open("rb") as stream:
                    header = stream.read(HEADER.size)
            magic, expires, size, _ = HEADER.unpack(header)
            remaining = expires - self.clock()
            return (magic == MAGIC and 0 < remaining <= MAX_TTL_SECONDS and size <= self.max_entry_bytes
                    and info.st_size == HEADER.size + size)
        except (OSError, ValueError, struct.error):
            return False

    def put(self, key, data, ttl=MAX_TTL_SECONDS):
        with self._handed_lock:
            if key in self._handed:
                self._written(key)  # this copy is the newer one
        self._write(key, data, ttl)

    def free_bytes(self):
        """What is still free on the disk that holds the folder; 0 when nobody can say."""
        place = self.directory
        while not place.is_dir() and place != place.parent:
            place = place.parent  # the folder comes with its first tile
        try:
            return shutil.disk_usage(place).free
        except OSError:
            return 0

    def learn_usage(self):
        """Count what the folder holds, once, so that no write has to while something waits for it.

        About 3 microseconds a file, 0.4 s for the 147,000 of a server that has run for months."""
        try:
            with self._writer:
                if self._usage is None and self.directory.is_dir():
                    self._sweep()
        except OSError:
            pass

    def _write(self, key, data, ttl, *, handed=False):
        if not 0 < ttl <= MAX_TTL_SECONDS or len(data) > self.max_entry_bytes or len(data) + HEADER.size > self.max_bytes:
            return
        temporary = None
        try:
            with self._writer:
                if handed and self._handed.get(key) is not data:
                    return  # a newer copy came while this one waited for its turn
                self.directory.mkdir(parents=True, exist_ok=True)
                header = HEADER.pack(MAGIC, self.clock() + ttl, len(data), hashlib.sha256(data).digest())
                # Only our abandoned staging files, never arbitrary workspace
                # files. Fresh staging files may belong to another process.
                with tempfile.NamedTemporaryFile(dir=self.directory, prefix="vworld_tile_", suffix=".tmp", delete=False) as stream:
                    temporary = Path(stream.name)
                    stream.write(header)
                    stream.write(data)
                target = self._path(key)
                with self._entry_lock(target):
                    try:
                        replaced = os.stat(target, follow_symlinks=False).st_size
                    except OSError:
                        replaced = None
                    os.replace(temporary, target)
                    temporary = None
                if self._usage is not None:
                    written = HEADER.size + len(data)
                    size, count = self._usage
                    size, count = size + written - (replaced or 0), count + (replaced is None)
                    if size <= self.max_bytes and count <= self.max_entries:
                        self._usage = (size, count)
                        return
                self._sweep()
        except OSError:
            pass  # An unwritable/full cache must never break the live map.
        finally:
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    pass

    def _sweep(self):
        """Learn what the folder holds and evict down to its limits. Under `_writer`."""
        entries = []
        # On Windows DirEntry already carries size/time from directory
        # enumeration. Path.is_symlink + Path.stat reopened EVERY file
        # for EVERY downloaded tile under this lock (hundreds of ms).
        # Keep exact disk limits/LRU without those O(n) extra syscalls.
        stale_before = time.time() - 3600
        with os.scandir(self.directory) as listing:
            for entry in listing:
                if entry.is_symlink() or not entry.is_file(follow_symlinks=False):
                    continue
                owned = NAME.fullmatch(entry.name)
                staging = entry.name.startswith('vworld_tile_') and entry.name.endswith('.tmp')
                if not owned and not staging:
                    continue
                info = entry.stat(follow_symlinks=False)
                if owned:
                    entries.append((info.st_mtime_ns, entry.name, info.st_size))
                elif info.st_mtime < stale_before:
                    (self.directory / entry.name).unlink(missing_ok=True)
        size = sum(item[2] for item in entries)
        count = len(entries)
        if size <= self.max_bytes and count <= self.max_entries:
            self._usage = (size, count)
            return
        # Over a limit: down to 95% of it, so the next scan is thousands
        # of writes away rather than the next one. Small caches (under
        # 1,000 entries) keep exact limits.
        if self.max_entries >= 1000:
            keep_bytes = self.max_bytes - self.max_bytes // 20
            keep_count = self.max_entries - self.max_entries // 20
        else:
            keep_bytes, keep_count = self.max_bytes, self.max_entries
        entries.sort()
        for _, name, amount in entries:
            if size <= keep_bytes and count <= keep_count:
                break
            path = self.directory / name
            with self._entry_lock(path):
                self._remove(path)
            size -= amount
            count -= 1
        self._usage = (size, count)
