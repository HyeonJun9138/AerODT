"""The text that stands for a record and its hash are those of Python's json and hashlib."""
import hashlib
import json
import math
import random

from foundation.native import load

native = load('identity_checks')


def random_value(rng, depth=0):
    kind = rng.randrange(8 if depth < 4 else 6)
    if kind == 0:
        return rng.choice((None, True, False))
    if kind == 1:
        return rng.choice((0, -1, 2**63 - 1, -2**63, rng.randrange(-10**6, 10**6)))
    if kind == 2:
        return rng.choice((0., -0., 1e16, 1e22, 5e-324, math.inf, -math.inf, math.nan, .1, 100., rng.uniform(-1e5, 1e5), rng.gauss(0, 1e-9)))
    if kind < 6:
        return ''.join(rng.choice('ab"\\/\n\t\x00\x1f\x7f 가힣é😀') for _ in range(rng.randrange(6)))
    if kind == 6:
        return [random_value(rng, depth + 1) for _ in range(rng.randrange(5))]
    return {random_value(rng, 9) if rng.random() < .3 else f'k{rng.randrange(40)}': random_value(rng, depth + 1) for _ in range(rng.choice((0, 1, 3, 9, 40)))}


def test_canonical_text_is_that_of_the_json_module():
    rng = random.Random(4)
    texts = lambda value: ({str(key): texts(item) for key, item in value.items()} if isinstance(value, dict)  # noqa: E731
                           else [texts(item) for item in value] if isinstance(value, list) else value)
    for _ in range(4000):
        value = texts(random_value(rng))
        assert native.canonical_text(value) == json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def test_a_hash_does_not_depend_on_the_pieces():
    rng = random.Random(5)
    for length in [*range(200), 1000, 4096, 100_001]:
        data = rng.randbytes(length)
        pieces, whole = [], b''
        while len(whole) < length:
            pieces.append(data[len(whole):len(whole) + rng.choice((1, 3, 55, 56, 63, 64, 65, 128, 5000))])
            whole += pieces[-1]
        expected, so_far = [], b''
        for piece in pieces:
            so_far += piece
            expected.append(hashlib.sha256(so_far).hexdigest())
        assert native.sha256_of_pieces(pieces) == expected
