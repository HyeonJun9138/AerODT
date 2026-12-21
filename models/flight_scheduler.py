"""Model Library: a day of demand turned into a day of flights.

`flight_schedule` reads what a day *is*. This writes one. Given the passengers
who want to travel in each hour, the aircraft standing on the decks and a way to
ask how long a flight takes, it says which aircraft carries which load, from
which stand, at what time — the same file the twin reads back.

**It is not an optimiser, and it is not a simulation.** It is a greedy,
event-ordered dispatcher: whichever aircraft is free earliest takes the biggest
load it can fill from where it is standing, and the day is built one departure
at a time. Nothing is searched, nothing is improved, and no attempt is made to
prove the result is the best day available. What it produces is a *plausible
intent* — and intent is exactly what the rehearsal engine needs, because the
whole question a rehearsal answers is which of these flights cannot be flown as
written. Solving that here would settle it before anybody watched.

Three rules it holds to, each of which is a decision rather than a detail:

* **A flight that could not be given an arrival stand is carried, not dropped.**
  It holds, first come first served, for the next stand a departure frees; after
  an hour it is written out as `arrival_unresolved`, which is a fact about the
  day, and its aircraft flies no more of it.
* **Demand belongs to its hour.** What an hour could not carry is counted as
  unserved rather than pushed into the next one, so a fleet that is too small
  shows up as unserved passengers instead of a day that slides later and later.
  Within the hour an aircraft that lands and turns around is ready again at
  once, so a short leg is flown as often as the hour allows.
* **It never invents a flight time.** How long a leg takes is asked of the
  caller, which is where the route network and the operating profile live. A
  pair the caller cannot join is left unserved and named.

Pure: no files, no clock, no network. Seconds are from the scenario date's
midnight, past midnight included, the same as everywhere else in the schedule.
"""
import csv
import heapq
import io
import math
import random
from collections import deque
from functools import lru_cache
from typing import NamedTuple

from . import flight_schedule, planning_energy, schedule_planning
from .uam_energy import charge_step, energy_profile

SCHEMA_VERSION = 1

# A bounded search for a simultaneous, closed departure group; not a global
# timetable optimizer. Every member must pass the same resource constraints.
MAX_DEPARTURE_CYCLE_OPTIONS = 256
# An aircraft that arrives to a full deck holds, and the first to arrive is the
# first to be given the next stand that frees. The wait is real and is written
# out as the arrival resource wait. Beyond an hour the deck is not busy, it is
# full, and the flight is called unresolved.
MAX_HOLD_S = 3600.0

# The columns written, in the order the twin's own example file has them. Every
# one of them is a column `flight_schedule` knows; the two tuples are imported
# rather than retyped so the writer and the reader cannot drift apart.
COLUMNS = (
    "scenario_id", "scenario_date", "flight_plan_id", "aircraft_id", "aircraft_type_id",
    "seat_capacity", "passenger_count", "passenger_load_factor",
    "origin_vertiport_id", "origin_vertiport_name",
    "destination_vertiport_id", "destination_vertiport_name", "demand_hour",
    "departure_stand_id", "departure_fato_id", "arrival_stand_id", "arrival_fato_id",
    "off_block_time", "lift_off_time", "departure_handoff_time", "touchdown_time",
    "in_block_time", "turnaround_complete_time",
    "off_block_to_departure_handoff_sec", "departure_handoff_to_touchdown_sec",
    "touchdown_to_in_block_sec", "block_time_sec", "airborne_time_sec",
    "departure_resource_wait_sec", "arrival_resource_wait_sec",
    "flight_status", "route_waypoint_count", "route_path",
)

MINUTES_PER_DAY = 24 * 60


class _Aircraft:
    __slots__ = ("identifier", "seats", "at", "stand", "available_at", "flights",
                 "energy_profile", "arrival_soc", "charge_start_s")

    def __init__(self, identifier, seats, at, stand, available_at, initial_soc_pct=100.0):
        self.identifier, self.seats = identifier, int(seats)
        self.at, self.stand = at, stand
        self.available_at, self.flights = float(available_at), 0
        self.energy_profile = energy_profile(self.seats)
        self.arrival_soc, self.charge_start_s = max(0.0, min(100.0, float(initial_soc_pct))), math.inf


def _window(start_minutes, end_minutes):
    """The hours of the operating day, each with the seconds it runs between."""
    from .demand_profile import window_hours
    start_s = int(start_minutes) * 60
    span = (int(end_minutes) - int(start_minutes)) % MINUTES_PER_DAY or MINUTES_PER_DAY
    end_s = start_s + span * 60
    first = int(start_minutes) // 60
    hours = []
    for offset, (hour, _fraction) in enumerate(window_hours(start_minutes, end_minutes)):
        absolute = first + offset
        hours.append((hour, max(absolute * 3600, start_s), min((absolute + 1) * 3600, end_s)))
    return start_s, end_s, hours


def _block_seconds(option):
    return sum(float(option.get(key) or 0) for key in (
        "gate_out_s", "takeoff_s", "air_s", "landing_s", "gate_in_s"))


def _passenger_releases(requested, start, end, cabin_size, rng):
    """Estimate cabin-sized groups inside the observed OD/hour, at minute resolution."""
    minutes = max(1, int((end - start) // 60))
    releases = []
    for origin, destinations in sorted(requested.items()):
        for destination, passengers in sorted(destinations.items()):
            if passengers <= 0:
                continue
            count = min(minutes, math.ceil(passengers / cabin_size))
            for index in range(count):
                first = index * minutes // count
                stop = (index + 1) * minutes // count
                minute = rng.randrange(first, stop)
                size = (index + 1) * passengers // count - index * passengers // count
                releases.append((start + minute * 60, origin, destination, size))
    return deque(sorted(releases))


def _destinations(available, seats, blocked, origin, rng):
    """Draw only as far as the first feasible destination, without replacement.

    Full cabins are weighted by waiting passengers. For partial cabins start
    with the fullest and use the seed only to break ties. Keep sorted order
    between draws so that a retry consumes exactly the same random numbers.
    """
    full, partial = [], {}
    total = 0
    for port, count in available.items():
        if count <= 0 or (origin, port) in blocked:
            continue
        if count >= seats:
            full.append((port, count))
            total += count
        else:
            partial.setdefault(count, []).append(port)
    full.sort()
    while full:
        pick = rng.uniform(0, total)
        running = 0
        for index, (_, count) in enumerate(full):
            running += count
            if pick <= running:
                break
        port, count = full.pop(index)
        total -= count
        yield port
    for count in sorted(partial, reverse=True):
        tied = sorted(partial[count])
        while len(tied) > 1:
            port = rng.choice(tied)
            tied.remove(port)
            yield port
        yield tied[0]


class _Leg(NamedTuple):
    """Fixed timings for one route option, departure stand and seat class."""
    timing: dict
    events: tuple
    resources: frozenset
    block: float
    turnaround: float
    required_charge: float
    arrival: float


def _pick_stand(ledger, when):
    """The stand that is free earliest at a deck, and when it is free.

    A stand an aircraft is parked on is held with no release time until that
    aircraft is dispatched, so a deck of idle aircraft correctly reads as full.
    """
    if not ledger:
        return None, math.inf
    stand = min(sorted(ledger), key=lambda key: ledger[key])
    return stand, ledger[stand]


def _fato_picker():
    """Spread the day across the pads a deck actually has.

    This used to answer the first pad with the right role and nothing else,
    which meant every departure in the day left from the same one. Measured on
    a generated 60-flight day: **60 of 60 departures planned onto F1**, and 51
    of 60 arrivals onto F2. A deck laid out F1/F3 takeoff and F2/F4 landing
    therefore had half its pads planned for and the other half never used, and
    the engine spent the day re-selecting pads at runtime and re-spacing the
    queue behind them -- which is what a pilot sees as their departure time
    sliding away from them while they sit at the gate.

    Round robin rather than anything cleverer. The schedule is built before any
    of it is flown, so there is no observed load to balance against, and a
    rotation is deterministic: the same demand builds the same day, which is
    what the seed is there to guarantee.
    """
    counters = {}

    def pick(deck, layout_fatos, role):
        usable = [name for name in
                  (str(item.get("id") or "") for item in layout_fatos or ()
                   if item.get("role") in (role, "both")) if name]
        if not usable:
            return ""
        index = counters.get((deck, role), 0)
        counters[(deck, role)] = index + 1
        return usable[index % len(usable)]

    return pick


def schedule(*, demand, fleet, stands, timing, start_minutes, end_minutes, seed=1,
             names=None, fatos=None, scenario_date="", scenario_id="", on_progress=None,
             planning=None, manual_preference=None, charger_gates=None,
             energy_planning=False, arrival_capacity_guard=False, demand_release="hour_start",
             passenger_limits=None):
    """Build the day.

    `demand` is `{hour, from, to, passengers}` rows; `fleet` is
    `{aircraft_id, vertiport, stand, seats}`; `stands` is the stand ids each deck
    has; `fatos` is optionally each deck's FATO records so a flight can name the
    pad it uses. `timing(origin, destination, from_gate, to_gate)` answers the
    seconds a flight takes — `gate_out_s`, `takeoff_s`, `air_s`, `landing_s`,
    `gate_in_s`, `turnaround_s`, and optionally `from_fato`, `to_fato` and
    `route_path` — or raises `ValueError` naming why that pair cannot be flown.

    `planning`, when given, applies timetable FATO spacing and planned
    turnaround recovery. Air-route occupancy and runtime separation remain
    authoritative PSU concerns rather than timetable constraints.

    `on_progress(done, total)` is called as the day is built, because a run this
    long has to be able to say how far along it is.
    """
    seed = int(seed) if seed is not None else 1
    rng = random.Random(seed)
    if demand_release not in ("hour_start", "spread"):
        raise ValueError("지원하지 않는 시간대 내 수요 배분 방식입니다")
    spread = demand_release == "spread"
    # Capacity scenarios release a finite number of bookings per service
    # hour. Only unused quota rolls forward, never a waiting passenger.
    allowance = 0 if passenger_limits is not None else None
    release_rng = random.Random(seed)
    names = dict(names or {})
    fatos = dict(fatos or {})
    charger_gates = {str(port): set(gates) for port, gates in (charger_gates or {}).items()}
    planning_values = schedule_planning.validate(planning) if planning is not None else None
    slots = schedule_planning.PlanningSlotBook() if planning_values is not None else None
    start_s, end_s, hours = _window(start_minutes, end_minutes)

    aircraft, free_at, notes = {}, {}, []
    for deck, ids in (stands or {}).items():
        free_at[str(deck)] = {str(stand): -math.inf for stand in ids or ()}
    for record in fleet or ():
        identifier = str(record.get("aircraft_id") or "")
        deck = str(record.get("vertiport") or "")
        ledger = free_at.setdefault(deck, {})
        stand = str(record.get("stand") or "")
        if stand not in ledger or ledger[stand] == math.inf:
            spare = [key for key in sorted(ledger) if ledger[key] != math.inf]
            if not spare:
                notes.append(f"{deck}: 주기장이 모자라 {identifier}을(를) 배치하지 못했습니다")
                continue
            stand = spare[0]
        ledger[stand] = math.inf
        aircraft[identifier] = _Aircraft(identifier, record.get("seats") or 0, deck, stand, start_s,
                                         record.get("soc_pct", 100.0))

    by_hour = {}
    for row in demand or ():
        hour = int(row["hour"])
        service_hour = int(row.get("service_hour", hour + (24 if hour < start_s // 3600 else 0)))
        origins = by_hour.setdefault(service_hour, {})
        destinations = origins.setdefault(str(row["from"]), {})
        key = str(row["to"])
        destinations[key] = destinations.get(key, 0) + int(row["passengers"])

    flights, arrivals, blocked = [], [], set()
    seats = sorted(a.seats for a in aircraft.values())
    cabin_size = seats[(len(seats) - 1) // 2] if seats else 4
    demand_review = []
    # Only the first matching generated flight gets preference. Time and
    # physical resource checks remain authoritative; no existing day is edited.
    manual_pending = bool(manual_preference)
    def preferred(carrier):
        return (manual_pending and carrier.flights == 0
                and (not manual_preference.get("seats") or carrier.seats == manual_preference["seats"])
                and (not manual_preference.get("vertiport") or carrier.at == manual_preference["vertiport"]))
    # One rotation for the whole day, so the pads are shared across it rather
    # than each hour starting again from the first one.
    pick_fato = _fato_picker()
    counter, sequence = 0, 0
    unserved, unresolved = 0, 0
    capacity_wait_total = capacity_wait_max = 0.0
    capacity_delayed_flights = capacity_spill_events = 0
    capacity_wait_started = {}
    energy_wait_started = {}
    energy_delayed_flights = energy_spill_events = energy_rejected_options = 0
    energy_wait_total = energy_scheduled_kwh = 0.0
    arrival_gate_rejections = closing_rejections = 0
    coordinated_groups = coordinated_flights = 0
    total_steps = len(hours) + 1
    if on_progress:
        on_progress(0, total_steps)
    # The hour being built: the aircraft ready to leave in it, in the order
    # they become free. An aircraft that lands and turns around inside the hour
    # goes straight back in, so a short leg can be flown several times an hour
    # rather than once; the heap is rebuilt at the top of every hour.
    hour_state = {"ready": [], "order": 0, "start": start_s, "end": start_s}

    def make_ready(carrier):
        if carrier.available_at < hour_state["end"]:
            heapq.heappush(hour_state["ready"], (max(carrier.available_at, hour_state["start"]), hour_state["order"], carrier.identifier))
            hour_state["order"] += 1

    # Flights circling over a full deck, in the order they arrived. A stand
    # freed by a departure goes to the one that has waited longest, not to
    # whichever happened to ask again first.
    holding = {}
    pending = {}
    inbound = {}
    next_vacancy = {}

    def remove_inbound(flight):
        pending.pop(flight["flight_plan_id"])
        destination = flight["destination_vertiport_id"]
        inbound[destination] -= 1
        next_vacancy.pop(destination, None)

    def park(flight, stand, when):
        """The flight is on the deck at `when`, on `stand`."""
        deck = flight["destination_vertiport_id"]
        free_at[deck][stand] = math.inf
        flight["arrival_stand_id"] = stand
        flight["arrival_resource_wait_s"] = when - flight["_arrived_s"]
        flight["touchdown_s"] = when + flight["_landing_s"]
        flight["in_block_s"] = flight["touchdown_s"] + flight["_gate_in_s"]
        flight["turnaround_complete_s"] = flight["in_block_s"] + flight["_turnaround_s"]
        flight["flight_status"] = flight_schedule.READY_STATUS
        carrier = aircraft[flight["aircraft_id"]]
        if energy_planning:
            capacity = carrier.energy_profile["capacity_kwh"]
            carrier.arrival_soc = max(0.0, flight["_departure_soc"]
                                      - 100.0 * flight["_energy_kwh"] / capacity)
            carrier.charge_start_s = (flight["in_block_s"]
                                      + max(carrier.energy_profile["connect_delay_s"],
                                            carrier.seats * 10.0))
        carrier.at, carrier.stand = deck, stand
        carrier.available_at = flight["turnaround_complete_s"]
        remove_inbound(flight)
        make_ready(carrier)

    def give_up(flight):
        """The deck is not busy, it is full. The day says so and the aircraft
        stops flying rather than circling for the rest of it."""
        nonlocal unresolved
        flight["flight_status"] = flight_schedule.UNRESOLVED_STATUS
        flight["arrival_stand_id"] = ""
        flight["arrival_resource_wait_s"] = MAX_HOLD_S
        flight["touchdown_s"] = None
        flight["in_block_s"] = None
        flight["turnaround_complete_s"] = None
        unresolved += 1
        aircraft[flight["aircraft_id"]].available_at = math.inf
        remove_inbound(flight)

    def land(flight, when):
        """Give an arriving flight a stand, or put it in the hold queue."""
        deck = flight["destination_vertiport_id"]
        ledger = free_at.setdefault(deck, {})
        stand, ready = _pick_stand(ledger, when)
        flight["_arrived_s"] = when
        if stand is not None and ready <= when and not holding.get(deck):
            park(flight, stand, when)
            return
        holding.setdefault(deck, []).append(flight["flight_plan_id"])
        push_arrival(when + MAX_HOLD_S, flight, "deadline")

    def release(deck, when):
        """A stand at `deck` is free from `when`: the longest-held flight lands."""
        queue = holding.get(deck)
        ledger = free_at.get(deck) or {}
        while queue:
            stand, ready = _pick_stand(ledger, when)
            if stand is None or ready > when:
                break
            flight = pending.get(queue.pop(0))
            if flight is None or flight["flight_status"] != flight_schedule.UNRESOLVED_STATUS:
                continue
            park(flight, stand, max(when, flight["_arrived_s"]))

    def push_arrival(when, flight, kind="arrive"):
        nonlocal sequence
        sequence += 1
        heapq.heappush(arrivals, (when, sequence, flight["flight_plan_id"], kind))

    def settle(limit):
        """Land everything that wants to land before `limit`, in time order."""
        while arrivals and arrivals[0][0] < limit:
            when, _, identifier, kind = heapq.heappop(arrivals)
            flight = pending.get(identifier)
            if flight is None:
                continue  # it landed from the hold queue in the meantime
            if kind == "deadline":
                queue = holding.get(flight["destination_vertiport_id"]) or []
                if identifier in queue:
                    queue.remove(identifier)
                give_up(flight)
            else:
                land(flight, when)

    # A route lookup takes no time or aircraft state. Its geometry is fixed
    # for one timetable, but two departure stands may give different timings.
    @lru_cache(maxsize=None)
    def leg_options(origin, destination, stand):
        options = timing(origin, destination, stand, None)
        if isinstance(options, dict):
            options = (options,)
        return tuple(dict(item) for item in options or () if isinstance(item, dict))

    def arrival_threshold(destination):
        """Earliest time more stands are free than already promised inbound.

        Dispatch and removal of an inbound reservation invalidate the affected
        decks. Comparing with this order statistic includes future gate releases.
        """
        if destination not in next_vacancy:
            times = sorted(free_at.get(destination, {}).values())
            reserved = inbound.get(destination, 0)
            next_vacancy[destination] = times[reserved] if reserved < len(times) else math.inf
        return next_vacancy[destination]

    def soc_at(carrier, when):
        if (not energy_planning or carrier.charge_start_s == math.inf
                or carrier.stand not in charger_gates.get(carrier.at, ())):
            return carrier.arrival_soc
        return charge_step(carrier.energy_profile, carrier.arrival_soc,
                           max(0.0, when - carrier.charge_start_s))[0]

    required_soc_cache = {}
    def required_soc(seats, option):
        reference = float(option.get("airborne_reference_s", option.get("air_s") or 0.0))
        key = (seats, reference)
        if key not in required_soc_cache:
            required_soc_cache[key] = planning_energy.required_soc(*key)
        return required_soc_cache[key]

    def dispatch(carrier, destination, legs, off_block, capacity_wait, slot_specs, available, reserve=0):
        """Commit one validated departure to the timetable and its resource ledgers."""
        nonlocal counter, manual_pending, energy_scheduled_kwh, allowance
        nonlocal energy_delayed_flights, energy_wait_total
        nonlocal capacity_delayed_flights, capacity_wait_total, capacity_wait_max
        identifier = carrier.identifier
        cabin = flight_schedule.seat_class(carrier.seats)
        load = min(int(available[destination]), carrier.seats)
        if allowance is not None:
            load = min(load, allowance - reserve)
            allowance -= load
        demand_ready = hour_start
        if spread:
            lots = released_lots[carrier.at, destination]
            needed = load
            while needed:
                demand_ready, passengers = lots.popleft()
                boarded = min(passengers, needed)
                needed -= boarded
                if passengers > boarded:
                    lots.appendleft((demand_ready, passengers - boarded))
        if energy_planning:
            departure_soc = soc_at(carrier, off_block)
            reference_s = float(legs.get("airborne_reference_s", legs.get("air_s") or 0.0))
            used_kwh = planning_energy.estimate_kwh(carrier.seats, reference_s)
            if identifier in energy_wait_started:
                waited = off_block - energy_wait_started.pop(identifier)
                if waited > 1e-5:
                    energy_delayed_flights += 1
                    energy_wait_total += waited
            energy_scheduled_kwh += used_kwh
        counter += 1
        if preferred(carrier):
            manual_pending = False
            # Restore ordinary tie order for the remaining initial fleet.
            ranks = {key: i for i, key in enumerate(aircraft)}
            ready[:] = [(t, ranks[key], key) for t, _, key in ready]
            heapq.heapify(ready)
        if slots is not None:
            slots.reserve(off_block, slot_specs)
            if capacity_wait > 0:
                capacity_delayed_flights += 1
                capacity_wait_total += capacity_wait
                capacity_wait_max = max(capacity_wait_max, capacity_wait)
        lift_off = off_block + float(legs["gate_out_s"])
        handoff = lift_off + float(legs["takeoff_s"])
        arrival_ready = handoff + float(legs["air_s"])
        turnaround = float(legs["turnaround_s"])
        if planning_values is not None:
            turnaround = max(turnaround, float(cabin["turnaround_seconds"]))
            turnaround += float(planning_values["turnaround_recovery_s"])
        flight = {
            "flight_plan_id": f"FPL{counter:06d}", "aircraft_id": identifier,
            "aircraft_type_id": cabin["type_id"], "seat_capacity": carrier.seats,
            "passenger_count": load,
            "origin_vertiport_id": carrier.at, "destination_vertiport_id": destination,
            "origin_vertiport_name": names.get(carrier.at, ""),
            "destination_vertiport_name": names.get(destination, ""),
            "demand_hour": hour,
            "demand_service_hour": service_hour, "demand_ready_s": demand_ready,
            "departure_stand_id": carrier.stand,
            "departure_fato_id": legs.get("from_fato") or pick_fato(carrier.at, fatos.get(carrier.at), "takeoff"),
            "arrival_stand_id": "",
            "arrival_fato_id": legs.get("to_fato") or pick_fato(destination, fatos.get(destination), "landing"),
            "off_block_s": off_block, "lift_off_s": lift_off, "departure_handoff_s": handoff,
            "touchdown_s": None, "in_block_s": None, "turnaround_complete_s": None,
            "departure_resource_wait_s": capacity_wait, "arrival_resource_wait_s": 0.0,
            "route_path": list(legs.get("route_path") or ()),
            "route_distance_m": legs.get("route_distance_m"),
            "flight_status": flight_schedule.UNRESOLVED_STATUS,
            "_landing_s": float(legs["landing_s"]), "_gate_in_s": float(legs["gate_in_s"]),
            "_turnaround_s": turnaround,
            "_eta_arrival_s": arrival_ready,
        }
        if energy_planning:
            flight["required_departure_soc_pct"] = round(required_soc(carrier.seats, legs), 6)
            flight["_departure_soc"] = departure_soc
            flight["_energy_kwh"] = used_kwh
        flights.append(flight)
        pending[flight["flight_plan_id"]] = flight
        inbound[destination] = inbound.get(destination, 0) + 1
        next_vacancy.pop(destination, None)
        next_vacancy.pop(carrier.at, None)
        # The stand is the deck's again the moment the aircraft rolls off it,
        # and a flight holding over the deck may have it.
        free_at.setdefault(carrier.at, {})[carrier.stand] = off_block
        carrier.available_at = math.inf  # airborne until it is given a stand
        carrier.flights += 1
        push_arrival(arrival_ready, flight)
        available[destination] -= load
        release(carrier.at, off_block)

    @lru_cache(maxsize=None)
    def timed_options(origin, destination, stand, seats):
        """Static leg data. Never retain a gate, slot or battery decision here."""
        options = []
        for leg in leg_options(origin, destination, stand):
            specs = tuple(schedule_planning.event_specs(origin, destination, leg, planning_values)) if slots else ()
            resources = frozenset(event[0] for event in specs)
            turnaround = float(leg.get("turnaround_s") or 0)
            if planning_values is not None:
                turnaround = (max(turnaround, flight_schedule.seat_class(seats)["turnaround_seconds"])
                              + float(planning_values["turnaround_recovery_s"]))
            threshold = required_soc(seats, leg) if energy_planning else 0
            arrival = sum(float(leg.get(key) or 0) for key in ("gate_out_s", "takeoff_s", "air_s"))
            options.append(_Leg(leg, specs, resources, _block_seconds(leg), turnaround, threshold, arrival))
        return tuple(options)

    @lru_cache(maxsize=None)
    def rotation_options(origin, destination, stand, seats):
        return sorted(timed_options(origin, destination, stand, seats), key=lambda leg: leg.block)

    # The energy curve is nondecreasing from zero seconds of airborne time.
    # This lower bound can rule out an exchange for a whole seat class before
    # looking at its stands and routes. It does not schedule a charging retry.
    minimum_soc = ({size: planning_energy.required_soc(size, 0.0) for size in set(seats)}
                   if energy_planning else {})

    def rotation_candidates(at, remaining):
        """Share the feasible edges only while the same departure wave is stationary."""
        # An exchange frees exactly one additional stand per destination.
        ready_by_port = {}
        for candidate in sorted(aircraft.values(), key=lambda a: not preferred(a)):
            if candidate.available_at <= at and any((remaining.get(candidate.at) or {}).values()):
                ready_by_port.setdefault(candidate.at, []).append(candidate)
        possible = {port for port in ready_by_port
                    if sum(when <= at for when in free_at.get(port, {}).values()) >= inbound.get(port, 0)}
        destinations, choices, external = {}, {}, {}

        def outgoing(carrier):
            if carrier in choices:
                return choices[carrier]
            current = soc_at(carrier, at) if energy_planning else 0
            if energy_planning and current + 1e-7 < minimum_soc[carrier.seats]:
                choices[carrier] = ()
                return ()
            origin = carrier.at
            if origin not in destinations:
                available = remaining.get(origin) or {}
                destinations[origin] = sorted(
                    (port for port, count in available.items()
                     if count > 0 and port != origin and port in possible and (origin, port) not in blocked),
                    key=lambda port: (-available[port], port))
            result = []
            for port in destinations[origin]:
                try:
                    legs = rotation_options(origin, port, carrier.stand, carrier.seats)
                except (ValueError, KeyError):
                    continue
                for leg, specs, resources, block, turn, threshold, _ in legs:
                    if at + block + turn > end_s + 1e-7 or current + 1e-7 < threshold:
                        continue
                    if specs not in external:
                        external[specs] = slots.earliest_start(at, specs) if specs else at
                    result.append((port, leg, specs, resources, external[specs]))
            choices[carrier] = result
            return result

        # A dead end has no edges, so visiting it never spends search budget.
        # Keep all ports in 'possible' above: testing the edge *into* a full
        # deck still counts and may provide the earliest slot retry time.
        @lru_cache(maxsize=None)
        def followers(port):
            return tuple(member for member in ready_by_port[port] if outgoing(member))

        return followers, outgoing

    rotation_key = None
    rotation = None

    def departure_cycle(first, at, remaining):
        """Find a closed exchange without committing a stand or a slot.

        A whole group leaves at the same instant. Each proposed event must fit
        both the fixed bookings and the events on this search path. A clash
        within the group needs another route, not a later departure.
        """
        nonlocal rotation, rotation_key
        # All passenger releases at one instant are batched before departures.
        # Dispatch, a landing, or a newly blocked route invalidates the graph.
        key = (at, counter, len(pending), len(blocked))
        if rotation_key != key:
            rotation = rotation_candidates(at, remaining)
            rotation_key = key
        followers, outgoing = rotation
        retry_at, examined = math.inf, 0
        ordered = {}

        def search(carrier, visited, group, resources):
            nonlocal retry_at, examined
            if allowance is not None and len(group) >= allowance:
                return None
            if carrier not in ordered:
                # Preserve shortest-leg and demand order, trying a return first.
                ordered[carrier] = sorted(outgoing(carrier), key=lambda edge: edge[0] != first.at)
            for destination, legs, specs, keys, external in ordered[carrier]:
                if destination in visited and destination != first.at:
                    continue
                examined += 1
                if examined > MAX_DEPARTURE_CYCLE_OPTIONS:
                    return None
                if external > at + 1e-7:
                    retry_at = min(retry_at, external)
                    continue
                if not keys.isdisjoint(resources):
                    # The existing bookings were already checked above. Test
                    # only the few trial events, never copy a whole day's book.
                    trial = schedule_planning.PlanningSlotBook()
                    for _, _, _, events in group:
                        trial.reserve(at, events)
                    if trial.earliest_start(at, specs) > at + 1e-7:
                        continue
                if destination != first.at and not followers(destination):
                    continue
                next_group = [*group, (carrier, destination, legs, specs)]
                if destination == first.at:
                    return next_group
                next_resources = resources | keys
                next_visited = visited | {destination}
                for following in followers(destination):
                    result = search(following, next_visited, next_group, next_resources)
                    if result:
                        return result
                    if examined > MAX_DEPARTURE_CYCLE_OPTIONS:
                        return None
            return None

        return search(first, {first.at}, [], frozenset()), retry_at

    for index, (hour, hour_start, hour_end) in enumerate(hours):
        service_hour = hour_start // 3600
        if allowance is not None:
            quota = passenger_limits.get(service_hour, 0)
            if type(quota) is not int or quota < 0:
                raise ValueError("시간대별 배정 한도는 0 이상의 정수여야 합니다")
            allowance += quota
        requested = by_hour.get(service_hour, {})
        limits = {}
        def limited(origin, destination, reason):
            limits.setdefault((origin, destination), set()).add(reason)

        remaining = {origin: {destination: 0 if spread else count for destination, count in destinations.items()}
                     for origin, destinations in requested.items()}
        releases = _passenger_releases(requested, hour_start, hour_end, cabin_size, release_rng) if spread else deque()
        released_lots = {}
        hour_state.update(ready=[], order=0, start=hour_start, end=hour_end)
        ready = hour_state["ready"]
        for carrier in sorted(aircraft.values(), key=lambda a: not preferred(a)):
            make_ready(carrier)
        while True:
            if allowance == 0:
                # The passenger ledger must still include late releases.
                for _, origin, destination, passengers in releases:
                    remaining[origin][destination] += passengers
                break
            # Everything that lands before the next departure is landed first,
            # in time order, so a stand freed by a departure is seen by the
            # arrival that comes after it and not asked for before it.
            next_release = releases[0][0] if releases else hour_end
            settle(min(ready[0][0] if ready else hour_end, next_release))
            if releases and (not ready or next_release <= ready[0][0]):
                while releases and releases[0][0] == next_release:
                    when, origin, destination, passengers = releases.popleft()
                    remaining[origin][destination] += passengers
                    released_lots.setdefault((origin, destination), deque()).append((when, passengers))
                # A previously full destination may now offer the return leg
                # that releases its stand. Wake parked carriers with waiting
                # passengers, retaining already queued facility/charge retries.
                queued = {identifier for _, _, identifier in ready}
                for carrier in aircraft.values():
                    if (carrier.identifier not in queued and carrier.available_at <= next_release
                            and any(remaining.get(carrier.at, {}).values())):
                        heapq.heappush(ready, (next_release, hour_state["order"], carrier.identifier))
                        hour_state["order"] += 1
                continue
            if not ready:
                break
            when, _, identifier = heapq.heappop(ready)
            if when >= hour_end:
                break
            carrier = aircraft[identifier]
            if carrier.available_at >= hour_end:
                continue
            at = max(when, carrier.available_at, hour_start)
            if at >= hour_end:
                continue
            available = remaining.get(carrier.at) or {}
            if not any(available.values()):
                continue
            built = None
            energy_retry_at = math.inf
            gate_blocked = False
            # Each rejection removes one of this origin's requested destinations.
            # A ninth feasible OD must still be found on a busy network.
            for destination in _destinations(available, carrier.seats, blocked, carrier.at, rng):
                try:
                    choices = timed_options(carrier.at, destination, carrier.stand, carrier.seats)
                except (ValueError, KeyError) as error:
                    blocked.add((carrier.at, destination))
                    limited(carrier.at, destination, "연결 항로 없음")
                    notes.append(f"{carrier.at} → {destination}: {error}")
                    continue
                if not choices:
                    blocked.add((carrier.at, destination))
                    limited(carrier.at, destination, "연결 항로 없음")
                    continue
                if arrival_capacity_guard:
                    # The operating end bounds the last turnaround, not
                    # merely departure. Reserve time to land, reach a gate,
                    # unload and complete the planned ground recovery.
                    admitted = []
                    vacancy = arrival_threshold(destination)
                    in_window = False
                    for option in choices:
                        if at + option.block + option.turnaround > end_s + 1e-7:
                            closing_rejections += 1
                            continue
                        in_window = True
                        if at + option.arrival >= vacancy:
                            admitted.append(option)
                        else:
                            arrival_gate_rejections += 1
                    if not in_window:
                        limited(carrier.at, destination, "운영 종료 전 회전 완료 불가")
                        continue
                    if not admitted:
                        limited(carrier.at, destination, "도착 주기장 부족")
                        gate_blocked = True
                        continue
                    choices = admitted
                if energy_planning:
                    ready_choices = []
                    current_soc = soc_at(carrier, at)
                    for option in choices:
                        required = option.required_charge
                        if current_soc + 1e-7 >= required:
                            ready_choices.append(option)
                            continue
                        wait_s = (planning_energy.charge_wait_s(carrier.energy_profile,
                                    carrier.arrival_soc, required)
                                  if carrier.stand in charger_gates.get(carrier.at, ())
                                  else None)
                        if wait_s is None or carrier.charge_start_s == math.inf:
                            energy_rejected_options += 1
                            continue
                        energy_retry_at = min(energy_retry_at, carrier.charge_start_s + wait_s)
                    if not ready_choices:
                        limited(carrier.at, destination, "필요 출발 잔량 미확보")
                        energy_wait_started.setdefault(identifier, at)
                        continue
                    choices = ready_choices
                built = (destination, choices)
                break
            if built is None:
                if gate_blocked and allowance != 1:
                    group, retry_at = departure_cycle(carrier, at, remaining)
                    if group:
                        # No settle/dispatch interleaves these validated legs.
                        # Each origin releases one stand before any arrival.
                        # Even the last member of a simultaneous exchange
                        # must have a booking. Never split an admitted group.
                        for place, (member, target, legs, specs) in enumerate(group):
                            waited = at - capacity_wait_started.pop(member.identifier, at)
                            dispatch(member, target, legs, at, waited, specs, remaining[member.at],
                                     reserve=len(group) - place - 1)
                        coordinated_groups += 1
                        coordinated_flights += len(group)
                        continue
                    if at + 1e-5 < retry_at < hour_end:
                        capacity_wait_started.setdefault(identifier, at)
                        heapq.heappush(ready, (retry_at, hour_state["order"], identifier))
                        hour_state["order"] += 1
                        continue
                if energy_planning and at + 1e-5 < energy_retry_at < hour_end:
                    heapq.heappush(ready, (energy_retry_at, hour_state["order"], identifier))
                    hour_state["order"] += 1
                elif energy_planning and energy_retry_at < math.inf:
                    energy_spill_events += 1
                continue
            destination, choices = built
            load = min(int(available[destination]), carrier.seats)
            if load <= 0:
                continue
            off_block = at
            slot_specs = []
            if slots is not None:
                candidates = []
                for option in choices:
                    specs = option.events
                    slotted = slots.earliest_start(off_block, specs)
                    if arrival_capacity_guard and slotted + option.block + option.turnaround > end_s + 1e-7:
                        closing_rejections += 1
                        continue
                    leg = option.timing
                    candidates.append((slotted, option.block, str(leg.get("from_fato") or ""),
                                       str(leg.get("to_fato") or ""), leg, specs))
                if not candidates:
                    limited(carrier.at, destination, "슬롯 지연 후 운영 종료")
                    continue
                slotted, _, _, _, legs, slot_specs = min(candidates, key=lambda item: item[:4])
                if slotted > off_block + 1e-7:
                    capacity_wait_started.setdefault(identifier, off_block)
                    if slotted >= hour_end:
                        limited(carrier.at, destination, "해당 시간대 FATO·접근 슬롯 부족")
                        capacity_wait_started.pop(identifier, None)
                        capacity_spill_events += 1
                        continue
                    heapq.heappush(ready, (slotted, hour_state["order"], identifier))
                    hour_state["order"] += 1
                    continue
                capacity_wait = off_block - capacity_wait_started.pop(identifier, off_block)
            else:
                legs = choices[0].timing
                capacity_wait = 0.0
            dispatch(carrier, destination, legs, off_block, capacity_wait, slot_specs, available)
        # A tentative facility wait belongs to this hour's demand. Another
        # aircraft may carry the remaining passengers before the delayed one
        # is reconsidered; do not charge that abandoned wait to a different
        # destination or to the next hour's passengers.
        capacity_wait_started.clear()
        energy_wait_started.clear()
        settle(hour_end)
        unserved += sum(sum(destinations.values()) for destinations in remaining.values())
        for origin, destinations in requested.items():
            for destination, passengers in destinations.items():
                left = remaining[origin][destination]
                if left and allowance == 0:
                    limited(origin, destination, "시간대별 목표 인원 도달")
                reasons = sorted(limits.get((origin, destination), {"시간대 내 가용 기체·좌석 미배정"})) if left else []
                demand_review.append({
                    "hour": hour, "service_hour": service_hour, "from": origin, "to": destination,
                    "passengers": passengers, "carried_passengers": passengers - left,
                    "network_lost_passengers": 0, "unserved_passengers": left, "reasons": reasons,
                })
        if on_progress:
            on_progress(index + 1, total_steps)

    # Whatever is still in the air when the day closes still has to be given a
    # stand or called unresolved: a flight with no ending is not an answer.
    settle(math.inf)
    if on_progress:
        on_progress(total_steps, total_steps)

    for flight in flights:
        for key in ("_landing_s", "_gate_in_s", "_turnaround_s", "_arrived_s",
                    "_eta_arrival_s", "_departure_soc", "_energy_kwh"):
            flight.pop(key, None)
    carried = sum(flight["passenger_count"] for flight in flights
                   if flight["flight_status"] == flight_schedule.READY_STATUS)
    if unresolved:
        demand_by_leg = {(row["service_hour"], row["from"], row["to"]): row for row in demand_review}
        for flight in flights:
            if flight["flight_status"] != flight_schedule.UNRESOLVED_STATUS:
                continue
            row = demand_by_leg[(flight["demand_service_hour"], flight["origin_vertiport_id"],
                                 flight["destination_vertiport_id"])]
            row["carried_passengers"] -= flight["passenger_count"]
            row["unserved_passengers"] += flight["passenger_count"]
            unserved += flight["passenger_count"]
            if "도착 주기장 미확정" not in row["reasons"]:
                row["reasons"].append("도착 주기장 미확정")
    rotations = [carrier.flights for carrier in aircraft.values()]
    if manual_pending:
        notes.append("수동 우선 배치 조건에 맞는 편을 만들지 못했습니다. 인승, 출발지, 수요, 항로를 확인하세요.")
    if closing_rejections:
        notes.append("운영 종료 전 도착과 회전 준비를 마칠 수 없는 편은 계획에서 제외했습니다.")
    return {
        "schema_version": SCHEMA_VERSION,
        "scenario_id": str(scenario_id or ""), "scenario_date": str(scenario_date or ""),
        "flights": flights, "notes": sorted(set(notes)), "demand_review": demand_review,
        "summary": {
            "flights": len(flights),
            "demand_release": demand_release,
            "ready_flights": sum(1 for flight in flights
                                 if flight["flight_status"] == flight_schedule.READY_STATUS),
            "unresolved_flights": unresolved,
            "aircraft": len(aircraft),
            "used_aircraft": sum(1 for carrier in aircraft.values() if carrier.flights),
            "carried_passengers": carried,
            "unserved_passengers": unserved,
            "demand_passengers": sum(int(row["passengers"]) for row in demand or ()),
            "start_seconds": start_s, "end_seconds": end_s,
            "capacity_delayed_flights": capacity_delayed_flights,
            "capacity_delay_seconds_total": round(capacity_wait_total, 1),
            "capacity_delay_seconds_max": round(capacity_wait_max, 1),
            "capacity_spill_events": capacity_spill_events,
            "arrival_gate_rejections": arrival_gate_rejections,
            "closing_rejections": closing_rejections,
            "coordinated_departure_groups": coordinated_groups,
            "coordinated_departure_flights": coordinated_flights,
            "fato_slot_reservations": slots.reservations["fato"] if slots else 0,
            "arrival_entry_reservations": slots.reservations["arrival_entry"] if slots else 0,
            "turnaround_recovery_seconds": (planning_values["turnaround_recovery_s"]
                                             if planning_values else 0.0),
            "energy_planning": bool(energy_planning),
            "energy_calibration_id": planning_energy.CALIBRATION_ID if energy_planning else None,
            "energy_scheduled_kwh": round(energy_scheduled_kwh, 1),
            "energy_delayed_flights": energy_delayed_flights,
            "energy_wait_seconds_total": round(energy_wait_total, 1),
            "energy_spill_events": energy_spill_events,
            "energy_rejected_options": energy_rejected_options,
            "rotation_flights_min": min(rotations) if rotations else 0,
            "rotation_flights_max": max(rotations) if rotations else 0,
            "rotation_flights_mean": round(sum(rotations) / len(rotations), 2) if rotations else 0.0,
        },
    }


def _row(flight, scenario_id, scenario_date):
    clock = flight_schedule.clock_text
    seats = int(flight["seat_capacity"]) or 1
    off_block, handoff = flight["off_block_s"], flight["departure_handoff_s"]
    touchdown, in_block = flight["touchdown_s"], flight["in_block_s"]
    def gap(start, end):
        return "" if start is None or end is None else round(float(end) - float(start), 2)
    route = flight.get("route_path") or []
    import json
    return {
        "scenario_id": scenario_id, "scenario_date": scenario_date,
        "flight_plan_id": flight["flight_plan_id"], "aircraft_id": flight["aircraft_id"],
        "aircraft_type_id": flight["aircraft_type_id"], "seat_capacity": seats,
        **({"aircraft_asset_id": flight["aircraft_asset_id"]} if flight.get("aircraft_asset_id") else {}),
        **({"required_departure_soc_pct": flight["required_departure_soc_pct"]}
           if "required_departure_soc_pct" in flight else {}),
        "passenger_count": flight["passenger_count"],
        "passenger_load_factor": round(flight["passenger_count"] / seats, 4),
        "origin_vertiport_id": flight["origin_vertiport_id"],
        "origin_vertiport_name": flight["origin_vertiport_name"],
        "destination_vertiport_id": flight["destination_vertiport_id"],
        "destination_vertiport_name": flight["destination_vertiport_name"],
        "demand_hour": flight["demand_hour"],
        "departure_stand_id": flight["departure_stand_id"],
        "departure_fato_id": flight["departure_fato_id"],
        "arrival_stand_id": flight["arrival_stand_id"],
        "arrival_fato_id": flight["arrival_fato_id"],
        "off_block_time": clock(off_block), "lift_off_time": clock(flight["lift_off_s"]),
        "departure_handoff_time": clock(handoff), "touchdown_time": clock(touchdown),
        "in_block_time": clock(in_block), "turnaround_complete_time": clock(flight["turnaround_complete_s"]),
        "off_block_to_departure_handoff_sec": gap(off_block, handoff),
        "departure_handoff_to_touchdown_sec": gap(handoff, touchdown),
        "touchdown_to_in_block_sec": gap(touchdown, in_block),
        "block_time_sec": gap(off_block, in_block),
        "airborne_time_sec": gap(flight["lift_off_s"], touchdown),
        "departure_resource_wait_sec": round(float(flight["departure_resource_wait_s"]), 2),
        "arrival_resource_wait_sec": round(float(flight["arrival_resource_wait_s"]), 2),
        "flight_status": flight["flight_status"],
        "route_waypoint_count": len(route) if route else "",
        "route_path": json.dumps(route, ensure_ascii=False) if route else "",
    }


def to_csv(answer):
    """The day as the file the twin reads back.

    A day with no flights still gets its columns: an empty schedule is an answer,
    and a file with no header is a broken one.
    """
    out = io.StringIO(newline="")
    columns = list(COLUMNS)
    if any("required_departure_soc_pct" in f for f in answer.get("flights") or ()):
        columns.append("required_departure_soc_pct")
    if any(f.get("aircraft_asset_id") for f in answer.get("flights") or ()):
        columns.insert(columns.index("aircraft_type_id") + 1, "aircraft_asset_id")
    writer = csv.DictWriter(out, fieldnames=columns, lineterminator="\n")
    writer.writeheader()
    scenario_id = str(answer.get("scenario_id") or "")
    scenario_date = str(answer.get("scenario_date") or "")
    for flight in answer.get("flights") or ():
        writer.writerow(_row(flight, scenario_id, scenario_date))
    return out.getvalue()
