# FPL000070 경유점 timeout 수정 검증

2026-10-07 PC81, C:\AeroDT. 현재 문제는 수정했고 배포한 동일 파일로 재검증했다. 사용자 1,141편 전체의 하루 운항 완료를 뜻하지 않는다.

## 원인과 변경

UAM0039/FPL000070, 여천·신정2동(VP032) → 일산 선착장(VP026)의 index 4에서 미획득 timeout이 발생했다. 실제 출발 FATO는 이벤트에 기록된 F3이며, 저장 계획의 F1을 그대로 사용하지 않고 F3와 그 route endpoint를 함께 적용해 재현했다. 이전 실행 DLL과 모델 연결 bundle의 수정 전 DLL에서 모두 3,398초 timeout을 재현했다. 화면의 요청 ×6/실효 —와 별개인 native 경로 유도 오류다.

`RoutePilot`의 짧은 급선회 preview가 아직 획득하지 않은 모서리를 지나 다음 경로 뒤로 향하던 문제를 수정했다. 현재 획득 영역 안쪽으로 유도하고 기존 rotor-supported 선회 감속 의도에 맞춰 전방 틸트 요청도 구분한다. 획득 거리나 timeout은 늘리지 않았다.

동일 항로를 KP2A로 확인하면서 약 45° 부분 틸트 복귀 정지도 발견했다. 조종면 여유가 부족한 현재 상태에서, 물리 출력 범위 안의 힘·모멘트 평형을 유지하며 여유를 회복하는 다음 수직 복귀 각도를 허용했다. 전진 틸트의 완전한 여유 기준은 유지했다. 설명과 결정은 `../adr/20261007_short_corner_capture_and_tilt_recovery.md`에 있다.

질량·추력·날개·관성·기체 선택·물리 적분 순서는 유지했다. 운용 설정의 130 kt(66.87772 m/s)는 유지하고 별도 순항 상한을 추가하지 않았다. 선회·접근 구간에서는 기존 감속 유도를 따른다. 논문 H2/10 kg 기준, FastSim, AI 학습 코드는 변경하지 않았다.

## 문제 항로 실제 비행

| 항목 | 수정 전 일반 쿼드 | 수정 후 일반 쿼드 | 수정 후 KP2A |
|---|---:|---:|---:|
| 최종 결과 | index 4 timeout | 13/13·수직 착륙 | 13/13·수직 착륙 |
| 비행 시뮬레이션 시간 | 3,398 s | 926.100 s | 917.296 s |
| 실제 최고 수평 속도 | 25.22 m/s | 57.09 m/s | 55.60 m/s |
| 실제 최대 전방 틸트 | 0° | 89.95° | 90.00° |
| 순항 목표 구간 고도 오차 최대¹ | 0.548 m | 1.212 m | 0.014 m |
| 최대 절대 pitch / roll | 11.76 / 11.18° | 14.28 / 11.01° | 15.44 / 13.63° |
| 완료 때 수평 속도 | 미완료 | 0 m/s | 0 m/s |

¹ active index 2–9의 0.5초 표본과 계획 고도 339.8 m를 비교했다. 짧은 구간에서 관측한 최고 속도와 130 kt 정속 시험은 다르다. 이번 항로가 충분히 길어 130 kt에 정착했다고 표시하지 않는다. 이전 130 kt 200초 시험 자료는 모델 연결 보고서에 별도로 남아 있다.

KP2A 뒤 로터는 전 구간 0°를 유지한다. 조종면 ±0.524 rad 한계 도달 표본의 합은 216.5초(이륙·상승 25.0, 순항 목표 구간 134.5, 접근 57.0)다. 이는 0.5초 관측 기반 집계이며 연속 정밀 포화 시간이나 모멘트 부족 시간과 같지 않다. 이번 항로 ABI 관측에는 배분 wrench 잔차가 없으므로 잔차가 0이었다고 주장하지 않는다. 평형 진단 scan은 같은 allocator로 별도 기록했다.

## 검증

- 최종 Release build 성공, CTest 20/20 PASS.
- 새 mirror short-corner unit은 수정 전 실패, 수정 후 통과. rotor-supported turn 모드 의도 검사도 수정 전 실패를 보존했다.
- 자동/수동/AP 요청/CLI–DLL 일치/Physical 센서→Live Twin native 10/10 PASS, 기존 Starlette 경고 1개. Desktop Physical 실제 네트워크 재실행은 아니다.
- 배포 DLL로 지리 원점에 독립적인 문제 항로 자동 회귀 2/2 PASS. 모든 index 순서, 물리 접지, 최종 속도, 후방 로터 수직 유지, KP2A 완전 틸트를 확인했다.
- 혼합 2대가 실제 native로 비행하고 목적지 모든 FATO 600초 폐쇄 때 대기한 뒤 모두 착륙. pilot 실패 0, 문제 0, 두 기체 모두 대기 관측.
- 실제 Cesium에서 개별 actuator 값으로 KP2A 호버·중간·순항 화면과 전체 917.296초 임무의 8배속 WebM을 생성했다. 모델 부품 미연결 0, 브라우저 오류/경고 0. 화면 고도는 출발점 기준이며 목적지 지면은 출발점보다 30 m 낮다.
- 이 변경은 native 유도/제어와 연구용 재생 입력 어댑터에 한정한다. 전체 Node/browser 회귀는 새로 돌리지 않았으며 이전 보고서의 기존 실패 9개를 해결했다고 주장하지 않는다.

## 원시 자료와 재현

모든 ID는 `data/workspace/logs/runs` 아래다.

| 자료 | Run ID |
|---|---|
| 사용자 실패 상태·이벤트·900점 궤적 | `20261007T074226Z-4e1ee9c5` |
| 이전 canonical DLL 재현 | `20261007T074740Z-4ff8da8e` |
| 모델 연결 bundle 수정 전 재현 | `20261007T074750Z-97ea80e9` |
| preview만 수정한 KP2A 중단 시험 | `20261007T075025Z-3fe23415` |
| 선회 모드 의도 추가 후 KP2A 중단 시험 | `20261007T075751Z-f61ee788` |
| 최종 쿼드 항로 | `20261007T075802Z-60e2c881` |
| 최종 KP2A 항로·PNG 3개·전체 WebM | `20261007T080152Z-be108b65` |
| 최종 혼합 fleet/시설 제한 | `20261007T080324Z-70983420` |
| 배포본 문제 항로 회귀: quad / front | `20261007T080617Z-d52ce71b` / `20261007T080621Z-1a7f92d6` |
| 배포 백업·해시·그래프·통합 증거 | `20261007T080528Z-a3b811c8` |

중단된 두 시험의 원본 manifest에는 프로세스 중단으로 `running`이 남아 있다. 동반 `review_annotation.json`에 중단 사실을 기록했으며 성공 자료로 취급하지 않는다.

PowerShell, 저장소 루트에서:

```powershell
$env:PYTHONUTF8='1'
# 배포된 두 모델로 현재 로컬 공역 파일에 의존하지 않는 자동 회귀
& project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/validation/test_short_corner_native.py -q -s

# 최종 원시 로그로 비교/actuator 그래프 재생성
& project_support/environment/web_venv/Scripts/python.exe project_support/tests/validation/plot_waypoint_capture.py --before data/workspace/logs/runs/20261007T074750Z-97ea80e9 --quad data/workspace/logs/runs/20261007T075802Z-60e2c881 --front data/workspace/logs/runs/20261007T080152Z-be108b65 --output data/workspace/logs/runs/20261007T080528Z-a3b811c8

# 실제 Cesium 원시 로그 재생: http://127.0.0.1:18771/
& project_support/environment/web_venv/Scripts/python.exe project_support/tools/serve_front_tiltrotor_review.py --run data/workspace/logs/runs/20261007T080152Z-be108b65 --port 18771
```

`probe_waypoint_capture.py`는 당시 실패 비행과 현재 로컬 route/vertiport 정의로 다시 조립하는 도구다. 공역 설계가 바뀐 뒤에는 고정 fixture `fixtures/short_corner_route.json`을 사용하는 자동 회귀를 이용한다. 4 ms native 적분은 유지하고 0.5초/1초 출력 관측만 사용한다.

## 배포와 복귀

운항 중 기체가 없는 `idle` 상태를 확인하고, 수정 전 예측 준비 124/140 상태와 저장 파일 해시를 보존했다. 같은 C:\AeroDT 서버 PID37512는 협조 종료 시간 초과 후 기존 launcher의 식별 검사를 거쳐 종료했다. 여섯 모델별 DLL/CLI를 `project_support/build/aerodt/windows-release/bin/vehicle_models`에 배치하고 SHA256을 대조했다. 기존 interpreter/기본 설정으로 실행기 PID29604를 숨김 실행했고, 기존 launcher가 준비된 웹 환경에 위임한 실제 포트8766 서버 PID33108의 health ready를 확인했다. 운용 설정 파일을 바꾸지 않았다.

사용자는 화면을 새로고침하고 계획을 새로 생성한다. 이전 서버의 진행 중 예측 계산은 이어지지 않는다. 기체별 모델 매핑은 KP2A 전방/기타 쿼드 1,600 kg을 유지한다.

이전 바이너리는 통합 증거 run의 `previous_binaries`에 여섯 개 모두 있다. 운항 종료 후 서버를 중지하고 같은 파일명으로 bundle에 복사한 뒤 기존 launcher를 실행하면 복귀한다. 이 백업에는 이번에 확인한 경유점/부분 틸트 오류가 존재한다. 논문용 H2와 10 kg 선택 파일은 교체하지 않았다.

남은 범위: 모든 1,141편의 종일 운항, 외란·고장·지형 간격, 모든 경로 형상은 미검증이다. 실패 시 전체 pause 정책은 유지하며 실패를 숨기거나 무시하도록 바꾸지 않았다.
