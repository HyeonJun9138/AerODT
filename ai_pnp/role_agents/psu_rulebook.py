"""A PSU's judgement written down as rules, one ordered list a situation.

The managed-traffic engine (`digital_twin.simulation.managed_traffic`) stops at
every clash and asks the PSU seat what to do. A rulebook is one way to answer:
for each situation, rules are tried from the top; the first whose conditions
all hold gives the action; if none holds, the situation's `otherwise` does.
When the engine reports that an action cannot be carried out (no other route,
the hold would pass its limit), that rule is skipped and the next is tried.

Everything a rule can say is drawn from fixed lists (`CONDITIONS`, `ACTIONS`),
so a rulebook is data a person edits on screen, not code. The words follow the
existing decision charts (`digital_twin.simulation.decision_policy`).

This module decides; it holds no traffic state and changes none.
"""
from __future__ import annotations

import math
import operator

SCHEMA_VERSION = 1
MAX_RULES = 8
MAX_CONDITIONS = 3

SITUATIONS = {
    "departure_fato": {"label": "이륙 FATO 점유", "ask": "이륙하려는 FATO를 다른 기체가 쓰고 있습니다",
                       "actions": ("ground_wait", "other_fato", "cancel")},
    "arrival_entry": {"label": "도착 진입 혼잡", "ask": "예상 착륙 시각에 같은 도착 대기열의 다른 편이 이미 배정되어 있습니다",
                      "actions": ("ground_wait", "cancel")},
    "in_trail": {"label": "항로 종간 간격", "ask": "같은 방향 선행기와 간격이 모자랍니다",
                 "actions": ("ground_wait", "air_hold", "slow_down", "reroute", "change_level", "cancel")},
    "crossing": {"label": "교차와 합류 충돌 예상", "ask": "다른 항로의 기체와 같은 지점을 가까이 지납니다",
                 "actions": ("ground_wait", "air_hold", "slow_down", "reroute", "change_level", "cancel")},
    "arrival_fato": {"label": "착륙 FATO 점유", "ask": "도착할 때 착륙 FATO가 쓰이고 있습니다",
                     "actions": ("air_hold", "ground_wait", "slow_down", "other_fato", "divert", "cancel")},
    "no_stand": {"label": "주기장 없음", "ask": "착륙해도 들어갈 주기장이 없습니다",
                 "actions": ("air_hold", "wait_on_fato", "ground_wait", "slow_down", "divert", "cancel")},
    "late": {"label": "연착", "ask": "지연이 연착 기준을 넘었습니다", "actions": ("carry_on", "cancel")},
}
ACTIONS = {
    "ground_wait": {"label": "지상 대기", "note": "출발을 늦춥니다", "limit": {"label": "지상 대기 한도", "unit": "초", "min": 30, "max": 7200, "step": 30}},
    "air_hold": {"label": "공중 대기", "note": "앞 지점에서 기다립니다", "limit": {"label": "공중 대기 한도", "unit": "초", "min": 20, "max": 7200, "step": 20}},
    "wait_on_fato": {"label": "착륙 후 FATO에서 대기", "note": "착륙 전용 FATO를 계속 점유하고, 자리가 나면 주기장으로 이동합니다.",
                     "limit": {"label": "FATO 대기 한도", "unit": "초", "min": 1, "max": 90, "step": 1}},
    "slow_down": {"label": "감속", "note": "앞 구간을 천천히 납니다", "limit": {"label": "감속 한도", "unit": "%", "min": 2, "max": 40, "step": 1}},
    "reroute": {"label": "다른 항로", "note": "다음으로 빠른 항로로 바꿉니다", "limit": {"label": "늘어나는 시간 한도", "unit": "초", "min": 30, "max": 3600, "step": 30}},
    "other_fato": {"label": "다른 FATO", "note": "같은 버티포트의 다른 FATO를 씁니다", "limit": None},
    "change_level": {"label": "고도 변경", "note": "다른 고도층으로 옮깁니다", "limit": None},
    "divert": {"label": "회항", "note": "가까운 다른 버티포트에 내립니다", "limit": None},
    "cancel": {"label": "결항", "note": "이 편을 보내지 않습니다", "limit": None},
    "carry_on": {"label": "그대로 운항", "note": "늦더라도 보냅니다", "limit": None},
}
CONDITIONS = {
    "needed_s": {"label": "필요한 대기", "unit": "초", "min": 0, "max": 7200, "step": 10},
    "delay_s": {"label": "쌓인 지연", "unit": "초", "min": 0, "max": 14400, "step": 30},
    "held_s": {"label": "이미 공중 대기한 시간", "unit": "초", "min": 0, "max": 7200, "step": 10},
    "ground_wait_s": {"label": "이미 지상 대기한 시간", "unit": "초", "min": 0, "max": 14400, "step": 30},
    "reserve_s": {"label": "남는 체공 여유", "unit": "초", "min": 0, "max": 36000, "step": 60},
    "passengers": {"label": "탑승객", "unit": "명", "min": 0, "max": 30, "step": 1},
    "distance_km": {"label": "비행 거리", "unit": "km", "min": 0, "max": 500, "step": 1},
    "alternatives": {"label": "남은 다른 항로", "unit": "개", "min": 0, "max": 8, "step": 1},
    "hour": {"label": "시각", "unit": "시", "min": 0, "max": 23, "step": 1},
    "landing_only_fato": {"label": "착륙 전용 FATO", "kind": "flag", "min": 0, "max": 1, "step": 1},
}
OPERATORS = {">=": "이상", ">": "초과", "<": "미만", "<=": "이하"}
COMPARISONS = {">=": operator.ge, ">": operator.gt, "<": operator.lt, "<=": operator.le}
ORDER_KEYS = {"request": "먼저 요청한 순", "passengers": "탑승객 많은 순", "distance": "먼 거리 순"}


def _number(raw, field, low, high):
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
        raise ValueError(f"{field}: number expected")
    if not low <= raw <= high:
        raise ValueError(f"{field}: must be between {low:g} and {high:g}")
    return float(raw)


def _then(raw, field, situation):
    if not isinstance(raw, dict):
        raise ValueError(f"{field}: object expected")
    action = raw.get("action")
    if action not in SITUATIONS[situation]["actions"]:
        raise ValueError(f"{field}.action: one of {', '.join(SITUATIONS[situation]['actions'])}")
    out = {"action": action}
    limit = ACTIONS[action]["limit"]
    if limit and raw.get("limit") is not None:
        out["limit"] = _number(raw["limit"], f"{field}.limit", limit["min"], limit["max"])
    return out


def validate(raw):
    """A normalised rulebook, or ValueError('field: reason')."""
    if not isinstance(raw, dict):
        raise ValueError("rulebook: object expected")
    name = raw.get("name", "새 규칙집")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise ValueError("name: 1-80 characters expected")
    order_raw = raw.get("order") or {}
    if not isinstance(order_raw, dict) or order_raw.get("key", "request") not in ORDER_KEYS:
        raise ValueError(f"order.key: one of {', '.join(ORDER_KEYS)}")
    order = {"key": order_raw.get("key", "request"),
             "window_s": _number(order_raw.get("window_s", 120.0), "order.window_s", 0, 1800)}
    given = raw.get("situations") or {}
    if not isinstance(given, dict):
        raise ValueError("situations: object expected")
    situations = {}
    for situation, spec in SITUATIONS.items():
        entry = given.get(situation) or {}
        field = f"situations.{situation}"
        if not isinstance(entry, dict):
            raise ValueError(f"{field}: object expected")
        rules_raw = entry.get("rules") or []
        if not isinstance(rules_raw, list) or len(rules_raw) > MAX_RULES:
            raise ValueError(f"{field}.rules: at most {MAX_RULES} rules")
        rules, seen = [], set()
        for index, rule in enumerate(rules_raw):
            r_field = f"{field}.rules[{index}]"
            if not isinstance(rule, dict):
                raise ValueError(f"{r_field}: object expected")
            identifier = str(rule.get("id") or f"r{index + 1}")[:24]
            if identifier in seen or identifier == "otherwise":
                raise ValueError(f"{r_field}.id: '{identifier}' is used twice or reserved")
            seen.add(identifier)
            when_raw = rule.get("when") or []
            if not isinstance(when_raw, list) or not 1 <= len(when_raw) <= MAX_CONDITIONS:
                raise ValueError(f"{r_field}.when: 1 to {MAX_CONDITIONS} conditions")
            when = []
            for c_index, condition in enumerate(when_raw):
                c_field = f"{r_field}.when[{c_index}]"
                if not isinstance(condition, dict) or condition.get("field") not in CONDITIONS:
                    raise ValueError(f"{c_field}.field: one of {', '.join(CONDITIONS)}")
                if condition.get("op") not in OPERATORS:
                    raise ValueError(f"{c_field}.op: one of {', '.join(OPERATORS)}")
                limits = CONDITIONS[condition["field"]]
                value = _number(condition.get("value"), f"{c_field}.value", limits["min"], limits["max"])
                if limits.get("kind") == "flag" and (value != 1 or condition["op"] not in (">=", "<")):
                    raise ValueError(f"{c_field}: expected yes (>= 1) or no (< 1)")
                when.append({"field": condition["field"], "op": condition["op"], "value": value})
            rules.append({"id": identifier, "when": when, "then": _then(rule.get("then"), f"{r_field}.then", situation)})
        otherwise = _then(entry.get("otherwise") or {"action": spec["actions"][0]}, f"{field}.otherwise", situation)
        situations[situation] = {"rules": rules, "otherwise": otherwise}
    book = {"schema_version": SCHEMA_VERSION, "name": name.strip(), "order": order, "situations": situations}
    for key in ("id", "created_at", "updated_at"):
        if isinstance(raw.get(key), str):
            book[key] = raw[key]
    return book


def _holds(condition, context):
    value = context.get(condition["field"])
    if value is None:
        return False
    return COMPARISONS[condition["op"]](value, condition["value"])


class RulebookSeat:
    """Answers the engine's questions from a rulebook."""

    def __init__(self, rulebook):
        self.rulebook = validate(rulebook)

    def decide(self, situation, context, refused=()):
        entry = self.rulebook["situations"].get(situation)
        if entry is None:
            return None
        for rule in entry["rules"]:
            if rule["id"] not in refused and all(_holds(condition, context) for condition in rule["when"]):
                return {"rule": rule["id"], **rule["then"]}
        if "otherwise" not in refused:
            return {"rule": "otherwise", **entry["otherwise"]}
        return None


def _book(name, order_key="request", **situations):
    return validate({"name": name, "order": {"key": order_key, "window_s": 120.0}, "situations": situations})


def templates():
    """Alternative starting points for comparing hypothetical rulebooks."""
    rule = lambda identifier, when, action, limit=None: {
        "id": identifier, "when": [{"field": f, "op": op, "value": v} for f, op, v in when],
        "then": {"action": action, **({"limit": limit} if limit is not None else {})}}
    return [
        {"id": "ground_first", "label": "지상 대기 우선", "line": "막히면 출발을 늦춥니다. 공중에서는 기다리지 않습니다",
         "rulebook": _book(
             "지상 대기 우선",
             departure_fato={"otherwise": {"action": "ground_wait"}},
             in_trail={"otherwise": {"action": "ground_wait"}},
             crossing={"otherwise": {"action": "ground_wait"}},
             arrival_fato={"otherwise": {"action": "ground_wait"}},
             no_stand={"otherwise": {"action": "ground_wait"}},
             late={"otherwise": {"action": "carry_on"}})},
        {"id": "airborne", "label": "공중 흡수", "line": "제때 띄우고, 감속과 공중 대기로 맞춥니다",
         "rulebook": _book(
             "공중 흡수",
             departure_fato={"otherwise": {"action": "ground_wait"}},
             in_trail={"rules": [rule("slow", [("needed_s", "<", 40)], "slow_down", 15)], "otherwise": {"action": "ground_wait"}},
             crossing={"rules": [rule("slow", [("needed_s", "<", 40)], "slow_down", 15),
                                 rule("hold", [("needed_s", "<", 120)], "air_hold", 300)],
                       "otherwise": {"action": "ground_wait"}},
             arrival_fato={"rules": [rule("slow", [("needed_s", "<", 30)], "slow_down", 15),
                                     rule("hold", [("reserve_s", ">=", 900)], "air_hold", 900)],
                           "otherwise": {"action": "ground_wait"}},
             no_stand={"rules": [rule("hold", [("needed_s", "<", 180), ("reserve_s", ">=", 900)], "air_hold", 600)],
                       "otherwise": {"action": "ground_wait"}},
             late={"otherwise": {"action": "carry_on"}})},
        {"id": "flow", "label": "흐름 우선", "line": "다른 항로와 FATO를 먼저 찾고, 많이 늦은 편은 결항합니다",
         "rulebook": _book(
             "흐름 우선", "passengers",
             departure_fato={"rules": [rule("pad", [("needed_s", ">=", 45)], "other_fato")], "otherwise": {"action": "ground_wait"}},
             in_trail={"rules": [rule("level", [("needed_s", ">=", 30)], "change_level"),
                                 rule("route", [("needed_s", ">=", 60), ("alternatives", ">=", 1)], "reroute", 300)],
                       "otherwise": {"action": "ground_wait"}},
             crossing={"rules": [rule("level", [("needed_s", ">=", 10)], "change_level"),
                                 rule("slow", [("needed_s", "<", 40)], "slow_down", 15)],
                       "otherwise": {"action": "ground_wait"}},
             arrival_fato={"rules": [rule("pad", [("needed_s", ">=", 45)], "other_fato"),
                                     rule("hold", [("needed_s", "<", 120)], "air_hold", 600)],
                           "otherwise": {"action": "ground_wait"}},
             no_stand={"rules": [rule("divert", [("needed_s", ">=", 900)], "divert")], "otherwise": {"action": "ground_wait"}},
             late={"rules": [rule("drop", [("delay_s", ">=", 1800), ("passengers", "<", 3)], "cancel")],
                   "otherwise": {"action": "carry_on"}})},
    ]


def describe():
    return {"schema_version": SCHEMA_VERSION,
            "situations": [{"id": key, "label": value["label"], "ask": value["ask"], "actions": list(value["actions"])}
                           for key, value in SITUATIONS.items()],
            "actions": [{"id": key, **value} for key, value in ACTIONS.items()],
            "conditions": [{"id": key, **value} for key, value in CONDITIONS.items()],
            "operators": [{"id": key, "label": value} for key, value in OPERATORS.items()],
            "order_keys": [{"id": key, "label": value} for key, value in ORDER_KEYS.items()],
            "limits": {"rules": MAX_RULES, "conditions": MAX_CONDITIONS},
            "templates": templates()}
