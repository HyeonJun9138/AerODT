"""Pilot-directed turnaround on the decks drawn in the flight room."""

from math import atan2, degrees, hypot

from models.flight_plan import taxi_path
from models.passenger_boarding import cabin_profile, door_spec, onboard, prepare
from models.uam_energy import charge_step, energy_profile
from engine.runtime.vdt_deck import DeckFrame
from engine.simulation.skid_transport import MANUAL_SPEEDS, CarrierRouteUnavailable, SkidTransfer, carrier_bays
from engine.simulation.control.simple_flight.vdt_controller import GROUND_IDLE_S, GROUND_LOWER_S
from solutions.aam.flight_simulation.mission.flight import DroneFlight

from .vertiport_sites import metres_per_degree


def _departures(layout, gate):
    """Each way from a gate to a take-off FATO, as (route, pad)."""
    pads = [p for p in layout["fatos"] if p["role"] == "takeoff"] or layout["fatos"][:1]
    for pad in pads:
        route = taxi_path(layout, gate, pad["id"])
        if route:
            yield route, pad


def _equipped(layout):
    chargers = {item["gate"]: item["id"] for item in layout["chargers"]}
    return chargers, {p["gate"] for p in layout["boarding_points"]} & chargers.keys()


def gate_choices(port):
    """The gates of a drawn deck a flight can start from, as (gate, metres to its nearest take-off FATO), nearest first.

    The 동시 접속 비행 hands these out one pilot to a gate (together.py)."""
    layout = port["record"]["layout"]
    rows = []
    for gate in sorted(_equipped(layout)[1]):
        best = min((route["distance_m"] for route, _ in _departures(layout, gate)), default=None)
        if best is not None:
            rows.append((gate, round(best, 1)))
    return sorted(rows, key=lambda row: (row[1], row[0]))


class Stand:
    """Pick a connected, equipped gate by route length, never by assumed gate numbering.

    `gate`, when given, is the gate the flight was handed (동시 접속 비행): it leaves for its own nearest take-off FATO."""

    def __init__(self, port, origin, gate=None):
        self.port = port
        layout = self.layout = port["record"]["layout"]
        self.origin = origin
        self.scales = metres_per_degree(origin["latitude"])
        self.pad = next((p for p in layout["fatos"] if p["role"] == "takeoff"), layout["fatos"][0])
        chargers, equipped = _equipped(layout)
        if gate is None:
            routes = (taxi_path(layout, gate, self.pad["id"]) for gate in sorted(equipped))
            self.route = min(filter(None, routes), key=lambda p: p["distance_m"], default=None)
        elif gate in equipped:
            self.route, self.pad = min(_departures(layout, gate), key=lambda pair: pair[0]["distance_m"],
                                       default=(None, self.pad))
        else:
            raise ValueError("출발 게이트를 확인하세요.")
        if not self.route:
            raise ValueError("충전기와 탑승 시설이 있는 게이트의 유도로를 확인하세요.")
        self.gate = self.route["nodes"][0]
        self.charger = chargers[self.gate]
        self.outbound = self.path(self.route)
        n, e = self.local(self.outbound[0])
        n1, e1 = self.local(self.outbound[1])
        self.parked = n, e, degrees(atan2(e1 - e, n1 - n)) % 360

    def local(self, point):
        return ((point[0] - self.origin["latitude"]) * self.scales[0],
                (point[1] - self.origin["longitude"]) * self.scales[1])

    def coordinates(self, n, e):
        return self.origin["latitude"] + n / self.scales[0], self.origin["longitude"] + e / self.scales[1]

    def point(self, xy):
        return self.coordinates(self.port["north_m"] + xy[1], self.port["east_m"] + xy[0])

    def path(self, route):
        nodes = {node["id"]: node["position_m"] for node in self.layout["nodes"]}
        return [self.point(nodes[key]) for key in route["nodes"]]

    def at_pad(self, state):
        for pad in self.layout["fatos"]:
            n, e = self.local(self.point(pad["center_m"]))
            if hypot(n - state["north_m"], e - state["east_m"]) <= pad["radius_m"]:
                return pad
        return None

    def preview(self):
        n, e, heading = self.parked
        return dict(vertiport=self.port["id"], gate=self.gate, fato=self.pad["id"], charger=self.charger,
                    north_m=n, east_m=e, heading_deg=heading, distance_m=hypot(n, e))

    def walk(self, seats, asset, leaving, pose=None):
        n, e, yaw = pose or self.parked
        path = [[lon, lat, 0., None] for lat, lon in self.outbound]
        path[0][:2] = reversed(self.coordinates(n, e))
        leg = dict(path=path[::-1] if leaving else path, ground_motion=dict(times_s=[0.]), duration_s=0.)
        return prepare(self.layout, self.gate, seats, leg, door=door_spec(asset), alighting=leaving,
                       parked_heading=yaw, stand_position=path[0][:2] if pose else None)


def stands(site, home=None):
    """Each drawn deck's stand. `home` (vertiport, gate) is the gate a flight was handed (동시 접속 비행)."""
    return [Stand(port, site["origin"], home[1] if home and port["id"] == home[0] else None)
            for port in site["vertiports"] if port.get("record")]


def gate_preview(site, vertiport=None, gate=None):
    """Where a gate start stands before the flight connects: the origin deck's nearest gate, or the one given."""
    port = next((p for p in site["vertiports"] if p.get("record") and
                 (p["id"] == vertiport if vertiport else p["role"] == "origin")), None)
    if port is None:
        raise ValueError("출발 버티포트를 확인하세요.")
    stand = Stand(port, site["origin"], gate)
    return dict(stand.preview(), seats=len(cabin_profile("kp2a")["occupant_nodes"]),
                door_side=stand.walk(1, "kp2a", False)["door_side"])


def manual_preview(site):
    return gate_preview(site)


class GateProcedure:
    """Shared ground procedure. Flight control and recording stay in the flight class."""

    def _ground_time(self):
        return self.runtime.tick * self.runtime.dt

    def __init__(self, *args, service, **kwargs):
        super().__init__(*args, **kwargs)
        # A 동시 접속 flight starts from the gate the room handed it (together.py) and comes back to it.
        home = service.get("vertiport"), service.get("gate")
        if home == (None, None):
            home = None
        elif not all(isinstance(part, str) for part in home):
            raise ValueError("출발 게이트를 확인하세요.")
        self.ports = stands(self.site, home)
        self.stand = next((p for p in self.ports if p.port["id"] == home[0]), None) if home else \
            next(p for p in self.ports if p.port["role"] == "origin")
        if self.stand is None:
            raise ValueError("출발 버티포트를 확인하세요.")
        full = self.profile["id"] in ("kp2a_v04", "kp2a")
        asset = "kp2a_skid" if service.get("exterior") == "skid" else "kp2a"
        self.asset = asset
        self.count = service.get("passengers", 0)
        capacity = len(cabin_profile(asset)["occupant_nodes"]) if full else 0
        if type(self.count) is not int or not 0 <= self.count <= capacity:
            raise ValueError("탑승 인원을 확인하세요.")
        self.walks = {p.port["id"]: {key: p.walk(self.count, asset, key == "alighting")
                                    for key in ("boarding", "alighting")} for p in self.ports} if self.count else {}
        self.frame = self.runtime.deck_frame = DeckFrame(self.stand.parked, self.stand.scales)
        self.energy = energy_profile(capacity)
        self.battery_pct = self.runtime.observe().get("battery_pct", self.battery_pct)
        self.pad_id = self.stand.pad["id"]
        self.aboard = 0
        self.adjusted_walks = self.send_walk = False
        self.skid = full and asset == "kp2a_skid"
        self.carrier = None
        self.bays = {}
        if self.skid:
            for stand in self.ports:
                center = stand.port["north_m"], stand.port["east_m"]
                self.bays[stand.port["id"]] = carrier_bays(stand.port["id"], stand.layout, center)
            self._park_carrier()
        self._stage_ground("gate")

    def instruments(self):
        parked = [dict(equipment=key, north_m=pos[0], east_m=pos[1], heading_deg=yaw)
                  for bays in self.bays.values() for key, (pos, _, yaw) in bays.items()]
        return dict(getattr(super(), "instruments", dict)(), gate_walks=self.walks, gate_carriers=parked)

    def _stage_ground(self, stage, duration=0.):
        self.stage = stage
        self.started = self._ground_time()
        self.duration = duration
        self.send_walk = self.adjusted_walks and stage in ("boarding", "alighting")
        self._event("ground_procedure", stage=stage, time_s=self.started, vertiport=self.stand.port["id"],
                    gate=self.stand.gate, fato=self.pad_id, passengers=self.aboard)

    def _walk(self, stage):
        return self.walks[self.stand.port["id"]][stage]

    def _transfer(self, points, inbound, heading):
        stand = self.stand
        origin = (stand.port["north_m"], stand.port["east_m"])
        line = [stand.local(p) for p in points]
        homes = self.bays[stand.port["id"]]
        jobs = []
        for key, home in homes.items():
            try:
                jobs.append(SkidTransfer(key, line, inbound, heading, stand.layout, origin,
                                         home=home, board=bool(self.count), speeds=MANUAL_SPEEDS))
            except CarrierRouteUnavailable:
                continue
        if not jobs:
            raise CarrierRouteUnavailable("장비 출동과 복귀 유도로 연결을 확인하세요.")
        return min(jobs, key=lambda job: job.run.corridor.length_m)

    def _park_carrier(self):
        self.carrier = self._transfer(self.stand.outbound, False, self.stand.parked[2])
        self.carrier.phase = "parked"

    def _route(self, state, inbound):
        stand = self.stand
        if inbound:
            pad = stand.at_pad(state)
            route = pad and taxi_path(stand.layout, pad["id"], stand.gate)
            if not route:
                raise ValueError("FATO에 착륙한 뒤 게이트로 이동하세요.")
            points = stand.path(route)
        else:
            self.pad_id = stand.pad["id"]
            points = stand.outbound.copy()
        points[0] = stand.coordinates(state["north_m"], state["east_m"])
        return points

    def _drive(self, state, inbound):
        points = self._route(state, inbound)
        self.clear_input()
        if inbound:
            gate = next(g for g in self.stand.layout["gates"] if g["id"] == self.stand.gate)
            # Stay in the inner part of the assigned stand, clear of adjacent equipment.
            radius = min(4., gate["radius_m"] * .45)
        else:
            # Use the assigned touchdown area, not the entire FATO or its safety area.
            radius = min(self.stand.pad["radius_m"], self.stand.pad["tlof_radius_m"])
        self.frame.drive([self.stand.local(p) for p in points], state["heading_deg"],
                         MANUAL_SPEEDS.loaded_mps if self.skid else 4., dock_radius_m=radius)
        self._stage_ground("taxi_in" if inbound else "taxi_out")

    def _controls_released(self):
        axes = self.controls
        return not any((axes.forward, axes.right, axes.climb, axes.yaw))

    def _drive_guidance(self, state):
        drive = self.frame.guidance()
        # The taxiway edge can stop a moving aircraft even with the stick still held.
        drive["can_dock"] = (drive["can_dock"] and self._controls_released() and state["grounded"]
                             and self.phase == "ready" and not self.paused)
        return drive

    def action(self, action, value=None):
        if action == "takeoff":
            direct = self.stage == "taxi_out" and not self.skid
            if direct:
                if not self._drive_guidance(self.runtime.observe())["can_dock"]:
                    raise ValueError("배정된 FATO 안에서 조종 입력을 놓고 정지한 뒤 이륙하세요.")
            elif self.stage not in ("departure", "away"):
                raise ValueError("게이트 지상 절차를 마치고 FATO에서 이륙하세요.")
            # Keep the pilot in taxi control if the normal takeoff checks reject the request.
            super().action(action, value)
            if direct:
                self.frame.park()
            if direct or self.stage == "departure":
                self.runtime.depart_deck()
            self._stage_ground("air")
            return
        if action != "ground":
            return super().action(action, value)
        state = self.runtime.observe()
        if self.paused or self.phase != "ready" or not state["grounded"]:
            raise ValueError("기체가 지상에 정지한 후 진행하세요.")
        outbound = self.stage == "boarded" or self.stage == "gate" and not self.count
        inbound = self.stage in ("arrival", "departure")
        if value == "call_carrier" and self.skid and (self.stage == "gate" or inbound):
            if self.carrier.phase == "clear":
                raise ValueError("장비 복귀 후 다시 호출하세요.")
            points = self._route(state, inbound)
            self.carrier = self._transfer(points, inbound, state["heading_deg"])
            self._stage_ground("carrier", self.carrier.duration)
        elif value == "board" and self.count and self.stage in ("gate", "carrier"):
            if self.skid and (self.stage != "carrier" or self.carrier.phase != "secured"):
                raise ValueError("지상 이동장비를 호출하고 스키드 체결 후 탑승하세요.")
            self._stage_ground("boarding", self._walk("boarding")["duration_s"])
        elif value in ("taxi_out", "taxi_in") and self.skid:
            if self.stage != "carrier" or self.carrier.phase != "loaded" or self.carrier.inbound != (value == "taxi_in"):
                raise ValueError("KADA 지상 이동장비를 호출한 뒤 인양이 끝날 때까지 기다리세요.")
            self._drive(state, self.carrier.inbound)
        elif value == "taxi_out" and outbound:
            self._drive(state, False)
        elif value == "taxi_in" and inbound:
            self._drive(state, True)
        elif value == "dock" and self.stage in ("taxi_out", "taxi_in"):
            if not self._controls_released():
                raise ValueError("조종 입력을 놓고 정지한 뒤 진행하세요.")
            inbound = self.stage == "taxi_in"
            self.frame.park()
            self.clear_input()
            if inbound and self.count:
                self.walks[self.stand.port["id"]] = {
                    key: self.stand.walk(self.count, self.asset, key == "alighting", self.frame.stand)
                    for key in ("boarding", "alighting")}
                self.adjusted_walks = True
            if self.skid:
                self.carrier.unload(self.frame.stand[2], position=self.frame.stand[:2])
                self._stage_ground("carrier", self.carrier.duration)
            else:
                self._stage_ground(("unload" if self.aboard else "service") if inbound else "departure")
        elif value == "alight" and self.stage == "unload":
            self._stage_ground("alighting", self._walk("alighting")["duration_s"])
        elif value == "charge" and self.stage == "service" and self.runtime.powertrain:
            self._stage_ground("requested" if self.runtime.powertrain == "kfds" else "charging")
        elif value == "disconnect" and self.stage in ("charging", "requested", "charged"):
            self._stage_ground("service")
        elif value == "next" and self.stage == "service":
            self._stage_ground("gate")
        else:
            raise ValueError("현재 게이트 절차와 요청을 확인하세요.")

    def _advance(self, command, elapsed_s):
        # The empty carrier keeps following its own deck route even after takeoff.
        # _advance runs only when the flight clock advances, including during alighting.
        if self.carrier and self.carrier.phase == "clear" and self.stage != "carrier":
            self.carrier.advance(elapsed_s)
        if self.frame.motion == "drive":
            axes = self.controls
            self.frame.advance(elapsed_s, axes.forward + axes.climb, axes.yaw + axes.right)
        if self.stage == "charging":
            soc, _ = charge_step(self.energy, self.battery_pct, elapsed_s, target=100.)
            self.runtime.charge_on_deck(soc / 100.)
        return super()._advance(self.frame.to_native(*command), elapsed_s)

    def step(self, elapsed_s):
        state = super().step(elapsed_s)
        # The ordered socket carries the walk once, after a manual stop changes the door position.
        if self.send_walk:
            state["ground_service"]["walk"] = self._walk(self.stage)
            self.send_walk = False
        if self.paused or self.phase != "ready" or not state["grounded"]:
            return state
        now = state["time_s"]
        if self.stage == "carrier":
            before = self.carrier.phase
            self.carrier.advance(elapsed_s)
            # End the hold once the straight withdrawal has cleared the skids.
            if self.carrier.phase == "parked" or (self.carrier.phase == "clear" and
                                                  self.carrier.elapsed + 1e-9 >= self.carrier.run.dock):
                self._stage_ground(("unload" if self.aboard else "service") if self.carrier.inbound else "departure")
            elif before != self.carrier.phase:
                duration = self.carrier.run.dock if self.carrier.phase == "clear" else self.carrier.duration
                self._stage_ground("carrier", duration)
        elif self.stage == "air":
            self._stage_ground("settling", GROUND_LOWER_S + GROUND_IDLE_S)
        elif self.stage == "charging" and self.battery_pct >= 99.995:
            self._stage_ground("charged")
        elif self.duration and now >= self.started + self.duration:
            if self.stage == "settling":
                if hypot(state["north_mps"], state["east_mps"]) > .4 or abs(state["climb_mps"]) > .25:
                    return state
                self.pad_id = None
                for stand in self.ports:
                    pad = stand.at_pad(state)
                    if pad:
                        self.stand, self.pad_id = stand, pad["id"]
                        if self.skid and self.carrier.phase != "clear":
                            self._park_carrier()
                        break
                self._stage_ground("arrival" if self.pad_id else "away")
            elif self.stage == "boarding":
                self.aboard = self.count
                if self.skid:
                    self.carrier.phase = "lift"
                    self._stage_ground("carrier", self.carrier.duration)
                else:
                    self._stage_ground("boarded")
            elif self.stage == "alighting":
                self.aboard = 0
                self._stage_ground("service")
        else:
            return state
        return self.snapshot()

    def snapshot(self, state=None):
        sample = super().snapshot(state)
        elapsed = sample["time_s"] - self.started
        people = self.aboard
        if self.stage in ("boarding", "alighting"):
            people = onboard(self._walk(self.stage), elapsed, self.stage == "alighting")
        sample["ground_service"] = dict(stage=self.stage, start_s=self.started, duration_s=self.duration,
                                        vertiport=self.stand.port["id"], gate=self.stand.gate, fato=self.pad_id,
                                        charger=self.stand.charger if self.runtime.powertrain else None, passengers=self.count, on_board=people)
        if self.frame.motion == "drive":
            sample["ground_service"]["drive"] = self._drive_guidance(sample)
        if self.skid and (self.carrier.phase == "clear" or self.stage not in ("air", "away", "settling")):
            distance = self.frame.travel if self.frame.motion else 0.
            sample["ground_service"]["carrier"] = dict(
                self.carrier.sample((sample["north_m"], sample["east_m"]), sample["heading_deg"], distance),
                inbound=self.carrier.inbound)
        return sample


class PracticeDeck:
    """Project practice observations without requiring VDT sensors or a second flight state."""

    deck_frame = None

    def __init__(self, aircraft):
        self.aircraft = aircraft
        self.plant = getattr(aircraft.native, "runtime", None)
        self.powertrain = getattr(self.plant, "powertrain", None) if hasattr(self.plant, "charge_on_deck") else None
        self.base_wind = aircraft.wind_ned_mps if aircraft.live_wind else None

    def __getattr__(self, name):
        return getattr(self.aircraft, name)

    def change_wind(self, base, profile):
        self.aircraft.change_wind(self.deck_frame.to_native(*base), profile)
        self.base_wind = base

    def set_wind(self, velocity):
        self.change_wind(velocity, "steady")

    @property
    def wind_ned_mps(self):
        return self.deck_frame.to_site(*self.aircraft.wind_ned_mps)

    @property
    def local_wind_ned_mps(self):
        return self.deck_frame.to_site(*self.aircraft.local_wind_ned_mps)

    def depart_deck(self):
        self.deck_frame.release(self.aircraft.observe())
        if self.base_wind is not None:
            self.change_wind(self.base_wind, self.aircraft.wind_profile)

    def charge_on_deck(self, soc):
        self.plant.charge_on_deck(soc)

    def _locate(self, state):
        if self.deck_frame is None:
            return state
        n, e, yaw, vn, ve = self.deck_frame.pose(state)
        return dict(state, north_m=n, east_m=e, heading_deg=yaw, north_mps=vn, east_mps=ve)

    def observe(self):
        return self._locate(self.aircraft.observe())

    def step(self, *args):
        return self._locate(self.aircraft.step(*args))


class PracticeGateFlight(GateProcedure, DroneFlight):
    def __init__(self, runtime, *args, **kwargs):
        super().__init__(PracticeDeck(runtime), *args, **kwargs)

    def _ground_time(self):
        return self.runtime.observe()["time_s"]
