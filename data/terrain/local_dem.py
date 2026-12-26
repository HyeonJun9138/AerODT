"""Read-only, bounded local height rasters. No renderer or network dependency. Calculated in C++: src/local_dem.cpp."""
import json
from pathlib import Path

from foundation.native import load

_native = load('local_dem')


class LocalDem(_native.LocalDem):
    """`sample`, `sample_many`, `sample_msl` and `close` of the C++ class, with the manifest others read from."""

    def __init__(self, directory):
        self.directory = Path(directory).resolve()
        self.manifest = json.loads((self.directory / 'manifest.json').read_text(encoding='utf-8'))
        super().__init__(str(self.directory), self.manifest)
        self.tiles = self.manifest['tiles']

    def _sample(self, grid, lon, lat):
        """The value of one raster (one of `tiles`, or the geoid) between its own posts, or None."""
        return self.raster_value(grid['file'], lon, lat)
