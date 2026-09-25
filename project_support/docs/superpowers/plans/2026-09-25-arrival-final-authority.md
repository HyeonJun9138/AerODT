# Arrival Final Authority Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 초기 접근과 최종 착륙 허가를 분리해 빈 FATO 앞에서 도착편이 서로를 영구 차단하는 교착을 없애고, 동일 계획의 격리 재실행으로 착륙과 안전을 확인한다.

**Architecture:** PSU `Clearance`가 최종 허가 시각을 별도로 소유한다. 시뮬레이션은 실제 점유와 경로 사실을 공급하고 PSU가 신규 최종 진입의 출발 보호 용량을 판정한다. 이미 허가된 편에는 용량 규칙을 소급 적용하지 않으며 자동 및 수동 착륙은 같은 확정 상태를 사용한다.

**Tech Stack:** Python 3, pytest, AeroDT `ScenarioEngine` 및 `PsuSequencer`, FastPhysics + SimpleFlight native pilot, FastAPI 읽기 전용 운영 API.

**Spec:** `project_support/docs/superpowers/specs/2026-09-25-arrival-final-authority-design.md`

## Global Constraints

- 원본 시나리오 `b632d117ba14465b-166c9f`와 사용자의 8766 서버를 초기화, 재시작, 새로고침하거나 POST하지 않는다.
- 원본 3,764편, 초기 배치, 시설, 항로, 정책의 읽기 전용 사본은 `data/workspace/analysis/arrival_final_authority_20260925/`에 있다. 계획 JSON SHA-256은 `03932c3a51bea8fbbf7427b23d667166199e1065fb438821c35f8fd26f0e1511`이다.
- 현재 계획, 버티포트 형상, 보호 비율 0.5, 접근 간격, 물리 분리 기준과 FastPhysics 적분 순서는 변경하지 않는다.
- `scenario_engine.py`를 포함한 작업 트리에는 사용자 및 다른 작업의 미커밋 변경이 있다. 작업 시작 전 `git diff`를 확인하고 해당 변경을 보존한다. 다른 변경을 일괄 stage 또는 commit하지 않는다.
- 단위 시험은 `project_support/environment/web_venv/Scripts/python.exe -m pytest`로 실행한다. 작업 시작 시 관련 기존 시험 80개가 통과했다.
- `project_support/tests/validation`이 비어 있으므로 이것을 통과했다고 주장하지 않는다. 실제 native 착륙과 격리 Cesium/Web 실행 여부를 별도로 기록한다.
- 운항 시간표 보정과 수요 및 시설 증설 판단은 이 계획의 범위 밖이다.

## Review Focus

1. 이미 최종 허가된 편 앞에 새 출발편이 생겨도 자기 허가가 취소되지 않아야 한다. Task 1과 2의 테스트로 고정한다.
2. 초기 접근만 받은 세 편이 `approach_mode='full'`로 보이더라도 빈 FATO 세 곳을 기점부터 점유해서는 안 된다. Task 2와 3에서 검증한다.
3. 같은 FATO에 실제 다른 기체가 있거나 터미널 경로가 겹치면 최종 허가를 절대 내지 않아야 한다. Task 3과 4의 안전 시험으로 고정한다.
4. 수동 조종자가 착륙 허가를 다시 요청해도 기존 허가와 점유자가 바뀌어서는 안 된다. Task 4에서 검증한다.
5. 전용 이륙/착륙 FATO, 출발 가능 용량이 0인 소형 레이아웃, 비예측 운항도 기존 보호와 착륙 의미를 유지해야 한다. Task 2·3과 전체 회귀에서 검증한다.

## File Map

- `digital_twin/simulation/psu_sequencing.py`: `Clearance.final_authorized_s`, 단일 최종 허가 확정 메서드, 기존 용량 결정의 기확정 후보 처리 및 출발과 도착 우선권.
- `digital_twin/simulation/scenario_engine.py`: 최종 허가 여부에 따른 용량 사실, 자동 접근 최종 진입, FATO 운영 점유, 예측 준비 상태 및 최종 허가 이벤트.
- `digital_twin/simulation/manual_procedure.py`, `manual_takeover.py`: 수동 `landing` 요청의 같은 최종 허가 확정, 재요청 및 `hold` 중 최종 허가 보존.
- `project_support/tests/web_live/test_psu_sequencing.py`, `test_fato_assignment.py`, `test_departure_reserve_deadlock.py`, `test_departure_arrival_gap.py`, `test_manual_arrival_authority.py`: 현재 테스트와 새 RED/GREEN 회귀.
- `project_support/tests/web_live/test_final_arrival_authority.py`: 자동편의 최종 허가, 점유와 해제, 실제 물리 차단 회귀.
- `project_support/tools/replay_arrival_authority.py`: 보존된 동일 계획을 별도 프로세스에서만 재구성 및 실행하고 시간별 수치와 안전 불변식을 JSON으로 기록.
- `project_support/tests/web_live/test_replay_arrival_authority.py`: 재구성 함수의 작은 결정론적 시험. CI에서 로컬 원본 사본을 요구하지 않는다.
- `project_support/docs/adr/0127_final_arrival_authority.md`: 선택적 clearance 공개 필드, 최종 허가 상태 전이 및 이전 기록 호환성.
- `data/development_log/CURRENT.md`, `HISTORY.jsonl`: 실제로 확인한 변경과 검증 범위만 기록.

## Task 1: PSU가 최종 착륙 허가를 별도 상태로 소유

**Files:** Modify `digital_twin/simulation/psu_sequencing.py`; test `project_support/tests/web_live/test_psu_sequencing.py`, `test_arrival_deadlock.py`; create `project_support/docs/adr/0127_final_arrival_authority.md`.

**Interfaces:** Produces `PsuSequencer.commit_final_arrival(flight_id: str, now_s: float) -> bool`, `Clearance.final_authorized_s: float | None`, and `protect_departure_capacity(..., candidate_already_committed=False)`. Later tasks consume these exact names.

- [ ] **Step 1: 최종 허가의 단조성과 후보 재계산 회귀를 작성한다.** `test_psu_sequencing.py`에 다음 시험을 추가한다.

```python
def test_final_arrival_commit_is_idempotent_and_not_revived_after_release():
    service = sequencer()
    c = arrive(service, 'A', 1000)
    assert c.as_dict()['final_authorized_s'] is None
    assert service.commit_final_arrival('A', 1001)
    assert service.commit_final_arrival('A', 1500)
    assert c.final_authorized_s == 1001
    service.complete('A', psu.ARRIVAL, 1600)
    assert not service.commit_final_arrival('A', 1700)

def test_already_committed_arrival_does_not_consume_departure_quota_twice():
    service = sequencer()
    facts = dict(takeoff_fatos=('F1', 'F2', 'F3', 'F4'),
                 currently_blocked_fatos=('F1', 'F2'),
                 candidate_blocked_fatos=('F3',), pending_departures=('D',),
                 reserve_ratio=.5)
    assert not service.protect_departure_capacity(**facts).granted
    assert service.protect_departure_capacity(
        **facts, candidate_already_committed=True).granted
```

- [ ] **Step 2: RED를 확인한다.** Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_psu_sequencing.py -q --tb=short`. Expected: 신규 필드 또는 메서드 부재로 실패, 기존 시험은 계속 통과.
- [ ] **Step 3: 최소 상태와 규칙을 구현한다.** `Clearance.__slots__`에 `final_authorized_s`를 추가하고 아래 메서드를 `PsuSequencer`에 둔다. `protect_departure_capacity`의 `after`는 기확정 후보일 때 `before` 그대로 두며, `simultaneous_departure_capacity==0` 특례도 기확정 후보에 재적용하지 않는다. `committed_arrival_conflict`는 `approach_started_s` 대신 `final_authorized_s`를 검사한다.

```python
def commit_final_arrival(self, flight_id, now_s):
    c = self.clearance(flight_id, ARRIVAL)
    if c is None or c.released_s is not None or c.state == REFUSED:
        return False
    if c.final_authorized_s is None:
        c.final_authorized_s = float(now_s)
    return True

# protect_departure_capacity(..., candidate_already_committed=False) 내부:
after = before if candidate_already_committed else tuple(
    fato for fato in before if fato not in candidate)
if (not candidate_already_committed and simultaneous_departure_capacity == 0
        and existing & candidate & set(takeoff)):
    return ArrivalCapacityDecision(HOLDING, '해당 FATO 선행 운항 종료 대기 · 순차 이착륙',
                                   required, len(before), len(after), pending, blocked)
```

- [ ] **Step 4: GREEN과 출발 우선권 시험을 확인한다.** `test_arrival_deadlock.py::test_same_arrival_pad_protects_the_departure_column`은 `c.approach_started_s` 다음에 `engine.psu.commit_final_arrival('IN', engine.time_s)`를 넣어 실제 최종 허가가 출발을 막는 의미로 고친다. 그 전에는 `committed_arrival_conflict`가 거짓이라는 반대 시험도 추가한다. Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_psu_sequencing.py project_support/tests/web_live/test_departure_arrival_gap.py project_support/tests/web_live/test_arrival_deadlock.py -q --tb=short`.

```python
c = arrive(service, 'IN', 1000, vertiport='VP1', fato='F1')
c.approach_started_s, c.eta_s = 900, 1000
facts = dict(vertiport='VP1', adjacent_fatos=('F1',), needed_by_s=1010)
assert not service.committed_arrival_conflict(**facts)
assert service.commit_final_arrival('IN', 950)
assert service.committed_arrival_conflict(**facts)
```
- [ ] **Step 5: 공개 필드 계약을 기록하고 소유한 변경만 검토한다.** ADR에 `approach_started_s`는 초기 접근, `final_authorized_s`는 최종 진입, `used_s`는 접지, `released_s`는 해제이며 과거 기록의 필드 부재는 미확정으로 해석한다고 적는다. Run: `git diff --check -- digital_twin/simulation/psu_sequencing.py project_support/tests/web_live/test_psu_sequencing.py project_support/docs/adr/0127_final_arrival_authority.md`. 변경 범위만 stage하고 기존 staged/unstaged 변경을 섞지 않는다.

## Task 2: 자동 용량 계산에서 초기 접근과 최종 허가를 분리

**Files:** Modify `digital_twin/simulation/scenario_engine.py`; test `project_support/tests/web_live/test_fato_assignment.py`, `test_departure_reserve_deadlock.py`.

**Interfaces:** Consumes `Clearance.final_authorized_s` and `candidate_already_committed`. `_arrival_departure_capacity(vertiport_id, fato_id, flight_id, now_s)`의 기존 반환 형식은 유지한다.

- [ ] **Step 1: 네 공용 FATO의 교착을 시험으로 재현한다.** `test_fato_assignment.py`의 기존 `test_scenario_counts_committed_landings_before_consuming_departure_capacity`는 두 선행편을 `engine.psu.commit_final_arrival(...)`로 실제 확정한 뒤 검사하도록 바꾼다. 다음 새 시험을 추가한다.

```python
def test_initial_approaches_do_not_block_empty_shared_fatos():
    engine, _ = multi_engine()
    try:
        for pad in engine._layout('VP2')['fatos']:
            pad['role'] = 'both'
        engine._pending_departure_ids = lambda *_: ('D',)
        for name, fato in (('A1', 'F1'), ('A2', 'F2')):
            c = engine.psu.request_arrival(flight_id=name, vertiport='VP2',
                fato=fato, stand='G1', earliest_s=engine.time_s,
                now_s=engine.time_s, defer_stand=True)
            c.approach_started_s = engine.time_s
            c.approach_mode = 'full'
        assert engine._arrival_departure_capacity('VP2', 'F3', 'A3', engine.time_s).granted
        for name in ('A1', 'A2'):
            assert engine.psu.commit_final_arrival(name, engine.time_s)
        assert not engine._arrival_departure_capacity('VP2', 'F3', 'A3', engine.time_s).granted
        assert engine._arrival_departure_capacity('VP2', 'F1', 'A1', engine.time_s).granted
    finally:
        engine.close()
```

- [ ] **Step 2: RED를 확인한다.** Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_fato_assignment.py::test_initial_approaches_do_not_block_empty_shared_fatos -q --tb=short`. Expected: 초기 접근이 기존 차단으로 잘못 계산되어 실패.
- [ ] **Step 3: 사실 수집을 수정한다.** `_arrival_departure_capacity`의 기존 `clearance.approach_started_s` 및 `approach_mode` 판정을 다음 사실 기준으로 바꾼다. `used_s`가 있는 과거 접지 기록도 여전히 차단하고, 실제 `_active_pad_items()` 검사는 삭제하지 않는다.

```python
own = self.psu.clearance(flight_id, psu_sequencing.ARRIVAL)
committed_self = bool(own and own.final_authorized_s is not None)
for clearance in self.psu.clearances(kind=psu_sequencing.ARRIVAL, active_only=True):
    if (clearance.vertiport == vertiport_id and
            (clearance.final_authorized_s is not None or clearance.used_s is not None)):
        current_landing_pads.add(clearance.fato)
# protect_departure_capacity(..., candidate_already_committed=committed_self)
```

- [ ] **Step 4: 예측 준비 검사도 미확정 기준으로 바꾼다.** 기존 `test_automatic_arrival_prediction_holds_before_consuming_departure_capacity`에서 `_refresh_predictions` 직전에 초기 접근 시각만 설정하고 같은 기대 결과를 유지한다. 이 시험은 변경 전에는 거부가 숨겨져 실패해야 한다.

```python
# 기존 시험 안에서, _arrival_departure_capacity를 거부로 대체한 뒤:
aircraft.clearance.approach_started_s = engine.time_s
assert aircraft.clearance.final_authorized_s is None
engine._refresh_predictions(engine.time_s)
assert aircraft.clearance.approach_s is None
assert aircraft.clearance.reason.startswith('이륙 FATO 보호 대기')

# _refresh_predictions 구현:
if not capacity.granted and aircraft.clearance.final_authorized_s is None:
    ready = False
    wait_reason = capacity.reason
```
- [ ] **Step 5: GREEN과 기존 시설 규칙을 확인한다.** Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_fato_assignment.py project_support/tests/web_live/test_departure_reserve_deadlock.py -q --tb=short`. 전용 착륙 FATO, 가까워도 독립적인 FATO, 출발 가능 용량 0의 순차 운영이 기존처럼 통과해야 한다.

## Task 3: 자동편 최종 진입을 한 번만 확정하고 기록

**Files:** Modify `digital_twin/simulation/scenario_engine.py`; create `project_support/tests/web_live/test_final_arrival_authority.py`; use `test_arrival_deadlock.py`, `test_approach_separation_native.py` without rewriting their unrelated dirty changes.

**Interfaces:** Produces `ScenarioEngine._commit_final_arrival(aircraft, pad, now) -> bool`, used by native automatic arrival and Task 4 manual arrival. It calls Task 1's `psu.commit_final_arrival` and returns false without occupancy if the clearance is inactive.

- [ ] **Step 1: 최종 허가 이전에는 점유가 없고 이후에는 한 번뿐임을 시험한다.** `test_fato_assignment.multi_engine`을 사용한다. 실제 다른 편이 F1을 점유하면 확정 자체가 실패하는 시험과, `terminal_arrival` 결정이 `hold`로 남는 native 경로 시험도 추가한다.

```python
from types import SimpleNamespace
from project_support.tests.web_live.test_fato_assignment import multi_engine

def test_final_commit_is_atomic_idempotent_and_respects_physical_occupant():
    e, _ = multi_engine()
    try:
        c = e.psu.request_arrival(flight_id='A1', vertiport='VP2', fato='F1',
            stand='G1', earliest_s=e.time_s, now_s=e.time_s, defer_stand=True)
        c.approach_started_s = e.time_s
        a = SimpleNamespace(clearance=c, flight={'flight_id':'A1'})
        assert e._active_pad_owner(('VP2', 'F1')) is None
        e._observe_pad_occupied(('VP2', 'F1'), 'OTHER', e.time_s)
        assert not e._commit_final_arrival(a, ('VP2', 'F1'), e.time_s)
        assert c.final_authorized_s is None
        e._release_pad_observation(('VP2', 'F1'), 'OTHER', e.time_s)
        assert e._commit_final_arrival(a, ('VP2', 'F1'), e.time_s)
        assert e._commit_final_arrival(a, ('VP2', 'F1'), e.time_s + 1)
        assert c.final_authorized_s == e.time_s
        assert e._active_pad_owner(('VP2', 'F1')) == 'A1'
        assert sum(v['kind'] == 'final_arrival_authorized' for v in e.events) == 1
    finally:
        e.close()
```
- [ ] **Step 2: RED를 확인한다.** Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_final_arrival_authority.py -q --tb=short`. Expected: `_commit_final_arrival` 부재 또는 선허가 FATO 점유 때문에 실패.
- [ ] **Step 3: 단일 확정 경로를 구현한다.** `ScenarioEngine`에 아래와 같은 작은 메서드를 둔다. `_fly_native`의 `not waiting and final` 경로에서 모든 실제 점유, 터미널, 선행편, 교통, 출구 검사가 끝난 뒤에만 호출한다. 실패하면 `waiting=True`로 남기고 점유하지 않는다. 기존의 `if not waiting and final: _observe_pad_occupied(...)`는 제거한다.

```python
def _commit_final_arrival(self, aircraft, pad, now):
    clearance = aircraft.clearance
    if clearance is None or clearance.released_s is not None:
        return False
    if any(port == pad[0] and owner != aircraft.flight['flight_id']
           and self._same_fato(port, pad[1], occupied)
           for (port, occupied), owner in self._active_pad_items()):
        return False
    if not self.psu.fato_usable(*pad, aircraft.flight['flight_id'], now_s=now):
        return False
    first = clearance.final_authorized_s is None
    if not self.psu.commit_final_arrival(aircraft.flight['flight_id'], now):
        return False
    if self._active_pad_owner(pad) != aircraft.flight['flight_id']:
        self._observe_pad_occupied(pad, aircraft.flight['flight_id'], now)
    if first:
        self._record(now, 'final_arrival_authorized', aircraft.flight,
                     vertiport=pad[0], fato=pad[1])
    return True
```

- [ ] **Step 4: 재검사가 최종 허가를 철회하지 않도록 한다.** 이미 확정된 편의 `egress` 실패는 FATO 접지 후 배정 대기로 넘기되, 실제 점유와 터미널, 교통 분리는 계속 차단한다. `_arrival_ahead`의 미확정 선행편은 이미 확정된 후보를 소급 차단하지 못한다. 이 두 분기 각각에 시험을 추가한다.

```python
committed = clearance.final_authorized_s is not None
if committed and not egress:
    egress = True  # FATO 접지 후 GATE 배정 대기; 새 점유를 열어주는 뜻은 아님
ahead = False if committed else _arrival_ahead(clearance, active_arrivals, pad[0], pad[1])
# waiting 계산에는 occupied, terminal_blockers, traffic_wait가 여전히 남는다.
if landing_locked:
    waiting = occupied or bool(terminal_blockers) or traffic_wait
```
- [ ] **Step 5: GREEN과 native 근접 회귀를 확인한다.** `predictive_arrivals=False`인 기존 운항도 최종 게이트에서 한 번 확정하고 접지한다는 시험을 추가한다. 이 모드에는 `approach_started_s`가 없어도 되므로 `PsuSequencer.commit_final_arrival` 자체가 이를 요구하지 않고 호출자가 최종 게이트/자원 검사를 책임진다. Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_final_arrival_authority.py project_support/tests/web_live/test_arrival_deadlock.py project_support/tests/web_live/test_approach_separation_native.py -q --tb=short`. 미확정 접근의 FATO 점유가 없고 최종 허가 후 이벤트, 접지, 해제 순서가 유지되어야 한다.

## Task 4: 수동 착륙과 출발 시간 틈을 같은 상태에 연결

**Files:** Modify `digital_twin/simulation/manual_procedure.py`, `digital_twin/simulation/manual_takeover.py`; test `project_support/tests/web_live/test_manual_arrival_authority.py`, `test_departure_arrival_gap.py`.

**Interfaces:** Consumes `_commit_final_arrival(aircraft, pad, now)` and `Clearance.final_authorized_s`. 수동 API의 `state` 및 기존 조종사 보고 종류는 바꾸지 않는다.

- [ ] **Step 1: 수동 재요청과 초기 접근 출발 틈 시험을 작성한다.** 기존 `airborne`, `predict`, `pad_point`, `place` fixture를 사용한다. `hold` 중에는 최종 독점권을 버리지 않는 시험과 `committed_arrival_conflict`가 초기 접근과 최종 허가를 구별하는 시험도 추가한다.

```python
def test_landing_recheck_keeps_final_authority_despite_later_capacity_change():
    e, a = airborne()
    predict(e, a)
    assert manual.request(e, 'A1', 'approach')['state'] == 'granted'
    p = procedure.pad_point(e, a.flight, 'arrival')
    place(e, a, (p[0], p[1], p[2] + 15), True)
    assert manual.request(e, 'A1', 'landing')['state'] == 'granted'
    when = a.clearance.final_authorized_s
    e._arrival_departure_capacity = lambda *args: SimpleNamespace(
        granted=False, reason='이륙 FATO 보호 대기')
    assert manual.request(e, 'A1', 'landing')['state'] == 'granted'
    assert a.clearance.final_authorized_s == when
    assert e._active_pad_owner((a.clearance.vertiport, a.clearance.fato)) == a.flight['flight_id']

def test_manual_hold_does_not_abandon_final_fato_exclusivity():
    e, a = airborne()
    predict(e, a)
    manual.request(e, 'A1', 'approach')
    p = procedure.pad_point(e, a.flight, 'arrival')
    place(e, a, (p[0], p[1], p[2] + 15), True)
    assert manual.request(e, 'A1', 'landing')['state'] == 'granted'
    when = a.clearance.final_authorized_s
    manual.request(e, 'A1', 'hold')
    assert a.clearance.final_authorized_s == when
    assert e._active_pad_owner((a.clearance.vertiport, a.clearance.fato)) == a.flight['flight_id']

def test_initial_prefix_does_not_claim_fato_until_final_grant():
    e, a, d = entry_fixture()
    try:
        a.clearance.approach_started_s = e.time_s
        facts = dict(vertiport=a.flight['destination'],
                     adjacent_fatos=(a.flight['arrival_fato'],), needed_by_s=e.time_s + 100)
        assert not e.psu.committed_arrival_conflict(**facts)
        assert e.psu.commit_final_arrival(a.flight['flight_id'], e.time_s)
        assert e.psu.committed_arrival_conflict(**facts)
    finally:
        e.close()
```
- [ ] **Step 2: RED를 확인한다.** Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_manual_arrival_authority.py project_support/tests/web_live/test_departure_arrival_gap.py -q --tb=short`. Expected: 새 수동 허가 시각 시험에서 실패.
- [ ] **Step 3: 수동 `landing`만 최종 확정한다.** `approach` 요청에는 출발 보호 용량을 신규 점유처럼 적용하지 않는다. 수동 재요청에서도 실제 점유와 터미널 차단은 검사한다. `manual_takeover.request(kind='hold')`는 `final_authorized_s`가 이미 있다면 접근 시작 및 FATO 관측을 지우지 않고 안전 정지만 요청한다.

```python
# manual_procedure.arrival_wait: 최종 허가 전 신규 후보에만 용량 규칙 적용
if final and c.final_authorized_s is None:
    capacity = engine._arrival_departure_capacity(c.vertiport, c.fato, flight['flight_id'], now)
    if not capacity.granted:
        return capacity.reason + ' · 최종 하강 대기'

# manual_procedure.act(..., kind='landing'): 모든 검사 뒤 동일 확정 경로 사용
if not engine._commit_final_arrival(a, (c.vertiport, c.fato), now):
    return {'state': 'hold', 'reason': '최종 FATO 점유 재확인 필요'}

# manual_takeover.request(..., kind='hold'): 확정 허가는 지우지 않고 정지 지시만 준다
if aircraft.clearance and aircraft.clearance.final_authorized_s is not None:
    aircraft.external.pop('landing_cleared_s', None)
    answer = {'state': 'holding', 'reason': '최종 FATO 독점 유지 · 현 위치 안전 대기'}
else:
    if aircraft.clearance is not None:
        aircraft.clearance.approach_started_s = None
        engine._terminal.release(flight['flight_id'], 'arrival')
        engine._release_pads_by_owner(flight['flight_id'], when)
    answer = request_hold(engine, aircraft_id)
```
- [ ] **Step 4: GREEN과 수동 절차 전체 회귀를 확인한다.** Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_manual_arrival_authority.py project_support/tests/web_live/test_manual_procedure.py project_support/tests/web_live/test_departure_arrival_gap.py -q --tb=short`. 기존 오래된 위치 보고, 실제 FATO 점유, 동일 FATO 선행편 차단과 신규 `hold` 독점권 보존이 모두 통과해야 한다.

## Task 5: 원본 계획으로 격리 native 재실행

**Files:** Create `project_support/tools/replay_arrival_authority.py`, `project_support/tests/web_live/test_replay_arrival_authority.py`; write output only under `data/workspace/analysis/arrival_final_authority_20260925/`.

**Interfaces:** `reconstruct_snapshot(snapshot: dict, ports: list[dict]) -> dict` returns a `ScenarioEngine` schedule; CLI `--snapshot`, `--until-s`, `--output`, `--workers` starts an independent process and never contacts port 8766. The script's output JSON includes `time_s`, `summary`, VP015 last touchdown and finalized FATO claim conflicts.

- [ ] **Step 1: 원본 재구성 함수를 시험한다.** 작은 `schedule_of(row(...))` fixture에서 실제 보존 사본 없이 같은 형태의 snapshot을 만든다.

```python
from digital_twin.model_library import flight_schedule
from project_support.tests.web_live.test_scenario_engine import schedule_of, row, VERTIPORTS
from project_support.tools.replay_arrival_authority import reconstruct_snapshot

def test_reconstruct_uses_original_flight_order_and_initial_placements():
    original = schedule_of(row('F1', 'A1', 'VP1', 'VP2', '06:31:00'))
    inventory = {p['id']: [g['id'] for g in p['layout']['gates']] for p in VERTIPORTS}
    snapshot = {'schedule': {'schedule_id': original['schedule_id']},
                'flights': original['flights'],
                'initial_state': flight_schedule.initial_state(original, inventory)}
    rebuilt = reconstruct_snapshot(snapshot, VERTIPORTS)
    assert rebuilt['schedule_id'] == original['schedule_id']
    assert rebuilt['flights'] == original['flights']
    assert rebuilt['window'] == original['window']
    assert flight_schedule.initial_state(rebuilt, inventory) == snapshot['initial_state']
```
- [ ] **Step 2: RED를 확인한다.** Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_replay_arrival_authority.py -q --tb=short`. Expected: 재구성 함수 부재로 실패.
- [ ] **Step 3: 재구성과 무결성 검사를 구현한다.** 다음 핵심을 사용한다. CLI는 제공된 snapshot의 SHA-256과 `scenario_id`를 검사한다. `decisions.json`의 `values`를 `decision_policy.validate`로 검증하고 정책 해시 앞 16자리 `d242ded4f882d94d`가 원본 이벤트의 `policy_id`와 일치해야 한다. 현재 운영 프로필은 보존된 `operating_profile.json`의 `values`를 읽는다. 실측 서버에는 어떠한 요청도 하지 않는다.

```python
import copy
from digital_twin.model_library import flight_schedule

def reconstruct_snapshot(snapshot, ports):
    flights = copy.deepcopy(snapshot['flights'])
    schedule = dict(schema_version=1, schedule_id=snapshot['schedule']['schedule_id'],
                    name='isolated-final-authority-replay', date='',
                    flights=flights, aircraft=flight_schedule.fleet(flights),
                    vertiports=sorted({f['origin'] for f in flights} |
                                       {f['destination'] for f in flights}),
                    window=flight_schedule.window(flights), problems=[], problem_count=0)
    inventory = {p['id']: [g['id'] for g in p['layout']['gates']] for p in ports}
    assert flight_schedule.initial_state(schedule, inventory) == snapshot['initial_state']
    return schedule
```

- [ ] **Step 4: native 격리 엔진을 실행한다.** 아래처럼 앱의 `ScenarioSession.load`와 동일한 구성으로 엔진을 만든다. JSON 입력은 `--snapshot`의 부모 폴더 안에서만 읽고 포트 8766과 네트워크는 사용하지 않는다. 이 원본 실행에는 `data/workspace/terrain/user_dem/manifest.json`이 없어 `elevation=None`을 쓴다. 1초씩 진전하고 새 `final_arrival_authorized`, `touchdown`, FATO release를 기록한다. 매 간격마다 같은 `(vertiport, fato)`에서 해제되지 않은 `final_authorized_s` 소유자가 둘 이상인지 검사하고 실패 시 즉시 결과를 남긴다. 매 10초에는 공중 기체 쌍의 수평 120m/수직 45m 이내 동시 침범 수와 최솟값을 별도 기록하되, 원본에 같은 쌍의 궤적 관측이 없으면 전후 감소를 주장하지 않는다. `finally`에서 `engine.close()`를 호출한다.

```python
from communication.python.native_pilot import NativePilotLibrary
from digital_twin.simulation.scenario_engine import ScenarioEngine
from user_application.uam_mission.ground_control import VertiportGroundControl
from user_application.uam_mission.vertiport_operator import VertiportOperators
from user_application.uam_mission.scenario_pilots import ScenarioPilots

engine = ScenarioEngine(schedule, vertiports=ports, network=routes,
    elevation=None, profile=profile['values'], policy=decisions['values'],
    pilots=ScenarioPilots(NativePilotLibrary(), workers=args.workers,
                         policy=validated_policy['pilot']),
    ground_control=VertiportGroundControl(),
    vertiport_operators=VertiportOperators(ports))
try:
    while engine.time_s < args.until_s:
        engine.advance(min(args.until_s, engine.time_s + 1))
        assert_unique_final_pad_owners(engine.psu.clearances(kind='arrival', active_only=True))
        if int(engine.time_s) % 10 == 0:
            sample_airborne_pair_separation(engine.aircraft.values(), horizontal_m=120, vertical_m=45)
finally:
    engine.close()
```

- [ ] **Step 5: 먼저 국소 기간, 다음으로 장시간 비교를 수행한다.** 다음 두 명령을 순서대로 실행한다. 첫 결과에서 마곡 선두 FPL000538과 후속편의 접지 및 FATO 이탈을 확인한 뒤에만 두 번째를 실행한다. 원본과 동일한 19:55 기준 완료 1,154편, PSU 대기 21대, 물리 실패 1대와 비교한다. 중단되면 마지막 시각과 미검증 범위를 기록하고 성공이라고 하지 않는다.

```powershell
$base='data/workspace/analysis/arrival_final_authority_20260925'
$python='project_support/environment/web_venv/Scripts/python.exe'
& $python project_support/tools/replay_arrival_authority.py --snapshot "$base/original_schedule_readonly.json" --until-s 45000 --workers 4 --output "$base/replay_to_1230.json"
& $python project_support/tools/replay_arrival_authority.py --snapshot "$base/original_schedule_readonly.json" --until-s 71700.7 --workers 4 --output "$base/replay_to_1955.json"
```

## Task 6: 전체 회귀, Web 확인 및 완료 기록

**Files:** Create `project_support/tools/serve_arrival_replay.py`, test `project_support/tests/validation/test_final_arrival_authority_native.py`; update `data/development_log/CURRENT.md`, append one JSONL line to `data/development_log/HISTORY.jsonl`. UI product code는 회귀가 입증되지 않는 한 변경하지 않는다.

**Interfaces:** Consumes isolated replay JSON and Tasks 1–4's tests. Produces a user-facing report of confirmed improvements and unresolved bottlenecks; schedule calibration remains separate.

- [ ] **Step 1: 관련 Python 회귀 묶음을 실행한다.** Run: `project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_psu_sequencing.py project_support/tests/web_live/test_fato_assignment.py project_support/tests/web_live/test_departure_reserve_deadlock.py project_support/tests/web_live/test_final_arrival_authority.py project_support/tests/web_live/test_manual_arrival_authority.py project_support/tests/web_live/test_departure_arrival_gap.py project_support/tests/web_live/test_arrival_deadlock.py project_support/tests/web_live/test_approach_separation_native.py project_support/tests/web_live/test_replay_arrival_authority.py -q --tb=short`. 원래 80 PASS였던 기준선과 신규 실패를 구분한다.
- [ ] **Step 2: validation에 native 착륙 불변식 시험을 둔다.** 앞선 `test_final_arrival_authority.py`의 네 공용 FATO 구성과 `NativePilotLibrary`를 사용한다. 최소 두 도착편을 진행시켜 `final_arrival_authorized` 뒤 `touchdown`이 있고, 같은 FATO에 두 개의 살아 있는 최종 허가가 겹치지 않는지 검사한다. 리소스가 없으면 skip 이유를 기록하되 통과로 치지 않는다.

```python
for event in engine.events:
    if event['kind'] == 'touchdown' and event['flight_id'] in target_ids:
        assert event['flight_id'] in final_authorized_ids
active = [c for c in engine.psu.clearances(kind='arrival', active_only=True)
          if c.final_authorized_s is not None]
assert len({(c.vertiport, c.fato) for c in active}) == len(active)
```

- [ ] **Step 3: 실제 Web 표시용 읽기 전용 격리 서버를 만든다.** `serve_arrival_replay.py`는 Task 5의 재구성 함수를 사용해 보존 snapshot으로 native engine을 지정 시각까지 돌린 뒤, 입력 파일의 **사본만** `data/workspace/analysis/arrival_final_authority_20260925/isolated_web/`의 `simulation/vertiports.json`, `simulation/routes.json`, `simulation/operating_profile.json`, `settings/decisions.json`에 저장한다. `create_app({... 'workspace_directory': isolated_web, 'cache_directory': isolated_web/'cache', provider flags=False}, sources=[])`로 실제 대시보드를 만들고 `app.state.scenario_session`에 그 엔진, 계획, `PAUSED` 상태, 독립 `scenario_id`를 연결한다. `uvicorn`은 `127.0.0.1:8878`에서만 실행하고 8766의 프로세스와 저장 경로를 사용하지 않는다.

```python
from pathlib import Path
import shutil
import uvicorn
from user_application.apps.web_dashboard.application import create_app
from user_application.uam_mission.scenario_session import PAUSED

isolated_web = Path('data/workspace/analysis/arrival_final_authority_20260925/isolated_web')
for source, target in (
    ('vertiports.json', 'simulation/vertiports.json'),
    ('routes.json', 'simulation/routes.json'),
    ('operating_profile.json', 'simulation/operating_profile.json'),
    ('decisions.json', 'settings/decisions.json'),
):
    destination = isolated_web / target
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(snapshot_path.parent / source, destination)
app = create_app({'workspace_directory': str(isolated_web),
                  'cache_directory': str(isolated_web / 'cache'),
                  'celestrak_enabled': False, 'opensky_enabled': False,
                  'buildings_enabled': False, 'vworld_enabled': False,
                  'airspace_enabled': False}, sources=[])
session = app.state.scenario_session
session.engine, session.schedule = engine, schedule
session.scenario_id, session.name, session.state = (
    snapshot['scenario_id'] + '-isolated', '도착 최종 허가 격리 검증', PAUSED)
uvicorn.run(app, host='127.0.0.1', port=8878, access_log=False)
```

- [ ] **Step 4: Cesium과 API를 실제로 대조한다.** 먼저 `GET http://127.0.0.1:8878/api/simulation/scenario/status`가 `loaded=true`, `state=paused`, `scenario_id` 끝이 `-isolated`, 예상 시각 및 마곡 FATO 점유를 반환하는지 확인한다. Playwright 브라우저로 `http://127.0.0.1:8878/`을 열어 Cesium의 도착 기체와 FATO 점유 표시를 캡처하고 같은 시각의 API와 비교한다. 8766에는 요청도 새로고침도 하지 않는다. Web 실행이 실패하면 완료 기준 미충족으로 기록한다.
- [ ] **Step 5: 변경과 결과를 기록한다.** `CURRENT.md`에 수정 파일, RED/GREEN 명령과 수치, 재실행 비교 시각, 브라우저 확인 범위와 남은 위험을 적고 `HISTORY.jsonl`에 한 줄을 추가한다. Run: `git diff --check`; `git diff --cached --name-only`로 다른 미커밋 변경이 stage되지 않았는지 확인한다.
- [ ] **Step 6: 사용자에게 적용 방법을 알린다.** 실제 수정이 검증되면 코드 적용에 서버 재시작과 새 시나리오 실행이 필요하다고 명확히 말한다. 기존 원본 실행은 수정 전 상태 그대로이며, 새 시간표 보정 및 수요/시설 판단은 후속 작업이라고 구분한다.

## Commit and Workspace Policy

설계 문서만 `1eeeec5`로 이미 커밋했다. 구현 중 기존 작업 트리의 미커밋 변경을 덮거나 전체 `git add .`를 하지 않는다. 깨끗한 파일은 시험과 코드의 소유 범위만 stage하고 변경을 검토한 후 작게 커밋한다. 이미 다른 수정이 있는 `scenario_engine.py`와 개발 로그는 사용자 변경과 새 변경을 구별할 수 있는 경우에만 해당 hunk를 stage한다. 분리할 수 없으면 커밋을 강행하지 않고 최종 보고에 남긴다.
