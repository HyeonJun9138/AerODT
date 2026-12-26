"""VehicleTwin manual flight and the gate selection API used by shared sessions."""

from foundation.native import load
from solutions.aam.flight_simulation.mission.manual_gate import (GateInstruments, Stand, gate_choices, gate_preview,
                                                                 manual_preview)
from solutions.aam.flight_simulation.mission.vdt_flight import KP2Flight


class GateFlight(GateInstruments, KP2Flight, load("mission_manual_gate").GateFlight):
    """Ground handling shared with DroneSim, with full VehicleTwin instruments in flight."""
