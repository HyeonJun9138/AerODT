# 연결과 빌드

## 계층과 상태

`model package → UamRuntimeConfig → UamVehicleRuntime → SimpleFlightMixer/actuator/FastPhysics`
순서로 조립합니다. `RoutePilot`은 목표만 만들며 현재 위치·속도·자세는 runtime만 소유합니다.
각 handle은 독립된 기체입니다. 같은 handle에 대한 호출은 직렬화하고, 사용 후 생성한 DLL의
destroy 함수로 해제합니다. 문자열 반환 포인터는 다음 호출 전에 복사합니다.

물리 tick은 0.004초입니다. 이전 wrench 적분 → 환경 → 센서 → 제어 → actuator →
다음 wrench → snapshot 순서를 유지합니다. 외부에서 목표 위치로 상태를 덮어쓰지 않습니다.

## 좌표와 단위

| 항목 | 계약 |
| --- | --- |
| 동체 | 전방 +x, 우측 +y, 아래 +z (FRD) |
| 항법 | North, East, Down (NED), m·m/s |
| Python/ABI 위치 | 이륙 위치 기준 상대값; `down_m=-30`은 이륙 높이보다 30 m 위 |
| C++ runtime 위치 | NED 절대값. 원래 초기 body clearance 포함 |
| waypoint | `[north_m,east_m,down_m,speed_mps,fixed_wing_0_or_1,capture_m]` |
| yaw/pitch/roll | state 배열 및 yaw 입력은 degree, yaw 0은 North, +90은 East |
| actuator 틸트·조종면 | rad. `tilts.command`는 0..1 정규 명령; 이 기체는 0..90° |
| 회전수·추력 | rad/s, N. 로터 식별자로 연결 |
| glTF | +Y up, +X forward 표시 설정. 물리 장착 좌표와 glTF 노드 좌표를 직접 혼용하지 않음 |

자동 pilot 출력 17개: time, north, east, down, vn, ve, vd, yaw, pitch, roll,
tilt_mean_deg, wing_blend, speed_mps, grounded, waypoint_index, rotor_mean_radps, complete.
수동 출력 13개: 앞의 time..tilt_mean_deg 11개 다음 rotor_mean_radps, grounded.
요약 평균 틸트는 표시용입니다. 힘·외형 연결은 `actuator_observation()`의 로터별 실제 각도를 사용합니다.

`create_pilot(...).advance(seconds)`는 0..2초를 받습니다. 나머지 소수 시간은 내부 누적합니다.
`ManualFlight.step(steps=25)`는 4 ms를 25번, 즉 0.1초 진행합니다.
`steps=0`은 상태 조회이며, 실제 actuator 관측은 첫 tick 후 제공됩니다.
DLL의 pilot step 성공값은 0, manual step 성공값은 1이므로 C 연동 시 구분합니다.
에러가 발생한 handle은 닫고 새 인스턴스를 생성합니다.

수동 입력: throttle 0..1, roll/pitch/yaw -1..1, wing false/true.
이는 기존 자세 보조 제어기의 입력입니다. throttle 약 0.1은 중립 수직속도, 0.13은 상승,
0.07은 하강을 요청하는 예제값입니다. raw motor thrust와 같은 단위가 아닙니다.
`operating_speed()`가 수동 전진 운용 속도를 설정하고, `guidance()`는 같은 runtime에서 AP 목표를 바꿉니다.
목표가 달라져도 기체를 재생성하거나 위치를 재설정하지 않습니다.

## C++ 수정과 재빌드

Windows: CMake 3.24+, Visual Studio 2022 C++ 도구, Python 3.10+.
기본 PowerShell에서 CMake를 찾을 수 없으면 VS Developer PowerShell에서 실행하세요.

`source/c_api_example.cpp`는 배포 C 헤더와 두 DLL을 실제로 링크하는 최소 예제입니다.
Windows의 import library는 `lib/`에 있습니다. 실행 파일과 DLL은 같은 `bin/`에 두며,
런타임 DLL 탐색을 시스템 전역 PATH 변경에 의존시키지 않습니다.

```powershell
cmake -S source -B build -G "Visual Studio 17 2022" -A x64
cmake --build build --config Release --parallel 4
ctest --test-dir build -C Release --output-on-failure
cmake --install build --config Release --prefix .
python tools/refresh_specifications.py
python tools/validate.py --include-operator-speed
```

Linux/macOS용 소스 경로(이 전달본에서는 실행 미검증):

```sh
cmake -S source -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure
cmake --install build --prefix .
python3 tools/refresh_specifications.py
python3 examples/fly_route.py
```

설정의 유일한 원본은 source 안 model package의 JSONC와 C++ 오버레이입니다.
`MakeKp2aResearchConfig()`는 기존 airtaxi → representative1600_v77 →
front_tiltrotor 0.1.0 → 0.2.0을 합성합니다.
0.1.0이나 원래 10 kg airtaxi를 단독 실행해서 이 전달본의 1,600 kg 결과와 혼동하지 마세요.
기존 generic runtime 시험에 필요한 소형 quadrotor 패키지도 포함되며 이 전달본의 DLL은
`AERODT_MODEL_front_tiltrotor_operational=1`로만 빌드됩니다.

제어기·믹서·runtime을 직접 연결하려면 `source/digital_twin/.../include`의 typed API를 사용합니다.
UamVehicleRuntime의 `AdvanceVelocityGoal`/`AdvanceAttitudeGoal`과
`UamTickResult`로 로터별 힘·모멘트, 배분 잔차·포화 같은 세부 진단에 접근할 수 있습니다.
간단한 Python/C ABI는 상태와 actuator 관측을 내보내는 기존 경계입니다.
힘 계산이나 제어 배분을 Python/외부 renderer에서 다시 구현하지 않습니다.

## KP2A 외형

`visual/kp2a/portable_asset.json`을 진입점으로 사용합니다.
`asset.json`은 출처 보존용 원본이므로 이 묶음에 없는 내부·정비용 모델의 경로도 포함할 수 있습니다.
현재 비행용과 원거리 GLB는 텍스처를 내부에 담고 있습니다.
원거리 GLB는 부품이 병합된 정적 외형 자료이므로 개별 나셀/로터 애니메이션에 사용하지 않습니다.
실제 actuator를 연결하는 모든 화면은 `path`의 주 모델을 사용합니다.

`viewer/rotor_observation_pose.js`는 `Prop_FL_actuator`, `Prop_FR_actuator`,
`Prop_RL_actuator`, `Prop_RR_actuator`를 실제 KP2A 노드에 연결합니다.
앞쪽은 각자의 `tilt_actual_rad`, 뒤쪽은 0을 사용하며 네 로터 모두 `speed_radps`로 구동합니다.
원본 메타데이터의 과거 `stop_at_tilt_deg`는 이 묶음용 manifest와 measured 연결에서 제거됩니다.
나셀의 저작 시점 자세와 90° offset도 메타데이터/연결 코드에 포함되어 있습니다.
블레이드의 화면 회전 속도에는 앨리어싱 방지용 표시 변환이 있고 실제 회전수는 변경하지 않습니다.

새 외형 또는 제어기를 추가할 때 별도 모델 ID/버전과 외형 ID를 지정하고,
ID-장착 위치-믹서 topology-관측 매핑을 함께 검증합니다. 기존 KP2A 패키지를 다른 기체로 덮어쓰지 않습니다.
