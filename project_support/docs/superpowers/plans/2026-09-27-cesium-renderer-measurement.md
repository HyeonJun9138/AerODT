# Cesium 렌더러 측정 경로 복구 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 현재 도메인 선택 화면을 거쳐 읽기 전용 Cesium 벤치마크를 정상 실행하고, 화면 회전·다수 기체의 프레임 지연과 시각적 소실을 재현 가능한 증거로 남긴다.

**Architecture:** 기존 `renderer_performance_check.mjs`의 격리 Edge 페이지와 GET/HEAD/OPTIONS 차단 계약을 유지한다. 진입 선택, 측정 유효성, 현재 사용자 화면 설정 재현, 회전 장면을 이 도구 안의 작은 기능으로 추가하고, 실제 사용자 서버는 조회만 한다. 병목을 확인하기 전에는 제품 렌더링 경로를 추측으로 수정하지 않는다.

**Tech Stack:** Node.js ESM, `node:test`, Playwright, Edge, CesiumJS, PowerShell.

**Spec:** `project_support/docs/superpowers/specs/2026-09-27-visualization-frame-stability-design.md`. 이 계획은 승인된 설계의 첫 독립 단위인 측정 경로와 기준선만 다룬다. 깜빡임의 확인된 원인 수정, 점·선·면·항로 디자인, 3D, GUI 설정은 측정 결과에 따른 후속 계획에서 다루며 전체 목표에서 제외하지 않는다.

## Global Constraints

- 도메인 자동 진입 정책과 조종석 상단 3개·하단 2개 패널 구성은 변경하지 않는다.
- 브라우저 스냅샷은 읽기 전용이며 물리·운항 상태로 되먹이지 않는다. 서버 재시작·비행 초기화·시뮬레이션 명령을 하지 않는다.
- 벤치마크의 서버 요청은 GET/HEAD/OPTIONS만 허용한다. 합성 기체는 격리된 브라우저 화면에서만 존재한다.
- 현재 작업 트리의 다른 작업 변경을 되돌리거나 함께 커밋하지 않는다. `data/workspace`의 산출물은 소스로 커밋하지 않는다.
- 동일 장치·뷰포트·품질·건물 공급자·카메라 경로로 비교하고, 브라우저 주사율 제한과 실제 사용자 화면 성능을 혼동하지 않는다.
- 실제 Cesium 화면 증거와 시험 결과를 개발 로그에 기록한다. 확인하지 못한 개선은 완료라고 적지 않는다.

## File Structure

- `project_support/tools/web_visualization/renderer_performance_check.mjs`: 도메인 선택, 단계별 오류, 측정 유효성, 로컬 설정 파일 적용, 통제된 카메라 회전과 결과 JSON의 단일 소유자. 앱 코드에는 진단용 분기를 넣지 않는다.
- `project_support/tests/web_live/browser/renderer_performance_check.test.mjs`: 선택기, 시작 관문, 실패 단계, 유효성의 Node 단위 시험.
- `data/workspace/visualization_checks/`: 반복 실행 JSON·화면 캡처·필요 시 CPU 프로파일. 추적하지 않는다.
- `data/development_log/CURRENT.md`, `HISTORY.jsonl`: 수행한 시험과 확인된 병목, 미확인 사용자 화면 조건을 기록한다. 이미 다른 작업의 수정이 있으므로 자신의 항목만 추가한다.

## 현재 화면에서 확인한 재현 조건

2026-09-27 05:45 UTC 무렵 사용자의 열려 있는 Chrome UAM 화면에서 DOM 표시값은 사용자 지정 프로필, 목표 30 FPS, 브이월드 건물, `wide` 상세도, `metro` 표시 거리였다. 성능 표시값은 잠시 1~5 FPS와 p95 약 1,032 ms였고 `document.hidden`은 false였다. 이는 한 화면의 순간 관측이며 30 FPS 상한이 저속의 원인이라는 뜻은 아니다. 기존 벤치마크는 `installBrowserProbe`에서 무조건 `balanced`를 적용하므로 이 사용자 설정의 병목을 놓칠 수 있다. 실행 직전 값을 다시 확인하고 균형 설정과 실제 설정을 구분해 측정한다.

## Review Focus

1. 선택 모달이 늦게 나타나면 조기 진입 실패나 60초 무응답 대신 대기 후 UAM을 선택한다. Task 1의 지연 표시 시험이 담당한다.
2. 모달이 열렸지만 UAM 버튼이 누락·비활성화되면 Satellite로 대신 들어가지 않고 선택 단계 오류를 남긴다. Task 1의 부재·비활성 시험이 담당한다.
3. 이미 진입한 이전 화면에는 불필요한 클릭을 보내지 않는다. Task 1의 호환 화면 시험이 담당한다.
4. 숨겨진 탭, 엔트리 중단, 카메라 덮어쓰기 또는 렌더 0프레임의 수치는 성능 측정으로 채택하지 않는다. Task 2의 무효화 시험이 담당한다.
5. 사용자 설정 파일이 없거나 부정확하면 균형 설정으로 조용히 대체하지 않는다. Task 3의 입력 검사가 담당한다. Task 4는 회전 listener 정리, Task 5는 영상 캡처와 FPS 분리를 검사한다.

---

### Task 1: 현재 도메인 선택을 통과하는 읽기 전용 진입

**Files:**
- Modify: `project_support/tools/web_visualization/renderer_performance_check.mjs`의 `rendererStartupReady`, `run` 시작부와 마지막 `dismissRendererWelcome` 함수
- Test: `project_support/tests/web_live/browser/renderer_performance_check.test.mjs`

**Interfaces:**
- Consumes: `#welcome[open]`, `[data-domain-choice="uam"]`, 기존 `rendererStartupReady()`와 Playwright `page`.
- Produces: `enterRendererUam(page,{timeoutMs}={}) -> Promise<{selected:boolean,waitMs:number}>`; 선택 UI가 필요하면 UAM 클릭 후 닫힘을 기다리고, 이미 준비된 이전 화면은 클릭 없이 반환한다. 타임아웃·누락·비활성은 단계가 식별되는 오류다.

- [ ] **Step 1: 실패 시험 작성.** `renderer_performance_check.test.mjs`에서 `enterRendererUam`을 import한다. fake page가 처음에는 로딩 중이고 다음 조사에서 `#welcome[open]`이 되도록 해 정확히 `[data-domain-choice="uam"]` 한 번만 클릭하는지 확인한다. 열린 모달에 버튼이 없거나 disabled인 경우와 `rendererStartupReady()`가 이미 참인 이전 화면의 무클릭도 확인한다. 기존 `#welcome-start` 시험은 현재 UI와 맞지 않으므로 이 시험으로 교체한다.
- [ ] **Step 2: 실패 확인.** `node --test project_support/tests/web_live/browser/renderer_performance_check.test.mjs`에서 새 export 부재 또는 요구 동작 실패를 확인한다.
- [ ] **Step 3: 최소 구현.** 100 ms 간격의 제한된 상태 조사로 `rendererStartupReady()` 또는 열린 `#welcome`을 기다린다. 모달이 열리면 UAM 버튼만 클릭하고 닫힘을 확인한 다음 기존 진입 완료 관문을 기다린다. `run`은 이 함수를 `page.goto` 직후에 호출하고 오래된 `dismissRendererWelcome` 호출을 제거한다. 앱의 `DomainChooser`는 변경하지 않는다.
- [ ] **Step 4: 통과 확인.** 위 Node 시험과 실제 격리 Edge의 `--variants modified --counts 1 --buildings off --warmup-ms 1000 --sample-ms 1000` 최소 실행에서 `completed:true`, UAM 선택 1회, 서버 쓰기 0을 확인한다. 서버가 꺼져 있으면 시작하지 않고 미검증으로 기록한다.
- [ ] **Step 5: 관련 파일만 커밋.** 시험 파일과 도구 파일만 명시적으로 stage하고 `fix: enter UAM in renderer probe`로 커밋한다.

### Task 2: 무효 프레임과 실패 단계가 드러나는 결과

**Files:**
- Modify: `project_support/tools/web_visualization/renderer_performance_check.mjs`의 `run`, `installBrowserProbe`의 `postRender`, `summarize` 및 `finish`
- Test: `project_support/tests/web_live/browser/renderer_performance_check.test.mjs`

**Interfaces:**
- Consumes: Task 1의 `enterRendererUam` 결과와 기존 `phase` 객체.
- Produces: `invalidRendererPhase(phase) -> string[]`, `markRendererFailure(trial,stage,error) -> void`; `trial.stage`는 `navigation|domain_choice|entry|warmup|measurement|completed`, `failure.stage`는 실패 당시 단계다. `phase.frame.p99Ms`와 `phase.hiddenFrames`를 기존 결과에 덧붙인다. 기존 JSON 필드·의미는 유지한다.

- [ ] **Step 1: 실패 시험 작성.** `invalidRendererPhase`에 유효한 표본은 `[]`, `frames=0`은 `no_frames`, 프레임이 하나뿐이어서 간격 표본이 0이면 `no_intervals`, `invalidCameraFrames>0`은 `unstable_camera`, `hiddenFrames>0`은 `hidden_page`를 각각 기대한다. 복합 입력은 모든 사유가 고정 순서로 반환되는지 확인한다. `markRendererFailure`가 선택 단계와 진입 단계의 오류를 각각 `failure.stage`에 기록하고 `completed=false`로 만드는지도 확인한다.
- [ ] **Step 2: 실패 확인.** 같은 Node 시험에서 새 인터페이스 부재/실패를 확인한다.
- [ ] **Step 3: 최소 구현.** 페이지 단계 전환을 성공 후에만 진행한다. `postRender`에서 `document.hidden` 프레임을 센다. `finish` 요약에 p99(정렬 배열의 `ceil(n*.99)-1` 위치)를 더하고, `invalidRendererPhase` 사유가 있으면 `markRendererFailure`로 이유를 남긴다. 모델 대체 표시가 준비되지 않은 프레임은 결함 통계로 유지하되 그 자체를 측정 무효 사유로 숨기지 않는다.
- [ ] **Step 4: 통과 확인.** Node 시험, `node --test project_support/tests/web_live/browser/entry_performance.test.mjs project_support/tests/web_live/browser/render_budget.test.mjs project_support/tests/web_live/browser/performance_settings.test.mjs` 및 격리 Edge 1대 시험의 p99·단계·서버 쓰기 0을 확인한다.
- [ ] **Step 5: 관련 파일만 커밋.** `test: report renderer trial validity and p99`로 도구와 시험만 커밋한다.

### Task 3: 실제 사용자 화면의 품질 설정을 격리 브라우저에서 재현

**Files:**
- Modify: `project_support/tools/web_visualization/renderer_performance_check.mjs`의 `options`, `run` 및 `installBrowserProbe`
- Test: `project_support/tests/web_live/browser/renderer_performance_check.test.mjs`

**Interfaces:**
- Consumes: 선택 사항 `--profile-file <절대 JSON 경로>`의 `{performance:{...},buildings:{quality:string,distance:string}}`. 유효한 건물 값은 기존 `BUILDING_PROFILES`의 `compact|balanced|wide`와 `BUILDING_DISTANCES`의 `near|city|metro` 또는 `auto`다. 건물 공급자는 기존 `--building-provider`를 사용한다.
- Produces: `readRendererProfile(filePath) -> Promise<{performance:object,buildings:{quality:string,distance:string}}>`; 파일이 없으면 기존 균형 설정을 사용하고, 명시한 파일이 누락·손상·형식 불일치면 실패한다. `trial.environment`에는 요청 설정과 실제 Cesium 적용 설정을 함께 남긴다.

- [ ] **Step 1: 실패 시험 작성.** 임시 JSON의 `performance.targetFps=30`, `performance.preset='custom'`, `buildings.quality='wide'`, `buildings.distance='metro'`가 읽히는지 확인한다. 없는 파일, 잘못된 JSON, 숫자가 아닌 `targetFps`, 알 수 없는 quality/distance는 거부한다. 파일 옵션이 없을 때는 기존 균형 프로필이고 다른 값이 암묵적으로 상속되지 않는지 확인한다.
- [ ] **Step 2: 실패 확인.** `node --test project_support/tests/web_live/browser/renderer_performance_check.test.mjs`에서 새 `--profile-file` 또는 parser 부재를 확인한다.
- [ ] **Step 3: 최소 구현.** 기존 `PERFORMANCE_LIMITS`와 `BUILDING_PROFILES`·`BUILDING_DISTANCES`를 기준으로 파일의 필드·범위를 검사하고 유효한 설정만 `page.evaluate(installBrowserProbe, ...)`에 전달한다. `g.setPerformanceOptions(profile.performance)`와 `g.setBuildingAppearance({...기존값,...profile.buildings})`를 적용하고, 공급자는 기존 CLI 옵션을 사용한다. 기본 실행은 종전대로 `balanced`를 사용한다. 결과에 요청·실제 적용값, 건물 공급자, viewport와 캔버스 배율을 기록해 프로필이 실제로 적용되지 않은 trial을 구분한다.
- [ ] **Step 4: 통과 확인.** Node 시험과 격리 Edge 1대 실행에서 사용자 지정 30 FPS·wide·metro·vworld가 결과 JSON에 실제 적용값으로 나타나는지 확인한다. 균형 실행과 사용자 설정 실행을 같은 성능 결과로 섞지 않는다.
- [ ] **Step 5: 관련 파일만 커밋.** `test: reproduce operator renderer settings in isolated probe`로 도구와 시험만 커밋한다.

### Task 4: 프레임 수와 독립적인 도시 회전 장면

**Files:**
- Modify: `project_support/tools/web_visualization/renderer_performance_check.mjs`의 `run`과 phase 목록, 새 `startRendererYaw`
- Test: `project_support/tests/web_live/browser/renderer_performance_check.test.mjs`

**Interfaces:**
- Consumes: 기존 fixture 중심(126.978, 37.5665, 350 m), `begin(name,index)`, `finish()`, `dispose()`.
- Produces: `startRendererYaw({rateDegPerSecond=20,maxDegrees=180}={}) -> {rateDegPerSecond:number,maxDegrees:number}`를 `page.evaluate`에서 실행한다. 브라우저의 `globalThis.rendererBenchmarkYaw.stop()`이 등록 listener를 제거한다. `rendererBenchmark.resetOverview()`는 기존 `setOverview()` 자세를 회복한다. 새 `yaw_city` phase는 동일 초기 카메라 위치와 자세에서 경과 시간에 따라 20°/s로 최대 180° 회전하고, `cameraStart`·`cameraEnd`·프레임 p95/p99 및 건물 준비 상태를 기존 결과 형식으로 기록한다.

- [ ] **Step 1: 실패 시험 작성.** export된 `startRendererYaw`를 `runInNewContext`의 가짜 Cesium viewer와 제어 가능한 `performance.now`로 실행한다. 0/1000/9000 ms에서 heading 차이가 0/20/180°이고 `rendererBenchmarkYaw.stop()` 뒤 `preRender` listener가 사라지는지 확인한다. 실제 브라우저 시험에서 `overview`와 기존 세 phase가 그대로 남는지도 확인한다.
- [ ] **Step 2: 실패 확인.** Node 시험에서 `yaw_city` 또는 시간 기반 heading 인터페이스 부재를 확인한다.
- [ ] **Step 3: 최소 구현.** `startRendererYaw`가 고정 ECEF 카메라 위치와 초기 heading/pitch/roll을 잡고 `scene.preRender`에서 경과 시간으로 방향만 바꾼다. `run`은 `yaw_city` 시작 직전에 `page.evaluate(startRendererYaw)`를 호출하고 종료·실패·페이지 전환 때 `rendererBenchmarkYaw.stop()`을 호출한다. 기존 4개 장면에 `yaw_city`를 추가하고 그 직후 `rendererBenchmark.resetOverview()`로 다음 phase의 시작 자세를 복원한다.
- [ ] **Step 4: 통과 확인.** Node 시험과 격리 Edge의 100대·건물 유지 실행에서 카메라 방향 변화, 유효 프레임 수, `invalidCameraFrames=0`, p95/p99·스크린샷을 확인한다. 건물 공급자가 실패하면 실패를 기록하고 건물 off 결과를 건물 on의 증거로 대체하지 않는다.
- [ ] **Step 5: 관련 파일만 커밋.** `test: add deterministic city yaw renderer phase`로 도구와 시험만 커밋한다.

### Task 5: 깜빡임 증거용 별도 영상 실행

**Files:**
- Modify: `project_support/tools/web_visualization/renderer_performance_check.mjs`의 `options`, 브라우저 context 구성과 결과 저장
- Test: `project_support/tests/web_live/browser/renderer_performance_check.test.mjs`

**Interfaces:**
- Consumes: Task 1~4의 동일 장면과 단계 결과.
- Produces: `rendererCaptureMode(options) -> {visualCapture:boolean,performanceComparable:boolean}`; 기본 `visualCapture=false`, 명시적 `--visual-capture`에서만 격리 브라우저 영상을 `output`의 부모 폴더에 기록한다. 결과 JSON에 이 두 값, 영상 파일 경로와 phase 시작 시각을 남긴다.

- [ ] **Step 1: 실패 시험 작성.** `rendererOptions`가 기본 영상 비활성화와 명시적 `--visual-capture` 활성화를 구분하는지, `rendererCaptureMode`가 각각 `{visualCapture:false,performanceComparable:true}`와 `{visualCapture:true,performanceComparable:false}`를 반환하는지 확인한다. 평소 실행에서는 영상 캡처 옵션이 설정되지 않는지도 확인한다.
- [ ] **Step 2: 실패 확인.** `node --test project_support/tests/web_live/browser/renderer_performance_check.test.mjs`에서 새 옵션·결과 계약 부재를 확인한다.
- [ ] **Step 3: 최소 구현.** 영상 옵션일 때만 Playwright context의 `recordVideo`를 설정한다. 페이지 또는 context를 닫은 뒤 비디오 파일을 확인하고 결과 JSON에 경로를 기록한다. 단계의 시작 시각을 영상과 대응시킨다. 영상 저장 실패는 해당 trial의 시각 증거 실패로 남긴다. 기본 FPS 측정에는 영상 기록을 켜지 않는다.
- [ ] **Step 4: 통과 확인.** Node 시험과 1대·건물 off·짧은 별도 영상 실행에서 파일이 만들어지고 `performanceComparable:false`이며 서버 쓰기 0인지 확인한다. 영상에서 빈 프레임과 모델 대체 표시를 수동 분류하되 영상 프레임률을 사용자 화면 FPS로 주장하지 않는다.
- [ ] **Step 5: 관련 파일만 커밋.** `test: capture visual continuity separately from FPS`로 도구와 시험만 커밋한다.

### Task 6: 동일 조건 기준선과 첫 병목 분류

**Files:**
- Create (ignored): `data/workspace/visualization_checks/2026-09-27-renderer-baseline/` 아래 실행별 JSON·PNG·선택적 CPU 프로파일과 짧은 판독 메모
- Modify: `data/development_log/CURRENT.md`, `data/development_log/HISTORY.jsonl`의 이번 작업 항목만

**Interfaces:**
- Consumes: Task 1~5의 완료된 JSON·영상과 실제 Cesium 화면.
- Produces: 균형 프로필과 실제 사용자 프로필 각각의 100·400대, 건물 켬/끔, 고정 화면·도시 회전의 p50/p95/p99·장시간 프레임·대체물 누락·카메라 유효성 표. 사용자 조종석 순항/접근은 실제 활성 화면을 관찰할 수 있을 때만 별도로 기록한다.

- [ ] **Step 1: 실행 조건 고정.** 실행 전 HEAD, 관련 작업 트리 상태, Edge/해상도·배율·프로필·건물 공급자·워밍업을 기록한다. 사용자 Chrome의 현재 설정 표시를 다시 읽고 `data/workspace/visualization_checks/2026-09-27-renderer-baseline/operator-profile.json`에 `performance`와 `buildings`를 기록한다. 향후 같은 소스의 전후 비교를 위해 현재 `digital_twin/visualization/web`과 `user_application/web`의 JS/CSS를 같은 작업공간의 `source/` 아래 대응 경로에 복사하고 해시를 남긴다. 이전 날짜의 결과를 현 기준선으로 재사용하지 않는다.
- [ ] **Step 2: 반복 실행.** 사용자 서버가 준비되어 있을 때만 `node project_support/tools/web_visualization/renderer_performance_check.mjs --url http://127.0.0.1:8766/?diagnostics --variants modified --counts 100,400 --buildings retain --building-provider vworld --warmup-ms 12000 --sample-ms 7000 --output D:/AeroDT/data/workspace/visualization_checks/2026-09-27-renderer-baseline/balanced-run1.json`을 실행하고 출력 이름을 `balanced-run2.json`, `balanced-run3.json`으로 바꾸어 두 번 더 실행한다. 사용자 설정 실행은 같은 명령에 `--profile-file D:/AeroDT/data/workspace/visualization_checks/2026-09-27-renderer-baseline/operator-profile.json`을 더하고 이름을 `operator-run1..3.json`으로 하되, 실제 프레임 간격 표본이 너무 적으면 `--sample-ms`를 늘려 그 값을 기록한다. 건물 off 대조도 사용자 설정으로 같은 조건에서 반복한다. 영상 기록 실행은 FPS 표에서 제외한다. 쓰기 차단 수와 실제 전송 쓰기 0을 확인하고, 사용자 GPU 작업과 겹치면 중단한다.
- [ ] **Step 3: 판독과 화면 대조.** 완료 trial만 동일 장면끼리 비교한다. p95/p99, 50·100 ms 초과, `framesWithInvalidFallback`, `tilesLoaded`, 요청 실패, CPU inclusive 시간, `yaw_city` 카메라 상태를 정리한다. 별도의 `--visual-capture --counts 100 --buildings retain` 실행 영상과 실제 Cesium 캡처에서 소실·겹침을 확인한다. 영상 실행의 프레임 수치는 FPS 기준선에서 제외한다. CPU, GPU/타일, 네트워크, 오버레이, 시각 시계 중 증거가 지지하는 범주만 원인 후보로 적는다. 원인이 불명확하면 불명확하다고 기록한다.
- [ ] **Step 4: 회귀와 로그.** `node --test project_support/tests/web_live/browser/*.test.mjs` 및 관련 `project_support/tests/validation` 범위를 실행한다. 전체 시험이 기존 작업 트리 사유로 실패하면 신규 실패와 기존 실패를 구분한다. `CURRENT.md`와 `HISTORY.jsonl`에 측정 조건·결과·위험·후속 수정 대상을 추가한다. 로그의 타인 변경을 통째로 stage하지 않는다.
- [ ] **Step 5: 다음 변경 범위 결정.** 재현된 첫 깜빡임 또는 프레임 지연 원인 한 가지에 대해 해당 제품 파일·회귀시험·전후 지표를 명시한 후속 구현 계획을 작성해 검토받는다. 이 측정 계획의 완료를 전체 시각화 목표의 완료로 표시하지 않는다.
