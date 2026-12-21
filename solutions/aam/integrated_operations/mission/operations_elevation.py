"""Point samples and exact grid maxima for the operating area's read-only terrain."""

from functools import lru_cache
import math


# One 64 x 64 block spans about 2 km. Retain at most 8 MiB of float64 posts
# for this assembly's terrain sources. Never cache a flight's fallback height.
_BLOCK = 64


class OperationsElevation:
    def __init__(self, *sources):
        self.sources = tuple(source for source in sources if source is not None)
        self._block = lru_cache(maxsize=256)(self._sample_block)
        # Published waypoints recur across many departures. Cache exact coordinates
        # for these read-only rasters, never a flight-specific fallback or an exception.
        self._point = lru_cache(maxsize=4096)(self._sample_point)

    def __call__(self, longitude, latitude):
        return self._point(longitude, latitude)

    def _sample_point(self, longitude, latitude):
        for source in self.sources:
            height, coverage = source.sample(longitude, latitude)
            if coverage:
                return height, coverage
        return 0.0, 0.0

    def _sample_block(self, row, col, scale):
        import numpy as np

        offsets = np.arange(_BLOCK, dtype=np.float64)
        lon, lat = np.meshgrid((col + offsets) / scale, (row + offsets) / scale)
        posts = np.full(lon.shape, -np.inf)
        for source in self.sources:
            missing = posts == -np.inf
            if not missing.any():
                break
            heights, coverage = source.sample_many(lon[missing], lat[missing])
            posts[missing] = np.where((coverage != 0) & np.isfinite(heights), heights, -np.inf)
        posts.setflags(write=False)
        return posts

    def terrain_window(self, south, north, west, east, scale):
        """Return the maximum and any missing coverage over inclusive grid indices."""
        peak, missing = -math.inf, False
        for row in range(south // _BLOCK * _BLOCK, north + 1, _BLOCK):
            for col in range(west // _BLOCK * _BLOCK, east + 1, _BLOCK):
                tile = self._block(row, col, scale)
                view = tile[max(0, south - row):north + 1 - row, max(0, west - col):east + 1 - col]
                peak = max(peak, float(view.max()))
                missing = missing or float(view.min()) == -math.inf
        return peak, missing
