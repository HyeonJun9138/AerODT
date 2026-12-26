"""The C++ generator draws what numpy.random.default_rng draws, number for number, and stands where numpy stands afterwards."""
import math
import random

import numpy as np
import pytest

from foundation.native import load

native = load('numpy_generator_checks')
LOW = (1 << 64) - 1


def position(rng):
    state = rng.bit_generator.state['state']
    return state['state'] >> 64, state['state'] & LOW, state['inc'] >> 64, state['inc'] & LOW


def same(ours, theirs):
    return ours.dtype == theirs.dtype and ours.tobytes() == theirs.tobytes()


@pytest.mark.parametrize('seed', (0, 1, 7919, 7920, 104729, 123456, 2**32 - 1, 2**32, 2**40 + 5, 2**64 - 1))
def test_the_draws_of_the_sensors_in_their_mixture(seed):
    ours, theirs = native.NumpyGenerator(seed), np.random.default_rng(seed)
    assert ours.position() == position(theirs)
    pick = random.Random(seed)
    for _ in range(40):
        count = pick.randrange(1, 2500)
        assert same(ours.random(count), theirs.random(count))
        low, high = pick.uniform(-3, 3), pick.uniform(3, 30)
        assert same(ours.uniform(low, high, count), theirs.uniform(low, high, count))
        assert same(ours.normal(0., 1., count), theirs.normal(0., 1., count))
        assert same(ours.normal(low, high, 20), theirs.normal(low, high, 20))
        for expected in (0., .003, .8, 9.99, 10., 10.4, 37.2, pick.uniform(0, 260), 1500.5):
            assert same(ours.poisson(expected, 3), theirs.poisson(expected, 3)), expected
        assert ours.position() == position(theirs)


def test_the_rare_branches():
    """Normal values beyond the table (one in 3,900) and Poisson counts of every size."""
    ours, theirs = native.NumpyGenerator(20261224), np.random.default_rng(20261224)
    beyond = 0
    for _ in range(8):
        values = theirs.normal(0., 1., 250_000)
        assert same(ours.normal(0., 1., 250_000), values)
        beyond += int((abs(values) > 3.6541528853610088).sum())
    assert beyond > 300
    pick = random.Random(3)
    for _ in range(20_000):
        expected = pick.choice((pick.uniform(0, 12), pick.uniform(8, 60), pick.uniform(0, 400), 10. ** pick.uniform(-4, 8)))
        assert same(ours.poisson(expected, 1), theirs.poisson(expected, 1)), expected
    assert ours.position() == position(theirs)


def test_it_goes_on_where_numpy_stands():
    theirs = np.random.default_rng(5)
    theirs.random(1000)
    ours = native.NumpyGenerator(*position(theirs))
    assert same(ours.normal(0., 1., 1000), theirs.normal(0., 1., 1000))


@pytest.mark.parametrize('draw', (
    lambda rng: rng.uniform(2., 1., 1), lambda rng: rng.uniform(0., -0., 1), lambda rng: rng.uniform(0., math.inf, 1),
    lambda rng: rng.uniform(0., math.nan, 1), lambda rng: rng.uniform(-1.7e308, 1.7e308, 1), lambda rng: rng.normal(0., -1., 1),
    lambda rng: rng.normal(0., -0., 1), lambda rng: rng.poisson(-1e-9, 1), lambda rng: rng.poisson(math.nan, 1), lambda rng: rng.poisson(1e19, 1)))
def test_what_numpy_refuses_is_refused_in_its_words(draw):
    answers = []
    for rng in (native.NumpyGenerator(1), np.random.default_rng(1)):
        with pytest.raises((ValueError, OverflowError)) as refused:
            draw(rng)
        answers.append((refused.type, str(refused.value)))
    assert answers[0] == answers[1]
