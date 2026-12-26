# AerODT 작업 규칙

이 파일은 사람용 소개 문서가 아니라, 이 저장소를 수정하는 AI와 자동화 도구가 **작업을 시작하기 전에 반드시 읽어야 하는 규칙**이다. 하위 폴더에 더 구체적인 `AGENTS.md`가 있으면 그 규칙을 함께 적용한다.

## 1. 현재 목표

- 첫 번째 동작 기준선은 **FastPhysics + SimpleFlight 기반 쿼드 틸트로터 UAM**이다.
- 시각화 기준선은 CesiumJS 기반 웹 대시보드이며 Unreal 호스트는 배포 범위에 넣지 않는다.
- PX4, ROS, MAVLink, JSBSim, KFDS, 해양 및 우주 동역학은 현재 빌드 범위에 넣지 않는다.
  예외는 하나다. VehicleTwin 기체 연결 시험의 격리된 수신기는 MAVLink를 받기만 한다(2026-11-19 사용자 요청,
  `docs/adr/20261119_link_test_mavlink_receive.md`). World, 비행 제어, MAVLink 송신에는 쓰지 않는다.
  예외가 하나 더 있다. 위성 도메인의 SDC 디지털 트윈 검증환경은 설계 수준의 궤도(원 궤도, J2 승교점 이동)만
  계산한다(2026-11-19 사용자 요청, `docs/adr/20261119_sdc_verification_twin.md`). 정밀 궤도 결정,
  자세 동역학, 추진은 넣지 않는다.
  2026-12-21 사용자 요청으로 MUMT 전용 자료를 저장소 밖에 분리했다. 아래 MUMT 관련 ADR, 작업 규칙,
  개발 기록의 경로는 모두 외부 보관본의 `source/` 기준이다. 분리 내역은 `docs/adr/20261221_solution_picker.md`에 있다.
  MUMT 도메인은 DSS_KU(LAH 유무인 협업)의 임무 계획 입력과 SIM 임무 수행만 옮긴다(2026-11-19 사용자 요청,
  `docs/adr/20261119_mumt_domain.md`). nFusion과 공유 폴더 조정은 쓰지 않고, 계획기, 감시, 의사결정
  프로세스는 넣지 않는다.
  MUMT의 FighterSim(`mumt_air`, `air_teaming`)은 시연 화면 범위로만 다룬다(2026-11-20 사용자 요청,
  `docs/adr/20261120_mumt_air_teaming.md`). 범위 규칙은
  `engine/simulation/mumt_air/AGENTS.md`에 있으며, FighterSim 파일을 어느 폴더에서든 고치기 전에 반드시 읽는다.
  MUMT 도메인은 2026-11-23부터 작업하지 않는다(사용자 요청). 사용자가 다시 요청하기 전에는 이 도메인 파일을
  고치지 않고, 다른 도메인 작업에서 필요 없이 읽지 않는다. 개발 기록은
  `data/development_log/archive/CURRENT_mumt_until_20261123.md`로 옮겼다.
- UAM VehicleTwin의 VDT 모드는 KP-2A, KP-2C 한 대의 제어기 설계, 비행 검증에 한해 JSBSim 또는
  로컬 KFDS 바인딩을 사용한다. 모델 구성 후 비행실에 들어간다(2026-11-27 사용자 요청,
  `docs/adr/20261127_vehicle_twin_vdt_configuration.md`).
- 새 기능보다 재현 가능한 이륙, 천이, 고정익 순항, 멀티로터 복귀, 수직 착륙을 우선한다.
- 2026-11-18부터 플랫폼은 "엔진 + 모듈 + 솔루션" 구조로 개편 중이다. 엔진(시뮬레이션 모델,
  모델 구성, 런타임, 기록)을 기반으로 두고, 용도별 솔루션(설계, 분석, 비행시험 트윈, 운용 트윈,
  AI 학습)이 필요한 모듈만 조합한다. 결정과 순서는
  `docs/adr/20261118_uam_platform_restructure.md`를 따른다.
- 2026-12-24부터 계산은 C++, 서버와 계정과 외부 연결과 학습은 Python이다. 새 계산은 C++로 쓴다. 놓는 자리, 빌드,
  Python과 같은 답을 내는 산술, 비교 방법은 `docs/architecture/native_calculations.md`를 따른다
  (`docs/adr/20261224_native_calculations.md`).

## 2. 작업 시작 전 읽기 순서

1. 이 파일
2. `data/development_log/CURRENT.md` (개발하는 컴퓨터에만 있다. 없으면 건너뛴다. 2026-10-06 이전 기록은 `archive/`에 있다)
3. `docs/architecture/BOUNDARIES.md`
4. `docs/adr/20261118_uam_platform_restructure.md`
5. 계산을 고친다면 `docs/architecture/native_calculations.md`
6. 변경 대상과 가장 가까운 테스트
7. `CONTRIBUTING.md`의 브랜치, 재사용, 검증 및 병합 규칙

팀원이 작업할 때는 최신 `origin/main`에서 작업별 브랜치를 만든다. Codex가 생성하는 브랜치는
`codex/<종류>/<영역>/<짧은-설명>`을 쓴다. 진행 중인 다른 사람의 변경이 있으면 별도 작업 폴더를 사용한다.
저장소 소유자가 `main` 반영을 담당한다. 소유자 계정으로 실행 중이어도 명시적인 요청 없이 병합하거나 배포하지 않는다.

ProjectAirSim 원본 비교가 필요하면 ADR에 기록된 기준 커밋을 별도로 받아 읽는다.
외부 연구 코드와 대용량 원본 자료는 저장소에 vendoring하지 않는다.

## 3. 최상위 계층과 책임

- `foundation`: 수학, 단위, 시간, 좌표계, 구성, 진단 계약
- `engine`: 시뮬레이션 계약, 물리, 제어, 실행 생명주기
- `solutions`: AAM, Satellite, Cinema의 전용 기능과 실행 명세
- `models`: 기체, 위성, 센서, 시설의 모델 정의와 시각 자산
- `intelligence`: 학습, 추론, 예측의 재사용 구현
- `visualization`: Cesium, 브라우저 시각화, 공용 장면 자산
- `communication`: 프로세스 및 기술 경계를 넘는 통신 어댑터와 외부 프로토콜
- `platform`: 서버, 웹 셸, 공용 GUI와 모듈 명세
- `data`: 실행 기록, 재생, manifest, 로그 파일 저장
- `configs`: 배포 및 운용 구성
- `tests`, `docs`, `tools`: 저장소 전체 시험, 문서, 개발 및 배포 도구
- `third_party`: 저장소에 넣은 바깥 코드. Python과 C++를 잇는 pybind11 하나다

계층 폴더 안의 `include/`, `src/`, `bindings/`가 C++ 계산이고, 이름이 같은 Python 파일은 그 이름을 넘겨주기만 한다.

빌드, 가상환경, 실행 로그와 생성 자료는 `data/workspace/` 아래에 둔다.
Python 소스 루트, Windows 실행 경로 및 브라우저 주소 정책은 `docs/architecture/layout.md`를 따른다.

계층과 별개로 두 축을 더 쓴다.

- **모듈**: 떼어 줄 수 있는 가장 작은 단위이며 논문 아키텍처의 블록 하나에 해당한다.
  명세는 `platform/modules/<id>.module.json` 한 곳에만 둔다. 명세의
  `must_not_import`는 `tests/integration/test_module_boundaries.py`가 검사한다.
  `requires`는 그 모듈이 쓰는 다른 모듈이며, 납품 묶음은 `tools/export_solution.py`로 만든다.
  새 파일을 만들면 어느 모듈의 소유인지 명세에 적는다.
- **솔루션**: 엔진과 모듈을 용도에 맞게 조합한 것이다. 명세는
  `solutions/<group>/profiles/<id>/solution.json`에 둔다. 명세 안의 `domain`과 `solution`은 기존 링크와 기록이 쓰는 식별자다. 독립 프로세스가 아니므로
  service라고 부르지 않는다.
- 역할(FM, VP, PSU, PIC)의 판단은 엔진의 일부가 아니다. 엔진이 역할에 기대하는 메서드는
  `engine/contracts/role_seats.py`의 Protocol로 선언한다. 새 역할 메서드를 엔진에서 부를
  때는 먼저 이 Protocol에 더한다.

## 4. 의존성 규칙

허용되는 기본 방향은 다음과 같다.

```text
foundation
  <- engine/contracts
  <- models
  <- engine/simulation
  <- engine/runtime

platform/server -> solutions, communication, data, engine, models
solutions       -> communication, data, engine, models, intelligence, visualization
communication    -> foundation 또는 버전이 명시된 wire schema
data             -> foundation 및 engine/contracts
visualization    -> engine/contracts
```

다음 의존성은 만들지 않는다.

- FastPhysics에서 renderer, NNG 또는 파일 로거 직접 호출
- SimpleFlight에서 recorder 직접 호출
- runtime에서 구체적인 NNG 또는 renderer 형식 사용
- data에서 runtime 내부 객체 소유 또는 수정
- model_library에서 simulation 실행 객체 생성
- 시각화 코드에서 FastPhysics 내부 구현 헤더 사용

내부 흐름은 타입이 지정된 C++ 호출 또는 작은 계약을 사용한다. 현재 버전에 내부 EventBus, CommandBus, QueryBus, Gateway를 추가하지 않는다. 외부 통신만 RPC와 topic 의미를 가진다.

## 5. 상태 소유권

- 현재 상태의 유일한 소유자는 `engine/runtime`의 World 및 entity이다.
- UAM 임무 단계와 goal 생성은 `solutions/aam/integrated_operations/mission`이 맡고 runtime
  상태를 복제하거나 직접 수정하지 않는다.
- 외부 공개와 기록에는 불변 `StateSnapshot`을 사용한다.
- 과거 상태는 `data`가 소유한다.
- 미래 상태의 예측은 `intelligence`가 계산한다.
- 같은 현재 상태를 별도의 StateStore, RuntimeBuffer, TopicCache에 중복 저장하지 않는다.

## 6. FastPhysics 이산 실행 순서

구조 변경 중 아래 순서를 임의로 바꾸면 기존 궤적이 달라지므로 반드시 회귀시험을 먼저 추가한다.

```text
SimulationClock advance
-> 이전 스텝 wrench로 FastPhysics 적분
-> 환경 갱신
-> 센서 갱신
-> SimpleFlight 제어 계산
-> actuator 갱신
-> 다음 스텝에 사용할 wrench 생성
-> StateSnapshot 방출
```

## 7. 명명 규칙

- 폴더와 파일: `lower_snake_case`
- C++ 타입: `PascalCase`
- C++ namespace: `aerodt::<layer>::<module>`. include 경로도 이와 같다
- 계산 하나의 파일 이름: Python 파일, 헤더, 소스, 바인딩, 비교 입력(`tests/native_parity/cases`)이 모두 같은 이름
- 실제 CMake target: `aerodt_<module>`
- CMake alias: `AeroDT::<Module>`
- Layer는 최상위에만 사용하며 폴더 이름에 `_layer`를 붙이지 않는다.
- 독립 기능은 Module이지만 폴더 이름에 `_module`을 붙이지 않는다.
- Model은 정적 물리 정의와 파라미터, Engine은 능동 계산 객체, Runtime은 생명주기와 현재 상태, Adapter는 기술 경계, Protocol은 외부 wire schema, Contract는 내부 typed API에만 사용한다.
- `core`, `common`, `utils`, `manager`, `backend`, `gateway`, `interface` 같은 모호한 이름을 새로 만들지 않는다.
- 독립 프로세스가 아닌 코드에 `service`라는 이름을 쓰지 않는다.

## 8. 모델과 구성

- 기체의 질량, 관성, 공력, actuator, sensor, 제어기 파라미터는 `models/packages` 아래 하나의 버전 가능한 model package로 둔다.
- 배포 주소, 로그 수준, 실행 모드 등은 `configs`에 둔다.
- 같은 기체 파라미터를 `configs/vehicles`에 복제하지 않는다.
- 현재 SimpleFlight mixer가 control allocation의 단일 구현이다. 골격(airframe)별 행렬은 `engine/simulation/src/control/simple_flight` 안에 두고 `SimpleFlightMixer`가 고른다. 별도 ControlAllocation 폴더를 만들지 않는다.
- 기체 골격은 `simple_flight/airframe.hpp`의 `Airframe` 목록이 유일한 출처이며, 패키지 manifest의 `airframe`과 model의 `airframe-setup`은 같아야 한다. 새 골격은 열거형, topology, 믹서 행렬, 패키지 예제, 시험을 함께 더한다.
- rotor/tilt/control-surface 힘 계산은 actuator 영역의 책임이고 FastPhysics는 합성 wrench와 강체 운동을 계산한다.

## 9. Legacy 정책

- ProjectAirSim 기준 커밋은 `097429f56fee32b0edfe508820bf2323ee7f2cb2`이며
  로컬 복제본은 저장소에 포함하지 않는다.
- 버그 비교가 필요할 때만 별도 checkout을 사용하며 직접 기능 개발을 계속하지 않는다.
- 불가피한 호환 패치는 먼저 ADR에 이유를 기록하고 최소 범위로 적용한다.
- 새 AeroDT 코드가 legacy 내부 경로에 퍼지지 않게 모든 접근을 `communication`의 호환 adapter에 가둔다.

## 10. 로깅과 완료 기록

- 사용자 실행 로그는 `data`의 logger를 통해
  `data/workspace/logs/runs/<run-id>`에 기록한다.
- 소스에는 암호, 토큰, 개인 경로, 대용량 런타임 로그를 커밋하지 않는다.
- 의미 있는 작업을 마칠 때마다 `data/development_log/CURRENT.md`를 갱신하고 `HISTORY.jsonl`에 한 줄을 추가한다.
- 개발 로그에는 변경 내용, 검증 명령, 결과, 남은 위험을 적는다. 검증하지 않은 내용을 성공으로 기록하지 않는다.
- 완료 판단은 `tests/validation`의 UAM 임무 검증과 실제 Cesium/Web
  실행 증거를 모두 요구한다.

### 사용자에게 보이는 업데이트 기록

- 프로그램, 모델, 배포 설정을 수정할 때마다 작업 완료 전에
  `configs/simulation_host/updates.json` 끝에 한 작업당 한 항목을 추가한다.
  `ko`와 `en`은 같은 내용을 같은 순서로 담은 문장 배열이다. 사용자에게 달라진 점을 언어별로
  1~6줄, 줄마다 160자 이내로 적는다. 기존 항목을 덮어쓰거나 버전 번호를 직접 입력하지 않는다.
- 공개 내역에 계정, 내부 경로, 접속 정보, 개발 로그, 보안상 민감한 내용은 적지 않는다.
  공개하기 적합하지 않은 내용은 사용자에게 필요한 수준으로 요약한다.
- `tests/web_live/test_server_restart.py`로 내역 형식과 자동 증가를 확인한다.
  서버가 시작될 때 새 항목별로 패치 번호를 배정한다. 내역을 빠뜨린 빌드도 변경 분야를 자동 기록한다.
  문서, 시험만 수정할 때는 제품 업데이트를 추가하지 않는다. 버전 갱신을 위해 운영 서버를 임의로 재시작하지 않는다.

## 11. 변경 원칙

- 구조만 바꾸는 변경과 동작을 바꾸는 변경을 한 단계에서 섞지 않는다.
- 동작을 보존하는 가장 작은 단위로 옮기고 매 단계 테스트한다.
- 계산을 고치면 `tests/native_parity`로 앞의 버전과 비교한다. 동작을 바꾸지 않는 정리는 다른 결과가 0건이어야 하고,
  동작을 바꾸는 수정은 달라진 것이 뜻한 것뿐이어야 한다.
- 사용되지 않는 코드는 새 구조로 복사하지 않는다. 필요할 때 legacy에서 근거와 테스트를 확인한 뒤 이식한다.
- 빈 미래 폴더를 대량 생성하지 않는다. 향후 영역은 책임과 진입 조건을 적은 문서 하나로만 유지한다.
- public API, wire schema, model package format 변경은 `docs/adr`에
  기록한다.
