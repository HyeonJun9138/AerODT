"""Threads for heavy aircraft: where the physics runs changes, what it computes does not.

Some of the flying threads take the aircraft with heavy dynamics first and stay on the performance cores where the CPU has
them. Every request is answered for itself, in request order, with its own failure, and closing the pilots leaves no thread
behind.
"""
import gc
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import psutil
import pytest

from communication.python import processor_classes
from engine.simulation.mission_phases import Phase, Route
from foundation.native import load
from models import vehicle_flight_models
from server.web_dashboard.resource_budget import MIB, resource_budgets
from solutions.aam.integrated_operations.mission import scenario_pilots
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries

ROOT = Path(__file__).resolve().parents[2]
HOST = (32, 128 * 1024 * MIB, 96 * 1024 * MIB)
HEAVY, LIGHT = 'front_tilt1600', 'quad_tilt1600'
PLACE = (37.5, 127.0, 60.0)


class Flight:
    """A flight that goes nowhere and notes who asked it. `broken` fails, `wrong` has a defect."""

    def __init__(self, models, name):
        self.models, self.name = models, name

    def advance(self, seconds, hold=None):
        self.models.seen.append((self.name, threading.get_native_id(), hold is not None))
        if self.models.gate is not None and self.name in self.models.waiting:
            assert self.models.gate.wait(10), 'test gate never opened'
        time.sleep(self.models.takes_s.get(self.name, 0.))
        if self.name == 'broken':
            raise RuntimeError('물리 실패 ' + self.name)
        if self.name == 'wrong':
            raise KeyError(self.name)
        return (seconds, *(0.,) * 12, 1., 0., float(self.models.numbers[self.name]), 0.)  # the rotor speed is its number

    def close(self):
        pass


class Models:
    def __init__(self, gate, waiting):
        self.gate, self.waiting = gate, set(waiting)
        self.seen, self.numbers, self.takes_s = [], {}, {}  # (name, thread, whether it holds) of every step

    def for_model(self, identifier):
        name = list(self.numbers)[-1]
        return SimpleNamespace(create=lambda *given, **more: Flight(self, name))


def pilots_of(heavy=(), light=(), gate=None, **crew):
    """Pilots with these aircraft in the air, and the models that note who flies. The heavy ones wait at the gate."""
    gc.collect()  # the flying threads belong to the process: pilots that somebody forgot to close hold theirs
    models = Models(gate, heavy)
    pilots = ScenarioPilots(models, **crew)
    for name in (*heavy, *light):
        models.numbers[name] = len(models.numbers)
        route = Route('stand', [Phase('takeoff', '', [(37.5, 127., 20.), PLACE], 20., 2.)], {}, {}, HEAVY if name in heavy else LIGHT)
        pilots.start(name, route, 0.)
    return pilots, models


def aircraft_of(models, answers):
    """Whose answers these are."""
    names = {number: name for name, number in models.numbers.items()}
    return [names[answer.result(10)['rotor_radps']] for answer in answers]


def until(true):
    deadline = time.monotonic() + 10
    while not true():
        assert time.monotonic() < deadline, 'it never came true'
        time.sleep(.002)


def fast_threads(pilots):
    return {number for number, fast, _ in pilots.threads() if fast}


def test_heavy_aircraft_take_the_fast_threads_and_every_answer_keeps_its_place():
    gate = threading.Event()
    pilots, models = pilots_of(('h1', 'h2', 'h3'), ('a', 'b', 'broken'), gate, workers=4, fast_workers=2)
    flying = []

    def on_the_fast_ones():
        gate.clear()
        models.seen.clear()
        flying[:] = pilots.submit_many([('h1', .2, None), ('h2', .2, None)])
        until(lambda: len(models.seen) == 2)
        if {thread for _, thread, _ in models.seen} == fast_threads(pilots):
            return True
        gate.set()  # somebody else took one, because not all threads had come back or were there yet
        aircraft_of(models, flying)

    try:
        until(on_the_fast_ones)
        assert len(fast_threads(pilots)) == 2 and len(pilots.threads()) == 4
        # Both are busy now. The third heavy aircraft flies elsewhere, and nobody waits for the heavy ones.
        answers = pilots.submit_many([('a', .2, None), ('h3', .2, None), ('b', .3, PLACE), ('broken', .2, None)])
        assert aircraft_of(models, (answers[0], answers[2])) == ['a', 'b'] and answers[2].result()['physics_time_s'] == .3
        with pytest.raises(RuntimeError, match='broken'):
            answers[3].result(10)
        assert not any(answer.done() for answer in (*flying, answers[1]))
        gate.set()
        assert aircraft_of(models, (*flying, answers[1])) == ['h1', 'h2', 'h3']
        threads = {name: thread for name, thread, _ in models.seen}
        assert not {threads[name] for name in ('h3', 'a', 'b', 'broken')} & fast_threads(pilots)
        assert {name: held for name, _, held in models.seen} == dict(h1=False, h2=False, a=False, h3=False, b=True, broken=False)
        until(on_the_fast_ones)  # which are there again for the next step
    finally:
        gate.set()
        pilots.close()


def test_submit_many_answers_each_aircraft_as_submit_would():
    pilots, models = pilots_of(('h1',), ('a', 'broken', 'c'), workers=3, fast_workers=1)
    try:
        requests = [('a', 1.2, None), ('broken', 1.2, PLACE), ('h1', 1.1, None), ('c', 1.2, None)]
        for answers in (pilots.submit_many(requests), [pilots.submit(*request) for request in requests]):
            assert aircraft_of(models, (answers[0], answers[2], answers[3])) == ['a', 'h1', 'c'] and answers[3].done()
            assert [answers[at].result()['physics_time_s'] for at in (0, 2, 3)] == [1.2, 1.1, 1.2]
            for _ in range(2):  # the same failure for everybody who asks
                with pytest.raises(RuntimeError, match='broken'):
                    answers[1].result()
        assert pilots.submit_many([]) == []
        with pytest.raises(KeyError):
            pilots.submit('nobody', .2).result()
        with pytest.raises(TimeoutError):
            models.takes_s['a'] = .3
            pilots.submit('a', .2).result(.01)
    finally:
        pilots.close()


def test_only_the_dynamics_make_an_aircraft_heavy_and_no_name_fails_a_start():
    native, models = load('scenario_pilots'), vehicle_flight_models.catalog()
    heavy = [identifier for identifier in ('front_tilt1600', 'joby_tilt6', 'amvlab_tilt8', 'kp2a_tilt', 'quad_tilt1600')
             if native.is_heavy(models, identifier)]
    assert heavy == ['front_tilt1600', 'joby_tilt6', 'amvlab_tilt8', 'kp2a_tilt']
    assert {vehicle_flight_models.model(identifier).native_variant for identifier in heavy} == set(scenario_pilots.HEAVY_VARIANTS)
    assert not any(native.is_heavy(models, name) for name in (None, '', 'no such aircraft'))


def test_the_longest_flights_of_a_tick_begin_first_and_a_defect_leaves_no_step_behind():
    """As the day engine flies: all steps are handed over, then collected."""
    names = [*'abcdefgh', 'slow']
    pilots, models = pilots_of((), (*names, 'wrong'), workers=2)
    caller = load('pilot_seat_checks').PilotCaller(pilots)
    begun = []

    def tick(*names):
        caller.submit_many([(name, .2, None) for name in names])
        return [answer['rotor_radps'] for answer in caller.collect()]

    def numbers(*names):
        return [models.numbers[name] for name in names]

    def look():
        until(lambda: len(models.seen) >= 3)
        time.sleep(.05)
        begun.extend(name for name, _, _ in models.seen)
        models.gate.set()

    try:
        assert not caller.is_python
        models.takes_s = {'slow': .15}
        for _ in range(2):
            assert tick(*names) == numbers(*names)
        # Nobody gets past the gate: the two threads and the one that collects have one aircraft each, and no more has begun.
        models.takes_s, models.gate, models.waiting = {}, threading.Event(), set(names)
        models.seen.clear()
        looking = threading.Thread(target=look)
        looking.start()
        assert tick(*names) == numbers(*names)
        looking.join()
        assert len(begun) == 3 and 'slow' in begun, begun
        with pytest.raises(KeyError, match='wrong'):
            tick('a', 'wrong', 'b')
        assert caller.collect() == [] and tick('c') == numbers('c')
    finally:
        pilots.close()


def test_a_single_submit_before_any_batch_still_leaves_the_fast_threads_working():
    pilots, models = pilots_of(('h1',), ('a', 'b'), workers=4, fast_workers=2)
    try:
        assert aircraft_of(models, [pilots.submit('a', .2)]) == ['a']

        def on_a_fast_one():
            models.seen.clear()
            assert aircraft_of(models, pilots.submit_many([('h1', .2, None), ('b', .2, None)])) == ['h1', 'b']
            return {name: thread for name, thread, _ in models.seen}['h1'] in fast_threads(pilots)

        until(on_a_fast_one)
    finally:
        pilots.close()
    assert pilots.threads() == []


def test_without_fast_threads_by_default_and_with_one_worker_the_caller_flies():
    plain, _ = pilots_of(workers=24)
    assert plain.fast_workers == 0 and plain.placement is None and plain.threads() == []
    single, models = pilots_of(('h1',), ('broken',), workers=1, fast_workers=3)
    assert single.fast_workers == 0
    answers = single.submit_many([('h1', .5, None), ('broken', .5, None)])
    assert [name for name, _, _ in models.seen] == ['h1', 'broken'], 'flown in the order given'
    assert aircraft_of(models, answers[:1]) == ['h1'] and {thread for _, thread, _ in models.seen} == {threading.get_native_id()}
    with pytest.raises(RuntimeError):
        answers[1].result()
    capped, _ = pilots_of(workers=3, fast_workers=9)
    assert capped.fast_workers == 2, 'at least one general worker always remains'
    for pilots in (plain, single, capped):
        pilots.close()


@pytest.mark.parametrize('placement', [None, {'fast': (999999, 999998), 'general': None}, {'fast': (), 'general': None}])
def test_threads_that_cannot_be_kept_on_a_core_fly_anywhere(placement):
    pilots, models = pilots_of(('h1',), ('a',), workers=4, fast_workers=2, placement=placement)
    try:
        assert aircraft_of(models, pilots.submit_many([('a', .2, None), ('h1', .2, None)])) == ['a', 'h1']
        until(lambda: len(pilots.threads()) == 4)
        assert sorted((fast, pinned) for _, fast, pinned in pilots.threads()) == [(False, False)] * 2 + [(True, False)] * 2
    finally:
        pilots.close()


def test_two_fleets_that_step_at_the_same_time_share_the_threads():
    """A second session, or the day after while the day before is still being closed."""
    first, second = pilots_of(('h1',), ('a', 'b'), workers=3, fast_workers=1), pilots_of(('h1',), ('a', 'b'), workers=4, fast_workers=1)
    answers = {}

    def fly(place, pilots, models):
        answers[place] = [aircraft_of(models, pilots.submit_many([(name, .2, None) for name in 'a h1 b'.split()])) for _ in range(200)]

    try:
        flying = [threading.Thread(target=fly, args=(place, *fleet)) for place, fleet in enumerate((first, second))]
        for thread in flying:
            thread.start()
        for thread in flying:
            thread.join()
        assert answers == {place: [['a', 'h1', 'b']] * 200 for place in range(2)}
        until(lambda: len(first[0].threads()) == 4)
        assert first[0].threads() == second[0].threads()
        first[0].close()
        assert first[0].threads() == [] and len(second[0].threads()) == 4
        assert aircraft_of(second[1], second[0].submit_many([('b', .2, None)])) == ['b']
    finally:
        first[0].close()
        second[0].close()


def test_everybody_who_waits_for_an_answer_gets_the_same_one():
    gate = threading.Event()
    pilots, models = pilots_of(('h',), gate=gate, workers=2)
    try:
        answer, got = pilots.submit('h', .2), []
        threads = [threading.Thread(target=lambda: got.append(answer.result(10))) for _ in range(6)]
        for thread in threads:
            thread.start()
        time.sleep(.05)  # all of them wait
        gate.set()
        for thread in threads:
            thread.join()
        assert len(got) == 6 and all(one is answer.result() for one in got)
    finally:
        gate.set()
        pilots.close()


def test_a_rollover_leaks_no_threads():
    gc.collect()
    process = psutil.Process()
    before = process.num_threads()
    for day in range(3):  # each day builds its own pilots, as the rollover does through _make_pilots
        pilots, models = pilots_of(('h1', 'h2', 'h3', 'h4'), ('a', 'b', 'c'), workers=6, fast_workers=3)
        names = ['a', 'h1', 'h2', 'b', 'h3', 'h4', 'c']
        assert aircraft_of(models, pilots.submit_many([(name, .2, None) for name in names])) == names
        until(lambda: len(pilots.threads()) == 6)
        assert process.num_threads() >= before + 6
        pilots.close()
        assert pilots.threads() == [] and process.num_threads() <= before


def fake_topology(monkeypatch, performance, efficiency):
    monkeypatch.setattr(processor_classes, 'performance_sets', lambda: performance)
    monkeypatch.setattr(processor_classes, 'efficiency_sets', lambda: efficiency)


def test_operating_day_pilots_take_lanes_from_the_budget_and_the_cpu(monkeypatch):
    performance = tuple((256 + 2 * i, 257 + 2 * i) for i in range(8))
    efficiency = tuple((272 + i,) for i in range(16))
    fake_topology(monkeypatch, performance, efficiency)
    budgets = resource_budgets({}, capacity=HOST, performance_units=8)
    assert budgets['scenario_physics_workers'] == 24 and budgets['scenario_physics_fast_workers'] == 7
    pilots = ScenarioPilots.for_operating_day(SimpleNamespace(tunable=False), budgets, {'max_speed_mps': 55.0})
    assert (pilots.workers, pilots.fast_workers) == (24, 7) and pilots.policy == {'max_speed_mps': 55.0}
    # Lanes on every logical processor of P-cores 1..7 (the first P-core left free); the general pool unpinned.
    assert pilots.placement == {'fast': tuple(range(258, 272)), 'general': None}
    pilots.close()
    # A budget without lanes (or an older budget dict) builds exactly today's pilots.
    for plain in ({'scenario_physics_workers': 24}, dict(budgets, scenario_physics_fast_workers=0)):
        same = ScenarioPilots.for_operating_day(SimpleNamespace(tunable=False), plain, None)
        assert (same.workers, same.fast_workers, same.placement) == (24, 0, None)
        same.close()
    # Not hybrid: lanes still keep heavy aircraft apart, unpinned.
    fake_topology(monkeypatch, None, None)
    unpinned = ScenarioPilots.for_operating_day(SimpleNamespace(tunable=False), budgets, None)
    assert unpinned.fast_workers == 7 and unpinned.placement is None
    unpinned.close()


def test_budget_gives_one_lane_per_performance_core_but_one_within_the_same_total():
    assert resource_budgets({}, capacity=HOST, performance_units=8)['scenario_physics_fast_workers'] == 7
    assert resource_budgets({}, capacity=HOST, performance_units=0)['scenario_physics_fast_workers'] == 0
    assert resource_budgets({}, capacity=HOST)['scenario_physics_fast_workers'] == 0, 'another host: no lanes'
    small = resource_budgets({'scenario_physics_workers': 4}, capacity=HOST, performance_units=8)
    # At most a third of the workers become lanes.
    assert (small['scenario_physics_workers'], small['scenario_physics_fast_workers']) == (4, 1)
    middle = resource_budgets({'scenario_physics_workers': 12}, capacity=HOST, performance_units=8)
    assert middle['scenario_physics_fast_workers'] == 4
    one = resource_budgets({}, capacity=(1, 1024 * MIB, 64 * MIB), performance_units=8)
    assert (one['scenario_physics_workers'], one['scenario_physics_fast_workers']) == (1, 0)
    host = resource_budgets({})
    assert 0 <= host['scenario_physics_fast_workers'] < host['scenario_physics_workers']


def test_processor_classes_answer_none_or_false_instead_of_raising(monkeypatch):
    rows = [(256, 0, 0, 0, 1), (257, 0, 1, 0, 1), (258, 0, 2, 2, 1), (259, 0, 3, 2, 1),
            (260, 0, 4, 4, 0), (261, 0, 5, 5, 0)]
    monkeypatch.setattr(processor_classes, '_cpu_sets', lambda: tuple(rows))
    assert processor_classes.performance_sets() == ((256, 257), (258, 259))
    assert processor_classes.efficiency_sets() == ((260,), (261,))
    monkeypatch.setattr(processor_classes, '_cpu_sets', lambda: tuple(r[:4] + (0,) for r in rows))
    assert processor_classes.performance_sets() is None and processor_classes.efficiency_sets() is None
    monkeypatch.setattr(processor_classes, '_cpu_sets', lambda: None)
    assert processor_classes.performance_sets() is None and processor_classes.efficiency_sets() is None
    assert processor_classes.pin_current_thread(['not a number']) is False
    assert processor_classes.pin_current_thread(()) is False and processor_classes.pin_current_thread(None) is False


def test_real_physics_is_identical_with_and_without_fast_threads_step_by_step():
    """Mixed fleet of real native pilots: threads without a place against fast ones that stay on their cores."""
    import test_native_pilot_slim as slim
    library = VehiclePilotLibraries(ROOT)
    budgets = resource_budgets({})
    plain = ScenarioPilots(library, workers=budgets['scenario_physics_workers'])
    lanes = ScenarioPilots.for_operating_day(library, dict(budgets, scenario_physics_fast_workers=max(
        2, budgets['scenario_physics_fast_workers'])), None)
    models = ['front_tilt1600', 'quad_tilt1600', 'joby_tilt6', 'quad_tilt1600', 'front_tilt1600', 'quad_tilt1600']
    try:
        for fleet in (plain, lanes):
            for index, model in enumerate(models):
                fleet.start(f'A{index}', slim.route(model, shift=40.0 * index), 0.0)
        for step in range(150):
            hold = slim.at(1500, 100, 300) if 60 <= step < 70 else None
            requests = [(f'A{index}', .5, hold if index % 2 else None) for index in range(len(models))]
            chunk = 1 if step % 3 else 2  # the engine's chunks: singles, and pairs above 48 airborne
            answers = {}
            for fleet in (plain, lanes):
                got = []
                for start in range(0, len(requests), chunk):
                    got.extend(fleet.submit_many(requests[start:start + chunk]))
                answers[fleet] = [a.result(30) for a in got]
            assert answers[plain] == answers[lanes], f'step {step}'
            for a, b in zip(answers[plain], answers[lanes]):
                slim.identical(a, b)
        assert len(fast_threads(lanes)) == lanes.fast_workers  # both fleets fly on the same threads by now
        if processor_classes.performance_sets():
            assert all(pinned is fast for _, fast, pinned in lanes.threads()), lanes.threads()
    finally:
        plain.close()
        lanes.close()
