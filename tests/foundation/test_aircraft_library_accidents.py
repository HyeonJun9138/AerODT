"""A compiled aircraft model that breaks down ends one flight, never the program, and says what it always said (the words of ctypes)."""
import ctypes as C
import faulthandler
import sys

import pytest

from communication.python.native_pilot import NativePilotLibrary
from engine.simulation.mission_phases import Phase, Route
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots

pytestmark = pytest.mark.skipif(sys.platform != 'win32', reason='structured exceptions of Windows')
WAY = [(0, 0, -20, 2, 0, 3), (900, 0, -20, 30, 1, 10)]
# Every accident ctypes has words for, some it has none for, and a C++ exception. Not the breakpoint: that belongs to the debugger.
CODES = (0x80000002, 0x80000004, 0xC000008C, 0xC000008D, 0xC000008E, 0xC000008F, 0xC0000090, 0xC0000091, 0xC0000092, 0xC0000093, 0xC0000094,
         0xC0000095, 0xC0000096, 0xC0000025, 0xC000001D, 0xC00000FD, 0xC0000374, 0xE06D7363, 5)


@pytest.fixture(autouse=True)
def quiet():
    """pytest would print every accident, also those that somebody takes care of."""
    was = faulthandler.is_enabled()
    faulthandler.disable()
    yield
    if was:
        faulthandler.enable()


def address(function):
    return C.cast(function, C.c_void_p).value


def library(flight=8, **functions):
    """A model whose flights are this number, with these functions in the place of those that work."""
    kept = dict(error=C.CFUNCTYPE(C.c_void_p)(lambda: None), create=C.CFUNCTYPE(C.c_void_p, C.c_void_p, C.c_int, C.c_double, C.c_double)(lambda *given: flight),
                destroy=C.CFUNCTYPE(None, C.c_void_p)(lambda given: None), step=C.CFUNCTYPE(C.c_int, C.c_void_p, C.c_double, C.c_void_p, C.c_void_p)(lambda *given: 0))
    made = NativePilotLibrary.from_functions(1, {**{name: address(function) for name, function in kept.items()}, **functions})
    library.kept.append(kept)  # nobody else holds them
    return made


library.kept = []


def words(call, *given):
    with pytest.raises(OSError) as error:
        call(*given)
    return str(error.value)


def test_reading_and_writing_where_there_is_nothing():
    strlen, time_to = C.cdll.msvcrt.strlen, C.cdll.msvcrt._time64  # not memset: where that begins depends on the processor
    flight = library(step=address(strlen), control_surfaces=address(time_to)).create(WAY, 0., 0.)
    assert words(flight.advance, .2) == words(strlen, C.c_void_p(8)) == 'exception: access violation reading 0x0000000000000008'
    assert words(flight.control_surfaces) == words(time_to, C.c_void_p(8)) == 'exception: access violation writing 0x0000000000000008'
    assert flight.handle == 8  # the caller decides what becomes of the flight
    flight.close()
    assert flight.handle is None


@pytest.mark.parametrize('code', CODES)
def test_the_words_for_every_accident(code):
    accident = C.windll.kernel32.RaiseException
    accident.argtypes, accident.restype = [C.c_ulong, C.c_ulong, C.c_ulong, C.c_void_p], None
    flight = library(code, step=address(accident)).create(WAY, 0., 0.)
    assert words(flight.advance, .2) == words(accident, code, 0, 0, None)


def test_a_model_that_cannot_even_end_a_flight():
    model = library(destroy=address(C.cdll.msvcrt.strlen))
    flight = model.create(WAY, 0., 0.)
    for _ in range(2):  # it is still there
        assert words(flight.close) == 'exception: access violation reading 0x0000000000000008'
    del flight


def test_the_others_fly_on():
    broken, well = library(step=address(C.cdll.msvcrt.strlen)), library()

    class Models:
        def for_model(self, identifier):
            return broken if identifier == 'front_tilt1600' else well

    pilots = ScenarioPilots(Models(), workers=3)
    try:
        for name, model in (('a', 'quad_tilt1600'), ('b', 'front_tilt1600'), ('c', 'quad_tilt1600')):
            pilots.start(name, Route('stand', [Phase('takeoff', '', [(37.5, 127., 20.), (37.5, 127., 60.)], 20., 2.)], {}, {}, model), 0.)
        for _ in range(3):
            answers = pilots.submit_many([(name, .2, None) for name in 'abc'])
            assert answers[0].result()['done'] is answers[2].result()['done'] is False
            with pytest.raises(RuntimeError, match='access violation reading 0x0000000000000008'):
                answers[1].result()
    finally:
        pilots.close()
