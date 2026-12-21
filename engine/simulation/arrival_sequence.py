"""Compare feasible touchdown sequences for one FATO using current arrival observations."""
from heapq import heappop, heappush
from itertools import permutations
from math import isfinite


_GROUP_WARNINGS = (None, '현재 가능한 모든 순서에서 한 편 이상 예비 잔량 미달 예상',
                   '현재 가능한 모든 순서에서 한 편 이상 위험 잔량 미달 예상')


def _energy(observation):
    keys = ('unimpeded_touchdown_soc_pct', 'hold_soc_pct_per_s', 'reserve_soc_pct', 'critical_soc_pct')
    values = tuple(observation.get(k) for k in keys)
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and isfinite(v) for v in values):
        return None
    direct, burn, reserve, critical = values
    return values if direct <= 100 and burn > 0 and 0 <= critical <= reserve <= 100 else None


def _duration(observation, key, default=0.):
    seconds = observation.get(key)
    if isinstance(seconds, bool) or not isinstance(seconds, (int, float)):
        return default
    return seconds if isfinite(seconds) and seconds >= 0 else default


def plan_arrivals(queue, observations, pad, now, buffer_s, tuning, *, occupied_until=None):
    """Keep grants and uncontested openings. Compare alternatives only among pending arrivals."""
    mode = tuning.arrival_sequence_policy
    sep = tuning.landing_separation_s
    eta = {c: max(now, float(observations[c.flight_id]['eta_s'])) for c in queue}
    available = {c: float(observations[c.flight_id].get('pad_available_s', now)) for c in queue}
    soonest = {c: max(eta[c] + buffer_s, available[c]) for c in queue}
    direct_eta = {c: now + _duration(observations[c.flight_id], 'unimpeded_duration_s', eta[c] - now)
                  for c in queue}
    energies = {c: _energy(observations[c.flight_id]) for c in queue}
    descent = {c: _duration(observations[c.flight_id], 'final_descent_s') for c in queue}
    vacate = {c: _duration(observations[c.flight_id], 'pad_vacate_s') for c in queue}
    fixed = [c for c in queue if c.approach_started_s is not None or c.final_authorized_s is not None]
    pending = [c for c in queue if c not in fixed]
    manual = tuning.manual_arrival_priority and any(observations[c.flight_id].get('manual') for c in pending)
    compare = mode in ('balanced', 'reserve') and not manual and all(energies[c] for c in pending)
    if not compare:
        # The caller supplies the existing committed/manual/ETA ordering.
        # Missing telemetry or explicit ETA mode must reproduce its bookings.
        fixed, pending = [], list(queue)
    else:
        fixed.sort(key=lambda c: (c.final_authorized_s is None, c.final_authorized_s or 0.,
                                  c.approach_started_s or 0.))

    def allocate(order, last_slot, last_touchdown, clear_at):
        slots = []
        for c in order:
            wanted = max(now, soonest[c], last_slot + sep)
            slot = pad.earliest(wanted, 'arrival', sep)
            # The dispatch buffer is slack. A fresh path estimate can refine
            # when a pilot will actually arrive without changing this booking.
            scheduled_delay = max(0., slot - buffer_s - eta[c])
            # The next final may begin only after the previous aircraft has
            # taxied out. Touchdown separation and vacate+descent overlap;
            # whichever takes longer determines this forecast.
            touchdown = max(direct_eta[c] + scheduled_delay, last_touchdown + sep,
                            clear_at + descent[c], available[c])
            touchdown = pad.earliest(touchdown, 'arrival', sep)
            wait = touchdown - direct_eta[c]
            energy = energies[c]
            soc = energy[0] - wait * energy[1] if energy else None
            slots.append((c, slot, touchdown, wait, soc))
            last_slot, last_touchdown = slot, touchdown
            clear_at = touchdown + vacate[c]
        return slots

    unset = float('-inf')
    clear_at = occupied_until if occupied_until is not None else unset
    fixed_slots = allocate(fixed, unset, unset, clear_at)
    last_slot, last_touchdown = fixed_slots[-1][1:3] if fixed_slots else (unset, unset)
    if fixed_slots:
        clear_at = last_touchdown + vacate[fixed_slots[-1][0]]

    def plan(order):
        return allocate(order, last_slot, last_touchdown, clear_at)

    def score(slots):
        critical = []
        reserves = []
        waits = []
        for c, _, _, wait, soc in slots:
            _, _, reserve, floor = energies[c]
            critical.append(max(0., floor - soc))
            reserves.append(reserve - soc)
            # Count delay already experienced relative to the first requested
            # touchdown, including this candidate's remaining slot delay.
            waits.append(wait + max(0., eta[c] - c.wanted_s))
        worst = max(reserves)
        return (max(critical), sum(critical), max(0., max(waits) - tuning.maximum_hold_s),
                worst if mode == 'reserve' else max(0., worst), sum(max(0., d) for d in reserves),
                max(waits) + sum(waits))

    def warning_level(slots):
        return max((2 if soc < energies[c][3] else int(soc < energies[c][2])
                    for c, _, _, _, soc in slots), default=0)

    selected = plan(pending)
    exhaustive = compare and len(queue) > 1 and len(pending) <= 4 and all(energies.values())
    unavoidable = warning_level(selected) if exhaustive else 0
    reason = '접지 가능 시각과 패드 간격'
    if compare and len(pending) > 1:
        # Flights separated by a whole free slot do not compete. A later
        # arrival must not strand an earlier aircraft beside an idle pad.
        earliest = {c: pad.earliest(max(soonest[c], last_slot + sep), 'arrival', sep) for c in pending}
        def admissible(order):
            # A later element with an entire free slot before this one is
            # a missed predecessor. A suffix minimum suffices for all pairs.
            following = float('inf')
            for c in reversed(order):
                if following + sep <= earliest[c]:
                    return False
                following = min(following, earliest[c])
            return True

        # The last issued order is the tie breaker. Small fluctuations in ETA
        # or extrapolated state of charge should not alternate the next pilot.
        previous = sorted(pending, key=lambda c: (c.cleared_s if c.cleared_s is not None else float('inf'),
                                                 c.requested_s, c.sequence))
        if all(c.arrival_forecast and c.arrival_forecast.get('policy') == mode for c in pending) and admissible(previous):
            selected = plan(previous)
        if len(pending) <= 4:
            candidates = permutations(pending)
        else:
            # Time left to reserve depends on both the SOC and the hold
            # burn rate. Select the earliest deadline among eligible flights
            # so that a tail can advance several positions in one refresh.
            released = sorted(pending, key=lambda c: (earliest[c], c.sequence))
            def by_deadline(threshold):
                priority = []
                result = []
                placed = set()
                front = available = 0
                while len(result) < len(released):
                    while released[front] in placed:
                        front += 1
                    limit = earliest[released[front]] + sep
                    while available < len(released) and (available == front or earliest[released[available]] < limit):
                        c = released[available]
                        deadline = direct_eta[c] + (energies[c][0] - energies[c][threshold]) / energies[c][1]
                        heappush(priority, (deadline, earliest[c], c.sequence, c))
                        available += 1
                    c = heappop(priority)[-1]
                    placed.add(c)
                    result.append(c)
                return result

            aged = sorted(pending, key=lambda c: (c.requested_s, soonest[c], c.sequence))
            urgent = sorted(pending, key=lambda c: (energies[c][0] - energies[c][2], soonest[c], c.sequence))
            order = [s[0] for s in selected]
            swaps = [order[:i] + [order[i+1], order[i]] + order[i+2:] for i in range(min(len(order)-1, 32))]
            candidates = [pending, aged, urgent, by_deadline(2), by_deadline(3), *swaps]
        best = selected
        best_score = score(best)
        for candidate in candidates:
            if admissible(candidate):
                proposed = plan(candidate)
                value = score(proposed)
                if unavoidable:
                    unavoidable = min(unavoidable, warning_level(proposed))
                if value < best_score:
                    best, best_score = proposed, value
        initial = score(selected)
        # Percentage-point noise and little changes inside the EAT revision
        # window leave the previous advice intact. Critical deficits always
        # take precedence over lower-ranked objectives.
        for before, after, tolerance in zip(initial, best_score, (.1, .1, 1., .25, .25, tuning.eat_revision_s)):
            if abs(before - after) > tolerance:
                if after < before:
                    selected = best
                break
        reason = '예상 착륙 잔량과 누적 대기시간 비교' if mode == 'balanced' else '최저 예상 착륙 예비량 우선'
    elif manual:
        reason = '수동 접근 우선순위 유지'
    elif mode != 'eta' and any(not energies[c] for c in pending):
        reason = '배터리 예측 자료 부족, 접지 가능 시각 적용'

    if exhaustive:
        unavoidable = max(unavoidable, warning_level(fixed_slots))
    result = []
    for rank, (c, slot, touchdown, wait, soc) in enumerate((*fixed_slots, *selected), 1):
        energy = energies[c]
        forecast = dict(policy=mode, order=rank, expected_wait_s=round(wait, 1),
                        group_warning=_GROUP_WARNINGS[unavoidable],
                        group_warning_level=(None, 'reserve', 'critical')[unavoidable],
                        touchdown_soc_pct=round(max(0., soc), 2) if energy else None,
                        direct_touchdown_soc_pct=round(max(0., energy[0]), 2) if energy else None,
                        touchdown_shortfall_pct=round(max(0., -soc), 2) if energy else None,
                        reserve_soc_pct=energy[2] if energy else None,
                        critical_soc_pct=energy[3] if energy else None,
                        expected_touchdown_s=round(touchdown, 1), pad_vacate_s=round(vacate[c], 1),
                        reason='기발행 접근 허가 유지' if c.approach_started_s is not None or
                        c.final_authorized_s is not None else reason)
        result.append((c, slot, forecast))
    return result
