"""Optional prebuilt dashboard entries. Source modules remain the fallback."""
import hashlib
import json
import os
import re


_CHUNK = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9._-]*-[a-zA-Z0-9_-]{8}\.js")


def _verified(path, expected):
    with open(path, "rb") as stream:
        stat = os.fstat(stream.fileno())
        matches = hashlib.sha256(stream.read()).hexdigest() == expected
        after = os.fstat(stream.fileno())
    if not matches or (stat.st_mtime_ns, stat.st_size) != (after.st_mtime_ns, after.st_size):
        raise ValueError("Incomplete browser build")
    return stat.st_mtime_ns, stat.st_size


class ScriptBundle:
    """Load a single, complete build. Never mount its working directory."""
    @classmethod
    def load(cls, folder):
        try:
            data = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
            if data["format"] == 1:
                return cls(folder, data["entries"], data["sources"], data["files"])
        except (OSError, TypeError, KeyError, ValueError):
            pass
        return None

    def __init__(self, folder, entries, sources, files):
        if not all(isinstance(group, dict) and group for group in (entries, sources, files)):
            raise ValueError("Incomplete browser build")
        if any(address not in sources or name not in files for address, name in entries.items()):
            raise ValueError("Unknown entry")
        self.files, self.versions = {}, {}
        for name, digest in files.items():
            if not _CHUNK.fullmatch(name):
                raise ValueError("Invalid chunk name")
            path = folder / name
            if path.is_symlink():
                raise ValueError("Invalid chunk location")
            self.versions[str(path)] = _verified(path, digest)
            self.files["bundles/" + name] = path
        self.entries = entries
        self.sources = sources

    def keeps(self, path, stat):
        return self.versions.get(str(path)) == (stat.st_mtime_ns, stat.st_size)

    def apply(self, digests, addresses):
        # Compare the same bytes that generated each public module address.
        if any(digests.get(source) != digest or source not in addresses for source, digest in self.sources.items()):
            return
        try:
            if not all(self.keeps(path, os.stat(path)) for path in self.versions):
                return
        except OSError:
            return
        replacements = {addresses[key]: "/static/bundles/" + name for key, name in self.entries.items()}
        for alias, url in addresses.items():
            if url in replacements:
                addresses[alias] = replacements[url]
