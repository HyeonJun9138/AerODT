# 도메인 소유권과 공유 경계

## 원칙

AeroDT는 최상위 계층 구조를 유지한 채 각 계층 내부에서 UAM, Satellite와 일반 항공기 구현을 구분한다. 도메인을 최상위 폴더로 올리면 통신, 상태, 물리와 응용 책임이 다시 섞이므로 그렇게 하지 않는다. 공유 코드는 `common` 같은 포괄 폴더가 아니라 `kinematics`, `composition`, `visualization`처럼 실제 책임이 드러나는 이름으로 둔다.

## 현재 코드 배치

```text
communication/
  external/
    aircraft/opensky_source.py
    satellite/celestrak_source.py
  web/
    domains/uam/*_routes.py
    live_routes.py, wire_snapshot.py, cesium_routes.py ...

engine/live_twin/
  domains/
    aircraft/       # 일반 항공기 관측 모델과 GRU 예측
    uam/            # UAM 센서 정렬, 융합과 임무 의도 궤적
    satellite/      # 위성 가시성 및 SGP4 표시 궤적
  kinematics/       # UAM과 항공기가 같은 의미로 쓰는 ECEF 운동 계산
  composition/      # 여러 도메인의 읽기 전용 결과를 스냅샷으로 조립

intelligence/prediction/uam/  # UAM 특징, 학습 궤적, 위험 예측, 카메라 탐지

solutions/
  aam/aircraft_design/            # 설계: 형상 설계, 6자유도 모델
  aam/aircraft_analysis/          # 설계: 제어기 튜닝, 검증 비행. 연구실: 가상 풍동, 추력 시험
  aam/flight_simulation/          # 비행 시뮬레이션: 자유 비행, 동시 접속 비행
  aam/integrated_operations/      # 운용, 그리고 지도에서 하는 계획 비행과 비행 기록
  satellite/                      # 궤도 설계, 임무 시뮬레이션과 검증
  cinema/                         # 촬영 및 내보내기
platform/
  server/web_dashboard/domains/   # 서버 기능 조립
  web/                            # 공용 GUI, 언어, 작업 선택
configs/web_dashboard/            # 배포 공용 및 분야별 설정
```

`models`, `engine/runtime`, `data`는 책임 기준 구조를 유지한다. 기체 패키지는 이미 버전 가능한 모델 단위이고, runtime의 World가 현재 상태를 소유하며, data는 과거 기록을 소유한다. 이를 도메인별로 복제하지 않는다.

UAM 경로 예측은 [추론 구현 검증 규칙](../adr/20261221_canonical_python_paths.md)을 따른다.

## 공유 여부 판단

다음 조건을 모두 만족할 때만 공유 위치에 둔다.

1. 두 도메인이 같은 단위, 좌표계와 의미로 사용한다.
2. 특정 도메인의 단계, 공급자 이름, UI 용어가 없다.
3. 한 도메인을 선택하지 않아도 안전하게 import하고 생성할 수 있다.
4. 공유를 위해 현재 상태나 설정 사본을 새로 만들지 않는다.

조건을 만족하지 않으면 해당 도메인이 소유한다. 여러 도메인을 연결해야 하는 코드는 공유 알고리즘이 아니라 composition root로 분류한다.

## 가져오기 규칙

실제 구현 모듈에서 직접 가져온다. 공용 폴더에 기존 이름을 위한 복사본이나 재수출 파일을 두지 않는다.
서버와 납품본의 소스 루트는 [저장소 구조](layout.md)를 따른다.

## Satellite 확장 순서

위성 도메인의 실시간 표시는 수집, 표시 궤도와 GUI workspace까지다. 위성 임무계획이나 우주 동역학을 추가할 때는 계약과 검증 기준을 먼저 정의하고, 그 기능이 생기는 계층 안에 최소 폴더를 만든다. UAM 임무계획, 예측, 설정을 이름만 바꾸어 재사용하지 않는다.

2026-11-19에 SDC 디지털 트윈 검증환경이 이 순서로 들어왔다([ADR](../adr/20261119_sdc_verification_twin.md)). 실제 운용의 World와 별개인 격리된 검증 실행이다.

```text
engine/contracts/sdc.py             # 다른 팀의 모델 다섯과 운용 기능이 앉는 자리
solutions/satellite/mission_simulation/              # 궤도 기하, 기준 모사 모델, 운용 기능, 실행 구성, 검증, 궤도 설계 분석
solutions/satellite/verification/runtime/run.py           # 한 번의 검증 실행: 그 실행의 현재 상태의 유일한 소유자
communication/sdc_link.py                 # 실행 대상(EM, 검증용 PC)과의 회선, 운용 연동 규격 v1
communication/web/domains/satellite/      # /api/sdc
platform/server/web_dashboard/sdc_session.py   # 조립과 진행(배속, 실시간)
solutions/satellite/verification/ui/sdc/          # 궤도 설계, 운용, 동기화 설정 화면과 연동 자료
```
