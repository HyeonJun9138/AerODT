"""Read the files of a previous operator installation without moving the originals."""
from contextlib import closing
import errno
import hashlib
from pathlib import Path
import shutil
import sqlite3
import time

from data.simulation.storage_layout import plain


DATABASES = {".sqlite", ".sqlite3", ".db", ".mbtiles", ".gpkg"}
TREES = frozenset(("settings", "simulation", "sessions", "vehicle_twin", "airspace", "collection",
                   "live_ingestion", "aam_watch", "models", "terrain", "imagery", "space_assets",
                   "web_libraries", "physical_uam", "reports", "prediction", "logs"))


def require_space(folder, size=0):
    """Leave room for the live server, SQLite commits and error reporting."""
    if shutil.disk_usage(folder).free < size + 1024**3:
        raise OSError(errno.ENOSPC, "Insufficient storage space")


def eligible(parts):
    if parts[0] not in TREES or len(parts) < 2:
        return False
    if parts[0] == "logs" and parts[1] != "runs":
        return False
    if parts[0] == "imagery" and parts[1] == "vworld_z19_cache":
        return False
    if parts[0] == "settings" and parts[1] == "providers" and not parts[-1].endswith(".dpapi"):
        return False
    return (not any(v.lower() in ("cache", "__pycache__", ".git") or v.lower().startswith("mumt") for v in parts)
            and not parts[-1].lower().endswith(("-wal", "-shm", "-journal", ".tmp", ".part", ".seeding",
                                              ".pending", ".lock", ".vwcache", ".pyc")))


def check_sidecar(path):
    if path.name.endswith(("-wal", "-journal")):
        db = path.with_name(path.name.rsplit("-", 1)[0])
        if db.suffix.lower() in DATABASES and not plain(db) and plain(path) and path.stat().st_size:
            raise ValueError("Found a detached SQLite journal")


def file_hash(path):
    with path.open("rb") as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def check_database(path):
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro&immutable=1", uri=True)) as db:
        if db.execute("PRAGMA quick_check(1)").fetchone() != ("ok",):
            raise ValueError("SQLite integrity check failed")


def copy_database(source, destination):
    """Capture committed WAL pages with a bounded wait on busy databases."""
    if destination.exists() or not plain(source) or source.stat().st_size == 0:
        raise ValueError("Invalid database copy")
    wal = Path(str(source) + "-wal")
    require_space(destination.parent, source.stat().st_size + (wal.stat().st_size if plain(wal) else 0))
    deadline = time.monotonic() + 120

    def progress(status, remaining, total):
        if time.monotonic() > deadline:
            raise TimeoutError("Database remained busy")

    with closing(sqlite3.connect(source.as_uri()+"?mode=ro", uri=True, timeout=5)) as live, \
            closing(sqlite3.connect(destination)) as copy:
        live.backup(copy, pages=1024, progress=progress, sleep=0.05)
        copy.execute("PRAGMA journal_mode=DELETE")
    check_database(destination)
