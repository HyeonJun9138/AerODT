"""VehicleTwin manual flight and the gate selection API used by shared sessions."""

from user_application.drone_mission.manual_gate import GateProcedure, Stand, gate_choices, gate_preview, manual_preview
from user_application.drone_mission.vdt_flight import VdtFlight


class GateFlight(GateProcedure, VdtFlight):
    """Ground handling shared with DroneSim, with full VehicleTwin instruments in flight."""
