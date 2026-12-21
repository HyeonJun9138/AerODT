# 스케줄 생성 후 운항 화면 자동 전환 검증

## 원인과 변경

계획 생성 API가 `done`을 반환해도 `DemandPanel.generate()`는 계획만 채택했다. `open_control`은 별도의 「운항 모드로 전환」 버튼에만 연결되어 있었다. 따라서 진행 화면만 1.1초 뒤 사라지고 계획 창이 남았으며, 시나리오가 공유 Twin의 표시 소스를 소유하지 않아 배치 기체도 지도에 게시되지 않았다.

생성된 계획의 적용 응답을 받은 뒤 같은 `openControlPanel()` 경로로 자동 진입한다. `ScenarioControl.open()`의 서버 응답을 기다리고, 성공하면 Simulation 작업 창을 최소화하고 진행 화면을 닫는다. 생성 요약 창도 기존 완료 처리로 닫힌다. 최초 배치 자료의 버티포트 식별자로 실제 기체가 있는 출발지를 찾아 시야를 이동한다. 설정과 계획은 유지한다.

운항 모드 진입과 시간 재생은 구분된다. 기체는 운항 준비 상태에서 이미 표시되며 「재생」으로 출발을 시작한다. 단순 계획 조회/예제 불러오기는 자동 진입하지 않는다. 적용 자료 누락, 연결 실패, 다른 도메인, 단일 비행 충돌은 성공으로 숨기지 않는다. 실패한 전환은 생성된 계획을 유지한 채 재시도할 수 있다. 수동 비행 선택도 같은 계획과 함께 전달한다.

서버 API, 물리/제어, 모델 패키지, 기본 실행 설정은 변경하지 않았다. 실행 중인 8766 서버를 재시작하거나 사용자 비행 탭을 새로고침하지 않았다. 이미 열린 탭의 JavaScript는 교체하지 않았으므로 수정된 흐름은 새로 여는 화면부터 적용된다.

## 자동 시험

```powershell
node --test --test-reporter=tap project_support/tests/web_live/browser/*.test.mjs
project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_scenario_session.py project_support/tests/web_live/test_plan_generation.py -q
ctest --test-dir project_support/build/front_tilt -C Release -R 'uam_mission|uam_flight_runner' --output-on-failure
```

- Node: 2,592개 중 2,583 PASS, 기존 실패 9개. 변경 전 10개 실패명을 비교했으며 신규 실패는 없다. 계획 채택을 잘못 `app.js`에서 찾던 검사를 실제 소유자인 DemandPanel 경로에 맞춰 수정했다.
- 회귀: 적용 완료 전 진입 금지, 완료 후 자동 진입, 전환 실패 후 계획 보존/재시도, 서버 확인 후 시야 이동, 0편 응답에서 이전 계획 재진입 방지, 복제 창의 4/6/8인 수동 선택 전달. 수정 전 새 동작 검사 6개 실패를 보존했다.
- Python: 70 PASS, 기존 Starlette 의존성 경고 1개.
- CTest: UAM mission 및 flight runner 2/2 PASS. C++ 변경은 없다.
- 변경 파일 `git diff --check` 통과.

## 실제 Cesium/Web 확인

격리된 18774 서버에서 저장된 울산 버티포트/항로를 사용했다. 일반 UI로 울산 10곳과 80대를 선택하고 「생성 요청」을 눌렀다. API를 직접 호출해 운항 모드를 여는 대체 절차는 쓰지 않았다.

- 51.0초에 1,141편 생성·네이티브 예측·적용 완료.
- 추가 전환 클릭 없이 `control_open=true`, `twin_holder=day`, 준비 상태의 80대와 Live snapshot의 `source=scenario` 80개 확인.
- DOM: 진행 창 0, 생성 요약 dialog 0, 주 작업 창 hidden, 운항 패널 표시. 카메라는 배치 기체가 있는 울산 출발지로 이동했다.
- 이어 「재생」을 누른 별도 시험에서 542.2초의 시뮬레이션 시간을 실행했다. 24편 시작, 운항 24대, 공중 23대, 주기 56대, 조종기 실패 0. 전 일일 운항이나 도착 완료를 검증한 결과는 아니다.
- 브라우저 콘솔 오류/경고 0. 실제 근접 기체 모델 로딩 및 라벨 표시 확인.
- 1280×720, 1920×1080, 700×720, 540×720에서 가로 넘침 없음. 540px의 기존 도메인 변경 버튼과 운항 패널 상단 겹침은 남아 있으며 이번 변경의 통과 항목으로 표시하지 않는다.
- 운영 서버는 동일 시나리오 `9d3eee8b8683bfc1-f77495`로 계속 재생 중이었다. 마지막 확인 시 72편 시작, 조종기 실패 0. 검증 세션과 사용자 세션은 분리했다.

## 증거와 복귀

원시 결과: `data/workspace/logs/runs/20261007T045536Z-b3986040/`

- `automatic_operation_1280.png`, `automatic_ready_dom.json`: 생성 완료 직후 자동 전환.
- `operation_1920.png`, `operation_700.png`, `operation_540.png`, `responsive.json`: 화면 크기별 확인.
- `ready_*.json`, `flying_*.json`, `paused_*.json`: 서버 상태, 생성 결과, 실제 snapshot.
- `flight_paused_1280.png`, `model_diagnostics.json`, `browser_console.json`: 시험 운항과 렌더링.
- `browser_baseline_comparison.json`, 시험 로그, 재현 보조 코드.

시험 운항의 recorder 결과는 `qa_operation_run/`에 보존한다. 설정 확인은 Simulation 창을 다시 열면 된다. 기체 패키지 선택이나 기본 모델 복귀 방법은 바뀌지 않았다. 이번 UI 변경을 되돌릴 때는 `DemandPanel.generate()`의 자동 `openControlPanel()` 호출과 `app.js`의 완료 후 전환/최소화 부분만 되돌린다. 다른 작업의 수정사항을 포함한 파일 전체를 덮어쓰지 않는다.
