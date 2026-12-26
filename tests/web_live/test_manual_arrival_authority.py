import pytest
from types import SimpleNamespace
from tests.web_live.test_manual_procedure import assigned, place
from engine.simulation import manual_takeover as manual, manual_procedure as procedure


def airborne():
    e,a=assigned();manual.request(e,'A1','departure')
    p=procedure.pad_point(e,a.flight,'departure');place(e,a,(p[0],p[1],p[2]+100),True)
    # These tests exercise PSU approach authority, not the earlier pilot cue.
    e.policy['pilot']['arrival_request_lead_s']=1800
    manual.request(e,'A1','report_airborne');manual.request(e,'A1','arrival',eta_s=120)
    return e,a


def predict(e,a):
    e.psu.refresh_arrivals({a.flight['flight_id']:{'eta_s':e.time_s+120,'remaining_s':120,'approach_ready':True}},e.time_s)


def test_moving_touchdown_forecast_does_not_block_explicit_approach():
    e,a=airborne()
    for _ in range(3):
        e.time_s+=60;predict(e,a)
        g=manual.advisory(e,'A1')['procedure']
        assert g['next']=={'kind':'approach','label':'접근 허가 요청','enabled':True}
        assert '착륙 슬롯까지' not in g['reason']
    assert manual.request(e,'A1','landing')['state']=='hold'
    assert manual.request(e,'A1','approach')['state']=='granted'
    assert a.clearance.approach_started_s==e.time_s
    g=manual.advisory(e,'A1')['procedure']
    assert g['stage']=='접근 허가' and '최종 하강 금지' in g['text']
    assert g['next']['kind']=='landing' and not g['next']['enabled']


def test_final_request_uses_position_and_actual_resources_not_own_future_slot():
    e,a=airborne();predict(e,a);manual.request(e,'A1','approach')
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    predict(e,a)
    assert a.clearance.cleared_s>e.time_s
    assert manual.request(e,'A1','landing')['state']=='granted'
    assert manual.advisory(e,'A1')['procedure']['stage']=='착륙 허가'


@pytest.mark.parametrize('block',['queue','terminal','pad','slot','observed','stale'])
def test_conflicts_and_stale_pose_still_block_permissions(block):
    e,a=airborne();predict(e,a)
    if block=='queue':
        e._queue_return_clear=lambda a:False
        assert manual.request(e,'A1','approach')['state']=='hold';return
    manual.request(e,'A1','approach')
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    if block=='terminal':e._terminal.blockers=lambda *args:[{'flight_id':'OTHER'}]
    if block=='pad':e._active_pads[(a.clearance.vertiport,a.clearance.fato)]='OTHER'
    if block=='slot':e.psu.pad(a.clearance.vertiport,a.clearance.fato).hold(e.time_s,90,'OTHER','arrival')
    if block=='observed':e.psu.pad(a.clearance.vertiport,a.clearance.fato).observed.append((e.time_s-1,'OTHER','departure'))
    if block=='stale':a.external['pose_received']-=10
    assert manual.request(e,'A1','landing')['state']=='hold'
    assert not manual.advisory(e,'A1')['procedure']['next']['enabled']


def test_empty_fato_can_land_before_gate_exists_then_gets_gate_after_touchdown():
    e,a=airborne();predict(e,a);manual.request(e,'A1','approach')
    assert a.clearance.stand is None and a.clearance.deferred_stand
    for stand in e._stands_of('VP2'):
        e.psu.take_stand('VP2',stand,'parked-'+stand)
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    assert manual.request(e,'A1','landing')['state']=='granted'
    place(e,a,p)
    assert a.clearance.used_s==e.time_s and a.clearance.stand is None
    report=manual.request(e,'A1','report_landed')
    assert report['state']=='accepted' and 'GATE 배정 대기' in report['reason']
    e.psu.leave_stand('VP2','G3','parked-G3')
    advice=manual.advisory(e,'A1')
    assert a.clearance.stand=='G3'
    assert advice['procedure']['stage']=='도착 지상 이동'
    assert any(event['kind']=='arrival_gate_assigned' for event in e.events)


def test_post_touchdown_gate_assignment_selects_clear_alternative_ground_route():
    e,a=airborne();c=a.clearance;c.used_s=e.time_s
    for stand in e._stands_of('VP2'):
        if stand!='G2':e.psu.take_stand('VP2',stand,'parked-'+stand)
    base=e._arrival_candidate(a,'G2');points=[p[:2] for p in base.points]
    e._arrival_ground_proposals=lambda aircraft,stand,observations=None:(
        {'route_id':'short-blocked','rank':1,'nodes':['F2','G2'],'points':points,
         'distance_m':100.,'clear_distance_m':20.,'blocked_by':['TAXI']},
        {'route_id':'clear-alternative','rank':2,'nodes':['F2','G2'],'points':points,
         'distance_m':130.,'clear_distance_m':130.,'blocked_by':[]})
    e._assign_landed_gates(e.time_s)
    phase=next(p for p in a.route.phases if p.stage=='gate_in')
    assert c.stand=='G2'
    assert phase.detail['vertiport_route_id']=='clear-alternative'
    assert phase.detail['vertiport_route_rank']==2


def test_two_clear_routes_choose_shorter_taxi_time_and_keep_the_offered_route_after_contact():
    engine, aircraft = airborne()
    aircraft.clearance.used_s = engine.time_s
    for stand in engine._stands_of('VP2'):
        if stand != 'G2':
            engine.psu.take_stand('VP2', stand, 'parked-' + stand)
    phase = engine._arrival_candidate(aircraft, 'G2')
    start, end = phase.points[0][:2], phase.points[-1][:2]
    aircraft.index = next(i for i,p in enumerate(aircraft.route.phases) if p.stage == 'gate_in')
    aircraft.phase = 'gate_in'
    aircraft.place(*phase.points[0], 0.)
    aircraft.speed_mps = 0.
    routes = [
        dict(route_id='detour', rank=1, nodes=['F2','other','G2'], distance_m=400.,
             clear_distance_m=400., blocked_by=[], points=[start, (start[0]+.002, start[1]), end]),
        dict(route_id='direct', rank=2, nodes=['F2','G2'], distance_m=50., clear_distance_m=50.,
             blocked_by=[], points=[start, end]),
    ]
    engine._arrival_ground_proposals = lambda aircraft, stand, observations=None: routes
    engine._assign_landed_gates(engine.time_s)
    chosen = aircraft.route.phases[aircraft.index]
    assert chosen.detail['taxi_nodes'] == ['F2','G2']
    assert chosen.detail['vertiport_route_id'] == 'direct'
    assert chosen.detail['taxi_waypoints'] == (start, end)
    before = len(chosen.points)
    engine._start_ground(aircraft, engine.time_s)
    assert len(aircraft.route.phases[aircraft.index].points) == before
    event = next(e for e in engine.events if e['kind'] == 'arrival_gate_assigned')
    assert event['expected_taxi_s'] > 0 and event['route_id'] == 'direct'


def test_future_approach_is_a_real_wait_and_old_denial_does_not_linger():
    e,a=airborne();predict(e,a);a.clearance.approach_s=e.time_s+60
    assert manual.request(e,'A1','approach')['state']=='hold'
    assert not manual.advisory(e,'A1')['procedure']['next']['enabled']
    predict(e,a)
    g=manual.advisory(e,'A1')['procedure']
    assert g['next']['enabled'] and '60초' not in g['reason']


def test_hold_revokes_approach_and_landing_permissions():
    e,a=airborne();predict(e,a);manual.request(e,'A1','approach')
    manual.request(e,'A1','hold')
    assert a.clearance.approach_started_s is None
    assert 'landing_cleared_s' not in a.external
    assert manual.request(e,'A1','landing')['state']=='hold'


def test_predecessor_headway_and_actual_pad_release_are_not_bypassed():
    e,a=airborne();predict(e,a);c=a.clearance
    from copy import copy
    other=copy(c);other.flight_id='OTHER';other.approach_started_s=e.time_s-1
    other.cleared_s=e.time_s-1;other.stand='G_OTHER'
    e.psu._clearances[('OTHER','arrival')]=other
    g=manual.advisory(e,'A1')['procedure']
    assert not g['next']['enabled'] and '간격' in g['reason']
    assert manual.request(e,'A1','approach')['state']=='hold'
    e.time_s+=e.policy['psu']['approach_headway_s'];predict(e,a)
    assert manual.request(e,'A1','approach')['state']=='granted'
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    answer=manual.request(e,'A1','landing')
    assert answer['state']=='hold' and '선행 기체' in answer['reason']
    other.released_s=e.time_s
    assert manual.request(e,'A1','landing')['state']=='granted'


def test_final_permission_rechecks_new_conflict_and_never_fabricates_touchdown():
    e,a=airborne();predict(e,a);manual.request(e,'A1','approach')
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    manual.request(e,'A1','landing')
    e._active_pads[(a.clearance.vertiport,a.clearance.fato)]='OTHER'
    g=manual.advisory(e,'A1')['procedure']
    assert g['stage']=='착륙 허가 보류' and not g['next']['enabled']
    assert 'landing_cleared_s' not in a.external
    assert manual.request(e,'A1','report_landed')['state']=='refused'


def test_final_hold_names_the_same_pad_and_blocking_aircraft():
    e,a=airborne();predict(e,a);manual.request(e,'A1','approach')
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    e.flights['OTHER']={'flight_id':'OTHER','aircraft_id':'UAM0057',
                        'origin':a.clearance.vertiport,'destination':'VP9'}
    e.flights=e.flights  # C++ reads the table when it is set, not every time somebody writes into it
    e._active_pads[(a.clearance.vertiport,a.clearance.fato)]='OTHER'
    answer=manual.request(e,'A1','landing')
    assert answer['state']=='hold'
    assert f'{a.clearance.fato} 출발편 UAM0057 점유 대기' in answer['reason']
    assert '최종 하강 금지' in answer['reason']


def test_request_is_idempotent_and_does_not_move_the_aircraft():
    e,a=airborne();predict(e,a)
    pose=(a.latitude,a.longitude,a.altitude)
    assert manual.request(e,'A1','approach')['state']=='granted'
    started=a.clearance.approach_started_s
    e.time_s+=1
    assert manual.request(e,'A1','approach')['state']=='granted'
    assert a.clearance.approach_started_s==started
    assert (a.latitude,a.longitude,a.altitude)==pose


def test_approach_request_is_available_over_existing_http_endpoint():
    from tests.web_live.test_manual_assignment import loaded,client_of
    session,_=loaded();e,a=airborne();predict(e,a)
    session.engine=e
    client=client_of(session)
    response=client.post('/api/simulation/scenario/manual/A1/request',json={'kind':'approach'})
    assert response.status_code==200 and response.json()['state']=='granted'
    answer=client.get('/api/simulation/scenario/manual/A1').json()
    assert answer['procedure']['version']==2
    assert answer['procedure']['next']['kind']=='landing'


def test_manual_initial_approach_does_not_claim_departure_capacity_but_landing_does():
    e,a=airborne();predict(e,a)
    blocked=SimpleNamespace(granted=False,reason='이륙 FATO 보호 대기 · 1/2개만 유지')
    e._arrival_departure_capacity=lambda *args:blocked
    answer=manual.request(e,'A1','approach')
    assert answer['state']=='granted'
    assert a.clearance.final_authorized_s is None
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    answer=manual.request(e,'A1','landing')
    assert answer['state']=='hold' and '이륙 FATO 보호' in answer['reason']


def test_manual_initial_approach_uses_entry_prefix_not_final_terminal_volume():
    e,a=airborne();predict(e,a)
    remaining=e._compute_remaining_native(a,include_queue=False)
    prefix=e._arrival_entry_route(a,remaining)
    assert prefix is not None
    assert manual.request(e,'A1','approach')['state']=='granted'
    claim=e._terminal.claims[(a.flight['flight_id'],'arrival')]
    assert claim['route'].key==prefix.key
    assert a.clearance.final_authorized_s is None


def test_landing_recheck_keeps_final_authority_despite_later_capacity_change():
    e,a=airborne();predict(e,a)
    assert manual.request(e,'A1','approach')['state']=='granted'
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    assert manual.request(e,'A1','landing')['state']=='granted'
    when=a.clearance.final_authorized_s
    assert when==e.time_s
    e._arrival_departure_capacity=lambda *args:SimpleNamespace(
        granted=False,reason='이륙 FATO 보호 대기')
    assert manual.request(e,'A1','landing')['state']=='granted'
    assert a.clearance.final_authorized_s==when
    assert e._active_pad_owner((a.clearance.vertiport,a.clearance.fato))==a.flight['flight_id']


def test_manual_hold_does_not_abandon_final_fato_exclusivity():
    e,a=airborne();predict(e,a)
    assert manual.request(e,'A1','approach')['state']=='granted'
    p=procedure.pad_point(e,a.flight,'arrival');place(e,a,(p[0],p[1],p[2]+15),True)
    assert manual.request(e,'A1','landing')['state']=='granted'
    when=a.clearance.final_authorized_s
    answer=manual.request(e,'A1','hold')
    assert answer['state'] in ('accepted','holding','granted')
    assert a.clearance.final_authorized_s==when
    assert e._active_pad_owner((a.clearance.vertiport,a.clearance.fato))==a.flight['flight_id']
    assert manual.request(e,'A1','landing')['state']=='granted'
    assert a.clearance.final_authorized_s==when
