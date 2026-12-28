"""Geographic terrain tiles for visualization, never simulation ground truth. Calculated in C++: src/local_terrain.cpp."""
from foundation.native import load
from foundation.recorded_text import with_commas

_native = load('local_terrain')
SIZE, MIN_LEVEL, MAX_LEVEL = _native.SIZE, _native.MIN_LEVEL, _native.MAX_LEVEL


class LocalTerrainTiles(_native.LocalTerrainTiles):
    """`tile(level, x, y)` and `cells(requests)` of the C++ class, and what the map is told about them."""

    # Browsers keep a tile for a year under `version` and this number. The version follows the files
    # (their checksums); raise the number whenever the same files give other tiles, that is with every
    # change to what src/local_terrain.cpp or the river banks calculate, or to the layout of an answer.
    tile_format = 1

    def __init__(self, dem, *, shore_path=None):
        self.dem = dem
        self.shore = None
        if (shore_path and dem.manifest.get('surface') == 'bare_earth'
                and callable(getattr(dem, 'sample_many', None))):
            from .han_bank_terrain import HanBankTerrain
            self.shore = HanBankTerrain.load(dem, shore_path)
        super().__init__(dem, [t['bounds'] for t in getattr(dem, 'tiles', ())], self.shore)

    def metadata(self):
        manifest = self.dem.manifest
        result = {'schema_version': 1, 'enabled': True, 'width': SIZE, 'height': SIZE,
                  'min_level': MIN_LEVEL, 'max_level': MAX_LEVEL,
                  'bounds': [t['bounds'] for t in self.dem.tiles],
                  'vertical_datum': 'WGS84 ellipsoid',
                  'source_vertical_datum': manifest['vertical_datum'],
                  'datum_note': with_commas(manifest.get('datum_note', '')),
                  'credit': with_commas(manifest.get('credit') or 'Local DEM (user supplied)'),
                  'version': manifest['version']}
        # Optional, added 2026-11-19: what the heights stand for, and the geoid
        # under them. A bare-earth package knows where the ground is; the map
        # puts V-World's sea-level buildings on it by the geoid alone.
        if manifest.get('surface') in ('bare_earth', 'surface'):
            result['surface'] = manifest['surface']
        if self.shore:
            result['version'] += '-' + self.shore.version
            result['credit'] += ', © OpenStreetMap contributors, via Geofabrik'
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
        if grid:
            self._geoid = _native.geoid_over([t['bounds'] for t in self.dem.tiles], grid, self.dem._sample) or {}
        return self._geoid or None
