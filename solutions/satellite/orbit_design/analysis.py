"""Orbit design analysis: what a constellation gives before any operation is simulated.

Given a shell (height, inclination, planes, satellites per plane, phasing) or orbits listed
one by one (a close cluster), the ground stations and the observation targets, it steps the geometry over a day and counts: how
long each station sees a satellite, how often each target is revisited, how much of the
orbit is in shadow, and how much of the time a satellite can reach the ground through the
inter-satellite links. It uses the same geometry and the same link rule as the run's
stand-in models, so a design looked at here behaves the same when it is run.

Stateless: the same design gives the same answer, and nothing is kept.
"""
import math
from collections import deque

from solutions.satellite.mission_simulation import orbit as geometry
from solutions.satellite.mission_simulation.configuration import default_configuration, epoch_unix_s, validate
from solutions.satellite.mission_simulation.standin_models import StandInCommunicationModel, StandInSatelliteModel

SAMPLE_S = 30.0
RING_POINTS = 73


def _intervals(flags, step_s):
    """Start and end (seconds) of each run of true samples."""
    found, start = [], None
    for index, flag in enumerate(flags):
        if flag and start is None:
            start = index
        if not flag and start is not None:
            found.append((start * step_s, index * step_s))
            start = None
    if start is not None:
        found.append((start * step_s, len(flags) * step_s))
    return found


def _gaps(intervals, span_s):
    """The waits between runs, including before the first and after the last."""
    edges = [0.0, *[edge for interval in intervals for edge in interval], span_s]
    return [edges[index + 1] - edges[index] for index in range(0, len(edges), 2)]


def _access(flags, step_s, span_s):
    intervals = _intervals(flags, step_s)
    # The two zero-length edge gaps are the only gaps under continuous coverage.
    gaps = _gaps(intervals, span_s)
    total = sum(end - start for start, end in intervals)
    return {'count': len(intervals), 'minutes_per_day': round(total / 60.0 * 86400.0 / span_s, 1),
            'mean_minutes': round(total / 60.0 / len(intervals), 1) if intervals else None,
            'max_gap_minutes': round(max(gaps) / 60.0, 1), 'covered_pct': round(100.0 * total / span_s, 1),
            'intervals': [[round(start), round(end)] for start, end in intervals[:200]]}


def _reachable(grounded, neighbours, up):
    distance = {identifier: 0 for identifier in grounded}
    queue = deque(grounded)
    while queue:
        at = queue.popleft()
        for other in neighbours[at]:
            if other not in distance and ((at, other) in up or (other, at) in up):
                distance[other] = distance[at] + 1
                queue.append(other)
    return distance


class _Opportunity:
    """One observation per satellite on entering the requested window.

    The observing satellite holds its observation until there is a complete path
    to the chosen station at one sample. This estimates access, not transfer time.
    """

    def __init__(self, request, config, samples):
        if not isinstance(request, dict) or set(request) - {'target_id', 'station_id', 'light', 'relay'}:
            raise ValueError('관측 조건을 확인하세요.')
        self.target = next((t for t in config['targets'] if t['id'] == request.get('target_id')), None)
        self.station = request.get('station_id')
        self.light = request.get('light', 'all')
        self.relay = request.get('relay', False)
        if self.target is None or (self.station is not None and not any(s['id'] == self.station for s in config['stations'])):
            raise ValueError('관측 대상과 지상국을 확인하세요.')
        if self.light not in ('all', 'day', 'night') or not isinstance(self.relay, bool):
            raise ValueError('관측 시간대와 중계 조건을 확인하세요.')
        self.seen = [False] * samples
        self.previous = set()
        self.waiting = {}
        self.events = self.resolved = self.longest = 0

    def sample(self, index, observers, lit, connected):
        if self.light != 'all' and lit != (self.light == 'day'):
            observers = set()
        self.seen[index] = bool(observers)
        if self.station is not None:
            for identifier in observers - self.previous:
                self.events += 1
                # Several opportunities on the same satellite clear at the same
                # instant. Its oldest one gives the longest wait.
                first, count = self.waiting.get(identifier, (index, 0))
                self.waiting[identifier] = first, count + 1
            for identifier in self.waiting.keys() & connected:
                first, count = self.waiting.pop(identifier)
                self.longest = max(self.longest, index - first)
                self.resolved += count
        self.previous = observers

    def report(self, span_s):
        return {'target_id': self.target['id'], 'station_id': self.station, 'light': self.light, 'relay': self.relay,
                **_access(self.seen, SAMPLE_S, span_s), 'events': self.events, 'unresolved': self.events - self.resolved,
                'max_wait_minutes': self.longest * SAMPLE_S / 60.0 if self.events and not self.waiting else None}


def analyse(design):
    """Figures and drawing data for one design. `design` is a run configuration, or the
    parts of one that matter here, with `hours` to look over (1 to 72, default 24)."""
    if not isinstance(design, dict):
        raise ValueError('설계가 객체가 아닙니다.')
    hours = design.get('hours', 24)
    if isinstance(hours, bool) or not isinstance(hours, (int, float)) or not 1 <= hours <= 72:
        raise ValueError('분석 기간: 1~72시간이어야 합니다.')
    config = validate({key: value for key, value in design.items() if key in default_configuration()})
    shell, epoch = config['constellation'], epoch_unix_s(config)
    members = geometry.members_of(shell)
    names = {item['id']: item['name'] for item in shell['orbits']} if shell['layout'] == 'orbits' else {}
    satellite = StandInSatelliteModel(members, epoch, config['parameters']['power'])
    communication = StandInCommunicationModel(members, config['stations'], epoch, config['parameters']['communication'])
    order = [identifier for identifier, _p, _s, _o in members]
    span_s = float(hours) * 3600.0
    samples = int(span_s // SAMPLE_S)
    opportunity = _Opportunity(design['opportunity'], config, samples) if 'opportunity' in design else None
    station_seen = {station['id']: [False] * samples for station in config['stations']}
    target_seen = {target['id']: [False] * samples for target in config['targets']}
    target_lit = {target['id']: 0 for target in config['targets']}
    shadow = reach = isl_up = isl_total = hops_sum = hops_count = 0
    per_link = {pair: {'up': 0, 'near': math.inf, 'far': 0.0} for pair in communication.pairs}
    neighbours = {identifier: [] for identifier in order}
    for a, b in communication.pairs:
        neighbours[a].append(b)
        neighbours[b].append(a)
    for index in range(samples):
        time_s = index * SAMPLE_S
        states = {identifier: satellite.state(identifier, time_s, 0.0, 0.0, 1.0) for identifier in order}
        shadow += sum(1 for state in states.values() if not state['sunlit'])
        links = communication.links(time_s, states)
        up, grounded, connected = set(), set(), set()
        for link in links:
            if link['kind'] == 'isl':
                isl_total += 1
                held = per_link[(link['a'], link['b'])]
                held['near'], held['far'] = min(held['near'], link['range_km']), max(held['far'], link['range_km'])
                if link['available']:
                    isl_up += 1
                    held['up'] += 1
                    up.add((link['a'], link['b']))
            else:
                grounded.add(link['a'])
                station_seen[link['b']][index] = True
                if opportunity and link['b'] == opportunity.station:
                    connected.add(link['a'])
        # How many hops each satellite is from one that sees a station, over the links that are up.
        distance = _reachable(grounded, neighbours, up)
        reach += len(distance)
        hops_sum += sum(distance.values())
        hops_count += len(distance)
        for target in config['targets']:
            # Only the requested target needs all observers. Keep the early exit
            # after the first pass for the ordinary constellation-wide metrics.
            above = (identifier for identifier, state in states.items()
                     if geometry.ground_distance_m(state['latitude_deg'], state['longitude_deg'],
                                                   target['latitude_deg'], target['longitude_deg']) <= target['radius_km'] * 1000.0)
            observers = set(above) if opportunity and target is opportunity.target else None
            over = bool(observers) if observers is not None else next(above, None) is not None
            lit = over and geometry.sun_elevation_deg(target['latitude_deg'], target['longitude_deg'],
                                                     epoch + time_s) >= config['parameters']['observation']['min_sun_elevation_deg']
            target_seen[target['id']][index] = over
            target_lit[target['id']] += int(lit)
            if observers is not None:
                if opportunity.relay and connected:
                    connected = set(_reachable(connected, neighbours, up))
                opportunity.sample(index, observers, lit, connected)
    first = members[0][3]
    rings, seen = [], set()
    for identifier, plane, _slot, orbit in members:
        if plane in seen:
            continue
        seen.add(plane)
        rings.append({'plane': plane, 'points': geometry.ring_points(orbit, epoch, 0.0, RING_POINTS)})
    track = []
    for step in range(int(2 * first.period_s // 60) + 1):
        fixed, _velocity, _inertial = geometry.earth_fixed_state(first, epoch, step * 60.0)
        latitude, longitude, _height = geometry.geodetic(fixed)
        track.append([round(latitude, 3), round(longitude, 3)])
    start = {identifier: satellite.state(identifier, 0.0, 0.0, 0.0, 1.0) for identifier in order}
    total = samples * len(order)
    if names:
        # Orbits given one by one: the neighbours in a plane are as far apart as they were placed, at the start.
        plane_of = {identifier: plane for identifier, plane, _slot, _orbit in members}
        spans = [geometry.distance_m(start[a]['position_ecef_m'], start[b]['position_ecef_m'])
                 for a, b in communication.pairs if plane_of[a] == plane_of[b]]
        neighbour = round(sum(spans) / len(spans) / 1000.0, 1) if spans else None
    else:
        neighbour = round(2 * first.radius_m * math.sin(math.pi / shell['per_plane']) / 1000.0, 1) \
            if shell['per_plane'] > 1 else None
    return {
        'schema_version': 1, 'hours': hours, 'sample_s': SAMPLE_S, 'epoch_utc': config['scenario']['epoch_utc'],
        **({'opportunity': opportunity.report(span_s)} if opportunity else {}),
        'model': '원 궤도 이체 운동, J2 승교점 이동, 구형 지구, 원통 그림자',
        'constellation': {**shell, 'satellites': len(order)},
        'orbit': {'period_min': round(first.period_s / 60.0, 2),
                  'speed_km_s': round(first.radius_m * first.mean_motion_rad_s / 1000.0, 3),
                  'revolutions_per_day': round(86400.0 / first.period_s, 2),
                  'node_drift_deg_per_day': round(math.degrees(first.node_rate_rad_s) * 86400.0, 3),
                  'shadow_pct': round(100.0 * shadow / total, 1), 'neighbour_range_km': neighbour},
        # Each link's share of the time up and how near and far its two ends come.
        'isl_links': [{'a': a, 'b': b, 'available_pct': round(100.0 * held['up'] / samples, 1) if samples else None,
                       'min_range_km': round(held['near'], 1) if samples else None,
                       'max_range_km': round(held['far'], 1) if samples else None}
                      for (a, b), held in per_link.items()],
        'network': {'isl_pairs': len(communication.pairs),
                    'isl_availability_pct': round(100.0 * isl_up / isl_total, 1) if isl_total else None,
                    'ground_reach_pct': round(100.0 * reach / total, 1),
                    'mean_hops_to_ground': round(hops_sum / hops_count, 2) if hops_count else None},
        'stations': [{**station, **_access(station_seen[station['id']], SAMPLE_S, span_s)} for station in config['stations']],
        'targets': [{**target, **_access(target_seen[target['id']], SAMPLE_S, span_s),
                     'daylight_minutes_per_day': round(target_lit[target['id']] * SAMPLE_S / 60.0 * 86400.0 / span_s, 1)}
                    for target in config['targets']],
        'satellites': [{'id': identifier, 'name': names.get(identifier, identifier), 'plane': plane, 'slot': slot,
                        'position_ecef_m': start[identifier]['position_ecef_m'],
                        'latitude_deg': start[identifier]['latitude_deg'], 'longitude_deg': start[identifier]['longitude_deg']}
                       for identifier, plane, slot, _orbit in members],
        'links': [{'a': link['a'], 'b': link['b'], 'kind': link['kind'], 'available': link['available']}
                  for link in communication.links(0.0, start)],
        'rings': rings, 'ground_track': track,
    }
