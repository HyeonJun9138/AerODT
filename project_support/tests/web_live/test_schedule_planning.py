"""Timetable capacity, calibrated phase floors and robust aircraft rotations."""
import pytest

from digital_twin.model_library import flight_scheduler, schedule_planning


def _timing_options(_origin, _destination, _from_gate, _to_gate):
    return [
        {"gate_out_s": 10.0, "takeoff_s": 10.0, "air_s": 10.0, "landing_s": 10.0,
         "gate_in_s": 10.0, "turnaround_s": 100.0,
         "from_fato": "F1", "to_fato": "F1", "route_path": ["F1", "A", "D1"]},
        {"gate_out_s": 10.0, "takeoff_s": 10.0, "air_s": 10.0, "landing_s": 10.0,
         "gate_in_s": 10.0, "turnaround_s": 100.0,
         "from_fato": "F2", "to_fato": "F2", "route_path": ["F2", "B", "D2"]},
    ]


def _fleet(*rows):
    return [{"aircraft_id": f"UAM{index:04d}", "vertiport": deck, "stand": stand, "seats": seats}
            for index, (deck, stand, seats) in enumerate(rows, start=1)]


def test_subsecond_slot_drift_cannot_hide_the_next_reservation_or_shorten_a_csv_gap():
    slots = schedule_planning.PlanningSlotBook()
    specs = (("fato:A:F1", 177.5, 60., "fato"),)
    start = 32520.
    slots.reserve(start, specs)
    slots.reserve(start + 60, specs)
    # A different route produced a time a few trillionths before an
    # already booked slot. Check both neighbors, including the later one.
    assert slots.earliest_start(start + 60 - 1e-11, specs) == pytest.approx(start + 120)
    assert slots.earliest_start(start + 120 - 1e-5, specs) >= start + 120 - 1e-7
    from digital_twin.model_library.flight_schedule import clock_text
    assert clock_text(32757.5 - 1.e-11) == clock_text(32757.5) == "09:05:58"
    assert clock_text(32757.5 + 61) == "09:06:59"


def test_capacity_limits_preserve_whole_rotations_and_leave_no_empty_cabins():
    def build(limit):
        return flight_scheduler.schedule(
            demand=[dict(hour=6, passengers=12, **{"from": a, "to": b}) for a, b in [("A", "B"), ("B", "A")]],
            fleet=_fleet(("A", "G1", 4), ("B", "G1", 4)), stands={"A": ["G1"], "B": ["G1"]},
            timing=_cycle_timing, start_minutes=360, end_minutes=420, planning={},
            arrival_capacity_guard=True, passenger_limits={6: limit})

    assert not build(1)["flights"]
    for limit in [2, 5, 8, 11]:
        plan = build(limit)
        assert plan["summary"]["carried_passengers"] == limit
        assert plan["summary"]["unserved_passengers"] == 24 - limit
        assert all(0 < f["passenger_count"] <= 4 for f in plan["flights"])
        assert plan["summary"]["coordinated_departure_flights"] == len(plan["flights"])


def test_calibrated_phase_floors_keep_route_cruise_time_but_protect_terminal_time():
    raw = {"gate_out_s": 20, "takeoff_s": 5, "climb_s": 10, "cruise_s": 333,
           "descent_s": 10, "air_s": 353, "landing_s": 5, "gate_in_s": 20,
           "turnaround_s": 200}
    timed = schedule_planning.apply_phase_floors(raw)
    assert timed["gate_out_s"] == pytest.approx(177.5)
    assert timed["cruise_s"] == 333
    assert timed["airborne_reference_s"] == pytest.approx(46.1 + 333 + 45.1)
    assert timed["air_s"] == pytest.approx(46.1 + 333 + 45.1 + 300)
    assert timed["planning_calibration_id"] == "seoul_uam_native_20260928"


def test_two_fatos_take_two_simultaneous_slots_and_the_third_waits():
    demand = [{"hour": 6, "from": "A", "to": "B", "passengers": 12}]
    answer = flight_scheduler.schedule(
        demand=demand,
        fleet=_fleet(("A", "G1", 4), ("A", "G2", 4), ("A", "G3", 4)),
        stands={"A": ["G1", "G2", "G3"], "B": ["G1", "G2", "G3"]},
        timing=_timing_options, start_minutes=6 * 60, end_minutes=7 * 60,
        planning={"fato_headway_s": 60, "turnaround_recovery_s": 0})
    flights = sorted(answer["flights"], key=lambda item: item["off_block_s"])
    assert [flight["off_block_s"] for flight in flights] == [21600, 21600, 21750]
    assert {flight["departure_fato_id"] for flight in flights[:2]} == {"F1", "F2"}
    assert flights[-1]["departure_resource_wait_s"] == 150
    assert answer["summary"]["capacity_delayed_flights"] == 1
    assert answer["summary"]["fato_slot_reservations"] == 6


def test_equal_departure_slots_choose_the_shorter_designed_corridor():
    def routes(*args):
        long, short = _timing_options(*args)
        long.update(air_s=900, route_distance_m=18000)
        short.update(air_s=300, route_distance_m=6000)
        return [long, short]
    answer = flight_scheduler.schedule(demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 4}],
        fleet=_fleet(("A", "G1", 4)), stands={"A": ["G1"], "B": ["G1"]}, timing=routes,
        start_minutes=360, end_minutes=420, planning={})
    flight = answer["flights"][0]
    assert (flight["departure_fato_id"], flight["route_distance_m"]) == ("F2", 6000)


def test_staggered_releases_reawaken_two_full_decks_when_return_passengers_arrive():
    demand = [{"hour": 6, "from": "A", "to": "B", "passengers": 4},
              {"hour": 6, "from": "B", "to": "A", "passengers": 4}]
    args = dict(demand=demand, fleet=_fleet(("A", "G1", 4), ("B", "G1", 4)),
                stands={"A": ["G1"], "B": ["G1"]}, timing=_timing_options,
                start_minutes=390, end_minutes=510, seed=1204, planning={},
                arrival_capacity_guard=True, demand_release="spread")
    first = flight_scheduler.schedule(**args)
    assert first == flight_scheduler.schedule(**args)
    flights = first["flights"]
    assert len(flights) == 2 and first["summary"]["coordinated_departure_groups"] == 1
    assert len({f["demand_ready_s"] for f in flights}) == 2
    launch = max(f["demand_ready_s"] for f in flights)
    assert 390 * 60 <= launch < 7 * 3600 and {f["off_block_s"] for f in flights} == {launch}
    assert first["summary"]["carried_passengers"] == 8 and first["summary"]["unserved_passengers"] == 0


def test_spread_clips_batches_to_service_window_and_keeps_unflown_requests_in_their_hour():
    demand = [{"hour": 23, "service_hour": 23, "from": "A", "to": "B", "passengers": 32},
              {"hour": 0, "service_hour": 24, "from": "B", "to": "A", "passengers": 19}]
    answer = flight_scheduler.schedule(demand=demand, fleet=_fleet(("A", "G1", 4), ("B", "G1", 4)),
                stands={"A": ["G1", "G2"], "B": ["G1", "G2"]}, timing=_timing_options,
                start_minutes=23 * 60 + 42, end_minutes=20, seed=42, planning={},
                arrival_capacity_guard=True, demand_release="spread")
    assert answer["flights"] and answer["summary"]["unserved_passengers"] > 0
    assert answer["summary"]["carried_passengers"] + answer["summary"]["unserved_passengers"] == 51
    for flight in answer["flights"]:
        assert flight["demand_service_hour"] == int(flight["off_block_s"] // 3600)
        assert 23 * 3600 + 42 * 60 <= flight["demand_ready_s"] <= flight["off_block_s"]
        assert flight["turnaround_complete_s"] <= 24 * 3600 + 20 * 60


def test_fleet_can_take_a_feasible_origin_destination_after_eight_full_decks():
    full = [f"FULL{i}" for i in range(8)]
    demand = [{"hour": 6, "from": "A", "to": port, "passengers": 8} for port in full]
    demand.append({"hour": 6, "from": "A", "to": "B", "passengers": 2})
    answer = flight_scheduler.schedule(demand=demand, fleet=_fleet(("A", "G1", 4),
        *((port, "G1", 4) for port in full)), stands={port: ["G1"] for port in ["A", "B", *full]},
        timing=_timing_options, start_minutes=360, end_minutes=420, planning={}, arrival_capacity_guard=True)
    assert [(f["destination_vertiport_id"], f["passenger_count"]) for f in answer["flights"]] == [("B", 2)]


def test_rotation_waits_for_cabin_turnaround_and_recovery_buffer():
    demand = [{"hour": 6, "from": "A", "to": "B", "passengers": 4},
              {"hour": 6, "from": "B", "to": "A", "passengers": 4}]
    answer = flight_scheduler.schedule(
        demand=demand, fleet=_fleet(("A", "G1", 4)),
        stands={"A": ["G1"], "B": ["G1"]}, timing=_timing_options,
        start_minutes=6 * 60, end_minutes=7 * 60,
        planning={"fato_headway_s": 0, "turnaround_recovery_s": 120})
    first, second = answer["flights"]
    assert second["off_block_s"] >= first["in_block_s"] + 720, (
        "4-seat minimum turnaround is 600 s and the robust recovery is 120 s")
    assert answer["summary"]["turnaround_recovery_seconds"] == 120
    assert answer["summary"]["rotation_flights_max"] == 2


def test_shared_arrival_entry_spreads_landing_even_with_distinct_fatos():
    def shared_route_options(*_args):
        options = _timing_options(*_args)
        for option in options:
            option["route_path"] = ["SHARED-A", "SHARED-B"]
        return options
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 8}],
        fleet=_fleet(("A", "G1", 4), ("A", "G2", 4)),
        stands={"A": ["G1", "G2"], "B": ["G1", "G2"]}, timing=shared_route_options,
        start_minutes=6 * 60, end_minutes=7 * 60,
        planning={"fato_headway_s": 60, "turnaround_recovery_s": 0})
    flights = sorted(answer["flights"], key=lambda item: item["off_block_s"])
    assert [flight["off_block_s"] for flight in flights] == [21600, 21750]
    assert {flight["departure_fato_id"] for flight in flights} <= {"F1", "F2"}
    assert flights[-1]["departure_resource_wait_s"] == 150
    assert answer["summary"]["arrival_entry_reservations"] == 2


def test_abandoned_fato_wait_does_not_leak_into_the_next_demand_hour():
    one_fato = lambda *_args: _timing_options(*_args)[:1]
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 8},
                {"hour": 7, "from": "A", "to": "B", "passengers": 4}],
        fleet=_fleet(("A", "G1", 4), ("A", "G2", 4), ("A", "G3", 4)),
        stands={"A": ["G1", "G2", "G3"], "B": ["G1", "G2", "G3"]},
        timing=one_fato, start_minutes=6 * 60, end_minutes=8 * 60,
        planning={"fato_headway_s": 60, "turnaround_recovery_s": 0})
    hour_seven = [flight for flight in answer["flights"] if flight["demand_hour"] == 7]
    assert hour_seven
    assert hour_seven[0]["departure_resource_wait_s"] == 0


def test_arrival_capacity_guard_does_not_launch_into_a_full_stand():
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 4}],
        fleet=_fleet(("A", "G1", 4), ("B", "G1", 4)),
        stands={"A": ["G1"], "B": ["G1"]}, timing=_timing_options,
        start_minutes=360, end_minutes=420, planning={},
        arrival_capacity_guard=True)
    assert answer["summary"]["flights"] == 0
    assert answer["summary"]["unserved_passengers"] == 4
    assert answer["summary"]["unresolved_flights"] == 0
    assert answer["summary"]["arrival_gate_rejections"] > 0


def test_arrival_guard_keeps_a_stand_for_an_already_planned_later_arrival():
    def unequal_flights(_origin, _destination, departure_stand, _arrival_stand):
        option = dict(_timing_options(None, None, None, None)[0])
        option["air_s"] = 1000 if departure_stand == "G1" else 100
        return [option]

    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 8}],
        fleet=_fleet(("A", "G1", 4), ("A", "G2", 4)),
        stands={"A": ["G1", "G2"], "B": ["G1"]}, timing=unequal_flights,
        start_minutes=360, end_minutes=420, planning={},
        arrival_capacity_guard=True)
    assert answer["summary"]["flights"] == 1
    assert answer["summary"]["unresolved_flights"] == 0
    assert answer["summary"]["unserved_passengers"] == 4


def test_arrival_guard_does_not_plan_a_landing_after_operating_close():
    def long_flight(*_args):
        option = dict(_timing_options(None, None, None, None)[0])
        option["air_s"] = 100
        return [option]

    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 4}],
        fleet=_fleet(("A", "G1", 4)), stands={"A": ["G1"], "B": ["G1"]},
        timing=long_flight, start_minutes=360, end_minutes=361, planning={},
        arrival_capacity_guard=True)
    assert answer["summary"]["flights"] == 0
    assert answer["summary"]["unserved_passengers"] == 4


def test_arrival_guard_rechecks_close_after_fato_slot_delay():
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 8}],
        fleet=_fleet(("A", "G1", 4), ("A", "G2", 4)),
        stands={"A": ["G1", "G2"], "B": ["G1", "G2"]},
        timing=lambda *_args: _timing_options(None, None, None, None)[:1],
        start_minutes=360, end_minutes=375, planning={"fato_headway_s": 150},
        arrival_capacity_guard=True)
    assert answer["summary"]["flights"] == 1
    assert answer["flights"][0]["turnaround_complete_s"] <= 375 * 60
    assert answer["summary"]["unserved_passengers"] == 4


def test_arrival_guard_reserves_the_last_turnaround_before_close():
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": "A", "to": "B", "passengers": 4}],
        fleet=_fleet(("A", "G1", 4)), stands={"A": ["G1"], "B": ["G1"]},
        timing=lambda *_args: _timing_options(None, None, None, None)[:1],
        start_minutes=360, end_minutes=365, planning={},
        arrival_capacity_guard=True)
    assert answer["summary"]["flights"] == 0
    assert answer["summary"]["unserved_passengers"] == 4


def _cycle_timing(*_args):
    option = dict(_timing_options(None, None, None, None)[0])
    option.update(from_fato="DEP", to_fato="ARR", air_s=120)
    return [option]


@pytest.mark.parametrize("ports", [("A", "B"), ("A", "B", "C")])
def test_full_decks_dispatch_a_closed_rotation_without_overbooking(ports):
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": origin, "to": ports[(i + 1) % len(ports)],
                 "passengers": 8} for i, origin in enumerate(ports)],
        fleet=_fleet(*[(port, "G1", 4) for port in ports]),
        stands={port: ["G1"] for port in ports}, timing=_cycle_timing,
        start_minutes=360, end_minutes=420, planning={}, arrival_capacity_guard=True)
    assert answer["summary"]["flights"] == 2 * len(ports)
    assert answer["summary"]["unserved_passengers"] == 0
    assert answer["summary"]["unresolved_flights"] == 0
    occupied = {port: 1 for port in ports}
    events = [(f["off_block_s"], -1, f["origin_vertiport_id"]) for f in answer["flights"]]
    events += [(f["touchdown_s"], 1, f["destination_vertiport_id"]) for f in answer["flights"]]
    for _time, delta, port in sorted(events):
        occupied[port] += delta
        assert 0 <= occupied[port] <= 1
    assert all(value == 1 for value in occupied.values())


@pytest.mark.parametrize("failure", ["energy", "route", "closing"])
def test_a_full_deck_cycle_is_atomic_when_one_leg_cannot_depart(failure):
    fleet = _fleet(("A", "G1", 4), ("B", "G1", 4))
    if failure == "energy":
        fleet[1]["soc_pct"] = 0
    def timing(origin, *_args):
        if failure == "route" and origin == "B":
            raise ValueError("unconnected return")
        options = _cycle_timing()
        if failure == "closing" and origin == "B":
            options[0]["air_s"] = 3600
        return options
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": a, "to": b, "passengers": 4}
                for a, b in (("A", "B"), ("B", "A"))],
        fleet=fleet, stands={"A": ["G1"], "B": ["G1"]}, timing=timing,
        start_minutes=360, end_minutes=420, planning={},
        energy_planning=True, arrival_capacity_guard=True)
    assert answer["flights"] == []
    assert answer["summary"]["fato_slot_reservations"] == 0
    assert answer["summary"]["energy_scheduled_kwh"] == 0
    assert answer["summary"]["unserved_passengers"] == 8


def test_full_deck_cycle_uses_nonconflicting_fatos_for_every_leg():
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": a, "to": b, "passengers": 8}
                for a, b in (("A", "B"), ("B", "A"))],
        fleet=_fleet(("A", "G1", 4), ("A", "G2", 4), ("B", "G1", 4), ("B", "G2", 4)),
        stands={"A": ["G1", "G2"], "B": ["G1", "G2"]}, timing=_timing_options,
        start_minutes=360, end_minutes=420, planning={}, arrival_capacity_guard=True)
    assert answer["summary"]["flights"] == 4
    assert answer["summary"]["unresolved_flights"] == 0
    booked = {}
    for flight in answer["flights"]:
        for port, fato, when in (
            (flight["origin_vertiport_id"], flight["departure_fato_id"], flight["lift_off_s"]),
            (flight["destination_vertiport_id"], flight["arrival_fato_id"], flight["touchdown_s"]),
        ):
            booked.setdefault((port, fato), []).append(when)
    for moments in booked.values():
        moments.sort()
        assert all(b - a >= 60 for a, b in zip(moments, moments[1:]))


def test_full_deck_cycle_cannot_bypass_a_shared_fato_conflict():
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": a, "to": b, "passengers": 4}
                for a, b in (("A", "B"), ("B", "A"))],
        fleet=_fleet(("A", "G1", 4), ("B", "G1", 4)),
        stands={"A": ["G1"], "B": ["G1"]},
        timing=lambda *_args: _timing_options(None, None, None, None)[:1],
        start_minutes=360, end_minutes=420, planning={}, arrival_capacity_guard=True)
    assert answer["flights"] == []
    assert answer["summary"]["fato_slot_reservations"] == 0
    assert answer["summary"]["coordinated_departure_groups"] == 0


def test_closed_rotation_checks_a_stand_pair_once_and_keeps_stand_specific_turns():
    """A schedule has fixed routes. Trying other carriers must not recalculate the same leg."""
    visited = []

    def timing(origin, destination, stand, arrival):
        visited.append((origin, destination, stand, arrival))
        leg = dict(_cycle_timing()[0])
        if origin == "A" and stand == "G1":
            leg["air_s"] = 7200
        return leg

    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": a, "to": b, "passengers": 4}
                for a, b in (("A", "B"), ("B", "C"), ("C", "A"))],
        fleet=_fleet(("A", "G1", 4), ("B", "G1", 4), ("C", "G1", 4), ("A", "G2", 4)),
        stands={"A": ["G1", "G2"], "B": ["G1"], "C": ["G1"]},
        timing=timing, start_minutes=360, end_minutes=420, planning={}, arrival_capacity_guard=True)
    assert {(f["origin_vertiport_id"], f["departure_stand_id"]) for f in answer["flights"]} == {
        ("A", "G2"), ("B", "G1"), ("C", "G1")}
    assert answer["summary"]["coordinated_departure_groups"] == 1
    assert len(visited) == len(set(visited))


def test_trial_rotation_reuses_static_legs_but_reconsiders_charging_and_slot_waits():
    rows = _fleet(("A", "G1", 4), ("B", "G1", 4))
    rows[1]["soc_pct"] = 0
    options = _cycle_timing()
    pristine = [dict(opt) for opt in options]
    for charged, count in [(False, 0), (True, 2), (False, 0)]:
        rows[1]["soc_pct"] = 100 if charged else 0
        answer = flight_scheduler.schedule(
            demand=[{"hour": 6, "from": a, "to": b, "passengers": 4} for a,b in (("A","B"),("B","A"))],
            fleet=rows, stands={"A":["G1"], "B":["G1"]}, timing=lambda *_: options,
            start_minutes=360, end_minutes=420, planning={}, energy_planning=True, arrival_capacity_guard=True)
        assert len(answer["flights"]) == count
        assert answer["summary"]["fato_slot_reservations"] == count * 2
        assert options == pristine


def test_rejected_destinations_keep_the_seeded_order_and_consume_only_draws_used():
    import random

    demand = {"A": 2, "B": 20, "C": 4, "D": 2, "E": 0, "F": 1, "G": 10}
    rng = random.Random(42)
    destinations = flight_scheduler._destinations(demand, 4, {("X", "G")}, "X", rng)
    assert next(destinations) == "B"
    control = random.Random(42)
    control.uniform(0, 24)
    assert rng.getstate() == control.getstate()
    assert list(destinations) == ["C", "D", "A", "F"]
    assert demand == {"A": 2, "B": 20, "C": 4, "D": 2, "E": 0, "F": 1, "G": 10}


def test_retrying_a_full_deck_does_not_rebuild_the_same_planning_events(monkeypatch):
    calls = []
    original = schedule_planning.event_specs

    def count_events(origin, destination, leg, values):
        calls.append((origin, destination, leg["test_stand"], leg.get("from_fato")))
        return original(origin, destination, leg, values)

    monkeypatch.setattr(schedule_planning, "event_specs", count_events)
    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": a, "to": b, "passengers": 16}
                for a, b in (("A", "B"), ("B", "A"))],
        # The reference air taxi and its 600 s turnaround: the 2-seat class since 2026-12-14.
        fleet=_fleet(("A", "G1", 2), ("B", "G1", 2)),
        stands={"A": ["G1"], "B": ["G1", "G2"]},
        timing=lambda a, b, stand, _: [dict(item, test_stand=stand) for item in _cycle_timing()],
        start_minutes=360, end_minutes=420, planning={},
        arrival_capacity_guard=True)
    assert answer["summary"]["flights"] == 8
    assert len(calls) == len(set(calls))


def test_a_depleted_exchange_candidate_needs_no_speculative_route_but_keeps_its_stand():
    fleet = _fleet(("A", "G1", 4), ("B", "G1", 4), ("B", "G2", 4))
    fleet[1]["soc_pct"] = 12
    checked = []

    def timing(origin, destination, stand, arrival):
        checked.append((origin, stand))
        return _cycle_timing()

    answer = flight_scheduler.schedule(
        demand=[{"hour": 6, "from": a, "to": b, "passengers": 4} for a, b in (("A", "B"), ("B", "A"))],
        fleet=fleet, stands={"A": ["G1"], "B": ["G1", "G2"]}, timing=timing,
        start_minutes=360, end_minutes=420, planning={}, energy_planning=True, arrival_capacity_guard=True)
    assert answer["summary"]["coordinated_departure_groups"] == 1
    legs = {(f["origin_vertiport_id"], f["departure_stand_id"], f["arrival_stand_id"])
            for f in answer["flights"]}
    assert legs == {("A", "G1", "G2"), ("B", "G2", "G1")}
    assert ("B", "G1") not in checked
