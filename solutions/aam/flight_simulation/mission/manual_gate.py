"""Pilot-directed turnaround on the decks drawn in the flight room.

Calculated in C++: gate_stand.hpp (which gate, the way to its pad, the walks), ground_procedure.hpp (the stages on the deck) and
gate_flight.hpp (the flights that have it). Here the asset of the aircraft is read: its seats, its door and its battery.
"""

from engine.simulation.skid_transport import skid_variant
from foundation.native import load
from models.passenger_boarding import cabin_profile, door_spec
from models.uam_energy import energy_profile

from .gate_crew import GateCrew

_native = load("mission_manual_gate")
# `Stand(port, origin, gate=None)`: the equipped gate with the shortest way to the take-off FATO, never by its number. `gate`,
# when given, is the one a flight was handed (동시 접속 비행): it leaves for its own nearest take-off FATO.
Stand = _native.Stand
# (gate, metres to its nearest take-off FATO) of a drawn deck, nearest first: the shared flight hands them out (together.py).
gate_choices = _native.gate_choices


FASTEST = 8  # steps of a flight in one picture (the playback speeds of the flight room)


def gate_service(identifier, exterior=None):
    """What a turnaround has to know of the aircraft: its seats, its door, its battery and whether robots carry it."""
    # The KP-2A flies by two names with two exteriors; every other aircraft is drawn as itself. The delivered KP-2C has no
    # cabin: it is turned round without anybody on board, at the place of the KP-2A.
    kp2a = identifier in ("kp2a_v04", "kp2a")
    cabin = kp2a or bool(cabin_profile(identifier).get("occupant_nodes"))
    asset = identifier if cabin and not kp2a else "kp2a_skid" if exterior == "skid" else "kp2a"
    seats = len(cabin_profile(asset)["occupant_nodes"]) if cabin else 0
    return dict(asset=asset, seats=seats, on_skids=cabin and asset != "kp2a" and skid_variant(asset, ""),
                door=door_spec(asset), battery=energy_profile(seats))


def turnaround_facts(identifier):
    """The same for the choice of an aircraft (the catalog of the flight room)."""
    service = gate_service(identifier)
    return dict(passenger_seats=service["seats"], on_skids=service["on_skids"])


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
        facts = gate_service(profile["id"], service.get("exterior"))
        asset = facts.pop("asset")
        super().__init__(runtime, site, profile, *mission, **options, service=dict(
            vertiport=service.get("vertiport"), gate=service.get("gate"), passengers=service.get("passengers", 0), **facts))
        self.gate_crew = GateCrew(self.ports, asset)
        self.told, self.repeats = [], 0

    def step(self, elapsed_s):
        state = super().step(elapsed_s)
        # Played faster, the display hears of the last of several steps only: what is new is said as long as that takes.
        rows = self.gate_crew.rows(state)
        if rows is not None:
            self.told, self.repeats = rows, FASTEST
        if self.repeats:
            state["ground_service"]["crew"] = self.told
            self.repeats -= 1
        return state

    def instruments(self):
        parked = [dict(equipment=key, north_m=pos[0], east_m=pos[1], heading_deg=yaw)
                  for bays in self.bays.values() for key, (pos, _, yaw) in bays.items()]
        return dict(getattr(super(), "instruments", dict)(), gate_walks=self.walks, gate_carriers=parked)


class PracticeGateFlight(GateInstruments, _native.PracticeGateFlight):
    """An aircraft of the practice field (aam_practice.py) on a drawn deck."""
