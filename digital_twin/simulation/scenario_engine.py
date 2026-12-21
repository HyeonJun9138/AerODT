"""Simulation Engine: a whole day of flights, flown as the clock reaches them.

A schedule says 947 flights will happen. This flies them. Not by working the day
out in advance and playing the answer back — that would make the holds a
foregone conclusion — but by stepping a clock and asking, at each step, what
every aircraft is doing now. A flight that has to wait finds that out the way a
real one does: it asks the service, and the answer comes back late.

What one aircraft does between two decks is already known: `flight_plan.py`
builds the taxi, the lift, the corridor and the descent, and the geometry does
not depend on which day it is flown. So a route is built once per
origin-destination-stand combination, resolved to absolute heights, and shared
by every flight that uses it. What is *not* shared is the timing, because that
is what the day is about.

The engine owns positions and phases. It does not own the sequence: who lands
next is `psu_sequencing.py`, and this asks it. It does not own the schedule
either: that is `flight_schedule.py`, and this reads it. Keeping the three apart
is what lets the interesting question — what happens to a day whose plan cannot
be flown as written — be answered by changing one of them.

Heights are resolved here, once per route, into metres above the ellipsoid, so
the display places thousands of aircraft without resolving anything itself. A
deck's height comes from the vertiport that was placed; ground-relative
waypoints come from the elevation source if there is one, and from the decks at
either end if there is not.
"""
import math
from bisect import bisect_left
import hashlib
import json
import os
import time
from collections.abc import MutableMapping
from copy import deepcopy
from functools import lru_cache
from weakref import proxy

from digital_twin.contracts.ground_operations import GroundObservation, GroundRequest
from digital_twin.model_library.ground_routes import route_geometry
from digital_twin.model_library import (flight_mode, flight_plan, flight_schedule,
                                        scheduled_route, ground_motion, terminal_paths)
from digital_twin.simulation import decision_policy, psu_sequencing, fato_assignment, arrival_allocation
from digital_twin.simulation.holding_queue import (positions as holding_positions,
    fato_positions as fato_holding_positions, relative as holding_relative)
from digital_twin.simulation.terminal_reservations import TerminalReservations
from digital_twin.simulation.skid_transport import (
    CARRY_MPS, EMPTY_RADIUS_M, CarrierRouteUnavailable, SkidTransfer, carrier_bays, skid_variant,
)
from digital_twin.model_library.uam_energy import charge_step, energy_profile
from digital_twin.simulation.uam_energy import BatteryState
from digital_twin.simulation import scenario_energy, manual_takeover
from digital_twin.simulation import rotation_parking, route_clearance
# Mission Model: the phases of a flight and the route they make up. Re-exported
# here because the engine and its callers have always named them from this module.
from digital_twin.simulation.mission_phases import Phase, Route, QUEUE_ENTRY_NEAR_M, _bearing  # noqa: F401
from digital_twin.simulation.route_clearance import RouteClearance, ROOF_MARGIN_M, TRACKING_MARGIN_M

SCHEMA_VERSION = 1


@lru_cache(maxsize=8192)
def _holding_corridor_blocked(point, first, second, horizontal, vertical, width):
    """Static candidate/corridor geometry, never a queue or traffic decision.

    Callers resolve terrain heights and read policy before supplying these
    immutable values. Changed heights, waypoints, ranks and widths get new
    keys; live reservations and aircraft observations are not retained.
    """
    a, b = holding_relative(point, first), holding_relative(point, second)
    if min(a[2], b[2])-vertical <= 0 <= max(a[2], b[2])+vertical:
        return terminal_paths.segment_distance((0., 0.), (0., 0.), a[:2], b[:2]) < max(horizontal, width/2+30.)
    return False

@lru_cache(maxsize=1024)
def _holding_segment(points, pad, radius):
    """The planned descent segment closest to the pad's holding ring."""
    return min(range(len(points) - 1), default=0, key=lambda i: abs(
        flight_plan.haversine_m(tuple((a + b) / 2 for a, b in zip(points[i], points[i + 1])), pad) - radius))


@lru_cache(maxsize=512)
def _surveyed_corridor_blocked(point, edges, horizontal):
    # Surveyed holds protect the entire vertical column at every departure
    # corridor. Only its horizontal endpoints and width affect this test.
    p = (*point, 0.)
    return any(_holding_corridor_blocked(p, (lat, lon, 0.), (end_lat, end_lon, 0.),
                                         horizontal, math.inf, width)
               for lat, lon, end_lat, end_lon, width in edges)


# How often the world is stepped. Fine enough that a 45 m/s cruise moves under
# ten metres between steps, coarse enough that a whole day is cheap.
STEP_SECONDS = 0.2
# Positions are only recomputed for aircraft that are doing something. A parked
# one keeps the position it was parked at. There is no "finished" phase: an
# aircraft that has flown its last flight of the day is standing on a deck, the
# same as one whose next flight is an hour away, and a deck that empties itself
# as the day ends would be the model showing through rather than the day.
PHASE_PARKED = "parked"
# The airborne phases a flight passes through, in order. `hold_*` are inserted
# at runtime when the service says to wait; the rest come from the plan.
HOLD_EXIT, HOLD, HOLD_RETURN = "hold_exit", "hold", "hold_return"
HOLD_PHASES = (HOLD_EXIT, HOLD, HOLD_RETURN)
GROUND_PHASES = ("gate_out", "gate_in", "charge", PHASE_PARKED)
# The phases a forecast of where an aircraft is going is served for: the
# climb-out to the end of the cruise. On the ground and on the vertical off
# the pad there is nothing to forecast - the aircraft is taxiing a painted
# line or climbing straight up. From the approach down there is plenty of
# motion, but it is an arrival the service is sequencing (a holding bay, a pad
# slot, the descent onto it), and a model continuing the present state does
# not describe that arrival, so none is produced. The display draws the same
# rule (trajectory_layer.js, prediction_data.js) and so does not ask for one.
FORECAST_PHASES = ("climb", "cruise")
# Where a holding aircraft goes: a ring around the deck it is waiting for, far
# enough out to be clear of the corridor, with a floor under the lowest tier.
HOLD_RADIUS_M = 600.0
# How near the deck a hold may be set up. Avoid a long trip for a short
# wait: choose the closest available point within the configured region.
# The pattern is drawn to fit the wait and this is
# the floor it stops shrinking at, far enough to still be out of the corridor.
HOLD_MIN_RADIUS_M = 400.0
# Whatever the wait, an aircraft that leaves the corridor stops for at least
# this long. A transition to multirotor and straight back is not a hold.
HOLD_MIN_STATION_S = 10.0
HOLD_TIER_M = 120.0
HOLD_BASE_M = 300.0
HOLD_TIERS = 6
HOLD_SLOTS = 12
# A corridor bearing this close to a candidate holding bearing is too close: the
# aircraft would be sitting in the way of the traffic it is waiting behind.
CORRIDOR_CLEARANCE_DEG = 35.0
# The speed a multirotor moves at once it has transitioned back out of cruise.
HOLD_SPEED_MPS = 15.0
# Routes are built lazily and kept. One is a handful of points, so a day that
# uses a thousand of them costs a few megabytes; the cap is here so a stranger
# file cannot grow without bound, not to save memory on this one.
ROUTE_CACHE = 4096

# The track an aircraft has flown, kept so it can be drawn when somebody asks
# for it. One flight's worth: it is cleared when the next one starts, because
# what the panel is asked for is the path of the flight being watched. A point
# is kept when the aircraft has moved far enough or enough time has passed, so a
# hold does not fill the buffer with the same position.
TRAIL_POINTS = 900
TRAIL_STEP_M = 40.0
TRAIL_STEP_S = 4.0
# How long people take to get off after the aircraft is on its stand. The plan
# carries the walk itself; this is the floor for a flight whose plan could not
# build one, so an arrival is never instantaneous.
ALIGHTING_MIN_S = 8.0

EARTH_RADIUS_M = 6371000.0

# The departure dispatch pass asks the same questions many times while nothing
# that answers them moves; `_dispatch_memo_open` keeps those answers for one
# pass. With AERODT_DISPATCH_MEMO_CHECK=1 every kept answer is also worked out
# the original way and must be identical, so a run proves the memos change
# nothing. Read once, when the module is loaded.
DISPATCH_MEMO_CHECK = os.environ.get('AERODT_DISPATCH_MEMO_CHECK') == '1'
# A method a test or host replaced on the engine switches every pass memo off.
_DISPATCH_MEMO_METHODS = (
    '_maybe_depart', '_ready_departure', '_prepare_departure', '_parking_admission_facts',
    '_select_fatos', '_departure_options', '_departure_ground_proposals', '_local_departure_proposals',
    '_selected_ground_blockers', '_departure_observations', '_ground_observations', '_ground_radius',
    '_meter_arrival_entry', '_preview_arrival_entry', '_remaining_native', '_compute_remaining_native',
    '_departure_blockers', '_departure_arrival_window', '_resource_departure_blockers', '_active_pad_items',
    '_queue_return_clear', '_queue_transfer_clear', '_queue_observations', '_queue_candidates',
    '_queue_anchor', '_arrival_queue_rank', '_build_waiting_route', '_commit_waiting_route',
    '_commit_departure', '_defer_departure', '_layout', '_same_fato', '_ground_height', '_ground_xy',
    '_native_leg_seconds', 'route')


def _memo_same(first, second):
    """Type-strict deep equality, dict key order included."""
    if type(first) is not type(second):
        return False
    if type(first) is dict:
        return (list(first) == list(second)
                and all(_memo_same(first[key], second[key]) for key in first))
    if type(first) in (list, tuple):
        return len(first) == len(second) and all(map(_memo_same, first, second))
    if type(first) is float and first != first:
        return second != second
    return first is second or first == second


def _memo_check(kind, kept, fresh):
    if not _memo_same(kept, fresh):
        raise AssertionError(f'dispatch memo {kind} differs from the original answer: {kept!r} != {fresh!r}')


class _ActivePadView(MutableMapping):
    """Compatibility view over operator-reported FATO occupancy."""

    def __init__(self, engine):
        self.engine = engine

    def __getitem__(self, key):
        owner = self.engine._active_pad_owner(key)
        if owner is None:
            raise KeyError(key)
        return owner

    def __iter__(self):
        return iter(dict(self.engine._active_pad_items()))

    def __len__(self):
        return len(self.engine._active_pad_items())

    def __setitem__(self, key, value):
        self.engine._observe_pad_occupied(key, value, self.engine.time_s)

    def __delitem__(self, key):
        if not self.engine._release_pad_observation(key, now_s=self.engine.time_s):
            raise KeyError(key)


def _offset(point, bearing_deg, distance_m):
    """The (lat, lon) `distance_m` from `point` along `bearing_deg`."""
    angular = distance_m / EARTH_RADIUS_M
    bearing = math.radians(bearing_deg)
    lat1, lon1 = math.radians(point[0]), math.radians(point[1])
    lat2 = math.asin(math.sin(lat1) * math.cos(angular) + math.cos(lat1) * math.sin(angular) * math.cos(bearing))
    lon2 = lon1 + math.atan2(math.sin(bearing) * math.sin(angular) * math.cos(lat1),
                             math.cos(angular) - math.sin(lat1) * math.sin(lat2))
    return (math.degrees(lat2), (math.degrees(lon2) + 540.0) % 360.0 - 180.0)


def _angle_between(a, b):
    return abs((a - b + 180.0) % 360.0 - 180.0)


class _NativeSlot:
    """An aircraft's place in a pool task that has not been submitted yet."""
    __slots__ = ('_answer',)

    def __init__(self):
        self._answer = None

    def bind(self, answer):
        self._answer = answer

    def done(self):
        return self._answer is not None and self._answer.done()

    def result(self, timeout=None):
        if self._answer is None:
            raise RuntimeError('native step was never submitted')
        return self._answer.result(timeout)


class Aircraft:
    """One airframe through the day: where it is and what it is doing."""

    __slots__ = ("aircraft_id", "seats", "seat_class", "asset_id", "type_id", "label",
                 "vertiport", "stand", "latitude", "longitude", "altitude", "heading",
                 "phase", "flight", "route", "index", "elapsed", "ready_s", "flights",
                 "next_flight", "clearance", "hold", "hold_seconds", "completed", "cancelled",
                 "energy", "passengers", "speed_mps", "climb_mps", "placed_altitude",
                 "hold_slot", "telemetry", "pilot_active", "external",
                 "failed", "trail", "trail_flight", "unloading", "departed_s", "instruction", "ground",
                 "gate_revision")

    def __init__(self, record):
        cabin = flight_schedule.seat_class(record["seats"])
        self.telemetry, self.pilot_active, self.failed = {}, False, False
        # Set while a person is flying this airframe instead of the model. See
        # `manual_takeover`: position comes from them, clearances are asked for.
        self.external = None
        self.instruction = {}
        self.ground, self.gate_revision = None, 0
        # Where it has been on the flight it is flying, and the people still
        # getting off the one it just finished.
        self.trail, self.trail_flight, self.unloading, self.departed_s = [], None, None, None
        self.aircraft_id = record["aircraft_id"]
        self.seats, self.seat_class = record["seats"], cabin["seats"]
        self.asset_id, self.type_id, self.label = record.get("asset_id") or cabin["asset_id"], record["type_id"], cabin["label"]
        self.vertiport, self.stand = record["home"], record["stand"]
        self.latitude = self.longitude = self.altitude = 0.0
        self.heading, self.speed_mps = None, 0.0
        # How fast it is going up or down, and the height it was last placed at.
        # Without this an extrapolation of the aircraft is level by construction:
        # a climb or a descent is in the path the engine walks, not in anything
        # the aircraft carries, so nothing downstream can see one coming.
        self.climb_mps = 0.0
        self.placed_altitude = None
        self.phase, self.flight, self.route = PHASE_PARKED, None, None
        self.index, self.elapsed, self.ready_s = 0, 0.0, 0.0
        self.flights, self.next_flight = list(record["flights"]), 0
        self.clearance, self.hold, self.hold_seconds = None, None, 0.0
        self.hold_slot = None
        self.completed, self.cancelled = 0, 0
        self.energy, self.passengers = BatteryState(energy_profile(self.seats)), 0

    @property
    def battery_pct(self):
        return self.energy.soc_pct

    @battery_pct.setter
    def battery_pct(self, value):
        self.energy.soc_pct = max(0.0, min(100.0, float(value)))

    @property
    def airborne(self):
        return self.phase not in GROUND_PHASES

    @property
    def finished(self):
        """Every flight this airframe had for the day has been flown."""
        return self.next_flight >= len(self.flights) and self.flight is None

    def place(self, latitude, longitude, altitude, heading=None, step=None):
        # A step says how long it took to get here, which is what turns two
        # heights into a rate. A placement with no step -- a reset, a stand --
        # is not motion and leaves the rate alone.
        if step and step > 0 and self.placed_altitude is not None:
            self.climb_mps = (altitude - self.placed_altitude) / step
        self.latitude, self.longitude, self.altitude = latitude, longitude, altitude
        self.placed_altitude = altitude
        if heading is not None:
            self.heading = heading

    def remember(self, now):
        """Keep this position on the track of the flight being flown.

        A point earns its place by distance or by time, so a hold adds a handful
        of points rather than one per step, and a cruise keeps enough of them to
        draw a line. The oldest go first if a flight somehow outruns the buffer.
        """
        if self.flight is None:
            return
        trail = self.trail
        if trail:
            last = trail[-1]
            moved = flight_plan.haversine_m((last[1], last[2]), (self.latitude, self.longitude))
            if moved < TRAIL_STEP_M and (now - last[0]) < TRAIL_STEP_S:
                return
        trail.append((round(float(now), 1), self.latitude, self.longitude, self.altitude))
        if len(trail) > TRAIL_POINTS:
            del trail[:len(trail) - TRAIL_POINTS]


def _arrival_ahead(clearance, clearances, vertiport, fato):
    """Return whether an earlier active approach still owns this FATO.

    A clearance transferred to the PSU waiting queue no longer occupies the
    final approach. Keeping its old ``approach_started_s`` in the order can
    make a later aircraft on short final wait for the queued aircraft while
    that queued aircraft cannot move because short final blocks its transfer.
    The ordering claim becomes active again after the queue releases it on
    physical rejoin.
    """
    own_key = (
        clearance.approach_started_s if clearance.approach_started_s is not None else float('inf'),
        clearance.requested_s,
        clearance.flight_id,
    )
    return any(
        other.kind == psu_sequencing.ARRIVAL
        and other is not clearance
        and other.vertiport == vertiport
        and other.fato == fato
        and other.released_s is None
        and other.approach_started_s is not None
        and not getattr(other, 'holding_assignment', None)
        and (other.approach_started_s, other.requested_s, other.flight_id) < own_key
        for other in clearances
    )


class ScenarioEngine:
    """The day, and the clock that walks through it.

    `vertiports` and `network` are what the twin has placed; `elevation` answers
    metres above the ellipsoid under a point when the workspace has a terrain
    package, and is optional. Nothing here reads a file or a socket.
    """
    # Answers kept for one departure dispatch pass; None outside it.
    _dispatch_memo = None

    def __init__(self, schedule, *, vertiports, network, elevation=None, sequencer=None, pilots=None, policy=None,
                 provisional_names=(), profile=None, ground_control=None, on_prepare=None,
                 vertiport_operators=None, initial_soc=None, obstacles=None):
        self.pilots = pilots
        self.ground_control = ground_control
        # How fast every flight of the day is flown, as the pilot set it. Read
        # once when the day is set out, so a day does not change speed halfway.
        self._profile = profile() if callable(profile) else profile
        self._initial_soc = dict(initial_soc or {})
        self._vertiports = {record["id"]: record for record in vertiports if record.get("id")}
        self._network = network
        if vertiport_operators is not None and network and network.get('links'):
            rotation_parking.require_parking(schedule, self._vertiports.values())
        self.schedule = schedule
        self._provisional_names = tuple(provisional_names)
        self._elevation = elevation
        self.obstacles = obstacles
        # What the operator has moved on the decision charts, or the values the
        # code was written with. Read once here so a day plays with one set of
        # rules from start to finish; changing them mid-day would make the
        # first half and the second half two different rehearsals.
        self.policy = decision_policy.validate(policy)
        # These two helpers belong to the day. Holding bound methods here
        # would retain all aircraft and routes until a full cyclic GC pass.
        owner = proxy(self)
        def ground_height(latitude, longitude, fallback):
            return owner._ground_height(latitude, longitude, fallback)

        self._route_clearance = (RouteClearance(obstacles, ground_height,
                                                self.policy['pilot']['turn_capture_m'],
                                                terrain_window=getattr(elevation, 'terrain_window', None))
                                 if obstacles is not None else None)
        self._policy_id = hashlib.sha256(json.dumps(self.policy, sort_keys=True).encode()).hexdigest()[:16]
        self.vertiport_operators = vertiport_operators
        self.psu = sequencer or psu_sequencing.PsuSequencer(
            stands=lambda port: owner._stands_of(port), tuning=psu_sequencing.Tuning(**self.policy["psu"]))
        if self.vertiport_operators is not None:
            self.psu.attach_vertiports(self.vertiport_operators, now_s=float(schedule["window"]["start_s"]))
        self._deck_heights = {}
        self._routes = {}
        self._ground_observation_cache = None
        self._dispatch_ground = None
        self._route_order = []
        self._corridors = self._corridor_bearings()
        self._holds = {}
        self._carrier_bays = {}
        self._supplied_routes = {}
        for flight in schedule["flights"]:
            if flight.get("route_path") is not None and not flight.get("route_error"):
                try:
                    key = tuple(flight["route_path"])
                    if key not in self._supplied_routes:
                        self._supplied_routes[key] = scheduled_route.resolve(self._network, key,
                            f"fato:{flight['origin']}:{flight['departure_fato']}",
                            f"fato:{flight['destination']}:{flight['arrival_fato']}", provisional_names)
                except ValueError as error:
                    flight["route_error"] = f"{flight['flight_id']}: {error}"
                    schedule["problems"].append(flight["route_error"])
                    schedule["problem_count"] += 1
                if tuple(flight.get("route_path") or ()) in self._supplied_routes:
                    flight["provisional_waypoints"] = self._supplied_routes[tuple(flight["route_path"])].get("provisional_waypoints", [])
        self.flights = {flight["flight_id"]: flight for flight in schedule["flights"]}
        self.aircraft = {record["aircraft_id"]: Aircraft(record) for record in schedule["aircraft"]}
        self.time_s = float(schedule["window"]["start_s"])
        self.opens_s = float(schedule["window"]["start_s"])
        self.closes_s = float(schedule["window"]["end_s"])
        self.events = []
        self.diagnostics = []
        self.problems = []
        self.direct_flights = 0
        self.started = False
        self.reset()
        self._warm_entry_estimates(on_prepare)

    @property
    def _active_pads(self):
        return _ActivePadView(self)

    # ---- setting the day out ----------------------------------------------
    def reset(self):
        """Put every aircraft back on the stand it starts the day on."""
        self.close()
        self.initial_state = flight_schedule.initial_state(
            self.schedule, {key: self._stands_of(key) for key in self._vertiports})
        placements = {item["aircraft_id"]: item for item in self.initial_state["placements"]}
        if self.vertiport_operators is not None:
            # Reset rewinds scenario time.  Drop the PSU's old-day cache before
            # operators publish the new opening observation; otherwise the new
            # report is correctly dated in the past relative to the old clock
            # and would be rejected as stale.
            self.psu.resource_monitor.clear()
            self.vertiport_operators.reset_observations(self.opens_s)
        self.psu.reset()
        if self.ground_control:
            self.ground_control.reset()
            self._configure_ground_routes()
        self.time_s = self.opens_s
        self.events, self.diagnostics, self.problems = [], [], []
        self.direct_flights = 0
        self._holds = {}
        self._carrier_bays.clear()
        self._entry_forecasts = {}
        self._arrival_reviews = {}
        self._pilot_energy_reports = {}
        self._legacy_active_pads = {}
        self._terminal = TerminalReservations(self.policy['psu']['terminal_horizontal_m'],
                                               self.policy['psu']['terminal_vertical_m'],
                                               self.policy['psu'].get('terminal_separation', True),
                                               assume_mixed_separated=self.policy['psu'].get('assume_mixed_separated', True),
                                               assume_distinct_fatos_separated=self.policy['psu'].get('assume_distinct_fatos_separated', True))
        self._assignment_options, self._assigned_plans, self._decision_states = {}, {}, {}
        # (flight, stand) -> the review stamp its options were made under.
        self._assignment_stamps = {}
        self._ground_proposal_states = {}
        self._event_sequence = self._diagnostic_sequence = 0
        self.started = False
        for record in self.schedule["aircraft"]:
            aircraft = self.aircraft[record["aircraft_id"]]
            aircraft.telemetry, aircraft.pilot_active, aircraft.failed = {}, False, False
            aircraft.ground, aircraft.gate_revision, aircraft.instruction = None, 0, {}
            aircraft.external = None
            aircraft.phase, aircraft.flight, aircraft.route = PHASE_PARKED, None, None
            aircraft.index, aircraft.elapsed = 0, 0.0
            aircraft.next_flight, aircraft.completed, aircraft.cancelled = 0, 0, 0
            aircraft.clearance, aircraft.hold, aircraft.hold_seconds = None, None, 0.0
            aircraft.hold_slot = None
            aircraft.ready_s = self.opens_s
            aircraft.energy, aircraft.passengers = BatteryState(
                energy_profile(aircraft.seats), self._initial_soc.get(aircraft.aircraft_id, 100.0)), 0
            if (aircraft.aircraft_id in self._initial_soc
                    and aircraft.energy.soc_pct < aircraft.energy.profile['charge_target_pct']):
                aircraft.energy.parked_at = self.opens_s
                aircraft.energy.charge_state = 'connecting'
            aircraft.trail, aircraft.trail_flight = [], None
            aircraft.unloading, aircraft.departed_s = None, None
            assignment = placements[aircraft.aircraft_id]
            aircraft.vertiport, aircraft.stand = assignment["vertiport_id"], assignment["stand_id"]
            spot = self._stand_place(aircraft.vertiport, aircraft.stand)
            aircraft.place(spot[0], spot[1], spot[2], spot[3])
            aircraft.speed_mps = aircraft.climb_mps = 0.0
            self.psu.take_stand(aircraft.vertiport, aircraft.stand, aircraft.aircraft_id)
        self._terminal_visits = rotation_parking.terminal_visits(
            self.aircraft, self.flights, {p: len(self._stands_of(p)) for p in self._vertiports})
        return self

    def close(self):
        if self.pilots:
            self.pilots.close()

    def _layout(self, vertiport_id):
        return (self._vertiports.get(vertiport_id) or {}).get("layout") or {}

    def _stands_of(self, vertiport_id):
        return [gate["id"] for gate in self._layout(vertiport_id).get("gates") or ()]

    # The simulation supplies observations; the facility operator owns the
    # resource projection and reports it; PSU decisions read the report.  The
    # legacy table exists only for callers that have not composed operators.
    def _active_pad_items(self):
        if self.psu.resource_monitor is not None:
            return tuple(self.psu.fato_occupants(self.time_s).items())
        return tuple(self._legacy_active_pads.items())

    def _active_pad_owner(self, pad):
        if self.psu.resource_monitor is not None:
            resource = self.psu.resource_monitor.resource(pad[0], "fato", pad[1], self.time_s)
            return resource.occupant_id if resource else None
        return self._legacy_active_pads.get(pad)

    def _observe_pad_occupied(self, pad, flight_id, now_s):
        if self.vertiport_operators is not None:
            self.vertiport_operators.observe_occupancy(
                pad[0], "fato", pad[1], flight_id, now_s=now_s)
        else:
            self._legacy_active_pads[pad] = flight_id

    def _commit_final_arrival(self, aircraft, pad, now):
        """Finalize one checked arrival without taking another aircraft's FATO."""
        flight = aircraft.flight
        clearance = aircraft.clearance
        if (flight is None or clearance is None or clearance.released_s is not None
                or self.psu.clearance(flight['flight_id'], psu_sequencing.ARRIVAL) is not clearance):
            return False
        if any(port == pad[0] and owner != flight['flight_id']
               and self._same_fato(port, pad[1], occupied)
               for (port, occupied), owner in self._active_pad_items()):
            return False
        if not self.psu.fato_usable(*pad, flight['flight_id'], now_s=now):
            return False
        first = clearance.final_authorized_s is None
        if not self.psu.commit_final_arrival(flight['flight_id'], now):
            return False
        if self._active_pad_owner(pad) != flight['flight_id']:
            self._observe_pad_occupied(pad, flight['flight_id'], now)
        if first:
            self._record(now, 'final_arrival_authorized', flight,
                         vertiport=pad[0], fato=pad[1])
        return True

    def _release_pad_observation(self, pad, flight_id=None, now_s=None):
        owner = self._active_pad_owner(pad)
        if owner is None or flight_id is not None and owner != flight_id:
            return False
        if self.vertiport_operators is not None:
            self.vertiport_operators.observe_occupancy(
                pad[0], "fato", pad[1], None, now_s=self.time_s if now_s is None else now_s)
        else:
            self._legacy_active_pads.pop(pad, None)
        return True

    def _release_pads_by_owner(self, flight_id, now_s):
        for pad, owner in self._active_pad_items():
            if owner == flight_id:
                self._release_pad_observation(pad, flight_id, now_s)

    def _configure_ground_routes(self):
        if hasattr(self.ground_control, 'configure_vertiport'):
            for port in self._vertiports:
                self.ground_control.configure_vertiport(port, self._layout(port), alternatives=2)
            return
        if not hasattr(self.ground_control,'configure_routes'): return
        for port in self._vertiports:
            layout=self._layout(port)
            endpoints=self._stands_of(port)+[p['id'] for p in layout.get('fatos',())]
            paths=[]
            for i,first in enumerate(endpoints):
                for second in endpoints[i+1:]:
                    taxi=flight_plan.taxi_path(layout,first,second)
                    if taxi and len(taxi['points'])>1:
                        points,_,_,_=ground_motion.prepare(taxi['points'],4,0)
                        paths.append(tuple(self._ground_xy(port,p) for p in points))
            self.ground_control.configure_routes(port,paths)

    def _local_departure_proposals(self, flight):
        """Ask the origin for taxi alternatives and their current blockers."""
        if not self.ground_control or not hasattr(self.ground_control, 'propose_routes'):
            return ()
        port = flight['origin']
        arguments = dict(
            aircraft_id=flight.get('aircraft_id'), observations=self._departure_observations(),
            radius_m=self._ground_radius(self.aircraft[flight['aircraft_id']]), limit=2)
        # One answer per stand, pad and aircraft while the pass observation
        # stands (a commit renews it and empties the table).
        memo = self._dispatch_memo
        kept = memo['proposals'] if memo is not None else None
        if kept is not None:
            key = (port, flight['departure_stand'], flight['departure_fato'], arguments['aircraft_id'],
                   arguments['radius_m'], arguments['limit'])
            found = kept.get(key)
            if found is not None and found[0] is arguments['observations']:
                if memo['check']:
                    _memo_check('ground proposals', found[1], self.ground_control.propose_routes(
                        port, flight['departure_stand'], flight['departure_fato'], **arguments))
                return found[1]
        try:
            proposals = self.ground_control.propose_routes(
                port, flight['departure_stand'], flight['departure_fato'], **arguments)
        except KeyError:
            # Some embedded/test hosts inject a facility controller after the
            # day was constructed. Configuration still asks that controller to
            # own the graph calculation; Simulation does not search it itself.
            self.ground_control.configure_vertiport(port, self._layout(port), alternatives=2)
            if kept is not None:
                kept.clear()  # A new graph is a new set of paths.
            proposals = self.ground_control.propose_routes(
                port, flight['departure_stand'], flight['departure_fato'], **arguments)
        if kept is not None:
            kept[key] = (arguments['observations'], proposals)
        return proposals

    def _departure_ground_proposals(self, flight):
        """Project vertiport-authored local taxi paths into executable points."""
        proposals = self._local_departure_proposals(flight)
        if not proposals:
            return ()
        frame = self._layout(flight['origin']).get('frame') or {}
        result = []
        for proposal in proposals:
            points = [flight_plan._local_to_global(frame, east, north)
                      for north, east in proposal.path_m]
            result.append({
                'route_id': proposal.route_id,
                'rank': proposal.rank,
                'nodes': list(proposal.node_ids),
                'points': points,
                'distance_m': proposal.distance_m,
                'clear_distance_m': proposal.clear_distance_m,
                'blocked_by': list(proposal.blocked_by),
            })
        return tuple(result)

    def _selected_ground_blockers(self, flight, route_id):
        """Return current blockers, or None if the selected route disappeared."""
        plans = self._departure_ground_proposals
        if getattr(plans, '__func__', None) is not ScenarioEngine._departure_ground_proposals:
            # An embedded engine may provide its own executable proposals.
            return next((p.get('blocked_by') or () for p in plans(flight)
                         if p['route_id'] == route_id), None)
        return next((p.blocked_by for p in self._local_departure_proposals(flight)
                     if p.route_id == route_id), None)

    def _arrival_ground_proposals(self, aircraft, stand, observations=None):
        """Ask the destination vertiport for FATO-to-GATE alternatives.

        The facility owns graph search and live blocker annotation.  Simulation
        only projects the returned local geometry into the runtime frame.
        """
        if not self.ground_control or not hasattr(self.ground_control, 'propose_routes'):
            return ()
        flight, clearance = aircraft.flight, aircraft.clearance
        if not flight or not clearance:
            return ()
        port, fato = flight['destination'], clearance.fato
        arguments = dict(
            aircraft_id=aircraft.aircraft_id,
            observations=tuple(self._ground_observations()) if observations is None else observations,
            radius_m=self._ground_radius(aircraft), limit=2)
        try:
            proposals = self.ground_control.propose_routes(port, fato, stand, **arguments)
        except KeyError:
            self.ground_control.configure_vertiport(port, self._layout(port), alternatives=2)
            proposals = self.ground_control.propose_routes(port, fato, stand, **arguments)
        frame = self._layout(port).get('frame') or {}
        return tuple({
            'route_id': proposal.route_id, 'rank': proposal.rank,
            'nodes': list(proposal.node_ids),
            'points': [flight_plan._local_to_global(frame, east, north)
                       for north, east in proposal.path_m],
            'distance_m': proposal.distance_m,
            'clear_distance_m': proposal.clear_distance_m,
            'blocked_by': list(proposal.blocked_by),
        } for proposal in proposals)

    def _deck_height(self, vertiport_id):
        if vertiport_id in self._deck_heights:
            return self._deck_heights[vertiport_id]
        height = route_clearance.deck_height(self._layout(vertiport_id), self._ground_height)
        self._deck_heights[vertiport_id] = height
        return height

    def _stand_place(self, vertiport_id, stand_id):
        """Authored gate centre; layout coordinates are already heading-rotated."""
        layout = self._layout(vertiport_id)
        frame = layout.get("frame") or {}
        gate = next((item for item in layout.get("gates", ()) if item.get("id") == stand_id), None)
        if gate is None:
            raise ValueError(f"{vertiport_id}: Gate {stand_id}가 실제 레이아웃에 없습니다")
        latitude, longitude = flight_plan._local_to_global(frame, *gate["center_m"])
        heading = float(frame.get("heading_deg") or 0.0)
        fato = flight_plan._fato_for(layout, "takeoff")
        taxi = flight_plan.taxi_path(layout, stand_id, fato) if fato else None
        if taxi and len(taxi["points"]) > 1:
            heading = _bearing(taxi["points"][0], taxi["points"][1])
        return latitude, longitude, self._deck_height(vertiport_id), heading

    @staticmethod
    def _same_fato(vertiport_id, first, second):
        """Physical occupancy closes only the named FATO.

        Separate FATOs are separate resources regardless of centre distance.
        Conflicting taxi, departure and approach geometry is still handled by
        the ground and terminal route checks; it is not inferred from a radius
        around an otherwise independent pad.
        """
        return first == second

    def _pending_departure_ids(self, vertiport_id, now_s):
        """Observed or scheduled departures inside PSU's protection horizon."""
        horizon = float(self.policy['psu'].get('departure_reserve_lookahead_s', 300.))
        deadline = float(now_s) + horizon
        pending = set()
        for clearance in self.psu.clearances(kind=psu_sequencing.DEPARTURE, active_only=True):
            if clearance.vertiport == vertiport_id:
                pending.add(clearance.flight_id)
        for aircraft in self.aircraft.values():
            active = aircraft.flight
            if active and active.get('origin') == vertiport_id:
                clearance = self.psu.clearance(active['flight_id'], psu_sequencing.DEPARTURE)
                if (clearance is not None and clearance.released_s is None) or (
                        clearance is None and aircraft.phase in ('gate_out','takeoff')):
                    pending.add(active['flight_id'])
            if aircraft.next_flight >= len(aircraft.flights):
                continue
            planned = self.flights.get(aircraft.flights[aircraft.next_flight])
            booked = self._entry_forecasts.get(planned['flight_id']) if planned else None
            if (planned and planned.get('origin') == vertiport_id
                    and not aircraft.failed and not aircraft.finished
                    and aircraft.phase == 'parked' and aircraft.vertiport == vertiport_id
                    and self._energy_ready(aircraft, planned, horizon)
                    and max(float(planned.get('off_block_s') or 0.), float(aircraft.ready_s or 0.),
                            float(booked['departure_s']) if booked else 0.) <= deadline):
                pending.add(planned['flight_id'])
        return tuple(sorted(pending))

    def _arrival_departure_capacity(self, vertiport_id, fato_id, flight_id, now_s):
        """Give PSU the facts needed to preserve usable takeoff positions.

        Layout geometry and reported facility state are observations.  PSU's
        ``protect_departure_capacity`` method decides whether one more landing
        may consume them.  Final approaches already committed and aircraft
        actually on a FATO are included, so simultaneous landing decisions cannot
        each assume the same departure capacity remains.
        """
        layout = self._layout(vertiport_id)
        pads = tuple(layout.get('fatos') or ())
        # Capacity sharing applies only to dual-use pads. Dedicated departure
        # and arrival roles are never reallocated by this quota.
        takeoff = tuple(pad['id'] for pad in pads if pad.get('role') == 'both')
        if fato_id not in takeoff:
            return self.psu.protect_departure_capacity(takeoff_fatos=())
        dedicated = tuple(pad['id'] for pad in pads if pad.get('role') == 'takeoff')
        pending = self._pending_departure_ids(vertiport_id, now_s)
        if not takeoff or not pending or not self.policy['psu'].get('protect_departure_capacity', True):
            return self.psu.protect_departure_capacity(
                takeoff_fatos=takeoff, dedicated_takeoff_fatos=dedicated,
                pending_departures=pending,
                reserve_ratio=self.policy['psu'].get('departure_fato_reserve_ratio', .5),
                enabled=self.policy['psu'].get('protect_departure_capacity', True))

        own = self.psu.clearance(flight_id, psu_sequencing.ARRIVAL)
        committed_self = bool(own and own.final_authorized_s is not None)
        unavailable = set()
        current_landing_pads = set()
        if self.psu.resource_monitor is not None:
            for pad in takeoff:
                resource = self.psu.resource_monitor.resource(vertiport_id, 'fato', pad, now_s)
                if resource is None or not resource.usable:
                    unavailable.add(pad)
        for clearance in self.psu.clearances(kind=psu_sequencing.ARRIVAL, active_only=True):
            if (clearance.vertiport == vertiport_id
                    and (clearance.final_authorized_s is not None or clearance.used_s is not None)):
                current_landing_pads.add(clearance.fato)
        for (port, pad), owner in self._active_pad_items():
            if port != vertiport_id or owner == flight_id:
                continue
            arrival = self.psu.clearance(owner, psu_sequencing.ARRIVAL)
            departure = self.psu.clearance(owner, psu_sequencing.DEPARTURE)
            if arrival and arrival.released_s is None:
                current_landing_pads.add(pad)
            elif not departure or departure.released_s is not None:
                # An unknown or failed occupant is physical closure, not usable
                # departure capacity.  Apply the same adjacency rule as every
                # other observed FATO occupant.
                current_landing_pads.add(pad)
        currently_blocked = {pad for pad in takeoff for occupied in current_landing_pads
                             if self._same_fato(vertiport_id, pad, occupied)}
        candidate_blocked = {pad for pad in takeoff
                             if self._same_fato(vertiport_id, pad, fato_id)}
        simultaneous = max((sum(not self._same_fato(vertiport_id, dep, landing['id'])
                                for dep in takeoff)
                            for landing in pads if landing.get('role') in ('landing','both')), default=0)
        return self.psu.protect_departure_capacity(
            takeoff_fatos=takeoff, dedicated_takeoff_fatos=dedicated,
            unavailable_fatos=unavailable,
            currently_blocked_fatos=currently_blocked,
            candidate_blocked_fatos=candidate_blocked,
            simultaneous_departure_capacity=simultaneous,
            pending_departures=pending,
            reserve_ratio=self.policy['psu'].get('departure_fato_reserve_ratio', .5),
            enabled=self.policy['psu'].get('protect_departure_capacity', True),
            candidate_already_committed=committed_self)

    def _ground_height(self, latitude, longitude, fallback):
        return route_clearance.sample_height(self._elevation, latitude, longitude, fallback)

    def _resolve(self, altitude, datum, latitude, longitude, decks):
        return route_clearance.resolve_height(altitude, datum, latitude, longitude, decks,
                                              self._deck_height, self._ground_height)

    # ---- routes ------------------------------------------------------------
    def _corridor_bearings(self):
        """Which way the corridors leave and enter each deck.

        A holding aircraft must not sit in one. The network's links are directed,
        so a link out of a vertiport's FATO is a departure bearing and a link
        into one is an arrival bearing; both are kept and both are avoided.
        """
        places = {}
        for node in (self._network or {}).get("nodes") or ():
            places[node["id"]] = (float(node["latitude"]), float(node["longitude"]))
        fatos = {}
        for fato in (self._network or {}).get("fatos") or ():
            places[fato["id"]] = (float(fato["latitude"]), float(fato["longitude"]))
            fatos[fato["id"]] = fato.get("vertiport")
        bearings = {}
        for link in (self._network or {}).get("links") or ():
            start, end = link.get("from"), link.get("to")
            if start not in places or end not in places:
                continue
            for node, other in ((start, end), (end, start)):
                vertiport = fatos.get(node)
                if vertiport:
                    bearings.setdefault(vertiport, set()).add(round(_bearing(places[node], places[other])))
        return bearings

    def route(self, flight):
        """The geometry this flight flies, built on first use and then shared."""
        from digital_twin.dynamics import resolve_flight
        visual = flight.get("asset_id") or flight_schedule.seat_class(flight["seats"])["asset_id"]
        selected = resolve_flight("aam", visual).package
        key = (selected.cache_key, flight["origin"], flight["destination"], flight["departure_stand"],
               flight["arrival_stand"], flight["seat_class"], tuple(flight.get("route_path") or ()),
               flight.get("departure_fato"), flight.get("arrival_fato"), visual,
               (flight.get('_departure_ground_route') or {}).get('route_id'),
               # How many people board is part of the geometry: the aircraft
               # waits on its stand until the last of them is aboard, so two
               # flights carrying different loads do not share a taxi.
               min(int(flight.get("passengers") or 0), int(flight.get("seats") or 0) or 1,
                   flight_plan.MAXIMUM_SEATS))
        if key not in self._routes:
            try:
                route = self._build_route(flight, key)
            except flight_plan.UnconnectedAirRoute:
                # The directed network is fixed for this engine. Cache this
                # one kind of miss within the same bound as connected paths.
                # Live ground proposals and permit decisions are still read.
                route = None
            self._routes[key] = route
            self._route_order.append(key)
            while len(self._route_order) > ROUTE_CACHE:
                self._routes.pop(self._route_order.pop(0), None)
        route = self._routes[key]
        if route is None:
            raise flight_plan.UnconnectedAirRoute()
        return route

    def _build_route(self, flight, key):
        if flight.get("route_error"):
            raise ValueError(flight["route_error"])
        records = list(self._vertiports.values())
        cabin = flight_schedule.seat_class(flight["seats"])
        request = {
            "from_vertiport": flight["origin"], "to_vertiport": flight["destination"],
            "from_gate": flight["departure_stand"] or None, "to_gate": flight["arrival_stand"] or None,
            "visual_asset_id": flight.get("asset_id") or cabin["asset_id"],
            "from_fato": flight.get("departure_fato"), "to_fato": flight.get("arrival_fato"),
            # The cabin the schedule gave this flight, and the people it put in
            # it. Both go to the plan, so the walk on and off is the flight's
            # own load rather than a stand-in airframe's.
            "seat_capacity": min(int(flight["seats"] or 0) or 1, flight_plan.MAXIMUM_SEATS),
            "passengers": min(flight["passengers"], int(flight["seats"] or 0) or 1,
                              flight_plan.MAXIMUM_SEATS),
            "battery_start_pct": flight_plan.DEFAULT_BATTERY_START_PCT,
            "charge_target_pct": flight_plan.DEFAULT_CHARGE_TARGET_PCT,
        }
        supplied = self._supplied_routes.get(tuple(flight.get("route_path") or ()))
        if flight.get("route_path") is not None and supplied is None:
            raise ValueError("지정된 route_path를 해석하지 못했습니다")
        # Old CSVs may omit route_path. Resolve those against the drawn network,
        # but never invent a direct flight when the network cannot join them.
        plan = flight_plan.build_plan(request, records, self._network,
            supplied_air_path=supplied, profile=self._profile,
            departure_taxi=flight.get('_departure_ground_route'))
        decks = (self._deck_height(flight["origin"]) + self._deck_height(flight["destination"])) / 2.0
        phases = route_clearance.projected_phases(
            plan, supplied, decks, self._resolve, self._route_clearance, self._deck_height,
            flight["origin"], flight["destination"])
        route = Route(key, phases, plan["arrival"], plan["departure"], plan["aircraft"]["flight_model"]["id"])
        route.direct = bool(plan.get("direct"))
        # The walk on and off, drawn by the plan against these two stands.
        route.boarding, route.alighting = plan.get("boarding"), plan.get("alighting")
        return route

    # ---- the clock ---------------------------------------------------------
    def advance_playback(self, to_s):
        """Run whole decision ticks up to an absolute playback deadline.

        A screen refresh is not a decision boundary. Derive every instant from
        integer time so batching and the time of day cannot perturb the call
        sequence. Return the unflown fraction for callers changing their wall
        clock anchor. Explicit offline requests still use advance().
        """
        ns = 1_000_000_000
        start = round(self.time_s * ns)
        step = round(STEP_SECONDS * ns)
        count, remaining = divmod(max(0, round(float(to_s) * ns) - start), step)
        if count:
            self.started = True
            for i in range(1, count + 1):
                self.time_s = (start + i * step) / ns
                self._step(self.time_s, STEP_SECONDS)
        return remaining / ns

    def advance(self, to_s):
        """Step the world forward to this scenario second.

        Time only goes forwards. Rewinding is `reset()` and running again, which
        is the only way that keeps the sequence honest: a service that has
        already given somebody landing number 4 cannot un-give it.
        """
        to_s = float(to_s)
        if to_s <= self.time_s:
            return self
        self.started = True
        # Playback speed may increase how many logical steps are processed in
        # one wall-clock update, but it must never make a logical step coarser.
        # PSU/resource/traffic decisions run inside _step(), so a wider step at
        # x6/x10 can otherwise miss a release window or oscillate after the
        # condition has already changed.
        start = self.time_s
        step_index = 0
        while self.time_s < to_s:
            step = min(STEP_SECONDS, to_s - self.time_s)
            step_index += 1
            self.time_s += step
            # Repeated addition can land just short of an exact whole-step
            # endpoint. Preserve all interior instants and true partial steps.
            if self.time_s < to_s and start + step_index * STEP_SECONDS == to_s:
                self.time_s = to_s
            self._step(self.time_s, step)
        return self

    def _step(self, now, step):
        # Derived scalar results live only within this locked logical step.
        # Repeated departure candidates inspect identical fleet observations.
        self._remaining_step_cache = {}
        # The route network is fixed during one logical step. Share its ID
        # lookup and protected-link selection, never live queue/terrain answers.
        self._holding_network_step_cache = {}
        try:
            return self._step_observations(now, step)
        finally:
            self._remaining_step_cache = None
            self._holding_network_step_cache = None
            self._dispatch_ground = None
            self._dispatch_admission = None
            self._dispatch_memo_close()

    def _step_observations(self, now, step):
        # All decisions use the same completed fleet observation, before workers
        # advance any aircraft. This avoids fleet-order-dependent traffic checks.
        if self.psu.resource_monitor is not None:
            self.psu.resource_monitor.advance(now)
        if self.vertiport_operators is not None:
            self.vertiport_operators.heartbeat(now)
        if self.pilots:
            self._refresh_predictions(now)
        # A submitted human request remains queued without another click.
        # Process permissions only; external pose and controls remain untouched.
        for aircraft in self.aircraft.values():
            if aircraft.external:
                manual_takeover.advance_request(self, aircraft, now)
        self._native_batch = [] if self.pilots and hasattr(self.pilots, "submit") else None
        # Submissions waiting to go to the pool as one task. Size them from
        # aircraft eligible for native flight, not ground/manual airframes that
        # never submit. The floor of one still covers a ground-to-air change
        # during this step without adding an extra scheduling policy.
        self._native_pending = []
        if self._native_batch is not None and hasattr(self.pilots, 'submit_many'):
            native = sum(1 for a in self.aircraft.values()
                if not a.external and not a.failed and a.phase not in GROUND_PHASES
                and a.route is not None and a.flight is not None)
            workers = max(1, int(getattr(self.pilots, 'workers', 1) or 1))
            # Leave work for the next available worker. Rounding up pairs slow
            # airframes in one task while other workers can be sitting idle.
            self._native_chunk = max(1, native // workers)
        else:
            self._native_chunk = 0
        starting = set()
        for aircraft in self.aircraft.values():
            scenario_energy.advance(self, aircraft, now, step)
            # An airframe someone is flying is not started by the schedule and
            # is not walked along a route. It still burns energy, still holds
            # the pad it is on, and is still seen by everyone else, because it
            # is where its pilot actually put it.
            if aircraft.external:
                starting.add(aircraft.aircraft_id)
                continue
            if aircraft.phase == PHASE_PARKED:
                unloading = aircraft.unloading
                if unloading and now >= unloading["from_s"] + unloading["duration_s"]:
                    aircraft.unloading, aircraft.passengers = None, 0
                starting.add(aircraft.aircraft_id)
        # No clock or ground movement occurs during this dispatch pass. Only
        # already-due aircraft (including ones with an invalid next record)
        # can supply a transfer. Preparations can cancel or commit them, so
        # recheck the members' current eligibility for each exchange.
        # Each visit competes for real capacity. The first requester also
        # needs the PSU's ordering, not only the partners of an exchange.
        # Fleet insertion order is fixed for the day and starves late-listed
        # tails when a busy destination has only one newly vacated stand.
        pending = [a for a in self.aircraft.values()
                   if a.phase == PHASE_PARKED and not a.external and not a.failed
                   and a.next_flight < len(a.flights)]
        def priority(a):
            identifier = a.flights[a.next_flight]
            return (self.flights.get(identifier) or {}).get('off_block_s', now), identifier
        pending.sort(key=priority)
        due = tuple(a for a in pending if priority(a)[0] <= now)
        self._dispatch_admission = (due, {})
        self._dispatch_ground = tuple(self._ground_observations()) if self.ground_control else None
        self._dispatch_memo = self._dispatch_memo_open()
        for aircraft in pending:
            # A linked release earlier in this pass may have started it.
            if aircraft.phase == PHASE_PARKED and not aircraft.finished:
                self._maybe_depart(aircraft, now)
        self._dispatch_memo_close(finished=True)
        self._dispatch_admission = None
        ground_observations, self._dispatch_ground = self._dispatch_ground, None
        if self.ground_control:
            self._ground_permissions(now,ground_observations)
        for aircraft in self.aircraft.values():
            if aircraft.phase == PHASE_PARKED or aircraft.aircraft_id in starting:
                continue
            if not aircraft.failed:
                self._fly(aircraft, now, step,ground_observations)
        # Barrier before the next logical step. Commit in stable fleet order,
        # never on worker threads, so resource arbitration remains deterministic.
        self._flush_native()
        for aircraft, route, target, future in self._native_batch or ():
            try:
                self._observe_native(aircraft, route, target, future.result(), now)
            except (RuntimeError, ValueError, OSError) as problem:
                self._native_failed(aircraft, now, problem)
        self._native_batch = None
        self._audit_clearances(now)

    def _decision(self, now, flight, node, outcome, reason, **detail):
        key = (flight['flight_id'], node)
        state = json.dumps([outcome, reason, detail], sort_keys=True, ensure_ascii=False)
        if self._decision_states.get(key) == state:
            return
        self._decision_states[key] = state
        self._record(now, 'psu_decision', flight, role='psu', node=node,
                     chart_node={'allocate':'allocate', 'arrival_allocate':'allocate', 'terminal_arrival':'terminal',
                                 'terminal_departure':'departure_terminal'}.get(node, 'pad'), outcome=outcome,
                     reason=reason, policy_id=self._policy_id, **detail)

    def _diagnostic(self, now, component, kind, **detail):
        """Keep developer evidence separate from the operational event log."""
        self._diagnostic_sequence += 1
        self.diagnostics.append({
            'diagnostic_sequence': self._diagnostic_sequence,
            'time_s': round(float(now), 3), 'clock': flight_schedule.clock_text(now),
            'component': component, 'kind': kind, **detail,
        })
        if len(self.diagnostics) > 50000:
            del self.diagnostics[:10000]

    def _audit_ground_route_proposals(self, now, flight, available, rejected):
        proposals = {}
        for candidate, _ in available:
            ground = candidate.get('_departure_ground_route') or {}
            route_id = ground.get('route_id')
            if not route_id:
                continue
            key = (candidate['departure_fato'], route_id)
            proposals[key] = {
                'departure_fato': candidate['departure_fato'],
                'route_id': route_id, 'rank': ground.get('rank'),
                'distance_m': round(float(ground.get('distance_m') or 0.0), 2),
                'clear_distance_m': round(float(ground.get('clear_distance_m') or 0.0), 2),
                'blocked_by': list(ground.get('blocked_by') or ()),
                'nodes': list(ground.get('nodes') or ()),
            }
        if not proposals:
            return
        rows = [proposals[key] for key in sorted(proposals)]
        state = json.dumps(rows, sort_keys=True, ensure_ascii=False)
        identifier = flight['flight_id']
        if self._ground_proposal_states.get(identifier) == state:
            return
        self._ground_proposal_states[identifier] = state
        # Operations keeps the decision-relevant summary. Node-by-node detail
        # and rejected construction evidence go to the developer log only.
        self._record(now, 'ground_route_proposals', flight, role='vertiport',
                     vertiport=flight['origin'], proposal_count=len(rows),
                     proposals=[{key: value for key, value in row.items() if key != 'nodes'}
                                for row in rows])
        self._diagnostic(now, 'vertiport_ground_control', 'route_proposals',
                         flight_id=identifier, aircraft_id=flight['aircraft_id'],
                         vertiport=flight['origin'], proposals=rows, rejected=list(rejected))

    def _audit_clearances(self, now):
        # Semantic changes only. Numerical ETA revisions remain in the live
        # clearance; they do not masquerade as a new operational decision.
        for c in self.psu.clearances(unreleased_only=True):
            if c.released_s is not None or c.flight_id not in self.flights:
                continue
            self._decision(now, self.flights[c.flight_id], 'slot_' + c.kind, c.state, c.reason,
                vertiport=c.vertiport, fato=c.fato, stand=c.stand, sequence=c.sequence)

    def _terminal_release(self, aircraft, kind, now):
        if self._terminal.release(aircraft.flight['flight_id'], kind):
            self._decision(now, aircraft.flight, 'terminal_' + kind, 'released', '관측된 구간 이탈',
                vertiport=aircraft.flight['origin' if kind == 'departure' else 'destination'],
                fato=aircraft.flight[kind + '_fato'])

    def _resource_departure_blockers(self, flight, route=None):
        return self.psu.departure_blockers(
            flight_id=flight['flight_id'], origin=flight['origin'],
            fato=flight['departure_fato'], now_s=self.time_s)

    def _departure_arrival_window(self, flight, route, arrival):
        """Observed arrival deadline versus a complete automatic departure.

        This is a forecast, never a release of physical ground/pad occupancy.
        Native final-entry checks still stop an arrival if a departure is late.
        """
        claim = self._terminal.claims.get((arrival.flight['flight_id'], 'arrival')) if arrival.flight else None
        if not claim or not arrival.clearance or arrival.clearance.approach_mode != 'initial':
            return None
        departure = self.aircraft.get(flight['aircraft_id'])
        result = {'fits': False, 'reason': 'departure_window_unproven'}
        if (not self.pilots or not departure or departure.external or arrival.external
                or arrival.failed or not arrival.airborne or arrival.speed_mps <= .05):
            return result
        remaining = self._remaining_native(arrival)
        phases = [p for p in route.phases if p.stage in ('gate_out', 'takeoff', 'climb')]
        if not {'gate_out', 'takeoff', 'climb'}.issubset({p.stage for p in phases}):
            return result
        seconds = sum(max(p.duration_s, sum(self._native_leg_seconds(p,a,b)
            for a,b in zip(p.points,p.points[1:]))) for p in phases)
        rules = self.policy['psu']
        guard = max(rules['final_guard_s'], self.psu.tuning.mixed_separation_s)+rules['prediction_buffer_s']
        if not math.isfinite(seconds) or not math.isfinite(remaining):
            return result
        return {'fits': seconds+guard < remaining,
                'reason': 'arrival_window_too_short',
                'departure_clear_s': self.time_s+seconds,
                'arrival_guard_s': self.time_s+remaining-guard}

    def _departure_blockers(self, flight, route):
        # Simulation supplies geometry and observed motion only.  PSU owns the
        # rules that interpret those facts as a hold or an executable departure.
        adjacent = [pad['id'] for pad in self._layout(flight['origin']).get('fatos', ())
                    if self._same_fato(flight['origin'], flight['departure_fato'], pad['id'])]
        # In a dispatch pass with arrivals and departures assumed separated (or
        # the terminal check off) no arrival can conflict, so the walk below
        # finds nothing, and the resource and pad part of the answer stands
        # until the monitor takes a report: keep it per flight and pad.
        memo = self._dispatch_memo
        tails = memo['tails'] if memo is not None and (
            self._terminal.assume_mixed_separated or not self._terminal.enabled) else None
        if tails is not None:
            terminal = self._terminal.blockers(flight, route, 'departure')
            key = (flight['flight_id'], flight['origin'], flight['departure_fato'],
                   getattr(self.psu.resource_monitor, 'mutations', None))
            tail = tails.get(key)
            if tail is None:
                tail = tails[key] = self.psu.departure_blockers(
                    flight_id=flight['flight_id'], origin=flight['origin'],
                    fato=flight['departure_fato'], now_s=self.time_s, terminal_conflicts=(),
                    pad_occupants=self._active_pad_items(), adjacent_fatos=adjacent, arrival_conflicts=[],
                    predictive_arrivals=self.policy['psu']['predictive_arrivals'],
                    terminal_enabled=self._terminal.enabled,
                    distinct_fatos_separated=self._terminal.assume_distinct_fatos_separated)
            blocked = [dict(item) for item in terminal] + [dict(item) for item in tail]
            if memo['check']:
                self._dispatch_memo = None
                try:
                    original = self._departure_blockers(flight, route)
                finally:
                    self._dispatch_memo = memo
                _memo_check('departure blockers', blocked, original)
            return blocked
        arrivals = []
        if self._terminal.enabled:
            for aircraft in self.aircraft.values():
                clearance = aircraft.clearance
                if not clearance or aircraft.route is None:
                    continue
                overlap = self._terminal.overlap(route, 'departure', aircraft.route, 'arrival')
                if not overlap:
                    continue
                assignment = self.psu.waiting.reservations.get(clearance.flight_id)
                arrivals.append({
                    'departure_window': self._departure_arrival_window(flight, route, aircraft),
                    'flight_id': clearance.flight_id,
                    'airborne': aircraft.airborne,
                    'failed': aircraft.failed,
                    'clearance_state': clearance.state,
                    'clearance_released_s': clearance.released_s,
                    'stand': clearance.stand,
                    'approach_s': clearance.approach_s,
                    'approach_started_s': clearance.approach_started_s,
                    'hold_seconds': aircraft.hold_seconds,
                    'assignment': dict(assignment) if assignment else None,
                    'queue_return_clear': self._queue_return_clear(aircraft),
                    'instruction_action': aircraft.instruction.get('action'),
                    'vertiport': clearance.vertiport,
                    'fato': clearance.fato,
                    'overlap': overlap,
                })
        return self.psu.departure_blockers(
            flight_id=flight['flight_id'], origin=flight['origin'],
            fato=flight['departure_fato'], now_s=self.time_s,
            terminal_conflicts=self._terminal.blockers(flight, route, 'departure'),
            pad_occupants=self._active_pad_items(), adjacent_fatos=adjacent,
            arrival_conflicts=arrivals,
            predictive_arrivals=self.policy['psu']['predictive_arrivals'],
            terminal_enabled=self._terminal.enabled,
            distinct_fatos_separated=self._terminal.assume_distinct_fatos_separated)

    def _select_fatos(self, flight, now):
        identifier = flight['flight_id']
        dynamic_ground = bool(self.ground_control and
                              hasattr(self.ground_control, 'propose_routes'))
        if identifier in self._assigned_plans:
            selected, route = self._assigned_plans[identifier]
            aircraft = self.aircraft[flight['aircraft_id']]
            # Entry metering is a forecast, not a taxi/departure authority.
            # A pad claimed while we wait on stand must not freeze us behind
            # it when another connected departure pad is actually available.
            # Keep the arrival pad and the booking's queue position unchanged.
            if (self.pilots and identifier in self._entry_forecasts
                    and aircraft.flight is None and not aircraft.pilot_active
                    and self.psu.clearance(identifier, psu_sequencing.DEPARTURE) is None
                    and self._departure_blockers(selected, route)):
                key = (identifier, flight['departure_stand'])
                alternatives = [(f,r) for f,r in self._departure_options(flight, dynamic_ground)[0]
                    if f['arrival_fato'] == selected['arrival_fato']
                    and f['departure_fato'] != selected['departure_fato']
                    and not self._departure_blockers(f,r)
                    # New parallel departures need a genuinely separate exit,
                    # not just a different pad label. Distinct-FATO assumptions
                    # cannot prove separation at a shared climb/merge waypoint.
                    and not any(owner!=identifier and kind=='departure'
                        and self._terminal.overlap(r,'departure',claim['route'],'departure')
                        for (owner,kind),claim in self._terminal.claims.items())]
                if alternatives:
                    replacement, alternative, _ = self.psu.select_departure_plan(alternatives,now,[],
                        self._departure_blockers,entry_wait=lambda f,r,t:self._preview_arrival_entry(
                            aircraft,f,r,t,cached_only=True)['departure_s']-t)
                    self._assigned_plans[identifier] = (replacement, alternative)
                    self._decision(now,replacement,'allocate','selected','출발 허가 전 빈 FATO 재배정, 도착 순서 유지',
                        previous_departure_fato=selected['departure_fato'],
                        departure_fato=replacement['departure_fato'],arrival_fato=replacement['arrival_fato'])
                    return replacement, alternative
            return selected, route
        available, rejected = self._departure_options(flight, dynamic_ground)
        self._audit_ground_route_proposals(now, flight, available, rejected)
        # The PSU compares each candidate only with arrivals at its own
        # destination pad. Keep fleet order and use current assignments.
        arrivals = {(f['destination'], f['arrival_fato']) for f, _ in available}
        forecasts = [{'flight_id': a.flight['flight_id'], 'vertiport': a.flight['destination'],
                      'fato': a.flight['arrival_fato'], 'eta_s': now + (self._remaining_native(a) if self.pilots
                          else a.route.remaining_to_touchdown(a.index, a.elapsed))}
                     for a in self.aircraft.values() if a.flight and a.route and not a.failed
                     and a.index <= a.route.landing_index
                     and (a.flight['destination'], a.flight['arrival_fato']) in arrivals]
        selected, route, assessment = self.psu.select_departure_plan(available, now, forecasts,
            self._departure_blockers if self.pilots else self._resource_departure_blockers,
            entry_wait=(lambda f,r,t: self._preview_arrival_entry(
                self.aircraft[f['aircraft_id']],f,r,t,cached_only=True)['departure_s']-t) if self.pilots else None)
        self._decision(now, selected, 'allocate', 'selected', '연결 항로와 FATO별 출발 및 진입 대기 비교',
            departure_fato=selected['departure_fato'], arrival_fato=selected['arrival_fato'],
            planned_departure_fato=flight['departure_fato'], planned_arrival_fato=flight['arrival_fato'],
            eligible_count=len(available), rejected=rejected,
            blocked_by=[r['flight_id'] for r in assessment['blockers']],
            ground_route_id=assessment.get('ground_route_id'),
            ground_route_rank=assessment.get('ground_route_rank'),
            ground_route_distance_m=assessment.get('ground_route_distance_m'),
            ground_route_blocked_by=assessment.get('ground_route_blocked_by', []))
        return selected, route

    def _departure_observations(self):
        # Parked admissions precede taxi/flight motion. A committed departure
        # refreshes this observation before another stand can use it.
        if self._dispatch_ground is not None:
            return self._dispatch_ground
        return self._ground_observations()

    def _ground_review_stamp(self, port):
        """What a departure-pad review at `port` can turn on, or None when the
        ground controller cannot say. The aircraft standing on that deck, as the
        fleet walk sees them, and the controller's own stamp for the port; every
        other input to the review is fixed for the day."""
        control = self.ground_control
        claims = control.review_stamp(port) if hasattr(control, 'review_stamp') else None
        if claims is None:
            return None
        return (tuple(o for o in self._departure_observations() if o.vertiport_id == port), claims)

    def _departure_options(self, flight, dynamic_ground):
        """The executable pad alternatives for `flight`, reviewed again only when
        what a review reads has changed.

        With a ground controller the review used to be made afresh on every
        tick for every aircraft waiting on a stand -- taxi proposals, blocker
        checks against every observation on the deck, a route per candidate --
        and measured as the largest single cost of a busy tick. A review is a
        function of the deck's observations and the controller's claims, so
        it is kept under the stamp of those and remade when the stamp moves:
        an aircraft taxiing across the deck moves it every tick, a quiet deck
        never does. Without a controller the options never change and are
        kept as before."""
        key = (flight['flight_id'], flight['departure_stand'])
        stamps = self._assignment_stamps
        if not dynamic_ground:
            if key not in self._assignment_options:
                self._assignment_options[key] = fato_assignment.options(self, flight)
            return self._assignment_options[key]
        stamp = self._ground_review_stamp(flight['origin'])
        if key in self._assignment_options and stamp is not None and stamps.get(key, stamps) == stamp:
            return self._assignment_options[key]
        self._assignment_options[key] = fato_assignment.options(self, flight)
        # The review configures a deck's taxi graph the first time it meets it,
        # which is part of the stamp: what is kept is the stamp the review ended
        # under, so the next look sees the same one.
        stamps[key] = self._ground_review_stamp(flight['origin']) if stamp is not None else None
        return self._assignment_options[key]

    def _dispatch_memo_open(self, check=None):
        """Tables for the answers one departure dispatch pass may keep, or None.

        No aircraft moves during the pass. Only `_commit_departure` changes the
        fleet, ground and resource picture the questions read, and the few
        per-flight writes a preparation makes (a booking, `next_flight`) move
        `revision`. A method a test or host replaced on the engine switches the
        memos off for the pass, so a substitute always sees the original calls."""
        if any(name in self.__dict__ for name in _DISPATCH_MEMO_METHODS):
            return None
        # An engine assembled without a terminal (a test's) gets no terminal memos;
        # the pass then reads the terminal only where the original code did.
        control, psu, terminal = self.ground_control, self.psu, getattr(self, '_terminal', None)
        check = DISPATCH_MEMO_CHECK if check is None else bool(check)
        standing = type(terminal) is TerminalReservations and not {
            'blockers', 'acquire', 'release', 'overlap', 'confirm'} & vars(terminal).keys()
        memo = {'check': check, 'revision': 0, 'candidates': None, 'ready': None, 'stale': set(),
                # Only an aircraft somebody is flying can own an opening departure.
                'external': tuple(a for a in self.aircraft.values() if a.external),
                # A controller with a review stamp proposes the same routes from
                # the same observations and claims; nobody claims during the pass.
                'proposals': {} if (hasattr(control, 'review_stamp')
                                    and 'propose_routes' not in getattr(control, '__dict__', ())) else None,
                # Arrival permits do not change while departures are dispatched.
                'arrivals': {} if (type(psu) is psu_sequencing.PsuSequencer and not {
                    'clearances', 'committed_arrival_conflict'} & vars(psu).keys()) else None,
                'arrival_queues': None, 'booking_order': None, 'shapes': {},
                # Bays of departures prepared but not committed in this pass.
                'bays_tentative': {},
                'bays': {} if (type(getattr(psu, 'waiting', None)) is psu_sequencing.HoldingQueue and not {
                    'reserve', 'reserve_free', 'unblocked'} & vars(psu.waiting).keys()) else None,
                # Terminal claims held before the pass stand still (`begin_pass`).
                # The ready set's bundle order, kept with it.
                'bundle': type(psu) is psu_sequencing.PsuSequencer and not {
                    'departure_bundle', 'bundle_order'} & vars(psu).keys(), 'bundle_order': None,
                'terminal': standing,
                'tails': {} if (standing and type(psu) is psu_sequencing.PsuSequencer
                                and 'departure_blockers' not in vars(psu)) else None}
        if standing:
            terminal.begin_pass(check)
        return memo

    def _dispatch_memo_close(self, finished=False):
        memo, self._dispatch_memo = self._dispatch_memo, None
        if memo is not None and memo['terminal']:
            self._terminal.end_pass(check=finished and memo['check'])

    def _dispatch_revised(self, aircraft, committed=None):
        """A preparation wrote what `aircraft`'s readiness reads (its booking or
        `next_flight`), or `aircraft` committed flight `committed`."""
        memo = self._dispatch_memo
        if memo is not None:
            memo['revision'] += 1
            memo['stale'].add(aircraft.aircraft_id)
            if committed is not None:
                memo['arrival_queues'] = None
                memo['bays_tentative'].pop(committed, None)
                for name in ('proposals', 'arrivals', 'tails'):
                    if memo[name] is not None:
                        memo[name].clear()
                for kept in (memo['bays'] or {}).values():
                    kept[2], kept[3] = {}, None
                if memo['terminal']:
                    self._terminal.confirm(committed, 'departure')

    def _dispatch_ready_again(self, memo, due, now):
        """Read again the readiness of the aircraft preparations wrote to, and
        rebuild the kept ready set (in `due` order) if any of it changed."""
        ready, changed = memo['ready'], False
        for aircraft_id in memo['stale']:
            if aircraft_id in ready:
                member = self.aircraft[aircraft_id]
                flight = (self._ready_departure(member, now) if member.phase == PHASE_PARKED
                          and not (member.flight or member.failed or member.external) else None)
                if flight is not ready[aircraft_id]:
                    ready[aircraft_id], changed = flight, True
        memo['stale'].clear()
        if changed:
            candidates = {}
            for member in due:
                flight = ready[member.aircraft_id]
                if flight is not None:
                    candidates[flight['flight_id']] = flight
            memo['candidates'] = (due, now, candidates)
        return memo['candidates']

    def _dispatch_route_shape(self, memo, route):
        """What a preview reads from the route alone: the lead fallback, the
        gate-out phase and its end heading, and the descent and landing time."""
        kept = memo['shapes'].get(id(route))
        if kept is None or kept[0] is not route:
            ground = next((p for p in route.phases if p.stage == 'gate_out'), None)
            kept = memo['shapes'][id(route)] = (
                route, 60. + 1.5 * sum(p.duration_s for p in route.phases[:route.descent_index]),
                ground, ground.at_fraction(1.)[3] if ground else None,
                sum(p.duration_s for p in route.phases if p.stage in ('descent', 'landing')))
        return kept[1:]

    def _dispatch_bundle_order(self, memo):
        """`PsuSequencer.bundle_order` of the kept ready set, kept with it."""
        ready = memo['candidates'][2]
        kept = memo['bundle_order']
        if kept is None or kept[0] is not ready:
            kept = memo['bundle_order'] = (ready, self.psu.bundle_order(tuple(ready.values())))
        return kept[1]

    def _dispatch_arrival_queues(self, memo):
        """For one pass: the flights of aircraft past their landing (whose
        bookings a preview drops), and the aircraft still to land in fleet
        order by arrival queue key, (port, pad) and (port,)."""
        kept = memo['arrival_queues']
        if kept is None:
            landed, queues = [], {}
            for other in self.aircraft.values():
                f, r = other.flight, other.route
                if not f or not r or r.landing_index is None:
                    continue
                if other.index > r.landing_index or other.phase in ('parked', 'charge', 'gate_in'):
                    landed.append(f['flight_id'])
                    continue
                pad = (r.arrival or {}).get('fato') or f.get('arrival_fato')
                queues.setdefault((f['destination'], pad), []).append(other)
                queues.setdefault((f['destination'],), []).append(other)
            kept = memo['arrival_queues'] = (landed, queues)
        return kept

    def _dispatch_booking_order(self, memo):
        """Each booking's place in `_entry_forecasts`, kept while no booking was
        written (`revision`; a pass adds bookings at the end and drops none)."""
        kept = memo['booking_order']
        if kept is None or kept[0] != memo['revision']:
            kept = memo['booking_order'] = (memo['revision'],
                                            {name: index for index, name in enumerate(self._entry_forecasts)})
        if memo['check']:
            _memo_check('booking order', kept[1], {name: index for index, name in enumerate(self._entry_forecasts)})
        return kept[1]

    @staticmethod
    def _energy_ready(aircraft, flight, horizon_s=0.):
        # Only the PSU's look-ahead may count future charge, and only
        # while physically connected. Actual admission always uses SOC now.
        required = flight.get('required_departure_soc_pct')
        if required is None:
            return True
        energy = aircraft.energy
        soc = energy.soc_pct
        if horizon_s > 0 and soc < required and energy.charge_state == 'charging':
            soc, _ = charge_step(energy.profile, soc, horizon_s)
        return soc + 1.e-6 >= required

    def _ready_departure(self, aircraft, now):
        if aircraft.next_flight >= len(aircraft.flights):
            return None
        flight = self.flights.get(aircraft.flights[aircraft.next_flight])
        if (flight and flight['origin'] == aircraft.vertiport
                and now >= max(flight['off_block_s'], aircraft.ready_s)
                and self._energy_ready(aircraft, flight)
                and now >= self._entry_forecasts.get(flight['flight_id'], {}).get('departure_s', now)
                and not rotation_parking.closing_too_soon(self._terminal_visits, flight, aircraft)):
            return flight
        return None

    def _maybe_depart(self, aircraft, now):
        """Admit only departures whose committed arrivals fit the real fleet."""
        if aircraft.phase != PHASE_PARKED or aircraft.flight or aircraft.external or aircraft.failed:
            return
        requested = self._ready_departure(aircraft, now)
        if requested is None:
            if aircraft.next_flight < len(aircraft.flights):
                pending = self.flights.get(aircraft.flights[aircraft.next_flight])
                if (pending and now >= pending['off_block_s']
                        and rotation_parking.closing_too_soon(self._terminal_visits, pending, aircraft)):
                    aircraft.instruction = {'action': 'departure_wait', 'reason': '도착지 후속 운항용 주기장 확보 대기'}
                    return
            # Preserve the existing wait reason or invalid-plan handling.
            self._prepare_departure(aircraft, now)
            return
        candidates = {}
        dispatch = getattr(self, '_dispatch_admission', None)
        due, admission = dispatch if dispatch is not None else (self.aircraft.values(), None)
        # The same ready set serves every requester of the pass; only the
        # aircraft a preparation wrote to (`_dispatch_revised`) are read again.
        memo = self._dispatch_memo if dispatch is not None else None
        kept = memo['candidates'] if memo is not None else None
        if kept is not None and (kept[0] is not due or kept[1] != now):
            kept = None
        if kept is not None and memo['stale']:
            kept = self._dispatch_ready_again(memo, due, now)
        if kept is None or memo['check']:
            ready = {} if memo is not None else None
            for member in due:
                flight = None
                if member.phase == PHASE_PARKED and not (member.flight or member.failed or member.external):
                    flight = self._ready_departure(member, now)
                    if flight is not None:
                        candidates[flight['flight_id']] = flight
                if ready is not None:
                    ready[member.aircraft_id] = flight
        if kept is not None:
            if memo['check']:
                _memo_check('candidates', [(k, id(v)) for k, v in kept[2].items()],
                            [(k, id(v)) for k, v in candidates.items()])
            candidates = dict(kept[2])
        elif memo is not None:
            memo['candidates'], memo['ready'] = (due, now, dict(candidates)), ready
            memo['stale'].clear()
        capacity, demand = self._parking_admission_facts(now, admission)
        transit_blocked = False
        while requested['flight_id'] in candidates:
            # The kept ready set's bundle order, less the members already let go.
            ordered = ({'ordered': [item for item in self._dispatch_bundle_order(memo)
                                    if candidates.get(item['flight_id']) is item]}
                       if memo is not None and memo['bundle'] else {})
            if ordered and memo['check']:
                _memo_check('bundle order', [id(item) for item in ordered['ordered']],
                            [id(item) for item in self.psu.bundle_order(tuple(candidates.values()))])
            bundle = self.psu.departure_bundle(requested['flight_id'],
                candidates=tuple(candidates.values()), capacity=capacity, demand=demand, **ordered)
            if bundle and rotation_parking.strands_transit(
                    self._terminal_visits, self.aircraft, self.flights, bundle, capacity, demand):
                # Try another exchange before reserving a pad or a holding bay.
                transit_blocked = True
                if len(bundle) > 1:
                    candidates.pop(bundle[-1])
                    continue
                bundle = ()
            if not bundle:
                reason = ('경유편 주기장 확보를 위한 연계 출발 순서 대기' if transit_blocked else
                          '목적지 GATE 수용량 및 연계 출발 준비 대기 (GATE 유지)')
                aircraft.instruction = {'action': 'departure_wait', 'reason': reason}
                self._decision(now, requested, 'gate_admission', 'hold', reason,
                    destination=requested['destination'],
                    demand=demand.get(requested['destination'], 0),
                    capacity=capacity.get(requested['destination'], 0))
                return
            prepared = []
            failed = None
            try:
                for identifier in bundle:
                    member = self.aircraft[candidates[identifier]['aircraft_id']]
                    had_waiting = identifier in self.psu.waiting.reservations
                    had_terminal = (identifier, 'departure') in self._terminal.claims
                    try:
                        item = self._prepare_departure(member, now)
                    except BaseException:
                        if not had_waiting:
                            self.psu.waiting.release(identifier)
                        if not had_terminal:
                            self._terminal.release(identifier, 'departure')
                        self.psu.defer_departure(identifier, '연계 출발 준비 중단')
                        raise
                    if item is None:
                        self.psu.defer_departure(identifier,
                            member.instruction.get('reason', '연계 출발 준비 대기'))
                        failed = identifier
                        break
                    prepared.append(item)
            except BaseException:
                for item in reversed(prepared):
                    self._defer_departure(item, now, '연계 출발 준비 중단')
                raise
            if failed is None:
                for item in prepared:
                    self._decision(now, item['flight'], 'gate_admission', 'granted',
                        '실제 기체의 도착 수요와 연계 출발 준비 확인', flights=list(bundle))
                for item in prepared:
                    self._commit_departure(item, now)
                if admission is not None:
                    admission.clear()  # Committed flights now count at their destinations.
                return
            for item in reversed(prepared):
                self._defer_departure(item, now, f'연계 출발편 {failed} 준비 대기 (GATE 유지)')
            # Another ready departure may provide a feasible exchange.
            candidates.pop(failed)

    def _parking_admission_facts(self, now, admission=None):
        """Eventual parking demand derived from aircraft, not physical vacancy.

        A committed taxi-out promises one arrival. Its occupied origin stand
        is still released only by the normal movement observation.
        """
        monitor = self.psu.resource_monitor
        # Share these facts only in a single dispatch pass. Immutable operator
        # reports change on occupancy, reservations, expiry and facility edits.
        # The reports read are the same objects while the monitor has taken no
        # report (`mutations`) and the moment is the same.
        stamp = (getattr(monitor, 'mutations', None), now) if monitor else None
        if admission and monitor and stamp[0] is not None and admission.get('stamp') == stamp:
            if self._dispatch_memo is not None and self._dispatch_memo['check']:
                _memo_check('parking reports', [id(r) for r in admission['reports']],
                            [id(monitor.report(port, now)) for port in self._vertiports])
            return admission['facts']
        reports = tuple(monitor.report(port, now) for port in self._vertiports) if monitor else ()
        if admission and monitor and reports == admission['reports']:
            admission['stamp'] = stamp
            return admission['facts']
        capacity, demand = {}, {}
        for index, port in enumerate(self._vertiports):
            report = reports[index] if monitor else None
            capacity[port] = (sum(r.resource_type == 'stand' and r.usable for r in report.resources)
                              if report else 0) if monitor else len(self._stands_of(port))
            demand[port] = 0
        known = set(self.aircraft)
        for member in self.aircraft.values():
            port = member.flight['destination'] if member.flight else member.vertiport
            demand[port] = demand.get(port, 0) + 1
            if member.flight:
                known.add(member.flight['flight_id'])
        # Occupants/reservations outside this schedule are not spare capacity.
        # Read each operator report once. Iterating the compatibility mapping
        # via items() would copy the entire report again for each stand.
        holders_by_kind = ((monitor.occupants('stand'), monitor.reservations('stand')) if monitor else
                           (self.psu._stands.by_stand, self.psu._stands.reserved))
        for holders in holders_by_kind:
            for (port, _), owner in holders.items():
                if owner is not None and owner not in known:
                    demand[port] = demand.get(port, 0) + 1
                    known.add(owner)
        if admission is not None and monitor:
            admission.update(reports=reports, facts=(capacity, demand), stamp=stamp)
        return capacity, demand

    def _defer_departure(self, prepared, now, reason):
        """Withdraw uncommitted intent; never release an observed resource."""
        flight = prepared['flight']
        if self.pilots:
            if prepared['waiting_created']:
                self.psu.waiting.release(flight['flight_id'])
            if prepared['terminal_created']:
                self._terminal.release(flight['flight_id'], 'departure')
            self.psu.defer_departure(flight['flight_id'], reason)
            self._assigned_plans[flight['flight_id']] = (flight, prepared['base_route'])
        prepared['aircraft'].instruction = {'action': 'departure_wait', 'reason': reason}
        # The caller records the final admission answer after trying alternate
        # bundles. Logging each withdrawn candidate would alternate reasons
        # every tick and defeat semantic event deduplication.

    def _prepare_departure(self, aircraft, now):
        """Check and reserve movement intent without moving the airframe."""
        if aircraft.next_flight >= len(aircraft.flights):
            return
        flight = self.flights.get(aircraft.flights[aircraft.next_flight])
        if flight is None:
            aircraft.next_flight += 1
            self._dispatch_revised(aircraft)
            return
        memo = self._dispatch_memo
        priority=manual_takeover.initial_departure_owner(self,flight['origin'],now,
            destination=flight['destination'],arrival_fato=flight.get('arrival_fato'),
            fleet=memo['external'] if memo is not None else None)
        if memo is not None and memo['check']:
            _memo_check('manual priority', priority, manual_takeover.initial_departure_owner(
                self,flight['origin'],now,destination=flight['destination'],arrival_fato=flight.get('arrival_fato')))
        if priority and priority!=aircraft.aircraft_id:
            aircraft.instruction={'action':'departure_wait','reason':f'초기 수동 출발편 {priority} 우선 배정',
                                  'blocked_by':[priority]}
            return
        booked=getattr(self,'_entry_forecasts',{}).get(flight['flight_id'])
        if booked and now<booked['departure_s']:
            aircraft.instruction={'action':'departure_wait','reason':f"도착 {flight['destination']} / {flight['arrival_fato']} 진입 순서 대기 (주기장 유지)",
                                  'entry_s':booked['entry_s'],'ready_s':booked['departure_s']}
            return
        if now < flight["off_block_s"] or now < aircraft.ready_s:
            aircraft.instruction = {'action':'departure_wait', 'reason':
                '회항 준비 완료 대기' if now < aircraft.ready_s else '계획 출발 시각 대기'}
            return
        # Also guard the individual fallback path. A delayed rotation keeps
        # its stand and cable, and cannot release a stand for another departure.
        if not self._energy_ready(aircraft, flight):
            energy = aircraft.energy
            required = flight['required_departure_soc_pct']
            reason = '필요 출발 잔량 확보 대기'
            if energy.charge_state == 'unavailable':
                reason = '충전기 사용 가능 대기'
            elif required > energy.profile['charge_target_pct']:
                reason = '필요 출발 잔량이 충전 목표를 초과해 기체 재배정 필요'
            aircraft.instruction = dict(action='departure_wait', reason=reason,
                soc_pct=round(energy.soc_pct, 3), required_soc_pct=required, charge_state=energy.charge_state)
            self._decision(now, flight, 'departure_energy', 'hold', reason,
                           required_soc_pct=required, charge_state=energy.charge_state)
            return
        try:
            if aircraft.vertiport != flight["origin"]:
                raise ValueError("기체의 현재 버티포트와 출발지가 다릅니다. 재배치 비행이 필요합니다")
            # The imported plan remains immutable; fly from the actually assigned stand.
            flight = dict(flight, departure_stand=aircraft.stand)
            flight, route = self._select_fatos(flight, now)
        except ValueError as problem:
            # A pair the network does not join cannot be flown. The flight is
            # dropped by name, and the aircraft waits for its next one.
            self.problems.append(f"{flight['flight_id']}: {problem}")
            self._record(now, "cancelled", flight, reason=str(problem))
            aircraft.next_flight += 1
            aircraft.cancelled += 1
            self._dispatch_revised(aircraft)
            return
        resource_review = self.psu.assess_departure(
            flight_id=flight['flight_id'],
            blockers=self._resource_departure_blockers(flight, route))
        if not resource_review.granted:
            aircraft.instruction = {'action': 'departure_wait', 'reason': resource_review.reason}
            self._decision(now, flight, 'departure_slot', 'hold', resource_review.reason,
                           vertiport=flight['origin'], fato=flight['departure_fato'],
                           blockers=list(resource_review.blockers))
            return
        ground_route = flight.get('_departure_ground_route')
        if ground_route:
            # Cached FATO selection is not evidence that its taxi route is
            # still clear. An immobile partner cannot promise an empty GATE.
            blockers = self._selected_ground_blockers(flight, ground_route['route_id'])
            if blockers is None or blockers:
                reason = '출발 지상이동 경로 확보 대기 (GATE 유지)'
                aircraft.instruction = {'action': 'departure_wait', 'reason': reason,
                    'blocked_by': list(blockers or ())}
                self._decision(now, flight, 'departure_ground', 'hold', reason,
                    blocked_by=aircraft.instruction['blocked_by'])
                return
        base_route = route
        if self.pilots:
            if not self._meter_arrival_entry(aircraft,flight,route,now):return
            pad = (flight["origin"], route.departure.get("fato") or flight["departure_fato"])
            blockers = self._departure_blockers(flight, route)
            taxi_s = route.phases[0].duration_s if route.phases[0].stage == "gate_out" else 0.0
            committed_arrival_conflict = False
            if self.policy['psu']['predictive_arrivals']:
                # A factual timing observation supplied to PSU: whether a
                # committed arrival will need an adjacent pad before this
                # departure could clear it.
                clear_s = now + taxi_s + sum(p.duration_s for p in route.phases if p.stage == 'takeoff')
                clear_s += self.psu.tuning.mixed_separation_s
                adjacent = [item['id'] for item in self._layout(pad[0]).get('fatos', ())
                            if self._same_fato(pad[0], pad[1], item['id'])]
                kept = memo['arrivals'] if memo is not None else None
                earliest = False
                if kept is not None:
                    key = (pad[0], tuple(adjacent))
                    earliest = kept.get(key, False)
                    if earliest is False:
                        earliest = kept[key] = self.psu.committed_arrival_earliest(
                            vertiport=pad[0], adjacent_fatos=adjacent)
                if earliest is False:
                    committed_arrival_conflict = self.psu.committed_arrival_conflict(
                        vertiport=pad[0], adjacent_fatos=adjacent, needed_by_s=clear_s)
                else:
                    committed_arrival_conflict = earliest is not None and earliest <= clear_s
                    if memo['check']:
                        _memo_check('arrival conflict', committed_arrival_conflict,
                                    self.psu.committed_arrival_conflict(
                                        vertiport=pad[0], adjacent_fatos=adjacent, needed_by_s=clear_s))
            waiting_plan = None
            waiting_reservation = None
            waiting_reservation_created = False
            # An automatic flight may not leave its stand until the PSU has
            # somewhere safe to hold it at the destination.  Reserving this
            # after taxi used to strand the aircraft on the departure FATO
            # when every destination bay was full, blocking both departures
            # and an adjacent arrival pad.  Do the reversible reservation
            # before issuing movement authority; commit it only with a granted
            # departure slot.
            if not blockers and not committed_arrival_conflict:
                waiting = self._build_waiting_route(aircraft, flight, route, now)
                if waiting is None:
                    aircraft.instruction = {
                        'action': 'departure_wait',
                        'reason': self._holding_wait_reason(),
                    }
                    self._decision(now, flight, 'departure_slot', 'hold',
                                   aircraft.instruction['reason'],
                                   vertiport=pad[0], fato=pad[1])
                    return
                waiting_plan, waiting_reservation, waiting_reservation_created = waiting
                route = waiting_plan
            authority = self.psu.authorize_departure(
                flight_id=flight['flight_id'], vertiport=pad[0], fato=pad[1],
                earliest_s=now+taxi_s, now_s=now, blockers=blockers,
                committed_arrival_conflict=committed_arrival_conflict)
            if authority.clearance is not None:
                self._assigned_plans[flight['flight_id']] = (flight, base_route)
            if not authority.granted:
                if waiting_reservation_created:
                    self.psu.waiting.release(flight['flight_id'])
                aircraft.instruction = {'action':'departure_wait', 'reason':authority.reason}
                if authority.blockers:
                    aircraft.instruction['blocked_by'] = sorted({
                        self.flights.get(item['flight_id'], {}).get('aircraft_id', item['flight_id'])
                        for item in authority.blockers})
                node = 'terminal_departure' if authority.blockers else 'departure_slot'
                self._decision(now, flight, node, 'hold', authority.reason,
                               vertiport=pad[0], fato=pad[1],
                               **({'blockers': list(authority.blockers)} if authority.blockers else {}))
                return
            terminal_created = (flight['flight_id'], 'departure') not in self._terminal.claims
            terminal_blockers = self._terminal.acquire(flight, route, 'departure')
            if terminal_blockers:
                if waiting_reservation_created:
                    self.psu.waiting.release(flight['flight_id'])
                aircraft.instruction = {'action': 'departure_wait', 'reason': '연계 출발 경로 점유 대기'}
                self.psu.defer_departure(flight['flight_id'], aircraft.instruction['reason'])
                return
        return {
            'aircraft': aircraft, 'flight': flight, 'route': route,
            'base_route': base_route,
            'pad': pad if self.pilots else None,
            'authority': authority if self.pilots else None,
            'waiting': waiting_reservation if self.pilots else None,
            'waiting_created': waiting_reservation_created if self.pilots else False,
            'terminal_created': terminal_created if self.pilots else False,
        }

    def _commit_departure(self, prepared, now):
        aircraft, flight, route = (prepared[key] for key in ('aircraft', 'flight', 'route'))
        if self.pilots:
            if prepared['waiting'] is not None:
                self._commit_waiting_route(prepared['waiting'], flight, route, now)
            pad = prepared['pad']
            self._decision(now, flight, 'terminal_departure', 'granted', prepared['authority'].reason,
                           vertiport=pad[0], fato=pad[1])
            self._observe_pad_occupied(pad, flight['flight_id'], now)
        self._assigned_plans.pop(flight['flight_id'], None)
        self._assignment_options.pop((flight['flight_id'], flight['departure_stand']), None)
        self._assignment_stamps.pop((flight['flight_id'], flight['departure_stand']), None)
        scenario_energy.depart(self, aircraft, flight, now)
        aircraft.flight, aircraft.route = flight, route
        if route.direct:
            self.direct_flights += 1
        aircraft.index, aircraft.elapsed = 0, 0.0
        aircraft.phase = route.phases[0].stage if route.phases else PHASE_PARKED
        aircraft.clearance, aircraft.hold = None, None
        aircraft.instruction = {}
        aircraft.passengers = flight["passengers"]
        # A new flight is a new track, and the last one's passengers are long off.
        aircraft.trail, aircraft.trail_flight = [], flight["flight_id"]
        aircraft.unloading, aircraft.departed_s = None, None
        aircraft.remember(now)
        aircraft.next_flight += 1
        self._record(now, "taxi_requested", flight, direct=route.direct)
        if self._dispatch_ground is not None:
            self._dispatch_ground = tuple(self._ground_observations())
        self._dispatch_revised(aircraft, committed=flight['flight_id'])

    @staticmethod
    def _ground_radius(aircraft):
        # Conservative physical-model footprint; never use camera/LOD scale.
        return 7.0

    def _ground_xy(self, vertiport, point):
        frame = self._layout(vertiport)['frame']
        scale = math.pi*EARTH_RADIUS_M/180
        return ((point[0]-frame['latitude'])*scale,
                (point[1]-frame['longitude'])*scale*math.cos(math.radians(frame['latitude'])))

    def _phase_ground_geometry(self, vertiport, phase):
        """Reuse static route projection, never occupancy or a taxi authority.

        Phase points and layout frames can be edited in place. An immutable
        value stamp detects those edits; one entry lives only with this phase.
        """
        frame = self._layout(vertiport)['frame']
        points = tuple(tuple(point) for point in phase.points)
        key = (frame['latitude'], frame['longitude'], points)
        cached = phase._ground_projection
        if cached is None or cached[0] != key:
            geometry = route_geometry(tuple(self._ground_xy(vertiport, p) for p in points))
            cached = phase._ground_projection = (key, geometry)
        return cached[1]

    def _ground_observations(self):
        """Where every aircraft is on the ground, kept while nothing has moved.

        Asked for once per candidate departure pad of every aircraft waiting
        on a stand, every tick -- dozens of walks over the same fleet standing
        in the same places, and a validated dataclass per aircraft per walk.
        The walk is a pure function of each aircraft's place and state, so
        that is what the stamp holds, and the walk is made again only when it
        differs: physics moved something, a manual pose landed, a flight
        changed hands. Every caller gets a list of its own.
        """
        stamp = tuple((aircraft.aircraft_id, aircraft.airborne, aircraft.phase, aircraft.vertiport,
                       (aircraft.flight['origin'], aircraft.flight['destination']) if aircraft.flight else None,
                       aircraft.latitude, aircraft.longitude, aircraft.altitude)
                      for aircraft in self.aircraft.values())
        cached = self._ground_observation_cache
        if cached is None or cached[0] != stamp:
            cached = self._ground_observation_cache = (stamp, tuple(self._ground_observations_now()))
        return list(cached[1])

    def _ground_observations_now(self):
        result = []
        for aircraft in self.aircraft.values():
            if not aircraft.airborne:
                port = (aircraft.flight['destination' if aircraft.phase == 'gate_in' else 'origin']
                        if aircraft.flight else aircraft.vertiport)
            else:
                # Low takeoff/landing and a failed aircraft near a deck are
                # still obstacles. Phase names cannot erase observed occupancy.
                candidates = (aircraft.flight['origin'],aircraft.flight['destination']) if aircraft.flight else ()
                ports = []
                for candidate in set(candidates):
                    point = self._ground_xy(candidate,(aircraft.latitude,aircraft.longitude))
                    platform = self._layout(candidate).get('platform',{})
                    radius = math.hypot(platform.get('width_m',100),platform.get('length_m',100))/2+20
                    if abs(aircraft.altitude-self._deck_height(candidate)) <= 15 and math.hypot(*point)<=radius:
                        ports.append((math.hypot(*point),candidate))
                if not ports: continue
                port = min(ports)[1]
            result.append(GroundObservation(aircraft.aircraft_id,port,
                self._ground_xy(port,(aircraft.latitude,aircraft.longitude)),self._ground_radius(aircraft)))
        return result

    def _pushback_fits(self, aircraft, path, port):
        """Conservative footprint check before admitting an off-centre manoeuvre."""
        layout=self._layout(port);corners=layout.get('platform',{}).get('corners_m',[])
        if len(corners)<3:return False
        radius=self._ground_radius(aircraft)
        points=[self._ground_xy(port,p) for p in path]
        area=sum(a[0]*b[1]-b[0]*a[1] for a,b in zip(corners,corners[1:]+corners[:1]))
        sign=1 if area>0 else -1
        for point in points:
            for a,b in zip(corners,corners[1:]+corners[:1]):
                edge=math.dist(a,b)
                if edge<1e-6:return False
                inward=sign*((b[0]-a[0])*(point[1]-a[1])-(b[1]-a[1])*(point[0]-a[0]))/edge
                if inward<radius:return False
        geometry=route_geometry(tuple(points))
        objects=[(o['center_m'],math.hypot(*o['size_m'])/2) for o in layout.get('boarding_points',())]
        objects += [(o['center_m'],o.get('radius_m',1.)) for o in layout.get('chargers',())]
        return not any(geometry.occupied_intervals(route_geometry((tuple(center),)),radius+size)
                       for center,size in objects)

    def _start_ground(self, aircraft, now):
        phase = aircraft.route.phases[aircraft.index]
        profile = phase.detail.get('ground_motion')
        pushback_applied = False
        if phase.stage=='gate_out' and profile:
            points=[(aircraft.latitude,aircraft.longitude),*[p[:2] for p in phase.points[1:]]]
            port=aircraft.flight['origin']
            boarding=aircraft.route.boarding
            if boarding and abs(ground_motion.turn_delta(aircraft.heading or 0.,profile['headings_deg'][0])) > .1:
                from digital_twin.model_library.passenger_boarding import prepare, door_spec
                # A returning aircraft can park nose-in. The shared plan was
                # built facing the taxiway, while this hatch is on the parked body.
                leg={'path':[[lon,lat,aircraft.altitude,boarding['datum']] for lat,lon in points[:2]],
                     'duration_s':0.,'ground_motion':{'times_s':[0.]}}
                try:
                    boarding=prepare(self._layout(port),boarding['gate'],boarding['count'],leg,
                                     door=door_spec(aircraft.asset_id),parked_heading=aircraft.heading or 0.,
                                     stand_position=(aircraft.longitude,aircraft.latitude))
                except ValueError:
                    # Keep demand and the hold if the actual hatch faces a blocked deck path.
                    boarding={**boarding,'walk_visible':False}
            hold=boarding['duration_s'] if boarding else 0.
            for side in (1,-1):
                candidate=ground_motion.prepare_pushback(points,aircraft.heading or 0.,max(.1,phase.speed_mps),8,side=side)
                if candidate is None:break
                path,prepared,_,duration=candidate
                if not self._pushback_fits(aircraft,path,port):continue
                delay=max(0.,hold-prepared['times_s'][0])
                prepared['times_s']=[t+delay for t in prepared['times_s']]
                duration+=delay
                detail=deepcopy(phase.detail);detail['ground_motion']=prepared
                fresh=Phase(phase.stage,phase.label,[(p[0],p[1],aircraft.altitude) for p in path],duration,phase.speed_mps,detail)
                self._replace_ground_phase(aircraft,fresh);phase=fresh;profile=prepared
                pushback_applied = True
                break
        if phase.stage == 'gate_out' and profile and not pushback_applied:
            # Keep the authored boarding/stand hold in the departure profile.
            # Re-preparing it with a generic eight-second hold would discard
            # the passenger timing and could let the aircraft roll early.
            detail = deepcopy(phase.detail)
            profile = detail['ground_motion'] = deepcopy(profile)
            leg = {'ground_motion':profile,'duration_s':phase.duration_s}
            ground_motion.align_start(leg,aircraft.heading or 0.0,start_s=hold)
            fresh = Phase(phase.stage,phase.label,phase.points,leg['duration_s'],phase.speed_mps,detail)
            self._replace_ground_phase(aircraft,fresh);phase=fresh
        if phase.stage=='gate_out' and profile:
            aircraft.route.boarding=boarding
        if not profile or aircraft.phase == 'gate_in':
            # Actual touchdown may differ slightly from the planned pad centre.
            # Start there, never jump the state onto the cached taxi geometry.
            # A chosen taxi route has already been smoothed for preview. Fit the
            # original centreline once at actual contact, not its sampled curves.
            centerline = phase.detail.get('taxi_waypoints') or phase.points
            points = [(aircraft.latitude,aircraft.longitude),*[p[:2] for p in centerline[1:]]]
            path, profile, _, duration = ground_motion.prepare(
                points, max(.1, phase.speed_mps), ground_motion.TAXI_START_STOP_HOLD_S)
            detail = deepcopy(phase.detail)
            detail['ground_motion'] = profile
            leg = {'ground_motion':profile,'duration_s':duration}
            ground_motion.align_start(leg,aircraft.heading or 0.0)
            fresh = Phase(phase.stage,phase.label,[(p[0],p[1],aircraft.altitude) for p in path],
                          leg['duration_s'],phase.speed_mps,detail)
            self._replace_ground_phase(aircraft, fresh)
            phase = fresh
        port = aircraft.flight['destination' if phase.stage=='gate_in' else 'origin']
        path = tuple(self._ground_xy(port,p) for p in phase.points)
        aircraft.ground = {'route_id':f"{aircraft.flight['flight_id']}:{phase.stage}:{aircraft.gate_revision}",
            'distance_m':0.0,'path_m':path,'length_m':route_geometry(path).length_m,
            'ready_s':0.0,'end_s':0.0,'wait_s':0.0,'requested_s':now,'vertiport':port,'authority':None}
        if skid_variant(aircraft.asset_id, aircraft.aircraft_id):
            inbound = phase.stage == 'gate_in'
            gate = ((aircraft.clearance.stand if aircraft.clearance else None) or aircraft.flight['arrival_stand']
                    if inbound else aircraft.flight['departure_stand'])
            aircraft.ground.update(carrier_gate=gate, carrier_wait_s=0.)
            aircraft.ground['boarding_s'] = 0. if inbound or not aircraft.route.boarding else aircraft.route.boarding['duration_s']
        aircraft.speed_mps = 0.0

    @staticmethod
    def _replace_ground_phase(aircraft, phase):
        previous = aircraft.route
        phases = list(previous.phases)
        phases[aircraft.index] = phase
        aircraft.route = Route(previous.key,phases,previous.arrival,previous.departure,previous.flight_model)
        aircraft.route.boarding,aircraft.route.alighting = previous.boarding,previous.alighting
        aircraft.route.direct = previous.direct

    def _ground_permissions(self, now, observations=None):
        observations = tuple(self._ground_observations()) if observations is None else observations
        self._assign_landed_gates(now, observations)
        requests = []
        for aircraft in self.aircraft.values():
            # Human-controlled position is not progress along the automatic route.
            # Keep its actual footprint in observations, but never issue an
            # automatic route authority that disagrees with the pilot's pose.
            if aircraft.external:
                self.ground_control.release(aircraft.aircraft_id)
                aircraft.ground = None
                continue
            if aircraft.phase not in ('gate_out','gate_in') or aircraft.failed or not aircraft.route or not aircraft.flight:
                continue
            if aircraft.phase=='gate_in' and aircraft.speed_mps < .01 and aircraft.clearance:
                self._ensure_arrival_gate(aircraft,now,observations)
            if (aircraft.phase == 'gate_in' and aircraft.clearance
                    and aircraft.clearance.stand is None):
                aircraft.instruction = {'action':'ground_wait',
                    'reason':'접지 순서 GATE 배정 대기', 'updated_s':now}
                continue
            if aircraft.ground is None:
                self._start_ground(aircraft,now)
            ground = aircraft.ground
            phase = aircraft.route.phases[aircraft.index]
            profile = phase.detail.get('ground_motion')
            total = profile['distances_m'][-1] if profile else 0.0
            distance = ground['distance_m']/total*ground['length_m'] if total else 0.0
            ready = not profile or ground['ready_s'] >= profile['times_s'][0]
            limit = phase.speed_mps
            if ground.get('carrier_gate'):
                carrier = ground.get('carrier')
                ready = ready and carrier is not None and carrier.phase == 'loaded'
                limit = min(limit, CARRY_MPS)
            requests.append(GroundRequest(aircraft.aircraft_id,aircraft.flight['flight_id'],ground['vertiport'],
                ground['route_id'],ground['path_m'],distance,aircraft.speed_mps,
                limit if ready else 0.0,self._ground_radius(aircraft),ground['requested_s'],
                aircraft.phase=='gate_in'))
        # The unloaded robot is independent traffic. Once coupled it fits inside the aircraft footprint.
        empty = []
        for aircraft in self.aircraft.values():
            g = aircraft.ground
            job = g and g.get('carrier')
            if job and job.phase in ('approach','clear'):
                empty.append(GroundObservation('KADA:'+job.equipment, g['vertiport'], job.run.at(job.elapsed)[0],
                                               EMPTY_RADIUS_M, job.run.corridor.points, *job.run.remaining(job.elapsed)))
        observations += tuple(empty)
        authorities = self.ground_control.authorize(requests,observations,now)
        # Keep the limits as issued at this tick, even if the other aircraft
        # takes its step before a carrier asks to enter the same lane.
        for request in requests:
            authority = authorities.get(request.aircraft_id)
            self.aircraft[request.aircraft_id].ground['taxi_grant'] = (
                (request.distance_m, authority.stop_distance_m)
                if authority and (authority.speed_limit_mps > 0 or request.speed_mps > 0) else None)
        for aircraft in self.aircraft.values():
            if aircraft.ground:
                aircraft.ground['authority'] = authorities.get(aircraft.aircraft_id)
        self._dispatch_carriers(now, observations)

    def _departure_merge_clear(self, aircraft, now):
        """Ask the pilot while still on the pad, before consuming the takeoff clearance."""
        check = getattr(self.pilots, 'departure_traffic', None)
        if check is None or aircraft.external:
            return True

        def climb_end(route):
            return next((p.points[-1] for p in route.phases if p.stage == 'climb' and p.points), None)

        def observations():
            for other in self.aircraft.values():
                if (other is aircraft or other.phase not in ('takeoff', 'climb')
                        or not (other.pilot_active or other.external) or not other.flight
                        or other.flight['origin'] != aircraft.flight['origin'] or not other.route):
                    continue
                end = climb_end(other.route)
                if end is not None:
                    yield dict(aircraft_id=other.aircraft_id, flight_id=other.flight['flight_id'],
                               position=(other.latitude, other.longitude, other.altitude), climb_end=end)

        end = climb_end(aircraft.route)
        if end is None:
            return True
        pad = aircraft.route.phases[aircraft.index].points[-1]
        blockers = check(pad, end, observations(), self.policy['pilot'])
        previous = aircraft.instruction.get('merge_traffic', ())
        if blockers:
            ids = [b['aircraft_id'] for b in blockers]
            reason = '공통 상승 경로 선행기 이탈 대기'
            if ids != previous:
                self._record(now, 'traffic_advisory', aircraft.flight, role='pic', action='yield',
                             outcome='hold', traffic_id=ids[0], reason=reason, blockers=blockers)
            aircraft.instruction = dict(action='departure_wait', reason=reason, blocked_by=ids,
                                        merge_traffic=ids, updated_s=now)
            return False
        if previous:
            self._record(now, 'traffic_advisory', aircraft.flight, role='pic', action='clear',
                         reason='공통 상승 경로 출발 간격 확보')
            aircraft.instruction = {}
        return True

    def _carrier_traffic(self, aircraft, observations):
        port = aircraft.ground['vertiport']
        for observation in observations or ():
            if observation.vertiport_id == port and observation.aircraft_id != aircraft.aircraft_id:
                yield observation.aircraft_id, route_geometry((observation.point_m,)), observation.radius_m, 0., 0.
        for other in self.aircraft.values():
            g = other.ground
            if not g or other is aircraft or g['vertiport'] != port:
                continue
            if g.get('taxi_grant'):
                yield other.aircraft_id, route_geometry(g['path_m']), self._ground_radius(other), *g['taxi_grant']
            job = g.get('carrier')
            if job and job.phase in ('approach', 'clear'):
                yield 'KADA:'+job.equipment, job.run.corridor, EMPTY_RADIUS_M, *job.run.remaining(job.elapsed)

    def carrier_homes(self, port):
        if port not in self._carrier_bays:
            self._carrier_bays[port] = carrier_bays(port, self._layout(port))
        return self._carrier_bays[port]

    def _carrier_requests(self, port=None):
        return sorted((a for a in self.aircraft.values() if a.ground and a.ground.get('carrier_gate')
                       and (port is None or a.ground['vertiport'] == port)),
                      key=lambda a: (a.phase != 'gate_in', a.ground['requested_s'], a.aircraft_id))

    def _dispatch_carriers(self, now, observations):
        # First occupied FATO, then gate; FIFO within each class. A blocked
        # crossing never reserves a free unit or holds up a feasible dispatch.
        requests = self._carrier_requests()
        busy = {a.ground['equipment'] for a in requests if a.ground.get('carrier')}
        for a in requests:
            g = a.ground
            if g.get('carrier') or not g.get('authority') or a.failed:
                continue
            port = g['vertiport']
            homes = self.carrier_homes(port)
            jobs = g.setdefault('candidates', {})
            choices = []
            for key, home in homes.items():
                if key in busy:
                    continue
                if key not in jobs:
                    try:
                        jobs[key] = SkidTransfer(key, g['path_m'], a.phase == 'gate_in', a.heading or 0.,
                                                 self._layout(port), home=home, board=g['boarding_s'] > 0.)
                    except CarrierRouteUnavailable:
                        jobs[key] = None
                if jobs[key] is not None:
                    choices.append((jobs[key].run.corridor.length_m, key))
            traffic = tuple(self._carrier_traffic(a, observations)) if choices else ()
            blockers = set()
            for _, key in sorted(choices):
                job = jobs[key]
                blocked = job.run.blocked_by(traffic)
                if blocked:
                    blockers.update(blocked)
                    continue
                g.update(equipment=key, carrier=job, carrier_assigned_s=now)
                del g['candidates']
                busy.add(key)
                a.instruction = dict(action='carrier_approach', reason='KADA 지상 이동장비', updated_s=now)
                self._record(now, 'carrier_dispatch', a.flight, equipment=key, vertiport=port,
                             wait_s=round(g['carrier_wait_s'], 1))
                break
            else:
                reason = 'KADA 지상 이동장비 통과 대기' if blockers else 'KADA 지상 이동장비 배차 대기'
                if len(jobs) == len(homes) and not any(jobs.values()):
                    reason = '장비 출동과 복귀 유도로 연결을 확인하세요.'
                a.instruction = dict(action='ground_wait', updated_s=now, reason=reason,
                                     blocked_by=sorted(blockers or (busy & homes.keys())))

    def carrier_status(self, port):
        """Read-only deck projection of the same assignments that move the aircraft."""
        now = self.time_s
        waiting, working = [], {}
        for a in self._carrier_requests(port):
            g = a.ground
            job = g.get('carrier')
            end = (a.route.arrival if a.phase == 'gate_in' else a.route.departure) or {}
            row = dict(flight_id=a.flight['flight_id'], aircraft_id=a.aircraft_id, gate=g['carrier_gate'],
                       fato=end.get('fato') or a.flight.get('arrival_fato' if a.phase == 'gate_in' else 'departure_fato'),
                       inbound=a.phase == 'gate_in', wait_s=round(g['carrier_wait_s'], 1),
                       reason=a.instruction.get('reason') if a.instruction.get('action') == 'ground_wait' else None)
            if job:
                point = self._ground_xy(port, (a.latitude, a.longitude))
                working[job.equipment] = dict(row, phase=job.phase, busy_s=round(now-g['carrier_assigned_s'], 1),
                                              **job.deck_position(point, a.heading or 0., g['distance_m']))
            else:
                waiting.append(row)
        units = []
        for key, ((north, east), _, heading) in self.carrier_homes(port).items():
            idle = dict(phase='parked', position_m=[east, north], heading_deg=heading, remaining_m=[])
            units.append(dict(equipment=key, home_m=[east, north], **working.get(key, idle)))
        return dict(units=units, queue=waiting)

    def _service_skids(self, aircraft, now, step, observations):
        ground = aircraft.ground
        job = ground.get('carrier')
        if job is None:
            ground['carrier_wait_s'] += step
            ground['wait_s'] += step
            return True
        equipment = job.equipment
        if job.phase in ('loaded','parked'):
            return False
        if job.phase == 'secured':
            # Lock the shoes at deck height. The cabin doors close before lifting.
            aircraft.elapsed = ground['ready_s'] = min(ground['boarding_s'], ground['ready_s'] + step)
            if ground['ready_s'] >= ground['boarding_s']:
                job.phase = 'lift'
                self._record(now, 'carrier_lift', aircraft.flight, equipment=equipment)
            aircraft.instruction = dict(action='carrier_'+job.phase, reason='KADA 지상 이동장비', updated_s=now)
            return True
        if job.phase == 'release' and job.elapsed + step >= job.duration:
            blocked = job.run.blocked_by(self._carrier_traffic(aircraft, observations))
            if blocked:
                job.elapsed = job.duration
                ground['wait_s'] += step
                aircraft.instruction = dict(action='ground_wait', reason='KADA 지상 이동장비 통과 대기',
                                            blocked_by=list(blocked), updated_s=now)
                return True
        obstacles = [(o.point_m, o.radius_m) for o in observations or ()
                     if o.vertiport_id == ground['vertiport'] and o.aircraft_id != aircraft.aircraft_id]
        for other in self.aircraft.values():
            g = other.ground
            other_job = g and g.get('carrier')
            if other_job and g is not ground and g['vertiport'] == ground['vertiport'] and other_job.phase in ('approach','clear'):
                obstacles.append((other_job.run.at(other_job.elapsed)[0], EMPTY_RADIUS_M))
        before = job.phase
        job.advance(step, obstacles)
        aircraft.instruction = dict(action='carrier_'+job.phase, reason='KADA 지상 이동장비', updated_s=now)
        if job.phase != before:
            self._record(now, 'carrier_'+job.phase, aircraft.flight, equipment=equipment)
        return True

    def _fly_ground(self, aircraft, now, step,ground_observations=None):
        ground = aircraft.ground
        phase = aircraft.route.phases[aircraft.index]
        if ground is None: return  # A new phase waits for the next fleet permission.
        authority = ground.get('authority')
        if authority is None or authority.route_id != ground['route_id']:
            return
        if ground.get('carrier_gate') and self._service_skids(aircraft, now, step, ground_observations):
            return
        profile = phase.detail.get('ground_motion')
        carrier = ground.get('carrier')
        if carrier and carrier.phase == 'parked':
            done = True
        elif aircraft.instruction.get('merge_traffic'):
            # Remain on the occupied pad. The taxi profile has already finished.
            done = True
        elif not profile:
            ground['end_s'] += step
            done = ground['end_s'] >= phase.duration_s
        else:
            total = profile['distances_m'][-1]
            initial_hold = profile['times_s'][0]
            if ground['ready_s'] < initial_hold:
                ground['ready_s'] = min(initial_hold,ground['ready_s']+step)
                aircraft.elapsed = ground['ready_s']
                heading = ground_motion.heading_at(profile,0,ground['ready_s'])
                if heading is not None: aircraft.heading = heading
                return
            stop = authority.stop_distance_m/max(ground['length_m'],1e-12)*total
            try:
                ground['distance_m'],aircraft.speed_mps = ground_motion.advance(profile,
                    ground['distance_m'],aircraft.speed_mps,stop,authority.speed_limit_mps,step)
            except ValueError as problem:
                # Do not hide an inconsistent authority with a position jump.
                aircraft.failed = True
                aircraft.instruction = {'action':'ground_wait','reason':'지상 이동권 불일치: '+str(problem),
                                        'blocked_by':list(authority.blocked_by),'updated_s':now}
                self.problems.append(aircraft.aircraft_id+': '+str(problem))
                self._record(now,'ground_control_failed',aircraft.flight,reason=str(problem))
                return
            fraction = ground['distance_m']/total
            aircraft.elapsed = ground_motion.time_at_distance(profile,ground['distance_m'])
            aircraft.place(*phase.at_fraction(fraction,aircraft.elapsed),step=step)
            self._observe_ground_departure(aircraft,now)
            limited = stop < total-1e-5
            if limited and aircraft.speed_mps < .1: ground['wait_s'] += step
            action = 'ground_wait' if limited else 'ground_taxi'
            reason = authority.reason or '허가된 지상 경로 이동'
            prior = (aircraft.instruction.get('action'),aircraft.instruction.get('reason'))
            aircraft.instruction = {'action':action,'reason':reason,'blocked_by':list(authority.blocked_by),
                'stop_distance_m':round(stop,2),'distance_m':round(ground['distance_m'],2),
                'wait_seconds':round(ground['wait_s'],1),'route_id':ground['route_id'],'updated_s':now}
            if prior != (action,reason):
                self._record(now,'ground_decision',aircraft.flight,role='verti_c',action=action,reason=reason,
                             blocked_by=list(authority.blocked_by),route_id=ground['route_id'])
            if ground['distance_m'] >= total-1e-7 and aircraft.speed_mps < .001:
                ground['end_s'] += step
            aircraft.elapsed += ground['end_s']
            done = ground['end_s'] >= max(.1,phase.duration_s-profile['times_s'][-1])
        aircraft.remember(now)
        self._ask_psu(aircraft,now)
        if not done: return
        if carrier and carrier.phase == 'loaded':
            carrier.unload(aircraft.heading or 0.)
            return
        if phase.stage == 'gate_out' and not self._departure_merge_clear(aircraft, now):
            return
        self.ground_control.release(aircraft.aircraft_id,ground['route_id'])
        aircraft.ground = None
        aircraft.instruction = {}
        if aircraft.index+1 >= len(aircraft.route.phases):
            return self._arrive(aircraft,now)
        aircraft.index += 1
        aircraft.elapsed = 0.0
        aircraft.phase = aircraft.route.phases[aircraft.index].stage
        if self.pilots and aircraft.airborne:
            self._fly_native(aircraft,now,0.0,ground_observations)

    def _observe_ground_departure(self, aircraft, now):
        """Movement start and physical stand clearance are different events."""
        if aircraft.phase != 'gate_out' or aircraft.flight is None:
            return
        flight = aircraft.flight
        layout = self._layout(flight['origin'])
        gate = next((g for g in layout.get('gates', ()) if g['id'] == flight['departure_stand']), None)
        if gate is None:
            raise ValueError(f"{flight['origin']}: Gate {flight['departure_stand']}가 실제 레이아웃에 없습니다")
        center = flight_plan._local_to_global(layout['frame'], *gate['center_m'])
        distance = flight_plan.haversine_m(center, (aircraft.latitude, aircraft.longitude))
        if aircraft.departed_s is None and distance > .01:
            aircraft.departed_s = now
            self._record(now, 'off_block', flight, delay_s=round(now-flight['off_block_s'], 1),
                         **({'carrier_wait_s':round(aircraft.ground['carrier_wait_s'],1),
                             'equipment':aircraft.ground['equipment']} if aircraft.ground and aircraft.ground.get('equipment') else {}),
                         direct=aircraft.route.direct)
        if (distance >= float(gate.get('radius_m', 7.2)) + self._ground_radius(aircraft) and
                self.psu._stands.occupant(flight['origin'], flight['departure_stand']) == aircraft.aircraft_id):
            self.psu.leave_stand(flight['origin'], flight['departure_stand'], aircraft.aircraft_id)
            self._record(now, 'stand_cleared', flight, stand=flight['departure_stand'])

    def _fly(self, aircraft, now, step,ground_observations=None):
        route, flight = aircraft.route, aircraft.flight
        if route is None or flight is None:
            aircraft.phase = PHASE_PARKED
            return
        if self.ground_control and aircraft.phase in ('gate_out','gate_in'):
            return self._fly_ground(aircraft,now,step,ground_observations)
        if self.pilots and aircraft.phase not in GROUND_PHASES:
            return self._fly_native(aircraft, now, step,ground_observations)
        aircraft.elapsed += step
        self._ask_psu(aircraft, now)
        route = aircraft.route
        while aircraft.index < len(route.phases) and aircraft.elapsed >= route.phases[aircraft.index].duration_s:
            # Rehearsal uses the same observed gate/exit permission. A scheduled
            # finite wait is not evidence that the occupied gate became free.
            current = route.phases[aircraft.index]
            if current.stage == 'gate_out' and not self._departure_merge_clear(aircraft, now):
                aircraft.elapsed = current.duration_s
                break
            if self.ground_control and current.stage == HOLD:
                ready = self._ensure_arrival_gate(aircraft,now,ground_observations)
                route = aircraft.route
                if not ready:
                    aircraft.elapsed = current.duration_s
                    aircraft.hold_seconds += step
                    aircraft.instruction = {'clearance':'hold','clearance_reason':aircraft.clearance.gate_reason}
                    break
                aircraft.instruction = {'clearance':'approach','clearance_reason':'주기장과 도착 출구 확보'}
            aircraft.elapsed -= route.phases[aircraft.index].duration_s
            finished = route.phases[aircraft.index]
            aircraft.index += 1
            hold = self._hold_phases(aircraft, finished, now,ground_observations)
            route = aircraft.route
            if hold:
                return self._enter_hold(aircraft, hold, now)
            if aircraft.index >= len(route.phases):
                return self._arrive(aircraft, now)
            aircraft.phase = route.phases[aircraft.index].stage
            if self.pilots and aircraft.phase not in GROUND_PHASES:
                return self._fly_native(aircraft, now, 0.0,ground_observations)
            if finished.stage == "landing":
                self.psu.mark_used(flight['flight_id'], psu_sequencing.ARRIVAL, now)
                self._release_arrival_pad(aircraft, now)
                self._record(now, "touchdown", flight, hold_s=round(aircraft.hold_seconds, 1))
        if aircraft.index < len(route.phases):
            phase = route.phases[aircraft.index]
            latitude, longitude, altitude, heading = phase.at(aircraft.elapsed)
            # The step is what makes the height change a rate: a climb walked
            # along a phase is still a climb, and an extrapolation of this
            # aircraft has to be able to see it.
            aircraft.place(latitude, longitude, altitude, heading, step)
            aircraft.speed_mps = (ground_motion.at(phase.detail["ground_motion"], aircraft.elapsed)[1]
                                  if phase.detail.get("ground_motion") else phase.speed_mps)
            aircraft.phase = phase.stage
            self._observe_ground_departure(aircraft, now)
            aircraft.remember(now)

    def _fly_native(self, aircraft, now, step,ground_observations=None):
        """Flight state is observed from the native runtime, never Phase.at()."""
        try:
            if not aircraft.pilot_active:
                if not self._prepare_waiting_route(aircraft,now):return
                self.pilots.start(aircraft.aircraft_id, aircraft.route, aircraft.heading)
                aircraft.pilot_active = True
                self.psu.mark_used(aircraft.flight['flight_id'], psu_sequencing.DEPARTURE, now)
                self._record(now, 'takeoff', aircraft.flight)
            self._ask_psu(aircraft, now)
            clearance, target = aircraft.clearance, None
            arrival_allocation.review(self,aircraft,now,ground_observations)
            guidance=aircraft.telemetry.get('guidance') or {}
            landing_locked=guidance.get('available') and guidance.get('landing_yaw_mutable') is False
            if clearance and clearance.stand is None and not self.ground_control:
                previous = clearance.stand
                self.psu.reconsider_arrival(aircraft.flight["flight_id"], now)
                if previous != clearance.stand:
                    self._retarget_arrival_gate(aircraft, clearance.stand)
            route = aircraft.route
            rules = self.policy['psu']
            predictive = rules['predictive_arrivals']
            before_descent = aircraft.index < (route.descent_index or 0)
            approach_committed = bool(clearance and not before_descent and
                clearance.approach_started_s is not None)
            near_entry = self._near_queue_entry(aircraft)
            # Receiving an approach sequence several minutes out is not the
            # same as physically starting approach. Until the aircraft is near
            # the authored entry it keeps flying the route; committing early
            # turns the preplanned contingency bay into an active hold and
            # stacks every delayed arrival on the same remote waypoint.
            if clearance and (not before_descent or near_entry):
                remaining = self._remaining_native(aircraft)
                # As in _refresh_predictions: the flag is computed only where
                # the gate check reads the deadline, except for a pilot's pose.
                final = self._at_final_gate(aircraft) if aircraft.external else None
                egress = clearance.final_authorized_s is not None or not self.ground_control or self._ensure_arrival_gate(aircraft,now,ground_observations,
                    clear_by=lambda: now+remaining-rules['prediction_buffer_s'] if predictive and not (
                        self._at_final_gate(aircraft) if final is None else final) else None)
                route = aircraft.route
                # A gate change is never a command to move a descending aircraft
                # sideways. Recheck before final entry; finish committed vertical
                # contact and let ground authority handle a newly blocked exit.
                if (aircraft.telemetry.get('guidance') or {}).get('reason')=='vertical_landing':
                    egress = True
                pad = (aircraft.flight['destination'], route.arrival.get('fato') or aircraft.flight['arrival_fato'])
                departure_capacity = self._arrival_departure_capacity(
                    pad[0], pad[1], aircraft.flight['flight_id'], now)
                occupied = (not self.psu.fato_usable(*pad, aircraft.flight['flight_id'], now_s=now)
                            if self.psu.resource_monitor is not None else
                            self._active_pad_owner(pad) not in (None, aircraft.flight['flight_id']))
                occupied = occupied or any(place==pad[0] and owner!=aircraft.flight['flight_id']
                    and self._same_fato(place,pad[1],other) and self.flights.get(owner,{}).get('origin')==place
                    for (place,other),owner in self._active_pad_items())
                remaining = self._remaining_native(aircraft)
                final = self._at_final_gate(aircraft) or (
                    occupied and self._under_active_final(aircraft, pad))
                terminal_route = self._arrival_authority_route(route)
                terminal_blockers = self._terminal.blockers(aircraft.flight, terminal_route, 'arrival')
                # Reserve the initial approach even when it arrived first.
                # Previously a departure had to exist already to keep the
                # distant arrival from locking the entire terminal volume.
                if predictive and not final:
                    entry = self._arrival_entry_route(aircraft,remaining)
                    if entry is not None and not self._terminal.blockers(aircraft.flight,entry,'arrival'):
                        terminal_route, terminal_blockers = entry, []
                clearance.approach_mode = 'initial' if terminal_route.key != self._arrival_authority_route(route).key else 'full'
                if predictive:
                    # ETA grants entry only. Actual pad occupancy is authoritative
                    # at the final gate, even when a preceding ETA was optimistic.
                    ahead = (False if clearance.final_authorized_s is not None else
                        _arrival_ahead(clearance,
                            self.psu.clearances(kind=psu_sequencing.ARRIVAL, active_only=True),
                            pad[0], pad[1]))
                    permitted = not (final and (occupied or ahead or not departure_capacity.granted)) and egress and not terminal_blockers and aircraft.instruction.get('action') not in ('yield','wait_clear') and self._queue_return_clear(aircraft) and self.psu.begin_approach(aircraft.flight['flight_id'], now,
                        headway_s=rules['approach_headway_s'], capacity=rules['approach_capacity'])
                    waiting = not permitted or (final and (occupied or ahead or not departure_capacity.granted))
                else:
                    landing_s = route.phases[route.landing_index].duration_s
                    waiting = (clearance.state == 'refused' or clearance.stand is None or occupied
                               or now < (clearance.cleared_s or now)-landing_s)
                traffic_wait = aircraft.instruction.get('action') in ('yield', 'wait_clear')
                separating = bool(aircraft.hold and aircraft.hold.get('separation') and
                    (math.hypot((aircraft.hold['fix'][0]-aircraft.latitude)*111320,
                        (aircraft.hold['fix'][1]-aircraft.longitude)*111320*math.cos(math.radians(aircraft.latitude))) > 8
                     or aircraft.speed_mps > 1))
                if aircraft.flight['flight_id'] in self.psu.waiting.reservations:
                    # The reserved bay has its own checked movement. A pilot's
                    # yield command activates that movement rather than
                    # pinning the follower on the common entry. The transfer
                    # itself remains subject to the queue path safety check.
                    traffic_wait = traffic_wait or not self._queue_return_clear(aircraft)
                    separating = False
                traffic_wait = traffic_wait or separating
                waiting = waiting or traffic_wait or bool(terminal_blockers) or not egress
                if landing_locked:
                    # Vertical contact owns this column. A following bay must
                    # not send the committed landing back into the queue.
                    waiting = occupied or bool(terminal_blockers) or traffic_wait
                if not waiting and final and not self._commit_final_arrival(aircraft, pad, now):
                    waiting = occupied = True
                if not waiting:
                    self._terminal.acquire(aircraft.flight, terminal_route, 'arrival')
                wait_reason = (clearance.gate_reason if not egress else self._terminal_wait_reason(terminal_blockers) if terminal_blockers else
                    ('최종 패드 점유 대기' if final and occupied else
                     departure_capacity.reason if final and not departure_capacity.granted else
                     '주변 교통 분리 대기' if traffic_wait else clearance.reason if waiting else '접근 경로 확보'))
                self._decision(now, aircraft.flight, 'terminal_arrival', 'hold' if waiting else 'granted',
                    wait_reason,
                    vertiport=pad[0], fato=pad[1], blockers=terminal_blockers,
                    traffic_id=aircraft.instruction.get('traffic_id'),traffic_action=aircraft.instruction.get('action'),
                    separation_active=separating,
                    departure_capacity_required=departure_capacity.required,
                    departure_capacity_after=departure_capacity.available_after,
                    pending_departures=list(departure_capacity.pending_departures))
                # Crossing traffic can temporarily interrupt an already granted
                # merge. Brake there with the arrival authority retained; commanding
                # another 480 m trip to the bay caused repeated return/retreat
                # cycles. Lost pad/egress authority still uses the normal bay.
                pause_return = (waiting and traffic_wait and egress and not terminal_blockers
                    and not (final and (occupied or (predictive and ahead))))
                queued, queue_target = self._queue_instruction(aircraft, waiting, now, step,
                    hold_reason=wait_reason,pause_return=pause_return)
                if queued:
                    target = queue_target
                elif waiting:
                    checked_separation = hasattr(self.pilots,'separation_candidates')
                    escape = None
                    if (checked_separation and aircraft.instruction.get('action')=='yield'
                            and not (aircraft.hold or {}).get('separation')
                            and not self._holding_above_final(aircraft)
                            and now-(aircraft.hold or {}).get('separation_checked_s',-float('inf')) >= 2):
                        escape = self._separation_fix(aircraft)
                        if aircraft.hold is not None:
                            aircraft.hold['separation_checked_s'] = now
                    relocate = (aircraft.hold is not None and aircraft.hold.get('slot') is None
                                and not aircraft.hold.get('separation') and
                                (not final or checked_separation) and aircraft.instruction.get('action') == 'yield')
                    if checked_separation:
                        relocate = aircraft.hold is not None and escape is not None
                    if aircraft.hold is None or relocate:
                        entry = (aircraft.latitude, aircraft.longitude, aircraft.altitude)
                        if escape:
                            target, slot = escape, None
                        elif (getattr(self,'obstacles',None) is not None or final or approach_committed or before_descent
                              or aircraft.instruction.get('action') == 'wait_clear'
                              or checked_separation and aircraft.instruction.get('action')=='yield'):
                            # No excursion back through a following approach on
                            # short final. Brake at the current altitude/position.
                            target, slot = entry, None
                        else:
                            target, slot = self._holding_fix(aircraft.flight['destination'], entry)
                        aircraft.hold = {'fix': target, 'slot': slot, 'entered_s': now,'separation_checked_s':now}
                        if escape:
                            aircraft.hold['separation'] = True
                            self._record(now,'approach_separation',aircraft.flight,reason='관측 교통과 지형 확인 후 수평 분리 이동',
                                traffic_id=aircraft.instruction.get('traffic_id'),target=list(target))
                        self._holds.setdefault(aircraft.flight['destination'], {})[aircraft.aircraft_id] = aircraft.hold
                        self._record(now, 'hold', aircraft.flight, sequence=clearance.sequence)
                    if aircraft.hold.get('separation'):
                        own, rows = self._separation_observations(aircraft)
                        if not self.pilots.separation_clear(own,aircraft.hold['fix'],rows,self.policy['pilot']):
                            aircraft.hold['fix'] = (aircraft.latitude,aircraft.longitude,aircraft.altitude)
                            aircraft.hold.pop('separation',None)
                            self._record(now,'approach_separation_stopped',aircraft.flight,reason='분리 경로 재검증 실패, 현 위치 대기')
                    target = aircraft.hold['fix']
                    aircraft.hold_seconds += step
                    aircraft.instruction = dict(aircraft.instruction, clearance='hold',
                        clearance_reason='분리 지점 이동 완료 확인' if separating else clearance.gate_reason if not egress else
                        self._terminal_wait_reason(terminal_blockers) if terminal_blockers else
                        '최종 패드 점유 확인' if final and occupied else
                        departure_capacity.reason if final and not departure_capacity.granted else
                        aircraft.instruction.get('reason','주변 교통 분리 대기') if traffic_wait else
                        '선행 착륙 완료 대기' if predictive and final and ahead else clearance.reason)
                else:
                    aircraft.instruction = dict(aircraft.instruction, clearance='land' if final else 'approach',
                        clearance_reason=clearance.gate_reason if clearance.landing_staging else
                        '초기 접근 허가, 공용 최종 구간 재확인' if clearance.approach_mode=='initial' else
                        '최종 패드 확보' if final else '예측 도착 슬롯에 맞춰 접근')
                    if aircraft.hold is not None:
                        self._holds.get(aircraft.flight['destination'], {}).pop(aircraft.aircraft_id, None)
                        aircraft.hold = None
                        self._record(now, 'hold_released', aircraft.flight)
            if hasattr(self.pilots, 'set_traffic'):
                self.pilots.set_traffic(aircraft.aircraft_id, aircraft.instruction)
            if getattr(self, "_native_batch", None) is not None:
                future = self._submit_native(aircraft.aircraft_id, step, target)
                self._native_batch.append((aircraft, route, target, future))
                return
            self._observe_native(aircraft, route, target,
                                 self.pilots.advance(aircraft.aircraft_id, step, target), now)
        except (RuntimeError, ValueError, OSError) as problem:
            self._native_failed(aircraft, now, problem)

    def _warm_entry_estimates(self, on_prepare=None):
        # Cheap nominal ETA preparation; no native rehearsal or clock advance.
        if not hasattr(self.pilots,'estimate_to_entry'):return
        candidates = [a for a in self.aircraft.values() if a.flights and a.flights[0] in self.flights]
        if hasattr(self.pilots,'estimate_many'):
            # Cache every pad pair the first departure may choose. The pilot
            # estimates route geometry/performance without integrating flight;
            # later cache misses are also cheap and never hold a departure.
            requests=[]
            rehearsed=set()
            for index, aircraft in enumerate(candidates):
                if on_prepare:
                    on_prepare('initialize', index, len(candidates))
                flight=dict(self.flights[aircraft.flights[0]],departure_stand=aircraft.stand)
                options=getattr(self,'_assignment_options',None)
                routes=[]
                if options is not None:
                    key=(flight['flight_id'],flight['departure_stand'])
                    try:
                        if key not in options:
                            options[key]=fato_assignment.options(self,flight)
                        routes=[route for _candidate,route in options[key][0]]
                    except (RuntimeError,ValueError,OSError,KeyError):
                        routes=[]
                if not routes:
                    try:
                        routes=[self.route(flight)]
                    except (RuntimeError,ValueError,OSError):
                        continue
                added=False
                for route in routes:
                    if route.descent_index is None:continue
                    ground=next((p for p in route.phases if p.stage=='gate_out'),None)
                    heading=ground.at_fraction(1.)[3] if ground else aircraft.heading
                    if id(route) in rehearsed:continue
                    rehearsed.add(id(route))
                    requests.append((route,heading))
                    added=True
                if added:rehearsed.add(aircraft.aircraft_id)
            if on_prepare:
                on_prepare('initialize', len(candidates), len(candidates))
            # Count unique route estimates, not aircraft or precision flights.
            self.pilots.estimate_many(requests,
                on_progress=(lambda done,total:on_prepare('forecast',done,total)) if on_prepare else None)
            if on_prepare and not requests:on_prepare('forecast',len(candidates),len(candidates))
            return
        if on_prepare:on_prepare('forecast', 0, len(candidates))
        for index, aircraft in enumerate(candidates, 1):
            flight=self.flights[aircraft.flights[0]]
            try:
                route=self.route(dict(flight,departure_stand=aircraft.stand))
                if route.descent_index is None:continue
                ground=next((p for p in route.phases if p.stage=='gate_out'),None)
                self.pilots.estimate_to_entry(route,ground.at_fraction(1.)[3] if ground else aircraft.heading)
            except (RuntimeError,ValueError,OSError):
                # A forecast failure is not an observed flight failure. The
                # admission path uses its explicit conservative timing fallback.
                continue

            finally:
                if on_prepare:on_prepare('forecast', index, len(candidates))

    def _preview_arrival_entry(self, aircraft, flight, route, now, *, cached_only=False,
                               mature_booking=None):
        """Read the admission queue without booking or freezing a candidate route."""
        if route.descent_index is None:
            return {'key': (flight['destination'],), 'entry_s': now, 'departure_s': now}
        # One queue per arrival pad, not per port: a vertiport with two landing
        # FATOs takes two arrivals side by side. Keyed by the port alone, as it
        # was, every extra FATO the operator laid out changed nothing about how
        # many aircraft could come in. The pad's own timeline and the adjacent-
        # pad check still say whether the landing itself is safe.
        fato=(route.arrival or {}).get('fato') or flight.get('arrival_fato')
        key=(flight['destination'],fato) if self.policy['psu'].get('entry_per_fato',True) and fato else (flight['destination'],)
        # In a dispatch pass what this reads from the route alone is kept per route.
        memo=self._dispatch_memo if cached_only else None
        shape=self._dispatch_route_shape(memo,route) if memo is not None else None
        lead=60.+1.5*sum(p.duration_s for p in route.phases[:route.descent_index]) if shape is None else shape[0]
        # Candidate enumeration must not run a native rehearsal per pad pair.
        # Use a prepared estimate where available; otherwise the existing
        # conservative duration fallback. Admission still requests its estimate.
        estimator=getattr(self.pilots,'cached_entry_estimate' if cached_only else 'estimate_to_entry',None)
        if estimator:
            ground=next((p for p in route.phases if p.stage=='gate_out'),None) if shape is None else shape[1]
            heading=(ground.at_fraction(1.)[3] if shape is None else shape[2]) if ground else aircraft.heading
            estimate=estimator(route,heading)
            if estimate is not None:lead=(ground.duration_s if ground else 0.)+estimate
        # Compare touchdown demand: two different approaches can reach their
        # entry fixes at separated times but still need the same pad together.
        offset=(sum(p.duration_s for p in route.phases if p.stage in ('descent','landing'))
                if shape is None else shape[3])
        desired=now+lead+offset;touchdown=desired
        spacing=decision_policy.psu_entry_spacing(self.policy['psu'], self.psu.tuning.landing_separation_s)
        others={}
        passed_own=False
        # The aircraft being previewed always yields -- it is never allowed to
        # displace anyone -- so whatever is in `others` pushes it later. For a
        # hand-flown aircraft that meant queueing behind every other aircraft
        # still standing on its own stand, and since those are forecasts rather
        # than traffic, each recomputation found more of them and moved the
        # pilot's departure further away while they sat at the gate watching it.
        # It still yields to everything actually flying, which is the loop below.
        # Same rule as the arrival sequencer's, and the same switch governs both.
        waiting_only=bool(aircraft.external) and self.psu.tuning.manual_arrival_priority
        # A shared terminal with reserve priority admits automatic departures
        # behind traffic that has physically started, even when a later booking
        # left its stand first. Parked forecasts alone never impose this rule.
        protect_stream=(len(key)==1 and not aircraft.external
                        and self.policy['psu']['arrival_sequence_policy']=='reserve')
        # A mature booking reads no other booking: the loop would only pass its own.
        for owner,item in (self._entry_forecasts.items() if mature_booking is None else ()):
            if owner==flight['flight_id']:
                passed_own=True
                continue
            # Once this flight's promised ground-release time has arrived, an
            # older aircraft which is still parked no longer owns the next
            # arrival instant.  Keeping that stale projection here moves the
            # mature flight to the back every tick: it waits, the older parked
            # flight is projected from the new ``now``, and both move again.
            # Actual taxiing/airborne traffic is added below and still wins.
            if mature_booking is not None:
                continue
            # A later parked reservation cannot repeatedly move the mature
            # head to the tail. Actual traffic below always takes precedence.
            if passed_own or item['key']!=key or waiting_only:continue
            landing_offset=item.get('landing_offset_s',offset)
            # An older aircraft still on its stand cannot arrive in the past.
            # Protect its earliest *current* arrival, rather than allowing new
            # departures to fly into a stale reservation and then displace it
            # as observed traffic when its pilot asks again. Active aircraft
            # below replace this projection with their actual remaining travel.
            travel=item['entry_s']+landing_offset-item['departure_s']
            others[owner]=max(item['entry_s']+landing_offset,now+travel)
        # In a dispatch pass only the aircraft still flying to this queue can
        # add to it, and only landed ones remove a booking; both are kept per
        # pass in fleet order (`_dispatch_arrival_queues`).
        fleet=None
        if memo is not None:
            landed,queues=self._dispatch_arrival_queues(memo)
            if mature_booking is None:
                for owner in landed:
                    if owner!=flight['flight_id']:others.pop(owner,None)
            fleet=queues.get(key,())
        for other in (self.aircraft.values() if fleet is None else fleet):
            f,r=other.flight,other.route
            if not f or not r or r.landing_index is None:continue
            owner=f['flight_id']
            if owner==flight['flight_id']:continue
            if other.index>r.landing_index or other.phase in ('parked','charge','gate_in'):
                others.pop(owner,None)
                continue
            pad=(r.arrival or {}).get('fato') or f.get('arrival_fato')
            other_key=(f['destination'],pad) if len(key)==2 else (f['destination'],)
            if other_key!=key:continue
            if protect_stream:
                # A short route can catch the preceding flight when its taxi
                # runs long. Recheck actual takeoff before starting a new taxi.
                if other.departed_s is not None:
                    touchdown=max(touchdown,desired+other.departed_s+spacing-now)
                if not other.airborne:
                    touchdown=max(touchdown,desired+max(1.,self.policy['psu']['prediction_buffer_s']))
                    continue
            if mature_booking is not None and not other.airborne:
                other_booking=self._entry_forecasts.get(owner)
                if other_booking is not None and other_booking.get('key')==key:
                    if fleet is None:
                        own_order=next((i for i,name in enumerate(self._entry_forecasts)
                                        if name==flight['flight_id']),-1)
                        other_order=next((i for i,name in enumerate(self._entry_forecasts)
                                          if name==owner),-1)
                    else:
                        order=self._dispatch_booking_order(memo)
                        own_order,other_order=order.get(flight['flight_id'],-1),order.get(owner,-1)
                    own_entry=float(mature_booking.get('entry_s',float('inf')))
                    other_entry=float(other_booking.get('entry_s',float('inf')))
                    # A later metered flight may already be taxiing from another
                    # vertiport, but its own entry booking is behind this one.
                    # Treating that scheduled ground movement as unsequenced
                    # traffic reverses the queue and makes the manual first
                    # flight yield to every later starter.  Its forecast remains
                    # the authority until it is actually airborne or observed
                    # to have an earlier booking.
                    if (other_entry>own_entry+1e-6 or
                            abs(other_entry-own_entry)<=1e-6 and other_order>own_order):
                        continue
            # A holding aircraft does not vanish when its initial entry time
            # expires. Read current remaining travel, including its bay return.
            eta=now+self._remaining_native(other)
            c=other.clearance
            if c and c.released_s is None and c.approach_s is not None and c.cleared_s is not None:
                eta=max(eta,c.cleared_s-self.policy['psu']['prediction_buffer_s'])
            if protect_stream:
                # Do not insert a late, shorter flight ahead of an airborne
                # arrival whose slot and energy budget are already committed.
                touchdown=max(touchdown,eta+spacing)
            others[owner]=eta
        previous=-float('inf')
        for expected in sorted(others.values()):
            occupied=max(expected,previous+spacing)
            previous=occupied
            if abs(touchdown-occupied)<spacing:
                touchdown=occupied+spacing
        slot={'key':key,'entry_s':touchdown-offset,'departure_s':now+(touchdown-desired),
              'landing_offset_s':offset}
        if fleet is not None and memo['check']:
            self._dispatch_memo=None
            try:
                original=self._preview_arrival_entry(aircraft,flight,route,now,cached_only=cached_only,
                                                     mature_booking=mature_booking)
            finally:
                self._dispatch_memo=memo
            _memo_check('preview',slot,original)
        return slot

    def _meter_arrival_entry(self, aircraft, flight, route, now):
        """Space predicted terminal arrivals while aircraft still own a stand."""
        if route.descent_index is None:return True
        forecasts=getattr(self,'_entry_forecasts',None)
        if forecasts is None:self._entry_forecasts={};forecasts=self._entry_forecasts
        booked=forecasts.get(flight['flight_id'])
        if booked:
            if now+1e-6>=booked['departure_s']:
                # Ground congestion may have delayed release far beyond the
                # old slot. Recheck observed demand, without reordering it or
                # rerunning a native forecast inside the simulation tick.
                slot=self._preview_arrival_entry(aircraft,flight,route,now,cached_only=True,
                                                 mature_booking=booked)
                if slot['departure_s']<=now+.5:
                    # The promised slot has matured.  A sub-second simulation
                    # tick is not a new reservation and must not rewrite every
                    # recorded entry/departure time on the way through.
                    return True
                booked.update(slot)
                self._dispatch_revised(aircraft)
            aircraft.instruction={'action':'departure_wait','reason':f"도착 {flight['destination']} / {flight['arrival_fato']} 진입 순서 대기 (주기장 유지)",
                                  'entry_s':booked['entry_s'],'ready_s':booked['departure_s']}
            return False
        # The native adapter prepares even a new route's nominal ETA at once.
        # Compatibility adapters may still signal asynchronous preparation.
        prepare=getattr(self.pilots,'prepare_entry_estimate',None)
        if prepare:
            ground=next((p for p in route.phases if p.stage=='gate_out'),None)
            heading=ground.at_fraction(1.)[3] if ground else aircraft.heading
            if not prepare(route,heading):
                aircraft.instruction={'action':'departure_wait','reason':'진입 순서 예측 준비 중 (주기장 유지)'}
                return False
            slot=self._preview_arrival_entry(aircraft,flight,route,now,cached_only=True)
        else:
            slot=self._preview_arrival_entry(aircraft,flight,route,now)
        entry=slot['entry_s']
        desired=entry-(slot['departure_s']-now)
        forecasts[flight['flight_id']]=dict(slot)
        self._dispatch_revised(aircraft)
        self._assigned_plans[flight['flight_id']]=(flight,route)
        if entry>desired+.5:
            aircraft.instruction={'action':'departure_wait','reason':f"도착 {flight['destination']} / {flight['arrival_fato']} 진입 순서 대기 (주기장 유지)",
                                  'entry_s':entry,'ready_s':slot['departure_s']}
            return False
        return True

    def _build_waiting_route(self, aircraft, flight, route, now):
        """Return a route with a destination bay, without moving the aircraft.

        ``None`` means that every safe bay is currently occupied.  The caller
        can therefore keep the aircraft at its GATE rather than discovering
        the shortage only after it has taxied onto the departure FATO.

        The published cruise and approach entry remain intact.  The native
        pilot reaches that entry before moving to its off-corridor bay; otherwise
        replacing the last cruise waypoint with a low bay creates a long,
        unplanned diagonal descent over buildings while still reporting cruise.
        PSU holds departure from the bay rather than stopping it on the common
        leg. Only future guidance changes; observed position and the source FPL
        stay unchanged.
        """
        owner=flight['flight_id']
        index=route.descent_index
        if index is None or index<1 or aircraft.index>=index or route.phases[index-1].stage!='cruise':
            return route, None, False
        existing=self.psu.waiting.reservations.get(owner)
        if existing is not None and route.phases[index].detail.get('psu_rejoin') is not None:
            return route, existing, False
        entry=route.phases[index].points[0];policy=self.policy['pilot']
        descent=route.phases[index]
        bay_leg=0
        prefix=[entry]
        surveyed=getattr(self,'obstacles',None) is not None
        if surveyed:
            if len(descent.points)<2:
                return None
            bay_leg=self._holding_leg_index(route)
            prefix=descent.points[:bay_leg+1]
            entry=prefix[-1]
            approach=descent.points[bay_leg+1:]
            direct=True
            rejoin=approach[0]
        elif self.policy['psu'].get('assign_gate_after_touchdown',False):
            # The live queue is layered around the landing start. Release goes
            # directly there instead of replaying the old approach entry.
            direct=True
            rejoin=route.phases[route.landing_index].points[0]
            approach=[rejoin]
        else:
            direct=bool(self.policy['psu'].get('direct_approach',True)) and len(descent.points)>1
            approach=descent.points[1:] if direct else list(descent.points)
            rejoin=approach[0]
        memo=self._dispatch_memo
        if (memo is not None and memo['bays'] is not None and existing is None
                and aircraft.flight is None and aircraft.clearance is None
                and self.policy['psu'].get('assign_gate_after_touchdown',False)):
            r=self._dispatch_reserve_bay(memo,aircraft,flight,route,rejoin,now)
        else:
            candidates=self._queue_candidates(aircraft,flight=flight,route=route)
            r=existing or self.psu.waiting.reserve(owner,flight['destination'],candidates,
                rejoin,now,policy['traffic_horizontal_m'],policy['traffic_vertical_m'],lambda point:True)
        if memo is not None and existing is None and r is not None:
            memo['bays_tentative'][owner]=True  # Held for this pass until committed or released.
        if r is None:
            return None
        bay=r['target'];phases=list(route.phases);cruise=phases[index-1]
        # The line from the bay to the descent is not checked against the
        # other bays here: it is checked when the aircraft is released, against
        # the traffic actually there (`_queue_return_clear`), and the aircraft
        # keeps its bay until that line is clear.
        def transfer_s(start, finish):
            horizontal=(flight_plan.haversine_m(start[:2],finish[:2]) /
                        max(1.,policy['approach_horizontal_speed_mps']))
            vertical=abs(start[2]-finish[2])/max(.1,policy['descent_rate_mps'])
            return max(horizontal,vertical)
        # The authored descent already budgets entry -> rejoin. Add only the
        # detour beyond that travel, while retaining the authored cruise ending
        # at `entry` and giving the detour the correct descent phase identity.
        extra=max(0.,transfer_s(entry,bay)+transfer_s(bay,rejoin)-transfer_s(entry,rejoin))
        psu_rejoin=(rejoin if surveyed or self.policy['psu'].get('assign_gate_after_touchdown',False) else entry)
        phases[index]=Phase(descent.stage,descent.label,[*prefix,bay,*approach],descent.duration_s+extra,
                            descent.speed_mps,dict(descent.detail,psu_rejoin=psu_rejoin,
                                psu_original_entry=entry,psu_direct=direct,psu_bay_leg=bay_leg,
                                psu_inbound=next((p for p in reversed(cruise.points) if flight_plan.haversine_m(p[:2],entry[:2])>5),entry)))
        prepared=Route((route.key,'psu-bay',r['slot']),phases,dict(route.arrival),dict(route.departure),route.flight_model)
        prepared.boarding,prepared.alighting=route.boarding,route.alighting
        prepared.direct=route.direct
        return prepared, r, existing is None

    def _dispatch_reserve_bay(self, memo, aircraft, flight, route, rejoin, now):
        """`HoldingQueue.reserve` for a parked departure, judged in two parts.

        A parked aircraft has rank one and no arrival permit, so its candidate
        bays are a function of the destination, the arrival pad and the
        route's landing entry (anchor and rejoin): every departure to the same
        pad has the same ones, kept for the pass. The bays held when the pass
        began, plus those of committed departures, do not change until the next
        commit, so the candidates they leave free are kept too. Only the bays
        held for departures the pass has prepared but not committed are checked
        each time. The first candidate free of both is the first free of all,
        which is the one `reserve` takes."""
        queue, policy = self.psu.waiting, self.policy['pilot']
        horizontal, vertical = policy['traffic_horizontal_m'], policy['traffic_vertical_m']
        place = (flight['destination'], route.arrival.get('fato') or flight['arrival_fato'],
                 tuple(route.phases[route.landing_index].points[0]), tuple(rejoin))
        if getattr(self,'obstacles',None) is not None:
            leg=self._holding_leg_index(route)
            place+= (tuple(route.phases[route.descent_index].points[leg]), self._planned_holding_rank(aircraft,flight,route))
        # [candidate source, candidates drawn so far, free of the standing bays by
        # index, standing count]. Drawn and judged only as far as asked, in
        # order, like `reserve` does.
        kept = memo['bays'].get(place)
        if kept is None:
            kept = memo['bays'][place] = [self._queue_candidates(aircraft, flight=flight, route=route), [], {}, None]
        held, tentative = queue.reservations, memo['bays_tentative']
        settled = len(held) - sum(1 for key in tentative if key in held)
        if kept[3] != settled:
            kept[2], kept[3] = {}, settled
        source, listed, free = kept[0], kept[1], kept[2]
        standing, found, index = None, None, 0
        while True:
            if index == len(listed):
                drawn = next(source, None)
                if drawn is None:
                    break
                listed.append(drawn)
            name, target = listed[index]
            if index not in free:
                if standing is None:
                    standing = [key for key in held if key not in tentative]
                free[index] = not queue.conflicts(target, rejoin, horizontal, vertical, standing)
            if free[index] and not queue.conflicts(target, rejoin, horizontal, vertical, tentative):
                found = (name, target)
                break
            index += 1
        if memo['check']:
            listed.extend(source)
            _memo_check('bay candidates', tuple(listed),
                        tuple(self._queue_candidates(aircraft, flight=flight, route=route)))
            _memo_check('bay', found, next(queue.unblocked(listed, rejoin, horizontal, vertical, list(held)), None))
        if found is None:
            return None
        return queue.reserve_free(flight['flight_id'], flight['destination'], found[0], found[1], rejoin, now)

    def _commit_waiting_route(self, reservation, flight, route, now):
        """Publish a bay reservation only with the departure it protects."""
        if reservation.get('planned_route'):
            return
        reservation['state']='enroute'
        reservation['planned_route']=True
        reservation['direct']=bool(route.phases[route.descent_index].detail.get('psu_direct'))
        self._record(now,'holding_route_assigned',flight,slot=reservation['slot'],
                     target=reservation['target'],rejoin=reservation['rejoin'],
                     entry=route.phases[route.descent_index].detail.get(
                         'psu_original_entry',route.phases[route.descent_index].points[0]))

    def _prepare_waiting_route(self, aircraft, now):
        """Compatibility wrapper for an already-active automatic flight."""
        waiting=self._build_waiting_route(aircraft,aircraft.flight,aircraft.route,now)
        if waiting is None:
            aircraft.instruction={'action':'departure_wait',
                                  'reason':self._holding_wait_reason()}
            return False
        aircraft.route,reservation,_=waiting
        if reservation is not None:
            self._commit_waiting_route(reservation,aircraft.flight,aircraft.route,now)
        return True

    def reserve_manual_bay(self, aircraft, now):
        """Somewhere to wait, for a pilot who is flying the aircraft themselves.

        The same bay an automatic arrival is given, off the same approach entry,
        reserved the same way so nobody else is sent to it. What it does not do
        is splice the bay into a route: there is no route being flown here,
        there is a person, and what they need is to be told where the place is
        rather than to be carried to it.

        A hand-flown aircraft asking this is usually already over the deck, so
        unlike the automatic path there is no test for still being short of the
        descent. Being late to ask is the normal case, not a disqualification.
        """
        flight = aircraft.flight
        if flight is None or aircraft.route is None:
            return None
        owner = flight['flight_id']
        position=(aircraft.latitude,aircraft.longitude,aircraft.altitude)
        existing = self.psu.waiting.reservations.get(owner)
        if existing is not None:
            policy=self.policy['pilot'];observations=self._queue_observations()
            def available(point):
                from digital_twin.simulation.holding_queue import nearby
                return self._holding_leg_clear(position,point) and all(o['owner']==owner or not nearby(
                    point,o['position'],policy['traffic_horizontal_m'],policy['traffic_vertical_m']) for o in observations)
            updated=self.psu.waiting.retarget(owner,flight['destination'],self._queue_candidates(aircraft),
                self._queue_anchor(aircraft),now,policy['traffic_horizontal_m'],
                policy['traffic_vertical_m'],available)
            if updated is not None and aircraft.clearance is not None:
                aircraft.clearance.holding_assignment=dict(updated)
                if aircraft.hold is not None:
                    aircraft.hold.update(fix=updated['target'],slot=updated['slot'],rejoin=updated['rejoin'])
            return updated
        route = aircraft.route
        index = route.descent_index
        if index is None or index < 1:
            return None
        descent = route.phases[index]
        rejoin = self._queue_anchor(aircraft)
        policy = self.policy['pilot']
        reservation = self.psu.waiting.reserve(owner, flight['destination'], self._queue_candidates(aircraft),
            rejoin, now, policy['traffic_horizontal_m'], policy['traffic_vertical_m'],
            lambda point:self._holding_leg_clear(position,point))
        if reservation is None:
            return None
        reservation['manual'] = True
        aircraft.hold = {'fix': reservation['target'], 'slot': reservation['slot'],
                         'entered_s': reservation['assigned_s'], 'psu_queue': True, 'manual': True,
                         'rejoin': tuple(reservation['rejoin'])}
        self._holds.setdefault(flight['destination'], {})[aircraft.aircraft_id] = aircraft.hold
        if aircraft.clearance is not None:
            aircraft.clearance.holding_assignment = dict(reservation)
        self._record(now, 'holding_bay_assigned', flight, slot=reservation['slot'],
                     target=reservation['target'], rejoin=reservation['rejoin'])
        return reservation

    def _near_queue_entry(self, aircraft):
        route=aircraft.route
        if route.descent_index is None:return False
        if aircraft.index>=route.descent_index:return True
        # A short climb can place the departure pad inside the arrival
        # lookahead. A bay target would pull the pilot off its vertical
        # waypoint, alternate with takeoff and never release the departure.
        # Keep sequence/traffic checks, defer the bay until cruise or descent.
        if route.phases[aircraft.index].stage in ('gate_out', 'takeoff', 'climb'):
            return False
        current=(aircraft.latitude,aircraft.longitude,aircraft.altitude)
        # Every visited waypoint is at most the walked distance from our position.
        # A later phase skips its first waypoint, including a lone point.
        last = route.descent_index - 1
        points = route.phases[last].points
        if len(points) >= (1 if last == aircraft.index else 2):
            if flight_plan.haversine_m(current[:2], points[-1][:2]) > QUEUE_ENTRY_NEAR_M + 1.:
                return False
        distance=0.
        for index in range(aircraft.index,route.descent_index):
            phase=route.phases[index]
            first=min(int(aircraft.telemetry.get('segment_index',0))+1,len(phase.points)-1) if index==aircraft.index else 1
            for point in phase.points[first:]:
                distance+=flight_plan.haversine_m(current[:2],point[:2]);current=point
                if distance>QUEUE_ENTRY_NEAR_M:return False
        return True

    def _queue_observations(self):
        return [dict(owner=a.flight['flight_id'],
            position=(a.latitude,a.longitude,a.altitude),
            velocity=(a.telemetry.get('north_mps',0.),a.telemetry.get('east_mps',0.),a.climb_mps))
            for a in self.aircraft.values() if a.flight and a.airborne]

    def _queue_transfer_clear(self, aircraft, target, origin=None):
        policy=self.policy['pilot']
        position=origin or (aircraft.latitude,aircraft.longitude,aircraft.altitude)
        if not self._holding_leg_clear(position,target):
            return False
        start_ground=self._ground_height(position[0],position[1],0. if self._elevation is None else float('inf'))
        clearance=min(policy['traffic_vertical_m'],max(5.,position[2]-start_ground))
        end_clearance=clearance
        reservation=self.psu.waiting.reservations.get(aircraft.flight['flight_id'])
        route=aircraft.route
        if (reservation and route.landing_index is not None
                and tuple(target)==tuple(reservation['rejoin'])
                and tuple(target)==tuple(route.phases[route.landing_index].points[0])):
            # A checked, authored landing entry can be below the air-to-air
            # separation height. Keeping 45 m AGL here deadlocks a 30 m AGL
            # entry even with no traffic. Taper terrain margin to this entry;
            # arbitrary detours, terrain coverage and traffic remain checked.
            ground=self._ground_height(target[0],target[1],0. if self._elevation is None else float('inf'))
            end_clearance=min(clearance,max(5.,target[2]-ground))
        for i in range(13):
            point=tuple(a+(b-a)*i/12 for a,b in zip(position,target))
            margin=clearance+(end_clearance-clearance)*i/12
            if point[2] < self._ground_height(point[0],point[1],0. if self._elevation is None else float('inf'))+margin-1e-6:
                return False
        return self.psu.waiting.transfer_clear(aircraft.flight['flight_id'],position,target,
            self._queue_observations(),policy['traffic_horizontal_m'],policy['traffic_vertical_m'],
            policy['traffic_lookahead_s'])

    def _queue_return_clear(self, aircraft):
        r=self.psu.waiting.reservations.get(aircraft.flight['flight_id'])
        if r is None:return True
        if r['state']=='enroute' and aircraft.index<aircraft.route.descent_index:return False
        if r.get('planned_route') and r.get('direct') and not r.get('final_gate'):
            # The native route already owns its bay and rejoin waypoints. Its
            # unflown leg is future intent, not a present traffic obstruction;
            # repeated full-leg screening deadlocks parallel arrivals on a
            # shared approach. Native traffic advisories still use actual
            # aircraft, and the final FATO/ground checks remain independent.
            return True
        if self._queue_transfer_clear(aircraft,r['rejoin']):return True
        level=(r['rejoin'][0],r['rejoin'][1],aircraft.altitude)
        return (flight_plan.haversine_m((aircraft.latitude,aircraft.longitude),level[:2])>15 and
                self._queue_transfer_clear(aircraft,level))

    @staticmethod
    def _planned_bay_passed(aircraft, reservation):
        if reservation.get('bay_passed'):
            return True
        guidance=aircraft.telemetry.get('guidance') or {}
        cursor=guidance.get('waypoint_index')
        route=aircraft.route
        if isinstance(cursor,(int,float)) and not isinstance(cursor,bool) and math.isfinite(cursor):
            # FlightPilot emits one native waypoint for every airborne phase
            # edge. The bay is the first target in the prepared descent phase.
            bay_index=sum(len(phase.points)-1 for phase in route.phases[:route.descent_index]
                          if phase.stage not in ('gate_out','gate_in','charge','parked'))
            passed=int(cursor)>bay_index+route.phases[route.descent_index].detail.get('psu_bay_leg',0)
        else:
            # Only compatibility pilots without a cursor use a settled physical
            # capture; flying past the bay at speed is not proof of handoff.
            delta=holding_relative((aircraft.latitude,aircraft.longitude,aircraft.altitude),
                                   reservation['target'])
            passed=(math.hypot(*delta[:2])<8 and abs(delta[2])<3 and
                    aircraft.speed_mps<1 and abs(aircraft.climb_mps)<.5)
        if passed:
            reservation['bay_passed']=True
        return passed

    @staticmethod
    def _arrival_authority_route(route):
        index=route.descent_index
        if index is None or 'psu_rejoin' not in route.phases[index].detail:return route
        phase=route.phases[index];phases=list(route.phases)
        rejoin=phase.detail['psu_rejoin']
        first=next((at for at,point in enumerate(phase.points)
                    if all(abs(a-b)<1e-9 for a,b in zip(point,rejoin))),None)
        if first is None:return route
        phases[index]=Phase(phase.stage,phase.label,phase.points[first:],phase.duration_s,
                            phase.speed_mps,phase.detail)
        return Route((route.key,'terminal-authority'),phases,route.arrival,route.departure,route.flight_model)

    def _queue_anchor(self, aircraft, route=None):
        route=route or aircraft.route
        if getattr(self,'obstacles',None) is not None:
            descent=route.phases[route.descent_index]
            return descent.detail.get('psu_rejoin') or descent.points[min(len(descent.points)-1,self._holding_leg_index(route)+1)]
        if not self.policy['psu'].get('assign_gate_after_touchdown',False):
            if (aircraft.clearance and aircraft.clearance.approach_started_s is not None
                    and self._unimpeded_remaining(aircraft)<=self.policy['psu']['final_guard_s']+60):
                point=route.phases[route.landing_index].points[0]
                floor=self._ground_height(point[0],point[1],0. if self._elevation is None else float('inf'))
                return (*point[:2],max(point[2],floor+self.policy['pilot']['traffic_vertical_m']))
            return route.phases[route.descent_index].detail.get(
                'psu_rejoin',route.phases[route.descent_index].points[0])
        point=route.phases[route.landing_index].points[0]
        return tuple(point)

    def _arrival_queue_rank(self, aircraft):
        """Live ETA rank within this destination FATO's not-yet-landed queue."""
        if not aircraft.flight or not aircraft.clearance:
            return 1
        c=aircraft.clearance
        vertiport=getattr(c,'vertiport',aircraft.flight.get('destination'))
        fato=getattr(c,'fato',(aircraft.route.arrival or {}).get('fato') if aircraft.route else
                     aircraft.flight.get('arrival_fato'))
        rows=[]
        for other in self.aircraft.values():
            o=other.clearance
            other_port=getattr(o,'vertiport',other.flight.get('destination')) if o and other.flight else None
            other_fato=getattr(o,'fato',(other.route.arrival or {}).get('fato') if other.route else
                               other.flight.get('arrival_fato')) if o and other.flight else None
            if (not other.airborne or not other.flight or not o or getattr(o,'released_s',None) is not None
                    or getattr(o,'state',None)==psu_sequencing.REFUSED
                    or other_port!=vertiport or other_fato!=fato):
                continue
            remaining=self._unimpeded_remaining(other)
            rows.append((remaining,getattr(o,'requested_s',0.) or 0.,
                         getattr(o,'flight_id',other.flight['flight_id']),other.aircraft_id))
        rows.sort()
        return next((index for index,row in enumerate(rows,1) if row[-1]==aircraft.aircraft_id),1)

    def _holding_leg_index(self,route):
        phase=route.phases[route.descent_index]
        if 'psu_bay_leg' in phase.detail:
            return phase.detail['psu_bay_leg']
        pad=route.phases[route.landing_index].points[0]
        radius=self.policy['psu']['hold_min_radius_m']
        return _holding_segment(tuple((point[0], point[1]) for point in phase.points),
                                tuple(pad[:2]), radius)

    def _planned_holding_rank(self,aircraft,flight,route):
        if aircraft.clearance:
            return self._arrival_queue_rank(aircraft)
        eta=flight.get('touchdown_s')
        if eta is None:
            return 1
        fato=route.arrival.get('fato') or flight.get('arrival_fato')
        ahead=0
        horizon=self.policy['psu']['approach_headway_s'] * self.policy['psu']['approach_capacity']
        for owner,claim in self.psu.waiting.reservations.items():
            other=self.flights.get(owner,{})
            other_eta=other.get('touchdown_s')
            if (other_eta is not None and claim['port']==flight['destination']
                    and claim['slot'].startswith(f"{flight['destination']}/{fato}/")
                    and 0<=eta-other_eta<=horizon and (other_eta,owner)<(eta,flight['flight_id'])):
                ahead+=1
        return 1+ahead

    def _holding_floor(self,latitude,longitude,radius,open_ground_margin_m=5.):
        roof=self.obstacles.top_agl(latitude,longitude,radius)
        if roof is None or not math.isfinite(roof):
            return math.inf
        ground,missing=self._route_clearance.ground_peak(latitude,longitude,radius,math.inf)
        if missing:
            return math.inf
        return ground + (roof+ROOF_MARGIN_M+TRACKING_MARGIN_M if roof>0 else open_ground_margin_m)

    def _holding_wait_reason(self):
        if getattr(self,'obstacles',None) is not None:
            return 'PSU 지형, 건물과 교통 이격을 확인한 접근 대기점 확보 대기 (GATE 유지)'
        return 'PSU 접근 대기점 여유 확보 대기 (GATE 유지)'

    def _holding_leg_clear(self,start,target):
        if getattr(self,'obstacles',None) is None:
            return True
        height=self.psu.waiting.required_bay_height(start,target,self._holding_floor,self._route_clearance.side_m)
        return target[2]+1.e-6>=height

    def _holding_endpoint(self, node, fallback):
        latitude, longitude = node['latitude'], node['longitude']
        altitude = node.get('altitude_m')
        if altitude is None:
            altitude = fallback
        elif node.get('altitude_reference') == 'agl':
            altitude += self._ground_height(latitude, longitude, 0.)
        return latitude, longitude, altitude

    def _queue_candidates(self, aircraft, *, flight=None, route=None):
        flight=flight or aircraft.flight
        route=route or aircraft.route
        anchor=self._queue_anchor(aircraft,route)
        policy=self.policy['pilot']
        surveyed=getattr(self,'obstacles',None) is not None
        port=flight['destination']
        fato=(getattr(aircraft.clearance,'fato',None) if aircraft.clearance else None) or \
             route.arrival.get('fato') or flight['arrival_fato']
        if surveyed:
            descent=route.phases[route.descent_index]
            entry=descent.detail.get('psu_original_entry') or descent.points[self._holding_leg_index(route)]
            pad=route.phases[route.landing_index].points[0]
            rules=self.policy['psu']
            inner=rules['hold_min_radius_m']
            candidates=self.psu.waiting.surveyed_candidates(port,fato,pad,entry,anchor,
                self._planned_holding_rank(aircraft,flight,route),inner,max(inner,rules['hold_radius_m']),
                self._route_clearance.side_m,self._holding_floor)
        elif not self.policy['psu'].get('assign_gate_after_touchdown',False):
            inbound = route.phases[route.descent_index].detail.get('psu_inbound')
            if not inbound:
                prior = (p for phase in reversed(route.phases[:route.descent_index])
                         for p in reversed(phase.points) if flight_plan.haversine_m(p[:2], anchor[:2]) > 5)
                inbound = next(prior, route.phases[route.landing_index].points[-1])
            candidates=holding_positions(anchor,inbound,policy['traffic_horizontal_m'],
                                          policy['traffic_vertical_m'])
        else:
            rank=self._arrival_queue_rank(aircraft)
            candidates=fato_holding_positions(anchor,rank,policy['traffic_horizontal_m'])
        # Protect the published first departure legs.  Arrival bays may sit near
        # their landing FATO, but never on the side used by a takeoff corridor.
        network_cache = getattr(self, '_holding_network_step_cache', None)
        if network_cache is None:
            network_cache = {}
        if 'corridors' not in network_cache:
            # Build one adjacency index for every destination in this decision
            # tick. Keep references so geometry, terrain and policy stay live.
            nodes = {n['id']: n for n in [*self._network.get('nodes', ()), *self._network.get('fatos', ())]}
            corridors, by_node = [], {}
            for link in self._network.get('links', ()):
                source, target = link.get('from'), link.get('to')
                a, b = nodes.get(source), nodes.get(target)
                if a and b:
                    index = len(corridors)
                    corridors.append((a, b, link))
                    by_node.setdefault(source, []).append(index)
                    by_node.setdefault(target, []).append(index)
            network_cache['corridors'] = corridors, by_node
        corridors, by_node = network_cache['corridors']
        departure_nodes={f'fato:{port}:{pad["id"]}' for pad in self._layout(port).get('fatos',())
                         if surveyed or pad.get('role') in ('takeoff','both')}
        link_key = (frozenset(departure_nodes), bool(self.policy['psu'].get('assign_gate_after_touchdown',False)))
        protected = network_cache.get(link_key)
        if protected is None:
            # Links between two departure pads count once and in file order.
            if link_key[1]:
                adjacent = {i for node in departure_nodes for i in by_node.get(node, ())}
                protected = [corridors[i] for i in sorted(adjacent)]
            else:
                protected = corridors
            network_cache[link_key] = protected
        if surveyed:
            edges = tuple((a['latitude'], a['longitude'], b['latitude'], b['longitude'],
                           float(link.get('width_m') or 0)) for a, b, link in protected)
        for name,point in candidates:
            clearance=5. if link_key[1] else policy['traffic_vertical_m']
            if point[2] < self._ground_height(point[0],point[1],0. if self._elevation is None else float('inf'))+clearance:
                continue
            position = tuple(point)
            if surveyed:
                if not _surveyed_corridor_blocked(position[:2], edges, policy['traffic_horizontal_m']):
                    yield f"{port}/{fato}/{name}", point
                continue
            vertical = policy['traffic_vertical_m']
            for a, b, link in protected:
                if _holding_corridor_blocked(position, self._holding_endpoint(a, anchor[2]),
                        self._holding_endpoint(b, anchor[2]), policy['traffic_horizontal_m'],
                        vertical, float(link.get('width_m') or 0)):
                    break
            else:
                yield f"{port}/{fato}/{name}",point

    def _terminal_wait_reason(self, blockers):
        """Describe existing reservations; this never changes separation decisions."""
        reasons = []
        for blocker in blockers:
            flight_id = blocker.get('flight_id', '')
            identity = self.flights.get(flight_id, {}).get('aircraft_id') or flight_id or '식별 정보 없음'
            place = ' '.join(str(blocker[k]) for k in ('vertiport', 'fato') if blocker.get(k))
            operation = {'departure': '이륙', 'arrival': '착륙'}.get(blocker.get('operation'), '운항')
            reasons.append(f"{identity}" + (f" ({place})" if place else '') + f" {operation} 경로")
        return ', '.join(reasons) + '와 접근 경로 분리 대기' if reasons else '접근 경로 분리 대기'

    def _queue_instruction(self, aircraft, waiting, now, step, *, hold_reason='', pause_return=False):
        owner=aircraft.flight['flight_id']
        queue=self.psu.waiting
        r=queue.reservations.get(owner)
        paused_return = (r is not None and pause_return and r['state']=='returning'
                         and aircraft.clearance.approach_started_s is not None)
        # A live queue-rank update must not turn a committed, paused return into
        # a new bay transfer. A published native route already contains its bay;
        # moving only the reservation would leave that unflown bay unprotected.
        if r is not None and waiting and not paused_return and not r.get('planned_route'):
            policy=self.policy['pilot'];observations=self._queue_observations()
            def available(point):
                from digital_twin.simulation.holding_queue import nearby
                return all(o['owner']==owner or not nearby(point,o['position'],
                    policy['traffic_horizontal_m'],policy['traffic_vertical_m']) for o in observations)
            previous=(r['slot'],r['target'])
            r=queue.retarget(owner,aircraft.flight['destination'],self._queue_candidates(aircraft),
                self._queue_anchor(aircraft),now,policy['traffic_horizontal_m'],
                policy['traffic_vertical_m'],available)
            if r and previous!=(r['slot'],r['target']):
                rank=self._arrival_queue_rank(aircraft)
                self._record(now,'holding_rank_changed',aircraft.flight,sequence=aircraft.clearance.sequence,
                    rank=rank,slot=r['slot'],target=r['target'],previous_slot=previous[0])
        if r and r['state']=='enroute':
            early_yield = (waiting and aircraft.instruction.get('action')
                           in ('yield', 'wait_clear'))
            descent_index=aircraft.route.descent_index
            before_bay_leg=(aircraft.index==descent_index and
                (aircraft.telemetry.get('segment_index') or 0)<aircraft.route.phases[descent_index].detail.get('psu_bay_leg',0))
            if (aircraft.index<descent_index or before_bay_leg) and not early_yield:
                aircraft.clearance.holding_assignment=dict(r)
                aircraft.instruction=dict(aircraft.instruction,clearance='proceed_to_bay',
                    clearance_reason=f"PSU {r['port']} {r['slot'].rsplit('/',1)[-1]}, 지정 접근점으로 비행",
                    holding_slot=r['slot'],holding_target=r['target'],holding_state='enroute')
                return True,None
            # A sequenced follower can already conflict while its authored
            # phase is still labelled cruise.  Activate its preplanned bay
            # before it reaches the shared approach entry; otherwise two
            # arrivals can stop on the same point and wait for one another.
            r['state']='holding'
            self._record(now,'hold',aircraft.flight,sequence=aircraft.clearance.sequence,slot=r['slot'])
        # A committed vertical landing must never be redirected to a bay.
        guidance=aircraft.telemetry.get('guidance') or {}
        if guidance.get('available') and guidance.get('landing_yaw_mutable') is False:
            return False,None
        if r is None and not waiting:
            return False,None
        if r is None:
            route=aircraft.route
            if route.descent_index is None:return False,None
            # An approach that PSU has already committed stays on its authored
            # corridor.  A late traffic or capacity recheck may brake it, but
            # must not create a fresh 180 m/480 m side trip to a queue bay; that
            # is the visible "튕김" and can also strand two arrivals waiting on
            # one another.  Queue bays are assigned before begin_approach.
            if aircraft.clearance.approach_started_s is not None:
                return False,None
            phase=route.phases[aircraft.index]
            rejoin=self._queue_anchor(aircraft)
            policy=self.policy['pilot']
            observations=self._queue_observations()
            def available(point):
                from digital_twin.simulation.holding_queue import nearby
                return all(o['owner']==owner or not nearby(point,o['position'],
                    policy['traffic_horizontal_m'],policy['traffic_vertical_m']) for o in observations)
            r=queue.reserve(owner,aircraft.flight['destination'],self._queue_candidates(aircraft),
                rejoin,now,policy['traffic_horizontal_m'],policy['traffic_vertical_m'],available)
            if r is None:
                return False,None
            r['final_gate']=self._at_final_gate(aircraft)
            self._record(now,'hold',aircraft.flight,sequence=aircraft.clearance.sequence,slot=r['slot'])
            self._record(now,'holding_assignment',aircraft.flight,slot=r['slot'],target=r['target'],
                         rejoin=r['rejoin'],sequence=aircraft.clearance.sequence)
        position=(aircraft.latitude,aircraft.longitude,aircraft.altitude)
        paused = (waiting and pause_return and r['state']=='returning'
                  and aircraft.clearance.approach_started_s is not None)
        if not paused:
            r.pop('return_hold',None)
        if not waiting:
            r.pop('settled_target',None)
        # Released from a bay the approach was planned through, the aircraft
        # starts its approach where it is: the pilot's next point is already
        # the descent, so control is handed back at the bay rather than after
        # a return to the entry it once left the corridor at.
        direct=bool(r.get('direct') and r.get('planned_route') and not r.get('final_gate'))
        destination=(r.setdefault('return_hold',position) if paused else
                     r.get('settled_target',r['target']) if waiting else
                     position if direct else r['rejoin'])
        delta=holding_relative(position,destination)
        # For a preplanned direct approach ``destination`` is the observed
        # position only to avoid steering the native pilot away from its route.
        # It is not a physical rejoin, even when the aircraft is stopped there.
        capture_delta=(holding_relative(position,r['rejoin']) if direct and not waiting else delta)
        captured=math.hypot(*capture_delta[:2])<8 and abs(capture_delta[2])<3 and aircraft.speed_mps<1 and abs(aircraft.climb_mps)<.5
        if not waiting and r.get('planned_route') and not r.get('final_gate'):
            # This is an intermediate native approach waypoint, not a landing
            # hover. Hand control back inside its bounded passage envelope;
            # native guidance still owns waypoint advancement and physical pose.
            passage=min(20.,flight_plan.haversine_m(r['target'][:2],r['rejoin'][:2])*.15)
            handoff=holding_relative(position,r['rejoin'])
            captured = captured or (math.hypot(*handoff[:2])<passage and abs(handoff[2])<=12
                and aircraft.speed_mps<=self.policy['pilot']['approach_horizontal_speed_mps']
                and abs(aircraft.climb_mps)<.5 and abs(aircraft.telemetry.get('tilt_deg',float('inf')))<1.)
            phase=aircraft.route.phases[aircraft.route.descent_index]
            rejoin_leg=phase.detail.get('psu_bay_leg',0)+1
            if (getattr(self,'obstacles',None) is not None
                    and aircraft.index==aircraft.route.descent_index
                    and (aircraft.telemetry.get('segment_index') or 0)>rejoin_leg
                    and rejoin_leg+2<len(phase.points)):
                # A surveyed intermediate rejoin can be crossed while still
                # descending. Release once the pilot has advanced and the
                # observed aircraft is beyond the rejoin on the protected leg.
                outgoing=holding_relative(r['rejoin'],phase.points[rejoin_leg+2])
                progress=holding_relative(r['rejoin'],position)
                length=math.hypot(*outgoing[:2])
                away=math.hypot(*holding_relative(r['target'],position)[:2])
                captured=captured or (length>0 and away>=self.policy['pilot']['traffic_horizontal_m']
                    and sum(x*y for x,y in zip(outgoing[:2],progress[:2]))>=min(15.,length/2)*length)
        if waiting and not paused:
            # A holding bay is an area, not a precision landing WP. Once slow
            # inside it, hold a fixed observed point instead of chasing its
            # exact centre. Never move this point every tick (unbounded drift).
            inside_bay = math.hypot(*delta[:2]) < 15 and abs(delta[2]) < 5
            # Keep steering to the reserved fix through braking. Freezing it at
            # the bay entrance while still moving commands a needless return.
            slow = aircraft.speed_mps < 2 if 'settled_target' in r else aircraft.speed_mps <= .5
            captured = inside_bay and slow and abs(aircraft.climb_mps) < .5
            if captured and 'settled_target' not in r:
                r['settled_target']=position
                destination=position
        if not waiting and captured:
            queue.release(owner)
            aircraft.clearance.holding_assignment=None
            self._holds.get(aircraft.flight['destination'],{}).pop(aircraft.aircraft_id,None)
            aircraft.hold=None
            self._record(now,'hold_released',aircraft.flight,slot=r['slot'])
            self._record(now,'holding_rejoin_complete',aircraft.flight,slot=r['slot'])
            return False,None
        near_rejoin=(math.hypot(*holding_relative(position,r['rejoin'])[:2]) <
                     min(20.,flight_plan.haversine_m(r['target'][:2],r['rejoin'][:2])*.15))
        if direct and not waiting and not (near_rejoin and
                aircraft.speed_mps>self.policy['pilot']['approach_horizontal_speed_mps']):
            # Keep the published bay/return reservation until the *observed*
            # aircraft crosses the rejoin. Native guidance already contains
            # the bay, so a second steering target would cut that corner.
            movement_target=r['rejoin'] if self._planned_bay_passed(aircraft,r) else r['target']
            r['movement_target']=movement_target
            if r['state']!='returning':
                r['state']='returning'
                r['move_start']=position
                self._record(now,'holding_movement',aircraft.flight,slot=r['slot'],
                             state='returning',target=movement_target,
                             reason='원래 비행 경로의 PSU 대기점과 복귀 지점 유지')
            aircraft.clearance.holding_assignment=dict(r)
            return False,None
        clear=paused or captured or self._queue_transfer_clear(aircraft,destination)
        movement_target=destination
        if not clear and abs(delta[2])>1 and math.hypot(*delta[:2])>8:
            # First vacate laterally at the observed level; change altitude
            # only once clear of the close neighbour's protection volume.
            level=(destination[0],destination[1],position[2])
            if self._queue_transfer_clear(aircraft,level):
                clear=True;movement_target=level
        if not clear:
            # A two-leg lateral route can bypass an occupied neighbouring bay.
            for via in ((destination[0],position[1],position[2]),
                        (position[0],destination[1],position[2])):
                if flight_plan.haversine_m(position[:2],via[:2])>15 and self._queue_transfer_clear(aircraft,via):
                    clear=True;movement_target=via;break
        if not clear:
            previous=r.get('via')
            if previous and flight_plan.haversine_m(position[:2],previous[:2])>8 and self._queue_transfer_clear(aircraft,previous):
                movement_target=previous;clear=True
            elif now>=r.get('retry_s',0.):
                r['retry_s']=now+2.
                options=[]
                for angle in range(0,360,15):
                    via=(*_offset(position[:2],angle,180.),position[2])
                    if self._queue_transfer_clear(aircraft,via):
                        complete=self._queue_transfer_clear(aircraft,destination,origin=via)
                        options.append((not complete,flight_plan.haversine_m(via[:2],destination[:2]),angle,via))
                if options:
                    movement_target=min(options)[-1];r['via']=movement_target;clear=True
        else:
            r.pop('via',None)
        # Describe the command actually sent to the pilot. A paused aircraft's
        # future rejoin is not a moving claim; it is rechecked before resuming.
        r['movement_target']=movement_target
        state='returning' if paused else (('holding' if waiting else 'rejoined') if captured else (
            ('moving' if waiting else 'returning') if clear else 'blocked'))
        if state!=r['state']:
            r['state']=state;r['move_start']=position
            self._record(now,'holding_movement',aircraft.flight,slot=r['slot'],state=state,
                         target=destination,reason='PSU 지정 대기와 복귀 경로 확인' if clear else '대기 구역 이동 경로의 교통 확인')
        if waiting and not paused and captured and aircraft.clearance.approach_started_s is not None and terminal_paths.clear_of(
                self._arrival_authority_route(aircraft.route),'arrival',position,self._terminal.horizontal_m,self._terminal.vertical_m):
            # A physically captured off-route bay is not an active approach.
            # Release only observed-vacated route/pad claims, never by ETA.
            self._terminal.release(owner,'arrival')
            self._release_pads_by_owner(owner, now)
            aircraft.clearance.approach_started_s=None
            self._record(now,'approach_suspended',aircraft.flight,slot=r['slot'],
                         reason='지정 대기점 도착과 접근 경로 실제 이탈 확인')
        target=movement_target if clear else position
        aircraft.hold_seconds += step
        aircraft.hold={'fix':target,'slot':r['slot'],'entered_s':r['assigned_s'],'psu_queue':True}
        self._holds.setdefault(aircraft.flight['destination'],{})[aircraft.aircraft_id]=aircraft.hold
        aircraft.clearance.holding_assignment=dict(r)
        bay_reason=f"PSU {r['port']} {r['slot'].rsplit('/',1)[-1]}, " + \
                ('복귀 경로 교통 통과 대기' if paused else
                 {'holding':'지정 위치 대기','moving':'대기 위치 이동','returning':'접근점 복귀',
                  'blocked':'이동 경로 재확인','rejoined':'접근 재개'}[state])
        # Keep the current decision cause, not a previous tick's instruction.
        # Returning to the approach must not retain an already-cleared blocker.
        aircraft.instruction=dict(aircraft.instruction,clearance='hold',
            clearance_reason=(f"{hold_reason}, {bay_reason}" if waiting and hold_reason else bay_reason),
            holding_slot=r['slot'],holding_target=r['target'],holding_state=state)
        return True,target

    def _separation_observations(self, aircraft):
        rows = []
        for a in self.aircraft.values():
            item = dict(a.telemetry,aircraft_id=a.aircraft_id,latitude_deg=a.latitude,longitude_deg=a.longitude,
                altitude_m=a.altitude,speed_mps=a.speed_mps,heading_deg=a.heading,climb_mps=a.climb_mps,
                airborne=a.airborne,instruction=a.instruction)
            if a.hold and a.hold.get('separation'):
                item['separation_target'] = a.hold['fix']
            rows.append(item)
        return next(row for row in rows if row['aircraft_id']==aircraft.aircraft_id), rows

    def _holding_above_final(self, aircraft):
        """Keep yielding at a safe hold while the same-pad leader descends.

        An advisory can persist until the leader clears its column. Repeatedly
        selecting a lateral escape in that interval sent a stationary follower
        back and forth. Neither the yield nor any approach checks are released.
        """
        other = self.aircraft.get(aircraft.instruction.get('traffic_id'))
        if (not aircraft.hold or not other or not other.airborne or not other.clearance
                or other.clearance.final_authorized_s is None or other.clearance.released_s is not None
                or other.clearance.vertiport != aircraft.clearance.vertiport
                or other.clearance.fato != aircraft.clearance.fato):
            return False
        floor = other.altitude + self.policy['pilot']['traffic_vertical_m']
        return min(aircraft.altitude, aircraft.hold['fix'][2]) > floor and aircraft.speed_mps < 1.

    def _separation_fix(self, aircraft):
        own, rows = self._separation_observations(aircraft)
        for target in self.pilots.separation_candidates(own,rows,self.policy['pilot']):
            if not self._holding_leg_clear((aircraft.latitude,aircraft.longitude,aircraft.altitude),target):
                continue
            # Unknown terrain is not permission to leave the approach. Level
            # transfer avoids climbing through a predecessor's waiting height.
            clear = True
            for i in range(13):
                lat=aircraft.latitude+(target[0]-aircraft.latitude)*i/12
                lon=aircraft.longitude+(target[1]-aircraft.longitude)*i/12
                if target[2] < self._ground_height(lat,lon,float('inf')) + self.policy['pilot']['traffic_vertical_m']:
                    clear = False
                    break
            if clear:
                return target
        return None

    # The step's physics goes to the pool a handful of aircraft per task
    # (`ScenarioPilots.submit_many`), so the pool is asked a few times a step
    # rather than once per aircraft. Each aircraft still gets its own answer
    # and its own failure, and the answers are read back at the barrier in
    # fleet order as before. Submissions are still handed over as the loop
    # goes, so the pool flies the first aircraft while the loop reviews the
    # rest. A pilot without `submit_many` is asked one aircraft at a time.
    def _submit_native(self, aircraft_id, seconds, target):
        if not self._native_chunk:
            return self.pilots.submit(aircraft_id, seconds, target)
        slot = _NativeSlot()
        self._native_pending.append((slot, (aircraft_id, seconds, target)))
        if len(self._native_pending) >= self._native_chunk:
            self._flush_native()
        return slot

    def _flush_native(self):
        pending = getattr(self, '_native_pending', None)
        if not pending:
            return
        self._native_pending = []
        answers = self.pilots.submit_many([request for _slot, request in pending])
        for (slot, _request), answer in zip(pending, answers):
            slot.bind(answer)

    def _observe_native(self, aircraft, route, target, sample, now):
        previous_guidance = aircraft.telemetry.get('guidance',{}).get('reason')
        aircraft.telemetry = sample
        guidance = sample.get('guidance') or {}
        if guidance.get('available') and previous_guidance!=guidance.get('reason'):
            self._record(now,'pilot_guidance',aircraft.flight,reason=guidance['reason'],
                         waypoint_index=guidance.get('waypoint_index'))
        aircraft.place(sample["latitude_deg"], sample["longitude_deg"], sample["altitude_m"], sample["heading_deg"])
        aircraft.speed_mps = sample["speed_mps"]
        # The physics measured its own vertical rate, so that is used rather
        # than a difference of two heights.
        climb = sample.get("climb_mps")
        if isinstance(climb, (int, float)) and climb == climb:
            aircraft.climb_mps = float(climb)
        aircraft.remember(now)
        aircraft.index, aircraft.elapsed = sample["phase_index"], sample["phase_elapsed"]
        aircraft.phase = HOLD if target is not None else route.phases[aircraft.index].stage
        departure=next(p for p in route.phases if p.stage=='takeoff').points[0]
        departure_distance=math.hypot((aircraft.latitude-departure[0])*111320,
            (aircraft.longitude-departure[1])*111320*math.cos(math.radians(departure[0])))
        if aircraft.phase != "takeoff" and departure_distance>=self.policy['pilot']['traffic_horizontal_m']:
            departure_pad = (aircraft.flight["origin"], route.departure.get("fato") or aircraft.flight["departure_fato"])
            if self._active_pad_owner(departure_pad) == aircraft.flight["flight_id"]:
                self._release_pad_observation(departure_pad, aircraft.flight["flight_id"], now)
                self.psu.complete(aircraft.flight["flight_id"], psu_sequencing.DEPARTURE, now)
        if (route.phases[aircraft.index].stage not in ('takeoff', 'climb') and terminal_paths.clear_of(
                route, 'departure', (aircraft.latitude, aircraft.longitude, aircraft.altitude),
                self._terminal.horizontal_m, self._terminal.vertical_m)):
            self._terminal_release(aircraft, 'departure', now)
        if sample["done"]:
            aircraft.instruction.pop('arrival_readback', None)
            aircraft.instruction.pop('traffic_order', None)
            self.psu.mark_used(aircraft.flight['flight_id'], psu_sequencing.ARRIVAL, now)
            self.pilots.finish(aircraft.aircraft_id)
            aircraft.pilot_active = False
            self._record(now, "touchdown", aircraft.flight, hold_s=round(aircraft.hold_seconds, 1))
            aircraft.index, aircraft.elapsed = route.landing_index + 1, 0.0
            if aircraft.index >= len(route.phases):
                return self._arrive(aircraft, now)
            aircraft.phase = route.phases[aircraft.index].stage
            aircraft.ground = None
            aircraft.telemetry = {}

    def _native_failed(self, aircraft, now, problem):
        # Failed aircraft still occupy space; their bay stays reserved.
        aircraft.instruction.pop('arrival_readback', None)
        aircraft.instruction.pop('traffic_order', None)
        aircraft.failed = True
        self.pilots.finish(aircraft.aircraft_id)
        aircraft.pilot_active = False
        self.problems.append(f"{aircraft.aircraft_id}: {problem}")
        self._record(now, "pilot_failed", aircraft.flight, reason=str(problem))

    # ---- the service -------------------------------------------------------
    def _under_active_final(self, aircraft, pad):
        """Protect a descending owner's entire column, not just its current height."""
        owner_id = self._active_pad_owner(pad)
        flight = self.flights.get(owner_id)
        owner = self.aircraft.get(flight['aircraft_id']) if flight else None
        if (not owner or owner is aircraft or not owner.airborne or not owner.clearance
                or owner.clearance.final_authorized_s is None or owner.clearance.released_s is not None
                or not owner.flight or owner.flight['flight_id'] != owner_id):
            return False
        # Different approach routes can end at very different heights over
        # the same pad. A lower aircraft may already be underneath the owner
        # before its ETA reaches the normal final guard. Brake outside the
        # protected radius, allowing one traffic-clear interval for capture.
        policy = self.policy['pilot']
        if aircraft.altitude >= owner.altitude + policy['traffic_vertical_m']:
            return False
        lat, lon, _ = aircraft.route.phases[aircraft.route.landing_index].points[-1]
        distance = math.hypot((aircraft.latitude-lat)*111320,
                              (aircraft.longitude-lon)*111320*math.cos(math.radians(lat)))
        speed = max(aircraft.speed_mps, policy['approach_horizontal_speed_mps'])
        return distance <= policy['traffic_horizontal_m'] + speed*policy['traffic_clear_s']

    def _at_final_gate(self, aircraft):
        # Queue ETA is a scheduling forecast, not physical approach progress.
        # Keep a final contingency bay latched until its actual rejoin finishes.
        r=self.psu.waiting.reservations.get(aircraft.flight['flight_id'])
        if bool(r and r.get('final_gate')) or aircraft.index>=aircraft.route.landing_index:
            return True
        return self._unimpeded_remaining(aircraft)<=self.policy['psu']['final_guard_s']

    def _unimpeded_remaining(self, aircraft):
        # A manual projection updates the pilot's route progress on each call.
        if (getattr(aircraft, 'external', None) or getattr(self, '_remaining_step_cache', None) is None
                or '_remaining_native' in vars(self) or '_compute_remaining_native' in vars(self)):
            return self._compute_remaining_native(aircraft, include_queue=False)
        return self._remaining_native(aircraft, include_queue=False)

    def _remaining_native(self, aircraft, *, include_queue=True):
        cache = getattr(self, '_remaining_step_cache', None)
        if cache is None or (getattr(aircraft, 'external', None) and aircraft.airborne):
            return (self._compute_remaining_native(aircraft) if include_queue else
                    self._compute_remaining_native(aircraft, include_queue=False))
        policy = self.policy['pilot']
        reservation = ()
        psu = getattr(self, 'psu', None)
        flight = getattr(aircraft, 'flight', None)
        if include_queue and psu is not None and flight:
            entry = psu.waiting.reservations.get(flight['flight_id'])
            if entry and entry.get('state') != 'enroute':
                reservation = tuple(entry.get('rejoin', ()))
        # Sorting the pilot policy for every key cost more than the rest of the
        # key. Equal policies sort to equal items, so sort again only when the
        # policy no longer compares equal to the copy the items were made from.
        items = getattr(self, '_pilot_policy_items', None)
        if items is None or items[0] != policy:
            items = self._pilot_policy_items = (dict(policy), tuple(sorted(policy.items())))
        key = (aircraft.route, aircraft.index, aircraft.latitude, aircraft.longitude,
               aircraft.altitude, int(aircraft.telemetry.get('segment_index', 0)),
               tuple(aircraft.telemetry.get('velocity_ned_mps') or ()),
               aircraft.telemetry.get('tilt_deg'), getattr(aircraft, 'heading', 0.),
               items[1],
               policy['approach_horizontal_speed_mps'], policy['landing_rate_mps'],
               policy['descent_rate_mps'], policy['climb_rate_mps'],
               reservation)
        if key not in cache:
            cache[key] = (self._compute_remaining_native(aircraft) if include_queue else
                          self._compute_remaining_native(aircraft, include_queue=False))
        return cache[key]

    def _route_leg_eta(self, a, b, phase):
        """ETA for one planned leg, shared by automatic and manual pilots."""
        horizontal = math.hypot((b[0]-a[0])*111320,
            (b[1]-a[1])*111320*math.cos(math.radians(a[0])))
        speed = max(1.0, phase.speed_mps)
        if phase.stage == 'descent':
            speed = min(speed, self.policy['pilot']['approach_horizontal_speed_mps'])
        vertical_speed = self.policy['pilot']['landing_rate_mps'] if phase.stage == 'landing' else (
            self.policy['pilot']['descent_rate_mps'] if b[2] < a[2] else
            self.policy['pilot']['climb_rate_mps'])
        return max(horizontal/speed, abs(b[2]-a[2])/max(.1, vertical_speed))

    def _phase_leg_etas(self, phase):
        """Cache individual planned legs, preserving the caller's sum order."""
        pilot = self.policy['pilot']
        points = tuple(tuple(point) for point in phase.points)
        key = (points, phase.stage, phase.speed_mps,
               pilot['approach_horizontal_speed_mps'], pilot['landing_rate_mps'],
               pilot['descent_rate_mps'], pilot['climb_rate_mps'])
        cached = phase._leg_etas
        if cached is None or cached[0] != key:
            values = tuple(self._route_leg_eta(a, b, phase) for a, b in zip(points, points[1:]))
            cached = phase._leg_etas = (key, values)
        return cached[1]

    def _manual_route_projection(self, aircraft):
        """Project a hand-flown pose onto its remaining planned 3-D route."""
        route = aircraft.route
        candidates = []
        for phase_index, phase in enumerate(route.phases[:route.landing_index+1]):
            if phase.stage in GROUND_PHASES:
                continue
            for segment_index, (a, b) in enumerate(zip(phase.points, phase.points[1:])):
                cos_lat = math.cos(math.radians((a[0]+b[0]+aircraft.latitude)/3))
                scale_lon = 111320*cos_lat
                segment = ((b[0]-a[0])*111320, (b[1]-a[1])*scale_lon, b[2]-a[2])
                offset = ((aircraft.latitude-a[0])*111320,
                          (aircraft.longitude-a[1])*scale_lon, aircraft.altitude-a[2])
                length2 = sum(value*value for value in segment)
                fraction = (max(0., min(1., sum(x*y for x,y in zip(offset,segment))/length2))
                            if length2 > 1e-9 else 0.)
                projection = (a[0]+(b[0]-a[0])*fraction,
                              a[1]+(b[1]-a[1])*fraction,
                              a[2]+(b[2]-a[2])*fraction)
                error2 = sum((x-y*fraction)**2 for x,y in zip(offset,segment))
                candidates.append((error2,phase_index,segment_index,fraction,projection,phase))
        if not candidates:
            return None

        progress = aircraft.external.get('pilot_route_progress') if aircraft.external else None
        route_key = getattr(route, 'key', None)
        if progress and progress.get('route_key') == route_key:
            previous = (progress['phase_index'],progress['segment_index'])
            forward = [item for item in candidates if (item[1],item[2]) >= previous]
            if forward:
                candidates = forward
        # At a shared waypoint the later segment wins, avoiding one-tick
        # regressions. Actual route progress never moves backwards.
        chosen = min(candidates,key=lambda item:(item[0],-item[1],-item[2]))
        if progress and progress.get('route_key') == route_key and (
                chosen[1],chosen[2]) == (progress['phase_index'],progress['segment_index']):
            fraction=max(chosen[3],float(progress.get('fraction',0.)))
            a=chosen[5].points[chosen[2]];b=chosen[5].points[chosen[2]+1]
            projection=(a[0]+(b[0]-a[0])*fraction,a[1]+(b[1]-a[1])*fraction,
                        a[2]+(b[2]-a[2])*fraction)
            chosen=(*chosen[:3],fraction,projection,chosen[5])
        if aircraft.external is not None:
            aircraft.external['pilot_route_progress']={'route_key':route_key,
                'phase_index':chosen[1],'segment_index':chosen[2],'fraction':chosen[3]}
        return chosen[1],chosen[2],chosen[4],chosen[5]

    def _manual_remaining_route_eta(self, aircraft):
        """ETA from actual hand-flown pose along the unflown route polyline."""
        projected = self._manual_route_projection(aircraft)
        if projected is None:
            return aircraft.route.remaining_to_touchdown(aircraft.index,aircraft.elapsed)
        phase_index,segment_index,point,phase = projected
        current=(aircraft.latitude,aircraft.longitude,aircraft.altitude)
        estimator = getattr(getattr(self, 'pilots', None), 'remaining_route_estimate', None)
        if estimator:
            return estimator(aircraft.route, policy=self.policy['pilot'], first_index=phase_index,
                segment_index=segment_index, position=current,
                velocity=aircraft.telemetry.get('velocity_ned_mps'), heading=aircraft.heading,
                tilt_deg=aircraft.telemetry.get('tilt_deg'), end_index=aircraft.route.landing_index+1)
        total=self._route_leg_eta(current,point,phase)
        points=[point,*phase.points[segment_index+1:]]
        total+=sum(self._route_leg_eta(a,b,phase) for a,b in zip(points,points[1:]))
        for later in aircraft.route.phases[phase_index+1:aircraft.route.landing_index+1]:
            total+=sum(self._route_leg_eta(a,b,later) for a,b in zip(later.points,later.points[1:]))
        return total

    def _compute_remaining_native(self, aircraft, include_queue=True):
        route = aircraft.route
        if not route or route.landing_index is None or aircraft.index > route.landing_index:
            return 0.0
        current = (aircraft.latitude, aircraft.longitude, aircraft.altitude)
        total = 0.0
        first_index=aircraft.index
        reservation = self.psu.waiting.reservations.get(aircraft.flight['flight_id']) if include_queue else None
        if reservation and reservation['state']=='enroute':reservation=None
        if reservation:
            delta = holding_relative(current,reservation['rejoin'])
            total = (math.hypot(*delta[:2])/max(1.,self.policy['pilot']['approach_horizontal_speed_mps']) +
                abs(delta[2])/max(.1,self.policy['pilot']['descent_rate_mps'])) + 25.
            current = reservation['rejoin']
            first_index=max(first_index,route.descent_index)
        elif aircraft.external and aircraft.airborne:
            return self._manual_remaining_route_eta(aircraft)
        estimator = getattr(getattr(self, 'pilots', None), 'remaining_route_estimate', None)
        if estimator and not reservation:
            return estimator(route, policy=self.policy['pilot'], first_index=first_index,
                segment_index=int(aircraft.telemetry.get('segment_index', 0)), position=current,
                velocity=aircraft.telemetry.get('velocity_ned_mps'), heading=aircraft.heading,
                tilt_deg=aircraft.telemetry.get('tilt_deg'), end_index=route.landing_index+1)
        for index in range(first_index, route.landing_index + 1):
            phase = route.phases[index]
            values = self._phase_leg_etas(phase)
            if index == aircraft.index:
                segment = int(aircraft.telemetry.get('segment_index', 0))
                tail = phase.points[min(segment+1, len(phase.points)-1):]
                if tail:
                    total += self._route_leg_eta(current, tail[0], phase)
                values = values[len(phase.points)-len(tail):]
            for value in values:
                total += value
        return total

    def _refresh_predictions(self, now):
        observations, traffic = {}, []
        ground_observations = tuple(self._ground_observations()) if self.ground_control else ()
        self._assign_landed_gates(now, ground_observations)
        for aircraft in self.aircraft.values():
            if aircraft.flight is None or aircraft.route is None:
                continue
            if (aircraft.phase == 'gate_in' or
                    aircraft.clearance and aircraft.clearance.used_s is not None and not aircraft.airborne):
                landing = aircraft.route.phases[aircraft.route.landing_index].points[-1]
                distance = math.hypot((aircraft.latitude-landing[0])*111320,
                    (aircraft.longitude-landing[1])*111320*math.cos(math.radians(landing[0])))
                if distance >= self.policy['psu']['pad_clear_radius_m']:
                    self._release_arrival_pad(aircraft, now)
            if not aircraft.airborne or aircraft.failed:
                continue
            self._ask_psu(aircraft, now)
            arrival_allocation.review(self,aircraft,now,ground_observations)
            remaining = self._remaining_native(aircraft)
            if aircraft.clearance:
                ready = True
                wait_reason = None
                if self.ground_control and self.policy['psu']['predictive_arrivals']:
                    # The final flag only shapes the deadline, read after the
                    # gate check's early returns. A hand-flown aircraft keeps the
                    # eager call: its route projection records progress.
                    final = self._at_final_gate(aircraft) if aircraft.external else None
                    ready = self._ensure_arrival_gate(aircraft,now,ground_observations,
                        clear_by=lambda: None if (self._at_final_gate(aircraft) if final is None else final)
                        else now+remaining-self.policy['psu']['prediction_buffer_s'])
                    if (aircraft.telemetry.get('guidance') or {}).get('reason') == 'vertical_landing':
                        ready = True
                    if not ready:
                        self.psu.release_uncommitted_stand(aircraft.flight['flight_id'])
                if (aircraft.clearance.approach_started_s is None
                        and aircraft.instruction.get('action') in ('yield', 'wait_clear')):
                    # Traffic has ordered this aircraft behind another one.
                    # Do not book a rolling ETA slot ahead of that leader:
                    # the follower cannot use it while yielding, and the
                    # leader otherwise waits behind an unusable reservation.
                    ready = False
                    wait_reason = '교통 분리 대기'
                capacity = self._arrival_departure_capacity(
                    aircraft.clearance.vertiport, aircraft.clearance.fato,
                    aircraft.flight['flight_id'], now)
                if not capacity.granted and aircraft.clearance.final_authorized_s is None:
                    ready = False
                    wait_reason = capacity.reason
                assignment = self.psu.waiting.reservations.get(aircraft.flight['flight_id'])
                if (ready and self.policy['psu']['predictive_arrivals']
                        and aircraft.clearance.approach_started_s is None
                        and assignment and assignment['state'] != 'enroute'
                        and not self._queue_return_clear(aircraft)):
                    # A free gate is insufficient if this aircraft cannot leave
                    # its bay. Do not let an unstarted, unusable head monopolize
                    # the pad's forecast and stop every ready follower.
                    ready = False
                    wait_reason = '대기점 복귀 경로 확보 대기'
                observations[aircraft.flight['flight_id']] = {'eta_s': now+remaining, 'remaining_s': remaining,
                    'approach_ready': ready, 'approach_wait_reason': wait_reason,
                    **scenario_energy.arrival_observation(self, aircraft, remaining),
                    # Which one a person is flying. The sequencer books that one
                    # first among the arrivals still waiting; it is the only way
                    # it can tell, and it never displaces a committed approach.
                    'manual': bool(aircraft.external)}
            phase = aircraft.route.phases[min(aircraft.index, len(aircraft.route.phases)-1)]
            segment=min(int(aircraft.telemetry.get('segment_index',0)),len(phase.points)-2)
            a,b=phase.points[max(0,segment):max(0,segment)+2]
            north,east=(b[0]-a[0])*111320,(b[1]-a[1])*111320*math.cos(math.radians(a[0]))
            dn,de=(aircraft.latitude-a[0])*111320,(aircraft.longitude-a[1])*111320*math.cos(math.radians(a[0]))
            right_offset=(-east*dn+north*de)/max(1,math.hypot(north,east))
            assignment = self.psu.waiting.reservations.get(aircraft.flight['flight_id'])
            terminal_arrival_active = bool(aircraft.clearance and (
                aircraft.index >= (aircraft.route.descent_index or aircraft.route.landing_index) or
                self._near_queue_entry(aircraft) or
                assignment and assignment.get('state') != 'enroute'))
            traffic.append(dict(aircraft.telemetry, aircraft_id=aircraft.aircraft_id,
                latitude_deg=aircraft.latitude, longitude_deg=aircraft.longitude, altitude_m=aircraft.altitude,
                heading_deg=aircraft.heading, speed_mps=aircraft.speed_mps, phase=aircraft.phase,
                climb_mps=aircraft.climb_mps, right_room_m=phase.detail.get('right_room_m', 0),
                right_offset_m=right_offset,
                resume_target=tuple(b),
                route_phase=phase.stage, destination=aircraft.flight['destination'],
                arrival_fato=aircraft.route.arrival.get('fato'),
                sequence=aircraft.clearance.sequence if aircraft.clearance else None,
                requested_s=aircraft.clearance.requested_s if aircraft.clearance else None,
                approach_started_s=aircraft.clearance.approach_started_s if aircraft.clearance else None,
                final_authorized_s=aircraft.clearance.final_authorized_s if aircraft.clearance else None,
                terminal_arrival_active=terminal_arrival_active,
                psu_holding_assigned=bool(assignment)))
        if self.policy['psu']['predictive_arrivals']:
            previous_stands = {a.aircraft_id: a.clearance.stand for a in self.aircraft.values() if a.clearance}
            self.psu.refresh_arrivals(observations, now, buffer_s=self.policy['psu']['prediction_buffer_s'])
            for row in traffic:
                aircraft = self.aircraft[row['aircraft_id']]
                clearance = aircraft.clearance
                if (not clearance or clearance.released_s is not None or getattr(clearance, 'prediction_s', None) != now
                        or clearance.flight_id not in observations):
                    continue
                # Read the plan issued on this step, after sequencing the
                # whole fleet. Request numbers remain useful as a fallback.
                observed = observations[clearance.flight_id]
                forecast = getattr(clearance, 'arrival_forecast', None)
                row['arrival_fato'] = clearance.fato
                if forecast is None:
                    row['psu_slot_unavailable'] = clearance.approach_s is None
                elif type(forecast.get('order')) is int and forecast['order'] > 0:
                    row.update(psu_forecast=forecast, psu_order=forecast['order'], manual=observed['manual'],
                               unimpeded_soc_pct=observed.get('unimpeded_touchdown_soc_pct'),
                               hold_soc_pct_per_s=observed.get('hold_soc_pct_per_s'))
            for aircraft in self.aircraft.values():
                if (aircraft.clearance and aircraft.clearance.stand is not None
                        and aircraft.clearance.stand != previous_stands.get(aircraft.aircraft_id)):
                    self._retarget_arrival_gate(aircraft, aircraft.clearance.stand)
        commands = self.pilots.traffic_commands(traffic, self.policy['pilot'], now) if hasattr(self.pilots, 'traffic_commands') else {}
        for aircraft in self.aircraft.values():
            if not aircraft.airborne:
                continue
            previous = aircraft.instruction.get('action')
            old_order = aircraft.instruction.get('traffic_order')
            aircraft.instruction = commands.get(aircraft.aircraft_id, {})
            action = aircraft.instruction.get('action')
            order = aircraft.instruction.get('traffic_order')
            if aircraft.flight and (action or previous) and (action != previous or order != old_order):
                self._record(now, 'traffic_advisory', aircraft.flight, action=action or 'clear',
                             traffic_id=aircraft.instruction.get('traffic_id'),
                             **({'traffic_order': order} if order else {}))
            report = aircraft.instruction.get('arrival_readback')
            if report and report['level'] in ('reserve', 'critical'):
                flight_id = aircraft.flight['flight_id']
                last = self._pilot_energy_reports.get(flight_id)
                if last is None or last == 'reserve' and report['level'] == 'critical':
                    self._pilot_energy_reports[flight_id] = report['level']
                    self._record(now, 'pilot_energy_advisory', aircraft.flight, **report)

    def _pilot_arrival_request_decision(self, aircraft):
        """Give observations to the pilot and return its request decision."""
        route = aircraft.route
        remaining = (self._remaining_native(aircraft) if self.pilots or aircraft.external
                     else route.remaining_to_touchdown(aircraft.index, aircraft.elapsed))
        descent_index = route.descent_index if route.descent_index is not None else route.landing_index
        near_entry = self._near_queue_entry(aircraft)
        if self.pilots and hasattr(self.pilots, 'arrival_request_decision'):
            return self.pilots.arrival_request_decision(
                remaining_s=remaining, phase_index=aircraft.index,
                descent_index=descent_index, near_entry=near_entry)
        # Kinematic rehearsal has no native-pilot adapter, but it still models
        # an automatic pilot. Keep that compatibility path explicitly labelled
        # rather than silently making it a PSU or engine policy.
        lead_s = float(self.policy['pilot']['arrival_request_lead_s'])
        due = bool(remaining <= lead_s or aircraft.index >= descent_index or near_entry)
        return {'due':due, 'lead_s':lead_s, 'remaining_s':float(remaining),
                'reason':('kinematic pilot request criterion reached' if due else
                          f'kinematic pilot waits {max(1, math.ceil(remaining-lead_s))} s'),
                'owner':'pilot', 'source':'kinematic-pilot'}

    def _arrival_request_far(self, aircraft):
        """True only when the pilot's arrival request is provably not due yet.

        _fly_ground and _fly_native put the question to the pilot every
        logical step, and answering it exactly walks the whole remaining route
        twice (the queue-entry distance, then the touchdown ETA): about a
        millisecond per aircraft, paid by every aircraft taxiing out all
        morning for an answer that stays "not yet" until the last minutes of
        the flight. Two bounds settle that case without the walk. The
        great-circle distance to the corridor's end is never more than the
        route walked to it, so a far end means the walk is not near either.
        And the ETA from here is never less than the ETA of the phases still
        wholly ahead, so if the pilot would not ask at that smaller figure it
        would not ask at the real one. Whenever a bound leaves the answer
        open -- a hold reserved, a corridor's end within reach, a short flight
        -- the exact question is put to the pilot as before, so what is
        decided, and when, does not change.
        """
        pilots = self.pilots
        if not pilots or aircraft.external or not hasattr(pilots, 'arrival_request_decision'):
            return False
        if hasattr(pilots, 'remaining_route_estimate'):
            # Planned-speed bounds do not bound an observed overspeed. Use the
            # cheap per-step memoized observation ETA for the request decision.
            return False
        route = aircraft.route
        descent_index = route.descent_index
        if descent_index is None or aircraft.index >= descent_index:
            return False
        reservation = self.psu.waiting.reservations.get(aircraft.flight['flight_id'])
        if reservation and reservation['state'] != 'enroute':
            return False
        # The last point the queue-entry walk visits, if it visits any.
        phase = route.phases[descent_index-1]
        if len(phase.points) < (1 if descent_index-1 == aircraft.index else 2):
            return False
        straight = flight_plan.haversine_m((aircraft.latitude, aircraft.longitude), phase.points[-1][:2])
        if straight <= QUEUE_ENTRY_NEAR_M + 1.0:
            return False
        ahead = self._phases_ahead_eta(route, aircraft.index+1)
        if ahead is None:
            return False
        decision = pilots.arrival_request_decision(remaining_s=ahead-1.0, phase_index=aircraft.index,
                                                   descent_index=descent_index, near_entry=False)
        return not decision['due']

    def _phases_ahead_eta(self, route, first_index):
        """ETA of the phases first_index..landing, whole, at the pilot's speeds.

        Kept per phase objects and speeds, so a phase replaced for a hold or a
        changed profile is a different entry. None when no phase is ahead.
        """
        if route.landing_index is None or first_index > route.landing_index:
            return None
        policy = self.policy['pilot']
        phases = tuple(route.phases[first_index:route.landing_index+1])
        key = (phases, policy['approach_horizontal_speed_mps'], policy['landing_rate_mps'],
               policy['descent_rate_mps'], policy['climb_rate_mps'])
        cache = getattr(self, '_phases_ahead_cache', None)
        if cache is None:
            cache = self._phases_ahead_cache = {}
        value = cache.get(key)
        if value is None:
            if len(cache) >= 1024:
                cache.clear()
            value = 0.0
            for phase in phases:
                for a, b in zip(phase.points, phase.points[1:]):
                    value += self._route_leg_eta(a, b, phase)
            cache[key] = value
        return value

    def _ask_psu(self, aircraft, now):
        """Have the automatic pilot ask PSU after its own trigger fires."""
        if aircraft.clearance is not None or aircraft.route.landing_index is None:
            return
        if self._arrival_request_far(aircraft):
            return
        decision = self._pilot_arrival_request_decision(aircraft)
        if not decision['due']:
            return
        remaining = decision['remaining_s']
        flight = aircraft.flight
        choices = self._stands_of(flight['destination'])
        if self.ground_control:
            choices = [stand for stand in choices if self._arrival_candidate(aircraft,stand) is not None]
        clearance = self.psu.request_arrival(
            flight_id=flight["flight_id"], vertiport=flight["destination"],
            fato=aircraft.route.arrival.get("fato") or flight["arrival_fato"],
            stand=flight["arrival_stand"], earliest_s=now + remaining, now_s=now,
            stands=choices,
            defer_stand=self.policy['psu'].get('assign_gate_after_touchdown', False))
        aircraft.clearance = clearance
        if clearance.stand and clearance.stand != flight["arrival_stand"]:
            self._retarget_arrival_gate(aircraft, clearance.stand)
        self._record(now, "arrival_request", flight, role='pilot',
                     direction='pilot_to_psu', request_mode='automatic',
                     trigger_reason=decision['reason'], sequence=clearance.sequence,
                     hold_s=round(clearance.hold_s or 0.0, 1), state=clearance.state,
                     stand=clearance.stand, reason=clearance.reason)

    def _arrival_candidate(self, aircraft, stand):
        try:
            route = self.route(dict(aircraft.flight,arrival_stand=stand))
            if route.arrival.get('fato') != aircraft.route.arrival.get('fato'):
                return None
            return next(p for p in route.phases if p.stage=='gate_in')
        except (ValueError,StopIteration):
            return None

    def _taxi_clear_time(self, aircraft_id, geometry, radius, now):
        """Observed moving, authorized taxi can release a shared swept corridor.

        Never infer movement from a schedule alone, extend an authority, or
        remove the observed body. The endpoint must be outside the corridor.
        """
        other = self.aircraft.get(aircraft_id)
        if (not other or other.failed or other.phase not in ('gate_in','gate_out')
                or other.speed_mps <= .05 or not other.ground or not other.flight):
            return None
        if other.phase == 'gate_out' and (other.flight['flight_id'],'departure') not in self._terminal.claims:
            return None
        ground = other.ground
        authority = ground.get('authority')
        if not authority or authority.route_id != ground['route_id'] or authority.speed_limit_mps <= 0:
            return None
        phase = other.route.phases[other.index]
        profile = phase.detail.get('ground_motion')
        if not profile or not ground['length_m']:
            return None
        own = route_geometry(ground['path_m'])
        total = profile['distances_m'][-1]
        start = ground['distance_m']/max(total,1e-12)*own.length_m
        intervals = own.occupied_intervals(geometry,radius,start)
        if not intervals:
            return None
        exit_m = max(end for _,end in intervals)+.25
        if exit_m >= own.length_m or exit_m > authority.stop_distance_m:
            return None
        end = exit_m/own.length_m*total
        seconds = ground_motion.time_at_distance(profile,end)-ground_motion.time_at_distance(profile,ground['distance_m'])
        seconds *= max(1.,phase.speed_mps/authority.speed_limit_mps)
        seconds += authority.speed_limit_mps/ground_motion.ACCEL_MPS2 + self.policy['psu']['prediction_buffer_s']
        return now+seconds

    def _taxi_clears_before(self, aircraft_id, geometry, radius, now, deadline):
        release = self._taxi_clear_time(aircraft_id,geometry,radius,now)
        return release is not None and release <= deadline

    def _native_leg_seconds(self, phase, a, b):
        horizontal = math.hypot((b[0]-a[0])*111320,
            (b[1]-a[1])*111320*math.cos(math.radians(a[0])))
        speed = max(1.0, phase.speed_mps)
        if phase.stage == 'descent':
            speed = min(speed, self.policy['pilot']['approach_horizontal_speed_mps'])
        vertical_speed = self.policy['pilot']['landing_rate_mps'] if phase.stage == 'landing' else (
            self.policy['pilot']['descent_rate_mps'] if b[2] < a[2] else self.policy['pilot']['climb_rate_mps'])
        return max(horizontal/speed, abs(b[2]-a[2])/max(.1, vertical_speed))

    def _arrival_entry_route(self, aircraft, remaining):
        """Reserve initial approach without pre-locking the future final volume.

        An admitted departure may protect the untouched suffix. The
        actual arrival must be outside it by both the terminal envelope and a
        braking margin. Every native step rechecks before moving, so a delayed
        departure produces a stop before the shared volume, not a new deadline.
        """
        route, rules = self._arrival_authority_route(aircraft.route), self.policy['psu']
        guard = rules['final_guard_s']+rules['prediction_buffer_s']
        if remaining <= guard or not rules.get('progressive_approach',True):
            return None
        legs = [(phase,a,b,self._native_leg_seconds(phase,a,b))
                for phase in route.phases if phase.stage in ('descent','landing')
                for a,b in zip(phase.points,phase.points[1:])]
        total = sum(seconds for _,_,_,seconds in legs)
        cutoff = total-guard
        if cutoff <= 0:
            return None
        prefix, suffix, elapsed = [], [], 0.
        for phase,a,b,seconds in legs:
            end = elapsed+seconds
            if end <= cutoff:
                prefix.append(Phase('descent','initial approach',[a,b],seconds,phase.speed_mps))
            elif elapsed >= cutoff:
                suffix.append(Phase('descent','protected final',[a,b],seconds,phase.speed_mps))
            else:
                f = (cutoff-elapsed)/max(seconds,1e-12)
                split = tuple(a[i]+(b[i]-a[i])*f for i in range(3))
                prefix.append(Phase('descent','initial approach',[a,split],cutoff-elapsed,phase.speed_mps))
                suffix.append(Phase('descent','protected final',[split,b],end-cutoff,phase.speed_mps))
            elapsed = end
        current = (aircraft.latitude,aircraft.longitude,aircraft.altitude)
        brake = max(.1,self.policy['pilot']['approach_brake_mps2'])
        stopping = aircraft.speed_mps**2/(2*brake)+aircraft.speed_mps*2
        tail = Route((route.key,'final-guard',guard),suffix,route.arrival,route.departure,route.flight_model)
        if not terminal_paths.clear_of(tail,'arrival',current,
                self._terminal.horizontal_m+stopping,self._terminal.vertical_m+abs(aircraft.climb_mps)*2):
            return None
        # Include the observed entry position so newly admitted departures must
        # also respect the aircraft just before the authored descent starts.
        if aircraft.index < (route.descent_index or 0):
            prefix.insert(0,Phase('descent','approach entry',[current,prefix[0].points[0]],0,aircraft.speed_mps))
        key = (route.key,'entry',guard,current if aircraft.index < (route.descent_index or 0) else None)
        entry_route = Route(key,prefix,route.arrival,route.departure,route.flight_model)
        entry_route.terminal_scope = 'initial'
        return entry_route


    def _arrival_staging_clear(self, aircraft, departure, observations):
        """An actually empty independent FATO can hold one landed aircraft.

        Its body must leave the dependency's entire taxi and takeoff route open.
        The normal terminal/pad checks still run before vertical entry; ground
        authority alone moves the landed aircraft, and owns all taxi stop lines.
        """
        if not departure.route or not departure.flight:
            return False
        c, port = aircraft.clearance, aircraft.flight['destination']
        departure_pad = departure.route.departure.get('fato') or departure.flight['departure_fato']
        if self._same_fato(port,c.fato,departure_pad):
            return False
        if (not self.psu.fato_usable(port, c.fato, aircraft.flight['flight_id'], now_s=self.time_s)
                if self.psu.resource_monitor is not None else
                self._active_pad_owner((port,c.fato)) not in (None,aircraft.flight['flight_id'])):
            return False
        landing = aircraft.route.phases[aircraft.route.landing_index].points[-1]
        point = self._ground_xy(port,landing)
        if any(o.aircraft_id != aircraft.aircraft_id and o.vertiport_id == port
               and math.dist(o.point_m,point) <= self._ground_radius(aircraft)+o.radius_m
               for o in observations):
            return False
        taxi = next((p for p in departure.route.phases if p.stage=='gate_out'),None)
        if taxi is None:
            return False
        if self._phase_ground_geometry(port, taxi).occupied_intervals(
                route_geometry((point,)),self._ground_radius(aircraft)+self._ground_radius(departure)):
            return False
        return not self._terminal.overlap(aircraft.route,'arrival',departure.route,'departure')

    def _forecast_arrival_gate(self, aircraft, now, observations, clear_by_s, native_final):
        """Reserve an occupied gate behind its observed departing owner.

        Future intent is exclusive and separate from actual occupancy. A short
        on-pad wait is admitted only on a free, independent landing FATO. A
        stopped dependency cancels airborne admission on the next decision.
        """
        rules, c, flight = self.policy['psu'], aircraft.clearance, aircraft.flight
        if (not rules.get('predictive_ground',True) or not rules['predictive_arrivals']
                or not aircraft.airborne or aircraft.failed or not self.ground_control):
            return False
        observations = tuple(self._ground_observations()) if observations is None else tuple(observations)
        remaining = self._remaining_native(aircraft) if self.pilots else aircraft.route.remaining_to_touchdown(aircraft.index,aircraft.elapsed)
        final = clear_by_s is None
        deadline = (now+remaining+rules.get('landing_staging_wait_s',30.) if final else clear_by_s)
        deadline = min(deadline,now+rules.get('ground_lookahead_s',120.))
        stands = sorted(self._stands_of(flight['destination']),key=lambda s:(s!=c.stand,s!=flight['arrival_stand'],s))
        for stand in stands:
            if not self.psu.tuning.reassign_stand and stand != flight['arrival_stand']:
                continue
            if native_final and stand != c.stand:
                continue
            owner = self.psu._stands.occupant(flight['destination'],stand)
            departure = self.aircraft.get(owner)
            if (not departure or not departure.flight or departure.phase!='gate_out'
                    or departure.flight['origin']!=flight['destination']
                    or departure.flight['departure_stand']!=stand
                    or self.psu._stands.reservation(flight['destination'],stand) not in (None,flight['flight_id'])):
                continue
            candidate = self._arrival_candidate(aircraft,stand)
            if candidate is None:
                continue
            geometry = self._phase_ground_geometry(flight['destination'], candidate)
            radius = self._ground_radius(aircraft)+self._ground_radius(departure)
            # Include the stand's authored radius when proving off-block release.
            gate = next((g for g in self._layout(flight['destination'])['gates'] if g['id']==stand),{})
            spot = route_geometry((self._ground_xy(flight['destination'],self._stand_place(flight['destination'],stand)),))
            gate_time = self._taxi_clear_time(owner,spot,max(radius,float(gate.get('radius_m',7.2))+self._ground_radius(departure)),now)
            exit_time = self._taxi_clear_time(owner,geometry,radius,now)
            if gate_time is None or exit_time is None or max(gate_time,exit_time)>deadline:
                continue
            release = max(gate_time,exit_time)
            if self._gate_path_blockers(aircraft,candidate,observations,now=now,clear_by_s=deadline):
                continue
            if final and (rules.get('landing_staging_wait_s',30.)<=0
                          or not self._arrival_staging_clear(aircraft,departure,observations)):
                continue
            if c.stand != stand or aircraft.route.arrival.get('gate') != stand:
                if not self._retarget_arrival_gate(aircraft,stand,expected_departure=owner):
                    continue
            else:
                self.psu._stands.reserve_future(flight['destination'],stand,flight['flight_id'],owner)
            c.gate_release_aircraft_id, c.gate_available_s = owner, release
            c.landing_staging = final
            c.gate_reason = ('선착륙 후 FATO 대기' if final else '출발편 뒤 게이트 선예약')+f', {owner} → {stand}'
            self._decision(now,flight,'arrival_resources','staging' if final else 'forecast',c.gate_reason,
                           vertiport=flight['destination'],fato=c.fato,stand=stand,
                           gate_release_aircraft_id=owner,gate_available_s=round(release,1),
                           landing_staging=final)
            return True
        return False

    def _gate_path_blockers(self, aircraft, phase, observations=None, *, now=None, clear_by_s=None, geometry=None):
        port = aircraft.flight['destination']
        if geometry is None:
            geometry = self._phase_ground_geometry(port, phase)
        start = 0.0
        if aircraft.phase == 'gate_in' and aircraft.ground and phase is aircraft.route.phases[aircraft.index]:
            total = phase.detail.get('ground_motion',{}).get('distances_m',[1])[-1]
            start = aircraft.ground['distance_m']/max(total,1e-12)*geometry.length_m
        observations = self._ground_observations() if observations is None else observations
        return sorted(o.aircraft_id for o in observations
            if o.aircraft_id!=aircraft.aircraft_id and o.vertiport_id==port and
            geometry.occupied_intervals(route_geometry((o.point_m,)),
                                        self._ground_radius(aircraft)+o.radius_m,start)
            and not (clear_by_s is not None and now is not None and
                self._taxi_clears_before(o.aircraft_id,geometry,self._ground_radius(aircraft)+o.radius_m,now,clear_by_s)))

    def _assign_landed_gates(self, now, observations=None):
        """Assign GATEs in observed touchdown order, then choose a taxi path.

        A landing clearance owns only the FATO.  Once contact is observed the
        earliest landed unassigned aircraft gets the first usable GATE.  The
        destination vertiport supplies up to two path alternatives; PSU commits
        the selected GATE/path bundle while the ground controller later limits
        actual movement along it.
        """
        if not self.policy['psu'].get('assign_gate_after_touchdown', False):
            return
        observations = tuple(self._ground_observations()) if observations is None else tuple(observations)
        waiting = []
        for aircraft in self.aircraft.values():
            c = aircraft.clearance
            if (not aircraft.flight or not c or not c.deferred_stand or c.stand is not None
                    or c.used_s is None or c.released_s is not None or aircraft.failed):
                continue
            waiting.append((float(c.used_s), c.sequence or 0, c.flight_id, aircraft))
        for _, _, _, aircraft in sorted(waiting, key=lambda item:item[:3]):
            c, flight = aircraft.clearance, aircraft.flight
            planned = c.planned_stand or flight.get('arrival_stand')
            needs_charge = aircraft.energy.soc_pct <= aircraft.energy.profile['low_pct']
            wants_charge = aircraft.energy.soc_pct < aircraft.energy.profile['charge_target_pct']
            speed = next(p.speed_mps for p in aircraft.route.phases if p.stage == 'gate_in')
            stands = self._stands_of(c.vertiport)
            if not self.psu.tuning.reassign_stand:
                stands = [stand for stand in stands if stand == planned]
            else:
                stands = sorted(stands, key=lambda stand:(stand != planned, stand))
            candidates, report = [], []
            for stand in stands:
                if not self.psu._stands.free(c.vertiport, stand, c.flight_id):
                    report.append({'stand':stand, 'reason':'점유 또는 예약 중', 'routes':[]})
                    continue
                proposals = self._arrival_ground_proposals(aircraft, stand, observations)
                if not proposals:
                    # Hosts without the proposal API retain one authored route.
                    candidate = self._arrival_candidate(aircraft, stand)
                    if candidate is not None:
                        blocked = self._gate_path_blockers(aircraft,candidate,observations)
                        proposals = ({'route_id':None,'rank':1,'nodes':[],
                            'points':[p[:2] for p in candidate.points],
                            'distance_m':candidate.distance_m,
                            'clear_distance_m':0.0 if blocked else candidate.distance_m,
                            'blocked_by':blocked},)
                charger = scenario_energy.usable_charger(self, c.vertiport, stand, aircraft, now)
                charger_id = charger['id'] if charger else None
                rows=[]
                for proposal in proposals:
                    blocked = tuple(proposal.get('blocked_by') or ())
                    distance = float(proposal.get('distance_m') or 0.0)
                    clear_distance = float(proposal.get('clear_distance_m') or 0.0)
                    points = proposal.get('points') or ()
                    if len(points) < 2:
                        continue
                    estimate_points = [(aircraft.latitude, aircraft.longitude), *points[1:]]
                    _, profile, _, duration = ground_motion.prepare(estimate_points, speed, ground_motion.TAXI_START_STOP_HOLD_S)
                    leg = {'duration_s':duration, 'ground_motion':profile}
                    ground_motion.align_start(leg, aircraft.heading or 0.)
                    taxi_s = leg['duration_s']
                    rows.append({'route_id':proposal.get('route_id'),'rank':proposal.get('rank'),
                                 'distance_m':round(distance,2),'clear_distance_m':round(clear_distance,2),
                                 'expected_taxi_s':round(taxi_s,1),'blocked_by':list(blocked)})
                    clear = not blocked and clear_distance >= distance-1e-7
                    access = (not clear, 0. if clear else -clear_distance)
                    order = (access, taxi_s, distance, stand != planned, int(proposal.get('rank') or 1), stand)
                    candidates.append((order, {'stand':stand, 'proposal':proposal, 'exit_access':access,
                                               'expected_taxi_s':taxi_s, 'charger_id':charger_id}))
                report.append({'stand':stand,'reason':'경로 후보 있음' if rows else '연결 경로 없음',
                               'charger_id':charger_id,'routes':rows})
            if not candidates:
                c.gate_reason='접지 순서 GATE 대기, 사용 가능한 GATE 또는 연결 경로 없음'
                aircraft.instruction={'action':'ground_wait','reason':c.gate_reason,'updated_s':now}
                self._decision(now,flight,'arrival_gate_after_touchdown','hold',c.gate_reason,
                               touchdown_s=c.used_s,candidates=report)
                continue
            choose = getattr(self.vertiport_operators, 'recommend_arrival_gate', None)
            offers = [offer for _, offer in sorted(candidates, key=lambda item:item[0])]
            reserve_arrivals = 0
            if choose and not needs_charge:
                for other in self.aircraft.values():
                    pending = other.clearance
                    if (other is aircraft or not pending or other.failed or pending.vertiport != c.vertiport
                            or pending.stand or pending.released_s is not None or pending.state == psu_sequencing.REFUSED
                            or not other.flight or not (other.airborne or pending.used_s is not None)):
                        continue
                    expected = (pending.arrival_forecast or {}).get('touchdown_soc_pct')
                    reserve = other.energy.profile['low_pct']
                    if other.energy.soc_pct <= reserve or (expected is not None and expected <= reserve):
                        reserve_arrivals += 1
            chosen = (choose(c.vertiport, offers, needs_charge=needs_charge, wants_charge=wants_charge,
                             reserve_arrivals=reserve_arrivals) if choose else offers[0])
            stand, proposal = chosen['stand'], chosen['proposal']
            taxi_s, charger_id = chosen['expected_taxi_s'], chosen['charger_id']
            reason = f"접지 순서 GATE 배정 {stand}, 지상경로 {proposal.get('rank') or 1}안, 예상 지상 주행 {taxi_s:.0f}초"
            if chosen.get('service_reason'):
                reason += ', ' + chosen['service_reason']
            try:
                accepted=self._retarget_arrival_gate(
                    aircraft,stand,ground_route=proposal,post_touchdown=True,reason=reason)
            except (ValueError,RuntimeError) as error:
                c.gate_reason='접지 후 GATE 배정 재검토, '+str(error)
                aircraft.instruction={'action':'ground_wait','reason':c.gate_reason,'updated_s':now}
                self._decision(now,flight,'arrival_gate_after_touchdown','hold',c.gate_reason,
                               touchdown_s=c.used_s,candidates=report)
                continue
            if accepted:
                if aircraft.instruction.get('action')=='ground_wait':
                    aircraft.instruction={}
                self._record(now,'arrival_gate_assigned',flight,role='psu',direction='psu_to_pilot',
                    stand=stand,touchdown_s=c.used_s,route_id=proposal.get('route_id'),
                    route_rank=proposal.get('rank'),blocked_by=proposal.get('blocked_by') or [],
                    expected_taxi_s=round(taxi_s,1),charger_id=charger_id,needs_charge=needs_charge,
                    reserve_arrivals=reserve_arrivals,reason=reason)
                self._diagnostic(now,'vertiport_ground_control','arrival_route_proposals',
                    flight_id=c.flight_id,aircraft_id=aircraft.aircraft_id,vertiport=c.vertiport,
                    touchdown_s=c.used_s,selected_stand=stand,
                    selected_route_id=proposal.get('route_id'),candidates=report)
                self._decision(now,flight,'arrival_gate_after_touchdown','assigned',reason,
                    touchdown_s=c.used_s,stand=stand,route_id=proposal.get('route_id'),
                    route_rank=proposal.get('rank'))

    def _ensure_arrival_gate(self, aircraft, now, observations=None, *, clear_by_s=None, clear_by=None):
        """Validate a reachable gate/egress bundle before final entry.

        Existing valid assignments win ties. Moving aircraft keep their route
        until stopped; final native alignment never resets or redirects pose.
        ``clear_by``, when given, supplies ``clear_by_s`` only once it is read,
        after the early returns below: the final-gate ETA behind it is then
        not computed for a decision that does not use it.
        """
        c,flight = aircraft.clearance,aircraft.flight
        if c is None or flight is None or c.state==psu_sequencing.REFUSED:
            return False
        if c.deferred_stand and c.used_s is None:
            # Before touchdown the FATO, approach volume and separation are the
            # landing decision.  GATE/path assignment begins only after contact.
            return True
        if c.deferred_stand and c.stand is None:
            self._assign_landed_gates(now,observations)
            return c.stand is not None
        if clear_by is not None:
            clear_by_s = clear_by()
        current = c.stand
        c.gate_release_aircraft_id = c.gate_available_s = c.landing_staging = None
        phase = next((p for p in aircraft.route.phases if p.stage=='gate_in'),None)
        if current and current!=aircraft.route.arrival.get('gate'):
            phase = self._arrival_candidate(aircraft,current)
        free = bool(current and self.psu._stands.free(flight['destination'],current,flight['flight_id']))
        blocked = self._gate_path_blockers(aircraft,phase,observations,now=now,clear_by_s=clear_by_s) if phase else []
        if free and phase and not blocked:
            if aircraft.route.arrival.get('gate')!=current:
                return self._retarget_arrival_gate(aircraft,current)
            # A clearance alone is not a live reservation. Reacquire before
            # promising egress, and remove a reason for an obstacle now gone.
            self.psu._stands.reserve(flight['destination'],current,flight['flight_id'])
            if (c.gate_reason or '').startswith(('착륙 출구 확보 대기','사용 가능한 주기장 확보 대기','출발편 뒤 게이트 선예약','선착륙 후 FATO 대기')):
                c.gate_reason = '계획 주기장 유지' if current==flight['arrival_stand'] else f'배정 주기장 {current} 유지'
            return True
        native_final = (aircraft.telemetry.get('guidance') or {}).get('landing_yaw_mutable') is False
        may_change = (not native_final and (not free or blocked) and
                      (aircraft.phase!='gate_in' or aircraft.speed_mps<.01))
        if may_change:
            candidates=[]
            for stand in self._stands_of(flight['destination']):
                if not self.psu.tuning.reassign_stand and stand!=flight['arrival_stand']: continue
                if not self.psu._stands.free(flight['destination'],stand,flight['flight_id']): continue
                candidate=self._arrival_candidate(aircraft,stand)
                if candidate is None: continue
                if aircraft.phase=='gate_in':
                    try:
                        taxi=flight_plan.taxi_path_from_position(self._layout(flight['destination']),
                            (aircraft.latitude,aircraft.longitude),stand)
                    except ValueError: continue
                    candidate=Phase('gate_in','재배정',[(a,b,aircraft.altitude) for a,b in taxi['points']],0,0)
                if self._gate_path_blockers(aircraft,candidate,observations,now=now,clear_by_s=clear_by_s): continue
                candidates.append((stand!=current,stand!=flight['arrival_stand'],candidate.distance_m,stand))
            for *_,stand in sorted(candidates):
                try:
                    if self._retarget_arrival_gate(aircraft,stand): return True
                except ValueError: continue
        if self._forecast_arrival_gate(aircraft,now,observations,clear_by_s,native_final):
            return True
        c.gate_reason = ('착륙 출구 확보 대기: '+', '.join(blocked)) if blocked else '사용 가능한 주기장 확보 대기'
        return False

    def _retarget_arrival_gate(self, aircraft, stand, *, expected_departure=None,
                               ground_route=None, post_touchdown=False, reason=None):
        if aircraft.phase == 'gate_in' and aircraft.speed_mps > .01:
            return False
        # A person has read the gate number and is walking the aircraft to it.
        # An automatic arrival re-plans its taxi inside the same tick and costs
        # nothing to move; a pilot has to be told, and being told a different
        # gate *after landing* is how a taxi ends up at the wrong stand. The
        # guard above only holds while they happen to be rolling, so stopping
        # to read the panel was enough to have the number changed underneath
        # them. Once they are down, the gate they were given stands. Before
        # they leave and while they are in the air it is still free to change:
        # that is where the service is meant to settle it, and where they are
        # told in time to fly to it.
        if (aircraft.external and aircraft.external.get('departed') and not aircraft.airborne
                and not post_touchdown):
            return False
        flight = aircraft.flight
        reassigned = dict(flight, arrival_stand=stand)
        replacement = self.route(reassigned)
        if replacement.arrival.get("fato") != aircraft.route.arrival.get("fato"):
            raise ValueError("배정 변경이 다른 FATO 접근을 요구합니다")
        ground = next(p for p in replacement.phases if p.stage == 'gate_in')
        if ground_route is not None:
            points = list(ground_route.get('points') or ())
            if len(points) < 2:
                raise ValueError('도착 지상경로가 FATO와 GATE를 연결하지 않습니다')
            path,profile,_,duration=ground_motion.prepare(points,ground.speed_mps,8)
            detail=dict(ground.detail,ground_motion=profile,
                        taxi_waypoints=tuple(tuple(p[:2]) for p in points),
                        taxi_nodes=list(ground_route.get('nodes') or ()),
                        vertiport_route_id=ground_route.get('route_id'),
                        vertiport_route_rank=ground_route.get('rank'))
            altitude=ground.points[0][2]
            ground=Phase('gate_in',ground.label,[(a,b,altitude) for a,b in path],
                         duration,ground.speed_mps,detail)
        if aircraft.phase == 'gate_in' and ground_route is None:
            taxi = flight_plan.taxi_path_from_position(self._layout(flight['destination']),
                                                      (aircraft.latitude,aircraft.longitude),stand)
            path,profile,_,duration = ground_motion.prepare(taxi['points'],ground.speed_mps,8)
            detail = dict(ground.detail,ground_motion=profile,taxi_nodes=taxi['nodes'])
            ground = Phase('gate_in',ground.label,[(a,b,aircraft.altitude) for a,b in path],duration,ground.speed_mps,detail)
        phases = [ground
                  if p.stage == "gate_in" else p for p in aircraft.route.phases]
        previous = aircraft.route
        rebuilt = Route(previous.key,phases,replacement.arrival,previous.departure,previous.flight_model)
        rebuilt.direct = previous.direct
        rebuilt.boarding,rebuilt.alighting = previous.boarding,replacement.alighting
        reason = reason or f"도착 경로 재배정 {previous.arrival.get('gate') or flight['arrival_stand']} → {stand}"
        # Check before touching the pilot. The serialized engine is the only
        # reservation writer; publish the reservation/route together only after
        # the fallible native boundary call has returned.
        if aircraft.clearance and not (self.psu._stands.free(flight['destination'],stand,flight['flight_id']) or
                expected_departure is not None and self.psu._stands.occupant(flight['destination'],stand)==expected_departure
                and self.psu._stands.reservation(flight['destination'],stand) in (None,flight['flight_id'])):
            raise ValueError('도착 주기장이 이미 점유 또는 예약되어 있습니다')
        if (not post_touchdown and aircraft.pilot_active and self.pilots
                and hasattr(self.pilots,'set_landing_yaw')):
            heading = ground.at_fraction(0)[3]
            if heading is not None:
                capable = getattr(getattr(self.pilots,'library',None),'terminal_guidance_capable',True)
                accepted = capable and self.pilots.set_landing_yaw(aircraft.aircraft_id,heading)
                if not accepted: reason += ', 접지 후 지상 정렬'
        if aircraft.clearance:
            self.psu.assign_arrival_stand(flight['flight_id'],stand,self.time_s,reason,expected_departure=expected_departure)
        # An early arrival reservation may change while taxiing out. Only the
        # arrival path was replaced: retain departure progress and its claim.
        if aircraft.phase == 'gate_in':
            if self.ground_control and aircraft.ground:
                self.ground_control.release(aircraft.aircraft_id,aircraft.ground['route_id'])
            aircraft.ground = None
        aircraft.gate_revision += 1
        if aircraft.clearance: aircraft.clearance.gate_reason = reason
        aircraft.route = rebuilt
        if aircraft.phase == 'gate_in': aircraft.elapsed = 0.0
        self._record(self.time_s,'gate_reassigned',flight,stand=stand,planned_stand=flight['arrival_stand'],
                     reason=reason,gate_revision=aircraft.gate_revision)
        return True

    def _release_arrival_pad(self, aircraft, now):
        """Release native pad ownership after observed taxi clears its radius.

        The legacy kinematic path calls at touchdown. Disabling early release
        keeps either path reserved through arrival at the stand.
        """
        if not self.policy["psu"]["release_pad_at_touchdown"] or aircraft.flight is None:
            return
        if aircraft.route is not None:
            landing = aircraft.route.phases[aircraft.route.landing_index].points[-1]
            distance = math.hypot((aircraft.latitude-landing[0])*111320,
                (aircraft.longitude-landing[1])*111320*math.cos(math.radians(landing[0])))
            if distance < self.policy['psu']['pad_clear_radius_m']:
                return
        flight_id = aircraft.flight["flight_id"]
        pad = (aircraft.flight["destination"],
               (aircraft.route.arrival or {}).get("fato") or aircraft.flight["arrival_fato"])
        if self._active_pad_owner(pad) == flight_id:
            self._release_pad_observation(pad, flight_id, now)
        self.psu.complete(flight_id, psu_sequencing.ARRIVAL, now)
        self._terminal_release(aircraft, 'arrival', now)

    def _hold_phases(self, aircraft, finished, now,ground_observations=None):
        """The three phases of a hold, or None when the aircraft may carry on.

        The hold is entered where the aircraft would otherwise start down the
        arrival corridor: it leaves the corridor, waits clear of it, and comes
        back to the same point. Entering it anywhere later would mean holding on
        the approach, which is the one place a hold must not be.
        """
        clearance = aircraft.clearance
        route = aircraft.route
        if clearance is None or route.descent_index is None:
            return None
        returning = finished.stage == HOLD_RETURN
        if aircraft.index - 1 != route.descent_index and not (self.ground_control and returning):
            return None
        gate_ready = not self.ground_control or self._ensure_arrival_gate(aircraft,now,ground_observations)
        capacity = self._arrival_departure_capacity(
            clearance.vertiport, clearance.fato, aircraft.flight['flight_id'], now)
        gate_ready = gate_ready and capacity.granted
        route = aircraft.route
        # A slot is only an ETA. In a rehearsal, just as in native flight,
        # the previous aircraft may still be on the pad waiting for a carrier.
        # Claim it exactly once, at entry to the final leg, never on a timer.
        wait = max(0.0, (clearance.cleared_s or now) - now
                   - route.remaining_to_touchdown(aircraft.index, 0.0))
        if (self.ground_control and gate_ready
                and (returning or not clearance.holding or wait < self.psu.tuning.minimum_hold_s)):
            gate_ready = self._commit_final_arrival(
                aircraft, (clearance.vertiport, clearance.fato), now)
            if not gate_ready:
                clearance.gate_reason = '선행편 착륙장 이탈 대기'
        if returning and gate_ready:
            aircraft.hold = None
            self._holds.get(aircraft.flight['destination'],{}).pop(aircraft.aircraft_id,None)
            self.psu.waiting.release(aircraft.flight['flight_id'])
            return None
        if aircraft.hold is not None and not returning:
            return None
        if not clearance.holding and gate_ready:
            return None
        if not gate_ready:
            wait = max(wait,self.psu.tuning.stand_wait_s,self.psu.tuning.minimum_hold_s)
            aircraft.instruction = {'clearance':'hold','clearance_reason':(
                capacity.reason if not capacity.granted else clearance.gate_reason)}
        if wait < self.psu.tuning.minimum_hold_s:
            return None
        entry = finished.points[-1]
        # The pattern is drawn to fit the wait: far enough out to be clear of the
        # approach, near enough that the aircraft is waiting rather than
        # commuting. Two thirds of the wait is spent getting there and back at
        # most, which leaves a third of it actually stopped.
        rules = self.policy["psu"]
        radius = min(rules["hold_radius_m"],
                     max(rules["hold_min_radius_m"], wait * rules["hold_speed_mps"] / 3.0))
        if getattr(self,'obstacles',None) is not None:
            policy=self.policy['pilot']
            claim=self.psu.waiting.reserve(aircraft.flight['flight_id'],aircraft.flight['destination'],
                self._queue_candidates(aircraft),entry,now,policy['traffic_horizontal_m'],
                policy['traffic_vertical_m'],lambda point:self._holding_leg_clear(entry,point))
            fix,slot=(claim['target'],claim['slot']) if claim else (entry,None)
        else:
            fix, slot = self._holding_fix(aircraft.flight["destination"], entry, radius)
        aircraft.hold_slot = slot
        travel = flight_plan.haversine_m((entry[0], entry[1]), (fix[0], fix[1]))
        speed = rules["hold_speed_mps"]
        leg_s = travel / speed if speed else 0.0
        # The transition out and back is flown, so only what is left is waited.
        # A wait the round trip has already used up still stops: an aircraft that
        # turned out of the corridor and straight back was never holding.
        station = max(rules["hold_min_station_s"], wait - 2 * leg_s)
        return [
            Phase(HOLD_EXIT, "역천이, 대기 지점 이동", [entry, fix], leg_s, speed,
                  {"hold_seconds": round(wait, 1)}),
            Phase(HOLD, "PSU 대기", [fix, fix], station, 0.0,
                  {"sequence": clearance.sequence, "hold_seconds": round(wait, 1)}),
            Phase(HOLD_RETURN, "접근 복귀", [fix, entry], leg_s, speed, {}),
        ]

    def _enter_hold(self, aircraft, phases, now):
        route = aircraft.route
        rebuilt = Route(route.key, route.phases[:aircraft.index] + phases + route.phases[aircraft.index:],
                        route.arrival, route.departure, route.flight_model)
        rebuilt.direct = route.direct
        rebuilt.boarding,rebuilt.alighting = route.boarding,route.alighting
        aircraft.route = rebuilt
        aircraft.hold = {"entered_s": now, "seconds": phases[0].detail.get("hold_seconds", 0.0),
                         "sequence": aircraft.clearance.sequence if aircraft.clearance else None,

                         # The slot is kept with the hold, so the next aircraft
                         # to wait for this deck is given a different one.
                         "slot": getattr(aircraft, "hold_slot", None)}
        aircraft.hold_seconds += float(aircraft.hold["seconds"] or 0.0)
        aircraft.elapsed = 0.0
        aircraft.phase = HOLD_EXIT
        self._holds.setdefault(aircraft.flight["destination"], {})[aircraft.aircraft_id] = aircraft.hold
        self._record(now, "hold", aircraft.flight, seconds=round(aircraft.hold["seconds"], 1),
                     sequence=aircraft.hold["sequence"])

    def _holding_fix(self, vertiport_id, entry, radius_m=None):
        """A place to wait that is clear of the corridors and of other holders.

        Answers the fix and the slot it took, so the caller can record the slot
        against the aircraft and the next one to wait here is sent elsewhere.
        """
        record = self._vertiports.get(vertiport_id) or {}
        centre = (float(record.get("latitude") or entry[0]), float(record.get("longitude") or entry[1]))
        corridors = self._corridors.get(vertiport_id) or set()
        taken = self._holds.get(vertiport_id) or {}
        used = {holder.get("slot") for holder in taken.values() if holder.get("slot") is not None}
        # Spread horizontally before climbing through an existing holder's
        # altitude. If the ring is full, use a new ring, never wrap to slot 0.
        used = {tuple(slot) if len(slot) == 3 else (*slot, 0) for slot in used}
        bearings = [(index, index * (360.0 / HOLD_SLOTS)) for index in range(HOLD_SLOTS)]
        clear = [(index, bearing) for index, bearing in bearings
                 if not any(_angle_between(bearing, corridor) < CORRIDOR_CLEARANCE_DEG for corridor in corridors)]
        if not clear:
            raise ValueError('접근 회랑과 분리된 대기 구역이 없습니다')
        rules = self.policy['psu']
        pilot = self.policy['pilot']
        minimum = max(HOLD_MIN_RADIUS_M, rules['hold_min_radius_m'])
        maximum = max(minimum, float(rules['hold_radius_m'] if radius_m is None else radius_m))
        inbound = _bearing(centre, entry)
        distance = flight_plan.haversine_m(centre, entry[:2])
        horizontal_speed = max(1.0, min(rules['hold_speed_mps'], pilot['approach_horizontal_speed_mps']))
        vertical_speed = max(.1, min(pilot['climb_rate_mps'], pilot['descent_rate_mps']))
        deck_height = self._deck_height(vertiport_id)
        occupied = [h['fix'] for h in taken.values() if h.get('fix')]
        ring = 0
        while True:
            choices = []
            for index, bearing in clear:
                # The nearest radial point on this clear bearing, bounded by
                # the operator's holding region. Short waits need not commute
                # to its outer rim. Existing outer rings remain a fallback.
                projection = distance * math.cos(math.radians(_angle_between(bearing, inbound)))
                radius = min(maximum + ring * 600.0, max(minimum + ring * 600.0, projection))
                latitude, longitude = _offset(centre, bearing, radius)
                for tier in range(HOLD_TIERS):
                    slot = (index, tier, ring)
                    if slot in used:
                        continue
                    altitude = deck_height + HOLD_BASE_M + tier * HOLD_TIER_M
                    point = (latitude, longitude, altitude)
                    # Different requested radii must not create geometrically
                    # overlapping positions under different slot identifiers.
                    if any(abs(altitude - p[2]) < pilot['traffic_vertical_m'] and
                           flight_plan.haversine_m(point[:2], p[:2]) < pilot['traffic_horizontal_m']
                           for p in occupied):
                        continue
                    travel = flight_plan.haversine_m(entry[:2], point[:2])
                    return_seconds = max(travel / horizontal_speed, abs(altitude-entry[2]) / vertical_speed)
                    choices.append((return_seconds, travel, tier, index, point, slot))
            if choices:
                best = min(choices)
                return best[-2], best[-1]
            ring += 1

    def _arrive(self, aircraft, now):
        """The flight is over: park the aircraft and hand back what it held."""
        if aircraft.flight:
            self.psu.waiting.release(aircraft.flight['flight_id'])
        flight = aircraft.flight
        clearance = aircraft.clearance
        stand = (clearance.stand if clearance else None) or flight["arrival_stand"]
        self.psu._stands.occupy_reserved(flight['destination'],stand,flight['flight_id'],aircraft.aircraft_id)
        aircraft.vertiport, aircraft.stand = flight["destination"], stand
        spot = self._stand_place(flight["destination"], stand)
        aircraft.place(spot[0], spot[1], spot[2])
        aircraft.speed_mps = aircraft.climb_mps = 0.0
        aircraft.phase = PHASE_PARKED
        # People do not vanish when the wheels stop. The plan drew the walk off
        # against this stand; the aircraft holds them until the last one is
        # away, and the turnaround cannot finish before that.
        carried = int(aircraft.passengers or 0)
        walk = aircraft.route.alighting if aircraft.route else None
        unload_s = max(ALIGHTING_MIN_S, float((walk or {}).get("duration_s") or 0.0)) if carried else 0.0
        aircraft.unloading = {"from_s": now, "duration_s": round(unload_s, 1), "count": carried,
                              "flight_id": flight["flight_id"], "vertiport": flight["destination"],
                              "stand": stand, "schedule": walk} if carried and not aircraft.external else None
        aircraft.passengers = carried
        aircraft.completed += 1
        cabin = flight_schedule.seat_class(aircraft.seats)
        aircraft.ready_s = now + max(cabin["turnaround_seconds"], unload_s)
        self._release_pads_by_owner(flight["flight_id"], now)
        self.psu.complete(flight["flight_id"], psu_sequencing.ARRIVAL, now)
        self._entry_forecasts.pop(flight['flight_id'], None)
        self._arrival_reviews.pop(flight['flight_id'], None)
        self._terminal_release(aircraft, 'arrival', now)
        self._terminal_release(aircraft, 'departure', now)
        holders = self._holds.get(flight["destination"])
        if holders:
            holders.pop(aircraft.aircraft_id, None)
        self._record(now, "in_block", flight, stand=stand,
                     hold_s=round(aircraft.hold_seconds, 1),
                     late_s=round(now - (flight["in_block_s"] or now), 1))
        scenario_energy.arrive(self, aircraft, now)
        aircraft.flight, aircraft.route, aircraft.clearance, aircraft.hold = None, None, None, None
        aircraft.index, aircraft.elapsed, aircraft.hold_seconds = 0, 0.0, 0.0

    def _record(self, now, kind, flight, **detail):
        self._event_sequence += 1
        self.events.append({"event_sequence": self._event_sequence,
                            "departure_fato": flight.get('departure_fato'),
                            "arrival_fato": flight.get('arrival_fato'), "time_s": round(now, 1), "clock": flight_schedule.clock_text(now),
                            "kind": kind, "flight_id": flight["flight_id"],
                            "aircraft_id": flight["aircraft_id"],
                            "origin": flight["origin"], "destination": flight["destination"], **detail})
        if len(self.events) > 20000:
            del self.events[:5000]

    # ---- what the world looks like now -------------------------------------
    def states(self):
        """Every aircraft, wherever it is. Parked ones included: a deck with
        nothing standing on it looks broken, and the day starts with 84 of them."""
        return [self._state(aircraft) for aircraft in self.aircraft.values()]

    def _phase_share(self, aircraft):
        """How far through its current phase the aircraft is, 0 to 1."""
        route = aircraft.route
        if route is None or not (0 <= aircraft.index < len(route.phases)):
            return 1.0
        phase = route.phases[aircraft.index]
        if phase.duration_s <= 0:
            return 1.0
        return min(1.0, max(0.0, aircraft.elapsed / phase.duration_s))

    def _tilt(self, aircraft):
        """Where the rotors point: measured if a pilot is flying it, planned if not."""
        measured = aircraft.telemetry.get("tilt_deg")
        if isinstance(measured, (int, float)) and measured == measured and aircraft.airborne:
            return float(measured)
        if not aircraft.airborne:
            return 0.0
        return flight_mode.tilt_for(aircraft.phase, self._phase_share(aircraft))

    def _adherence(self, aircraft, now):
        """This flight against the plan it was given: where it should be by now.

        `progress` is how far through the flight as it is being flown, holds
        included — they are part of the flight, not an interruption to it.
        `plan_share` is how far through the planned block time the clock has
        come, so the two together say whether the flight is keeping up.
        """
        flight, route = aircraft.flight, aircraft.route
        if flight is None or route is None:
            return None
        progress = route.share_at(aircraft.index, aircraft.elapsed)
        off_block = flight.get("off_block_s")
        # Block time if the plan gave one, and otherwise as far as the plan does
        # say — a schedule that only names a touchdown still says how long the
        # flight was meant to take.
        ends = flight.get("in_block_s") or flight.get("touchdown_s")
        planned = (float(ends) - float(off_block)) if (off_block is not None and ends is not None) else None
        plan_share = None if not planned or planned <= 0 else min(1.5, max(0.0, (now - float(off_block)) / planned))
        touchdown = flight.get("touchdown_s")
        expected = now + route.remaining_to_touchdown(aircraft.index, aircraft.elapsed)
        return {
            "progress": round(progress, 4),
            "plan_share": None if plan_share is None else round(plan_share, 4),
            "planned_block_s": None if planned is None else round(planned, 1),
            "elapsed_s": round(max(0.0, now - float(off_block)), 1) if off_block is not None else None,
            "remaining_s": round(route.remaining_to_touchdown(aircraft.index, aircraft.elapsed), 1),
            # Late is positive. Measured against the touchdown the plan asked
            # for, because that is the time the service and the deck were told.
            "delay_s": None if touchdown is None else round(expected - float(touchdown), 1),
            "planned_touchdown_s": None if touchdown is None else round(float(touchdown), 1),
            "expected_touchdown_s": round(expected, 1),
        }

    def _passenger_flow(self, aircraft, now):
        """Who is getting on or off right now, and how far along they are."""
        from digital_twin.model_library.passenger_boarding import onboard
        unloading = aircraft.unloading
        if unloading:
            span = max(0.0, float(unloading["duration_s"]))
            done = 1.0 if span <= 0 else min(1.0, max(0.0, (now - unloading["from_s"]) / span))
            count = int(unloading["count"])
            remaining = onboard(unloading.get("schedule"), now-unloading["from_s"], True)
            return {"phase": "alighting", "count": count, "moved": count-remaining,
                    "on_board": remaining,
                    "elapsed_s": round(max(0.0, now - unloading["from_s"]), 1),
                    "duration_s": round(span, 1), "share": round(done, 3),
                    "vertiport": unloading["vertiport"], "stand": unloading["stand"]}
        route, flight = aircraft.route, aircraft.flight
        walk = route.boarding if route else None
        count = int(aircraft.passengers or 0)
        if flight is None or not count:
            return None
        if aircraft.phase == "gate_out" and self.ground_control and skid_variant(aircraft.asset_id, aircraft.aircraft_id):
            job = aircraft.ground and aircraft.ground.get("carrier")
            if not job or job.phase in ("approach", "engage"):
                return None
        # Boarding is over when the walk is over, not when the taxi is: the plan
        # holds the aircraft on its stand for the walk and then rolls, so an
        # aircraft still taxiing has everybody aboard.
        span = max(0.0, float((walk or {}).get("duration_s") or 0.0))
        if aircraft.phase == "gate_out" and walk and aircraft.elapsed < span:
            done = 1.0 if span <= 0 else min(1.0, max(0.0, aircraft.elapsed / span))
            seated = onboard(walk, aircraft.elapsed)
            return {"phase": "boarding", "count": count, "moved": seated,
                    "on_board": seated,
                    "elapsed_s": round(aircraft.elapsed, 1), "duration_s": round(span, 1),
                    "share": round(done, 3),
                    "vertiport": flight["origin"], "stand": flight["departure_stand"]}
        return {"phase": "aboard", "count": count, "moved": count, "on_board": count,
                "elapsed_s": None, "duration_s": None, "share": 1.0,
                "vertiport": None, "stand": None}

    def _state(self, aircraft):
        tilt = self._tilt(aircraft)
        carrier = aircraft.ground and aircraft.ground.get('carrier')
        flow = self._passenger_flow(aircraft, self.time_s)
        mode = flight_mode.mode_of(aircraft.phase, tilt, self._phase_share(aircraft))
        return {
            "aircraft_id": aircraft.aircraft_id,
            "flight_id": aircraft.flight["flight_id"] if aircraft.flight else None,
            "battery_pct": round(aircraft.battery_pct, 3),
            "energy": aircraft.energy.snapshot(),
            "charging_connection": dict(aircraft.energy.connection, state=aircraft.energy.charge_state) if aircraft.energy.connection else None,
            "latitude_deg": aircraft.latitude, "longitude_deg": aircraft.longitude,
            "altitude_m": aircraft.altitude, "heading_deg": aircraft.heading,
            "speed_mps": aircraft.speed_mps,
            "velocity_ned_mps": aircraft.telemetry.get("velocity_ned_mps") if aircraft.pilot_active or aircraft.external else None,
            "climb_mps": round(aircraft.climb_mps, 3),
            "pitch_deg": aircraft.telemetry.get("pitch_deg", 0.0),
            "roll_deg": aircraft.telemetry.get("roll_deg", 0.0),
            "tilt_deg": tilt,
            "flight_mode": mode, "flight_mode_label": flight_mode.label(mode),
            "adherence": self._adherence(aircraft, self.time_s),
            "passenger_flow": flow,
            "door_state": ("OPENING" if flow["elapsed_s"]<2 else "CLOSING" if flow["elapsed_s"]>flow["duration_s"]-2 else "OPEN") if flow and flow["phase"] in ("boarding","alighting") else "CLOSED",
            "on_board": (flow or {}).get("on_board", 0),
            "track_points": len(aircraft.trail),
            "control_surface_deg": aircraft.telemetry.get("control_surface_deg") if aircraft.airborne else None,
            "rotor_radps": aircraft.telemetry.get("rotor_radps", 0.0),
            "actuator_observation": aircraft.telemetry.get("actuator_observation") if aircraft.airborne else None,
            "flight_model": aircraft.route.flight_model if aircraft.route else None,
            "engine": self.pilots.mode if self.pilots and aircraft.airborne else "kinematic-ground" if self.pilots else "kinematic-rehearsal",
            "pilot_failed": aircraft.failed,
            "instruction": dict(aircraft.instruction),
            **({"carrier_wait_s": round(aircraft.ground["carrier_wait_s"], 1),
                "carrier_pending": carrier is None} if aircraft.ground and "carrier_gate" in aircraft.ground else {}),
            **({"skid_carrier": carrier.sample(
                self._ground_xy(aircraft.ground['vertiport'], (aircraft.latitude, aircraft.longitude)),
                aircraft.heading or 0., aircraft.ground['distance_m'])} if carrier else {}),
            "ground_waiting": (aircraft.phase in ('gate_out','gate_in') and
                               aircraft.instruction.get('action')=='ground_wait' and aircraft.speed_mps<.1),
            "ground_radius_m": self._ground_radius(aircraft),
            "ground_footprint_source": 'conservative_fallback',
            "gate_assignment": self._gate_assignment(aircraft),
            "guidance": dict(aircraft.telemetry.get('guidance') or {'available':False,'reason':'unavailable'}),
            "clearance": aircraft.clearance.as_dict() if aircraft.clearance else None,
            "phase": aircraft.phase, "airborne": aircraft.airborne,
            "seats": aircraft.seats, "seat_class": aircraft.seat_class,
            "asset_id": aircraft.asset_id, "type_id": aircraft.type_id,
            "passengers": aircraft.passengers,
            "vertiport": aircraft.vertiport, "stand": aircraft.stand,
            "origin": aircraft.flight["origin"] if aircraft.flight else aircraft.vertiport,
            "destination": aircraft.flight["destination"] if aircraft.flight else None,
            "holding": aircraft.phase in HOLD_PHASES,
            "direct": bool(aircraft.route.direct) if aircraft.route else False,
            "hold_seconds": round(aircraft.hold_seconds, 1),
            "sequence": aircraft.clearance.sequence if aircraft.clearance else None,
        }

    @staticmethod
    def _gate_assignment(aircraft):
        if not aircraft.flight: return None
        c=aircraft.clearance
        return {'planned_stand':aircraft.flight['arrival_stand'],
                'assigned_stand':c.stand if c else None,
                'revision':aircraft.gate_revision,'reason':c.gate_reason if c else '도착 주기장 미배정'}

    def summary(self):
        airborne = [aircraft for aircraft in self.aircraft.values() if aircraft.airborne]
        holding = [aircraft for aircraft in airborne if aircraft.phase in HOLD_PHASES]
        parked = [aircraft for aircraft in self.aircraft.values() if aircraft.phase == PHASE_PARKED]
        flown = sum(aircraft.completed for aircraft in self.aircraft.values())
        started = sum(aircraft.completed + (1 if aircraft.flight else 0) for aircraft in self.aircraft.values())
        return {
            "schema_version": SCHEMA_VERSION,
            "flight_engine": self.pilots.mode if self.pilots else "kinematic-rehearsal",
            "pilot_failures": sum(a.failed for a in self.aircraft.values()),
            "time_s": round(self.time_s, 1), "clock": flight_schedule.clock_text(self.time_s),
            "opens_s": self.opens_s, "closes_s": self.closes_s,
            "progress": 0.0 if self.closes_s <= self.opens_s else
                        min(1.0, max(0.0, (self.time_s - self.opens_s) / (self.closes_s - self.opens_s))),
            "aircraft": len(self.aircraft), "airborne": len(airborne), "parked": len(parked),
            # On a flight, taxi included: what an operator counts as "out".
            "active": sum(1 for aircraft in self.aircraft.values() if aircraft.flight is not None),
            # Airframes with nothing left to fly today. They are still parked and
            # still drawn; this only says the day is over for them.
            "finished": sum(1 for aircraft in self.aircraft.values() if aircraft.finished),
            "holding": len(holding), "flights": len(self.flights),
            "flights_started": started, "flights_completed": flown,
            "flights_remaining": max(0, len(self.flights) - started),
            "passengers_carried": sum(aircraft.passengers for aircraft in airborne),
            "cancelled": sum(aircraft.cancelled for aircraft in self.aircraft.values()),
            # Flights down a corridor nobody drew, because the route network
            # does not join those two decks. Reported so the day is not read as
            # having been flown on designed routes when it was not.
            "direct_flights": self.direct_flights,
            "psu": self.psu.statistics(),
            "problems": len(self.problems),
        }

    def track(self, aircraft_id):
        """The path this airframe has flown on the flight it is flying.

        Points as `[state_s, longitude, latitude, altitude_m]`, oldest first —
        the order and shape a path is drawn from. Empty between flights, because
        the track belongs to a flight rather than to the airframe.
        """
        aircraft = self.aircraft.get(aircraft_id) or self.aircraft.get(str(aircraft_id).split(":", 1)[-1])
        if aircraft is None:
            return None
        flown = self.flights.get(aircraft.trail_flight) or {}
        return {
            "aircraft_id": aircraft.aircraft_id,
            "flight_id": aircraft.trail_flight,
            "flying": aircraft.flight is not None,
            "origin": flown.get("origin"),
            "destination": flown.get("destination"),
            "departed_s": aircraft.departed_s,
            "time_s": round(self.time_s, 1),
            "points": [[round(lon, 7), round(lat, 7), round(alt, 2), moment]
                       for moment, lat, lon, alt in aircraft.trail],
        }

    def flight_detail(self, flight_id):
        """Everything known about one flight, for the panel that asked about it."""
        flight = self.flights.get(flight_id)
        if flight is None:
            return None
        aircraft = next((item for item in self.aircraft.values()
                         if item.flight and item.flight["flight_id"] == flight_id), None)
        clearance = self.psu.clearance(flight_id)
        return {
            "flight": dict(flight),
            "state": self._state(aircraft) if aircraft else None,
            "clearance": clearance.as_dict() if clearance else None,
            "events": [event for event in self.events if event["flight_id"] == flight_id][-20:],
        }
