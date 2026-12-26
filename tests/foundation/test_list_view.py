"""A vector inside a C++ object behaves like the Python list it replaces."""
import copy
import gc
import pickle
import weakref
from collections.abc import MutableSequence

import pytest

from foundation.native import load

checks = load("record_view_checks")
A, B, C = (37.5, 127.0, 10.0), (37.51, 127.01, 20.0), (37.52, 127.02, 30.0)


def path(*points):
    made = checks.SamplePath()
    made.points = points
    return made


def test_reads_like_a_list():
    points = path(A, B, C).points
    assert len(points) == 3 and points
    assert points[0] == A and points[-1] == C and isinstance(points[0], tuple)
    assert points[1:] == [B, C] and isinstance(points[1:], list) and points[::-1] == [C, B, A]
    assert list(points) == [A, B, C] and list(reversed(points)) == [C, B, A]
    assert B in points and (0., 0., 0.) not in points
    assert points.index(B) == 1 and points.count(A) == 1
    assert [a for a, b in zip(points, points[1:])] == [A, B]
    assert isinstance(points, MutableSequence)
    assert repr(points) == repr([A, B, C])
    first, *rest = points
    assert (first, rest) == (A, [B, C])


def test_equality_and_sums_are_those_of_lists():
    points = path(A, B).points
    assert points == [A, B] and [A, B] == points and points == path(A, B).points
    assert points != [A] and [A] != points and points != (A, B) and points != None  # noqa: E711
    assert points + [C] == [A, B, C] and [C] + points == [C, A, B] and points + points == [A, B, A, B]
    assert [*points, C] == [A, B, C]
    assert not path().points
    with pytest.raises(TypeError):
        hash(points)


def test_errors_are_those_of_lists():
    points = path(A).points
    with pytest.raises(IndexError, match="list index out of range"):
        points[1]
    with pytest.raises(IndexError, match="pop from empty list"):
        path().points.pop()
    with pytest.raises(ValueError):
        points.index(B)
    with pytest.raises((TypeError, RuntimeError)):
        points.append("no place")
    assert points == [A], "a refused entry changes nothing"


def test_changes_reach_the_object():
    made = path(A)
    points = made.points
    points.append(C)
    points.insert(1, B)
    assert made.points == [A, B, C] and made.last_altitude() == 30.
    assert points.pop() == C and points.pop(0) == A and made.points == [B]
    points.extend([C, A])
    points[0] = [37., 127., 5.]
    assert made.points == [(37., 127., 5.), C, A]
    del points[0]
    points[1:] = [B, B]
    assert made.points == [C, B, B]
    points += [A]
    points.remove(B)
    points.reverse()
    assert made.points == [A, B, C]
    points.sort(key=lambda point: -point[2])
    assert made.points == [C, B, A] and made.last_altitude() == 10.
    points.clear()
    assert not made.points


def test_shared_entries_are_the_same_objects():
    made = checks.SamplePath()
    first, second = checks.SampleCargo(1.), checks.SampleCargo(2.)
    made.cargo = [first, second]
    assert made.cargo[0] is first and made.cargo.index(second) == 1 and first in made.cargo
    made.cargo[1].weight_kg = 5.
    assert second.weight_kg == 5. and made.total_weight() == 6.
    assert (made.cargo[:1] + [second])[1] is second


def test_the_view_keeps_its_object():
    points = path(A, B).points
    gc.collect()
    assert points == [A, B]
    points.append(C)
    assert points[-1] == C


def test_walking_survives_changes():
    points = path(A, B, C).points
    seen = []
    for point in points:
        seen.append(point)
        points.append(point)
    assert seen == [A, B, C] and len(points) == 6


def test_copies_are_plain_lists():
    made = path(A, B)
    for copied in (copy.copy(made.points), copy.deepcopy(made.points), made.points.copy(), pickle.loads(pickle.dumps(made.points))):
        assert type(copied) is list and copied == [A, B]
        copied.append(C)
    assert made.points == [A, B]


def test_a_list_of_its_own_outlives_its_owner_and_not_the_other_way_round():
    engine = checks.SampleEngine()
    engine.aircraft['A'] = {'owner': 'A'}
    engine.audit_all()
    before, gone = engine.events, weakref.ref(engine)
    engine.events = [{'kind': 'another list'}]
    assert len(before) == 1 and before[0]['kind'] == 'audited' and engine.events[0]['kind'] == 'another list'
    after = engine.events
    del engine
    assert gone() is None and len(before) == len(after) == 1


def test_the_face_of_an_event_goes_with_it():
    gc.collect()   # what earlier tests have left behind goes before the counting, not in the middle of it
    engine = checks.SampleEngine()
    engine.events = [{'kind': 'one'}, {'kind': 'two'}]
    checks.forget_dead_faces()
    kept = checks.faces_kept()
    assert engine.events[0] is engine.events[0]   # nobody in Python holds it between the two questions
    assert checks.faces_kept() == kept + 1
    del engine
    checks.forget_dead_faces()
    assert checks.faces_kept() == kept
