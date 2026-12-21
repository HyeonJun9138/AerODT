"""Test and verification of an SDC run: performance figures from the run's record, and each
requirement judged against them.

A figure with nothing behind it is not a pass. Every figure carries how many samples it
was computed from, and a requirement whose figure has none is INVALID, not PASS. A
requirement about execution targets is not applicable (NA) to a run that has none.
"""
import statistics

from solutions.satellite.mission_simulation.configuration import DELIVERY_DEADLINE_S

PASS, FAIL, INVALID, NOT_APPLICABLE = 'PASS', 'FAIL', 'INVALID', 'NA'
TARGET_KPIS = ('target_latency_p95_ms', 'target_missing_pct')


def _figure(identifier, name, unit, value, samples, digits=1):
    return {'id': identifier, 'name': name, 'unit': unit, 'samples': samples,
            'value': None if value is None or samples == 0 else round(value, digits)}


def figures(facts):
    """Performance figures of a run. `facts` is what the run recorded (SdcRun.facts)."""
    now, data = facts['time_s'], facts['data']
    due = [item for item in data if item['keep'] and item['analysed_s'] is not None
           and item['analysed_s'] <= now - DELIVERY_DEADLINE_S]
    on_time = [item for item in due if item['delivered_s'] is not None
               and item['delivered_s'] - item['analysed_s'] <= DELIVERY_DEADLINE_S]
    delivered = [item for item in data if item['keep'] and item['delivered_s'] is not None]
    analysed = [item for item in data if item['analysed_s'] is not None]
    targets, steps = facts['targets'], facts['steps']
    latencies = sorted(targets['latencies_ms'])
    p95 = latencies[min(len(latencies) - 1, int(0.95 * len(latencies)))] if latencies else None
    return [
        _figure('delivery_ratio', '선별 데이터 지상 전달률', '%', 100.0 * len(on_time) / len(due) if due else None, len(due)),
        _figure('delivery_latency_median_min', '전달 지연 중앙값', 'min',
                statistics.median((item['delivered_s'] - item['created_s']) / 60.0 for item in delivered) if delivered else None,
                len(delivered)),
        _figure('analysis_latency_median_min', '분석 대기 중앙값', 'min',
                statistics.median((item['analysed_s'] - item['created_s']) / 60.0 for item in analysed) if analysed else None,
                len(analysed)),
        _figure('storage_overflows', '저장 초과', '건', float(facts['overflows']), steps, 0),
        _figure('battery_min_pct', '배터리 최저 잔량', '%', 100.0 * facts['battery_min'], steps),
        _figure('isl_availability_pct', '위성 간 링크 가용률', '%',
                100.0 * facts['isl_up'] / facts['isl_total'] if facts['isl_total'] else None, facts['isl_total']),
        _figure('target_latency_p95_ms', '실행 대상 응답 지연 p95', 'ms', p95, len(latencies), 0),
        _figure('target_missing_pct', '실행 대상 응답 누락', '%',
                100.0 * targets['missing'] / targets['sent'] if targets['sent'] else None, targets['sent']),
    ]


def judge(requirement, figure, has_targets):
    if figure is None:
        return INVALID
    if figure['id'] in TARGET_KPIS and not has_targets:
        return NOT_APPLICABLE
    if figure['value'] is None:
        return INVALID
    met = figure['value'] >= requirement['threshold'] if requirement['compare'] == '>=' else figure['value'] <= requirement['threshold']
    return PASS if met else FAIL


def evaluate(facts, requirements):
    """Figures, each requirement's verdict, and the verdict of the run as a whole."""
    found = figures(facts)
    by_id = {figure['id']: figure for figure in found}
    has_targets = facts['targets']['bound'] > 0
    judged = []
    for requirement in requirements:
        figure = by_id.get(requirement.get('kpi'))
        judged.append({**requirement, 'status': judge(requirement, figure, has_targets),
                       'value': figure['value'] if figure else None, 'samples': figure['samples'] if figure else 0})
    applicable = [item['status'] for item in judged if item['status'] != NOT_APPLICABLE]
    verdict = FAIL if FAIL in applicable else INVALID if INVALID in applicable or not applicable else PASS
    return {'figures': found, 'requirements': judged, 'verdict': verdict,
            'evidence': {'run_id': facts['run_id'], 'sim_time_s': now_s(facts), 'events': facts['events'],
                         'models': facts['models'], 'deadline_s': DELIVERY_DEADLINE_S}}


def now_s(facts):
    return facts['time_s']
