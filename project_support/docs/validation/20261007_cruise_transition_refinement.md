# KP2A 전방 틸트 순항·선회 보정 검증

2026-10-07. 대상은 `front_tiltrotor_uam/0.2.0` 1,600 kg 운용 패키지다.
모든 KP2A의 공통 동역학·제어 연결에 적용하며 다른 기체의 쿼드 패키지와
논문용 H2, 10 kg 및 전방 연구판 0.1.0을 보존했다.

검증한 KP2A pilot/manual/flight_runner 3개를 운영 디스크 bundle에 반영했다.
**운영 8766 서버는 재시작하지 않았다. 이미 실행 중인 서버는 이전 DLL을
메모리에서 계속 사용하며, 서버를 정상 종료·재실행하면 보정본을 읽는다.**
브라우저 새로고침만으로 native 제어기가 교체되지는 않는다.

## 원인과 수정

- 이전 급선회 대응은 20도 이상 굴곡마다 15 m/s를 요청했다. 긴 완만한
  선회까지 감속·역틸트를 반복했다. 현재는 각 경유점의 실제 기하, 인접 선회와
  공유할 수 있는 길이, 기체 패키지의 선회 능력으로 원호와 속도 의도를 정한다.
- 진행 방향 앞을 향하는 속도 목표를 현재 기수 방향으로 투영하면서 선회
  의도가 감속으로 오인됐다. 운용판은 방향 선행과 감속을 구분하고 2 m/s
  히스테리시스를 사용한다. 정지·반대 방향 명령과 실제 여유 부족에서는 복귀한다.
- 미래 trim의 평형만으로는 실제 선회 중 elevator 포화를 놓쳤다. package에
  명시한 actuator ID의 실제 각도를 감시하고, 틸트 60도 초과 구간에서 필요할
  때 로터의 수직/pitch 제어 여유를 복구한다. 작은 저속 순간 변위를 감지해
  0도로 반복 복귀하던 중간 후보는 폐기했다. 대칭 aileron 양력 조정과 pitch
  제어 여유를 구분한다.
- 빠른 속도에서 수직 복귀 후 재전환할 때 최종 90도 목표에 필요한 날개
  양력을 먼저 요구하여 0도에 갇히는 조건이 있었다. 다음에 도달 가능한 각도를
  검사하도록 고쳤다. 매 단계의 기존 force 5 N/moment 5 Nm 평형·출력 여유
  검사와 actuator 속도 제한을 유지한다.

질량·관성·최대 추력·날개 면적·운용 순항 목표를 변경하지 않았다. 사용자
130 kt는 계속 전달된다. `2 m/s²`, `32 m/s`는 이 기체의 선회 계획 능력 값이며
전역 속도 상한이 아니다. 급한 굴곡과 착륙 접근에서는 실제 선회 공간 때문에
감속한다. 배분은 SimpleFlightMixer 한 곳에서 수행하며 물리 상태를 목표로
강제 설정하지 않는다. 설계와 typed 필드는 같은 날짜의 ADR에 설명했다.

## 실제 경로 결과

고도오차는 수평 순항 목표 구간, 편차는 현재 경유점과 인접 두 leg의 선분까지
거리의 최솟값이다. 모든 경유점의 순차 획득과 최종 접지를 별도로 검사했다.
포화 시간은 원시 관측 간격으로 적분한 표본값이다.

| 시험/지표 | 수정 전 | 최종 보정 |
|---|---:|---:|
| 완만한 두 굴곡, 전체 임무 | 814.260 s | 671.160 s |
| 같은 시험, 순항 중 완전 역틸트 | 2회 | 0회 |
| 같은 시험, 최대 실제 속도 | 약 62.2 m/s | 66.87772 m/s (130 kt) |
| 같은 시험, 최대 인접 경로 편차 | 약 5 m | 52.34 m |
| 울산역 VP022 → 중구 VP024, 29점 | 1,392.228 s | 952.940 s, 접지 완료 |
| 울산, 순항 구간 틸트 하강 이동 합계 | 328.06° | 197.45° |
| 울산, 순항 구간 실제 틸트 15° 미만 | 828.5 s | 112.0 s |
| 울산, 순항 중 완전 역틸트 | 1회 | 2회 |
| 울산, 최대 인접 경로 편차 | 39.23 m | 98.42 m |
| 울산, 수평 순항 최대 고도오차 | 0.015 m | 0.052 m |
| 울산, 조종면 한계 표본 시간 | 560.5 s | 162.5 s |

완만한 굴곡은 좌우 반전 입력에서도 90도·130 kt를 유지했다. 더 부드럽게
통과하면서 중심선 편차가 증가한 것을 함께 공개한다. 울산 항로의 완전 복귀는
397.5초(index 15, 약 59도 굴곡/짧은 후속 leg)와 614.5초(index 24, 접근 전
짧은 연속 굴곡)에서 발생했다. 전 구간 연속 90도 순항으로 표시하지 않는다.
복잡한 항로에는 부분 틸트와 로터 지원 선회가 남는다. 조종면 포화도 0이 아니다.

울산 실제 틸트 시작은 82.5초·상대 고도 140.51 m·첫 상승/천이 leg이며,
104.5초에 45.4도, 126초에 89.4도, 130초에 약 90도였다. 첫 순항 경유점으로
진행한 시점은 138초다. 뒤 로터 실제 틸트는 전 구간 0도였다.

이전 실패의 짧은 급선회 13점 항로도 KP2A 829.772초·실제 최대 90도·수평
순항 고도오차 0.032 m로 착륙했다. 쿼드는 926.100초로 기존 결과를 유지했다.

## 자동시험과 보존 확인

| 검증 | 결과/근거 |
|---|---|
| Release build, CTest | 성공, 20/20 |
| 좌우 완만한 선회·울산 밀집 항로·두 기체 급선회 | native 5/5 |
| 기체별 자동/수동/AP·CLI/DLL 일치·Physical 관측 → Live Twin | 10/10 |
| 기존 판정기 회귀 | 2/2 |
| 고도·±North/East·±yaw·전환·부분 틸트·급복귀·순항 선회 | 11/11 |
| 쿼드/KP2A 혼합, 목적지 FATO 600초 폐쇄 | 두 기체 대기·접지·완료, pilot failure 0 |
| 10 kg/H2/전방 0.1.0/쿼드 운용판 | 각 200초/400관측 상태와 actuator 출력, 보존 DLL과 완전히 동일 |
| 실제 Cesium | 부품 미연결 0, 콘솔 오류/경고 0, 3자세 PNG 및 952.94초 전 비행 8배속 WebM |

기존 판정 JSON의 기준/SHA256을 유지했다. 고도 step은 overshoot 0.1804%,
5% 정착 8.892초, 수평 속도/yaw는 최대 정착 5.704초였다. 전환 시험 최대
고도오차 0.0175 m, 급복귀 0.0134 m, 순항 선회 0.0155 m였다. 각 최종 고도
1 m/속도 0.25 m/s, 5초 유지, 모드 진입/복귀 횟수 기준을 통과했다. 45도 제한
시험은 **부분 틸트 성공**으로 별도 분류했다. 배분 잔차와 actuator 포화는 각
`acceptance.json`에 남으며 step yaw 순간의 큰 모멘트 잔차도 숨기지 않았다.

주요 원시 로그는 `data/workspace/logs/runs/` 아래에 있다.

- 종합 근거/소스 snapshot/시험 출력/중간 후보 목록: `20261007T100152Z-1e82f649`
- 최종 울산 실제 계획·관측·화면·영상: `20261007T095111Z-751b3d0f`
- 완만한 좌/우 선회: `20261007T095111Z-0d5e9ef2`, `20261007T095131Z-fcf5f395`
- 급선회 KP2A/쿼드: `20261007T095223Z-f5fb1ef6`, `20261007T095220Z-234a54bc`
- 응답 11개 및 개별 로그 연결: `20261007T095110Z-da451daf`
- 혼합 시설 대기: `20261007T095246Z-45f284e9`
- 보존 비교: `20261007T095345Z-e2ae76e2`
- 배포 전 백업/해시: `20261007T095643Z-d2a4bd2f`; 배포 확인: `20261007T095756Z-1d510b87`

중간 후보 A~O의 미획득·큰 편차·자세 이탈·전환 지연은 최종 합격과 구분했다.
특히 O의 부분 틸트 최대 5.55도와 급복귀 전 full-tilt 유지 3.03초는 불합격이다
(`20261007T094806Z-c8198137`). P는 같은 기준으로 45도와 7.70초를 확인했다.
실패 원시 로그를 삭제하거나 기준을 낮추지 않았다. 초기 CLI 진단
`20261007T091730Z-14a09702`는 bool 입력을 `1.0`으로 작성해 capture 해석이
달라진 잘못된 조건이므로 대조 근거에서 제외했다.

## 재현과 적용/복귀

PowerShell에서 저장소 루트를 기준으로 실행한다.

```powershell
$env:AERODT_NATIVE_MODEL_DIRECTORY=(Resolve-Path project_support/build/front_tilt/bin/Release).Path
project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/validation/test_cruise_transition_native.py project_support/tests/validation/test_short_corner_native.py project_support/tests/validation/test_vehicle_model_native.py -q
project_support/environment/web_venv/Scripts/python.exe project_support/tools/run_front_tiltrotor_validation.py --executable project_support/build/front_tilt/user_application/apps/uam_vehicle_probe/Release/aerodt_uam_vehicle_probe.exe --model front_tiltrotor_operational
project_support/environment/web_venv/Scripts/python.exe project_support/tests/validation/vehicle_binding_fleet_probe.py --restrict
```

그래프 재생성은 `project_support/tests/validation/plot_transition_refinement.py`
의 `--before`, `--after`, `--output`, `--stem`에 해당 원시 로그 폴더를 지정한다.
전체 경로의 명령/실측 틸트·4개 로터 추력·조종면도 생성된다. 응답별
고도·속도·자세 명령/실측 및 날개 양력·pitch 모멘트·잔차 그래프는
`project_support/tools/evaluate_vehicle_probe.py <개별 response run>`으로 재생성한다.

배포 위치는 `project_support/build/aerodt/windows-release/bin/vehicle_models`다.
기존 bundle을 같은 상위 폴더의 `vehicle_models_before_20261007T095643Z-d2a4bd2f`
로 보존한 뒤 검증된 폴더를 교체했다. 새 프로세스의 기본 선택 경로·1600 kg·
4로터/2틸트와 새 SHA256을 확인했다. 진행 중인 PID 16584는 재시작하지 않았고
교체 후에도 같은 시나리오 재생·pilot failure 0을 확인했다.

되돌릴 때는 서버를 정상 종료한 뒤 현재 bundle을 별도 이름으로 보존하고,
위 `vehicle_models_before_...`를 `vehicle_models`로 되돌려 재실행한다.
쿼드 실행 파일 3개는 교체 전후 해시가 같다. 모델 연결 파일·저장 운용 설정·
논문·FastSim·AI 학습 코드는 이번 보정에서 변경하지 않았다.

1,141편 전일 운항, 모든 항로/외란/고장 및 Desktop Physical의 실제 네트워크
연결까지 검증한 결과는 아니다. Physical 관측 시험은 프로세스 내부 직렬화와
Live Twin 융합 경계 검증이다. 비행 제어와 상태 추정 시험을 구분한다.
