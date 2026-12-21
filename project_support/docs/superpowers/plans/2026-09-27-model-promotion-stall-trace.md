# Model Promotion Stall Trace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 접근 중 원거리 글리프를 3D 모델로 승격할 때 발생한 긴 프레임이 모델 장면 재부착과 실제로 연관되는지 확인한다.

**Architecture:** 제품 렌더러를 다시 바꾸지 않고 기존 격리 Edge 측정 도구에 선택적 trace만 추가한다. `EntityScene.attachModelForFrame`의 실제 attached 상태 변화를 집계하고 다음 `postRender` 간격과 묶어 기록한다. trace 자체의 비용 때문에 이 실행의 FPS는 전후 성능 비교에 사용하지 않는다.

**Tech Stack:** Node ESM/node:test, Playwright, CesiumJS 1.143.

**Spec:** `project_support/docs/superpowers/specs/2026-09-27-visualization-frame-stability-design.md`; 실패 근거 `data/workspace/visualization_checks/2026-09-27-model-admission/analysis.md`.

## Global Constraints

- 사용자 서버·비행·Chrome 탭은 변경하지 않는다. HTTP 쓰기와 worker 소켓 차단을 유지한다.
- trace는 명시적인 `--model-transfer-trace`에서만 켜고 결과에 `performanceComparable=false`를 남긴다.
- 원본 모델과 시험 임계값은 `data/workspace`에 저장한 소스 두 벌로만 재생한다. 제품 `chooseLod`는 원래 6/4px로 유지한다.
- 프레임별 기록은 phase당 최대 256개 사건으로 제한하고, 기체 ID나 모델 리소스를 JSON에 복제하지 않는다.

## Review Focus

1. 실제 attached 상태가 변하지 않은 호출을 승격으로 잘못 세지 않는가: Task 1 시험.
2. 긴 프레임과 승격이 같은 관측 창에 포함되는가: Task 1 시간창 시험.
3. 첫 프레임과 렌더 콜백이 없는 구간을 0ms로 오판하지 않는가: Task 1 경계 시험.
4. trace 실행의 FPS를 일반 기준선에 섞지 않는가: Task 1 옵션/결과 시험.
5. 원본·시험 소스 외 차이가 생겨 원인 비교가 무효화되지 않는가: Task 2 해시 확인.

---

### Task 1: 선택적 모델 승격 trace

**Files:**
- Modify: `project_support/tools/web_visualization/renderer_performance_check.mjs`
- Test: `project_support/tests/web_live/browser/renderer_performance_check.test.mjs`

**Interfaces:**
- Consumes: `--model-transfer-trace` CLI, `EntityScene.attachModelForFrame(item,active)`, phase의 기존 postRender 간격.
- Produces: trace가 켜진 phase에 `modelTransfers:{promotions,demotions,events:[{offsetMs,gapMs,promotions,demotions,shownModels}]}`. `events`는 승격·해제 또는 `gapMs>=200`인 렌더만 최대 256개 기록한다. 옵션 없는 JSON은 종전 의미를 유지한다.

- [ ] **Step 1: RED 시험.** 옵션 파서는 trace를 인식하고 `rendererCaptureMode({modelTransferTrace:true})`를 비비교 실행으로 표시한다. 순수 기록 헬퍼는 attached false→true만 promotion, true→false만 demotion으로 세고 변화 없는 호출은 무시한다. 첫 프레임 `gapMs=null`, 200ms 긴 간격, 사건 상한 256을 확인한다.
- [ ] **Step 2: 실패 확인.** `node --test project_support/tests/web_live/browser/renderer_performance_check.test.mjs`에서 새 옵션/헬퍼 부재로 실패한다.
- [ ] **Step 3: 최소 구현.** 기존 `wrap`과 별개로 trace 옵션일 때만 `attachModelForFrame`을 감싼다. 실제 호출 전후의 `item.modelAttached`를 비교하고 값이 변했을 때만 현재 phase의 카운터를 늘린다. postRender에서 직전 렌더 이후 카운터와 간격을 한 사건으로 저장하고 리셋한다. `dispose`에서 원래 메서드를 복구한다.
- [ ] **Step 4: 통과 확인.** Node 시험과 기존 격리 Edge 1대 trace 실행에서 events·단계 완료·쓰기 0을 확인한다. trace 결과의 FPS는 기준선 표에서 제외한다.
- [ ] **Step 5: 도구와 시험만 커밋.** 제품 시각화 코드는 포함하지 않는다.

### Task 2: 건물 없는 접근 A/B에서 원인 분리

**Files:**
- Create (ignored): `data/workspace/visualization_checks/2026-09-27-model-promotion-trace/`의 prototype 소스·JSON·판독 메모

**Interfaces:**
- Consumes: Task 1 도구, 원본 source snapshot, `efb9295`의 `display_samples.js`만 넣은 prototype.
- Produces: 100대 건물 끔 overview→close_a의 긴 프레임과 promotion 사건의 시간 관계. 일치 여부, 미확정 부분, 다음 작은 제품 수정 범위를 기록한다.

- [ ] **Step 1: 소스 분리.** 현재 제품은 6/4px임을 확인하고 원본 snapshot을 별도 디렉터리에 복사한다. prototype에는 `efb9295`의 `display_samples.js`만 교체한다. 해시 차이가 이 한 파일뿐임을 확인한다.
- [ ] **Step 2: trace A/B.** 100대·건물 끔·사용자 설정·12초 워밍업·7초 phase로 원본과 prototype을 순차 실행한다. `close_a`의 `gapMs>=200` 사건 앞뒤 승격 수와 모델 수를 검토한다.
- [ ] **Step 3: 판정.** 긴 프레임이 승격 없는 시점에도 반복되면 재부착을 원인으로 단정하지 않는다. 동시 발생이 재현되면 선택 모델 즉시 유지·비선택 모델의 승격 분할·글리프 연속성 시험을 별도 설계한다. 어느 경우든 trace FPS를 성능 개선값으로 쓰지 않는다.
