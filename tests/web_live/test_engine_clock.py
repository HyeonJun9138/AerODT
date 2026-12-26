"""The clock of a day: when it steps, what a step that fails leaves behind, and who may be at work beside it."""
from copy import deepcopy
import sys
import threading
import time

import pytest

from engine.simulation import scenario_engine
from foundation.plain import plain
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators
from tests.web_live.test_scenario_engine import NETWORK, VERTIPORTS, engine_of, row, schedule_of

STEP = scenario_engine.STEP_SECONDS


def day():
    return engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00', arrival_stand='G3'), row('F2', 'A2', 'VP2', 'VP1', '06:32:00', stand='G2', arrival_stand='G1'),
                     row('F3', 'A3', 'VP1', 'VP2', '06:34:00', stand='G3', arrival_stand='G4'))


def seen(engine):
    return plain([engine.time_s, engine.states(), engine.events, engine.summary()])


def test_the_two_clocks_count_differently():
    engine = day()
    noon = engine.time_s = 43200.
    added, counted = [], []
    engine._step = lambda now, step: added.append(now)
    expected, now = [], noon
    for calls in range(300):
        start, until, steps = now, now + (1 + calls % 25)*STEP, 0
        while now < until:
            now, steps = now + min(STEP, until - now), steps + 1
            if now < until and start + steps*STEP == until:
                now = until
            expected.append(now)
        assert engine.advance(until) is engine
    assert added == expected and engine.time_s == now
    engine.time_s = noon
    engine._step = lambda now, step: counted.append((now, step))
    rest = 0.
    for calls in range(300):
        rest = engine.advance_playback(engine.time_s + (1 + calls % 25)*STEP + .05)
        assert rest == .05, 'a part of a step is not flown'
    assert counted == [((43200*10**9 + n*200_000_000)/10**9, STEP) for n in range(1, len(counted) + 1)]
    assert added != [now for now, _ in counted][:len(added)]
    assert engine.advance_playback(noon) == 0. and engine.advance(noon) is engine, 'time never goes back'
    engine.close()


def in_the_air(engine, *names):
    """These aircraft fly the first leg of F1 and ask nobody anything; `_fly_native` then only hands the step to the pilots."""
    route = engine.route(engine.flights['F1'])
    for name in names:
        aircraft = engine.aircraft[name]
        aircraft.route, aircraft.flight, aircraft.pilot_active = route, engine.flights['F1'], True
        aircraft.index = next(n for n, phase in enumerate(route.phases) if phase.stage == 'climb')
        aircraft.phase = 'climb'
    engine._refresh_predictions = lambda now: None
    engine._ask_psu = engine._review_arrival_allocation = lambda *given: None
    engine._near_queue_entry = lambda aircraft: False


def test_a_step_that_fails_leaves_nothing_for_the_next_one():
    engine, other = day(), day()
    asked, read = [], []

    class Answer:
        def result(self, timeout=None): read.append(self); raise RuntimeError('lost')

    class Pilots:
        workers = 1
        def submit(self, *request): asked.append(request); return Answer()
        def close(self): pass

    try:
        until = engine.flights['F1']['off_block_s'] + 10.
        for one in (engine, other):
            one.advance_playback(until)
        before = engine.time_s

        def broken(now):
            raise KeyError('nobody expected this')
        engine._audit_clearances = broken
        with pytest.raises(KeyError, match='nobody expected this'):
            engine.advance_playback(before + 1.)
        assert engine.time_s == before + STEP, 'the time of the step stays, and no other step was begun'
        assert engine._dispatch_ground is None
        del engine._audit_clearances
        engine._audit_clearances(engine.time_s)  # what the step had left to do
        for one in (engine, other):
            one.advance_playback(before + 60.)
        assert seen(engine) == seen(other)

        # A step that was handed over and never read: the next one does not take its answer.
        in_the_air(engine, 'A1')
        engine.pilots = Pilots()

        def fly(aircraft, now, step, observations):
            engine._fly_native(aircraft, now, step, observations)
            raise KeyError('after handing over')
        engine._fly = fly
        with pytest.raises(KeyError, match='after handing over'):
            engine.advance_playback(engine.time_s + STEP)
        assert len(asked) == len(read) == 1
        engine._fly = lambda *given: None
        engine._observe_native = lambda *given: pytest.fail('an answer of the step before')
        engine._native_failed = lambda *given: pytest.fail('a failure of the step before')
        engine.advance_playback(engine.time_s + STEP)
        assert len(asked) == len(read) == 1
    finally:
        engine.close(); other.close()


def test_busy_threads_and_other_days_change_nothing():
    alone = day()
    until = alone.time_s + 1500.
    alone.advance_playback(until)
    expected = seen(alone)
    stop, turns, days, problems = threading.Event(), [0], [day() for _ in range(3)], []

    def busy():
        while not stop.is_set():
            turns[0] += sum(range(200)) > 0

    def fly(engine):
        try:
            while engine.time_s < until:
                engine.advance_playback(min(until, engine.time_s + 60.))
        except BaseException as problem:
            problems.append(problem)
    other = threading.Thread(target=busy)
    other.start()
    flying = [threading.Thread(target=fly, args=(engine,)) for engine in days]
    for thread in flying: thread.start()
    for thread in flying: thread.join()
    stop.set(); other.join()
    assert not problems and turns[0]
    for engine in days:
        assert seen(engine) == expected
        engine.close()
    alone.close()


def test_another_thread_is_told_that_the_day_is_flying():
    engine = day()
    answers = []

    def step(now, seconds):
        def ask():
            try:
                engine.advance_playback(now + 1.)
            except RuntimeError as problem:
                answers.append(str(problem))
        thread = threading.Thread(target=ask)
        thread.start(); thread.join()
        engine.advance_playback(now)  # the same thread may: nothing is left to fly
    engine._step = step
    engine.advance_playback(engine.time_s + STEP)
    assert answers == ['another thread is advancing this day: take the lock of its session first']
    del engine._step
    engine.advance_playback(engine.time_s + STEP)
    engine.close()


def test_a_day_asks_python_only_for_what_python_people_put_there():
    engine = day()
    assert engine._python_parts() == []
    engine._arrive = lambda *given: None
    assert engine._python_parts() == ['_arrive']
    del engine._arrive
    engine.psu.refresh_arrivals = lambda *given: None
    assert engine._python_parts() == ['psu']
    del engine.psu.refresh_arrivals
    engine._elevation = type('Hills', (), {'sample': lambda self, longitude, latitude: (0., 1.)})()
    assert engine._python_parts() == ['_elevation']
    engine._elevation = None
    assert engine._python_parts() == []
    engine.close()


def test_no_step_waits_for_the_lock_of_python():
    """Two aircraft land and taxi in: their stands are reserved with the operators of the vertiports. The first one has been charged by
    then, for what is known of an airframe is looked up in Python once."""
    ports = deepcopy(VERTIPORTS)
    engine = scenario_engine.ScenarioEngine(
        schedule_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00', arrival_stand='G3'), row('F2', 'A2', 'VP2', 'VP1', '06:40:00', stand='G2', arrival_stand='G1'),
                    row('F3', 'A3', 'VP1', 'VP2', '06:42:00', stand='G3', arrival_stand='G4')),
        vertiports=ports, network=NETWORK, ground_control=VertiportGroundControl(), vertiport_operators=VertiportOperators(ports))
    fleet = engine.aircraft.values()
    while not any(aircraft.finished for aircraft in fleet):
        engine.advance_playback(engine.time_s + 5.)
    engine.advance_playback(engine.time_s + 60.)
    assert engine._python_parts() == [] and sum(aircraft.finished for aircraft in fleet) == 1
    monitor, until = engine.psu.resource_monitor, engine.time_s + 900.
    flying, usual = threading.Thread(target=engine.advance_playback, args=(until,)), sys.getswitchinterval()
    sys.setswitchinterval(1000.)  # whoever has the lock keeps it until he gives it back himself, and this thread does not
    try:
        flying.start()
        counted, patience = 0, time.perf_counter() + 60.
        while monitor.now_s < until - STEP/2 and time.perf_counter() < patience:
            counted += 1
        reached = monitor.now_s
    finally:
        sys.setswitchinterval(usual)
        flying.join()
    assert reached == until and engine.time_s == until, f'{until - reached:.1f} s were left after {counted} looks'
    assert all(aircraft.finished for aircraft in fleet)
    # Somebody puts a function of his own on the operators: the next run asks him.
    asked, heartbeat = [], engine.vertiport_operators.heartbeat
    engine.vertiport_operators.heartbeat = lambda now: (asked.append(now), heartbeat(now))[1]
    engine.advance_playback(until + STEP)
    assert asked and 'psu' in engine._python_parts() and 'vertiport_operators' in engine._python_parts()
    engine.close()
