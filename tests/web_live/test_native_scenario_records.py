"""An aircraft and everything that hangs on it are C++ records now. Python reads and writes them like the dicts they were."""
from copy import deepcopy
import json
import math
import weakref

import pytest

from engine.simulation.psu_sequencing import DepartureDecision
from engine.simulation.scenario_state import Aircraft, ArrivalReview, EntryBooking, PreparedDeparture, log_lines
from engine.simulation.skid_transport import SkidTransfer
from engine.simulation.uam_energy import BatteryState
from foundation.plain import plain
from models.uam_energy import energy_profile

ROW = {'aircraft_id': 'UAM0062', 'seats': 4, 'type_id': 't', 'home': 'VP001', 'stand': 'G1', 'flights': ['F1', 'F2']}
HOLD = {'fix': (37.5, 127.1, 300.), 'slot': (3, 1, 0), 'entered_s': 12.5}
TAXI = {'route_id': 'F1:gate_out:0', 'distance_m': 0., 'path_m': ((0., 0.), (3., 4.)), 'length_m': 5., 'ready_s': 1., 'end_s': 9., 'wait_s': 0.,
        'requested_s': 1., 'vertiport': 'VP001', 'authority': None}


@pytest.fixture
def aircraft():
    return Aircraft(ROW)


def test_a_new_aircraft_stands_parked_and_empty(aircraft):
    assert (aircraft.aircraft_id, aircraft.seats, aircraft.vertiport, aircraft.stand, aircraft.phase) == ('UAM0062', 4, 'VP001', 'G1', 'parked')
    assert aircraft.flights == ['F1', 'F2'] and not aircraft.finished and aircraft.airborne is False and aircraft.battery_pct == 100.
    assert aircraft.instruction == {} and aircraft.telemetry == {} and aircraft.trail == []
    for name in ('heading', 'flight', 'route', 'clearance', 'hold', 'hold_slot', 'external', 'ground', 'unloading', 'departed_s', 'placed_altitude'):
        assert getattr(aircraft, name) is None, name
    with pytest.raises(KeyError):
        Aircraft({name: value for name, value in ROW.items() if name != 'home'})
    with pytest.raises(TypeError, match="'home'"):
        Aircraft(dict(ROW, home=None))
    assert Aircraft(dict(ROW, asset_id=None)).asset_id == Aircraft(dict(ROW, asset_id='')).asset_id == aircraft.asset_id != ''
    with pytest.raises(AttributeError):
        aircraft.altitud = 3.


def test_what_is_put_on_an_aircraft_is_the_same_record_until_the_next_one(aircraft):
    aircraft.hold = HOLD
    held = aircraft.hold
    assert held is aircraft.hold and held is not HOLD and held == HOLD and list(held) == list(HOLD)
    held['separation'] = True
    assert aircraft.hold['separation'] is True and 'separation' not in HOLD
    aircraft.hold = dict(held, slot='F1/3')
    assert aircraft.hold is not held and aircraft.hold['slot'] == 'F1/3' and held['slot'] == (3, 1, 0)
    aircraft.hold = None
    assert aircraft.hold is None and held == dict(HOLD, separation=True)


def test_what_is_never_none_refuses_none(aircraft):
    for name in ('energy', 'telemetry', 'instruction'):
        before = getattr(aircraft, name)
        with pytest.raises(TypeError):
            setattr(aircraft, name, None)
        assert getattr(aircraft, name) is before


def test_an_instruction_keeps_names_no_calculation_reads(aircraft):
    aircraft.instruction = {'action': 'hold', 'right_m': 3., 'note': [1, 2]}
    aircraft.instruction['blocked_by'] = sorted({'B', 'A'})
    assert aircraft.instruction == {'action': 'hold', 'right_m': 3., 'note': [1, 2], 'blocked_by': ['A', 'B']}
    order = {'fato': 'F1', 'own_order': 1, 'other_order': 2}
    aircraft.instruction = {'action': 'keep', 'traffic_order': order}
    assert aircraft.instruction['traffic_order'] == order and 'reason' not in aircraft.instruction
    # Words without a clearance and a clearance without words are two things.
    aircraft.instruction = {'clearance': 'hold', 'clearance_reason': None}
    assert aircraft.instruction == {'clearance': 'hold', 'clearance_reason': None}


def test_the_job_on_the_ground_keeps_its_route_and_the_carriers_it_was_offered(aircraft):
    aircraft.ground = TAXI
    job = aircraft.ground
    assert job == TAXI and job['path_m'] is job['path_m'] and 'taxi_grant' not in job
    job['taxi_grant'] = None  # asked and refused, which is not the same as never asked
    assert 'taxi_grant' in job and job['taxi_grant'] is None
    job['taxi_grant'] = (0., 3.)
    assert job['taxi_grant'] == (0., 3.)

    carrier = SkidTransfer('C1', [(0., 0.), (65., 0.)], True, 180., {})
    offered = job.setdefault('candidates', {})
    offered['C1'], offered['C2'] = carrier, None
    job.update(equipment='C1', carrier=carrier)
    assert job['candidates'] is offered and offered['C1'] is carrier and job['carrier'] is carrier and list(offered) == ['C1', 'C2']
    seen = weakref.ref(carrier)
    aircraft.ground = None
    del job, offered, carrier
    assert seen() is None  # gone with the job, without a search for garbage


def test_an_aircraft_shows_what_it_holds_now_and_lets_go_of_what_it_held():
    aircraft = Aircraft(ROW)
    aircraft.instruction['reason'] = 'kept'
    told, battery, track = weakref.ref(aircraft.instruction), aircraft.energy, aircraft.trail
    assert aircraft.instruction is told() and told() == {'reason': 'kept'} and aircraft.energy is battery and aircraft.trail is track
    aircraft.reset(BatteryState(energy_profile(4), 50.), 60.)  # C++ puts new parts in their place
    assert aircraft.instruction == {} and told() is None
    assert aircraft.energy is not battery and battery.soc_pct == 100. and aircraft.battery_pct == 50. and aircraft.ready_s == 60.
    aircraft.trail = [(1., 37., 127., 100.)]
    assert track == [] and aircraft.trail == [(1., 37., 127., 100.)] and aircraft.trail is aircraft.trail
    told = weakref.ref(aircraft.instruction)
    del aircraft
    assert told() is None


def test_a_hand_flown_aircraft_carries_one_leg_until_the_next_takes_its_place(aircraft):
    aircraft.external = {'flight_id': 'F1', 'since_s': 3.}
    leg = aircraft.external
    leg['departed'] = True
    leg.setdefault('reports', {})['report_airborne'] = 5.
    assert aircraft.external is leg and dict(leg['reports']) == {'report_airborne': 5.}
    assert dict(leg) == {'flight_id': 'F1', 'since_s': 3., 'departed': True, 'reports': {'report_airborne': 5.}}
    aircraft.external = {'flight_id': 'F1', 'since_s': 3.}
    assert aircraft.external is not leg
    aircraft.external = {}
    assert not aircraft.external


def test_the_track_keeps_the_last_points(aircraft):
    aircraft.place(37., 127., 100.)
    aircraft.remember(5.)
    assert aircraft.trail == []  # on no flight
    aircraft.flight = {'flight_id': 'F1', 'origin': 'VP001', 'destination': 'VP002'}
    for second in range(3):
        aircraft.place(37.+second, 127., 100., heading=90., step=1.)
        aircraft.remember(second)
    assert aircraft.trail == [(0., 37., 127., 100.), (1., 38., 127., 100.), (2., 39., 127., 100.)]
    assert type(aircraft.trail[0]) is tuple and aircraft.flight['flight_id'] == 'F1' and aircraft.heading == 90.


def test_a_battery_is_never_more_than_full(aircraft):
    aircraft.battery_pct = 130
    assert aircraft.battery_pct == 100. and aircraft.energy.soc_pct == 100.
    aircraft.battery_pct = -1
    assert aircraft.battery_pct == 0.


def test_the_log_is_cut_and_looked_at_like_a_list():
    lines = log_lines()
    for number in range(12):
        lines.append({'kind': 'noted', 'number': number, 'inner': {'nothing': None}})
    last = lines[-1]
    assert last is lines[-1] and len(lines) == 12
    del lines[:-10]
    assert len(lines) == 10 and lines[-1] is last and [line['number'] for line in lines[-2:]] == [10, 11]
    lines[:] = [line for line in lines if line['number'] % 2]
    assert [line['number'] for line in lines] == [3, 5, 7, 9, 11] and lines[-1] is last
    assert json.loads(json.dumps(lines, default=plain))[-1] == {'kind': 'noted', 'number': 11, 'inner': {'nothing': None}}


def test_the_intentions_of_the_day(aircraft):
    booking = EntryBooking({'key': ('VP1', 'F1'), 'entry_s': 1., 'departure_s': 2.})
    assert booking == {'key': ('VP1', 'F1'), 'entry_s': 1., 'departure_s': 2.}
    booking['landing_offset_s'] = 3.
    assert booking == {'key': ('VP1', 'F1'), 'entry_s': 1., 'departure_s': 2., 'landing_offset_s': 3.}
    review, known = ArrivalReview(), ('F1', 'G1', (1., 2., 3.), (4., 5., 6.), ((4., 5., 6.), (1., 2., 3.)))
    assert review == {'next_s': -math.inf, 'routes': {}}
    review['routes'][known] = None  # looked at, and there is no way
    assert known in review['routes'] and review['routes'][known] is None and review['routes'].get(('F2', *known[1:]), 'new') == 'new'
    prepared = PreparedDeparture(aircraft=aircraft)
    assert prepared['aircraft'] is aircraft and prepared['authority'] is None and prepared['waiting_created'] is False
    prepared['authority'] = DepartureDecision('holding', 'why')
    assert prepared['authority'].reason == 'why' and not prepared['authority'].granted


def test_a_copy_of_a_record_is_its_own(aircraft):
    aircraft.instruction = {'action': 'hold', 'blocked_by': ['A']}
    copied = deepcopy(aircraft.instruction)
    aircraft.instruction['action'] = 'go'
    assert copied == {'action': 'hold', 'blocked_by': ['A']}
    review, known = ArrivalReview(), ('F1', 'G1', (1., 2., 3.), (4., 5., 6.), ((4., 5., 6.), (1., 2., 3.)))
    copied = deepcopy(review)
    review['routes'][known] = None
    assert len(copied['routes']) == 0 and len(review['routes']) == 1
