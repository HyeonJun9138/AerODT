"""VehicleTwin manual flight and the gate selection API used by shared sessions."""

from solutions.aam.flight_simulation.mission.manual_gate import GateProcedure, Stand, gate_choices, gate_preview, manual_preview
from solutions.aam.flight_simulation.mission.vdt_flight import VdtFlight


class GateFlight(GateProcedure, VdtFlight):
    """Ground handling shared with DroneSim, with full VehicleTwin instruments in flight."""
