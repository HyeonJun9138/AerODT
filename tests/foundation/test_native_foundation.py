"""The C++ reference arithmetic answers bit for bit what Python answers."""
import hashlib
import json
import math
import random
import statistics
import struct

import pytest

from foundation.native import load

native = load('foundation_checks')


def bits(value):
    return struct.pack('<d', value) if isinstance(value, float) else value


def same(a, b):
    return type(a) is type(b) and (bits(a) == bits(b) or (isinstance(a, float) and math.isnan(a) and math.isnan(b)))


def anything(rng):
    """Doubles of every size, whole numbers, halves, neighbours of round decimals."""
    kind = rng.randrange(9)
    if kind == 0:
        return struct.unpack('<d', struct.pack('<Q', rng.getrandbits(64)))[0]
    if kind == 1:
        return float(rng.randrange(-10**6, 10**6))
    if kind == 2:
        return rng.randrange(-2000, 2000) / 2
    if kind == 3:
        return round(rng.uniform(-1000, 1000), rng.randrange(7))
    if kind == 4:
        return math.nextafter(round(rng.uniform(-100, 100), 2), rng.choice((-math.inf, math.inf)))
    if kind == 5:
        return rng.choice((0.0, -0.0, 1.0, -1.0, 5e-324, 2.2250738585072014e-308, 1.7976931348623157e308))
    if kind == 6:
        return rng.gauss(0, 1) * 10.0 ** rng.randrange(-20, 20)
    return rng.uniform(-400, 400)


def finite(rng):
    while not math.isfinite(value := anything(rng)):
        pass
    return value


def answer(function, *values):
    try:
        return function(*values)
    except (ValueError, OverflowError, ZeroDivisionError) as error:
        return type(error).__name__


def test_lengths():
    rng = random.Random(1)
    for _ in range(60000):
        a, b, c = (anything(rng) for _ in range(3))
        assert same(native.hypot2(a, b), math.hypot(a, b)), (a, b)
        assert same(native.hypot3(a, b, c), math.hypot(a, b, c)), (a, b, c)
    for _ in range(20000):
        size = rng.randrange(1, 7)
        p, q = [finite(rng) for _ in range(size)], [finite(rng) for _ in range(size)]
        assert same(native.hypot(p), math.hypot(*p)), p
        assert same(native.dist(p, q), math.dist(p, q)), (p, q)


def test_quotient_and_remainder_of_one_division():
    rng = random.Random(9)
    lap = 283.6402187
    pairs = [(anything(rng), anything(rng)) for _ in range(60000)] + [(rng.uniform(-9, 9)*lap, lap) for _ in range(20000)]
    pairs += [(sign*size, divisor) for sign in (1., -1.) for size in (0., 5e-324, 1e-300, 1e-20, 1e-9, lap, 2*lap, math.nextafter(lap, 0.), 1e300, math.inf)
              for divisor in (lap, -lap, math.inf, -math.inf, 5e-324)]
    for x, y in pairs:
        if y:
            ours, reference = native.divmod(x, y), divmod(x, y)
            assert all(map(same, ours, reference)), (x, y, ours, reference)
    assert native.divmod(-1e-20, lap) == (-1., lap)  # what is left is as long as a whole lap


def test_remainders_and_whole_numbers():
    rng = random.Random(2)
    for _ in range(60000):
        a, b = finite(rng), finite(rng)
        if b:
            assert same(native.modulo(a, b), a % b), (a, b)
            assert same(native.floor_divide(a, b), a // b), (a, b)
        if abs(a) < 9e18:
            assert native.round_integer(a) == round(a), a
        m, n = rng.randrange(-1000, 1000), rng.randrange(-50, 50)
        if n:
            assert native.modulo_integer(m, n) == m % n and native.floor_divide_integer(m, n) == m // n


def test_the_next_whole_number_below_and_above():
    rng = random.Random(8)
    for _ in range(40000):
        value = finite(rng)
        if abs(value) < 9e18:
            assert native.floor_integer(value) == math.floor(value) and native.ceil_integer(value) == math.ceil(value), value
    for value in (math.nan, math.inf, -math.inf):
        for ours, reference in ((native.floor_integer, math.floor), (native.ceil_integer, math.ceil)):
            with pytest.raises((ValueError, OverflowError)) as told:
                ours(value)
            with pytest.raises(type(told.value), match=f'^{told.value}$'):
                reference(value)


@pytest.mark.parametrize('digits', range(-6, 13))
def test_rounding_to_digits(digits):
    rng = random.Random(100 + digits)
    for _ in range(12000):
        value = finite(rng)
        if digits < 0 and abs(value) > 1e300:
            continue
        assert same(native.round_digits(value, digits), round(value, digits)), (value, digits)


def test_rounding_exact_halves_and_their_neighbours():
    rng = random.Random(6)
    for _ in range(120000):
        digits = rng.randrange(0, 25)
        whole = rng.getrandbits(rng.randrange(1, 56))
        # An odd number of 2**-(digits + 1) lies exactly between two decimals; the others are next to one.
        value = rng.choice(((whole | 1) / 2 ** (digits + 1), (whole + .5) / 10 ** digits, whole / 10 ** digits))
        value *= rng.choice((1, -1))
        for near in (value, math.nextafter(value, math.inf), math.nextafter(value, -math.inf)):
            assert same(native.round_digits(near, digits), round(near, digits)), (near, digits)


def test_sums_and_means():
    rng = random.Random(3)
    for _ in range(20000):
        values = [finite(rng) if rng.random() < .2 else rng.uniform(-1e3, 1e3) for _ in range(rng.randrange(1, 30))]
        assert same(native.sum(values), float(sum(values))), values
        for name in ('fsum',):
            assert same(answer(native.fsum, values), answer(math.fsum, values)), values
        if max(map(abs, values)) < 1e290:
            assert same(native.fmean(values), statistics.fmean(values)), values
            assert same(native.mean(values), statistics.mean(values)), values


def test_dividing_by_zero_is_the_error_python_raises():
    for function, x, y, expected in ((native.modulo, 5., 0., lambda x, y: x % y), (native.floor_divide, 5., 0., lambda x, y: x // y),
                                     (native.modulo_integer, 5, 0, lambda x, y: x % y), (native.floor_divide_integer, 5, 0, lambda x, y: x // y),
                                     (native.power, 0., -1., lambda x, y: x ** y), (native.quotient, 5., 0., lambda x, y: x / y),
                                     (native.divmod, 5., 0., divmod)):
        with pytest.raises(ZeroDivisionError) as told:
            function(x, y)
        with pytest.raises(ZeroDivisionError) as reference:
            expected(x, y)
        assert str(told.value) == str(reference.value)
    assert native.quotient(1., 3.) == 1/3


def test_library_functions():
    rng = random.Random(4)
    names = ('sin', 'cos', 'tan', 'atan', 'exp', 'log', 'log10', 'log2', 'log1p', 'expm1', 'sinh', 'cosh', 'tanh',
             'sqrt', 'cbrt', 'erf', 'erfc', 'asin', 'acos')
    for _ in range(20000):
        x = rng.uniform(-50, 50) if rng.random() < .8 else rng.gauss(0, 1) * 10 ** rng.randrange(-8, 8)
        for name in names:
            expected = answer(getattr(math, name), x)
            if isinstance(expected, float):
                assert same(native.library(name, x, 0.), expected), (name, x)
        y = rng.uniform(-50, 50)
        assert same(native.library('atan2', x, y), math.atan2(x, y)), (x, y)
        assert same(native.library('fmod', x, y), math.fmod(x, y)), (x, y)
        assert same(native.radians(x), math.radians(x)) and same(native.degrees(x), math.degrees(x))
        assert native.isclose(x, y) == math.isclose(x, y)


def test_powers():
    rng = random.Random(5)
    for _ in range(40000):
        x = rng.uniform(-30, 30)
        n = rng.choice((0, 1, 2, 3, 4, -1, -2, .5, 1.5, 2.5, 1 / 3))
        if x < 0 and n != int(n):
            continue
        assert same(native.power(x, float(n)), x ** float(n)), (x, n)
        assert same(native.power(x, 2.0), x ** 2), x


def test_number_text():
    rng = random.Random(6)
    for _ in range(60000):
        value = anything(rng)
        assert native.repr(value) == repr(value)
        if math.isfinite(value) and abs(value) < 1e200:
            digits = rng.randrange(8)
            assert native.fixed(value, digits) == f'{value:.{digits}f}', value


def test_random_numbers():
    for seed in (0, 1, 7, 20261224, 2**40 + 3, -5, 'KNU', '잠실', '', 'plan:12|UAM-001', 'x' * 200):
        ours, theirs = native.Random(seed), random.Random(seed)
        picker = random.Random(str(seed) + '?')
        for _ in range(3000):
            step = picker.randrange(12)
            if step == 0:
                assert same(ours.random(), theirs.random())
            elif step == 1:
                assert same(ours.uniform(-3., 8.5), theirs.uniform(-3., 8.5))
            elif step == 2:
                assert same(ours.gauss(1., 2.), theirs.gauss(1., 2.))
            elif step == 3:
                assert same(ours.normalvariate(1., 2.), theirs.normalvariate(1., 2.))
            elif step == 4:
                assert same(ours.expovariate(.3), theirs.expovariate(.3))
            elif step == 5:
                assert same(ours.triangular(1., 9., 3.), theirs.triangular(1., 9., 3.))
            elif step == 6:
                count = picker.randrange(1, 64)
                assert ours.getrandbits(count) == theirs.getrandbits(count)
            elif step == 7:
                low = picker.randrange(-50, 50)
                high = low + picker.randrange(0, 5000)
                assert ours.randint(low, high) == theirs.randint(low, high)
            elif step == 8:
                items = list(range(picker.randrange(0, 40)))
                theirs.shuffle(items)
                assert ours.shuffle(list(range(len(items)))) == items
            elif step == 9:
                size = picker.randrange(1, 300)
                take = picker.randrange(0, min(size, 40) + 1)
                assert ours.sample(size, take) == theirs.sample(range(size), take)
            elif step == 10:
                weights = [picker.uniform(.1, 5) for _ in range(picker.randrange(1, 20))]
                assert ours.choices(weights, 5) == theirs.choices(range(len(weights)), weights, k=5)
            else:
                assert same(ours.lognormvariate(.1, .4), theirs.lognormvariate(.1, .4))


def test_hashes():
    rng = random.Random(8)
    for size in [*range(0, 200), 1000, 5000]:
        data = rng.randbytes(size)
        assert native.sha1(data) == hashlib.sha1(data).hexdigest()
        assert native.sha256(data) == hashlib.sha256(data).hexdigest()


def value(rng, depth=0):
    kind = rng.randrange(10 if depth < 4 else 7)
    if kind == 0:
        return None
    if kind == 1:
        return rng.random() < .5
    if kind == 2:
        return rng.randrange(-10**12, 10**12)
    if kind in (3, 4):
        return finite(rng)
    if kind in (5, 6):
        return ''.join(rng.choice('ab "\\\n\t\x01\x7f/가힣é😀0.') for _ in range(rng.randrange(12)))
    if kind == 7:
        return [value(rng, depth + 1) for _ in range(rng.randrange(6))]
    return {f'{rng.choice("kzab한")}{rng.randrange(40)}': value(rng, depth + 1) for _ in range(rng.randrange(25))}


def test_records_and_their_text():
    rng = random.Random(9)
    for _ in range(6000):
        item = value(rng)
        text = json.dumps(item)
        assert json.dumps(native.round_trip(item)) == text
        assert native.dumps(item) == text
        assert native.dumps(item, ascii_only=False, sort_keys=True, compact=True) == json.dumps(
            item, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
        assert native.dumps(item, indent=2) == json.dumps(item, indent=2)
        assert json.dumps(native.loads(text)) == text
        assert native.equal(item, json.loads(text))


def test_a_missing_field_is_a_key_error():
    with pytest.raises(KeyError, match='speed'):
        native.missing_field({'a': 1}, 'speed')
    with pytest.raises(TypeError):
        native.round_trip({1: 2})
    with pytest.raises(ValueError):
        native.loads('{"a": }')


def test_an_ordered_map_keeps_the_order_of_a_dict():
    rng = random.Random(10)
    for _ in range(400):
        steps, reference = [], {}
        for _ in range(rng.randrange(1, 400)):
            step = rng.choices(('set', 'setdefault', 'pop', 'clear'), (6, 2, 5, .05))[0]
            key, number = f'k{rng.randrange(30)}', rng.randrange(1000)
            steps.append((step, key, number))
            if step == 'set':
                reference[key] = number
            elif step == 'setdefault':
                reference.setdefault(key, number)
            elif step == 'pop':
                reference.pop(key, None)
            else:
                reference.clear()
        assert list(native.ordered_steps(steps).items()) == list(reference.items())


def test_a_set_of_whole_numbers_is_walked_in_the_order_of_a_python_set():
    rng = random.Random(11)
    for _ in range(4000):
        size = rng.choice((0, 1, 4, 5, 6, 18, 19, 20, 76, 77, 78, rng.randrange(400), rng.randrange(3000)))
        reach = rng.choice((3, 40, 4000, 10**6, 2**62))
        start = rng.choice((0, -reach, rng.randrange(-reach, reach)))
        numbers = [start + rng.randrange(reach) for _ in range(size)]
        if rng.random() < .3:
            numbers.sort(reverse=rng.random() < .5)
        numbers += [n for n in (-1, -2, 0, 2**61 - 1, 1 - 2**61, 2**61, 2**63 - 1, -2**63) if rng.random() < .1]
        found = set()
        for number in numbers:
            found.add(number)
        walk = native.integer_set_walk(numbers)
        assert walk == list(found)
        # Whole lists at a time, as the grid cells round a place are gathered.
        found, cut = set(), len(numbers) // 2
        found.update(numbers[:cut])
        found.update(())
        found.update(numbers[cut:])
        assert walk == list(found)
    numbers = [rng.randrange(10**7) for _ in range(70000)]
    found = set()
    for number in numbers:
        found.add(number)
    assert native.integer_set_walk(numbers) == list(found)


def as_float(value):
    """float(value) where a field may hold anything, None where the reference refuses it."""
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def test_numbers_somebody_wrote_as_text():
    rng = random.Random(12)
    fixed = ('12.5', ' 1e3 ', '1_000', '1__0', '_1', '1_', '1_.5', '1._5', '1.5_5', '1e1_0', '1e_1', '1_e1', '.5', '5.', '.', '', ' ', '+5', '-5', '--5', '+-5', '+ 5',
             'e5', '.e5', '1.e5', '1e', '1e+', '1e+5', '1E-5', '1ee5', '1.2.3', '0x10', '0x1p3', '1f', 'inf', '-INF', '+Infinity', 'infinit', 'infinityx', 'in_f', 'nan',
             '-NaN', 'nan(1)', 'nano', '1e400', '-1e400', '1e-400', '-1e-400', '0e99999999999999999999', '1e99999999999999999999', '1e-99999999999999999999',
             '0.' + '0'*400 + '1', '0.' + '0'*400 + '1e450', '1' + '0'*400, '1' + '0'*400 + 'e-400', '-0', '\x1c1', '1\x1f', '\t1\n', '\x0b1\x0c\r', '1\x85', '\xa01',
             '1\x7f', '1\x00', '\x001', '1 2', '1\u30002', '\uff11\uff12\uff0e5', '\uff11\uff12', '\u0661\u0662.5', '\uff29\uff2e\uff26', '\U0001d7d9\U0001d7ce', '\u00b2',
             '\u2160', '\u4e00', '1\u20092', '\u22125', '5\u20ac', '\U0001fbf9', '\U0001fbfa', '1,5', 'true')
    pieces = ('0', '1', '7', '25', '.', '.', 'e', 'E', '+', '-', '_', ' ', '\t', '\u3000', '\uff15', '\u0967', 'inf', 'nan', '00', '308', '324', '99999999999')
    for text in (*fixed, *(''.join(rng.choice(pieces) for _ in range(rng.randrange(1, 7))) for _ in range(40000)), *(repr(anything(rng)) for _ in range(20000))):
        expected, answer = as_float(text), native.loose_real(text)
        assert answer is None if expected is None else same(answer, expected), (text, expected, answer)
    for letter in map(chr, (*range(0xd800), *range(0xe000, 0x20000))):
        expected, answer = as_float(letter), native.loose_real(letter)
        assert answer == expected, hex(ord(letter))
        assert (native.loose_real(f'{letter}5{letter}') is None) == (as_float(f'{letter}5{letter}') is None), hex(ord(letter))


def test_other_kinds_of_values_where_a_number_belongs():
    for value in (0, 5, -7, 2**62, 2**70, 1.5, -0., math.inf, True, False, None, [], [1.], {}, {'a': 1}):
        expected = as_float(value)
        answer = native.loose_real(value)
        assert answer is None if expected is None else same(answer, expected), value
    assert math.isnan(native.loose_real(math.nan))
