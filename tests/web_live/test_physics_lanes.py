"""Lanes for heavy aircraft: where the physics runs changes, what it computes does not.

With lanes on, a heavy aircraft is a task of its own on a free single-thread
lane (pinned to a performance core where the CPU has them) or on the general
pool when the lanes are busy; light aircraft keep the caller's grouping. Every
request is still answered by its own BatchResult, in request order, with its
own failure, and closing the pilots leaves no worker thread behind.
"""
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from communication.python import processor_classes
from user_application.apps.web_dashboard.resource_budget import MIB, resource_budgets
from solutions.aam.integrated_operations.mission import scenario_pilots
from solutions.aam.integrated_operations.mission.scenario_pilots import BatchResult, ScenarioPilots, _native_variant
from solutions.aam.integrated_operations.mission.vehicle_execution import VehiclePilotLibraries

ROOT = Path(__file__).resolve().parents[2]
HOST = (32, 128 * 1024 * MIB, 96 * 1024 * MIB)


def lanes_of(workers=4, fast=2, placement=None, heavy=('h1', 'h2', 'h3'), gate=None):
    pilots = ScenarioPilots(SimpleNamespace(tunable=False), workers=workers, fast_workers=fast, placement=placement)
    pilots._heavy.update(heavy)
    seen = []

    def advance(aircraft_id, seconds, hold=None):
        seen.append((aircraft_id, threading.current_thread().name))
        if gate is not None and aircraft_id in heavy:
            assert gate.wait(5), 'test gate never opened'
        if aircraft_id == 'broken':
            raise RuntimeError('물리 실패 ' + aircraft_id)
        return {'aircraft_id': aircraft_id, 'seconds': seconds, 'hold': hold}
    pilots.advance = advance
    return pilots, seen


def physics_threads():
    return [t for t in threading.enumerate() if t.name.startswith('uam-physics')]


def test_heavy_aircraft_fly_alone_on_lanes_and_every_answer_keeps_its_place():
    gate = threading.Event()
    pilots, seen = lanes_of(gate=gate)
    try:
        requests = [('a', .2, None), ('h1', .2, None), ('b', .2, (1, 2, 3)), ('broken', .2, None),
                    ('h2', .2, None), ('h3', .2, None)]
        answers = pilots.submit_many(requests)
        assert len(answers) == 6 and all(isinstance(a, BatchResult) for a in answers)
        tasks = [a._future for a in answers]
        # The light ones share one task, as the caller grouped them; each heavy one is alone.
        assert tasks[0] is tasks[2] is tasks[3]
        heavy_tasks = [tasks[1], tasks[4], tasks[5]]
        assert len({id(t) for t in heavy_tasks}) == 3 and not {id(t) for t in heavy_tasks} & {id(tasks[0])}
        gate.set()
        assert answers[0].result(5) == {'aircraft_id': 'a', 'seconds': .2, 'hold': None}
        assert answers[2].result(5)['hold'] == (1, 2, 3)
        with pytest.raises(RuntimeError, match='broken'):
            answers[3].result(5)
        assert [answers[i].result(5)['aircraft_id'] for i in (1, 4, 5)] == ['h1', 'h2', 'h3']
        threads = dict(seen)
        # Two lanes: the first two heavy aircraft took them, the third found both busy.
        assert threads['h1'].startswith('uam-physics-lane') and threads['h2'].startswith('uam-physics-lane')
        assert not threads['h3'].startswith('uam-physics-lane')
        assert threads['a'] == threads['b'] == threads['broken'] and not threads['a'].startswith('uam-physics-lane')
        assert [name for name, _ in seen if name in ('a', 'b', 'broken')] == ['a', 'b', 'broken']
        # A lane is free again once its aircraft is answered.
        again = pilots.submit_many([('h3', .2, None)])
        assert again[0].result(5)['aircraft_id'] == 'h3'
        assert seen[-1][1].startswith('uam-physics-lane')
    finally:
        gate.set()
        pilots.close()


def test_a_refused_hand_over_answers_only_the_refused_aircraft_and_keeps_every_lane():
    # A pool that cannot take a task (it cannot start a thread) must not make
    # submit_many raise after other aircraft of the call are already flying:
    # their answers would be dropped. The refused ones answer with the refusal,
    # and a lane whose hand-over was refused is free again.
    pilots, seen = lanes_of(heavy=('h1', 'h2'))
    try:
        assert [a.result(5)['aircraft_id'] for a in pilots.submit_many([('a', .2, None), ('h1', .2, None)])] == ['a', 'h1']
        fast_submit, general_submit = pilots._fast_pool.submit, pilots._pool.submit
        def refuse(*args, **kwargs):
            raise RuntimeError("can't start new thread")
        pilots._fast_pool.submit = refuse
        answers = pilots.submit_many([('a', .2, None), ('h1', .2, None), ('b', .2, None)])
        assert answers[0].result(5)['aircraft_id'] == 'a' and answers[2].result(5)['aircraft_id'] == 'b'
        with pytest.raises(RuntimeError, match="can't start new thread"):
            answers[1].result(5)
        assert pilots._fast_free.acquire(blocking=False) and pilots._fast_free.acquire(blocking=False),             'both lanes are free again'
        pilots._fast_free.release(); pilots._fast_free.release()
        pilots._fast_pool.submit, pilots._pool.submit = fast_submit, refuse
        answers = pilots.submit_many([('a', .2, None), ('h1', .2, None), ('b', .2, None), ('h2', .2, None)])
        assert [answers[i].result(5)['aircraft_id'] for i in (1, 3)] == ['h1', 'h2']
        for i in (0, 2):
            with pytest.raises(RuntimeError, match="can't start new thread"):
                answers[i].result(5)
        pilots._fast_free.acquire(blocking=False)
        pilots._fast_free.acquire(blocking=False)
        heavy_on_general = pilots.submit_many([('h2', .2, None)])  # both lanes taken: the general pool refuses
        with pytest.raises(RuntimeError, match="can't start new thread"):
            heavy_on_general[0].result(5)
        pilots._fast_free.release(); pilots._fast_free.release()
        pilots._pool.submit = general_submit
        assert [a.result(5)['aircraft_id'] for a in pilots.submit_many([('a', .2, None), ('h1', .2, None)])] == ['a', 'h1']
    finally:
        pilots.close()


def test_only_the_dynamics_make_an_aircraft_heavy_and_a_finished_one_is_forgotten():
    pilots, seen = lanes_of(heavy=())
    try:
        # However slow a light aircraft's step is (a busy host), it never takes a lane from a heavy one.
        slow = pilots.advance
        pilots.advance = lambda aircraft_id, seconds, hold=None: (time.sleep(.01), slow(aircraft_id, seconds, hold))[1]
        for _ in range(3):
            answers = pilots.submit_many([('a', .2, None), ('c', .2, None)])
            assert answers[0]._future is answers[1]._future
            assert [a.result(5)['aircraft_id'] for a in answers] == ['a', 'c']
        assert not any(thread.startswith('uam-physics-lane') for _, thread in seen)
        pilots._heavy.add('c')
        pilots.finish('c')
        assert 'c' not in pilots._heavy
    finally:
        pilots.close()


def test_a_single_submit_before_any_batch_still_leaves_the_lanes_working():
    pilots, seen = lanes_of(heavy=('h1',))
    try:
        assert pilots.submit('a', .2).result(5)['aircraft_id'] == 'a'
        answers = pilots.submit_many([('h1', .2, None), ('b', .2, None)])
        assert [a.result(5)['aircraft_id'] for a in answers] == ['h1', 'b']
        assert dict(seen)['h1'].startswith('uam-physics-lane')
    finally:
        pilots.close()
    assert pilots._pool is None and pilots._fast_pool is None


def test_lanes_default_off_and_one_worker_still_flies_inline():
    plain = ScenarioPilots(SimpleNamespace(tunable=False), workers=24)
    assert plain.fast_workers == 0 and plain.placement is None and plain._fast_pool is None
    single, seen = lanes_of(workers=1, fast=3)
    assert single.fast_workers == 0
    answers = single.submit_many([('h1', .5, None), ('broken', .5, None)])
    assert answers[0].result()['aircraft_id'] == 'h1' and seen[0][1] == threading.current_thread().name
    with pytest.raises(RuntimeError):
        answers[1].result()
    capped, _ = lanes_of(workers=3, fast=9)
    assert capped.fast_workers == 2, 'at least one general worker always remains'
    for pilots in (plain, single, capped):
        pilots.close()


@pytest.mark.parametrize('placement', [None, {'fast': (999999, 999998), 'general': (999997,)},
                                       {'fast': (), 'general': None}, 'raise'])
def test_lanes_fall_back_to_unpinned_threads(monkeypatch, placement):
    if placement == 'raise':
        def refuse(ids):
            raise OSError('no CPU sets here')
        monkeypatch.setattr(processor_classes, 'pin_current_thread', refuse)
        placement = {'fast': (258, 259), 'general': (272,)}
    pilots, seen = lanes_of(placement=placement, heavy=('h1',))
    try:
        answers = pilots.submit_many([('a', .2, None), ('h1', .2, None)])
        assert [a.result(5)['aircraft_id'] for a in answers] == ['a', 'h1']
        report = dict(pilots._lane_report)
        assert report.get('fast_pinned', 0) == 0 and report.get('general_pinned', 0) == 0, report
        assert report.get('fast_unpinned', 0) >= 1 and report.get('general_unpinned', 0) >= 1, report
    finally:
        pilots.close()


def test_close_shuts_both_pools_and_a_rollover_leaks_no_threads():
    before = {t.ident for t in physics_threads()}
    for day in range(3):  # each day builds its own pilots, as the rollover does through _make_pilots
        pilots, _ = lanes_of(workers=6, fast=3, heavy=('h1', 'h2', 'h3', 'h4'))
        answers = pilots.submit_many([(name, .2, None) for name in ('a', 'h1', 'h2', 'b', 'h3', 'h4', 'c')])
        assert [a.result(5)['aircraft_id'] for a in answers] == ['a', 'h1', 'h2', 'b', 'h3', 'h4', 'c']
        assert pilots._pool is not None and pilots._fast_pool is not None
        pilots.close()
        assert pilots._pool is None and pilots._fast_pool is None
    deadline = time.monotonic() + 5
    while {t.ident for t in physics_threads()} - before and time.monotonic() < deadline:
        time.sleep(.01)
    assert not {t.ident for t in physics_threads()} - before, [t.name for t in physics_threads()]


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
    monkeypatch.setattr(processor_classes, '_kernel', lambda: None)
    assert processor_classes._cpu_sets() is None
    assert processor_classes.pin_current_thread([256]) is False
    assert processor_classes.opt_out_power_throttling() is False


def test_variant_classification_never_fails_a_start():
    assert _native_variant(SimpleNamespace(flight_model='front_tilt1600')) == 'front_tiltrotor_operational'
    assert _native_variant(SimpleNamespace(flight_model='joby_tilt6')) == 'joby_tiltrotor'
    assert _native_variant(SimpleNamespace(flight_model='quad_tilt1600')) == 'conventional1600'
    assert _native_variant(SimpleNamespace(flight_model=None)) is None
    assert _native_variant(SimpleNamespace(flight_model='no such aircraft')) is None
    assert _native_variant(object()) is None


def test_real_physics_is_identical_with_and_without_lanes_step_by_step():
    """Mixed fleet of real native pilots: default pool against pinned lanes on this host."""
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
        assert lanes._heavy == {'A0', 'A2', 'A4'} and not plain._heavy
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
        assert lanes._fast_pool is not None
        if processor_classes.performance_sets():
            assert lanes._lane_report.get('fast_pinned') and lanes._lane_report.get('general_unpinned'), lanes._lane_report
    finally:
        plain.close()
        lanes.close()
