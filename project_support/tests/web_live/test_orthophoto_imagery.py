"""Orthophoto imagery: importer, package reader, route, settings choice and the app wiring.

ADR 20261119_orthophoto_imagery. The sheets here are small synthetic GeoTIFFs laid out like the
NGII ones: no geotransform in the file, placed by a sheet list, overlapping their neighbour.
The picture is a smooth colour ramp (red east, green south) with a 32 m checker in blue, so a
corner written down wrong shows in the overlap.
"""
import io
import json
import math
import warnings

import numpy as np
import pytest
import rasterio
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from rasterio.errors import NotGeoreferencedWarning
from rasterio.warp import transform as transform_points

from communication.web.orthophoto_routes import CLEAR_TILE, create_orthophoto_router
from data.imagery.orthophoto_tiles import OrthophotoTiles
from project_support.tools.import_orthophoto import build, corner_from_listed_range, load_sheets
from user_application.apps.web_dashboard.library_settings import describe_library, validate_settings

PIXEL = 2.0
LEFT, TOP = 195000.0, 552000.0
SHEETS = (('A', LEFT, 220), ('B', LEFT + 200 * PIXEL, 200))  # 20 columns (40 m) of overlap
ROWS = 160
LEVELS = {'min_zoom': 14, 'max_zoom': 17}


def scene(x, y):
    """The ground's colour at EPSG:5186 (x, y)."""
    red = 40 + (x - LEFT) * .25
    green = 60 + (TOP - y) * .4
    blue = 120 + 60 * ((np.floor(x / 32) + np.floor(y / 32)) % 2)
    return np.stack(np.broadcast_arrays(red, green, blue)).astype(np.float32)


def write_sheet(path, left, top, columns):
    xs = left + (np.arange(columns) + .5) * PIXEL
    ys = top - (np.arange(ROWS) + .5) * PIXEL
    picture = np.clip(np.rint(scene(xs[None, :], ys[:, None])), 0, 255).astype(np.uint8)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', NotGeoreferencedWarning)
        with rasterio.open(path, 'w', driver='GTiff', width=columns, height=ROWS, count=3, dtype='uint8') as out:
            out.write(picture)


def write_listing(folder, corners=None, **extra):
    corners = corners or {name: left for name, left, _ in SHEETS}
    spec = {'schema_version': 1, 'name': 'test', 'credit': '시험 정사영상', 'crs': 'EPSG:5186', 'pixel_m': PIXEL,
            'sheets': [{'sheet': name, 'file': f'{name}.tif', 'left': corners[name], 'top': TOP} for name, _, _ in SHEETS],
            **extra}
    (folder / 'sheets.json').write_text(json.dumps(spec), encoding='utf-8')
    return folder / 'sheets.json'


@pytest.fixture
def listing(tmp_path):
    folder = tmp_path / 'source'
    folder.mkdir()
    for name, left, columns in SHEETS:
        write_sheet(folder / f'{name}.tif', left, TOP, columns)
    return write_listing(folder)


@pytest.fixture
def package(tmp_path, listing):
    path = tmp_path / 'package' / 'ortho.mbtiles'
    summary = build(listing, path, **LEVELS)
    tiles = OrthophotoTiles(path)
    yield path, summary, tiles
    tiles.close()


def lonlat(x, y):
    (lon,), (lat,) = transform_points('EPSG:5186', 'EPSG:4326', [x], [y])
    return lon, lat


def tile_of(lon, lat, zoom):
    n = 2 ** zoom
    fx = (lon + 180) / 360 * n
    fy = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return int(fx), int(fy), int((fx % 1) * 256), int((fy % 1) * 256)


def rgba_at(tiles, x, y, zoom=17):
    """The drawn colour at EPSG:5186 (x, y): what the map would show there (clear if no tile)."""
    tx, ty, px, py = tile_of(*lonlat(x, y), zoom)
    data = tiles.tile(zoom, tx, ty)
    if data is None:
        return np.zeros(4)
    with Image.open(io.BytesIO(data)) as image:
        return np.asarray(image.convert('RGBA'), np.float32)[py, px]


def test_importer_places_both_sheets_and_draws_the_ground_where_it_is(package):
    path, summary, tiles = package
    assert summary['overlaps'] == {'A/B': 0.0}
    assert set(summary['levels']) == {14, 15, 16, 17} and all(summary['levels'].values())
    meta = tiles.metadata()
    assert meta['enabled'] and meta['format'] == 'webp' and meta['sheets'] == 2 and meta['credit'] == '시험 정사영상'
    assert (meta['minimum_level'], meta['maximum_level']) == (14, 17) and meta['version'] == summary['version']
    west, north = lonlat(LEFT, TOP)
    east, south = lonlat(LEFT + 400 * PIXEL, TOP - ROWS * PIXEL)
    b = meta['bounds']
    assert b['west'] <= west + 1e-6 and b['east'] >= east - 1e-6 and b['south'] <= south + 1e-6 and b['north'] >= north - 1e-6
    # Centres of checker squares, well inside: one in A only, one in B only.
    for x, y in ((195184, 551856), (195600, 551856)):
        drawn = rgba_at(tiles, x, y)
        assert drawn[3] == 255
        assert np.abs(drawn[:3] - scene(np.float64(x), np.float64(y))).max() <= 6, (x, y, drawn)


def test_only_the_outer_edge_fades_and_the_seam_between_sheets_does_not(package):
    _, _, tiles = package
    y = 551856
    assert rgba_at(tiles, LEFT - 20, y)[3] == 0, 'west of everything: clear'
    assert 0 < rgba_at(tiles, LEFT + 2, y)[3] < 200, 'just inside the outer edge: fading'
    assert rgba_at(tiles, LEFT + 40, y)[3] == 255
    # A ends at 195440; B has been drawing for 38 m there.
    assert rgba_at(tiles, 195438, y)[3] == 255 and rgba_at(tiles, 195402, y)[3] == 255


def test_coarser_levels_are_the_average_of_their_children(package):
    _, _, tiles = package
    x, y = 195300, 551840
    drawn = rgba_at(tiles, x, y, zoom=15)
    assert drawn[3] == 255
    assert np.abs(drawn[:2] - scene(np.float64(x), np.float64(y))[:2]).max() <= 8


def test_the_same_sheets_give_the_same_version(tmp_path, listing, package):
    _, summary, _ = package
    again = build(listing, tmp_path / 'again.mbtiles', **LEVELS)
    assert again['version'] == summary['version'] and not (tmp_path / 'again.mbtiles.partial').exists()


def test_importer_refuses_what_it_cannot_place(tmp_path, listing):
    folder = listing.parent
    write_listing(folder, {'A': LEFT, 'B': LEFT + 200 * PIXEL + 1})
    with pytest.raises(ValueError, match='pixel grid'):
        load_sheets(folder / 'sheets.json')
    write_listing(folder, {'A': LEFT, 'B': LEFT + 202 * PIXEL})
    with pytest.raises(ValueError, match='disagree'):
        build(folder / 'sheets.json', tmp_path / 'out.mbtiles', **LEVELS)
    assert not (tmp_path / 'out.mbtiles').exists()
    spec = json.loads(write_listing(folder).read_text(encoding='utf-8'))
    spec['sheets'][1]['file'] = '../B.tif'
    (folder / 'sheets.json').write_text(json.dumps(spec), encoding='utf-8')
    with pytest.raises(ValueError, match='beside'):
        load_sheets(folder / 'sheets.json')
    write_listing(folder, schema_version=2)
    with pytest.raises(ValueError, match='schema'):
        load_sheets(folder / 'sheets.json')


def test_a_corner_comes_back_from_the_box_the_order_site_lists():
    left, top, width, height, pixel = 195531.0, 552879.0, 9240, 11496, .25
    xs, ys = transform_points('EPSG:5186', 'EPSG:5179', [left, left + width * pixel, left, left + width * pixel],
                              [top, top, top - height * pixel, top - height * pixel])
    found = corner_from_listed_range((min(xs), min(ys), max(xs), max(ys)), width, height, pixel)
    assert found[:2] == (left, top) and found[2] < .001


def test_reader_answers_xyz_rows_and_nothing_outside_its_levels(package):
    path, _, tiles = package
    tx, ty, _, _ = tile_of(*lonlat(195184, 551856), 17)
    assert tiles.tile(17, tx, ty)[:4] == b'RIFF'
    assert tiles.tile(13, tx >> 4, ty >> 4) is None and tiles.tile(18, tx * 2, ty * 2) is None
    with pytest.raises(ValueError):
        tiles.tile(17, 2 ** 17, 0)
    with pytest.raises(ValueError):
        tiles.tile(-1, 0, 0)
    with pytest.raises(FileNotFoundError):
        OrthophotoTiles(path.with_name('missing.mbtiles'))


def test_route_serves_tiles_by_version_and_a_clear_tile_where_no_sheet_reaches(tmp_path, package):
    _, summary, tiles = package
    app = FastAPI()
    app.include_router(create_orthophoto_router(tiles))
    client = TestClient(app)
    base = '/api/visualization/imagery/orthophoto'
    meta = client.get(base).json()
    assert meta['enabled'] and meta['version'] == summary['version'] and str(tmp_path) not in json.dumps(meta)
    tx, ty, _, _ = tile_of(*lonlat(195184, 551856), 17)
    found = client.get(f'{base}/17/{tx}/{ty}?v={meta["version"]}')
    assert found.status_code == 200 and found.headers['content-type'] == 'image/webp'
    assert 'immutable' in found.headers['cache-control'] and found.content == tiles.tile(17, tx, ty)
    assert client.get(f'{base}/17/{tx}/{ty}?v=old').status_code == 409
    clear = client.get(f'{base}/17/0/0?v={meta["version"]}')
    assert clear.status_code == 200 and clear.headers['content-type'] == 'image/png' and clear.content == CLEAR_TILE
    with Image.open(io.BytesIO(CLEAR_TILE)) as image:
        assert image.size == (256, 256) and image.convert('RGBA').getextrema()[3] == (0, 0)
    assert client.get(f'{base}/17/{2 ** 17}/0').status_code == 400
    assert client.get(base, headers={'Origin': 'https://elsewhere.test'}).status_code == 403
    assert client.get(f'{base}/17/{tx}/{ty}', headers={'Sec-Fetch-Site': 'cross-site'}).status_code == 403
    empty = FastAPI()
    empty.include_router(create_orthophoto_router(None))
    nothing = TestClient(empty)
    assert nothing.get(base).json()['enabled'] is False and nothing.get(f'{base}/17/0/0').status_code == 404


def test_orthophoto_is_an_imagery_choice_and_the_default_stays():
    imagery = next(s for s in describe_library()['sources'] if s['id'] == 'imagery')
    choices = [c['id'] for c in next(f for f in imagery['fields'] if f['name'] == 'provider')['choices']]
    assert 'ngii_ortho' in choices
    assert validate_settings({'sources': {'imagery': {'provider': 'ngii_ortho'}}})['sources']['imagery']['provider'] == 'ngii_ortho'
    assert validate_settings({})['sources']['imagery']['provider'] == 'world_imagery'


def test_app_serves_the_package_named_in_its_deployment_setting(tmp_path, package):
    from user_application.apps.web_dashboard.application import create_app
    path, summary, _ = package
    app = create_app({'workspace_directory': str(tmp_path / 'workspace'), 'cache_directory': str(tmp_path / 'cache'),
                      'orthophoto_package': str(path), 'fixture_mode': True}, sources=[])
    with TestClient(app) as client:
        assert client.get('/api/visualization/imagery/orthophoto').json()['version'] == summary['version']
    missing = create_app({'workspace_directory': str(tmp_path / 'w2'), 'cache_directory': str(tmp_path / 'c2'),
                          'orthophoto_package': str(tmp_path / 'nowhere.mbtiles'), 'fixture_mode': True}, sources=[])
    with TestClient(missing) as client:
        assert client.get('/api/visualization/imagery/orthophoto').json()['enabled'] is False
