"""One immutable projection of the saved vertiports for simultaneous dashboard readers."""
from collections import OrderedDict
import json
from threading import Lock


class LayoutTemplates:
    """Share compiled geometry only for byte-identical network definitions.

    File versions and identifiers are local to a workspace. The immutable JSON
    can be shared across tabs, but readers must always get their own containers.
    """
    def __init__(self):
        self._lock = Lock()
        self._networks = OrderedDict()

    def encode(self, rows, project):
        key = json.dumps(rows, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        with self._lock:
            if key in self._networks:
                self._networks.move_to_end(key)
                return self._networks[key]
            encoded = json.dumps([project(row) for row in rows], ensure_ascii=False,
                                 allow_nan=False, separators=(",", ":"))
            if len(key) + len(encoded) <= 4 * 1024 * 1024:
                self._networks[key] = encoded
                if len(self._networks) > 4:
                    self._networks.popitem(last=False)
            return encoded


class SavedLayouts:
    """Reuse generated geometry only for the same version of one saved list.

    Edits, live infrastructure, single-port reads and previews bypass this
    projection. Readers (route generation, the editor and the UAM map) each
    get fresh JSON containers. They can annotate them without changing the
    store or the next reader's geometry.
    """
    def __init__(self, records, project, *, templates=None):
        self.templates = templates or LayoutTemplates()
        self.records = records
        self.project = project
        self._lock = Lock()
        self._version = None
        self._encoded = None

    def read(self):
        # The store locks list/save itself. Only concurrent projections wait
        # here, so a cold map and the route panel cannot both build 28 decks.
        with self._lock:
            version = getattr(self.records, "version", None)
            if version is not None and version == self._version:
                encoded = self._encoded
            else:
                rows = self.records.list()
                if version is None:
                    return [self.project(row) for row in rows]
                encoded = self.templates.encode(rows, self.project)
                if version == self.records.version:
                    self._encoded = encoded
                    self._version = version
        return json.loads(encoded)
