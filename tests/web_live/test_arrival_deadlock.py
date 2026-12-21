"""Congested approaches must keep separate waiting goals and make progress."""
from types import SimpleNamespace

from test_predictive_operations import plane
from test_scenario_engine import engine_of,row
from solutions.aam.integrated_operations.mission.traffic_awareness import TrafficAwareness
from engine.simulation.scenario_engine import HOLD_SLOTS,HOLD_TIERS,_arrival_ahead

def test_same_lane_follower_slows_without_both_aircraft_shifting_right():
    rows=[plane('A',0,0,0),plane('B',80,0,0)]
    commands=TrafficAwareness().commands(rows,{},0)
    assert commands['A']['action']=='slow'
    assert commands['B']['action']=='monitor'
    assert commands['A']['right_m']==commands['B']['right_m']==0

def test_lane_return_does_not_cut_through_traffic_when_the_threat_bearing_changes():
    awareness=TrafficAwareness();rows=[plane('A',0,0,0),plane('B',80,0,0)]
    awareness.previous={'A':{'action':'avoid_right','right_m':35,'observed_s':0}}
    assert awareness.commands(rows,{},1)['A']['right_m']==35

def test_same_arrival_pad_protects_the_departure_column():
    engine=engine_of(row('D','A','VP1','VP2','06:30:00'));engine.pilots=object()
    c=engine.psu.request_arrival(flight_id='IN',vertiport='VP1',fato='F1',stand='G3',earliest_s=engine.time_s+30,now_s=engine.time_s)
    c.approach_started_s=engine.time_s-60;c.eta_s=engine.time_s+30
    facts=dict(vertiport='VP1',adjacent_fatos=('F1',),needed_by_s=engine.time_s+60)
    assert not engine.psu.committed_arrival_conflict(**facts)
    assert engine.psu.commit_final_arrival('IN',engine.time_s)
    assert engine.psu.committed_arrival_conflict(**facts)
    engine._maybe_depart(engine.aircraft['A'],engine.time_s)
    assert engine.aircraft['A'].phase=='parked'

def arrival(name,north,sequence,started=None,phase='descent'):
    return dict(plane(name,north,0,0,phase=phase),destination='V',arrival_fato='F',
        sequence=sequence,approach_started_s=started,route_phase='descent',speed_mps=0,
        ground_speed_mps=0)

def test_psu_leader_never_waits_for_a_later_arrival_facing_it():
    awareness=TrafficAwareness()
    first=arrival('A',0,1,10,phase='hold');later=arrival('B',1,2)
    awareness.previous={'A':{'action':'yield','observed_s':20}}
    commands=awareness.commands([first,later],{},21)
    assert commands['A']['action']=='monitor'
    assert commands['B']['action']=='yield'


def test_same_pad_conflict_obeys_current_psu_order_after_energy_resequence():
    gasan = dict(arrival('G', 0, 2), psu_order=3)
    jamsil = dict(arrival('J', 60, 3), psu_order=2)
    awareness = TrafficAwareness()
    commands = awareness.commands([gasan, jamsil], {}, 10)
    assert commands['G']['action'] == 'yield' and commands['G']['traffic_id'] == 'J'
    assert commands['G']['traffic_order'] == {'fato':'F', 'own_order':3, 'other_order':2}
    assert commands['J']['action'] == 'monitor'
    # The next PSU refresh removes the follower's unusable slot while it is
    # yielding. Its older request must not put it ahead again in the same encounter.
    del gasan['psu_order']
    gasan['psu_slot_unavailable'] = True
    commands = awareness.commands([jamsil, gasan], {}, 10.2)
    assert commands['G']['action'] == 'yield' and commands['J']['action'] == 'monitor'
    assert 'traffic_order' not in commands['G']


def test_pad_order_neither_compares_ranks_across_pads_nor_preempts_a_committed_approach():
    a = dict(arrival('A', 0, 1), psu_order=3)
    b = dict(arrival('B', 60, 2), psu_order=1, arrival_fato='OTHER')
    events = TrafficAwareness().commands([b, a], {}, 0)
    assert events['B']['action'] == 'yield' and 'traffic_order' not in events['B']
    b['arrival_fato'] = a['arrival_fato']
    a['approach_started_s'] = 0.
    events = TrafficAwareness().commands([a, b], {}, 1)
    assert events['B']['action'] == 'yield' and 'traffic_order' not in events['B']
    # No current slot report from either participant uses the original order.
    del a['approach_started_s'], a['psu_order'], b['psu_order']
    assert TrafficAwareness().commands([a, b], {}, 2)['B']['action'] == 'yield'

def test_final_alignment_does_not_supersede_the_actual_pad_grant():
    granted = dict(arrival('OWNER', 0, 2, 25, 'hold'), final_authorized_s=40., route_phase='landing')
    aligned = dict(arrival('OTHER', 1, 1, 10, 'hold'), route_phase='landing', altitude_m=320.)
    for rows in ([aligned, granted], [granted, aligned]):
        commands = TrafficAwareness().commands(rows, {}, 60.)
        assert commands['OWNER']['action'] == 'monitor'
        assert commands['OTHER']['action'] == 'yield'


def test_overlapping_stationary_arrivals_have_an_acyclic_yield_order():
    awareness=TrafficAwareness();rows=[arrival('A',0,1,10,'hold'),arrival('B',.1,2,None,'hold'),arrival('C',.2,3,None,'hold')]
    awareness.previous={r['aircraft_id']:{'action':'yield','observed_s':0} for r in rows}
    commands=awareness.commands(rows,{},1)
    assert commands['A']['action']=='monitor'
    assert all(command['action']!='wait_clear' for command in commands.values())
    for row in rows[1:]:
        command=commands[row['aircraft_id']]
        assert command['action']=='yield'
        assert next(r for r in rows if r['aircraft_id']==command['traffic_id'])['sequence']<row['sequence']


def test_near_entry_arrival_is_ordered_before_its_phase_changes_from_cruise():
    awareness=TrafficAwareness()
    leader=arrival('LEADER',0,9,10,phase='cruise')
    follower=arrival('FOLLOWER',.1,10,None,phase='cruise')
    for row in (leader,follower):
        row.update(route_phase='cruise',terminal_arrival_active=True)

    commands=awareness.commands([leader,follower],{},20)

    assert commands['LEADER']['action']=='monitor'
    assert commands['FOLLOWER']['action']=='yield'
    assert commands['FOLLOWER']['traffic_id']=='LEADER'


def test_terminal_order_does_not_cross_between_different_destinations():
    awareness=TrafficAwareness()
    first=arrival('FIRST',0,1,10,phase='cruise')
    second=arrival('SECOND',.1,2,None,phase='cruise')
    first.update(route_phase='cruise',terminal_arrival_active=True,destination='VP-A')
    second.update(route_phase='cruise',terminal_arrival_active=True,destination='VP-B')

    commands=awareness.commands([first,second],{},20)

    assert all('PSU 선행편' not in command['reason'] for command in commands.values())


def test_early_yield_activates_preplanned_bay_before_shared_entry():
    engine=engine_of(row('A','A','VP1','VP2','06:30:00'))
    try:
        a=engine.aircraft['A'];a.flight=engine.flights['A'];a.route=engine.route(a.flight)
        assert engine._prepare_waiting_route(a,engine.time_s)
        reservation=engine.psu.waiting.reservations['A']
        a.index=a.route.descent_index-1
        a.clearance=SimpleNamespace(sequence=2,approach_started_s=None,holding_assignment=None)
        a.instruction={'action':'yield'}
        engine._queue_transfer_clear=lambda *args,**kwargs:True

        queued,target=engine._queue_instruction(a,True,engine.time_s,.2)

        assert queued and target==reservation['target']
        assert reservation['state']=='moving'
        assert a.clearance.holding_assignment['slot']==reservation['slot']
    finally:
        engine.close()


def test_psu_assigned_follower_does_not_pin_the_committed_leader():
    awareness=TrafficAwareness()
    leader=arrival('LEADER',0,3,10,'hold')
    follower=arrival('FOLLOWER',.1,1,None,'hold')
    follower['psu_holding_assigned']=True
    awareness.previous={
        'LEADER':{'action':'wait_clear','right_m':0,'speed_factor':1,
                  'traffic_id':'FOLLOWER','observed_s':20},
        'FOLLOWER':{'action':'yield','right_m':0,'speed_factor':1,
                    'traffic_id':'LEADER','observed_s':20},
    }
    commands=awareness.commands([leader,follower],{},21)
    assert commands['LEADER']['action']=='recover'
    assert commands['FOLLOWER']['action']=='yield'


def test_arrival_hold_does_not_chatter_when_conflict_temporarily_becomes_monitor_only():
    awareness=TrafficAwareness()
    own=arrival('OWN',0,1,10)
    crossing=plane('CROSSING',-.1,0,0,phase='cruise')
    awareness.previous={'OWN':{'action':'wait_clear','right_m':0,'speed_factor':1,
        'traffic_id':'CROSSING','observed_s':20}}

    command=awareness.commands([own,crossing],{},21)['OWN']

    assert command['action']=='wait_clear'
    assert command['traffic_id']=='CROSSING'


def test_arrival_hold_requires_one_clear_interval_before_release():
    awareness=TrafficAwareness()
    own=arrival('OWN',0,1,10)
    awareness.previous={'OWN':{'action':'wait_clear','right_m':0,'speed_factor':1,
        'traffic_id':'GONE','observed_s':20}}

    assert awareness.commands([own],{},24)['OWN']['action']=='wait_clear'
    assert awareness.commands([own],{},29)=={}


def test_aircraft_moving_to_a_waiting_bay_does_not_pin_short_final():
    def clearance(identifier, started, *, holding=None):
        return SimpleNamespace(
            kind='arrival', flight_id=identifier, vertiport='VP009', fato='F2',
            released_s=None, approach_started_s=started, requested_s=started - 20,
            holding_assignment=holding,
        )

    earlier = clearance('EARLIER', 10, holding={'state': 'moving'})
    final = clearance('FINAL', 20)
    assert not _arrival_ahead(final, [earlier, final], 'VP009', 'F2')

    # Physical rejoin releases the queue assignment and restores its order.
    earlier.holding_assignment = None
    assert _arrival_ahead(final, [earlier, final], 'VP009', 'F2')

def test_committed_descent_brakes_in_corridor_instead_of_being_sent_to_a_new_bay():
    engine=engine_of(row('A','A','VP1','VP2','06:30:00'))
    a=engine.aircraft['A'];engine._maybe_depart(a,engine.time_s);a.index=a.route.descent_index;a.phase='descent'
    point=a.route.phases[a.index].points[0];a.place(*point)
    class Pilots:
        def start(self,*args):pass
        def advance(self,identifier,step,target):
            self.target=target
            return dict(latitude_deg=point[0],longitude_deg=point[1],altitude_m=point[2],heading_deg=0,
                speed_mps=0,phase_index=a.index,phase_elapsed=0,done=False)
    pilots=Pilots();engine.pilots=pilots
    engine._remaining_native=lambda _:200
    engine._ask_psu(a,engine.time_s)
    a.clearance.approach_s=engine.time_s
    a.clearance.approach_started_s=engine.time_s
    a.instruction={'action':'yield'};engine._fly_native(a,engine.time_s,0.2)
    assert pilots.target==point
    assert a.hold['slot'] is None
    assert a.flight['flight_id'] not in engine.psu.waiting.reservations
    assert not any(event['kind']=='holding_assignment' for event in engine.events)


def test_approach_sequence_received_far_out_does_not_commit_or_stop_the_aircraft():
    engine=engine_of(row('A','A','VP1','VP2','06:30:00'))
    a=engine.aircraft['A'];engine._maybe_depart(a,engine.time_s)
    point=a.route.phases[a.index].points[0];a.place(*point)
    class Pilots:
        def start(self,*args):pass
        def advance(self,identifier,step,target):
            self.target=target
            return dict(latitude_deg=point[0],longitude_deg=point[1],altitude_m=point[2],heading_deg=0,
                speed_mps=10,phase_index=a.index,phase_elapsed=0,done=False)
    pilots=Pilots();engine.pilots=pilots
    engine._near_queue_entry=lambda _:False
    a.clearance=engine.psu.request_arrival(flight_id=a.flight['flight_id'],vertiport='VP2',fato='F2',
        stand='G2',earliest_s=engine.time_s,now_s=engine.time_s,defer_stand=True)
    a.clearance.approach_s=engine.time_s

    engine._fly_native(a,engine.time_s,.2)

    assert a.clearance.approach_started_s is None
    assert a.flight['flight_id'] in engine.psu.waiting.reservations, 'the contingency route may be preplanned'
    assert a.clearance.holding_assignment is None, 'but it is not an active hold several minutes out'
    assert pilots.target is None
    assert not any(event['kind']=='psu_decision' and event.get('node')=='terminal_arrival'
                   for event in engine.events)


def test_near_entry_yield_flies_to_preplanned_bay_instead_of_shared_entry():
    engine=engine_of(row('A','A','VP1','VP2','06:30:00'))
    try:
        a=engine.aircraft['A'];engine._maybe_depart(a,engine.time_s)
        point=a.route.phases[a.index].points[0];a.place(*point)
        class Pilots:
            def start(self,*args):pass
            def close(self):pass
            def advance(self,identifier,step,target):
                self.target=target
                return dict(latitude_deg=point[0],longitude_deg=point[1],altitude_m=point[2],heading_deg=0,
                    speed_mps=10,phase_index=a.index,phase_elapsed=0,done=False)
        pilots=Pilots();engine.pilots=pilots
        engine._near_queue_entry=lambda _:True
        engine._queue_return_clear=lambda _:True
        engine._queue_transfer_clear=lambda *args,**kwargs:True
        a.clearance=engine.psu.request_arrival(flight_id=a.flight['flight_id'],vertiport='VP2',fato='F2',
            stand='G2',earliest_s=engine.time_s,now_s=engine.time_s,defer_stand=True)
        a.clearance.approach_s=engine.time_s
        a.instruction={'action':'yield','traffic_id':'LEADER'}

        engine._fly_native(a,engine.time_s,.2)

        reservation=engine.psu.waiting.reservations[a.flight['flight_id']]
        assert pilots.target==reservation['target']
        assert reservation['state']=='moving'
        assert a.hold['psu_queue'] is True
        assert a.clearance.approach_started_s is None, 'a yielding bay aircraft must not repeatedly start and suspend approach'
        assert not any(event['kind']=='approach_suspended' for event in engine.events)
    finally:
        engine.close()


def test_yielding_arrival_does_not_book_the_slot_needed_by_its_leader():
    engine=engine_of(row('A','A','VP1','VP2','06:30:00',stand='G1'),
                     row('B','B','VP1','VP2','06:30:00',stand='G3'))
    try:
        now=engine.time_s
        for identifier,sequence in (('A',1),('B',2)):
            aircraft=engine.aircraft[identifier]
            aircraft.flight=engine.flights[identifier]
            aircraft.route=engine.route(aircraft.flight)
            aircraft.index=aircraft.route.descent_index
            aircraft.phase='hold'
            aircraft.place(*aircraft.route.phases[aircraft.index].points[0])
            aircraft.clearance=engine.psu.request_arrival(
                flight_id=identifier,vertiport='VP2',fato='F2',stand='G2',
                earliest_s=now+(100 if identifier=='A' else 20),now_s=now,
                defer_stand=True)
            assert aircraft.clearance.sequence==sequence
        engine.aircraft['B'].instruction={'action':'yield','traffic_id':'A'}
        engine._remaining_native=lambda aircraft:100 if aircraft.aircraft_id=='A' else 20
        engine.pilots=SimpleNamespace(traffic_commands=lambda *_args:{},close=lambda:None)

        engine._refresh_predictions(now)

        leader=engine.aircraft['A'].clearance
        follower=engine.aircraft['B'].clearance
        assert leader.approach_s<=now+.5
        assert follower.approach_s is None
        assert engine.psu.begin_approach('A',now)
    finally:
        engine.close()

def test_full_holding_pattern_does_not_reuse_somebody_elses_waiting_position():
    engine=engine_of(row('A','A','VP1','VP2','06:30:00'));entry=(37.48,126.94,320)
    positions=[];engine._holds['VP2']={}
    for i in range(HOLD_SLOTS*HOLD_TIERS+3):
        fix,slot=engine._holding_fix('VP2',entry)
        assert fix not in positions
        positions.append(fix);engine._holds['VP2'][str(i)]={'fix':fix,'slot':slot}
