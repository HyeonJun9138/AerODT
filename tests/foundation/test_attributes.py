"""Attributes of C++ objects: read and written like those of a Python class."""
import gc

import pytest

from foundation.native import load

native = load('record_view_checks')


def test_attributes_reach_the_object_and_back():
    craft = native.SampleCraft()
    assert (craft.speed_mps, craft.heading, craft.phase, craft.index, craft.failed, craft.hold) == (0., None, 'parked', 0, False, None)
    craft.speed_mps, craft.heading, craft.phase, craft.index, craft.failed = 12, 90.5, '이륙', 3, True
    craft.slower(2.)
    assert (craft.speed_mps, craft.heading, craft.phase, craft.index, craft.failed) == (10., 90.5, '이륙', 3, True)
    craft.heading = None
    craft.speed_mps += 1.
    assert craft.heading is None and craft.speed_mps == 11. and craft.span_m == 10.


def test_a_part_is_the_same_object_as_long_as_somebody_holds_it():
    craft = native.SampleCraft()
    craft.hold = {'owner': 'A', 'slot': 'bay 7'}
    before = craft.hold
    assert before is craft.hold and craft.hold['slot'] == 'bay 7'
    craft.holds['A'] = craft.hold
    assert craft.holds['A'] is craft.hold
    craft.hold = None
    assert craft.hold is None and before['slot'] == 'bay 7' and craft.holds['A'] is before
    craft.hold = {'owner': 'B'}
    assert craft.hold is not before and before['owner'] == 'A'
    row = native.SampleRecord(owner='C')
    craft.hold = row
    assert craft.hold is row and craft.home is craft.home and craft.home['latitude_deg'] == 37.5
    held = craft.holds
    del craft
    gc.collect()
    assert held['A'] is before


def test_mistakes_say_what_is_wrong():
    craft = native.SampleCraft()
    with pytest.raises(TypeError, match="'speed_mps' cannot be 'fast'"):
        craft.speed_mps = 'fast'
    with pytest.raises(TypeError, match="'distance_m' cannot be 'far'"):
        craft.hold = {'owner': 'A', 'distance_m': 'far'}
    with pytest.raises(TypeError):
        craft.hold = native.SampleCargo(1.)
    for name in ('span_m', 'home'):
        with pytest.raises(AttributeError):
            setattr(craft, name, 5.)
    with pytest.raises(AttributeError, match="cannot delete 'phase'"):
        del craft.phase
    with pytest.raises(AttributeError):
        craft.speed = 5.
    assert craft.speed_mps == 0. and craft.hold is None
    with pytest.raises(TypeError, match='constructor'):
        native.SampleCraft.__new__(native.SampleCraft).speed_mps


def test_a_python_class_derived_from_it_can_do_the_same(monkeypatch):
    class Craft(native.SampleCraft):
        def __init__(self):
            super().__init__()
            self.note = 'own'

        @property
        def moving(self):
            return self.speed_mps > 0.

    class Heavier(Craft):
        speed_mps = 5.          # an attribute of the class in front of the member
    craft = Craft()
    craft.speed_mps = 3.
    craft.hold = {'owner': 'A'}
    assert craft.moving and craft.speed_mps == 3. and craft.note == 'own' and craft.hold is craft.hold and Heavier().speed_mps == 5.
    monkeypatch.setattr(craft, 'speed_mps', 0.)
    assert not craft.moving
    monkeypatch.undo()
    assert craft.moving
