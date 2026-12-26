"""Pilot-directed turnaround on the decks drawn in the flight room.

Calculated in C++: gate_stand.hpp (which gate, the way to its pad, the walks), ground_procedure.hpp (the stages on the deck) and
gate_flight.hpp (the flights that have it). Here the asset of the aircraft is read: its seats, its door and its battery.
"""

from foundation.native import load
from models.passenger_boarding import cabin_profile, door_spec
from models.uam_energy import energy_profile

_native = load("mission_manual_gate")
# `Stand(port, origin, gate=None)`: the equipped gate with the shortest way to the take-off FATO, never by its number. `gate`,
# when given, is the one a flight was handed (동시 접속 비행): it leaves for its own nearest take-off FATO.
Stand = _native.Stand
# (gate, metres to its nearest take-off FATO) of a drawn deck, nearest first: the shared flight hands them out (together.py).
gate_choices = _native.gate_choices


def gate_preview(site, vertiport=None, gate=None):
    """Where a gate start stands before the flight connects: the origin deck's nearest gate, or the one given."""
    port = next((p for p in site["vertiports"] if p.get("record") and
                 (p["id"] == vertiport if vertiport else p["role"] == "origin")), None)
    if port is None:
        raise ValueError("출발 버티포트를 확인하세요.")
    stand = Stand(port, site["origin"], gate)
    return dict(stand.preview(), seats=len(cabin_profile("kp2a")["occupant_nodes"]),
                door_side=stand.walk(1, door_spec("kp2a"), False)["door_side"])


def manual_preview(site):
    return gate_preview(site)


class GateInstruments:
    """What a flight from a gate has from Python: the cabin of its aircraft, and the walks and robots for the display."""

    def __init__(self, runtime, site, profile, *mission, service, **options):
        full = profile["id"] in ("kp2a_v04", "kp2a")
        asset = "kp2a_skid" if service.get("exterior") == "skid" else "kp2a"
        seats = len(cabin_profile(asset)["occupant_nodes"]) if full else 0
        super().__init__(runtime, site, profile, *mission, **options, service=dict(
            vertiport=service.get("vertiport"), gate=service.get("gate"), passengers=service.get("passengers", 0),
            seats=seats, on_skids=full and asset == "kp2a_skid", door=door_spec(asset), battery=energy_profile(seats)))

    def instruments(self):
        parked = [dict(equipment=key, north_m=pos[0], east_m=pos[1], heading_deg=yaw)
                  for bays in self.bays.values() for key, (pos, _, yaw) in bays.items()]
        return dict(getattr(super(), "instruments", dict)(), gate_walks=self.walks, gate_carriers=parked)


class PracticeGateFlight(GateInstruments, _native.PracticeGateFlight):
    """An aircraft of the practice field (aam_practice.py) on a drawn deck."""
