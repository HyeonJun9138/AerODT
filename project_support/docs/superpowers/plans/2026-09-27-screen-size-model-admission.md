# Screen-size Model Admission Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 멀리서 몇 픽셀밖에 차지하지 않는 비선택 3D 기체를 안정된 글리프로 표시해 다수 기체 장면의 프레임 지연을 줄이되, 선택·근접 기체의 3D는 보존한다.

**Architecture:** 이미 화면상 크기를 계산하고 세 단계(model/billboard/point)를 선택하는 `chooseLod`의 모델 진입·유지 임계값만 변경한다. 카메라, 물리, 임무 시계, 프로필 저장 형식, 모델 로더와 현재 dirty `entity_scene.js`는 건드리지 않는다. 준비된 글리프가 모델을 대체하는 기존 경로를 재사용하고 동일 소스 스냅샷으로 Edge A/B를 검증한다.

**Tech Stack:** CesiumJS 1.143, Node ESM/node:test, Playwright 격리 Edge.

**Spec:** `project_support/docs/superpowers/specs/2026-09-27-visualization-frame-stability-design.md`; 근거 `data/workspace/visualization_checks/2026-09-27-renderer-baseline/analysis.md`.

## Global Constraints

- 사용자 서버와 비행은 재시작·초기화하지 않는다. 격리 브라우저에서 GET/HEAD/OPTIONS 외 요청을 차단한다.
- 조종석 3+2 구성, 선택 기체의 3D, 근접 카메라 기능, 비행·교통 로직을 보존한다.
- `maxModels=96` 저장값을 24로 몰래 바꾸지 않는다. 이 값은 상한으로 유지하며 화면상 크기로 표시 가치를 판단한다.
- 기존 작업 트리의 타인 변경을 함께 커밋하지 않는다. source snapshot과 JSON/영상은 `data/workspace`에 둔다.
- 속도만 좋아지고 기체가 사라지거나 글리프가 심하게 거슬리면 적용하지 않는다.

## Review Focus

1. 비선택 기체가 화면상 12px 이하인데도 기존 모델이 남아 비용을 계속 쓰지 않는지: Task 1의 유지 임계값 시험.
2. 12~16px 경계에서 카메라 미세 이동마다 모델과 글리프가 왕복하지 않는지: Task 1의 히스테리시스 시험.
3. 선택 기체와 조종석 가까운 기체가 글리프로 강등되지 않는지: Task 1·2의 선택/근접 시험.
4. 3D에서 글리프로 바뀌는 프레임에 아무 표현도 없는지: Task 2의 `framesWithInvalidFallback`와 연속 영상 확인.
5. 100대만 빨라지고 400대 접근 장면이 더 느려지지 않는지: Task 2의 동일 장면 A/B 시험.

---

### Task 1: 작은 비선택 모델의 픽셀 임계값

**Files:**
- Modify: `digital_twin/visualization/web/display_samples.js`의 `chooseLod`
- Test: `project_support/tests/web_live/browser/entity_icon.test.mjs`, `project_support/tests/web_live/browser/display.test.mjs`

**Interfaces:**
- Consumes: 기존 `chooseLod({distance,previous,visible,selected,sizeM,viewportHeight,fov,symbol})`.
- Produces: 동일 함수·반환형. 크기를 아는 비선택 모델만 화면상 16px 초과에서 진입, 기존 모델은 12px 초과에서 유지한다. 선택 기체, 크기를 모르는 자산과 billboard/point 규칙은 기존대로다.

- [ ] **Step 1: 실패 시험 작성.** 15m 기체·900px 뷰포트·FOV π/3에서 700m는 model, 1000m의 첫 진입은 billboard, 900m의 `previous:'model'`은 model, 1000m의 기존 모델은 billboard, 1000m 선택 기체는 model임을 고정한다. `visible:false`, `sizeM:0`, 위성 symbol의 종전 시험도 유지한다.
- [ ] **Step 2: RED 확인.** `node --test project_support/tests/web_live/browser/entity_icon.test.mjs project_support/tests/web_live/browser/display.test.mjs`에서 새 첫 진입/유지 기대가 실패해야 한다.
- [ ] **Step 3: 최소 구현.** `chooseLod`의 측정된 `pixels` 모델 분기에 비선택 임계값 16/12만 반영한다. 선택·비측정 모델의 기존 거리 조건과 이후 billboard/point 분기는 변경하지 않는다. 함수를 별도 계층으로 옮기지 않는다.
- [ ] **Step 4: GREEN 확인.** 위 시험과 `renderer_performance_check.test.mjs`, `entity_scene.test.mjs`, 외부 카메라 인접 시험을 재실행한다.
- [ ] **Step 5: 관련 파일만 커밋.** 순수 LOD 변경과 시험만 명시적으로 stage한다. 성능 개선 여부는 Task 2 전까지 주장하지 않는다.

### Task 2: 실제 Cesium A/B와 화면 품질 판정

**Files:**
- Create (ignored): `data/workspace/visualization_checks/2026-09-27-model-admission/`의 A/B JSON·PNG·영상·판독 메모
- Modify: `data/development_log/CURRENT.md`, `HISTORY.jsonl`의 이번 결과 항목만

**Interfaces:**
- Consumes: Task 1 구현, 기존 `renderer_performance_check.mjs`와 `2026-09-27-renderer-baseline/source` 원본 소스 스냅샷.
- Produces: 동일 프로필·건물 공급자·카메라 경로의 100/400대 세 번 반복 A/B, 프레임·모델 수·글리프 가시성 판정.

- [ ] **Step 1: 소스·환경 고정.** `--baseline-root`로 원본 snapshot을 주고 `--variants original,modified`를 순차 실행한다. 사용자 프로필, 1600×900, 12초 워밍업, 장면별 7초, VWorld 켬을 유지한다. 원본과 수정본을 같은 실행에서 비교하되 순서 편향을 결과에 기록한다.
- [ ] **Step 2: 세 번 반복.** 100/400대 각각의 `overview`, `close_a`, `switch_b`, `revisit_a`, `yaw_city` p50/p95/p99·50/100ms 초과·모델 수·fallback·카메라 유효성·건물 visibleCells를 수집한다. 빌딩 준비 상태가 다르면 해당 비교는 미확정으로 표시한다.
- [ ] **Step 3: 시각 판정.** FPS와 분리된 영상 한 번과 각 phase PNG에서 선택/근접 모델, 글리프, 라벨, 순간 소실을 확인한다. 100대 overview p95 중앙값이 원본 대비 20% 이상 줄고, 400대 close_a가 10% 이상 악화하지 않으며, 선택 모델 유지·대체물 빈 프레임 증가가 없으면 이 작은 변경을 유지한다. 어느 조건이든 실패하면 Task 1 변경만 되돌리고 측정 이유를 기록한다.
- [ ] **Step 4: 회귀와 로그.** 집중 Node 시험, 전체 브라우저 모음, native validation을 실행하고 기존 동시 작업 실패와 신규 실패를 구분한다. 개발 로그에는 실제 숫자와 미확인 사용자 화면 조건을 적는다.

### Task 3: 남은 병목을 별도 단위로 분리

**Files:**
- Create (ignored): Task 2 판독 메모의 후속 절

**Interfaces:**
- Consumes: Task 2 A/B 결과.
- Produces: `400 close_a`의 긴 프레임, VWorld 대기 셀, 400대 fallback 소실 중 실제로 남는 현상 하나의 재현 조건·다음 제품 파일·회귀시험 목록. 아직 원인을 모르는 현상은 수정하지 않는다.

- [ ] **Step 1: 남은 현상별 단일 증거 선택.** 준비된 건물 셀 수, 실패한 기체 ID 또는 CPU/GPU 프로파일 중 무엇이 부족한지 기록한다.
- [ ] **Step 2: 다음 작은 구현 계획으로 분리.** 화면 표현 고도화·3D 자산·설정 GUI는 전체 목표에 남겨 두되 이 LOD 변경과 한 커밋으로 섞지 않는다.
