# 버티포트 시설 점진 로딩 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 가까운 충전기·탑승 GLB만 프레임별로 순차 준비하며 준비 중 대체물을 표시해 첫 화면 멈춤을 줄인다.

**Architecture:** `VertiportLayer`는 시설 배치와 즉시 표시할 대체물을 만든다. 신설 `VertiportFacilityDetail`이 동일한 배치 키로 GLB primitive의 후보 선정·준비·재사용·실패를 소유한다. 주 지도 프레임과 조종석 렌즈는 후보 위치만 전달하고 모델 부착은 주 지도 프레임의 예산 안에서 수행한다.

**Tech Stack:** CesiumJS 1.143, JavaScript ESM, Node `node:test`, 기존 읽기 전용 Edge 시각 검증.

**Spec:** `project_support/docs/superpowers/specs/2026-09-28-vertiport-facility-progressive-loading-design.md`.

## Global Constraints

- 현재 브랜치의 다른 미커밋 수정, 사용자 서버·비행·Chrome을 건드리지 않는다.
- 실제 시설 표시 상한은 `min(detailDistance, 3000m)`이며 후보는 Cesium 3D 카메라 거리로 고른다.
- 데크·FATO·게이트·멀리 표시하는 마커, 시설 배치와 ID, 편집 미리보기, 조종석 계기는 유지한다.
- 한 주 지도 프레임에 새로운 시설 GLB 부착은 기본 최대 1개다. 렌즈 렌더 중에는 부착하지 않는다.
- `Model.fromGltfAsync`와 공개 준비·오류 이벤트를 사용한다. 현재 Entity `nodeTransformations`의 배율·방향·픽킹과 실제 화면을 대조한다.
- 실패·배치 변경·카메라 이동 시 대체 표현이 남아야 한다. 다른 병목까지 해결됐다고 주장하지 않는다.

## Review Focus

1. 첫 로딩에서 264개 GLB를 등록하지 않고 주 화면 거리 안의 시설만 프레임별 준비한다.
2. `fromGltfAsync` 반환 뒤 GPU/텍스처가 미준비면 대체물을 유지하며 오류·지연에도 공백이 없다.
3. 외부 카메라가 주 지도에서 먼 버티포트를 볼 때 그쪽 후보를 뒤따라 준비하되 렌즈 프레임에서 생성하지 않는다.
4. 편집 흐림만 바뀌면 같은 GLB를 재사용하고 실제 배치 변경의 늦은 비동기 완료는 폐기한다.
5. 1~8km 설정, 숨김, 포트 삭제, 빠른 왕복에서 보이는 시설을 영구 누락하거나 무한 재요청하지 않는다.

---

### Task 1: GLB 후보·준비 수명주기

**Files:**
- Create: `digital_twin/visualization/web/vertiport_facility_detail.js`
- Create: `project_support/tests/web_live/browser/vertiport_facility_detail.test.mjs`

**Interfaces:**
- `new VertiportFacilityDetail(C, scene, {loadModel?, now?}={})`
- `setPort(id, descriptors)`는 `{id, kind, position, orientation, size, fade, fallback}` 목록을 받고 이전 키·배치 세대를 비교한다.
- `noteLens(position, now)`는 렌즈 카메라 후보만 저장한다.
- `tick({cameraPosition, now, frame})`는 주 지도 한 프레임에 최대 하나를 시작하고 준비 완료·실패·퇴거를 갱신한다.
- `setDetailDistance`, `setVisible`, `clearPort`, `destroy`는 설정·수명주기를 관리한다.

- [x] **Step 1: 실패 시험 작성.** 264개 중 3D 거리 상한 안의 모델만 시작하고 한 `frame`에 하나만 부착되는지, 외부 렌즈 후보·준비/오류·세대 취소·재진입·삭제가 대체물 표시와 자원 수를 지키는지 테스트한다.
- [x] **Step 2: RED 확인.** `node --test project_support/tests/web_live/browser/vertiport_facility_detail.test.mjs`가 구현 부재로 실패하는지 본다.
- [x] **Step 3: 최소 구현.** URL은 기존 두 GLB, 행렬은 위치·HPR quaternion·`[width,height,depth]` 로컬 배율, `id`는 기존 `vertiport:<id>:<part>`를 쓴다. `readyEvent` 이후 렌더 기회를 거쳐 대체물을 숨기고 `errorEvent`는 다음 tick에 해제한다. 준비 중 상한 2, 실패 재시도 5초→30초, 화면 밖 퇴거에는 1km·20초 히스테리시스를 쓴다.
- [x] **Step 4: GREEN 확인.** 같은 테스트 전체 통과, `git diff --check`.

### Task 2: 기존 버티포트 배치와 대체 표현 연결

**Files:**
- Modify: `digital_twin/visualization/web/vertiport_layer.js`
- Modify: `project_support/tests/web_live/browser/vertiport.test.mjs`

**Interfaces:** Task 1의 `setPort`, `tick`, `clearPort`와 현재 `VertiportLayer` API를 사용한다. `tickFacilityDetail(now,frame)` 및 `noteFacilityLens(position,now)`를 추가한다.

- [x] **Step 1: 실패 시험 작성.** 새 배치는 264개의 `model` Entity 대신 즉시 보이는 대체 `box`를 만들고 정확한 시설 위치·크기·ID를 기술자에 싣는지 확인한다. `setDimmed`, `setPerformanceOptions`, `setVisible`, 실제 재배치와 `remove`의 GLB 재사용·해제를 검증한다.
- [x] **Step 2: RED 확인.** `node --test project_support/tests/web_live/browser/vertiport.test.mjs`의 새 기대가 실패해야 한다.
- [x] **Step 3: 최소 구현.** `build()`의 charger/boarding Entity GLB 두 부분을 fallback box + 기술자로 바꾸고 `add()`가 생성한 Entity를 시설 모듈에 연결한다. 기존 `rebuild()`의 두 트랜잭션은 보존하고 편집 흐림의 모델은 재생성하지 않는다. 숨김/삭제/파괴와 거리 설정은 두 표현에 같이 적용한다.
- [x] **Step 4: GREEN 확인.** `vertiport.test.mjs`와 Task 1 테스트 통과, `git diff --check`.

### Task 3: 주 지도·조종석 연결과 화면 검증

**Files:**
- Modify: `digital_twin/visualization/web/globe.js`
- Modify: `digital_twin/visualization/web/shared_view_camera.js`
- Modify: `project_support/tests/web_live/browser/shared_view_camera.test.mjs`
- Modify: `project_support/tests/web_live/browser/vertiport_facility_detail.test.mjs`
- Update: `data/development_log/CURRENT.md`, `HISTORY.jsonl`

**Interfaces:** `LiveGlobe.frame()`은 단조 증가 `frame` 번호를 시설 모듈에 주고, `SharedViewCamera.renderFrame()`은 카메라 pose만 기록한다.

- [x] **Step 1: 실패 시험 작성.** 주 지도 tick은 프레임 한도, 렌즈 render는 후보만 기록, 카메라 복원과 예외 경로를 검사한다.
- [x] **Step 2: RED 확인.** `node --test`로 새 시험 실패를 본다.
- [x] **Step 3: 최소 구현.** 주 지도 frame에서만 `tickFacilityDetail`, 렌즈에서 `noteFacilityLens` 호출. 사용자 화면 UI/서버 동작은 변경하지 않는다.
- [x] **Step 4: 자동 회귀.** 세 시험과 관련 브라우저 Node 묶음, native validation, 변경 파일 diff 검사를 실행한다.
- [ ] **Step 5: 실제 Cesium.** 격리 읽기 전용 브라우저에서 기준선/변경본을 번갈아 최소 3회, 같은 카메라·지도·설정으로 Long Task 최장·p95/p99·근거리 외관·빠른 카메라 전환·외부 렌즈를 대조한다. 사용자 서버/비행은 바꾸지 않는다. 불가능하면 미검증이라고 기록한다.
- [x] **Step 6: 기록.** 변경·검증·남은 위험을 개발 로그에 쓰고 관련 파일만 커밋한다.

## 남은 검증

- 실제 비행 중 조종석 렌즈의 시설 표시와 사용자 Chrome 장기 FPS는 서버·비행을 보존하려고 실행하지 않았다.
- 100 ms 추가 시작 간격은 p95가 개선되지 않아 폐기했다. 전체 웹 시험의 11개 실패는 별도 검토 대상으로 기록했다.
