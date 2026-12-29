"""The ground crew round the one aircraft of a flight by hand (display only).

The marshaller and the charging hand are those of a day of operations (ground_crew.hpp): the same walks round the rooms, the
cabinets and the aircraft, the same timelines. That keeper reads a day; here the day is one aircraft, and nothing of the day's
engine is needed. The stair hand comes with the walk of the passengers and is not told a second time.
"""
from types import SimpleNamespace

from foundation.native import load
from models.passenger_boarding import cabin_profile
from models.uam_energy import energy_profile

_native = load("ground_crew")

KEEP_S = _native.KEEP_S
SEND_S = 2.  # of flight time between two answers while somebody is out
RADIUS_M = 7.  # of the aircraft on the ground, as on a day (ScenarioEngine::GroundRadius)
SOCKET_M = 1.1
TAXI = {"taxi_out": "gate_out", "taxi_in": "gate_in"}
PLUGGED = {"charging": "charging", "charged": "complete"}


class GateCrew:
    def __init__(self, stands, asset):
        self.stands = {stand.port["id"]: stand for stand in stands}
        ports = {key: dict(layout=stand.port["record"]["layout"]) for key, stand in self.stands.items()}
        self.asset = asset
        self.energy = energy_profile(max(1, len(cabin_profile(asset).get("occupant_nodes", ()))))
        self.crew = _native.GroundCrew()
        self.plugged_s = 0.
        self.day = SimpleNamespace(aircraft={}, _vertiports=ports, _layout=lambda port: ports[port]["layout"],
                                   _deck_height=lambda port: 0., _ground_radius=lambda aircraft: RADIUS_M)
        self.last = None
        self.sent_s = self.busy_s = float("-inf")

    def _aircraft(self, state, ground):
        stage, stand = ground["stage"], self.stands[ground["vertiport"]]
        lat, lon = stand.coordinates(state["north_m"], state["east_m"])
        start, port, gate = ground["start_s"], ground["vertiport"], ground["gate"]
        speed = (state["north_mps"] ** 2 + state["east_mps"] ** 2) ** .5
        taxi = TAXI.get(stage)
        flight = dict(flight_id=f"{taxi}:{start}", origin=port, destination=port, arrival_stand=gate) if taxi else None
        return SimpleNamespace(
            aircraft_id="gate", asset_id=self.asset, phase=taxi or "parked", vertiport=port, stand=gate, airborne=False,
            longitude=lon, latitude=lat, heading=state["heading_deg"], speed_mps=speed, flight=flight,
            elapsed=state["time_s"] - start, clearance=None, instruction={}, passengers=0, route=None, unloading=None,
            energy=SimpleNamespace(parked_at=start if stage == "charging" else self.plugged_s,
                                   charge_state=PLUGGED.get(stage, "disconnected"), profile=self.energy), charger=ground["charger"])

    def _socket(self, _, aircraft):
        """Where the cable leaves its station: on the side that looks at the gate (scenario_energy.cpp, Connect)."""
        stand = self.stands[aircraft.vertiport]
        layout = stand.port["record"]["layout"]
        charger = next((c for c in layout["chargers"] if c["id"] == aircraft.charger), None)
        gate = next((g for g in layout["gates"] if g["id"] == aircraft.stand), None)
        if not charger or not gate:
            return None
        (x, y), (gx, gy) = charger["center_m"][:2], gate["center_m"][:2]
        share = charger["radius_m"] / 2 ** .5 / max(abs(gx - x), abs(gy - y), .01)
        lat, lon = stand.point((x + (gx - x) * share, y + (gy - y) * share))
        port = cabin_profile(self.asset).get("charging_port") or {}
        return dict(charger_id=charger["id"], vertiport_id=aircraft.vertiport, longitude_deg=lon, latitude_deg=lat,
                    altitude_m=SOCKET_M, port_forward_m=port.get("forward_m", 0.),
                    port_right_m=port.get("right_m", self.energy["connector_right_m"]),
                    port_height_m=port.get("height_m", self.energy["connector_height_m"]))

    def rows(self, state):
        """The crew who are out, when the display has to hear of them; None when it knows already."""
        ground, now = state["ground_service"], state["time_s"]
        stage = ground["stage"]
        moving = (state["north_mps"] ** 2 + state["east_mps"] ** 2) ** .5 > .1
        said = stage, ground["start_s"], moving and stage in TAXI
        if said == self.last and (now < self.sent_s + SEND_S or now > self.busy_s + KEEP_S):
            return None
        if stage == "charging":
            self.plugged_s = ground["start_s"]
        self.day.aircraft = {} if stage in ("air", "away") else {"gate": self._aircraft(state, ground)}
        rows = [row for row in self.crew.rows(self.day, now, cabin_profile, self._socket) if row["role"] != "stair"]
        if rows or said != self.last:
            self.busy_s = now
        self.last, self.sent_s = said, now
        return rows
