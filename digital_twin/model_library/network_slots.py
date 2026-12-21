"""Timed resources for UAM timetable search. Times are relative to off-block.

The intersection test deliberately uses horizontal projections. AGL routes
cannot be separated vertically without terrain and a flown altitude profile.
"""
from bisect import bisect_left, insort
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import combinations
import math

from . import flight_plan, ground_motion, rotation_estimate, schedule_planning


# Simulation planning assumptions, independent of live PSU clearances.
TAXI_GAP_S = 4
JUNCTION_GAP_S = 12
WAYPOINT_GAP_S = 15


class ResourceBook:
    """Non-overlapping half-open intervals. A trial can be undone in full."""

    def __init__(self):
        self.calendar = defaultdict(list)

    def _clear(self, key, start, left, right):
        rows = self.calendar.get(key)
        if not rows or rows[-1][1] <= start + left:
            return start
        index = bisect_left(rows, (start + right,)) - 1
        if index >= 0 and rows[index][1] > start + left:
            return rows[index][1] - left
        return start

    def find(self, start, specs, latest):
        """Resolve pools without writing. Return exactly the slots to reserve or undo.

        Each leg visits two different ports, with at most one carrier job
        per port. Jump to the first possible release, then check *all* the
        earlier resources again, including any tentative choice of a unit.
        """
        while start <= latest:
            chosen = None
            for i, (key, left, right) in enumerate(specs):
                if key[0] == 'carrier_pool':
                    shift = math.inf
                    for unit in key[2]:
                        resource = ('carrier', key[1], unit)
                        release = self._clear(resource, start, left, right)
                        if release == start:
                            if chosen is None:
                                chosen = list(specs)
                            chosen[i] = (resource, left, right)
                            shift = start
                            break
                        shift = min(shift, release)
                else:
                    shift = self._clear(key, start, left, right)
                if shift > start:
                    start = shift
                    break
            else:
                return start, tuple(chosen) if chosen else specs
        return None

    def earliest(self, start, specs, latest):
        result = self.find(start, specs, latest)
        return result[0] if result else None

    def reserve(self, start, specs):
        for key, left, right in specs:
            insort(self.calendar[key], (start + left, start + right))

    def undo(self, start, specs):
        for key, left, right in specs:
            rows = self.calendar[key]
            rows.pop(bisect_left(rows, (start + left, start + right)))

    def charge(self, port, stand, connected, departure, recovery):
        """A socket serves its own stand. A tail keeps it until disconnect.

        Reserved stand ownership already excludes simultaneous users. Record
        the connection too so the final overlap audit checks that invariant.
        Recovery time is not credited as guaranteed charging time.
        """
        if connected >= departure:
            return 0
        self.reserve(0, [(('charger', port, stand), connected, departure)])
        return max(0, departure - recovery - connected)

    def audit(self):
        counts = Counter()
        for key, rows in self.calendar.items():
            if any(a[1] > b[0] for a, b in zip(rows, rows[1:])):
                raise ValueError(f"운항 자원 중복 예약 {key}")
            counts[key[0]] += len(rows)
        return dict(counts)


def crossings(edges, points):
    """Fractions along each directed edge at interior, non-node intersections."""
    links = sorted({tuple(sorted(e)) for e in edges if all(p in points for p in e)})
    result = defaultdict(list)
    for (a, b), (c, d) in combinations(links, 2):
        if a in (c, d) or b in (c, d):
            continue
        x, y = points[a]
        dx, dy = points[b][0] - x, points[b][1] - y
        ex, ey = points[d][0] - points[c][0], points[d][1] - points[c][1]
        det = dx * ey - dy * ex
        if abs(det) < 1e-14:
            continue
        u, v = points[c][0] - x, points[c][1] - y
        t, s = (u * ey - v * ex) / det, (u * dy - v * dx) / det
        if 0 < t < 1 and 0 < s < 1:
            key = ('crossing', a, b, c, d)
            for i, j, fraction in ((a, b, t), (c, d, s)):
                result[i, j].append((key, fraction))
                result[j, i].append((key, 1 - fraction))
    return result


def _intervals(events):
    # Round outwards at CSV second precision. Repeated hits by one flight
    # occupy the union, including short loops through a junction.
    ranges = {}
    for key, left, right in events:
        if right <= left:
            continue
        if key in ranges:
            _, start, end = ranges[key]
            left, right = min(left, start), max(right, end)
        ranges[key] = (key, math.floor(left), math.ceil(right))
    return tuple(ranges.values())


class Network:
    """Reusable route geometry for one request. Bookings belong to each trial."""

    def __init__(self, layouts, network, timings, planning, *, visits=None):
        self.visits = visits
        self.layouts = layouts
        self.timings = timings
        self.planning = schedule_planning.validate(planning)
        self.points = {p['id']: (p['latitude'], p['longitude'])
                       for group in ('nodes', 'fatos') for p in network.get(group, ())
                       if 'latitude' in p and 'longitude' in p}
        paths = [leg['route_path'] for options in timings.values() for leg in options]
        self.intersections = crossings((edge for path in paths for edge in zip(path, path[1:])), self.points)
        # Request-local caches. Never retain a day's network across requests.
        self.taxi = lru_cache(maxsize=None)(
            lambda port, start, end: flight_plan.taxi_path(self.layouts[port], start, end))
        self.ground = lru_cache(maxsize=None)(self._ground)
        self.shape = lru_cache(maxsize=None)(lambda path: rotation_estimate.geometry(path, self.points))
        self.profile = lru_cache(maxsize=None)(self._profile)
        self.air = lru_cache(maxsize=None)(self._air)
        self.leg = lru_cache(maxsize=8192)(self._leg)
        self.can_exchange = lru_cache(maxsize=2048)(self._can_exchange)

    def _can_exchange(self, left, right):
        """Necessary condition for the PSU's simultaneous two-tail release.

        A later start cannot untangle two relative intervals that already
        overlap. Check every pair of pad alternatives once, ignoring pools:
        the live calendar must still choose the carrier and verify all slots.
        """
        def paths(source, target):
            origin, stand, seats, skid, family = source
            dest, gate = target[:2]
            for i in range(len(self.timings[origin, dest])):
                data = self.leg(origin, dest, stand, gate, i, seats, skid, family)
                if data:
                    yield data[1]

        for outgoing in paths(left, right):
            blocks = {key: (start, end) for key, start, end in outgoing if key[0] != 'carrier_pool'}
            for incoming in paths(right, left):
                if not any(key in blocks and start < blocks[key][1] and end > blocks[key][0]
                           for key, start, end in incoming):
                    return True
        return False

    def _profile(self, origin, destination, index, seats, flight_model=None):
        leg = self.timings[origin, destination][index]
        shape = self.shape(tuple(leg['route_path']))
        return rotation_estimate.estimate(leg, shape, self.layouts[origin], self.layouts[destination], seats, flight_model)

    def _ground(self, port, start, end, speed, floor, seats, skid, inbound):
        taxi = self.taxi(port, start, end)
        if not taxi or taxi['distance_m'] <= 0:
            return None
        nodes, points = taxi['nodes'], taxi['points']
        walk, approach, returning, units = 0, 0, 0, ()
        hold = flight_plan.GATE_HOLD_SECONDS
        if self.visits:
            service = self.visits.service(port, nodes, seats, skid, inbound)
            if service is None:
                return None
            walk, approach, returning, units = service
            speed = self.visits.speed(speed, skid)
            hold = ground_motion.TAXI_START_STOP_HOLD_S if inbound else max(hold, walk)
        _, profile, length, duration = ground_motion.prepare(points, speed, hold)
        if not profile:
            return None
        # Boarding on a secured carrier is part of the start hold, not an
        # additional taxi. Keep both ends of the empty run out of loaded motion.
        total = math.ceil(max(floor, approach + duration + returning))
        elapsed = [approach + profile['times_s'][0]]
        distance = 0.
        for a, b in zip(points, points[1:]):
            distance += flight_plan.haversine_m(a, b)
            mark = ground_motion.time_at_distance(profile, distance * length / taxi['distance_m'])
            elapsed.append(approach + mark)
        events = []
        if units:
            events.append((('carrier_pool', port, units), 0, total))
        for i, (a, b) in enumerate(zip(nodes, nodes[1:])):
            events.append((('taxi', port, *sorted((a, b))), elapsed[i], elapsed[i+1] + TAXI_GAP_S))
            if i:
                events.append((('junction', port, a), elapsed[i], elapsed[i] + JUNCTION_GAP_S))
        return total, events, walk

    def _air(self, origin, destination, index, seats, flight_model=None):
        leg = self.profile(origin, destination, index, seats, flight_model)
        path = leg['route_path']
        if len(path) < 3 or any(n not in self.points for n in path[1:-1]):
            return None
        middle = path[1:-1]
        distances = [flight_plan.haversine_m(self.points[a], self.points[b])
                     for a, b in zip(middle, middle[1:])]
        total = sum(distances)
        # Preserve climb and final entry. Spread the calibrated time allowance
        # over cruise distance. A single joint has no cruise segment.
        cruise = leg['air_s'] - leg['descent_s'] - leg['climb_s']
        marks = [0., leg['climb_s'] if distances else leg['air_s'] - leg['descent_s']]
        for distance in distances:
            marks.append(marks[-1] + cruise * (distance / total if total else 1 / len(distances)))
        marks.append(leg['air_s'])
        events = []
        crossing_gap = max(WAYPOINT_GAP_S, leg.get('crossing_gap_s', 0.))
        for i, (a, b) in enumerate(zip(path, path[1:])):
            left, right = marks[i], marks[i+1]
            gap = 'terminal_gap_s' if i in (0, len(path)-2) else 'cruise_gap_s'
            events.append((('air', *sorted((a, b))), left, max(right, left + leg.get(gap, 0.))))
            if i:
                events.append((('waypoint', a), left, left + crossing_gap))
            for key, fraction in self.intersections.get((a, b), ()):
                when = left + fraction * (right - left)
                events.append((key, when, when + crossing_gap))
        return events

    def _leg(self, origin, destination, stand, target, index, seats=4, skid=False, flight_model=None):
        leg = self.profile(origin, destination, index, seats, flight_model)
        floors = self.planning['phase_floor_s']
        out = self.ground(origin, stand, leg['from_fato'], leg.get('taxi_out_mps', 4.),
                          floors['gate_out'] if self.visits else leg['gate_out_s'], seats, skid, False)
        into = self.ground(destination, leg['to_fato'], target, leg.get('taxi_in_mps', 4.),
                           floors['gate_in'] if self.visits else leg['gate_in_s'], seats, skid, True)
        air = self.air(origin, destination, index, seats, flight_model)
        if not out or not into or not air:
            return None
        option = dict(leg, gate_out_s=out[0], gate_in_s=into[0], alighting_s=into[2])
        handoff = out[0] + leg['takeoff_s']
        touch = handoff + leg['air_s'] + leg['landing_s']
        events = []
        for key, offset, headway, kind in schedule_planning.event_specs(origin, destination, option, self.planning):
            left, right = offset, offset + headway
            if kind == 'fato':
                # The native operator claims the departure pad at admission.
                # On arrival protect vertical descent through taxi-in, not
                # just an instant on the touchdown clock.
                if offset == out[0]:
                    left, right = 0, max(right, handoff + WAYPOINT_GAP_S)
                else:
                    left, right = touch - leg['landing_s'], touch + max(headway, into[0])
            events.append(((kind, key), left, right))
        if leg.get('meter_gap_s'):
            # The optional PSU meter counts landing starts at a pad or a
            # whole port, separately from the last approach waypoint.
            landing = touch - leg['landing_s']
            events.append((('landing_meter', leg['meter_id']), landing, landing + leg['meter_gap_s']))
            if leg['meter_id'] == destination:
                # A shared arrival queue also meters releases at the origin.
                # Different flight times can hide a close pair of departures
                # even when both predicted arrival slots are available.
                events.append((('release_meter', destination), 0, leg['meter_gap_s']))
        events.extend((key, handoff + left, handoff + right) for key, left, right in air)
        events.extend(out[1])
        events.extend((key, touch + left, touch + right) for key, left, right in into[1])
        return option, _intervals(events)
