"""solutions/satellite/mission_simulation/verification.py: the figures of a run and the verdict on each requirement."""
import json

KPIS = ('delivery_ratio', 'delivery_latency_median_min', 'analysis_latency_median_min', 'storage_overflows', 'battery_min_pct', 'isl_availability_pct',
        'target_latency_p95_ms', 'target_missing_pct')


def datum(rng, now):
    created = rng.uniform(0, now)
    analysed = rng.choice((None, created + rng.uniform(0, 900), now - 1800.0, now - 1800.0001, now - 1799.9999))
    delivered = None if analysed is None or rng.random() < .3 else rng.choice((analysed + rng.uniform(0, 2500), analysed + 1800.0, analysed + 1800.0001))
    return {'created_s': created, 'analysed_s': analysed, 'keep': None if analysed is None else rng.random() < .7, 'delivered_s': delivered, 'lost': rng.random() < .1}


def cases(rng, count):
    while True:
        now = rng.choice((0.0, 1800.0, 7200.0, 7200.0, rng.uniform(0, 1e5)))
        total, sent = rng.choice((0, 100, 7)), rng.choice((0, 100, 3))
        facts = {'run_id': 'R', 'time_s': now, 'steps': rng.choice((0, 1440)), 'events': rng.randrange(99), 'data': [datum(rng, now) for _ in range(rng.choice((0, 1, 2, 5, 12)))],
                 'overflows': rng.choice((0, 2)), 'battery_min': rng.choice((0, 1, .2, .19999, rng.random())), 'isl_up': rng.randrange(total + 1), 'isl_total': total,
                 'models': rng.choice(({}, {'satellite': 'standin'})), 'targets': {'bound': rng.choice((0, 1)), 'sent': sent, 'missing': rng.randrange(sent + 1),
                                                                                   'latencies_ms': [rng.choice((20.0, .5, rng.uniform(0, 5000))) for _ in range(rng.choice((0, 1, 19, 20, 21, 40, 1100)))]}}
        requirements = [{'id': f'R-{index}', 'name': '이름', 'kpi': rng.choice((*KPIS, *KPIS, 'nothing', None)), 'compare': rng.choice(('>=', '<=')),
                         'threshold': rng.choice((0, 0.0, 100, 90.0, 20.0, 5, 30.0, .5)), **rng.choice(({}, {'unit': '%'}, {'samples': 'mine', 'note': [1, None]}))}
                        for index in range(rng.randrange(0, 9))]
        if rng.random() < .03:
            facts.pop(rng.choice(('time_s', 'data', 'targets')))
        if rng.random() < .03 and requirements:
            requirements[0].pop('kpi')
        yield facts, requirements


def run(case):
    from solutions.satellite.mission_simulation import verification
    facts, requirements = case
    try:
        found = verification.figures(facts)
    except KeyError:
        return 'KeyError'
    singly = []
    for requirement in requirements:
        for figure in (None, *found):
            for has_targets in (False, True):
                try:
                    singly.append(verification.judge(requirement, figure, has_targets))
                except KeyError:
                    singly.append('KeyError')
    try:
        whole = verification.evaluate(facts, requirements)
    except KeyError:
        whole = 'KeyError'
    return found, singly, whole, json.dumps([found, whole], ensure_ascii=False), verification.now_s(facts), (verification.PASS, verification.FAIL, verification.INVALID, verification.NOT_APPLICABLE, verification.TARGET_KPIS)
