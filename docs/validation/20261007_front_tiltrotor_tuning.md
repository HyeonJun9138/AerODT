# 전방 틸트형 추가 튜닝과 저장 항로 비행 — 2026-10-07

`front-tiltrotor-wrench-v2`를 전방 선택 모델에 적용했다. 10 kg 기본 모델,
PC73 H2 네 로터 틸트 모델, 기본 실행기·운용 설정, 논문·FastSim·AI 학습 코드는
변경하지 않았다. 질량·관성·최대 추력·날개 면적도 유지했다.

## 개선과 실제 항로 결과

이전 영상에서 보인 흔들림은 실제 피치 진동이었다. 같은 5 km 시험에서 최대
피치 변화율은 **21.48→3.27°/s**, RMS는 **2.872→0.443°/s**로 줄었다.
피치 범위도 **−16.34~21.31°→−3.68~11.76°**로 줄었다.
이 비교는 0.2 s 관측의 차분이며 물리 적분 주기는 양쪽 모두 4 ms다.

| 실제 저장 경로 | 여의도 VP001 → 잠실 VP002 | 잠실 VP002 → 여의도 VP001 |
|---|---:|---:|
| 실행 자료 | `20261007T032516Z-1a776b7b` | `20261007T032516Z-11c83ae1` |
| 경로점 / 관측 간격 | 18 / 0.04 s | 18 / 0.04 s |
| 이륙부터 착륙 완료 | 872.672 s | 862.500 s |
| 최대 활성 경로구간 거리 | 110.74 m | 111.54 m |
| 경로구간 거리 RMS | 16.32 m | 12.63 m |
| 최대 피치 변화율 | 9.05°/s | 3.12°/s |
| 최대 롤 변화율 | 7.04°/s | 7.73°/s |
| 최대 절대 pitch / roll | 19.89° / 15.46° | 16.27° / 17.49° |
| 전방 실제 틸트 >89° 누적 시간 | 67.20 s | 80.04 s |
| 착륙 수평 오차 | 0.0010 m | 0.0026 m |
| 판정 | PASS | PASS |

원본은 `data/workspace/simulation/{routes,vertiports}.json`이다. 저장된 회랑의
FATO·경유점·방향을 기존 plan/Route/FlightPilot 경로로 해석했고, 직선 경로를
합성하지 않았다(`direct=false`). 입력 사본·해시·NED 경로점·위경도 관측은 각
실행 폴더에 있다. 순항 상한은 40 m/s, 선회 감속 목표는 15 m/s다.
전방 틸트가 90°에 머무는 구간과 회랑 선회를 위해 되돌아오는 구간을 구분한다.

추가 연구용 임무 기준은 pitch rate 10°/s, roll rate 12°/s, 절대 pitch 22°,
roll 30°, 활성 경로구간 거리 150 m, 착륙 수평 오차 0.3 m다. 마지막 튜닝 전에
평가기에 고정했고 실패 실행에도 동일하게 적용했다. 경로구간 거리는 현재
목표 waypoint와 직전 waypoint를 잇는 유한 선분까지의 거리다. 원시 로그에서
독립적으로 재계산한다. **착륙 완료 파일 `acceptance.json`과 전체 임무 기준
`stability.json`은 다르며, 두 파일 모두 통과해야 한다.**

지형 DEM이 이 시험에 연결되지 않아 기존 엔진의 deck 높이 대체값으로 계획
고도를 해석했다. 실제 저장 항로의 동역학 비행을 검증한 것이며 지형·장애물
간격까지 검증한 운항은 아니다. 바람·고장·적재 변화·센서 폐루프 강건성도
이번 명목 시험 범위 밖이다. 급선회 시 약 20° pitch 과도응답은 남아 있다.

## 바뀐 제어와 기체별 구분

- 로터 지지 상승의 음의 받음각을 순항 실속 제약으로 오인하던 조건을 수정했다.
- 자세 참조의 각속도·각가속도를 4 ms 주기로 제한했다.
- 속도가 먼저 선회하도록 뱅크를 명령하고, 고속 yaw는 실제 공기속도 방향을 따른다.
- 실제 횡력 잔차로 trim 뱅크각을 보정했다.
- 단일 SimpleFlightMixer에서 수직 힘·모멘트를 우선하여 전방 가속의 잔차를 허용한다.
- 모델 패키지의 `rotor_supported_turn_speed_mps=15`만 RoutePilot에 전달한다.
  다른 모델의 기본값 0은 기존 선회 정책을 유지한다.

상태를 강제로 목표에 맞추지 않는다. 실제 actuator 갱신·힘 생성·물리 적분 순서는
이전과 동일하다. ADR은 `../adr/20261007_front_tiltrotor_mission_tuning.md`다.

## 응답·천이와 운항 검증

최종 suite: `20261007T032541Z-fb71d038`. 기존 판정 파일의 SHA-256은 그대로
`bba41c004f3a4ad71d53f33ee9e1c4da74efc93150936a8697cb4a6d5856be86`이다.

| 시험 | 결과 |
|---|---|
| 고도 +10 m | overshoot 0.1804%, 5% 정착 8.892 s |
| North ±5 m/s | 정착 +5.704 / −5.680 s |
| East ±2 m/s | 양방향 정착 5.616 s |
| Yaw ±10° | 양방향 정착 4.744 s |
| 40 m/s·90° 전진 천이/복귀 | 고도 최대 오차 0.01750 m, 최종 속도 오차 0.000103 m/s; 모드 진입/복귀 각 1회 |
| 45° 부분 틸트 | 고도 최대 오차 0.01455 m, 부분 틸트 성공으로 분류 |
| 급복귀 | 고도 최대 오차 0.01337 m; 모드 진입/복귀 각 1회 |
| 35 m/s 90° 진로 변경 probe | 고도 최대 오차 0.06316 m; 최종 East 34.999999 m/s·yaw 90° |
| 5 km + 30 s hold | 381.780 s 착륙, pitch rate 최대 4.16°/s |
| 2대 정상 운항 | 두 기체 착륙·오류0, 실제 틸트 최대 89.969°/89.963° |
| 목적지 FATO 600 s 폐쇄 | 두 기체 대기 후 착륙·오류0 |
| Physical HTTP → Live Twin | 230 관측 대조, 수락1001·거부0, 실제 틸트 최대89.9998° |

앞선 fleet의 낮은 틸트 범위와 달리 이번 두 기체 경로에서는 실제 90°에 가까운
순항도 수행했다. 다만 해당 fleet은 기존 fixture 경로이며, 위 서울 양방향 시험은
단일 기체의 실제 저장 항로 시험이다. 이종 모델을 한 fleet에서 섞는 UI는 추가하지 않았다.

배분 잔차를 숨기지 않았다. 정상 천이의 최대 힘 잔차 567.88 N / 모멘트 잔차
3.612 Nm, 급복귀 1315.05 N / 6.472 Nm다. 순간 yaw step에는 여전히 약5266 Nm의
요구 모멘트 부족이 있다. 정상 천이 모멘트 잔차는 이전18.52 Nm보다 작지만,
전방 힘 잔차는 양력·자세 우선 정책으로 증가했다. 전체 allocation은 수렴했다.
로터·조종면별 포화 시간은 각 응답 폴더의 `acceptance.json`에 포함한다.

평형은 `20261007T032700Z-59d94650`: 49점 중35점. 55 m/s 전체 동적 비행으로
해석하지 않는다. 후방 로터는 계속 작동하며 순항 하한 약126 N을 유지한다.
항법 추정 RMSE N/E/H=1.549/0.377/0.566 m는 센서·시간 정렬의 별도 관측 결과이며
위 제어 오차의 근거로 사용하지 않는다.

빌드·자동시험: Release 성공, CTest20/20, 관련 Python11/11. 전체 브라우저는
2577/2587 통과로 기존 실패명10개가 그대로다. H2 원시 CSV5개는 재빌드 후 모두
바이트 동일하다. 기존 Python 취소 시험 실패는 앞선 보고서의 기초 실패로 남아 있으며
이번에 수정하거나 통과로 재분류하지 않았다.

## 실패한 시도와 원시 자료

모든 경로는 `data/workspace/logs/runs/<id>` 기준이다.

- 원래 진동: `20261006T202815Z-c9cc38ac` (착륙 성공, 추가 안정성 기준 실패).
- 자세 참조만 완화한 시도의 천이 실패 suite: `20261007T031133Z-7c47fe4d`.
- 첫 실제 경로의 자세 이탈: `20261007T031120Z-c01a2e58`, `20261007T031220Z-ae2cc775`, `20261007T031258Z-0c5ae5b3`.
- 배분 우선순위만 반영한 중단 실행: `20261007T031504Z-78d172b0`, 약500 s에서 후속 보정 시험을 위해 중단.
- 뱅크 보정 후 첫 착륙: `20261007T031623Z-3f58437e`, 경로거리425.33 m로 임무 기준 실패.
- 선회 목표20 m/s 시도: `20261007T032056Z-cc13a18d`, 경로거리246.42 m로 실패.
- 최종 정상/제한 fleet: `20261007T032609Z-eaec526f`, `20261007T032740Z-581aeb61`.
- 최종 Physical/Twin: `20261007T032542Z-21809e54`.
- 35 m/s turn probe: `20261007T031913Z-ba987537`.
- 같은 5 km 비교용 최종 제어 로그: `20261007T031824Z-263ace0f`; 대기 로그: `20261007T031857Z-e20e4951`.

## 화면·실행·재생성

최종 여의도→잠실 실행 폴더에 `hover.png`, `middle.png`, `cruise.png`,
`flight.webm`, `route_response.png`, `tuning_comparison.png`를 둔다. 영상은 전체
872.672 s 비행을 **4배속**으로 기록한다. 재생 화면 기본은 **1배속**이며,
몸체 자세·전방 나셀·후방 로터는 원시 관측값을 사용한다. 회색은 계획 경로,
파란색은 실제 궤적이다. 영상용 기체 위치 고정은 관찰 카메라일 뿐 물리 상태가 아니다.

저장 완료를 브라우저에서 확인했다. WebM은 VP9 1280×720, 6,120프레임,
마지막 프레임 시각218.073 s, 96,968,241 bytes다. 1280×720·1920×1080·
700×720·540×720에서 가로 넘침 없이 확인했고 좁은 화면은 세로 스크롤을 사용한다.
브라우저 오류·경고0, 검증 탭·viewport와 연구 서버를 정리했다.
`review_1920.png`, `review_700.png`, `review_540.png`도 같은 실행 폴더에 보존한다.

빌드·자동시험 로그, H2 바이트 비교, 실행별 판정 사본, DLL·그림·영상 해시는
`data/workspace/logs/runs/20261007T033602Z-37573674/evidence.json`에 모았다.

저장소 루트의 PowerShell에서 실행한다. 기본 배포 설정은 바뀌지 않는다.

```powershell
$py = 'project_support/environment/web_venv/Scripts/python.exe'
$plot = 'project_support/environment/front_tilt_validation/Scripts/python.exe'
$dll = 'project_support/build/front_tilt/bin/Release/aerodt_uam_pilot_front_tiltrotor.dll'
$probe = 'project_support/build/front_tilt/user_application/apps/uam_vehicle_probe/Release/aerodt_uam_vehicle_probe.exe'

& $py project_support/tools/run_front_tiltrotor_saved_route.py --library $dll --from-port VP001 --to-port VP002
& $py project_support/tools/run_front_tiltrotor_saved_route.py --library $dll --from-port VP002 --to-port VP001
# 원시 자료에서 평가·그림을 다시 생성한다.
& $plot project_support/tools/evaluate_front_tiltrotor_mission.py data/workspace/logs/runs/20261007T032516Z-1a776b7b data/workspace/logs/runs/20261007T032516Z-11c83ae1
& $plot project_support/tools/evaluate_front_tiltrotor_mission.py data/workspace/logs/runs/20261006T202815Z-c9cc38ac data/workspace/logs/runs/20261007T031824Z-263ace0f --plot data/workspace/logs/runs/20261007T032516Z-1a776b7b/tuning_comparison.png
& $plot project_support/tools/run_front_tiltrotor_validation.py --executable $probe
& $py project_support/tools/serve_front_tiltrotor_review.py --run data/workspace/logs/runs/20261007T032516Z-1a776b7b
# 브라우저에서 http://127.0.0.1:18771/ 의 재생/화면 저장/전체 영상 저장을 사용한다.

# 별도 Physical 연구 모델 선택:
.\project_support\tools\start_front_tiltrotor_physical.ps1 -Idle
```

기존 모델로 복귀하려면 연구 실행기를 종료하고 기존 실행기를 사용한다.
기본 DLL이나 Desktop Physical 배포를 교체하지 않았으므로 파일을 덮어쓸 필요가 없다.
