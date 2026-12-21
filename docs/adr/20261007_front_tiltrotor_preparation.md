# 2026-10-07: 전방 두 로터 틸트 연구 구성과 제어 경계

상태: 연구 범위 구현·검증 완료. 검증된 동적 순항은 40 m/s까지다.
기존 모델과 기본 실행 설정은 유지한다. 전체 웹 회귀에 남은 기존 실패는 검증 보고서에 구분한다.

## 기준선

73번의 H2 변경 12개 파일을 적용 전/후 SHA-256으로 확인해 가져왔다.
기준 커밋은 `dddd0f15d4257d158acdc4c0c9f60bd8664bc0b6`이다.
`representative1600_v77/representative_config_v77.hpp`의 SHA-256은
`5e87ca415b3dcb96e823fd30d2f11c8eb574fe21440d2587403eb6812664acce`다.
81번에서 고도·North·East·yaw·천이 4 ms 재현 CSV 5개 모두 원본과 바이트가 같고,
수락 기준과 native CTest 18개를 통과한 다음 새 구성을 구현한다.
외부 원시 자료와 재현 산출물은 Git 제외 작업 영역에 보존한다.

## 정적 기체와 실행 정책

질량·관성·로터·날개는 H2 모델 패키지에서 가져온다. 전방 구성은 별도
`front_tiltrotor_uam/0.1.0` 패키지이며 기존 패키지를 수정하지 않는다.
`Airframe::vtol_front_tiltrotor`는 로터 4개와 틸트 2개를 요구한다.
로터 ID의 연결과 body FRD 장착 위치(+x 전방, +y 우측, +z 아래)를 함께 검증한다.
후방 로터는 틸트 연결이 없고 계속 추력/자세 제어에 사용한다.

동역학 실행은 FastPhysics, 현재 상태 소유는 Runtime, 목표 생성은 Application이다.
제어 정책 선택은 정적 구성으로 명시하며 H2 평균 틸트 제어와 전방 구성의
로터별 기하 제어를 혼용하지 않는다. 이후 다른 기체의 제어는 정책 선택·토폴로지·
패키지·시험을 함께 추가한다. 다른 동역학 엔진은 아직 추가하지 않는다.

## 힘 예측과 배분

전방 구성의 제어기는 힘(N)과 모멘트(Nm) 목표만 생성한다.
`SimpleFlightMixer`가 기체 형식에 따라 기하 기반의 제한된 최소제곱 배분을 선택한다.
각 로터의 실제 회전, 장착 위치, 반작용 토크와 현재 동압의 조종면 효과를 사용한다.
힘 계산은 기존 RotorActuator와 공력 계산을 재사용한다. Runtime은 연결만 조립하고
별도 배분 알고리즘을 갖지 않는다. 요구/예측 wrench, 물리적 잔차, 한계 출력을 기록한다.
관측한 actuator 상태는 조회 값으로 전달하며 현재 상태의 별도 저장소를 만들지 않는다.

기존 H2의 제어와 mixer 경로는 보존한다. 물리 적분→센서→제어→actuator→다음 wrench
순서는 유지한다. 비행 중 상태를 강제 설정해 시험을 통과시키지 않는다.

## 검증 관문

제어 조정보다 먼저 지정된 속도 7개×틸트 7개의 힘/모멘트 평형을 조사한다.
자세 탐색 범위와 평형 허용오차를 결과에 기록한다. 수치 해를 못 찾은 결과를
그 범위 밖까지 물리적으로 불가능하다는 증명으로 확대하지 않는다.
전이 진행은 실제 속도·양력·추력/모멘트 여유와 수직/자세 오차로 제한한다.
부분 틸트는 부분 틸트로 판정하고 완전 천이로 표시하지 않는다.

단일 기체 시험 통과 전 운항 배포/기본 모델 변경은 하지 않는다. 비행 제어,
Physical 관측 전송, Live Twin 추정과 Cesium 표현은 별도 검증 결과를 남긴다.
전체 완료에는 요청된 실제 화면·영상과 임무 증거가 필요하다.

## API와 관측 계약

- `ControllerKind`는 기존 SimpleFlight, H2 네 로터 틸트, 전방 틸트 정책을 명시적으로
  선택한다. Airframe과 정책의 부적합 조합은 runtime 조립 때 거부한다.
  `FrontTiltControlParameters`의 실제 값은 전방 모델 패키지가 공급한다.
  전방 제어기는 H2 제어 클래스에 의존하지 않고 공통 typed goal과 SimpleFlight 설정을 사용한다.
- `BuildWrenchMixerModel`은 모델 ID를 명령 슬롯과 연결하는 조립 함수다.
  rotor 예측은 actuator의 동일한 힘 계산을 사용하고, runtime에 배분 해법을 복제하지 않는다.
  기존 `ControlAxes` 뒤에 선택적 물리 wrench를 추가했다. 전방 모델의 직접 제어는
  이를 요구한다. C++ 구조 변경에 따라 모든 native 구성요소는 함께 다시 빌드한다.
- 기존 pilot ABI 7과 17개 double 상태 배열은 유지한다. 선택적 C 함수
  `aerodt_pilot_actuator_observation_v1(handle)`가 UTF-8 JSON 관측을 반환한다.
  포인터는 같은 handle의 다음 advance까지 유효하고 Python adapter가 즉시 복사한다.
  해당 심볼이 없는 기존 DLL은 계속 동작하며 새 관측은 `None`이다.
- `sensor_packet` v1의 vehicle 센서에 선택적 `actuator_observation` v1을 넣는다.
  package/airframe ID, 물리 시각, rotor ID별 추력(N)·회전속도(rad/s),
  실제 tilt(rad), tilt actuator별 command와 actual(rad), surface actual(rad)를 보낸다.
  통신 adapter에서 형식·유한값·후방 고정·4/2 topology를 검사한다.
- Live Twin의 별도 불변 `ActuatorObservation` 계약은 수신 측정값을 보유한다.
  navigation은 기존 GNSS/AHRS/barometer 추정으로 유지한다. actuator 관측은
  renderer 입력이며 물리 상태를 덮어쓰는 명령이 아니다.
  `RotorObservationPose`는 KP2A의 명명된 전방 나셀과 로터를 해당 실제 각도/회전수에 연결한다.
  후방 정지 애니메이션을 이 모델에 적용하지 않으며, 누락 관측을 평균 틸트로 대체하지 않는다.
- `Physical --pilot-library`와 `--console-workspace`는 명시적인 연구 실행 경계다.
  기존 Desktop Physical 배포는 오래된 10 kg 복제본이므로 교체하지 않고,
  새 연구 실행기가 C:\AeroDT의 동일 소스와 별도 DLL을 사용한다.

## 전이 결정과 확인된 제약

0.04 s마다 실제 기하에서 trim을 구하고 다음 0.25 s의 도달 가능한 틸트를 검사한다.
속도 10~40 m/s 구간을 후보 각도에 연결하되 잔차, 추력 상한 여유 8%, 조종면 사용
85%, 수직속도 오차 0.6 m/s, 자세 오차 0.1 rad 및 날개 양력을 검사한다.
실속 경계 0.02 rad 안쪽의 평형 가지를 선택하며 여유 부족 시 수평 가감속 목표를
줄이고 틸트를 보류한다. 실제 actuator 속도 제한은 별도로 적용한다.
이는 예측 기반의 명령 제한이며 순간적인 포화나 잔차가 사라진다는 보장은 아니다.

전방 90°·40 m/s 왕복 천이, 고도/양방향 속도/yaw 7시험, 45° 부분 틸트와 급복귀를
고정 기준으로 평가했다. 정적 35/49 가능, 단일 비행 완주, 복수 기체 정상/시설 제한 후
착륙, 실제 Physical HTTP→Live Twin 수신 및 Cesium KP2A 화면/영상 증거가 있다.
복수 기체 경로의 최대 틸트는 14° 미만이므로 완전 틸트 복수 운항 검증으로 해석하지 않는다.
수치와 원시 로그는 `project_support/docs/validation/20261007_front_tiltrotor.md`에 기록한다.
