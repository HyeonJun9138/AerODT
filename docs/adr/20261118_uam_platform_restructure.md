# UAM 플랫폼 개편: 엔진, 모듈, 솔루션, 화면 셸

2026-11-18. 사용자 요청은 하나의 대시보드에 모여 있는 기능을 "기반 엔진 + 용도별 조합"
구조로 정리해, 필요한 부분만 넘겨줄 수 있게 하는 것이다. 박사논문 아키텍처의 블록 이름을
기준 명칭으로 쓴다. 전체 설계와 근거는 개편 결정본
(`data/workspace/documents/20261118_uam_platform_restructure/aerodt_uam_restructure.html`,
로컬 생성물)에 있고, 이 ADR은 저장소에 남길 결정만 적는다.

## 결정

### 세 축

- **계층**: 최상위 7계층과 의존 방향을 그대로 둔다.
- **모듈**: 떼어 줄 수 있는 가장 작은 단위. 논문 블록 하나가 모듈 하나다. 모듈 명세는
  `user_application/solutions/modules/<id>.module.json` 한 곳에 둔다. 서버의 솔루션 가용성
  판정과 납품 도구, 경계 시험이 같은 파일을 읽는다.
- **솔루션**: 엔진과 모듈을 용도에 맞게 조합한 것. `user_application/solutions/<domain>/<id>/solution.json`.
  UAM 솔루션은 `design_analysis`(설계·분석), `flight_test_twin`(비행시험 트윈),
  `operations_twin`(운용 트윈), `learning_lab`(AI 학습) 넷이다. 저장소 규칙에서
  service는 독립 프로세스를 뜻하므로 조합 단위에는 쓰지 않는다.

### 엔진과 역할의 경계

상태가 주어지면 답이 하나로 정해지는 것은 엔진, 운용자마다 다르게 정할 수 있는 것은 역할이다.
FM·VP·PSU·PIC의 판단은 역할 자리(seat)에 앉고, 엔진은 관측을 주고 계획 변경을 받는다.
받은 계획 변경은 Resource Model의 사용 규칙을 통과해야 반영된다. 이번 단계에서는 지금
엔진이 덕 타이핑으로 부르는 역할 메서드를 `digital_twin/contracts/role_seats.py`의
`typing.Protocol`로 선언만 한다. 동작과 호출 순서는 바꾸지 않는다.

### 화면 셸

화면 흐름은 입장 → 홈(솔루션 선택) → 작업공간이다. 홈은 기존 도메인 선택 대화상자를
대체한다. 작업공간의 rail은 기능 이름 일곱 개 대신 고른 솔루션의 단계와 항목을 보인다.
기존 패널과 작업창은 그대로 쓰며, 단계 항목이 기존 작업창을 연다. 없는 기능은
"준비 중" 화면으로 보이고 다른 기능에 연결하지 않는다.

주소 `#/<domain>/<solution>`은 명시적 선택으로 본다. 주소에 솔루션이 있으면 홈을 건너뛰고
그 솔루션으로 들어간다. 브라우저 저장소에 남은 이전 선택으로 자동 진입하지는 않는다.
테마(밝은 것, 어두운 것)는 화면 표현 설정이라 브라우저에 기억한다.

### 디자인 시스템

색과 크기의 출처는 `user_application/web/design_system/tokens.css` 하나다. 의미 토큰을
밝은 것과 어두운 것 두 벌로 둔다. 기존 `--panel-glass`, `--glass-border`는 토큰을 가리키는
별칭으로 남겨 기존 패널이 그대로 동작하게 한다. 규칙은 같은 폴더의 `DESIGN.md`에 있다.
밝은 바탕은 원본 로고, 어두운 바탕은 사용자가 확정한 어두운 바탕용 로고를 쓴다.

### 공개 API

`GET /api/v1/solutions`(schema_version 1)를 추가한다. 읽기 전용이며 솔루션 명세와 모듈
설치 여부로 솔루션별 상태(`ready`, `needs_link`, `not_installed`, `planned`)와 단계별 상태를
돌려준다. 서버 상태나 시뮬레이션을 바꾸지 않는다. 기존 경로는 바꾸지 않는다.

### 납품 묶음

모듈 명세의 `requires`는 그 모듈이 쓰는 다른 모듈(자료 패키지 포함)이다.
`project_support/tools/export_solution.py`는 솔루션이나 모듈 목록에서 출발해 `requires`를 따라가고,
소유 경로와 그 Python import 폐쇄집합을 `data/workspace/exports/<name>`에 복사한 뒤, 소유 모듈을
격리된 인터프리터로 하나씩 import해 `bundle.json`에 결과를 남긴다. C++ 소스는 복사만 하고 빌드하지 않는다.
처음에는 PSU 묶음이 런타임 전체를 끌고 왔다. `arrival_allocation`이 `Phase`와 `Route`를 얻으려고 하루 운항
엔진을 import했기 때문이다. 두 클래스를 Mission Model 모듈(`digital_twin/simulation/mission_phases.py`)로
옮겨(엔진은 같은 이름을 다시 내보낸다) 이 경계를 끊었다. 같은 입력의 운항 지문
(`project_support/tools/scenario_fingerprint.py`)이 옮기기 전후로 같은지로 확인한다.

## 이번에 하지 않는 것

폴더 이름 변경(`simulation` → `simulation_models` 등), `scenario_engine.py` 분할, 역할 코드의
`ai_pnp/role_agents` 이동, 외부 역할 프로토콜, 인증과 `/api/v1` 아래로의 기존 경로 이전,
FPE 갈래, 충실도 설정은 뒤 단계다. 순서는 결정본 9절을 따른다. 동작을 바꾸는 이동은
고정 입력의 궤적·사건 해시를 기준선으로 비교한 뒤에만 한다.

## 홈에서 공개하는 솔루션 (2026-11-18)

홈은 UAM 솔루션을 보여준다. OpsSim은 모드 선택으로 열고, 비행시험 트윈·운용 트윈·AI 학습은
독립 작업 흐름을 공개할 때까지 카드에 준비 중으로 표시한다. 솔루션 명세의 `entry: "planned"`는
필요한 모듈이 설치돼도 해당 솔루션의 진입점은 준비 중임을 뜻한다. `GET /api/v1/solutions`는
이때 `state: "planned"`와 같은 `entry`를 반환한다. 위성 작업공간의 직접 주소는 계속 지원한다.
홈과 OpsSim 모드 선택의 언어(한국어·영어)는 브라우저에 저장한다.
솔루션 선택은 카드로, OpsSim은 솔루션 이름·설명과 작업실 목록으로 표시한다. 각 행에는 명세의
작업실 이름과 용도, 사용 가능 여부를 보여 준다. 선택한 솔루션 카드에서 작업실 목록으로 펼쳐지고,
솔루션 이름 위의 ‘메인 화면’ 버튼이나 Esc를 누르면 원래 카드로 접힌다. 시작 화면에서 선택한
단계는 주소에도 반영해 새로고침으로 다시 열 수 있다.

## VehicleTwin의 첫 모드 (2026-11-19)

VehicleTwin(`flight_test_twin`)도 OpsSim처럼 모드 선택으로 연다(`entry: "modes"`). 첫 모드는
`기체 연결 시험`(`link_test`)이며, 기존 Live Twinning 창 안에 있던 Twinning Test(기기 한 대의 TCP 수신을
격리해서 보는 화면)를 전체 화면 모드로 옮긴 것이다. 수신기와 그 동작(`TwinningTestPanel`)은 그대로 두고
화면 틀만 디자인 시스템으로 새로 그렸다(`domains/uam/live_twinning/link_test_studio.js`). 예전 대화상자
진입도 같은 클래스를 쓰므로 수신기 구현은 하나다.

- (같은 날 고침) 화면 이름은 `동기화 설정`이며 지도는 두지 않는다. 떠나도 수신을 멈추지 않는다.
  `실시간 모니터링`이 같은 수신기를 보기 때문이다. 멈추는 것은 `중지` 버튼과 브라우저 페이지가 사라질 때다.
- 솔루션 카드는 `needs_link`(연결 필요)로 표시하되 열 수 있다. 주소에 모드가 있으면 그 모드로 바로 간다.
- `실시간 모니터링`(`monitor`, 화면 `vehicle_monitor`)은 연결한 기체 한 대를 지형·건물이 있는 지도 위에
  그리고 받은 값을 화면 가장자리의 계기로 보여 준다. 읽기만 한다. 결정은 `20261119_link_test_mavlink_receive.md`에 있다.
  `모델 비교`와 `수신 기록`은 준비 중으로 둔다.
- `twinning` 모듈이 `user_application/web/domains/uam/live_twinning`을 소유한다.

## OperationalTwin의 첫 모드 (2026-11-19)

OperationalTwin(`operations_twin`)도 모드 선택으로 연다. 모드는 `운용 트위닝`(`twinning`, 화면
`operational_twin`) 하나이며 두 화면으로 되어 있다. `연결`은 아키텍처 도식을 있는 것만 남겨 줄인
그림(Physical Domain의 운용 감시 서버, 보내는 세 가지, Digital Twin의 P2D Interface·Twinning Module·
Current State)이고, 블록을 누르면 옆에 그 블록의 내용과 설정이 나온다. `트위닝`은 Twinning Module의
여섯 단계와 Current State, 받은 기체 목록이다. FPE·역할 에이전트·평가·실행은 사용자가 구성을 정할
때까지 넣지 않으며, 명세에서도 있는 모드만 남겼다. 연결의 결정은 `20261119_operational_twin_link.md`에 있다.

## 검증

브라우저 시험과 Python 시험을 변경 전 기준선(실패 이름 포함)과 비교한다. 새 셸은 별도 포트의
서버에서 1280×720과 1920×1080, 밝은 것과 어두운 것으로 실제 화면을 확인한다.
