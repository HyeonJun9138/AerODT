"""Observed traffic -> bounded pilot intent. Never writes aircraft positions.

Constant-velocity closest approach is a short-horizon warning, not a route or
terrain clearance. Every proposed lateral manoeuvre is checked against all the
nearby traffic again; unavailable lateral room leaves a warning and speed control.
"""
import math


def relative(a, b):
    return ((b['latitude_deg']-a['latitude_deg'])*111320,
            (b['longitude_deg']-a['longitude_deg'])*111320*math.cos(math.radians(a['latitude_deg'])),
            b['altitude_m']-a['altitude_m'])


def velocity(a):
    heading = math.radians(a.get('heading_deg') or 0)
    speed = max(0, a.get('ground_speed_mps', a.get('speed_mps', 0)))
    return (a.get('north_mps', speed*math.cos(heading)),
            a.get('east_mps', speed*math.sin(heading)), a.get('climb_mps', 0))


def closest(a, b, horizon, own_velocity=None):
    return _closest(relative(a, b), own_velocity or velocity(a), velocity(b), horizon)


def _closest(p, av, bv, horizon):
    """closest() for an offset and two velocities already in hand."""
    v = tuple(y-x for x, y in zip(av, bv))
    vv = v[0]**2+v[1]**2
    t = max(0.0, min(horizon, -(p[0]*v[0]+p[1]*v[1])/vv)) if vv > 1e-6 else 0.0
    return t, math.hypot(p[0]+v[0]*t, p[1]+v[1]*t), abs(p[2]+v[2]*t)


def arrival_priority(row):
    """One strict order for merging/paused arrivals, independent of heading.

    A stopped aircraft has no forward velocity. Retaining the old nearest
    neighbour there can form A -> B -> A forever. PSU commitments precede
    uncommitted requests; identity breaks ties without fleet iteration order.
    """
    started = row.get('approach_started_s')
    # Reaching the native alignment waypoint does not transfer the pad.
    # A paused aircraft without a grant must still yield to its actual owner.
    return (-1 if row.get('final_authorized_s') is not None else 0 if row.get('route_phase') == 'landing' else 1,
            started is None, started if started is not None else float('inf'),
            row.get('requested_s') or 0, row.get('sequence') or float('inf'), row['aircraft_id'])


def arriving(row):
    return row.get('sequence') is not None and (
        row.get('terminal_arrival_active') or
        row.get('route_phase', row['phase']) in ('descent', 'landing'))


def _merge_priorities(rows):
    """Use a pad's latest PSU order within its places in the overall merge.

    A rank of 1 on one pad carries no precedence over a rank of 2 on
    another. Reassigning only comparable positions keeps one acyclic order
    even where three aircraft approach two different pads. A current refusal
    ranks behind a usable slot. An aircraft without an update retains its place.
    """
    priorities = [arrival_priority(row) for row in rows]
    pads = {}
    for index, row in enumerate(rows):
        rank = row.get('psu_order')
        if (not row.get('destination') or not row.get('arrival_fato') or not arriving(row)
                or row.get('approach_started_s') is not None or priorities[index][0] <= 0
                or rank is None and not row.get('psu_slot_unavailable')):
            continue
        pads.setdefault((row['destination'], row['arrival_fato']), []).append(index)
    for indices in pads.values():
        slots = sorted(priorities[i] for i in indices)
        ranked = sorted(indices, key=lambda i: (rows[i].get('psu_order') or math.inf, priorities[i]))
        for index, priority in zip(ranked, slots):
            priorities[index] = priority
    return priorities


def resumed_approach(row, policy, horizon):
    """Test the actual next approach segment, not the velocity of a stopped hold.

    The bounded straight segment is a release check only. Native guidance still
    owns acceleration, descent, rotor readiness and the resulting trajectory.
    """
    target = row.get('resume_target')
    if not isinstance(target, (tuple, list)) or len(target) != 3:
        return None
    if not all(isinstance(x, (int, float)) and math.isfinite(x) for x in target):
        return None
    n, e, z = relative(row, dict(latitude_deg=target[0], longitude_deg=target[1], altitude_m=target[2]))
    distance = math.hypot(n, e)
    if distance < 1:
        return None
    speed = min(policy.get('approach_horizontal_speed_mps', 10.0),
                policy.get('approach_gain', .35)*distance)
    if speed <= 0:
        return None
    duration = min(horizon, distance/speed)
    climb = max(-policy.get('descent_rate_mps', 2.54), min(0.0, z/distance*speed))
    return (n/distance*speed, e/distance*speed, climb), duration


class _PairTerms:
    """The pure terms of one commands() call, each evaluated once.

    commands() never modifies an observation row, and relative(), velocity()
    and closest() are pure in the rows. Every value kept here is the same
    expression of those functions on the same floats, so it equals what the
    repeated calls returned; only the repetition is gone. That repetition was
    the superlinear part of a congested step: a closest-approach solve for
    every pair, then again for every pair inside every manoeuvre check.
    """

    def __init__(self, rows, horizon, horizontal, vertical):
        self.rows = rows
        self.horizon, self.horizontal, self.vertical = horizon, horizontal, vertical
        self.place = {id(row): index for index, row in enumerate(rows)}
        self.latitude = [row['latitude_deg'] for row in rows]
        self.longitude = [row['longitude_deg'] for row in rows]
        self.altitude = [row['altitude_m'] for row in rows]
        self.speed = [row.get('speed_mps', 0) for row in rows]
        self.arriving = [arriving(row) for row in rows]
        self.priority = _merge_priorities(rows)
        self._velocity = [None]*len(rows)
        self._offsets = {}
        self._distances = {}
        self._closest = {}

    def velocity(self, j):
        value = self._velocity[j]
        if value is None:
            value = self._velocity[j] = velocity(self.rows[j])
        return value

    def offsets(self, i):
        """relative(rows[i], row) for every row, as north, east and up lists."""
        value = self._offsets.get(i)
        if value is None:
            latitude, longitude, altitude = self.latitude[i], self.longitude[i], self.altitude[i]
            scale = math.cos(math.radians(latitude))
            value = self._offsets[i] = ([(other-latitude)*111320 for other in self.latitude],
                                        [(other-longitude)*111320*scale for other in self.longitude],
                                        [other-altitude for other in self.altitude])
        return value

    def distances(self, i):
        """math.hypot(*relative(rows[i], row)[:2]) for every row."""
        value = self._distances.get(i)
        if value is None:
            north, east, _ = self.offsets(i)
            value = self._distances[i] = list(map(math.hypot, north, east))
        return value

    def relative(self, i, j):
        north, east, up = self.offsets(i)
        return north[j], east[j], up[j]

    def plain(self, i, j):
        """closest(rows[i], rows[j], horizon)."""
        key = i, j
        value = self._closest.get(key)
        if value is None:
            value = self._closest[key] = _closest(self.relative(i, j), self.velocity(i), self.velocity(j),
                                                  self.horizon)
        return value

    def moved(self, i, j, horizon, own_velocity):
        """closest(rows[i], rows[j], horizon, own_velocity)."""
        return _closest(self.relative(i, j), own_velocity or self.velocity(i), self.velocity(j), horizon)

    def keeps_clear(self, i, j, proposed):
        """For own rows[i] flying `proposed`, the manoeuvre test against rows[j]:
        closest(own, other, horizon, proposed)[1] >= min(horizontal, closest(own, other, horizon)[1])
        or closest(own, other, horizon, proposed)[2] >= vertical."""
        motion = self.velocity(j)
        # The closest approach within the horizon is never nearer than the
        # present distance less the relative speed times the horizon. Further
        # than that by a metre (rounding is many orders smaller) the first test
        # holds whatever the exact solve gives, so it is not solved.
        if (self.horizon >= 0 and self.distances(i)[j] - self.horizon*(
                math.hypot(proposed[0], proposed[1])+math.hypot(motion[0], motion[1])) > self.horizontal+1.):
            return True
        moved = self.moved(i, j, self.horizon, proposed)
        return moved[1] >= min(self.horizontal, self.plain(i, j)[1]) or moved[2] >= self.vertical


class TrafficAwareness:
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
        # Without two distinct rows there is no pair, and no term is read.
        terms = _PairTerms(rows, horizon, horizontal, vertical) if len(set(map(id, rows))) > 1 else None
        for own in rows:
            conflicts = []
            ignored_assigned = set()
            old = self.previous.get(own['aircraft_id'], {})
            resume = resumed_approach(own, policy, horizon) if (
                arriving(own) and own['phase'] == 'hold' and old.get('action') == 'yield') else None
            if terms is not None:
                i = terms.place[id(own)]
                # The distances and the reach are read at the first pair that is
                # not skipped, as the pair-by-pair code read them: an own row it
                # never measured from (every pair skipped) is never measured.
                own_arriving, distance, reach = terms.arriving[i], None, None
            for j, other in enumerate(rows):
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
                if (own_arriving and terms.arriving[j]
                        and own.get('destination') == other.get('destination')
                        and terms.priority[i] < terms.priority[j]
                        and other.get('psu_holding_assigned')):
                    ignored_assigned.add(other['aircraft_id'])
                    continue
                if distance is None:
                    distance = terms.distances(i)
                    reach = max(own.get('speed_mps', 0), math.hypot(*resume[0][:2]) if resume else 0)
                # Broad phase also bounds the effect of distant unrelated traffic.
                if distance[j] > horizontal + horizon * (reach + terms.speed[j]):
                    continue
                t, h, v = terms.plain(i, j)
                if h < horizontal and v < vertical:
                    conflicts.append((t, h, other))
                elif resume:
                    # A stopped follower must not be released just because its
                    # present velocity is zero. Check its intended re-entry,
                    # both descending and while waiting for rotor readiness.
                    candidate, duration = resume
                    for intended in (candidate, (candidate[0], candidate[1], 0.0)):
                        rt, rh, rv = terms.moved(i, j, duration, intended)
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
                    result[identifier].pop('traffic_order', None)
                continue
            arrival_conflicts = [item for item in conflicts
                if (arriving(own) and arriving(item[2])
                    and own.get('destination') == item[2].get('destination'))]
            predecessors = [item for item in arrival_conflicts if terms.priority[terms.place[id(item[2])]] < terms.priority[i]]
            # A follower leaves or stops clear of the common approach. The
            # strict leader must keep vacating it: stopping the leader until a
            # stationary follower moves can produce A waits for B waits for C,
            # even though every FATO is empty.
            relevant = predecessors or conflicts
            t, h, threat = min(relevant, key=lambda row: (row[0], row[1], row[2]['aircraft_id']))
            k = terms.place[id(threat)]
            command = {'action': 'monitor', 'right_m': 0.0, 'speed_factor': 1.0,
                       'traffic_id': threat['aircraft_id'], 'cpa_s': round(t, 1),
                       'miss_m': round(h, 1), 'observed_s': now_s,
                       'reason': '예상 근접, 진로 확인'}
            if arrival_conflicts and len(arrival_conflicts) == len(conflicts):
                if predecessors:
                    command.update(action='yield', reason='PSU 선행편 우선, 분리 대기 지점 이동')
                else:
                    command.update(action='monitor', reason='후속기 양보 지시, 선행편 접근 계속')
                if (own.get('arrival_fato') == threat.get('arrival_fato') and own.get('psu_order')
                        and threat.get('psu_order') and own.get('approach_started_s') is None
                        and threat.get('approach_started_s') is None):
                    command['traffic_order'] = {'fato': own['arrival_fato'], 'own_order': own['psu_order'],
                                                'other_order': threat['psu_order']}
            elif own['phase'] == 'cruise':
                offset = min(policy.get('traffic_right_m', 35.0), max(0, own.get('right_room_m', 0)))
                retained=min(offset,self.previous.get(identifier,{}).get('right_m',0.0))
                # Do not return through a conflict just because its bearing or
                # classification changed. Returning is a manoeuvre too.
                command['right_m']=retained
                n, e, z = terms.velocity(i)
                speed = math.hypot(n, e)
                # A commanded offset develops gradually, through native guidance.
                response_s = max(8.0, min(horizon, max(t, 8.0)))
                remaining_offset=offset-own.get('right_offset_m',0.0)
                candidate = (n-e/max(speed, 1)*remaining_offset/response_s,
                             e+n/max(speed, 1)*remaining_offset/response_s, z)
                baseline = terms.plain(i, k)[1]
                p=terms.relative(i,k);vn,ve,_=terms.velocity(k)
                same_heading=(n*vn+e*ve)>0.98*max(1,speed*math.hypot(vn,ve))
                ahead=(p[0]*(n+vn)+p[1]*(e+ve))>0
                # Same-lane followers open a gap. The symmetric mean heading
                # prevents both aircraft calling each other the leader in a turn.
                factor=max(.75,min(1.0,(policy.get('wing_recover_mps',26)+3)/max(speed,1)))
                slower=(n*factor,e*factor,z)
                if same_heading:
                    safe=all(other is threat or terms.keeps_clear(i,j,slower)
                        for j,other in enumerate(rows) if other is not own)
                    # A predecessor may be reversing for approach while the
                    # follower still needs wing speed. Slowing alone cannot
                    # follow it indefinitely; retain a checked right-hand gap.
                    lateral_rate=max(0.0,min(2.0,remaining_offset/max(horizon,1.0)))
                    separated=(slower[0]-e/max(speed,1)*lateral_rate,
                               slower[1]+n/max(speed,1)*lateral_rate,z)
                    sh,sv=terms.moved(i,k,horizon,slower)[1:]
                    rh,rv=terms.moved(i,k,horizon,separated)[1:]
                    lateral_clear=offset>0 and all(terms.keeps_clear(i,j,separated)
                        for j,other in enumerate(rows) if other is not own and other is not threat)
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
                improved = terms.moved(i, k, horizon, candidate)[1] > baseline + 1
                clear = all(terms.keeps_clear(i, j, candidate)
                            for j, other in enumerate(rows) if other is not own and other is not threat)
                if offset > 0 and speed > policy.get('wing_recover_mps', 26) and improved and clear:
                    command.update(action='avoid_right', right_m=offset, reason='예상 조우, 우측 여유 내 회피')
                else:
                    # Speed reduction is also checked; do not blindly slow into
                    # traffic following behind or below the wing recovery speed.
                    factor = max(.75, min(1.0, (policy.get('wing_recover_mps', 26)+3)/max(speed, 1)))
                    slower = (n*factor, e*factor, z)
                    if terms.moved(i, k, horizon, slower)[1] > baseline + 1 and all(
                        terms.keeps_clear(i, j, slower)
                        for j, other in enumerate(rows) if other is not own and other is not threat):
                        command.update(action='slow', speed_factor=factor, reason='진로 여유 부족, 속도 조정')
                    else:
                        command['reason'] = '회피 여유 부족, 근접 경보 유지'
            elif self_hold and own['phase'] == 'hold' and self.previous.get(identifier, {}).get('action') == 'yield':
                # Braking removes the forward velocity used below. Keep the
                # established follower yielding until the conflict clears.
                command.update(action='yield', reason='접근 전방 교통, 감속 대기')
            elif own['phase'] == 'descent':
                p = terms.relative(i, k)
                n, e, _ = terms.velocity(i)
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
