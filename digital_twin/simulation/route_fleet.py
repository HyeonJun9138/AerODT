"""Finite aircraft and their physical stands in a route studio timetable."""

from dataclasses import dataclass
from digital_twin.simulation.route_surface import gate_ids


@dataclass
class Stand:
    id: str
    vertiport: str
    gate: str
    aircraft: object = None
    free_s: float = 0.0


@dataclass
class Aircraft:
    id: str
    kind: dict
    stand: Stand
    initial_stand: Stand
    ready_s: float = 0.0
    flights: int = 0


class Fleet:
    def __init__(self, network, traffic):
        self.stands = {
            v["id"]: [Stand(f"{v['id']}:{g}", v["id"], g) for g in gate_ids(v)] for v in network["vertiports"]
        }
        self.aircraft = []
        types = traffic["fleet"]
        if types is None:
            initial = {vp: max(1, len(stands) // 2) for vp, stands in self.stands.items() if stands}
            types = [
                {
                    "id": "airtaxi",
                    "name": "Air Taxi",
                    "seats": traffic["seats"],
                    "cruise_mps": traffic["cruise_mps"],
                    "initial": initial,
                    "count": sum(initial.values()),
                }
            ]
        if sum(k["count"] for k in types) > sum(map(len, self.stands.values())):
            raise ValueError("fleet.count: more aircraft than physical stands")
        for kind in types:
            for vp, count in kind["initial"].items():
                if vp not in self.stands:
                    raise ValueError(f"fleet.initial: unknown vertiport {vp}")
                for _ in range(count):
                    self._place(kind, vp)
        for kind in types:
            for _ in range(kind["count"] - sum(kind["initial"].values())):
                # Prefer the least occupied port, keeping the input order for ties.
                vp = min(
                    (v for v in self.stands if self.stands[v]),
                    key=lambda v: sum(s.aircraft is not None for s in self.stands[v]) / len(self.stands[v]),
                )
                self._place(kind, vp)

    def _place(self, kind, vp):
        stand = self.free(vp)
        if stand is None:
            raise ValueError(f"fleet.initial: not enough stands at {vp}")
        a = Aircraft(f"AC{len(self.aircraft)+1:04d}", kind, stand, stand)
        self.aircraft.append(a)
        stand.aircraft = a

    def free(self, vp):
        return min((s for s in self.stands[vp] if s.aircraft is None), key=lambda s: s.free_s, default=None)

    def candidates(self, vp):
        return sorted((s.aircraft for s in self.stands[vp] if s.aircraft is not None), key=lambda a: (a.ready_s, a.id))

    @staticmethod
    def dispatch(moves, turnaround):
        # Release both origins before assigning destinations in a reciprocal exchange.
        for a, _, f in moves:
            a.stand.aircraft, a.stand.free_s = None, f["stand_release_s"]
        for a, stand, f in moves:
            a.stand, stand.aircraft = stand, a
            a.ready_s = f["at_stand_s"] + turnaround
            a.flights += 1

    def report(self):
        return [
            {
                "id": a.id,
                "type_id": a.kind["id"],
                "type_name": a.kind["name"],
                "seats": a.kind["seats"],
                "cruise_mps": a.kind["cruise_mps"],
                "initial_vertiport": a.initial_stand.vertiport,
                "initial_stand": a.initial_stand.id,
                "final_vertiport": a.stand.vertiport,
                "final_stand": a.stand.id,
                "flights": a.flights,
            }
            for a in self.aircraft
        ]
