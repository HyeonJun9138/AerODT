"""What the session answers is plain data, and it is made under the session's lock.

An answer is read after the lock is gone: the web framework writes it as text while the next tick already changes the engine. A record
of the engine inside an answer would be read while it is written, and JSON does not know it.
"""
import json
import threading

import pytest

from solutions.aam.integrated_operations.mission import scenario_session
from tests.web_live.test_manual_assignment import loaded

PLAIN = (dict, list, tuple, str, int, float, bool, type(None))


def strangers(value, path='', found=None):
    """Where in `value` something stands that is not exactly one of the plain types."""
    found = [] if found is None else found
    if type(value) not in PLAIN:
        found.append(f'{path or "the answer"}: {type(value).__module__}.{type(value).__name__}')
    elif isinstance(value, dict):
        for key, inner in value.items():
            strangers(inner, f'{path}.{key}', found)
    elif isinstance(value, (list, tuple)):
        for inner in value:
            strangers(inner, f'{path}[]', found)
    return found


def answers(session):
    engine, name = session.engine, session.manual_aircraft
    yield 'status', session.status()
    yield 'events', session.events()
    yield 'passengers', session.passengers()
    yield 'holds', session.holds()
    yield 'pilot_operations', session.pilot_operations()
    yield 'vertiport_summary', session.vertiport_summary()
    yield 'manual_models', session.manual_models()
    yield 'manual_candidates', session.manual_candidates()
    yield 'manual_assignment', session.manual_assignment(name)
    yield 'manual_advisory', session.manual_advisory(name)
    for port in engine._vertiports:
        yield 'vertiport', session.vertiport(port)
        yield 'vertiport_schedule', session.vertiport_schedule(port)
    for identifier in list(engine.aircraft):
        yield 'aircraft', session.aircraft(identifier)
        yield 'track', session.track(identifier)
    for identifier in list(engine.flights):
        yield 'flight', session.flight(identifier)


def test_no_record_of_the_engine_stands_in_an_answer():
    session, clock = loaded()
    session.play()
    session.assign_manual(vertiport='VP1')
    session.manual_request(session.manual_aircraft, 'departure')
    for _ in range(12):
        clock.tick(20)
        session.tick()
        for name, answer in answers(session):
            assert not strangers(answer), name
            json.dumps(answer, allow_nan=False)


def test_an_answer_does_not_change_when_the_engine_goes_on():
    session, clock = loaded()
    session.play()
    session.assign_manual(vertiport='VP1')
    for _ in range(4):
        clock.tick(20)
        session.tick()
        kept = [(name, answer, json.dumps(answer)) for name, answer in answers(session)]
        rules = session.engine.policy['pilot']
        before = rules['approach_horizontal_speed_mps']
        rules['approach_horizontal_speed_mps'] = before+1.
        clock.tick(20)
        session.tick()
        changed = [name for name, answer, text in kept if json.dumps(answer) != text]
        rules['approach_horizontal_speed_mps'] = before
        assert not changed


@pytest.mark.parametrize('ask', ['summary', 'state'])
def test_the_engine_is_read_under_the_lock_of_the_session(monkeypatch, ask):
    session, _ = loaded()
    engine, held = session.engine, []

    def noted(method):
        def read(*given):
            other = []
            thread = threading.Thread(target=lambda: other.append(session._lock.acquire(blocking=False)))
            thread.start()
            thread.join()
            if other[0]:
                # free: nobody holds it, or the thread above would not have got it. It cannot give it back for us, so this lock is spent.
                held.append(False)
                session._lock = threading.RLock()
            else:
                held.append(True)
            return method(*given)
        return read

    monkeypatch.setattr(engine, 'summary', noted(engine.summary))
    if ask == 'summary':
        for name in scenario_session.ScenarioSession.EXPORTS:
            session.export_summary(name)
    else:
        session.status()
    assert held and all(held)
