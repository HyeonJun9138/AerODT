# 기체별 동역학·제어기 연결 및 운용 속도 검증

2026-10-07. KP2A와 나머지 UAM 기체의 모델 선택을 분리하고 자동·수동·AP·Physical
실행에 연결했다. 사용자 운용 설정 130 kt를 두 모델에 전달하여 실제 native 시뮬레이션에서
66.87772 m/s 도달 및 유지를 확인했다. 모델별 40/55 m/s 상한은 적용하지 않는다.

## 선택 구조

| 화면 기체 | 선택 모델 | 질량 | 로터 / 틸트 | 제어기 |
| --- | --- | ---: | --- | --- |
| KP2A | front_tiltrotor_uam/0.2.0 | 1,600 kg | 4 / 전방 2 | front-tiltrotor-wrench-v3 |
| 나머지 등록 13종 | tiltrotor_uam/conventional1600/0.1.0 | 1,600 kg | 4 / 전체 4 | model-based-tiltrotor-h2-operational-v1 |

`digital_twin/model_library/packages/vehicles/air/flight_model_bindings.json`에서
14개 외형 ID를 명시적으로 연결한다. 현재 다른 제조사 외형도 공통 쿼드 틸트 연구
동역학을 사용하며 해당 제조사 실기체의 검증 모델을 뜻하지 않는다.
미등록 기체나 누락된 바이너리는 오류로 표시한다.

계획에는 패키지·버전·제어기 식별자를 저장한다. 단일 CLI, 기체별 native pilot,
수동/AP가 같은 패키지를 선택한다. 미래에 기체별로 변경할 때는 새 버전 패키지의
질량·관성·공력·actuator·controller 설정과 manifest를 작성하고 binding 및 해당
native target을 추가한다. 패키지 식별/힘 계산/자동·수동 임무 시험을 함께 추가한다.
새 골격이면 Airframe·topology·SimpleFlightMixer 선택과 패키지 검사를 함께 확장한다.
좌석 수의 기존 기본값보다 명시적인 기체 ID가 우선한다.

로터 힘은 actuator가 계산하고 제어 배분은 SimpleFlightMixer 한 곳에서 수행한다.
전방 모델의 후방 두 로터는 실제 틸트 0을 유지하며 필요한 추력을 계속 낸다.
물리 적분 순서와 runtime의 상태 소유권, 기존 H2/10 kg 연구 결과는 유지했다.
도착 경로 변경은 같은 기체 handle과 모델을 유지하며 예측 캐시는 모델별로 분리한다.
계약 변경의 상세 근거는 [ADR](../adr/20261007_vehicle_model_bindings.md)에 있다.

## 운용 속도와 시험 결과

저장된 운용 설정은 순항 130 kt, taxi-out 2.6 kt, taxi-in 3 kt, 수직 속도 500 fpm,
착륙 수직 속도 300 fpm이다. 설정값 자체를 수정하지 않았다. 자동 계획/다중 운항/
예측/수동 레버/AP로 이 설정을 전달한다. 40/55 m/s는 과거 시험점을 뜻하는
`tested_cruise_mps`이며 명령 상한으로 사용하지 않는다.

130 kt 직진 검증은 45초 이륙 후 200초 고정익 속도 명령을 적용했다. 마지막 20초
속도 오차 0.25 m/s 이하를 검사했다. 두 모델 모두 실제 틸트 약 90°로 도달했다.

| 항목 | KP2A 전방 틸트 | 일반 쿼드 틸트 |
| --- | ---: | ---: |
| 명령 속도 | 66.87772 m/s | 66.87772 m/s |
| 최종 실제 속도 | 66.87772 m/s | 66.87772 m/s |
| 마지막 20초 최대 속도 오차 | < 0.000001 m/s | < 0.000001 m/s |
| 천이 중 최대 고도 오차 | 0.667 m | 2.405 m |
| 최종 고도 오차 | 0.005 m | 0.221 m |
| 최종 실제 틸트 | 90.000° | 89.954° |

명목 무풍 시뮬레이션 결과다. 이 수치를 모든 속도·기상·고장 조건의 비행 가능
영역으로 확장하지 않는다. 요구 속도는 그대로 전달하며 실제 추력·자세 여유에
따른 미달 여부는 물리 응답으로 평가한다. 선회·접근·역천이의 감속은 유지한다.
AP 90 m/s 입력은 절단 없이 전달됨을 별도로 검사했으며 90 m/s 추종 비행을
검증한 것으로 분류하지 않는다.

공유 단일 임무 fixture 5,696.2 m의 이륙→천이→순항→복귀→착륙도 두 모델 모두
완료했다. 실제 비행 구간 시간은 전방 412.82초/쿼드 422.07초, 최대 틸트는
90.00°/89.95°다. 이 경로의 최대 속도는 52.77/52.72 m/s이며 경로 구간의 선회·
접근 감속 때문에 130 kt까지 가속하지 않았다. 위 직진 시험으로 속도 절단 여부를
별도로 검증했다. 지상 주행·충전 구간은 기존 계획 적분이며 공중 native 비행과 구분한다.

혼합 fleet는 두 종류가 동시에 비행한 뒤 목적지 FATO를 600초 폐쇄했다. 두 기체
모두 대기 후 착륙하여 2/2편 완료, pilot 실패 0, 문제 0, 합계 대기 798.1초였다.
동일 기체의 목적지 pad 변경 회귀도 실제 native handle로 통과했다.
수동 시험은 호버·기존 시험 속도 순항·AP·역천이·착륙·0% 출력 차단을 포함한다.

이전 저장 실항로 양방향 비행·응답 행렬·영상은
[전방 틸트 보고서](20261007_front_tiltrotor_tuning.md)와
[일반 1,600 kg 보고서](20261007_conventional1600_manual.md)에 보존한다.
그 문서의 40/55 m/s는 당시 시험 조건이며 현재 운용 상한을 의미하지 않는다.

## 자동시험과 실제 화면

| 검사 | 최종 결과 | 근거 로그 |
| --- | --- | --- |
| Release 전체 빌드 | 성공 | operating_speed_build_final.log |
| CTest | 20/20 PASS | ctest_operating_speed.log |
| 기체별 실제 native 자동·수동·관측·속도 전달·CLI/DLL 궤적 | 10/10 PASS | native_operating_speed.log |
| 실제 native 도착 경로 재배정 | 4/4 PASS | arrival_deployed_final.log |
| Python 관련 회귀 | 180 PASS, 기존 실패 1 | python_final_verified.log |
| 전체 브라우저 Node | 2,594 PASS / 2,603, 기존 실패 9 | browser_operating_speed.log |
| 실제 Cesium | 기체별 모델/제어기 표시, 혼합 비행 표시, 콘솔 오류·경고 0 | 화면 및 JSON |

Python 잔여 실패는 `test_stop_during_whole_schedule_seek_closes_engine_before_single_mode`다.
비동기 준비를 고정 횟수로 기다리는 기존 시험이며 변경 전 모듈에서도 같은 이름으로
재현했다(`physical_baseline.log`). Node는 시작 시점의 9개 실패명과 최종 실패명을
비교하여 추가 실패가 없음을 확인했다(`browser_failure_comparison.json`).
전체 시험 성공으로 표시하지 않는다. 초기 CLI/DLL 착륙 차이, 모델 전달 누락,
이전 DLL의 60 m/s 거절 및 QA 프로세스의 DLL 잠금 빌드 실패 로그도 보존한다.

Physical 검증은 두 모델을 각각 native로 60초 진행하여 생성한 센서를 JSON으로
직렬화하고 wire 검사와 실제 Live Twin sensor fusion에 넣었다. 추정 entity의 질량,
제어기, 틸트 수와 개별 actuator 관측을 확인했다. 이번 시험은 같은 프로세스에서
통신 직렬화/융합까지 검사했으며 Desktop의 실제 네트워크 연결·HTTP 전송 시험과
구분한다. 추정 정확도는 제어 추종의 합격 지표로 사용하지 않는다.

최종 UI는 1280×800, 1920×1080, 700×900, 540px에서 기체 설명과 제어기 표시를
검토했다. 새 모델 영역에 가로 잘림이 없고 `속도는 운용 설정 적용`으로 표시한다.
기존 540px 공용 상단 버튼 근접 문제는 이번 변경 대상 밖이다.
초기 `kp2a_*.png`/`quad_540.png`는 속도 정책 수정 전 증거로 보존하며 최종 화면은
`*_operating_speed_*.png`다. `kp2a_flight_1280.png`는 모델 연결 후 실제 혼합 운항
표시이며 최종 130 kt 직진 시험 화면으로 사용하지 않는다.

## 원시 기록과 재현

증거 묶음: `data/workspace/logs/runs/20261007T070037Z-5373722c/evidence.json`.
명령 및 원시 결과는 Data RunLogger의 다음 실행 폴더에 있다.

| 검증 | 전방 틸트 run ID | 쿼드 틸트 run ID |
| --- | --- | --- |
| 수동 전체 비행 | 20261007T072228Z-b36deaa2 | 20261007T072251Z-941dc727 |
| 단일 임무 | 20261007T072254Z-5310c745 | 20261007T072337Z-721f9168 |
| Physical 관측→Twin | 20261007T072404Z-d885cee4 | 20261007T072409Z-d57488f3 |
| 130 kt 직진 | 20261007T072534Z-170f125c | 20261007T072556Z-70699690 |

혼합 fleet는 `20261007T072307Z-2e9e4d6d`의 `acceptance.json`과 `events.jsonl`에 있다.
모든 경로의 기준은 `data/workspace/logs/runs`다. 그래프는 명령 속도·실제 속도,
고도 오차, 앞/뒤 실제 틸트를 원시 관측에서 다시 생성한다.

```powershell
Set-Location C:\AeroDT
$py = 'project_support/environment/web_venv/Scripts/python.exe'
$cmake = 'C:/Program Files/Microsoft Visual Studio/2022/Preview/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe'
$ctest = $cmake.Replace('cmake.exe','ctest.exe')
$env:PYTHONUTF8 = '1'
& $cmake --build project_support/build/front_tilt --config Release --parallel
& $ctest --test-dir project_support/build/front_tilt -C Release --output-on-failure
& $py -m pytest project_support/tests/validation/test_vehicle_model_native.py -q -s
& $py -m pytest project_support/tests/web_live/test_vehicle_model_bindings.py project_support/tests/web_live/test_arrival_retarget_native.py -q
& $py project_support/tests/validation/vehicle_binding_fleet_probe.py --restrict
& $py project_support/tests/validation/vehicle_operating_speed_probe.py --knots 130
& $py project_support/tests/validation/plot_vehicle_operating_speed.py data/workspace/logs/runs/20261007T072534Z-170f125c data/workspace/logs/runs/20261007T072556Z-70699690 --output data/workspace/logs/runs/20261007T070037Z-5373722c/operator_speed_comparison.png
node --test project_support/tests/web_live/browser/*.test.mjs
```

위 native 검사는 기본 배포 bundle을 사용한다. 빌드 폴더를 직접 시험하려면 현재
PowerShell 세션에 `AERODT_NATIVE_MODEL_DIRECTORY`를 해당 `bin/Release` 절대 경로로
지정한다. 설정 시 그 폴더만 사용하며 다른 폴더로 fallback하지 않는다.

## 적용 및 기존 모델 선택

6개 모델별 pilot/manual DLL 및 flight runner EXE를
`project_support/build/aerodt/windows-release/bin/vehicle_models`에 배치했고 빌드본과
SHA256을 대조했다. 기존 실행 중인 프로세스가 사용하는 바이너리는 덮어쓰지 않았다.
운영 8766 서버 PID 45964와 사용자의 일시정지 운항(공중 9대)을 유지했다.
새 버전은 운항을 마친 뒤 서버 재시작 및 새 계획 생성부터 적용된다.

```powershell
# 사용 중인 운항을 종료한 뒤 실행
Set-Location C:\AeroDT
& project_support/environment/web_venv/Scripts/python.exe -m user_application.apps.web_dashboard.launcher --restart
```

새 화면에서 KP2A를 고르면 전방 틸트, AirTaxi를 포함한 다른 기체를 고르면 쿼드
틸트가 선택된다. 과거 저장 단일 계획은 새 모델 식별자를 포함하도록 다시 저장한다.
논문 H2 및 10 kg 연구 시험은 각 기존 DLL/CLI를 명시해 실행할 수 있다. 예를 들어
연구 도구의 `--library .../aerodt_uam_pilot_representative1600_h2.dll`을 사용한다.
기체별 운항 factory는 legacy 전역 DLL 환경 변수로 모델을 몰래 바꾸지 않는다.
새 운항에서 기존 일반 모델로 돌아가려면 AirTaxi(쿼드 1,600 kg)를 선택한다.

Desktop `Start-UAM-Physical.ps1`은 C:\AeroDT의 소스/모델을 사용하면서 기존 Desktop
`physical_uam/data/workspace`의 설정과 비행 자료를 유지하도록 연결했다.
`-SourceRoot`로 코드 경로를 명시할 수 있다. 현재 8770은 실행하지 않았다.
이 launcher 변경만 복구하려면 다음 백업을 원래 파일로 복사한다.

```powershell
Copy-Item -LiteralPath 'C:\AeroDT\data\workspace\logs\runs\20261007T070037Z-5373722c\Start-UAM-Physical.before.ps1' -Destination "$env:USERPROFILE\Desktop\AeroDT\Start-UAM-Physical.ps1"
```

H2 기준 헤더 SHA256은
`5e87ca415b3dcb96e823fd30d2f11c8eb574fe21440d2587403eb6812664acce`로 유지됐다.
논문 원고, FastSim, AI 학습 코드와 기체 추력·날개 면적을 변경하지 않았다.
격리 QA 18775 서버와 검증 탭/viewport를 정리했다.
