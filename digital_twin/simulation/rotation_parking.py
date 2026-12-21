"""End-of-rotation capacity on the actual directed network, before any dispatch."""

from collections import Counter, defaultdict
from math import ceil

from digital_twin.model_library import flight_plan, flight_schedule


MAX_PARKING_EXCLUSIONS = 3


def _closing_inventory(schedule, ports):
    capacity = {p['id']: len(p['layout']['gates']) for p in ports
                if (p.get('layout') or {}).get('gates') is not None}
    flights = {f['flight_id']: f for f in schedule['flights']}
    demand = Counter(flights[a['flights'][-1]]['destination'] if a['flights'] else a['home']
                     for a in schedule['aircraft'])
    return flights, capacity, demand


def fit_parking(schedule, ports):
    """Before accepting a plan, find the smallest feasible set of terminal legs to omit.

    Removing a leg leaves the aircraft at its origin. Count that stand too,
    including when the aircraft will now be idle for the entire day.
    """
    flights, capacity, demand = _closing_inventory(schedule, ports)
    tails = {a['aircraft_id']: list(a['flights']) for a in schedule['aircraft']}

    def excess():
        return {p: demand[p]-n for p, n in capacity.items() if demand[p] > n}

    def choose(limit):
        over = excess()
        if not over:
            return []
        if sum(over.values()) > limit:
            return None
        dest = min(over)
        candidates = [flights[legs[-1]] for legs in tails.values() if legs and
                      flights[legs[-1]]['destination'] == dest]
        # Never break a rotation in the middle. Prefer a spare stand, then
        # an unconfirmed arrival and the latest departure within that class.
        for f in sorted(candidates, key=lambda r: (
                demand[r['origin']] >= capacity.get(r['origin'], 0),
                r['resolved'], -r['off_block_s'], r['flight_id'])):
            origin, legs = f['origin'], tails[f['aircraft_id']]
            if (origin not in capacity or origin == dest or
                    len(legs) > 1 and flights[legs[-2]]['destination'] != origin):
                continue
            reason = dict(code='final_stand_capacity', flight_id=f['flight_id'], aircraft_id=f['aircraft_id'],
                          origin=origin, destination=dest, required=demand[dest], capacity=capacity[dest])
            legs.pop()
            demand[origin] += 1
            demand[dest] -= 1
            rest = choose(limit-1)
            if rest is not None:
                return [reason, *rest]
            legs.append(f['flight_id'])
            demand[dest] += 1
            demand[origin] -= 1
        return None

    over = excess()
    if not over:
        return schedule
    for size in range(sum(over.values()), MAX_PARKING_EXCLUSIONS+1):
        excluded = choose(size)
        if excluded is not None:
            removed = {item['flight_id'] for item in excluded}
            remaining = [f for f in schedule['flights'] if f['flight_id'] not in removed]
            if not remaining:
                raise ValueError('도착 주기장 부족으로 편성 가능한 운항이 없습니다.')
            fleet = [dict(a, flights=tails[a['aircraft_id']]) for a in schedule['aircraft']]
            return dict(schedule, flights=remaining, aircraft=fleet, planning_exclusions=excluded)
    detail = ', '.join(f'{p} {n}곳 부족' for p, n in sorted(over.items()))
    raise ValueError(f'최종 주기장 부족 ({detail}). 최대 {MAX_PARKING_EXCLUSIONS}편 제외로 해결되지 않아 '
                     '계획을 변경하지 않았습니다. 기체 배치나 도착지를 조정하세요.')


def require_parking(schedule, ports):
    """The runtime may decline an infeasible plan but cannot rewrite a confirmed one."""
    _, capacity, demand = _closing_inventory(schedule, ports)
    for port, count in capacity.items():
        if demand[port] > count:
            raise ValueError(f'{port} 주기장 {count}곳에 {demand[port]}대가 예정되어 있습니다. 편성을 확인하세요.')


def connections(network, origin, destination):
    """Connected pad pairs, with no direct or straight-line fallback."""
    options = []
    for takeoff in sorted(flight_plan.linked_fatos(network, origin, 'takeoff')):
        for landing in sorted(flight_plan.linked_fatos(network, destination, 'landing')):
            path = flight_plan.air_path(network, f'fato:{origin}:{takeoff}', f'fato:{destination}:{landing}')
            if path:
                options.append((path['distance_m'], takeoff, landing))
    return sorted(options)


def balance_parking(schedule, ports, network):
    """Return an executable copy only if an overflow needs empty positioning legs.

    A full port can exchange gates while service runs. After its last outbound
    movement, however, no amount of waiting can make a ninth aircraft fit in
    eight stands. Position an early finisher after its normal turnaround.
    """
    flights, capacity, demand = _closing_inventory(schedule, ports.values())
    endings = defaultdict(list)
    for tail in schedule['aircraft']:
        last = flights.get(tail['flights'][-1]) if tail['flights'] else None
        port = last['destination'] if last else tail['home']
        if last:
            endings[port].append(last)
    surplus = {p: demand[p]-capacity[p] for p in demand if p in capacity and demand[p] > capacity[p]}
    if not surplus:
        return schedule
    served = {f[k] for f in flights.values() for k in ('origin', 'destination')}
    free = {p: slots-demand[p] for p, slots in capacity.items()
            if p in served and slots > demand[p]}
    # Match the most constrained origins first. Reassign a candidate when
    # another origin can use only that stand.
    edges = {p: sorted((pair[0], q, pair[1], pair[2]) for q in free
                      for pair in connections(network, p, q)[:1]) for p in surplus}
    owners = {}

    def place(origin, seen):
        for _, dest, dep, arr in edges[origin]:
            for n in range(free[dest]):
                key = dest, n
                if key in seen:
                    continue
                seen.add(key)
                if key not in owners or place(owners[key][0], seen):
                    owners[key] = origin, dep, arr
                    return True
        return False

    def earliest(f):
        at_gate = f.get('in_block_s') or f.get('touchdown_s') or f['off_block_s']
        return max(f['off_block_s']+1, ceil(at_gate + flight_schedule.seat_class(f['seats'])['turnaround_seconds']))

    for p in sorted(surplus, key=lambda v: (len(edges[v]), v)):
        endings[p].sort(key=lambda f: (earliest(f), f['flight_id']), reverse=True)
        if surplus[p] > len(endings[p]) or not all(place(p, set()) for _ in range(surplus[p])):
            raise ValueError(f"{p}: 마지막 도착 {demand[p]}대, 주기장 {capacity[p]}곳. 회송 가능한 주기장이 부족합니다.")

    extra = {}
    for (dest, _), (origin, dep, arr) in sorted(owners.items()):
        last = endings[origin].pop()
        identifier = 'FERRY-' + last['flight_id']
        if identifier in flights:
            raise ValueError(f'{identifier}: 회송 편명이 중복됩니다')
        # A ferry is a real flight. The actual gate, clearance and departure
        # time are determined by the same machinery as its predecessor.
        row = dict(last, flight_id=identifier, origin=origin, destination=dest,
                   origin_name=ports[origin].get('name', origin), destination_name=ports[dest].get('name', dest),
                   passengers=0, load_factor=0., off_block_s=earliest(last),
                   departure_stand=last.get('arrival_stand') or '', arrival_stand='',
                   departure_fato=dep, arrival_fato=arr, route_path=None, route_error=None,
                   lift_off_s=None, handoff_s=None, touchdown_s=None, in_block_s=None, turnaround_s=None,
                   airborne_seconds=None, block_seconds=None, planned_departure_wait_s=0.,
                   planned_arrival_wait_s=0., status=flight_schedule.READY_STATUS, resolved=True,
                   extra={}, ferry=True)
        # This unscheduled ferry does not inherit a passenger leg's route budget.
        row.pop('required_departure_soc_pct', None)
        row['demand_hour'] = int(row['off_block_s']//3600)
        extra[row['aircraft_id']] = row
    fleet = [dict(a, flights=[*a['flights'], extra[a['aircraft_id']]['flight_id']])
             if a['aircraft_id'] in extra else a for a in schedule['aircraft']]
    trips = sorted([*schedule['flights'], *extra.values()], key=lambda f: (f['off_block_s'], f['flight_id']))
    return dict(schedule, flights=trips, aircraft=fleet, window=flight_schedule.window(trips))


def terminal_visits(aircraft, flights, capacity):
    """Only a port that finishes full needs to protect its last transit slot."""
    final, transient = defaultdict(list), defaultdict(list)
    for tail in aircraft.values():
        if not tail.flights:
            final[tail.vertiport].append(tail)
        for index, identifier in enumerate(tail.flights):
            flight = flights.get(identifier)
            if flight is None:
                continue
            if index == len(tail.flights)-1:
                final[flight['destination']].append(tail)
            else:
                transient[flight['destination']].append((tail, index))
    return {port: (tails, transient[port]) for port, tails in final.items()
            if len(tails) == capacity.get(port) and transient[port]}


def closing_too_soon(visits, flight, aircraft):
    if aircraft.next_flight != len(aircraft.flights)-1:
        return False
    closing = visits.get(flight['destination'])
    if not closing:
        return False
    tails, transit = closing
    return (all(a is aircraft or a.next_flight >= len(a.flights) for a in tails)
            and any(a.next_flight <= index for a, index in transit))


def strands_transit(visits, aircraft, flights, bundle, capacity, demand):
    """Can this exchange seal the last way into a port still awaiting a through flight?

    Assume every following departure is ready, including those still flying
    inbound. Only veto an exchange if even this optimistic gate graph stalls.
    """
    protected = set()
    for port, (tails, transit) in visits.items():
        pending = sum(a.next_flight < len(a.flights) and a.flights[-1] not in bundle for a in tails)
        if pending == 1 and any(a.next_flight <= i and a.flights[i] not in bundle for a, i in transit):
            protected.add(port)
    if not protected:
        return False

    after = dict(demand)
    for identifier in bundle:
        leg = flights[identifier]
        after[leg['origin']] -= 1
        after[leg['destination']] += 1
    full = {p for p in after if after[p] >= capacity[p]}
    protected &= full
    if not protected:
        return False
    exits = defaultdict(list)
    for a in aircraft.values():
        i = a.next_flight
        if i < len(a.flights) and a.flights[i] in bundle:
            i += 1
        if i < len(a.flights):
            leg = flights[a.flights[i]]
            exits[leg['origin']].append((leg['destination'], i == len(a.flights)-1))

    while protected:
        # A full port without an eligible exit blocks its predecessors.
        # A cycle of eligible swaps is legal even with no free stand.
        blocked = set()
        while True:
            stuck = {p for p in full - blocked if all(
                dest in blocked or (final and dest in protected) for dest, final in exits[p])}
            if not stuck:
                break
            blocked.update(stuck)
        # Let every reachable transit pass before testing the others again.
        if protected <= blocked:
            return any(flights[k]['destination'] in blocked for k in bundle)
        protected &= blocked
    return False
