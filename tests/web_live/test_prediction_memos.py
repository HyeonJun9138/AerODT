"""Prediction-path reuse must give exactly the answers of the code it replaced.

Four changes are checked against verbatim copies of the code they replaced:
the pilot-policy items in the per-step ETA key are reused while the policy is
unchanged; the final-gate ETA without a holding reservation is the step's own
ETA entry; the final-gate flag behind an arrival-gate deadline is computed only
once the gate check reads that deadline; and traffic awareness computes each
pair's offset, velocity and closest approach once per call.
"""
import copy
import math
import random
from types import SimpleNamespace

import pytest

from engine.simulation import psu_sequencing
from engine.simulation.scenario_engine import Phase, Route, ScenarioEngine
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots
from solutions.aam.integrated_operations.mission import traffic_awareness
from solutions.aam.integrated_operations.mission.traffic_awareness import (
    TrafficAwareness, arrival_priority, arriving, relative, resumed_approach, velocity)
from test_scenario_engine import engine_of, row


def reference_key(engine, aircraft):
    """The per-step ETA key as _remaining_native built it before, verbatim."""
    policy = engine.policy['pilot']
    reservation = ()
    psu = getattr(engine, 'psu', None)
    flight = getattr(aircraft, 'flight', None)
    if psu is not None and flight:
        reservation = tuple((psu.waiting.reservations.get(flight['flight_id']) or {}).get('rejoin',()))
    return (aircraft.route, aircraft.index, aircraft.latitude, aircraft.longitude,
            aircraft.altitude, int(aircraft.telemetry.get('segment_index', 0)),
            tuple(aircraft.telemetry.get('velocity_ned_mps') or ()),
            aircraft.telemetry.get('tilt_deg'), getattr(aircraft, 'heading', 0.),
            tuple(sorted(policy.items())),
            policy['approach_horizontal_speed_mps'], policy['landing_rate_mps'],
            policy['descent_rate_mps'], policy['climb_rate_mps'],
            reservation)


def reference_remaining(engine, aircraft):
    cache = getattr(engine, '_remaining_step_cache', None)
    if cache is None:
        return engine._compute_remaining_native(aircraft)
    key = reference_key(engine, aircraft)
    if key not in cache:
        cache[key] = engine._compute_remaining_native(aircraft)
    return cache[key]


def reference_final(engine, aircraft):
    """_at_final_gate before the change, verbatim."""
    r=engine.psu.waiting.reservations.get(aircraft.flight['flight_id'])
    return bool(r and r.get('final_gate')) or aircraft.index>=aircraft.route.landing_index or (
        engine._compute_remaining_native(aircraft,include_queue=False)<=engine.policy['psu']['final_guard_s'])


PILOT = {'approach_horizontal_speed_mps': 10., 'landing_rate_mps': 1.2, 'descent_rate_mps': 2.54,
         'climb_rate_mps': 8., 'approach_brake_mps2': .7, 'traffic_horizontal_m': 120.,
         'pilot_self_hold': True, 'hold_speed_mps': 8.}


def counting_engine(seed_policy):
    engine = object.__new__(ScenarioEngine)
    engine.policy = {'pilot': dict(seed_policy)}
    engine.psu = SimpleNamespace(waiting=SimpleNamespace(reservations={}))
    calls = []
    # The value tells how many calculations ran before it: equal answer
    # sequences mean the cache hit and missed at exactly the same calls.
    engine._compute_remaining_native = lambda aircraft: calls.append(1) or float(len(calls))
    return engine, calls


def simple_route(key='r'):
    cruise = Phase('cruise', 'route', [(37., 127., 300.), (37.01, 127., 300.), (37.02, 127., 300.)], 80., 50.)
    landing = Phase('landing', 'land', [(37.02, 127., 300.), (37.02, 127., 0.)], 30., 1.)
    return Route(key, [cruise, landing], {}, {})


def test_policy_items_are_reused_only_while_the_policy_compares_equal():
    rng = random.Random(20261123)
    new, new_calls = counting_engine(PILOT)
    old, old_calls = counting_engine(PILOT)
    old._remaining_native = lambda aircraft: reference_remaining(old, aircraft)
    aircraft = {side: SimpleNamespace(route=simple_route(), flight={'flight_id': 'F'}, index=0, latitude=37.,
                                      longitude=127., altitude=300., heading=0., telemetry={'segment_index': 0})
                for side in ('new', 'old')}
    engines = {'new': new, 'old': old}
    nan = {'new': float('nan'), 'old': float('nan')}
    answers = {'new': [], 'old': []}
    for _ in range(4000):
        choice = rng.randrange(17)
        value = rng.choice((1., 2., 2.5, 10.))
        name = rng.choice(sorted(PILOT))
        extra = rng.choice(('x', 'y', 'z'))
        position = rng.uniform(-1e-3, 1e-3)
        flag = rng.random() < .5
        segment = rng.randrange(2)
        for side in ('new', 'old'):
            engine, a = engines[side], aircraft[side]
            pilot = engine.policy['pilot']
            if choice == 0:
                pilot[name] = value
            elif choice == 1 and isinstance(pilot.get(name), float) and float(pilot[name]).is_integer():
                pilot[name] = int(pilot[name])  # equal value, other type
            elif choice == 2 and name in pilot and not isinstance(pilot[name], bool):
                pilot[name] = float(str(pilot[name]))  # equal value, new object
            elif choice == 3:
                pilot[extra] = value
            elif choice == 4:
                pilot.pop(extra, None)
            elif choice == 5:
                pilot['nan'] = nan[side]  # the same NaN object stays equal by identity
            elif choice == 6:
                nan[side] = float('nan')  # a new NaN object never equals the old one
                pilot['nan'] = nan[side]
            elif choice == 7:
                engine.policy = {'pilot': dict(pilot)}
            elif choice == 8:
                engine.policy['pilot'] = dict(pilot)
            elif choice == 9:
                a.latitude = 37. + position
            elif choice == 10:
                a.telemetry = dict(a.telemetry, segment_index=segment)
            elif choice == 11:
                a.telemetry = dict(a.telemetry, velocity_ned_mps=[value, 0., 0.] if flag else None)
            elif choice == 12:
                a.route = simple_route()
            elif choice == 13:
                engine.psu.waiting.reservations = ({'F': {'rejoin': (37., 127., value), 'state': 'assigned'}}
                                                   if flag else {})
            elif choice == 14:
                engine._remaining_step_cache = {}
            elif choice == 15:
                engine._remaining_step_cache = None
            else:
                a.heading = value
            # The same random draws drove both sides; draw nothing per side.
        for side in ('new', 'old'):
            engine, a = engines[side], aircraft[side]
            cache = getattr(engine, '_remaining_step_cache', None)
            before = None if cache is None else len(cache)
            answers[side].append(engine._remaining_native(a))
            if side == 'new' and cache is not None and len(cache) != before:
                # A miss stores the key: it must equal the sorted-policy key.
                assert list(cache)[-1] == reference_key(engine, a)
    assert answers['new'] == answers['old']
    assert len(new_calls) == len(old_calls)
    assert len(new_calls) < 4000  # the run exercised hits, not only misses


def native_like_engine(pilots, guard):
    engine = object.__new__(ScenarioEngine)
    engine.policy = {'pilot': dict(PILOT), 'psu': {'final_guard_s': guard}}
    engine.psu = SimpleNamespace(waiting=SimpleNamespace(reservations={}))
    engine.pilots = pilots
    return engine


def eta_route(key='eta'):
    cruise = [(37., 127., 300.), (37.01, 127., 300.), (37.02, 127.01, 300.)]
    end = cruise[-1]
    return Route(key, [
        Phase('cruise', 'route', cruise, 100., 50.),
        Phase('descent', 'approach', [end, (end[0]+.002, end[1], 60.)], 60., 10.),
        Phase('landing', 'down', [(end[0]+.002, end[1], 60.), (end[0]+.002, end[1], 0.)], 50., 1.2),
        Phase('gate_in', 'taxi', [(end[0]+.002, end[1], 0.), (end[0]+.0021, end[1], 0.)], 30., 2.),
    ], {}, {}, 'quad_tilt1600')


@pytest.mark.parametrize('estimator', [False, True])
def test_final_gate_eta_without_a_reservation_is_the_steps_own_eta(estimator):
    rng = random.Random(7 + estimator)
    pilots = ScenarioPilots(object(), policy=dict(PILOT)) if estimator else None
    try:
        for trial in range(600):
            guard = rng.choice((5., 30., 45., 120., 400.))
            new, old = native_like_engine(pilots, guard), native_like_engine(pilots, guard)
            route = eta_route()
            a = SimpleNamespace(route=route, flight={'flight_id': 'F'}, index=rng.randrange(4),
                                latitude=37.+rng.uniform(0., .022), longitude=127.+rng.uniform(0., .01),
                                altitude=rng.uniform(40., 320.), heading=rng.uniform(-180., 180.),
                                telemetry={'segment_index': rng.randrange(3)}, airborne=True, external=None,
                                speed_mps=10.)
            if rng.random() < .5:
                a.telemetry['velocity_ned_mps'] = (rng.uniform(-30., 30.), rng.uniform(-30., 30.), rng.uniform(-3., 3.))
            if rng.random() < .3:
                a.telemetry['tilt_deg'] = rng.choice((0., 45., 90.))
            kind = rng.randrange(5)
            reservation = (None if kind < 2 else
                           {'state': 'enroute', 'rejoin': (37.02, 127.01, 300.)} if kind == 2 else
                           {'state': 'assigned', 'rejoin': (37.021, 127.012, 280.)} if kind == 3 else
                           {'state': 'returning', 'rejoin': (37.02, 127.01, 300.), 'final_gate': True})
            if rng.random() < .15:
                a.external = {'flight_id': 'F', 'departed': True}
            twin = copy.deepcopy(a)
            for engine, aircraft in ((new, a), (old, twin)):
                if reservation is not None:
                    engine.psu.waiting.reservations['F'] = copy.deepcopy(reservation)
                mode = trial % 3
                engine._remaining_step_cache = None if mode == 0 else {}
                if mode == 2:
                    # Earlier in the step something already asked for this ETA.
                    reference_remaining(engine, aircraft)
            if rng.random() < .1:
                new._remaining_native = lambda aircraft: -1e9  # an instance override is never consulted
            got, expected = new._at_final_gate(a), reference_final(old, twin)
            assert type(got) is bool and got is expected
            assert a.external == twin.external  # a hand-flown projection still records its progress
            if (new._remaining_step_cache is not None and '_remaining_native' not in vars(new)
                    and not a.external):
                # Every entry left in the step cache is still the value its key computes.
                assert new._remaining_native(a) == old._compute_remaining_native(twin)
    finally:
        if pilots is not None:
            pilots.close()


def landed_engine():
    engine = engine_of(row('F', 'A', 'VP1', 'VP2', '06:30:00'),
                       row('B', 'B', 'VP2', 'VP1', '09:00:00', stand='G2'))
    a, b = engine.aircraft.values()
    engine._maybe_depart(a, engine.time_s)
    engine.psu.leave_stand('VP2', 'G2', 'B')
    a.clearance = engine.psu.request_arrival(flight_id='F', vertiport='VP2', fato='F2', stand='G2',
                                             earliest_s=100, now_s=0)
    # Stopped taxi traffic near G2: the gate check takes its reassignment path.
    b.flight = engine.flights['B']; b.phase = 'gate_out'; b.speed_mps = 0
    return engine, a


def outcome(engine, aircraft):
    return (aircraft.clearance.as_dict(), aircraft.route.key, aircraft.route.arrival, aircraft.gate_revision,
            [(e['kind'], e.get('stand'), e.get('reason')) for e in engine.events],
            {stand: engine.psu._stands.reservation('VP2', stand) for stand in engine._stands_of('VP2')})


@pytest.mark.parametrize('deadline', [None, 'late', 'early'])
def test_lazy_gate_deadline_equals_the_eager_deadline(deadline):
    lazy, a = landed_engine()
    eager, b = landed_engine()
    try:
        value = {None: None, 'late': lazy.time_s+600., 'early': lazy.time_s+1.}[deadline]
        asked = []
        observed = tuple(lazy._ground_observations())
        got = lazy._ensure_arrival_gate(a, lazy.time_s, observed, clear_by=lambda: asked.append(1) or value)
        expected = eager._ensure_arrival_gate(b, eager.time_s, tuple(eager._ground_observations()), clear_by_s=value)
        assert asked == [1]
        assert got == expected
        assert outcome(lazy, a) == outcome(eager, b)
    finally:
        lazy.close()
        eager.close()


def test_gate_deadline_is_not_computed_on_the_early_returns():
    engine = engine_of(row('F', 'A', 'VP1', 'VP2', '06:30:00'))
    try:
        a = engine.aircraft['A']
        engine._maybe_depart(a, engine.time_s)

        def never():
            raise AssertionError('the deadline is not read on this path')

        a.clearance = None
        assert engine._ensure_arrival_gate(a, engine.time_s, clear_by=never) is False
        a.clearance = engine.psu.request_arrival(flight_id='F', vertiport='VP2', fato='F2', stand='G2',
                                                 earliest_s=100, now_s=0, defer_stand=True)
        assert a.clearance.deferred_stand and a.clearance.used_s is None
        assert engine._ensure_arrival_gate(a, engine.time_s, clear_by=never) is True
        a.clearance.used_s = engine.time_s
        assert a.clearance.stand is None
        assigned = []
        engine._assign_landed_gates = lambda now, observations=None: assigned.append(now)
        assert engine._ensure_arrival_gate(a, engine.time_s, clear_by=never) is False
        assert assigned == [engine.time_s]
        a.clearance.state = psu_sequencing.REFUSED
        assert engine._ensure_arrival_gate(a, engine.time_s, clear_by=never) is False
    finally:
        engine.close()


def test_refresh_predictions_reads_the_final_flag_only_through_the_deadline(monkeypatch):
    """With a GATE deferred to touchdown an airborne arrival never reads the deadline."""
    engine = engine_of(row('F', 'A', 'VP1', 'VP2', '06:30:00'))
    try:
        a = engine.aircraft['A']
        engine._maybe_depart(a, engine.time_s)
        a.phase = 'descent'; a.index = a.route.descent_index
        a.clearance = engine.psu.request_arrival(flight_id='F', vertiport='VP2', fato='F2', stand='G2',
                                                 earliest_s=100, now_s=0, defer_stand=True)
        engine.pilots = SimpleNamespace(close=lambda: None)
        engine.ground_control = engine.ground_control or SimpleNamespace(release=lambda *a, **k: None)
        engine.policy['psu']['predictive_arrivals'] = True
        calls = []
        real = ScenarioEngine._at_final_gate
        monkeypatch.setattr(ScenarioEngine, '_at_final_gate',
                            lambda self, aircraft: calls.append(aircraft.aircraft_id) or real(self, aircraft))
        engine._remaining_step_cache = {}
        engine._refresh_predictions(engine.time_s)
        assert calls == []
        a.external = {'flight_id': 'F', 'departed': True}
        engine._refresh_predictions(engine.time_s)
        assert calls == ['A']  # a hand-flown arrival keeps the eager call
    finally:
        engine._remaining_step_cache = None
        engine.close()


# --------------------------------------------------------------------------
# TrafficAwareness: the pair terms are computed once per commands() call.
# The original algorithm, frozen on 2026-11-23, is the exactness oracle.

def reference_closest(a, b, horizon, own_velocity=None):
    p = relative(a, b)
    av, bv = own_velocity or velocity(a), velocity(b)
    v = tuple(y-x for x, y in zip(av, bv))
    vv = v[0]**2+v[1]**2
    t = max(0.0, min(horizon, -(p[0]*v[0]+p[1]*v[1])/vv)) if vv > 1e-6 else 0.0
    return t, math.hypot(p[0]+v[0]*t, p[1]+v[1]*t), abs(p[2]+v[2]*t)


class ReferenceTrafficAwareness:
    def __init__(self):
        self.previous = {}

    def commands(self, observations, policy, now_s):
        result = {}
        if not policy.get('traffic_avoidance', True):
            self.previous.clear()
            return result
        horizon = policy.get('traffic_lookahead_s', 35.0)
        horizontal = policy.get('traffic_horizontal_m', 120.0)
        vertical = policy.get('traffic_vertical_m', 45.0)
        release = policy.get('traffic_clear_s', 8.0)
        self_hold = policy.get('pilot_self_hold', True)
        rows = sorted(observations, key=lambda row: row['aircraft_id'])
        for own in rows:
            conflicts = []
            ignored_assigned = set()
            old = self.previous.get(own['aircraft_id'], {})
            resume = resumed_approach(own, policy, horizon) if (
                arriving(own) and own['phase'] == 'hold' and old.get('action') == 'yield') else None
            for other in rows:
                if other is own:
                    continue
                # Once the lower-priority arrival owns a PSU holding assignment,
                # all of its movement is screened by the queue transfer check.
                # Keeping that yielding aircraft as a reason for the committed
                # leader to ``wait_clear`` creates a closed loop: the leader
                # waits for the follower, while the follower correctly waits
                # for the leader. Holding-bay candidates and every transfer are
                # screened against the approach traffic, so the leader may keep
                # vacating the corridor while the follower remains controlled.
                if (arriving(own) and arriving(other)
                        and own.get('destination') == other.get('destination')
                        and arrival_priority(own) < arrival_priority(other)
                        and other.get('psu_holding_assigned')):
                    ignored_assigned.add(other['aircraft_id'])
                    continue
                # Broad phase also bounds the effect of distant unrelated traffic.
                if math.hypot(*relative(own, other)[:2]) > horizontal + horizon * (
                        max(own.get('speed_mps', 0), math.hypot(*resume[0][:2]) if resume else 0) + other.get('speed_mps', 0)):
                    continue
                t, h, v = reference_closest(own, other, horizon)
                if h < horizontal and v < vertical:
                    conflicts.append((t, h, other))
                elif resume:
                    # A stopped follower must not be released just because its
                    # present velocity is zero. Check its intended re-entry,
                    # both descending and while waiting for rotor readiness.
                    candidate, duration = resume
                    for intended in (candidate, (candidate[0], candidate[1], 0.0)):
                        rt, rh, rv = reference_closest(own, other, duration, intended)
                        if rh < horizontal and rv < vertical:
                            conflicts.append((rt, rh, other))
                            break
            identifier = own['aircraft_id']
            if not conflicts:
                old = self.previous.get(identifier)
                if old and now_s - old['observed_s'] < release and own['phase'] in ('cruise', 'descent', 'hold'):
                    assigned_follower_cleared = old.get('traffic_id') in ignored_assigned
                    restrictive = old['action'] in ('yield', 'wait_clear')
                    result[identifier] = dict(old,
                        action=('recover' if assigned_follower_cleared else
                                old['action'] if restrictive else 'recover'),
                        reason=('후속기 PSU 대기점 배정 확인, 접근 재개' if assigned_follower_cleared else
                                '교통 해소 연속 확인 중, 현재 대기 유지' if restrictive else
                                '교통 해소 확인 후 항로 복귀'))
                continue
            arrival_conflicts = [item for item in conflicts
                if (arriving(own) and arriving(item[2])
                    and own.get('destination') == item[2].get('destination'))]
            predecessors = [item for item in arrival_conflicts if arrival_priority(item[2]) < arrival_priority(own)]
            # A follower leaves or stops clear of the common approach. The
            # strict leader must keep vacating it: stopping the leader until a
            # stationary follower moves can produce A waits for B waits for C,
            # even though every FATO is empty.
            relevant = predecessors or conflicts
            t, h, threat = min(relevant, key=lambda row: (row[0], row[1], row[2]['aircraft_id']))
            command = {'action': 'monitor', 'right_m': 0.0, 'speed_factor': 1.0,
                       'traffic_id': threat['aircraft_id'], 'cpa_s': round(t, 1),
                       'miss_m': round(h, 1), 'observed_s': now_s,
                       'reason': '예상 근접, 진로 확인'}
            if arrival_conflicts and len(arrival_conflicts) == len(conflicts):
                if predecessors:
                    command.update(action='yield', reason='PSU 선행편 우선, 분리 대기 지점 이동')
                else:
                    command.update(action='monitor', reason='후속기 양보 지시, 선행편 접근 계속')
            elif own['phase'] == 'cruise':
                offset = min(policy.get('traffic_right_m', 35.0), max(0, own.get('right_room_m', 0)))
                retained=min(offset,self.previous.get(identifier,{}).get('right_m',0.0))
                # Do not return through a conflict just because its bearing or
                # classification changed. Returning is a manoeuvre too.
                command['right_m']=retained
                n, e, z = velocity(own)
                speed = math.hypot(n, e)
                # A commanded offset develops gradually, through native guidance.
                response_s = max(8.0, min(horizon, max(t, 8.0)))
                remaining_offset=offset-own.get('right_offset_m',0.0)
                candidate = (n-e/max(speed, 1)*remaining_offset/response_s,
                             e+n/max(speed, 1)*remaining_offset/response_s, z)
                baseline = reference_closest(own, threat, horizon)[1]
                p=relative(own,threat);vn,ve,_=velocity(threat)
                same_heading=(n*vn+e*ve)>0.98*max(1,speed*math.hypot(vn,ve))
                ahead=(p[0]*(n+vn)+p[1]*(e+ve))>0
                # Same-lane followers open a gap. The symmetric mean heading
                # prevents both aircraft calling each other the leader in a turn.
                factor=max(.75,min(1.0,(policy.get('wing_recover_mps',26)+3)/max(speed,1)))
                slower=(n*factor,e*factor,z)
                if same_heading:
                    safe=all(other is threat or
                        reference_closest(own,other,horizon,slower)[1]>=min(horizontal,reference_closest(own,other,horizon)[1]) or
                        reference_closest(own,other,horizon,slower)[2]>=vertical
                        for other in rows if other is not own)
                    # A predecessor may be reversing for approach while the
                    # follower still needs wing speed. Slowing alone cannot
                    # follow it indefinitely; retain a checked right-hand gap.
                    lateral_rate=max(0.0,min(2.0,remaining_offset/max(horizon,1.0)))
                    separated=(slower[0]-e/max(speed,1)*lateral_rate,
                               slower[1]+n/max(speed,1)*lateral_rate,z)
                    sh,sv=reference_closest(own,threat,horizon,slower)[1:]
                    rh,rv=reference_closest(own,threat,horizon,separated)[1:]
                    lateral_clear=offset>0 and all(
                        reference_closest(own,other,horizon,separated)[1]>=min(horizontal,reference_closest(own,other,horizon)[1])
                        or reference_closest(own,other,horizon,separated)[2]>=vertical
                        for other in rows if other is not own and other is not threat)
                    if (ahead and speed>policy.get('wing_recover_mps',26) and
                            sh<horizontal and sv<vertical and rh>sh+1 and lateral_clear):
                        command.update(action='avoid_right',right_m=offset,speed_factor=factor,
                            reason='선행편 접근 감속, 우측 간격 확보와 감속 병행')
                    elif ahead and factor<1 and safe:
                        command.update(action='slow',speed_factor=factor,reason='동일 항로 선행편, 추종 간격 확보')
                    else:
                        command['reason']='후속편 감속 확인, 항로 유지' if not ahead else '추종 감속 여유 부족, 근접 경보 유지'
                    result[identifier]=command
                    continue
                improved = reference_closest(own, threat, horizon, candidate)[1] > baseline + 1
                clear = all(reference_closest(own, other, horizon, candidate)[1] >= min(horizontal, reference_closest(own, other, horizon)[1])
                            or reference_closest(own, other, horizon, candidate)[2] >= vertical
                            for other in rows if other is not own and other is not threat)
                if offset > 0 and speed > policy.get('wing_recover_mps', 26) and improved and clear:
                    command.update(action='avoid_right', right_m=offset, reason='예상 조우, 우측 여유 내 회피')
                else:
                    # Speed reduction is also checked; do not blindly slow into
                    # traffic following behind or below the wing recovery speed.
                    factor = max(.75, min(1.0, (policy.get('wing_recover_mps', 26)+3)/max(speed, 1)))
                    slower = (n*factor, e*factor, z)
                    if reference_closest(own, threat, horizon, slower)[1] > baseline + 1 and all(
                        reference_closest(own, other, horizon, slower)[1] >= min(horizontal, reference_closest(own, other, horizon)[1])
                        or reference_closest(own, other, horizon, slower)[2] >= vertical
                        for other in rows if other is not own and other is not threat):
                        command.update(action='slow', speed_factor=factor, reason='진로 여유 부족, 속도 조정')
                    else:
                        command['reason'] = '회피 여유 부족, 근접 경보 유지'
            elif self_hold and own['phase'] == 'hold' and self.previous.get(identifier, {}).get('action') == 'yield':
                # Braking removes the forward velocity used below. Keep the
                # established follower yielding until the conflict clears.
                command.update(action='yield', reason='접근 전방 교통, 감속 대기')
            elif own['phase'] == 'descent':
                p = relative(own, threat)
                n, e, _ = velocity(own)
                # Following aircraft yields; the leader must keep vacating its path.
                if p[0]*n+p[1]*e > 0:
                    command.update(action='yield', reason='접근 전방 교통, 감속 대기')
            # A conflict can alternate between an ordered arrival and generic
            # traffic as the other aircraft crosses a phase boundary.  That is
            # not evidence that the approach is clear.  Keep an established
            # stop/yield until there has been a full conflict-free interval;
            # otherwise the pilot receives hold/release commands every second.
            if (command['action'] == 'monitor'
                    and old.get('action') in ('yield', 'wait_clear')
                    and not (arrival_conflicts and not predecessors)):
                command.update(action=old['action'],
                    reason='근접 교통 상태 변경 중, 기존 분리 대기 유지')
            if resume and command['action'] == 'yield':
                command['reason'] = '접근 재개 경로의 선행 교통 확인, 분리 대기 유지'
            if not self_hold and command['action'] in ('yield', 'wait_clear'):
                # The pilot may still see the traffic and say so; what it may
                # not do is stop for it. Every pilot-side wait in the engine is
                # reached through one of these two actions, so downgrading them
                # here leaves PSU's own holds as the only thing left standing -
                # which is the whole point of turning this off. The warning
                # survives in the record so the manoeuvre that did not happen
                # is still visible.
                command.update(action='monitor',
                               reason=f"{command['reason']}, 조종사 자율 대기 꺼짐")
            result[identifier] = command
        self.previous = {key: value for key, value in result.items()
                         if value['action'] != 'recover' or now_s-value['observed_s'] < release}
        return result


def strict(value):
    """Type- and order-strict form: dict order, list/tuple, float repr, bool/int/None distinguished."""
    if isinstance(value, bool):
        return ('bool', value)
    if isinstance(value, int):
        return ('int', value)
    if isinstance(value, float):
        return ('float', repr(value))
    if isinstance(value, str) or value is None:
        return (type(value).__name__, value)
    if isinstance(value, dict):
        return ('dict', tuple((strict(k), strict(v)) for k, v in value.items()))
    if isinstance(value, (list, tuple)):
        return (type(value).__name__, tuple(strict(v) for v in value))
    raise TypeError(type(value))


def traffic_rows(rng, count):
    """Clustered traffic: lanes flown one behind the other, crossings, holds and arrivals."""
    centres = [(37.5+rng.uniform(-.03, .03), 127.+rng.uniform(-.03, .03)) for _ in range(rng.randrange(1, 4))]
    rows = []
    for index in range(count):
        lat, lon = rng.choice(centres)
        phase = rng.choice(('cruise', 'cruise', 'cruise', 'descent', 'hold', 'landing', 'climb'))
        heading = rng.choice((0., 0., 90., 180., rng.uniform(-180., 180.)))
        speed = rng.choice((0., 3., 20., 30., 45., 60.))
        lane = rng.uniform(-.006, .006)
        row = {'aircraft_id': f'A{index:02d}', 'phase': phase,
               'latitude_deg': lat+(lane if heading in (0., 180.) else rng.uniform(-.001, .001)),
               'longitude_deg': lon+(lane if heading == 90. else rng.uniform(-.001, .001)),
               'altitude_m': rng.choice((300., 300., 330., 420.))+rng.choice((0., 0., rng.uniform(-30., 30.))),
               'heading_deg': heading, 'speed_mps': speed, 'climb_mps': rng.choice((0., rng.uniform(-3., 3.))),
               'destination': rng.choice(('VP1', 'VP2')),
               'route_phase': rng.choice((phase, 'cruise', 'descent', 'landing')),
               'right_room_m': rng.choice((0, 35., 60.)), 'right_offset_m': rng.choice((0., 5., 40.))}
        if rng.random() < .6:
            angle = math.radians(heading)
            row['north_mps'], row['east_mps'] = speed*math.cos(angle), speed*math.sin(angle)
        if rng.random() < .2:
            row['ground_speed_mps'] = speed*rng.uniform(.8, 1.2)
        if rng.random() < .5:
            row['sequence'] = rng.randrange(1, 30)
            row['requested_s'] = rng.choice((None, 10., 20., 20.))
            row['approach_started_s'] = rng.choice((None, None, 15., 25.))
            row['terminal_arrival_active'] = rng.random() < .5
            row['psu_holding_assigned'] = rng.random() < .4
        if phase == 'hold' and rng.random() < .8:
            row['resume_target'] = (row['latitude_deg']+rng.uniform(-.004, .004),
                                    row['longitude_deg']+rng.uniform(-.004, .004),
                                    row['altitude_m']-rng.uniform(0., 60.))
        for key in ('speed_mps', 'heading_deg', 'climb_mps', 'right_room_m'):
            if rng.random() < .03:
                del row[key]
        rows.append(row)
    rng.shuffle(rows)
    return rows


def previous_commands(rng, rows, now):
    previous = {}
    for row in rows:
        if rng.random() < .5:
            other = rng.choice(rows)['aircraft_id']
            previous[row['aircraft_id']] = {
                'action': rng.choice(('yield', 'wait_clear', 'monitor', 'recover', 'slow', 'avoid_right')),
                'right_m': rng.choice((0., 10., 35.)), 'speed_factor': 1.0, 'traffic_id': other,
                'cpa_s': 3.0, 'miss_m': 50.0, 'observed_s': now-rng.choice((0., 2., 7.9, 12.)), 'reason': 'x'}
    return previous


def test_traffic_pair_terms_give_the_original_commands_exactly():
    rng = random.Random(1123)
    seen = set()
    for case in range(700):
        policy = dict(PILOT, traffic_lookahead_s=rng.choice((35., 35., 20., 0., -5.)),
                      traffic_horizontal_m=rng.choice((120., 120., 80.)), traffic_vertical_m=rng.choice((45., 30.)),
                      traffic_right_m=rng.choice((35., 35., 0.)), wing_recover_mps=26,
                      pilot_self_hold=rng.random() < .85, traffic_clear_s=8.0,
                      traffic_avoidance=rng.random() < .98)
        rows = traffic_rows(rng, rng.randrange(2, 28))
        if rng.random() < .05:
            rows.append(rows[0])  # the same observation twice
        now = 100.
        new, old = TrafficAwareness(), ReferenceTrafficAwareness()
        new.previous = previous_commands(rng, rows, now)
        old.previous = copy.deepcopy(new.previous)
        for _ in range(4):
            got = new.commands(copy.deepcopy(rows), dict(policy), now)
            expected = old.commands(copy.deepcopy(rows), dict(policy), now)
            assert strict(got) == strict(expected)
            assert strict(new.previous) == strict(old.previous)
            seen.update(command['action'] for command in got.values())
            for row in rows:  # the next step: everything moves along its velocity
                north, east, climb = velocity(row)
                row['latitude_deg'] += north*2/111320
                row['longitude_deg'] += east*2/(111320*math.cos(math.radians(row['latitude_deg'])))
                row['altitude_m'] += climb*2
            now += 2.
    assert {'monitor', 'yield', 'recover', 'slow', 'avoid_right', 'wait_clear'} <= seen


def test_traffic_pair_terms_match_engine_shaped_rows_of_a_congested_step():
    """Rows carrying telemetry keys as _refresh_predictions builds them, far and near traffic."""
    rng = random.Random(45)
    rows = []
    for index in range(45):
        row = traffic_rows(rng, 1)[0]
        row['aircraft_id'] = f'E{index:02d}'
        row.update(phase_index=3, segment_index=2, rotor_radps=[1., 2.], guidance={'reason': 'cruise'})
        if index % 3 == 0:
            row['latitude_deg'] += rng.uniform(-.2, .2)
            row['longitude_deg'] += rng.uniform(-.2, .2)
        rows.append(row)
    new, old = TrafficAwareness(), ReferenceTrafficAwareness()
    for step in range(20):
        now = 1018.+step*.2
        got = new.commands(copy.deepcopy(rows), dict(PILOT), now)
        assert strict(got) == strict(old.commands(copy.deepcopy(rows), dict(PILOT), now))
        assert strict(new.previous) == strict(old.previous)


def test_traffic_awareness_never_reads_a_lone_row_position():
    assert TrafficAwareness().commands([{'aircraft_id': 'A', 'phase': 'cruise'}], {}, 0.) == {}
    row = {'aircraft_id': 'A', 'phase': 'cruise'}
    assert TrafficAwareness().commands([row, row], {}, 0.) == {}


def test_closest_keeps_its_evaluation():
    rng = random.Random(3)
    for _ in range(2000):
        a, b = traffic_rows(rng, 2)
        horizon = rng.choice((35., 0., -1., 5.))
        own = rng.choice((None, (rng.uniform(-50., 50.), rng.uniform(-50., 50.), rng.uniform(-3., 3.))))
        assert strict(traffic_awareness.closest(a, b, horizon, own)) == strict(reference_closest(a, b, horizon, own))


def test_manoeuvre_screen_skips_only_traffic_that_stays_clear():
    """Head-on geometry makes the skip bound tight: sweep across it, metre by fraction of a metre."""
    lat = 37.5
    scale = 111320*math.cos(math.radians(lat))
    for horizon in (35., 20., 0.):
        for own_speed, other_speed in ((30., 30.), (60., 10.), (5., 0.)):
            for lateral in (0., 3., 40.):
                for rise in (0., 44.9, 45.1):
                    threshold = 120.+horizon*(own_speed+other_speed)
                    for step in range(-200, 201):
                        distance = threshold+step*.05
                        own = {'aircraft_id': 'A', 'phase': 'cruise', 'latitude_deg': lat, 'longitude_deg': 127.,
                               'altitude_m': 300., 'north_mps': 0., 'east_mps': 0., 'climb_mps': 0., 'speed_mps': 0.}
                        other = {'aircraft_id': 'B', 'phase': 'cruise', 'latitude_deg': lat+distance/111320,
                                 'longitude_deg': 127.+lateral/scale, 'altitude_m': 300.+rise,
                                 'north_mps': -other_speed, 'east_mps': 0., 'climb_mps': 0., 'speed_mps': other_speed}
                        proposed = (own_speed, 0., 0.)
                        terms = traffic_awareness._PairTerms([own, other], horizon, 120., 45.)
                        expected = (reference_closest(own, other, horizon, proposed)[1] >= min(
                                        120., reference_closest(own, other, horizon)[1])
                                    or reference_closest(own, other, horizon, proposed)[2] >= 45.)
                        assert terms.keeps_clear(0, 1, proposed) is expected
