"""Addresses for the page's scripts that name their content.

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

_MAP = re.compile(r'(<script type="importmap">)(.*?)(</script>)', re.DOTALL)
# Tags that load a script themselves: the browser does not look those up in the map.
_TAG = re.compile(r'(<(?:script type="module"|link rel="modulepreload")[^>]*?\s(?:src|href)=")(/[^"?#]+\.js)(")')
# One mark per version of a file, for every page and every program in this process.
_marks = {}


def _version(stat):
    return stat.st_mtime_ns, stat.st_size


class ScriptAddresses:
    """`folders` and `files`: public address to where it lies on the disk. Two addresses may
    lead to one folder (/static, /platform/web): the first one given is the one that is used."""

    def __init__(self, folders, files=None):
        self.folders = {address: os.path.realpath(folder) for address, folder in folders.items()}
        self.files = {address: os.path.realpath(file) for address, file in (files or {}).items()}

    @staticmethod
    def _scripts(folder):
        try:
            with os.scandir(folder) as entries:
                entries = list(entries)
        except OSError:
            return  # gone or locked while the program is updated: the page opens, with plain addresses for these
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                yield from ScriptAddresses._scripts(entry.path)
            elif entry.name.endswith(".js"):
                yield entry.path

    @staticmethod
    def _mark(path):
        # Read between two looks: a file written meanwhile keeps its plain address for now.
        try:
            before = os.stat(path)
            known = _marks.get(path)
            if known and known[0] == _version(before):
                return known[1]
            with open(path, "rb") as source:
                mark = hashlib.blake2b(source.read(), digest_size=6).hexdigest()
                if _version(os.fstat(source.fileno())) != _version(before):
                    return None
        except OSError:
            return None
        _marks[path] = (_version(before), mark)
        return mark

    def addresses(self):
        """{every address a script can be asked by: the one that names its content}"""
        used, found = {}, {}
        for prefix, folder in self.folders.items():
            if not os.path.isdir(folder):
                continue
            for path in self._scripts(folder):
                address = prefix.rstrip("/") + path[len(folder):].replace(os.sep, "/")
                found[address] = path
        found.update({address: path for address, path in self.files.items() if path.endswith(".js")})
        result = {}
        for address, path in found.items():
            mark = self._mark(path)
            if mark:
                result[address] = f"{used.setdefault(path, address)}?{MARK}={mark}"
        return result

    def page(self, html):
        """The page with its scripts under today's addresses. Without an import map it stays as it is."""
        found = _MAP.search(html)
        if not found:
            return html
        addresses = self.addresses()
        content = json.loads(found[2])
        content["imports"] = {**content.get("imports", {}), **addresses}
        html = (html[:found.start(2)] + json.dumps(content, ensure_ascii=False, separators=(",", ":"))
                + html[found.end(2):])
        return _TAG.sub(lambda tag: tag[1] + addresses.get(tag[2], tag[2]) + tag[3], html)


def names_its_content(scope, path, stat):
    """Whether this request carries the mark of exactly this version of the file."""
    query = scope.get("query_string", b"")
    if not query.startswith(b"h="):
        return False
    known = _marks.get(str(path))
    return bool(known) and known[0] == _version(stat) and query == f"{MARK}={known[1]}".encode()
