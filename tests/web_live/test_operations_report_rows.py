"""report['sorties'] stands for the list of all flights and makes the dict of one when somebody looks at it."""
import copy
import pickle
from collections.abc import Sequence

import pytest

from diagnostics_samples import event, plan, source
from solutions.aam.integrated_operations.mission.operations_analysis import build_report
from solutions.aam.integrated_operations.mission.operations_diagnostics import build_diagnostics


def report():
    plans = [plan(f'F{i}', f'A{i}', off_block_s=100-i) for i in range(4)]
    return build_report(source([event('off_block', 10, 'F1')], plans))


def test_rows_behave_like_the_list_they_stand_for():
    rows = report()['sorties']
    assert isinstance(rows, Sequence) and len(rows) == 4
    assert [row['flight_id'] for row in rows] == ['F3', 'F2', 'F1', 'F0']
    assert rows[-1]['flight_id'] == 'F0'
    assert [row['flight_id'] for row in rows[1:3]] == ['F2', 'F1']
    assert rows == list(rows) and list(rows) == rows and rows == report()['sorties']
    assert rows != list(rows)[1:]
    with pytest.raises(IndexError):
        rows[4]


def test_a_flight_is_found_by_name_and_belongs_to_whoever_asked():
    rows = report()['sorties']
    row = rows.find('F1')
    assert row['status'] == 'active' and rows.find('F9') is None
    row['status'] = 'changed'
    row['events'].clear()
    assert rows.find('F1')['status'] == 'active' and len(rows.find('F1')['events']) == 1


def test_a_table_holds_the_chosen_members_of_every_flight():
    rows = report()['sorties']
    names = ('flight_id', 'actual_departure_s', 'seats')
    assert rows.table(names) == [[row[name] for name in names] for row in rows]
    with pytest.raises(KeyError):
        rows.table(['nothing'])


def test_a_copied_or_stored_report_holds_a_plain_list():
    original = report()
    for other in (copy.deepcopy(original), pickle.loads(pickle.dumps(original))):
        assert type(other['sorties']) is list and other == original


def test_diagnostics_do_not_use_the_records_of_a_report_that_has_been_overtaken():
    data = source([event('off_block', 10)])
    made = build_report(data)
    before = build_diagnostics(data, made)['meta']['snapshot_id']
    data['events'].append(event('takeoff', 20))
    after = build_diagnostics(data, made)['meta']['snapshot_id']
    assert before != after == build_diagnostics(data, build_report(data))['meta']['snapshot_id']
