"""A day of demand turned into a day of flights.

Three modules answer three different questions and are tested apart. `demand_profile`
says *when* in the operating day the demand happens and *who wants to go where*;
`rotation_dispatch` says which aircraft carries it, from which stand, at what
time; `flight_scheduler` writes the file. None knows about clocks or the wire.

The rules fixed here are the ones that are easy to get wrong and impossible to
see afterwards: the 24-hour potential demand is clipped by the operating
window, the numbers the operator read on the summary are the numbers that get
scheduled, and people whose flight finds no stand to arrive at are counted as
left behind rather than quietly dropped.
"""
import csv
import io

import pytest

from models import (
    demand_profile, flight_schedule, flight_scheduler, network_slots, rotation_dispatch, schedule_planning,
)
from models.vertiport_layout import generate_layout, validate_definition


# ---------------------------------------------------------------- the demand

def test_the_hourly_curve_is_the_reference_and_covers_a_whole_day():
    assert len(demand_profile.HOURLY_DEPARTURE_PCT) == 24
    assert sum(demand_profile.HOURLY_DEPARTURE_PCT) == pytest.approx(100.0, abs=0.01)
    morning, night = demand_profile.HOURLY_DEPARTURE_PCT[8], demand_profile.HOURLY_DEPARTURE_PCT[3]
    assert morning > night * 5, "the shape is a working day, not a flat line"


def test_a_window_takes_part_hours_and_can_run_past_midnight():
    day = demand_profile.window_hours(6 * 60 + 30, 21 * 60 + 30)
    assert day[0] == (6, 0.5) and day[-1] == (21, 0.5)
    assert [hour for hour, _ in day] == list(range(6, 22))
    assert all(fraction == 1.0 for _, fraction in day[1:-1])
    night = demand_profile.window_hours(23 * 60, 1 * 60)
    assert night == [(23, 1.0), (0, 1.0)]
    assert demand_profile.window_hours(9 * 60, 9 * 60) == []


def test_the_operating_window_takes_only_its_share_of_the_whole_day():
    trips = demand_profile.hourly_trips(1000, 6 * 60 + 30, 21 * 60 + 30)
    assert demand_profile.window_share(6 * 60 + 30, 21 * 60 + 30) == pytest.approx(.7931362931)
    assert sum(trips.values()) == 793
    assert set(trips) == set(range(6, 22))
    assert trips[6] < trips[8], "the half hour of the 06 hour carries less than a whole busy one"


@pytest.mark.parametrize(("start", "end"), [(23 * 60, 60), (6 * 60 + 45, 6 * 60 + 15)])
def test_midnight_preserves_hourly_volume_and_separates_repeated_clock_hours(start, end):
    weights = [{"vertiport": p, "departure_share": 1, "arrival_share": 1} for p in ("A", "B")]
    plan = demand_profile.demand_plan(daily_trips=12000, weights=weights,
        pairs=[{"from": "A", "to": "B"}], start_minutes=start, end_minutes=end)
    by_clock = demand_profile.hourly_trips(12000, start, end)
    assert sum(by_clock.values()) == demand_profile.window_demand(12000, start, end)
    for hour, count in by_clock.items():
        assert sum(row["passengers"] for row in plan["rows"] if row["hour"] == hour) == count
    assert max(row["service_hour"] for row in plan["rows"]) == (end - 1) // 60 + 24
    answer = day(plan["rows"], [], {}, start_minutes=start, end_minutes=end)
    assert answer["summary"]["unserved_passengers"] == sum(by_clock.values())


def test_one_way_corridor_does_not_reverse_unreachable_passengers():
    weights = [{"vertiport": p, "departure_share": 1, "arrival_share": 1} for p in ("A", "B")]
    plan = demand_profile.demand_plan(daily_trips=20000, weights=weights, pairs=[{"from": "A", "to": "B"}],
        start_minutes=6*60, end_minutes=9*60, available_legs=[("A", "B")])
    assert plan["summary"]["redistributed_demand_passengers"] == 0
    assert {row["from"] for row in plan["rows"]} == {"A"}
    assert {row["from"] for row in plan["lost_rows"]} == {"B"}
    assert sum(row["passengers"] for row in plan["lost_rows"]) == plan["summary"]["network_lost_demand_passengers"]


def test_the_default_seoul_demand_keeps_closed_hour_demand_out_of_the_schedule():
    assert demand_profile.window_demand(67_500, 6 * 60 + 30, 21 * 60 + 30) == 53_537
    assert sum(demand_profile.hourly_trips(67_500, 6 * 60 + 30, 21 * 60 + 30).values()) == 53_537


def test_the_pairs_carry_what_the_summary_said_they_would():
    # The same formula the operator read on the summary window: the departing
    # deck's share against the arriving deck's, with the departing deck itself
    # out of the arrival denominator. A cut pair loses 15% of its own demand and
    # diffuses the other 85% instead of renormalising the connected network to 100%.
    weights = [{"vertiport": "VP1", "departure_share": 0.5, "arrival_share": 0.5},
               {"vertiport": "VP2", "departure_share": 0.3, "arrival_share": 0.3},
               {"vertiport": "VP3", "departure_share": 0.2, "arrival_share": 0.2}]
    pairs = [{"from": "VP1", "to": "VP2"}, {"from": "VP1", "to": "VP3"}]
    legs = demand_profile.od_shares(weights, pairs)
    assert {(leg["from"], leg["to"]) for leg in legs} == {
        ("VP1", "VP2"), ("VP2", "VP1"), ("VP1", "VP3"), ("VP3", "VP1")}
    allocation = demand_profile.od_allocation(weights, pairs)
    assert sum(leg["share"] for leg in legs) == pytest.approx(
        allocation["direct_share"] + allocation["redistributed_share"])
    assert allocation["lost_share"] == pytest.approx(
        allocation["disconnected_share"] * .15)
    assert sum(leg["share"] for leg in legs) < 1.0
    out = {(leg["from"], leg["to"]): leg["share"] for leg in legs}
    assert out[("VP1", "VP2")] > out[("VP1", "VP3")], "the bigger arrival deck takes more"


def test_disconnected_demand_prefers_an_alternative_from_the_same_origin():
    weights = [{"vertiport": name, "departure_share": 1 / 3, "arrival_share": 1 / 3}
               for name in ("A", "B", "C")]
    allocation = demand_profile.od_allocation(
        weights, [{"from": "A", "to": "B"}, {"from": "B", "to": "C"}])
    legs = {(leg["from"], leg["to"]): leg for leg in allocation["legs"]}
    # A→C is disconnected. Its transferable share goes to A→B before any
    # destination-only or network-wide fallback is considered.
    assert legs[("A", "B")]["redistributed_share"] > 0
    assert allocation["redistribution_rate"] == pytest.approx(.85)


def test_demand_plan_reports_diffusion_and_preserves_the_whole_person_account():
    weights = [{"vertiport": name, "departure_share": 1 / 3, "arrival_share": 1 / 3}
               for name in ("A", "B", "C")]
    plan = demand_profile.demand_plan(
        daily_trips=10_000, weights=weights, pairs=[{"from": "A", "to": "B"}],
        start_minutes=0, end_minutes=23 * 60 + 59)
    summary = plan["summary"]
    assert (summary["direct_connected_demand_passengers"]
            + summary["redistributed_demand_passengers"]
            + summary["network_lost_demand_passengers"]
            == summary["operating_window_demand_passengers"])
    assert summary["disconnected_od_demand_passengers"] == (
        summary["redistributed_demand_passengers"] + summary["network_lost_demand_passengers"])
    assert sum(row["passengers"] for row in plan["rows"]) == summary["network_schedulable_demand_passengers"]
    assert summary["network_lost_demand_passengers"] > 0


def test_the_demand_is_whole_people_and_adds_up_to_what_was_asked_for():
    weights = [{"vertiport": "VP1", "departure_share": 0.5, "arrival_share": 0.5},
               {"vertiport": "VP2", "departure_share": 0.5, "arrival_share": 0.5}]
    rows = demand_profile.demand_rows(
        daily_trips=997, weights=weights, pairs=[{"from": "VP1", "to": "VP2"}],
        start_minutes=6 * 60, end_minutes=9 * 60)
    assert all(isinstance(row["passengers"], int) and row["passengers"] > 0 for row in rows)
    expected = demand_profile.window_demand(997, 6 * 60, 9 * 60)
    assert sum(row["passengers"] for row in rows) == expected, "rounding preserves the clipped window total"
    assert {row["hour"] for row in rows} == {6, 7, 8}
    again = demand_profile.demand_rows(
        daily_trips=997, weights=weights, pairs=[{"from": "VP1", "to": "VP2"}],
        start_minutes=6 * 60, end_minutes=9 * 60)
    assert rows == again, "the same request is the same demand"


# ---------------------------------------------------------------- the schedule

def day(demand, fleet, stands, *, cut=(), seed=1, **options):
    """The search over decks that are joined two by two, each pair with a corridor of its own, except those cut.

    `demand` is rows, or (from, to, people) in the hour the day opens."""
    ports = sorted(stands)
    deck = validate_definition(dict(name="여의도", latitude=37.51, longitude=126.9, heading_deg=0, gates=3,
                                    platform_height_m=20, fatos=[dict(role="both")]))
    leg = schedule_planning.apply_phase_floors(dict(cruise_s=60., turnaround_s=350.))
    nodes, timings = [], {}
    for a in ports:
        for b in ports:
            if a != b and (a, b) not in cut:
                nodes += [dict(id=f"{a}{b}U", latitude=37.55, longitude=126.9),
                          dict(id=f"{a}{b}V", latitude=37.57, longitude=126.92)]
                timings[a, b] = [dict(leg, from_fato="F1", to_fato="F1", route_distance_m=6000,
                                      route_path=[f"fato:{a}:F1", f"{a}{b}U", f"{a}{b}V", f"fato:{b}:F1"])]
    network = network_slots.Network({port: generate_layout(deck) for port in ports}, dict(nodes=nodes), timings,
                                    schedule_planning.defaults())
    rows = [row if isinstance(row, dict) else dict(zip(("from", "to", "passengers"), row), hour=options["start_minutes"] // 60)
            for row in demand]
    return rotation_dispatch.optimize(network, demand=rows, fleet=fleet, stands=stands, charger_gates=stands, seed=seed, **options)


def fleet(*rows):
    return [{"aircraft_id": f"UAM{index:04d}", "vertiport": vertiport, "stand": stand, "seats": seats}
            for index, (vertiport, stand, seats) in enumerate(rows, start=1)]


def stands(count=2):
    return [f"G{index}" for index in range(1, count + 1)]


def test_one_aircraft_carries_a_full_cabin_and_comes_back_for_the_next_load():
    answer = day([("VP1", "VP2", 9), ("VP2", "VP1", 9)], fleet(("VP1", "G1", 4)), {"VP1": stands(), "VP2": stands()},
                 start_minutes=6 * 60, end_minutes=7 * 60 + 30)
    flights = answer["flights"]
    assert len(flights) >= 2, "it lands inside the hour and flies again inside the hour"
    assert {flight["passenger_count"] for flight in flights} == {4}
    assert {flight["aircraft_id"] for flight in flights} == {"UAM0001"}
    for earlier, later in zip(flights, flights[1:]):
        assert later["origin_vertiport_id"] == earlier["destination_vertiport_id"], "the next leg starts where the last one landed"
        assert later["off_block_s"] >= earlier["turnaround_complete_s"] >= earlier["in_block_s"] + 600 + 120, (
            "the turnaround of its class and the recovery are over before it leaves again")
    summary = answer["summary"]
    assert summary["carried_passengers"] == 4 * len(flights) == 18 - summary["unserved_passengers"]
    assert summary["rotation_flights_max"] == len(flights)


def test_the_clock_of_one_flight_runs_through_its_phases_in_order():
    answer = day([("VP1", "VP2", 4)], fleet(("VP1", "G1", 4)), {"VP1": stands(), "VP2": stands()},
                 start_minutes=6 * 60, end_minutes=7 * 60)
    flight, = answer["flights"]
    marks = [flight[key] for key in ("off_block_s", "lift_off_s", "departure_handoff_s",
                                     "touchdown_s", "in_block_s", "turnaround_complete_s")]
    assert marks == sorted(marks) and len(set(marks)) == len(marks), "the phases do not overtake each other"
    assert flight["off_block_s"] == 6 * 3600, "nothing moves before the day opens, and nothing holds the first one"
    assert flight["turnaround_complete_s"] <= 7 * 3600
    assert flight["flight_status"] == flight_schedule.READY_STATUS
    assert flight["demand_hour"] == 6 and flight["demand_service_hour"] == 6


def test_a_pair_the_network_does_not_join_is_left_unserved_and_named():
    answer = day([("VP1", "VP3", 4)], fleet(("VP1", "G1", 4)), {"VP1": stands(), "VP3": stands()}, cut=[("VP1", "VP3")],
                 start_minutes=6 * 60, end_minutes=7 * 60)
    assert answer["flights"] == []
    assert answer["summary"]["unserved_passengers"] == 4
    row, = answer["demand_review"]
    assert (row["from"], row["to"], row["unserved_passengers"]) == ("VP1", "VP3", 4)
    assert row["reasons"]


def test_a_deck_with_no_free_stand_leaves_the_people_behind_and_says_so():
    # One stand at the destination, held by an aircraft that nobody asks to leave.
    answer = day([("VP1", "VP2", 4)], fleet(("VP1", "G1", 4), ("VP2", "G1", 4)), {"VP1": stands(), "VP2": ["G1"]},
                 start_minutes=6 * 60, end_minutes=7 * 60)
    assert answer["flights"] == [] and answer["summary"]["unresolved_flights"] == 0
    assert answer["summary"]["unserved_passengers"] == 4
    assert answer["summary"]["arrival_gate_rejections"] > 0
    assert answer["demand_review"][0]["reasons"] == ["도착 전 주기장 미확보"]


def test_two_aircraft_do_not_take_the_same_stand_and_a_freed_one_is_reused():
    answer = day([("VP1", "VP2", 40), ("VP2", "VP1", 40)], fleet(("VP1", "G1", 4), ("VP1", "G2", 4), ("VP2", "G1", 4)),
                 {"VP1": stands(2), "VP2": stands(2)}, start_minutes=6 * 60, end_minutes=8 * 60)
    holds = {("VP1", "G1"): "UAM0001", ("VP1", "G2"): "UAM0002", ("VP2", "G1"): "UAM0003"}
    leaves = [(flight["off_block_s"], 0, flight) for flight in answer["flights"]]
    lands = [(flight["touchdown_s"], 1, flight) for flight in answer["flights"]]
    taken = set(holds)
    for _when, landing, flight in sorted(leaves + lands, key=lambda event: event[:2]):
        if landing:
            place = flight["destination_vertiport_id"], flight["arrival_stand_id"]
            assert place not in holds, "a stand held by two aircraft at once"
            assert place in taken or place == ("VP2", "G2")
            holds[place] = flight["aircraft_id"]
        else:
            assert holds.pop((flight["origin_vertiport_id"], flight["departure_stand_id"])) == flight["aircraft_id"]
    assert len(answer["flights"]) > 3 and len(holds) == 3


def test_the_same_seed_is_the_same_day():
    def run(seed):
        return day([("VP1", "VP2", 20), ("VP1", "VP4", 20)], fleet(("VP1", "G1", 4), ("VP1", "G2", 4)),
                   {"VP1": stands(3), "VP2": stands(3), "VP4": stands(3)}, seed=seed, demand_release="spread",
                   start_minutes=6 * 60, end_minutes=8 * 60)
    assert run(7) == run(7)
    released = {seed: [flight["demand_ready_s"] for flight in run(seed)["flights"]] for seed in (7, 8)}
    assert released[7] != released[8], "the seed places the people inside their hour"


def test_progress_is_reported_as_the_day_is_built():
    seen = []
    answer = day([dict(hour=hour, passengers=8, **{"from": "VP1", "to": "VP2"}) for hour in range(6, 10)],
                 fleet(("VP1", "G1", 4)), {"VP1": stands(), "VP2": stands()}, start_minutes=6 * 60, end_minutes=10 * 60,
                 on_progress=lambda done, total: seen.append((done, total)))
    assert seen, "a run that takes minutes has to say how far along it is"
    assert seen == [(done, 8) for done in range(9)], "four hours under each of the two rankings, to the very end"
    assert len(answer["summary"]["optimization"]["trials"]) == 2


def test_what_the_listener_of_the_progress_throws_ends_the_search():
    class Closed(Exception):
        pass

    def listener(done, _total):
        if done == 1:
            raise Closed("the window is gone")
    with pytest.raises(Closed, match="the window is gone"):
        day([("VP1", "VP2", 8)], fleet(("VP1", "G1", 4)), {"VP1": stands(), "VP2": stands()},
            start_minutes=6 * 60, end_minutes=10 * 60, on_progress=listener)


def test_a_wish_for_the_first_flight_moves_one_aircraft_forward_and_only_once():
    def run(preference=None):
        return day([("VP1", "VP2", 80)], fleet(("VP1", "G1", 6), ("VP1", "G2", 4), ("VP1", "G3", 6)),
                   {"VP1": stands(3), "VP2": stands(3)}, manual_preference=preference, start_minutes=390, end_minutes=450)
    ordinary, wished = run(), run({"seats": 4, "vertiport": "VP1"})
    assert ordinary["flights"][0]["aircraft_id"] == "UAM0001"
    assert [flight["aircraft_id"] for flight in wished["flights"][:2]] == ["UAM0002", "UAM0001"]
    assert wished["flights"][0]["off_block_s"] == 390 * 60 and not wished["notes"]
    for nobody in ({"seats": 4, "vertiport": "VP2"}, {"seats": 2, "vertiport": None}):
        answer = run(nobody)
        assert answer["flights"] == ordinary["flights"], "a wish that nobody meets invents no aircraft"
        assert answer["notes"] == ["수동 우선 배치 조건에 맞는 편을 만들지 못했습니다."]


def test_an_aircraft_with_a_low_battery_leaves_when_it_is_charged():
    waiting = [dict(row, soc_pct=30.) for row in fleet(("VP1", "G1", 4))]
    def run(rows, **options):
        return day([("VP1", "VP2", 4)], rows, {"VP1": stands(), "VP2": stands()}, start_minutes=360, end_minutes=420, **options)
    full, = run(fleet(("VP1", "G1", 4)))["flights"]
    answer = run(waiting)
    flight, = answer["flights"]
    assert flight["off_block_s"] > full["off_block_s"]
    assert flight["estimated_departure_soc_pct"] >= flight["required_departure_soc_pct"] > 30
    assert flight["charge_window_s"] > 0
    assert answer["summary"]["energy_delayed_flights"] == 1 and answer["summary"]["energy_wait_seconds_total"] > 0


# ---------------------------------------------------------------- the file

def test_the_file_written_is_the_file_the_twin_reads():
    answer = day([("VP1", "VP2", 8)], fleet(("VP1", "G1", 4), ("VP1", "G2", 4)), {"VP1": stands(), "VP2": stands()},
                 start_minutes=6 * 60, end_minutes=9 * 60, names={"VP1": "여의도", "VP2": "잠실"}, scenario_date="2026-09-11")
    text = flight_scheduler.to_csv(answer)
    columns = next(csv.reader(io.StringIO(text)))
    assert set(flight_schedule.REQUIRED_COLUMNS) <= set(columns)
    assert set(columns) <= set(flight_schedule.REQUIRED_COLUMNS + flight_schedule.OPTIONAL_COLUMNS)
    read = flight_schedule.read_schedule(text.encode("utf-8"), name="생성된 비행계획")
    assert len(read["flights"]) == len(answer["flights"]) == 2
    first = read["flights"][0]
    assert first["origin"] == "VP1" and first["destination"] == "VP2"
    assert first["seats"] == 4 and first["passengers"] == 4
    assert first["route_error"] is None


def test_a_day_with_no_flights_still_writes_a_file_with_its_columns():
    answer = day([], fleet(("VP1", "G1", 4)), {"VP1": stands()}, start_minutes=6 * 60, end_minutes=7 * 60)
    text = flight_scheduler.to_csv(answer)
    assert next(csv.reader(io.StringIO(text)))
    assert answer["summary"]["flights"] == 0


# ---------------------------------------------------------------- the day, when the demand is thin
#
# Found on an eighteen-deck, 1,500-trip day: seven decks flew and eleven stood
# still, and a fifth of the passengers travelled. The people were all given to
# the first decks of the list.


def test_thin_demand_is_spread_over_every_deck_and_every_hour_rather_than_the_first_decks():
    # Eighteen decks with equal shares, every pair joined, 1,500 trips: a third
    # of a person per leg per hour. Rounded hour by hour on its own, every hour
    # handed its whole hundred to the same hundred legs at the head of the
    # list, and eleven decks never saw a departure all day.
    decks = [f"VP{index:03d}" for index in range(1, 19)]
    weights = [{"vertiport": deck, "departure_share": 1.0, "arrival_share": 1.0} for deck in decks]
    pairs = [{"from": a, "to": b} for index, a in enumerate(decks) for b in decks[index + 1:]]
    rows = demand_profile.demand_rows(daily_trips=1500, weights=weights, pairs=pairs,
                                      start_minutes=6 * 60 + 30, end_minutes=22 * 60)
    expected = demand_profile.window_demand(1500, 6 * 60 + 30, 22 * 60)
    assert sum(row["passengers"] for row in rows) == expected
    by_origin, by_destination = {}, {}
    for row in rows:
        by_origin[row["from"]] = by_origin.get(row["from"], 0) + row["passengers"]
        by_destination[row["to"]] = by_destination.get(row["to"], 0) + row["passengers"]
    assert set(by_origin) == set(decks) and set(by_destination) == set(decks)
    assert max(by_origin.values()) - min(by_origin.values()) <= 2, by_origin
    assert max(by_destination.values()) - min(by_destination.values()) <= 2, by_destination
    # And within one hour the trips are not all from, or all to, one deck.
    hour = [row for row in rows if row["hour"] == 8]
    assert len({row["from"] for row in hour}) == 18 and len({row["to"] for row in hour}) == 18
    again = demand_profile.demand_rows(daily_trips=1500, weights=weights, pairs=pairs,
                                       start_minutes=6 * 60 + 30, end_minutes=22 * 60)
    assert rows == again, "the same request is the same demand"


def test_unequal_shares_still_land_where_the_summary_said_over_the_day():
    weights = [{"vertiport": "VP1", "departure_share": 0.6, "arrival_share": 0.6},
               {"vertiport": "VP2", "departure_share": 0.3, "arrival_share": 0.3},
               {"vertiport": "VP3", "departure_share": 0.1, "arrival_share": 0.1}]
    pairs = [{"from": "VP1", "to": "VP2"}, {"from": "VP1", "to": "VP3"}, {"from": "VP2", "to": "VP3"}]
    rows = demand_profile.demand_rows(daily_trips=1000, weights=weights, pairs=pairs,
                                      start_minutes=6 * 60, end_minutes=22 * 60)
    shares = {(leg["from"], leg["to"]): leg["share"] for leg in demand_profile.od_shares(weights, pairs)}
    got = {}
    for row in rows:
        got[(row["from"], row["to"])] = got.get((row["from"], row["to"]), 0) + row["passengers"]
    window_total = demand_profile.window_demand(1000, 6 * 60, 22 * 60)
    for leg, share in shares.items():
        assert abs(got.get(leg, 0) - window_total * share) <= 1.0, (leg, got.get(leg), window_total * share)
