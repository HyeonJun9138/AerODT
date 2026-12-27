"""Following traffic must retain space when its predecessor slows for approach."""
from solutions.aam.integrated_operations.mission.traffic_awareness import TrafficAwareness

def following_rows(room=35):
    own=dict(aircraft_id='A',latitude_deg=37.,longitude_deg=127.,altitude_m=300,
        phase='cruise',heading_deg=0,speed_mps=45,right_room_m=room)
    ahead=dict(own,aircraft_id='B',latitude_deg=37.+400/111320,speed_mps=20)
    return [own,ahead]

def test_wing_speed_floor_does_not_prevent_checked_lateral_separation():
    c=TrafficAwareness().commands(following_rows(),{},0)['A']
    assert c['action']=='avoid_right'
    assert c['right_m']==35
    assert c['speed_factor']==.75

def test_no_lateral_room_preserves_speed_only_guidance():
    c=TrafficAwareness().commands(following_rows(0),{},0)['A']
    assert c['right_m']==0
    assert c['action']=='slow'

def test_lateral_separation_never_commands_left_or_more_than_available_room():
    c=TrafficAwareness().commands(following_rows(12),{},0)['A']
    assert 0<=c['right_m']<=12

def test_neighbor_in_the_right_lane_prevents_moving_into_it():
    rows=following_rows()
    neighbor=dict(rows[0],aircraft_id='C',longitude_deg=127.+35/(111320*.7986355))
    c=TrafficAwareness().commands([*rows,neighbor],{},0)['A']
    assert c['right_m']==0


def test_departure_merge_uses_observed_motion_and_both_flight_paths():
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots

    start = (37., 127., 20.)
    merge = (37.01, 127., 320.)
    ahead = dict(aircraft_id='A', flight_id='FA', position=(37.0006, 127., 100.), climb_end=merge)
    later = dict(ahead, aircraft_id='B', flight_id='FB', position=(37.0003, 127., 40.))

    def blockers(*rows, **policy):
        return [b['flight_id'] for b in ScenarioPilots.departure_traffic(start, merge, rows, policy)]

    assert blockers(later, ahead) == ['FA', 'FB']
    assert blockers(dict(ahead, position=(37.0012, 127., 100.))) == []
    assert blockers(dict(ahead, climb_end=(37.01, 127.005, 320.))) == []
    assert blockers(dict(ahead, climb_end=(37.01, 127., 420.))) == []
    assert blockers(ahead, traffic_horizontal_m=50.) == []
    assert blockers(ahead, pilot_self_hold=False) == []
    assert blockers(ahead, traffic_avoidance=False) == []


def crossing_arrival():
    # High-speed cruise meets a much slower inbound on an opposing course.
    own = dict(aircraft_id='A', phase='cruise', latitude_deg=35.49440, longitude_deg=129.30409,
               altitude_m=375.91, north_mps=49.46, east_mps=23.53, climb_mps=-.12,
               speed_mps=54.78, right_room_m=55., right_offset_m=2.68)
    inbound = dict(aircraft_id='B', phase='cruise', latitude_deg=35.50622, longitude_deg=129.30830,
                   altitude_m=341.47, north_mps=-9.08, east_mps=1.16, climb_mps=-.06,
                   speed_mps=9.15, sequence=1, terminal_arrival_active=True)
    return own, inbound


def test_fast_cruise_opposing_slow_arrival_slows_within_checked_right_corridor():
    own, inbound = crossing_arrival()
    c = TrafficAwareness().commands([own, inbound], {}, 0.)['A']
    assert c['action'] == 'avoid_right' and c['right_m'] == 35.
    assert .75 <= c['speed_factor'] < 1.
    assert c['speed_factor'] * own['speed_mps'] >= 29.


def test_opposing_arrival_does_not_slow_cruise_into_an_overtaking_flight():
    own, inbound = crossing_arrival()
    trailing = dict(own, aircraft_id='C', latitude_deg=35.49277, longitude_deg=129.30314)
    c = TrafficAwareness().commands([own, inbound, trailing], {}, 0.)['A']
    assert c['action'] == 'avoid_right' and c['speed_factor'] == 1.


def test_opposing_traffic_outside_terminal_keeps_the_normal_cruise_manoeuvre():
    own, inbound = crossing_arrival()
    inbound.update(terminal_arrival_active=False)
    c = TrafficAwareness().commands([own, inbound], {}, 0.)['A']
    assert c['action'] == 'avoid_right' and c['speed_factor'] == 1.


def test_inbound_entry_and_climb_exit_must_be_separated_even_on_different_pads():
    from solutions.aam.integrated_operations.mission.traffic_awareness import departure_conflict
    origin, exit_point, far = (37., 127., 50.), (37.01, 127., 300.), (37.05, 127., 300.)
    own = [(0., origin), (120., exit_point), (220., far)]
    incoming = [(0., (37.01, 127.06, 300.)), (70., exit_point)]
    rules = dict(horizontal=120., vertical=45., spacing=150.)
    assert not departure_conflict(own, incoming, **rules)
    assert departure_conflict(own, incoming, climb_exit=exit_point, **rules) == 'arrival_fix'
    assert not departure_conflict(own, [incoming[0], (320., exit_point)], climb_exit=exit_point, **rules)
    assert not departure_conflict(own, [incoming[0], (70., (37.01, 127., 355.))],
                                  climb_exit=exit_point, **rules)


def test_shared_entry_gap_does_not_accumulate_a_second_margin_on_a_short_final_leg():
    from solutions.aam.integrated_operations.mission.traffic_awareness import departure_conflict
    x, y = (37., 127., 300.), (37.01, 127., 300.)
    own = [(0., (36.96, 127., 150.)), (250., x), (300., y)]
    other = [(0., (37., 126.96, 250.)), (90., x), (140., y)]
    rules = dict(horizontal=120., vertical=45., spacing=150., merge_margin=35.)
    assert not departure_conflict(own, other, shared_entry=True, **rules)
    assert departure_conflict(own, other, **rules) == 'shared_leg'
    assert departure_conflict(own, other, shared_entry=True, same_origin=True, **rules) == 'shared_leg'


def test_common_touchdown_with_distinct_entry_fixes_needs_a_time_gap():
    from solutions.aam.integrated_operations.mission.traffic_awareness import departure_conflict
    own = [(0., (37., 127., 150.)), (250., (37.01, 127., 300.))]
    other = [(0., (37., 126.96, 250.)), (220., (37.01, 126.96, 300.))]
    rules = dict(horizontal=120., vertical=45., spacing=150., shared_entry=True)
    assert not departure_conflict(own, other, **rules)
    assert departure_conflict(own, other, touchdown_gap=15., **rules) == 'pad_merge'
    assert not departure_conflict(own, other, touchdown_gap=-154., **rules)


def test_late_descent_path_can_cross_a_climb_after_arrival_entry():
    from solutions.aam.integrated_operations.mission.traffic_awareness import climb_intersects_approach
    own = [(37., 127., 30.), (37., 127., 140.), (37.01, 127., 220.)]
    inbound = [(37.006, 126.99, 230.), (37.006, 127.01, 140.)]
    assert climb_intersects_approach(own, inbound, 120., 45.)
    assert not climb_intersects_approach(own, [(a,b,c+200.) for a,b,c in inbound], 120., 45.)
    assert not climb_intersects_approach(own, [(a+.02,b,c) for a,b,c in inbound], 120., 45.)
    assert climb_intersects_approach(own, [(37.005, 127., 190.)], 120., 45.)


def test_converging_legs_allow_intermediate_waypoints_and_separate_high_traffic():
    from solutions.aam.integrated_operations.mission.traffic_awareness import departure_conflict
    own = [(0., (37., 127., 50.)), (100., (37.01, 127., 300.)),
           (150., (37.015, 127., 300.)), (200., (37.02, 127., 300.))]
    other = [(0., (37.01, 127.04, 300.)), (180., own[1][1]), (280., own[-1][1])]
    rules = dict(horizontal=120., vertical=45., spacing=150., cruise_speed=60.)
    assert departure_conflict(own, other, **rules) == 'shared_leg'
    assert not departure_conflict(own, [(t, (x, y, z+70)) for t, (x, y, z) in other], **rules)
    assert not departure_conflict(own, [other[0], other[1]], **rules)


def test_turning_onto_reciprocal_approach_keeps_climb_protected():
    from solutions.aam.integrated_operations.mission.traffic_awareness import approach_reaches_climb
    p = lambda n, e, h: (37.+n/111320., 127.+e/88900., h)
    climb = [p(0., 0., 10.), p(0., 0., 100.), p(1450., 0., 300.)]
    inbound = [p(1360., 0., 290.), p(0., 0., 100.)]
    assert approach_reaches_climb(climb, inbound, 145., 10., 120., 45., 150.)
    assert not approach_reaches_climb(climb, [p(2500., 0., 290.), inbound[1]], 180., 10., 120., 45., 150.)
    assert not approach_reaches_climb(climb, [p(750., 700., 290.), inbound[1]], 225., 10., 120., 45., 150.)


def test_vacating_priority_pad_does_not_waive_the_occupied_departure_column():
    from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
    start, top, end = (37., 127., 0.), (37., 127., 100.), (37.01, 127., 220.)
    inbound = dict(aircraft_id='A', flight_id='arrival', approach_heading=180., climb_end=None,
                   approach=[end, top], climb=[start, top, end], entry_spacing_s=150., position=end)
    check = ScenarioPilots.departure_traffic
    assert check(start, end, [inbound], {})[0]['reason'] == 'approach_crossing'
    assert not check(start, end, [dict(inbound, vacating=True)], {})
    occupied = dict(inbound, vacating=True, holding=True, inbound=True)
    assert check(start, end, [occupied], {})[0]['reason'] == 'arrival_fix'


def test_bay_gap_requires_the_approach_to_turn_away_and_return_after_departure():
    from solutions.aam.integrated_operations.mission.traffic_awareness import climb_gap_at_bay

    def point(north, east=0., height=150.):
        return (37.+north/111320., 127.+east/88900., height)

    path = [(0., point(0., height=50.)), (32., point(0.)), (92., point(400.)), (120., point(1250.))]

    def fits(distance, bay=300., velocity=(-10., 0.), **policy):
        arrival = [point(distance), point(400.), point(340., bay), point(0.)]
        return climb_gap_at_bay(path, arrival, velocity, policy)

    assert fits(850.)
    assert not fits(1120.)  # Still crossing the climb as the departure arrives.
    assert not fits(550.)   # Could reach the pad before the departure clears.
    assert not fits(850., bay=80.)  # The inbound could wait in the climb.
    assert not fits(850., velocity=None)
    assert not fits(850., velocity=(0., 0.))
    assert not fits(850., velocity=(10., 0.))
    assert not fits(850., velocity=(-2., 0.))
    assert not fits(850., traffic_horizontal_m=220.)
    assert not fits(850., traffic_lookahead_s=80.)
    assert not climb_gap_at_bay(path, [point(850.), point(0.)], (-10., 0.), {})
