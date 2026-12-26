"""models/operations_buildings.py: the highest roof within a square, with and without the buildings under the decks."""
from array import array
import json
import math
from pathlib import Path
import sys
import tempfile
import weakref
from zipfile import ZipFile

SURVEY = Path('data/simulation/operations_buildings.zip')
BINS = 6400  # in a degree
COMPARE_INPUTS = False  # the sets of ports are long and only read
built = weakref.WeakKeyDictionary()  # of the module, for each set of ports: the buildings (33 ms each)


def cases(rng, count):
    cells, hosts = survey()
    yield from (('flag',), ('rings', []), ('rings', [{}]), ('zip', 'version'), ('zip', 'tile_size'), ('zip', 'short'), ('zip', 'none'), ('zip', 'no manifest'),
                ('zip', 'two rows'))
    for ports, questions in captured():  # what a flown day asked, with the decks it flew from
        yield 'roofs', ports, questions
    # Decks of the vertiports that the survey was made with, all moved by the same metres, some of them, none.
    decks = [(deck_over(rng, outline)) for _, _, outline in hosts]
    sets = [(), decks, [moved(deck, rng.uniform(-90, 90), rng.uniform(-90, 90)) for deck in decks], decks[::3],
            [moved(deck, 1e4, 0.) for deck in decks[:9]], [moved(deck, rng.gauss(0, 12), rng.gauss(0, 12)) for deck in decks]]
    while True:
        chance = rng.random()
        if chance < .2:
            yield 'rings', [port_of(rng) for _ in range(rng.randrange(1, 6))]
        elif chance < .3:
            yield 'made', *made_survey(rng)
        else:
            ports = rng.choice(sets)
            yield 'roofs', ports, [question(rng, cells, hosts) for _ in range(rng.randrange(1, 12))]


def survey():
    """The cells of the installed survey, and its buildings that stand under a deck."""
    with ZipFile(SURVEY) as archive:
        manifest = json.loads(archive.read('manifest.json'))
    cells = [tuple(cell) for cell in manifest['cells']]
    return cells, [(tuple(map(int, key.split('_'))), bins, outline)
                   for key, items in manifest['hosts'].items() for _, outline, bins in items]


def deck_over(rng, outline):
    """A vertiport whose deck lies over a building, given in one of the ways a layout is given."""
    west, east = min(point[0] for point in outline), max(point[0] for point in outline)
    south, north = min(point[1] for point in outline), max(point[1] for point in outline)
    latitude, longitude = (south + north)/2, (west + east)/2
    x, y = (east - west)/2*111320*math.cos(math.radians(latitude)) + 2., (north - south)/2*111320 + 2.
    corners = [[-x, -y], [x, -y], [x, y], [-x, y]]
    platform = rng.choice((dict(corners_m=corners), dict(corners_m=corners, outline_m=[[a*1.2, b*1.2] for a, b in corners]), dict(corners_m=corners, outline_m=[])))
    if rng.random() < .5:
        return dict(latitude=latitude, longitude=longitude, layout=dict(platform=platform))
    return dict(latitude=0., longitude=0., layout=dict(platform=platform, frame=dict(latitude=latitude, longitude=longitude)))


def moved(deck, east_m, north_m):
    layout = dict(deck['layout'])
    frame = dict(layout.get('frame') or deck)
    layout['frame'] = dict(latitude=frame['latitude'] + north_m/111320, longitude=frame['longitude'] + east_m/88000)
    return dict(deck, layout=layout)


def port_of(rng):
    """A vertiport as anything between nothing and a full layout."""
    ring = [[rng.uniform(-60, 60), rng.uniform(-60, 60)] for _ in range(rng.choice((0, 2, 3, 4, 9)))]
    platform = rng.choice((None, {}, dict(outline_m=ring), dict(corners_m=ring), dict(outline_m=[], corners_m=ring), dict(outline_m=ring, corners_m=[[0, 0]]*4),
                           dict(outline_m=[tuple(point) for point in ring]), dict(outline_m=None, corners_m=None)))
    layout = rng.choice((None, {}, dict(platform=platform), dict(platform=platform), dict(platform=platform, frame=dict(latitude=rng.uniform(-90, 90), longitude=127)),
                         dict(platform=platform, frame={}), dict(platform=platform, frame=dict(latitude=37.5))))
    port = dict(latitude=rng.choice((37, rng.uniform(33, 39), rng.uniform(-90, 90))), longitude=rng.uniform(-180, 180), layout=layout)
    if rng.random() < .1:
        port.pop(rng.choice(('latitude', 'longitude', 'layout')))
    return port


def question(rng, cells, hosts):
    """A place and a radius: near a restored building, inside a cell, on its border, on the border of a bin, outside."""
    if rng.random() < .4:
        cell, bins, outline = rng.choice(hosts)
        index = rng.choice(bins)
        column, row = cell[0]*64 + index % 64, cell[1]*64 + index//64
    else:
        cell = rng.choice(cells)
        column, row = cell[0]*64 + rng.choice((0, 63, rng.randrange(64))), cell[1]*64 + rng.choice((0, 63, rng.randrange(64)))
    longitude, latitude = (column + rng.random())/BINS, (row + rng.random())/BINS
    if rng.random() < .15:
        longitude, latitude = rng.choice((column/BINS, longitude)), rng.choice((row/BINS, latitude))
    if rng.random() < .04:
        longitude, latitude = longitude + rng.uniform(-.3, .3), latitude + rng.uniform(-.3, .3)
    radius = rng.choice((0, 0., 15., 30, 80., 193.077, rng.uniform(0, 200), rng.uniform(0, 1500)))
    if rng.random() < .03:
        latitude, longitude, radius = rng.choice(((math.nan, longitude, 1.), (latitude, math.inf, 1.), (latitude, longitude, math.nan), (90., longitude, 5.),
                                                  (89.99999, longitude, 30.), (latitude, longitude, math.inf)))
    return latitude, longitude, radius


def made_survey(rng):
    """A small survey, also west of Greenwich, south of the equator and beside the pole, with buildings under decks of its own."""
    column, row = rng.choice(((12700, 3750), (-3, -2), (-1, -1), (0, 0), (5, -4), (12700, 8999)))
    cells = [(column + x, row + y) for x in range(rng.randrange(1, 4)) for y in range(rng.randrange(1, 3))]
    tiles = {cell: sorted((rng.randrange(4096), rng.choice((1, 65535, rng.randrange(1, 3000)))) for _ in range(rng.choice((0, 3, 60, 900)))) for cell in cells}
    if rng.random() < .3 and len(cells) > 1:
        tiles.pop(rng.choice(cells))
    hosts, ports = {}, []
    for _ in range(rng.randrange(0, 5)):
        cell = rng.choice(sorted(tiles) if rng.random() < .97 else cells)
        x, y = (cell[0]*64 + rng.randrange(1, 63))/BINS, (cell[1]*64 + rng.randrange(1, 63))/BINS
        reach = rng.uniform(.5, 2)/BINS
        outline = [[x - reach, y - reach], [x + reach, y - reach], [x + reach, y + reach], [x - reach, y + reach]][:rng.choice((4, 4, 4, 2))]
        bins = sorted({rng.randrange(4096) for _ in range(rng.randrange(1, 9))})
        hosts.setdefault(f'{cell[0]}_{cell[1]}', []).append([rng.choice((0, 5, 65535, rng.randrange(1, 3000))), outline, bins])
        if rng.random() < .5:
            ports.append(dict(latitude=y, longitude=x, layout=dict(platform=dict(corners_m=[[-9, -9], [9, -9], [9, 9], [-9, 9]]))))
    questions = []
    for _ in range(20):
        cell = rng.choice(cells)
        index = rng.choice([item[0] for item in tiles.get(cell, ())] + [index for host in hosts.get(f'{cell[0]}_{cell[1]}', ()) for index in host[2]] + [rng.randrange(4096)])
        questions.append(((cell[1]*64 + index//64 + rng.random())/BINS, (cell[0]*64 + index % 64 + rng.random())/BINS,
                          rng.choice((0., 0., 20., rng.uniform(0, 2), rng.uniform(0, 900)))))
    return tiles, hosts, ports, questions


def write(folder, tiles, hosts=None, **manifest):
    path = Path(folder) / 'buildings.zip'
    with ZipFile(path, 'w') as archive:
        for (column, row), roofs in tiles.items():
            if isinstance(roofs, bytes):
                archive.writestr(f'{column}_{row}.bin', roofs)
                continue
            grid = array('H', bytes(8192))
            for index, height in roofs:
                grid[index] = height
            if sys.byteorder != 'little':
                grid.byteswap()
            archive.writestr(f'{column}_{row}.bin', grid.tobytes())
        if manifest.pop('manifest', True):
            archive.writestr('manifest.json', json.dumps(dict(dict(version=1, tile_size=64, cells=[list(cell) for cell in tiles], hosts=hosts or {}), **manifest)))
    return path


def answers(buildings, questions):
    found = []
    for latitude, longitude, radius in questions:
        try:
            found.append(buildings.top_agl(latitude, longitude, radius))
        except (ValueError, OverflowError) as error:
            found.append((type(error).__name__, str(error)))
    return found


def run(case):
    from models import operations_buildings as module
    kind, *arguments = case
    if kind == 'flag':
        return module.OperationsBuildings(SURVEY, ()).require_coverage, module.TILE_SIZE
    if kind == 'rings':
        return module.deck_rings(*arguments)
    if kind == 'roofs':
        ports, questions = arguments
        made, key = built.setdefault(module, {}), json.dumps(ports)
        if key not in made:
            made[key] = module.OperationsBuildings(SURVEY, ports)
        return answers(made[key], questions)
    with tempfile.TemporaryDirectory() as folder:
        if kind == 'zip':
            broken = {'version': dict(version=2), 'tile_size': dict(tile_size=32), 'none': dict(cells=[]), 'no manifest': dict(manifest=False)}.get(arguments[0], {})
            tiles = {(0, 0): {'short': bytes(8190), 'two rows': bytes(256)}.get(arguments[0], [])}
            buildings = module.OperationsBuildings(write(folder, tiles, **broken), ())
            return buildings.top_agl(0., 0., 1.)
        tiles, hosts, ports, questions = arguments
        path = write(folder, tiles, hosts)
        try:
            bare = module.OperationsBuildings(path, ())
        except KeyError as error:  # a building in a cell without a tile: named in both, in quotation marks in one
            return 'KeyError', str(error).strip("'")
        first = answers(bare, questions)
        decked = module.OperationsBuildings(path, ports)
        # Both come from one reading of the file: the second must not have changed the first.
        return first, answers(decked, questions), answers(bare, questions)
