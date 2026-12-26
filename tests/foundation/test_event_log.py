"""The log of a day as Python sees it: a list whose rows are the same dicts at every look, made when somebody asks for them."""
from data.simulation.operations_records import OperationsHistory
from foundation.native import load

native = load('record_view_checks')


def log_of(*names):
    """An engine that writes one row for each of these aircraft whenever it is told to."""
    engine = native.SampleEngine()
    for name in names:
        engine.aircraft[name] = {'owner': name}
    native.forget_dead_faces()
    return engine


def test_a_row_is_the_same_object_at_every_look():
    engine = log_of('A', 'B')
    engine.audit_all()
    first, last = engine.events[0], engine.events[-1]
    assert type(last) is dict and last == {'kind': 'audited', 'flight_id': 'B', 'time_s': 0.}
    assert engine.events[-1] is last and list(engine.events)[1] is last and engine.events[1:][0] is last
    assert next(reversed(engine.events)) is last
    engine.events.reverse()
    assert engine.events[0] is last and engine.events[-1] is first
    engine.events.reverse()
    del engine.events[:-1]
    engine.events.append({'kind': 'by a test'})
    assert [row['kind'] for row in engine.events] == ['audited', 'by a test'] and engine.events[0] is last


def test_the_history_of_a_session_takes_every_row_once():
    engine, history = log_of('A', 'B'), OperationsHistory()
    engine.audit_all()
    assert [len(history.observe(engine.events)) for _ in range(3)] == [2, 2, 2]
    for look in range(3):
        engine.audit_all()
        if look == 1:
            del engine.events[:3]       # the engine keeps the last ones only
        assert len(history.observe(engine.events)) == len(history.observe(engine.events)) == 4 + 2 * look


def test_only_the_rows_somebody_asks_for_are_made():
    engine = log_of(*'ABCDEFGH')
    engine.audit_all()
    before = native.faces_kept()
    assert next(reversed(engine.events))['flight_id'] == engine.events[-1]['flight_id'] == 'H' and len(engine.events) == 8
    assert native.faces_kept() == before + 1
