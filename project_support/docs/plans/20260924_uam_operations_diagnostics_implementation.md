# UAM 운항 진단 1차 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 운항 기록에서 대기 구간과 근거 수준을 구분하고, 계획 대비 소요시간 및 반복편 연결 여유를 기존 UAM 운항 분석 GUI에서 조회한다.

**Architecture:** 기존 불변 분석 입력과 보고서를 재사용하는 순수 Python 분석을 추가한다. 현재 상태나 운항 허가를 수정하지 않으며, HTTP GET을 통해 페이지가 제한된 결과와 원본 사건 근거를 제공한다. 두 개의 UAM 전용 탭은 같은 snapshot ID의 결과만 표시한다.

**Tech Stack:** Python 3.10, pytest, FastAPI, 기존 ES modules, node:test, 기존 Cesium/Web 작업 창. 새 제품 의존성을 추가하지 않는다.

**Spec:** `D:/AeroDT/project_support/docs/architecture/20260924_uam_operations_diagnostics_design.md` (2026-09-24 사용자 승인)

**Status:** 구현 계획 검토와 실행 방식 선택 대기. 아래 코드 블록은 구현 계약과 시험 예시이며 제품 코드에 아직 적용하지 않았다.

## Global Constraints

- 현재 운항, 물리 상태, 허가, 기존 비행계획과 사용자 설정은 분석 화면에서 변경하지 않는다.
- runtime, physics, PSU 및 스케줄러의 판단 코드는 변경하지 않는다.
- 응답 자체의 `schema_version=1`, `analysis_version=1`을 두고 기존 분석 API 의미는 유지한다.
- 초기 비교 통계의 기본 최소 표본수는 5편이며, 그 미만은 설명 가능한 표본 조회만 제공한다. 이는 운항 안전 기준이 아니다.
- 누적: 초 단위 합산 후 화면에서 기체·분으로 변환.
- 공중 항로 점유를 계획 생성 제약으로 새로 추가하지 않는다.
- 기존 계획을 덮어쓰거나 현재 운항 중에 규칙을 교체하는 동작은 이 설계에 포함하지 않는다.
- 불명값은 `null`/`—`로 유지한다. 기록에 없는 실점유, 처리용량, 충전 완료, 절감률을 추정해 확정값으로 만들지 않는다.
- 다른 작업의 수정은 보존한다. 현재 작업 트리는 많은 변경을 포함하므로 `git add .`, reset, 일괄 checkout, 사용자 로그 삭제는 금지한다.
- 구현 시작 시 worktree skill로 작업 환경을 점검한다. 격리 checkout이 필요하면 의존하는 미커밋 변경의 존재를 먼저 확인하며 다른 작업의 변경을 임의로 복사/커밋하지 않는다.
- 사용자 서버의 재시작, 시뮬레이션 초기화, 브라우저 새로고침은 이번 계획의 묵시적 권한이 아니다. 실제 화면 시험은 격리된 실행을 우선한다.

## Review Focus

1. 같은 sequence에 서로 다른 grant/hold가 들어온 기록: 합산을 강행하지 않고 관련 편의 품질을 낮춰 근거를 보여준다. Task 1, 2에서 시험한다.
2. 한 편이 terminal/slot/ground 사유를 오가다 취소되거나 수동으로 진행한 기록: 종료 경계를 보존하고 확정 원인 및 정상 소요로 잘못 분류하지 않는다. Task 2, 3에서 시험한다.
3. 완료한 빠른 편만 있고 늦은 편이 아직 비행 중인 실행: 완료 통계와 미완료 하한을 구분하고 계획 보정 후보에 생존 편향 경고를 붙인다. Task 3, 4에서 시험한다.
4. 사용자가 다른 기록으로 바꾼 뒤 오래된 상세/다운로드가 도착한 경우: 이전 결과를 덮어쓰지 않고 snapshot 만료를 명시한다. Task 5, 6에서 시험한다.
5. 이름/사유에 HTML과 긴 문자열이 들어가거나 자료가 손상된 경우: 텍스트로 안전하게 표시하고, unknown/실패를 정상 0으로 바꾸지 않는다. Task 1, 5, 6에서 시험한다.

## 파일 및 인터페이스 지도

제품 신규 파일:

- `user_application/uam_mission/operations_waits.py`: `prepare_facts`, `analyze_waits`, `summarize_waits`.
- `user_application/uam_mission/operations_plan_fit.py`: `analyze_plan_fit`, `summarize_plan_fit`.
- `user_application/uam_mission/operations_diagnostics.py`: `build_diagnostics`, `select_diagnostics`, `diagnostic_sortie`, `diagnostic_export`, `SnapshotExpired`.
- `user_application/web/domains/uam/analysis/operations_diagnostics.js`: 두 탭의 조회 생명주기와 병목 화면.
- `user_application/web/domains/uam/analysis/operations_plan_fit.js`: 계획 적합성 화면.

제품 수정 파일:

- `user_application/uam_mission/operations_analysis.py`: 선택적 계획 필드/기록 출처 전달만 확장.
- `user_application/uam_mission/operations_reports.py`: 기존 캡처 및 보고서와 새 진단의 단일 캐시 조립.
- `user_application/apps/web_dashboard/operating_context.py`: 실제 앱의 `OperatingReports`에서 Simulation/Physical/저장 기록별 새 조회 메서드 위임. 판단 알고리즘은 넣지 않는다.
- `communication/web/domains/uam/analysis_routes.py`: 읽기 전용 3개 API 추가.
- `user_application/web/domains/uam/analysis/operations_analysis.js`: 기존 창에 탭 2개 등록, 정리/기록 전환 연결.
- `user_application/web/domains/uam/analysis/operations_flows.js`: FATO 누적 의미와 단위 및 추가 통계 표시.
- `user_application/web/styles.css`: 기존 `oa-*` 영역 안의 최소 스타일만 추가. 기존 다른 작업의 CSS를 변경하지 않음.

공통 Python 계약(plain dict, 입력은 수정하지 않음):

```python
# operations_waits.py
prepare_facts(source: dict, report: dict) -> dict
# {meta, plans: {flight_id: plan}, rows: {flight_id: report_row},
#  events: {flight_id: [event]}, quality: {issues, counts, affected_flights}}
analyze_waits(facts: dict) -> dict  # {flight_id: WaitRow}
summarize_waits(wait_rows: list[dict]) -> dict
# {wait_summary, cause_rows, fato_rows}

# operations_plan_fit.py
analyze_plan_fit(facts: dict, waits: dict) -> dict  # {flight_id: FitRow}
summarize_plan_fit(fit_rows: list[dict]) -> dict
# {groups, connections, coverage, provisional}

# operations_diagnostics.py
build_diagnostics(source: dict, report: dict) -> dict
# 내부 {meta, quality, _sorties: {flight_id: {plan, waits, fit, findings}}}
select_diagnostics(result: dict, *, vertiport='', aircraft='', origin='',
                   destination='', seats=None, page=1, page_size=25) -> dict
diagnostic_sortie(result: dict, flight_id: str) -> dict | None
diagnostic_export(result: dict, **filters) -> str
```

`WaitRow`는 `flight_id`, `aircraft_id`, `origin`, `destination`, `intervals`, `total_s`, `completed_s`, `ongoing_s`, `legacy_terminal`, `quality`를 포함한다. 구간은 반열린 `[start_s,end_s)`이며 `domain`, `causes`, `attribution`, `end_kind`, `evidence`를 갖는다. `attribution`은 `recorded`, `mixed`, `last_instruction`, `unknown`이다.

`FitRow`는 `flight_id`, 그룹 식별자(origin/destination/seats), `metrics`, `connection`, `exclusions`, `quality`를 갖는다. metric은 `planned_s`, `actual_s`, `delta_s`, `elapsed_lower_bound_s`, `status`를 포함한다. `status`는 `completed`, `ongoing`, `unavailable`이다.

## 실행 환경과 기준선

PowerShell에서 저장소 루트 기준으로 실행한다.

```powershell
$py = 'D:/AeroDT/project_support/environment/web_venv/Scripts/python.exe'
$node = (Get-Command node).Source
& $py -m pytest project_support/tests/web_live/test_operations_analysis.py project_support/tests/web_live/test_operational_audit.py -q --tb=short
& $node --test project_support/tests/web_live/browser/operations_analysis.test.mjs
```

직전 Python 확인은 23 PASS였지만 구현 시작 때 다시 실행한다. 기존 실패가 있으면 이름과 출력으로 보존하고 신규 회귀와 구별한다. 구현 중 테스트 실패를 피하기 위해 원본 기록이나 사용자 설정을 고치지 않는다.

---

### Task 1: 분석 입력과 사건 품질의 정확한 계약

**Files**
- Create: `user_application/uam_mission/operations_waits.py`
- Modify: `user_application/uam_mission/operations_analysis.py`의 `PLAN_FIELDS`, `capture`
- Create: `project_support/tests/web_live/test_operations_diagnostics_facts.py`
- Create: `project_support/docs/adr/20260924_operations_diagnostics_v1.md`

**Interfaces:** `prepare_facts(source, report)`를 제공한다. `build_report(source)`의 기존 반환 의미와 원본 legacy FATO 합계는 유지한다.

- [ ] **1.1 실패 시험 작성:** 선택적 계획 시각 누락 보존, 입력 불변성, 동일 사건 중복, 동일 sequence 내용 충돌, bool/NaN 시각, 관측 이후 사건을 검증한다.

```python
import copy
from user_application.uam_mission.operations_analysis import build_report
from user_application.uam_mission.operations_waits import prepare_facts

def test_conflicting_sequence_is_not_authoritative():
    source = {
        'meta': {'scenario_id': 's', 'observed_s': 50, 'start_s': 0},
        'plans': [{'flight_id': 'F', 'aircraft_id': 'A', 'origin': 'V1',
                   'destination': 'V2', 'off_block_s': 0}],
        'events': [
            {'flight_id': 'F', 'kind': 'psu_decision', 'time_s': 10,
             'event_sequence': 7, 'node': 'terminal_departure', 'outcome': 'hold'},
            {'flight_id': 'F', 'kind': 'psu_decision', 'time_s': 10,
             'event_sequence': 7, 'node': 'terminal_departure', 'outcome': 'granted'}],
        'active': {}}
    before = copy.deepcopy(source)
    facts = prepare_facts(source, build_report(source))
    assert facts['quality']['counts']['sequence_conflict'] == 1
    assert facts['events']['F'] == []
    assert source == before
```

- [ ] **1.2 RED:** 위 시험 파일을 pytest로 실행해 미구현 import/함수에 의한 실패를 확인한다.
- [ ] **1.3 최소 구현:** `PLAN_FIELDS`에 설계4.2의 기존 필드를 추가한다. `prepare_facts`는 기존 report의 정렬된 sortie events를 공유하고 raw source는 sequence 충돌/중복 검사를 위해 한 번 순회한다. 충돌 sequence에 속한 사건은 새 진단에서 제외하고 기존 보고서는 바꾸지 않는다.

```python
import math

def finite_time(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value) and value >= 0)
```

- [ ] **1.4 출처 보존:** 캡처에 실제 존재하는 schedule의 계획 메타데이터만 얕은 구조를 선택한 뒤 detached copy한다. 보존 당시 출처가 없으면 `null`. 현재 설정으로 과거 메타데이터를 채우지 않는다. fake engine을 이용한 capture 시험으로 원본 선택적 필드 및 없는 필드를 검증한다.
- [ ] **1.5 ADR:** 새 wire 버전, 선택적 source 확장, 기존 기록 호환, `null`/품질/불변성 정책을 기록한다. 식별자와 파라미터의 현재 소유권은 변경하지 않는다.
- [ ] **1.6 GREEN/회귀:** 새 파일과 `test_operations_analysis.py`, `test_operational_audit.py`를 실행하고 통과/기존 실패를 기록한다. 변경 파일만 검토 후 `feat: preserve operations diagnostics evidence` 단위로 커밋한다.

### Task 2: 대기 구간, 복합 원인과 FATO 통계

**Files**
- Modify: `user_application/uam_mission/operations_waits.py`
- Create: `project_support/tests/web_live/test_operations_waits.py`
- Create: `project_support/tests/web_live/fixtures/incheon_f1_wait_excerpt.json`

**Interfaces:** Task 1의 facts를 소비하고 `analyze_waits`, `summarize_waits` 및 위에 명시한 `WaitRow`를 제공한다.

- [ ] **2.1 실패 시험 작성:** 다음 합성 입력은 terminal과 공중 대기가 겹치며 총합은 40초여야 한다. 원인 확정 합계를 늘려 50초로 만들지 않는다.

```python
from user_application.uam_mission.operations_analysis import build_report
from user_application.uam_mission.operations_waits import prepare_facts, analyze_waits

def test_wait_union_does_not_double_count_overlapping_nodes():
    def event(kind, at, **fields):
        return {'flight_id': 'F', 'kind': kind, 'time_s': at, **fields}
    source = {
        'meta': {'scenario_id': 's', 'observed_s': 80, 'start_s': 0},
        'plans': [{'flight_id': 'F', 'aircraft_id': 'A', 'origin': 'V1',
                   'destination': 'V2', 'off_block_s': 0}],
        'events': [event('off_block', 1), event('takeoff', 5),
                   event('psu_decision', 10, node='terminal_arrival', outcome='hold',
                         vertiport='V2', fato='F2'),
                   event('hold', 20), event('hold', 22),
                   event('psu_decision', 40, node='terminal_arrival', outcome='granted',
                         vertiport='V2', fato='F2'),
                   event('hold_released', 50)], 'active': {}}
    facts = prepare_facts(source, build_report(source))
    result = analyze_waits(facts)['F']
    assert result['total_s'] == 40
    assert result['completed_s'] == 40
    assert result['ongoing_s'] == 0
```

- [ ] **2.2 RED:** `test_operations_waits.py`에서 이 시험과 인천 5647.7초 legacy 재현 시험을 먼저 실패시킨다. 인천 fixture는 7편의 필요한 최소 사건/계획 필드만 보존하며 대용량 로그를 복사하지 않는다.
- [ ] **2.3 구간 처리:** node별 open 상태를 만들고 반복 hold는 같은 시작을 유지한다. 명시적 grant/release는 같은 node만 닫는다. off_block/takeoff/touchdown/in_block/취소/실패는 설계5.2의 domain 경계로 닫는다. `slot_arrival`의 `holding`은 대기이며 일반 `hold`와 구별된 자료 형태다. 마지막 경계가 관측 시각이면 ongoing으로 남긴다.

원인 집계는 경계 시각 sweep으로 구현한다. 같은 시간의 end를 반영한 뒤 start를 반영하여 반열린 구간을 만든다. 활성 원인이 여러 개면 `mixed`; 사유 전환으로 해제 여부를 모르면 `last_instruction`이다. 미종료 노드 하나가 있다고 전체 과거 구간을 모두 진행 중으로 바꾸지 말고 완료된 구간과 현재 열려 있는 구간을 나눈다.

```python
def union_seconds(intervals):
    merged = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return sum(end - start for start, end in merged)
```

- [ ] **2.4 품질 및 통계 시험:** 상충 sequence, 같은 시각에 순서 없는 상충 판단, 전환 후 취소, 수동 소티, 공중대기 중 지상 판단, 종료 없는 오래된 기록, 음수 구간을 각각 추가한다. 고유 기체/편수, 완료/진행 중 평균/P95, FATO 재배정, 이름이 같은 출발지/도착지 FATO를 검증한다.
- [ ] **2.5 GREEN/회귀:** 새 두 시험 파일 및 기존 분석/감사 시험 통과. 기존 94.1분은 `legacy_terminal`에 보존되고 새 원인별 구간은 정의 차이가 드러나는지 확인한다. `feat: analyze nonduplicated operations waits`로 변경 파일만 커밋한다.

### Task 3: 계획 대비 소요시간과 반복편 연결

**Files**
- Create: `user_application/uam_mission/operations_plan_fit.py`
- Create: `project_support/tests/web_live/test_operations_plan_fit.py`

**Interfaces:** facts와 waits를 받아 편별 FitRow를 생성한다. 필터 후 행 목록만으로 `summarize_plan_fit`을 수행한다. 다른 기체/엔진/실행을 섞지 않는다.

- [ ] **3.1 실패 시험 작성:** 같은 의미의 off_block→touchdown만 비교하고 진행 중 편을 완료 통계에 넣지 않는 시험을 작성한다.

```python
from user_application.uam_mission.operations_analysis import build_report
from user_application.uam_mission.operations_waits import prepare_facts, analyze_waits
from user_application.uam_mission.operations_plan_fit import analyze_plan_fit

def test_duration_comparison_uses_matching_milestones():
    source = {'meta': {'scenario_id': 's', 'observed_s': 900, 'start_s': 0},
              'plans': [{'flight_id': 'F', 'aircraft_id': 'A', 'origin': 'V1',
                         'destination': 'V2', 'off_block_s': 100,
                         'touchdown_s': 700, 'in_block_s': 800}],
              'events': [{'flight_id': 'F', 'kind': 'off_block', 'time_s': 130},
                         {'flight_id': 'F', 'kind': 'touchdown', 'time_s': 760}],
              'active': {}}
    facts = prepare_facts(source, build_report(source))
    fit = analyze_plan_fit(facts, analyze_waits(facts))['F']
    metric = fit['metrics']['off_block_to_touchdown']
    assert metric['planned_s'] == 600
    assert metric['actual_s'] == 630
    assert metric['delta_s'] == 30
    assert fit['metrics']['touchdown_to_in_block']['actual_s'] is None
```

- [ ] **3.2 RED:** 새 pytest 파일을 실행한다. 완료/진행 중, 누락, 자정 이후 시각, takeoff/lift-off 의미 차이와 소표본 시험을 함께 먼저 작성한다.
- [ ] **3.3 구간 구현:** Task 1의 계획 및 원본 사건을 읽어 설계6.1 표의 세 소요시간과 출발 지연을 만든다. 누락된 종료 사건을 다른 사건으로 대체하지 않는다. 진행 중 elapsed 하한은 observed-start이며 `actual_s`와 `delta_s`는 완료까지 `null`이다.

```python
def completed_duration(planned_start, planned_end, actual_start, actual_end):
    planned = None if planned_start is None or planned_end is None else planned_end-planned_start
    actual = None if actual_start is None or actual_end is None else actual_end-actual_start
    if planned is not None and planned < 0:
        planned = None
    if actual is not None and actual < 0:
        actual = None
    return {'planned_s': planned, 'actual_s': actual,
            'delta_s': actual-planned if actual is not None and planned is not None else None}
```

- [ ] **3.4 반복편 구현:** 동일 aircraft의 원본 전체 계획 순서로 이전 편을 연결한 뒤 필터링한다. 현재 필터 밖에 이전 편이 있어도 connection 근거가 사라지지 않게 한다. 이전 turnaround 계획이 없으면 계획 여유는 `null`. 이전 관측 in_block과 다음 예정 off_block의 차이는 0 이상 하한으로만 제공하고 출발 지연 총계에 더하지 않는다.
- [ ] **3.5 통계/편향:** OD와 seats별 완료 표본의 P50/P80/P95와 n을 제공한다. 미완료·실패·취소·수동 및 품질 문제 제외 수를 명시한다. 정책/경로 식별자가 없는 기록을 검증된 동일 조건 표본으로 부르지 않는다. 5편 미만은 보정 권고를 만들지 않는다.
- [ ] **3.6 GREEN/회귀:** 새 시험과 기존 분석, 스케줄 계획 시험을 통과시킨다. `feat: report observed schedule fit and connection margins`로 대상 파일만 커밋한다.

### Task 4: 근거 수준을 가진 병목 진단 및 필터

**Files**
- Create: `user_application/uam_mission/operations_diagnostics.py`
- Create: `project_support/tests/web_live/test_operations_diagnostics.py`

**Interfaces:** 위 공통 계약의 build/select/detail/export 함수를 제공한다. build는 내부 `_sorties`를 보유하나 wire 요약에 노출하지 않는다. 필터 집합 전체의 통계를 먼저 계산하고 findings 목록만 페이지를 나눈다.

- [ ] **4.1 실패 시험:** 누적 대기만 있는 기록에서 '증설 필요', 용량 수치 또는 개선율을 만들지 않는지 검증한다.

```python
from user_application.uam_mission.operations_diagnostics import build_diagnostics, select_diagnostics
from user_application.uam_mission.operations_analysis import build_report
from test_operations_analysis import source

def test_wait_totals_do_not_prove_facility_shortage():
    data = source()
    result = select_diagnostics(build_diagnostics(data, build_report(data)))
    assert result['schema_version'] == 1
    assert result['meta']['analysis_version'] == 1
    assert '_sorties' not in result
    assert all(item['effect_estimate'] is None for item in result['findings'])
    assert not any(item['code'] == 'facility_shortage'
                   and item['evidence_level'] == 'observed'
                   for item in result['findings'])
```

- [ ] **4.2 RED:** 새 파일 시험을 실행한다. 관련 근거가 없는 개선 문구, 완료편 선택 편향, 원인 전환, 긴/HTML 사유, 빈 표본/필터를 포함한다.
- [ ] **4.3 진단 규칙 구현:** 다음 code와 evidence level을 고정한다.
  - `observed_duration_overrun`: n≥5이고 동일 정의 delta의 중앙값이 양수일 때 `hypothesis`. 임계값으로 안전 의미를 만들지 않음.
  - `connection_margin_exhausted`: 이전 실제 in_block이 다음 예정 off_block 이후라는 사실은 `observed`; 원인 및 개선 효과는 별도 미확정 문구.
  - `terminal_protection_wait`, `ground_conflict_wait`, `destination_admission_wait`: 해당 원본 사유의 존재는 `observed`, 규칙/시설 변경 필요성은 `hypothesis`.
  - `facility_evidence_missing`, `blocking_validity_missing`: 필요한 실점유 또는 유효 blocker 시계열이 없으면 `insufficient`. 가짜 순환 그래프를 만들지 않음.
  - `incomplete_observation`: 진행 중/기록 누락이 결과 해석에 영향을 주면 경고. 기존 결과를 지우지 않음.

각 finding은 `{id, code, evidence_level, title, detail, flight_ids, evidence, limitations, next_check, effect_estimate:null}`다. id는 scenario+code+group을 정규 직렬화한 SHA256의 앞 20자리로 만들고 현재 시각이나 정렬 순위에 의존하지 않는다.

```python
import hashlib
import json

def finding_id(scenario_id, code, group):
    payload = json.dumps([scenario_id, code, group], ensure_ascii=False,
                         sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(payload.encode('utf-8')).hexdigest()[:20]
```

- [ ] **4.4 필터/페이지:** origin/destination/seats를 포함한 모든 조건은 AND. vertiport는 해당 편 origin 또는 destination 일치. 먼저 전체 편을 고르고 summarize 함수를 호출한다. 페이지를 바꿔도 상단 합계는 유지한다. 근거 사건은 해당 편에 속하는지 검증하며 finding evidence에는 sequence/종류/시각을 넣는다.
- [ ] **4.5 GREEN/회귀:** 규칙과 지표가 사실/가설을 혼합하지 않는지 시험한다. `feat: add evidence-linked operations findings`로 대상 파일만 커밋한다.

### Task 5: 스냅샷 일관성, 읽기 전용 API와 캐시

**Files**
- Modify: `user_application/uam_mission/operations_reports.py`
- Modify: `communication/web/domains/uam/analysis_routes.py`
- Modify: `user_application/apps/web_dashboard/operating_context.py`
- Modify: `user_application/uam_mission/operations_diagnostics.py` (`SnapshotExpired`)
- Create: `project_support/tests/web_live/test_operations_diagnostics_api.py`
- Modify: `project_support/docs/adr/20260924_operations_diagnostics_v1.md`

**Interfaces:** `OperationsReports.diagnostics(recording='current', **filters)`, `.diagnostics_sortie(flight_id, recording='current', snapshot_id='')`, `.diagnostics_export(recording='current', snapshot_id='', **filters)`를 추가한다. 실제 앱이 주입하는 `OperatingReports`에도 같은 메서드를 추가해 기존 `target(recording)`으로 올바른 자료에 위임한다. 생성자의 `source_kind` 선택적 키워드 인자는 기본값 `simulation`, Physical 인스턴스는 `physical`로 지정하고 snapshot ID 및 meta에 포함한다.

- [ ] **5.1 실패 시험:** 기존 test_operations_analysis의 fake Session과 임시 records로 FastAPI를 조립한다. 같은 snapshot 요약과 상세, 만료409, 잘못된 page422, 없는기록404, GET 이외 쓰기 거부를 확인한다.

```python
def test_expired_snapshot_never_returns_a_newer_detail(client):
    response = client.get('/api/simulation/analysis/diagnostics')
    assert response.status_code == 200
    snapshot_id = response.json()['meta']['snapshot_id']
    detail = client.get('/api/simulation/analysis/diagnostics/sorties/F0',
                        params={'snapshot_id': snapshot_id})
    assert detail.status_code == 200
    expired = client.get('/api/simulation/analysis/diagnostics/sorties/F0',
                         params={'snapshot_id': 'expired'})
    assert expired.status_code == 409
    assert expired.json()['error'] == 'snapshot_expired'
```

`client` fixture는 해당 테스트 파일에 다음과 같이 조립한다. 운영 서버를 호출하지 않는다.

```python
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from communication.web.domains.uam.analysis_routes import create_analysis_router
from data.simulation.operations_records import OperationsRecords
from user_application.uam_mission.operations_reports import OperationsReports
from test_operations_analysis import Session

@pytest.fixture
def client(tmp_path):
    reports = OperationsReports(Session(), OperationsRecords(tmp_path))
    app = FastAPI()
    app.include_router(create_analysis_router(reports))
    with TestClient(app) as test_client:
        yield test_client
```

- [ ] **5.2 RED:** API 시험을 실행해 미등록 endpoint와 미구현 메서드에 의한 실패를 확인한다.
- [ ] **5.3 캐시 조립:** existing report 캐시에 source와 진단 파생 결과를 같은 소유 객체로 보관한다. 일반 summary만 요청하면 진단을 계산하지 않는다. 보고서 계산이 끝나고 immutable input이 생긴 뒤에만 새 분석을 계산하며 session lock 안에서 계산하지 않는다. `self._lock`을 획득한 함수가 잠금이 필요한 `report()`를 재호출하는 교착을 만들지 않는다.

snapshot ID는 source_kind, scenario/schedule, observed_s, 분석 버전 및 사건 digest로 구분한다. 필터는 snapshot을 바꾸지 않는다. 마지막으로 게시한 진단 스냅샷 한 개를 유지하고 새 진단 결과가 게시될 때 교체한다. 일반 summary TTL 갱신만으로 사용자가 보고 있는 상세 snapshot을 즉시 무효화하지 않는다. source 종류 변경/실행 교체 후 이전 snapshot을 요청하면409다. 같은 실행에서 시간만 흐른 경우 게시된 상세는 자신의 관측 시각을 유지한 채 반환한다. 파생 결과와 detail index만 유지하고 원본 source를 여러 cache에 deep copy하지 않는다.

```python
class SnapshotExpired(ValueError):
    pass

def require_snapshot(result, requested):
    if requested and requested != result['meta']['snapshot_id']:
        raise SnapshotExpired('snapshot_expired')
```

- [ ] **5.4 HTTP 연결:** 기본 페이지25/최대100, 식별자 query max100, seats 양의 정수 필터, snapshot ID 길이128을 검증한다. `SnapshotExpired`를 기존 `ValueError` 처리보다 먼저 잡아409로 반환한다. 세 endpoint 모두 `Cache-Control:no-store`; JSON export는 `application/json; charset=utf-8` 및 안전한 고정 download filename을 쓴다. 상세/다운로드가 다른 관측 시점을 조용히 반환하지 않도록 같은 snapshot 검사를 적용한다.
- [ ] **5.5 동시성/호환 시험:** 동시에 들어온 동일 진단은 계산을 공유하고 실패 시 다음 요청에서 회복해야 한다. 기존 23개 분석/감사 시험과 기록 roundtrip/큰 파일 시험도 실행한다. GET 후 fake engine과 source가 변하지 않은지 확인한다.
- [ ] **5.5a 실제 조립 경로:** `OperatingReports`를 주입한 TestClient에서도 `current`, `simulation`, `physical`, `physical:<archive-id>` 조회를 시험한다. source 선택 전환 중 같은 scenario ID/시각을 가진 두 기록도 snapshot ID가 달라야 한다. 기존 `test_physical_operations.py`의 조회 관련 시험을 유지한다.
- [ ] **5.6 GREEN/커밋:** `feat: expose snapshot-consistent operations diagnostics`로 대상 파일만 커밋한다.

### Task 6: 기존 GUI에 병목 진단과 계획 적합성 연결

**Files**
- Create: `user_application/web/domains/uam/analysis/operations_diagnostics.js`
- Create: `user_application/web/domains/uam/analysis/operations_plan_fit.js`
- Modify: `user_application/web/domains/uam/analysis/operations_analysis.js`
- Modify: `user_application/web/domains/uam/analysis/operations_flows.js`
- Modify: `user_application/web/styles.css` (`oa-*`만)
- Create: `project_support/tests/web_live/browser/operations_diagnostics.test.mjs`
- Modify: `project_support/tests/web_live/browser/operations_analysis.test.mjs`
- Create: `project_support/tests/web_live/fixtures/operations_diagnostics.json`

**Interfaces:** 기존 `view`의 DOM helpers와 getJSON을 사용한다. `OperationsDiagnostics`는 `{view}`로 생성하고 `activate(tab)`, `deactivate()`, `choose(recording)`, `refresh()`, `destroy()`를 제공한다. constructor는 요청/타이머를 시작하지 않는다. `renderPlanFit(view, data, actions)`는 새 계획 적합성 모듈의 순수 표시 함수다.

- [ ] **6.1 실패 시험:** 기존 FakeElement 환경에서8개 탭, lazy GET, unknown 및 기체·분 단위, 근거 링크를 검증한다. 기존 탭 시험은 인덱스가 아닌 안정적인 탭 ID/label로 선택하게 보완한다.

```javascript
import test from 'node:test';
import assert from 'node:assert/strict';
import {OperationsDiagnostics} from '../../../../user_application/web/domains/uam/analysis/operations_diagnostics.js';

test('constructor does not start diagnostics requests', () => {
  const calls = [];
  const view = {get: async url => { calls.push(url); }, recording: 'current'};
  const diagnostics = new OperationsDiagnostics({view});
  assert.equal(calls.length, 0);
  diagnostics.destroy();
  diagnostics.destroy();
});
```

- [ ] **6.2 RED:** 새 Node 시험 파일을 실행한다. 늦은응답/기록전환,409 안내,404 구서버 안내,HTML 문자열 textContent 시험을 추가한다.
- [ ] **6.3 표시 구현:** 기존 탭 뒤에 `diagnostics/병목 진단`, `plan_fit/계획 적합성`을 등록한다. 상단 관측 시각/품질/완료 통계/진행 중 값, 진단 cards, 원인표, 계획 구간표, 연결 여유를 구현한다. `null`은 `—`, 기체·분과 편별 분 단위를 구별한다. findings의 효과 추정은 null이므로 개선율 badge를 만들지 않는다.

```javascript
export function aircraftMinutes(seconds) {
  return Number.isFinite(seconds) ? `${(seconds / 60).toFixed(1)} 기체·분` : '—';
}
```

- [ ] **6.4 생명주기:** 새 탭이 보일 때만 기존 refresh 흐름에 연결하고 별도 고주기 timer를 만들지 않는다. 필터/기록 변경 시 generation을 증가시켜 지연 응답을 무시한다. close/deactivate/pagehide/destroy는 대기 요청 무효화 및 리스너/다운로드 object URL을 정리한다. 서버 취소 API나 현재 운항 reset은 호출하지 않는다.
- [ ] **6.5 근거/다운로드:** 카드의 해당 편을 누르면 snapshot_id가 포함된 진단 상세를 기존 창 내부에서 연다. 원본 사건 조회는 그 결과의 evidence로 제한한다. 현재 기체 보기 버튼을 사용자가 누른 경우에만 기존 onAircraft를 호출한다. JSON은 받은 snapshot ID를 사용해 다운로드하며409일 때 새 값으로 자동 대체하지 않는다.
- [ ] **6.6 FATO 기존화면:** 기존 합계를 그대로 유지하며 제목/단위에 누적기체시간을 명시한다. 진단이 로드됐을 때만 snapshot 일치가 확인된 편수/최대/평균 통계를 표시하고, 다른 시점의 일반 report와 한 표에서 섞지 않는다. 추가 통계를 요청하는 명시적인 상세 버튼을 제공한다.
- [ ] **6.7 GREEN:** 기존/신규 Node 시험, 접근성 label, 키보드 탭 이동, 닫기, 긴 문자열,540/700px 시험 통과 후 `feat: present operations bottlenecks and schedule fit`로 대상 파일만 커밋한다.

### Task 7: 실제 기록, 크기 부하 및 실제 Web 검증

**Files**
- Create: `project_support/tools/verify_operations_diagnostics.py`
- Create: `project_support/tests/web_live/test_operations_diagnostics_performance.py`
- Create: `project_support/tests/web_live/browser/operations_diagnostics_visual.html`
- Update: `data/development_log/CURRENT.md`, `data/development_log/HISTORY.jsonl`
- Evidence only: `data/workspace/analysis/operations_diagnostics_20260924/`

**Interfaces:** verifier는 `--source <operations.json>` 또는 `--synthetic-flights <N>`와 `--output <path>`를 받는 로컬 읽기 전용 도구다. 운영 서버에 POST하거나 기존 파일을 덮어쓰지 않는다.

- [ ] **7.1 RED:** 20,000편 합성 입력에서 중복/열린 구간/기록손상이 포함돼도 결과가 유한하며 페이지 크기가100을 넘지 않는 시험을 작성한다. wall-clock 절대시간을 flaky 단위시험 assertion으로 만들지 않고 계측 결과로 저장한다.
- [ ] **7.2 계측 구현:** 다음 방식으로 cold/warm 집계 시간과 peak Python 메모리를 측정한다. 동일 실행에서 기존 build_report와 추가 build_diagnostics를 분리한다.

```python
import time
import tracemalloc

def measure(function):
    tracemalloc.start()
    started = time.perf_counter()
    result = function()
    elapsed = time.perf_counter() - started
    current, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return result, {'elapsed_s': elapsed, 'peak_bytes': peak}
```

- [ ] **7.3 기록 대조:** 최소 fixture와 보유 원본을 각각 검산한다. 인천 legacy total5647.7초, 최대1187.8초가 유지되고 원인 전환은 새 지표의 불확실성으로 드러나야 한다. 원본 과거 파일이 없으면 fixture 검증만으로 실제 기록 검증을 했다고 쓰지 않는다.
- [ ] **7.4 통합 회귀:** 아래 명령 실행 및 결과 보존. 직접 관련 없는 전체 기존 실패는 작업 전 baseline과 이름을 비교한다.

```powershell
$py = 'D:/AeroDT/project_support/environment/web_venv/Scripts/python.exe'
& $py -m pytest project_support/tests/web_live/test_operations_diagnostics_facts.py project_support/tests/web_live/test_operations_waits.py project_support/tests/web_live/test_operations_plan_fit.py project_support/tests/web_live/test_operations_diagnostics.py project_support/tests/web_live/test_operations_diagnostics_api.py project_support/tests/web_live/test_operations_diagnostics_performance.py project_support/tests/web_live/test_operations_analysis.py project_support/tests/web_live/test_operational_audit.py project_support/tests/web_live/test_operations_large_records.py project_support/tests/web_live/test_schedule_planning.py -q --tb=short
node --test project_support/tests/web_live/browser/operations_analysis.test.mjs project_support/tests/web_live/browser/operations_diagnostics.test.mjs
```

- [ ] **7.5 실제 화면:** browser skill 지침을 먼저 읽는다. 다른 포트의 격리 앱 또는 읽기 전용 fixture host를 이용해 실제 DOM을 연다.1280×720,1920×1080 및540/700px에서 두 탭/근거/필터/다운로드/오류 안내를 확인한다. fixture 화면만 확인했다면 실제 Cesium 통합 확인이라고 쓰지 않는다. 별도의 실제 Cesium/Web 실행에서 두 탭과 기존 운항 분석을 확인하고 증거를 남긴다. 기존 사용자 탭은 새로고침하지 않는다.
- [ ] **7.6 임무 무변경:** `project_support/tests/validation`이 비어 있으면 그 사실을 기록한다. 이용 가능한 `web_live/test_scenario_engine.py`, `test_scenario_session.py` 등의 관련 smoke를 격리 실행해 API가 시뮬레이션 상태/이벤트를 변경하지 않는지 확인한다. 임무 검증 대체 여부와 한계를 명시한다.
- [ ] **7.7 최종 검토 및 기록:** 선택한 실행 방식에 맞게 독립 최종 코드 검토를 받고 확인된 결함만 수정한다. 현재 소스 범위 `git diff --check`와 전체 변경파일 목록을 확인한다. CURRENT/HISTORY에 구현 범위, 정확한 시험 명령/결과, 실제 화면 증거, 남은 위험, 서버 적용 여부를 작성한다. 테스트하지 못한 항목은 미검증으로 남긴다.

## 자체 검토 및 설계 대응표

| 설계 항목 | 작업 | 완료 증거 |
|---|---|---|
| 입력/출처/품질 | 1 | 불변성·충돌·누락 시험, ADR |
| 원인별 구간·중복·FATO 의미 | 2 | 구간 합집합, 사유 전환, 인천 fixture |
| 소요시간·연결여유·소표본 | 3 | 마일스톤/미완료/반복편 시험 |
| 근거와 추천 한계 | 4 | 시설용량/개선율 오판 방지 시험 |
| wire/캐시/기록 일관성 | 5 |409/404/422, GET 불변성, 동시성 |
| GUI/생명주기/접근성 | 6 |8탭, hidden/close, 근거 및 단위 |
| 성능/실제 자료/Web/임무 | 7 | 측정 JSON, 화면 증거, 회귀 결과 |

구현 순서는 1→2→3→4→5→6→7이다. Task3은 Task2의 공개 인터페이스가 확정된 뒤 진행한다. 미구현 미래 후보 생성/시설 실험 기능을 추가하지 않는다.

## 실행 방식 제안

이번 작업은 사건 정규화→구간→통계→API→GUI 계약의 의존성이 높아 이 작업 안에서 직접 순차 구현하는 방식(native)을 권장한다. 마지막에 독립 검토를 한 번 받는다. 사용자가 task별 서브에이전트 구현/검토 방식을 선택하면 동일 계약과 수용 기준으로 실행한다.

사용자 구현 계획 검토와 실행 방식 선택 후 실행을 시작한다. 상세설계 승인은 이미 받았으며 이를 다시 묻지 않는다.
