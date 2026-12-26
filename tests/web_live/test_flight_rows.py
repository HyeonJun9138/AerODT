"""A flight that C++ holds (the engine's list) reads and writes like the dict it is everywhere else."""
from copy import copy, deepcopy
import json
import sys
import threading
import time

import pytest

from models import aam_fleet, flight_schedule

DAY = "\n".join((
    "flight_plan_id,aircraft_id,seat_capacity,passenger_count,origin_vertiport_id,destination_vertiport_id,"
    "departure_stand_id,departure_fato_id,arrival_stand_id,arrival_fato_id,off_block_time,lift_off_time,touchdown_time,in_block_time,"
    "flight_status,route_path,required_departure_soc_pct,operator_note",
    'F1,A1,4,3,VP001,VP002,G1,F1,G2,F2,06:30,06:34:57,06:48:17,06:53:01,ready,"[""VP001:F1"",""N7"",""VP002:F2""]",,charter',
    "F2,A1,4,0,VP002,VP001,G2,F2,G1,F1,07:30,,07:48,07:53,ready,,61.5,",
    "F3,A2,6,6,VP002,VP001,G3,F2,,,07:40,,,,ready,not a list,,"))


def flights():
    return flight_schedule.read_schedule(DAY)["flights"]


def test_a_flight_has_the_members_of_the_dict_in_their_order():
    for flight in flights():
        row = flight_schedule.FlightRow(flight)
        assert row == flight and list(row) == list(flight)
        assert json.dumps(dict(row), ensure_ascii=False) == json.dumps(flight, ensure_ascii=False)
        assert dict(row, status="held")["status"] == "held" and row["status"] == flight["status"]
    first, second, third = (flight_schedule.FlightRow(flight) for flight in flights())
    assert first["route_path"] == ["VP001:F1", "N7", "VP002:F2"] and first["extra"] == {"operator_note": "charter"}
    assert "required_departure_soc_pct" not in first and second["required_departure_soc_pct"] == 61.5
    assert third["touchdown_s"] is None and third["route_path"] == [] and "route_path" in third["route_error"]


def test_what_the_program_writes_into_a_flight_reaches_the_record():
    row = flight_schedule.FlightRow(flights()[0])
    names = list(row)
    row["touchdown_s"], row["in_block_s"], row["lift_off_s"] = 25200.0, 25200.25, None
    assert (row["touchdown_s"], row["in_block_s"], row["lift_off_s"]) == (25200, 25200.25, None)
    assert type(row["touchdown_s"]) is int  # whole seconds stay whole numbers, also on the page
    way = {"route_id": "taxi-1", "rank": 1, "nodes": ["G1", "F1"], "points": [(37.5, 127.0), (37.5001, 127.0)],
           "distance_m": 11.1}
    row.update(ferry=True, provisional_waypoints=["N7"], _departure_ground_route=way, mine={"a": [1, None]})
    assert list(row) == [*names, "ferry", "provisional_waypoints", "_departure_ground_route", "mine"]
    assert row["_departure_ground_route"] == way and row["mine"] == {"a": [1, None]}
    # A path and a way are the same object at every look, also from a copy, as they are in a dict and in dict(row, x=1).
    assert row["route_path"] is copy(row)["route_path"] and row["_departure_ground_route"] is row["_departure_ground_route"]
    copied = deepcopy(row)
    row["ferry"] = False
    assert row.pop("mine") == {"a": [1, None]} and row.pop("_departure_ground_route") == way
    assert list(row) == [*names, "provisional_waypoints"] and copied["ferry"] is True and "mine" in copied
    with pytest.raises(KeyError):
        row["mine"]


def seen_inside(work, seconds):
    """Whether this thread gets on while another one is inside `work`, which it repeats until that is seen or the time is over.
    Nobody is interrupted: who has the lock of Python keeps it until it gives it away."""
    inside, over = threading.Event(), threading.Event()

    def repeat():
        while not over.is_set():
            inside.set()
            work()
            inside.clear()
            time.sleep(0)

    worker, before, seen = threading.Thread(target=repeat), sys.getswitchinterval(), False
    sys.setswitchinterval(1000.)
    try:
        worker.start()
        end = time.monotonic() + seconds
        while not seen and time.monotonic() < end:
            time.sleep(0)
            seen = inside.is_set()
    finally:
        over.set()
        worker.join()
        sys.setswitchinterval(before)
    return seen


def test_a_long_day_is_read_without_the_lock_of_python():
    head, first, *_ = DAY.split("\n")
    day = "\n".join((head + ",aircraft_asset_id", *(
        first.replace("F1,A1", f"F{index},A{index}", 1) + ",kp2a" for index in range(4000))))
    aam_fleet.fleet_catalog()  # reads files when it is asked first
    found = flight_schedule.read_schedule(day)
    assert len(found["flights"]) == 4000 and found["flights"][-1]["asset_id"] == "kp2a"
    assert seen_inside(lambda: flight_schedule.read_schedule(day), 60.)
    assert not seen_inside(lambda: json.dumps(found), 1.)  # json keeps the lock
