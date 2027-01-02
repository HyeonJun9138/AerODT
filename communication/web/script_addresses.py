"""Addresses for the page's scripts and linked styles that name their content.

A visit to the map used to ask for all of its 385 scripts again, only to hear that
none had changed: four seconds on a line of 40 ms. A browser keeps a script for good
once its address says what is in it, so the page is sent out with an import map that
gives every script such an address (`globe.js?h=6f1c09a2b7d4`). A script that has
changed gets another address and is asked for; nothing old can be shown by mistake.
"""
import hashlib
import json
import os
import re

MARK = "h"
KEPT = "private, max-age=31536000, immutable"
# The pictures of the entry scenes stand on every page of a visit, before the sign-in (simulation_host/access_forms.py) and
# after it, under one address. Asked for again once an hour, they are at hand in the first frame of the next page; a changed
# picture comes under a new name.
SCENES, SCENES_KEPT = "shell/scenes/", "private, max-age=3600"

_MAP = re.compile(r'(<script type="importmap">)(.*?)(</script>)', re.DOTALL)
# Tags that load a script themselves: the browser does not look those up in the map.
_TAG = re.compile(r'(<(?:script type="module"|link rel="modulepreload")[^>]*?\s(?:src|href)=")(/[^"?#]+\.js)(")')
_STYLE = re.compile(r'(<link rel="stylesheet"[^>]*?\shref=")(/[\w./-]+\.css)(?:\?v=[\w.-]+)?(")')
# One mark per version of a file, for every page and every program in this process.
_marks = {}


def _version(stat):
    return stat.st_mtime_ns, stat.st_size


class ScriptAddresses:
    """`folders` and `files`: public address to where it lies on the disk. Two addresses may
    lead to one folder (/static, /platform/web): the first one given is the one that is used."""

    def __init__(self, folders, files=None, *, bundle=None):
        self.bundle = bundle
        self.folders = {address: os.path.realpath(folder) for address, folder in folders.items()}
        self.files = {address: os.path.realpath(file) for address, file in (files or {}).items()}

    @staticmethod
    def _resources(folder):
        try:
            with os.scandir(folder) as entries:
                entries = list(entries)
        except OSError:
            return  # gone or locked while the program is updated: the page opens, with plain addresses for these
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                yield from ScriptAddresses._resources(entry.path)
            elif entry.name.endswith((".js", ".css")) and entry.is_file(follow_symlinks=False):
                yield entry

    @staticmethod
    def _mark(entry):
        # Read between two looks: a file written meanwhile keeps its plain address for now.
        path = os.fspath(entry)
        try:
            # A fresh scandir already supplied the version on Windows.
            before = entry.stat(follow_symlinks=False) if isinstance(entry, os.DirEntry) else os.stat(path)
            known = _marks.get(path)
            if known and known[0] == _version(before):
                return known[1:]
            with open(path, "rb") as source:
                body = source.read()
                if _version(os.fstat(source.fileno())) != _version(before):
                    return None
        except OSError:
            return None
        mark = hashlib.blake2b(body, digest_size=6).hexdigest()
        digest = hashlib.sha256(body).hexdigest()
        _marks[path] = (_version(before), mark, digest)
        return mark, digest

    def addresses(self, styles=()):
        """Scripts and only the local style sheets referenced by the document."""
        used, found, folders = {}, {}, {}
        for prefix, folder in self.folders.items():
            # Aliased URLs should not double the directory scans and calls to stat.
            if folder not in folders:
                folders[folder] = list(self._resources(folder))
            for entry in folders[folder]:
                path = entry.path
                address = prefix.rstrip("/") + path[len(folder):].replace(os.sep, "/")
                if path.endswith(".js") or address in styles:
                    found[address] = entry
        found.update({address: path for address, path in self.files.items()
                      if path.endswith(".js") or (path.endswith(".css") and address in styles)})
        result, digests = {}, {}
        for address, entry in found.items():
            path = os.fspath(entry)
            if path not in used:
                mark = self._mark(entry)
                used[path] = (f"{address}?{MARK}={mark[0]}", mark[1]) if mark else None
            if used[path]:
                result[address], digests[address] = used[path]
        if self.bundle:
            self.bundle.apply(digests, result)
        return result

    def page(self, html):
        """The page with its scripts under today's addresses. Without an import map it stays as it is."""
        found = _MAP.search(html)
        if not found:
            return html
        styles = {tag[2] for tag in _STYLE.finditer(html)}
        addresses = self.addresses(styles)
        stylesheets = {path: addresses.pop(path) for path in styles if path in addresses}
        content = json.loads(found[2])
        content["imports"] = {**content.get("imports", {}), **addresses}
        html = (html[:found.start(2)] + json.dumps(content, ensure_ascii=False, separators=(",", ":"))
                + html[found.end(2):])
        html = _STYLE.sub(lambda tag: tag[1] + stylesheets[tag[2]] + tag[3] if tag[2] in stylesheets else tag[0], html)
        return _TAG.sub(lambda tag: tag[1] + addresses.get(tag[2], tag[2]) + tag[3], html)


def names_its_content(scope, path, stat):
    """Whether this request carries the mark of exactly this version of the file."""
    query = scope.get("query_string", b"")
    if not query.startswith(b"h="):
        return False
    known = _marks.get(str(path))
    return bool(known) and known[0] == _version(stat) and query == f"{MARK}={known[1]}".encode()
