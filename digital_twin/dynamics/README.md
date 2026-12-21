# 비행 동역학 (`digital_twin/dynamics`)

AeroDT의 비행 동역학이 모이는 한곳이다. 어떤 기체를 어떤 동역학 엔진과 제어기가 비행시키는지는 `catalog.json` 한 파일에 적는다. 코드는 엔진을 경로로 직접 고르지 않고 `digital_twin.dynamics`에 묻는다.

## 어느 기체가 어디서 무엇으로 나는가 (2026-12-14)

쓰임새(`catalog.json`의 `uses`)마다 기체(`aircraft`)가 무엇으로 나는지 정하고, 코드는 `resolve_flight("aam", 기체, use=...)`로 묻는다. 단일은 VehicleTwin, DroneSim KP-2 비행과 AAM 조종 연습, 운항 단일 비행이다. 다수 운항은 운항 하루, 통합 운항, 도착 예측 예행이다. 속도는 기체 한 대의 물리와 제어만 한 코어에서 잰 실시간 대비 배수다(측정 `data/workspace/logs/runs/20261214-dynamics-tiers/measure/`).

| 기체 | 무게 | 값의 출처 | 단일 | 운항 수동 | 다수 운항 | 계산 간격 | 속도 |
|---|---|---|---|---|---|---|---|
| KP-2A, KP-2A-SKID | 2,192.76 kg | VDT DB `vdt_kp2/1.0.0` `kp2a_v04` | VDT JSBSim + AeroDT VDT 제어기 (`vdt_jsbsim`, `aerodt_vdt`) | FastPhysics `kp2a_tilt` + 전방 틸트 제어기 | FastPhysics `kp2a_tilt` (VDT 값을 도구로 뽑은 간소화) + 전방 틸트 제어기 | 4 ms | VDT 37배, 간소화 111배 |
| KP-2C | 11.828 kg | VDT DB `kp2c_v21` | VDT JSBSim + AeroDT VDT 제어기 (VehicleTwin, DroneSim KP-2 비행) | 없음 | 없음 | 4 ms | |
| 에어택시 | 1,600 kg | 대표 모델 `tiltrotor_uam/conventional1600` | FastPhysics `quad_tilt1600` + 모델 기반 쿼드 틸트 제어기 | 같음 | 같음 | 4 ms | 250배 |
| Joby S4 | 2,400 kg | `joby_tiltrotor_uam/0.1.0` (공개 제원, 나머지 추정) | FastPhysics `joby_tilt6` + 6로터 틸트 제어기 | 같음 | 같음 | 4 ms | 92배 |
| AMVLab | 3,200 kg | `amvlab_tiltrotor_uam/0.1.0` (추정) | FastPhysics `amvlab_tilt8` + 8로터 틸트 제어기 | 같음 | 같음 | 4 ms | 78배 |
| X-57, NASA Lift+Cruise | 1,600 kg | 대표 형상 `front_tilt1600` (KP-2A의 이전 모델) | FastPhysics + 전방 틸트 제어기 | 같음 | 같음 | 4 ms | 121배 |
| NASA 개념기 나머지 | 1,600 kg, 2,400 kg | 대표 형상 `quad_tilt1600`, `joby_tilt6` | FastPhysics | 같음 | 같음 | 4 ms | |
| VoloCity | 패키지 값 | `multirotor/volocity` | Python 멀티로터 (`multirotor_python`, DroneSim AAM 조종 연습) | 같음 | 같음 | 10 ms | |
| Multi-Rotor Sim 드론 (소형, 촬영, 다목적, 헥사, 리프트 푸셔, KP2C) | 0.28 ~ 4.8 kg | `multirotor/*` 패키지 | FastPhysics + SimpleFlight (DroneSim) | | | 3 ms, KP2C 6 ms | |
| 활주 기체 (고익 훈련기, 동력 글라이더, KP2C 활주) | 1.65 ~ 3.9 kg | `civil_fixed_wing/1.0.0` | FastPhysics + 활주 조종면 (DroneSim) | | | 2 ms | |
| MUMT UAV, LAH | | `mumt_uav`, `mumt_lah` | 질점 + 경로점 유도 | | | | |
| 위성 | | | 궤도 설계(2체, J2), 실시간 SGP4 | | | | |
| 실시간 항공기 | | 관측 | 관측 상태 외삽 | | | | |

- 계획 추정(도착 시각, 감속, 계획 시간)은 기체의 다수 운항 패키지 `eta_estimation.json`(KP-2A는 VDT 프로파일에서 도구가 씀)과 운용 설정의 속도를 쓴다.
- 운항 하루의 좌석 등급(`flight_schedule.SEAT_CLASSES`, 2026-12-14부터)은 2인승 에어택시, 4인승 KP-2A, 6인승 AMVLab이다. 승객 수는 그 기체의 실제 크기 객실에 앉는 수(조종사 제외)이고 8인승은 없다. Joby S4, X-57, NASA 개념기는 단일 비행과 조종 연습에서 고르는 기체다. 결정은 [20261214_seat_classes_true_cabins](../../project_support/docs/adr/20261214_seat_classes_true_cabins.md).
- Joby S4의 로터 위치(`joby_tiltrotor_config.hpp`)는 실제 크기 그림(전체 폭 13.9 m)의 틸트 힌지에서 잰 값이다(바깥 로터 좌우 ±5.32 m). 무게, 관성, 날개와 꼬리 위치는 공개 제원과 추정값이다. 결정은 [20261214_joby_rotor_stations](../../project_support/docs/adr/20261214_joby_rotor_stations.md).
- 운항 에너지는 좌석 등급 대표 모델(`tiltrotor_uam/aerodt_airtaxi/energy.json`, v2)이다. 팩은 기체를 따라간다(에어택시 110, KP-2A 150, AMVLab 200 kWh). 무게는 따로 보지 않고 팩 비율로 잡힌다(1,600, 2,182, 2,909 kg). VDT로 잰 KP-2A 에너지는 같은 비행에서 18 ~ 39 % 많다.
- 이름이 같고 값이 다른 것: Multi-Rotor Sim의 "KP2C"(`kp2_mini`, 3.9 kg, 2.4 m, 대표 RC)와 VehicleTwin의 KP-2C(`kp2c_v21`, 11.828 kg, 2.0 m). 제안은 결정 기록 [20261214_kp2a_dynamics_tiers](../../project_support/docs/adr/20261214_kp2a_dynamics_tiers.md)에 있다.


```
digital_twin/dynamics/
  catalog.json      엔진, 제어기, 기체 종류별 연결 (지금 쓰는 것과 다음에 쓸 것)
  __init__.py       resolve_flight(), catalog(), engine(id), binding(vehicle), plant(engine, ...)
  civil.py          AAM, 멀티로터, 활주 기체와 KP-2의 패키지 선택과 바이너리 대조, 쓰임새(use)별 선택
  kp2_observation.py  KP-2 VDT 표본을 AAM 구동기 관측(actuator_observation v1)으로
  plant.py          모든 엔진의 공통 규약: Plant, FlightState (SI, NED, 기체축 FRD)
  vdt/              KADA VDT 납품본
    vendor/         납품본 그대로 (손으로 고치지 않음)
    MANIFEST.json   출처, 선언 버전, 기체, 파일별 SHA-256
    loader.py       납품본 불러오기 (출력 억제)
    database.py     기체 DB 읽기, 일부 표를 바꾼 사본 만들기
    plant.py        VdtPlant: 6자유도 플랜트를 공통 규약으로
    controller.py   KafcController, VdtMission: 납품 제어기와 임무 실행기
    fast.py         원본 대조를 거친 표 조회와 PMSM 중간 계산 가속, 시간 기록 누적 차단
    runtime.py      VdtRuntime: AeroDT 제어기로 이 플랜트를 비행 (Kp2Runtime과 같은 관측 형식)
    definition.py   납품 DB를 AeroDT 제어 법칙이 읽는 기체 정의로
    drive.py        제어 법칙의 로터 추력을 플랜트의 스로틀로, 로터 날개 피치표
    aerodt_control.json  AeroDT 기체와 납품 DB의 연결, 이 플랜트에서 달라지는 제어 값과 그 이유
  multirotor/       고정 피치 멀티로터 6자유도 (Python, numpy로 전 로터 한 번에)
    airframe.py     패키지(model_library/packages/vehicles/air/multirotor/<id>/)에서 질량, 관성, 로터, 모터, 배터리
    rotor.py        고정 피치 로터(블레이드 요소와 축 방향 운동량)와 직결 모터
    battery.py      개방 전압과 내부 저항의 배터리
    plant.py        MultirotorPlant: 공통 규약, 로터 속도 지령, 고장 주입(set_failed_rotors)
    runtime.py      MultirotorRuntime: DroneSim DroneRuntime과 같은 꼴, AeroDT 멀티로터 제어기로 비행
    performance.py  측정 전력으로 본 에너지 항속
```

## 고정 피치 멀티로터 (`multirotor_python`, 2026-12-14)

C++ 컴파일러가 없어 네이티브 비행 모델에 새 기체를 넣을 수 없을 때 쓰는 Python 엔진이다. 첫 기체는 VoloCity(18로터, 기체 DB와 근거는 `model_library/packages/vehicles/air/multirotor/volocity/README.md`). 제어기는 `simulation/control/simple_flight/multirotor_controller.py`(속도 P 루프와 질량으로 힘, SimpleFlight 자세 법칙, 전 로터 가중 최소제곱 배분)이고, `VdtSimpleFlight`(C++ 자세 법칙)를 넣어도 같은 비행이 나온다.

```python
from digital_twin.dynamics.multirotor.runtime import MultirotorRuntime

runtime = MultirotorRuntime("volocity", heading_deg=90.0)       # 스키드 위에서 시작, altitude_m=50 이면 호버로 시작
state = runtime.step(0.0, 0.0, 2.5, 0.0, 0.1)                     # 북, 동, 상승 (m/s), 선회율 (°/s), 경과 시간 (s)
state["rotors_rpm"], state["battery_pct"], state["multirotor"]    # 로터 18개 회전수, 배터리, 로터별 추력과 전력
runtime.set_failed_rotors([0])                                    # R01 모터 정지 (seized=True 이면 로터 즉시 정지)
runtime.close()
```

## VDT 납품본 갱신

납품본은 계속 바뀐다. 새 폴더를 받으면 아래 한 줄로 교체한다.

```powershell
project_support/environment/web_venv/Scripts/python.exe project_support/tools/update_vdt.py "<납품 폴더>"
```

- 가져오는 것: `dynamic/`(동역학과 시뮬레이션 코어), `kafc/kafc/`(납품 제어기), `db/`(기체 DB), `missions/`, `run_sitl.py`, `README.md`.
- 두고 오는 것: `mission_ui/`, `logs/`, 압축 파일, 실행 배치, 문서 PDF.
- `--check`를 붙이면 바뀔 파일과 기체만 알려 준다.
- 교체 뒤 적합성 시험(`project_support/tests/integration/test_dynamics_vdt.py`)을 돌린다. 실패하면 이전 사본으로 되돌린다.
- `vendor/` 안은 고치지 않는다. 시험이 `vendor/`와 `MANIFEST.json`의 지문을 대조한다. 고칠 것이 있으면 `vendor/` 밖(`plant.py`, `fast.py` 등)에서 한다.
- 납품본은 `numpy`, `pandas`(DB 읽기), `websockets`(임무 실행기 가져오기)가 필요하다.

## 쓰는 법

운용 화면과 임무는 비행 방식과 기체 ID로 구성을 고른다. 한 외형을 여러 방식으로 운용할 수
있으므로 외형 이름만으로 로터 수나 힌지 상태를 정하지 않는다. `reference()`에는 실제로 선택된
동역학 모델과 제어기, 계산 간격과 가동 축 개수가 들어간다.

```python
from digital_twin import dynamics

aam = dynamics.resolve_flight("aam", "kp2a")
mini = dynamics.resolve_flight("multirotor", "kp2_mini")
runway = dynamics.resolve_flight("conventional", "kp2_mini")
twin = dynamics.resolve_flight("vdt", "kp2c_v21", powertrain="vdt_dynamic")
assert mini.tilt_count == 2 and runway.tilt_count == 0
print(twin.reference())
```

납품본 자체를 비교할 때는 `plant()`에 DB 이름을 넘긴다.

```python
from digital_twin import dynamics
from digital_twin.dynamics.vdt import KafcController

plant = dynamics.plant("vdt_python", "kp2b_v23")      # 기체 DB 이름
plant.reset(altitude_m=10.0, wind_ned_mps=(3.0, 0.0, 0.0))
control = KafcController(plant)
control.fly(control.hold(altitude_m=10.0), seconds=20.0)
state = plant.state()            # FlightState: 위치, 속도, 자세, 각속도, 대기속도, 받음각
battery = plant.telemetry()["battery"]   # 엔진 고유 값은 telemetry()
```

AeroDT 제어기로 비행시킬 때는 `VdtRuntime`을 쓴다. 기체 이름은 AeroDT 이름(`kp2a_v04`, `kp2c_v21`)이고, 어떤 납품 DB를 쓰는지는 `aerodt_control.json`이 정한다(같은 이름의 가장 새 판).

```python
from communication.python.vdt_control import VdtSimpleFlight
from digital_twin.dynamics.vdt.runtime import VdtRuntime

runtime = VdtRuntime("kp2a_v04", VdtSimpleFlight, heading_deg=270.0)
state = runtime.step(0.0, 0.0, 2.0, 0.0, 0.04)   # 북, 동, 상승 속도 (m/s), 선회율 (°/s), 경과 시간 (s)
runtime.close()
```

화면에서는 VehicleTwin 시험 설정과 DroneSim VDT의 실행기 목록에서 "신규 VDT 동역학"을 고른다(`powertrain="vdt_dynamic"`). 기본값은 지금처럼 JSBSim 모델이다. 모델 구성을 바꾼 기체는 이 실행기로 비행하지 않는다(납품 DB를 그대로 쓰기 때문).

## 지금 동역학이 있는 곳

| 엔진 (`catalog.json`) | 충실도 | 코드 위치 | 쓰는 곳 |
|---|---|---|---|
| `vdt_python` | 6자유도 | `digital_twin/dynamics/vdt` | VehicleTwin, DroneSim VDT (실행기 선택 "신규 VDT 동역학") |
| `multirotor_python` | 6자유도 | `digital_twin/dynamics/multirotor` | DroneSim AAM 조종 연습 (VoloCity) |
| `vdt_jsbsim` | 6자유도 | `digital_twin/runtime/vdt_kp2.py`, `simulation/vdt_electric.py`, `model_library/vdt_kp2.py` | VehicleTwin, DroneSim VDT, KP-2A의 DroneSim AAM 조종 연습과 운항 단일 비행(`user_application/uam_mission/vdt_route_runner.py`) |
| `native_rigid_body` | 6자유도 | `digital_twin/simulation/src` (C++ FastPhysics, 공력, 구동기, 접지) | UAM 네이티브 임무, DroneSim |
| `plan_kinematic` | 기구학 | `digital_twin/simulation/flight_simulation.py` | UAM 운항 |
| `mumt_point_mass` | 질점 | `digital_twin/simulation/mumt` | MUMT 지상 임무 |
| `mumt_air_point_mass` | 질점 | `digital_twin/simulation/mumt_air/kinematics.py` | MUMT 공중 임무 |
| `orbit_design` | 궤도 | `digital_twin/simulation/sdc/orbit.py` | 위성 SDC 설계 |
| `orbit_sgp4` | 궤도 | `digital_twin/live_twin/domains/satellite/trajectory.py` | 실시간 위성 |
| `observed_extrapolation` | 기구학 | `digital_twin/live_twin/kinematics/motion.py` | 실시간 항공기 |

## 옮기는 순서

1. **완료 (2026-12-09)**: 이 폴더와 목록, 공통 규약, VDT 신규 납품본 들이기와 갱신 도구.
2. **VDT 전환 (진행 중)**: VehicleTwin과 DroneSim VDT를 `vdt_python`으로 옮긴다. 2026-12-09부터 AeroDT 제어기로 신규 플랜트를 비행할 수 있고 화면에서 고를 수 있다. 화면 기본값을 바꾸고 `vdt_jsbsim`과 관련 파일을 지우는 일은 사용자가 정할 때 한다.
3. **나머지 엔진**: `native_rigid_body`, 질점 모델, 궤도 모델을 이 폴더로 옮기고 공통 규약(`contract: true`)에 맞춘다. 다른 작업이 같은 파일을 고치고 있지 않을 때 엔진 하나씩 옮긴다.

## 민간 기체 검증 (2026-12-13)

좌우 틸트 목표와 실제 각도·각속도, 로터별 유입속도와 전동계 상태는 물리 시각으로 기록한다.
배속은 고정 간격 계산을 묶어 진행하며 부하가 크면 실효 배속이 낮아진다.
운항표는 0.2초마다 운항 판단을 하고, AAM은 4 ms마다 적분한다. 기체가 다음 비행 단계로
넘어간 시각은 네이티브 조종기의 해당 단계 첫 경유점 지령 시각이다. 배속을 비교할 때는
물리 시각과 상태·이벤트 해시를 확인한다.
[민간 비행 동역학 결정 기록](../../project_support/docs/adr/20261213_civil_flight_dynamics.md)에
기체별 주기, 단위, 패키지, 관측 계약, 호환 방식과 재현 명령이 있다.

- `project_support/tools/verify_vehicle_twin_dynamics.py`는 기본 `route`에서 서울 시험 97건,
  `--suite handling`에서 천이·상승 응답·경로·선회 60건을 실행한다. `--powertrain`으로 전동계를 선택한다.
  각 실행의 `flight_matrix.json`에 판정, 실패 단계, 최소 전압, 패드 오차와 기록 해시가 남는다.
- 난류는 시드에 따라 기체가 호버를 유지할 수 있는 시간과 접지 후 표류가 달라진다. 특히 가벼운
  KP-2C의 전압 제한과 브레이크 없는 바퀴를 고려해 사용한 시드와 실패 단계도 함께 비교한다.
- 납품 제어기(KAFC)로는 예제 임무(`vendor/missions/sample_vtol.json`)를 끝까지 가지 못한다. KP-2A(`kp2a_v05`)는 천이 시작 12초 뒤 지면에 닿고, KP-2B(`kp2b_v23`)는 순항 뒤 호버 복귀와 착륙에서 초속 8 m 하강으로 지면에 닿는다. 기록: `data/workspace/logs/runs/20261209-vdt-delivery/`.
