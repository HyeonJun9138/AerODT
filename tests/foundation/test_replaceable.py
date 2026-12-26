"""Methods of a C++ object replaced from Python: by a subclass, or on one object by a test."""
import gc
import sys
import threading
import weakref

import pytest

from foundation.native import load
from foundation.replaceable import ReplaceableMethods

native = load('record_view_checks')


class Plain(ReplaceableMethods, native.SampleEngine):
    pass


class WithMethodsOfItsOwn(ReplaceableMethods, native.SampleEngine):
    def __init__(self):
        super().__init__()
        self.asked = []
        self._use_methods_of_class()

    def _remaining(self, name):
        self.asked.append(name)
        return 1.

    @staticmethod
    def _visit(record):
        record['distance_m'] += 10.


def test_the_native_methods_stand_when_nothing_is_replaced():
    engine = Plain()
    assert not engine._replaced() and engine.count_clear(['a', 'bbbb', 'cc'], 3.) == 2


def test_a_function_set_on_one_object_reaches_the_native_callers_and_can_be_taken_back(monkeypatch):
    engine, other = Plain(), Plain()
    monkeypatch.setattr(engine, '_remaining', lambda name: 0.)
    assert engine.count_clear(['a', 'bbbb', 'cc'], 3.) == 3 and other.count_clear(['a', 'bbbb', 'cc'], 3.) == 2
    assert engine._remaining('abc') == 0. and engine._replaced()
    engine._clear = lambda name, limit: name == 'a' and limit == 3.
    assert engine.count_clear(['a', 'bbbb', 'cc'], 3.) == 1
    del engine._clear
    assert engine.count_clear(['a', 'bbbb', 'cc'], 3.) == 3
    monkeypatch.undo()
    assert engine.count_clear(['a', 'bbbb', 'cc'], 3.) == 2 and not engine._replaced()


def test_methods_a_subclass_still_has_in_python_are_called_from_native_code():
    engine = WithMethodsOfItsOwn()
    assert engine.count_clear(['a', 'bbbb'], 3.) == 2 and engine.asked == ['a', 'bbbb']
    record = native.SampleRecord(owner='A')
    engine.visit_twice(record)
    assert record['distance_m'] == 20.
    engine._remaining = lambda name: 9.
    assert engine.count_clear(['a', 'bbbb'], 3.) == 0
    del engine._remaining
    assert engine.count_clear(['a', 'bbbb'], 3.) == 2


def test_an_object_with_replaced_methods_still_goes_away():
    engine = WithMethodsOfItsOwn()
    gone = weakref.ref(engine)
    del engine
    gc.collect()
    assert gone() is None


def test_an_error_in_a_replacement_comes_back_as_it_is():
    engine = Plain()

    class Lost(Exception):
        pass

    def fail(name):
        raise Lost(name)
    engine._remaining = fail
    try:
        engine.count_clear(['a'], 3.)
    except Lost as problem:
        assert problem.args == ('a',)
    else:
        raise AssertionError('the error was lost')


def dies(make):
    """Whether what `make` gives is freed when its last name goes, and whether the garbage collector frees it."""
    gc.collect()
    gc.disable()
    try:
        engine, *others = make()
        gone = weakref.ref(engine)
        del engine, others
        at_once = gone() is None
    finally:
        gc.enable()
    gc.collect()
    return at_once, gone() is None


class Seat:
    def __init__(self, engine=None):
        self.engine = engine

    def advance(self, record, seconds):
        return seconds


def fleet(engine, *names):
    for name in names:
        engine.aircraft[name] = {'owner': name, 'distance_m': 2.}
    return engine


def test_an_engine_goes_away_whatever_python_put_into_it():
    def with_seat():
        engine = Plain()
        engine.pilots = Seat()
        return engine, engine.pilots

    def seat_knows_the_engine():
        engine = Plain()
        engine.pilots = Seat(engine)
        return engine, engine.pilots

    def seat_has_a_proxy():
        engine = Plain()
        engine.pilots = Seat(weakref.proxy(engine))
        return engine, engine.pilots

    def function_knows_the_engine():
        engine = Plain()
        engine._remaining = lambda name: float(len(engine.problems))
        return (engine,)

    def method_of_its_own():
        engine = Plain()
        engine._remaining = engine._clear
        return (engine,)

    def keeps_its_own_table():
        engine = fleet(Plain(), 'A')
        engine.kept, engine.pilots = engine.aircraft, Seat(engine.aircraft)
        return (engine,)
    assert dies(with_seat) == (True, True) and dies(seat_has_a_proxy) == (True, True) and dies(keeps_its_own_table) == (True, True)
    assert dies(seat_knows_the_engine) == (False, True)
    assert dies(function_knows_the_engine) == (False, True)
    assert dies(method_of_its_own) == (False, True)


def test_a_replacement_can_ask_the_original():
    engine = Plain()
    asked = []
    original = engine._remaining
    engine._remaining = lambda name: asked.append(name) or original(name) + 1.
    assert engine.count_clear(['a', 'bbbb', 'cc'], 3.) == 1 and asked == ['a', 'bbbb', 'cc']
    clear = engine._clear
    engine._clear = lambda name, limit: clear(name, limit)      # the original calls _remaining, which is still replaced
    assert engine.count_clear(['a', 'bbbb', 'cc'], 3.) == 1 and len(asked) == 6
    engine._remaining, engine._clear = original, clear          # put back by hand, as some tests do
    assert engine.count_clear(['a', 'bbbb', 'cc'], 3.) == 2 and len(asked) == 6 and not engine._replaced()


def test_a_function_put_there_while_the_original_runs_is_used_at_once():
    class Late(ReplaceableMethods, native.SampleEngine):
        def __init__(self):
            super().__init__()
            self._use_methods_of_class()

        def _clear(self, name, limit):
            self._remaining = lambda name: 100.      # from inside a call that C++ made
            return native.SampleEngine._clear(self, name, limit)
    assert Late().count_clear(['a', 'b'], 3.) == 0


def test_a_function_on_a_method_that_cpp_would_not_ask_is_refused():
    engine = Plain()
    with pytest.raises(AttributeError, match='DefineReplaceable'):
        engine.count_clear = lambda names, limit: 0          # bound with .def: only Python callers would see the function
    assert engine.count_clear(['a', 'bbbb'], 3.) == 1


def test_a_method_replaced_on_the_class_before_the_engine_is_made(monkeypatch):
    class Engine(ReplaceableMethods, native.SampleEngine):
        def __init__(self):
            super().__init__()
            self._use_methods_of_class()
    made_before, real = Engine(), Engine._remaining
    monkeypatch.setattr(Engine, '_remaining', lambda self, name: real(self, name) + 1.)
    assert Engine().count_clear(['a', 'bbbb', 'cc'], 3.) == 1
    assert made_before.count_clear(['a', 'bbbb', 'cc'], 3.) == 2, 'an engine that exists does not look at its class again'
    monkeypatch.undo()
    assert Engine().count_clear(['a', 'bbbb', 'cc'], 3.) == 2


def test_a_method_of_the_class_that_cpp_would_not_ask_is_refused(monkeypatch):
    monkeypatch.setattr(WithMethodsOfItsOwn, 'count_clear', native.SampleEngine.count_clear, raising=False)
    WithMethodsOfItsOwn()                                    # the method itself, put back by hand
    monkeypatch.setattr(WithMethodsOfItsOwn, 'count_clear', lambda self, names, limit: 0, raising=False)
    with pytest.raises(AttributeError, match='DefineReplaceable'):
        WithMethodsOfItsOwn()
    monkeypatch.undo()

    class Derived(WithMethodsOfItsOwn):
        def count_clear(self, names, limit):
            return 0
    with pytest.raises(AttributeError, match='Derived.count_clear'):
        Derived()


def test_taking_one_replacement_back_leaves_the_others():
    engine = WithMethodsOfItsOwn()
    engine._remaining = lambda name: 9.
    engine._clear = lambda name, limit: True
    del engine._clear
    assert engine.count_clear(['a', 'bbbb'], 3.) == 0 and engine.asked == []
    engine._visit = lambda record: record.update(distance_m=-1.)
    del engine._remaining
    record = native.SampleRecord(owner='A')
    engine.visit_twice(record)
    assert record['distance_m'] == -1. and engine.count_clear(['bbbb'], 3.) == 1 and engine.asked == ['bbbb']


def test_a_replacement_gets_the_object_itself_and_not_a_copy():
    engine = fleet(Plain(), 'A', 'B')
    seen = []
    engine._audit = lambda record: seen.append(id(record)) or record.update(slot='by hand')
    engine.audit_all()
    assert [r['slot'] for r in engine.aircraft.values()] == ['by hand', 'by hand']
    row = engine.aircraft['A']
    seen.clear()
    engine.audit_all()
    assert seen[0] == id(row)


def test_what_a_replacement_answers_is_taken_as_python_would():
    engine = Plain()
    for answer in ([], '', 0, None, False, [1], 'no', 2, True):
        engine._clear = lambda name, limit, answer=answer: answer
        assert engine.count_clear(['a'], 3.) == bool(answer)
    del engine._clear
    engine._fresh = lambda name: {'owner': name, 'distance_m': 7.}
    assert engine._fresh('A') == {'owner': 'A', 'distance_m': 7.}
    assert engine.ask_on_another_thread('A') == 7.
    engine._remaining = lambda name: 'far'
    with pytest.raises(TypeError, match="_remaining answered 'far', which is not a double"):
        engine.count_clear(['a'], 3.)


def test_the_engine_survives_the_errors_it_names_and_no_other():
    class Failing(Seat):
        error = None

        def advance(self, record, seconds):
            raise self.error
    engine = fleet(Plain(), 'A')
    engine.pilots = seat = Failing()
    for error in (RuntimeError('lost'), ValueError('shape'), OSError('file'), FileNotFoundError('gone')):
        seat.error = error
        engine.fly()
    assert engine.problems == ['A: lost', 'A: shape', 'A: file', 'A: gone']
    for error in (KeyError('port'), AssertionError('the test failed'), KeyboardInterrupt(), TypeError('t'), StopIteration()):
        seat.error = error
        with pytest.raises(type(error)) as caught:
            engine.fly()
        assert caught.value is error
    assert len(engine.problems) == 4
    engine._remaining = lambda name: (_ for _ in ()).throw(ValueError('from a method'))
    engine.pilots = Seat()
    engine.fly()
    assert engine.problems[-1] == 'A: from a method'
    with pytest.raises(ValueError, match='from a method') as caught:      # where nobody survives it, it is the same exception
        engine.count_clear(['a'], 3.)
    assert caught.traceback[-1].name == '<genexpr>' or 'throw' in str(caught.traceback[-1].statement)


def test_a_kept_error_of_python_comes_out_as_often_as_it_is_asked_for():
    error = ValueError('from a pilot')

    def fail():
        raise error
    ask = native.keep_error(fail)
    depths = []
    for _ in range(3):
        with pytest.raises(ValueError) as caught:
            ask()
        assert caught.value is error and caught.traceback[-1].name == 'fail' and error.__context__ is None
        depths.append(len(caught.traceback))
    assert len(set(depths)) == 1, 'the traceback does not grow with every question'


def test_the_programs_own_seat_fails_the_same_way():
    engine = fleet(Plain(), 'A', 'lost')
    assert engine.fly(1, 1.) == 2. + 1. and engine.problems == ['lost: no pilot for lost']


def test_a_seat_stays_the_object_python_gave():
    class Slower(native.NativeSeat):
        def advance(self, record, seconds):
            return -1.
    engine = fleet(Plain(), 'A')
    engine.pilots = Slower()
    engine.pilots.name = 'mine'
    gc.collect()
    assert engine.fly() == 0. and engine.pilots.name == 'mine' and type(engine.pilots) is Slower
    engine.pilots = None
    assert engine.pilots is None and engine.fly() == 3.


def test_an_engine_without_a_constructor_call_of_its_class():
    class Engine(ReplaceableMethods, native.SampleEngine):
        def __init__(self, schedule):
            raise AssertionError('not for bare engines')

        def _remaining(self, name):
            return self.wanted

        @classmethod
        def bare(cls, **fields):
            engine = cls.__new__(cls)
            native.SampleEngine.__init__(engine)
            engine._use_methods_of_class()
            for name, value in fields.items():
                setattr(engine, name, value)
            return engine
    engine = Engine.bare(wanted=1., _clear=lambda name, limit: limit == 3.)
    assert engine.count_clear(['a'], 3.) == 1 and engine._remaining('long') == 1. and type(engine) is Engine


def test_engines_fly_at_the_same_time_with_and_without_python_in_them():
    answers = {}

    def fly(name):
        engine = fleet(Plain(), *map(str, range(20)))
        if name % 2:
            engine.pilots = Seat()
            engine._remaining = lambda name: 1.
        answers[name] = engine.fly(200, .5)
    threads = [threading.Thread(target=fly, args=(n,)) for n in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(60)
    assert len(answers) == 6 and len(set(answers.values())) == 2


def test_the_collector_may_run_while_an_engine_flies():
    engine = fleet(Plain(), *map(str, range(50)))
    done = []
    thread = threading.Thread(target=lambda: done.append(engine.fly(20000, .1)))
    thread.start()
    while thread.is_alive():
        gc.collect()
    thread.join()
    assert done and engine.time_s == pytest.approx(2000.)


def test_a_function_may_be_put_on_and_taken_back_while_another_thread_flies(monkeypatch):
    engine, problems = fleet(Plain(), *map(str, range(20))), []

    def fly():
        try:
            engine.fly(4000, .1)
        except BaseException as problem:
            problems.append(problem)
    interval = sys.getswitchinterval()
    sys.setswitchinterval(1e-5)
    try:
        thread = threading.Thread(target=fly)
        thread.start()
        while thread.is_alive():
            engine._remaining = lambda name: 1.
            del engine._remaining                       # the call on its way finds nothing to call
            assert engine._remaining('abc') == 3.
        thread.join()
    finally:
        sys.setswitchinterval(interval)
    assert not problems and engine.time_s == pytest.approx(400.)


def test_a_name_that_nobody_knows_is_an_error():
    class Half(Plain):
        def __init__(self):
            super().__init__()
            self._memo = {}
            self._no_new_attributes()
    engine = Half()
    engine._memo, engine.time_s = None, 5.
    with pytest.raises(AttributeError, match="'Half' object has no attribute '_dispatch_memo'"):
        engine._dispatch_memo = None
    engine._remaining = lambda name: 1.
    assert engine.count_clear(['abcdef'], 3.) == 1
    del engine._remaining, engine._memo
    engine._memo = {}
    assert engine.count_clear(['abcdef'], 3.) == 0 and engine.time_s == 5.


@pytest.mark.parametrize('name', ('runtime_error', 'invalid_argument', 'domain_error', 'zero divisor', 'length_error', 'range_error',
                                  'logic_error', 'out_of_range', 'overflow_error', 'system_error', 'missing field', 'missing key', 'no value'))
def test_a_handler_in_cpp_and_one_in_python_survive_the_same_errors(name):
    survived = (RuntimeError, ValueError, OSError, KeyError)
    with pytest.raises(Exception) as caught:
        native.throw_error(name)
    kind = next((wanted.__name__ for wanted in survived if isinstance(caught.value, wanted)), 'other')
    assert native.kind_of_error(name) == kind


def test_a_part_that_cpp_makes_is_an_object_of_its_python_class():
    class Claims(ReplaceableMethods, native.SampleClaims):
        pass

    class WithClaims(Plain):
        claims_class = Claims
    with pytest.raises(AttributeError):
        native.SampleClaims(2).blockers = lambda name: 7        # the bare C++ type takes no function
    engine = WithClaims()
    engine.reset()
    assert type(engine.claims) is Claims and engine.claims is engine.claims and engine.blocked('abcde') == 3
    engine.claims.blockers = lambda name, original=engine.claims.blockers: original(name) + 100
    gc.collect()                                                # nobody but the engine holds the object now
    assert engine.blocked('abcde') == engine.claims.blockers('abcde') == 103
    engine.reset()
    assert engine.blocked('abcde') == 3
    engine.claims.blockers = lambda name, owner=engine: owner.time_s
    gone = weakref.ref(engine)
    del engine
    gc.collect()
    assert gone() is None
