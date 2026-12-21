"""Opt-in operator storage for a desktop installation, never inferred from a partial copy."""
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import stat
from uuid import uuid4


IDENTIFIER = re.compile(r"[a-f0-9]{32}")


def atomic_json(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temp = path.with_name("." + uuid4().hex + ".tmp")
    try:
        with temp.open("xb") as stream:
            stream.write(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf8"))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def plain(path):
    """Reject links and NTFS junctions, including dangling ones."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    if (getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode))):
        raise ValueError("Links and device files are not workspace data")
    return True


@dataclass(frozen=True)
class Installation:
    program: Path

    def __post_init__(self):
        object.__setattr__(self, "program", Path(self.program).resolve())

    @property
    def original(self):
        return self.program / "data/workspace"

    @property
    def data(self):
        return self.program.with_name(self.program.name + "_Data")

    @property
    def cache(self):
        return self.program.with_name(self.program.name + "_Cache")

    @property
    def host(self):
        return self.data / "host"

    @property
    def active(self):
        return self.data / "active.json"

    @property
    def anchor(self):
        return self.original / ".aerodt-storage"

    def generation(self, name):
        if not isinstance(name, str) or not IDENTIFIER.fullmatch(name):
            raise ValueError("Invalid storage generation")
        return Storage(self.program, name)


@dataclass(frozen=True)
class Storage(Installation):
    name: str

    @property
    def workspace(self):
        return self.data / "workspaces" / self.name

    def validate(self):
        for path in (self.data, self.host, self.cache, self.data / "workspaces", self.workspace,
                     self.workspace / "settings", self.workspace / "settings/identity"):
            if not plain(path) or not path.is_dir():
                raise FileNotFoundError("Missing storage directory")
        accounts = self.workspace / "settings/identity/accounts.sqlite3"
        if not plain(accounts) or not accounts.is_file() or not accounts.stat().st_size:
            raise FileNotFoundError("Missing member database")

    def publish(self):
        self.validate()
        atomic_json(self.active, {"schema": 1, "workspace": self.name, "program": str(self.program)})
        if not self.anchor.is_file():
            atomic_json(self.anchor, {"schema": 1})


def active_storage(root):
    site = Installation(root)
    if not plain(site.data) or not plain(site.active):
        if plain(site.anchor):
            raise FileNotFoundError("Configured operator data missing. Refusing an empty or stale workspace.")
        return None
    info = json.loads(site.active.read_bytes())
    if not isinstance(info, dict) or info.get("schema") != 1 or info.get("program") != str(site.program):
        raise ValueError("Storage belongs to a different installation")
    storage = site.generation(info.get("workspace"))
    storage.validate()
    return storage


def operator_workspace(root):
    storage = active_storage(root)
    return storage.workspace if storage else Path(root) / "data/workspace"


def host_workspace(root):
    storage = active_storage(root)
    return storage.host if storage else Path(root) / "data/workspace"


def tile_cache(root):
    storage = active_storage(root)
    return storage.cache if storage else Path(root) / "data/workspace/cache"
