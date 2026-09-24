# UAM 운항 진단 1차 구현 결과

## 사용 위치와 범위

UAM 운항 분석의 운항정보 분석 창에 **병목 진단**, **계획 적합성** 탭을 추가했다.
기록된 대기의 구간, 겹치는 원인, 완료 및 진행 중 표본, 계획 소요와 반복편 연결 여유를 확인한다.
버티포트, 기체, 출발지, 도착지, 인승으로 필터링하고 같은 관측 snapshot의 편별 근거와 JSON을 조회한다.
현재 운항, 교통관리 규칙, 계획 생성, 시설 형상은 변경하지 않는다.

- 병목 진단은 기록된 사실, 검토 가설, 자료 부족을 구분한다. 예약을 실제 점유로 간주하지 않는다.
- FATO 누적 기체시간은 기존 정의를 보존하고 편수, 기체수, 편별 최대, 완료와 진행 중 값을 따로 표시한다.
- 계획 적합성은 의미가 같은 시작/종료 시점만 비교한다. 출발 지연을 구간 소요에 더하지 않는다.
- 수동 비행, 실패, 기록 품질 이상, FATO 변경 등은 정상 소요 보정 표본에서 제외한다.
- 시설 증설 효과, 수요 충족률의 인과 분석, 계획 자동 보정은 구현하지 않았다. 없는 입력은 현재 설정으로 채우지 않는다.

## 검증 결과

증거 디렉터리: `data/workspace/analysis/operations_diagnostics_20260924`.

| 검증 | 결과 |
|---|---|
| 관련 Python 회귀시험 | 136 통과, 기존 의존성 경고 2개 |
| 운항 분석 및 새 GUI Node 시험 | 14 통과 |
| 전체 Node 시험 | 2,397개 중 2,384 통과, 기존 실패 13개와 동일, 신규 실패 없음 |
| 인천 원본 사건 435개 및 관련 100편 부분집합 | F1 누적 5,647.7초 = 94.1 기체·분, 7편/7대, 최대 1,187.8초 = 19.8분, 진행 중 4편 |
| 실제 Cesium/Web | 격리 앱에서 기존 운항 분석, 두 새 탭, 필터 목록, 동일 snapshot 편별 상세 확인 |
| 반응형 | 격리 하니스 1280×720, 1920×1080, 700×900, 540×900에서 바깥 가로 넘침 없음 |
| JSON | API 및 GUI 호출 시험 통과. IAB 다운로드 이벤트 대기는 시간 초과하여 실제 파일 저장 완료는 미확인 |
| UAM 임무 | validation 디렉터리가 비어 있음. scenario engine/session 등 smoke만 수행했으며 전체 native 임무 검증의 대체가 아님 |

인천 자료는 전체 하루 운항이 아니라 당시 기록의 부분집합이다. 누락된 계획 생성 파라미터를 복원했다고 주장하지 않는다.
독립 최종 코드 검토의 중요 지적 7개는 실패 재현 후 수정했다. 늦은 필터 응답, 늦게 도착한 선택지,
수동 출처 분류, 종료 시간이 있는 과거 hold, 동일 시각 순서 불명 사건, 무관한 telemetry에 의한 구간 분할,
거꾸로 된 마일스톤을 포함한다.

### 대규모 측정

합성 20,000편, 94,000사건을 tracemalloc과 함께 측정했다. 실제 운항 서버의 응답시간 보장은 아니다.

| 계산 | 경과 | peak Python 메모리 |
|---|---:|---:|
| 기존 report | 3.2651초 | 76,332,790 byte |
| 최초 진단 | 6.8425초 | 122,733,563 byte |
| warm 필터 조회 | 0.8428초 | 2,925,162 byte |

### 재현 명령

```powershell
$py = 'D:/AeroDT/project_support/environment/web_venv/Scripts/python.exe'
& $py -m pytest project_support/tests/web_live/test_operations_diagnostics_facts.py project_support/tests/web_live/test_operations_waits.py project_support/tests/web_live/test_operations_plan_fit.py project_support/tests/web_live/test_operations_diagnostics.py project_support/tests/web_live/test_operations_diagnostics_api.py project_support/tests/web_live/test_operations_diagnostics_performance.py project_support/tests/web_live/test_operations_analysis.py project_support/tests/web_live/test_operational_audit.py project_support/tests/web_live/test_operations_large_records.py project_support/tests/web_live/test_schedule_planning.py project_support/tests/web_live/test_scenario_engine.py project_support/tests/web_live/test_scenario_session.py project_support/tests/web_live/test_physical_operations.py -q --tb=short
node --test project_support/tests/web_live/browser/operations_analysis.test.mjs project_support/tests/web_live/browser/operations_diagnostics.test.mjs
node --test project_support/tests/web_live/browser/*.test.mjs
& $py -m project_support.tools.verify_operations_diagnostics --source data/workspace/analysis/operations_diagnostics_20260924/incheon_source.json --output data/workspace/analysis/operations_diagnostics_20260924/incheon_recheck.json
& $py -m project_support.tools.verify_operations_diagnostics --synthetic-flights 20000 --output data/workspace/analysis/operations_diagnostics_20260924/benchmark_recheck.json
```

출력 이름은 존재하지 않는 경로를 선택한다. 전체 Node 기존 실패 비교는 `browser_baseline_comparison.json`에 저장했다.
해당 비교는 이 작업 전 커밋 03a0665의 분석 파일과 같은 나머지 작업 파일로 구성한 독립 mirror에서 수행했다.

## 구현 중 결정과 한계

1. 현재 수정 중인 통합 checkout에서 분석 파일만 변경했다. 사용자 작업을 초기화하거나 복제하지 않았다. 다른 진행 중 작업의 영향은 전체 시험 baseline 비교로 구분했다.
2. 작업 기록과 증거는 저장소 규칙에 따라 data/workspace 아래에 두었다. Git 추적되지 않는 증거의 장기 보존은 별도 백업이 필요하다.
3. 최소 인천 수치 재현은 시험에 직접 넣고 실제 원본 검산을 별도로 수행했다. 중복 fixture를 줄이되 하루 전체 검증으로 확대 해석하지 않는다.
4. 공용 styles.css는 수정하지 않고 기존 창/표 스타일을 재사용했다. 좁은 표는 내부 가로 스크롤이 필요하다.
5. 실행 초기화는 현재 runtime이 생성하는 새 scenario_id를 이용해 판별한다. 향후 같은 ID를 재사용한다면 별도 generation 식별자가 필요하다.
6. CSV/session에 보존되지 않은 수요 및 계획 생성 설정은 unknown으로 남긴다. 수요 대비 공급 결론을 내리려면 생성 당시 입력 이력 저장이 선행돼야 한다.
7. 검증 도구의 지원 진입점은 python -m이다. Python 파일 직접 실행은 지원하지 않는다.
8. 저장소 개발 기록 규칙 때문에 계측 증거를 삭제하지 않았다. 임시 baseline mirror 정리는 실행 정책에서 차단되어 남겨두었으며 다른 수단으로 삭제하지 않았다.

보류한 사소한 코드 검토 지적은 없다. 실제 다운로드 파일 저장과 native 전체 임무는 위와 같이 미검증이다.

## 적용 상태

코드는 저장됐으며 독립 포트에서 실행했다. 사용자가 이용 중인 8766 서버와 기존 브라우저 탭은
재시작/초기화/새로고침하지 않았다. 운영 화면에 적용하려면 다음 안전한 서버 재시작과 화면 새로고침이 필요하다.
