"""Bare-earth terrain package (FABDEM): importer, sampling, metadata and the route.

ADR 20261119_bare_earth_terrain. The source tiles here are small synthetic GeoTIFFs laid
out like FABDEM's (one degree each, first point on the west and north edges).
"""
import json
import random
import struct

import numpy as np
import pytest
import rasterio
from fastapi import FastAPI
from fastapi.testclient import TestClient
from rasterio.transform import Affine

from communication.web.local_terrain_routes import create_local_terrain_router
from data.terrain.local_dem import LocalDem
from digital_twin.visualization.local_terrain import SIZE, LocalTerrainTiles
from project_support.tools.import_bare_earth_dem import CREDIT, build
from user_application.apps.web_dashboard.library_settings import describe_library, validate_settings

N = 4  # points per side of a synthetic tile (FABDEM has 3600)


def test_bank_filter_reduces_ripples_without_raising_water_or_cutting_high_ground():
    from digital_twin.visualization.han_bank_terrain import bank_profile
    y, x = np.indices((45, 80))
    distance = np.clip((16-y)*50., -64, 63.5)
    raw = np.where(y <= 16, 26.5, 42.+5.*np.sin(x*1.7))
    raw[:, 62:] = 105.
    valid = np.ones_like(raw, dtype=bool)
    valid[18, 25] = False
    result = bank_profile(raw, valid, distance)
    assert np.std(result[18, 12:22]) < .25*np.std(raw[18, 12:22])
    assert np.array_equal(result[:14], raw[:14])
    assert np.array_equal(result[:,62:],raw[:,62:])
    assert np.array_equal(result[33:],raw[33:])
    assert result[18,25] == raw[18,25]
    assert np.array_equal(bank_profile(raw,valid,np.full_like(raw,-64.)),raw)


def test_visual_bank_coordinates_cache_and_tiles_are_consistent(tmp_path):
    from pathlib import Path
    from digital_twin.visualization.han_bank_terrain import HanBankTerrain
    asset = Path(__file__).resolve().parents[3]/'digital_twin/model_library/visual_assets/environment/street_lights/han_banks.bin'
    class Grid:
        manifest = dict(vertical_datum='ellipsoid',version='bare-test',surface='bare_earth')
        tiles = [dict(bounds=[126,37,128,38])]
        def sample_many(self,x,y):
            x,y = np.asarray(x),np.asarray(y)
            return np.where(y>37.534,26.,40.+4.*np.sin(x*4400.)),np.ones_like(x)
    dem=Grid()
    invalid=tmp_path/'invalid.bin'
    invalid.write_bytes(asset.read_bytes()[:-5])
    assert HanBankTerrain.load(dem,invalid) is None
    assert HanBankTerrain.load(dem,tmp_path/'missing.bin') is None
    raw=LocalTerrainTiles(dem)
    tiles=LocalTerrainTiles(dem,shore_path=asset)
    assert tiles.metadata()['version'] != raw.metadata()['version']
    assert 'OpenStreetMap' in tiles.metadata()['credit']
    level=14
    step=180/2**level
    a,b=int((127.042+180)/step),int((90-37.534)/step)
    def mesh(l,i,j):
        return np.frombuffer(tiles.tile(l,i,j),'<f4').reshape(2,65,65)
    grid=mesh(level,a,b)
    assert tiles.tile(level,a,b) != raw.tile(level,a,b)
    assert np.array_equal(grid[:,:,-1],mesh(level,a+1,b)[:,:,0])
    assert np.array_equal(grid[:,-1,:],mesh(level,a,b+1)[:,0,:])
    iy,ix=32*(b%2),32*(a%2)
    assert np.array_equal(grid[:,::2,::2],mesh(13,a//2,b//2)[:,iy:iy+33,ix:ix+33])
    cells=np.frombuffer(tiles.cells([(a,b,18,24),(a,b,63,63)]),'<f4').reshape(2,2,2,2)
    assert np.array_equal(cells[0],grid[:,24:26,18:20])
    assert np.array_equal(cells[1],grid[:,63:,63:])
    assert tiles.tile(level,a+55,b)==raw.tile(level,a+55,b)


def write_tile(path, lat, lon, values, *, point=True, crs='EPSG:4326'):
    step = 1 / N
    # PixelIsPoint files are read by GDAL with the half-cell shift already applied.
    transform = Affine(step, 0, lon - step / 2, 0, -step, lat + 1 + step / 2)
    with rasterio.open(path, 'w', driver='GTiff', width=N, height=N, count=1, dtype='float32', crs=crs,
                       transform=transform, nodata=-9999) as dataset:
        dataset.write(np.asarray(values, dtype='float32'), 1)
        dataset.update_tags(AREA_OR_POINT='Point' if point else 'Area')


def plane(lat, lon):
    """Heights that rise 100 m per degree east and 10 m per degree north, as a FABDEM tile."""
    rows, cols = np.mgrid[0:N, 0:N]
    return 100 * (lon + cols / N - 126) + 10 * (lat + 1 - rows / N - 37)


@pytest.fixture
def sources(tmp_path):
    source = tmp_path / 'source'
    source.mkdir()
    for lat, lon in ((37, 126), (37, 127), (36, 126)):
        write_tile(source / f'N{lat}E{lon:03d}_FABDEM_V1-2.tif', lat, lon, plane(lat, lon))
    geoid = tmp_path / 'geoid.tif'
    with rasterio.open(geoid, 'w', driver='GTiff', width=9, height=9, count=1, dtype='float32', crs='EPSG:4326',
                       transform=Affine(1, 0, 121.5, 0, -1, 41.5)) as dataset:
        dataset.write(np.full((9, 9), 23.0, dtype='float32'), 1)
    return source, geoid


def test_importer_packages_tiles_with_their_neighbours_edge_and_the_geoid(tmp_path, sources):
    source, geoid = sources
    manifest = build(source, geoid, tmp_path / 'package')
    assert manifest['surface'] == 'bare_earth' and manifest['credit'] == CREDIT
    assert manifest['vertical_datum'] == 'egm96' and manifest['source']['licence'].startswith('CC BY-NC-SA 4.0')
    grids = {g['source_name']: g for g in manifest['tiles']}
    north_west = grids['N37E126_FABDEM_V1-2.tif']
    assert (north_west['width'], north_west['height']) == (N + 1, N + 1), 'one more column and row'
    assert north_west['bounds'] == [126, 37, 127, 38] and north_west['dtype'] == 'float32'
    dem = LocalDem(tmp_path / 'package')
    try:
        # Inside, on the source points: the plane plus the geoid, unrounded.
        assert dem.sample(126.25, 37.75) == (pytest.approx(25 + 7.5 + 23), 1)
        # On the seam between two source tiles and between their points: continuous, not feathered.
        for lon in (126.99, 127.0, 127.01):
            height, weight = dem.sample(lon, 37.5)
            assert weight == 1 and height == pytest.approx(100 * (lon - 126) + 5 + 23, abs=1e-3)
        height, weight = dem.sample(126.5, 36.99)
        assert weight == 1 and height == pytest.approx(50 - .1 + 23, abs=1e-3)
        # Where no tile follows (north-east is missing), the last column repeats and the
        # outer edge blends back to the world terrain.
        assert dem.sample(127.5, 38.0)[1] == 0
    finally:
        dem.close()


def test_importer_refuses_what_it_cannot_place(tmp_path, sources):
    source, geoid = sources
    build(source, geoid, tmp_path / 'package')
    with pytest.raises(ValueError, match='already exists'):
        build(source, geoid, tmp_path / 'package')
    empty = tmp_path / 'empty'
    empty.mkdir()
    with pytest.raises(ValueError, match='No FABDEM'):
        build(empty, geoid, tmp_path / 'p2')
    odd = tmp_path / 'odd'
    odd.mkdir()
    write_tile(odd / 'N37E126_FABDEM_V1-2.tif', 37, 126, plane(37, 126), crs='EPSG:3857')
    with pytest.raises(ValueError, match='EPSG:4326'):
        build(odd, geoid, tmp_path / 'p3')
    shifted = tmp_path / 'shifted'
    shifted.mkdir()
    write_tile(shifted / 'N37E126_FABDEM_V1-2.tif', 36, 126, plane(37, 126))  # named for 37, placed at 36
    with pytest.raises(ValueError, match='expected the tile corner'):
        build(shifted, geoid, tmp_path / 'p4')


def int16_package(tmp_path):
    grid = dict(file='height.bin', dtype='int16', width=3, height=3, west=126, north=38, dx=.5, dy=.5,
                bounds=[126, 37, 127, 38], nodata=-32767)
    (tmp_path / 'height.bin').write_bytes(struct.pack('<9h', 100, 110, 120, 110, -32767, 130, 120, 130, 140))
    (tmp_path / 'geoid.bin').write_bytes(struct.pack('<9f', *[25] * 9))
    (tmp_path / 'manifest.json').write_text(json.dumps(dict(
        schema_version=1, vertical_datum='egm96', tiles=[grid], version='t', blend_degrees=.02,
        geoid={**grid, 'file': 'geoid.bin', 'dtype': 'float32', 'nodata': None})))
    return tmp_path


@pytest.mark.parametrize('kind', ['bare_earth', 'int16'])
def test_many_points_at_once_answer_exactly_as_one_at_a_time(tmp_path, sources, kind):
    if kind == 'bare_earth':
        build(*sources, tmp_path / 'package')
        dem = LocalDem(tmp_path / 'package')
        box = (125.9, 36.9, 128.1, 38.1)
    else:
        dem = LocalDem(int16_package(tmp_path))
        box = (125.9, 36.9, 127.1, 38.1)
    rng = random.Random(7)
    points = [(rng.uniform(box[0], box[2]), rng.uniform(box[1], box[3])) for _ in range(800)]
    points += [(127.0, 37.5), (126.0, 37.5), (126.5, 38.0), (127.75, 36.5)]  # edges, seams, a missing corner
    try:
        heights, weights = dem.sample_many([p[0] for p in points], [p[1] for p in points])
        for (lon, lat), h, w in zip(points, heights, weights):
            assert (h, w) == pytest.approx(dem.sample(lon, lat), abs=1e-9)
    finally:
        dem.close()


def test_a_tile_is_the_same_bytes_either_way(tmp_path, sources):
    build(*sources, tmp_path / 'package')
    dem = LocalDem(tmp_path / 'package')
    try:
        tiles = LocalTerrainTiles(dem)
        step = 180 / 2**8
        west, north = -180 + int((126.7 + 180) / step) * step, 90 - int((90 - 37.4) / step) * step
        fast = tiles._payload(west, north, step)
        slow = []
        for name in ('heights', 'weights'):
            for row in range(SIZE):
                for col in range(SIZE):
                    slow.append(dem.sample(west + step * col / (SIZE - 1), north - step * row / (SIZE - 1))[name == 'weights'])
        assert fast == struct.pack('<' + 'f' * len(slow), *slow)
    finally:
        dem.close()


def test_route_serves_bare_earth_with_its_credit_surface_and_geoid(tmp_path, sources):
    build(*sources, tmp_path / 'package')
    dem = LocalDem(tmp_path / 'package')
    try:
        app = FastAPI()
        app.include_router(create_local_terrain_router(LocalTerrainTiles(dem), source='bare_earth'))
        client = TestClient(app)
        base = '/api/visualization/terrain/bare_earth'
        meta = client.get(base).json()
        assert meta['enabled'] and meta['surface'] == 'bare_earth' and meta['credit'] == CREDIT
        assert str(tmp_path) not in json.dumps(meta)
        g = meta['geoid']
        assert g['model'] == 'EGM96' and len(g['values']) == g['width'] * g['height']
        assert g['west'] <= 125.5 and g['north'] >= 38.5 and set(g['values']) == {23.0}
        step = 180 / 2**12
        x, y = int((126.5 + 180) / step), int((90 - 37.5) / step)
        assert len(client.get(f'{base}/12/{x}/{y}?v={meta["version"]}').content) == SIZE * SIZE * 8
        assert client.get(f'{base}/12/{x}/{y}?v=old').status_code == 409
        assert client.get(base, headers={'Origin': 'https://elsewhere.test'}).status_code == 403
    finally:
        dem.close()
    empty = FastAPI()
    empty.include_router(create_local_terrain_router(None, source='bare_earth'))
    assert TestClient(empty).get('/api/visualization/terrain/bare_earth').json()['enabled'] is False


def test_bare_earth_is_a_display_choice_and_world_terrain_stays_the_default():
    terrain = next(s for s in describe_library()['sources'] if s['id'] == 'terrain')
    choices = next(f for f in terrain['fields'] if f['name'] == 'provider')['choices']
    assert [c['id'] for c in choices][:2] == ['world_terrain', 'bare_earth_dem']
    assert validate_settings({'sources': {'terrain': {'provider': 'bare_earth_dem'}}})['sources']['terrain']['provider'] == 'bare_earth_dem'
    assert validate_settings({})['sources']['terrain']['provider'] == 'world_terrain'


def test_app_loads_the_bare_earth_package_from_its_deployment_setting(tmp_path, sources):
    from user_application.apps.web_dashboard.application import create_app
    build(*sources, tmp_path / 'package')
    app = create_app({'workspace_directory': str(tmp_path / 'workspace'), 'cache_directory': str(tmp_path / 'cache'),
                      'bare_earth_dem_directory': str(tmp_path / 'package'), 'fixture_mode': True}, sources=[])
    with TestClient(app) as client:
        assert client.get('/api/visualization/terrain/bare_earth').json()['surface'] == 'bare_earth'
    missing = create_app({'workspace_directory': str(tmp_path / 'w2'), 'cache_directory': str(tmp_path / 'c2'),
                          'bare_earth_dem_directory': str(tmp_path / 'nowhere'), 'fixture_mode': True}, sources=[])
    with TestClient(missing) as client:
        assert client.get('/api/visualization/terrain/bare_earth').json()['enabled'] is False
