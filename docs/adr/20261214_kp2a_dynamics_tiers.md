# KP-2A 동역학 단계: 한 대는 VDT, 다수 운항은 VDT에서 뽑은 간소화 모델

- 날짜: 2026-12-14
- 상태: 채택
- 관련: `digital_twin/dynamics/catalog.json`(`uses`, `aircraft`), `digital_twin/dynamics/civil.py`(`resolve_flight(..., use=)`),
  `user_application/uam_mission/vdt_route_runner.py`, `user_application/drone_mission/aam_practice_vdt.py`,
  `digital_twin/model_library/packages/vehicles/air/kp2a_tiltrotor_uam/0.1.0/`, `project_support/tools/build_kp2a_fleet_package.py`,
  작업 기록 `data/workspace/logs/runs/20261214-dynamics-tiers/`

## 배경

사용자 요청(2026-12-14): "KP-2A / SKID도 통합해줘, VT에 맞춰서", "그 변화된 키로에 따르는 제어도 확인해보고",
"동역학도 좀 통합?? 해줘, VDT꺼로 쓰게 하면 안되려나???", "다수 비행체 시뮬레이션 쪽에서 버벅임이 발생하거나 그런다면
안되니까, 확인은 우선 해보고, 다수 운항에서는 VDT를 좀 간소화 하거나 ... 필요에 따라 적절히 이용될 수 있도록".

그때까지 KP-2A는 두 가지로 날았다. VehicleTwin과 DroneSim KP-2 비행은 VDT(JSBSim, AeroDT VDT 제어기, 2,192.76 kg, 스팬
10.0 m), 운항(단일, 수동, 하루)과 DroneSim AAM 조종 연습은 공용 C++ 모델 `front_tilt1600`(1,600 kg)이었다.

## 먼저 잰 것 (변경 전)

**VDT 여러 대의 비용** (`measure/vdt_many.jsonl`, `tools/vdt_many.py`). KP-2A, JSBSim `python` 실행기, 0.2 s 단위, 60 s
(이륙과 상승 12 s, 그 뒤 날개 가속). 값은 모든 기체가 함께 낼 수 있는 배속이다.

| 배치 | 1대 | 5대 | 10대 | 20대 | 40대 |
|---|---|---|---|---|---|
| 한 프로세스 | 37.2 | 6.95 | 3.56 | 1.20 | 0.66 |
| 한 프로세스, 스레드 8개 | | 7.37 | 3.73 | 1.72 | 0.70 |
| 여러 프로세스(최대 24개) | | 30.2 | 24.4 | 21.3 | 10.4 |

- 기체 한 대의 비용은 0.2 s당 약 5.4 ms(실시간의 약 37배)로, C++ 전방 틸트 한 대(0.2 s당 1.7 ~ 2.7 ms)의 2 ~ 3배다.
- 스레드는 효과가 없다. JSBSim 계산과 제어기가 파이썬 GIL을 잡는다. 운항 하루는 한 프로세스 안의 스레드 풀로 비행을 나눠 돌린다.
- 여러 프로세스로 나누면 공중 40대에서 10배까지 나오지만 이 값에는 0.2 s마다 모든 기체 상태를 모으는 교환 비용, 운항 엔진,
  도착 예측 예행(같은 조종기를 앞당겨 다시 날림)이 들어 있지 않다. 운항 조종기의 교통 회피, 도착 재배정, 종착 유도도 VDT에는 없다.
- 그래서 한 프로세스 운항에 VDT를 그대로 넣으면 공중 20대에서 1.2배, 40대에서 0.7배가 한계다. 하루의 공중 대수(최대 54 ~ 58대)에서 운항이 멈춘다.

**운항 하루** (`tools/ops_day_speed.py`, 2026-11-23 측정의 1,836편 132대 계획을 12/04 기록에서 되살린 `inputs/day_1836.csv`,
좌석 등급 표는 `inputs/seat_classes.json`으로 고정, 대시보드와 같은 물리 작업자 24개와 빠른 레인 7개, 건물, 지형).

| 공중 대수 | 엔진만 (배속) | 하트비트 ×8 요청 (실제 배속) | 하트비트 시간 중앙값 / 상위 5 % |
|---|---|---|---|
| 0 ~ 9 | 15.2 | 11.8 (×8 유지) | 4 / 37 ms |
| 10 ~ 19 | 11.4 | 10.0 | 19 / 41 ms |
| 20 ~ 29 | 7.4 | 8.0 | 27 / 130 ms |
| 30 ~ 39 | 4.7 | 5.6 | 100 / 241 ms |
| 40 ~ 49 | 4.5 | 3.7 | 47 / 201 ms |
| 50 이상 | 3.8 | 3.1 | 57 / 170 ms |

엔진만 2,400 s 평균 5.03배(재측정 같은 구간 5.71배 대 5.74배). 11/23 기록(공중 40 ~ 46대 약 5배)과 맞는다.

## 결정

1. **쓰임새.** `catalog.json`에 `uses`(single 단일 정밀, manual 수동 조종, fleet 다수 운항 간소화, estimate 계획 추정)와
   기체별 `aircraft` 표를 둔다. 코드는 쓰임새를 말하고 `resolve_flight("aam", 기체, use=...)`가 고른다. `use`가 없으면 전과 같다.
   카탈로그의 모델 이름은 `flight_model_bindings.json`과 대조하고 다르면 거부한다. KP-2A-SKID는 `same_as: kp2a`다.
2. **KP-2A 한 대는 VDT.** VehicleTwin, DroneSim KP-2 비행(전과 같음), DroneSim AAM 조종 연습(KP-2A와 KP-2A-SKID 외형),
   운항 단일 비행이 `vdt_jsbsim` `kp2a_v04`, `VdtSimpleFlight`, 4 ms로 난다. 표시하는 무게와 스팬은 VDT 정의에서 읽는다
   (2,192.76 kg, 10.0 m).
   - AAM 조종 연습: VDT 제어기가 속도, 상승률, 선회율 지령을 그대로 받으므로 스틱으로 바꾸지 않는다(`aam_practice_vdt.py`).
     천이는 쓰지 않는다(무풍 수직 비행 연습).
   - 운항 단일 비행: C++ `flight_runner`와 같은 표준 입출력을 쓰는 `python -m user_application.uam_mission.vdt_route_runner`.
     수직 상승, 기수 정렬, 회전익 가속, 날개 구간과 협조 선회, 측정 감속표(`data/simulation/vehicle_twin/stopping_distances.json`)로
     접근점에서 서는 재천이, 호버 접근, 목적지 데크 착륙. 출발 데크를 떠난 뒤에는 지면을 경로 최저점 아래로 옮기고 착륙 때 목적지
     데크로 옮긴다. 지도에 그려진 항로와 강하선을 그대로 따라간다(2026-12-31부터, `20261231_kp2a_flies_its_way.md`). 감속은 바람을 넣어 시작하고
     날개의 자세를 지킨다(2027-01-01부터, `20270101_single_flight_heights.md`). 엔진 이름은 `vdt-jsbsim-aerodt`, 구동기
     관측은 `vdt_kp2` 1.0.0 신원으로 보낸다(`digital_twin/dynamics/kp2_observation.py`). 배터리는 VDT 전지 모델의 값이다.
3. **KP-2A 다수 운항과 수동 비행은 VDT에서 뽑은 간소화 모델** `kp2a_tiltrotor_uam/0.1.0`(모델 `kp2a_tilt`, 변형 `kp2a_tiltrotor`, KP-2A-SKID도 같은 모델).
   AeroDT 전방 틸트 제어기(`front-tiltrotor-wrench-v3`)와 FastPhysics, 4 ms. 값은 `build_kp2a_fleet_package.py`가 VDT DB에서
   쓰고(`kp2a_vdt_values.hpp`, `manifest.json`, `eta_estimation.json`, `vdt_extraction.json`), 손으로 옮겨 적지 않는다. 시험이
   `--check`로 대조한다.

| 값 | 간소화 모델 | VDT 출처 |
|---|---|---|
| 무게 | 2,192.76 kg | XML `emptywt` |
| 관성 | Ixx 3,056.6, Iyy 4,724.7, Izz 4,395.1, Ixz -1,353.9 kg m2 | JSBSim 질량 행렬(기체축) |
| 날개 | 17.63 m2, 스팬 10.0 m, 반쪽씩 스팬 1/4 위치 | XML |
| 양력 | 기울기 3.24 /rad, 실속 받음각 12°, 최대 양력계수 1.10 | CL 표 최대점을 지나는 직선, -4°부터 최대점까지 최소제곱 |
| 실속 속도 | 42.54 m/s | 위 값과 무게 |
| 항력 | 날개 받음각 항력 + 앞면 항력 면적 0.25 m2 | 1.15 x 실속 ~ 68 m/s 수평비행 항력 맞춤(50 ~ 67 m/s 오차 -7 ~ +6 %) |
| 로터 | 지름 2.288 m, CT 0.6281, CP 0.4695, 최대 1,112.5 rpm, 추력 무게비 1.35 | X57CR18 표(호버 날개각), 전동계 출력 한계(완충) |
| 로터 위치 | 앞뒤 ±2.49 m, 좌우 ±2.25 m | 추진기 위치와 무게중심 |
| 틸트 | 8 °/s, 80 °/s2 | profiles.json |
| 순항, 가속 | 59 m/s, 1.25 m/s2, 선회 횡가속 3.2 m/s2 | profiles.json |
| 천이 | 시작 15.3 m/s, 완전 틸트 53.2 m/s | 실속 속도의 0.36배와 1.25배(Joby 비율), VDT 값 8과 42는 기록만 |

   간소화 두 가지(각각 VDT 값을 `vdt_extraction.json`에 함께 남김):
   - 로터 허브 높이를 무게중심 높이로 둔다(VDT는 1.04 m 위).
   - 승강타와 보조익 능력은 `front_tiltrotor_uam/0.2.0` 값을 쓴다(VDT 값은 승강타 21.7 m3/rad, 보조익 24.2 m3/rad).
   VDT 값 그대로는 AeroDT 전방 틸트 제어기가 천이 중 정상 비행 해를 찾을 때 조종면을 한계까지 쓰고(승강타 +1, 보조익 양쪽 -1),
   조종면 여유(0.85)를 못 넘겨 가속 허용치를 1/256까지 줄이며 틸트를 몇 분씩 붙잡았다. 그동안 한 단계 계산이 3 ~ 8배 비쌌고,
   하루 시험에서 KP-2A 한 대가 교통 회피 해제 뒤 저속 천이에서 고도를 잃고 떨어졌다(`measure/ops_after_v4_engine.json`).
   수동 조종 설정 하나: 집단 피치 변화율 1.0/s(0.2.0은 0.3/s, 아래 제어 확인).
4. **이전 계획.** `vehicle_flight_models.LEGACY_PINS['kp2a'] = ('front_tilt1600',)`: 이전에 저장한 KP-2A 계획은 하루 운항과
   수동 비행에서 기록한 1,600 kg 모델로 계속 난다. 단일 비행은 계획의 고정값을 검증만 하고 VDT로 난다(한 대는 VDT라는 결정 2). `front_tilt1600`은 X-57과 NASA Lift+Cruise의 대체 모델로 남고, 패키지의 대표 외형은 `x_57`로 바꿨다.
5. **운항 레인.** `scenario_pilots.HEAVY_VARIANTS`에 `kp2a_tiltrotor`를 더했다(전방 틸트라 무거운 동역학).
6. **빌드.** 다른 세션이 공유 트리의 `uam_vehicle_runtime.cpp`(비행실 바람 입력)를 고치는 중이어서, 배포본(12/13 15:49)을
   만든 원본(12/13 09:07, 그 세션의 `before/` 사본)으로 되돌린 사본 소스에서 빌드했다(`tools/snapshot_build.py`,
   `project_support/build/aerodt/kp2a_fleet_1214`). 같은 사본으로 빌드한 `front_tiltrotor_operational` 실행기가 배포본과
   바이트 단위로 같은 비행 기록을 낸 것으로 사본이 배포본과 같음을 확인했다.

## 같은 노선, 두 단계 (`compare/table.md`, `tools/fly_plan.py`, `tools/comparison_table.py`)

| 노선 | 도달 (VDT / 간소화) | 비행 시간 s (VDT / 간소화, 차이) | 날개 비행 진입 s (차이) | 최고 속도 m/s (차이) | VDT 배터리 kWh | 운항 에너지 모델 kWh (VDT 궤적 / 간소화 궤적) |
|---|---|---|---|---|---|---|
| 시험 계획 (5.7 km) | 5/5 / 5/5 | 343.1 / 371.2 (+8.2%) | 122.2 / 123.1 (0.9) | 66.4 / 52.8 (-20.5%) | 65.0 | 41.1 / 43.7 |
| VP002 → VP009 | 6/6 / 6/6 | 304.8 / 354.4 (+16.3%) | 109.2 / None (None) | 58.3 / 45.9 (-21.3%) | 59.7 | 36.6 / 41.9 |
| VP016 → VP004 | 19/19 / 19/19 | 702.0 / 918.7 (+30.9%) | 105.6 / 200.8 (95.2) | 70.4 / 52.3 (-25.7%) | 99.7 | 79.2 / 105.8 |
| VP018 → VP015 | 11/11 / 11/11 | 1067.7 / 1270.2 (+19.0%) | 91.2 / 183.6 (92.4) | 70.8 / 68.9 (-2.7%) | 144.5 | 116.0 / 139.2 |
| VP015 → VP011 | 29/29 / 29/29 | 888.9 / 1558.9 (+75.4%) | 98.0 / 285.6 (187.6) | 70.3 / 69.0 (-1.8%) | 98.1 | 95.3 / 177.1 |
| VP011 → VP015 | 29/29 / 29/29 | 1009.6 / 1916.8 (+89.9%) | 103.8 / 110.9 (7.1) | 70.6 / 69.8 (-1.1%) | 130.7 | 112.0 / 221.0 |

- 짧은 노선은 비행 시간 +8 ~ +16 %, 날개 비행 진입 1 s 안팎으로 가깝다.
- 모서리가 많은 노선에서 간소화 모델이 19 ~ 90 % 느리다. 운항 경로 조종사(`route_pilot.cpp`)는 통로 폭(경유점 포획
  반경의 0.8배) 안에서 날개 선회 반경이 모자라면 15 m/s 회전익 선회로 감속하고, KP-2A는 VDT 가속 한계 1.25 m/s2로 다시
  날개 속도까지 올라간다. VDT 실행기는 통로 폭을 쓰지 않고 날개로 모서리를 돈다. 동역학보다 유도의 차이다.
- 에너지: VDT 배터리 사용량은 운항 대표 에너지 모델을 같은 VDT 궤적에 적용한 값보다 18 ~ 39 % 많다(6인승 등급 150 kWh 기준).
  VDT KP-2A의 정지비행은 약 800 kW, 순항은 약 250 kW다.

**허용 오차** (`project_support/tests/validation/test_kp2a_fleet_native.py::test_vdt_and_fleet_tiers_agree_on_the_same_route`,
모서리 하나와 상승, 순항, 하강이 있는 시험 경로): 전체 비행 시간 15 %, 날개 비행 진입 시각 15 s, 날개 비행 최고 속도 5 %.
통로 모서리가 많은 노선의 비행 시간은 유도 차이라 허용 오차로 묶지 않고 표로 남긴다.

## 다수 운항 전후 (`measure/ops_*_engine.json`, `measure/ops_*_heartbeat.json`)

엔진만 (1.0 s 묶음을 쉬지 않고, 2,400 s, 실패 0건 대 0건):

| 운항 시각 (개장 후 s) | 변경 전 (공중 최대) | 변경 전 재측정 | 변경 후 (공중 최대) |
|---|---|---|---|
| 0 ~ 300 | 13.41 (20) | 13.9 (20) | 14.22 (20) |
| 300 ~ 600 | 7.29 (31) | 7.16 (35) | 10.0 (34) |
| 600 ~ 900 | 5.09 (44) | 4.33 (47) | 6.69 (49) |
| 900 ~ 1200 | 4.07 (54) | 4.55 (55) | 5.87 (52) |
| 1200 ~ 1500 | 4.64 (52) | 4.74 (55) | 4.98 (58) |
| 1500 ~ 1800 | 4.15 (53) | 4.47 (58) | 4.18 (58) |
| 1800 ~ 2100 | 3.97 (53) | 3.34 (51) | 3.91 (56) |
| 2100 ~ 2400 | 4.36 (37) | 3.16 (45) | 4.41 (53) |
| 2,400 s 평균 | 5.03 | 4.67 | 5.66 |

하트비트 (실제 시계, ×8 요청, 대시보드와 같은 배속 제한기, 1,800 s):

| 공중 대수 | 변경 전 배속 (하트비트 중앙값 / 상위 5 %) | 변경 후 배속 (하트비트 중앙값 / 상위 5 %) |
|---|---|---|
| 0-9 | 11.81 (4.0 / 36.9 ms) | 11.23 (3.6 / 43.0 ms) |
| 10-19 | 10.04 (19.0 / 40.8 ms) | 10.97 (16.7 / 20.2 ms) |
| 20-29 | 8.02 (27.4 / 130.0 ms) | 9.72 (16.8 / 119.3 ms) |
| 30-39 | 5.6 (100.0 / 241.3 ms) | 8.61 (40.5 / 145.1 ms) |
| 40-49 | 3.73 (47.2 / 200.5 ms) | 6.39 (41.3 / 145.8 ms) |
| 50+ | 3.09 (57.2 / 169.9 ms) | 4.96 (47.9 / 155.0 ms) |
| 1,800 s 평균 | 3.95 | 5.55 |

- 변경 후가 모든 구간에서 같거나 빠르다. KP-2A 한 대의 0.2 s 계산은 1.80 ms로 이전 1,600 kg 모델(1.65 ms)과 비슷하다
  (`measure/pilot_cost_final.json`). 같은 날 다른 세션의 작업이 같은 PC에서 돌았으므로 측정마다 ±15 % 안팎 흔들린다(변경 전 두 번: 5.03, 4.67).
- 중간에 만든 판(VDT 조종면과 로터 높이 그대로)은 하루가 3.54배로 느려졌고, 다른 판은 1,521 s에서 KP-2A 한 대가 떨어졌다
  (`measure/ops_after_engine.json`, `ops_after_v4_engine.json`). 결정 3의 두 간소화는 이 두 결과로 정했다.

## 제어 확인 (2,192.76 kg)

단일 단계(VDT, VehicleTwin과 같은 2,192.76 kg):

- `verify_vehicle_twin_dynamics.py --suite handling --powertrain python`: 60/60 통과(천이, 상승 응답, 서울 경로, 90°와 135° 선회, 바람 6가지, KP-2A와 KP-2C). 기록 `data/workspace/logs/runs/20261213T220122Z-f6037abe/flight_matrix.json`.
- `verify_vehicle_twin_dynamics.py --model kp2a_v04 --powertrain python`(경로 시험): 48/48 통과. 기록 `data/workspace/logs/runs/20261213T222154Z-64a67fcf/flight_matrix.json`.
- 운항 단일 비행 VDT 실행기: 실제 노선 6개 모두 착지(오차 1 ~ 3 mm), 도착 배터리 25 ~ 70 %. 고친 것 둘: 감속 중 하강(위치 에너지로 700 m 지나침)은 수평 유지 뒤 하강으로, 마지막 꺾임 전 감속(2 km 지나쳐 배터리 소진)은 꺾임을 날개로 지난 뒤 감속으로.
- DroneSim AAM 조종 연습: 이륙, 호버, 이동, 착륙(`test_drone_flight.py::test_aam_practice_flies_kp2a_on_its_vdt_single_flight_plant`).
  화면(자기 확인 서버): 연습 목록에 KP2A와 KP2A-SKID가 2,192.76 kg으로 나오고, KP2A 비행 창에 2,192.76 kg과 10.0 m,
  이륙 뒤 지상고 3.0 m 정지비행(작업 기록 `screen_kp2a_practice_vdt.jpg`).

간소화 단계(`kp2a_tilt`):

| 항목 | 결과 | 시험 |
|---|---|---|
| 정지비행 추력 여유 | 최대 추력 / 무게 1.35, 정지비행 추력이 무게와 5 % 안 | `test_kp2a_fleet_native.py::test_the_fleet_model_is_the_vdt_airframe_and_a_heavy_lane_aircraft` |
| 천이, 순항, 하강, 착륙 | 125 s에 날개 비행, 순항 66.9 m/s(계획 대비 5 % 안), 날개 비행 최저 속도가 실속의 0.95배 위, 롤 35°, 피치 25° 안, 착지 1 m 안 | `test_transition_cruise_descent_and_landing_hold_their_limits` |
| 선회 | 순항 고도의 90° 모서리 뒤 착지 1 m 안 | `test_corner_at_cruise_height_still_lands_on_the_point` |
| 옆바람 | 동풍 8 m/s, 북서 8.5 m/s에서 착지 1.5 m 안, 롤 40° 안 | `test_crosswind_flight_still_lands_on_the_point` |
| 하루 운항 | 2대 왕복 미니 하루, 단계 순서 그대로, 실패 0 | `test_a_kp2a_mini_day_flies_out_and_back_on_the_extract` |
| 수동 비행 | 이륙, 고도 유지, 59 m/s 순항, AP, 호버 복귀, 착륙, 전원 차단 | `test_vehicle_model_native.py::test_manual_selected_model_takeoff_hold_cruise_return_and_cutoff[kp2a]` |
| 두 단계 일치 | 날개 비행 진입 0.6 s 차이, 순항 속도 둘 다 계획 대비 5 % 안 | `test_vdt_and_fleet_tiers_agree_on_the_same_route` |

- 수동 복귀에서 찾은 것: 수동 조종 DLL은 복귀 동안 집단 피치를 0으로 두었다가 멈춘 뒤 다시 올린다. 0.2.0의 0.3/s로는
  KP-2A(정지비행 집단 피치 0.74)가 36 m에서 지면까지 가라앉았다(1,600 kg 모델도 같은 원인으로 32 m 가라앉고 회복).
  KP-2A 패키지만 1.0/s로 올렸다(4 m 가라앉음). 공통 수동 코드의 문제는 남는다.
- 도착 추정: `eta_estimation.json`을 VDT 프로파일에서 썼다(가속 1.25 m/s2, 선회 3.2 m/s2, 천이 11.25 s = 90° / 8 °/s).
- 감속 거리표: 단일 비행 VDT 실행기는 VehicleTwin이 잰 `kp2a_v04` 자동 복귀 표를 쓴다(같은 무게). 다수 운항 조종사는 운용 정책의
  감속도(0.7 m/s2)를 그대로 쓴다.
- 에너지 모델은 바꾸지 않았다(아래 남은 것).

## 남은 것

- 운항 수동 비행은 간소화 모델(2,192.76 kg)로 난다. 수동 비행은 스틱 입력, 데크 다각형 접촉, 자동 조종(AP) 유도를 C++ 수동 DLL이
  맡고 있어 VDT로 옮기려면 스틱을 속도 지령으로 바꾸는 어댑터와 데크 접촉이 필요하다.
- AeroDT 전방 틸트 제어기의 천이 정상 비행 해 찾기에 교착 경계가 있다. 익면 하중이 큰 기체(KP-2A 124 kg/m2)에서는 항력 맞춤
  범위만 바꿔도 모서리 많은 노선에서 틸트를 몇 분 붙잡는 쪽으로 넘어갔다. 제어기에서 고칠 일이다.
- 운항 에너지는 좌석 등급 대표 모델이라 기체 무게를 보지 않는다. VDT로 잰 KP-2A 에너지는 같은 비행에서 18 ~ 39 % 많다.
- Multi-Rotor Sim의 "KP2C"(`kp2_mini`, 3.9 kg, 2.4 m, 대표 RC)와 VehicleTwin의 KP-2C(`kp2c_v21`, 11.828 kg, 2.0 m)는 이름이 같고
  값이 다르다. 이름은 두고 Multi-Rotor Sim 쪽 값을 VDT `kp2c_v21`에서 같은 방식(도구로 뽑기)으로 맞추길 제안한다.
