# 기록 기반 운항 진단 v1

상태: 구현 중. 설계는 `architecture/20260924_uam_operations_diagnostics_design.md`.

기존 분석 API와 terminal 누적 정의를 보존하고 별도 읽기 전용 diagnostics API를 추가한다.
새 응답은 schema_version=1/analysis_version=1이며 시나리오, 자료 종류, 관측 시각과 사건 digest로
snapshot을 식별한다. 상세/내보내기의 만료 snapshot은 409, 누락 기록은 404, 잘못된 필터는 422다.

계획 입력의 기존 lift_off/handoff/turnaround 및 자원 대기 필드를 선택적으로 보존한다.
없는 값은 null이다. 기록 당시 수요/계획 파라미터가 없으면 현재 설정으로 채우지 않는다.
진단은 지시 기록의 파생 결과이며 점유, 순수 물리 소요, 인과 효과를 의미하지 않는다.
동일 시간 복수 원인은 mixed로 합집합 처리하며 종료 불명 구간은 추정/관측 하한으로 표시한다.
현재 상태/PSU/계획은 변경하지 않는다. 시설 효과와 계획 자동 반영은 별도 후속 범위다.
