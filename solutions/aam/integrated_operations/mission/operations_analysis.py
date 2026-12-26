"""Read-only evaluation of a scheduled day. Forecast slots are never actuals. Calculated in C++: src/operations_analysis.cpp.

`build_report(source)` answers a dict. Its 'sorties' are a sequence that makes the dict of a flight when somebody looks at it
(`report['sorties'].find(flight_id)` for one flight); `list(report['sorties'])` is the list they stand for.
"""
from foundation.native import load

_native = load('operations_analysis')
_capture = load('operations_capture')
build_report = _native.build_report
select_sorties = _native.select_sorties
# A copy the caller may edit without reaching the ledger it came from: the record, and the lists or dicts held directly in it.
_own_event = _native.own_event


def capture(engine, schedule, scenario_id, name='', state='finished', events=None):
    """The day at this moment as one document, for whoever has an engine and no session. Call while nothing moves the engine.

    The events are those of a history that only grows: a copy of each record is all a reader needs.
    """
    source = _capture.document_of(engine, schedule, scenario_id, name, state)
    source['events'] = [_own_event(event) for event in (engine.events if events is None else events)]
    return source
