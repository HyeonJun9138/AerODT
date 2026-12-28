import json
import struct
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from data.terrain.local_dem import LocalDem
from visualization.local_terrain import LocalTerrainTiles
from communication.web.local_terrain_routes import create_local_terrain_router
from server.web_dashboard.library_settings import validate_settings, describe_library


def package(tmp_path, *, missing=False):
    grid=dict(file='height.bin',dtype='int16',width=3,height=3,west=126,north=38,
              dx=.5,dy=.5,bounds=[126,37,127,38],nodata=-32767)
    values=[100,110,120,110,120,130,120,130,140]
    if missing: values[4]=-32767
    (tmp_path/'height.bin').write_bytes(struct.pack('<9h',*values))
    (tmp_path/'geoid.bin').write_bytes(struct.pack('<9f',*[25]*9))
    geo={**grid,'file':'geoid.bin','dtype':'float32','nodata':None}
    (tmp_path/'manifest.json').write_text(json.dumps(dict(schema_version=1,vertical_datum='egm96',
        tiles=[grid],geoid=geo,version='test',blend_degrees=.02)))
    return LocalDem(tmp_path)


def test_bilinear_and_geoid_sign_edges_and_missing(tmp_path):
    dem=package(tmp_path)
    try:
        assert dem.sample(126.5,37.5)==(145,1)
        assert dem.sample(126.25,37.75)==(135,1)
        assert dem.sample(125.9,37.5)==(0,0)
        assert dem.sample(126,37.5)==(135,0)
        assert dem.sample(126.01,37.5)[1]==pytest.approx(.5)
    finally: dem.close()
    dem=package(tmp_path,missing=True)
    try: assert dem.sample(126.5,37.5)==(0,0)
    finally: dem.close()


def test_router_bounds_payload_cache_and_same_origin(tmp_path):
    dem=package(tmp_path);tiles=LocalTerrainTiles(dem)
    app=FastAPI();app.include_router(create_local_terrain_router(tiles));client=TestClient(app)
    base='/api/visualization/terrain/local'
    meta=client.get(base).json()
    assert meta['width']==65 and meta['vertical_datum']=='WGS84 ellipsoid'
    assert str(tmp_path) not in json.dumps(meta)
    level=10;x=int((126.5+180)/(180/2**level));y=int((90-37.5)/(180/2**level))
    path=f'{base}/{level}/{x}/{y}'
    response=client.get(path)
    assert response.status_code==200 and len(response.content)==65*65*8
    heights=struct.unpack('<8450f',response.content)
    assert all(130<h<160 for h in heights[:4225])
    assert all(w==1 for w in heights[4225:])
    assert client.get(path).content==response.content
    assert client.get(path+'?v='+meta['version']).content==response.content
    stale=client.get(path+'?v=old-dataset')
    assert stale.status_code==409 and stale.headers['cache-control']=='no-store'
    assert tiles.tile(level,x,y)==response.content
    assert client.get(f'{base}/14/0/0').status_code==204
    for level,x,y in [(15,1,1),(5,1,1),(10,-1,1),(10,2048,1),(10,1,1024)]:
        assert client.get(f'{base}/{level}/{x}/{y}').status_code==400
    assert client.get(path,headers={'Origin':'https://wrong.example'}).status_code==403
    assert client.get(base,headers={'Sec-Fetch-Site':'cross-site'}).status_code==403
    dem.close()


def test_invalid_package_fails_closed(tmp_path):
    dem=package(tmp_path);dem.close()
    (tmp_path/'height.bin').write_bytes(b'x')
    with pytest.raises(ValueError):LocalDem(tmp_path)


@pytest.mark.parametrize('blend',[0,-1,float('nan'),float('inf'),2])
def test_invalid_blend_fails_closed(tmp_path,blend):
    dem=package(tmp_path);dem.close()
    path=tmp_path/'manifest.json';manifest=json.loads(path.read_text())
    manifest['blend_degrees']=blend;path.write_text(json.dumps(manifest))
    with pytest.raises(ValueError):LocalDem(tmp_path)


def test_disabled_package_and_provider_settings():
    app=FastAPI();app.include_router(create_local_terrain_router(None));client=TestClient(app)
    assert client.get('/api/visualization/terrain/local').json()['enabled'] is False
    assert client.get('/api/visualization/terrain/local/10/1/1').status_code==404
    settings=validate_settings({'sources':{'terrain':{'provider':'local_dem'}}})
    assert settings['sources']['terrain']['provider']=='local_dem'
    assert settings['sources']['terrain']['enabled'] is True
    with pytest.raises(ValueError):validate_settings({'sources':{'terrain':{'provider':'file:///private'}}})
    terrain=next(s for s in describe_library()['sources'] if s['id']=='terrain')
    choices=next(f for f in terrain['fields'] if f['name']=='provider')['choices']
    assert {c['id'] for c in choices}=={'world_terrain','bare_earth_dem','local_dem','conditioned_dem'}
    assert next(c for c in choices if c['id']=='conditioned_dem')['label']=='보정 DEM 사용'
    assert validate_settings({'sources':{'terrain':{'provider':'conditioned_dem'}}})['sources']['terrain']['provider']=='conditioned_dem'


def test_adjacent_source_boundary_not_feathered(tmp_path):
    dem=package(tmp_path);dem.close()
    path=tmp_path/'manifest.json';m=json.loads(path.read_text())
    m['vertical_datum']='ellipsoid'
    m['tiles'].append({**m['tiles'][0],'west':127,'bounds':[127,37,128,38]})
    path.write_text(json.dumps(m));dem=LocalDem(tmp_path)
    try:
        assert dem.sample(127,37.5)[1]==1
        assert dem.sample(127.001,37.5)[1]==1
    finally:dem.close()


def test_conditioned_endpoint_is_separate_and_does_not_expose_paths(tmp_path):
    dem=package(tmp_path)
    try:
        app=FastAPI()
        app.include_router(create_local_terrain_router(None))
        app.include_router(create_local_terrain_router(LocalTerrainTiles(dem),source='conditioned'))
        client=TestClient(app);base='/api/visualization/terrain/conditioned'
        assert client.get('/api/visualization/terrain/local').json()['enabled'] is False
        assert client.get(base).json()['enabled'] is True
        assert str(tmp_path) not in client.get(base).text
        step=180/2**12;x=int((126.5+180)/step);y=int((90-37.5)/step)
        assert len(client.get(f'{base}/12/{x}/{y}').content)==33800
        assert client.get(base,headers={'Origin':'https://elsewhere.test'}).status_code==403
        assert client.get(base+'/15/0/0').status_code==400
        with pytest.raises(ValueError):create_local_terrain_router(None,source='../private')
    finally:dem.close()


def test_app_loads_conditioned_package_from_deployment_setting(tmp_path):
    from server.web_dashboard.application import create_app
    directory=tmp_path/'conditioned';directory.mkdir();package(directory).close()
    app=create_app({'workspace_directory':str(tmp_path/'workspace'),'cache_directory':str(tmp_path/'cache'),
                    'conditioned_dem_directory':str(directory),'local_dem_directory':str(tmp_path/'missing'),
                    'fixture_mode':True},sources=[])
    with TestClient(app) as client:
        assert client.get('/api/visualization/terrain/conditioned').json()['enabled'] is True
        assert client.get('/api/visualization/terrain/local').json()['enabled'] is False


def test_app_missing_conditioned_package_does_not_break_dashboard(tmp_path):
    from server.web_dashboard.application import create_app
    app=create_app({'workspace_directory':str(tmp_path),'cache_directory':str(tmp_path/'cache'),
                    'conditioned_dem_directory':str(tmp_path/'missing'),'fixture_mode':True},sources=[])
    with TestClient(app) as client:
        assert client.get('/api/visualization/terrain/conditioned').json()['enabled'] is False
        assert client.get('/api/visualization/terrain/conditioned/12/1/1').status_code==404


def test_sample_batch_round_trips_same_highest_detail_heights_and_weights(tmp_path):
    dem = package(tmp_path, missing=True)
    try:
        tiles = LocalTerrainTiles(dem)
        app = FastAPI()
        app.include_router(create_local_terrain_router(tiles, source='bare_earth'))
        client = TestClient(app)
        base = '/api/visualization/terrain/bare_earth'
        x, y = int(306.5 / (180 / 2**14)), int(52.5 / (180 / 2**14))
        url = base + '/samples/1'
        pairs = [(x + i, y - 1) for i in reversed(range(12))]
        xy = ','.join(f'{a}.{b}' for a, b in pairs)
        meta = client.get(base).json()
        assert meta['sample_batch'] == 1
        version = meta['version']
        response = client.get(url, params={'v': version, 'xy': xy})
        assert response.status_code == 200
        assert response.headers['cache-control'] == 'private, max-age=31536000, immutable'
        assert response.headers['x-content-type-options'] == 'nosniff'
        assert response.content == b''.join(client.get(f'{base}/14/{a}/{b}').content for a, b in pairs)
        assert len(response.content) == 12 * 65 * 65 * 8
        stale = client.get(url, params={'v': 'v0', 'xy': xy})
        assert stale.status_code == 409 and stale.headers['cache-control'] == 'no-store'
        assert client.get(url, params={'xy': xy}).status_code == 409
        for bad in ['', xy+f',{x}.{y}', '0.0,', '../0.0', '1.2.3', '-1.0', '32768.0', '1.16384',
                    '1.2,1.2', '1.0,1.2,foo', '1.5/1', '1.'+'9'*210]:
            assert client.get(url, params={'v': version, 'xy': bad}).status_code == 400, bad
        assert client.get(url, params={'v': version, 'xy': f'{x}.{y},0.0'}).status_code == 204
        for headers in ({'Origin': 'https://elsewhere.test'}, {'Sec-Fetch-Site': 'cross-site'}):
            assert client.get(url, params={'v': version, 'xy': xy}, headers=headers).status_code == 403
    finally:
        dem.close()


def test_a_page_opened_before_the_version_named_the_calculation_keeps_its_ground(tmp_path, monkeypatch):
    """Such a page goes on asking for the files alone; refused, it draws the world's surface model under the city."""
    dem = package(tmp_path)
    try:
        app = FastAPI()
        app.include_router(create_local_terrain_router(LocalTerrainTiles(dem)))
        client = TestClient(app)
        base = '/api/visualization/terrain/local'
        x, y = int(306.5 / (180 / 2**14)), int(52.5 / (180 / 2**14))
        version = client.get(base).json()['version']
        addresses = [f'{base}/14/{x}/{y}?v=', f'{base}/samples/1?xy={x}.{y}&v=', f'{base}/cells/1?xy={x}.{y}.3.4&v=']
        for address in addresses:
            old, new = client.get(address + 'test'), client.get(address + version)
            assert old.status_code == new.status_code == 200 and old.content == new.content, address
            assert old.headers['cache-control'] == 'private, max-age=3600', 'as long as it was kept then'
        # Another calculation is not what that page was shown.
        monkeypatch.setattr(LocalTerrainTiles, 'tile_format', 2)
        assert [client.get(address + 'test').status_code for address in addresses] == [409] * 3
    finally:
        dem.close()


def test_a_browser_keeps_a_ground_tile_for_good_only_under_the_version_of_files_and_calculation(tmp_path, monkeypatch):
    dem = package(tmp_path)
    try:
        app = FastAPI()
        app.include_router(create_local_terrain_router(LocalTerrainTiles(dem)))
        client = TestClient(app)
        base = '/api/visualization/terrain/local'
        x, y = int(306.5 / (180 / 2**12)), int(52.5 / (180 / 2**12))
        version = client.get(base).json()['version']
        assert version == f'test-t{LocalTerrainTiles.tile_format}'
        kept = client.get(f'{base}/12/{x}/{y}?v={version}')
        assert kept.status_code == 200 and kept.headers['cache-control'] == 'private, max-age=31536000, immutable'
        assert client.get(f'{base}/12/{x}/{y}').headers['cache-control'] == 'private, max-age=3600', 'nothing says what it is'
        # The same files, calculated in another way: another address, so the old copies are never shown again.
        monkeypatch.setattr(LocalTerrainTiles, 'tile_format', LocalTerrainTiles.tile_format + 1)
        assert client.get(base).json()['version'] != version
        stale = client.get(f'{base}/12/{x}/{y}?v={version}')
        assert stale.status_code == 409 and stale.headers['cache-control'] == 'no-store'
    finally:
        dem.close()


def test_sample_batch_handles_unavailable_package_without_returning_a_partial_tile():
    class Broken:
        def metadata(self):
            return {'version': 'test', 'max_level': 14}

        def tile(self, *args):
            raise OSError('missing')

    app = FastAPI()
    app.include_router(create_local_terrain_router(None))
    app.include_router(create_local_terrain_router(Broken(), source='conditioned'))
    client = TestClient(app)
    for source, code in [('local', 404), ('conditioned', 503)]:
        response = client.get(f'/api/visualization/terrain/{source}/samples/1?v=test&xy=1.2,2.3')
        assert response.status_code == code
        assert not response.content


def test_operations_clearance_matches_individual_samples_across_raster_edges(tmp_path):
    pytest.importorskip("numpy")
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation

    dem = package(tmp_path)
    try:
        height = OperationsElevation(dem, None)
        for y, x in ((37.5, 126.5), (37.0, 126.1), (37.99, 126.99), (38.1, 127.2)):
            r, c = round(y*3600), round(x*3600)
            for extent in (1, 9, 70):
                bounds = r-extent, r+extent, c-extent, c+extent
                points = [dem.sample(col/3600, row/3600)
                          for row in range(r-extent, r+extent+1) for col in range(c-extent, c+extent+1)]
                expected = max((z for z, covered in points if covered), default=-float("inf"))
                missing = any(not covered for _, covered in points)
                assert height.terrain_window(*bounds, 3600) == (expected, missing)
    finally:
        dem.close()


def test_operations_elevation_fills_only_holes_from_the_second_dem(tmp_path):
    pytest.importorskip("numpy")
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation

    second = tmp_path / "second"
    second.mkdir()
    first_dem, next_dem = package(tmp_path, missing=True), package(second)
    try:
        terrain = OperationsElevation(first_dem, next_dem)
        assert terrain(126.5, 37.5) == (145., 1.)
        assert terrain.terrain_window(135000, 135000, 455400, 455400, 3600) == (145., False)
        assert terrain.terrain_window(135000, 135000, 453600, 453600, 3600) == (-float("inf"), True)
    finally:
        first_dem.close()
        next_dem.close()


def test_operations_terrain_reuses_exact_posts_without_crossing_sources_or_remembering_errors():
    from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation

    class Dem:
        def __init__(self, offset):
            self.calls = 0
            self.offset = offset

        def sample(self, lon, lat):
            self.calls += 1
            if self.calls == 1:
                raise OSError("read interrupted")
            return (self.offset + lon, .75) if lat > 0 else (0., 0.)

    first, second = Dem(12.), Dem(14.)
    for source in (first, second):
        lookup = OperationsElevation(source)
        with pytest.raises(OSError):
            lookup(127., 37.)
        for _ in range(4):
            for lon in (127., 127.000000001):
                assert lookup(lon, 37.) == (source.offset + lon, .75)
            assert lookup(127., -37.) == (0., 0.)


def test_sparse_route_cells_are_byte_identical_to_their_north_west_tile_grid(tmp_path):
    # Include the DEM feather, a missing source and non-contiguous coordinates.
    dem = package(tmp_path, missing=True)
    try:
        tiles = LocalTerrainTiles(dem)
        app = FastAPI()
        app.include_router(create_local_terrain_router(tiles, source='bare_earth'))
        client = TestClient(app)
        base = '/api/visualization/terrain/bare_earth'
        described = client.get(base).json()
        assert described['sample_cells'] == 1
        x, y = int(306.5 / (180 / 2**14)), int(52.5 / (180 / 2**14))
        cells = [(x, y, 3, 54), (x, y, 0, 63), (x, y, 63, 0), (x-14, y-13, 34, 21), (x-45, y-35, 18, 0)]
        cells.extend((x+i//5, y-19, i, 63-i) for i in range(59))
        url = base+'/cells/1'
        seq = ','.join('.'.join(map(str,c)) for c in cells)
        def request(xy=seq, version=described['version'], **kwargs):
            return client.get(url, params={'v':version,'xy':xy}, **kwargs)
        response = request()
        assert response.status_code == 200
        assert response.headers['cache-control'] == 'private, max-age=31536000, immutable'
        assert response.headers['x-content-type-options'] == 'nosniff'
        assert len(response.content) == 64*32
        for i,(a,b,c,r) in enumerate(cells):
            grid = tiles.tile(14,a,b)
            expected = []
            for j in [0,65*65]:
                for idx in [0,1,65,66]:
                    k = 4*(j+r*65+c+idx)
                    expected.append(grid[k:k+4])
            assert response.content[32*i:32*i+32] == b''.join(expected)
        assert request(version='other').status_code == 409
        assert request('0.0.0.0').content == struct.pack('<8f',*([0]*8))
        for bad in ['', seq+f',{x}.{y}.12.33','1.2.3.4,','1.2.3.64','1.2.64.0','1.2.-1.3',
                    '1.2.3.4,1.2.3.4','1.2.3.4,1.2.3','32768.0.0.0','1.16384.1.1','../x','0.0.0.'+'1'*2048]:
            assert request(bad).status_code == 400,bad
        for headers in ({'Origin':'https://other.test'}, {'Sec-Fetch-Site':'cross-site'}):
            assert request(headers=headers).status_code == 403
    finally:
        dem.close()


def test_local_cells_work_without_numpy_or_partial_results():
    class Scalar:
        def sample(self,lon,lat):
            return lon-lat,.5
    values = struct.unpack('<8f',LocalTerrainTiles(Scalar()).cells([(0,0,63,63)]))
    assert values[:4] == pytest.approx((-270+126*180/2**20,-270+127*180/2**20,-270+127*180/2**20,-270+128*180/2**20))
    assert values[4:] == (.5,)*4
    class Missing:
        def metadata(self):return {'version':'1','max_level':14,'width':65}
        def cells(self, requests):raise OSError('unavailable')
    app = FastAPI()
    app.include_router(create_local_terrain_router(None))
    app.include_router(create_local_terrain_router(Missing(), source='conditioned'))
    for name,status in [('local',404),('conditioned',503)]:
        r = TestClient(app).get('/api/visualization/terrain/'+name+'/cells/1?v=1&xy=0.0.0.0')
        assert r.status_code == status and not r.content
