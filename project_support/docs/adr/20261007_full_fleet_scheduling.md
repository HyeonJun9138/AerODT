# 만차 주기장의 순환 출발 배정과 0편 계획 처리

날짜: 2026-10-07

## 관측한 문제

실제 8766 서버의 생성 상태, 요청 감사 기록, 항로·버티포트·운용 프로파일과 CSV를
`data/workspace/logs/runs/20261007T043132Z-38f75e0c`에 보존했다.
18개 버티포트의 132개 주기장을 132대가 모두 사용하고 있었다. 306개 방향별 항로는
연결되어 있었지만 `arrival_capacity_guard`가 도착지의 기존 공석만 인정했다.
상호 출발로 자리를 비우는 경우도 모두 거절하여 50,736회의 옵션 거절 후 0편을
출력했다. 헤더만 있는 CSV를 적용하면서 “읽을 수 있는 비행이 없습니다”가 발생했다.
원래 난수 시드 1966905348로 이전 소스를 재실행하여 같은 결과를 재현했다.
질량이나 비행 제어기에서 발생한 오류가 아니다.

## 결정과 책임

`flight_scheduler` 내부에서 검증된 출발 한 편을 확정하는 함수를 먼저 분리했다.
이 구조 변경만 적용한 단계에서 기존 관련 시험 70개를 다시 통과했다.
그 다음, 일반 배정이 도착 주기장 때문에 막힌 경우에 한해 닫힌 순환 출발 묶음을
검사한다. A→B→A 및 더 긴 순환을 허용한다. 각 버티포트는 같은 off-block 시각에
한 대를 출발시켜 도착 한 대의 주기장을 확보한다.

- 묶음의 모든 기체가 출발 준비 상태여야 하며 실제 수요와 연결된 항로를 사용한다.
- 기존 도착 예약의 주기장 몫은 유지한다. 빈 주기장을 가정하거나 기체를 제거하지 않는다.
- 모든 편의 에너지, 운영 종료 전 도착·회전 준비, FATO/접근 간격을 함께 검사한다.
- 시간 슬롯은 분리된 임시 장부에서 검사한다. 모두 통과한 묶음만 같은 dispatch
  경로로 확정한다. 실패한 시도는 수요·기체·슬롯 장부를 변경하지 않는다.
- 기존 예약에 막히면 이후 슬롯에서 재검사한다. 묶음 내부의 슬롯 충돌은 다른
  FATO/항로가 없으면 거절한다. 옵션 탐색은 256개로 제한하며 최적화 보장은 하지 않는다.
- 반복되는 계획 에너지 요구량은 이번 생성 호출 안에서만 캐시한다.

실제 runtime의 출발·대기·접근 권한은 계속 PSU와 물리 상태가 결정한다.
계획 시각에 위치나 자세를 강제 설정하지 않는다. 비행 제어기, 모델 패키지와
FastPhysics 실행 순서는 바꾸지 않았다.

## 호환 계약

기존 CSV, 요청 형식과 schema version 1을 유지한다. summary에
`closing_rejections`, `coordinated_departure_groups`, `coordinated_departure_flights`를
추가한다. 거절 수치는 후보 옵션의 검사 횟수이며 실패한 비행 편수가 아니다.
`PlanningSlotBook.copy()`는 시험 배정을 위한 독립 장부를 반환한다.

독립 `generate()`는 빈 하루도 통계와 CSV로 반환하는 기존 계약을 유지한다.
`PlanGenerator`는 0편을 적용 함수에 전달하지 않고 error로 종료하며, 주기장·수요·
에너지·운영 종료 조건의 원인과 summary를 제공한다. 기존에 적용된 시뮬레이션은
그대로 유지되고 초기화·예측·적용 단계는 시작되지 않는다.

## 검증

원래 요청의 하루 수요 67,500명, 06:30–21:30, 기체 배치와 시드를 유지했다.
수정 후 1,832편, 132대 사용, 계획상 미해결 도착 0편을 생성했다.
주기장 초과 0건, FATO 최소 간격 약 60초, 모든 회전 준비가 종료 시각 안에
끝나는 것을 원시 결과에서 검사했다. 운항 시간 내 수요 53,537명 중 9,484명을
배정하고 44,053명은 미충족으로 남겼다. 수요를 줄여 성공으로 처리하지 않았다.

격리된 실제 Web application에서 같은 요청의 생성·네이티브 예측·적용을 실행하여
110.859초 후 `done/100`, scenario `ready/loaded=true`를 확인했다.
실험 초기의 느린 후보 탐색과 QA 지형 인증 설정 미비는 작업 기록에 보존했다.
주기장 교환, 순환 3곳, 에너지·항로·종료 시간 실패의 원자성, FATO 충돌과 0편
미적용을 자동 시험으로 검증한다. 실제 운영 서버·화면 확인 결과와 최종 시험 수는
같은 run의 evidence 및 개발 로그에 기록한다.

최종 관련 Python 시험 122개 및 네이티브 UAM mission/flight runner 2개가 통과했다.
Scheduling 관련 브라우저 시험은 51/52이며, `the page drives it from the generator
and applies what it made`는 이전에 기록된 동일한 소스 문자열 검사 실패다.
브라우저 소스는 이번 수정에 포함하지 않았다. 실제 8766 서버는 비행·수동 조종이
없는 idle 상태를 확인하고 정상 launcher로 재시작했다. 같은 요청을 115.063초에
적용했고 CSV가 고정 시드의 원시 검증 결과와 일치했다. 실제 Cesium 1280×720의
다중 비행 화면에서 1,832편·132대·18곳·미해결 도착 0편을 확인했다.
`main_plan_ready.png`와 콘솔 오류·경고 0건 기록을 보존했다. 검증용 18773 서버와
탭은 정리했으며, 사용자의 기존 비행 탭은 새로고침하지 않았다.

확인용 재실행 명령:

```powershell
project_support/environment/web_venv/Scripts/python.exe -m pytest project_support/tests/web_live/test_schedule_planning.py project_support/tests/web_live/test_schedule_energy.py project_support/tests/web_live/test_flight_scheduler.py project_support/tests/web_live/test_plan_generation.py project_support/tests/web_live/test_flight_schedule.py project_support/tests/web_live/test_scenario_session.py -q
```

## 한계

검증한 것은 시간표 생성과 시뮬레이션 적재다. 1,832편을 모두 실제 비행 완료한
결과로 해석하지 않는다. 순환 탐색은 동시 off-block을 가정하는 보수적인 한정
탐색이며, 시차 출발만 가능한 조합까지 모두 찾아내는 전역 최적화가 아니다.
동역학, 실제 시설 대기와 풍황에 따른 지연은 기존 실행 계층의 판정을 따른다.
