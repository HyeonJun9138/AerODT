"""A stopped return's future corridor must not imprison a yielding follower."""
from copy import deepcopy
import math
from types import SimpleNamespace

import pytest

from digital_twin.simulation.holding_queue import HoldingQueue


def point(north, east, altitude=330.):
    return (37.+north/111320., 127.+east/(111320.*math.cos(math.radians(37.))), altitude)


def stopped_leader():
    q = HoldingQueue()
    a, b = point(0, 0), point(200, 20)
    q.reservations['A'] = dict(owner='A', state='returning', return_hold=a,
        movement_target=a, target=point(1100, -400, 52), rejoin=point(1000, 0, 42))
    q.reservations['B'] = dict(owner='B', state='blocked',
        target=point(1100, 400, 52), rejoin=point(1000, 20, 42))
    observations = [dict(owner='A', position=a, velocity=(0., 0., 0.)),
                    dict(owner='B', position=b, velocity=(0., 0., 0.))]
    return q, observations


def clear(q, observations, target, origin=None):
    b = next(o for o in observations if o['owner']=='B')
    return q.transfer_clear('B', origin or b['position'], target, observations, 120, 45, 35)


@pytest.mark.parametrize('reverse', [False, True])
def test_level_follower_can_vacate_paused_future_corridor_without_releasing_leaders_claim(reverse):
    q, observations = stopped_leader()
    if reverse:
        observations.reverse()
    before = deepcopy(q.reservations)
    assert clear(q, observations, point(200, 200))
    assert q.reservations == before
    assert not clear(q, observations, q.reservations['A']['rejoin'])


@pytest.mark.parametrize('target', [point(200, -160), point(200, 100),
    point(200, 200, 310), point(-150, 200), point(1000, 0, 42)])
def test_escape_cannot_cross_corridor_remain_inside_descend_or_steal_merge(target):
    q, observations = stopped_leader()
    assert not clear(q, observations, target)


@pytest.mark.parametrize('change', ['moving', 'braking', 'unsettled', 'unknown_follower'])
def test_escape_requires_an_observed_settled_paused_leader_and_assigned_follower(change):
    q, observations = stopped_leader()
    if change=='moving':
        q.reservations['A'].pop('return_hold')
        q.reservations['A']['movement_target'] = q.reservations['A']['rejoin']
    elif change=='braking':
        observations[0]['velocity'] = (0., 2., 0.)
    elif change=='unsettled':
        q.reservations['A']['return_hold'] = point(30, 0)
    else:
        q.reservations.pop('B')
    assert not clear(q, observations, point(200, 200))


def test_escape_cannot_be_granted_using_a_hypothetical_detour_origin():
    q, observations = stopped_leader()
    observations[1]['position'] = point(200, -200)
    assert not clear(q, observations, point(200, 200), origin=point(200, 20))


@pytest.mark.parametrize('blocker', ['body', 'unknown', 'bay', 'moving_path'])
def test_escape_still_screens_real_bodies_bays_and_active_movement(blocker):
    q, observations = stopped_leader()
    if blocker=='body':
        observations[1]['position'] = point(0, 20)
        # A diverging close exit is now allowed; crossing the stopped body is not.
        target = point(0, -180)
    else:
        target = point(200, 200)
        if blocker=='bay':
            q.reservations['C'] = dict(state='holding', target=point(200, 200))
        elif blocker=='unknown':
            observations.append(dict(owner='C', position=point(200, 200)))
        else:
            observations.append(dict(owner='C', position=point(400, 200)))
            q.reservations['C'] = dict(state='moving', target=point(400, 400),
                movement_target=point(0, 200))
    assert not clear(q, observations, target)


def magok_stalled():
    # Single GET snapshot 09:08:54, VP015, 2026-09-24. No live/log dependency.
    data = [
        ('FPL000253', (37.59154586691934,126.81009771478712,334.33855674078455),
         (37.562766139885014,126.7907807,52.), (37.5643831,126.7907807,42.),
         'returning', (0.,0.,0.)),
        ('FPL000319', (37.586958808453765,126.79374033408567,321.29342957311394),
         (37.5643885,126.7932069939392,52.), (37.5643885,126.7911671,42.),
         'moving', (.06065407374,.73504018705,.0081327328)),
        ('FPL000233', (37.590325570875805,126.80916779558468,355.7938413183622),
         (37.5640769,126.78874761459316,52.), (37.5640769,126.7907875,42.),
         'blocked', (0.,0.,.00885493914)),
        ('FPL000245', (37.59019670617784,126.80911364415302,363.93532442204673),
         (37.56293883653779,126.79261631690663,52.), (37.5640822,126.7911739,42.),
         'blocked', (0.,0.,.00885493914)),
    ]
    q = HoldingQueue()
    observations = []
    for owner, position, target, rejoin, state, velocity in data:
        q.reservations[owner] = dict(owner=owner, port='VP015', slot=owner,
            target=target, rejoin=rejoin, state=state, assigned_s=0, move_start=position)
        observations.append(dict(owner=owner, position=position, velocity=velocity))
    q.reservations['FPL000253'].update(
        return_hold=(37.591545866917585,126.8100977147851,334.31232723913115),
        movement_target=(37.591545866917585,126.8100977147851,334.31232723913115))
    q.reservations['FPL000319']['movement_target'] = (
        37.58695874092775,126.7932069939392,321.29244187741637)
    return q, observations


@pytest.mark.parametrize('owner,bearing', [('FPL000245', 270), ('FPL000233', 300)])
def test_recorded_magok_blocked_follower_has_a_level_escape(owner, bearing):
    q, observations = magok_stalled()
    position = next(o['position'] for o in observations if o['owner']==owner)
    angle = math.radians(bearing)
    target = (position[0]+180*math.cos(angle)/111320.,
              position[1]+180*math.sin(angle)/(111320.*math.cos(math.radians(position[0]))), position[2])
    assert q.transfer_clear(owner, position, target, observations, 120, 45, 35)


def test_moving_claim_does_not_hide_actual_residual_velocity():
    q = HoldingQueue()
    q.reservations['A'] = dict(state='moving', target=point(0, -400),
                              movement_target=point(0, -400))
    observations = [dict(owner='A', position=point(0, 0), velocity=(0., 10., 0.))]
    # The intended westbound move is clear, but actual eastbound speed crosses B.
    assert not q.transfer_clear('B', point(-200, 250), point(200, 250), observations, 120, 45, 35)


@pytest.mark.parametrize('order', [('FPL000245','FPL000233'), ('FPL000233','FPL000245')])
def test_engine_selects_one_recorded_escape_without_releasing_approach_or_changing_pose(order):
    from test_scenario_engine import engine_of, row
    q, observations = magok_stalled()
    e = engine_of(*(row(o['owner'],o['owner'],'VP1','VP2','06:30:00',
                       stand=f'G{i+1}',arrival_stand=f'G{i+1}') for i,o in enumerate(observations)),
                  elevation=lambda lon,lat:0)
    e.psu.waiting=q
    # Use the recorded facility's already-assigned bays. Selection/separation,
    # commands and authority remain the real engine, not a mocked clearance.
    e._queue_candidates=lambda a:[(q.reservations[a.flight['flight_id']]['slot'],
                                   q.reservations[a.flight['flight_id']]['target'])]
    try:
        for o in observations:
            key=o['owner']; a=e.aircraft[key]; a.flight=e.flights[key]; a.route=e.route(a.flight)
            a.route.phases[a.route.landing_index].points[0]=q.reservations[key]['rejoin']
            a.index,a.phase=a.route.descent_index,'hold'
            a.latitude,a.longitude,a.altitude=o['position']
            a.speed_mps=math.hypot(*o['velocity'][:2]); a.climb_mps=o['velocity'][2]
            a.telemetry={'north_mps':o['velocity'][0],'east_mps':o['velocity'][1]}
            a.clearance=SimpleNamespace(approach_started_s=e.time_s-60 if key=='FPL000253' else None,
                                        sequence=1,holding_assignment=None)
        before={key:(a.latitude,a.longitude,a.altitude) for key,a in e.aircraft.items()}
        leader=e.aircraft['FPL000253']; stop=q.reservations['FPL000253']['return_hold']
        assert not e._queue_return_clear(leader)
        assert e._queue_instruction(leader,True,e.time_s,.2,pause_return=True)==(True,stop)
        first=e.aircraft[order[0]]
        active,target=e._queue_instruction(first,True,e.time_s,.2)
        assert active and math.dist(target[:2],before[order[0]][:2])>.001
        assert target[2]==first.altitude and first.clearance.approach_started_s is None
        assert q.reservations[order[0]]['state']=='moving'
        # The other pre-existing close body cannot start a crossing transfer
        # once the first exit is commanded, irrespective of fleet iteration.
        second=e.aircraft[order[1]]
        assert e._queue_instruction(second,True,e.time_s,.2)==(True,before[order[1]])
        assert q.reservations[order[1]]['state']=='blocked'
        assert q.reservations['FPL000253']['return_hold']==stop
        assert not e._queue_return_clear(leader)
        assert before=={key:(a.latitude,a.longitude,a.altitude) for key,a in e.aircraft.items()}
    finally:
        e.close()


def test_level_escape_continues_after_engine_labels_it_as_returning():
    from test_scenario_engine import engine_of, row
    q, observations = stopped_leader()
    # B's own entry is outside A's future corridor, not a competing merge.
    q.reservations['B']['rejoin']=point(200,180,42)
    e=engine_of(row('A','A','VP1','VP2','06:30:00'),
                row('B','B','VP1','VP2','06:30:00',stand='G3',arrival_stand='G4'),
                elevation=lambda lon,lat:0)
    e.psu.waiting=q
    try:
        for o in observations:
            key=o['owner'];a=e.aircraft[key];a.flight=e.flights[key];a.route=e.route(a.flight)
            a.index,a.phase=a.route.descent_index,'hold'
            a.latitude,a.longitude,a.altitude=o['position']
            a.speed_mps=a.climb_mps=0.;a.telemetry={'north_mps':0.,'east_mps':0.}
            a.clearance=SimpleNamespace(approach_started_s=e.time_s-60,sequence=1,holding_assignment=None)
            q.reservations[key].update(port='VP2',slot=key,assigned_s=0)
        b=e.aircraft['B']
        assert e._queue_return_clear(b)
        active,target=e._queue_instruction(b,False,e.time_s,.2)
        assert active and target==point(200,180)
        assert q.reservations['B']['state']=='returning'
        # Feed the next observed pose; never let an intent write actual pose.
        b.latitude,b.longitude,b.altitude=point(200,20.05)
        assert e._queue_return_clear(b), 'the same checked exit was cancelled at the state transition'
        assert e._queue_instruction(b,False,e.time_s+.2,.2)==(True,target)
        assert 'return_hold' not in q.reservations['B']
    finally:
        e.close()
