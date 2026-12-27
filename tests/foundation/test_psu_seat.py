"""C++ asks the traffic manager through its seat (psu_seat.hpp) and gets the permits Python sees, also while a function of a
test stands in the place of one of its methods."""
import gc
import json
import random
from types import MappingProxyType, SimpleNamespace
import weakref

import pytest

from engine.simulation.psu_sequencing import Clearance, PsuSequencer
from foundation.native import load

native = load('psu_seat_checks')


@pytest.fixture
def psu():
    return PsuSequencer(stands=lambda port: ['G1', 'G2'])


def test_a_permit_is_the_same_object_on_both_sides(psu):
    caller = native.PsuCaller(psu)
    asked = caller.request_arrival('K1', 'VP1', 'F1', 'G1', 100., 0.)
    assert asked is psu.clearance('K1') is caller.clearance('K1', 'arrival') is psu._clearances['K1', 'arrival']
    asked.stand = 'G2'
    assert caller.clearance('K1', 'arrival').stand == 'G2'
    leaves = psu.request_departure(flight_id='K2', vertiport='VP1', fato='F1', earliest_s=100., now_s=0.)
    assert caller.clearance('K2', 'departure') is leaves and leaves.cleared_s == 190.  # behind the landing
    assert caller.clearance('K2', 'arrival') is None
    caller.take_stand('VP1', 'G1', 'A1')
    assert psu._stands.occupant('VP1', 'G1') == caller.occupant('VP1', 'G1') == 'A1'


def test_cpp_waits_in_the_queue_python_has_put_there(psu):
    caller = native.PsuCaller(psu)
    assert caller.bays() == 0
    psu.waiting.reservations['K1'] = dict(owner='K1', port='VP1', state='holding')
    assert caller.bays() == 1
    psu.waiting = type(psu.waiting)()
    assert caller.bays() == 0


def test_a_new_table_of_permits_takes_the_place_of_the_old_one(psu):
    caller = native.PsuCaller(psu)
    permit, kept = caller.request_arrival('K1', 'VP1', 'F1', 'G1', 100., 0.), psu._clearances
    psu._clearances = {}
    assert caller.clearance('K1', 'arrival') is None and kept['K1', 'arrival'] is permit
    psu._clearances['K1', 'arrival'] = permit
    assert caller.clearance('K1', 'arrival') is permit and psu._clearances is not kept


def test_a_stand_in_becomes_a_permit(psu):
    """Tests put a SimpleNamespace in the place of a permit: what it says counts, the rest keeps its default."""
    psu._clearances = {('F1', 'arrival'): SimpleNamespace(flight_id='F1', kind='arrival', state='holding', sequence=3)}
    permit = psu.clearance('F1')
    assert (permit.sequence, permit.holding, permit.approach_started_s) == (3, True, None)
    with pytest.raises(AttributeError):
        Clearance(SimpleNamespace(number=3))


def test_the_rows_of_the_engine_may_be_any_mapping():
    row = dict(eta_s=160., remaining_s=150., pad_available_s=170., approach_ready=True)
    answers = []
    for face in (dict, MappingProxyType):
        psu = PsuSequencer()
        permit = psu.request_arrival(flight_id='K1', vertiport='VP1', fato='F1', stand='G1', earliest_s=100., now_s=0.)
        psu.refresh_arrivals(face({'K1': face(row)}), 10.)
        answers.append(permit.as_dict())
    assert answers[0] == answers[1] and answers[0]['eta_s'] == 160.


def test_a_replaced_stand_method_is_reached_and_may_ask_the_original(psu):
    caller, told, original = native.PsuCaller(psu), [], psu.leave_stand

    def note(port, stand, aircraft_id=None):
        told.append((port, stand, aircraft_id))
        original(port, stand, aircraft_id)

    psu.take_stand('VP1', 'G1', 'A1')
    psu.leave_stand = note
    caller.leave_stand('VP1', 'G1', 'A1')
    caller.leave_stand('VP1', 'G2', None)
    assert told == [('VP1', 'G1', 'A1'), ('VP1', 'G2', None)] and psu._stands.occupant('VP1', 'G1') is None
    del psu.leave_stand
    caller.leave_stand('VP1', 'G1', 'A1')
    assert len(told) == 2


def test_a_replaced_refresh_gets_the_rows_the_engine_used_to_hand_over(psu, monkeypatch):
    caller, told, original = native.PsuCaller(psu), [], psu.refresh_arrivals
    permit = caller.request_arrival('K1', 'VP1', 'F1', 'G1', 100., 0.)

    def note(observations, now, **options):
        told.append((observations, now, options))
        original(observations, now, **options)

    monkeypatch.setattr(psu, 'refresh_arrivals', note)
    caller.refresh_arrivals({'K1': (160., 150.)}, 10., 30.)
    assert told == [({'K1': dict(eta_s=160., remaining_s=150., approach_ready=True, approach_wait_reason='', holding=False, manual=False,
                                 hold_soc_pct_per_s=.05)}, 10., dict(buffer_s=30.))]
    assert permit.eta_s == 160. and permit.prediction_s == 10.
    monkeypatch.undo()
    caller.refresh_arrivals({'K1': (170., 150.)}, 20., 30.)
    assert len(told) == 1 and permit.eta_s == 170.


def situation(rng):
    count = rng.randrange(1, 7)
    pad = lambda: (rng.choice(('VP1', 'VP2')), rng.choice(('F1', 'F2')))  # noqa: E731
    ways = [(*pad(), *pad(), rng.choice((0., 30., 45.5)), 60.*rng.randrange(3, 12), rng.randrange(1, 4), 5.*rng.randrange(0, 4),
             rng.random() < .3) for _ in range(count)]
    arrivals = [(f'A{index}', *pad(), 60.*rng.randrange(0, 15)) for index in range(rng.randrange(0, 5))]
    return (ways, 0., arrivals, {place for place in range(count) if rng.random() < .3},
            rng.choice(([], [15.*rng.randrange(0, 5) for _ in range(count)])))


def test_a_replaced_choice_of_a_departure_hands_back_the_same_plan(psu):
    caller, asked, original, rng = native.PsuCaller(psu), [], psu.select_departure_plan, random.Random(20261224)
    psu.pad('VP1', 'F1').hold(100., 90., 'X', 'arrival')

    def passed_on(available, now_s, arrival_forecasts, observe_blockers, *, entry_wait=None):
        asked.append(len(available))
        return original(available, now_s, arrival_forecasts, observe_blockers, entry_wait=entry_wait)

    situations = [situation(rng) for _ in range(200)]
    expected = [caller.select_departure_plan(*given) for given in situations]
    psu.select_departure_plan = passed_on
    answers = [caller.select_departure_plan(*given) for given in situations]
    assert asked == [len(given[0]) for given in situations] and len({answer[0] for answer in answers}) > 3
    for answer, direct in zip(answers, expected):  # the event log has the seconds to a tenth
        assert answer[0] == direct[0] and answer[1:] == pytest.approx(direct[1:], abs=.0501)
    psu.select_departure_plan = lambda available, *_, **__: (dict(available[0][0]), None, {})
    with pytest.raises(ValueError, match='none of those'):
        caller.select_departure_plan(*situations[0])


PATHS = (120.5, 12., 'takeoff', 'descent')


def crossing(rng, now, place):
    """One arrival twice: as C++ has it, and as the row the engine in Python hands over."""
    permit = Clearance(flight_id=f'K{place+2}', vertiport=rng.choice(('VP001', 'VP001', 'VP002')), fato=rng.choice(('F1', 'F2')),
                       kind='arrival', state=rng.choice(('granted', 'holding', 'holding', 'refused')),
                       stand=rng.choice(('G1', 'G1', 'G1', None)), approach_s=rng.choice((now-20., now-20., now+.5, now+9., None)),
                       approach_started_s=rng.choice((None, None, now-5.)), released_s=rng.choice((None,)*7 + (now,)))
    paths = rng.choice((PATHS, PATHS, None))
    bay, action = rng.choice((None, None, 'holding', 'enroute')), rng.choice((None, 'yield', 'wait_clear', 'proceed'))
    airborne, failed, clear = rng.random() < .9, rng.random() < .1, rng.random() < .8
    held = rng.choice((0., 74.9, 90., 300.))
    window = rng.choice((None, None, None, (True, False, None, None), (False, False, None, None), (False, True, now+60., now+50.)))
    row = dict(flight_id=permit.flight_id, airborne=airborne, failed=failed, clearance_state=permit.state,
               clearance_released_s=permit.released_s, stand=permit.stand, approach_s=permit.approach_s,
               approach_started_s=permit.approach_started_s, hold_seconds=held, assignment=bay and dict(state=bay),
               queue_return_clear=clear, instruction_action=action, vertiport=permit.vertiport, fato=permit.fato,
               overlap=overlap_row(paths), departure_window=None)
    if window:
        row['departure_window'] = dict(fits=window[0], reason='arrival_window_too_short' if window[1] else 'departure_window_unproven')
        if window[1]:
            row['departure_window'].update(departure_clear_s=window[2], arrival_guard_s=window[3])
    return (permit, paths, airborne, failed, held, bay, clear, action in ('yield', 'wait_clear'), window), row


def overlap_row(paths):
    if paths is None:
        return dict(reason='terminal_geometry_missing')
    return dict(reason='terminal_paths_overlap', horizontal_m=paths[0], vertical_gap_m=paths[1], stages=paths[2:])


def test_what_is_in_the_way_reads_the_same_for_an_engine_in_cpp(psu):
    """The event log compares the text of these rows, so their members and the order of these count."""
    caller, rng, now, reasons = native.PsuCaller(psu), random.Random(20261225), 500., set()
    for _ in range(400):
        claims = [(rng.choice((PATHS, None)), 'K9', rng.choice(('arrival', 'departure')), 'VP001', rng.choice(('F2', None)))
                  for _ in range(rng.choice((0, 0, 1)))]
        occupied = [('VP001', pad, rng.choice(('K1', 'K5'))) for pad in ('F1', 'F2') if rng.random() < .2]
        pairs = [crossing(rng, now, place) for place in range(rng.randrange(4))]
        separated = rng.random() < .3
        rows = caller.departure_blockers(now, claims, occupied, ['F1', 'F2'], [given for given, _ in pairs], separated)
        expected = psu.departure_blockers(
            flight_id='K1', origin='VP001', fato='F1', now_s=now, adjacent_fatos=['F1', 'F2'],
            terminal_conflicts=[dict(overlap_row(paths), flight_id=flight, operation=kind, vertiport=port, fato=pad)
                                for paths, flight, kind, port, pad in claims],
            pad_occupants=[((port, pad), owner) for port, pad, owner in occupied],
            arrival_conflicts=[row for _, row in pairs], distinct_fatos_separated=separated)
        assert json.dumps(rows) == json.dumps(expected)
        reasons.update(row['reason'] for row in rows)
    assert len(reasons) == 6


def test_the_record_of_a_permit_is_its_dict(psu):
    for permit in (psu.request_arrival(flight_id='K1', vertiport='VP1', fato='F1', stand='G1', earliest_s=100., now_s=0.),
                   psu.request_departure(flight_id='K2', vertiport='VP1', fato='F1', earliest_s=100., now_s=0.)):
        assert json.dumps(native.PsuCaller.record_of(permit)) == json.dumps(permit.as_dict())
    psu.refresh_arrivals({'K1': dict(eta_s=160., remaining_s=150.)}, 10.)
    permit = psu.clearance('K1')
    permit.holding_assignment = dict(owner='K1', port='VP1', slot='R1', target=(37., 127., 90.), rejoin=(37., 127.1, 60.),
                                     state='holding', assigned_s=5., move_start=None, direct=True, via=(37., 127., 80.))
    permit.approach_mode, permit.landing_staging = 'initial', False
    assert json.dumps(native.PsuCaller.record_of(permit)) == json.dumps(permit.as_dict())


def test_the_method_of_a_derived_class_counts():
    class Careful(PsuSequencer):
        def leave_stand(self, vertiport, stand, flight_id=None):
            self.left = (vertiport, stand, flight_id)

        left = None

    psu = Careful()
    psu.take_stand('VP1', 'G1', 'A1')
    native.PsuCaller(psu).leave_stand('VP1', 'G1', 'A1')
    assert psu.left == ('VP1', 'G1', 'A1') and psu._stands.occupant('VP1', 'G1') == 'A1'


def test_an_error_of_a_python_function_comes_back_as_it_is():
    class Unknown(Exception):
        pass

    def stands(port):
        raise Unknown(port)

    psu = PsuSequencer(stands=stands)
    psu.take_stand('VP1', 'G1', 'A1')
    with pytest.raises(Unknown, match='VP1'):
        native.PsuCaller(psu).request_arrival('K1', 'VP1', 'F1', 'G1', 100., 0.)


def test_only_a_seat_fits():
    with pytest.raises((TypeError, RuntimeError)):
        native.PsuCaller(object())


def test_a_dropped_traffic_manager_is_freed():
    class Operators:  # knows who asks it, like an engine
        def __init__(self, owner):
            self.owner = owner

        def reset_observations(self, now_s=0.):
            pass

        def subscribe(self, listener):
            self.listener = listener

        def publish_all(self, now_s):
            pass

    psu = PsuSequencer(stands=lambda port: owner)
    owner = [psu]
    psu.attach_vertiports(Operators(psu))
    psu.leave_stand = lambda *given, **named: owner
    gone = weakref.ref(psu)
    del psu, owner
    gc.collect()
    assert gone() is None
