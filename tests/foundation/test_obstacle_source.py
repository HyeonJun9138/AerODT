"""Buildings as the C++ calculations ask for them: a survey in C++, a stand-in written in Python, none at all."""
from array import array
from concurrent.futures import ThreadPoolExecutor
import json
import math
import sys
from zipfile import ZipFile

import numpy as np
import pytest

from foundation.native import load
from models.operations_buildings import OperationsBuildings, TILE_SIZE

obstacle_source = load('obstacle_source').obstacle_source
COLUMN, ROW = 12700, 3750  # the tile whose south-west corner is 127 E 37.5 N


@pytest.fixture
def survey(tmp_path):
    """One tile with a roof of 72.3 m in its middle."""
    grid = array('H', [0])*TILE_SIZE**2
    grid[32*TILE_SIZE + 32] = 723
    if sys.byteorder != 'little':
        grid.byteswap()
    path = tmp_path/'buildings.zip'
    with ZipFile(path, 'w') as archive:
        archive.writestr(f'{COLUMN}_{ROW}.bin', grid.tobytes())
        archive.writestr('manifest.json', json.dumps(dict(version=1, tile_size=TILE_SIZE, cells=[[COLUMN, ROW]], hosts={})))
    return path


@pytest.mark.parametrize('answer, heard', [(12, 12.), (0., 0.), (np.float32(2.5), 2.5), (None, None), (math.inf, math.inf)])
def test_a_stand_in_answers_a_height_or_nothing(answer, heard):
    asked = []

    class Roofs:
        def top_agl(self, latitude, longitude, radius_m):
            asked.append((latitude, longitude, radius_m))
            return answer

    source = obstacle_source(Roofs())
    assert source.top_agl(37.5, 127.25, 40) == heard and asked == [(37.5, 127.25, 40.)]
    assert source.is_python and source.require_coverage is False


def test_a_stand_in_says_whether_a_gap_matters():
    class Roofs:
        require_coverage = True

        def top_agl(self, latitude, longitude, radius_m):
            raise OSError(5, 'read interrupted')

    source = obstacle_source(Roofs())
    assert source.require_coverage is True
    with pytest.raises(OSError, match='read interrupted') as caught:
        source.top_agl(37.5, 127., 1.)
    assert caught.value.errno == 5
    assert obstacle_source(None) is None


@pytest.mark.parametrize('answer', ['12', (1., 2.), object()])
def test_an_answer_that_is_no_height_is_a_mistake(answer):
    class Roofs:
        def top_agl(self, latitude, longitude, radius_m):
            return answer

    with pytest.raises(TypeError, match='top_agl'):
        obstacle_source(Roofs()).top_agl(37.5, 127., 1.)


def test_a_survey_is_asked_in_cpp_unless_somebody_put_a_function_in_its_place(survey):
    buildings = OperationsBuildings(survey, ())
    assert obstacle_source(buildings) is buildings and not buildings.is_python and buildings.require_coverage is True
    middle = (ROW + 32.5/TILE_SIZE)/100, (COLUMN + 32.5/TILE_SIZE)/100
    assert buildings.top_agl(*middle, 0.) == 72.3 and buildings.top_agl(middle[0], middle[1] + .01, 0.) is None

    class Raised(OperationsBuildings):
        def top_agl(self, latitude, longitude, radius_m):
            return super().top_agl(latitude, longitude, radius_m) + 100.

    raised = obstacle_source(Raised(survey, ()))
    assert raised.is_python and raised.require_coverage is True and raised.top_agl(*middle, 0.) == 172.3

    class Lenient(OperationsBuildings):
        require_coverage = False

    lenient = obstacle_source(Lenient(survey, ()))
    assert lenient.require_coverage is False and lenient.top_agl(*middle, 0.) == 72.3 and lenient.top_agl(middle[0], 0., 0.) is None


def test_several_threads_may_ask_a_stand_in(survey):
    class Roofs:
        def top_agl(self, latitude, longitude, radius_m):
            return latitude + radius_m

    source = obstacle_source(Roofs())
    with ThreadPoolExecutor(8) as pool:
        assert list(pool.map(lambda place: source.top_agl(place, 0., 1.), range(400))) == [place + 1. for place in range(400)]
