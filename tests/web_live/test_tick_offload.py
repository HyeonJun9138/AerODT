"""Two things the day's tick no longer does itself: it hands the pilots a few
aircraft at a time instead of one, and it hands the recorder's writing to a
writer thread. Both must leave every answer and every file exactly as before."""
import json
import threading
from types import SimpleNamespace

import pytest

from engine.simulation import scenario_engine
from engine.simulation.mission_phases import Phase, Route
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission.scenario_session import ScenarioRecorder
from tests.web_live.test_scenario_engine import engine_of, row


def pilots_of(workers, names):
    """Pilots with these aircraft in the air over flights that go nowhere, and the list of who flew. `broken` fails."""
    seen = []

    class Flight:
        def __init__(self, name):
            self.name = name

        def advance(self, seconds, hold=None):
            seen.append(self.name)
            if self.name == 'broken':
                raise RuntimeError('물리 실패 ' + self.name)
            return (seconds, *(0.,) * 12, 1., 0., float(names.index(self.name)), 0.)  # the rotor speed is its number

        def close(self):
            pass

    def create(*given, **more):
        return Flight(names[len(pilots.flights)])

    pilots = ScenarioPilots(SimpleNamespace(create=create), workers=workers)
    route = Route('stand', [Phase('takeoff', '', [(37.5, 127., 20.), (37.5, 127., 60.)], 20., 2.)], {}, {})
    for name in names:
        pilots.start(name, route, 0.)
    return pilots, seen


def test_submit_many_answers_each_aircraft_in_the_order_asked():
    pilots, seen = pilots_of(3, ['a', 'broken', 'c'])
    answers = pilots.submit_many([('c', 1.2, None), ('broken', 1.2, (37.5, 127., 60.)), ('a', .6, None)])
    assert len(answers) == 3
    assert [(answers[at].result()['rotor_radps'], answers[at].result()['physics_time_s']) for at in (0, 2)] == [(2., 1.2), (0., .6)]
    assert answers[2].done()
    with pytest.raises(RuntimeError, match='broken'):
        answers[1].result()
    assert sorted(seen) == ['a', 'broken', 'c'], 'each of them flew once'
    assert pilots.submit_many([]) == []
    # One worker flies on the thread that asks, in the order given, as `submit` does.
    single, flown = pilots_of(1, ['a', 'broken', 'c'])
    inline = single.submit_many([('c', .5, None), ('broken', .5, None), ('a', .5, None)])
    assert flown == ['c', 'broken', 'a'] and single.threads() == []
    assert inline[0].result()['rotor_radps'] == 2.
    with pytest.raises(RuntimeError):
        inline[1].result()
    pilots.close(); single.close()


def fleet_of(monkeypatch, kinds, pilots):
    """A bare day with these aircraft ({name: kind}), flown by `pilots`; who was observed, and who failed with what."""
    engine = scenario_engine.ScenarioEngine.bare()
    committed, failed = [], []

    def aircraft(name, kind):
        item = scenario_engine.Aircraft(dict(aircraft_id=name, seats=4, type_id='a4', home='V', stand='S', flights=[]))
        item.phase, item.failed = 'gate_out' if kind == 'ground' else 'cruise', kind == 'failed'
        item.external = {'manual': True} if kind == 'external' else None
        item.pilot_active = kind == 'native'
        if kind != 'no_route':
            item.flight = {'flight_id': name}
            item.route = scenario_engine.Route('r', [scenario_engine.Phase('cruise', '', [(37., 127., 300.), (37.1, 127., 300.)], 300., 40.)],
                                               {}, {})
        return item

    engine.aircraft = {name: aircraft(name, kind) for name, kind in kinds.items()}
    engine.pilots = pilots
    engine._refresh_predictions = lambda now: None
    engine._audit_clearances = lambda now: None
    engine._ask_psu = lambda item, now: None
    engine._review_arrival_allocation = lambda item, now, observations=None: None
    engine._observe_native = lambda item, route, target, sample, now: committed.append(item.aircraft_id)
    engine._native_failed = lambda item, now, problem: failed.append((item.aircraft_id, str(problem)))
    return engine, committed, failed


class Answer:
    def __init__(self, request): self.request = request
    def done(self): return True
    def result(self, timeout=None):
        if self.request[0] == 'broken': raise ValueError('bad')
        return None  # an empty sample


class PilotsInChunks:
    def __init__(self, workers): self.workers, self.calls = workers, []
    def submit(self, *request): raise AssertionError('the batch path should be used')
    def submit_many(self, requests): self.calls.append(list(requests)); return [Answer(r) for r in requests]
    def close(self): pass


def test_engine_fills_pool_tasks_a_chunk_at_a_time_and_reads_answers_back_in_place(monkeypatch):
    names = ('a', 'b', 'broken', 'd', 'e')
    pilots = PilotsInChunks(2)
    engine, committed, failed = fleet_of(monkeypatch, dict.fromkeys(names, 'native'), pilots)
    engine._step_observations(1.0, 1.2)
    assert pilots.calls == [[('a', 1.2, None), ('b', 1.2, None)], [('broken', 1.2, None), ('d', 1.2, None)], [('e', 1.2, None)]]
    assert committed == ['a', 'b', 'd', 'e'] and failed == [('broken', 'bad')]
    # A pilot without submit_many is asked one aircraft at a time, as before.
    asked = []
    single = SimpleNamespace(workers=2, submit=lambda *request: asked.append(request) or Answer(request), close=lambda: None)
    engine, committed, failed = fleet_of(monkeypatch, dict.fromkeys(names, 'native'), single)
    engine._step_observations(1.0, 1.2)
    assert asked == [(name, 1.2, None) for name in names]
    assert committed == ['a', 'b', 'd', 'e'] and failed == [('broken', 'bad')]


def test_a_step_with_nobody_in_the_air_asks_no_pilot():
    engine = engine_of(row('F1', 'A1', 'VP1', 'VP2', '06:30:00'))
    engine.pilots = pilots = PilotsInChunks(4)
    pilots.set_traffic = lambda *args: None
    engine.advance(engine.time_s + 1)
    assert pilots.calls == []


@pytest.mark.parametrize('native_count,chunk', [(4, 1), (7, 1), (8, 2)])
def test_ground_external_and_non_submitted_aircraft_do_not_dilute_native_pool_chunks(monkeypatch, native_count, chunk):
    native_ids = [f'n{i}' for i in range(native_count)]
    pilots = PilotsInChunks(4)
    engine, committed, failed = fleet_of(monkeypatch, {
        **dict.fromkeys(native_ids, 'native'), **{f'g{i}': 'ground' for i in range(3)}, **{f'e{i}': 'external' for i in range(2)},
        'unassigned': 'no_route', 'failed': 'failed'}, pilots)

    engine._step_observations(1.0, .2)

    assert [[request[0] for request in call] for call in pilots.calls] == \
        [native_ids[i:i + chunk] for i in range(0, native_count, chunk)]
    assert committed == native_ids and not failed, 'answers still commit in fleet order'


def test_recorder_writes_on_its_own_thread_in_order_and_counts_at_once(tmp_path, monkeypatch):
    from data.simulation import proximity_records
    order = []
    monkeypatch.setattr(proximity_records.ProximityRecords, 'observe', lambda self, moment, states: order.append(('observe', moment, [s['aircraft_id'] for s in states], threading.current_thread().name)))
    monkeypatch.setattr(proximity_records.ProximityRecords, 'event', lambda self, event: order.append(('event', event['kind'], threading.current_thread().name)))
    others = set(threading.enumerate())  # sessions of earlier tests may still have their own
    recorder = ScenarioRecorder(tmp_path, 'day-1', workspace=tmp_path)
    state = lambda name, flight='F1': {'aircraft_id': name, 'flight_id': flight, 'phase': 'cruise', 'latitude_deg': 37.5, 'longitude_deg': 127.0,
                                       'altitude_m': 300.0, 'heading_deg': 90.0, 'speed_mps': 40.0, 'holding': False, 'battery_pct': 80.0}
    recorder.track(1.0, [state('A1'), state('A2', flight=None)])
    event = {'kind': 'takeoff', 'flight_id': 'F1', 'time_s': 1.0}
    recorder.event(event)
    event['kind'] = 'edited after the fact'
    recorder.track(2.0, [state('A1')])
    recorder.diagnostic({'diagnostic_sequence': 1, 'note': 'x'})
    assert recorder.rows == 2 and recorder.events == 1, 'counted when asked, not when written'
    recorder._wait()  # the files are flushed as well
    assert [entry[:2] for entry in order] == [('observe', 1.0), ('event', 'takeoff'), ('observe', 2.0)]
    assert {entry[-1] for entry in order} == {'scenario-recorder'}, 'never on the caller'
    tracks = [json.loads(line) for line in (tmp_path / 'day-1' / 'tracks.jsonl').read_text(encoding='utf-8').splitlines()]
    assert [(r['t'], r['aircraft_id']) for r in tracks] == [(1.0, 'A1'), (2.0, 'A1')], 'flying rows only, in order'
    events = [json.loads(line) for line in (tmp_path / 'day-1' / 'events.jsonl').read_text(encoding='utf-8').splitlines()]
    assert events == [{'kind': 'takeoff', 'flight_id': 'F1', 'time_s': 1.0}], 'written as it was asked'
    assert json.loads((tmp_path / 'day-1' / 'diagnostics.jsonl').read_text(encoding='utf-8')) == {'diagnostic_sequence': 1, 'note': 'x'}
    # A record that cannot be encoded is logged and skipped; the next one still lands.
    recorder.diagnostic({'bad': object()})
    recorder.diagnostic({'diagnostic_sequence': 2})
    recorder._wait()
    lines = (tmp_path / 'day-1' / 'diagnostics.jsonl').read_text(encoding='utf-8').splitlines()
    assert [json.loads(line)['diagnostic_sequence'] for line in lines] == [1, 2]
    assert 'scenario-recorder' in [thread.name for thread in set(threading.enumerate())-others]
    recorder.close()
    assert 'scenario-recorder' not in [thread.name for thread in set(threading.enumerate())-others]
