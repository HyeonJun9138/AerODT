# 전방 2로터 틸트 1,600 kg 구현·검증 결과

최신 제어기는 `front-tiltrotor-wrench-v2`다. 추가 안정화, 실제 여의도↔잠실
항로 양방향 비행과 최종 검증 결과는
[추가 튜닝 보고서](20261007_front_tiltrotor_tuning.md)를 참고한다.
아래 내용은 최초 구현 시점의 결과와 실패 기록으로 보존한다.

2026-10-07, PC81. **별도 선택 모델로 구현했고, 명목 40 m/s·전방 90° 천이/복귀와
수직 착륙을 확인했다.** 55 m/s 동적 비행, 바람·고장·모델 불확실성은 미검증이다.
복수 기체 운항 시험은 최대 틸트 14° 미만의 해당 경로에 한정한다.

통합 증거: [evidence.json](../../../data/workspace/logs/runs/20261006T204137Z-246200a9/evidence.json).
원시 로그는 각 run의 `events.jsonl`, 실행 조건·지문은 `manifest.json`, 수락 결과는
`acceptance.json`이다. 실패 기록도 같은 Data 저장소에 보존했다. 아래 run ID는
UTC 이름이며 문서 날짜는 KST다.

## 기준선과 실행 관계

- PC73의 `D:\AeroDT` H2 소스와 v7.7 시험 자료를 실제로 받아 대조했다. 작업 시작 시
  PC81의 두 배포에 보정 H2가 있다고 가정하지 않았다. 두 PC의 기준 Git HEAD는
  `dddd0f15d4257d158acdc4c0c9f60bd8664bc0b6`이며 H2 변경은 별도 로컬 변경이었다.
- C:\AeroDT에 H2 소스를 반영하고 기존 네 로터 틸트의 고도·North·East·yaw·55 m/s
  천이 CSV **5개 전부 바이트 일치**를 확인한 뒤 전방 모델을 개발했다. 최종 빌드에서도
  동일했다. [SHA-256 대조](../../../data/workspace/logs/runs/20261006T204137Z-246200a9/checks/h2_final_parity.json),
  [H2 재현 CSV](../../../data/workspace/logs/runs/20261006T204137Z-246200a9/baseline/final_h2_transition.csv).
- H2 모델 헤더 지문은 `5e87ca415b3dcb96e823fd30d2f11c8eb574fe21440d2587403eb6812664acce`다.
  기존 논문 원고, FastSim, AI 학습 코드를 변경하지 않았다. 외부 연구 자료는 Git 제외 영역에 보존한다.
- Desktop의 AeroDT/physical_uam은 구형 10 kg 독립 배포다. 기존 exe·실행기·설정을
  덮어쓰지 않았다. Desktop의 `project_support/front_tiltrotor/start_front_tiltrotor.ps1`은
  C:\AeroDT의 새 연구 실행기를 호출한다. 연구 설정과 포트도 기존 기본 실행과 분리한다.
- 기존 사용자 변경과 실행 프로그램을 보존했다. 소스가 변경된 기존 Web 탭은 사용자가
  새로고침할 때 새 renderer 모듈을 읽는다. 사용자 탭과 기본 서버를 재시작하지 않았다.

## 모델과 제어 경계

| 항목 | 기존 보정 H2 | 새 전방 틸트 |
| --- | --- | --- |
| 패키지 | `tiltrotor_uam/representative1600_v77` | `front_tiltrotor_uam/0.1.0` |
| 질량 | 1,600 kg | 동일 |
| 관성 Ixx/Iyy/Izz | 3794.9007 / 5595.2673 / 8846.5667 kg·m² | 동일 |
| 로터 직경 / 최대 회전수 | 2.8453689 m / 1600 rpm | 동일 |
| 단일 로터 최대 정지 추력 | 약 6,276.256 N | 동일 |
| 주익 면적 | 20 m² | 동일 |
| 로터 / 틸트 수 | 4 / 4 | 4 / 2 |
| ControllerKind | `model_based_tiltrotor_h2` | `front_tiltrotor` |
| 제어 모델의 방향 입력 | 기준 H2 평균 틸트 | 각 로터의 실제 회전 |
| 후방 로터 | 함께 틸트 | body 수직, 순항 정지 기능 없음 |

`Airframe`이 토폴로지의 출처이고 manifest·컴파일된 구성·mixer가 같은 4/2 구성을
검사한다. FL/FR/RL/RR ID와 실제 FRD 장착 좌표를 함께 검증하며 배열을 뒤집는 시험도
통과했다. 전방 틸트 명령은 후방 추력 방향을 바꾸지 않는다.

Runtime은 현재 상태와 actuator를 소유하고, 제어기는 typed goal에서 물리 단위의
힘/모멘트 요구를 만든다. `SimpleFlightMixer` 안의 `WrenchMixer`가 현재 기하·동압의
효과 행렬과 출력 한계로 네 추력 및 조종면을 배분한다. rotor 예측과 실제 actuator는
같은 힘·위치 모멘트·반작용 토크 계산을 사용한다. Runtime에 별도 배분 로직은 없다.

구동기 속도는 5°/s로 제한한다. 후보 틸트는 속도, 실제 날개 양력, 잔차와 제어 여유로
허용하며, 실속 가지를 넘는 trim 및 급한 감속은 제한한다. 물리 적분 순서를 유지했고
비행 중 위치·속도·자세를 목표값으로 대입하지 않는다. 지상 접촉/택시의 기존 동작은 유지했다.

기체별 수치 설정은 모델 패키지, 제어 알고리즘은 simulation/control, 선택·수명주기는
runtime, 임무 goal은 application에 둔다. 새 동역학 엔진이 요청되면 기존 typed
state/wrench 계약에 맞춰 추가한다. 현재 다른 엔진을 가장하는 빈 구현은 없다.
현재 fleet 실행기는 주입한 하나의 library를 사용하므로 **서로 다른 모델을 섞은 fleet 선택 UI는
이번에 추가하지 않았다**. per-flight `FlightPilot(library, ...)`가 향후 선택의 연결 지점이다.
상세 결정과 API 호환은 [ADR](../adr/20261007_front_tiltrotor_preparation.md)에 기록했다.

## 정적 평형 조사

공기밀도 1.225 kg/m³, 무풍, roll/yaw 0°, pitch −20~20° 탐색, 잔차 5 N/5 Nm 이하를
사용했다. 아래 O는 이 정적 모델에서 평형 해를 찾았다는 의미다. 실속 여유·시간 연속 경로와
외란 안정성까지 보장하지 않는다. 전체 수치와 포화 경계는
[envelope.csv](../../../data/workspace/logs/runs/20261006T201609Z-a23fb630/envelope.csv)에 있다.

| 속도 m/s \ 전방 틸트 | 0° | 15° | 30° | 45° | 60° | 75° | 90° |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | O | O | O | X | X | X | X |
| 10 | O | O | O | X | X | X | X |
| 20 | O | O | O | X | X | X | X |
| 30 | O | O | O | O | O | O | X |
| 40 | O | O | O | O | O | O | O |
| 50 | O | O | O | O | O | O | O |
| 55 | X | O | O | O | O | O | O |

35/49 가능. 0~20 m/s의 큰 틸트에서는 제한 자세 안의 힘 평형과 pitch 모멘트를 동시에
만들 수 없었다. 저동압에서 조종면의 효과가 작고, 10~20 m/s 실패점은 조종면 한계도
활성화된다. 로터 최대 추력 증가로 처리하지 않았다. 30 m/s·90°는 조종면 한계에서
약 7.2 N/45.9 Nm 잔차가 남았다. 55 m/s·0°는 네 로터가 모두 상한이고 약 113.6 N의
힘 잔차가 남았다. 탐색 범위 밖의 해까지 없다는 증명으로 해석하지 않는다.

![평형 가능 영역](../../../data/workspace/logs/runs/20261006T201609Z-a23fb630/envelope.png)

이 결과를 바탕으로 실제 가속과 날개 양력이 확보되는 40 m/s 경로를 검증했다.
50/55 m/s의 정적 O를 해당 속도의 비행 성공으로 표시하지 않았다.

## 고도·저속 응답과 기존 모델 비교

150 m 호버에서 40 s에 계단 명령, native dt=4 ms, 90 s까지 원시 tick을 기록했다.
정착은 5% 범위에 들어간 후 마지막까지 최소 5 s 유지해야 한다.
고도는 overshoot≤10%·20 s, 나머지는 ≤20%·25 s의 사전 기준을 그대로 적용했다.

| 명령 | 전방 overshoot | 전방 정착 s | H2 정착 s | 판정 |
| --- | ---: | ---: | ---: | --- |
| 고도 150→160 m | 0.1804% | 8.892 | 8.892 | 통과 |
| North 0→5 m/s | 0.0018% | 8.840 | 9.840 | 통과 |
| East 0→2 m/s | 0% | 9.372 | 9.828 | 통과 |
| Yaw 0→10° | 0% | 4.748 | 4.748 | 통과 |
| North 0→−5 m/s | 0% | 8.856 | 별도 재현 비교 없음 | 통과 |
| East 0→−2 m/s | 0% | 9.372 | 별도 재현 비교 없음 | 통과 |
| Yaw 0→−10° | 0% | 4.748 | 별도 재현 비교 없음 | 통과 |

East 최종 오차는 약 0.0274 m/s이다. 허용 범위 안의 오차이며 0으로 표현하지 않는다.

![동일 명령 비교](../../../data/workspace/logs/runs/20261006T204137Z-246200a9/comparison.png)

## 천이와 포화

| 시험 | 최대 고도 오차 m | 복귀 고도 오차 m | 복귀 속도 오차 m/s | 최대 실제 틸트 | 판정 |
| --- | ---: | ---: | ---: | ---: | --- |
| 40 m/s 완전 천이·복귀 | 0.01464 | 0.000000144 | 0.0000790 | 90° | 통과 |
| 30 m/s·45° 상한 | 0.01130 | 0.000000145 | 0.0000773 | 45° | 부분 틸트 성공 |
| 급한 역천이 요청 | 0.01317 | 0.000000040 | 0.0000112 | 89.92° | 제한된 가감속으로 통과 |

고도 기준 5 m/복귀 1 m, 복귀 속도 0.25 m/s를 유지했다. 완전 천이는 89° 이상을
53.852 s 유지하고 fixed-wing 진입/복귀 각 1회였다. 부분 시험은 모드 전환이 없으며
완전 순항 성공으로 합산하지 않는다. 고도 최대 오차는 명령 시작 이후의 기준 구간이다.
초기 hover 준비 구간도 원시 로그와 그래프에 남아 있다.

H2의 55 m/s 천이 고도 오차 3.1963 m와 이번 40 m/s의 0.01464 m는 **서로 다른
속도·천이 경로**의 결과다. 같은 조건의 우열 비교로 쓰지 않는다.

포화가 없는 시험은 아니다. 220 s 전체 기록 기준으로 다음을 확인했다.

- 정상 천이: 후방 두 로터 각각 하한 58.752 s. 하한 명령 0.02에서 약 126 N/226 rpm을
  유지한다. 조종면 각각 wing 하한 8.304 s·상한 10.952 s, elevator 하한 0.536 s·상한
  1.380 s. 최대 allocation 잔차는 힘 116.49 N, 모멘트 18.52 Nm다.
- 급복귀: 최대 잔차 1,531.85 N/4,742.00 Nm. 후방 하한 각각 13.620 s,
  전방 하한 각각 0.080 s, elevator 상한 2.072 s. 급한 요청은 그대로 실현되지 않고
  명령 가감속 제한을 거친다.
- ±10° yaw step: 해당 회전 방향의 로터 두 개가 각각 0.040 s 상한이며 순간 모멘트
  잔차 최대 5,287.08 Nm. 수평 step도 기체가 기울기 전 요구 전방/측방 힘의 잔차가 있다.
- 모든 10개 응답의 allocation 비수렴 tick은 0이다. 각 run의 `acceptance.json`에
  로터·조종면별 상/하한 시간을 전부 저장했다. 실제 틸트와 command는 다른 필드다.

![전체 명령과 응답](../../../data/workspace/logs/runs/20261006T201543Z-6ed01303/response.png)
![개별 추력과 실제 틸트·양력·모멘트·포화](../../../data/workspace/logs/runs/20261006T201543Z-6ed01303/actuators.png)

## 실제 운항·관측·화면

| 계층별 시험 | 증거 run | 결과 |
| --- | --- | --- |
| 단일 native 버티포트 간 비행 | `20261006T202815Z-c9cc38ac` | 5 km 경로, 90° 천이, 342.176 s에 수직 착륙 |
| 단일 30 s 대기 후 착륙 | `20261006T200911Z-6a4da702` | 대기 150관측, 379.560 s 착륙 |
| 실제 native 2대 정상 운항 | `20261006T201849Z-b1dbd6aa` | 2대 착륙, 조종사 실패·운항 문제 0 |
| 목적지 FATO 전부 600 s 폐쇄 | `20261006T202237Z-beedec67` | 실제 대기 관측 후 재개, 2대 후속 착륙, 실패 0 |
| 실제 HTTP Physical→Live Twin | `20261006T203029Z-3512a0f0` | 981 packet 수락, 관측 비교 230회, 거부 0 |

복수 운항 경로의 기체별 최대 틸트는 13.95°/9.43°였다. 두 기체가 동시에 공중에 있는
상태와 최종 착륙장 독점권을 확인했지만, 두 대의 90° 순항 운항 증거로 쓰지 않는다.

Physical은 실제 native library를 실행했고 기존 센서 모델에서 GNSS/AHRS/기압/IMU와
로터별 관측을 생성했다. 별도 loopback HTTP를 기존 `PhysicalInput`이 수신했다.
Live Twin은 `estimated` 항법 상태와 불변 actuator 관측을 내보냈다. 최대 전방 관측
89.9998°, 후방 0° 및 KP2A 선택이 확인됐다. stochastic 전송의 손실 6 packet,
coalescing 162건을 숨기지 않았다. 추정 위치 RMSE N/E/height 약 1.199/0.359/0.578 m는
정보성 결과이고 비행체 제어 시험의 고도 오차에 합치지 않는다.

실제 CesiumJS와 저장소의 KP2A GLB를 띄워 전방 나셀 두 개를 실제 actuator 각도에,
네 프로펠러를 개별 회전수에 연결했다. 미연결 부품 0, 콘솔 오류/경고 0이었다.
1280×720, 1920×1080, 700px·540px에서 기체·숫자·버튼 배치와 가로 넘침 없음을 확인했다.
작은 화면에서는 문서의 세로 스크롤을 사용한다. 검증 탭과 임시 viewport는 정리했다.
아래 영상은 342.176 s 전체 native 로그를 8배속으로 재생한 흰 배경 기체 중심 관측 영상이다.
물리 계산과 시각 재생은 별도이며 renderer가 runtime을 조종하지 않는다.

- [호버 PNG](../../../data/workspace/logs/runs/20261006T202815Z-c9cc38ac/hover.png)
- [중간 틸트 PNG](../../../data/workspace/logs/runs/20261006T202815Z-c9cc38ac/middle.png)
- [순항 PNG](../../../data/workspace/logs/runs/20261006T202815Z-c9cc38ac/cruise.png)
- [전체 비행 WebM](../../../data/workspace/logs/runs/20261006T202815Z-c9cc38ac/flight.webm)

## 자동시험과 미통과 기록

Release 빌드 성공. CTest 20/20 통과. 관련 Python 54통과·1실패·경고1,
추가 표적 Python/native 최종착륙 20통과·경고1. 전체 브라우저 2,577통과·10실패이며
실패 이름이 작업 전 baseline과 같다. Python 실패는
`test_stop_during_whole_schedule_seek_closes_engine_before_single_mode`이고,
이번에 변경한 Python 모듈을 HEAD 구현으로 교체한 별도 과정에서도 동일한 준비 중 시간초과를
재현했다. 이 기존 실패를 이번 기능의 통과로 지우지 않았다.

제어 설정을 패키지로 옮긴 마지막 정리 이후 10개 시험의 모든 tick 메시지를 다시 생성해
**322,500 tick 전부 바이트 동일**함을 확인했다:
[재현 대조](../../../data/workspace/logs/runs/20261006T203705Z-fbe7f76f/acceptance.json).
H2의 5개 CSV도 마지막 native 재빌드에서 다시 바이트 동일했다.

다음 개발 중 미통과 자료를 보존했다. 초기 경로/급복귀에서 제어 권한 부족 및 실속 평형
가지 사이의 이동이 나타났고, 감가속 목표 제한과 실속 안쪽 trim 선택으로 수정했다.
중간 후보의 East 응답과 부분 틸트 실패도 지우지 않았다.

- `20261006T195527Z-d5025162`: 초기 native 경로 실패
- `20261006T200104Z-609f9244`: 초기 급복귀 실패
- `20261006T200308Z-56d0d37f`: 가감속 제한만 적용한 중간 경로 실패
- `20261006T201352Z-b99f1644`: East/부분 틸트 기준 미통과 후보

수락 계약 SHA-256:
`bba41c004f3a4ad71d53f33ee9e1c4da74efc93150936a8697cb4a6d5856be86`.
시험 후 기준을 낮추지 않았다. 표면 지연, 하한에 붙는 후방 추력, 순간 포화와 큰 급복귀
모멘트 잔차 때문에 명목 응답의 작은 오차를 모든 운용조건의 여유로 확대하면 안 된다.

## 실행·재생성·복귀

아래 명령의 기준 디렉터리는 `C:\AeroDT`다. CMake/CTest/Node가 PATH에 있어야 한다.
기존 VS 2022 환경, `project_support/environment/web_venv`를 사용한다.

```powershell
cmake -S . -B project_support/build/front_tilt -G "Visual Studio 17 2022" -A x64
cmake --build project_support/build/front_tilt --config Release
ctest --test-dir project_support/build/front_tilt -C Release --output-on-failure

$probe = 'project_support/build/front_tilt/user_application/apps/uam_vehicle_probe/Release/aerodt_uam_vehicle_probe.exe'
$dll = 'project_support/build/front_tilt/bin/Release/aerodt_uam_pilot_front_tiltrotor.dll'
$python = 'project_support/environment/web_venv/Scripts/python.exe'
$plotPython = 'project_support/environment/front_tilt_validation/Scripts/python.exe'
# 새 환경일 때만:
& $python -m venv project_support/environment/front_tilt_validation
& $plotPython -m pip install -r project_support/tools/front_tiltrotor_plot_requirements.txt

& $python project_support/tools/validate_front_tiltrotor_package.py --probe $probe
& $plotPython project_support/tools/run_front_tiltrotor_validation.py --executable $probe
& $python project_support/tools/run_front_tiltrotor_mission.py --library $dll
& $python project_support/tools/run_front_tiltrotor_mission.py --library $dll --hold
& $python project_support/tests/validation/front_tiltrotor_operational_probe.py --library $dll
& $python project_support/tests/validation/front_tiltrotor_operational_probe.py --library $dll --restrict
& $python project_support/tests/validation/front_tiltrotor_live_probe.py --library $dll

# 명시적 선택 모델로 Physical 콘솔 실행. Ctrl+C로 종료한다.
.\project_support\tools\start_front_tiltrotor_physical.ps1 -Idle

# 기존 원시 로그의 그림만 다시 생성:
& $plotPython project_support/tools/evaluate_vehicle_probe.py data/workspace/logs/runs/20261006T201543Z-6ed01303
& $plotPython project_support/tools/plot_front_tiltrotor_envelope.py data/workspace/logs/runs/20261006T201609Z-a23fb630
& $plotPython project_support/tools/plot_front_tiltrotor_comparison.py --suite data/workspace/logs/runs/20261006T201533Z-cdfd7308 --baseline data/workspace/logs/runs/20261006T204137Z-246200a9/baseline --output data/workspace/logs/runs/20261006T204137Z-246200a9/comparison.png
& $python project_support/tools/serve_front_tiltrotor_review.py --run data/workspace/logs/runs/20261006T202815Z-c9cc38ac
```

연구 Physical은 기본 18772, 흰 배경 검토 화면은 18771 포트다. 기존 8770/8766을
바꾸지 않는다. Physical의 Connection PC 설정이나 기존 Twin의 수신 주소를 자동으로
덮어쓰지 않는다. 기존 모델 복귀는 연구 프로세스 종료 후 기존 실행기를 사용하는 것이다.
H2를 별도로 실행하려면 같은 폴더의 `aerodt_uam_pilot_representative1600_h2.dll`을
`--pilot-library`에 지정한다. 환경변수를 저장하거나 기본 DLL을 복사 교체할 필요가 없다.
