"""The C++ array arithmetic answers bit for bit what numpy answers; matrix products and solutions add plainly."""
import math
import random
import struct
import warnings

import numpy as np
import pytest

from foundation.native import load

native = load('array_math_checks')

LENGTHS = (0, 1, 2, 3, 7, 8, 9, 15, 16, 17, 18, 31, 64, 127, 128, 129, 135, 136, 137, 255, 256, 257, 300, 1000, 1025, 5000)


def bits(value):
    return 'nan' if math.isnan(value) else struct.pack('<d', value)


def number(rng):
    kind = rng.randrange(6)
    if kind == 0:
        return rng.choice((0., -0., 1., -1.))
    if kind == 1:
        return rng.gauss(0, 1) * 10. ** rng.randrange(-12, 12)
    return rng.uniform(-1000, 1000)


@pytest.mark.parametrize('length', LENGTHS)
def test_sums_and_means(length):
    rng = random.Random(length)
    for _ in range(30):
        values = [number(rng) for _ in range(length)]
        assert bits(native.sum(values)) == bits(float(np.sum(np.array(values)))), values
        with warnings.catch_warnings():
            warnings.simplefilter('ignore')
            assert bits(native.mean(values)) == bits(float(np.mean(np.array(values)))), values
    assert bits(native.sum([-0.]*length)) == bits(float(np.sum(np.full(length, -0.))))


def test_the_larger_the_smaller_and_the_limits():
    special = (0., -0., 1., -1., math.nan, math.inf, -math.inf, 2.5)
    for a in special:
        for b in special:
            assert bits(native.maximum(a, b)) == bits(float(np.maximum(np.full(5, a), np.full(5, b))[3])), (a, b)
            assert bits(native.minimum(a, b)) == bits(float(np.minimum(np.full(5, a), np.full(5, b))[3])), (a, b)
            for high in (0., -0., 1., 3., math.inf):
                if not math.isnan(b) and b <= high:
                    assert bits(native.clip(a, b, high)) == bits(float(np.clip(np.full(5, a), b, high)[3])), (a, b, high)


def test_looking_up_a_table_and_the_area_under_it():
    rng = random.Random(5)
    for _ in range(4000):
        length = rng.choice((1, 2, 3, 4, 5, 9, 12, 13, 40, 140))
        nodes = sorted(rng.choice((number(rng), float(rng.randrange(10)))) for _ in range(length))
        values = [number(rng) if rng.random() < .97 else rng.choice((math.inf, -math.inf)) for _ in nodes]
        for x in (rng.choice(nodes), rng.uniform(nodes[0]-1, nodes[-1]+1), rng.uniform(nodes[0], nodes[-1]), math.nan, math.inf):
            assert bits(native.interp(x, nodes, values)) == bits(float(np.interp(x, nodes, values))), (x, nodes, values)
        with np.errstate(all='ignore'):
            assert bits(native.trapezoid(values, nodes)) == bits(float(np.trapezoid(values, nodes))), (nodes, values)
    for nodes, values in (([], []), ([0., 1.], [1.])):
        with pytest.raises(ValueError) as numpys:
            np.interp(.5, nodes, values)
        with pytest.raises(ValueError) as ours:
            native.interp(.5, nodes, values)
        assert str(ours.value) == str(numpys.value)


def test_products_and_solutions_add_from_left_to_right():
    rng = random.Random(6)
    for _ in range(2000):
        size = rng.randrange(1, 20)
        a, b = [number(rng) for _ in range(size)], [number(rng) for _ in range(size)]
        total = 0.
        for x, y in zip(a, b):
            total += x*y
        assert bits(native.dot(a, b)) == bits(total)
    for _ in range(500):
        size = rng.randrange(1, 9)
        matrix = np.array([[rng.gauss(0, 1) for _ in range(size)] for _ in range(size)]) + 3*np.diag([rng.choice((-1., 1.)) for _ in range(size)])
        right = np.array([rng.gauss(0, 5) for _ in range(size)])
        near = 1e-12*np.linalg.cond(matrix)
        assert np.allclose(native.solve(size, matrix.ravel(), right), np.linalg.solve(matrix, right), rtol=near, atol=near)
        inverse = np.array(native.solve(size, matrix.ravel(), np.eye(size).ravel())).reshape(size, size)
        assert np.allclose(inverse, np.linalg.inv(matrix), rtol=near, atol=near)
    # An inertia tensor of an aircraft with a plane of symmetry: here the plain loops are what LAPACK answers.
    for _ in range(300):
        tensor = np.diag([rng.uniform(500, 5000) for _ in range(3)])
        tensor[0, 2] = tensor[2, 0] = rng.gauss(0, 60)
        assert native.solve(3, tensor.ravel(), np.eye(3).ravel()) == np.linalg.inv(tensor).ravel().tolist()
    with pytest.raises(ValueError, match='Singular matrix'):
        native.solve(2, [1., 2., 2., 4.], [1., 1.])
    with pytest.raises(ValueError):
        native.dot([1.], [1., 2.])
