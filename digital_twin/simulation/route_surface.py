"""Time a taxi path over an imported vertiport's directed, metre-based deck."""

import math

from digital_twin.model_library import vertiport_design
from digital_twin.simulation.route_airspace import Calendar
from digital_twin.simulation.vertiport_capacity import _links_meet


def gate_ids(port):
    if "deck" in port:
        return [pad["id"] for pad in port["deck"]["gates"]][: port["stands"]]
    return [f"G{i+1}" for i in range(port["stands"])]


class Surface:
    def __init__(self, port, speed):
        self.speed = speed
        self.paths = {}
        self.single_pad = len(port["fatos"]) == 1
        self.kind = port.get("deck_kind", "generated") if "deck" in port else "representative"
        self.representative = None
        if self.kind == "representative":
            # Older network records give stand counts without a surface drawing.
            # Represent the transfer as 30 m on one shared lane at this facility.
            duration, clear = 30 / speed, 12 / speed
            self.representative = {
                "duration": duration,
                "clear": clear,
                "points": [],
                "claims": [(Calendar(), 0, duration + clear, 0, 0, "ground_taxi")],
            }
            return
        deck = port["deck"]
        self.design = {"fatos": deck["fatos"], "stands": deck["gates"]}
        self.graph = {n["id"]: [] for n in deck["nodes"]}
        self.edges = {}
        self.clearance = min((2 * g["radius_m"] for g in deck["gates"]), default=12) / speed
        segments = []
        for e in deck["edges"]:
            points = e["points_m"]
            start, end = e["from"], e["to"]
            if start not in self.graph or end not in self.graph:
                continue
            length = sum(math.dist(a, b) for a, b in zip(points, points[1:]))
            self.graph[start].append((end, e["id"], length))
            if e["direction"] == "both":
                self.graph[end].append((start, e["id"], length))
            lane = Calendar()
            parts = []
            for a, b in zip(points, points[1:]):
                conflicts = []
                parts.append((a, b, math.dist(a, b) / speed, conflicts))
                segments.append((e["id"], {"x": a[0], "y": a[1]}, {"x": b[0], "y": b[1]}, conflicts))
            self.edges[e["id"]] = (start, parts, lane)
        for i, (edge, a, b, resources) in enumerate(segments):
            for other, c, d, also in segments[i + 1 :]:
                if edge != other and _links_meet(a, b, c, d):
                    conflict = Calendar()
                    resources.append(conflict)
                    also.append(conflict)

    def path(self, start, end):
        if self.representative is not None:
            return self.representative
        key = (start, end)
        if key in self.paths:
            return self.paths[key]
        route = (
            vertiport_design.taxi_path(self.design, start, end, self.graph)
            if start in self.graph and end in self.graph
            else None
        )
        if not route:
            self.paths[key] = None
            return None
        at, claims, points = 0.0, [], []
        for edge, origin, _, length in route:
            first, parts, lane = self.edges[edge]
            claims.append((lane, at, length / self.speed + self.clearance, 0, 0, "ground_taxi"))
            forward = origin == first
            for a, b, duration, calendars in parts if forward else reversed(parts):
                if not points:
                    points.append(a if forward else b)
                points.append(b if forward else a)
                for cal in calendars:
                    claims.append((cal, at, duration + self.clearance, 0, 0, "ground_taxi"))
                at += duration
        result = {"duration": at, "clear": min(at, self.clearance), "points": points, "claims": claims}
        self.paths[key] = result
        return result
