"""What the program's tests do to an engine, done to a small one: stand-ins, tables of plain values, functions put on its parts."""
import copy
import weakref
from types import SimpleNamespace

import pytest

from foundation.native import load
from foundation.replaceable import ReplaceableMethods

native = load('engine_parts_checks')


class Engine(ReplaceableMethods, native.Engine):
    def __init__(self, *args):
        super().__init__(*args)
        self._use_methods_of_class()


class Terminal(ReplaceableMethods, native.Terminal):
    pass


def test_a_loose_object_becomes_the_real_thing():
    engine = Engine()
    engine._capacity = lambda *args: SimpleNamespace(granted=False, reason='이륙 FATO 보호 대기')     # test_fato_assignment.py
    assert engine.ask_capacity() is False
    aircraft = engine.aircraft
    aircraft.clearance = SimpleNamespace(sequence=2, approach_started_s=None)                          # test_arrival_deadlock.py
    assert aircraft.clearance.sequence == 2 and aircraft.clearance.flight_id == ''
    assert native.altitude_of(SimpleNamespace(aircraft_id='LEAD', altitude=241, clearance=SimpleNamespace(sequence=1))) == 241.
    for unusable in (SimpleNamespace(aircraft_id='LEAD', wings=2), object()):
        with pytest.raises(TypeError):
            native.altitude_of(unusable)


def test_tables_of_plain_values_and_tables_in_tables_are_live():
    engine = Engine()
    engine.reserved[('VP2', 'G1')] = 'OTHER'                                                            # test_arrival_allocation.py
    engine._holds['VP2'] = {}                                                                           # test_arrival_deadlock.py
    engine._holds['VP2']['3'] = {'state': 'holding'}
    engine._holds.setdefault('VP3', {})['A1'] = {'state': 'x'}                                          # test_scenario_engine.py
    route = native.Route('R')
    engine._assigned_plans['F1'] = ({'owner': 'F1'}, route)                                             # test_manual_admission.py
    engine._corridors['VP2'] = {0.0}                                                                    # test_closer_holding.py
    assert engine.tables() == 'VP2/G1=OTHER;VP2:3:holding;VP3:A1:x;F1->R;VP2 1;'
    assert engine.reserved == {('VP2', 'G1'): 'OTHER'} and engine.reserved.get(('VP2', 'G9')) is None
    assert engine._assigned_plans['F1'][1] is route and engine._corridors.get('VP2') == {0}
    held = engine._holds['VP2']['3']
    assert held is engine._holds['VP2']['3']
    held['state'] = 'returning'
    assert engine._holds == {'VP2': {'3': {'state': 'returning'}}, 'VP3': {'A1': {'state': 'x'}}}
    before = copy.deepcopy(engine.reserved)
    assert engine.reserved.pop(('VP2', 'G1')) == 'OTHER' and not engine.reserved and before == {('VP2', 'G1'): 'OTHER'}
    engine._holds['VP2'].clear()
    engine.reserved = {('A', 'B'): 'C'}
    del engine._holds['VP3']
    assert engine.tables() == 'A/B=C;F1->R;VP2 1;'


def test_a_table_of_plain_values_makes_the_errors_of_a_dict():
    engine = Engine()
    with pytest.raises(KeyError) as missing:
        engine.reserved[('VP2', 'G1')]
    assert missing.value.args == (('VP2', 'G1'),)
    with pytest.raises(KeyError):
        del engine.reserved[('VP2', 'G1')]
    with pytest.raises(TypeError, match="'far'"):
        engine._corridors['VP2'] = {'far'}
    assert 7 not in engine.reserved and engine.reserved.get(7, 'nobody') == 'nobody' and len(engine._corridors) == 0


def test_a_function_on_a_part_the_engine_was_given():
    terminal = Terminal()
    engine = Engine(terminal)
    original = engine._terminal.blockers
    assert engine._terminal is terminal and engine.ask_blockers() == ['NATIVE F1']
    engine._terminal.blockers = lambda *args: original(*args) + ['MORE']                                # test_final_arrival_authority.py
    assert engine.ask_blockers() == ['NATIVE F1', 'MORE']


def test_a_map_is_an_object_of_its_own():
    engine = Engine()
    path = ['fato:VP1:F1', 'WP1', 'fato:VP2:F2']
    engine._supplied_routes[tuple(path)] = {'points': [(37.5, 127., 300.)]}                             # test_arrival_allocation.py
    assert engine._supplied_routes.get(tuple(path))['points'] == [[37.5, 127., 300.]] and list(engine._supplied_routes) == [tuple(path)]
    kept, gone = engine._supplied_routes, weakref.ref(engine)
    engine._supplied_routes = {}
    assert not engine._supplied_routes and list(kept) == [tuple(path)]
    last = engine._supplied_routes
    del engine
    assert gone() is None and len(last) == 0 and len(kept) == 1


def test_a_function_of_a_test_is_told_from_a_method_that_has_not_moved():
    class HalfMoved(Engine):
        def _at_final_gate(self, aircraft):
            return False
    engine = HalfMoved()
    assert engine.ask_gate() is False and not engine.has_gate_of_its_own()
    engine._at_final_gate = lambda aircraft: True
    assert engine.ask_gate() is True and engine.has_gate_of_its_own()
    del engine._at_final_gate
    assert engine.ask_gate() is False and not engine.has_gate_of_its_own()
