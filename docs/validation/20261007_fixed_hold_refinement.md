# 2026-10-07 고정 대기점 체공 왕복 보정

## 관측과 원인

사용자 화면의 UAM0012를 기존 recorder에서 확인했다. KP2A1600,
FPL000023, VP025 F3→VP032 F2다. 체공으로 기록된 약94.7초 동안 수평
속도가 약0.1~7.9m/s로 반복 변하고, 수평 위치 범위는96.81m였다.
진단 run은 `20261007T110044Z-b0acc8c7`이며 실제 운항 제어 명령을 보내지 않았다.

고정 목표를 주는 native 시험에서도 왕복이 재현됐다. RoutePilot의
clearance hold는 위치 오차로 수평 속도를 만들고 이를0.7m/s²로 변화시킨다.
목표점을 지나도 실제 기체와 직전 명령에는 운동이 남아 있어, 위치 비례
복귀만으로는 지나침과 재복귀가 반복됐다. 대기점 도달 허용 반경이나
시설 배정 변경으로 이 현상을 감추지 않았다.

## 변경

- 운용 KP2A 전방 틸트0.2.0과 일반 쿼드1600의 model package에
  `hold_velocity_damping=1.0`을 둔다. 실제 NED 수평 속도를 빼서 감쇠하고
  그 결과에 기존 체공 속도 상한을 적용한다. 새로운 운용 속도 제한은 없다.
- 해당 값은 `UamRuntimeConfig`→`RoutePilotProfile`로 전달한다.
  CLI/native bridge가 같은 값을 사용하며 hold 분기 한 곳에서 계산한다.
  C ABI/HTTP/관측 형식은 그대로다. ADR은
  `project_support/docs/adr/20261007_fixed_hold_velocity_damping.md`다.
- 수직 제어, 기수 유지, 위치·속도·자세 상태, 적분 순서, mixer와 actuator,
  순항·급선회·수동 제어는 변경하지 않았다.10kg/H2/연구 전방0.1.0은
  기본 감쇠0으로 기존 계산을 유지한다.
- Cesium 로그 검토 화면은 hold_target을 가진 시험을 실제 체공 시험으로
  표시한다. 기존 천이 시험이라는 잘못된 기본 캡션을 이 자료에 사용하지 않는다.

## 같은 조건의 전후 비교

고도50m,8m/s로 이동 중 관측한 현재 위치에 고정 체공 명령을 준다.
180초 후 목표만30m 이동하고120초 유지한 뒤, 원래 임무를 재개해 착륙한다.
실제 물리 적분 간격0.004초, 관측0.5초다. 상태 강제 설정은 없다.

정착 기준은 수평 위치 오차1m와 속도0.25m/s에60초 이내 도달하고
해당 체공 단계가 끝날 때까지 유지하는 것이다. 마지막30초와 수직 오차1m,
임무 복귀·착륙도 검사한다. 기준은 후보 적용 전
`20261007T110353Z-bffb9254/manifest.json`에 기록했다.

| 기체 / 항목 | 보정 전 | 보정 후 |
|---|---:|---:|
| KP2A 최초 정착 | 140.5s | 54.5s |
| KP2A 목표30m 이동 후 정착 | 61.5s | 23.5s |
| 쿼드 최초 정착 | 102.5s | 51.0s |
| 쿼드 목표30m 이동 후 정착 | 40.5s | 16.5s |
| KP2A 최초 최대 수평 편차 | 67.71m | 67.71m |
| 쿼드 최초 최대 수평 편차 | 65.55m | 65.55m |

첫 정지 명령은 이동 중인 현 위치에 주었으므로 물리적 제동 거리가 남는다.
이번 보정은 반복 왕복을 줄였으며 즉시 정지하거나 모든 지나침을 없애지는 않는다.
보정 후 최대 수직 오차는 KP2A0.0012m, 쿼드0.0035m 이내였다.
세 방위0/45/-135도에서 같은 기준을 만족했다.

초기 baseline raw acceptance의 `pass:true`는 마지막30초 유지와 착륙을
판정하던 값이다. 이후 후보와 회귀시험의60초 정착 조건은 만족하지 않는다.
이전 원시 결과를 덮어쓰지 않았고 비교 JSON에60초 기준 실패를 별도로 기록했다.

원시 자료는 모두 `data/workspace/logs/runs` 아래다.

| 자료 | Run ID |
|---|---|
| KP2A 보정 전 / 후 | 20261007T110221Z-ff7113bb / 20261007T110439Z-93edf769 |
| 쿼드 보정 전 / 후 | 20261007T110222Z-25625557 / 20261007T110439Z-a1e5cf85 |
| KP2A 비교 PNG/SVG/JSON | 20261007T111217Z-69912d05 |
| 쿼드 비교 PNG/SVG/JSON | 20261007T111218Z-ad0f62b8 |
| 혼합2대 시설 제한 시험 | 20261007T110619Z-50bdb255 |
| 기존 모델200초 대조 | 20261007T111025Z-11659d30 |
| 배포 전후 SHA256·시험 로그 | 20261007T111358Z-a087a02d |

## 검증

- Release build 성공, CTest20/20 PASS.
- `test_hold_capture_native.py`: 두 모델×세 방위6/6 PASS.
- 디스크 배포 후 환경 경로 override를 제거하고 기본 bundle로 같은6/6 PASS.
- 순항/짧은 선회/모델별 자동·수동·AP·관측 연결:15/15 PASS.
- holding reason/queue/self-hold/closer/backpressure:43/43 PASS.
- 실제 native 혼합2대 시험: 목적지 FATO600초 제한으로 두 기체 모두 대기,
  해제 후 두 기체 모두 접지·운항 완료. pilot failure0, problems0.
- 10kg/H2/연구 전방/운용 쿼드의 기존 hold 없는200초400관측에서 보존 DLL과
  상태·actuator가 완전히 같다. 이는 모든 기체와 외란의 동등성 증명은 아니다.
- 전체 Node: 변경 전후 모두2594/2603 PASS. 기존9개 실패 이름이 같고 새 실패0.
  전체 브라우저 시험을 모두 통과했다고 표시하지 않는다.
- 실제 Cesium에서 native 로그150초와300초의 고도50m·속도0.00m/s·수평 자세,
  네 로터 실측0도·약3923N을 확인했다. 모델 부품 미연결0, 콘솔 오류/경고0.
  `20261007T110439Z-93edf769/hover.png` 및 전체709.3초를8배속 재생한
  `flight.webm`을 저장했다. 이 화면은 실제 native 관측의 재생이며 운영80대
  서버에 보정 제어기를 적용한 화면이라고 주장하지 않는다.

재현 명령(PowerShell, C:\AeroDT):

```powershell
$env:PYTHONUTF8='1'
$env:AERODT_NATIVE_MODEL_DIRECTORY=(Resolve-Path project_support/build/front_tilt/bin/Release).Path
& project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/validation/test_hold_capture_native.py -q -s
& project_support/environment/web_venv/Scripts/python.exe project_support/tests/validation/plot_hold_capture.py --before data/workspace/logs/runs/20261007T110221Z-ff7113bb --after data/workspace/logs/runs/20261007T110439Z-93edf769 --label 'KP2A 1,600 kg'
& project_support/environment/web_venv/Scripts/python.exe project_support/tools/serve_front_tiltrotor_review.py --run data/workspace/logs/runs/20261007T110439Z-93edf769 --port 18771
```

## 반영과 복구

검증한 두 운용 기체의 pilot/manual/runner6파일을
`project_support/build/aerodt/windows-release/bin/vehicle_models`에 반영했다.
각 SHA256은 새 Release와 같다. 교체 전6파일은 같은 위치의
`vehicle_models_before_20261007T111358Z-a087a02d`에 보존했다.
복구는 서버를 정상 종료한 뒤 현재 bundle도 보존하고 이 백업을
`vehicle_models`로 되돌려 실행하면 된다. 다른 빌드/소스 변경을 reset하지 않는다.

운영 PID29436, 시나리오9d3eee8b8683bfc1-8279f8은 재시작하지 않았다.
디스크 교체 후에도 같은 시나리오 playing,80대, pilot failure0이다.
현재 프로세스가 이미 읽은 DLL은 이전 제어기이므로 정상 재실행부터 적용된다.
전일1141편·모든 대기점/외란·고장·실제 Desktop Physical 네트워크는 미검증이다.

종합 증거와 이번 native 변경만 분리한 patch는
`data/workspace/logs/runs/20261007T111658Z-6d4464a9/evidence.json` 및
`scoped_native_changes.patch`에 있다. 서버 재시작은 진행 중 운항을
초기화하므로 사용자에게 선택을 요청했으며, 승인 전에는 수행하지 않는다.
