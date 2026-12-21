# 기체별 동역학·제어기 선택과 운용 속도 전달

사용자 요청에 따라 KP2A는 1,600 kg 전방 2로터 틸트, 나머지 등록 UAM 외형은
1,600 kg 쿼드 틸트로 연결한다. 제조사별 실기체 성능 모델이라는 의미는 아니다.
사용자가 지정하는 운용 속도를 사용하며 모델별 임의 속도 상한을 두지 않는다.

## 모델 선택 계약

`digital_twin/model_library/packages/vehicles/air/flight_model_bindings.json`이
명시적인 기체 ID를 버전 패키지 및 native variant와 연결한다.
질량, 제어기, 골격, 로터/틸트 수, 과거 시험 속도는 패키지 manifest에서 읽는다.
정적 `vehicle_flight_models.py`는 runtime을 만들거나 배포 파일을 탐색하지 않는다.
패키지의 `validated_cruise_mps`를 읽는 `tested_cruise_mps`는 과거 시험점이며
계획 또는 명령의 상한이 아니다. 40/55 m/s는 기존 연구 결과를 보존하기 위해 남긴다.

새 기체는 명시적인 binding과 패키지/시험을 추가해야 한다. 미등록 기체 및 필요한
native 바이너리 누락은 오류로 처리하고 다른 기체 제어기로 대체하지 않는다.
배포 파일 해석은 communication의 `native_model_artifacts.py`, 실행 객체 조립은
application의 `vehicle_execution.py`가 맡는다. DLL 코드는 재사용하지만 비행마다
새 handle을 만들며 기체 간 runtime 상태는 공유하지 않는다.

계획의 `aircraft.flight_model`에 모델 ID, 패키지/버전, 제어기, 골격과 설명값을
저장한다. 선택이 변경되면 새 계획을 요구한다. 기존 단일 계획에 선택 정보가 없으면
기본 10 kg runner로 조용히 실행하지 않는다. `Route.flight_model`은 임무 내부의
typed 선택이며 도착 경로 재배정에서도 보존한다. 비행 중 다른 모델로 교체하지 않는다.
예측 캐시는 경로와 모델 ID·버전·제어기로 분리한다. 명시적인 `asset_id`는 좌석 수에
따른 기존 외형 기본값보다 우선한다.

## 운용 속도

계획 생성은 저장된 operating profile의 구간별 속도를 그대로 사용한다.
모델이 지정된 native 운항에는 기존 연구용 `pilot.max_speed_mps=60`을 적용하지 않는다.
단일/다중 비행, 도착 경로 변경 및 예측의 최대 속도 메타데이터는 해당 경로의
실제 계획 속도에서 계산한다. Live Twin 예측의 별도 100 m/s 절단도 제거한다.
연구용으로 모델을 지정하지 않은 호출은 기존 policy 계약을 유지한다.

추가 C ABI `aerodt_manual_operating_speed(handle, speed_mps)`는 수동 고정익 레버의
기준 속도를 운용 설정으로 지정한다. 레버 목표는 `operating_speed * sqrt(throttle)`이며
AP의 목표는 계획 구간 속도다. 이전 40/55 m/s clipping과 native waypoint의 60 m/s,
manual guidance의 80 m/s 입력 거절을 제거했다. 유한한 양수 입력 검사는 유지한다.
선회·착륙·역천이 감속과 실제 추력/구동기 제약은 기존 물리·제어에서 계산한다.
도달하지 못하는 명령을 위치나 속도의 강제 대입으로 맞추지 않는다.

## 물리·제어와 관측 계약

기존 10 kg 배포, 논문 H2, 전방 틸트 0.1.0과 conventional1600 0.1.0의 물리
패키지를 보존한다. KP2A용 0.2.0은 기존 공력/자동 제어 이득을 유지하면서 수동
자세 입력과 SI 단위 접촉 정책을 추가한다. 수동 자세 요구도 기존 SimpleFlightMixer의
로터별 실제 기하 wrench 배분을 사용한다. 런타임에 별도 배분기를 만들지 않는다.
0% 정지 명령은 명시적 rotor cutoff를 통해 출력 0으로 배분하며 잔차는 남긴다.
후방 로터를 순항 중 정지시키는 기능을 추가하지 않는다.

단일 CLI, pilot DLL, manual DLL이 `selected_vehicle_config.hpp`의 같은 패키지를
적용한다. 선택된 단일 CLI의 착륙 접촉 허용 조건도 pilot DLL과 일치시켜 같은
입력의 궤적을 비교한다. legacy CLI의 접촉 정책은 보존한다. 물리 적분 순서와
현재 상태의 runtime 소유권은 변경하지 않는다.

CLI 출력에 선택적인 `actuators {JSON}` 행을 추가한다. 기존 state/end 행은 유지한다.
`actuator_observation`은 package/controller/mass와 개별 로터·틸트의 실제 상태를
단일 비행, ScenarioEngine, Physical 센서와 Live Twin으로 전달한다. 선택 필드
`manual_operating_speed_mps`, `commanded_speed_mps`를 추가한다. 이전 로그의
`manual_speed_limit_mps`는 읽기 호환만 유지하며 새 runtime은 보내지 않는다.
관측이 없는 지상/계획 상태에는 실제 계측인 것처럼 값을 생성하지 않는다.
KP2A 전방 나셀은 명령각이 아닌 해당 actuator의 실제 각도로 표시한다.

## 배포와 검증

새 바이너리는 `project_support/build/aerodt/windows-release/bin/vehicle_models`에
별도로 배치한다. 명시된 variant만 찾고, 이미 실행 중인 프로세스의 DLL은 바꾸지 않는다.
Desktop Physical launcher는 같은 C:\AeroDT 소스를 사용하되 Desktop의 workspace를
계속 사용한다. 사용 중인 운항은 유지하며 서버 재시작 및 새 계획부터 적용한다.

검증 결과와 재현·적용·복구 방법: [검증 보고서](../validation/20261007_vehicle_model_bindings.md).
