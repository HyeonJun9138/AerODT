"""Conservative building heights for simulated operating corridors, in metres AGL."""
from array import array
from functools import lru_cache
import json
import math
import sys
from zipfile import ZipFile

from digital_twin.model_library.route_conflicts import overlaps_cleared


TILE_SIZE = 64
DEGREES_SCALE = 100 * TILE_SIZE


def deck_rings(ports):
    rings = []
    for port in ports:
        layout = port.get("layout") or {}
        platform = layout.get("platform") or {}
        outline = platform.get("outline_m") or platform.get("corners_m") or ()
        if len(outline) < 3:
            continue
        frame = layout.get("frame") or port
        latitude, longitude = frame["latitude"], frame["longitude"]
        east_scale = 111320 * math.cos(math.radians(latitude))
        rings.append([(longitude + east / east_scale, latitude + north / 111320)
                      for east, north in outline])
    return rings


@lru_cache(maxsize=2)
def _read_tiles(path, version):
    with ZipFile(path) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        if manifest["tile_size"] != TILE_SIZE or manifest["version"] != 1:
            raise ValueError("Unsupported operations building grid")
        tiles = {}
        for column, row in manifest["cells"]:
            heights = array("H")
            heights.frombytes(archive.read(f"{column}_{row}.bin"))
            if sys.byteorder != "little":
                heights.byteswap()
            if len(heights) != TILE_SIZE**2:
                raise ValueError("Incomplete operations building tile")
            tiles[column, row] = heights
        return tiles, manifest["hosts"]


class OperationsBuildings:
    require_coverage = True

    def __init__(self, path, ports):
        tiles, hosts = _read_tiles(path, path.stat().st_mtime_ns)
        self._tiles = tiles.copy()
        decks = deck_rings(ports)
        for key, items in hosts.items():
            cell = tuple(map(int, key.split("_")))
            for height, outline, bins in items:
                if overlaps_cleared(decks, outline):
                    continue
                if self._tiles[cell] is tiles[cell]:
                    self._tiles[cell] = array("H", tiles[cell])
                for index in bins:
                    self._tiles[cell][index] = max(self._tiles[cell][index], height)
        self._maximum = lru_cache(maxsize=16384)(self._maximum)

    def top_agl(self, latitude, longitude, radius_m):
        """Highest touched roof in a bounding square. None means incomplete coverage."""
        dy = radius_m / 111320
        dx = dy / max(0.001, math.cos(math.radians(latitude)))
        return self._maximum(math.floor((longitude - dx) * DEGREES_SCALE),
                             math.floor((latitude - dy) * DEGREES_SCALE),
                             math.floor((longitude + dx) * DEGREES_SCALE),
                             math.floor((latitude + dy) * DEGREES_SCALE))

    def _maximum(self, west, south, east, north):
        highest = 0
        for row in range(south // TILE_SIZE, north // TILE_SIZE + 1):
            for col in range(west // TILE_SIZE, east // TILE_SIZE + 1):
                grid = self._tiles.get((col, row))
                if grid is None:
                    return None
                x0 = max(0, west - col * TILE_SIZE)
                x1 = min(TILE_SIZE, east - col * TILE_SIZE + 1)
                y0 = max(0, south - row * TILE_SIZE)
                y1 = min(TILE_SIZE, north - row * TILE_SIZE + 1)
                for y in range(y0, y1):
                    start = y * TILE_SIZE
                    highest = max(highest, max(grid[start + x0:start + x1]))
        return highest / 10
