"""What a flight test keeps: the same columns for every flight, the stages it went through and its figures.

Calculated in C++: include/aerodt/solutions/aam/aircraft_analysis/flight_record.hpp has the columns and the figures.
Here are the words of the stages and the failures, and the record as it is stored.
"""

from functools import partial

from foundation.native import load

_native = load("flight_record")
SAMPLE_S = _native.SAMPLE_S
last_flight_stage = _native.last_flight_stage
metric_catalog = _native.metric_catalog
flight_metrics = _native.flight_metrics
GROUPS = [
    dict(id="flight", name="비행 상태", name_en="Flight state"),
    dict(id="control", name="틸트와 조종면", name_en="Tilt and surfaces"),
    dict(id="output", name="제어 출력", name_en="Control outputs"),
    dict(id="aero", name="공력", name_en="Aerodynamics"),
    dict(id="drive", name="로터와 전력", name_en="Rotors and power"),
    dict(id="wind", name="바람", name_en="Wind"),
]
STAGES = {
    "depart_wait": ("출발 대기", "Stand by"), "climb": ("수직 상승", "Vertical climb"), "depart_hover": ("호버", "Hover"),
    "rotor_climb": ("로터 전진 상승", "Rotor-borne climbing departure"),
    "conversion": ("천이", "Conversion"), "route_cruise": ("순항", "Cruise"), "recover": ("복귀 천이", "Reconversion"),
    "rotor_descent": ("로터 전진 하강", "Rotor-borne descending approach"),
    "pad_approach": ("패드 접근", "Pad approach"), "arrival_hover": ("도착 호버", "Arrival hover"),
    "land": ("수직 착륙", "Vertical landing"), "arrive_wait": ("착륙 대기", "Parked"),
    "complete": ("완료", "Complete"), "failed": ("실패", "Failed"),
}
FAILURES = {
    "collision": "충돌", "departure_unstable": "출발 대기 중 불안정", "pad_miss": "패드 밖 접지",
    "low_battery": "배터리 부족", "unexpected_ground": "비행 중 접지", "phase_timeout": "단계 시간 초과",
    "insufficient_range": "출발 보류, 착륙 예비량 포함 항속 부족",
    "attitude_limit": "롤 또는 피치 90° 도달", "diverged": "계산 발산", "stopped": "중단",
}
METRIC_GROUPS = [
    dict(id="total", name="전체", name_en="Whole flight"), dict(id="conversion", name="천이", name_en="Conversion"),
    dict(id="cruise", name="순항", name_en="Cruise"), dict(id="reconversion", name="복귀 천이", name_en="Reconversion"),
    dict(id="envelope", name="비행 영역", name_en="Envelope"),
]

# (id, name, name_en, unit, group, decimals, reference column, read): `read` answers for one state, None where the record itself
# has to know (the distance flown, the share of the weight on the wing).
COLUMNS = [(*words, partial(_native.read_column, words[0]) if single else None) for *words, single in _native.columns()]


def column_catalog():
    """The columns, their words and units, for the result screens and the downloads."""
    return dict(
        groups=GROUPS,
        columns=[dict(id=key, name=ko, name_en=en, unit=unit, group=group, decimals=decimals, reference=reference)
                 for key, ko, en, unit, group, decimals, reference, _ in COLUMNS],
        stages=[dict(id=key, name=ko, name_en=en) for key, (ko, en) in STAGES.items()],
        failures=FAILURES, sample_s=SAMPLE_S,
    )


class FlightRecord(_native.FlightRecord):
    def result(self, final, extra=None):
        """The record as it is stored: columns by name, stages, the outcome and the figures."""
        mission = final["mission"]
        outcome = "passed" if mission["test_phase"] == "complete" else "failed"
        reason = None if outcome == "passed" else (mission.get("failure_reason") or "stopped")
        stages = self.stages
        return dict(
            schema="aerodt.vdt_flight_record.v1", outcome=outcome, failure=reason,
            failure_name=FAILURES.get(reason) if reason else None,
            failed_stage=(mission.get("failed_stage") or last_flight_stage(stages)) if reason else None,
            columns=[column[0] for column in COLUMNS], rows=self.rows, stages=stages,
            metrics=flight_metrics(self, final), **(extra or {}))
