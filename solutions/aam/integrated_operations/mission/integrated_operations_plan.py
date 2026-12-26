"""Compose a TrafficSim study and a PSUSim rulebook into a native flight schedule (used by tools/record_aam_region.py and its test only)."""
from __future__ import annotations

import csv
import io
import json
import math
from dataclasses import dataclass, replace
from functools import lru_cache

from solutions.aam.integrated_operations.stakeholders.psu_rulebook import RulebookSeat
from models import (
    aam_fleet, flight_schedule, flight_scheduler, network_slots, planning_energy, rotation_estimate,
    route_design, route_network, schedule_planning, timetable_capacity, uam_operating_profile, vertiport_layout,
)
from models.uam_energy import charge_step, energy_profile
from engine.simulation import managed_traffic, route_traffic
from engine.simulation.route_fleet import Fleet
from solutions.aam.integrated_operations.mission.turnaround_planning import GroundVisits
from solutions.aam.integrated_operations.mission.psu_lab import DEMO_ID

EXAMPLE_TRAFFIC = {"daily_flights": 12, "start_minutes": 390, "end_minutes": 450, "seed": 1}
EXISTING_NAME = "기존 시뮬레이션 환경"
EXISTING_REGIONS = {"seoul": ("서울", ("서울", "수도권")), "ulsan": ("울산", ("울산",))}
DEMAND_FIELDS = ("demand_mode", "daily_flights", "daily_passengers", "start_minutes", "end_minutes", "seed")
UNSUPPORTED_ACTIONS = {"air_hold": "지점별 공중 대기", "slow_down": "구간별 감속", "wait_on_fato": "착륙 후 FATO 대기"}
_CSV_COLUMNS = flight_schedule.REQUIRED_COLUMNS + flight_schedule.OPTIONAL_COLUMNS
_energy = lru_cache(maxsize=16)(energy_profile)


@dataclass(frozen=True)
class _PreparedDemand:
    route_study: str
    region: str
    network: dict
    mapped: dict
    scenario_network: dict
    scenario_vertiports: list
    traffic: dict
    active: list
    rejected: list
    survey: object = None

    @property
    def region_name(self):
        return EXISTING_REGIONS[self.region][0] if self.region else ""


class _NativePlanningSeat(RulebookSeat):
    """Decline exact airborne instructions that this native schedule cannot carry."""

    def __init__(self, rulebook):
        super().__init__(rulebook)
        self.omitted = set()

    def decide(self, situation, context, refused=()):
        rejected = list(refused)
        while True:
            answer = super().decide(situation, context, rejected)
            if answer is None or answer["action"] not in UNSUPPORTED_ACTIONS:
                return answer
            self.omitted.add(answer["action"])
            rejected.append(answer["rule"])


def _study_preview(traffic):
    return {field: traffic[field] for field in DEMAND_FIELDS if field in traffic}


def _port_options(network, weights):
    options = []
    for port in network.get("vertiports", ()):
        row = {"id": port["id"], "name": port["name"], "weight": weights.get(port["id"], 1.0)}
        group = port.get("definition", {}).get("group")
        if group:
            row["group"] = group
        options.append(row)
    return options


def _region_network(network, region):
    name, groups = EXISTING_REGIONS[region]
    members = {port["id"] for port in network["vertiports"]
               if port.get("definition", {}).get("group", "").startswith(groups)}
    subset = route_design.catalog_subset(network, members)
    return {**subset, "name": f"{EXISTING_NAME}, {name}"}


def _network_error(network):
    return next((item["message"] for item in route_design.check(network) if item["level"] == "error"), None)


def _saved_layout(definition, port):
    layout = vertiport_layout.generate_layout(definition)
    deck = port.get("deck")
    if not deck:
        return layout
    pad_defaults = {p["id"]: p for p in layout["fatos"]}
    roles = {p["id"]: p["role"] for p in definition["fatos"]}
    original_gates = {p["id"]: p["center_m"] for p in layout["gates"]}
    unchanged_gates = {p["id"] for p in deck["gates"] if original_gates.get(p["id"]) == p["center_m"]}
    outline = deck["platform"]["corners_m"]
    extents = [[fn(p[axis] for p in outline) for axis in range(2)] for fn in (min, max)]
    layout.update(
        platform={"corners_m": outline, "outline_m": outline, "height_m": layout["platform"]["height_m"],
                  "size_m": [hi - lo for lo, hi in zip(*extents)]},
        bounds_m={"min": extents[0], "max": extents[1]},
        fatos=[{**pad_defaults.get(p["id"], {}), **p, "role": roles[p["id"]]}
               for p in deck["fatos"] if p["id"] in roles],
        gates=[{"marking": p["id"], **p} for p in deck["gates"][:port["stands"]]],
        nodes=[dict(node) for node in deck["nodes"]],
        edges=[dict(edge) for edge in deck["edges"]],
        chargers=[p for p in layout["chargers"] if p["gate"] in unchanged_gates],
        boarding_points=[p for p in layout["boarding_points"] if p["gate"] in unchanged_gates],
    )
    if set(roles) != {p["id"] for p in layout["fatos"]}:
        raise ValueError(f"{port['name']}: 저장 도면에 설정된 FATO가 없습니다")
    if not layout["gates"]:
        raise ValueError(f"{port['name']}: 저장 도면에 사용 가능한 주기장이 없습니다")
    return layout


def _native_geography(network):
    exported = route_design.to_existing(network)
    records, shaped = [], []
    for port, definition in zip(network["vertiports"], exported["vertiports"]):
        if not port.get("deck") and port["stands"] > vertiport_layout.MAX_GATES:
            raise ValueError(f"{port['name']}: 주기장 {port['stands']}개의 실제 저장 도면이 필요합니다")
        layout = _saved_layout(definition, port)
        records.append({**definition, "gates": len(layout["gates"]), "layout": layout})
        shaped.append({**port, "stands": len(layout["gates"]), "deck": route_design.deck_outline(layout)})
    scenario_network = route_network.network(exported["routes"]["nodes"], exported["routes"]["links"], records)
    return {**network, "vertiports": shaped}, scenario_network, records


def _reachable(network, traffic):
    speeds = {"C": traffic["terminal_mps"], "G": traffic["terminal_mps"], "F": traffic["cruise_mps"]}
    located = route_design.endpoints(network)
    graph = route_design.graph(network, located)
    return {port["id"]: route_design.paths_from(network, port["id"], speeds, located, graph)
            for port in network["vertiports"]}


def _scheduling_traffic(traffic, rule_traffic):
    result = {key: traffic[key] for key in managed_traffic.DEFAULT_TRAFFIC.keys() & traffic.keys()}
    for key in ("departure_separation_s", "arrival_separation_s"):
        if key in rule_traffic:
            result[key] = max(result[key], rule_traffic[key])
    for key in ("entry_separation_s", "entry_per_fato", "mixed_separation_s", "crossing_separation_s",
                "late_s", "endurance_s"):
        if key in rule_traffic:
            result[key] = rule_traffic[key]
    result["altitude_levels"] = traffic["altitude_layers"]
    # The actual requests arrive separately; this just validates the solver's traffic profile.
    result["daily_flights"] = min(managed_traffic.MAX_FLIGHTS, traffic["daily_flights"])
    return result


def _survey_demand(prepared, survey):
    """Keep the saved geography and requests. Give the PSU usable alternatives
    before it assigns a pad and books the approach, including in capacity trials.
    """
    prepared = replace(prepared, survey=survey)
    blocked = survey.blocked_pads(prepared.scenario_network)
    warnings = list(blocked.values())
    if not blocked:
        return prepared, warnings
    usable = dict(prepared.mapped, links=[link for link in prepared.mapped["links"]
                  if link["from"] not in blocked and link["to"] not in blocked])
    if _network_error(usable):
        # A fully disconnected map cannot be passed to the PSU. The detailed
        # survey in _rotation_model will still refuse each affected request.
        return prepared, warnings
    reachable = _reachable(usable, prepared.traffic)
    active, rejected = [], list(prepared.rejected)
    for f in prepared.active:
        if f["destination"] in reachable[f["origin"]]:
            active.append(f)
        else:
            rejected.append(dict(f, status="unserved", reason="사용 가능한 FATO 연결 항로가 없습니다"))
    return replace(prepared, mapped=usable, active=active, rejected=rejected), warnings


def _add_layer_routes(native, rows, spacing):
    """Use the native route contract itself to retain the PSU's chosen altitude layer."""
    base_nodes = {node["id"]: node for node in native["nodes"]}
    base_links = {(link["from"], link["to"]): link for link in native["links"]}
    layer_nodes, layer_links = {}, {}
    for row in rows:
        level, nodes = row.pop("layer"), row.pop("nodes")
        path = []
        for node_id in nodes:
            base = base_nodes.get(node_id)
            if not level or base is None:
                path.append(node_id)
                continue
            identifier = f"ops:layer:{level}:{node_id}"
            if identifier not in layer_nodes:
                layer_nodes[identifier] = {
                    **base, "id": identifier, "altitude_m": base["altitude_m"] + level * spacing,
                }
            path.append(identifier)
        if level:
            for (a, b), (start, end) in zip(zip(nodes, nodes[1:]), zip(path, path[1:])):
                original = base_links.get((a, b)) or base_links.get((b, a))
                if original and (start, end) not in layer_links:
                    layer_links[start, end] = {**original, "id": f"ops:link:{len(layer_links)}",
                                               "from": start, "to": end}
        row["route_path"] = json.dumps(path, ensure_ascii=False)
        row["route_waypoint_count"] = len(path)
    native["nodes"].extend(layer_nodes.values())
    native["links"].extend(layer_links.values())


def _rotation_model(executable, records, network, traffic, rules, survey=None):
    """Translate approved routes, not a new shortest path or new PSU decisions."""
    rules = managed_traffic.validate_traffic(rules)
    layouts = {p["id"]: p["layout"] for p in records}
    planning = schedule_planning.defaults()
    planning.update(
        fato_headway_s=max(planning["fato_headway_s"], rules["departure_separation_s"],
                           rules["arrival_separation_s"], rules.get("mixed_separation_s") or 0),
        arrival_entry_headway_s=max(planning["arrival_entry_headway_s"], rules.get("entry_separation_s") or 0))
    timings, indices, blocked = {}, {}, {}
    speeds = uam_operating_profile.speeds(survey.profile if survey else None)
    for f in executable:
        path = tuple(f["nodes"])
        key = (path, f["level"])
        if key in indices or key in blocked:
            continue
        a, b = f["origin"], f.get("diverted_to", f["destination"])
        legs = schedule_planning.apply_phase_floors({
            "takeoff_s": max(traffic["takeoff_s"], layouts[a]["takeoff_height_m"] / speeds["vertical_mps"]),
            "landing_s": max(traffic["landing_s"], layouts[b]["landing_height_m"] / speeds["landing_vertical_mps"]),
            "climb_s": f["arrive"][1] - f["leave"][0],
            "cruise_s": max(0., f["arrive"][-2] - f["leave"][1]),
            "descent_s": f["arrive"][-1] - f["leave"][-2],
            "turnaround_s": traffic["turnaround_s"],
        }, planning)
        if survey:
            try:
                survey.protect(legs, network, path, a, b, layer_m=f["level"] * traffic["layer_spacing_m"])
            except ValueError as error:
                blocked[key] = f"항로 사전 검토 중 운항 불가 ({error})"
                continue
        options = timings.setdefault((a, b), [])
        indices[key] = len(options)
        options.append(dict(legs, route_path=path, from_fato=path[0].rsplit(":", 1)[1],
                            to_fato=path[-1].rsplit(":", 1)[1],
                            crossing_gap_s=rules["crossing_separation_s"],
                            terminal_gap_s=rules["link_separation_m"] / rules["terminal_mps"],
                            cruise_gap_s=rules["link_separation_m"] / rules["cruise_mps"],
                            meter_gap_s=rules.get("entry_separation_s", 0.),
                            meter_id=path[-1] if rules.get("entry_per_fato", True) else b,
                            taxi_out_mps=min(speeds["taxi_out_mps"], traffic["taxi_speed_mps"]),
                            taxi_in_mps=min(speeds["taxi_in_mps"], traffic["taxi_speed_mps"])))
    model = network_slots.Network(layouts, network, timings, planning, visits=GroundVisits(layouts))
    return model, indices, blocked


def _assign(f, fleet, model, index, book, batteries, powered, close, requested):
    """Only commit the best insertion. Never let a rejected request occupy a resource."""
    origin, dest = f["origin"], f.get("diverted_to", f["destination"])
    release = math.ceil(f["lift_off_s"])
    recovery = model.planning["turnaround_recovery_s"]
    # Limit advance commitments. This is a ground scheduling horizon,
    # not permission to wait in the air or to extend the operating day.
    if release + model.timings[origin, dest][index]["turnaround_s"] + recovery >= close:
        return None, "운항 종료 전 도착 주기장 진입과 회전 준비 불가"
    latest = min(close, release + 1800)
    gates = [s for s in fleet.stands[dest] if s.aircraft is None and s.free_s <= latest]
    if not gates:
        return None, "도착지에 도달 가능한 빈 주기장이 없습니다"
    gates.sort(key=lambda s: (s.gate not in powered[dest], s.free_s, s.gate))
    best = None
    reason = "출발지에 제시간에 출발할 수 있는 기체가 없습니다"
    for a in fleet.candidates(origin):
        if a.ready_s > latest:
            break
        seats = a.kind["seats"]
        load = min(seats, requested)
        asset = a.kind.get("asset_id")
        family = aam_fleet.catalog()[asset]["flight_model"] if asset else None
        profile = model.profile(origin, dest, index, seats, family)
        p = _energy(seats)
        soc, connected = batteries.get(a.id, (100., math.inf))
        # The energy budget may bind before the physical seat count.
        # Prefer a full manifest; leave any excess in unserved_passengers.
        available = charge_step(p, soc, max(0., latest - recovery - connected))[0]
        required, kwh = rotation_estimate.loaded_cost(profile, seats, load)
        while load > 1 and available < required:
            load -= 1
            required, kwh = rotation_estimate.loaded_cost(profile, seats, load)
        ready = max(release, a.ready_s)
        if soc < required:
            duration = planning_energy.charge_wait_s(p, soc, required)
            if duration is None:
                reason = "구간 소모량과 예비 잔량을 충족할 수 없습니다"
                continue
            if connected == math.inf:
                reason = "출발 주기장에 충전기가 없어 다음 편의 잔량을 확보할 수 없습니다"
                continue
            ready = max(ready, math.ceil(connected + duration + recovery))
            if ready > latest:
                reason = "출발 가능 시간 안에 충전과 회복을 마칠 수 없습니다"
                continue
        turn = max(profile["turnaround_s"], flight_schedule.seat_class(seats)["turnaround_seconds"]) + recovery
        skid = model.visits.skid(seats, a.id, asset)
        for stand in gates:
            if asset and (not model.visits.fits(origin, asset, a.stand.gate, profile["from_fato"])
                          or not model.visits.fits(dest, asset, stand.gate, profile["to_fato"])):
                reason = "기종과 주기장 또는 FATO 규격이 맞지 않습니다"
                continue
            data = model.leg(origin, dest, a.stand.gate, stand.gate, index, seats, skid, family)
            if not data:
                reason = "이용 가능한 유도로 또는 운반차 경로가 없습니다"
                continue
            leg, specs = data
            block = math.ceil(flight_scheduler._block_seconds(leg))
            earliest = math.ceil(max(ready, stand.free_s))
            limit = min(latest, close - block - turn)
            if earliest > limit:
                reason = "운항 종료 전 도착 주기장 진입과 회전 준비 불가"
                continue
            found = book.find(earliest, specs, limit)
            if not found:
                reason = "출발 가능 시간 안에 지상과 항로 자원을 확보할 수 없습니다"
                continue
            start, slots = found
            parked = start + block
            # At equal load, departure time and gate service, keep the initial
            # 100% packs for routes beyond the 95% recharge ceiling. Use the
            # less versatile airframe first if both can safely carry this load.
            score = (-load, start, stand.gate not in powered[dest],
                     soc > p["charge_target_pct"], -required, parked, a.ready_s, a.id, stand.gate)
            if best is None or score < best:
                best = score
                choice = a, stand, leg, slots, start, parked, turn, connected, soc, kwh, load
    if best is None:
        return None, reason
    a, stand, leg, slots, start, parked, turn, connected, soc, kwh, load = choice
    book.reserve(start, slots)
    window = book.charge(origin, a.stand.gate, connected, start, recovery)
    p = _energy(a.kind["seats"])
    before = charge_step(p, soc, window)[0]
    after = before - 100 * kwh / p["capacity_kwh"]
    batteries[a.id] = (after, parked + max(p["connect_delay_s"], leg["alighting_s"])
                        if stand.gate in powered[dest] else math.inf)
    f.update(estimated_departure_soc_pct=round(before, 3), estimated_arrival_soc_pct=round(after, 3),
             required_departure_soc_pct=round(rotation_estimate.loaded_cost(leg, a.kind["seats"], load)[0], 6),
             charge_window_s=window)
    return (a, stand, leg, start, parked, turn, load), None


def _dispatch(flights, prepared, rules, max_aircraft, quotas=None):
    """Recheck each accepted PSU request against a fresh physical resource calendar."""
    network, traffic = prepared.mapped, prepared.traffic
    fleet = Fleet(network, traffic)
    if len(fleet.aircraft) > max_aircraft:
        raise ValueError(f"가상 통합 운용은 기체 {max_aircraft}대까지 지원합니다. TrafficSim 기단을 줄이세요.")
    ports = {port["id"]: port for port in network["vertiports"]}
    batteries, book = {}, network_slots.ResourceBook()
    rows = []
    executable = [f for f in flights if f["status"] in ("completed", "diverted")]
    model, indices, blocked = _rotation_model(
        executable, prepared.scenario_vertiports, prepared.scenario_network,
        traffic, _scheduling_traffic(traffic, rules.get("traffic", {})), prepared.survey)
    # A user-authored TrafficSim fleet is not a request to replace its types.
    # For a generic cabin, pin one compatible model per aircraft, idle ones too.
    if traffic["fleet"] is None and traffic["seats"] in (2, 4, 6):
        inventory = [dict(aircraft_id=a.id, seats=a.kind["seats"], vertiport=a.stand.vertiport,
                          stand=a.stand.gate) for a in fleet.aircraft]
        assets = aam_fleet.assign(inventory, model.layouts, model.timings)
        for aircraft in fleet.aircraft:
            if aircraft.id not in assets:
                # An automatic half-deck allocation is a ceiling, not an
                # instruction to park an oversized vehicle on a custom gate.
                aircraft.stand.aircraft = None
                aircraft.stand = None
                continue
            aircraft.kind = dict(aircraft.kind, asset_id=assets[aircraft.id])
    powered = {name: {c["gate"] for c in layout.get("chargers", ()) if c.get("gate")}
               for name, layout in model.layouts.items()}
    for f in sorted(executable, key=lambda item: (item["lift_off_s"], item["id"])):
        hour = int(f["requested_s"]) // 3600
        if quotas is not None and (not quotas.get(hour) or not f["passengers"]):
            continue
        requested = f["passengers"] if quotas is None else min(f["passengers"], quotas[hour])
        key = (tuple(f["nodes"]), f["level"])
        if key in blocked:
            f.update(status="unserved", reason=blocked[key])
            continue
        result, reason = _assign(f, fleet, model, indices[key], book, batteries, powered,
                                 traffic["end_minutes"] * 60, requested)
        if result is None:
            f.update(status="unserved", reason=reason)
            continue
        origin, destination = f["origin"], f.get("diverted_to", f["destination"])
        aircraft, stand, leg, off_block, in_block, turn, passengers = result
        departure_fato, arrival_fato = leg["from_fato"], leg["to_fato"]
        liftoff = off_block + leg["gate_out_s"]
        touchdown = in_block - leg["gate_in_s"]
        turnaround = math.ceil(in_block + turn)
        seats = aircraft.kind["seats"]
        if quotas is not None:
            quotas[hour] -= passengers
        clock = flight_schedule.clock_text
        rows.append({
            "flight_plan_id": f["id"], "aircraft_id": aircraft.id, "aircraft_type_id": aircraft.kind["id"],
            "aircraft_asset_id": aircraft.kind.get("asset_id", ""),
            "required_departure_soc_pct": f["required_departure_soc_pct"],
            "seat_capacity": seats, "passenger_count": passengers, "flight_status": flight_schedule.READY_STATUS,
            "origin_vertiport_id": origin, "destination_vertiport_id": destination,
            "origin_vertiport_name": ports[origin]["name"], "destination_vertiport_name": ports[destination]["name"],
            "departure_stand_id": aircraft.stand.gate, "arrival_stand_id": stand.gate,
            "departure_fato_id": departure_fato, "arrival_fato_id": arrival_fato,
            "off_block_time": clock(off_block), "lift_off_time": clock(liftoff), "touchdown_time": clock(touchdown),
            "in_block_time": clock(in_block), "turnaround_complete_time": clock(turnaround),
            "departure_resource_wait_sec": off_block - f["requested_s"],
            "nodes": f["nodes"], "layer": f["level"],
        })
        if asset := aircraft.kind.get("asset_id"):
            f.update(aircraft_asset_id=asset, ground_mode="carrier" if model.visits.skid(seats, aircraft.id, asset)
                     else "taxi")
        fleet.dispatch([(aircraft, stand, {"stand_release_s": liftoff, "at_stand_s": in_block})], turn)
        f.update(status="diverted" if f.get("diverted_to") else "planned", destination=destination,
                 aircraft_id=aircraft.id, departure_s=off_block, arrival_s=touchdown,
                 scheduled_passengers=passengers)
    book.audit()
    return rows, fleet


def _schedule(rows, fleet, records, name, start, closes):
    if not rows:
        return None
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, _CSV_COLUMNS)
    writer.writeheader()
    writer.writerows(rows)
    schedule = flight_schedule.read_schedule(stream.getvalue(), vertiports=records, name=name)
    end = max(closes, schedule["window"]["end_s"])
    schedule["window"] = {"start_s": start, "end_s": end, "seconds": end - start,
                          "start": flight_schedule.clock_text(start), "end": flight_schedule.clock_text(end)}
    for aircraft in fleet.aircraft:
        if aircraft.flights or aircraft.stand is None:
            continue
        cabin = flight_schedule.seat_class(aircraft.kind["seats"])
        schedule["aircraft"].append({
            "aircraft_id": aircraft.id, "type_id": aircraft.kind["id"], "seats": aircraft.kind["seats"],
            "seat_class": cabin["seats"], "asset_id": aircraft.kind.get("asset_id") or cabin["asset_id"],
            "label": cabin["label"],
            "home": aircraft.initial_stand.vertiport, "stand": aircraft.initial_stand.gate, "first_off_block_s": start,
            "flights": [],
        })
    return schedule


class OperationsPlanner:
    def __init__(self, route_studio, psu_lab, *, max_requests=1000, max_aircraft=160, survey_factory=None):
        self._survey_factory = survey_factory
        self._routes, self._psu = route_studio, psu_lab
        self._max_requests, self._max_aircraft = max_requests, max_aircraft

    def _templates(self):
        templates = self._psu.describe()["rulebook"]["templates"]
        return {"standard": templates[0], **{p["id"]: p for p in templates[1:]}}

    def options(self):
        example = self._route("example", "")
        studies = [{"id": "example", "name": "교차 예시, 버티포트 4곳", "traffic": _study_preview(EXAMPLE_TRAFFIC),
                    "ports": _port_options(example["network"], {})}]
        try:
            existing = self._existing()
        except ValueError:
            existing = None
        if existing:
            regions = []
            for region, (name, _) in EXISTING_REGIONS.items():
                network = _region_network(existing["network"], region)
                if not _network_error(network):
                    regions.append({"id": region, "name": name, "vertiports": len(network["vertiports"]),
                                    "links": len(network["links"]), "ports": _port_options(network, {})})
            studies.insert(0, {"id": "existing", "name": existing["network"]["name"],
                               "traffic": _study_preview(EXAMPLE_TRAFFIC), "regions": regions,
                               "ports": _port_options(existing["network"], {})})
        for item in self._routes.list():
            try:
                study = self._routes.get(item["id"])
            except ValueError:
                study = None
            if study:
                traffic = study.get("traffic", {})
                studies.append({**item, "traffic": _study_preview(traffic),
                                "ports": _port_options(study["network"], traffic.get("weights", {}))})
        templates = [{"id": key, "name": row["label"]} for key, row in self._templates().items()]
        return {"route_studies": studies, "rulebooks": templates + self._psu.list(),
                "defaults": {"route_study": "example", "rulebook": "standard",
                             "traffic": {"demand_mode": "flights", **EXAMPLE_TRAFFIC}},
                "limits": {"daily_flights": self._max_requests, "aircraft": self._max_aircraft}}

    def _route(self, key, region):
        if key == "example":
            return {**self._psu.network(DEMO_ID), "traffic": EXAMPLE_TRAFFIC}
        if key == "existing":
            return self._existing(region)
        study = self._routes.get(key) if isinstance(key, str) else None
        if not study:
            raise ValueError("route_study: 선택한 TrafficSim 저장본이 없습니다")
        return study

    def _existing(self, region=""):
        network = route_design.validate(self._routes.existing()["network"])
        network = _region_network(network, region) if region else {**network, "name": EXISTING_NAME}
        error = _network_error(network)
        if error:
            label = f"region: {network['name']}" if region else network["name"]
            raise ValueError(f"{label}: {error}")
        return {"network": network, "traffic": EXAMPLE_TRAFFIC}

    def _rulebook(self, key):
        if not isinstance(key, str):
            raise ValueError("rulebook: 선택한 PSU 규칙이 없습니다")
        study = self._templates().get(key) or self._psu.get(key)
        if not study:
            raise ValueError("rulebook: 선택한 PSU 규칙이 없습니다")
        return study

    def _select_study(self, body):
        if not isinstance(body, dict):
            raise ValueError("environment: 선택 정보는 JSON 객체여야 합니다")
        route_study = body.get("route_study", "example")
        region = body.get("region")
        if region in (None, ""):
            region = ""
        elif route_study != "existing" or not isinstance(region, str) or region not in EXISTING_REGIONS:
            raise ValueError("region: 기존 시뮬레이션 환경에서 서울 또는 울산을 선택하세요")
        return route_study, region, self._route(route_study, region)

    def environment(self, body):
        """Prepare the selected map before demand and flight planning."""
        route_study, region, study = self._select_study(body)
        network = route_design.validate(study["network"])
        _, native, records = _native_geography(network)
        return {"network": network, "scene": {"network": native, "vertiports": records},
                "route_study": route_study, "region": region,
                "region_name": EXISTING_REGIONS[region][0] if region else ""}

    def _prepare_demand(self, body):
        if not isinstance(body, dict) or not isinstance(body.get("traffic", {}), dict):
            raise ValueError("traffic: 운항 조건은 JSON 객체여야 합니다")
        route_study, region, study = self._select_study(body)
        network = route_design.validate(study["network"])
        mapped, native, records = _native_geography(network)
        inputs = {**study.get("traffic", {}), **body.get("traffic", {})}
        if inputs.get("demand_mode") == "capacity":
            # Validate the TrafficSim settings as usual. The bounded probes
            # below supply their own request counts on this frozen network.
            percent = timetable_capacity.percentage(inputs.get("capacity_pct"))
            traffic = route_traffic.validate_traffic({**inputs, "demand_mode": "flights", "daily_flights": 1}, mapped)
            traffic.update(demand_mode="capacity", capacity_pct=percent)
            return _PreparedDemand(route_study, region, network, mapped, native, records, traffic, [], [])
        traffic = route_traffic.validate_traffic(inputs, mapped)
        if traffic["demand_mode"] == "flights" and traffic["daily_flights"] > self._max_requests:
            raise ValueError(f"demand: 한 실행에 {self._max_requests}편까지 준비할 수 있습니다. 요청 편수를 줄이세요.")
        reachable = _reachable(mapped, traffic)
        requests = route_traffic.demand(mapped, traffic, reachable)
        if len(requests) > self._max_requests:
            raise ValueError(f"demand: 한 실행에 {self._max_requests}편까지 준비할 수 있습니다. 수요 또는 시간표를 줄이세요.")
        active, rejected = [], []
        for request in requests:
            flight = {**request, "passengers": request["requested_passengers"]}
            if request["destination"] in reachable[request["origin"]]:
                active.append(flight)
            else:
                rejected.append({**flight, "status": "unserved", "reason": "출발지와 도착지를 잇는 항로가 없습니다"})
        return _PreparedDemand(route_study, region, network, mapped, native, records, traffic, active, rejected)

    def demand(self, body):
        prepared = self._prepare_demand(body)
        capacity = None
        if prepared.traffic["demand_mode"] == "capacity":
            plan = self._plan(body, prepared)
            capacity = plan["summary"]["capacity"]
            prepared = replace(prepared, active=plan["flights"])
        start, end = prepared.traffic["start_minutes"] * 60, prepared.traffic["end_minutes"] * 60
        hours = {hour: {"start_s": max(start, hour * 3600), "end_s": min(end, (hour + 1) * 3600),
                        "requested": 0, "reachable": 0, "unreachable": 0, "passengers": 0}
                 for hour in range(start // 3600, (end - 1) // 3600 + 1)}
        pairs = {}
        for key, flights in (("reachable", prepared.active), ("unreachable", prepared.rejected)):
            for flight in flights:
                hour = hours[int(flight["requested_s"]) // 3600]
                hour["requested"] += 1
                hour[key] += 1
                hour["passengers"] += flight["passengers"]
                origin, destination = flight["origin"], flight["destination"]
                pair = pairs.setdefault((origin, destination), {"origin": origin, "destination": destination,
                                        "requested": 0, "reachable": 0, "passengers": 0})
                pair["requested"] += 1
                pair["reachable"] += int(key == "reachable")
                pair["passengers"] += flight["passengers"]
        return {"route_study": prepared.route_study, "region": prepared.region, "region_name": prepared.region_name,
                "requested": len(prepared.active) + len(prepared.rejected), "reachable": len(prepared.active),
                "unreachable": len(prepared.rejected), "passengers": sum(hour["passengers"] for hour in hours.values()),
                "start_s": start, "end_s": end, "hours": list(hours.values()),
                "pairs": [row for _, row in sorted(pairs.items())],
                **({"capacity": capacity} if capacity else {})}

    def plan(self, body):
        return self._plan(body, self._prepare_demand(body))

    def _trial(self, prepared, rules):
        seat = _NativePlanningSeat(rules["rulebook"])
        result = managed_traffic.analyze(
            prepared.mapped, _scheduling_traffic(prepared.traffic, rules.get("traffic", {})), seat,
            seat.rulebook["order"], requests=prepared.active)
        slots = sorted(result["replay"]["flights"] + prepared.rejected, key=lambda f: (f["requested_s"], f["id"]))
        flights = [dict(f) for f in slots]
        rows, fleet = _dispatch(flights, prepared, rules, self._max_aircraft)
        return seat, result, slots, flights, rows, fleet

    def _capacity(self, prepared, rules):
        """Probe the same approved routes, then recheck timing while
        assigning the smaller manifest to a fresh fleet and stand ledger."""
        mapped, traffic = prepared.mapped, prepared.traffic
        reachable = _reachable(mapped, traffic)
        tails = len(Fleet(mapped, traffic).aircraft)
        hours = (traffic["end_minutes"] - traffic["start_minutes"]) / 60
        upper = min(self._max_requests, route_traffic.MAX_FLIGHTS)
        base = min(upper, max(8, math.ceil(2 * tails * hours)))
        sizes = sorted({max(1, base // 2), base, min(upper, base * 3)})
        trials = []
        best = None
        percent = traffic["capacity_pct"]
        for size in sizes:
            profile = dict(traffic, demand_mode="flights", daily_flights=size)
            requests = route_traffic.demand(mapped, profile, reachable)
            active = [dict(r, passengers=r["requested_passengers"]) for r in requests if r["requested_passengers"]]
            candidate = self._trial(replace(prepared, traffic=profile, active=active), rules)
            rows = candidate[4]
            count = sum(row["passenger_count"] for row in rows)
            trials.append(dict(requests=size, passengers=count, flights=len(rows)))
            if best is None or count > peak:
                peak, best = count, candidate
        seat, result, slots, flights, rows, fleet = best
        def totals(items):
            return timetable_capacity.hourly((int(f["requested_s"]) // 3600, f.get("scheduled_passengers", 0))
                                              for f in items)
        reference = totals(flights)
        if percent < 100:
            flights = [dict(f) for f in slots]
            rows, fleet = _dispatch(flights, prepared, rules, self._max_aircraft,
                                    timetable_capacity.limits(reference, percent))
        booked = [dict(f, passengers=f["scheduled_passengers"]) for f in flights if f.get("scheduled_passengers")]
        stats = timetable_capacity.describe(reference, percent, trials, totals(booked))
        return seat, result, booked, rows, fleet, stats

    def _plan(self, body, prepared):
        rulebook_id = body.get("rulebook", "standard")
        rules = self._rulebook(rulebook_id)
        network, traffic = prepared.network, prepared.traffic
        native, records = prepared.scenario_network, prepared.scenario_vertiports
        warnings = []
        if self._survey_factory and prepared.route_study == "existing":
            prepared, warnings = _survey_demand(prepared, self._survey_factory(records))
        capacity = None
        if traffic["demand_mode"] == "capacity":
            seat, rule_result, flights, rows, fleet, capacity = self._capacity(prepared, rules)
            traffic = dict(traffic, daily_flights=len(rows), daily_passengers=capacity["target_passengers"])
        else:
            seat, rule_result, _slots, flights, rows, fleet = self._trial(prepared, rules)
        for flight in flights:
            if flight["status"] == "cancelled":
                flight["reason"] = "PSU 규칙에 따라 결항했습니다"
            elif flight["status"] == "unresolved":
                flight["reason"] = "PSU 규칙으로 이 편의 운항을 배정할 수 없습니다"
        # The survey may have cached an air graph by network identity. Export
        # the layered network under a fresh identity without mutating that graph.
        native = dict(native, nodes=list(native["nodes"]), links=list(native["links"]))
        _add_layer_routes(native, rows, traffic["layer_spacing_m"])
        start, closes = traffic["start_minutes"] * 60, traffic["end_minutes"] * 60
        schedule = _schedule(rows, fleet, records, network["name"], start, closes)
        decisions = rule_result["events"]
        excluded = sum(a.stand is None for a in fleet.aircraft)
        if excluded:
            warnings.append(f"주기장 크기에 맞는 기종이 없어 자동 배치에서 기체 {excluded}대를 제외했습니다.")
        if seat.omitted:
            omitted = ", ".join(UNSUPPORTED_ACTIONS[action] for action in sorted(seat.omitted))
            warnings.append(f"이 비행계획에서 제외한 PSU 동작: {omitted}. 실행 가능한 후속 규칙을 적용합니다.")
        if any(f.get("scheduled_passengers", 0) < f["passengers"] for f in flights if f.get("aircraft_id")):
            warnings.append("좌석이나 배터리 예비 잔량 제한으로 일부 요청 여객을 배정하지 못했습니다.")
        if traffic["fleet"] and any(kind["cruise_mps"] != traffic["cruise_mps"] for kind in traffic["fleet"]):
            warnings.append("기종별 TrafficSim 순항 속도는 참고값으로 보존합니다. 실제 속도는 동역학 기체와 운항 설정을 따릅니다.")
        if not schedule:
            warnings.append("실행 가능한 비행계획이 없습니다. 기단 초기 배치, 항로 연결 또는 PSU 규칙을 확인하세요.")
        requested = len(flights)
        summary = {"requested": requested, "planned": len(rows), "unserved": requested - len(rows),
                   "passengers": sum(row["passenger_count"] for row in rows), "rule_decisions": len(decisions),
                   "start_s": start, "end_s": schedule["window"]["end_s"] if schedule else closes}
        requested_passengers = capacity["target_passengers"] if capacity else sum(f["passengers"] for f in flights)
        summary.update(requested_passengers=requested_passengers,
                       unserved_passengers=requested_passengers - summary["passengers"])
        assets = {a.id: a.kind["asset_id"] for a in fleet.aircraft if a.kind.get("asset_id")}
        if assets:
            served = (dict(aircraft_id=f["aircraft_id"], passenger_count=f["scheduled_passengers"],
                           ground_mode=f["ground_mode"]) for f in flights if f.get("aircraft_asset_id"))
            summary["by_aircraft_model"] = aam_fleet.breakdown(assets, served)
        if capacity:
            summary["capacity"] = capacity
        return {"network": network, "traffic": traffic, "summary": summary, "flights": flights,
                "decisions": decisions, "warnings": warnings, "rulebook_name": seat.rulebook["name"],
                "route_study": prepared.route_study, "region": prepared.region, "region_name": prepared.region_name,
                "rulebook": rulebook_id, "schedule": schedule,
                "scenario_network": native, "scenario_vertiports": records}
