"""Records and lists of C++ where only plain data will do: files, digests, JSON, an answer that is read later, a row of the log."""
import json

import pytest

from foundation.native import load
from foundation.plain import plain

native = load('record_view_checks')


def a_leg():
    leg = native.SampleLeg(authority={'latitude_deg': 37.5, 'longitude_deg': 127.})
    leg['messages'] = [{'text': 'wind', 'time_s': 1.}, {'text': 'gate', 'time_s': 3.}]
    return leg


AS_DICTS = {'limits': {'speed_mps': 30.}, 'authority': {'latitude_deg': 37.5, 'longitude_deg': 127.},
            'messages': [{'text': 'wind', 'time_s': 1.}, {'text': 'gate', 'time_s': 3.}]}


def test_nothing_of_cpp_is_left_at_any_depth():
    leg = a_leg()
    kept = plain({'leg': leg, 'path': ((1., 2.), None), 'name': 'A1'})
    assert kept == {'leg': AS_DICTS, 'path': [[1., 2.], None], 'name': 'A1'}
    assert type(kept['leg']) is dict and type(kept['leg']['messages']) is list and type(kept['leg']['messages'][0]) is dict
    leg['messages'][0]['text'] = 'later'
    leg['authority']['latitude_deg'] = 0.
    assert kept['leg'] == AS_DICTS, 'what was handed on stands still while the day goes on'


def test_json_takes_records_with_it():
    assert json.loads(json.dumps({'row': a_leg()}, default=plain, sort_keys=True)) == {'row': AS_DICTS}
    assert json.loads(json.dumps({'row': a_leg(), 'messages': a_leg()['messages']})) == {'row': AS_DICTS, 'messages': AS_DICTS['messages']}
    assert json.dumps(a_leg(), indent=1, ensure_ascii=False) == json.dumps(plain(a_leg()), indent=1, ensure_ascii=False)
    for nothing_of_the_sort in (native.SampleEngine(), object(), {1, 2}):
        with pytest.raises(TypeError, match='not JSON serializable'):
            json.dumps([nothing_of_the_sort])


def test_a_row_of_the_log_takes_records_and_lists():
    engine, leg = native.SampleEngine(), a_leg()
    engine.events.append({'kind': 'told', 'leg': leg, 'messages': leg['messages']})
    leg['messages'].clear()
    row = engine.events[-1]
    assert row == {'kind': 'told', 'leg': AS_DICTS, 'messages': AS_DICTS['messages']} and type(row['messages']) is list
