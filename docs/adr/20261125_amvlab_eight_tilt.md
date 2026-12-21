# 기체 형상별 동역학 — AMVLab 8로터 틸트와 형상 계열 바인딩

- 날짜: 2026-11-25
- 상태: 채택
- 관련: `20261119_joby_six_tilt.md`, `digital_twin/model_library/packages/vehicles/air/flight_model_bindings.json`

## 배경

사용자 요청(2026-11-25): Joby에도 형상에 맞는 동역학과 제어를 연결하고(전부 틸트인지 확인), 각 비행체에 알맞은 동역학이
실제 운용에서 작동하게 할 것.

확인 결과 Joby S4는 2026-11-19부터 6로터 전부 틸트(`joby_tiltrotor_uam/0.1.0`, `vtol-joby-tiltrotor`)로 운용에 연결돼 있었다.
하루 운용의 네 좌석 등급 중 8인승 AMVLab만 로터 8개가 모두 틸트하는 형상인데 공용 쿼드 틸트(1,600 kg)로 날았다.
단일 비행에서 고를 수 있는 X-57과 NASA 개념기 9종도 모두 공용 쿼드 틸트였다.

## 결정

1. 새 골격 `vtol-octo-tiltrotor`(로터 8, 틸트 8, 날개 있음). Joby처럼 힘·모멘트 배분(`WrenchMixer`)과 형상 인지 틸트 제어기를
   쓴다(`ControllerKind::octo_tiltrotor`). 여덟 힌지는 모두 같은 방향으로 앞으로 젖힌다(Joby의 뒤 둘은 반대 방향).
   `TiltsEveryRotor()`가 "모든 로터가 틸트"를 한 곳에서 판정한다.
2. 새 패키지 `amvlab_tiltrotor_uam/0.1.0`(3,200 kg, 로터 직경 3 m, 정지비행 로터당 하중 3.9 kN — Joby와 같은 원판 하중).
   로터 위치는 화면 모델의 힌지(`EVTOL_hinge_1..8`)에서 쟀다(앞·뒤 ±2.89 m, 좌우 ±2.59·±6.34 m). 날개 공력중심은 시위
   1/4 지점(무게중심 0.15 m 앞)이며, 8인승 운항 속도 40 m/s에서 완전 틸트·날개 순항이 되도록 완전 틸트 속도 37 m/s,
   날개 35 m²로 맞췄다. 관성·공력 계수·구동기 한계는 시뮬레이션 추정값이다.
3. 형상 계열 바인딩: 자기 패키지가 없는 기체는 가장 가까운 검증된 계열에 묶는다.

| 계열 | 기체 |
|---|---|
| 쿼드 틸트 (`quad_tilt1600`) | AirTaxi, NASA Tiltwing |
| 전방 틸트 + 고정 양력 (`front_tilt1600`) | KP-2A, X-57(가상 VTOL: 틸트 2 + 양력 프로펠러), NASA Lift+Cruise(양력 로터는 순항에서 정지, 별도 추진) |
| 6로터 전부 틸트 (`joby_tilt6`) | Joby S4, NASA Multi-tiltrotor, NASA Tiltduct 2종 |
| 8로터 전부 틸트 (`amvlab_tilt8`) | AMVLab(8인승) |

4. 예전에 공용 쿼드를 저장한 계획은 그 모델로 계속 난다(`vehicle_flight_models.LEGACY_PINS`).
5. 운용 레인: AMVLab은 무거운 동역학(`HEAVY_VARIANTS`)으로 성능 코어 레인을 쓴다.

## 하지 않은 것

- 날개 없는 회전익(NASA 쿼드로터 2종, Side-by-Side, QSMR)은 공용 쿼드 틸트에 남는다. UAM 규모의 회전익 계열이 없다:
  SimpleFlight 다중로터 이득은 원래 10 kg 모형용이고, 1,600 kg 쿼드는 모델 기반 틸트 제어기로 난다. 별도 골격·제어 검증이 필요하다.
- NASA Lift+Cruise의 푸셔 추진은 `vtol-quad-pusher` 골격이 있으나 UAM 규모 패키지·검증이 없어 전방 틸트 계열로 근사했다.
- 기존 기체(AirTaxi·KP-2A·Joby)의 배포 실행 파일은 다시 빌드·배포하지 않았다(새 AMVLab 변형 셋만 더했다).

## 확인

`project_support/tests/validation/test_vehicle_model_native.py`(AMVLab 미션·수동·단일 비행·일괄/증분 포함),
`test_seat_class_dynamics_native.py`(8인승·2인승 왕복 미니 하루), 네이티브 `aerodt_front_tiltrotor_tests`(8로터 형상·정지비행 균형).
