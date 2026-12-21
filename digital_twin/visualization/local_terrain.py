"""Geographic terrain tiles for visualization, never simulation ground truth."""
from collections import OrderedDict
from threading import RLock
import struct

SIZE = 65
MIN_LEVEL = 6
MAX_LEVEL = 14


class LocalTerrainTiles:
    def __init__(self, dem, *, shore_path=None):
        self.dem = dem
        self.cache = OrderedDict()
        self.lock = RLock()
        self.shore = None
        if (shore_path and dem.manifest.get('surface') == 'bare_earth'
                and callable(getattr(dem, 'sample_many', None))):
            from .han_bank_terrain import HanBankTerrain
            self.shore = HanBankTerrain.load(dem, shore_path)

    def metadata(self):
        manifest = self.dem.manifest
        result = {'schema_version': 1, 'enabled': True, 'width': SIZE, 'height': SIZE,
                  'min_level': MIN_LEVEL, 'max_level': MAX_LEVEL,
                  'bounds': [t['bounds'] for t in self.dem.tiles],
                  'vertical_datum': 'WGS84 ellipsoid',
                  'source_vertical_datum': manifest['vertical_datum'],
                  'datum_note': manifest.get('datum_note', ''),
                  'credit': manifest.get('credit') or 'Local DEM (user supplied)',
                  'version': manifest['version']}
        # Optional, added 2026-11-19: what the heights stand for, and the geoid
        # under them. A bare-earth package knows where the ground is; the map
        # puts V-World's sea-level buildings on it by the geoid alone.
        if manifest.get('surface') in ('bare_earth', 'surface'):
            result['surface'] = manifest['surface']
        if self.shore:
            result['version'] += '-' + self.shore.version
            result['credit'] += ' · © OpenStreetMap contributors, via Geofabrik'
        geoid = self.geoid()
        if geoid:
            result['geoid'] = geoid
        return result

    def geoid(self):
        """The package's geoid heights (m) on its own grid points over its bounds, a little wider."""
        if getattr(self, '_geoid', None) is not None:
            return self._geoid or None
        grid = self.dem.manifest.get('geoid') if self.dem.manifest['vertical_datum'] == 'egm96' else None
        self._geoid = {}
        if not grid:
            return None
        bounds = [t['bounds'] for t in self.dem.tiles]
        west, south = min(b[0] for b in bounds) - .5, min(b[1] for b in bounds) - .5
        east, north = max(b[2] for b in bounds) + .5, max(b[3] for b in bounds) + .5
        dx, dy = grid['dx'], grid['dy']
        first_col = max(0, int((west - grid['west']) // dx))
        last_col = min(grid['width'] - 1, int(-(-(east - grid['west']) // dx)))
        first_row = max(0, int((grid['north'] - north) // dy))
        last_row = min(grid['height'] - 1, int(-(-(grid['north'] - south) // dy)))
        if last_col <= first_col or last_row <= first_row:
            return None
        values = []
        with self.dem.lock:  # The package's raster maps are shared with tile requests.
            for row in range(first_row, last_row + 1):
                for col in range(first_col, last_col + 1):
                    height = self.dem._sample(grid, grid['west'] + col * dx, grid['north'] - row * dy)
                    values.append(None if height is None else round(height, 2))
        self._geoid = {'model': 'EGM96', 'west': grid['west'] + first_col * dx, 'north': grid['north'] - first_row * dy,
                       'dx': dx, 'dy': dy, 'width': last_col - first_col + 1, 'height': last_row - first_row + 1,
                       'values': values}
        return self._geoid

    def _payload(self, west, north, step):
        """Heights then weights, row by row from the north-west corner, float32 little-endian."""
        many = getattr(self.dem, 'sample_many', None)
        if many is not None:
            try:
                import numpy as np
            except ImportError:
                many = None
        if many is not None:
            fraction = np.arange(SIZE, dtype=np.float64) / (SIZE - 1)
            lons = np.tile(west + step * fraction, SIZE)
            lats = np.repeat(north - step * fraction, SIZE)
            heights, weights = many(lons, lats)
            if self.shore:
                self.shore.apply(lons, lats, heights, weights)
            return np.concatenate([heights, weights]).astype('<f4').tobytes()
        heights, weights = [], []
        for row in range(SIZE):
            for col in range(SIZE):
                h, weight = self.dem.sample(west+step*col/(SIZE-1), north-step*row/(SIZE-1))
                heights.append(h); weights.append(weight)
        return struct.pack('<'+'f'*(SIZE*SIZE*2), *heights, *weights)

    def cells(self, requests):
        """Corners of max-detail DEM cells, in the exact order of _payload.

        Route endpoints often occupy one cell of a 65 x 65 tile. Keep
        tile edges and float32 rounding identical to the rendered grid.
        Use sample_many once across the entire request, with no cache entry
        or per-point map allocation in the tile LRU.
        """
        step = 180 / 2**MAX_LEVEL
        span = step / (SIZE - 1)
        lons, lats = [], []
        for x, y, col, row in requests:
            west = -180 + x*step + col*span
            north = 90 - y*step - row*span
            lons.extend((west, west+span, west, west+span))
            lats.extend((north, north, north-span, north-span))
        many = getattr(self.dem, 'sample_many', None)
        if many is not None:
            try:
                import numpy as np
            except ImportError:
                many = None
        if many is not None:
            heights, weights = many(lons, lats)
            if self.shore:
                self.shore.apply(lons, lats, heights, weights)
            return np.concatenate((heights.reshape(-1, 4), weights.reshape(-1, 4)), axis=1).astype('<f4').tobytes()
        values = [self.dem.sample(lon,lat) for lon,lat in zip(lons,lats)]
        data = bytearray()
        for i in range(0,len(values),4):
            heights, weights = zip(*values[i:i+4])
            data.extend(struct.pack('<8f', *heights, *weights))
        return bytes(data)

    def tile(self, level, x, y):
        if not MIN_LEVEL <= level <= MAX_LEVEL or not 0 <= x < 2**(level+1) or not 0 <= y < 2**level:
            raise ValueError('Invalid terrain tile')
        key = level, x, y
        with self.lock:
            if key in self.cache:
                self.cache.move_to_end(key)
                return self.cache[key]
            step = 180 / 2**level
            west, north = -180 + x*step, 90-y*step
            east, south = west+step, north-step
            if not any(w <= east and e >= west and s <= north and n >= south
                       for w,s,e,n in (t['bounds'] for t in self.dem.tiles)):
                return None
            result = self._payload(west, north, step)
            self.cache[key] = result
            if len(self.cache) > 128:
                self.cache.popitem(last=False)
            return result
