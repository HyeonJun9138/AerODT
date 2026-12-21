"""Bounded rolling search for passenger-carrying flights on shared UAM resources."""
from bisect import bisect_right
from collections import Counter, defaultdict, deque
from typing import NamedTuple
import math
import random

from . import aam_fleet, flight_schedule, flight_scheduler, network_slots, planning_energy, rotation_estimate
from .uam_energy import charge_step


# Search budget for dense hours, calibrated on the 18-port Seoul case.
# These are planning choices, independent of physical separation minima.
WAVE_S = 60
LOOKAHEAD_S = 3 * WAVE_S
GROUP_TRIALS = 3


class _Booking(NamedTuple):
    tail: flight_scheduler._Aircraft
    destination: str
    stand: str
    option: dict
    intervals: tuple
    start: int
    touch: float
    finish: float
    soc: float
    kwh: float
    load: int


def _cycles(origin, choices, free, max_size):
    """A vacant stand terminates a single leg. Full decks require a closed cycle.

    Breadth first, with a bounded frontier on dense networks. No carrier or
    gate changes hands during this search.
    """
    paths = deque([(origin,)])
    examined = 0
    while paths and examined < 48:
        path = paths.popleft()
        examined += 1
        if len(path) > 1 and origin in choices.get(path[-1], ()):
            yield path, origin
        for dest in choices.get(path[-1], ()):
            if len(path) == 1 and free.get(dest):
                yield path, dest
            # Never promise a staggered stand swap where a single departure
            # into a vacant deck can open the return trip instead.
            if (not free.get(origin) and not free.get(dest) and dest in choices
                    and dest not in path and len(path) < max_size and len(paths) < 48):
                paths.append(path + (dest,))


def _variant(row):
    asset = row.get('asset_id')
    return row['seats'], aam_fleet.catalog()[asset]['flight_model'] if asset else None


def optimize(model, *, fleet, stands, demand, start_minutes, end_minutes, seed,
             names=None, scenario_date='', on_progress=None, charger_gates=None,
             demand_release='hour_start', manual_preference=None, passenger_limits=None,
             objective='max_flights'):
    """Replay the same releases under two rankings, keep the best feasible day."""
    start, end, hours = flight_scheduler._window(start_minutes, end_minutes)
    requests = defaultdict(lambda: defaultdict(Counter))
    for row in demand:
        hour = row['hour']
        service = int(row.get('service_hour', hour + 24 * (hour < start // 3600)))
        requests[service][row['from']][row['to']] += int(row['passengers'])
    chargers = {p: set(gates) for p, gates in (charger_gates or {}).items()}
    cabin = sorted(t['seats'] for t in fleet)[(len(fleet)-1)//2] if fleet else 4
    rng = random.Random(seed)
    releases = {left: tuple(flight_scheduler._passenger_releases(requests[left//3600], left, right, cabin, rng))
                for _, left, right in hours} if demand_release == 'spread' else {}
    # One static cost per native family, cabin and path, shared across rankings.
    variants = set(map(_variant, fleet)) or {(cabin, None)}
    lengths, thresholds = {}, defaultdict(dict)
    for pair, options in model.timings.items():
        if not options:
            continue
        for seats, family in variants:
            profiles = [model.profile(*pair, i, seats, family) for i in range(len(options))]
            thresholds[seats, family, pair[0]][pair[1]] = tuple(
                min(rotation_estimate.loaded_cost(p, seats, load)[0] for p in profiles)
                for load in range(seats + 1))
            lengths[pair] = min(lengths.get(pair, math.inf), *map(flight_scheduler._block_seconds, profiles))
    trials = []
    best = None
    policies = ('shortest', 'demand')
    for index, policy in enumerate(policies):
        day = _Day(model, start, end, fleet, stands, chargers, names or {}, manual_preference, lengths, thresholds, objective)
        for step, (hour, left, right) in enumerate(hours):
            if on_progress:
                on_progress(index * len(hours) + step, len(policies) * len(hours))
            quota = passenger_limits.get(left//3600, 0) if passenger_limits is not None else None
            day.fill(hour, left, right, requests[left//3600], releases.get(left), quota, policy)
        result = day.finish(scenario_date, demand_release, policy)
        summary = result['summary']
        trials.append(dict(method=policy, flights=summary['ready_flights'], passengers=summary['carried_passengers'],
                           delay_s=summary['capacity_delay_seconds_total']))
        totals = (summary['ready_flights'], summary['carried_passengers'])
        score = (totals if objective == 'max_flights' else totals[::-1]) + (-summary['capacity_delay_seconds_total'],)
        if best is None or score > best_score:
            best, best_score = result, score
    if on_progress:
        on_progress(len(policies) * len(hours), len(policies) * len(hours))
    best['summary']['optimization']['trials'] = trials
    return best


class _Day:
    def __init__(self, model, start, end, fleet, stands, chargers, names, manual, lengths, thresholds, objective):
        self.model, self.start, self.end = model, start, end
        self.chargers, self.names, self.manual = chargers, names, manual
        self.lengths = lengths
        self.free = {p: dict.fromkeys(gates, start) for p, gates in stands.items()}
        self.fleet, self.flights, self.review, self.notes = [], [], [], []
        self.book = network_slots.ResourceBook()
        self.counts = Counter()
        self.allowance = 0
        self.energy_wait = Counter()
        self.recovery = model.planning['turnaround_recovery_s']
        self.first_threshold = thresholds
        self.payloads = {}
        self.stand_limits = {}
        self.objective = objective
        self.skids = set()
        self.assets = {}
        self.compatible = {}
        self.families = {}
        for row in fleet:
            port = row['vertiport']
            free = self.free.get(port)
            if not free:
                self.notes.append(f"{port} 주기장 부족으로 {row['aircraft_id']} 배치 제외")
                continue
            stand = row.get('stand')
            if stand not in free:
                stand = min(free)
            del free[stand]
            tail = flight_scheduler._Aircraft(row['aircraft_id'], row['seats'], port, stand, start,
                                              row.get('soc_pct', 100.))
            # A carried-over aircraft can use its actual stand from opening,
            # with the same hookup and recovery margins as later rotations.
            if stand in self.chargers.get(port, ()) and tail.arrival_soc < tail.energy_profile['charge_target_pct']:
                tail.charge_start_s = start + tail.energy_profile['connect_delay_s']
            self.fleet.append(tail)
            self.families[tail] = _variant(row)[1]
            asset = row.get('asset_id')
            if asset:
                self.assets[tail.identifier] = asset
                if asset not in self.compatible and model.visits:
                    self.compatible[asset] = frozenset(p for p in stands if model.visits.fits(p, asset))
            self.set_limits(tail)
            if model.visits and model.visits.skid(tail.seats, tail.identifier, asset):
                self.skids.add(tail)
        self.spare_count = sum(map(len, self.free.values()))
        self.balance = False

    def preferred(self, tail):
        return (self.manual and not tail.flights
                and self.manual.get('seats') in (None, tail.seats)
                and self.manual.get('vertiport') in (None, tail.at))

    def set_limits(self, tail):
        # A stand's charge ceiling and feasible load stay constant while
        # charging. Do not split a queue to avoid an ordinary charging wait.
        ceiling = tail.arrival_soc
        if tail.charge_start_s != math.inf:
            ceiling = max(ceiling, tail.energy_profile['charge_target_pct'])
        # Share the hot lookup between models with the same reachable ports.
        coverage = self.compatible.get(self.assets.get(tail.identifier))
        family = self.families[tail]
        key = tail.at, tail.seats, family, ceiling, coverage
        if key not in self.payloads:
            offers = {}
            for dest, costs in self.first_threshold[tail.seats, family, tail.at].items():
                if coverage is not None and dest not in coverage:
                    continue
                cap = max(0, bisect_right(costs, ceiling + 1e-7) - 1)
                offers[dest] = cap, costs
            self.payloads[key] = offers
        self.stand_limits[tail] = key, self.payloads[key]

    def payload(self, tail, dest):
        _, offers = self.stand_limits[tail]
        cap, _ = offers[dest]
        return cap

    def soc(self, tail, when):
        # Preserve the recovery margin even on energy-limited rotations:
        # useful charge time ends this far before the next dispatch.
        when -= self.recovery
        if tail.charge_start_s >= when or tail.stand not in self.chargers.get(tail.at, ()):
            return tail.arrival_soc
        return charge_step(tail.energy_profile, tail.arrival_soc, when - tail.charge_start_s)[0]

    def insert(self, tail, dest, target, now, latest, reasons, load):
        pair = tail.at, dest
        load = min(load, self.payload(tail, dest), self.allowance)
        if load <= 0:
            return None
        best = None
        soc = self.soc(tail, now)
        cabin = flight_schedule.seat_class(tail.seats)
        asset = self.assets.get(tail.identifier)
        family = self.families[tail]
        visits = self.model.visits
        for index in range(len(self.model.timings[pair])):
            profile = self.model.profile(*pair, index, tail.seats, family)
            if asset and visits and (not visits.fits(tail.at, asset, tail.stand, profile['from_fato'])
                                     or not visits.fits(dest, asset, target, profile['to_fato'])):
                reasons[pair].add('기종과 주기장 또는 FATO 규격 불일치')
                continue
            threshold, kwh = rotation_estimate.loaded_cost(profile, tail.seats, load)
            if soc + 1e-7 < threshold:
                self.counts['energy_rejected_options'] += 1
                reasons[pair].add('필요 출발 잔량 미확보')
                continue
            data = self.model.leg(*pair, tail.stand, target, index, tail.seats, tail in self.skids, family)
            if data is None:
                reasons[pair].add('사용 가능한 지상·공중 경로 없음')
                continue
            leg, specs = data
            block = flight_scheduler._block_seconds(leg)
            turn = max(leg['turnaround_s'], cabin['turnaround_seconds']) + self.recovery
            limit = min(latest, self.end - block - turn)
            if limit < now:
                self.counts['closing_rejections'] += 1
                reasons[pair].add('운영 종료 전 회전 완료 불가')
                continue
            if best:
                limit = min(limit, best.finish - block - turn)
            found = self.book.find(now, specs, limit)
            if found is None:
                if not best:
                    self.counts['capacity_spill_events'] += 1
                    reasons[pair].add('지상·공중 자원 시간대 중복')
                continue
            start, specs = found
            finish = start + block + turn
            if not best or finish < best.finish:
                best = _Booking(tail, dest, target, leg, specs, start, start + block - leg['gate_in_s'],
                                finish, self.soc(tail, start), kwh, load)
        return best

    def group(self, members, last, now, latest, reasons, waiting):
        # The native PSU admits full-deck exchanges as a single bundle.
        # If only one side was delayed, retry once at the latest member's
        # time. Never count on a departure that will not yet be eligible.
        if len(members) == 2 and self.model.visits:
            keys = [(t.at, t.stand, t.seats, t in self.skids, self.families[t]) for t in members]
            if not self.model.can_exchange(*keys):
                for tail, other in (members, members[::-1]):
                    reasons[tail.at, other.at].add('주기장 맞교환을 위한 동시 출발 경로 미확보')
                return None
        bookings = self._try_group(members, last, now, latest, reasons, waiting)
        if not bookings or len(bookings) == 1 or not self.model.visits:
            return bookings
        start = max(b.start for b in bookings)
        if all(b.start == start for b in bookings):
            return bookings
        for b in reversed(bookings):
            self.book.undo(b.start, b.intervals)
        return self._try_group(members, last, start, start, reasons, waiting)

    def _try_group(self, members, last, now, latest, reasons, waiting):
        bookings = []
        for index, tail in enumerate(members):
            if len(members) > 1:
                other = members[(index+1) % len(members)]
                dest, target = other.at, other.stand
                booking = self.insert(tail, dest, target, now, latest, reasons, waiting[tail.at][dest])
            else:
                dest = last
                # Prefer powered gates, but a disconnected first gate must
                # not hide a second path. A slot already claimed by a future
                # departure is not a parking credit before that departure.
                # On a small network, one long-range port can accumulate
                # *all* empty stands. Short-range tails on the other decks
                # then have nowhere to land, even after a full recharge.
                if self.balance and len(self.free[tail.at]) == self.spare_count - 1 and not self.preferred(tail):
                    reasons[tail.at, dest].add('다른 버티포트의 마지막 도착 주기장 확보')
                    break
                targets = sorted(self.free[dest], key=lambda g: (
                    g not in self.chargers.get(dest, ()), self.free[dest][g], g))
                booking = None
                for gate in targets:
                    release = self.free[dest][gate]
                    if release > latest:
                        reasons[tail.at, dest].add('도착 전 주기장 미확보')
                        continue
                    booking = self.insert(tail, dest, gate, max(now, release), latest, reasons,
                                          waiting[tail.at][dest])
                    if booking:
                        break
            if not booking:
                break
            self.book.reserve(booking.start, booking.intervals)
            bookings.append(booking)
        if len(bookings) == len(members):
            valid = True
            for i, b in enumerate(bookings):
                # Require the outgoing aircraft to have reached its pad by
                # the start of landing. Never depend on a speculative vacancy.
                if len(bookings) > 1:
                    prior = bookings[(i+1) % len(bookings)]
                    clear = prior.start + prior.option['gate_out_s']
                else:
                    clear = self.free[last][b.stand]
                if b.touch - b.option['landing_s'] < clear:
                    self.counts['arrival_gate_rejections'] += 1
                    reasons[b.tail.at, b.destination].add('도착 전 주기장 미확보')
                    valid = False
                    break
            if valid:
                return bookings
        for b in reversed(bookings):
            self.book.undo(b.start, b.intervals)
        return None

    def _onward(self, tail, dest):
        """Count possible next legs; this ranks tails, never reserves a future gate."""
        if not self.chargers.get(dest):
            return 0
        target = tail.energy_profile['charge_target_pct']
        options = self.first_threshold[tail.seats, self.families[tail], dest]
        coverage = self.compatible.get(self.assets.get(tail.identifier))
        return sum(1 for port, costs in options.items() if costs[1] <= target
                   and (port == tail.at or self.free.get(port)) and (coverage is None or port in coverage))

    def fill(self, hour, left, right, requested, releases, quota, policy):
        if quota is not None:
            self.allowance += quota
        else:
            self.allowance = math.inf
        reasons = defaultdict(set)
        lots = defaultdict(deque)
        pending = deque(releases or ())
        waiting = {p: Counter(q) if releases is None else Counter() for p, q in requested.items()}
        served = Counter()
        dense = sum(len(od) for od in requested.values()) >= 36
        # Keep the first ranking unrestricted. Only the alternative looks
        # one hop ahead, without growing the search budget on large days.
        self.balance = (policy == 'demand' and bool(self.assets)
                        and len(self.free) >= 3 and self.spare_count >= 2)
        upcoming = defaultdict(deque)
        if policy == 'demand' and self.objective == 'passengers':
            for at, a, b, _ in pending:
                upcoming[a, b].append(at)
        for now in range(left, right, WAVE_S):
            if self.allowance <= 0:
                break
            while pending and pending[0][0] <= now:
                when, a, b, count = pending.popleft()
                if upcoming:
                    upcoming[a, b].popleft()
                waiting[a][b] += count
                lots[a, b].append((when, count))
            ready = defaultdict(list)
            charges, needs, limits = {}, {}, {}
            deficient = set()
            for tail in self.fleet:
                if tail.available_at > now or not waiting.get(tail.at):
                    continue
                charge = self.soc(tail, now) + 1e-7
                charges[tail] = charge
                key, offers = self.stand_limits[tail]
                if key not in limits:
                    costs = {}
                    for b, count in waiting[tail.at].items():
                        if b in offers:
                            cap, thresholds = offers[b]
                            load = cap if cap <= count and cap <= self.allowance else min(count, self.allowance)
                            costs[b] = thresholds[load] if load else math.inf
                        elif (tail.at, b) in self.lengths:
                            reasons[tail.at, b].add('도착지 기체 크기 제한')
                    limits[key] = costs, min(costs.values(), default=math.inf)
                needs[tail], required = limits[key]
                if not needs[tail]:
                    continue
                if charge < required:
                    # Count only the part of this wave spent charging for
                    # released demand. An unavailable charger cannot provide
                    # a future departure and must not accrue fictitious wait.
                    powered = tail.stand in self.chargers.get(tail.at, ())
                    source = tail.at, powered
                    if source not in deficient:
                        deficient.add(source)
                        for b in waiting[tail.at]:
                            if b in offers:
                                reasons[tail.at, b].add('필요 출발 잔량 미확보')
                                if not powered:
                                    reasons[tail.at, b].add('출발 주기장에 충전기 없음')
                    if (not powered or tail.charge_start_s == math.inf
                            or required > tail.energy_profile['charge_target_pct']):
                        self.counts['energy_rejected_options'] += 1
                        continue
                    until = min(right, now + WAVE_S)
                    if self.soc(tail, until) >= required:
                        duration = planning_energy.charge_wait_s(tail.energy_profile, tail.arrival_soc, required)
                        if duration is not None:
                            until = min(until, tail.charge_start_s + duration + self.recovery)
                    self.energy_wait[tail.identifier] += max(0., until - now)
                    continue
                ready[tail.at].append(tail)
            choices = {}
            for a, tails in ready.items():
                tails.sort(key=lambda t: (not self.preferred(t), t.available_at, -t.seats, t.identifier))
                choices[a] = []
                for b in waiting[a]:
                    if (a, b) not in self.lengths:
                        continue
                    if not self.free.get(b) and b not in ready:
                        reasons[a, b].add('도착 전 주기장 미확보')
                        self.counts['arrival_gate_rejections'] += 1
                        continue
                    # One alternative batches partial loads for up to three
                    # minutes. A passenger never boards before release.
                    future = upcoming.get((a, b))
                    if (future and future[0] - now <= 3 * WAVE_S and not self.preferred(tails[0])
                            and waiting[a][b] < min(self.allowance, max(t.seats for t in tails))
                            and now - lots[a, b][0][0] < 3 * WAVE_S):
                        continue
                    if any(charges[t] >= needs[t].get(b, math.inf) for t in tails):
                        choices[a].append(b)
                    elif any(b in needs[t] for t in tails):
                        reasons[a, b].add('필요 출발 잔량 미확보')
                if policy == 'shortest':
                    choices[a].sort(key=lambda b: (self.lengths[a,b], -waiting[a][b], b))
                else:
                    choices[a].sort(key=lambda b: (-waiting[a][b], self.lengths[a,b], b))
                if self.balance:
                    choices[a].sort(key=lambda b: -len(self.free[b]))
                if dense and len(choices[a]) > 2:
                    # Shift the shortlist each wave so a blocked pair cannot
                    # indefinitely hide a viable third destination.
                    offset = (now//WAVE_S) % min(3, len(choices[a]))
                    choices[a] = choices[a][offset:] + choices[a][:offset]
            # Rebuild at each minute. Within a wave each port contributes at
            # most one tail. Rotate equal-priority origins to avoid ID bias.
            order = sorted(ready)
            shift = (now // WAVE_S) % max(1, len(order))
            order = order[shift:] + order[:shift]
            order.sort(key=lambda p: (not self.preferred(ready[p][0]), len(self.free[p]) if self.balance else 0,
                                      ready[p][0].available_at))
            for a in order:
                if not self.allowance or not choices.get(a):
                    continue
                attempts = 0
                for path, last in _cycles(a, choices, self.free, min(6, self.allowance)):
                    if attempts >= (GROUP_TRIALS if dense else 5):
                        break
                    if any(not choices.get(p) for p in path):
                        continue
                    attempts += 1
                    # Choose a charged tail for each edge before opening any
                    # tentative slot. Avoid blocking a port on its oldest tail.
                    destinations = path[1:] + (last,)
                    alternatives = []
                    for p, dest in zip(path, destinations):
                        eligible = [t for t in ready[p] if charges[t] >= needs[t].get(dest, math.inf)]
                        if not eligible:
                            reasons[p, dest].add('필요 출발 잔량 미확보')
                            break
                        if self.objective == 'passengers' or (dense and self.assets):
                            # For a mixed fleet, rank by the number able to
                            # board this leg after reserve, not just cabin size.
                            # The day still gets scored by the chosen objective.
                            eligible.sort(key=lambda t: (not self.preferred(t),
                                -min(waiting[p][dest], self.payload(t, dest)), t.seats if dense else 0))
                        if self.balance and not dense:
                            eligible.sort(key=lambda t: (not self.preferred(t), -self._onward(t, dest)))
                        alternatives.append(eligible)
                    if len(alternatives) < len(path):
                        continue
                    # Limit advance commitments on dense networks so newer
                    # arrivals can still fill a near-term opening.
                    latest = min(right-1, now + LOOKAHEAD_S) if dense else right-1
                    members = [tails[0] for tails in alternatives]
                    group = self.group(members, last, now, latest, reasons, waiting)
                    if not group and not dense:
                        # A second stand or cabin class may avoid a blocked
                        # taxi route or an energy deficit on the same exchange.
                        alternate = [tails[min(1, len(tails)-1)] for tails in alternatives]
                        if alternate != members:
                            group = self.group(alternate, last, now, latest, reasons, waiting)
                    if not group:
                        continue
                    if len(group) > 1:
                        self.counts['coordinated_departure_groups'] += 1
                        self.counts['coordinated_departure_flights'] += len(group)
                    else:
                        b = group[0]
                        del self.free[last][b.stand]
                        self.free[a][b.tail.stand] = b.start + b.option['gate_out_s']
                    for i, b in enumerate(group):
                        source, dest = b.tail.at, b.destination
                        load = min(b.load, self.allowance - (len(group)-i-1))
                        if load != b.load:
                            _, kwh = rotation_estimate.loaded_cost(b.option, b.tail.seats, load)
                            b = b._replace(kwh=kwh, load=load)
                        self.allowance -= load
                        waiting[source][dest] -= load
                        if not waiting[source][dest]:
                            del waiting[source][dest]
                        served[source, dest] += load
                        demand_ready = left
                        if releases is not None:
                            rest = load
                            queue = lots[source, dest]
                            while rest:
                                demand_ready, count = queue.popleft()
                                if count > rest:
                                    queue.appendleft((demand_ready, count-rest))
                                rest -= min(rest, count)
                        del choices[source]
                        self.commit(b, now, hour, left//3600, demand_ready, load)
                    break
        for a, destinations in requested.items():
            for b, count in destinations.items():
                assigned = served[a, b]
                why = reasons[a, b]
                if not self.allowance:
                    why.add('시간대별 목표 인원 도달')
                self.review.append({'from': a, 'to': b, 'hour': hour, 'service_hour': left//3600,
                    'passengers': count, 'carried_passengers': assigned, 'unserved_passengers': count-assigned,
                    'network_lost_passengers': 0,
                    'reasons': sorted(why or {'가용 기체·주기장 순환 미확보'}) if count > assigned else []})

    def commit(self, b, now, hour, service, ready, load):
        tail, leg = b.tail, b.option
        if self.preferred(tail):
            self.manual = None
        lift = b.start + leg['gate_out_s']
        parked = b.touch + leg['gate_in_s']
        after = b.soc - 100. * b.kwh / tail.energy_profile['capacity_kwh']
        charge_s = self.book.charge(tail.at, tail.stand, tail.charge_start_s, b.start, self.recovery)
        self.flights.append(dict(aircraft_id=tail.identifier, seat_capacity=tail.seats, passenger_count=load,
            estimated_departure_soc_pct=round(b.soc, 3), estimated_arrival_soc_pct=round(after, 3),
            required_departure_soc_pct=round(rotation_estimate.loaded_cost(leg, tail.seats, load)[0], 6),
            charge_window_s=charge_s,
            aircraft_type_id=flight_schedule.seat_class(tail.seats)['type_id'],
            origin_vertiport_id=tail.at, destination_vertiport_id=b.destination,
            origin_vertiport_name=self.names.get(tail.at, ''), destination_vertiport_name=self.names.get(b.destination, ''),
            demand_hour=hour, demand_service_hour=service, demand_ready_s=ready,
            departure_stand_id=tail.stand, departure_fato_id=leg['from_fato'],
            arrival_stand_id=b.stand, arrival_fato_id=leg['to_fato'], off_block_s=b.start,
            lift_off_s=lift, departure_handoff_s=lift + leg['takeoff_s'], touchdown_s=b.touch,
            in_block_s=parked, turnaround_complete_s=b.finish, departure_resource_wait_s=b.start-now,
            arrival_resource_wait_s=0., route_path=leg['route_path'], route_distance_m=leg.get('route_distance_m'),
            flight_status=flight_schedule.READY_STATUS))
        if tail.identifier in self.assets:
            self.flights[-1].update(aircraft_asset_id=self.assets[tail.identifier],
                                    ground_mode='carrier' if tail in self.skids else 'taxi')
        self.counts['energy_scheduled_kwh'] += b.kwh
        if tail.identifier in self.energy_wait:
            self.counts['energy_wait_seconds_total'] += self.energy_wait.pop(tail.identifier)
            self.counts['energy_delayed_flights'] += 1
        tail.arrival_soc = after
        tail.charge_start_s = (parked + max(tail.energy_profile['connect_delay_s'], leg['alighting_s'])
                               if b.stand in self.chargers.get(b.destination, ()) else math.inf)
        tail.at, tail.stand, tail.available_at = b.destination, b.stand, b.finish
        tail.flights += 1
        self.set_limits(tail)

    def finish(self, date, release, policy):
        flights = sorted(self.flights, key=lambda f: (f['off_block_s'], f['aircraft_id']))
        for i, f in enumerate(flights, 1):
            f['flight_plan_id'] = f'FPL{i:06d}'
        n = len(flights)
        counts = self.book.audit()
        turns = [t.flights for t in self.fleet]
        delays = [f['departure_resource_wait_s'] for f in flights]
        total = sum(r['passengers'] for r in self.review)
        carried = sum(f['passenger_count'] for f in flights)
        summary = dict(flights=n, ready_flights=n, unresolved_flights=0, demand_release=release,
            start_seconds=self.start, end_seconds=self.end, aircraft=len(turns), used_aircraft=sum(map(bool, turns)),
            demand_passengers=total, carried_passengers=carried, unserved_passengers=total-carried,
            capacity_delayed_flights=sum(map(bool, delays)), capacity_delay_seconds_total=sum(delays),
            capacity_delay_seconds_max=max(delays, default=0), fato_slot_reservations=counts.get('fato', 0),
            arrival_entry_reservations=counts.get('arrival_entry', 0), turnaround_recovery_seconds=self.recovery,
            energy_planning=True, energy_calibration_id=rotation_estimate.CALIBRATION_ID,
            energy_scheduled_kwh=round(self.counts['energy_scheduled_kwh'], 1),
            rotation_flights_min=min(turns, default=0), rotation_flights_max=max(turns, default=0),
            rotation_flights_mean=round(n/len(turns), 2) if turns else 0.,
            optimization=dict(method=policy, reservations=counts, objective=self.objective,
                              wave_s=WAVE_S, dense_lookahead_s=LOOKAHEAD_S))
        if self.fleet:
            summary['charger_kw'] = self.fleet[0].energy_profile['charger_kw']
        if self.assets:
            summary['by_aircraft_model'] = aam_fleet.breakdown(self.assets, flights)
            # Use the cheapest one-passenger departure on a *full* battery,
            # not today's SOC, charger availability, demand or gate calendar.
            limited = Counter()
            for tail in self.fleet:
                if tail.flights:
                    continue
                _, offers = self.stand_limits[tail]
                if offers and all(costs[1] > 100. + 1e-7 for _, costs in offers.values()):
                    limited[tail.at] += 1
            if limited:
                summary['range_limited_aircraft'] = dict(limited)
        for key in ('capacity_spill_events', 'arrival_gate_rejections', 'closing_rejections',
                    'coordinated_departure_groups', 'coordinated_departure_flights', 'energy_delayed_flights',
                    'energy_wait_seconds_total', 'energy_rejected_options'):
            summary[key] = self.counts[key]
        summary['energy_spill_events'] = len(self.energy_wait)
        summary['energy_wait_seconds_total'] = round(summary['energy_wait_seconds_total'], 1)
        if self.manual:
            self.notes.append('수동 우선 배치 조건에 맞는 편을 만들지 못했습니다.')
        return dict(schema_version=flight_scheduler.SCHEMA_VERSION, scenario_id='', scenario_date=date,
                    flights=flights, notes=self.notes, demand_review=self.review, summary=summary)
