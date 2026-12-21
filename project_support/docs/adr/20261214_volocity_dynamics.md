# 볼로콥터 VoloCity를 Python 멀티로터 동역학과 AeroDT 제어기로 날린다 (2026-12-14)

## 배경

사용자 요청(2026-12-14): AAM 기체에 Volocopter VoloCity를 더해 3D 모델, 애니메이션, DB, 제어기까지 시뮬레이터에 연결할 것. 일은 갈래로 나눴고 이 기록은 DB, 동역학, 제어기 갈래다(3D 갈래는 `20261214_volocity_airframe.md`).

- 이 PC에는 C++ 컴파일러가 없다. 네이티브 비행 모델(`simple_flight/airframe.cpp`의 고정 기체 목록, `drone_runtime.cpp`)에 새 기체를 넣을 수 없다.
- 같은 사정에서 VDT 신규 플랜트는 Python 동역학과 AeroDT 제어기로 붙였다(`20261209_dynamics_home_and_vdt_delivery.md`). 같은 길로 간다.
- 수치의 기준은 공용 스펙 `data/workspace/logs/runs/20261214-volocity/volocity_spec.json` 하나다. 로터 배치는 3D 갈래가 사진에서 정해 스펙에 적었다.

## 결정

1. **새 엔진 `multirotor_python`**(`digital_twin/dynamics/multirotor/`). 공통 플랜트 규약을 따르는 6자유도 강체, RK4 10 ms.
   - 로터 18개를 numpy로 한 번에 계산한다. 한 프로세스에서 실시간의 20~30배다.
   - `catalog.json`에 엔진, 제어기 `aerodt_multirotor`, 기체 `aam.volocity`로 올렸다. `dynamics.plant("multirotor_python", "volocity")`로 만든다.
2. **로터 유입은 축 방향 성분이다.** 고정 피치 블레이드 요소와 축 방향 운동량을 닫힌 꼴로 푼다.
   - 디스크를 스치는 흐름은 블레이드 동압과 형상 동력에만 넣었다. 25 m/s에서 같은 회전수의 추력이 12 % 는다.
   - VDT 플랜트처럼 대기속도 전체를 유입으로 넣어 추력을 잃는 일은 없다.
   - 전이 양력은 뺐다. 18개 배열에서는 뒤 로터가 앞 로터의 후류를 받는다. 빼면 전력이 많게 나오는 쪽이다.
3. **최대 추력 여유는 한 로터 고장으로 정했다.**
   - 1,000 kg에서 18가지 단일 고장을 힘 배분으로 풀었다. 가장 바쁜 로터가 평소 몫의 1.27배(720 N)를 낸다.
   - 그 로터에 15 %를 남겨 로터당 852 N으로 했다. 추력 대 무게는 900 kg에서 1.74, 1,000 kg에서 1.56이다.
   - 호버 회전수는 저소음 설계를 보고 팁 속도 105 m/s(872 rpm)로 잡았다.
4. **관성은 질량 분해로 추정했다.** 객실, 배터리, 림, 팔, 모터, 로터, 탑승자 15항목이다. 빈 무게 700 kg에서 다른 항목을 뺀 나머지가 배터리다.
5. **제어기는 AeroDT 구조를 따른다**(`simulation/control/simple_flight/multirotor_controller.py`).
   - 속도 P 루프로 가속도를 정하고, 질량과 모델 항력으로 힘을 정한다.
   - 자세는 SimpleFlight의 TrackAttitude 법칙이다(토크 = I α + ω × Iω). `VdtSimpleFlight`(C++)를 넣어도 같은 비행이다(상태 차 6e-9).
   - 할당은 18개 로터 한계 안의 가중 최소제곱이다(능동 집합, `wls_allocation.py`).
   - C++ `aerodt_vdt_allocate`는 구동기 7개 고정이라 쓰지 않았다. KP-2 제어기(`vdt_controller.py`)는 고치지 않았다.
   - 요는 로터 반토크로만 낸다. 요 행은 로터의 토크 대 추력 비로 정규화한다. 그렇지 않으면 가능한 요 요청이 균등 분배 선호에 밀려 74 %만 나왔다.
   - 모델 항력 모멘트(작용점이 무게중심 위)와 지령 선회의 각가속도는 앞먹임한다.
6. **고장 로터.** 모터 제어기가 0.1 s 뒤 알린다. 그 로터는 한계 0으로 배분에서 빠진다. 아직 도는 고장 로터의 추력은 측정 회전수로 계산해 요청에서 뺀다.
   - 이 처리가 없으면 자세가 2.9° 흔들리고 고도가 5 cm 솟았다. 있으면 0.7°다.
   - 고장 주입은 두 가지다. `set_failed_rotors(rotors)`는 모터 정지다(로터는 스스로 감속). `seized=True`는 즉시 정지다(베어링 고착, 블레이드 손실. 각운동량이 기체로 넘어감).
7. **런타임은 DroneSim의 `DroneRuntime` 꼴이다**(`MultirotorRuntime`).
   - 조종 층은 네이티브 `ShapeVelocity`를 옮겼다. 응답 기울기, 정지점 유지, 고도 유지가 같다.
   - 스키드 위에서 상승 지령이 없으면 로터를 멈춘다. 다음 상승 지령까지 멈춘 채 둔다(착지 튕김으로 다시 뜨지 않게).
   - 관측에는 로터 18개 회전수(스펙 순서), 배터리, 로터별 추력과 전력이 있다.
   - DroneSim 비행 층(`DroneFlight`)이 고치지 않고 이륙, 이동, 착륙한다.
8. **제어기는 바람을 추정값으로 쓴다**(시정수 2 s). 실제 바람을 바로 알면 9 m/s 돌풍도 전혀 흔들지 못한다.

## 결과 (900 kg)

| 항목 | 값 |
|---|---|
| 호버 | 113.5 kW, 872 rpm, 추력 합 = 무게 × 1.042(하향력 4 %) |
| 순항 25 m/s | 127.8 kW, 기수 숙임 5.7°, 속도 오차 0.00 m/s |
| 최대 27.8 / 30.6 m/s | 136.6 / 148.4 kW(모터 18개 최대 245 kW) |
| 에너지 항속(예비 10분, 최소 잔량 10 %) | 28.9 km, 1,000 kg에서 22.8 km, 예비 없이 43.9 km |
| 9 m/s 돌풍(호버) | 수평 0.4 m 이내, 기울기 2° 이내, 고도 0.14 m 이내 |
| 모터 정지 1개 | 자세 0.7°, 고도 4 cm, 요 0.1° |
| 즉시 정지 1개 | 자세 3.4°, 고도 23 cm(순항, 앞쪽 바깥 로터). 1,000 kg 순항에서 5.1°, 50 cm, 로터 6개 잠시 한계 |
| 계단 응답 | 속도 10 m/s 초과 1.3 %, 상승 2.5 m/s 초과 없음, 기수 90° 초과 0.7° |

그래프와 수치: `data/workspace/logs/runs/20261214-volocity/dynamics/`.

## 공용 스펙의 배터리

- **배터리 75 kWh는 그대로 둔다**(같은 날 결정, 스펙 `note`에 기록). 예비를 둔 항속이 900 kg 28.9 km, 1,000 kg 22.8 km로 공개 범위 안이기 때문이다. 아래는 그때 본 근거다.
- 제3자 수치를 그대로 썼다. 질량 분해에서 배터리에 남는 221 kg이면 팩 기준 339 Wh/kg다. 당시 팩(180~250 Wh/kg)으로는 40~55 kWh가 맞는다. 다른 제3자 수치는 14.4, 35, 48 kWh다.
  - 75 kWh면 예비 없는 항속이 44 km로 2019 공개값 35 km를 넘는다. 예비를 두면 29 km다.

## 시뮬레이터 연결 (같은 날)

1. **DroneSim AAM 조종 연습에 넣었다.** DroneSim의 AAM 기체는 이 목록으로 나온다.
   - 카탈로그 `aircraft`에 `volocity` 행을 두었다. 네 쓰임새 모두 `multirotor_python`이다. 그 표의 시험이 모든 기체의 모든 쓰임새를 풀기 때문이다.
   - `civil.py` `_for_use`에 `multirotor_python` 분기를 더했다. `resolve_flight("aam", "volocity", use="single")`가 이 엔진과 제어기를 준다.
   - `aam_practice.py`는 엔진이 `multirotor_python`이면 네이티브 실행 파일 대신 `aam_practice_multirotor.py`의 `MultirotorPracticeRuntime`을 쓴다. VDT 플랜트와 같은 자리다.
   - 이 세 파일은 같은 날 다른 세션(KP-2A 동역학 통합과 다수 운항용 간소화)이 고치던 파일이다. 조율 메시지가 권한 방식 차이로 전달되지 않아, 고치기 직전에 다시 읽고 VoloCity 줄만 더했다.
2. **로터 18개는 각자의 회전수로 돈다.** 연습 항목에 `aam_rotors`를 두지 않았다. 그래서 현장의 프로펠러 장치(`DronePropellers`)가 `rotors_rpm[k]`를 노드 `AeroDT_Rotor_{k+1:02d}`에 그대로 쓴다. 고장 로터는 멈춘다.
   - 항목을 만들 때 외형의 노드 순서와 회전 방향이 패키지(R01..R18, ccw/cw)와 같은지 대조한다. 다르면 목록에서 뺀다.
3. **기체 값은 패키지 `profile.json`의 `drone_sim`이다.** 순항 25 m/s(스포츠 모드 전진), 상승 2.5, 하강 2.0 m/s, 요 15 °/s, 이륙 높이 5 m.
   - 다른 AAM 연습 기체(5 m/s, 호버 연습)와 달리 순항하는 멀티로터로 난다.
   - 처음에는 연습 목록의 무풍 규칙을 따랐다. 바람은 아래 "바람과 안내" 절이다.
4. **조종사 시점은 객실의 조종사 눈 위치다**(`asset.json` `cockpit.eye`, 앞 0.06 m, 위 1.69 m). 계기 화면은 KP-2A VDT 전용 코드라 붙이지 않았다.
5. **선반 그림** `practice.webp`를 다른 연습 기체와 같은 도구(`render_aircraft_views.cjs --views practice`)로 그려 VoloCity 외형 폴더에 더했다.
6. **비행 반경 1,500 m.** 광나루 비행장의 반경은 드론용 220 m다. 25 m/s까지 가속하는 데만 약 210 m가 든다. 연습 항목이 `range_m`를 가지면 DroneSim 경로(`domains/drone.py` `open_flight`)가 그 비행의 반경을 넓힌다. 드론은 그대로다.
7. **관측은 JSON으로 그대로 나간다.** 이륙 순간 접지 판정이 numpy bool로 나가 비행 소켓이 멈췄다("Object of type bool is not JSON serializable"). 관측의 판정값을 Python bool로 바꿨다. 시험이 이착륙 내내 `json.dumps`를 확인한다.

## 화면 확인 (같은 날)

자기 서버(포트 18969)에서 DroneSim을 열고 headless Edge(GPU)로 조종했다. 단추와 키는 사람이 쓰는 것과 같다: AAM 조종 연습, VoloCity, 민감하게, 비행 시작, Space, W, ↑, D, 이륙점 복귀. 도구는 `data/workspace/logs/runs/20261214-volocity/sim/fly_volocity.mjs`다.

| 항목 | 값 |
|---|---|
| 이륙 | 5 m까지, 상승 35 m |
| 호버 전력 | 113.6 kW |
| 25 m/s 전진 | 최고 25.13 m/s, 127.7 kW |
| 선회 | 60° 넘게, 기울기 최대 13° |
| 복귀와 착륙 | 692 m에서 돌아와 이륙점에서 5 mm, 264.6 s, 배터리 90.7 % |
| 화면 오류 | 0 |

- 스크린샷: `sim/` 폴더. 밝은 화면과 어두운 화면 각 6장(이륙장, 호버, 25 m/s, 선회, 착륙, 육안).
- Library: `sim/library-light.png`, `library-dark.png`. AAM Library의 AAM 기체 묶음에 VoloCity가 보인다(10.9 × 10.9 × 2.5 m).

## 바람과 안내 (같은 날)

VoloCity만 연습 목록의 무풍 규칙에서 뺐다. 다른 연습 기체는 그대로 무풍이고 문구도 그대로다.

1. **바람은 기본값과 변화로 준다.** VDT 비행과 같은 방식이다.
   - `MultirotorRuntime`이 `wind_profile`(일정풍 `steady`, 돌풍 `gust`, 풍향 변화 `veer`)을 받는다. 매 제어 주기에 `digital_twin.runtime.vdt_kp2.wind_at`으로 그 순간의 바람을 플랜트에 준다.
   - 돌풍은 시작 4 s 뒤부터 24 s 주기로 기본값의 1.5배까지 오른다(9 m/s면 13.5 m/s). 풍향 변화는 ±45° 흔들림과 상하 돌풍이 더해진다.
   - `set_wind`는 변화를 두고 기본값만 바꾼다. `change_wind(기본값, 변화)`는 둘 다 바꾸고 주기를 그 순간부터 다시 센다.
   - 관측 `multirotor.wind`에 `base_ned_mps`와 `kind`를 더했다.
2. **연습 항목이 바람을 연다.** `aam_practice_multirotor.py`의 항목에 `wind_profiles`(위의 셋)를 두었다.
   - `AamPractice`는 바람이 있으면 Python 멀티로터만 받는다. 나머지는 전처럼 "AAM 조종 연습은 무풍 비행장에서만 지원합니다."로 막는다.
   - `domains/drone.py` `open_flight`는 `wind_profiles`가 없는 연습 기체를 전처럼 막는다. 있으면 설정의 `profile`을 받고, 그 목록에 없는 변화(난류)는 막는다.
   - `flight.py`는 비행 중 바람 바꾸기를 `wind_profiles`가 있는 연습 기체에 연다. `{speed_mps, from_deg, profile}`이면 변화까지 바꾼다. 상태의 `wind.kind`가 지금의 변화다.
3. **화면** (`drone_studio.js`).
   - 바람 설정(풍속, 풍향, 바람 변화)은 연습 항목이 `wind_profiles`를 가질 때만 보인다. 바람 변화는 일정풍, 돌풍, 풍향 변화와 상하 돌풍이다. 난류 세기는 VDT 비행에만 있다.
   - 묶음 안내는 항목의 `practice_note`를 쓴다. VoloCity는 "바람 속 이착륙과 순항 연습, 배터리는 동역학 계산값"이다.
   - HUD와 상태의 배터리 이름은 항목의 `energy_estimated`가 거짓이면 "배터리"다. 다른 연습 기체는 "배터리 추정" 그대로다.

### 9 m/s 바람 비행

자기 서버(포트 18969)에서 headless Edge(GPU)로 날렸다. 도구는 `sim/fly_volocity_wind.mjs`다. 비행 전 설정에서 강함(9 m/s), 서풍(270°), 일정풍을 골랐다. 호버 중 날씨 창에서 돌풍으로 바꿨다.

| 항목 | 값 |
|---|---|
| 이륙 | 이륙 순간 193 kW, 상승 35 m |
| 일정풍 호버 | 9 m/s, 위치 흔들림 0.01 m, 110.7 kW |
| 돌풍 호버 | 9~13.5 m/s, 14 s 동안 위치 흔들림 0.28 m, 기울기 2.8°, 최대 117.1 kW |
| 맞바람 전진 | 대지 속도 18.8 m/s, 대기 속도 최대 30.2 m/s, 기울기 최대 14.8°, 최대 184 kW |
| 복귀와 착륙 | 418 m에서 이륙점 복귀, 이륙점에서 0.02 m, 배터리 92.3 % |
| 화면 오류 | 0 |

- 맞바람에서 대지 속도가 25 m/s에 못 미친 것은 제어기의 대기 속도 한계(27.8 m/s, `multirotor_controller.py`) 때문이다. 9 m/s 맞바람이면 대지 속도는 18.8 m/s다. 돌풍이 오르는 동안에는 대기 속도가 잠깐 30.2 m/s까지 오른다.
- 스크린샷: `sim/wind-1-pad`부터 `wind-6-landed`까지 밝은 화면과 어두운 화면 각 6장, 비행 기록 `sim/trace_wind.json`.
- 연습 목록: `sim/wind-0-setup-volocity-*.png`(VoloCity 안내와 바람 설정), `sim/wind-0-setup-projectairsim_airtaxi-*.png`(다른 기체의 원래 안내와 무풍). 도구는 `sim/setup_volocity_wind.mjs`다.

## 운항 화면에 넣으려면 (이번에 하지 않음)

- 운항 계획은 기체마다 `flight_model_bindings.json`의 FastPhysics 모델을 요구한다(`vehicle_flight_models.for_aircraft`).
  - `flight_plan.VISUAL_MODELS`에 VoloCity를 넣으면 선택지 전체가 이 조회에서 멈춘다.
- 네이티브로 가려면 다음이 필요하다(모두 컴파일러가 필요하다).
  - FastPhysics 패키지(`manifest.json`, `model.json`, `eta_estimation.json`).
  - 18로터 멀티로터 기체 유형(`simple_flight/airframe.cpp`의 고정 목록, 혼합기).
  - 수동, 운항, 단일 비행 실행 파일의 변형.
- Python으로 가려면 다음이 필요하다.
  - `vehicle_flight_models`가 Python 동역학 기체를 받는다.
  - ETA 계수는 `digital_twin/dynamics/multirotor/performance.py`와 패키지 프로파일에서 온다(가속 1.5 m/s², 순항 25 m/s, 천이 0 s).
  - 단일 비행은 KP-2A의 `vdt_route_runner.py`처럼 단일 비행 규약을 말하는 멀티로터 실행기로 한다.
  - 다수 운항과 수동 비행은 간소화 모델이나 이 플랜트로 한다.
- 표시 크기는 이미 준비됐다. `asset.json`이 실제 크기(로터 원 11.3 m, 상자 10.92 m)를 갖는다. 객실 시점을 쓰려면 운항 화면의 `cockpit_profiles.js` 목록에 `volocity`를 더한다.

## 남은 일

- 운항 화면 연결(위 절).
- 네이티브 비행 모델에 넣기: 컴파일러가 생기면 FastPhysics 패키지(`manifest.jsonc`, `model.json`)를 만든다. 지금 패키지 폴더에 `manifest.jsonc`를 두면 `civil.py`가 FastPhysics 드론으로 읽으므로 두지 않았다.
- 착륙 뒤 돌풍(13.5 m/s)에서 스키드가 8 s에 약 7 cm 밀린다. 접지 마찰이 낮은 미끄럼 속도에서 속도 비례(정규화한 쿨롱 마찰)이기 때문이다. 정지 마찰(고정점 스프링)로 바꾸면 없어진다.
- 지면 효과, 와류 고리(깊은 하강), 로터 간 후류 간섭은 모델에 없다.

## 확인

- `pytest project_support/tests/integration/test_dynamics_volocity.py`: 44개 통과(약 70 s).
  - 패키지 합계와 최신 여부, 로터 모델 왕복, C++ 자세 법칙과 같음, 힘 배분.
  - 호버, 이착륙, 계단 응답, 순항, 최대 속도와 전력, 9 m/s 돌풍.
  - 호버 18가지 단일 고장, 순항 고장, 즉시 정지, 1,000 kg 고장.
  - 에너지 항속, 실시간 10배 이상, `DroneRuntime` 꼴, DroneSim 비행 층, 카탈로그.
- `test_dynamics_vdt.py`, `test_civil_dynamics.py`: 그대로 통과(카탈로그 추가 뒤).
- 연결 뒤 한 번에 다섯 파일 153개 통과, 1개 건너뜀. 건너뛴 것은 `test_kp2a_dynamics_tiers.py` 모듈 자체의 배포 전 조건이다.
  - `test_dynamics_volocity.py`. `civil.resolve`와 관측 JSON 확인을 더했다.
  - `test_drone_flight.py`. VoloCity 연습 비행을 더했다: 이륙, 25 m/s, 선회, 착륙, 매 프레임 JSON.
  - 연습 목록 시험 네 개를 VoloCity가 들어간 목록에 맞췄다.
  - `test_civil_dynamics.py`, `test_dynamics_vdt.py`, `test_kp2a_dynamics_tiers.py`.
- 3D 갈래의 `volocity_rotor_spin.test.mjs` 3개 통과.
- 바람과 안내 뒤(같은 날 07:30):
  - 고친 파일의 시험과 VoloCity 시험 아홉 파일: 332개 통과, 2개 건너뜀(선택 환경 조건). `test_dynamics_volocity.py`, `test_drone_flight.py`, `test_civil_dynamics.py`, `test_kp2a_dynamics_tiers.py`, `test_vdt_kp2.py`, `test_vehicle_vdt_configuration.py`, `test_drone_flight_forecast.py`, `test_drone_camera_stream.py`, `test_steady_clock.py`.
  - 그 앞의 열한 파일 전체 실행(`test_dynamics_vdt.py`, `test_dynamics_vdt_aerodt.py` 포함): 407개 통과, 3개 실패. 실패 셋은 실행 중에 다른 세션이 고친 것에 걸렸다. KP-2A 연습을 Python 경로로 옮긴 `catalog.json`(07:01)과 `test_drone_flight.py`(07:02), X-57 연결을 바꾼 `flight_model_bindings.json`이다. 지금 파일로 다시 돌린 위 결과에서는 모두 통과한다.
  - 화면 쪽 node 시험 열여섯 파일 196개 통과(`drone_flight_choices`, `drone_controls`, `drone_propellers`, `volocity_rotor_spin`, `design_system` 등).
  - 기록: `sim/tests-wind-pytest.txt`, `sim/tests-wind-pytest-rerun.txt`, `sim/tests-wind-node.txt`.
