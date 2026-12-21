# 2026-10-07 UAM0006 대기 해제 후 경유점 획득 실패

## 운영 오류와 원인

운영 8766 서버의 `9d3eee8b8683bfc1-8279f8` 시나리오는 07:38:14에서 물리 비행 실패 1건으로 일시정지되어 있었다. 해당 기체는 **UAM0006 / FPL000041 / KP2A 1,600 kg / VP024 F1 → VP034 F3**이다. 원래 계획은 도착 F2였지만 실제 PSU 배정은 F3였다. 원본 계획과 실제 배정을 따로 보존했다.

직접 오류는 `조종사가 제한 시간 내 경유점을 획득하지 못했습니다`였다. native waypoint index 9(10번째 점)가 미획득인 채 약 66.88 m/s, 전방 틸트 90도로 항로 북쪽으로 계속 비행했다. 수치 NaN이나 순간적인 물리 엔진 정지가 아니라 **유도 방향과 경유점 획득 조건이 불일치한 항법 오류**다. SOC 0은 record_only 상태로 이번 정지의 직접 원인이 아니다.

이전 순항 보정의 원호 유도는 선회가 끝난 뒤 outgoing tangent의 연장선을 따른다. PSU 대기가 현재 경유점의 도달 영역 밖으로 기체를 옮기면, 대기 해제 시 이 연장선이 미획득 경유점에서 더 멀어지는 방향을 계속 지시했다. 도달 판정은 정상적으로 제한된 영역을 요구하기 때문에 다음 경유점으로 넘어가지 못했다. **앞선 보정에서 이 복귀 조건을 놓친 것이 원인**이다.

원시 보존: `data/workspace/logs/runs/20261007T113606Z-04fdee29`. 상태·기체·항적·계획·사건·입력 파일을 복사했으며 운영 서버에 초기화, 재생, 재시작 명령을 보내지 않았다.

## 변경

`RoutePilot`에 현재 경유점의 복귀 의도를 유지하는 private flag를 추가했다. 원호 출구를 넘었지만 기존 도달 영역 밖에 남은 경우에는 현재 점을 향해 되돌아오고, 기체 패키지의 기존 로터 지원 선회 속도/모드 요청을 사용한다. 같은 경유점의 실제 관측이 기존 도달 조건을 충족해야 복귀가 끝난다.

- 경유점 순서·도달 허용 영역·원래 제한 시간은 유지한다.
- 사용자 운용 속도와 기본 모델 선택, 질량·추력·날개·제어 배분은 바꾸지 않았다.
- 새 전역 속도 제한을 추가하지 않았다. 놓친 점 복귀 중에만 기존 선회 능력 설정을 이용한다.
- 실제 위치·속도·자세를 강제로 수정하지 않았다. 기존 물리 적분·actuator 갱신 순서도 유지한다.
- 공개 API, wire schema, 모델 패키지 형식 변경은 없다.

## 재현과 결과

fixture `project_support/tests/validation/fixtures/kp2a_interrupted_turn.json`은 실제 14점 항로와 PSU 대기 위치를 고정한다. 대기 시작 397.5초, blocked 422.7초, 이동 재개 464.3초, 해제 472.5초를 사건으로 재구성했다. blocked 동안 당시 관측 위치를 hold goal로 전달하는 기존 실행 방식을 재현한다. **80대 전체의 상호작용을 정확히 재생한 시험은 아니다.**

| 조건 | 결과 | 근거 run |
|---|---|---|
| 운영 중인 이전 DLL + 재구성 대기 | 3,600초까지 index 9에 정체, 경로에서 최대 205.17 km 이탈 | `20261007T113933Z-923f9a06` |
| 앞선 체공 감쇠만 적용 | 같은 index 9 정체 | `20261007T113934Z-32c37595` |
| 이번 복귀 적용 + 같은 대기 | 1,043.5초에 14점 순차 획득·실제 접지 | `20261007T114256Z-bec3606c` |
| 대기 없는 이전/수정 DLL | 모두 950.02초 접지, 모든 관측 state가 완전히 동일 | `20261007T114731Z-bc817d5b` / `20261007T114256Z-1811a280` |

원래 timeout 3,352.8318초는 대기 시간을 제외하는 기존 규칙이다. 수정본의 완료는 이 기준 안에 들어온다. 수정 전 3,600초 로그는 원래 timeout 뒤에도 원인을 관찰한 독립 native probe이며 운영 timeout을 늘린 것이 아니다.

**완료와 항로 품질을 구분한다.** 최종 접근의 index 12에서 최대 약 **1,557.47 m**의 이탈이 남는다. 대기 없는 이전/수정 DLL의 관측이 같으므로 이번 복귀 수정으로 새로 생긴 현상은 아니다. 이번 probe의 `pass`는 순차 복귀·접지에 한정되며 이 접근을 정상 경로 품질로 판정하지 않았다. 접근 선회·감속/양력 여유의 별도 보정과 재검증이 남는다.

## 검증

- Release 빌드, CTest **20/20 PASS**. 좌우 미획득 원호 회귀를 추가했고 수정 전에는 복귀 방향 assertion이 실패했다.
- 기존 순항/짧은 선회/모델 연결/체공 native 시험 **21 PASS**.
- 실제 항로와 좌우 반전 복귀 native 시험 **2 PASS**. 설치 기본 경로 DLL로 같은 **2 PASS**.
- 쿼드1600·KP2A 혼합 2대, 목적지 FATO 600초 폐쇄 후 대기·후속 접지·운항 완료, pilot failure **0**. `20261007T115058Z-972cd947`.
- 기존 10kg, H2, 연구 전방, 운용 쿼드 각 200초/400관측은 보존 DLL과 상태·actuator가 완전히 같다. `20261007T114402Z-c6d46d15`.
- 실제 Cesium 로그 재생에서 520초의 복귀 후 진행 및 1,043.5초 접지를 확인했다. 부품 미연결 0, 브라우저 오류/경고 0. 실제 로터 관측으로 모델을 구동했으며 8배속 전체 영상과 복귀 화면을 저장했다. 운영 80대 적용 화면과는 다르다.
- 이번에는 웹 소스를 바꾸지 않았다. 기존 웹 전체 시험의 알려진 실패를 이번 native 성공으로 해결했다고 기록하지 않는다.

화면/영상: `data/workspace/logs/runs/20261007T114256Z-bec3606c/hover.png`, `flight.webm`. `hover.png`는 파일명의 기존 UI 규칙이며 실제 캡처는 **520초 복귀 비행**이다. 화면 고도는 출발 기준 상대고도라 착륙 시 -20 m, 목적지 deck은 AMSL 10 m다.

원시 비교 그림/동일성 판정: `data/workspace/logs/runs/20261007T115028Z-181a64fe/interrupted_turn.png`, `comparison.json`. 실패 로그는 모두 보존했다.

## 재현 명령

저장소 루트에서 PowerShell로 실행한다.

```powershell
$env:AERODT_NATIVE_MODEL_DIRECTORY=(Resolve-Path project_support/build/front_tilt/bin/Release).Path
& project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/validation/test_interrupted_turn_native.py -q
& project_support/environment/web_venv/Scripts/python.exe project_support/tests/validation/probe_interrupted_turn.py --fixture project_support/tests/validation/fixtures/kp2a_interrupted_turn.json --library project_support/build/front_tilt/bin/Release/aerodt_uam_pilot_front_tiltrotor_operational.dll
& project_support/environment/web_venv/Scripts/python.exe project_support/tests/validation/plot_interrupted_turn.py --before data/workspace/logs/runs/20261007T113933Z-923f9a06 --after data/workspace/logs/runs/20261007T114256Z-bec3606c --uninterrupted-before data/workspace/logs/runs/20261007T114731Z-bc817d5b --uninterrupted-after data/workspace/logs/runs/20261007T114256Z-1811a280
```

## 적용과 복원

검증한 6파일을 `project_support/build/aerodt/windows-release/bin/vehicle_models`에 반영했다. 이전 파일은 같은 부모의 `vehicle_models_before_20261007T115117Z-4ef7bea1`에 보존했다. 배포 기록과 SHA256은 `data/workspace/logs/runs/20261007T115117Z-4ef7bea1/release_paths.json`에 있다.

운영 PID 29436의 로드된 DLL과 실패 상태는 그대로다. **서버 재실행과 시나리오 초기화 후** 새 코드가 적용된다. 실패 플래그만 지우거나 중간 물리 상태를 새로 설정해 계속 진행시키지 않았다. 현재 80대 운항의 진행 상태를 잃는 재시작은 사용자 선택을 남겼다. 원복이 필요하면 서버 종료 상태에서 현재 bundle을 별도 보존하고 위 백업을 `vehicle_models`로 돌린 뒤 재실행한다.

모든 1,141편 전일 운항, 임의의 대기/외란/고장, 실제 Desktop Physical 네트워크는 이번에 검증하지 않았다. 이번 결과는 확인된 경유점 timeout의 원인 수정 및 재현 범위에 한정된다.
