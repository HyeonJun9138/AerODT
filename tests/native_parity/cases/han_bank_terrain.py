"""visualization/han_bank_terrain.py: the banks of the Han river as the map draws them.

Fields of heights with a shore line through them (bank_profile), files that are the picture of a river or nearly one, and places
along made rivers and along the real one. The real picture and the real heights are asked where they lie on this computer
(PARITY_TERRAIN names another folder of packages, PARITY_REAL=off leaves them out).
Long answers are compared by their digest. What is made here is made of sums and products only, so every computer makes the same.
"""
import atexit
import hashlib
import json
import math
import os
from pathlib import Path
import runpy
import shutil
import struct
import tempfile
import zlib

PLACES = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'places.py'))
REFERENCE, WHOLE = PLACES['REFERENCE'], PLACES['WHOLE']

COMPARE_INPUTS = False
WIDTH, HEIGHT, STEP, LON, LAT = 3072, 1280, 12.5, 127., 37.56
OWN = Path(__file__).resolve()
PICTURE = 'models/visual_assets/environment/street_lights/han_banks.bin'
PICTURES = (OWN.parents[3] / PICTURE, REFERENCE / PICTURE, WHOLE / PICTURE)
PACKAGE = 'fabdem_v1_2/package'
PACKAGES = (Path(os.environ.get('PARITY_TERRAIN') or OWN.parents[3] / 'data/workspace/terrain') / PACKAGE,
            WHOLE / 'data/workspace/terrain' / PACKAGE)
RIVERS = 4  # made ones


def real(places, name=''):
    if os.environ.get('PARITY_REAL') == 'off':
        return None
    return next((place for place in places if (place / name).is_file()), None)


def cases(rng, count):
    known = real(PICTURES) and real(PACKAGES, 'manifest.json')
    while True:
        way = rng.random()
        if way < .55:
            shape = rng.choice(((45, 80), (60, 60), (30, 41), (25, 25), (rng.randrange(1, 12), rng.randrange(1, 40)),
                                (rng.randrange(1, 40), rng.randrange(1, 12))))
            yield 'profile', rng.randrange(10**9), *shape
        elif way < .7:
            yield 'file', rng.choice(FILES), rng.randrange(10**6)
        elif way < .9 or not known:
            yield 'apply', rng.randrange(RIVERS), rng.choice(('stand-in', 'package')), rng.randrange(10**9), rng.choice((0, 1, 8, 80, 400))
        else:
            yield 'apply', 'real', 'real', rng.randrange(10**9), rng.choice((8, 80, 400))


def digest(array):
    import numpy as np
    array = np.asarray(array)
    return str(array.dtype), array.shape, hashlib.sha256(np.ascontiguousarray(array).tobytes()).hexdigest()[:24]


# ---- fields

def field(seed, rows, columns):
    """Heights, which of them count, and the distance from a shore line."""
    import numpy as np
    rng = np.random.default_rng(seed)

    def pick(*values):
        return values[rng.integers(len(values))]

    y, x = np.indices((rows, columns), dtype=np.float64)
    a, b = rng.uniform(-1, 1), pick(-1., 1.)*rng.uniform(.2, 1)
    distance = (a*x + b*y - (a*columns + b*rows)*pick(.5, rng.uniform(.1, .9)))*pick(3., 6., 12.5, 31., 50.)
    if rng.random() < .3:  # an island, or a second arm
        distance = np.maximum(distance, 40 - np.abs(x-columns*rng.uniform(0, 1))*pick(5., 25.))
    if rng.random() < .5:
        distance = np.rint(distance*2)/2
    distance = np.clip(distance, -64, 63.5)
    stage = pick(0., rng.uniform(-5, 40))
    noise = rng.uniform(-1, 1, (rows, columns))
    wave = ((np.floor(x*pick(.3, 1, 2)) + np.floor(y*pick(0, .5, 1)))*37 % 11)/11 - .5
    land = (stage + pick(0., .4, .8, 1.5, 3., 7., 15., 25., 40.)*np.clip(-distance/pick(1., 12., 40.), pick(0., .3), 1)
            + wave*pick(0., 1., 6., 12., 16., 22., 30.) + noise*pick(0., .5))
    raw = np.where(distance > pick(0., 0., 5., -10.), stage + noise*pick(0., .05, .15, .2, .25, .5), land)
    for _ in range(pick(0, 0, 1, 1, 2, 4)):  # roofs, piers, hills and holes in the ground, on either side
        top, left = rng.integers(rows), rng.integers(columns)
        patch = np.s_[top:top+rng.integers(1, 14), left:left+rng.integers(1, 14)]
        raw[patch] = pick(raw[patch] + pick(-30., -3., 1., 2.5, 4., 21., 25., 33.), stage + pick(1.1, 1.9, 3., 23., 60.))
    valid = rng.random((rows, columns)) >= pick(0., 0., .004, .03, .4)
    return raw, valid, distance


# ---- pictures

def encode(pixels):
    """The runs of a picture: two bits of kind and fourteen of length, literal bytes behind their word."""
    import numpy as np
    flat = pixels.reshape(-1)
    kind = np.where(flat == 0, 1, np.where(flat == 255, 2, 0))
    ends = np.append(np.flatnonzero(np.diff(kind)) + 1, len(flat))
    out, first = bytearray(), 0
    for last in map(int, ends):
        while first < last:
            count = min(last-first, 16383)
            out += struct.pack('<H', int(kind[first]) << 14 | count)
            if not kind[first]:
                out += flat[first:first+count].tobytes()
            first += count
    return bytes(out)


def file_of(runs, *, magic=b'HBR1', width=WIDTH, height=HEIGHT, step=STEP, lon=LON, lat=LAT, wrong=0):
    return struct.pack('<4sHHfddI', magic, width, height, step, lon, lat, zlib.crc32(runs) ^ wrong) + runs


def filled(pixels, kind=1):
    """Runs of one kind over this many pixels."""
    full, rest = divmod(pixels, 16383)
    return struct.pack('<H', kind << 14 | 16383)*full + (struct.pack('<H', kind << 14 | rest) if rest else b'')


def of_size(total):
    """A whole picture whose file has exactly this many bytes."""
    literal = 0
    for _ in range(8):
        words = -(-literal//16383) + -(-(WIDTH*HEIGHT-literal)//16383)
        literal = total - 32 - 2*words
    parts = [bytes((i*7) % 254 + 1 for i in range(min(16383, literal-first))) for first in range(0, literal, 16383)]
    data = file_of(b''.join(struct.pack('<H', len(part)) + part for part in parts) + filled(WIDTH*HEIGHT-literal, 2))
    assert len(data) == total
    return data


FILES = ('whole', 'whole', 'nothing', 'short', 'header', 'magic', 'width', 'height', 'step', 'lon', 'lat', 'checksum', 'cut', 'cut and signed',
         'one byte more', 'one run more', 'one pixel less', 'no length', 'kind 3', 'literal without bytes', 'largest', 'too large', 'missing',
         'folder', 'text')


def bytes_of(way, seed):
    pixels = WIDTH*HEIGHT
    whole = filled(pixels-300-seed % 200, 1+seed % 2) + struct.pack('<H', 300+seed % 200) + bytes((seed+i) % 256 for i in range(300+seed % 200))
    changed = dict(magic=dict(magic=b'HBR2'), width=dict(width=3071), height=dict(height=1281), step=dict(step=12.4), lon=dict(lon=126.9),
                   lat=dict(lat=37.5), checksum=dict(wrong=1 << seed % 32), text={}, whole={})
    if way in changed:
        return file_of(whole, **changed[way])
    return {
        'nothing': lambda: b'', 'short': lambda: file_of(whole)[:seed % 32], 'header': lambda: file_of(b''),
        'cut': lambda: file_of(whole)[:-1-seed % 5], 'cut and signed': lambda: file_of(whole[:-1-seed % 5]),
        'one byte more': lambda: file_of(whole + b'\x01'), 'one run more': lambda: file_of(whole + struct.pack('<H', 1 << 14 | 1+seed % 3)),
        'one pixel less': lambda: file_of(filled(pixels-1)),
        'no length': lambda: file_of(struct.pack('<H', (seed % 3) << 14) + whole),
        'kind 3': lambda: file_of(struct.pack('<H', 3 << 14 | 5) + filled(pixels-5)),
        'literal without bytes': lambda: file_of(filled(pixels-9) + struct.pack('<H', 9) + bytes(seed % 9)),
        'largest': lambda: of_size(262144), 'too large': lambda: of_size(262145 + seed % 3),
    }[way]()


# ---- made rivers

_folder = []
_made = {}


def folder():
    if not _folder:
        _folder.append(Path(tempfile.mkdtemp(prefix='parity_banks_')).resolve())
        atexit.register(shutil.rmtree, _folder[0], ignore_errors=True)
    return _folder[0]


def river(number, x, y):
    """How far these places, in metres round the middle of the picture, lie from the bank of a made river; above zero on water."""
    import numpy as np

    def wave(t):
        return 4*np.abs(t-np.floor(t+.5)) - 1

    across, bend, period, half = ((0., 1500., 9000., 420.), (-2600., 4200., 31000., 700.), (900., 700., 2500., 150.), (0., 0., 1., 7990.))[number]
    distance = half*(1 + .3*wave(x/7300)) - np.abs(y - across - bend*wave(x/period))
    if number != 2:  # islands, one behind the other
        distance = np.minimum(distance, np.maximum(np.abs(x-5200*np.floor(x/5200+.5))-600, np.abs(y-across-bend*wave(x/period))-90))
    return distance


def picture(number):
    """The file of a made river."""
    import numpy as np
    place = folder() / f'river {number}.bin'
    if not place.is_file():
        x = (np.arange(WIDTH)+.5-WIDTH/2)*STEP
        y = (np.arange(HEIGHT)+.5-HEIGHT/2)*STEP
        distance = river(number, x[None, :], y[:, None])
        place.write_bytes(file_of(encode(np.clip(np.rint(128+distance*2), 0, 255).astype(np.uint8))))
    return place


class Ground:
    """Heights round a made river, for any list or table of places."""

    def __init__(self, number, surface='bare_earth'):
        self.number = number
        self.manifest = dict(vertical_datum='ellipsoid', version=f'made-{number}', surface=surface)
        self.tiles = [dict(bounds=[126, 37, 128, 38])]

    def sample_many(self, lons, lats):
        import numpy as np
        lon, lat = np.asarray(lons, dtype=np.float64), np.asarray(lats, dtype=np.float64)
        x, y = (lon-LON)*88400, (lat-LAT)*111000
        distance = river(self.number, x, y)
        checker = ((np.floor(x/43)*7 + np.floor(y/37)*13) % 17)/17 - .5
        stage = 23 + x*.0002 + checker*np.where(np.floor(x/2100) % 3 == 0, .02, .5)
        bank = 23 + x*.0002 + np.clip(-distance/60, 0, 1)*(3 + 9*(np.floor(x/1700) % 5)) + checker*(np.floor(x/900) % 4)*6
        heights = np.where(distance > 2, stage, bank)
        heights = np.where(np.floor(x/310) % 23 == 0, heights+19.5, heights)  # bridges
        weights = np.where(np.floor((x+y)/70) % 61 == 0, np.where(np.floor(y/70) % 2 == 0, 0., .75), 1.)
        return np.where(weights == 0, 0., heights), weights


def package(number):
    """The same heights as a package of rasters."""
    import numpy as np
    place = folder() / f'package {number}'
    if not (place / 'manifest.json').is_file():
        place.mkdir(exist_ok=True)
        ground, tiles = Ground(number), []
        for name, west, kind in (('west.bin', 126.75, 'float32'), ('east.bin', 127., 'int16')):
            columns, rows, step = 301, 217, 1/1200
            lon, lat = west+np.arange(columns)*step, 37.65-np.arange(rows)*step
            heights, weights = ground.sample_many(*np.meshgrid(lon, lat))
            heights = np.where(weights > 0, heights, -9999)
            (place / name).write_bytes((np.rint(heights) if kind == 'int16' else heights).astype('<i2' if kind == 'int16' else '<f4').tobytes())
            tiles.append(dict(file=name, dtype=kind, width=columns, height=rows, west=west, north=37.65, dx=step, dy=step, nodata=-9999,
                              bounds=[west, 37.65-(rows-1)*step, west+(columns-1)*step, 37.65]))
        (place / 'geoid.bin').write_bytes(np.linspace(21.5, 24.25, 49, dtype='<f4').tobytes())
        geoid = dict(file='geoid.bin', dtype='float32', width=7, height=7, west=126.25, north=38.25, dx=.25, dy=.25, nodata=None)
        (place / 'manifest.json').write_text(json.dumps(dict(schema_version=1, vertical_datum='egm96', surface='bare_earth', credit='made',
                                                             version=f'package-{number}', tiles=tiles, geoid=geoid, blend_degrees=.02)))
    return place


def dem_of(number, kind):
    """What answers heights; opened once, as in the program."""
    if (number, kind) not in _made:
        from data.terrain.local_dem import LocalDem
        _made[number, kind] = (Ground(number) if kind == 'stand-in' else LocalDem(package(number)) if kind == 'package'
                               else LocalDem(real(PACKAGES, 'manifest.json')))
    return _made[number, kind]


def near_shore(rng, number, lon, lat):
    """Which of these places lie close to the shore line."""
    import numpy as np
    if number != 'real':
        return np.abs(river(number, (lon-LON)*88400, (lat-LAT)*111000)) < 120
    # From Yeouido to Jamsil, close enough for a third of them to lie on a bank.
    known = np.array([(126.928, 37.534), (126.934, 37.535), (127.09, 37.524), (127.067, 37.525), (126.924, 37.524), (126.97, 37.5178),
                      (126.953, 37.532), (127.042, 37.534)])
    return np.min([np.maximum(np.abs(lon-x), np.abs(lat-y)) for x, y in known], axis=0) < .004


def places(seed, count, number):
    """Longitudes, latitudes, heights and weights: along the shore line and all over the picture, on posts, on the borders of
    blocks and at the ends of the reach."""
    import numpy as np
    rng = np.random.default_rng(seed)
    many = count*60 + 60
    lon, lat = LON+rng.uniform(-.225, .225, many), LAT+rng.uniform(-.078, .078, many)
    for values, centre, reach in ((lon, LON, .222), (lat, LAT, .076)):
        way = rng.integers(0, 14, many)
        values[way == 0] = np.rint(values[way == 0]*3600)/3600
        values[way == 1] = np.rint(values[way == 1]*3600/128)*128/3600
        values[way == 2] = np.rint(values[way == 2]*7200)/7200
        edge = way == 3
        values[edge] = centre + reach*np.where(rng.random(many)[edge] < .5, -1, 1) + rng.integers(-2, 3, many)[edge]*2.**-46
    order = np.argsort(~(near_shore(rng, number, lon, lat) & (rng.random(many) < .7)), kind='stable')  # those on the shore first
    chosen = np.concatenate([order[:count*3//4], order[many-(count-count*3//4):]])
    lon, lat = lon[chosen], lat[chosen]
    heights = np.rint(rng.uniform(-20, 80, count)*64)/64
    weights = np.array([0., .5, 1-2.**-53, 1., 1+2.**-52, math.nan])[rng.choice(6, count, p=(.03, .03, .03, .85, .03, .03))]
    return lon, lat, heights, weights


_banks = {}


def run(case):
    import numpy as np
    from visualization.han_bank_terrain import HanBankTerrain, bank_profile
    kind, *rest = case
    if kind == 'profile':
        raw, valid, distance = field(*rest)
        before = raw.copy()
        result = bank_profile(raw, valid, distance)
        assert np.array_equal(raw, before)
        changed = result != raw
        return result is raw, digest(result), int(changed.sum()), [float(v) for v in result[changed][:3]]
    if kind == 'file':
        way, seed = rest
        place = folder() / '강 그림.bin'
        if way not in ('missing', 'folder'):
            place.write_bytes(bytes_of(way, seed))
        elif place.exists():
            place.unlink()
        asked = str(place) if way == 'text' else folder() if way == 'folder' else place
        banks = HanBankTerrain.load(Ground(0), asked)
        return banks and banks.version
    number, heights_of, seed, count = rest
    banks = _banks.get((number, heights_of))
    if type(banks) is not HanBankTerrain:  # opened once, as in the program; once more for every change mutate.py makes in the module
        banks = HanBankTerrain.load(dem_of(number, heights_of), real(PICTURES) if number == 'real' else picture(number))
        _banks[number, heights_of] = banks
    lon, lat, heights, weights = places(seed, count, number)
    before = heights.copy()
    banks.apply(*((lon.tolist(), lat.tolist()) if seed % 3 == 0 else (lon, lat)), heights, weights)
    changed = heights != before
    return banks.version, digest(heights), int(changed.sum()), [float(v) for v in heights[changed][:3]]
