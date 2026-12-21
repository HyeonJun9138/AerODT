# Simulation Speed Improvement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement the core changes task-by-task. Independent display and measurement tasks may use the already dispatched agents.

**Goal:** 사용자가 승인한 출력 보존 최적화, 실효 배속 표시, 분리된 부하 시험을 구현한다.

**Architecture:** 정적 경로의 파생 계산만 Phase 수명에 묶어 재사용한다. 동적 점유, 허가, 현재 위치와 기록은 기존 소유권을 유지한다. 화면은 기존 상태 응답만 관찰하고 측정기는 실행 중인 서버와 별도 프로세스에서 동작한다.

**Tech Stack:** Python, C++ native pilot, JavaScript, pytest, node:test.

**Spec:** `project_support/docs/architecture/20260928_simulation_speed_audit.md`와 2026-09-28 사용자의 1차 개선 승인.

## Global Constraints

- native 0.004초 적분, 최대 0.2초 논리 스텝, 계산 순서를 보존한다.
- 캐시는 현재 상태나 자원 허가의 별도 저장소가 아니다. 가변 경로와 정책의 변경을 검출한다.
- API, wire schema, 자동 배속 제어, GPU 이식은 이번 범위에서 제외한다.
- 초기 조사/시험에서는 현재 운항 서버, 사용자의 브라우저와 배속을 변경하지 않는다. 후속 사용자 승인에 따라 서버를 정상 재시작하고 기존 탭을 새로고침한다. 임의로 새 비행이나 배속 시험을 시작하지 않는다.
- 기존 미커밋 변경을 보존한다. 작업 전 파일 사본을 기준으로 차이를 검증하며 임의 커밋은 하지 않는다.

## Review Focus

- 경로 내부 좌표나 좌표계의 제자리 변경은 재계산되어야 한다.
- 점유 기체와 지상 진행은 같은 정적 경로에서도 즉시 반영되어야 한다.
- ETA의 현재 위치와 정책 변경, 부동소수점 덧셈 순서를 유지해야 한다.
- 화면 숨김, 재생 초기화, 응답 실패에서 이전 실효값이 남으면 안 된다.
- 순수 물리 처리량을 PSU·웹 포함 안정 배속으로 제시하면 안 된다.

## Task 1: 정적 경로 계산

Files: `digital_twin/simulation/scenario_engine.py`, `project_support/tests/web_live/test_scenario_ground_geometry.py`, `project_support/tests/web_live/test_scenario_static_eta.py`.

- [x] 반복 투영/ETA 계산을 드러내는 시험을 작성하고 RED를 확인한다.
- [x] `_phase_ground_geometry(vertiport, phase)`와 `_phase_leg_etas(phase)`를 구현한다. 캐시는 각각 한 항목이며 좌표 값, 좌표계, 속도와 정책을 키로 한다.
- [x] 개별 ETA를 기존 순서대로 더하고 현재 위치에서 시작하는 첫 구간은 매번 계산한다.
- [x] 집중 회귀시험과 기존 hot-path 시험을 실행한다: 15 PASS.
- [x] 기준 사본 대비 동일 입력의 상태/이벤트와 성능을 대조한다. A1/B2/A2의 상태·이벤트 해시 동일. 통합 처리량 유의미한 개선은 미입증, 개별 반복 계산의 처리 시간은 감소.

## Task 2: 읽기 전용 배속 표시

Files: `user_application/web/domains/uam/operations/scenario_control.js`, `user_application/web/scenario_control.css`, `project_support/tests/web_live/browser/scenario_control.test.mjs`.

- [x] 기존 폴링의 `time_s`와 단조 증가 시계로 6~10초 실효 배속을 계산한다.
- [x] 요청/실효 배속, 상태 확인 경과, 목표 미달을 구분한다. 새 폴링을 추가하지 않는다.
- [x] 실패/숨김/재시작 경계 RED→GREEN 및 전체 Node 기존 실패 대조를 실행한다.
- [x] 격리 브라우저에서 실제 표시를 확인한다. 합성 상태/실제 Cesium, 오류 0, 운영 API 미연결.

## Task 3: 재현 가능한 분리 부하 시험

Files: `project_support/tools/simulation_speed_benchmark.py`, `project_support/tests/tools/test_simulation_speed_benchmark.py`.

- [x] timeout, 입력 검증, 상태 해시, 요청/실효/처리용량 분리 시험을 먼저 작성한다.
- [x] native 100/200/400대 및 실제 115대 운영 계획의 별도 측정 CLI를 구현한다.
- [x] 다른 전체 시험과 겹치지 않게 순차 실행하고 실패/대기열/공중 기체 수를 기록한다. native 9건, 실제 115대 초기 비교와 공중 46대 구간 완료.

## Task 4: 검증과 인계

- [x] 독립 리뷰에서 중요한 결함을 해결한다. 숨김 경계의 늦은 응답, 완료 native의 가짜 용량, 정상 4ms 잔여 오판을 각각 회귀시험으로 수정.
- [x] 전체 Python 실패를 수정 전 기준선(34건)과 비교한다. 최종 2287 PASS / 기존 34 FAIL / 57 SKIP, 새 실패 0. Node 2527 PASS / 기존 11 FAIL, 정규화 실패 차이 0.
- [x] native 최종 도착 검증 및 Cesium/Web 실행 증거를 확보한다. native 두 도착편 최종 허가·착륙 PASS, 격리 Cesium의 배속 표시와 반응형 배치 확인.
- [x] 측정 한계와 조건부 배속 판단을 문서화하고 CURRENT/HISTORY를 갱신한다.

## Task 5: 사용자 정정에 따른 직접 병목 제거

- [x] 긴 지상 경로 관측점 질의를 정적 경계 트리로 좁히고 순서/접선/클리핑의 기존 결과를 보존한다.
- [x] 공유 기하 메모리 재계산을 제거하고 퇴출 후 메모리 상한을 재검사한다.
- [x] 경로 제안의 정적 준비를 재사용하되 현재 관측과 권한은 재평가한다.
- [x] native 제출 후보 수에 맞춰 작업을 분배한다. commit 순서는 유지한다.
- [x] 집중 시험 108 PASS, native 임무 검증 1 PASS. 추가 전체 시험/배속 매트릭스는 중단한다.
- [x] 사용자 승인 후 서버 정상 재시작, 준비 완료 응답 확인 및 기존 화면 새로고침.

## Execution ledger

- 2026-09-28 사용자 정정: 낮은 배속/장시간 용량 시험을 중단한다. 이미 확인한 병목을 직접 수정하고 변경 지점의 짧은 회귀시험만 수행한다. 추가 목표는 지상 관측점 질의의 전체 경로 스캔 제거, 경로 제안의 정적 준비 재사용, 실제 native 제출 대상에 맞는 작업 분배다. 동적 허가와 물리 계산 간격은 바꾸지 않는다.

- 기준선: Python 2258 PASS / 34 FAIL / 57 SKIP, Node 2510 PASS / 11 FAIL. 기존 실패를 이번 작업에서 숨기거나 고치지 않는다.
- Ruling: 현재 작업은 다수의 미커밋 구현에 의존하므로 공유 체크아웃의 지정 파일만 수정하고, 기준 사본과 비교한다. 운영 프로세스는 새 소스를 자동 재적용하지 않는다.
- Ruling: 루트에 새 작업 폴더를 만들지 않고 모든 시험 산출물은 `data/workspace/performance/speed_improvement_20260928`에 둔다.
- Ruling: `_start_ground`의 원본 중복 경유점을 바꾸는 최적화는 회귀시험으로 확인하고 철회했다. 초기 B1 측정은 최종 성능 수치에서 제외한다. 최종 캐시 집중 10 PASS.
- 측정: 작업자 8개의 native 처리용량 100/200/400대 각각 10.32/5.78/2.83배. PSU와 웹을 포함한 운용 상한이 아니다. 공중 46대의 통합 엔진 처리용량 2.85배로 요청 ×4 미달.
