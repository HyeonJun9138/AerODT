# 2026-10-08 GATE 수용량과 연계 출발 검증

## 확인한 원인

사용자가 지정한 울산 운항 평가 Word 보고서, 동결 계획 1,141편, 실제 사건과
시설 점유를 대조했다. 계획의 339개 출발 시각 묶음은 모두 시설별 유입=유출이며
초기·최종 각 8대, 지정 GATE 점유 중복은 0이다. 실제로는 최초 14편 교환 중
11편만 즉시 승인됐고, 상대 출발 3편은 20~52분 지연됐다. 이후 도착 순서가
계획과 달라지면서 최종 주기 기체가 지연된 중간편보다 먼저 자리를 차지한 사례도 있다.

VP022/024/025의 실제 GATE 8/8은 유령 점유가 아니다. 실제 점유·예약 소유권을
재구성한 결과 API의 24대와 일치했고 중복은 없었다. 이미 출발한 편까지 포함한
도착 주기 수요가 13/13/12대로 증가해, 접지6대와 공중8대의 후속 처리가 막혔다.

- 계획/실제 감사: `data/workspace/logs/runs/20261008T051603Z-c1e59e4f/gate_balance.json`
- 재현 코드: `project_support/gate_deadlock_work/audit_gate_balance.py`
- 변경 설계: `project_support/docs/adr/20261008_runtime_gate_admission.md`

## 구현

엔진의 실제 주기·운항 기체에서 목적지 주기 수요를 도출하고 PSU가 준비된
단일/연쇄/폐쇄 교환 출발을 선택한다. 모든 구성원의 출발 시각, 회항 준비,
FATO, 현재 택시 경로, terminal 경로, 도착 대기점과 진입 순서가 준비된 뒤
같은 논리 스텝에서 출발 처리한다. 중간 실패와 예외에서는 미사용 의도만 회수한다.
실제 GATE 이탈 전 점유를 지우거나 기체 물리 상태를 강제 변경하지 않는다.

## 자동시험

`project_support/environment/web_venv/Scripts/python.exe -m pytest`로 아래 파일을 함께 실행했다.

```text
project_support/tests/web_live/test_gate_admission.py
project_support/tests/web_live/test_gate_admission_engine.py
project_support/tests/web_live/test_psu_sequencing.py
project_support/tests/web_live/test_departure_reserve_deadlock.py
project_support/tests/web_live/test_holding_backpressure.py
project_support/tests/web_live/test_scenario_engine.py
project_support/tests/web_live/test_fato_resource_utilization.py
project_support/tests/web_live/test_vertiport_resource_reporting.py
project_support/tests/web_live/test_vertiport_gate_access.py
project_support/tests/web_live/test_scenario_session.py
project_support/tests/web_live/test_ground_operations.py
```

최종 **187 PASS / 20.61초**, 기존 Starlette/httpx deprecation 경고1개.
JUnit/출력: `data/workspace/logs/runs/20261008T052344Z-c521ad82/pytest.xml`, `pytest.txt`.
신규 PSU15/엔진18 시험은 만석2·3·20시설 순환, 여유 시설 연결, 준비되지 않은
상대, FATO폐쇄, 지상 차단, 허가 예약 중 실패/예외, 기존 예약 보존, 실제 점유
유지, 고장/수동/완료 기체 수요, 대안 선택, 만료보고, 반복 로그 억제를 포함한다.

기존 시험3곳은 실제 계약을 명시했다. 착륙 전 GATE/출구 확인 시험에는 그 정책을
명시하고 이미 입장한 도착편 및 접지 확정 전 guidance를 구성했다. 운항 요약의
점유 수는 parked 기체 목록이 아니라 실제 `deck['stands']`와 비교한다. 대기·분리
assertion의 기준을 낮추지 않았다. 조사 중 발생한 기대값 불일치를 숨기지 않고
원래 검사 대상과 변경된 출발 입장을 분리했다.

## 실제 물리 비행

```powershell
project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/validation/test_gate_admission_native.py -q
```

최종 **2 PASS / 48.12초**. 각 시설에 GATE1개, 실제 ground controller·시설 보고·
ScenarioPilots·배포 quad1600/KP2A1600 모델을 사용했다. 기체 상태를 초기화 이외에
강제로 옮기지 않았다. 실제 actuator의 질량1600kg 및 제어기 식별도 대조했다.

| 조건 | 결과 | 원시 기록 |
|---|---|---|
| 2시설 완전 만석, 2대 교환 및 왕복 | 4/4 GATE 완료, 취소/물리실패0 | `20261008T051910Z-2908c1ef` |
| 3시설 만석 순환, 한 출발 FATO 180초 폐쇄 | 폐쇄 중 전원 GATE 유지, 개방 뒤 3/3 완료 | `20261008T051946Z-0e25edac` |

위 ID는 `data/workspace/logs/runs/` 아래다. 입력, 소스/DLL 해시, 초별 관측,
실제 GATE 해제 순간과 사건/진단을 보존했다. 실제 이탈 후 점유 해제7회 및
최종 권한→접지→GATE 완료 순서를 확인했다. 로그 정리 전 중간 시험도 삭제하지 않았다.

## 울산 원본 80대 초기 운항

동일 계획·시설·항로·정책·운용 프로파일로 **601초** 실제 물리 운항을 수행했다.
21편 출발(6개 시각 묶음), 끝에서 공중20/접지1/완료0. 모든 출발 묶음 뒤
각 운항 시설 주기 수요8대 이하, 실제 GATE 소유권 오류0, 물리실패0, 문제0.
초기부터 모든 출발을 막아 수지를 맞춘 결과가 아니다.

- 초기11초 검사: `20261008T052018Z-59b30510`
- 첫601초 검사: `20261008T052042Z-9c8abaa1`
- 최종601초 검사: `20261008T052307Z-0cdf0772/gate_admission_audit.json`

중간 검사에서 후보별 회수 사유와 최종 대기 사유가 번갈아 기록되는 비용을 발견했다.
중간 후보 로그를 제거하고 지상 경로 판단을 별도 노드로 분리했다. 동일601초 A/B에서
원시 궤적 **1,931,250바이트 완전 일치**, 초기/중간/최종 상태와 임무 사건의
순서·시각·내용이 동일했다(기록 일련번호 제외). 전체 사건47,130→2,033,
gate_admission 대기45,147→22, 같은 편·같은 시각 사유 교대19,775→0.
비교: `20261008T052307Z-0cdf0772/admission_log_comparison.json`.

## 실제 Web 확인 및 적용 상태

격리된 18841 서버에서 2시설4편을 정상 ScenarioSession으로 2,010초 비행시킨 뒤
실제 Cesium 운항 창의 완료4/4·주기2·공중0·PSU대기0을 확인했다. 브라우저
경고/오류0. 증거 `20261008T051813Z-0b449cfe/cesium_completed.png`,
`browser_review.json`, 입력·소스/DLL 해시 및 Session 원시 기록. 검증 탭/서버는 정리했다.

운영8766/PID21012는 재시작·초기화·운항 제어를 하지 않았다. 마지막 읽기 조회에서도
1,030완료/공중8 상태다. 수정은 다음 정상 서버 재실행에서 적용되며, 기존 과포화된
실행에 재시작만 하면 14대가 자동 복구된다는 뜻은 아니다. 새 운항으로 재검증해야 한다.

이번 변경은 Python 운항 권한 로직이며 C++/DLL/모델/제어기/사용자 속도를 변경하지 않았다.
기존 보고서의 분리거리1.645m와 에너지 고갈은 별도 미해결 조건이다. **1,141편 전체 하루
완료, 현재14대 복구, 장시간 분리·에너지 적합성은 이번 시험의 통과 범위가 아니다.**
