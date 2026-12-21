# 일반 네 로터 틸트 1,600 kg 자동·수동 튜닝

2026-10-07, PC81. 사용자의 추가 지시에 따라 일반 자동/수동 기체의 기본
선택을 1,600 kg 운용 패키지로 연결했다. 실행 중인 사용자 서버는 유지했으므로
기존 실행기를 종료 후 다시 실행하면 새 기본 모델이 적용된다.

최종 통합 증거: `data/workspace/logs/runs/20261007T042141Z-88c53af5/evidence.json`.
빌드/시험 출력, DLL 배포 해시, H2 원시 비교, Desktop adapter 백업,
실행별 판정과 실제 화면 경계 검증을 함께 보관한다.

## 모델과 조종 방식

`digital_twin/model_library/packages/vehicles/air/tiltrotor_uam/conventional1600/0.1.0`
패키지는 PC73 H2 `representative1600_v77`에서 물리 정의를 상속한다.
질량 1,600 kg, 관성·로터 성능·20 m² 날개를 유지한다. 네 로터 모두 틸트한다.
논문용 H2, 이전 10 kg 기체, 전방 두 로터 틸트 기체는 그대로 보존한다.
기체 종류별 선택은 별도 DLL/패키지이며 전방 틸트 제어기와 섞지 않았다.

기존 H2 제어기의 힘 평형 및 `SimpleFlightMixer` 경로를 자동/수동에서 공유한다.
수동 자세 명령은 같은 관성과 실제 틸트의 모멘트 효과를 사용한다.
질량만 바꾸거나 공중 위치·속도·자세를 목표에 강제 설정하지 않는다.
4 ms 물리 적분과 이전 wrench → 센서 → 제어 → actuator 순서를 유지했다.

| 변경 | 운용판 설정/이유 |
|---|---|
| 수동 VTOL 높이 보조 collective 상한 | 기존 0.35는 호버 요구 약0.625보다 작음. 새 패키지 0.95. 조종 레버 직접 입력/H2 천이 출력은 별도0..1 |
| 수동 collective 변화율 | 0.3/s |
| 중립 스틱 감쇠 | 실제 bank/pitch, 속도 이득0.4/s·각도 한계0.14 rad |
| 수평 가속도 요구 한계 | 2.5→1.5 m/s², 급복귀 고도 손실 억제 |
| 순항 자세 응답 | 0.7→0.9 rad/s |
| 경로 선회 | 로터 지지 상태에서15 m/s로 감속 |
| 접촉 | 운용판만 impulse/mass 및 inverse-inertia 단위 사용 |

수동 VTOL은 기존 **7–13% 미세 상승/하강, 10% 중립, 0% 추력 차단**을 유지한다.
양손 스틱 중립은 수평 속도를 감쇠하며 위치 고정은 아니다. Z로 고정익 보조를
요청하면 레버는 최대55 m/s 속도, pitch는 상승/하강, roll/yaw는 선회를 요구한다.
X 복귀는 고도를 유지하며 감속하고 실제 틸트를 수직으로 되돌린 뒤 VTOL 조종으로
돌아온다. AP의 80 m/s 같은 요구도 이 모델에서는55 m/s로 제한한다.

## 판정과 원시 증거

자동 판정은 기존 `front_tiltrotor_acceptance.json` 그대로다. 고도 overshoot10%/
정착20 s, 속도·yaw20%/25 s, 5% 이내5 s 유지, 천이 고도5 m·복귀1 m·속도0.25 m/s.
수동 판정은 `conventional1600_manual_acceptance.json`에 먼저 고정했다.
실패 후 기준을 낮추지 않았다. 다음 경로는 모두 `data/workspace/logs/runs/` 아래다.

| 시험 | 최종 결과 | 실행 ID |
|---|---|---|
| 자동 고도/±North/±East/±yaw 및 왕복·급복귀 | 9/9 PASS | `20261007T035935Z-e5bf15d3` |
| 자동 정상55 m/s 왕복 | 고도 최대0.2696 m, 실제89.95°, 진입/복귀 각1회 | `20261007T035938Z-83c0d2a8` |
| 자동 급복귀 | 고도 최대0.4075 m, 최종 틸트0° | `20261007T035939Z-a0a7f8c7` |
| 수동 호버·상하·±roll/pitch/yaw·중립·착륙 | 20항목 PASS | `20261007T035934Z-f82ac973` |
| 수동 이륙→55 m/s→상승→선회→복귀→착륙 | 8항목 PASS, 접지808.96 s | `20261007T035937Z-80001f92` |
| 저장 여의도→잠실18경로점 | 858.528 s 착륙, 최대 구간거리143.46 m | `20261007T035935Z-3d18a1d1` |
| 저장 잠실→여의도18경로점 | 867.068 s 착륙, 최대 구간거리140.74 m | `20261007T035941Z-9feea8a4` |
| 실제 native2대·FATO600 s 폐쇄·대기·후속 착륙 | 둘 다 착륙, 문제0 | `20261007T035936Z-cce394ba` |

자동 고도 정착8.892 s/overshoot0.1804%. 수동 상승·하강 정착4.68/4.52 s,
overshoot8.46/8.73%. ±roll/pitch/yaw-rate 정착3.08/3.28/2.28 s.
수동 천이 최대 고도 오차2.4068 m, 역천이0.9983 m, 복귀 후0.1112 m.
수동 최대 공중 pitch/roll9.94°/10.43°, pitch 변화율6.83°/s.
저장 항로 양방향 최대 pitch 변화율8.12/8.11°/s, 실제89° 초과64.60/62.36 s.
접지 수평 오차0.00034/0.00045 m는 이 명목 시뮬레이션의 수치다.

자동 정상 천이 전방 로터 상한 각각0.312 s, 급복귀 상한0 s.
H2는 전방 틸트용 반복 배분기의 잔차를 제공하지 않으므로 해당 필드는 `null`이다.
이를0으로 꾸미지 않는다. 별도 H2 trim force error는 약0.010 N 이하였다.
수동 관측은25 Hz이며 개별 로터 추력·실각도·틸트 명령·조종면 실각도와 조종 입력을
보존한다. 개별 로터 명령 포화시간은 이 수동 관측 버전에서 제공하지 않는다.
`collective_upper_observed_s`는 전체 collective 상한 관측시간이며 로터별 포화와 다르다.
최종 수동 호버0 s, 전체 수동 비행3.96 s였고 천이 고도 판정은 통과했다.

복수 운항 fixture는40 m/s라 실제 최대 틸트14°다. 이를 완전 틸트 복수 순항으로
표시하지 않는다. 완전 틸트55 m/s는 단일 자동/수동·저장 항로에서 확인했다.

## 실패 보존과 검증

- 초기 수동 착륙 `20261007T034923Z-daf089d3`, `20261007T034924Z-50e15226`:
  약0.7 m/s 횡속도 접촉이150 m/s 이상으로 증폭. 기존 접촉의 impulse 단위 문제였다.
  운용 패키지에만 물리 단위를 적용하고 질량 배율 불변성/에너지 소산 C++ 시험을 추가했다.
- 초기 자동 행렬 `20261007T035541Z-89cb0de6` 7/9, 자세 응답만 변경한
  `20261007T035707Z-d6f61d7a` 8/9. 급복귀 고도6.31/6.49 m 실패를 유지한다.
  복귀 시험에서 저속 rotor tilt assistance를 명시적으로 끈 뒤 실제 수직 복귀를 판정했다.
  가속도 요구 한계를1.5 m/s²로 수정한 최종 실행만9/9로 기록한다.
- Release 전체 빌드, CTest20/20 PASS. 기본1600 선택·수동/AP·실제2대 착륙·관측 관련
  Python17 PASS. 기존10 kg 수동 회귀는 명시적 legacy fixture로98 PASS, 기존 의존성 경고1.
- 전체 Node2579/2589 PASS. 기존 실패명10개가 작업 전 기준과 동일하다. 전체 통과로 표시하지 않는다.
- PC73 H2 원시 CSV5개가 재빌드 후 바이트 동일. H2 헤더 SHA256
  `5e87ca415b3dcb96e823fd30d2f11c8eb574fe21440d2587403eb6812664acce` 유지.
- 이전 수동 DLL과 새로 빌드한 legacy DLL 비교는 완전 동일하지 않았다.
  최대 위치 차1.69e-11 m, 회전수 차4.56e-8 rad/s의 부동소수점 차이를 기록했다.
  배포된 이전10 kg DLL은 덮어쓰지 않았고 전후 해시가 동일하다.

## 실행·재생성·복귀

저장소 루트의 PowerShell에서 실행한다. 아래 변수는 시스템 환경 설정을 바꾸지 않는다.

```powershell
$cmake = 'C:/Program Files/Microsoft Visual Studio/2022/Preview/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe'
$ctest = $cmake.Replace('cmake.exe','ctest.exe')
$py = 'project_support/environment/web_venv/Scripts/python.exe'
$plotpy = 'project_support/environment/front_tilt_validation/Scripts/python.exe'
$native = 'project_support/build/front_tilt/bin/Release'
& $cmake -S . -B project_support/build/front_tilt -G 'Visual Studio 17 2022' -A x64
& $cmake --build project_support/build/front_tilt --config Release --parallel
& $ctest --test-dir project_support/build/front_tilt -C Release --output-on-failure
& $plotpy project_support/tools/run_front_tiltrotor_validation.py --model conventional1600 --executable project_support/build/front_tilt/user_application/apps/uam_vehicle_probe/Release/aerodt_uam_vehicle_probe.exe
& $py project_support/tools/probe_conventional1600_manual.py --library "$native/aerodt_uam_manual_conventional1600.dll" --scenario hover
& $py project_support/tools/probe_conventional1600_manual.py --library "$native/aerodt_uam_manual_conventional1600.dll" --scenario flight
& $plotpy project_support/tools/evaluate_conventional1600_manual.py data/workspace/logs/runs/20261007T035934Z-f82ac973 data/workspace/logs/runs/20261007T035937Z-80001f92
& $py project_support/tools/run_front_tiltrotor_saved_route.py --library "$native/aerodt_uam_pilot_conventional1600.dll" --speed 55 --run-name conventional1600_saved_route
& $py project_support/tools/run_front_tiltrotor_saved_route.py --library "$native/aerodt_uam_pilot_conventional1600.dll" --speed 55 --from-port VP002 --to-port VP001 --run-name conventional1600_saved_route
& $plotpy project_support/tools/evaluate_front_tiltrotor_mission.py data/workspace/logs/runs/20261007T035935Z-3d18a1d1 data/workspace/logs/runs/20261007T035941Z-9feea8a4
& $py project_support/tests/validation/front_tiltrotor_operational_probe.py --library "$native/aerodt_uam_pilot_conventional1600.dll" --restrict
& $py project_support/tools/serve_front_tiltrotor_review.py --run data/workspace/logs/runs/20261007T035937Z-80001f92
```

마지막 명령은 연구용 `http://127.0.0.1:18771/`에 실제 로그 재생을 연다.
일반 기체 화면은 기존 네 덕트 AirTaxi/Cesium이며 각 덕트/로터가 개별 actuator
실각도에 연결된다. 전방 틸트만 KP2A를 사용한다.
수동 실행 폴더의 `manual_response.png`, `manual_sticks.png`, `manual_actuators.png`,
자동 개별 실행의 `response.png`/`actuators.png`, 항로 실행의 `route_response.png`는
원시 JSONL에서 다시 생성한다. 실패 로그도 삭제하지 않았다.

새 배포 DLL은 `project_support/build/aerodt/windows-release/bin`에 추가했다.
Desktop Physical에는 같은 자동 DLL과 호환 adapter만 추가/갱신했다.
기존8770/8766 설정 및 사용자 운항 상태는 바꾸지 않았다.

이후 새 빌드를 기본 실행에 반영할 때는 해당 AeroDT 운항을 종료한 뒤 아래 두
파일만 복사한다. 기존 버전 DLL은 유지한다.

```powershell
$deploy = 'project_support/build/aerodt/windows-release/bin'
Copy-Item -LiteralPath "$native/aerodt_uam_pilot_conventional1600.dll" -Destination $deploy
Copy-Item -LiteralPath "$native/aerodt_uam_manual_conventional1600.dll" -Destination $deploy
```

이전10 kg를 다시 실행할 때는 새 PowerShell에서 다음을 지정하고 기존 실행기를 실행한다.
현재 프로세스에서만 적용되므로 새 창은 다시 기본1600을 선택한다.

```powershell
$env:AERODT_UAM_PILOT_LIBRARY = (Resolve-Path 'project_support/build/aerodt/windows-release/bin/aerodt_uam_pilot_v9.dll').Path
$env:AERODT_UAM_MANUAL_LIBRARY = (Resolve-Path 'project_support/build/aerodt/windows-release/bin/aerodt_uam_manual_v12.dll').Path
# 이 창에서 기존 AeroDT 실행기를 실행한다.
```

Desktop Physical의 이전 자동 모델은 해당 배포 폴더의 `aerodt_uam_pilot.dll`을
같은 환경 변수로 명시하면 된다. 원래 adapter도 통합 증거에 백업했다.
논문용 H2는 `aerodt_uam_pilot_representative1600_h2.dll`, 전방 틸트는
`aerodt_uam_pilot_front_tiltrotor.dll`을 명시한다.

초기 Live Twin 시험은 전방 틸트 시험의 KP2A 기대값을 일반 기체에 그대로 적용해
표시 식별자 판정이 실패했다(`20261007T040614Z-8cdb02e2`). 일반 기체의 올바른
기존 외형은 `projectairsim_airtaxi`다. 잘못 KP2A를 사용한 최초 재생 화면/영상도
수동 실행의 `discarded_front_only_visual`에 보존하고 최종 증거에서 제외했다.
네 로터 관측을 무시하던 재생 경로를 수정하고, ID별 덕트/로터 각도 전달 회귀시험을 추가했다.

## Physical와 화면 검증

최종 Physical HTTP→Live Twin 실행 `20261007T041402Z-2fbdd7bd`는230회 개별
actuator 관측 대조,994 packet 수락·거부0, 실제 최대89.95°를 확인했다.
누락6/coalesced149를 함께 남겼다. 추정 위치 RMSE(N/E/H)는
1.451/0.336/0.558 m로 정보성 지표이며 비행제어 합격과 별개다.
이 연동 시험은 C:\AeroDT의 현재 publisher로 수행했다. Desktop 배포는 새 DLL의
기본 선택과1,600 kg·4로터·4틸트 readback까지 확인했다. Desktop 기존 publisher 전체를
새 서버 소스로 교체하지 않았으며, 그 배포판의 새 관측 계약 전체 연동은 별도 범위다.

최종 흰 배경 호버/중간/순항 PNG와813.96 s 전체 비행의8배속 WebM을 수동 비행
실행 폴더에 저장했다. 영상은VP9,1280×720,101.682 s이다. 1280/1920/700/540px에서
가로 넘침이 없고 브라우저 오류·경고0. 검증 탭/viewport/연구 서버는 정리했고
사용자8766 서버는 유지했다.

## 검증 범위

무풍 명목55 m/s와 제한된 조종 입력에서 확인했다. 저장 항로는 실제 저장된18개
경로점이지만 DEM을 연결하지 않아 지형/장애물 간격은 미검증이다. 경로 최대143 m
이탈은 고정150 m 연구 기준 안에 있지만 여유가 작다. 돌풍, 고장, 공력 불확실성,
전체 수동 입력 조합,55 m/s 완전 틸트 복수 운항 및 센서 추정값 기반 제어는 미검증이다.
Physical→Twin 관측 전달/추정 결과는 비행 제어 성능과 별도로 기록한다.
