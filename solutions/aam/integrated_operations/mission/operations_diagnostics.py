"""Evidence-linked retrospective diagnostics, never authority to change a plan."""
import hashlib
import json
from collections import defaultdict
from solutions.aam.integrated_operations.mission.operations_waits import prepare_facts, analyze_waits, summarize_waits, statistics
from solutions.aam.integrated_operations.mission.operations_plan_fit import analyze_plan_fit, summarize_plan_fit


class SnapshotExpired(ValueError):
    pass


def _digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                          separators=(',', ':'), default=str).encode('utf-8')).hexdigest()[:24]


def build_diagnostics(source, report):
    facts = prepare_facts(source, report)
    waits = analyze_waits(facts)
    fit = analyze_plan_fit(facts, waits)
    meta = {**facts['meta'], 'analysis_version':1, 'minimum_sample_sorties':5}
    # Include plans, not only events: editing an archive must change its identity.
    meta['snapshot_id'] = _digest([meta, facts['plans'], source.get('events', [])])
    return dict(meta=meta, quality=facts['quality'], facilities=source.get('facilities', {}),
        planning_context=source.get('planning_context'),
        _sorties={f:dict(plan=p, waits=waits[f], fit=fit[f]) for f,p in facts['plans'].items()})


def _select(result, vertiport='', aircraft='', origin='', destination='', seats=None, **ignored):
    return [r for r in result['_sorties'].values() if
        (not vertiport or vertiport in (r['plan']['origin'], r['plan']['destination'])) and
        (not aircraft or aircraft == r['plan']['aircraft_id']) and
        (not origin or origin == r['plan']['origin']) and
        (not destination or destination == r['plan']['destination']) and
        (seats is None or seats == r['plan'].get('seats'))]


CAUSE_CHECK = {
    'terminal_protection': ('terminal_protection_wait', '출발과 접근 보호 대기', '예약 시점과 실제 해제 구간을 비교하세요.'),
    'pad_occupancy': ('pad_wait', '패드 차단 기록', '실점유 구간과 예약 구간을 구분해 비교하세요.'),
    'ground_conflict': ('ground_conflict_wait', '지상 경로 차단 기록', '교차 동선 및 이탈 경로를 비교하세요.'),
    'destination_admission': ('destination_admission_wait', '목적지 수용 대기', '목적지 대기점과 도착 배분을 먼저 검토하세요.'),
    'arrival_stand': ('arrival_stand_wait', '도착 주기장 대기', '도착 주기장과 출발편 회전 일정을 비교하세요.'),
    'slot_sequence': ('slot_wait', '슬롯 순서 대기', '시간대 집중과 배정 순서를 비교하세요.'),
    'charging': ('charger_wait', '충전 자원 대기 기록', '충전기 부족 기록과 정상 충전 시간을 구분하세요.'),
}


def _findings(result, rows, plan_fit):
    found = []
    def add(code, level, title, detail, flights, evidence, next_check):
        found.append(dict(id=_digest([result['meta']['scenario_id'], code, sorted(flights)]), code=code,
            evidence_level=level, title=title, detail=detail, flight_ids=flights[:20],
            affected_sorties=len(flights), evidence=evidence[:20], effect_estimate=None,
            limitations='기록된 사실과 원인 가설을 구분합니다. 시설 용량과 개선 효과는 비교 실행 전 미확정입니다.',
            next_check=next_check))
    for cause, (code, title, check) in CAUSE_CHECK.items():
        affected = [r for r in rows if any(cause in i['causes'] for i in r['waits']['intervals'])]
        if affected:
            refs = [e for r in affected for i in r['waits']['intervals'] if cause in i['causes'] for e in i['evidence']]
            add(code, 'observed', title, '해당 차단 사유가 기록됐습니다. 전체 구간이 이 사유만으로 지연됐다는 뜻은 아닙니다.',
                [r['plan']['flight_id'] for r in affected], refs, check)
    connections = [r for r in rows if (r['fit']['connection'] or {}).get('arrival_overlap_lower_bound_s', 0)]
    if connections:
        add('connection_margin_exhausted', 'observed', '반복편 연결 여유 소진',
            '이전 편이 다음 편의 예정 출발 이후에 주기장에 도착했습니다. 실제 준비 완료는 더 늦을 수 있습니다.',
            [r['plan']['flight_id'] for r in connections], [], '이전 편 소요시간과 충전, 승하차 여유를 재검토하세요.')
    grouped = defaultdict(list)
    for r in rows:
        grouped[(r['plan']['origin'],r['plan']['destination'],r['plan'].get('seats'))].append(r)
    for g in plan_fit['groups']:
        candidates = [r for r in grouped[(g['origin'],g['destination'],g['seats'])]
                      if not set(r['fit']['exclusions']) & {'manual','not_native','failed_or_cancelled','record_quality','milestone_order','fato_reassigned'}
                      and r['fit']['metrics']['off_block_to_touchdown']['delta_s'] is not None]
        stat = statistics(r['fit']['metrics']['off_block_to_touchdown']['delta_s'] for r in candidates)
        if stat['count'] >= 5 and stat['p50_s'] > 0:
            add('observed_duration_overrun', 'hypothesis', '계획 소요시간 재검토 후보',
                f"{g['origin']} → {g['destination']}: 비교 가능한 자동 완료 {stat['count']}편의 소요 초과 중앙값 {stat['p50_s']}초. 혼잡을 포함한 관측입니다.",
                [r['plan']['flight_id'] for r in candidates], [e for r in candidates for e in r['fit']['evidence']],
                '정상 소요 재측정 후 계획 보정 후보를 비교하세요. 자동 적용하지 않습니다.')
    if rows:
        add('facility_evidence_missing', 'insufficient', '시설 증설 효과는 추가 자료 필요',
            '대기 합계만으로 FATO, 주기장, 충전기 포화나 신규 버티포트 필요성을 확정할 수 없습니다.', [], [],
            '실점유 시계열과 같은 수요 조건의 시설 변경 실험이 필요합니다.')
        add('blocking_validity_missing', 'insufficient', '상호 차단은 별도 확인 필요',
            '과거 차단 ID만으로 현재 위치와 차단 유효시간을 알 수 없어 교착을 확정하지 않습니다.', [], [],
            '동시 관측 위치와 차단 시작, 해제 자료를 대조하세요.')
    if plan_fit['provisional'] or result['quality']['affected_flights'] or plan_fit['coverage']['quality_limited_sorties']:
        add('incomplete_observation', 'insufficient', '미완료와 품질 제한 표본 포함',
            '완료편 통계만으로 느린 미완료편의 영향을 판단하지 마세요.', [], [], '진행 중 하한과 제외 표본을 함께 확인하세요.')
    return found


def select_diagnostics(result, *, vertiport='', aircraft='', origin='', destination='', seats=None, page=1, page_size=25):
    rows = _select(result, vertiport, aircraft, origin, destination, seats)
    waits = summarize_waits([r['waits'] for r in rows])
    fit = summarize_plan_fit([r['fit'] for r in rows])
    findings = _findings(result, rows, fit)
    size = min(100, max(1, page_size)); pages = max(1, (len(findings)+size-1)//size)
    page = min(pages, max(1, page))
    # Large OD/connection tables are bounded independently; their totals remain explicit.
    counts = dict(groups=len(fit['groups']), connections=len(fit['connections']))
    fit['groups'] = fit['groups'][:100]; fit['connections'] = fit['connections'][:100]
    fit['row_counts'] = counts
    return dict(schema_version=1, available=True, meta={**result['meta'], 'selected_sorties':len(rows)},
        quality=result['quality'], facilities=result['facilities'], planning_context=result['planning_context'],
        **waits, plan_fit=fit, findings=findings[(page-1)*size:page*size],
        pagination=dict(page=page, pages=pages, page_size=size, total=len(findings)))


def diagnostic_sortie(result, flight_id):
    row = result['_sorties'].get(flight_id)
    if row is None: return None
    return dict(schema_version=1, meta=result['meta'], row=row, quality=result['quality'])


def diagnostic_export(result, **filters):
    response = select_diagnostics(result, **filters)
    rows = _select(result, **filters)
    fit = summarize_plan_fit([r['fit'] for r in rows])
    response['plan_fit'] = fit
    response['findings'] = _findings(result, rows, fit)
    response['pagination'] = None
    return json.dumps(response, ensure_ascii=False, allow_nan=False)
