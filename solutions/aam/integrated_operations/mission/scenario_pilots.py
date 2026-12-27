"""The pilots of a scenario, one compiled pilot per aircraft in the air. Calculated in C++: src/scenario_pilots.cpp (the seat and
the decisions), src/route_flight.cpp (one flight along its route), src/pilot_workers.cpp (the threads that fly).

The sequencer supplies permission; the pilot reads its own physical state and flies its supplied route. An airborne position is
never interpolated. Each route pins the same aircraft model used by planning and manual flight.

`ScenarioPilots` is the pilots' seat (engine/contracts/role_seats.py) for the Python around the day engine. A day engine in C++ flies
with its `native_seat`, without asking Python, as long as nobody has replaced one of its methods.
"""
from collections.abc import Mapping
import os

from communication.python import native_pilot, processor_classes
from foundation.native import load
from foundation.native_seat import passes_on
from models import vehicle_flight_models
from solutions.aam.integrated_operations.mission import approach_separation, route_eta

_native = load('scenario_pilots')
HEAVY_VARIANTS = _native.HEAVY_VARIANTS
FlightPilot = _native.FlightPilot


class Flights(Mapping):
    """The aircraft in the air and their FlightPilot, as they are at this moment."""

    def __init__(self, fleet):
        self._fleet = fleet

    def __getitem__(self, aircraft_id):
        flight = self._fleet.flight(aircraft_id)
        if flight is None:
            raise KeyError(aircraft_id)
        return flight

    def __iter__(self):
        return iter(self._fleet.aircraft())

    def __len__(self):
        return len(self._fleet.aircraft())


@passes_on
class ScenarioPilots:
    mode = _native.MODE

    @classmethod
    def for_operating_day(cls, library, budgets, policy=None):
        """The operating day's pilots: the host's physics budget, with threads for the heavy aircraft on the performance
        cores when the host's processor has two kinds of cores."""
        fast = int(budgets.get('scenario_physics_fast_workers') or 0)
        performance = processor_classes.performance_sets() if fast else None
        placement = {'fast': _native.fast_cpu_sets(performance, fast), 'general': None} if performance else None
        return cls(library, workers=budgets['scenario_physics_workers'], policy=policy, fast_workers=fast, placement=placement)

    def __init__(self, library, workers=None, policy=None, fast_workers=0, placement=None):
        # What the operator moved on the pilot's decision chart. The numbers of the guidance are made once: they are the same
        # for every flight of the day, and an aircraft already in the air keeps those it launched with.
        self.policy = dict(policy or {})
        self.tuning = native_pilot.tuning_array(self.policy)
        self.tunable = bool(getattr(library, 'tunable', False))
        # Explicit deployment budgets may use larger hosts. The default is for standalone callers; the dashboard supplies its
        # host budget. `placement` {'fast': CPU set ids} keeps the threads for the heavy aircraft on those processors. Which
        # thread flies an aircraft never changes what it flies.
        workers = int(workers) if workers is not None else min(8, max(1, (os.cpu_count() or 2) // 2))
        self._told = dict(self.policy)
        self._fleet = _native.PilotFleet(library, vehicle_flight_models.catalog(), self._told, self.tuning, workers,
                                         int(fast_workers or 0), (placement or {}).get('fast') or ())
        self.workers, self.fast_workers = self._fleet.workers, self._fleet.fast_workers
        self.placement = placement if self.fast_workers else None
        self.awareness = self._fleet.awareness
        self.flights = Flights(self._fleet)
        self._library = library  # the fleet holds what flies, this holds its Python face

    def _informed(self):
        """The fleet, knowing the rules as they stand in `policy` now: tools change them in place between flights."""
        if self.policy != self._told:
            self._told = dict(self.policy)
            self._fleet.set_policy(self._told)
        return self._fleet

    @property
    def native_seat(self):
        """The fleet for a day engine in C++."""
        return self._informed()

    @property
    def library(self):
        return self._fleet.library

    @property
    def flight_weather(self):
        return self._fleet.flight_weather

    def set_departure_weather(self, sample, assets):
        """Bind one immutable input for this day's flights."""
        self._fleet.set_departure_weather(sample, list(assets))

    # ---- flying ----
    def start(self, aircraft_id, route, heading):
        self._informed().start(aircraft_id, route, heading)

    def advance(self, aircraft_id, seconds, hold=None):
        return self._fleet.advance(aircraft_id, seconds, hold)

    def submit(self, aircraft_id, seconds, hold=None):
        """`advance` on the flying threads: an answer with `done()` and `result()`."""
        return self._fleet.submit(aircraft_id, seconds, hold)

    def submit_many(self, requests):
        """`submit` for several (aircraft_id, seconds, hold) at once, one answer per request in the order given."""
        return self._fleet.submit_many(requests)

    def set_traffic(self, aircraft_id, command):
        self._fleet.set_traffic(aircraft_id, command.get('right_m', 0), command.get('speed_factor', 1))

    def set_landing_yaw(self, aircraft_id, degrees):
        return self._fleet.set_landing_yaw(aircraft_id, degrees)

    def can_replace_arrival(self, aircraft_id):
        return self._fleet.can_replace_arrival(aircraft_id)

    def replace_arrival(self, aircraft_id, route):
        return self._fleet.replace_arrival(aircraft_id, route)

    def continue_from(self, aircraft_id, phase_index, segment_index):
        return self._fleet.continue_from(aircraft_id, phase_index, segment_index)

    def flown_way(self, ahead, horizon_s, policy):
        """Where it will be and when, seconds from now. `ahead`: its route, what was observed on it, and where it waits."""
        observed = dict(ahead)
        route, waits_at = observed.pop('route'), observed.pop('waits_at', None)
        return route_eta.flown_path(route, policy, horizon_s, stops_at=waits_at, **observed)

    def slowest_on_wing(self, route, policy):
        return self._fleet.slowest_on_wing(route, policy)

    def finish(self, aircraft_id):
        self._fleet.finish(aircraft_id)

    def threads(self):
        """(number of the system, for heavy aircraft, kept on the performance cores) of every thread that flies for these pilots."""
        return self._fleet.threads()

    def close(self):
        self._fleet.close()

    # ---- what a pilot decides ----
    def arrival_request_decision(self, *, remaining_s, phase_index, descent_index, near_entry=False):
        """When this pilot asks PSU for an arrival sequence. The simulation supplies observations only: an automatic pilot
        asks at once when it is due, a manual cockpit uses the same answer to enable the request control."""
        return _native.arrival_request_decision(float(self.policy.get('arrival_request_lead_s', 180.)), remaining_s, phase_index,
                                                descent_index, near_entry)

    @staticmethod
    def departure_traffic(start, climb_end, observations, policy):
        """The aircraft in the air that a take-off now would come too close to, each with the reason."""
        return _native.departure_traffic(start, climb_end, observations, policy, vehicle_flight_models.catalog())

    def traffic_commands(self, observations, policy, now_s):
        return _native.traffic_commands(self.awareness, observations, policy, now_s)

    def separation_candidates(self, own, observations, policy):
        return approach_separation.candidates(own, observations, policy)

    def separation_clear(self, own, target, observations, policy):
        return approach_separation.clear_transfer(own, target, observations, policy)

    # ---- how long it will take, from the route alone: no pilot flies for it ----
    def prepare_entry_estimate(self, route, heading):
        """Default admission is immediately ready, even for an unwarmed route."""
        self.estimate_to_entry(route, heading)
        return True

    def estimate_to_entry(self, route, heading):
        """Seconds until the descent."""
        return self._informed().estimate_to_entry(route, heading)

    def cached_entry_estimate(self, route, heading):
        """The same if it is prepared, else None."""
        return self._informed().cached_entry_estimate(route, heading)

    def estimate_many(self, requests, on_progress=None):
        """All of [(route, heading)]; every aircraft model has to be there. `on_progress(done, total)` counts the routes."""
        return self._informed().estimate_many(list(requests), on_progress)

    def remaining_route_estimate(self, route, *, policy=None, **observation):
        """Refresh timing from observed position/velocity, without changing state."""
        return route_eta.remaining_seconds(route, self.policy if policy is None else policy, **observation)
