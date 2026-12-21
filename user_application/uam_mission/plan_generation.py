"""User/Application: turning the multi-flight setup into a day of flights.

The operator fills in five steps — which decks, how much demand between them,
when the day runs, which seed, what stands on the decks — and presses one
button. This is what happens next.

It is assembly, not arithmetic. The pieces all live in the Model Library and
each answers one question:

* `demand_profile` — when in the day the demand happens and who wants to go
  where, from the reference curve and the shares the operator set.
* `flight_plan.build_plan` — how long one leg takes, over the route network the
  operator drew and at the speeds the pilot set. **The plan that is scheduled is
  the plan that will be flown**: the rehearsal engine builds the same route the
  same way, so the times in the file are not an estimate of something else.
* `flight_scheduler` — which aircraft carries which load, and when.

What this adds is the joining: the route timings are worked out once per ordered
pair and reused, because a day of two thousand flights over three hundred pairs
must not build three hundred plans two thousand times.

It runs on a thread and reports how far along it is, because a day takes long
enough that a screen with nothing on it would look broken. One day is built at a
time: the twin flies one day, so there is nothing to be gained by building two.

The network owns routes and altitudes. Demand experiments compare feasible
timetables under the same rules and never alter a flight after dispatch.
"""
import math
import random
import re
import inspect
import threading
import time
from copy import deepcopy
from functools import lru_cache, partial
from uuid import uuid4

from digital_twin.model_library import (
    aam_fleet, demand_profile, flight_plan, flight_schedule, flight_scheduler, network_slots,
    rotation_dispatch, schedule_planning, timetable_capacity,
)

from .turnaround_planning import GroundVisits

SCHEMA_VERSION = 1

# Progress through the timetable. Dispatch includes stand, slot and energy
# checks. Review and application also reserve time for building the first legs.
PHASES = (
    ("demand", "수요를 만드는 중입니다", 6),
    ("routes", "항로를 계산하는 중입니다", 22),
    ("dispatch", "기체를 배정하는 중입니다", 94),
    ("file", "비행계획을 정리하는 중입니다", 100),
)
PHASE_END = {name: end for name, _label, end in PHASES}
PHASE_LABEL = {name: label for name, label, _end in PHASES}
# Every step a run goes through, in order, including the ones after the file
# is written - setting the day out on the decks, rehearsing each aircraft's
# first leg, handing the day to the twin. The status names them all so a screen
# can show the whole process, what has been done, what is being done now and
# how long each part took, rather than one bar and one sentence.
STAGES = (
    ("demand", "수요 생성"), ("routes", "항로 계산"), ("dispatch", "기체 배정"), ("file", "계획 정리"),
    ("initialize", "첫 비행 경로 확인"), ("forecast", "도착 시각 예측"), ("publish", "시뮬레이션 적용"),
)
STAGE_LABEL = dict(STAGES)
_COUNT = re.compile(r"(\d+)\s*/\s*(\d+)")
# The cabins the deck setup offers (flight_schedule.SEAT_CLASSES): 2 air taxi, 4 KP-2A, 6 AMVLab since 2026-12-14.
# An eight-seat count from an older page names no airframe and is left out.
SEAT_CLASS_SEATS = {"seat2": 2, "seat4": 4, "seat6": 6}


# A schedule made ready during its review is put on the decks inside the request
# that asks for it; past this the request answers "still going" and is polled.
QUICK_APPLY_WAIT_S = 5.0


class PreparationStale(Exception):
    """A day made ready beforehand no longer fits the rules it would fly. Build it again."""


class GenerationError(ValueError):
    """A request that cannot be built, naming the field that stopped it."""

    def __init__(self, message, field=""):
        super().__init__(message)
        self.field = field


def _clock_minutes(text, field):
    parts = str(text or "").strip().split(":")
    if len(parts) != 2 or not all(part.isdigit() for part in parts):
        raise GenerationError("운영 시각은 HH:MM 형식이어야 합니다", field)
    hours, minutes = int(parts[0]), int(parts[1])
    if hours > 23 or minutes > 59:
        raise GenerationError("운영 시각 범위를 벗어났습니다", field)
    return hours * 60 + minutes


def _fleet_rows(request, stands, layouts=None):
    """The request's per-deck aircraft counts as individual aircraft on stands.

    A deck says how many of each cabin size stand on it; this gives each one a
    number and a stand, in the order the stands are listed, so the same request
    always puts the same aircraft in the same place.
    """
    rows, index = [], 0
    for record in request.get("fleet") or ():
        deck = str(record.get("vertiport") or "")
        free = list(stands.get(deck) or ())
        mix = record.get("aircraft_by_class") or {}
        wanted = []
        for name in sorted(mix, key=lambda key: SEAT_CLASS_SEATS.get(key, 0)):
            seats = SEAT_CLASS_SEATS.get(name)
            if not seats:
                continue
            wanted.extend([seats] * max(0, int(mix.get(name) or 0)))
        for seats in wanted:
            if not free:
                break  # A deck cannot hold more aircraft than it has stands.
            index += 1
            rows.append({"aircraft_id": f"UAM{index:04d}", "vertiport": deck,
                         "stand": free.pop(0), "seats": seats})
    if request.get("fleet_policy") == "aam_mix":
        links = [(a, b) for p in request["pairs"] for a, b in
                 ((p["from"], p["to"]), (p["to"], p["from"]))]
        assets = aam_fleet.assign(rows, layouts, links)
        for row in rows:
            if row["aircraft_id"] not in assets:
                raise GenerationError(f"{row['vertiport']} {row['stand']}: 주기장 규격에 맞는 "
                                      f"{row['seats']}인승 AAM 기체가 없습니다", "fleet")
            row["asset_id"] = assets[row["aircraft_id"]]
    return rows


def validate_request(raw):
    """The request as the generator needs it, or `GenerationError` naming why not."""
    if not isinstance(raw, dict):
        raise GenerationError("요청 본문이 올바르지 않습니다", "request")
    scope = [str(item) for item in (raw.get("vertiports") or [])]
    if len(scope) < 2:
        raise GenerationError("버티포트를 2곳 이상 선택하세요", "vertiports")
    pairs = [{"from": str(pair.get("from")), "to": str(pair.get("to"))}
             for pair in (raw.get("pairs") or []) if isinstance(pair, dict)]
    if not pairs:
        raise GenerationError("연결된 버티포트 쌍이 없습니다", "pairs")
    demand = raw.get("demand") if isinstance(raw.get("demand"), dict) else {}
    mode = demand.get("mode", "direct")
    objective = demand.get("objective", "passengers")
    if objective not in ("passengers", "max_flights"):
        raise GenerationError("편성 목표를 확인하세요", "demand.objective")
    if mode not in ("direct", "baseline", "window", "capacity"):
        raise GenerationError("수요 입력 방식을 확인하세요", "demand.mode")
    percent = None
    if mode == "capacity":
        try:
            percent = timetable_capacity.percentage(demand.get("capacity_pct"))
        except ValueError as error:
            raise GenerationError(str(error), "demand.capacity_pct") from error
        trips = None
    else:
        field = "window_trips" if mode == "window" else "daily_trips"
        trips = demand.get(field)
        if type(trips) is not int or not 1 <= trips <= 9007199254740991:
            raise GenerationError("수요는 1명 이상의 정수로 입력하세요", "demand." + field)
    od_timing = demand.get("od_timing", "compare" if mode == "window" else "proportional")
    if od_timing not in ("proportional", "compare"):
        raise GenerationError("구간별 시간 배정 방식을 확인하세요", "demand.od_timing")
    distribution = (demand.get("distribution") or {}).get("vertiports") or []
    weights = [{"vertiport": str(row.get("vertiport")),
                "departure_share": float(row.get("departure_share") or 0.0),
                "arrival_share": float(row.get("arrival_share") or 0.0)}
               for row in distribution if isinstance(row, dict)]
    if not weights:
        raise GenerationError("수요 분배 비율이 없습니다", "demand.distribution")
    if (any(not math.isfinite(row[key]) or row[key] < 0
            for row in weights for key in ("departure_share", "arrival_share"))
            or not any(a["departure_share"] > 0 and b["arrival_share"] > 0 and a["vertiport"] != b["vertiport"]
                       for a in weights for b in weights)):
        raise GenerationError("서로 다른 출발지와 도착지에 유효한 수요 비율이 필요합니다", "demand.distribution")
    operating = raw.get("operating") if isinstance(raw.get("operating"), dict) else {}
    start = _clock_minutes(operating.get("start"), "operating.start")
    end = _clock_minutes(operating.get("end"), "operating.end")
    if start == end:
        raise GenerationError("운영 시작과 종료 시각이 같습니다", "operating.end")
    seed = raw.get("seed") if isinstance(raw.get("seed"), dict) else {}
    value = seed.get("value")
    if str(seed.get("mode")) == "fixed":
        if not isinstance(value, int) or isinstance(value, bool) or value < 1:
            raise GenerationError("시드는 1 이상의 정수여야 합니다", "seed.value")
        drawn = int(value)
    else:
        drawn = random.SystemRandom().randint(1, 2 ** 31 - 1)
    fleet = [row for row in (raw.get("fleet") or []) if isinstance(row, dict)]
    if not fleet:
        raise GenerationError("배치된 기체가 없습니다", "fleet")
    fleet_policy = raw.get("fleet_policy")
    if fleet_policy not in (None, "aam_mix"):
        raise GenerationError("기체 편성 방식을 확인하세요", "fleet_policy")
    release = raw.get("demand_release", "spread" if raw.get("review_only") is True else "hour_start")
    if release not in ("spread", "hour_start"):
        raise GenerationError("시간대 내 수요 배분 방식을 확인하세요", "demand_release")
    try:
        planning = schedule_planning.validate(raw.get("planning"))
    except ValueError as error:
        raise GenerationError(str(error), "planning") from error
    manual = raw.get("manual") or {}
    if not isinstance(manual, dict):
        raise GenerationError("수동 배정 조건이 올바르지 않습니다", "manual")
    preference = None
    if manual.get("want") is True:
        seats = manual.get("seats")
        if seats not in (None, "", 2, 4, 6, "2", "4", "6") or isinstance(seats, bool):
            raise GenerationError("수동 기체는 2, 4, 6인승을 선택하세요", "manual.seats")
        origin = manual.get("vertiport") or None
        if origin is not None and origin not in scope:
            raise GenerationError("수동 출발지를 선택한 범위에 포함하세요", "manual.vertiport")
        preference = {"seats": int(seats) if seats else None, "vertiport": origin}
    return {"vertiports": scope, "pairs": pairs, "daily_trips": trips, "weights": weights,
            "demand_mode": mode, "capacity_pct": percent, "od_timing": od_timing, "objective": objective,
            "start_minutes": start, "end_minutes": end, "seed": drawn, "fleet": fleet,
            **({"fleet_policy": fleet_policy} if fleet_policy else {}),
            "scenario_date": str(raw.get("scenario_date") or ""), "planning": planning,
            "manual_preference": preference, "review_only": raw.get("review_only") is True,
            "demand_release": release}


def _first_fato(layout, role, network=None, vertiport_id=None):
    """The pad a flight of this deck uses for `role`: the first one the network
    joins in that direction, else the first that takes the role at all. A
    shared pad the drawing only ever leaves from is not where a day lands."""
    connected = flight_plan.linked_fatos(network, vertiport_id, role) if network and vertiport_id else None
    pad = flight_plan._fato_for(layout or {}, role, connected=connected)
    return str(pad) if pad else None


def _first_gate(layout):
    gates = (layout or {}).get("gates") or ()
    return str(gates[0]["id"]) if gates else None


def _fato_options(layout, role, network, vertiport_id):
    connected = flight_plan.linked_fatos(network, vertiport_id, role)
    allowed = {"both", role}
    return [str(item["id"]) for item in (layout or {}).get("fatos") or ()
            if str(item.get("role") or "both").lower() in allowed and str(item.get("id")) in connected]


def _leg_seconds(plan, planning=None):
    """One built plan as the seconds the scheduler needs.

    The air is everything between the lift and the touchdown, whatever the route
    was split into; the turnaround is the stand phase the plan ends with.
    """
    by_stage = {}
    for leg in plan.get("legs") or ():
        by_stage.setdefault(leg["stage"], 0.0)
        by_stage[leg["stage"]] += float(leg.get("duration_s") or 0.0)
    air = sum(value for stage, value in by_stage.items()
              if stage in ("climb", "cruise", "descent"))
    raw = {"gate_out_s": by_stage.get("gate_out", 0.0), "takeoff_s": by_stage.get("takeoff", 0.0),
           "climb_s": by_stage.get("climb", 0.0), "cruise_s": by_stage.get("cruise", 0.0),
           "descent_s": by_stage.get("descent", 0.0), "air_s": air,
           "landing_s": by_stage.get("landing", 0.0), "gate_in_s": by_stage.get("gate_in", 0.0),
           "turnaround_s": by_stage.get("charge", 0.0)}
    return schedule_planning.apply_phase_floors(raw, planning)


def build_timings(pairs, records, network, profile, *, on_step=None, all_options=False,
                  planning=None, survey=None):
    """One flight plan per ordered pair, as the seconds each leg takes.

    Built once and reused: the route between two decks does not change because a
    different aircraft flies it. Stand-specific service and taxi replace
    the reference stand times when an aircraft is actually assigned.

    Returns `(timings, notes, blocked_pairs)`. Disconnected pairs are not
    dispatched: a missing corridor must never become an invented straight line.
    """
    index = {str(record["id"]): record for record in records}
    ordered = []
    for pair in pairs:
        for origin, destination in ((pair["from"], pair["to"]), (pair["to"], pair["from"])):
            if origin != destination:
                ordered.append((origin, destination))
    ordered = sorted(set(ordered))
    @lru_cache(maxsize=None)
    def reference_gate(port, pad, inbound):
        layout = index[port]["layout"]
        for g in layout["gates"]:
            gate = g["id"]
            if flight_plan.taxi_path(layout, *((pad, gate) if inbound else (gate, pad))):
                return gate
        return None

    timings, blocked = {}, {}
    for step, (origin, destination) in enumerate(ordered, start=1):
        if on_step:
            on_step(step, len(ordered))
        start_record, end_record = index.get(origin), index.get(destination)
        if start_record is None or end_record is None:
            blocked[(origin, destination)] = "버티포트를 찾지 못했습니다"
            continue
        from_fatos = _fato_options(start_record.get("layout"), "takeoff", network, origin)
        to_fatos = _fato_options(end_record.get("layout"), "landing", network, destination)
        from_gate = _first_gate(start_record.get("layout"))
        to_gate = _first_gate(end_record.get("layout"))
        if not (from_fatos and to_fatos and from_gate and to_gate):
            blocked[(origin, destination)] = "연결된 출발·도착 FATO 또는 주기장이 없습니다"
            continue
        options, errors = [], []
        fato_pairs = ((from_fato, to_fato) for from_fato in from_fatos for to_fato in to_fatos)
        for from_fato, to_fato in fato_pairs:
            from_gate = reference_gate(origin, from_fato, False)
            to_gate = reference_gate(destination, to_fato, True)
            if not from_gate or not to_gate:
                errors.append("사용 가능한 지상 경로가 없습니다")
                continue
            # The dispatch search prices walking at the actual stand and
            # cabin. Do not solve pedestrian routes for a dummy manifest.
            request = {"from_vertiport": origin, "to_vertiport": destination,
                       "from_gate": from_gate, "to_gate": to_gate,
                       "from_fato": from_fato, "to_fato": to_fato,
                       "seat_capacity": 4, "passengers": 0 if all_options else 4,
                       "battery_start_pct": flight_plan.DEFAULT_BATTERY_START_PCT,
                       "charge_target_pct": flight_plan.DEFAULT_CHARGE_TARGET_PCT}
            try:
                plan = flight_plan.build_plan(request, records, network, profile=profile)
            except (ValueError, KeyError) as error:
                errors.append(str(error))
                continue
            legs = _leg_seconds(plan, planning)
            route = []
            for leg in plan["legs"]:
                if leg["stage"] in ("gate_out", "gate_in"):
                    key = "taxi_out_mps" if leg["stage"] == "gate_out" else "taxi_in_mps"
                    legs[key] = leg.get("speed_mps") or 4.
                for waypoint in leg.get("waypoints", ()):
                    if not route or route[-1] != waypoint:
                        route.append(waypoint)
            legs.update(from_fato=from_fato, to_fato=to_fato, route_path=route,
                        route_distance_m=plan["totals"]["air_distance_m"])
            if survey is not None:
                try:
                    survey.protect(legs, network, route, origin, destination, plan=plan)
                except ValueError as error:
                    errors.append(f"{origin} {from_fato} → {destination} {to_fato} {error}")
                    continue
            options.append(legs)
            if not all_options:
                break
        if not options:
            detail = errors[0] if errors else "연결된 항로 없음"
            blocked[(origin, destination)] = f"연결된 항로 없음 또는 계획 오류 ({detail})"
            continue
        timings[(origin, destination)] = options if all_options else options[0]
    return timings, [f"{a} → {b}: {reason}" for (a, b), reason in blocked.items()], blocked


def _ranking(request, answer):
    s = answer["summary"]
    if request.get("objective") == "max_flights":
        return s["ready_flights"], s["carried_passengers"], -s["capacity_delay_seconds_total"]
    return s["carried_passengers"], s["ready_flights"], -s["capacity_delay_seconds_total"]


def _capacity_run(request, sizes, dispatch, progress, cache, preview):
    """Compare complete runs on the same seed, then book a share of the best one."""
    percent = request["capacity_pct"]
    steps = len(sizes) + int(not preview and percent != 100)
    def trial(at, quantity, limits=None):
        def advance(done, total):
            progress(at, steps, done, total, limits is not None)
        return dispatch(quantity, advance, limits)

    def served(answer):
        return timetable_capacity.hourly((row["service_hour"], row["carried_passengers"])
                                         for row in answer["demand_review"])

    best = None
    if cache:
        reference, trials, chosen = cache["reference"], cache["trials"], cache["chosen"]
    else:
        trials = []
        for index, quantity in enumerate(sizes):
            allocation, candidate = trial(index, quantity)
            s = candidate["summary"]
            trials.append(dict(offered=quantity, passengers=s["carried_passengers"], flights=s["ready_flights"]))
            if best is None or _ranking(request, candidate) > _ranking(request, best):
                chosen, best, selected = quantity, candidate, allocation
        reference = served(best)
        if cache is not None:
            cache.update(reference=reference, trials=trials, chosen=chosen)
    selected_flights = next(t["flights"] for t in trials if t["offered"] == chosen)
    if preview:
        return dict(timetable_capacity.describe(reference, percent, trials), reference_flights=selected_flights)
    # A zero-capacity trial contains the cause (parking, energy, closing).
    # Running it with a zero quota would discard that evidence.
    use_trial = percent == 100 or not selected_flights
    if use_trial and best is not None:
        allocation, answer = selected, best
    else:
        caps = None if use_trial else timetable_capacity.limits(reference, percent)
        allocation, answer = trial(steps - 1, chosen, caps)
    stats = timetable_capacity.describe(reference, percent, trials, served(answer))
    stats["reference_flights"] = selected_flights
    # Test queues only establish which directions have willing passengers.
    # The exercise asks for a total, with no guaranteed OD. Keep the trial
    # pool separate from actual requests in the review and exported totals.
    stats["probe"] = allocation["summary"]
    assigned = answer["summary"]["carried_passengers"]
    target = stats["target_passengers"]
    if assigned > target:
        raise GenerationError("시험 편성 결과가 변경되었습니다. 수송력을 다시 계산하세요", "environment")
    answer["summary"].update(capacity=stats, demand_passengers=target, unserved_passengers=target - assigned)
    rows = [{**row, "passengers": row["carried_passengers"], "unserved_passengers": 0, "reasons": []}
            for row in answer["demand_review"] if row["carried_passengers"]]
    if target > assigned:
        last = stats["hours"][-1]["service_hour"]
        rows.append(dict(hour=last % 24, service_hour=last, passengers=target - assigned,
                         carried_passengers=0, unserved_passengers=target - assigned,
                         network_lost_passengers=0, reasons=["영업 종료 시 미충족 목표"], **{"from": "", "to": ""}))
    answer["demand_review"] = rows
    return {"summary": {"operating_window_demand_passengers": target,
                        "network_schedulable_demand_passengers": target,
                        "network_lost_demand_passengers": 0}, "lost_rows": []}, answer


def _empty_reason(summary):
    reasons, field = [], "planning"
    if not summary.get("routed_pairs"):
        reasons.append("연결된 운항 항로가 없습니다. 이륙, 순항, 착륙 항로의 연결을 확인하세요")
        field = "pairs"
    elif summary["initial_free_stands"] == 0:
        # Late trials also hit closing; do not suggest extending the day
        # when there is no initial space for an arriving aircraft.
        return "fleet", "초기 주기장이 모두 찼습니다. 기체 배치에서 ‘도착용 1곳 확보’를 선택하거나 한 곳을 비우세요."
    elif summary.get("arrival_gate_rejections"):
        reasons.append("도착 주기장을 확보할 수 없습니다. 초기 기체 배치와 반대 방향 출발 수요, 항로를 확인하세요")
        field = "fleet"
    if summary.get("energy_rejected_options") or summary.get("energy_spill_events"):
        reasons.append("필요한 배터리 잔량과 충전 시간을 확보할 수 없습니다")
    if summary.get("closing_rejections"):
        reasons.append("운영 종료 전에 도착과 회전 준비를 마칠 수 없습니다. 운영 시간을 확인하세요")
    if not reasons and not summary.get("network_schedulable_demand_passengers") and not summary.get("capacity"):
        reasons.append("운영 시간과 연결된 항로에 배정할 수요가 없습니다")
        field = "demand"
    return field, " / ".join(reasons) or "수요, 기체 배치, 항로, 운영 시간을 확인하세요"


def generate(request, *, vertiports, network, profile=None, on_progress=None, fleet_override=None,
             capacity_cache=None, preview=False, survey_factory=None):
    """The whole run: demand, routes, dispatch, file.

    `on_progress(percent, phase, message)` is called as it goes. Returns the
    scheduler's answer with the CSV text and a summary beside it.
    """
    def say(phase, percent=None, message=None):
        if on_progress:
            on_progress(int(round(percent if percent is not None else PHASE_END[phase])),
                        phase, message or PHASE_LABEL[phase])

    say("demand", 0)
    records = [record for record in vertiports() if str(record.get("id")) in set(request["vertiports"])]
    if len(records) < 2:
        raise GenerationError("선택한 버티포트를 찾지 못했습니다", "vertiports")
    names = {str(record["id"]): str(record.get("name") or record["id"]) for record in records}
    if any(row["vertiport"] not in names for row in request["weights"]):
        raise GenerationError("선택한 범위 밖의 버티포트에 수요가 배정되었습니다", "demand.distribution")
    stands = {str(record["id"]): [str(gate["id"]) for gate in (record.get("layout") or {}).get("gates") or ()]
              for record in records}
    fatos = {str(record["id"]): (record.get("layout") or {}).get("fatos") or [] for record in records}
    charger_gates = {str(record["id"]): [str(charger["gate"]) for charger in
                     (record.get("layout") or {}).get("chargers") or () if charger.get("gate")]
                     for record in records}
    say("demand")

    span = PHASE_END["routes"] - PHASE_END["demand"]
    def route_step(step, total):
        say("routes", PHASE_END["demand"] + span * step / max(1, total),
            f"항로를 계산하는 중입니다. {step}/{total}")
    route_network = network()
    survey = survey_factory(records) if survey_factory else None
    timings, notes, blocked = build_timings(
        request["pairs"], records, route_network, profile,
        on_step=route_step, all_options=True, planning=request["planning"],
        survey=survey)
    if survey:
        notes.extend(survey.blocked_pads(route_network).values())
    if not timings and not request.get("review_only"):
        raise GenerationError("연결된 운항 항로가 없습니다. 이륙(C), 순항(F), 착륙(G) 연결을 확인하세요. 직항으로 대체하지 않습니다", "pairs")
    say("routes")

    layouts = {str(r["id"]): r["layout"] for r in records}
    fleet = _fleet_rows(request, stands, layouts) if fleet_override is None else list(fleet_override)
    if not fleet:
        raise GenerationError("배치된 기체가 없습니다", "fleet")

    dispatch_span = PHASE_END["dispatch"] - PHASE_END["routes"]
    def dispatch_step(done, total):
        say("dispatch", PHASE_END["routes"] + dispatch_span * done / max(1, total),
            f"시간대별로 기체를 배정하고 있습니다. {done}/{total}")
    mode = request.get("demand_mode", "direct")
    resources = network_slots.Network(layouts, route_network, timings, request["planning"],
                                      visits=GroundVisits(layouts))

    def dispatch(quantity, advance, limits=None, *, grouping=1):
        allocation = demand_profile.demand_plan(
            daily_trips=quantity, weights=request["weights"], pairs=request["pairs"],
            start_minutes=request["start_minutes"], end_minutes=request["end_minutes"],
            available_legs=timings, in_window=mode in ("window", "capacity"))
        if grouping > 1:
            allocation["rows"] = demand_profile.cabin_groups(allocation["rows"], grouping)
        inputs = dict(
            demand=allocation["rows"], fleet=fleet, stands=stands,
            start_minutes=request["start_minutes"], end_minutes=request["end_minutes"],
            seed=request["seed"], names=names,
            scenario_date=request["scenario_date"], on_progress=advance,
            manual_preference=request.get("manual_preference"), charger_gates=charger_gates,
            demand_release=request.get("demand_release", "hour_start"), passenger_limits=limits)
        answer = rotation_dispatch.optimize(resources, **inputs, objective=request.get("objective", "passengers"))
        return allocation, answer

    if mode == "capacity":
        def report(index, steps, done, total, booking):
            fraction = (index + done / max(1, total)) / steps
            label = "목표 인원 배정" if booking else f"수송력 시험 {index + 1}차"
            say("dispatch", PHASE_END["routes"] + dispatch_span * fraction, f"{label} · 시간대 {done}/{total}")

        sizes = timetable_capacity.probe_sizes(fleet, timings, request["start_minutes"], request["end_minutes"])
        cache = None
        if capacity_cache is not None:
            # A single compact result. Compare every input to dispatch, including
            # fresh routes, stands and charging, even after a server-side edit.
            key = ({k: v for k, v in request.items() if k != "capacity_pct"}, fleet, timings, stands, fatos, charger_gates)
            key += (resources.layouts, resources.points)
            if capacity_cache.get("key") != key:
                capacity_cache.update(key=deepcopy(key), values={})
            cache = capacity_cache["values"]
        result = _capacity_run(request, sizes, dispatch, report, cache, preview)
        if preview:
            return {"summary": {"capacity": result, "seed": request["seed"], "demand_mode": mode}}
        allocation, answer = result
    elif request.get("od_timing") == "compare":
        seats = sorted(row["seats"] for row in fleet)
        cabin = seats[(len(seats) - 1) // 2]
        trials = []
        for index, (method, size) in enumerate((("proportional", 1), ("reciprocal", cabin))):
            def advance(done, total, index=index):
                dispatch_step(index * total + done, 2 * total)
            inputs, candidate = dispatch(request["daily_trips"], advance, grouping=size)
            summary = candidate["summary"]
            trials.append(dict(method=method, passengers=summary["carried_passengers"],
                               flights=summary["ready_flights"], group_size=size))
            if index == 0 or _ranking(request, candidate) > _ranking(request, answer):
                allocation, answer = inputs, candidate
                answer["summary"]["od_timing"] = method
        answer["summary"]["distribution_trials"] = trials
    else:
        allocation, answer = dispatch(request["daily_trips"], dispatch_step)
        answer["summary"]["od_timing"] = "proportional"
    say("dispatch")

    say("file", PHASE_END["dispatch"] + 3)
    text = flight_scheduler.to_csv(answer)
    answer["notes"] = sorted(set(list(answer.get("notes") or []) + notes))
    in_window = int(allocation["summary"]["operating_window_demand_passengers"])
    full_day = in_window if mode in ("capacity", "window") else int(request["daily_trips"])
    answer["summary"].update(
        allocation["summary"],
        demand_mode=mode,
        full_day_demand_passengers=full_day if mode not in ("capacity", "window") else None,
        out_of_window_demand_passengers=max(0, full_day - in_window),
        operating_window_demand_pct=round(in_window / full_day * 100, 2) if full_day else 0.0,
    )
    if allocation["summary"]["network_lost_demand_passengers"]:
        answer["notes"].append(
            f"연결되지 않은 OD 수요 {allocation['summary']['disconnected_od_demand_passengers']}명 중 "
            f"{allocation['summary']['redistributed_demand_passengers']}명은 대체 항로로 분산하고 "
            f"{allocation['summary']['network_lost_demand_passengers']}명은 UAM 수요에서 이탈했습니다")
    answer["summary"]["seed"] = request["seed"]
    answer["summary"]["objective"] = request.get("objective", "passengers")
    answer["summary"]["pairs"] = len(request["pairs"])
    answer["summary"]["vertiports"] = len(records)
    # Keep the old summary key for clients, but never silently invent a route.
    answer["summary"]["direct_pairs"] = 0
    answer["summary"]["routed_pairs"] = len(timings)
    answer["summary"]["initial_free_stands"] = sum(map(len, stands.values())) - answer["summary"]["aircraft"]
    if not answer["summary"]["flights"]:
        answer["summary"]["empty_reason"] = _empty_reason(answer["summary"])[1]
    answer["summary"]["blocked_pairs"] = len(blocked)
    answer["summary"]["planning_parameters"] = request["planning"]
    answer["summary"]["demand_source"] = demand_profile.SOURCE
    seats = sum(f["seat_capacity"] for f in answer["flights"] if f["flight_status"] == flight_schedule.READY_STATUS)
    answer["summary"]["scheduled_seats"] = seats
    answer["summary"]["seat_load_pct"] = round(100 * answer["summary"]["carried_passengers"] / seats, 2) if seats else None
    say("file")
    demand_review = answer["demand_review"] + [
        {**row, "carried_passengers": 0, "unserved_passengers": row["passengers"],
         "network_lost_passengers": row["passengers"],
         "reasons": [blocked.get((row["from"], row["to"]), "선택한 운항 구간에서 제외")]}
        for row in allocation["lost_rows"]]
    waypoint_names = {item["id"]: item.get("name") or item["id"]
                      for collection in ("nodes", "fatos") for item in route_network.get(collection, ())}
    review = {"summary": answer["summary"], "notes": answer["notes"], "flights": answer["flights"],
              "demand": sorted(demand_review, key=lambda row: (row["service_hour"], row["from"], row["to"])),
              "blocked_routes": [{"from": a, "to": b, "reason": reason}
                                 for (a, b), reason in blocked.items()], "vertiports": names,
              "waypoint_names": waypoint_names}
    return {"answer": answer, "csv": text, "summary": answer["summary"],
            "notes": answer["notes"], "review": review}


class PlanGenerator:
    """One run at a time, on a thread, with something to show while it runs."""

    def __init__(self, *, vertiports, network, profile=None, apply=None, basis=None, clock=time.monotonic,
                 prepare=None, publish=None, survey_factory=None):
        self._survey_factory = survey_factory
        self._vertiports, self._network = vertiports, network
        self._profile, self._apply, self._basis, self._clock = profile, apply, basis, clock
        # `prepare` builds the day a review describes without putting it on the
        # decks and `publish` puts it there. With both, a review ends with the
        # simulation already made ready, and applying it is a swap, not a wait.
        self._prepare, self._publish_prepared = (prepare, publish) if prepare and publish else (None, None)
        self._lock = threading.Lock()
        self._thread = None
        self._jobs = {}
        self._reviews = {}
        self._capacity_cache = {}
        self._csv = ""
        self._state = {"state": "idle", "percent": 0, "phase": "", "message": "",
                       "summary": None, "error": "", "field": "", "applied": None}

    def status(self, job_id=None):
        with self._lock:
            if job_id is not None and job_id != self._state.get("job_id"):
                if job_id in self._jobs:
                    return self._jobs[job_id]
                return next((draft["completed"] for draft in self._reviews.values()
                             if draft.get("completed", {}).get("job_id") == job_id), None)
            return self._status_locked()

    def _status_locked(self):
        result = dict(self._state)
        if "started_at" in result:
            end = result.get("finished_at", self._clock())
            result["elapsed_s"] = max(0, end - result["started_at"])
            result["phase_elapsed_s"] = max(0, end - self._phase_started)
            durations = dict(self._phase_seconds)
            durations[result["phase"]] = durations.get(result["phase"], 0) + result["phase_elapsed_s"]
            result["phase_seconds"] = durations
            result["stages"] = self._stages(result, durations)
        return result

    def _stages(self, state, durations):
        """The whole process as a list: done, running or still to come."""
        current, finished = state.get("phase"), state.get("state") in ("done", "error")
        steps = STAGES
        if state.get("operation") == "capacity":
            steps = STAGES[:3]
        elif state.get("operation") == "review":
            steps = STAGES[:len(PHASES) + (2 if state.get("prepares") else 0)]
        elif state.get("operation") == "apply":
            steps = STAGES[-1:] if state.get("prepared") else STAGES[len(PHASES):]
        ids = [name for name, _label in steps]
        at = ids.index(current) if current in ids else (len(ids) if state.get("state") == "done" else -1)
        stages = []
        for index, (name, label) in enumerate(steps):
            if finished and state.get("state") == "done":
                stage_state = "done"
            elif index < at:
                stage_state = "done"
            elif index == at:
                stage_state = "error" if state.get("state") == "error" else "running"
            else:
                stage_state = "pending"
            entry = {"id": name, "label": label, "state": stage_state,
                     "seconds": round(durations.get(name, 0.0), 1) if name in durations else None}
            if stage_state == "running" and state.get("count"):
                entry["count"] = dict(state["count"])
            stages.append(entry)
        return stages

    @property
    def running(self):
        with self._lock:
            return self._state["state"] == "running"

    def close(self):
        """Release unpublished engines before the owning workspace goes away."""
        if self._thread is not None:
            self._thread.join()
        with self._lock:
            drafts = list(self._reviews.values())
            self._reviews.clear()
        self._close_prepared(drafts)

    def start(self, raw):
        """Validate and begin. Raises `GenerationError` if the request is not one."""
        request = deepcopy(validate_request(raw))
        review_only = raw.get("review_only", False)
        preview = raw.get("capacity_only", False)
        if type(preview) is not bool or (preview and (request["demand_mode"] != "capacity" or not review_only)):
            raise GenerationError("수송력 계산은 수송력 기준의 검토 요청에서만 지원합니다", "capacity_only")
        if not isinstance(review_only, bool):
            raise GenerationError("review_only는 참 또는 거짓이어야 합니다", "review_only")
        with self._lock:
            if preview:
                return self._begin("capacity", self._run, (request, True, True))
            return self._begin("review" if review_only else "generate", self._run, (request, review_only),
                               prepares=review_only and self._prepare is not None)

    def _begin(self, operation, target, args, review_id=None, **flags):
        """Start and acknowledge one identified job under the caller's lock."""
        if self._state["state"] == "running":
            raise GenerationError("다른 비행계획 작업이 진행 중입니다", "state")
        if prior := self._state.get("job_id"):
            self._jobs[prior] = self._status_locked()
            if len(self._jobs) > 16:
                del self._jobs[next(iter(self._jobs))]
        phase = ("publish" if flags.get("prepared") else "initialize") if operation == "apply" else "demand"
        self._phase_started = self._clock()
        self._phase_seconds = {}
        self._state = {"job_id": uuid4().hex, "operation": operation, "review_id": review_id,
                       "state": "running", "percent": 0, "phase": phase, "message": STAGE_LABEL[phase],
                       "summary": None, "error": "", "field": "", "applied": None,
                       "started_at": self._phase_started, **flags}
        self._thread = threading.Thread(target=target, args=args, daemon=True, name="plan-generation")
        self._thread.start()
        return self._status_locked()

    def review(self, review_id):
        with self._lock:
            draft = self._reviews.get(review_id)
            if draft is None:
                return None
            result = {**draft["review"], "applied": draft.get("completed", {}).get("applied"),
                      "prepared": draft.get("prepared") is not None}
        return deepcopy(result)

    def apply_review(self, review_id):
        with self._lock:
            draft = self._reviews.get(review_id)
            if draft is None:
                return None
            if draft.get("completed") is not None:
                return draft["completed"]
            if self._state.get("review_id") == review_id and self._state["state"] == "running":
                return self._status_locked()
            if not self._apply or not draft["summary"]["flights"]:
                raise GenerationError("적용할 수 있는 편성 항공편이 없습니다", "review")
            prepared = draft.get("prepared") is not None
            state = self._begin("apply", self._publish, (draft, draft["request"], review_id), review_id,
                                prepared=prepared)
            thread = self._thread
        if not prepared:
            return state
        # Nothing is computed for a day that is already built, so the answer to
        # this request is the applied day itself rather than a job to poll.
        thread.join(QUICK_APPLY_WAIT_S)
        return self.status(state["job_id"]) or state

    def _close_prepared(self, drafts):
        """Give back the days built for these reviews. Call without the lock."""
        for draft in drafts:
            prepared = draft.pop("prepared", None)
            if prepared is not None:
                try:
                    prepared.close()
                except Exception:  # noqa: BLE001 - a day that will not close is still discarded
                    pass

    def _prepare_review(self, draft, basis):
        """Build the day this review describes, so that applying it is a swap.

        None where the build has to wait for the apply: there is nothing to
        build with, or the shared day is in use and a second day may not be
        built beside it. Neither is a fault of the schedule, so the review
        stands and applying it says what stops the day, if anything still does.
        """
        if self._prepare is None or not draft["summary"]["flights"]:
            return None
        verify = partial(self._verify_basis, basis) if self._basis else None
        try:
            return self._prepare(draft["csv"], draft["summary"], on_progress=self._preparation,
                                 request={key: value for key, value in draft["request"].items()
                                          if key != "review_only"},
                                 verify_review=verify)
        except GenerationError:
            raise
        except Exception:  # noqa: BLE001
            return None

    def _set_progress(self, percent, phase, message):
        with self._lock:
            if self._state["state"] != "running":
                return
            if phase != self._state["phase"]:
                now = self._clock()
                previous = self._state["phase"]
                self._phase_seconds[previous] = self._phase_seconds.get(previous, 0) + max(0, now - self._phase_started)
                self._phase_started = now
                self._state.pop("count", None)
            # "24/306" in a message is how far along the stage is: kept as
            # numbers, so a screen can draw it rather than re-read the sentence.
            found = _COUNT.search(message or "")
            if found:
                self._state["count"] = {"done": int(found.group(1)), "total": int(found.group(2))}
            self._state.update(percent=max(self._state["percent"], min(99, percent)), phase=phase, message=message)

    def _progress(self, percent, phase, message):
        follows = (self._state.get("prepares") if self._state.get("operation") == "review" else self._apply)
        self._set_progress(percent * .7 if follows else percent, phase, message)

    def _preparation(self, phase, completed=0, total=0):
        fraction = max(0, min(1, completed / total)) if total else 0
        if phase == "forecast":
            self._set_progress(97 + 2 * fraction, phase,
                f"착륙장에 접근할 시각을 계산하고 있습니다. {completed}/{total}개")
        elif phase == "publish":
            self._set_progress(99, phase, "시뮬레이션에 적용하는 중입니다")
        else:
            # The session signals it started with (0, 1), before the fleet is known.
            label = "비행 경로를 준비하고 있습니다."
            if total and (completed or total > 1):
                label = f"기체별 첫 비행 경로를 확인하고 있습니다. {completed}/{total}대"
            self._set_progress(70 + 27 * fraction, "initialize", label)

    def _verify_basis(self, basis):
        if self._basis and self._basis() != basis:
            raise GenerationError("버티포트, 항로 또는 운항 설정이 바뀌었습니다. 시간표를 다시 생성하세요", "environment")

    def _matching_day(self, request, basis):
        """Only the last unpublished review can still own a prepared day.

        A seed is drawn before the comparison. Without an infrastructure
        revision even identical inputs may describe different routes.
        """
        if basis is None or self._prepare is None:
            return None
        with self._lock:
            latest = next(reversed(self._reviews.values()), None)
            if (latest and latest.get("prepared") is not None and latest.get("completed") is None
                    and latest["basis"] == basis and latest["request"] == request):
                return latest
        return None

    def _run(self, request, review_only, preview=False):
        try:
            basis = deepcopy(self._basis()) if review_only and self._basis else None
            previous = None if preview else self._matching_day(request, basis)
            fields = ("csv", "summary", "notes", "review")
            if previous is not None:
                # Preserve independent review ids and reports. The simulator
                # itself is moved only after the second basis check succeeds.
                built = deepcopy({key: previous[key] for key in fields})
            else:
                options = (dict(capacity_cache=self._capacity_cache, preview=preview)
                           if request["demand_mode"] == "capacity" else {})
                if self._survey_factory:
                    options["survey_factory"] = self._survey_factory
                built = generate(request, vertiports=self._vertiports, network=self._network,
                                 profile=self._profile() if callable(self._profile) else self._profile,
                                 on_progress=self._progress, **options)
            if preview:
                self._verify_basis(basis)
                with self._lock:
                    self._state.update(state="done", percent=100, finished_at=self._clock(),
                                       message="수송력 계산 완료", summary=built["summary"])
                return
            if review_only:
                self._verify_basis(basis)
                draft = {key: built[key] for key in fields}
                draft.update(request=request, basis=basis)
                with self._lock:
                    self._state["summary"] = built["summary"]
                prepared = self._prepare_review(draft, basis) if previous is None else None
                with self._lock:
                    if previous is not None:
                        prepared = previous.pop("prepared")
                    review_id = self._state["job_id"]
                    # One day is held ready at a time: the newest review's.
                    superseded = list(self._reviews.values()) if prepared is not None else []
                    if prepared is not None:
                        draft["prepared"] = prepared
                    self._reviews[review_id] = draft
                    if len(self._reviews) > 6:
                        superseded.append(self._reviews.pop(next(iter(self._reviews))))
                    self._csv = built["csv"]
                    self._state.update(state="done", percent=100, finished_at=self._clock(), review_id=review_id,
                                       prepares=prepared is not None, prepared=prepared is not None,
                                       message="시뮬레이션 준비 완료" if prepared is not None else "시간표 준비 완료",
                                       summary=built["summary"], notes=built["notes"][:20])
                self._close_prepared(superseded)
                return
        except GenerationError as error:
            with self._lock:
                self._state.update(finished_at=self._clock(), state="error", error=str(error), field=error.field, percent=0)
            return
        except Exception as error:  # noqa: BLE001 - a failed run must report, never vanish
            with self._lock:
                self._state.update(finished_at=self._clock(), state="error", error=str(error) or error.__class__.__name__,
                                   field="", percent=0)
            return
        # The file exists before anybody is told the run is done, so a client
        # that reads the status and asks for it cannot miss it.
        with self._lock:
            self._csv = built["csv"]
        if not built["summary"]["flights"]:
            summary = built["summary"]
            field, detail = _empty_reason(summary)
            with self._lock:
                self._state.update(finished_at=self._clock(), state="error", field=field,
                    error=f"배정 가능한 비행이 0편입니다: {detail}", summary=summary,
                    notes=built["notes"][:20])
            return
        self._publish(built, request)

    def _publish_ready(self, built, verify):
        """Put the day built during the review on the decks. None if it must be built again."""
        with self._lock:
            prepared = built.pop("prepared", None)
        if prepared is None or self._publish_prepared is None:
            self._close_prepared([{"prepared": prepared}])
            return None
        with self._lock:
            self._state["summary"] = built["summary"]
        try:
            return self._publish_prepared(prepared, **({"verify_review": verify} if verify else {}))
        except PreparationStale:
            self._close_prepared([{"prepared": prepared}])
            return None
        except Exception:
            # Refused, not broken (the shared day is in use): the built day is
            # still good for the next try.
            with self._lock:
                built["prepared"] = prepared
            raise

    def _publish(self, built, request, review_id=None):
        applied = None
        if self._apply is not None:
            try:
                verify = partial(self._verify_basis, built["basis"]) if review_id and self._basis else None
                if verify:
                    verify()
                if review_id:
                    applied = self._publish_ready(built, verify)
                if applied is not None:
                    self._finish(built, applied, review_id)
                    return
                with self._lock:
                    # From here the day is built in this job, stage by stage.
                    self._state["prepared"] = False
                self._preparation("initialize")
                with self._lock:
                    self._state["summary"] = built["summary"]
                # Opt in without retrying a callback that may already have side effects.
                try:
                    parameters = tuple(inspect.signature(self._apply).parameters.values())
                    accepts_progress = any(p.name == "on_progress" and p.kind != p.POSITIONAL_ONLY
                        or p.kind == p.VAR_KEYWORD for p in parameters)
                except (TypeError, ValueError):
                    accepts_progress, parameters = False, ()
                kwargs = {"on_progress": self._preparation} if accepts_progress else {}
                if any(p.name == "request" and p.kind != p.POSITIONAL_ONLY
                       or p.kind == p.VAR_KEYWORD for p in parameters):
                    kwargs["request"] = {key: value for key, value in request.items() if key != "review_only"}
                if verify and any(p.name == "verify_review" or p.kind == p.VAR_KEYWORD for p in parameters):
                    kwargs["verify_review"] = verify
                applied = self._apply(built["csv"], built["summary"], **kwargs)
            except Exception as error:  # noqa: BLE001
                with self._lock:
                    self._state.update(finished_at=self._clock(), state="error", error=f"비행계획을 적용하지 못했습니다: {error}",
                                       field=getattr(error, "field", ""), summary=built["summary"])
                return
        self._finish(built, applied, review_id)

    def _finish(self, built, applied, review_id=None):
        self._set_progress(99, "done", "")
        with self._lock:
            self._state.update(finished_at=self._clock(), state="done", percent=100, phase="done",
                               message="비행계획을 적용했습니다" if applied else "비행계획을 만들었습니다",
                               summary=built["summary"], applied=applied,
                               notes=built["notes"][:20])
            if review_id:
                built["completed"] = self._status_locked()

    def csv(self, review_id=None):
        with self._lock:
            if review_id is None:
                return self._csv
            draft = self._reviews.get(review_id)
            return draft["csv"] if draft is not None else None
