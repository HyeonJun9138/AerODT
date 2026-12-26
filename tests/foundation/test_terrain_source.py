"""Terrain as the C++ calculations ask for it: every form Python hands over, many threads, files that go away."""
from concurrent.futures import ThreadPoolExecutor
import json
import math
import struct
import threading

import numpy as np
import pytest

from data.terrain.local_dem import LocalDem
from foundation.native import load
from solutions.aam.integrated_operations.mission.operations_elevation import OperationsElevation

elevation_source = load('terrain_source').elevation_source
UNKNOWN = (0., 0.)


@pytest.fixture
def package(tmp_path):
    """Four sheets of 21 x 21 posts, 0.1 degrees each, on EGM96."""
    folder = tmp_path/'지형'
    folder.mkdir()
    tiles = []
    for number in range(4):
        west, north = 127 + number % 2*.1, 37.6 - number//2*.1
        posts = [100*math.sin(col/3 + number) + row for row in range(21) for col in range(21)]
        (folder/f'{number}.bin').write_bytes(struct.pack('<441f', *posts))
        tiles.append(dict(file=f'{number}.bin', dtype='float32', width=21, height=21, west=west, north=north, dx=.005, dy=.005,
                          bounds=[west, north-.1, west+.1, north], nodata=-9999))
    (folder/'geoid.bin').write_bytes(struct.pack('<4f', 20, 21, 22, 23))
    geoid = dict(file='geoid.bin', dtype='float32', width=2, height=2, west=126, north=39, dx=3, dy=3, nodata=None)
    (folder/'manifest.json').write_text(json.dumps(dict(schema_version=1, vertical_datum='egm96', tiles=tiles, geoid=geoid)))
    return folder


def places(count):
    rng = np.random.default_rng(5)
    return rng.uniform(126.98, 127.22, count), rng.uniform(37.38, 37.62, count)


@pytest.mark.parametrize('answer, heard', [
    (12, (12., 1.)), (12.5, (12.5, 1.)), (np.float32(3), (3., 1.)),
    ((300., .25), (300., .25)), ([7, True], (7., 1.)), ((5., 1., 'x'), (5., 1.)),
    ((500., 0.), UNKNOWN), ((500., None), UNKNOWN), ((500.,), UNKNOWN), ((None, 1.), UNKNOWN),
    (None, UNKNOWN), ('high', UNKNOWN), (math.nan, UNKNOWN), ((math.inf, 1.), UNKNOWN),
])
def test_a_function_answers_a_height_or_a_pair_and_anything_else_is_no_terrain(answer, heard):
    asked = []
    source = elevation_source(lambda longitude, latitude: asked.append((longitude, latitude)) or answer)
    assert source.sample(127.5, 37.25) == heard and asked == [(127.5, 37.25)]
    assert source.is_python
    peak, missing = source.terrain_window(10, 12, 20, 21, 10)
    assert missing == (heard is UNKNOWN) and peak == (-math.inf if missing else heard[0])
    assert asked[1:] == [(col/10, row/10) for row in range(10, 13) for col in (20, 21)]


def test_a_function_that_fails_is_no_terrain_but_a_wish_to_stop_is_heard():
    def failing(error):
        def elevation(longitude, latitude):
            raise error
        return elevation_source(elevation)

    assert failing(RuntimeError('no tiles')).sample(127, 37) == UNKNOWN
    assert elevation_source(object()).sample(127, 37) == UNKNOWN  # cannot be called at all
    assert elevation_source(lambda longitude: 5.).sample(127, 37) == UNKNOWN
    with pytest.raises(KeyboardInterrupt):
        failing(KeyboardInterrupt()).sample(127, 37)
    assert elevation_source(None) is None


def test_a_source_in_cpp_is_asked_without_python(package):
    dem = LocalDem(package)
    ground = OperationsElevation(None, dem)
    for given, source in ((dem, dem), (dem.sample, dem), (ground, ground)):
        assert elevation_source(given) is source and not source.is_python
    assert elevation_source(ground.__call__).is_python  # another function than `sample`: called as it is
    assert elevation_source(dem.sample).terrain_window(135000, 135010, 457000, 457010, 3600) \
        == ground.terrain_window(135000, 135010, 457000, 457010, 3600)

    class Raised(LocalDem):
        def sample(self, lon, lat):
            height, weight = super().sample(lon, lat)
            return height + 1000., weight

    raised = Raised(package)
    assert elevation_source(raised.sample).sample(127.1, 37.5)[0] == dem.sample(127.1, 37.5)[0] + 1000.
    for source in (dem, raised):
        source.close()


def test_what_goes_wrong_in_a_python_source_is_passed_on():
    class Broken:
        def sample(self, lon, lat):
            raise OSError(5, 'read interrupted')

    class Short:
        def sample_many(self, lons, lats):
            return np.zeros(1), np.zeros(1)

    ground = OperationsElevation(Broken())
    assert ground.is_python
    for question in (lambda: ground(127., 37.), lambda: ground.terrain_window(1, 2, 3, 4, 10)):
        with pytest.raises(OSError, match='read interrupted'):
            question()
    with pytest.raises(ValueError):
        OperationsElevation(Short()).terrain_window(1, 2, 3, 4, 10)


@pytest.mark.parametrize('failure', [ValueError, OSError, KeyError, RuntimeError, ImportError, MemoryError])
def test_what_goes_wrong_behind_a_source_in_cpp_does_not_stop_a_day(failure):
    class Broken:
        def sample(self, lon, lat):
            raise failure('no terrain')

    class Stopped:
        def sample(self, lon, lat):
            raise KeyboardInterrupt

    ground = OperationsElevation(None, Broken())
    for given in (ground, ground.sample, ground.__call__):
        assert elevation_source(given).sample(127., 37.) == UNKNOWN
    with pytest.raises(KeyboardInterrupt):
        elevation_source(OperationsElevation(Stopped())).sample(127., 37.)


def test_many_places_and_grids_agree_with_single_places(package):
    dem, (lon, lat) = LocalDem(package), places(3000)
    heights, weights = dem.sample_many(lon, lat)
    single = np.array([dem.sample(*place) for place in zip(lon, lat)])
    assert (heights == single[:, 0]).all() and np.allclose(weights, single[:, 1], rtol=0, atol=1e-15)
    assert 0 < (weights == 0).sum() < 3000 and ((0 < weights) & (weights < 1)).any()
    heights, weights = dem.sample_grid(lon[:40], lat[:50])
    flat = dem.sample_many(np.tile(lon[:40], 50), np.repeat(lat[:50], 40))
    assert heights.shape == weights.shape == (50, 40)
    assert (heights.ravel() == flat[0]).all() and (weights.ravel() == flat[1]).all()
    dem.close()


def test_threads_read_while_another_one_closes(package):
    dem, (lon, lat) = LocalDem(package), places(2000)
    ground = OperationsElevation(dem)
    first = [array.tobytes() for array in dem.sample_many(lon, lat)]
    points = [dem.sample(*place) for place in zip(lon[:200], lat[:200])]
    window = ground.terrain_window(135000, 135100, 457000, 457100, 3600)
    together, done = threading.Barrier(5), threading.Event()

    def close():
        together.wait()
        for _ in range(100):
            dem.close()
        done.set()

    def read(_):
        together.wait()
        rounds = 0
        while rounds < 3 or not done.is_set():
            assert [array.tobytes() for array in dem.sample_many(lon, lat)] == first
            assert [ground(*place) for place in zip(lon[:200], lat[:200])] == points
            assert ground.terrain_window(135000, 135100, 457000, 457100, 3600) == window
            rounds += 1

    with ThreadPoolExecutor(5) as pool:
        closing = pool.submit(close)
        assert list(pool.map(read, range(4))) == [None]*4
        closing.result()


def test_a_raster_that_goes_away_is_the_error_of_the_file(package):
    dem = LocalDem(package)
    kept = (package/'3.bin').read_bytes()
    assert dem.sample(127.15, 37.45)[1] == 1.
    dem.close()  # nothing holds the files now, and the next question opens them again
    (package/'3.bin').unlink()
    with pytest.raises(FileNotFoundError) as gone:
        dem.sample(127.15, 37.45)
    with pytest.raises(FileNotFoundError) as opened:
        open(package/'3.bin', 'rb')
    assert str(gone.value) == str(opened.value) and gone.value.errno == opened.value.errno
    with pytest.raises(FileNotFoundError) as missing:
        LocalDem(package)
    with pytest.raises(FileNotFoundError) as asked:
        (package/'3.bin').stat()
    assert str(missing.value) == str(asked.value)
    (package/'3.bin').write_bytes(kept[:-4])
    with pytest.raises(ValueError, match='Invalid raster length'):
        dem.sample(127.15, 37.45)
    (package/'3.bin').write_bytes(kept)
    assert dem.sample(127.15, 37.45)[1] == 1.
    dem.close()
