"""Conservative building heights for simulated operating corridors, in metres AGL.

The file of a survey is read here; the heights are kept and asked for in C++: src/operations_buildings.cpp.
"""
from functools import lru_cache
import json
from zipfile import ZipFile

from foundation.native import load

_native = load('operations_buildings')
TILE_SIZE = _native.TILE_SIZE
deck_rings = _native.deck_rings


@lru_cache(maxsize=2)
def _read_survey(path, version):
    """The survey in a file; `version`, the time of its last change, has a file that was replaced read again."""
    with ZipFile(path) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        if manifest["tile_size"] != TILE_SIZE or manifest["version"] != 1:
            raise ValueError("Unsupported operations building grid")
        survey = _native.BuildingSurvey()
        for column, row in manifest["cells"]:
            survey.add_tile(column, row, archive.read(f"{column}_{row}.bin"))
    for cell, buildings in manifest["hosts"].items():
        column, row = map(int, cell.split("_"))
        for height, outline, bins in buildings:
            survey.add_host(column, row, height, outline, bins)
    return survey


class OperationsBuildings(_native.OperationsBuildings):
    """What the buildings of a survey leave free once the decks of `ports` stand. The survey in the file is shared."""

    def __init__(self, path, ports):
        super().__init__(_read_survey(path, path.stat().st_mtime_ns), ports)
