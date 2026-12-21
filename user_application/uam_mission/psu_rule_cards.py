"""Condition cards for the observed-traffic PSU in the UAM scenario.

The comparisons mirror the branches named in the comments below. The only
editable inputs are the parameters the scenario already reads from its policy.
"""
from digital_twin.simulation import decision_policy


def condition(subject, comparison, parameter=None):
    return {"subject": subject, "comparison": comparison, "parameter": parameter}


def rule(identifier, title, conditions, action, otherwise=None, *, mode=None, match="all"):
    return {
        "id": identifier, "title": title, "conditions": conditions, "match": match,
        "action": action, "otherwise": otherwise, "mode": mode,
        "settings": list(dict.fromkeys(item["parameter"] for item in conditions if item["parameter"])),
    }


def group(identifier, label, *rules):
    return {"id": identifier, "label": label, "rules": rules}


RULE_GROUPS = (
    # ScenarioEngine._select_fatos/_departure_blockers, PsuSequencer.departure_blockers.
    group("departure_fato", "출발 배정과 이륙 허가",
          rule("allocate_fatos", "출발 전에 FATO와 경로 조합 선택", [
              condition("연결된 FATO로 분산 배정", "켜짐", "allocate_fatos"),
              condition("출발과 도착 FATO 조합", "이착륙 역할과 항로 연결 충족"),
              condition("출발 주기장에서 이륙 FATO까지", "연결된 유도로 후보 있음"),
          ], "출발 차단과 도착 예상 대기를 비교해 FATO와 경로 배정", "계획 FATO 사용 또는 연결 경로 확보 대기"),
          rule("departure_blocked", "출발 차단 확인", [
              condition("출발 FATO", "폐쇄, 사용 불가 또는 다른 기체가 점유"),
              condition("예정 상승 경로", "사용 중인 터미널 보호 구간과 겹침"),
          ], "출발 주기장에서 대기하고 원인과 차단 기체 기록", "착륙편 우선과 출발 허용 구간 확인", match="any"),
          rule("departure_window", "초기 접근 중 이륙할 시간 창 확인", [
              condition("교차하는 도착편", "초기 접근 구간을 예약했고 정상 비행 중"),
              condition("출발편", "자동 운항이며 유도로, 수직 이륙, 상승 경로가 모두 있음"),
              condition("유도로, 이륙, 상승 소요 + 보호 여유", "< 도착편의 실제 남은 접지 시간"),
              condition("보호 여유", "최종 진입 확인 시점과 혼합 간격 중 큰 값 + ETA 여유"),
          ], "출발 시간 창이 있는 것으로 판단. 실제 점유는 계속 검사", "시간 창이 입증되지 않으면 출발 보류"),
          rule("departure_arrival_priority", "공중 대기 중인 도착편 우선", [
              condition("교차 경로 사전 차단", "켜짐", "terminal_separation"),
              condition("예측 접근 허가", "켜짐", "predictive_arrivals"),
              condition("도착편", "공중에 있고 접근 예정과 주기장 배정 유효"),
              condition("도착편 대기 시간", "≥ 연속 착륙 간격과 혼합 간격 중 큰 값"),
              condition("접근 시작 또는 대기점 복귀", "출발 경로와 겹치며 진입 가능"),
              condition("같은 버티포트의 다른 FATO", "분리 가정을 적용하지 않는 경우"),
          ], "교차하는 새 출발을 보류", "다른 패드, 지상, 경로 차단 조건이 없으면 출발 허가"),
          rule("departure_gates", "목적지 주기장 수용량 확인", [
              condition("목적지 수요", "직접 출발 또는 연계 출발 후 수용량 이내"),
              condition("연계하는 출발편", "모두 출발 준비 및 자원 확보"),
          ], "출발 또는 연계 출발을 확정", "출발지 GATE를 유지하고 목적지 수용량 재확인")),
    # ScenarioEngine._preview_arrival_entry/_meter_arrival_entry.
    group("arrival_entry", "출발 전 도착 간격",
          rule("entry_queue", "도착 대기열 배정", [
              condition("FATO마다 도착 대기열 분리", "켜짐", "entry_per_fato"),
          ], "같은 도착 FATO의 예약 및 진행 편과 비교", "같은 버티포트 전체의 예약 및 진행 편과 비교"),
          rule("entry_meter", "예상 접지 간격 확보", [
              condition("다른 편과 예상 접지 간격", "< 아래 세 값 중 최댓값"),
              condition("진입 간격 기준", "사용", "entry_spacing_s"),
              condition("접근 시작 최소 간격", "이 값의 2배 사용", "approach_headway_s"),
              condition("연속 착륙 최소 간격", "사용", "fato_landing_separation_s"),
          ], "예상 도착을 다음 슬롯으로 옮기고 그만큼 출발지 GATE에서 대기", "출발 전 공용 패드와 상승 경로 확인"),
          rule("entry_recheck", "출발 직전에 관측된 도착 수요 재확인", [
              condition("기존 출발 예약의 대기 시간", "종료"),
              condition("실제 비행 또는 체공 중인 도착편", "같은 대기열에 예약과 겹치는 예상 접지 있음"),
          ], "기존 예약 순번을 유지한 채 새 출발 시각 계산", "관측 교통에 따른 출발 보류 해제")),
    # PsuSequencer.request_arrival/refresh_arrivals/begin_approach.
    group("arrival_sequence", "착륙 번호와 접근 간격",
          rule("arrival_energy_order", "예상 대기와 접지 잔량으로 순서 결정", [
              condition("같은 FATO에 접근을 기다리는 편", "선택 기준 적용", "arrival_sequence_policy"),
          ], "각 후보 슬롯에서 추가로 기다릴 시간과 접지 시 남을 잔량을 비교한다. 접근 중인 편과 패드의 사용 간격은 먼저 확보한다."),
          rule("arrival_slot", "착륙 요청의 순번과 슬롯", [
              condition("발급된 유효한 착륙 번호", "있음"),
          ], "번호 유지. 이미 진입한 접근과 점유를 보호하며 예측 슬롯 갱신", "새 번호 발급 후 같은 FATO의 예약 사이에서 슬롯 검색"),
          rule("fato_separation", "FATO 사용 순서별 시간 간격", [
              condition("착륙 다음 착륙", "최소", "fato_landing_separation_s"),
              condition("이륙 다음 이륙", "최소", "fato_departure_separation_s"),
              condition("이륙과 착륙이 이어짐", "최소", "fato_mixed_separation_s"),
          ], "해당 종류에 필요한 간격까지 다음 사용 시각 이동", match="cases"),
          rule("approach_window", "접근 시작 창과 선행편 확인", [
              condition("갱신한 접지 ETA에 더하는 여유", "적용", "prediction_buffer_s"),
              condition("현재 시각 + 0.5초", "≥ 예약된 접근 시작 시각"),
              condition("같은 FATO에서 더 이른 슬롯의 준비된 미진입 편", "없음"),
          ], "같은 FATO의 접근 간격과 동시 수 확인", "접근 시작 보류"),
          rule("approach_headway", "동시 접근과 선행편 간격", [
              condition("같은 FATO의 시작한 미해제 접근 및 착륙 수", "<", "approach_capacity"),
              condition("앞선 각 편의 접근 시작 후 경과", "≥", "approach_headway_s"),
          ], "경로 분리 확인 후 접근 허가", "선행 접근 간격 대기")),
    # TerminalReservations.blockers and ScenarioEngine._arrival_entry_route.
    group("crossing", "교차 경로와 접근 진입",
          rule("terminal_block", "교차하는 보호 구간 차단", [
              condition("교차 경로 사전 차단", "켜짐", "terminal_separation"),
              condition("경로 보호 구간의 수평 분리", "기준 이내", "terminal_horizontal_m"),
              condition("경로 보호 구간의 수직 분리", "기준 이내", "terminal_vertical_m"),
          ], "보호 구간이 겹치는 접근과 출발 보류", "FATO와 실시간 교통의 별도 차단 확인"),
          rule("terminal_separation_assumptions", "경로 사전 차단에서 제외하는 조합", [
              condition("같은 버티포트의 서로 다른 FATO", "다른 FATO 공중 분리 가정이 켜짐", "assume_distinct_fatos_separated"),
              condition("하나는 접근, 하나는 출발인 경로", "이착륙 우측 분리 가정이 켜짐", "assume_mixed_separated"),
          ], "해당 조합은 경로 사전 차단에서 제외. 실제 점유와 주변 교통 판단은 유지", match="any"),
          rule("progressive_approach", "초기 접근만 허가", [
              condition("예측 접근 허가", "켜짐", "predictive_arrivals"),
              condition("초기 접근 구간 먼저 투입", "켜짐", "progressive_approach"),
              condition("실제 남은 접지 시간", "> 최종 진입 확인 시점 + ETA 여유"),
              condition("최종 진입 전 초기 구간", "기존 보호 구간과 분리"),
          ], "분리된 구간만 예약. 공용 구간 앞에서 다시 확인", "전체 접근 구간의 경로 차단 확인"),
          rule("traffic_clear", "주변 교통과 대기점 복귀 확인", [
              condition("교통 지시", "양보 또는 분리 대기 상태가 아님"),
              condition("대기점에서 돌아오는 경로", "다른 기체와 분리"),
          ], "접근 구간 예약", "분리 대기 또는 지정 대기점으로 이동")),
    # ScenarioEngine native final gate and _release_arrival_pad; PsuSequencer.protect_departure_capacity.
    group("arrival_fato", "최종 착륙과 FATO 해제",
          rule("final_guard", "최종 착륙 확인 시작", [
              condition("실제 위치 기준 남은 접지 시간", "≤", "final_guard_s"),
              condition("예측 접근 허가", "켜짐", "predictive_arrivals"),
          ], "실제 패드 점유와 선행편을 최종 확인", "접근 구간 기준으로 계속 확인"),
          rule("departure_reserve", "착륙 후에도 겸용 FATO의 이륙 용량 확보", [
              condition("임박한 이륙 FATO 보호", "켜짐", "protect_departure_capacity"),
              condition("임박한 출발편", "출발 요청, 진행 중 또는 예고시간 안에 예정", "departure_reserve_lookahead_s"),
              condition("보호 목표", "겸용 FATO 수 × 비율을 올림", "departure_fato_reserve_ratio"),
              condition("착륙 선택 후 이용 가능한 겸용 FATO 수", "< 보호 목표, 현재 가용 수, 동시운항 가능 수 중 최솟값"),
          ], "이륙 용량 보호 대기", "이륙 용량 검사 통과"),
          rule("final_permission", "실제 점유를 보고 최종 착륙 허가", [
              condition("착륙 FATO", "사용 가능하며 다른 기체 점유 없음"),
              condition("같은 FATO의 선행편", "남아 있지 않음"),
              condition("이륙 용량, 교통, 접근 경로 및 출구 검사", "통과"),
          ], "최종 착륙 권한을 한 편에 확정하고 보호 구간 유지", "최종 진입을 보류하고 차단 사유 재확인"),
          rule("fato_release", "접지 이후 실제 FATO 이탈 확인", [
              condition("패드 이탈 후 조기 해제", "켜짐", "release_pad_at_touchdown"),
              condition("접지점과 기체의 실제 지상 거리", "≥", "pad_clear_radius_m"),
          ], "FATO 점유와 접근 보호 구간 해제", "경계 이탈까지 점유 유지. 조기 해제를 끄면 주기장 도착 시 해제")),
    # ScenarioEngine._ensure_arrival_gate/_assign_landed_gates/_forecast_arrival_gate.
    group("no_stand", "주기장 배정과 대기",
          rule("gate_assignment_phase", "GATE 배정 시점 결정", [
              condition("접지 후 GATE 배정", "켜짐", "assign_gate_after_touchdown"),
          ], "공중에서는 FATO와 교통 분리로 착륙 판단. 접지 후 GATE 배정 대기열에 등록", "착륙 전 현재 주기장과 출구부터 검사"),
          rule("gate_touchdown_queue", "접지한 기체부터 GATE 배정", [
              condition("실제 접지 기록", "있음"),
              condition("이 편의 GATE", "아직 없음"),
          ], "접지 시각 → 착륙 번호 → 운항편 ID 순으로 배정 시도", mode=True),
          rule("gate_touchdown_path", "사용 가능한 GATE와 연결 경로 선택", [
              condition("대체 GATE 검색 허용", "설정", "reassign_stand"),
              condition("선택 가능한 GATE", "비어 있고 다른 운항편의 예약 없음"),
              condition("GATE까지 연결된 경로", "한 개 이상 있음"),
          ], "완전히 열린 경로 우선. 이동 가능 거리와 총 경로 길이를 비교해 GATE와 경로 예약", "FATO에서 지상 대기", mode=True),
          rule("gate_touchdown_wait", "아직 GATE 또는 연결 경로가 없음", [
              condition("비어 있는 GATE와 유효한 연결 경로의 조합", "없음"),
          ], "지상 대기를 기록하고 실제로 이탈할 때까지 FATO 점유 유지", mode=True),
          rule("gate_before_landing", "기존 GATE와 출구 또는 대체 GATE 확보", [
              condition("현재 GATE", "비어 있고 연결 출구 통과 가능"),
              condition("움직이는 지상 기체 또는 최종 정렬 기체", "경로 변경하지 않음"),
          ], "기존 GATE와 출구 예약 유지", "재배정 설정을 따라 도달 가능한 빈 GATE 검색. 없으면 선예약 검사", mode=False),
          rule("gate_forecast", "이동 중인 출발편 뒤 GATE 선예약", [
              condition("출발편 뒤 게이트 선예약", "켜짐", "predictive_ground"),
              condition("예측 접근 허가", "켜짐", "predictive_arrivals"),
              condition("GATE 소유 출발편", "실제 출발 유도로 이동 중이며 후속 예약 충돌 없음"),
              condition("GATE와 도착 출구 해제 ETA", "착륙 전 기한과 지상 예측 범위 이내", "ground_lookahead_s"),
          ], "후속 한 편만 선예약. 실제 점유는 출발편이 이탈할 때까지 유지", "접근과 출구 확보 대기", mode=False),
          rule("gate_stage", "독립 FATO 선착륙 후 GATE 대기", [
              condition("GATE 해제까지 접지 후 예상 대기", "설정이 0초보다 크고 예상 대기가 이내", "landing_staging_wait_s"),
              condition("착륙 FATO", "비어 있고 출발편이 쓰는 FATO와 다름"),
              condition("선착륙 기체의 위치 및 접근 경로", "출발 유도로 및 상승 경로와 분리"),
              condition("GATE와 출구 해제", "지상 예측 범위 내이며 이동과 이동권 확인"),
          ], "최종 FATO와 이륙 용량 검사를 통과하면 선착륙. 실제로 이탈할 때 점유 해제", "최종 접근 대기", mode=False),
          rule("gate_recheck", "착륙 전 GATE를 잡을 수 없음", [
              condition("사전 배정 가능한 GATE", "대체 및 선예약 확인 후에도 없음"),
              condition("재확인할 때까지 예상 대기", "최소", "stand_wait_s"),
          ], "GATE 확보를 보류하고 착륙 슬롯을 뒤로 이동", mode=False)),
    # PsuSequencer.request_arrival and ScenarioEngine._hold_phases/native queue.
    group("holding", "공중 대기와 복귀",
          rule("hold_limit", "계산한 대기가 허용 한도를 넘음", [
              condition("예상 대기 시간", ">", "maximum_hold_s"),
          ], "허가를 거절하고 대기 한도 초과 보고", "최소 대기 기준 확인"),
          rule("hold_minimum", "공중 대기 분류", [
              condition("예상 대기 시간", "≥", "minimum_hold_s"),
          ], "공중 대기로 분류. 접근 창까지 지정 대기점 사용", "짧은 지연은 접근 시각 조정으로 흡수"),
          rule("hold_position", "대기점 이동과 복귀 허가", [
              condition("접근점 측면 및 상위 고도층", "사용 가능한 자리 있음"),
              condition("이동과 복귀 경로", "선행 교통 및 다른 대기점과 분리"),
          ], "대기 위치 및 이동 경로를 배정하고 복귀 완료까지 자리 유지", "대기 또는 다른 이동 경로 확인"),
          rule("hold_direct", "대기 구역 해제 후 복귀 경로", [
              condition("대기 구역에서 바로 접근", "접지 후 GATE 모드에서 켜짐", "direct_approach"),
              condition("대기점에서 하강 구간까지 경로", "연결과 분리 조건 충족"),
          ], "대기 지점에서 하강 구간으로 직접 진입", "진입점을 거쳐 접근"),
          rule("hold_kinematic", "시간 기반 재생의 대기 반경과 정지 시간", [
              condition("대기점까지 이동하는 속도", "사용", "hold_speed_mps"),
              condition("예상 대기 시간 × 이동 속도 ÷ 3", "최소 반경 이상", "hold_min_radius_m"),
              condition("대기 반경", "최대", "hold_radius_m"),
              condition("예상 대기에서 왕복 시간을 뺀 값", "정지 시간 하한 적용", "hold_min_station_s"),
          ], "반경 안의 분리된 대기점을 찾아 이동, 정지, 복귀")),
)


def describe(configured):
    values = decision_policy.validate(configured)["psu"]
    used = {key for item in RULE_GROUPS for rule in item["rules"] for key in rule["settings"]}
    parameters = [p for p in decision_policy.PSU_PARAMETERS if p["id"] in used and not p.get("source")]
    return {"groups": RULE_GROUPS, "parameters": parameters,
            "values": {p["id"]: values[p["id"]] for p in parameters}}
