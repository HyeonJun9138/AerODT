"""C++ asks the ground control and the vertiport operators exactly as Python code did: the program's own ones directly, a class
derived from them or anybody's stand-in through its Python methods (communication/python/vertiport_seats.hpp)."""
import gc
import importlib.util
import itertools
from pathlib import Path
import random
from types import SimpleNamespace
import weakref

import pytest

from engine.contracts.ground_operations import GroundObservation, GroundRequest, GroundRouteProposal, MovementAuthority
from foundation.native import load
from solutions.aam.integrated_operations.mission.ground_control import VertiportGroundControl
from solutions.aam.integrated_operations.mission.vertiport_operator import VertiportOperators

native = load('vertiport_seat_checks')
PORTS = [{'id': 'VP1', 'layout': {'fatos': [{'id': 'F1'}], 'gates': [{'id': 'G1'}, {'id': 'G2'}], 'chargers': [{'id': 'C1'}]}}]
LAYOUT = {'nodes': [{'id': 'G1', 'position_m': [0., 0.]}, {'id': 'A', 'position_m': [10., 0.]}, {'id': 'F1', 'position_m': [20., 0.]}],
          'edges': [{'from': 'G1', 'to': 'A'}, {'from': 'A', 'to': 'F1', 'length_m': 10.}],
          'gates': [{'id': 'G1'}], 'fatos': [{'id': 'F1'}]}


class DerivedControl(VertiportGroundControl):
    """Does the same, but C++ cannot know that."""


class DerivedOperators(VertiportOperators):
    """Does the same, but C++ cannot know that."""


def cases_of(name):
    path = Path(__file__).resolve().parents[1] / 'native_parity/cases' / f'{name}.py'
    spec = importlib.util.spec_from_file_location(f'cases_of_{name}', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.captured = lambda *names: []
    return module


class Through:
    """The ground control with C++ in between. What is no part of the seat is asked directly."""

    def __init__(self, control):
        self.control, self.caller = control, native.GroundCaller(control)

    def __getattr__(self, name):
        return getattr(self.caller if hasattr(self.caller, name) and name != 'review_stamp' else self.control, name)


@pytest.mark.parametrize('kind', [VertiportGroundControl, DerivedControl])
def test_a_cpp_caller_gets_the_same_permissions_and_proposals(kind):
    cases = cases_of('ground_control')
    scenes = (case for case in cases.cases(random.Random(20261224), 0) if case[0] in ('deck', 'crossing'))
    for _, given in itertools.islice(scenes, 40):
        expected = cases.scene(VertiportGroundControl(), given, GroundObservation, GroundRequest)
        assert cases.scene(Through(kind()), given, GroundObservation, GroundRequest) == expected


COMMANDS = ('observe_occupancy', 'reserve', 'release_reservation', 'occupy_reserved')


def typed(name, arguments, more):
    """A command as C++ can give it: names are texts, only an occupant or whose reservation it is may be left open."""
    return (name in COMMANDS and all(isinstance(value, str) for value in arguments[:3] + arguments[4:])
            and arguments[1] in ('fato', 'stand', 'charger')
            and all(isinstance(value, str) or value is None and name not in ('reserve', 'occupy_reserved') for value in arguments[3:4])
            and isinstance(more.get('expected_revision', 0), int))


@pytest.mark.parametrize('kind', [VertiportOperators, DerivedOperators])
def test_a_cpp_caller_leaves_the_same_reports_and_refusals(kind):
    cases = cases_of('vertiport_operator')
    rng = random.Random(31)
    for _ in range(60):
        clock, commands = [100.], []
        while len(commands) < 25:
            command = cases.command(rng, PORTS, clock)
            if typed(*command):
                commands.append(command)
        answers = []
        for through in (False, True):
            heard, operators = [], (kind if through else VertiportOperators)(PORTS)
            asked = native.OperatorCaller(operators) if through else operators
            asked.subscribe(heard.append)
            asked.publish_all(90.)
            for name, arguments, more in commands:
                try:
                    getattr(asked, name)(*arguments, **more)
                except (ValueError, KeyError) as error:
                    heard.append((type(error), str(error)))
            asked.heartbeat(clock[0]+20.)
            asked.reset_observations(clock[0]+21.)
            answers.append([item if isinstance(item, tuple) else item.as_dict() for item in heard])
        assert answers[0] == answers[1] and len(answers[0]) > 5


def test_python_is_asked_as_soon_as_somebody_changed_a_method(monkeypatch):
    for made, name in ((VertiportGroundControl(), 'authorize'), (VertiportOperators(PORTS), 'reserve')):
        assert native.native_behind(made)
        setattr(made, name, lambda *a, **k: None)
        assert not native.native_behind(made)
        delattr(made, name)
        assert native.native_behind(made)
        with monkeypatch.context() as patch:
            patch.setattr(type(made), name, lambda self, *a, **k: None)
            assert not native.native_behind(made)
        assert native.native_behind(made)
        made.note = 'an attribute that is no method changes nothing'
        assert native.native_behind(made)
        bare = object.__new__(type(made))
        assert not native.native_behind(bare)
    assert not native.native_behind(DerivedControl()) and not native.native_behind(DerivedOperators(PORTS))
    assert not native.native_behind(SimpleNamespace(native_seat=VertiportGroundControl().native_seat))


def test_a_class_derived_from_the_cpp_class_is_asked_through_python():
    request = GroundRequest('A', 'FA', 'V', 'RA', ((0., 0.), (100., 0.)), 0., 0., 4., 7., 5.)

    class Strict(type(VertiportGroundControl().native_seat)):
        def authorize(self, requests, observations, now_s):
            return {item.aircraft_id: MovementAuthority(now_s, 0., 'held by the class', (), item.route_id) for item in requests}

    assert native.GroundCaller(Strict()).authorize([request], [], 12.)['A'].reason == 'held by the class'


def test_a_function_on_the_object_or_the_class_is_what_the_cpp_caller_reaches(monkeypatch):
    request = GroundRequest('A', 'FA', 'V', 'RA', ((0., 0.), (100., 0.)), 0., 0., 4., 7., 5.)
    control = VertiportGroundControl()
    control.authorize = lambda requests, observations, now_s: {
        item.aircraft_id: MovementAuthority(now_s, 0., 'held by the test', ('B', 'A'), item.route_id) for item in requests}
    answer = native.GroundCaller(control).authorize([request], [], 12.)['A']
    assert (answer.stop_distance_m, answer.reason, answer.blocked_by, answer.route_id) == (12., 'held by the test', ('B', 'A'), 'RA')
    heard = []
    monkeypatch.setattr(VertiportOperators, 'release_reservation', lambda self, *arguments, **more: heard.append((arguments, more)))
    native.OperatorCaller(VertiportOperators(PORTS)).release_reservation('VP1', 'stand', 'G1', 'FPL1')
    assert heard == [(('VP1', 'stand', 'G1', 'FPL1'), {'now_s': None})]


def test_stand_ins_may_have_as_little_as_they_need():
    assert native.GroundCaller(None).empty and native.OperatorCaller(None).empty and native.GroundCaller(None).given is None
    nothing = native.GroundCaller(SimpleNamespace())
    assert not nothing.empty and not any(nothing.abilities().values())
    assert nothing.review_stamp('V') is None
    with pytest.raises(AttributeError):
        nothing.release('A')
    offered = SimpleNamespace(route_id='R1', blocked_by=('PARKED',))
    proposing = native.GroundCaller(SimpleNamespace(propose_routes=lambda *arguments, **more: (offered,)))
    assert proposing.abilities() == dict(configure_vertiport=False, propose_routes=True, review_stamp=False, steady_proposals=False)
    proposal, = proposing.propose_routes('V', 'G1', 'F1')
    assert (proposal.route_id, proposal.blocked_by, proposal.path_m) == ('R1', ('PARKED',), ())
    assert not native.OperatorCaller(SimpleNamespace()).can_recommend()
    assert native.OperatorCaller(VertiportOperators(PORTS)).can_recommend()
    steady = native.GroundCaller(DerivedControl())
    assert all(steady.abilities().values()) and all(native.GroundCaller(VertiportGroundControl()).abilities().values())
    steady.given.propose_routes = lambda *arguments, **more: ()
    assert steady.abilities()['steady_proposals'] is False and steady.abilities()['propose_routes'] is True


@pytest.mark.parametrize('kind', [VertiportGroundControl, DerivedControl])
def test_a_port_without_a_layout_is_a_key_error_and_can_be_configured_then(kind):
    caller = native.GroundCaller(kind())
    with pytest.raises(KeyError, match='ground layout is not configured for V'):
        caller.propose_routes('V', 'G1', 'F1')
    caller.configure_vertiport('V', LAYOUT, alternatives=2)
    seen = [GroundObservation('PARKED', 'V', (0., 10.), 2.)]
    proposal, = caller.propose_routes('V', 'G1', 'F1', aircraft_id='A', observations=seen, radius_m=2.)
    assert isinstance(proposal, GroundRouteProposal) and proposal.node_ids == ('G1', 'A', 'F1') and proposal.blocked_by == ('PARKED',)
    assert proposal == kind_of_answer(LAYOUT, seen)


def kind_of_answer(layout, seen):
    control = VertiportGroundControl()
    control.configure_vertiport('V', layout)
    return control.propose_routes('V', 'G1', 'F1', aircraft_id='A', observations=seen, radius_m=2.)[0]


@pytest.mark.parametrize('kind', [VertiportGroundControl, DerivedControl])
def test_a_review_stamp_changes_when_and_only_when_proposals_may(kind):
    caller = native.GroundCaller(kind())
    caller.configure_vertiport('V', LAYOUT)
    first = caller.review_stamp('V')
    assert caller.review_stamp('V') == first
    request = GroundRequest('A', 'FA', 'V', 'RA', ((0., 0.), (0., 20.)), 0., 0., 4., 2., 5.)
    caller.authorize([request], [], 0.)
    second = caller.review_stamp('V')
    assert second != first
    caller.authorize([request], [], 1.)
    assert caller.review_stamp('V') == second
    caller.release('A', 'another route')
    assert caller.review_stamp('V') == second
    caller.release('A', 'RA')
    assert caller.review_stamp('V') != second
    caller.configure_vertiport('V', LAYOUT)
    assert caller.review_stamp('V') not in (first, second)


@pytest.mark.parametrize('kind', [VertiportOperators, DerivedOperators])
def test_the_chosen_stand_comes_back_as_its_place_in_the_list(kind):
    offers = [dict(stand='G1', exit_access=(False, 0.), expected_taxi_s=30., charger_id='C1', proposal={'route_id': 'R1'}),
              dict(stand='G2', exit_access=(False, 0.), expected_taxi_s=40., charger_id=None, proposal={'route_id': 'R2'})]
    direct = VertiportOperators(PORTS)
    for wishes in (dict(needs_charge=a, wants_charge=b, reserve_arrivals=c) for a in (False, True) for b in (False, True) for c in (0, 1, 2)):
        chosen = direct.recommend_arrival_gate('VP1', offers, **wishes)
        place, reason = native.OperatorCaller(kind(PORTS)).recommend_arrival_gate('VP1', offers, **wishes)
        assert offers[place]['stand'] == chosen['stand'] and reason == chosen.get('service_reason', '')
    inventing = native.OperatorCaller(SimpleNamespace(recommend_arrival_gate=lambda port, offers, **more: {'stand': 'G9'}))
    with pytest.raises(ValueError):
        inventing.recommend_arrival_gate('VP1', offers, needs_charge=False, wants_charge=False, reserve_arrivals=0)


def test_an_adapter_neither_keeps_nor_loses_its_python_object():
    class Told(SimpleNamespace):
        def release(self, *arguments):
            self.heard = arguments

    given = Told()
    gone = weakref.ref(given)
    caller = native.GroundCaller(given)
    assert caller.given is given
    given.caller = caller  # a stand-in that knows who asks it
    del given
    gc.collect()
    caller.release('A', 'RA')
    assert caller.given.heard == ('A', 'RA')
    del caller
    gc.collect()
    assert gone() is None


def test_errors_of_python_pass_through_the_caller_unchanged():
    class Refused(ValueError):
        pass

    def refuse(*arguments, **more):
        raise Refused('not today')

    for wrong in (Refused, AssertionError, KeyboardInterrupt):
        def fail(*arguments, wrong=wrong, **more):
            raise wrong('not today')
        with pytest.raises(wrong, match='not today'):
            native.OperatorCaller(SimpleNamespace(reserve=fail)).reserve('VP1', 'stand', 'G1', 'FPL1')
    with pytest.raises(Refused):
        native.GroundCaller(SimpleNamespace(authorize=refuse)).authorize([], [], 0.)
    for kind in (VertiportOperators, DerivedOperators):  # a listener hears of a command that has been carried out
        operators = kind(PORTS)
        operators.subscribe(refuse)
        with pytest.raises(Refused, match='not today'):
            native.OperatorCaller(operators).reserve('VP1', 'stand', 'G1', 'FPL1')
        with pytest.raises(ValueError, match='다른 비행 예약 중'):
            native.OperatorCaller(operators).reserve('VP1', 'stand', 'G1', 'FPL2')
