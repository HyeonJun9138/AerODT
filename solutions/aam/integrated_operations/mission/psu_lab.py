"""The PSU lab's use cases: pick a network, write a rulebook, run the day with
the rulebook answering every clash, keep the study. Composition only: the
rules live in `solutions.aam.integrated_operations.stakeholders.psu_rulebook`, the day in
`engine.simulation.managed_traffic`, the file in the records object.
"""
import math

from solutions.aam.integrated_operations.stakeholders import psu_rulebook
from models import route_design
from engine.simulation import decision_policy, managed_traffic
from solutions.aam.integrated_operations.mission import psu_rule_cards

DEMO_ID = "demo_cross"
SIMULATION_TEMPLATE = "simulation_psu"

# Read from the authored chart so the editor can show each original branch beside its timetable rules.
REHEARSAL_STEPS = {
    "departure_fato": ("allocate", "departure_terminal"),
    "arrival_entry": ("entry_meter", "departure_hold"),
    "in_trail": ("reuse", "spacing"),
    "crossing": ("departure_terminal", "terminal", "traffic_clear"),
    "arrival_fato": ("pad", "grant", "spacing", "final", "land"),
    "no_stand": ("stand", "other", "forecast", "staging", "protect", "hold"),
}


def simulation_basis(configured=None):
    """Project configured rehearsal settings onto the decisions the timetable can model."""
    values = decision_policy.validate(configured)["psu"]
    entry_gap = decision_policy.psu_entry_spacing(values)
    settings = {
        "departure_separation_s": values["fato_departure_separation_s"],
        "arrival_separation_s": values["fato_landing_separation_s"],
        "mixed_separation_s": values["fato_mixed_separation_s"],
        "entry_separation_s": entry_gap,
        "entry_per_fato": values["entry_per_fato"],
    }
    situations = {
        key: {"otherwise": {"action": "carry_on" if key == "late" else "ground_wait"}}
        for key in psu_rulebook.SITUATIONS
    }
    def rule(identifier, conditions, action, limit=None):
        then = {"action": action}
        if limit is not None:
            then["limit"] = limit
        return {"id": identifier, "when": [{"field": field, "op": op, "value": value}
                                             for field, op, value in conditions], "then": then}

    for key, identifier in (("departure_fato", "wait_for_departure_pad"),
                            ("arrival_entry", "keep_arrival_interval"),
                            ("in_trail", "keep_following_interval"),
                            ("crossing", "wait_for_clear_crossing")):
        situations[key]["rules"] = [rule(identifier, [("needed_s", ">", 0)], "ground_wait")]
    if values["allocate_fatos"]:
        situations["departure_fato"]["rules"].insert(
            0, rule("alternate_departure_pad", [("alternatives", ">=", 1)], "other_fato"))
    wait_condition = [("needed_s", ">=", values["minimum_hold_s"])]
    situations["arrival_fato"]["rules"] = [
        rule("wait_for_resource", wait_condition, "air_hold", values["maximum_hold_s"])]
    gate_rules = situations["no_stand"]["rules"] = [
        rule("hold_for_stand", wait_condition, "air_hold", values["maximum_hold_s"]),
        rule("delay_until_stand", [("needed_s", ">", 0)], "ground_wait")]
    staging_s = values["landing_staging_wait_s"]
    if (staging_s > 0 and values["assign_gate_after_touchdown"]
            and values["predictive_ground"] and values["predictive_arrivals"]):
        gate_rules.insert(0, rule("stage_on_landing_pad",
                                 [("landing_only_fato", ">=", 1), ("needed_s", "<=", staging_s)],
                                 "wait_on_fato", staging_s))
    situations["late"]["rules"] = [
        rule("honor_late_flight", [("delay_s", ">=", managed_traffic.DEFAULT_TRAFFIC["late_s"])], "carry_on")]
    label = "기존 설정 반영 시간표"
    template = {
        "id": SIMULATION_TEMPLATE, "label": label,
        "line": "저장된 PSU 설정의 FATO 간격과 도착 진입 간격을 적용합니다.",
        "rulebook": psu_rulebook.validate({"name": label, "order": {"key": "request", "window_s": 0},
                                          "situations": situations}),
        "traffic": settings,
    }
    chart = decision_policy.CHART_BY_ID["psu"]
    nodes = {node["id"]: node for node in chart["nodes"]}
    def branch(node_id):
        node = nodes[node_id]
        return {"text": node["text"], "detail": node.get("detail"),
                "yes": nodes[node["yes"]]["text"] if node.get("yes") in nodes else None,
                "no": nodes[node["no"]]["text"] if node.get("no") in nodes else None,
                "next": nodes[node["next"]]["text"] if node.get("next") in nodes else None}

    reference = {
        "effective_entry_s": entry_gap,
        "by_situation": {key: [branch(node) for node in ids] for key, ids in REHEARSAL_STEPS.items()},
        "steps": [nodes[node] for node in ("allocate", "entry_meter", "departure_terminal", "reuse", "spacing", "final", "land")],
        "parameters": [
            {**parameter, "value": values[parameter["id"]]}
            for parameter in chart["parameters"]
        ],
    }
    return template, reference


def demo_network():
    """Four vertiports round one crossing point: every kind of clash turns up."""
    centre = {"latitude": 37.53, "longitude": 126.99}
    kx = 111.32 * math.cos(math.radians(centre["latitude"]))
    at = lambda east_km, north_km: {"latitude": round(centre["latitude"] + north_km / 110.574, 6),
                                    "longitude": round(centre["longitude"] + east_km / kx, 6)}
    vertiports, nodes, links = [], [{"id": "X", "name": "교차점", **at(0, 0)}], []
    for index, (name, east, north, bearing) in enumerate((("북", 0, 11, 180), ("동", 13, 0, 270), ("남", 0, -11, 0), ("서", -13, 0, 90))):
        vp = f"VP{index + 1:03d}"
        vertiports.append({"id": vp, "name": name, **at(east, north), "stands": 3,
                           "fatos": [{"id": "F1", "role": "takeoff"}, {"id": "F2", "role": "landing"}],
                           "departure_deg": bearing, "approach_deg": bearing})
        # Departure and arrival points 1.5 km in towards the crossing, 0.4 km either side of the line.
        ux, uy = math.sin(math.radians(bearing)), math.cos(math.radians(bearing))
        px, py = -uy, ux
        out = {"id": f"{vp}X", "name": f"{name} 출항점", **at(east + ux * 1.5 + px * .4, north + uy * 1.5 + py * .4),
               "fix": {"vertiport": vp, "role": "exit"}}
        into = {"id": f"{vp}E", "name": f"{name} 입항점", **at(east + ux * 1.5 - px * .4, north + uy * 1.5 - py * .4),
                "fix": {"vertiport": vp, "role": "entry"}}
        nodes += [out, into]
        links += [{"id": f"{vp}c", "from": f"fato:{vp}:F1", "to": out["id"]}, {"id": f"{vp}g", "from": into["id"], "to": f"fato:{vp}:F2"},
                  {"id": f"{vp}o", "from": out["id"], "to": "X"}, {"id": f"{vp}i", "from": "X", "to": into["id"]}]
    return route_design.validate({"name": "교차 예시", "vertiports": vertiports, "nodes": nodes, "links": links})


class PsuLab:
    def __init__(self, records, networks=None, *, policy=None):
        """`networks()` yields (id, name, load) for the route networks that can be run; load() returns one."""
        self._records = records
        self._networks = networks
        self._policy = policy

    def _sources(self):
        yield DEMO_ID, "교차 예시 (버티포트 4곳)", demo_network
        if self._networks:
            yield from self._networks()

    def describe(self):
        configured = self._policy() if self._policy else None
        template, reference = simulation_basis(configured)
        rulebook = psu_rulebook.describe()
        rulebook["templates"].insert(0, template)
        return {"schema_version": 1, "rulebook": rulebook, "simulation_policy": reference,
                "simulator_rules": psu_rule_cards.describe(configured),
                "traffic": managed_traffic.validate_traffic(template["traffic"]), "limits": managed_traffic.describe()["limits"],
                "networks": [{"id": identifier, "name": name} for identifier, name, _ in self._sources()]}

    @staticmethod
    def _object(body):
        if not isinstance(body, dict):
            raise ValueError("body: JSON object expected")
        return body

    def _network(self, identifier):
        for key, _, load in self._sources():
            if key == identifier:
                return route_design.validate(load())
        raise ValueError("network: 선택한 항로망이 없습니다")

    def network(self, identifier):
        network = self._network(identifier)
        return {"id": identifier, "network": network, "checks": route_design.check(network)}

    def analyze(self, body):
        body = self._object(body)
        rulebook = psu_rulebook.validate(body.get("rulebook"))
        network = self._network(body.get("network", DEMO_ID))
        result = managed_traffic.analyze(network, body.get("traffic"), psu_rulebook.RulebookSeat(rulebook), rulebook["order"])
        return {**result, "rulebook": rulebook, "network_id": body.get("network", DEMO_ID)}

    def _study(self, body):
        body = self._object(body)
        rulebook = psu_rulebook.validate(body.get("rulebook"))
        return {"name": rulebook["name"], "rulebook": rulebook, "network": str(body.get("network", DEMO_ID))[:60],
                "traffic": managed_traffic.validate_traffic(body.get("traffic"))}

    def list(self):
        return [{"id": item["id"], "name": item.get("name", item["id"]), "updated_at": item.get("updated_at"),
                 "network": item.get("network", DEMO_ID)} for item in self._records.list()]

    def get(self, identifier):
        record = self._records.get(identifier)
        return None if record is None else {**record, **self._study(record)}

    def create(self, body):
        return self._records.create(self._study(body))

    def update(self, identifier, body):
        return self._records.update(identifier, self._study(body))

    def delete(self, identifier):
        return self._records.delete(identifier)
