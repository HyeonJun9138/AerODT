"""Raw ingress ownership. The optional disk cache is never a current twin state.

A persisted source keeps two things on disk. `<source>.json` is the newest copy,
read back at start so a restart shows what was last received without asking
the provider again. `archive/<source>-YYYYMMDD.json.gz` keeps the last copy of
each of the last few days (ARCHIVE_DAYS), so losing or damaging the newest copy
- a cleanup, a crash mid-write - still leaves orbits to draw from while the
provider is refusing or out of reach. An archive file is also a saved GP
catalogue that `--saved-satellites` opens as it is (data/ingestion/saved_gp.py).
"""
import gzip
import json
import math
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from types import MappingProxyType

ARCHIVE_DAYS = 3
_SOURCE = re.compile(r"[a-zA-Z0-9_-]+")


def freeze(value):
    if isinstance(value, dict):
        return MappingProxyType({key: freeze(item) for key, item in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(freeze(item) for item in value)
    return value


@dataclass(frozen=True)
class SourceRecord:
    source: str
    payload: object
    received_time: float
    format: str
    provenance: str


class SourceRecords:
    def __init__(self, cache_directory=None, archive_days=ARCHIVE_DAYS):
        self._records = {}
        self._cache_directory = Path(cache_directory) if cache_directory else None
        self._archive_days = max(0, int(archive_days))
        # The newest copy on disk as this process last wrote or read it (refresh).
        self._seen = {}

    def register(self, source, payload, received_time, *, format, provenance="live", persist=False):
        if not _SOURCE.fullmatch(source) or not math.isfinite(received_time):
            raise ValueError("Invalid source identifier or timestamp")
        old = self._records.get(source)
        if old and old.received_time > received_time:
            return old
        record = SourceRecord(source, freeze(payload), float(received_time), format, provenance)
        if persist and self._cache_directory:
            self._cache_directory.mkdir(parents=True, exist_ok=True)
            path = self._cache_directory / f"{source}.json"
            temporary = path.with_suffix(".tmp")
            temporary.write_text(json.dumps(dict(source=source, payload=payload,
                received_time=received_time, format=format, provenance=provenance),
                ensure_ascii=False, allow_nan=False), encoding="utf-8")
            temporary.replace(path)
            self._seen[source] = self._stamp(path)
            self._archive(source, payload, float(received_time), format, provenance)
        self._records[source] = record
        return record

    @staticmethod
    def _stamp(path):
        try:
            return path.stat().st_mtime_ns
        except OSError:
            return None

    def refresh(self, source):
        """A newer copy than the one held, saved by another process since this
        one last looked, or None.

        Every process on a computer shares one request schedule for a provider
        (collection_guard), so only one of them downloads each update. The
        others take that download from where it was saved instead of drawing
        from an older copy until their own turn, which may never come. Cheap
        enough to ask every few seconds: the file is opened only when it has
        changed."""
        if not self._cache_directory or not _SOURCE.fullmatch(source):
            return None
        path = self._cache_directory / f"{source}.json"
        stamp = self._stamp(path)
        if stamp is None or stamp == self._seen.get(source):
            return None
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            return None  # being swapped in at this moment: looked at again next time
        self._seen[source] = stamp
        try:
            document = json.loads(text)
            held = self._records.get(source)
            if document["source"] != source or (held and float(document["received_time"]) <= held.received_time):
                return None
            return self.register(**document)
        except (ValueError, KeyError, TypeError):
            return None  # a damaged copy stays unread until it is written again

    def latest(self, source):
        return self._records.get(source)

    def records(self):
        return tuple(self._records.values())

    def discard(self, source):
        """Forget a source's raw record. A live provider that replaces a saved
        bootstrap uses this so the same objects are not carried by both."""
        return self._records.pop(source, None) is not None

    def restore(self, source):
        """The newest copy on disk, or failing that the newest readable archive."""
        if not self._cache_directory:
            return None
        if not _SOURCE.fullmatch(source):
            raise ValueError("Invalid source identifier")
        path = self._cache_directory / f"{source}.json"
        if not path.exists():
            return self._restore_archive(source)
        try:
            stamp = self._stamp(path)
            record = json.loads(path.read_text(encoding="utf-8"))
            if record["source"] != source:
                raise ValueError("Source mismatch in cache")
            self._seen[source] = stamp
            return self.register(**record)
        except (OSError, ValueError, KeyError, TypeError):
            archived = self._restore_archive(source)
            if archived is None:
                raise
            return archived

    def archives(self, source):
        """This source's archive files, newest first."""
        if not self._cache_directory or not _SOURCE.fullmatch(source):
            return []
        pattern = re.compile(rf"{re.escape(source)}-\d{{8}}\.json\.gz")
        try:
            return sorted((path for path in (self._cache_directory / "archive").iterdir()
                           if pattern.fullmatch(path.name)), reverse=True)
        except OSError:
            return []

    def _archive(self, source, payload, received_time, format, provenance):
        """One compressed copy per UTC day, the newest few days kept. A fallback
        only: failing to write it never stops the live record."""
        if not self._archive_days:
            return
        stamp = datetime.fromtimestamp(received_time, timezone.utc)
        folder = self._cache_directory / "archive"
        path = folder / f"{source}-{stamp:%Y%m%d}.json.gz"
        temporary = path.with_name(path.name + ".tmp")
        try:
            folder.mkdir(parents=True, exist_ok=True)
            with gzip.open(temporary, "wt", encoding="utf-8", compresslevel=6) as stream:
                json.dump({"source": source, "format": format, "provenance": provenance,
                           "received_time": received_time,
                           "fetched_at": stamp.isoformat().replace("+00:00", "Z"),
                           "items": payload}, stream, ensure_ascii=False, allow_nan=False)
            temporary.replace(path)
            for old in self.archives(source)[self._archive_days:]:
                old.unlink(missing_ok=True)
        except (OSError, TypeError, ValueError):
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass

    def _restore_archive(self, source):
        for path in self.archives(source):
            try:
                with gzip.open(path, "rt", encoding="utf-8") as stream:
                    document = json.load(stream)
                if document.get("source") != source or not isinstance(document.get("items"), list) \
                        or not document["items"]:
                    continue
                return self.register(source, document["items"], float(document["received_time"]),
                                     format=document["format"], provenance=document.get("provenance", "live"))
            except (OSError, ValueError, KeyError, TypeError, EOFError):
                continue
        return None
