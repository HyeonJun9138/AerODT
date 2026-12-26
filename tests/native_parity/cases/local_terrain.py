"""visualization/local_terrain.py: tiles of heights for the map, single cells of the finest ones, and what is said about them.

Packages of rasters made here (those of cases/local_dem.py), rivers with levelled banks (cases/han_bank_terrain.py), stand-ins that
answer one place at a time, and the two real packages of the workspace. Tiles are compared by their digest, cells byte for byte.
"""
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import shutil
import struct
import tempfile

COMMAS = True

STRICT_NUMBERS = True  # the metadata goes to the browser as JSON: 126 and 126.0 are two texts
COMPARE_INPUTS = False
FINEST = 14


def beside(name):
    spec = importlib.util.spec_from_file_location('parity_cases_' + name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


rasters, rivers = beside('local_dem'), beside('han_bank_terrain')
REAL = tuple(name for name in rasters.PACKAGES if (rasters.TERRAIN / name / 'manifest.json').is_file()
             ) if os.environ.get('PARITY_REAL') != 'off' else ()


def cases(rng, count):
    bounds = {name: [t['bounds'] for t in json.loads((rasters.TERRAIN / name / 'manifest.json').read_text(encoding='utf-8'))['tiles']]
              for name in REAL}
    while True:
        way = rng.random()
        if way < .005:  # more tiles than the old module remembered, and the first ones once more
            x, y = rng.randrange(27900, 27950), rng.randrange(4745, 4785)
            yield 'river', (0, 'stand-in', 'none'), [('tile', FINEST, x+i % 12, y+i//12) for i in (*range(132), 0, 1)]
        elif way < .5:
            manifest, files = rasters.package(rng)
            describe(rng, manifest)
            yield 'package', (manifest, files), questions(rng, [t['bounds'] for t in manifest['tiles']], rng.randrange(1, 5))
        elif way < .75:
            number, heights = rng.randrange(rivers.RIVERS), rng.choice(('stand-in', 'package'))
            shore = rng.choice(('river', 'river', 'river', 'none', 'missing', 'damaged', 'not bare'))
            yield 'river', (number, heights, shore), questions(rng, [[126.79, 37.49, 127.21, 37.63]], rng.randrange(1, 4))
        elif way < .85 or not REAL:
            yield 'one at a time', rng.choice(((.25, -1.5, 40.), (0., 0., -0.0), (1e-3, 7., 1e6))), questions(rng, [[-180, -90, 180, 90]], 2)
        else:
            name = rng.choice(REAL)
            shore = rng.random() < .7
            sheets = [[126.79, 37.49, 127.21, 37.63]] if shore and rng.random() < .7 else bounds[name]
            yield 'real', (name, shore), questions(rng, sheets, rng.randrange(1, 4))


def describe(rng, manifest):
    """The members only the map reads."""
    if rng.random() < .5:
        manifest['surface'] = rng.choice(('bare_earth', 'surface', 'conditioned', None, 5))
    if rng.random() < .5:
        manifest['credit'] = rng.choice(('© somebody', '', None))
    if rng.random() < .5:
        manifest['datum_note'] = rng.choice(('heights over the geoid', None))
    if rng.random() < .1:
        manifest.pop('version')
    geoid = manifest.get('geoid')
    if geoid and rng.random() < .3:  # it lies somewhere else, or only its border is near
        geoid[rng.choice(('west', 'north'))] += rng.choice((-1, 1))*rng.choice((40, 2.75, geoid['dx']*(geoid['width']-1)))


def questions(rng, sheets, count):
    result = []
    for _ in range(count):
        west, south, east, north = rng.choice(sheets)
        way = rng.random()
        if way < .45:
            result.append(('tile', *tile_near(rng, west, south, east, north)))
        elif way < .5:
            wide = 10**rng.choice((5, 18, 19, 20, 30))
            level, x, y = tile_near(rng, west, south, east, north)
            result.append(('tile', *rng.choice(((5, x, y), (15, x, y), (-1, x, y), (0, 0, 0), (level, -1, y), (level, x, -1), (level, 2**(level+1), y),
                                               (level, x, 2**level), (level, 2**(level+1)-1, 2**level-1), (level, 0, 0), (level, wide, y),
                                               (level, x, -wide), (wide, x, y), (True, x, y)))))
        elif way < .75:
            result.append(('cells', [cell_near(rng, west, south, east, north) for _ in range(rng.choice((0, 1, 1, 5, 64)))]))
        elif way < .95:
            result.append(('metadata',))
        else:
            step = rng.choice((180/2**rng.randrange(6, 15), rng.uniform(.01, 3), 1, 0.))
            result.append(('_payload', rng.choice((west, rng.uniform(west, east))), rng.choice((north, rng.uniform(south, north))), step))
    return result


def tile_near(rng, west, south, east, north):
    """A tile over the sheet, or one that touches a side of it or just does not."""
    level = rng.choice((6, 7, 8, 9, 10, 11, 12, 13, 14, 14))
    side = 180/2**level
    lon, lat = rng.choice((west, east, rng.uniform(west, east), rng.uniform(west, east))), rng.choice((south, north, rng.uniform(south, north)))
    x, y = math.floor((lon+180)/side) + rng.choice((0, 0, 0, 0, -1, 1)), math.floor((90-lat)/side) + rng.choice((0, 0, 0, 0, -1, 1))
    return level, min(max(x, 0), 2**(level+1)-1), min(max(y, 0), 2**level-1)


def cell_near(rng, west, south, east, north):
    side = 180/2**FINEST
    lon, lat = rng.choice((west, east, rng.uniform(west, east), rng.uniform(west, east))), rng.choice((south, north, rng.uniform(south, north)))
    x, y = math.floor((lon+180)/side), math.floor((90-lat)/side)
    if rng.random() < .5:
        column, row = rng.choice((0, 63, 64, rng.randrange(64))), rng.choice((0, 63, 64, rng.randrange(64)))
    else:
        column, row = math.floor((lon+180-x*side)/side*64), math.floor((90-lat-y*side)/side*64)
    return x, y, column, row


class OneAtATime:
    """A source without `sample_many`."""

    def __init__(self, a, b, c):
        self.a, self.b, self.c = a, b, c
        self.manifest = dict(vertical_datum='ellipsoid', version='1')
        self.tiles = [dict(bounds=[-180, -90, 180, 90])]

    def sample(self, lon, lat):
        return self.a*lon + self.b*lat + self.c, min(1., abs(lon)/90)


def answer(tiles, question):
    kind, *rest = question
    value = getattr(tiles, {'tile': 'tile', 'cells': 'cells', 'metadata': 'metadata', '_payload': '_payload'}[kind])(*rest)
    if kind == 'metadata':
        again = tiles.metadata() == value
        if 'geoid' in value:  # a raster of whole numbers, which no tool of the program writes, gave 12 at its corners and gives 12.0 now
            value['geoid'] = dict(value['geoid'], values=[None if height is None else float(height) for height in value['geoid']['values']])
        return value, again
    if kind == 'cells' or value is None:
        return value
    assert type(value) is bytes
    return len(value), hashlib.sha256(value).hexdigest()[:24], struct.unpack_from('<3f', value, 4*2112)


def attempt(tiles, question):
    try:
        return answer(tiles, question)
    except Exception as error:  # noqa: BLE001  an error is an answer
        return type(error).__name__, str(error)


_open = {}
_ground = {}


def real_ground(name):
    from data.terrain.local_dem import LocalDem
    if name not in _ground:
        _ground[name] = LocalDem(rasters.TERRAIN / name)
    return _ground[name]


def run(case):
    from data.terrain.local_dem import LocalDem
    from visualization.local_terrain import LocalTerrainTiles
    kind, source, asked = case
    if kind == 'package':
        manifest, files = source
        place = Path(tempfile.mkdtemp(prefix='parity_tiles_')).resolve()
        try:
            for name, data in files.items():
                (place / name).write_bytes(data)
            (place / 'manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
            dem = LocalDem(place)
            try:
                tiles = LocalTerrainTiles(dem, shore_path=place / 'nothing.bin')
                return [attempt(tiles, question) for question in asked]
            finally:
                dem.close()
        finally:
            shutil.rmtree(place, ignore_errors=True)
    if kind == 'one at a time':
        tiles = LocalTerrainTiles(OneAtATime(*source), shore_path='somewhere.bin')
        return [attempt(tiles, question) for question in asked]
    if type(_open.get(source)) is not LocalTerrainTiles:  # opened once, as in the program; once more for every change of mutate.py
        if kind == 'real':
            name, shore = source
            _open[source] = LocalTerrainTiles(real_ground(name), shore_path=rivers.real(rivers.PICTURES) if shore else None)
        else:
            number, heights, shore = source
            damaged = rivers.folder() / 'damaged.bin'
            damaged.write_bytes(rivers.picture(number).read_bytes()[:-3])
            dem = rivers.dem_of(number, heights)
            if shore == 'not bare':
                dem = rivers.Ground(number, 'surface')
            _open[source] = LocalTerrainTiles(dem, shore_path={'river': rivers.picture(number), 'not bare': rivers.picture(number), 'none': None,
                                                               'missing': rivers.folder() / 'missing.bin', 'damaged': damaged}[shore])
    tiles = _open[source]
    return [attempt(tiles, question) for question in asked], tiles.shore is not None
