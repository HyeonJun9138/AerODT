# 2026-10-07: 선택 가능한 1,600 kg 기체 구성과 native 제어 보정

## 상태와 범위

연구용 시뮬레이션에서 승인한 선택 구성이다. 기존 `aerodt_airtaxi` 10 kg 모델과 SimpleFlight 기본 경로는 유지한다. 실제 항공기의 안정성, 감항성 또는 모든 운용영역에 대한 검증을 의미하지 않는다.

## 문제와 근거

1,600 kg 대표 기체에서 이전의 무차원 multirotor/fixed-wing 제어값을 시간 비율로 혼합한 구성은 North 5 m/s 명령에 82.64% overshoot를 보였고, 양방향 천이에서 높이 오차가 31.24 m에 이르렀다. 동일 native 실행파일의 재실행은 이전 자료와 바이트가 같았다. 이 구성을 유지한 통합 시험에서는 전진 천이는 수행했지만 접근점 수평 진동이 남아 1,400 s 관측 안에 임무를 마치지 못했다.

단순히 외부 속도 PI 이득을 줄인 이전 후보를 전 운항에 채택하지 않았다. 중량, 실제 로터 틸트, 날개 양력과 관성 및 구동기 모멘트 효율이 제어 명령과 어떻게 연결되는지 확인했다. 예를 들어 55 m/s, 피치 0도에서 이 구성의 날개 양력은 중량의 약 34.6%이며 수평 고정익 비행에는 양의 trim 피치가 필요하다. 기존 수직 속도 오차 0의 목표 피치 0만으로 이 평형을 직접 제공하지는 않는다.

## 결정

1. `UamRuntimeConfig::model_based_tiltrotor_control`은 기본 false로 추가한다. true인 선택 구성에서만 새 물리단위 보정 경로를 쓴다. 기존 SimpleFlight 제어기와 mixer 행렬은 보존한다.
2. 보정 경로는 속도 오차를 제한된 가속도로 바꾸고 같은 정적 기체 모델을 이용하여 roll, pitch와 collective의 힘 평형을 제한 범위 안에서 계산한다. 실제 틸트각과 동압으로 각 control 입력의 모멘트 효율을 구해 관성에 맞춘 자세 명령을 환산한다. 이는 controller의 예측 계산이며 실제 힘과 토크의 생성 책임을 actuator에서 옮기지 않는다.
3. 변하는 trim 자세에 대한 참조 각속도를 body frame으로 변환하여 감쇠항에 반영한다. 참조 각속도는 0.3 rad/s로 제한한다. 적분항은 쓰지 않으며 물리적 명령 제약에 의한 힘 잔차와 실제 포화를 별도 기록한다.
4. 실제 상태는 native runtime/physics만 소유한다. 이전 wrench 적분, 센서, 제어, mixer, 액추에이터와 다음 wrench의 순서를 유지한다. 비행 중 위치, 속도 또는 자세를 목표값으로 강제 설정하지 않는다.
5. 선택 모델은 `digital_twin/model_library/packages/vehicles/air/tiltrotor_uam/representative1600_v77`에 둔다. 기존 `aerodt_airtaxi/0.2.2`의 loader 결과에 정적 설정만 적용하는 C++ header overlay 형식이다. 독립적인 기존 JSONC compiler 입력으로 가장하지 않는다. 공통 헤더와 기반 패키지, native 소스 지문을 함께 관리하고 실제 runtime 설정을 readback한다.
6. 모델 선택은 별도 native pilot target/DLL의 명시적인 선택으로 수행한다. 기존 10 kg 기본 DLL을 덮어쓰거나 환경 기본을 강제로 바꾸지 않는다. C++ 구성 구조가 확장되었으므로 관련 native 라이브러리는 같은 소스판에서 함께 재빌드한다. 외부 pilot C ABI는 바꾸지 않는다.

## 검증과 남은 한계

- 초기 H1 보정은 저속 응답과 통합 단일 임무를 개선했지만 천이 고도 오차 5.211 m가 사전 5 m 기준을 넘어서 미통과로 보존했다. 움직이는 trim 목표의 각속도를 반영한 H2를 별도 시험했다. 기체, 명령과 수락기준은 완화하지 않았다.
- 최종 4 ms native 시험의 5% 정착시간은 고도 8.892 s, North 9.840 s, East 9.828 s, yaw 4.748 s였다. 고도 응답은 원 구성보다 느려졌다. 천이 높이는 149.480~153.196 m이며 전진 및 복귀 상태 선택은 각 1회였다.
- 역방향 속도 및 yaw, 회전된 NED 목표, 다른 속도와 고도의 보류 5사례 및 1/2 ms 세분화 기준을 통과했다. 기존 simulation/runtime 12개와 신규 원인 회귀시험 1개를 실행한다. 실제 배포 소스의 재빌드 결과와 통합 운항 결과는 개발 로그에서 확인한다.
- 역천이에는 rotor 하한 포화 4.784 s와 제한 trim의 힘 잔차가 존재한다. 상한 포화가 없다는 사실을 포화가 전혀 없었다는 뜻으로 쓰지 않는다. 명목 모델과 native ground-truth 피드백을 사용하므로 센서 오차, 공력 불확실성, 난류와 고장에 대한 강건성 검증은 별도 과제이다.
- 로터 계수와 구동기 지연을 비롯한 일부 공개 소형모듈 설정 및 고정 기하가 남아 있다. 이 구성은 정지 추력 여유 등을 맞춘 연구용 대표 모델이지 실제 1,600 kg 항공기의 동정 결과가 아니다.
- 별도 전체 Python 회귀의 기존 실패 2개와 skip 1개를 이번 native 시험의 성공으로 지우지 않는다. 실제 Cesium/Web 실행 증거 없이 전체 운영 검증이 완료됐다고 기록하지 않는다.

## 재현 정보

공통 설정 헤더 SHA-256: `5e87ca415b3dcb96e823fd30d2f11c8eb574fe21440d2587403eb6812664acce`.

외부 v7.7 검증 묶음의 `FINAL_VEHICLE_METRICS.json`, `BASELINE_REPLAY_PARITY.json`, `PRODUCTION_APPLIED_MANIFEST.json`, `production_build/RESULTS.json`과 매 native tick CSV 및 생성 스크립트를 보존한다. 원래 실패 자료, H1 미통과 자료와 최종 후보를 서로 다른 파일명으로 남긴다. 저장소 안의 회귀 진입점은 `aerodt_model_based_control_tests` 및 기존 simulation/runtime test targets이다.
