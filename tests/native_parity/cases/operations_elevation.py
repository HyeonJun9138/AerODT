"""solutions/aam/integrated_operations/mission/operations_elevation.py: the ground under the operating area.

Several packages behind each other, the holes of one filled by the next, asked for single places and for the highest
post of a window. The packages are made by the cases of local_dem. A source written in Python stands in here and there.
"""
import importlib.util
import json
import math
import os
from pathlib import Path
import shutil
import tempfile

COMPARE_INPUTS = False
_spec = importlib.util.spec_from_file_location('local_dem_cases', Path(__file__).with_name('local_dem.py'))
packages = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(packages)


def cases(rng, count):
    real = [name for name in packages.PACKAGES if (packages.TERRAIN / name / 'manifest.json').is_file()
            ] if os.environ.get('PARITY_REAL') != 'off' else []
    while True:
        if real and rng.random() < .4:
            names = rng.choice(([None, real[0]], [None, real[0]], [real[-1], real[0]], [real[-1]], real))
            tiles = []
            for name in filter(None, names):
                tiles += json.loads((packages.TERRAIN / name / 'manifest.json').read_text(encoding='utf-8'))['tiles']
            if rng.random() < .5:  # the operating area
                tiles = [dict(tiles[0], bounds=[126.7, 37.4, 127.2, 37.7], west=126., north=38.)]
            yield 'real', names, [question(rng, dict(tiles=tiles), (3600,), 90) for _ in range(rng.randrange(5, 25))]
            continue
        sources, made = [], []
        for _ in range(rng.choice((0, 1, 1, 2, 2, 3))):
            way = rng.random()
            if way < .15:
                sources.append(None)
            elif way < .3:
                sources.append(('python', rng.uniform(-50, 50), rng.randrange(2, 5), rng.random() < .3, rng.random() < .5))
            else:
                manifest, files = packages.package(rng)
                if made and rng.random() < .7:  # the same area again, with other holes
                    other = made[-1]['tiles']
                    for grid, like in zip(manifest['tiles'], other):
                        east, south = grid['west']+(grid['width']-1)*grid['dx'], grid['north']-(grid['height']-1)*grid['dy']
                        moved = like['bounds'][0]-grid['west'], like['bounds'][3]-grid['north']
                        grid['west'] += moved[0]
                        grid['north'] += moved[1]
                        grid['bounds'] = [grid['west'], south+moved[1], east+moved[0], grid['north']]
                    if manifest['vertical_datum'] == 'egm96' and rng.random() < .8:
                        manifest['geoid'].update(west=-181, north=91, dx=120, dy=60)
                sources.append(('package', manifest, files))
                made.append(manifest)
        around = rng.choice(made) if made else packages.package(rng)[0]
        # Windows need sources that answer for many places. A source that fails behind another one is only asked for
        # places: the reference reads 64 x 64 posts together, so it met the error for posts nobody had asked for.
        asked = list(filter(None, sources))
        whole = all(source[0] == 'package' or source[4] and not (source[3] and number) for number, source in enumerate(asked))
        yield 'made', sources, [question(rng, around, (3600, 3600., 10, 7, 120, 2) if whole else (), 70)
                                for _ in range(rng.randrange(2, 15))]


def question(rng, manifest, scales, widest):
    if not scales or rng.random() < .4:
        return next(packages.places(rng, manifest, 1))
    lon, lat = next(packages.places(rng, manifest, 1))
    scale = rng.choice(scales)
    row, col = math.floor(lat*scale), math.floor(lon*scale)
    high, wide = (rng.choice((0, 1, 5, 14, 30, rng.randrange(widest))) for _ in range(2))
    if rng.random() < .03:  # nothing asked for
        high = -70
    if rng.random() < .03:
        wide = -70
    south, west = row-rng.randrange(max(1, abs(high))), col-rng.randrange(max(1, abs(wide)))
    if rng.random() < .2:  # a border of the 64 posts the reference reads together
        south, west = south//64*64+rng.choice((-1, 0, 63)), west//64*64+rng.choice((-1, 0, 63))
    return south, south+high, west, west+wide, scale


class Written:
    """A source in Python: a slope with places it does not know, and an error the first time it is asked."""

    def __init__(self, base, holes, fails):
        self.base, self.holes, self.fails = base, holes, fails

    def sample(self, lon, lat):
        heights, weights = Many.sample_many(self, [lon], [lat])
        return float(heights[0]), float(weights[0])


class Many(Written):
    def sample_many(self, lons, lats):
        import numpy as np
        if self.fails:
            self.fails = False
            raise OSError('read interrupted')
        lon, lat = np.asarray(lons, dtype=np.float64), np.asarray(lats, dtype=np.float64)
        cell = (np.floor(lon*40)+2*np.floor(lat*40)) % self.holes
        return np.where(np.floor(lat*90) % 5 == 0, np.inf, self.base+lon*3-lat), np.where(cell == 0, 0., np.where(cell == 1, .25, 1.))


def ask(elevation, question):
    try:
        return elevation(*question) if len(question) == 2 else elevation.terrain_window(*question)
    except Exception as error:  # noqa: BLE001  an error is an answer
        return type(error).__name__, str(error)


_open = {}


def run(case):
    from data.terrain.local_dem import LocalDem
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation
    if case[0] == 'real':
        for name in filter(None, case[1]):
            if name not in _open:
                _open[name] = LocalDem(packages.TERRAIN / name)
        elevation = OperationsElevation(*(name and _open[name] for name in case[1]))
        return [ask(elevation, question) for question in case[2]]
    base, sources = Path(tempfile.mkdtemp(prefix='parity_ground_')).resolve(), []
    try:
        for number, source in enumerate(case[1]):
            if source is None:
                sources.append(None)
            elif source[0] == 'python':
                sources.append((Many if source[4] else Written)(*source[1:4]))
            else:
                folder = base / str(number)
                folder.mkdir()
                for name, data in source[2].items():
                    (folder / name).write_bytes(data)
                (folder / 'manifest.json').write_text(json.dumps(source[1]), encoding='utf-8')
                sources.append(LocalDem(folder))
        elevation = OperationsElevation(*sources)
        return [ask(elevation, question) for question in case[2]]
    finally:
        for source in sources:
            if hasattr(source, 'close'):
                source.close()
        shutil.rmtree(base, ignore_errors=True)
