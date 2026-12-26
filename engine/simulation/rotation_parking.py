"""End-of-rotation capacity on the actual directed network, before any dispatch."""

from collections import Counter, defaultdict
from math import ceil

from foundation.native import load
from models import flight_plan, flight_schedule

_native = load('rotation_parking')


def fit_parking(schedule, ports):
    """Before accepting a plan, find the smallest feasible set of terminal legs to omit.

    Removing a leg leaves the aircraft at its origin. Count that stand too,
    including when the aircraft will now be idle for the entire day.
    The same schedule comes back when every aircraft finds a stand.
    """
    return _native.fit_parking(schedule, ports)


def require_parking(schedule, ports):
    """The runtime may decline an infeasible plan but cannot rewrite a confirmed one."""
    _native.require_parking(schedule, ports)


# Below: an archive tool that adds empty positioning flights.

def _closing_inventory(schedule, ports):
    capacity = {p['id']: len(p['layout']['gates']) for p in ports
                if (p.get('layout') or {}).get('gates') is not None}
    flights = {f['flight_id']: f for f in schedule['flights']}
    demand = Counter(flights[a['flights'][-1]]['destination'] if a['flights'] else a['home']
                     for a in schedule['aircraft'])
    return flights, capacity, demand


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


# The last way into a port that ends its day exactly full: src/terminal_visits.cpp. The engine asks in C++.
_visits = load('terminal_visits')
terminal_visits = _visits.terminal_visits    # (aircraft, flights, capacity)
strands_transit = _visits.strands_transit    # (visits, aircraft, flights, bundle, capacity, demand)
