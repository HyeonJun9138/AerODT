"""출발·도착 안내판: 시각과 상태, 그리고 게이트별 대기 인원.

The board is the one thing in the terminal a person reads for a fact, so the
rule that turns a phase and a clock into a word has to hold on its own. It is
also what says how many people are standing at which gate, so a status that is
too generous fills a lounge that is empty in real life.
"""
from collections import UserDict

import pytest

from models import terminal_board as tb


def flight(identifier, origin, destination, off_block_s, **changes):
    return {"flight_id": identifier, "aircraft_id": "A" + identifier[-1],
            "origin": origin, "destination": destination,
            "origin_name": origin + "역", "destination_name": destination + "역",
            "departure_stand": "G1", "arrival_stand": "G2",
            "departure_fato": "F1", "arrival_fato": "F2",
            "passengers": 4, "seats": 6,
            "off_block_s": off_block_s, "lift_off_s": off_block_s + 180,
            "touchdown_s": off_block_s + 900, "in_block_s": off_block_s + 1020, **changes}


NOW = 8 * 3600
DAY = [flight("F1", "VP1", "VP2", NOW + 1800),
       flight("F2", "VP2", "VP1", NOW - 1200),
       flight("F3", "VP1", "VP3", NOW + 300),
       flight("F4", "VP4", "VP5", NOW + 600)]


def test_only_this_deck_and_only_the_hours_either_side_of_now():
    view = tb.board(DAY, {}, "VP1", NOW)
    assert [row["flight_id"] for row in view["departures"]] == ["F3", "F1"], "가까운 것부터"
    # F2 lands at VP1 twenty minutes before its own in-block, which is inside
    # the window a board keeps a flight up for.
    assert [row["flight_id"] for row in view["arrivals"]] == ["F2"]
    assert view["vertiport_id"] == "VP1" and view["clock"]
    # A deck nobody flies to has an empty board rather than no board.
    empty = tb.board(DAY, {}, "VP9", NOW)
    assert empty["departures"] == [] and empty["arrivals"] == []


def test_a_flight_far_out_or_long_gone_is_not_on_the_board():
    far = [flight("F9", "VP1", "VP2", NOW + tb.AHEAD_S + 60)]
    gone = [flight("F8", "VP1", "VP2", NOW - tb.BEHIND_S - 60)]
    assert tb.board(far, {}, "VP1", NOW)["departures"] == []
    assert tb.board(gone, {}, "VP1", NOW)["departures"] == []


def test_day_schedule_includes_past_and_future_with_completed_outcomes():
    day = [flight("F9", "VP1", "VP2", NOW + 5 * 3600),
           flight("F8", "VP2", "VP1", NOW - 5 * 3600)]
    result = tb.day_schedule(day, {}, "VP1", NOW, {"F8": "in_block"})
    assert [(row["flight_id"], row["direction"], row["status"])
            for row in result["movements"]] == [
                ("F8", "arrival", "arrived"), ("F9", "departure", "scheduled")]
    assert tb.board(day, {}, "VP1", NOW)["arrivals"] == []
    assert tb.day_schedule(day, {}, "VP3", NOW)["movements"] == []


def test_day_schedule_distinguishes_actual_stand_and_airborne_times():
    plan = [flight('F1', 'VP1', 'VP2', 0)]
    times = {'F1': {'off_block': 17, 'takeoff': 122, 'touchdown': 912, 'in_block': 1064}}
    dep = tb.day_schedule(plan, {}, 'VP1', 800, flight_times=times)['movements'][0]
    assert (dep['time_s'], dep['atd_s'], dep['actual_takeoff_s']) == (0, 17, 122)
    assert dep['ata_s'] is None and dep['actual_touchdown_s'] is None
    arr = tb.day_schedule(plan, {}, 'VP2', 1100, {'F1': 'in_block'}, times)['movements'][0]
    assert (arr['time_s'], arr['ata_s'], arr['actual_touchdown_s']) == (1020, 1064, 912)
    assert arr['atd_s'] == 17
    missing = tb.day_schedule(plan, {}, 'VP2', 1100, {'F1': 'in_block'})['movements'][0]
    assert missing['ata_s'] is None and missing['atd_s'] is None


@pytest.mark.parametrize("state,expected", [
    (None, "scheduled"),
    ({"phase": "parked"}, "scheduled"),
    ({"phase": "gate_out"}, "taxi"),
    ({"phase": "takeoff", "airborne": False}, "airborne"),
    ({"phase": "cruise", "airborne": True}, "airborne"),
])
def test_a_departure_reads_what_the_aircraft_is_doing(state, expected):
    day = [flight("F1", "VP1", "VP2", NOW + 3600)]
    row = tb.board(day, {"F1": state} if state else {}, "VP1", NOW)["departures"][0]
    assert row["status"] == expected
    assert row["status_text"] == tb.DEPARTURE[expected]


def test_a_departure_standing_at_its_stand_reads_the_clock_instead():
    # The aircraft is doing the same thing at every one of these moments. What
    # changes is how long there is left, which is what a board is for.
    day = [flight("F1", "VP1", "VP2", NOW)]
    at = lambda now: tb.board(day, {"F1": {"phase": "parked"}}, "VP1", now)["departures"][0]["status"]
    assert at(NOW - tb.BOARDING_OPENS_S - 60) == "scheduled"
    assert at(NOW - tb.BOARDING_OPENS_S + 60) == "boarding"
    assert at(NOW) == "boarding"
    assert at(NOW + tb.LATE_S + 1) == "late"


@pytest.mark.parametrize("state,expected", [
    (None, "scheduled"),
    ({"phase": "cruise", "airborne": True}, "approach"),
    ({"phase": "cruise", "airborne": True, "holding": True}, "holding"),
    ({"phase": "landing"}, "landing"),
    ({"phase": "gate_in"}, "arrived"),
    ({"phase": "charge"}, "arrived"),
])
def test_an_arrival_reads_what_the_aircraft_is_doing(state, expected):
    day = [flight("F1", "VP2", "VP1", NOW - 900)]   # in-block is now + 120
    row = tb.board(day, {"F1": state} if state else {}, "VP1", NOW)["arrivals"][0]
    assert row["status"] == expected
    assert row["status_text"] == tb.ARRIVAL[expected]


def test_a_row_carries_what_a_passenger_and_a_lounge_both_need():
    row = tb.board(DAY, {}, "VP1", NOW)["departures"][0]
    assert row["counterpart"] == "VP3" and row["counterpart_name"] == "VP3역"
    assert row["gate"] == "G1" and row["fato"] == "F1"
    assert row["passengers"] == 4 and row["seats"] == 6
    assert row["time"] and row["time_s"] == pytest.approx(NOW + 300)
    arrival = tb.board(DAY, {}, "VP1", NOW)["arrivals"][0]
    assert arrival["gate"] == "G2", "도착은 도착 스탠드"


def test_only_a_called_flight_puts_people_in_its_lounge():
    # Every passenger of the whole day standing in the lounges at once is a
    # terminal that is packed at four in the morning.
    day = [flight("F1", "VP1", "VP2", NOW + 60, departure_stand="G1", passengers=4),
           flight("F2", "VP1", "VP3", NOW + 7200, departure_stand="G2", passengers=6),
           flight("F3", "VP1", "VP4", NOW - 400, departure_stand="G1", passengers=3)]
    rows = tb.board(day, {"F3": {"phase": "gate_out"}}, "VP1", NOW)["departures"]
    waiting = tb.waiting_by_gate(rows)
    assert waiting == {"G1": 4}, waiting
    # F3 has pushed back, so its people are on the aircraft, not in the lounge;
    # F2 is two hours out and has not been called.
    assert "G2" not in waiting


def test_a_late_flight_keeps_its_people_and_says_how_late():
    day = [flight("F1", "VP1", "VP2", NOW - tb.LATE_S - 120, passengers=5)]
    row = tb.board(day, {"F1": {"phase": "parked"}}, "VP1", NOW)["departures"][0]
    assert row["status"] == "late" and row["late_s"] == pytest.approx(tb.LATE_S + 120)
    assert tb.waiting_by_gate([row]) == {"G1": 5}


def test_rubbish_in_the_day_is_skipped_rather_than_raising():
    day = [None, {"origin": "VP1"}, flight("F1", "VP1", "VP2", NOW + 60),
           {"flight_id": "F7", "origin": "VP1", "destination": "VP2"}]
    view = tb.board(day, {}, "VP1", NOW)
    assert [row["flight_id"] for row in view["departures"]] == ["F1"]


def test_a_flight_that_only_reads_like_a_dict_is_on_the_board():
    # The engine may hand over records of its own instead of dicts. A board that
    # skips them as rubbish is empty all day and nobody hears of an error.
    day = UserDict({row["flight_id"]: UserDict(row) for row in DAY})
    live = UserDict(F3=UserDict(phase="gate_out", skid_carrier=UserDict(phase="secured")))
    plain = {"F3": {"phase": "gate_out", "skid_carrier": {"phase": "secured"}}}
    assert tb.board(day, live, "VP1", NOW) == tb.board(DAY, plain, "VP1", NOW)
    assert tb.day_schedule(day, live, "VP1", NOW) == tb.day_schedule(DAY, plain, "VP1", NOW)
    assert tb.board(day, live, "VP1", NOW)["departures"][0]["status"] == "boarding"


def test_a_day_that_changes_while_it_is_read_keeps_its_text_whole():
    day = [flight(f"F{index}", "VP1", "VP" + str(index + 10), NOW + index) for index in range(1, 9)]

    class Live:
        """Answers like a dict, and what the flights say is replaced meanwhile, as another thread might."""
        def get(self, identifier, default=None):
            for row in day:
                row.update({name: "x" * 60 for name, value in row.items() if isinstance(value, str) and name != "origin"})
            return {"phase": "parked"}

    first = tb.day_schedule(day, Live(), "VP1", NOW)["movements"][0]
    assert first["flight_id"] in ("F1", "x" * 60) and first["counterpart"] in ("VP11", "x" * 60)
    assert first["counterpart_name"] in ("VP11역", "x" * 60) and first["gate"] in ("G1", "x" * 60)


def test_the_board_is_capped_and_the_cap_keeps_the_soonest():
    day = [flight(f"F{index}", "VP1", "VP2", NOW + index * 60) for index in range(1, 30)]
    view = tb.board(day, {}, "VP1", NOW, rows=5)
    assert len(view["departures"]) == 5
    assert [row["flight_id"] for row in view["departures"]] == ["F1", "F2", "F3", "F4", "F5"]
