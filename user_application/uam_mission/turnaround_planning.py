"""Static route and ground service estimates for FM and integrated UAM scheduling.

Use the same skid split, bays and permitted access paths as the
operating day. Only geometry is evaluated, never a ScenarioEngine or pilot.
"""
from functools import lru_cache
import math

from digital_twin.model_library import aam_fleet, flight_plan, flight_schedule, passenger_boarding, scheduled_route
from digital_twin.simulation import route_clearance, skid_transport


class PlanningSurvey:
    """Survey a lane once per plan, before assigning stands or charging windows."""

    def __init__(self, records, elevation, obstacles, pilot, profile=None):
        self.records = records
        self.ports = {record["id"] for record in records}
        self.profile = profile
        self.landing_rate = pilot.get("landing_rate_mps", 1.2)
        layouts = {p["id"]: p["layout"] for p in records}

        def ground(lat, lon, fallback):
            return route_clearance.sample_height(elevation, lat, lon, fallback)

        @lru_cache(maxsize=None)
        def deck(port):
            return route_clearance.deck_height(layouts[port], ground)

        def resolve(altitude, datum, lat, lon, decks):
            return route_clearance.resolve_height(altitude, datum, lat, lon, decks, deck, ground)

        self.deck, self.resolve = deck, resolve
        self.clearance = route_clearance.RouteClearance(
            obstacles, ground, pilot.get("turn_capture_m", flight_plan.ROUTE_CAPTURE_M),
            terrain_window=getattr(elevation, "terrain_window", None))

    def blocked_pads(self, network):
        problems = {}
        for pad in network.get("fatos", ()):
            if pad["vertiport"] not in self.ports:
                continue
            deck = self.deck(pad["vertiport"])
            try:
                self.clearance.check_pad(pad["latitude"], pad["longitude"], deck,
                                         deck - pad["platform_height_m"], pad["name"])
            except ValueError as error:
                problems[pad["id"]] = str(error)
        return problems

    def protect(self, leg, network, route, origin, destination, *, plan=None, layer_m=0.):
        supplied = scheduled_route.resolve(network, route, route[0], route[-1])
        if plan is None:
            # Integrated operations already has a PSU-approved path. Keep the
            # same nodes and layer that will be exported in the schedule.
            if layer_m:
                # The ground records themselves belong to the shared air graph.
                supplied["ground"][1:-1] = [
                    dict(g, altitude_m=g["altitude_m"] + layer_m) for g in supplied["ground"][1:-1]]
            request = dict(from_vertiport=origin, to_vertiport=destination,
                           from_fato=route[0].rsplit(":", 1)[1], to_fato=route[-1].rsplit(":", 1)[1],
                           seat_capacity=4, passengers=0,
                           battery_start_pct=flight_plan.DEFAULT_BATTERY_START_PCT,
                           charge_target_pct=flight_plan.DEFAULT_CHARGE_TARGET_PCT)
            plan = flight_plan.build_plan(request, self.records, network, supplied_air_path=supplied,
                                          profile=self.profile)
        decks = (self.deck(origin) + self.deck(destination)) / 2.
        phases = route_clearance.projected_phases(
            plan, supplied, decks, self.resolve, self.clearance, self.deck, origin, destination)
        for phase in phases:
            if phase.stage not in ("takeoff", "landing"):
                continue
            height = abs(phase.points[0][2] - phase.points[-1][2])
            # RoutePilot limits lift to 2 m/s. Allow twelve seconds for
            # acceleration and capture, already included in terminal medians.
            if phase.stage == "takeoff":
                seconds = height / max(.1, min(2., phase.speed_mps)) + 12.
            else:
                rate = max(.1, min(self.landing_rate, phase.speed_mps))
                seconds = route_clearance.vertical_landing_s(height, rate)
            key = phase.stage + "_s"
            leg[key] = max(leg[key], math.ceil(seconds))
        leg["surveyed"] = True


class GroundVisits:
    def __init__(self, layouts):
        self.layouts = layouts
        self.bays = lru_cache(maxsize=None)(lambda port: skid_transport.carrier_bays(port, layouts[port]))
        self.access = lru_cache(maxsize=None)(self._access)
        self.walk = lru_cache(maxsize=None)(self._walk)
        self.fits = lru_cache(maxsize=None)(self._fits)

    def _fits(self, port, asset_id, stand=None, fato=None):
        return aam_fleet.fits(self.layouts[port], asset_id, stand, fato)

    @staticmethod
    def skid(seats, identifier, asset_id=None):
        return skid_transport.skid_variant(asset_id or flight_schedule.seat_class(seats)['asset_id'], identifier)

    @staticmethod
    def speed(speed, skid):
        return min(speed, skid_transport.CARRY_MPS) if skid else speed

    def _walk(self, port, gate, seats, inbound):
        # Do not solve a visibility graph for every pedestrian in a timetable.
        # Bound full-cabin handling by the longer of a direct walk with
        # passenger spacing and observed door/stair service (seconds).
        layout = self.layouts[port]
        room = next((b for b in layout.get('boarding_points', ()) if b['gate'] == gate), None)
        if not room:
            return 0
        centre = next(g['center_m'] for g in layout['gates'] if g['id'] == gate)
        distance = math.dist(centre, room['center_m'])
        floor = {2: (30, 30), 4: (78, 58), 6: (56, 30)}[flight_schedule.seat_class(seats)['seats']]
        return max(floor[inbound], math.ceil(distance / passenger_boarding.WALK_MPS
                   + seats * passenger_boarding.SPACING_S + passenger_boarding.ENTER_S + 4))

    def _access(self, port, nodes, inbound):
        layout = self.layouts[port]
        xy = {n['id']: tuple(reversed(n['position_m'])) for n in layout['nodes']}
        line = [xy[k] for k in nodes]

        def heading(a, b):
            return math.degrees(math.atan2(b[1]-a[1], b[0]-a[0])) % 360

        if sum(math.dist(a, b) for a, b in zip(line, line[1:])) < 2 * skid_transport.CLEAR_M:
            return None
        visits = []
        for unit, home in self.bays(port).items():
            try:
                job = skid_transport.SkidTransfer(unit, line, inbound, heading(*line[:2]), layout, home=home)
                approach = job.run.duration
                job.unload(heading(*line[-2:]))
            except skid_transport.CarrierRouteUnavailable:
                continue
            visits.append((approach, job.run.duration, unit))
        if not visits:
            return None
        # Use a common envelope so any reachable free unit can take the slot.
        # Prefer the two closest reachable bays, not a distant spare whose
        # travel would lengthen every reservation.
        visits = sorted(visits, key=lambda v: v[0] + v[1])[:2]
        coupling = skid_transport.GRIP_S + skid_transport.LIFT_S
        units = tuple(v[2] for v in sorted(visits))
        return (math.ceil(max(v[0] for v in visits) + coupling),
                math.ceil(max(v[1] for v in visits) + coupling), units)

    def service(self, port, nodes, seats, skid, inbound):
        gate = nodes[-1] if inbound else nodes[0]
        walk = self.walk(port, gate, seats, inbound)
        if not skid:
            return walk, 0, 0, ()
        access = self.access(port, tuple(nodes), inbound)
        return (walk, *access) if access else None
