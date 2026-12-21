"""Read-only, bounded local height rasters. No renderer or network dependency."""
from collections import OrderedDict
import json
import math
import mmap
from pathlib import Path
import struct
from threading import RLock


class LocalDem:
    def __init__(self, directory):
        self.directory = Path(directory).resolve()
        self.manifest = json.loads((self.directory / 'manifest.json').read_text(encoding='utf-8'))
        if self.manifest.get('schema_version') != 1 or self.manifest.get('vertical_datum') not in ('egm96', 'ellipsoid'):
            raise ValueError('Unsupported DEM package')
        self.tiles = self.manifest['tiles']
        if not 1 <= len(self.tiles) <= 256:
            raise ValueError('Invalid raster count')
        blend = self.manifest.get('blend_degrees', .02)
        if not isinstance(blend, (int, float)) or not math.isfinite(blend) or not 0 < blend <= 1:
            raise ValueError('Invalid terrain blend distance')
        self.grids = self.tiles + ([self.manifest['geoid']] if self.manifest['vertical_datum'] == 'egm96' else [])
        for grid in self.grids:
            path = (self.directory / grid['file']).resolve()
            if path.parent != self.directory or grid['dtype'] not in ('int16', 'float32'):
                raise ValueError('Invalid raster path or type')
            w, h = grid['width'], grid['height']
            if not (2 <= w <= 10000 and 2 <= h <= 10000 and grid['dx'] > 0 and grid['dy'] > 0):
                raise ValueError('Invalid raster geometry')
            if path.stat().st_size != w * h * (2 if grid['dtype'] == 'int16' else 4):
                raise ValueError('Invalid raster length')
        self._maps = OrderedDict()
        self.lock = RLock()
        # Only exposed boundaries are feathered; adjoining source sheets remain continuous.
        self.edges = []
        for tile in self.tiles:
            west, south, east, north = tile['bounds']
            for axis, value, lo, hi, side in [('x', west, south, north, -1), ('x', east, south, north, 1),
                                               ('y', south, west, east, -1), ('y', north, west, east, 1)]:
                mx, my = ((value + side * 1e-7, (lo + hi)/2) if axis == 'x'
                          else ((lo + hi)/2, value + side * 1e-7))
                if not any(self._contains(t, mx, my) for t in self.tiles):
                    self.edges.append((axis, value, lo, hi))

    @staticmethod
    def _contains(tile, lon, lat):
        w, s, e, n = tile['bounds']
        return w <= lon <= e and s <= lat <= n

    def _buffer(self, grid):
        key = grid['file']
        if key not in self._maps:
            with (self.directory / key).open('rb') as f:
                self._maps[key] = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
            if len(self._maps) > 4:
                self._maps.popitem(last=False)[1].close()
        self._maps.move_to_end(key)
        return self._maps[key]

    def _sample(self, grid, lon, lat):
        x, y = (lon-grid['west'])/grid['dx'], (grid['north']-lat)/grid['dy']
        w, h = grid['width'], grid['height']
        if not (-1e-7 <= x <= w-1+1e-7 and -1e-7 <= y <= h-1+1e-7):
            return None
        x, y = max(0, min(w-1, x)), max(0, min(h-1, y))
        ix, iy = min(w-2, int(x)), min(h-2, int(y))
        fmt, stride = ('<h', 2) if grid['dtype'] == 'int16' else ('<f', 4)
        buf = self._buffer(grid)
        vals = [struct.unpack_from(fmt, buf, ((iy+dy)*w+ix+dx)*stride)[0]
                for dy, dx in ((0,0),(0,1),(1,0),(1,1))]
        if any(v == grid.get('nodata') or not math.isfinite(v) for v in vals):
            return None
        fx, fy = x-ix, y-iy
        return (vals[0]*(1-fx)+vals[1]*fx)*(1-fy)+(vals[2]*(1-fx)+vals[3]*fx)*fy

    def sample(self, lon, lat):
        """Return (ellipsoidal metres, coverage weight); missing is (0, 0)."""
        with self.lock:
            height = None
            for tile in self.tiles:
                if self._contains(tile, lon, lat):
                    height = self._sample(tile, lon, lat)
                    if height is not None:
                        break
            if height is None:
                return 0.0, 0.0
            if self.manifest['vertical_datum'] == 'egm96':
                geoid = self._sample(self.manifest['geoid'], lon, lat)
                if geoid is None:
                    return 0.0, 0.0
                height += geoid  # h = H + N, not H - N.
            distance = math.inf
            for axis, value, lo, hi in self.edges:
                a, b = (lon, lat) if axis == 'x' else (lat, lon)
                distance = min(distance, math.hypot(a-value, b-max(lo,min(hi,b))))
            t = min(1.0, distance / self.manifest.get('blend_degrees', .02))
            return height, t*t*(3-2*t)

    def sample_msl(self, lon, lat):
        """Height above mean sea level (EGM96) in metres, or None where the package has none.

        For a package kept on EGM96 that is the raster value itself; `sample()` adds the geoid to
        give the ellipsoidal height a globe draws with. A package kept on the ellipsoid carries no
        geoid grid here, so it cannot answer."""
        if self.manifest['vertical_datum'] != 'egm96':
            return None
        with self.lock:
            for tile in self.tiles:
                if self._contains(tile, lon, lat):
                    height = self._sample(tile, lon, lat)
                    if height is not None:
                        return height
        return None

    # ---- many points at once
    # The same answer as sample() for every point, computed for a whole terrain tile
    # (65x65) in one pass. One tile used to cost ~46 ms of Python per request; a cold
    # view asks for a few hundred. numpy is a server dependency already; without it
    # the scalar path is used.
    def _array(self, grid):
        import numpy as np
        arrays = self.__dict__.setdefault('_arrays', {})
        key = grid['file']
        if key not in arrays:
            arrays[key] = np.memmap(self.directory / key, mode='r', shape=(grid['height'], grid['width']),
                                    dtype='<i2' if grid['dtype'] == 'int16' else '<f4')
        return arrays[key]

    def _sample_array(self, grid, lon, lat):
        import numpy as np
        x, y = (lon - grid['west']) / grid['dx'], (grid['north'] - lat) / grid['dy']
        w, h = grid['width'], grid['height']
        inside = (x >= -1e-7) & (x <= w - 1 + 1e-7) & (y >= -1e-7) & (y <= h - 1 + 1e-7)
        x, y = np.clip(x, 0, w - 1), np.clip(y, 0, h - 1)
        ix = np.minimum(w - 2, x.astype(np.int64))
        iy = np.minimum(h - 2, y.astype(np.int64))
        a = self._array(grid)
        corners = [a[iy + dy, ix + dx].astype(np.float64) for dy, dx in ((0, 0), (0, 1), (1, 0), (1, 1))]
        nodata = grid.get('nodata')
        bad = ~inside
        for value in corners:
            bad |= ~np.isfinite(value)
            if nodata is not None:
                bad |= value == nodata
        fx, fy = x - ix, y - iy
        out = (corners[0] * (1 - fx) + corners[1] * fx) * (1 - fy) + (corners[2] * (1 - fx) + corners[3] * fx) * fy
        out[bad] = np.nan
        return out

    def sample_many(self, lons, lats):
        """(heights, weights) as float64 arrays for the given points; sample() per point."""
        import numpy as np
        lon, lat = np.asarray(lons, dtype=np.float64), np.asarray(lats, dtype=np.float64)
        with self.lock:
            height = np.full(lon.shape, np.nan)
            for tile in self.tiles:
                west, south, east, north = tile['bounds']
                todo = np.isnan(height) & (lon >= west) & (lon <= east) & (lat >= south) & (lat <= north)
                if todo.any():
                    height[todo] = self._sample_array(tile, lon[todo], lat[todo])
            found = ~np.isnan(height)
            if self.manifest['vertical_datum'] == 'egm96':
                geoid = self._sample_array(self.manifest['geoid'], lon, lat)
                found &= ~np.isnan(geoid)
                height = height + geoid  # h = H + N, not H - N.
            distance = np.full(lon.shape, np.inf)
            for axis, value, lo, hi in self.edges:
                a, b = (lon, lat) if axis == 'x' else (lat, lon)
                distance = np.minimum(distance, np.hypot(a - value, b - np.clip(b, lo, hi)))
            t = np.minimum(1.0, distance / self.manifest.get('blend_degrees', .02))
            weight = t * t * (3 - 2 * t)
            height[~found] = 0.0
            weight[~found] = 0.0
            return height, weight

    def close(self):
        with self.lock:
            for buf in self._maps.values():
                buf.close()
            self._maps.clear()
            # numpy maps close when their last reference goes.
            self.__dict__.pop('_arrays', None)
