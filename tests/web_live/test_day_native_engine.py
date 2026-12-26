"""The played day over the C++ engine (scenario_day_engine.hpp): it needs no lock of Python, a flight library that breaks down
ends one flight and not the program, and whoever replaced a method of the engine is still asked."""
import ctypes
import faulthandler
import sys
import threading
import time

import pytest

from engine.simulation.scenario_engine import ScenarioEngine
from solutions.aam.integrated_operations.mission.scenario_session import ScenarioSession
from tests.web_live.test_day_thread import BEAT_S, make as make_flying, wait_for
from tests.web_live.test_scenario_session import CSV, NETWORK, VERTIPORTS, Clock, make


def test_nothing_of_the_programs_own_engine_is_python():
    session, _ = make()
    try:
        assert session._python_parts == []
        session.load(CSV)
        assert session._python_parts == []
        session.engine._ask_psu = lambda aircraft, now: None
        assert session._python_parts == ['_ask_psu']
        del session.engine._ask_psu
        assert session._python_parts == []
        with pytest.raises(TypeError, match='stand-in'):
            session.engine = object()
        assert session._python_parts == [], 'and the day that is on stays'
    finally:
        session.engine = None
        session.close()


@pytest.mark.skipif(sys.platform != 'win32', reason='Sleep of Windows holds the lock when it is called through PyDLL')
def test_the_day_goes_on_while_somebody_holds_the_lock_of_python(monkeypatch):
    monkeypatch.setenv('AERODT_DAY_THREAD', '1')
    session = make_flying()
    try:
        session.start_flying(BEAT_S)
        session.set_listening(True)
        session.load(CSV); session.open_control(); session.play()
        wait_for(lambda: len(session.look_at_view().passed) > 3)
        time.sleep(.3)  # after a command one step looks at the seats of the engine again, and that takes the lock
        session.newest_view()
        before = session.look_at_view().epoch
        ctypes.PyDLL('kernel32').Sleep(1500)  # nobody else gets the lock meanwhile
        view = session.newest_view()
        assert view.epoch - before > 1.
        assert len(view.passed) >= 4, 'and every frame of that time is there'
    finally:
        session.close(release_day=True)


@pytest.mark.skipif(sys.platform != 'win32', reason='Sleep of Windows holds the lock when it is called through PyDLL')
def test_whoever_asks_for_a_forecast_does_not_keep_the_day_while_he_waits_for_python(monkeypatch):
    monkeypatch.setenv('AERODT_DAY_THREAD', '1')
    session, asked, end = make_flying(), [0], threading.Event()

    def ask(name):
        while not end.is_set():
            captured = session.learned_prediction_input(name)
            assert captured is None or session.prediction_context_matches(captured) in (True, False)
            assert session.prediction_input(name) is not None
            asked[0] += 1
    try:
        session.start_flying(BEAT_S)
        session.load(CSV); session.open_control()
        names = ['scenario:'+name for name in session.engine.aircraft][:3]
        session.play()
        askers = [threading.Thread(target=ask, args=(name,)) for name in names]
        for asker in askers:
            asker.start()
        wait_for(lambda: len(session.look_at_view().passed) > 3 and asked[0] > 10)
        for _ in range(2):
            time.sleep(.3)
            session.newest_view()
            before = session.look_at_view().epoch
            ctypes.PyDLL('kernel32').Sleep(1000)  # an asker who has the day now would keep it all that time
            assert session.newest_view().epoch - before > .6
        end.set()
        for asker in askers:
            asker.join(10)
    finally:
        end.set()
        session.close(release_day=True)


def test_rows_and_steps_that_somebody_replaced_are_the_ones_the_day_uses():
    session, clock = make()
    try:
        session.load(CSV); session.open_control(); session.play()
        engine, steps = session.engine, []
        advance, states = engine.advance_playback, engine.states
        engine.advance_playback = lambda to_s: (steps.append(to_s), advance(to_s))[1]
        engine.states = lambda: [dict(row, altitude_m=1234.5) for row in states()]
        clock.tick(1)
        _, entities, *_ = session.advance_view()
        assert len(steps) == 1 and {entity.altitude_m for entity in entities} == {1234.5}
        del engine.states, engine.advance_playback
        clock.tick(1)
        _, entities, *_ = session.advance_view()
        assert len(steps) == 1 and 1234.5 not in {entity.altitude_m for entity in entities}
    finally:
        session.close()


def test_a_function_put_on_the_pilots_is_asked_from_the_next_tick_on():
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    session = ScenarioSession(vertiports=lambda: VERTIPORTS, network=lambda: NETWORK, now=(clock := Clock()),
                              pilots_factory=lambda policy: ScenarioPilots(None, workers=1, policy=policy))
    try:
        session.load(CSV); session.play()
        clock.tick(1); session.tick()
        assert 'pilots' not in session._python_parts
        pilots = session.engine.pilots
        pilots.sampled = lambda *given, **named: None  # not a method of a seat: nothing changes
        clock.tick(1); session.tick()
        pilots.close = lambda: None
        clock.tick(1); session.tick()
        assert 'pilots' in session._python_parts
    finally:
        session.close()


@pytest.mark.skipif(sys.platform != 'win32', reason='structured exceptions of Windows')
def test_a_flight_library_that_reads_where_there_is_nothing_ends_one_flight_and_pauses_the_day():
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    from tests.foundation.test_aircraft_library_accidents import address, library

    class Models:
        def for_model(self, _):
            return library(step=address(ctypes.cdll.msvcrt.strlen))

    faulthandler_was = faulthandler.is_enabled()
    faulthandler.disable()  # it would print every accident, also those that somebody takes care of
    session = ScenarioSession(vertiports=lambda: VERTIPORTS, network=lambda: NETWORK, now=(clock := Clock()),
                              pilots_factory=lambda policy: ScenarioPilots(Models(), workers=2, policy=policy))
    try:
        session.load(CSV); session.play()
        for _ in range(400):
            clock.tick(5)
            session.tick()
            if session.state != 'playing':
                break
        assert session.state == 'paused'
        failed = [aircraft.aircraft_id for aircraft in session.engine.aircraft.values() if aircraft.failed]
        assert len(failed) == 1
        event = next(event for event in session.engine.events if event['kind'] == 'pilot_failed')
        assert 'access violation reading 0x0000000000000008' in event['reason']
        failure = session.status()['pilot_failure']
        assert failure['aircraft_id'] == failed[0] and failure['cause'] == 'flight_error', 'the screen is not told the words of the library'
        assert failure['origin'] == 'VP1' and failure['destination'] == 'VP2', 'this plan has no names of its ports'
    finally:
        session.close()
        if faulthandler_was:
            faulthandler.enable()


def test_a_request_to_land_without_a_flight_is_refused_and_the_day_goes_on():
    """Somebody flies off without having been cleared and asks for a landing: there is no route the answer could come from."""
    session, clock = make()
    try:
        session.load(CSV); session.open_control(); session.play(); session.assign_manual()
        name = session.manual_aircraft
        given = session.manual_assignment(name)
        for index in range(12):
            session.place_manual(name, latitude=given['latitude'], longitude=given['longitude'],
                                 altitude=given['altitude_m'] + 3. * index, heading=90., step=.05, airborne=index > 2, speed_mps=5.)
            clock.tick(1)
            session.advance_view()
        assert session.engine.aircraft[name].route is None
        assert session.manual_request(name, 'report_airborne', message_id='m1', sequence=1)['state'] == 'accepted'
        with pytest.raises(AttributeError):  # as from the Python engine
            session.manual_request(name, 'arrival', message_id='m2', sequence=2)
        before = session.engine.time_s
        clock.tick(1)
        session.advance_view()
        assert session.engine.time_s > before
    finally:
        session.close()


def test_an_engine_is_gone_when_the_day_lets_go_of_it():
    import gc
    import weakref
    session, clock = make()
    enabled = gc.isenabled()
    gc.disable()
    try:
        session.load(CSV); session.play(); clock.tick(1); session.tick()
        assert type(session.engine) is ScenarioEngine
        engine = weakref.ref(session.engine)
        session.engine = None
        assert engine() is None
    finally:
        if enabled:
            gc.enable()
        session.close()


def test_a_listener_that_comes_in_the_middle_of_a_tick_hears_the_next_one(tmp_path):
    session, clock = make(tmp_path)
    try:
        session.load(CSV); session.open_control(); session.play()
        clock.tick(2); session.tick()
        heard = []

        def listen():
            session.recorder.track = lambda moment, states: heard.append((moment, len(states)))
        session._pump_manual = listen
        clock.tick(2)
        assert session.tick(), 'this tick has not read the rows such a function gets'
        assert heard == []
        clock.tick(2); session.tick()
        assert heard == [(session.engine.time_s, len(session.engine.aircraft))]
    finally:
        session.close(release_day=True)
