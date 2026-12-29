"""동시 접속 비행 (2026-12-17): the room hands out gates near the others, a flight starts from its gate, and the room
socket passes on only where each aircraft is."""

from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from communication.web.domains.uam.vehicle_vdt_routes import create_vehicle_vdt_router
from solutions.aam.aircraft_analysis.vehicle_twin.flights import TwinFlights
from solutions.aam.aircraft_analysis.vehicle_twin.manual_gate import Stand, gate_choices, gate_preview
from solutions.aam.aircraft_analysis.vehicle_twin.together import TogetherRoom, clean_nickname, clean_pose, room_for

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def flights(tmp_path_factory):
    return TwinFlights(ROOT, tmp_path_factory.mktemp("together"))


@pytest.fixture
def room(flights):
    return TogetherRoom(flights.catalog["site"])


def pose(**changes):
    return dict(dict(t=1000., north_m=1., east_m=2., altitude_m=0., body_m=.4, heading_deg=90., pitch_deg=0.,
                     roll_deg=0., grounded=True, stage="gate", tilt=[90., 90.], rpm=[0., 0.], surfaces=[4., -2., 2.]), **changes)


def test_the_first_pilot_has_the_free_flights_gate_and_the_next_ones_the_gates_beside_the_taken(flights, room):
    site = flights.catalog["site"]
    free = site["manual_gate"]
    first, preview = room.join("현준", "kp2a_v04", "skid")
    assert (first.vertiport, first.gate) == (free["vertiport"], free["gate"])
    assert preview["north_m"] == pytest.approx(free["north_m"]) and preview["heading_deg"] == pytest.approx(free["heading_deg"])
    deck = next(d for d in room.decks if d["id"] == first.vertiport)
    spot = {row["gate"]: (row["north_m"], row["east_m"]) for row in deck["gates"]}
    seats = [first] + [room.join("", "kp2a_v04", None)[0] for _ in range(room.capacity - 1)]
    assert len({(s.vertiport, s.gate) for s in seats}) == room.capacity == sum(len(gate_choices(p))
                                                                              for p in site["vertiports"] if p.get("record"))
    # every gate of the first deck before any of the next; each new one the nearest to one already taken there
    on_first = [s for s in seats if s.vertiport == first.vertiport]
    assert seats[:len(on_first)] == on_first
    for i in range(1, len(on_first)):
        taken = [spot[s.gate] for s in on_first[:i]]
        gap = lambda gate: min(((spot[gate][0] - n) ** 2 + (spot[gate][1] - e) ** 2) ** .5 for n, e in taken)
        free_then = [g for g in spot if g not in {s.gate for s in on_first[:i]}]
        assert gap(on_first[i].gate) <= min(gap(g) for g in free_then) + .1
    assert [s.nickname for s in seats[1:3]] == ["조종사 2", "조종사 3"]
    with pytest.raises(ValueError, match="빈 게이트가 없습니다"):
        room.join("x", "kp2a_v04", None)
    # a seat let go is handed out again, with its number
    room.leave(seats[4].id)
    again, _ = room.join("다시", "kp2a_v04", None)
    assert (again.vertiport, again.gate, again.number) == (seats[4].vertiport, seats[4].gate, seats[4].number)


def test_names_and_poses_carry_nothing_but_the_pilot_and_the_aircraft():
    assert clean_nickname("  새\t 조종사\n") == "새 조종사"
    assert clean_nickname("a" * 40) == "a" * 20
    assert clean_nickname(None) == ""
    sent = clean_pose(dict(pose(), look="sunset", quality="high", camera={"view": "chase"},
                           carrier=dict(equipment="VP002-K02", phase="approach", north_m=3, east_m=4, heading_deg=10,
                                        lift_m=0, grip=0, travel_m=1, reverse=False, extra=1)))
    assert set(sent) == {"t", "north_m", "east_m", "altitude_m", "body_m", "heading_deg", "pitch_deg", "roll_deg",
                         "grounded", "stage", "phase", "tilt", "rpm", "surfaces", "thrust", "hands", "carrier"}
    assert "extra" not in sent["carrier"]
    # the switches set by hand, who is aboard and how far the stage is; a page that sends none of it is drawn without
    sent = clean_pose(pose(lamps=[1, False, None, True], thrust=[5000, "x"], phase="landing",
                           service=dict(on_board=2, passengers=1e9, elapsed_s=3, vertiport="VP002", gate="G5", charger=7, plugged=1, extra=1)))
    assert sent["lamps"] == [True, False, None, True] and sent["thrust"] == [5000.] and sent["phase"] == "landing"
    assert sent["service"] == dict(on_board=2, passengers=18, elapsed_s=3., vertiport="VP002", gate="G5", charger=None)
    assert clean_pose(pose(service=dict(elapsed_s=0, plugged=False)))["service"]["plugged"] is False
    odd = clean_pose(pose(lamps=[1], service=dict(on_board=1, elapsed_s=float("inf")), phase="x" * 40, stage=5))
    assert "lamps" not in odd and "service" not in odd and odd["phase"] is None and odd["stage"] is None
    with pytest.raises(ValueError):
        clean_pose(dict(pose(), north_m=float("nan")))
    with pytest.raises(ValueError):
        clean_pose({key: value for key, value in pose().items() if key != "body_m"})


def test_each_pilot_hears_the_others_once_per_move_and_a_seat_becomes_its_gate(room):
    a, _ = room.join("A", "kp2a_v04", "skid")
    b, _ = room.join("B", "kp2a_v04", "wheels")
    assert room.peers(a.id)["peers"][0]["pose"] is None
    room.pose(b.id, pose())
    seen = room.peers(a.id)
    assert seen["count"] == 2 and seen["peers"][0]["nickname"] == "B" and seen["peers"][0]["pose"]["body_m"] == .4
    assert room.peers(a.id)["peers"][0]["pose"] is None
    assert room.place(dict(passengers=0, exterior="skid", seat=a.ticket)) == dict(passengers=0, exterior="skid",
                                                                                 vertiport=a.vertiport, gate=a.gate)
    assert room.place(dict(passengers=1, exterior="wheels")) == dict(passengers=1, exterior="wheels")
    room.leave(a.id)
    with pytest.raises(ValueError, match="동시 접속이 끊겼습니다"):
        room.place(dict(seat=a.ticket))
    assert room.peers(b.id)["peers"] == []


def test_the_others_are_told_once_how_the_passengers_of_a_boarding_walk(flights, room):
    a, _ = room.join("A", "kp2a_v04", "skid")
    b, preview = room.join("B", "kp2a_v04", "skid")
    at = dict(north_m=preview["north_m"], east_m=preview["east_m"], heading_deg=preview["heading_deg"])
    people = dict(on_board=0, passengers=2, elapsed_s=0., vertiport=b.vertiport, gate=b.gate, charger=None)
    room.pose(b.id, pose(**at, service=people))
    walk = room.peers(a.id)["peers"][0]["walk"]
    room.pose(b.id, pose(**at, stage="boarding", service=people))
    assert "walk" not in room.peers(a.id)["peers"][0]
    # the pilot's own flight walks them the same way
    flight = flights.open(dict(model="kp2a_v04", ground_service=room.place(dict(passengers=2, exterior="skid", seat=b.ticket))))
    try:
        assert walk == dict(stage="boarding", vertiport=b.vertiport, schedule=flight.walks[b.vertiport]["boarding"])
    finally:
        flight.close()
    room.pose(b.id, pose(**at, stage="boarding", service=dict(people, elapsed_s=1.)))
    assert "walk" not in room.peers(a.id)["peers"][0]
    # somebody who comes in while they are walking sees them too; a gate or a crowd that is not there walks nobody
    c, _ = room.join("C", "kp2a_v04", None)
    assert [row.get("walk") for row in room.peers(c.id)["peers"]] == [None, walk]
    room.pose(b.id, pose(**at, stage="boarded", service=people))
    assert "walk" not in room.peers(a.id)["peers"][0]
    for wrong in (dict(gate="G99"), dict(vertiport="VP999"), dict(passengers=9), dict(passengers=0)):
        room.pose(b.id, pose(**at, stage="boarded", service=people))
        room.pose(b.id, pose(**at, stage="alighting", service=dict(people, **wrong)))
        assert "walk" not in room.peers(a.id)["peers"][0]


def test_every_workspace_of_the_server_meets_in_one_room(flights, tmp_path):
    other = TwinFlights(ROOT, tmp_path)
    assert flights.together is other.together is room_for(flights.catalog["site"])


def test_a_flight_starts_from_its_handed_out_gate_and_calls_its_carrier_there(flights, room):
    room.join("first", "kp2a_v04", "skid")
    seat, preview = room.join("second", "kp2a_v04", "skid")
    assert seat.gate != flights.catalog["site"]["manual_gate"]["gate"]
    service = room.place(dict(passengers=0, exterior="skid", seat=seat.ticket))
    flight = flights.open(dict(model="kp2a_v04", ground_service=service))
    try:
        start = flight.snapshot()
        for key in ("north_m", "east_m", "heading_deg"):
            assert start[key] == pytest.approx(preview[key])
        assert (start["ground_service"]["vertiport"], start["ground_service"]["gate"]) == (seat.vertiport, seat.gate)
        home = next(p for p in flight.ports if p.port["id"] == seat.vertiport)
        assert home.gate == seat.gate and flight.stand is home
        flight.action("ground", "call_carrier")
        assert flight.snapshot()["ground_service"]["stage"] == "carrier"
    finally:
        flight.close()


def test_a_gate_given_leaves_for_its_own_nearest_take_off_pad_and_a_wrong_one_is_refused(flights):
    site = flights.catalog["site"]
    port = next(p for p in site["vertiports"] if p.get("role") == "origin")
    for gate, metres in gate_choices(port):
        stand = Stand(port, site["origin"], gate)
        assert stand.gate == gate and stand.route["distance_m"] == pytest.approx(metres, abs=.06)
        assert stand.pad["role"] == "takeoff"
    with pytest.raises(ValueError, match="출발 게이트"):
        Stand(port, site["origin"], "G99")
    assert gate_preview(site) == site["manual_gate"]


def test_the_room_socket_seats_relays_and_frees(flights):
    room = TogetherRoom(flights.catalog["site"])

    class Holder:
        together = room
        look = staticmethod(flights.look)

    app = FastAPI()
    app.include_router(create_vehicle_vdt_router(lambda: flights.catalog, None, None, None, together=Holder))
    client = TestClient(app)
    path = "/api/v1/uam/vehicle-twin/vdt/together"
    assert client.get(path).json()["count"] == 0
    with client.websocket_connect(path) as a, client.websocket_connect(path) as b:
        a.send_json(dict(type="join", nickname="현준", model="kp2a_v04", exterior="skid"))
        seat_a = a.receive_json()
        assert seat_a["type"] == "seat" and seat_a["seat"]["ticket"] and seat_a["preview"]["gate"] == seat_a["seat"]["gate"]
        b.send_json(dict(type="join", nickname="민수", model="kp2a_v04", exterior="wheels"))
        seat_b = b.receive_json()
        assert seat_b["count"] == 2 and seat_b["seat"]["gate"] != seat_a["seat"]["gate"]
        assert client.get(path).json()["count"] == 2
        a.send_json(dict(type="pose", pose=pose(north_m=17.5)))
        for _ in range(40):
            packet = b.receive_json()
            if packet["type"] == "peers" and packet["peers"] and packet["peers"][0]["pose"]:
                break
        assert packet["peers"][0]["nickname"] == "현준" and packet["peers"][0]["pose"]["north_m"] == 17.5
        assert packet["peers"][0]["exterior"] == "skid"
        # Another exterior chosen at the gate reaches the others; one that does not exist changes nothing.
        a.send_json(dict(type="look", model="kp2a_v04", exterior="wheels"))
        a.send_json(dict(type="look", model="kp2a_v04", exterior="floats"))
        for _ in range(40):
            packet = b.receive_json()
            if packet["type"] == "peers" and packet["peers"] and packet["peers"][0]["exterior"] == "wheels":
                break
        assert packet["peers"][0]["exterior"] == "wheels" and room.summary()["pilots"][0]["exterior"] == "wheels"
        a.send_json(dict(type="leave"))
    assert client.get(path).json()["count"] == 0
    with client.websocket_connect(path) as c:
        c.send_json(dict(type="join", nickname="x", model="kp2a_v04", exterior="floats"))
        assert c.receive_json() == dict(type="error", message="기체 외형을 확인하세요.")
