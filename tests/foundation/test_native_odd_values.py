"""A value that nobody expected ends as an exception in the C++ calculations as well, never as a crash of the server."""
import pytest

from foundation.native import load

checks = load('foundation_checks')


def nested(depth, wrap):
    value = 1
    for _ in range(depth):
        value = wrap(value)
    return value


@pytest.mark.parametrize('wrap', [lambda value: [value], lambda value: {'a': value}, lambda value: (value,)])
def test_values_inside_one_another(wrap):
    checks.round_trip(nested(300, wrap))
    with pytest.raises(RecursionError):
        checks.round_trip(nested(3000, wrap))


def test_a_value_inside_itself():
    ring = []
    ring.append(ring)
    with pytest.raises(RecursionError):
        checks.round_trip(ring)
    record = {}
    record['me'] = record
    with pytest.raises(RecursionError):
        checks.dumps(record, True, False, False, -1)


def test_a_list_that_is_too_short():
    slots = load('network_slots').ResourceBook()
    for slot in ((), (('taxi', 'A', 'G1'),), (('taxi', 'A', 'G1'), 0)):
        with pytest.raises(IndexError):
            slots.find(0, (slot,), 100)
    with pytest.raises(IndexError):
        slots.find(0, (((), 0, 10),), 100)
