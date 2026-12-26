"""The live tables of waiting bays and terminal claims: what Python keeps of them, and what it may not put into them."""
import gc
import weakref

import pytest

from engine.simulation import mission_phases
from engine.simulation.holding_queue import HoldingQueue
from engine.simulation.terminal_reservations import TerminalReservations

BAY, ENTRY = (37.5200, 127.0000, 150.), (37.5300, 127.0000, 150.)
FLIGHT = dict(flight_id='A', origin='VP001', destination='VP002', departure_fato='F1', arrival_fato='F1')


def climb(north):
    points = [(37.5200 + north, 127.0000, 0.), (37.5210 + north, 127.0000, 300.)]
    return mission_phases.Route(('climb', north), [mission_phases.Phase('climb', 'climb', points, 60.)], {}, {})


def test_a_table_outlives_its_queue_and_a_reservation_its_release():
    queue = HoldingQueue()
    held = queue.reserve('A', 'VP001', [('Q1', BAY)], ENTRY, 10., 120., 45., lambda point: True)
    table = queue.reservations
    assert table is queue.reservations and table['A'] is held
    assert queue.release('A') is held and 'A' not in table and held['slot'] == 'Q1'
    queue.reservations['B'] = dict(held, owner='B')
    del queue
    gc.collect()
    assert table['B']['target'] == BAY


def test_none_is_no_reservation_and_no_claim():
    queue, book = HoldingQueue(), TerminalReservations(120., 45.)
    with pytest.raises(TypeError):
        queue.reservations['A'] = None
    with pytest.raises(TypeError):
        book.claims[('A', 'departure')] = None
    assert not queue.reservations and not book.claims


def test_a_claim_without_a_route_is_an_error_for_whoever_would_cross_it():
    book = TerminalReservations(120., 45.)
    book.claims[('B', 'departure')] = dict(vertiport='VP001', fato='F2')
    with pytest.raises(KeyError, match='route'):
        book.blockers(FLIGHT, climb(0.), 'departure')
    del book.claims[('B', 'departure')]
    assert book.blockers(FLIGHT, climb(0.), 'departure') == []


@pytest.mark.parametrize('make, name', [(HoldingQueue, 'transfer_clear'), (lambda: TerminalReservations(120., 45.), 'blockers'),
                                        (lambda: TerminalReservations(120., 45.), 'acquire')])
def test_a_function_in_place_of_a_method_does_not_keep_its_owner_for_ever(make, name):
    owner = make()
    original = getattr(owner, name)
    setattr(owner, name, lambda *arguments: original(*arguments))  # knows its owner, who knows it
    gone = weakref.ref(owner)
    del owner, original
    gc.collect()
    assert gone() is None


def test_a_name_that_is_no_longer_there_is_an_error():
    # A memo of the Python classes: setting it must not look as if it had done something.
    with pytest.raises(AttributeError):
        HoldingQueue().sites = {}
    with pytest.raises(AttributeError):
        TerminalReservations(120., 45.)._geometry = {}
