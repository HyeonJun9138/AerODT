# UAM 화면 크기 기반 3D 표시와 근접 예열 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 수백 대 UAM 장면의 보이지 않는 3D 리그 예열과 작은 3D 모델의 렌더 비용을 줄이되, 선택·수동 기체 및 근거리 모델의 디테일과 표시 연속성을 유지한다.

**Architecture:** 기존 `chooseLod`는 화면상 픽셀 크기를 계속 사용한다. UAM에만 모델 진입/유지 기준을 32/24px로 올리고, UAM 글리프 모델 예열을 24px부터 허용한다. 다른 aircraft/satellite 기본값 16/12px와 기존 예열 규칙은 유지한다. UAM 글리프는 18~28px 사이에서 커져 모델로 전환할 때의 크기 불연속을 줄인다.

**Tech Stack:** CesiumJS 1.143, ES modules, Node `--test`, 격리 Edge 렌더 시험.

**Spec:** `project_support/docs/superpowers/specs/2026-09-27-visualization-frame-stability-design.md`

## Global Constraints

- 물리 상태·운항 판단·현재 서버/비행은 변경하지 않는다.
- 사용자 Chrome은 새로고침하지 않는다. 브라우저 검증은 서버 쓰기를 차단한 격리 Edge에서 수행한다.
- 선택된 기체 및 수동 조종 기체의 즉시 고품질 3D 우선권을 지킨다.
- 모델 준비 중에는 방향 글리프가 남아 있어야 하며, 모델이 사라지는 빈 프레임이 없어야 한다.
- 다른 작업의 dirty 파일은 보존하고 관련 줄만 수정·커밋한다.

## Review Focus

- 선택되지 않은 수동 조종 기체가 32px보다 작아져도 3D로 남는가.
- 외부 카메라 전용 주변 기체 표시가 3D 또는 위치 표식으로 유지되고 주 화면 상태가 복원되는가.
- 3D 전환 경계의 빠른 확대·회전에서 깜빡임이나 대규모 동시 승격이 생기지 않는가.
- 100대 VWorld 및 400대 건물 끔의 동일 장면에서 보이는 기체 수와 서버 쓰기 0이 유지되는가.
- 서버 실행 중 다른 계층 파일 수정과 엇갈리지 않는가.

## Task 1: UAM에만 다른 화면상 모델 진입 기준 적용

- [x] `project_support/tests/web_live/browser/display.test.mjs`에 기준 16/12 기본 동작과 명시적 32/24의 진입·유지·선택 예외를 실패하는 시험으로 추가한다.
- [x] `digital_twin/visualization/web/display_samples.js`의 `chooseLod`에 선택적 픽셀 기준 인자를 더하고 시험을 통과시킨다.
- [x] `project_support/tests/web_live/browser/entity_scene.test.mjs`에 UAM 32/24, 일반 항공기 16/12, 선택·수동 기체, 지연 승격 재검사를 추가한다.
- [x] `digital_twin/visualization/web/entity_scene.js`의 스캔과 지연 승격에서 같은 기준을 사용한다.

## Task 2: 먼 UAM 모델의 과잉 예열 제거와 글리프 연속성

- [x] 4px UAM 글리프를 3D로 미리 로드하지 않고 24px 근처에서만 로드하는 실패 시험을 추가한다. 다른 범주의 기존 예열 및 선택 기체 즉시 로드는 유지한다.
- [x] 예열 필터를 최소 수정한다. UAM 글리프 크기를 18~28px로 제한해 경계에서 비정상적으로 작아지지 않는 시험을 추가한다.
- [x] 인접 Node 시험, 전체 브라우저 시험을 실행한다. 기존 실패와 새 실패를 구분한다.

## Task 3: 실제 Cesium 품질·성능 검증 및 기록

- [x] 격리 Edge에서 실제 정기 운항 4종 400대/건물 끔을 한 파일씩 바꾼 시험 소스로 순서 교차 3회 비교한다. 제품 소스는 별도 단일 smoke를 수행한다. 유효 프레임·카메라·서버 쓰기 0을 확인한다. 제품 코드와 기준 소스는 다른 작업의 동시 변경이 있어 엄밀한 3회 제품 A/B로 부르지 않는다.
- [x] 100대 VWorld 3D, 확대·전환·재방문·회전과 선택 기체 3D 유지, 글리프 전환 이미지를 확인한다. 공급자 타일 품질 차이는 성능 수치와 분리해 기록한다.
- [x] 실제 수동 조종 화면과 사용자 Chrome 장시간 체감은 별개 미검증으로 명시한다. 검증 범위를 넘겨 FPS 보장을 주장하지 않는다.
- [x] `data/development_log/CURRENT.md`와 `HISTORY.jsonl`을 갱신한다. 다른 작업 기록이 섞인 로그는 전체 커밋하지 않고 코드·시험·계획의 우리 변경만 선택한다.

## 사전 격리 증거

- 정기 운항 4종 400대 장면에서 기존 16/12px·3px 예열은 overview 약 4 FPS, 64개 3D다.
- 화면 기준 32/24px만 시험하면 같은 overview의 표시 3D는 0이지만 보이지 않는 모델 192개가 계속 준비돼 약 13 FPS다.
- 여기에 UAM 예열을 24px로 한정하면 표시 3D와 보이는 기체 수는 유지하면서 보이지 않는 준비 모델이 0개, 약 30 FPS였다. 세 번 순서 교차 A/B에서 overview 개선이 반복됐다. 다만 접근 구간 p95는 실행별 변동이 있어 이를 단독 개선으로 주장하지 않는다.
- 기존 경량 비행 리그로 파일만 대체하는 시험은 접근 지연을 개선하지 못해 채택하지 않는다.
