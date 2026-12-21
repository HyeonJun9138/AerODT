# 기록 기반 운항 진단 v1

상태: 읽기 전용 1차 구현 및 격리 검증 완료. 운영 서버 미적용.
설계는 `architecture/20260924_uam_operations_diagnostics_design.md`, 검증과 제한은
`architecture/20260924_uam_operations_diagnostics_delivery.md`에 기록한다.

기존 분석 API와 terminal 누적 정의를 보존하고 별도 읽기 전용 diagnostics API를 추가한다.
새 응답은 schema_version=1/analysis_version=1이며 시나리오, 자료 종류, 관측 시각과 사건 digest로
snapshot을 식별한다. 상세/내보내기의 만료 snapshot은 409, 누락 기록은 404, 잘못된 필터는 422다.

계획 입력의 기존 lift_off/handoff/turnaround 및 자원 대기 필드를 선택적으로 보존한다.
없는 값은 null이다. 기록 당시 수요/계획 파라미터가 없으면 현재 설정으로 채우지 않는다.
진단은 지시 기록의 파생 결과이며 점유, 순수 물리 소요, 인과 효과를 의미하지 않는다.
동일 시간 복수 원인은 mixed로 합집합 처리하며 종료 불명 구간은 추정/관측 하한으로 표시한다.
현재 상태/PSU/계획은 변경하지 않는다. 시설 효과와 계획 자동 반영은 별도 후속 범위다.

## 공개 조회 계약

- `GET /api/simulation/analysis/diagnostics`: 출처, 관측 시각, snapshot, 필터별 집계와 페이지화한 진단.
- `GET /api/simulation/analysis/diagnostics/sorties/{flight_id}`: 같은 snapshot의 편별 구간과 계획 비교.
- `GET /api/simulation/analysis/diagnostics/export`: 같은 snapshot 및 필터의 JSON. 파일 기록/운항 변경 없음.
- 출처는 기존 OperatingReports 선택을 따르며 Simulation과 Physical을 구분한다.
- 상세 및 내보내기에는 요약에서 받은 snapshot_id를 전달한다. 만료된 상세를 현재 값으로 대체하지 않는다.
- 일반 요약 캐시 갱신만으로 기존 진단 snapshot을 만료시키지 않되, 새 진단 발행이나 실행/출처 변경 시 만료한다.
- 진단 파생 계산은 세션 잠금 밖에서 한 번만 실행하고 읽기 전용 입력 복사본을 이용한다.

## 검증 진입점

`python -m project_support.tools.verify_operations_diagnostics --source <input.json> --output <new-output.json>`
또는 `--synthetic-flights 20000`을 사용한다. 기존 출력 덮어쓰기는 거절한다.
기존 report, 추가 cold 진단, warm 필터 조회의 시간과 Python peak memory를 각각 기록한다.
