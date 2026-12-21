"""What a flight test keeps: the same columns for every flight, the stages it went through and its figures.

A flight is sampled on its own clock, whether it was flown for the screen or only for its data, so
two flights of one plan are compared sample for sample. The figures are worked out from the samples
kept here and from nothing else.
"""

from math import hypot, sqrt

G = 9.80665
SAMPLE_S = 0.08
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
    "insufficient_range": "출발 보류 · 착륙 예비량 포함 항속 부족",
    "attitude_limit": "롤 또는 피치 90° 도달", "diverged": "계산 발산", "stopped": "중단",
}


def _control(key):
    return lambda s: s["vdt"]["control"].get(key)


def _drive(index, key, scale=1.0):
    def read(s):
        value = s["vdt"]["drives"][index].get(key)
        return None if value is None else value * scale
    return read


def _nacelle(key, index):
    def read(s):
        pair = s["vdt"].get(key)
        return pair[index] if pair is not None and len(pair) == 2 else None
    return read


def _command(key, index, scale=1.0):
    """One part of a controller output; none while the aircraft waits on its wheels and nothing is asked."""
    def read(s):
        value = s["vdt"]["control"].get(key)
        return None if value is None or index >= len(value) else value[index] * scale
    return read


def _cell_margin(s):
    battery = s["vdt"]["battery"]
    cell, cutoff = battery.get("cell_v"), battery.get("cutoff_v")
    return cell - cutoff if cell is not None and cutoff is not None else None


def _columns():
    """(id, name, name_en, unit, group, decimals, reference column, read)."""
    # The KFDS powertrain reports the pack alone: its cells' columns stay empty.
    battery = lambda key: (lambda s: s["vdt"]["battery"].get(key))
    aero = lambda key: (lambda s: s["vdt"]["aero"][key])
    wind = lambda key: (lambda s: s["vdt"]["wind"][key])
    table = [
        ("time_s", "시간", "Time", "s", "flight", 2, None, lambda s: s["time_s"]),
        ("altitude_m", "고도", "Altitude", "m", "flight", 2, "altitude_ref_m", lambda s: s["altitude_m"]),
        ("altitude_ref_m", "고도 지령", "Altitude target", "m", "flight", 2, None, lambda s: s["mission"].get("height_ref_m")),
        ("airspeed_mps", "대기속도", "Airspeed", "m/s", "flight", 2, "speed_ref_mps", lambda s: s["airspeed_mps"]),
        ("speed_ref_mps", "속도 지령", "Speed target", "m/s", "flight", 2, None, _control("speed_ref_mps")),
        ("groundspeed_mps", "지상속도", "Ground speed", "m/s", "flight", 2, None, lambda s: hypot(s["north_mps"], s["east_mps"])),
        ("north_mps", "북쪽 속도", "North velocity", "m/s", "flight", 2, None, lambda s: s["north_mps"]),
        ("east_mps", "동쪽 속도", "East velocity", "m/s", "flight", 2, None, lambda s: s["east_mps"]),
        ("climb_mps", "수직속도", "Vertical speed", "m/s", "flight", 3, "climb_ref_mps", lambda s: s["climb_mps"]),
        ("climb_ref_mps", "수직속도 지령", "Vertical speed target", "m/s", "flight", 3, None, _control("climb_ref_mps")),
        ("roll_deg", "롤", "Roll", "°", "flight", 3, "roll_ref_deg", lambda s: s["roll_deg"]),
        ("roll_ref_deg", "롤 지령", "Roll target", "°", "flight", 3, None, _control("roll_ref_deg")),
        ("pitch_deg", "피치", "Pitch", "°", "flight", 3, "pitch_ref_deg", lambda s: s["pitch_deg"]),
        ("pitch_ref_deg", "피치 지령", "Pitch target", "°", "flight", 3, None, _control("pitch_ref_deg")),
        ("heading_deg", "방위", "Heading", "°", "flight", 2, "heading_ref_deg", lambda s: s["heading_deg"]),
        ("heading_ref_deg", "방위 지령", "Heading target", "°", "flight", 2, None, _control("heading_ref_deg")),
        ("p_dps", "롤 각속도 p", "Roll rate p", "°/s", "flight", 3, None, lambda s: s["vdt"]["rates_deg_s"][0]),
        ("q_dps", "피치 각속도 q", "Pitch rate q", "°/s", "flight", 3, None, lambda s: s["vdt"]["rates_deg_s"][1]),
        ("r_dps", "요 각속도 r", "Yaw rate r", "°/s", "flight", 3, None, lambda s: s["vdt"]["rates_deg_s"][2]),
        ("load_factor", "하중배수 nz", "Load factor nz", "g", "flight", 3, None,
         lambda s: -s["sensors"]["imu"]["specific_force_mps2"][2] / G),
        ("north_m", "북쪽 위치", "North", "m", "flight", 1, None, lambda s: s["north_m"]),
        ("east_m", "동쪽 위치", "East", "m", "flight", 1, None, lambda s: s["east_m"]),
        ("track_m", "비행 거리", "Distance flown", "m", "flight", 1, None, None),
        ("tilt_left_deg", "왼쪽 나셀 틸트", "Left nacelle tilt", "°", "control", 2, "tilt_left_cmd_deg",
         lambda s: s["vdt"]["tilt_from_vertical_deg"][0]),
        ("tilt_right_deg", "오른쪽 나셀 틸트", "Right nacelle tilt", "°", "control", 2, "tilt_right_cmd_deg",
         lambda s: s["vdt"]["tilt_from_vertical_deg"][1]),
        ("tilt_ref_deg", "공통 틸트 지령", "Collective tilt target", "°", "control", 2, None, _control("tilt_ref_deg")),
        ("aileron_deg", "에일러론", "Aileron", "°", "control", 3, "aileron_cmd_deg", lambda s: s["vdt"]["surface_deg"][0]),
        ("aileron_cmd_deg", "에일러론 지령", "Aileron target", "°", "control", 3, None, lambda s: s["vdt"]["surface_cmd_deg"][0]),
        ("ruddervator_left_deg", "왼쪽 러더베이터", "Left ruddervator", "°", "control", 3, "ruddervator_left_cmd_deg",
         lambda s: s["vdt"]["surface_deg"][1]),
        ("ruddervator_left_cmd_deg", "왼쪽 러더베이터 지령", "Left ruddervator target", "°", "control", 3, None,
         lambda s: s["vdt"]["surface_cmd_deg"][1]),
        ("ruddervator_right_deg", "오른쪽 러더베이터", "Right ruddervator", "°", "control", 3, "ruddervator_right_cmd_deg",
         lambda s: s["vdt"]["surface_deg"][2]),
        ("ruddervator_right_cmd_deg", "오른쪽 러더베이터 지령", "Right ruddervator target", "°", "control", 3, None,
         lambda s: s["vdt"]["surface_cmd_deg"][2]),
        ("allocation_residual", "힘 배분 잔차", "Allocation residual", "", "output", 4, None, _control("residual")),
        # What the control law asks of the actuators, and what each drive is then sent (the actuator outputs).
        ("roll_moment_cmd_nm", "롤 모멘트 지령", "Roll moment command", "N·m", "output", 2, None, _command("torque_ref_nm", 0)),
        ("pitch_moment_cmd_nm", "피치 모멘트 지령", "Pitch moment command", "N·m", "output", 2, None, _command("torque_ref_nm", 1)),
        ("yaw_moment_cmd_nm", "요 모멘트 지령", "Yaw moment command", "N·m", "output", 2, None, _command("torque_ref_nm", 2)),
        ("forward_force_cmd_n", "전진 힘 지령", "Forward force command", "N", "output", 1, None, _command("force_ref_n", 0)),
        ("side_force_cmd_n", "옆 힘 지령", "Side force command", "N", "output", 1, None, _command("force_ref_n", 1)),
        ("up_force_cmd_n", "위쪽 힘 지령", "Upward force command", "N", "output", 1, None, _command("force_ref_n", 2, -1.0)),
    ]
    names = (("1", "M1 앞 오른쪽", "M1 front right"), ("2", "M2 뒤 왼쪽", "M2 rear left"),
             ("3", "M3 앞 왼쪽", "M3 front left"), ("4", "M4 뒤 오른쪽", "M4 rear right"))
    for index, (number, ko, en) in enumerate(names):
        table.append((f"rotor_cmd_{number}_pct", f"{ko} 로터 지령", f"{en} rotor command", "%", "output", 1, None,
                      _command("rotor_fraction", index, 100.0)))
    for index, (number, ko, en) in enumerate(names):
        table.append((f"duty_{number}_pct", f"{ko} PWM 듀티", f"{en} PWM duty", "%", "output", 1, None, _drive(index, "duty", 100.0)))
    table += [
        ("alpha_deg", "받음각 α", "Angle of attack α", "°", "aero", 3, None, aero("alpha_deg")),
        ("beta_deg", "옆미끄럼각 β", "Sideslip β", "°", "aero", 3, "sideslip_ref_deg", aero("beta_deg")),
        ("sideslip_ref_deg", "옆미끄럼각 지령", "Sideslip target", "°", "aero", 3, None, _control("sideslip_ref_deg")),
        ("qbar_pa", "동압", "Dynamic pressure", "Pa", "aero", 1, None, aero("qbar_pa")),
        ("lift_n", "양력", "Lift", "N", "aero", 0, None, aero("lift_n")),
        ("drag_n", "항력", "Drag", "N", "aero", 0, None, aero("drag_n")),
        ("wing_load", "날개 하중 분담", "Wing load share", "", "aero", 3, None, None),
    ]
    for index, (number, ko, en) in enumerate(names):
        table.append((f"thrust_{number}_n", f"{ko} 추력", f"{en} thrust", "N", "drive", 1, f"thrust_{number}_cmd_n",
                      _drive(index, "thrust_n")))
    for index, (number, ko, en) in enumerate(names):
        table.append((f"thrust_{number}_cmd_n", f"{ko} 추력 지령", f"{en} thrust command", "N", "drive", 1, None,
                      _drive(index, "target_thrust_n")))
    for index, (number, ko, en) in enumerate(names):
        table.append((f"rpm_{number}", f"{ko} 회전수", f"{en} speed", "rpm", "drive", 0, f"rpm_{number}_cmd", _drive(index, "rpm")))
    for index, (number, ko, en) in enumerate(names):
        table.append((f"rpm_{number}_cmd", f"{ko} 회전수 지령", f"{en} speed command", "rpm", "drive", 0, None,
                      _drive(index, "target_rpm")))
    for index, (number, ko, en) in enumerate(names):
        table.append((f"motor_current_{number}_a", f"{ko} 모터 전류", f"{en} motor current", "A", "drive", 1, None,
                      _drive(index, "current_a")))
    table += [
        ("thrust_total_n", "총 추력", "Total thrust", "N", "drive", 0, None, lambda s: sum(d["thrust_n"] for d in s["vdt"]["drives"])),
        ("blade_deg", "블레이드 피치각", "Blade pitch", "°", "drive", 2, None, _drive(0, "blade_deg")),
        ("power_kw", "배터리 출력", "Battery power", "kW", "drive", 3, None, lambda s: s["vdt"]["battery"]["power_w"] / 1000),
        ("current_a", "배터리 전류", "Battery current", "A", "drive", 1, None, battery("current_a")),
        ("voltage_v", "배터리 전압", "Battery voltage", "V", "drive", 2, None, battery("voltage_v")),
        ("cell_v", "셀 전압", "Cell voltage", "V", "drive", 3, None, battery("cell_v")),
        ("cell_ocv_v", "셀 개방 전압", "Cell open-circuit voltage", "V", "drive", 3, None, battery("cell_ocv_v")),
        ("cell_margin_v", "차단 전압까지 여유", "Margin to cutoff", "V", "drive", 3, None, _cell_margin),
        ("cell_temperature_c", "셀 온도", "Cell temperature", "°C", "drive", 1, None, battery("cell_temperature_c")),
        ("soc_pct", "충전율", "State of charge", "%", "drive", 3, None, battery("soc_pct")),
        ("drives_limited", "한계에 닿은 구동기 수", "Drives at a limit", "", "drive", 0, None,
         lambda s: sum(bool(d["limited"]) for d in s["vdt"]["drives"])),
        ("wind_speed_mps", "풍속", "Wind speed", "m/s", "wind", 2, None, wind("speed_mps")),
        ("wind_from_deg", "풍향", "Wind from", "°", "wind", 1, None, wind("from_deg")),
        ("wind_up_mps", "상승풍", "Updraught", "m/s", "wind", 2, None, wind("up_mps")),
    ]
    # Append to preserve every earlier column index in the v1 record.
    for index, (side, name) in enumerate((("left", "왼쪽"), ("right", "오른쪽"))):
        table.append((f"tilt_{side}_cmd_deg", f"{name} 나셀 지령", f"{side.title()} nacelle target",
                      "°", "control", 2, None, _nacelle("tilt_target_from_vertical_deg", index)))
        table.append((f"tilt_{side}_rate_dps", f"{name} 나셀 각속도", f"{side.title()} nacelle rate",
                      "°/s", "control", 3, None, _nacelle("tilt_rate_deg_s", index)))
    for index, (number, ko, en) in enumerate(names):
        table.append((f"axial_inflow_{number}_mps", f"{ko} 축 방향 유입속도", f"{en} axial inflow",
                      "m/s", "drive", 3, None, _drive(index, "axial_inflow_mps")))
    table.append(("discharge_limit_w", "전지 가용 출력", "Pack power limit", "W", "drive", 1, None,
                  battery("discharge_limit_w")))
    for index, (number, ko, en) in enumerate(names):
        table.append((f"hub_agl_{number}_m", f"{ko} 지면 높이", f"{en} hub height",
                      "m", "drive", 3, None, _drive(index, "hub_agl_m")))
        table.append((f"ground_force_{number}_n", f"{ko} 지면효과 추가 추력", f"{en} ground effect increment",
                      "N", "drive", 3, None, _drive(index, "ground_force_n")))
    return table


COLUMNS = _columns()
INDEX = {column[0]: at for at, column in enumerate(COLUMNS)}


def column_catalog():
    """The columns, their words and units, for the result screens and the downloads."""
    return dict(
        groups=GROUPS,
        columns=[dict(id=key, name=ko, name_en=en, unit=unit, group=group, decimals=decimals, reference=reference)
                 for key, ko, en, unit, group, decimals, reference, _ in COLUMNS],
        stages=[dict(id=key, name=ko, name_en=en) for key, (ko, en) in STAGES.items()],
        failures=FAILURES, sample_s=SAMPLE_S,
    )


def last_flight_stage(stages):
    """A stopped or diverged flight can end without a terminal marker in the recorded stages."""
    return next((stage["id"] for stage in reversed(stages) if stage["id"] not in ("failed", "complete")), None)


class FlightRecord:
    def __init__(self, mass_kg, interval_s=SAMPLE_S):
        self.mass_kg, self.interval_s = mass_kg, interval_s
        self.rows, self.stages = [], []
        self.next_s = 0.0
        self.track = 0.0
        self.last_position = None

    def sample(self, s):
        """Keep this state if its time has come. Every stage change is kept, whenever it comes."""
        stage, now = s["mission"]["test_phase"], s["time_s"]
        position = (s["north_m"], s["east_m"])
        if self.last_position is not None:
            self.track += hypot(position[0] - self.last_position[0], position[1] - self.last_position[1])
        self.last_position = position
        changed = not self.stages or self.stages[-1]["id"] != stage
        if changed:
            if self.stages:
                self.stages[-1]["end_s"] = now
            self.stages.append(dict(id=stage, start_s=now, end_s=now))
        self.stages[-1]["end_s"] = now
        if not changed and now + 1e-9 < self.next_s:
            return
        if self.rows and self.rows[-1][0] == round(now, 2):
            return
        self.next_s = now + self.interval_s
        row = []
        for key, _, _, _, _, decimals, _, read in COLUMNS:
            if key == "track_m":
                value = self.track
            elif key == "wing_load":
                value = s["vdt"]["aero"]["lift_n"] / (self.mass_kg * G)
            else:
                value = read(s)
            row.append(None if value is None or value != value else round(float(value), decimals))
        self.rows.append(row)

    def series(self, key):
        at = INDEX[key]
        return [row[at] for row in self.rows]

    def result(self, final, extra=None):
        """The record as it is stored: columns by name, stages, the outcome and the figures."""
        mission = final["mission"]
        outcome = "passed" if mission["test_phase"] == "complete" else "failed"
        reason = None if outcome == "passed" else (mission.get("failure_reason") or "stopped")
        return dict(
            schema="aerodt.vdt_flight_record.v1", outcome=outcome, failure=reason,
            failure_name=FAILURES.get(reason) if reason else None,
            failed_stage=(mission.get("failed_stage") or last_flight_stage(self.stages)) if reason else None,
            columns=[column[0] for column in COLUMNS], rows=self.rows, stages=self.stages,
            metrics=flight_metrics(self, final), **(extra or {}))


def _stage_rows(record, stage):
    spans = [(item["start_s"], item["end_s"]) for item in record.stages if item["id"] == stage]
    # A stage ends where the next begins: the sample at that instant is the next stage's.
    return [row for row in record.rows if any(start <= row[0] < end for start, end in spans)]


def _values(rows, key):
    at = INDEX[key]
    return [row[at] for row in rows if row[at] is not None]


def _rms(values):
    return sqrt(sum(v * v for v in values) / len(values)) if values else None


def _deviation(rows, key, reference):
    a, b = INDEX[key], INDEX[reference]
    return [row[a] - row[b] for row in rows if row[a] is not None and row[b] is not None]


def metric_catalog():
    """Display fields for the test summaries and the saved per-flight records."""
    fields = []

    def add(key, ko, en, unit, decimals, group):
        fields.append(dict(id=key, name=ko, name_en=en, unit=unit, group=group, decimals=decimals))

    add("flight_time_s", "비행 시간", "Flight time", "s", 1, "total")
    add("distance_km", "비행 거리", "Distance", "km", 2, "total")
    add("energy_kwh", "소모 에너지", "Energy used", "kWh", 2, "total")
    add("soc_used_pct", "충전율 감소", "Charge used", "%", 1, "total")
    add("peak_power_kw", "최대 출력", "Peak power", "kW", 0, "total")
    add("pad_error_m", "착륙 위치 오차", "Landing position error", "m", 2, "total")
    add("building_clearance_m", "건물 최소 이격", "Least clearance over buildings", "m", 1, "total")
    add("pad_overshoot_m", "패드 지나침", "Run past the pad", "m", 1, "total")
    for group, ko, en in (("conversion", "천이", "Conversion"), ("reconversion", "복귀 천이", "Reconversion")):
        add(f"{group}_time_s", f"{ko} 시간", f"{en} time", "s", 1, group)
        add(f"{group}_distance_m", f"{ko} 거리", f"{en} distance", "m", 0, group)
        add(f"{group}_height_error_m", f"{ko} 중 고도 오차 최대", f"{en} height error, most", "m", 2, group)
        add(f"{group}_height_change_m", f"{ko} 중 고도 변화", f"{en} height change", "m", 1, group)
        add(f"{group}_pitch_max_deg", f"{ko} 중 피치 최대", f"{en} pitch, highest", "°", 1, group)
        add(f"{group}_pitch_min_deg", f"{ko} 중 피치 최소", f"{en} pitch, lowest", "°", 1, group)
        add(f"{group}_alpha_max_deg", f"{ko} 중 받음각 최대", f"{en} angle of attack, highest", "°", 1, group)
        add(f"{group}_alpha_min_deg", f"{ko} 중 받음각 최소", f"{en} angle of attack, lowest", "°", 1, group)
    add("cruise_time_s", "순항 시간", "Cruise time", "s", 1, "cruise")
    add("cruise_speed_mps", "순항 평균 속도", "Cruise speed, mean", "m/s", 2, "cruise")
    add("cruise_speed_error_mps", "순항 속도 오차 RMS", "Cruise speed error, RMS", "m/s", 2, "cruise")
    add("cruise_height_error_m", "순항 고도 오차 RMS", "Cruise height error, RMS", "m", 2, "cruise")
    add("cruise_altitude_max_m", "최고 고도", "Highest altitude", "m", 1, "cruise")
    add("alpha_max_deg", "받음각 최대", "Angle of attack, highest", "°", 1, "envelope")
    add("alpha_min_deg", "받음각 최소", "Angle of attack, lowest", "°", 1, "envelope")
    add("beta_max_deg", "옆미끄럼각 최대 크기", "Sideslip, largest", "°", 1, "envelope")
    add("roll_max_deg", "롤 최대 크기", "Roll, largest", "°", 1, "envelope")
    add("load_max_g", "하중배수 최대", "Load factor, highest", "g", 2, "envelope")
    add("load_min_g", "하중배수 최소", "Load factor, lowest", "g", 2, "envelope")
    add("limited_share_pct", "구동기 한계 시간 비율", "Time at a drive limit", "%", 1, "envelope")
    add("required_ah", "예비량 포함 필요 전하량", "Charge required with reserve", "Ah", 2, "total")
    add("available_ah", "출발 가능 전하량", "Charge available at departure", "Ah", 2, "total")
    add("parked_pad_error_m", "정차 위치 오차", "Parked position error", "m", 3, "total")
    add("landing_reserve_w", "절전 하강 시 가용 출력", "Power available at reserve descent", "W", 1, "total")
    add("landing_settled_s", "절전 하강 전 연속 안정 시간", "Stable time before reserve descent", "s", 2, "total")
    return fields


def flight_metrics(record, final):
    """Report the same ordered measurements in the file and in the case summary."""
    rows = record.rows
    values = {}
    span = lambda stage: sum(item["end_s"] - item["start_s"] for item in record.stages if item["id"] == stage) or None
    airborne = [row for row in rows if row[INDEX["altitude_m"]] > 0.3]
    flown = (airborne[-1][0] - airborne[0][0]) if airborne else None
    power = _values(rows, "power_kw")
    energy = sum(0.5 * (a[INDEX["power_kw"]] + b[INDEX["power_kw"]]) * (b[0] - a[0]) for a, b in zip(rows, rows[1:])) / 3600 if len(rows) > 1 else None
    soc = _values(rows, "soc_pct")
    values["flight_time_s"] = flown
    values["distance_km"] = record.track / 1000
    values["energy_kwh"] = energy
    values["soc_used_pct"] = soc[0] - soc[-1] if soc else None
    values["peak_power_kw"] = max(power) if power else None
    values["pad_error_m"] = final["mission"]["metrics"].get("landing_pad_error_m")
    # Kept by the flight itself (flight_profile.VdtProfileFlight.step): the buildings are not in the samples.
    values["building_clearance_m"] = final["mission"]["metrics"].get("building_clearance_m")
    values["pad_overshoot_m"] = final["mission"]["metrics"].get("pad_overshoot_m")
    for key in ("required_ah", "available_ah", "parked_pad_error_m", "landing_reserve_w", "landing_settled_s"):
        values[key] = final["mission"]["metrics"].get(key)
    for stage, group in (("conversion", "conversion"), ("recover", "reconversion")):
        part = _stage_rows(record, stage)
        height = _deviation(part, "altitude_m", "altitude_ref_m")
        altitude, pitch, alpha = _values(part, "altitude_m"), _values(part, "pitch_deg"), _values(
            [row for row in part if (row[INDEX["airspeed_mps"]] or 0) >= 10], "alpha_deg")
        track = _values(part, "track_m")
        values[f"{group}_time_s"] = span(stage)
        values[f"{group}_distance_m"] = track[-1] - track[0] if track else None
        values[f"{group}_height_error_m"] = max(map(abs, height)) if height else None
        values[f"{group}_height_change_m"] = altitude[-1] - altitude[0] if altitude else None
        values[f"{group}_pitch_max_deg"] = max(pitch) if pitch else None
        values[f"{group}_pitch_min_deg"] = min(pitch) if pitch else None
        values[f"{group}_alpha_max_deg"] = max(alpha) if alpha else None
        values[f"{group}_alpha_min_deg"] = min(alpha) if alpha else None
    cruise = _stage_rows(record, "route_cruise")
    speed = _values(cruise, "airspeed_mps")
    values["cruise_time_s"] = span("route_cruise")
    values["cruise_speed_mps"] = sum(speed) / len(speed) if speed else None
    values["cruise_speed_error_mps"] = _rms(_deviation(cruise, "airspeed_mps", "speed_ref_mps"))
    values["cruise_height_error_m"] = _rms(_deviation(cruise, "altitude_m", "altitude_ref_m"))
    values["cruise_altitude_max_m"] = max(_values(rows, "altitude_m"), default=None)
    moving = [row for row in airborne if (row[INDEX["airspeed_mps"]] or 0) >= 10]
    alpha, beta = _values(moving, "alpha_deg"), _values(moving, "beta_deg")
    roll, load = _values(airborne, "roll_deg"), _values(airborne, "load_factor")
    limited = _values(airborne, "drives_limited")
    values["alpha_max_deg"] = max(alpha) if alpha else None
    values["alpha_min_deg"] = min(alpha) if alpha else None
    values["beta_max_deg"] = max(map(abs, beta)) if beta else None
    values["roll_max_deg"] = max(map(abs, roll)) if roll else None
    values["load_max_g"] = max(load) if load else None
    values["load_min_g"] = min(load) if load else None
    values["limited_share_pct"] = 100 * sum(1 for v in limited if v) / len(limited) if limited else None

    out = []
    for field in metric_catalog():
        value = values[field["id"]]
        decimals = field.pop("decimals")
        out.append(dict(field, value=None if value is None else round(value, decimals), decimals=decimals))
    return out


METRIC_GROUPS = [
    dict(id="total", name="전체", name_en="Whole flight"), dict(id="conversion", name="천이", name_en="Conversion"),
    dict(id="cruise", name="순항", name_en="Cruise"), dict(id="reconversion", name="복귀 천이", name_en="Reconversion"),
    dict(id="envelope", name="비행 영역", name_en="Envelope"),
]
