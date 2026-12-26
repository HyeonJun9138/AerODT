"""data/terrain/local_dem.py: heights out of a package of rasters, one place at a time and many at once.

Packages made here, every way to break one, and the two real ones of the workspace (PARITY_TERRAIN names another folder;
without them only the made ones are asked).
What a KeyError, a ValueError of the module or a missing file says is compared; for the other errors only their kind,
because Python describes those in its own words ("'<=' not supported between instances of ...").
"""
import json
import math
import os
from pathlib import Path
import runpy
import shutil
import struct
import tempfile

WHOLE = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'places.py'))['WHOLE']

COMPARE_INPUTS = False
NEAR = (-math.nextafter(1e-7, 1), -1.0005e-7)  # a gap just too wide for the 1e-7 behind which a sheet still has a neighbour
PACKAGES = ('fabdem_v1_2/package', 'conditioned_urban_riverside_20260921/package')
OWN = Path(__file__).resolve().parents[3] / 'data/workspace/terrain'
TERRAIN = Path(os.environ.get('PARITY_TERRAIN') or (OWN if (OWN / PACKAGES[0]).is_dir() else WHOLE / 'data/workspace/terrain'))
MESSAGES = ('Unsupported DEM package', 'Invalid raster count', 'Invalid terrain blend distance', 'Invalid raster path or type',
            'Invalid raster geometry', 'Invalid raster length')


def cases(rng, count):
    real = [name for name in PACKAGES if (TERRAIN / name / 'manifest.json').is_file()
            ] if os.environ.get('PARITY_REAL') != 'off' else []
    deck = []
    while True:
        way = rng.random()
        if real and way < .3:
            name = rng.choice(real)
            manifest = json.loads((TERRAIN / name / 'manifest.json').read_text(encoding='utf-8'))
            slim = dict(vertical_datum=manifest['vertical_datum'], tiles=[dict(bounds=t['bounds'], dx=t['dx'], dy=t['dy'],
                        west=t['west'], north=t['north'], width=t['width'], height=t['height']) for t in manifest['tiles']])
            yield 'real', name, [step(rng, slim, 40) for _ in range(rng.randrange(1, 5))]
        elif way < .35:
            yield 'package', *on_the_limits(rng)
        elif way < .75:
            manifest, files = package(rng)
            yield 'package', manifest, files, steps(rng, manifest, files)
        else:
            yield 'broken', *broken(rng, deck)


# ---- packages

def package(rng):
    """A manifest and its rasters: sheets side by side with some left out, or lying over each other."""
    dx, dy = rng.choice(((.5, .5), (.25, .5), (.1, .1), (1/3, .2), (1/120, 1/120), (0.0002777777777777778, 0.00027777777777778173)))
    width, height = rng.randrange(2, 8), rng.randrange(2, 8)
    west, north = rng.choice(((126, 38), (126.0, 38.0), (127.1, 36.99999999999999), (-.5, .5), (0, 0), (-120.25, -33.5), (179, 89)))
    columns, rows = rng.choice(((1, 1), (1, 1), (2, 1), (1, 2), (2, 2), (3, 2), (3, 3), (5, 2)))
    exact = rng.random() < .25  # nothing is rounded here: places lie exactly on a limit, borders exactly at the reach of an edge
    if exact:
        dx, dy = rng.choice((.5, .25)), rng.choice((.5, .25))
        west, north = -rng.randrange(columns + 1) * (width - 1) * dx, rng.randrange(rows + 1) * (height - 1) * dy
    bricks = (width - 1) * dx / 2 * (rng.random() < .5) if exact else 0  # every other row begins at the middle of a sheet
    meridians = [west + c * (width - 1) * dx for c in range(columns + 1)]
    parallels = [north - r * (height - 1) * dy for r in range(rows + 1)]
    places = [(c, r) for r in range(rows) for c in range(columns)]
    if len(places) > 1 and rng.random() < .6:
        places = rng.sample(places, rng.randrange(1, len(places)))
    holes = rng.choice((0, 0, .03, .3))
    tiles, files = [], {}
    for number, (c, r) in enumerate(places):
        wide, high = width, height
        if rng.random() < .25:  # lies over its neighbour
            wide, high = width + rng.randrange(3), height + rng.randrange(3)
        name = f'n{number}.bin'
        left, right = meridians[c] + r % 2 * bricks, meridians[c+1] + r % 2 * bricks
        grid, files[name] = raster(rng, name, left, parallels[r], dx, dy, wide, high, holes)
        grid['bounds'] = ([left, parallels[r+1], right, parallels[r]] if (wide, high) == (width, height)
                          else [grid['west'], grid['north']-(high-1)*dy, grid['west']+(wide-1)*dx, grid['north']])
        if exact and rng.random() < .6:
            w, s, e, n = grid['bounds']
            a, b, c, d = (rng.choice((0, 0, 1e-7, 1e-7, 5e-8, 2e-7, dx/2, -1e-7, -2e-7, *NEAR)) for _ in range(4))
            grid['bounds'] = [w - a, s - b, e + c, n + d]
        elif rng.random() < .1:  # says more or less than the raster holds
            more = rng.choice((-.6, .4, 1.5))
            w, s, e, n = grid['bounds']
            grid['bounds'] = [w - more*dx, s - more*dy, e + more*dx, n + more*dy]
        tiles.append(grid)
    manifest = dict(schema_version=1, vertical_datum=rng.choice(('egm96', 'egm96', 'ellipsoid')), tiles=tiles, version='exact' if exact else 'made')
    if manifest['vertical_datum'] == 'egm96':
        margin = rng.choice((1, 1, 1, 0, -1)) * dx * 2
        across = (columns*(width-1)*dx + 2*margin) or dx
        down = (rows*(height-1)*dy + 2*margin) or dy
        many = rng.randrange(2, 6)
        geoid, files['geoid.bin'] = raster(rng, 'geoid.bin', west - margin, north + margin, max(across, dx)/(many-1),
                                           max(down, dy)/(many-1), many, many, rng.choice((0, 0, 0, .1)))
        manifest['geoid'] = geoid
    if rng.random() < .8:
        manifest['blend_degrees'] = rng.choice((.02, .02, .02, dx, dx*2, .001, .5, 1, 1.0, True))
    return manifest, files


def raster(rng, name, west, north, dx, dy, width, height, holes):
    kind = rng.choice(('int16', 'float32'))
    nodata = rng.choice((-32767, -9999, -9999.0, 0, None, 'none'))
    low, high = rng.choice(((0, 0), (-3, 3), (200, 900), (0, 30), (-32768, 32767)))
    posts = []
    for _ in range(width * height):
        post = rng.uniform(low, high)
        if rng.random() < holes:
            post = nodata if isinstance(nodata, (int, float)) else 12 if kind == 'int16' else rng.choice((math.nan, math.inf, -math.inf))
        elif rng.random() < .2:
            post = rng.choice((0, -0.0, float(round(low)), 1, -1))
        posts.append(int(post) if kind == 'int16' else post)
    grid = dict(file=name, dtype=kind, width=width, height=height, west=west, north=north, dx=dx, dy=dy, nodata=nodata)
    if nodata is None and rng.random() < .5:
        del grid['nodata']
    return grid, struct.pack(f'<{width*height}{"h" if kind == "int16" else "f"}', *posts)


def on_the_limits(rng):
    """A raster beside the zero meridian and the equator, where nothing is rounded, asked exactly on its limits; or two whose
    sheets leave a gap about as wide as the 1e-7 degrees behind which a sheet still has a neighbour."""
    dx, dy, width, height = rng.choice((.5, .25)), rng.choice((.5, .25)), rng.randrange(2, 6), rng.randrange(2, 6)
    wide, high = (width-1)*dx, (height-1)*dy
    manifest = dict(schema_version=1, vertical_datum=rng.choice(('egm96', 'ellipsoid')), blend_degrees=rng.choice((.02, .125, 1)), version='limits')
    files = {}
    if rng.random() < .5:
        grid, files['n0.bin'] = raster(rng, 'n0.bin', 0, 0, dx, dy, width, height, 0)
        grid['bounds'] = [-dx, -high-dy, wide+dx, dy]
        manifest['tiles'] = [grid]
        beside = [step for last in (width-1, height-1) for step in (
            -1e-7, -math.nextafter(1e-7, 0), -math.nextafter(1e-7, 1), -1.0005e-7, 0, last, last+1e-7, math.nextafter(last+1e-7, 0),
            math.nextafter(last+1e-7, 9), last+1.0005e-7)]
        points = [(step*dx, -rng.uniform(0, height-1)*dy) for step in beside[:10]] + [(rng.uniform(0, width-1)*dx, -step*dy) for step in beside[10:]]
    else:
        gap = rng.choice((0, 1e-7, math.nextafter(1e-7, 1), 1.0005e-7, 1.5e-7, 2e-7, 3e-7))
        if rng.random() < .5:  # side by side
            corners, sheets = ((-wide, 0), (0, 0)), ([-wide, -high, 0, 0], [gap, -high, wide, 0])
            points = [(rng.uniform(-.1, .1), rng.uniform(-high, 0)) for _ in range(12)]
        else:  # one above the other
            corners, sheets = ((0, high), (0, 0)), ([0, 0, wide, high], [0, -high, wide, -gap])
            points = [(rng.uniform(0, wide), rng.uniform(-.1, .1)) for _ in range(12)]
        manifest['tiles'] = []
        for number, ((west, north), bounds) in enumerate(zip(corners, sheets)):
            grid, files[f'n{number}.bin'] = raster(rng, f'n{number}.bin', west, north, dx, dy, width, height, 0)
            manifest['tiles'].append(dict(grid, bounds=bounds))
        rng.shuffle(manifest['tiles'])
    if manifest['vertical_datum'] == 'egm96':
        manifest['geoid'], files['geoid.bin'] = raster(rng, 'geoid.bin', -16, 16, 8, 8, 5, 5, 0)
    return manifest, files, [('sample', points), ('_sample', 0, points), ('sample_many', 'array', points), ('sample_msl', points)]


# Each thing that can be wrong with a package, or only looks wrong.
WRONG = [(part, field, value) for part, field, values in (
    ('manifest', 'schema_version', (2, 0, '1', None, 1.0, True, 1.5)),
    ('manifest', 'vertical_datum', ('egm2008', '', None, 96, ['egm96'], 'ellipsoid', 'egm96')),
    ('manifest', 'tiles', ([], {}, '', None, 5, dict(a=1), 'abc', [None], ['n0.bin'], [[1]], '256 sheets', '257 sheets')),
    ('manifest', 'blend_degrees', (0, -1, math.nan, math.inf, 2, 1.0000000000000002, '0.02', None, True, False, 1, 5e-324, [.02])),
    ('manifest', 'geoid', (None, [], {}, 5, 'geoid.bin')),
    ('grid', 'file', ('../<file>', 'sub/../<file>', 'sub/inside.bin', 'sub', '', '.', '..', 'missing.bin', '<FILE>', '<package>/<file>',
                      '<elsewhere>/<file>', None, 5)),
    ('grid', 'dtype', ('float64', 'uint16', '', None, 5, ['int16'], 'int16', 'float32')),
    *(('grid', side, (1, 0, -3, 10000, 10001, '3', None, 2.5, [2], True, 10**30)) for side in ('width', 'height')),
    *(('grid', step, (0, 0.0, -0.1, math.nan, 'x', None, 5e-324, [1])) for step in ('dx', 'dy')),
    ('tile', 'bounds', ([1, 2, 3], [1, 2, 3, 4, 5], [], None, 5, ['a', 'b', 'c', 'd'], [None]*4, 'abcd', [127, 38, 126, 37])),
    ('raster', '', ('empty', 'one byte', 'one less', 'one more', 'gone')),
    ('text', '', ('cut', 'empty', 'an empty table', 'utf-16', 'with a mark', 'no text', 'in lines', 'twice', 'a list', 'gone')),
    ('folder', '', ('path', 'dotted', 'missing')),
) for value in (*values, *(['left out'] if field else []))]


def broken(rng, deck):
    """A package and some of WRONG, one after the other: how it opens with each of them, and heights when it does."""
    manifest, files = package(rng)
    if len(deck) < 9:
        deck[:] = rng.sample(WRONG, len(WRONG))
    return manifest, files, [(*deck.pop(), rng.randrange(100), list(places(rng, manifest, 4))) for _ in range(9)]


def spoilt(manifest, files, part, field, value, pick):
    """(text of manifest.json or None, rasters that change, how the folder is named)"""
    manifest = json.loads(json.dumps(manifest))
    grids = manifest['tiles'] + ([manifest['geoid']] if 'geoid' in manifest and part != 'tile' else [])
    grid = grids[pick % len(grids)]
    if part == 'raster':
        data = files[grid['file']]
        return json.dumps(manifest), {grid['file']: {'empty': b'', 'one byte': b'x', 'one less': data[:-1], 'one more': data+b'\0',
                                                     'gone': None}[value]}, 'text'
    if part == 'text':
        text = json.dumps(manifest)
        return {'cut': text[:-1], 'empty': '', 'an empty table': '{}', 'utf-16': text.encode('utf-16'), 'with a mark': b'\xef\xbb\xbf'+text.encode(),
                'no text': b'\xff'+text.encode(), 'in lines': text.replace(' ', '\n'), 'twice': text.replace('"tiles"', '"x": 1, "tiles"'),
                'a list': f'[{text}]', 'gone': None}[value], {}, 'text'
    if part == 'folder':
        return json.dumps(manifest), {}, value
    record = manifest if part == 'manifest' else grid
    if value == 'left out':
        record.pop(field, None)
    elif isinstance(value, str) and value.endswith(' sheets'):
        manifest['tiles'] = manifest['tiles'][:1]*int(value.split()[0])
    else:
        record[field] = value.replace('<file>', grid['file']).replace('<FILE>', grid['file'].upper()) if isinstance(value, str) else value
    return json.dumps(manifest), {}, 'text'


# ---- questions

def places(rng, manifest, count):
    """Longitude and latitude, half of them beside a border, a corner or a post."""
    tiles, blend = manifest['tiles'], manifest.get('blend_degrees', .02)
    for _ in range(count):
        tile = rng.choice(tiles)
        w, s, e, n = tile['bounds']
        dx, dy = tile['dx'], tile['dy']
        way = 7 if manifest.get('version') == 'exact' and rng.random() < .4 else rng.randrange(11)
        if way == 0:
            lon, lat = rng.uniform(w-1, e+1), rng.uniform(s-1, n+1)
        elif way in (1, 2):
            reach = rng.choice((1.1*blend, .02, dx))
            lon, lat = rng.choice((w, e))+rng.uniform(-reach, reach), rng.choice((s, n))+rng.uniform(-reach, reach)
        elif way == 3:
            lon, lat = rng.choice((w, e))+rng.uniform(-1.1, 1.1)*blend, rng.uniform(s, n)
        elif way == 4:
            lon, lat = rng.uniform(w, e), rng.choice((s, n))+rng.uniform(-1.1, 1.1)*blend
        elif way == 5:
            lon = tile['west']+rng.randrange(tile['width'])*dx
            lat = tile['north']-rng.randrange(tile['height'])*dy
        elif way == 6:
            lon, lat = rng.choice((w, e, rng.uniform(w, e))), rng.choice((s, n, rng.uniform(s, n)))
        elif way == 7:
            little = rng.choice((0, 5e-8, 9.9e-8, 1e-7, 1e-7, 1e-7, 1.0005e-7, math.nextafter(1e-7, 1), math.nextafter(1e-7, 0), 2e-7, 1e-6))
            if rng.random() < .5:
                lon, lat = rng.choice((w-little*dx, e+little*dx, rng.uniform(w, e))), rng.choice((s-little*dy, n+little*dy))
            else:  # beside the raster itself, whatever the sheet says of its bounds
                lon = tile['west'] + rng.choice((-little, tile['width']-1+little, rng.uniform(0, tile['width']-1)))*dx
                lat = tile['north'] - rng.choice((-little, tile['height']-1+little, rng.uniform(0, tile['height']-1)))*dy
        elif way == 8:
            lon, lat = round(rng.uniform(w, e)), round(rng.uniform(s, n))
        elif way == 9:
            lon, lat = round(rng.uniform(w, e)*3600)/3600, round(rng.uniform(s, n)*3600)/3600
        else:
            lon, lat = rng.uniform(w, e), rng.uniform(s, n)
        yield lon, lat


def step(rng, manifest, count):
    points = list(places(rng, manifest, rng.randrange(1, count)))
    odd = [math.nan]*(manifest['vertical_datum'] == 'ellipsoid')  # many places at once: an IndexError in the reference on EGM96
    way = rng.random()
    if way < .4:
        if rng.random() < .1:
            points.append(rng.choice(((math.nan, points[0][1]), (points[0][0], math.nan), (math.inf, points[0][1]),
                                      (points[0][0], -math.inf), (1e300, -1e300), (math.nan, math.nan), (0, 0), (-0.0, 0.0))))
        return 'sample', points
    if way < .5:
        return 'sample_msl', points
    if way < .6:
        return '_sample', rng.choice(('geoid', rng.randrange(len(manifest['tiles'])))), points
    if way < .75:  # every crossing of some meridians and parallels: a map tile, or any
        lon, lat = points[0]
        fine = rng.choice((1/3600, 1/7200, .01, manifest['tiles'][0]['dx']/2))
        if rng.random() < .6:
            lons, lats = [lon+fine*i for i in range(rng.randrange(1, count))], [lat-fine*i for i in range(rng.randrange(1, count))]
        else:
            lons, lats = [p[0] for p in points[:12]], [p[1] for p in places(rng, manifest, 9)]
        if rng.random() < .1:
            row = rng.choice((lons, lats))
            row.insert(rng.randrange(len(row)+1), rng.choice((math.inf, -math.inf, 1e300, *odd)))
        return 'grid', lons, lats
    if rng.random() < .1:
        points.append(rng.choice(((math.inf, points[0][1]), (points[0][0], -math.inf), (1e300, -1e300), (0, 0),
                                  *((value, points[0][1]) for value in odd))))
    return 'sample_many', rng.choice(('list', 'list', 'array', 'tuple', 'table', 'columns', 'every_second', 'float32', 'whole', 'none',
                                      'one')), points


def steps(rng, manifest, files):
    result = [step(rng, manifest, 25) for _ in range(rng.randrange(1, 6))]
    way, name = rng.random(), rng.choice(list(files))
    inside = [t['bounds'] for t in manifest['tiles']]
    # A sheet that says a hair more than its raster holds: asked there for many places, the reference opened the raster to find nothing in it, and so
    # noticed that the file was gone. The program only opens what it reads.
    whole = all(abs((e-w)/t['dx']-t['width']+1) < 1e-9 for t in manifest['tiles'] for w, s, e, n in (t['bounds'],))
    if way < .1:
        result.append(('close',))
    elif way < .2:  # closed, written again, and read again
        size = struct.calcsize('<h') if len(files[name]) % 4 else struct.calcsize('<f')
        turned = b''.join(files[name][i:i+size] for i in range(len(files[name])-size, -1, -size))
        result.append(('write', name, turned))
    elif way < .3 and whole and files:  # gone after opening
        result.append(('without', name, [(rng.uniform(w, e), rng.uniform(s, n)) for w, s, e, n in inside]))
    return result + [step(rng, manifest, 12)]


# ---- the module under test

def told(error, folder):
    if isinstance(error, OSError):
        return type(error).__name__, error.errno, Path(str(error.filename)).name
    text = str(error)
    own = isinstance(error, (KeyError, json.JSONDecodeError, UnicodeDecodeError)) or text in MESSAGES
    return type(error).__name__, text if own else 'in words of its own'


def attempt(folder, call):
    try:
        return call()
    except Exception as error:  # noqa: BLE001  an error is an answer
        return told(error, folder)


def many(dem, shape, points):
    import numpy as np
    lons, lats = [p[0] for p in points], [p[1] for p in points]
    if shape == 'array':
        lons, lats = np.array(lons, dtype=np.float64), np.array(lats, dtype=np.float64)
    elif shape == 'tuple':
        lons, lats = tuple(lons), tuple(lats)
    elif shape == 'table':
        lons, lats = (np.resize(np.array(v, dtype=np.float64), (3, 5)) for v in (lons, lats))
    elif shape == 'columns':
        lons, lats = (np.asfortranarray(np.resize(np.array(v, dtype=np.float64), (4, 3))) for v in (lons, lats))
    elif shape == 'every_second':
        lons, lats = np.array(lons, dtype=np.float64)[::2], np.array(lats, dtype=np.float64)[::-1][:(len(lats)+1)//2]
    elif shape == 'float32':
        lons, lats = np.array(lons, dtype=np.float32), np.array(lats, dtype=np.float32)
    elif shape == 'whole':
        lons, lats = [round(max(-1e9, min(1e9, v))) if v == v else 0 for v in lons], [round(max(-1e9, min(1e9, v))) for v in lats]
    elif shape == 'none':
        lons, lats = [], []
    elif shape == 'one':
        lons, lats = lons[0], lats[0]
    heights, weights = dem.sample_many(lons, lats)
    assert heights is not weights and heights.flags.writeable and weights.flags.writeable
    return heights, weights


def ask(dem, folder, question):
    kind, *rest = question
    if kind == 'close':
        return dem.close()
    if kind == 'write':
        dem.close()
        (folder / rest[0]).write_bytes(rest[1])
        return None
    if kind == 'without':
        dem.close()
        kept = (folder / rest[0]).read_bytes()
        (folder / rest[0]).unlink()
        answers = [attempt(folder, lambda: dem.sample(lon, lat)) for lon, lat in rest[1]]
        answers.append(attempt(folder, lambda: dem.sample_many(*zip(*rest[1]))))
        (folder / rest[0]).write_bytes(kept)
        return answers, [dem.sample(lon, lat) for lon, lat in rest[1]]
    if kind == 'grid':
        import numpy as np
        return dem.sample_grid(*rest) if hasattr(dem, 'sample_grid') else dem.sample_many(*np.meshgrid(*rest))
    if kind == '_sample':
        grid = dem.manifest.get('geoid') if rest[0] == 'geoid' else dem.tiles[rest[0]]
        return [dem._sample(grid, lon, lat) for lon, lat in rest[1]] if grid else None
    if kind == 'sample_many':
        return many(dem, *rest)
    return [getattr(dem, kind)(lon, lat) for lon, lat in rest[0]]


def open_spoilt(LocalDem, base, folder, manifest, files, part, field, value, pick, points):
    text, changed, way = spoilt(manifest, files, part, field, value, pick)
    if isinstance(text, str):
        text = text.replace('<package>', folder.as_posix()).replace('<elsewhere>', base.as_posix()).encode()
    for name, data in {**changed, 'manifest.json': text}.items():
        (folder / name).write_bytes(data) if data is not None else (folder / name).unlink(missing_ok=True)
    opened = attempt(folder, lambda: LocalDem({'text': str(folder), 'path': folder, 'dotted': f'{folder}/sub/..', 'missing': base / 'nowhere'}[way]))
    try:
        if isinstance(opened, tuple):
            return opened
        return opened.directory == folder, [attempt(folder, lambda: opened.sample(lon, lat)) for lon, lat in points]
    finally:
        if not isinstance(opened, tuple):
            opened.close()
        for name in changed:
            (folder / name).write_bytes(files[name])


_open = {}


def run(case):
    from data.terrain.local_dem import LocalDem
    if case[0] == 'real':
        if case[1] not in _open:
            _open[case[1]] = LocalDem(TERRAIN / case[1])
        return [attempt(None, lambda: ask(_open[case[1]], None, question)) for question in case[2]]
    base = Path(tempfile.mkdtemp(prefix='parity_dem_')).resolve()
    try:
        folder = base / '지형 package'
        (folder / 'sub').mkdir(parents=True)
        manifest, files = case[1:3]
        for name, data in files.items():
            (folder / name).write_bytes(data)
        if case[0] == 'broken':
            first = files[manifest['tiles'][0]['file']]
            (folder / 'sub/inside.bin').write_bytes(first)
            return [open_spoilt(LocalDem, base, folder, manifest, files, *wrong) for wrong in case[3]]
        text = json.dumps(manifest)
        (folder / 'manifest.json').write_text(text, encoding='utf-8')
        dem = LocalDem(folder)
        try:
            answers = [attempt(folder, lambda: ask(dem, folder, question)) for question in case[3]]
            return answers, dem.manifest == json.loads(text), dem.tiles is dem.manifest['tiles'], dem.directory == folder
        finally:
            dem.close()
    finally:
        shutil.rmtree(base, ignore_errors=True)
