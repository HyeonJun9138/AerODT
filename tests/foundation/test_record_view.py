"""C++ records and tables that Python uses like dicts."""
import gc
import weakref
from collections.abc import Mapping, MutableMapping
from copy import copy, deepcopy

import pytest

from foundation.native import load

native = load('record_view_checks')


def record(**named):
    return native.SampleRecord(owner='A', **named)


def test_a_record_answers_like_the_dict_with_the_same_members():
    row = record(slot='N1', distance_m=5, note='seen')
    plain = {'owner': 'A', 'distance_m': 5.0, 'slot': 'N1', 'stand': None, 'note': 'seen',
             'place': {'latitude_deg': 0., 'longitude_deg': 0.}}
    assert row == plain and plain == row and dict(row) == plain and {**row} == plain
    assert isinstance(row, Mapping) and isinstance(row, MutableMapping) and not isinstance(row, dict)
    assert list(row) == ['owner', 'distance_m', 'slot', 'stand', 'place', 'note'] and len(row) == 6 and row
    assert row['slot'] == 'N1' and row['stand'] is None and row['note'] == 'seen'
    assert 'slot' in row and 'target' not in row and 'direct' not in row and 7 not in row
    assert row.get('target') is None and row.get('target', 3) == 3 and row.get('nothing') is None
    with pytest.raises(KeyError):
        row['target']


def test_changes_through_python_reach_the_record_and_back():
    queue = native.SampleQueue()
    queue.records['A'] = dict(owner='A', distance_m=1.5)
    queue.records['B'] = record(distance_m=2)
    queue.lengthen(1.)
    assert [r['distance_m'] for r in queue.records.values()] == [2.5, 3.0]
    queue.records['A']['slot'] = 'N2'
    queue.records['A'].update(target=(1, 2., 3), direct=True)
    assert queue.records['A']['target'] == (1.0, 2.0, 3.0) and queue.records['A']['direct'] is True
    assert queue.records['A'].pop('slot') == 'N2' and queue.records['A'].pop('slot', 'gone') == 'gone'
    with pytest.raises(KeyError):
        queue.records['A'].pop('slot')
    queue.records['A']['place']['latitude_deg'] = 37.5
    assert queue.records['A']['place'] == {'latitude_deg': 37.5, 'longitude_deg': 0.}
    assert queue.records['A'].setdefault('slot', 'N9') == 'N9' and queue.records['A'].setdefault('slot', 'N8') == 'N9'


def test_a_shared_record_and_object_stay_the_same_one():
    queue = native.SampleQueue()
    queue.first = row = record()
    queue.records['A'] = row
    assert queue.records['A'] is row and queue.first is row
    cargo = native.SampleCargo(12.)
    row['cargo'] = cargo
    assert queue.records['A']['cargo'] is cargo
    row['cargo'] = None
    assert 'cargo' not in row


def test_a_table_keeps_the_order_and_the_manners_of_a_dict():
    queue = native.SampleQueue()
    for name in 'CAB':
        queue.records[name] = {'owner': name}
    queue.records['A'] = {'owner': 'again'}
    assert list(queue.records) == ['C', 'A', 'B'] and len(queue.records) == 3 and 'A' in queue.records and 4 not in queue.records
    assert [k for k, _ in queue.records.items()] == ['C', 'A', 'B']
    assert queue.records.pop('C')['owner'] == 'C' and list(queue.records) == ['A', 'B'] and queue.records.get('C') is None
    before = deepcopy(queue.records)
    shallow = copy(queue.records)
    assert before == queue.records
    queue.records['A']['slot'] = 'x'
    assert before != queue.records and shallow == queue.records
    assert queue.records == {'A': {**record(slot='x'), 'owner': 'again'}, 'B': {**record(), 'owner': 'B'}}
    queue.records.clear()
    assert not queue.records
    queue.records = {'Z': {'owner': 'Z'}}
    assert queue.records['Z']['owner'] == 'Z'
    with pytest.raises(KeyError):
        queue.records['Y']


def test_a_value_of_the_wrong_kind_is_refused():
    with pytest.raises((TypeError, RuntimeError)):
        record(distance_m='far')
    with pytest.raises(TypeError):
        hash(record())


def test_a_dict_that_does_not_fit_says_why():
    table = native.SampleTable()
    with pytest.raises(KeyError, match='speed'):
        table['A'] = {'owner': {'owner': 'nested'}['owner'], 'place': {'speed': 3.}}
    with pytest.raises(TypeError, match="'distance_m' cannot be 'far'"):
        table['A'] = {'distance_m': 'far'}
    assert 'A' not in table


def test_a_part_that_was_taken_out_stays_what_it_was():
    """`hold = aircraft.hold; aircraft.hold = None` and the hold is still readable, as a dict was."""
    row = record(place={'latitude_deg': 37.5})
    before = row['place']
    row['place'] = {'latitude_deg': 38.}
    assert before['latitude_deg'] == 37.5 and row['place']['latitude_deg'] == 38. and before is not row['place']
    assert row['place'] is row['place']
    again = row['place']
    row['place'] = None
    assert 'place' not in row and again['latitude_deg'] == 38.
    queue = native.SampleQueue()
    queue.records['A'] = row
    del queue.records['A']
    queue.records.clear()
    assert row['owner'] == 'A'


def test_a_table_and_a_part_of_it_do_not_keep_their_owner():
    class Queue(native.SampleQueue):
        pass
    gc.disable()
    try:
        queue = Queue()
        queue.records['A'] = {'owner': 'A'}
        queue.kept, kept = (queue.records, queue.records['A']['place']), queue.records
        gone = weakref.ref(queue)
        del queue
        assert gone() is None and kept['A']['owner'] == 'A'
    finally:
        gc.enable()


def test_a_deep_copy_shares_nothing_that_can_change():
    row = record(cargo=native.SampleCargo(5.), place={'latitude_deg': 1.}, extra={'n': [1]})
    twin, sister = deepcopy(row), copy(row)
    assert twin == {**row, 'cargo': twin['cargo']} and twin['place'] is not row['place'] and twin['cargo'] is not row['cargo']
    assert sister['place'] is row['place'] and sister['cargo'] is row['cargo']
    row['place']['latitude_deg'] = 2.
    assert twin['place']['latitude_deg'] == 1. and sister['place']['latitude_deg'] == 2.
    pair = deepcopy({'a': row, 'b': row})
    assert pair['a'] is pair['b'] and pair['a'] is not row


def test_the_rest_of_a_dicts_manners():
    row = record(slot='N1')
    assert row | {'slot': 'N2'} == {**row, 'slot': 'N2'} and {'slot': 'N2', 'x': 1} | row == {'x': 1, **row}
    assert list(reversed(row)) == list(row)[::-1] and list(row.values()) == [row[name] for name in row]
    table = native.SampleTable({'A': row, 'B': record()})
    assert list(reversed(table)) == ['B', 'A'] and table.get(7) is None and table.get('B') is table['B']
    for name in table:      # a list of the names as they stood
        del table[name]
    assert len(table) == 0


def test_a_name_finds_its_member_however_it_was_made():
    row = record(slot='N1', note='seen')
    distance, slot, note = (''.join(list(name)) for name in ('distance_m', 'slot', 'note'))      # not the objects a source has
    row[distance] = 4.
    assert row['distance_m'] == row[distance] == row.get(distance) == 4. and distance in row
    assert row[note] == 'seen' and row.pop(slot) == 'N1' and slot not in row
    for name in (slot, 'target', 'nothing', 7, ('a', 'b')):
        with pytest.raises(KeyError) as missing:
            row[name]
        assert missing.value.args == (name,)
        with pytest.raises(KeyError):
            del row[name]
        assert row.get(name, 'no') == 'no' and name not in row
    with pytest.raises(KeyError):
        row[7] = 'a name is a text'
    with pytest.raises(TypeError):
        row.get()


def test_python_classes_derived_from_a_record_and_a_table():
    class Row(native.SampleRecord):
        def twice(self):
            return 2 * self['distance_m']

    class Rows(native.SampleTable):
        def longest(self):
            return max(row['distance_m'] for row in self.values())
    row, rows = Row(owner='A', distance_m=2), Rows()
    row['slot'], rows['A'] = 'N1', row
    assert row.twice() == 4. and 'slot' in row and len(row) == 5 and list(row)[0] == 'owner' and row and rows and len(rows) == 1
    assert row == {**row} and row.get('slot') == 'N1' and row.pop('slot') == 'N1' and 'slot' not in row
    assert rows['A'] is row and rows.longest() == 2. and [name for name in rows] == ['A'] and 'A' in rows
    del rows['A']
    assert not rows and rows.get('A') is None
    with pytest.raises(KeyError):
        rows['A']
    with pytest.raises(TypeError, match='constructor'):
        native.SampleRecord.__new__(native.SampleRecord)['owner']


def test_a_map_may_lose_the_entry_a_walk_stands_on():
    assert native.walk_and_erase(['a', 'b', 'c'], []) == ['a', 'b', 'c']
    assert native.walk_and_erase(['a', 'b', 'c', 'd'], ['b', 'c', 'd']) == ['a']
    assert native.walk_and_erase(['a', 'b', 'c', 'd'], ['a', 'c']) == ['b', 'd']


def test_a_key_that_is_not_in_a_map_is_a_key_error():
    with pytest.raises(KeyError, match='VP9'):
        native.look_up('VP9')


def test_a_part_that_nobody_replaces_and_one_that_is_there_as_none():
    leg = native.SampleLeg()
    assert leg == {'limits': {'speed_mps': 30.}, 'authority': None} and 'messages' not in leg
    limits = leg['limits']
    limits['speed_mps'] = 20.
    assert native.allowed_speed(leg) == 20. and leg['limits'] is limits
    leg['authority'] = {'latitude_deg': 37.5, 'longitude_deg': 127.}
    authority = leg['authority']
    assert leg['authority'] is authority
    leg['authority'] = None
    assert leg['authority'] is None and 'authority' in leg and authority['latitude_deg'] == 37.5
    del leg
    gc.collect()
    assert limits['speed_mps'] == 20.


def test_a_list_changed_in_place():
    leg = native.SampleLeg()
    leg.setdefault('messages', []).append({'text': 'wind', 'time_s': 1.})
    leg['messages'][-1]['time_s'] = 2.
    leg['messages'] += [{'text': 'gate', 'time_s': 3.}]
    assert leg['messages'] == [{'text': 'wind', 'time_s': 2.}, {'text': 'gate', 'time_s': 3.}]
    before, copied = leg['messages'], deepcopy(leg)
    first = before[0]
    leg['messages'] = []
    first['time_s'] = 9.
    assert leg['messages'] == [] and len(before) == 2 and before[0] is first
    assert copied['messages'][0]['time_s'] == 2. and copied['messages'][0] is not first
    leg['messages'] = None
    assert 'messages' not in leg


def test_a_table_of_tables():
    queue = native.SampleQueue()
    queue.by_port.setdefault('VP2', {})['A'] = {'owner': 'A'}
    queue.by_port['VP2']['A']['slot'] = 'bay 7'
    queue.by_port['VP1'] = {'B': queue.by_port['VP2']['A']}
    waiting = queue.by_port['VP2']
    assert queue.by_port['VP1']['B'] is waiting['A'] and waiting is queue.by_port['VP2'] and list(queue.by_port) == ['VP2', 'VP1']
    del queue.by_port['VP2']
    assert waiting['A']['slot'] == 'bay 7' and [port for port, bays in queue.by_port.items() if 'B' in bays] == ['VP1']


def test_a_flag_passes_on_the_error_of_an_object_that_cannot_say_whether_it_is_true():
    class Undecided:
        def __bool__(self):
            raise ValueError('neither')

    record = native.SampleRecord({'owner': 'A', 'direct': True})
    with pytest.raises(ValueError, match='neither'):
        record['direct'] = Undecided()
    assert record['direct'] is True
