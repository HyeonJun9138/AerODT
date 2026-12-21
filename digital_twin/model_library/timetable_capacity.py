"""Passenger targets from complete trial timetables. Never a certified throughput limit."""
from collections import Counter
from math import ceil


def percentage(value):
    if type(value) is not int or not 1 <= value <= 100:
        raise ValueError("수송력 비율은 1~100 사이의 정수로 입력하세요")
    return value


def probe_sizes(fleet, legs, start, end):
    """Size test queues, not the capacity. The scheduler measures the latter.

    Cover sparse OD networks as well as a fleet with many short rotations.
    Two different loads matter because greedy dispatch is not monotone.
    Passenger releases are grouped by minute, not expanded into individuals.
    """
    minutes = (end - start) % 1440
    cabins = [row["seats"] for row in fleet]
    base = max(sum(cabins) * ceil(minutes / 30),
               len(legs) * ceil(minutes / 60) * max(cabins, default=1), 1)
    return (4 * base, 12 * base)


def hourly(rows):
    counts = Counter()
    for hour, passengers in rows:
        counts[hour] += passengers
    return dict(sorted(counts.items()))


def target_count(reference, percent):
    return max(int(reference > 0), (reference * percentage(percent) + 50) // 100)


def limits(reference, percent):
    """Round cumulative targets, with a one-person minimum for small experiments."""
    total, released, result = 0, 0, {}
    goal = target_count(sum(reference.values()), percent)
    for hour, passengers in sorted(reference.items()):
        total += passengers
        count = (total * percent + 50) // 100
        result[hour] = count - released
        released = count
    if goal > released:
        # A tiny experiment still needs one passenger in a non-empty hour.
        result[max(reference, key=reference.get)] += goal - released
    return result


def describe(reference, percent, trials, assigned=None):
    quotas = limits(reference, percent)
    peak, target = sum(reference.values()), sum(quotas.values())
    result = dict(reference_passengers=peak, target_passengers=target, percent=percent,
                  reference_flights=max(trials, key=lambda t: t["passengers"])["flights"],
                  trials=trials, hours=[])
    if assigned is not None:
        actual = sum(assigned.values())
        result.update(assigned_passengers=actual, shortfall_passengers=target - actual,
                      achieved_pct=round(100 * actual / target, 2) if target else None)
    for hour in sorted(reference.keys() | (assigned or {}).keys()):
        bucket = dict(service_hour=hour, reference=reference.get(hour, 0), target=quotas.get(hour, 0))
        if assigned is not None:
            bucket["assigned"] = assigned.get(hour, 0)
        result["hours"].append(bucket)
    return result
