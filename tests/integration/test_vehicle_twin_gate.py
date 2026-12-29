"""Manual gate actions exercise the actual VehicleTwin model without opening a live flight."""

from math import hypot
from pathlib import Path

import pytest

from models.ground_motion import turn_delta
from models.passenger_boarding import door_spec
from models.vdt_kp2 import PACKAGE
from engine.runtime.vdt_deck import DeckFrame
from engine.simulation.skid_transport import CLEAR_M, MANUAL_SPEEDS
from solutions.aam.aircraft_analysis.vehicle_twin.flights import TwinFlights, make_flight, twin_catalog
from solutions.aam.aircraft_analysis.vehicle_twin.wind_field import check_wind


@pytest.fixture(scope="module")
def catalog(tmp_path_factory):
    return twin_catalog(Path(__file__).resolve().parents[2], tmp_path_factory.mktemp("gate"))


def aircraft(catalog, model, passengers, exterior="wheels"):
    profile = next(m for m in catalog["models"] if m["id"] == model)
    return make_flight(catalog["site"], profile, PACKAGE, wind=check_wind(),
                       service=dict(passengers=passengers, exterior=exterior))


def test_manual_setup_matches_the_catalog_and_keeps_the_legacy_origin(tmp_path):
    room = TwinFlights(Path(__file__).resolve().parents[2], tmp_path)
    gate = room.catalog["site"]["manual_gate"]
    request = dict(model="kp2a_v04", wind=dict(speed_mps=3, from_deg=270))
    ground = room.open(dict(request, ground_service=dict(passengers=4, exterior="wheels")))
    try:
        start = ground.snapshot()
        for key in ("north_m", "east_m", "heading_deg"):
            assert start[key] == pytest.approx(gate[key])
        plans = ground.instruments()["gate_walks"]
        assert plans[gate["vertiport"]]["boarding"]["door_side"] == gate["door_side"]
        for stand in ground.ports:
            assert plans[stand.port["id"]]["alighting"]["count"] == 4
            for pad in stand.layout["fatos"]:
                n, e = stand.local(stand.point(pad["center_m"]))
                assert stand.at_pad(dict(north_m=n, east_m=e)) == pad
    finally:
        ground.close()
    legacy = room.open(request)
    try:
        assert "ground_service" not in legacy.snapshot()
        assert legacy.snapshot()["distance_m"] < .1
    finally:
        legacy.close()


def until(flight, stage, seconds=100):
    before = flight.snapshot()
    for _ in range(25 * seconds):
        s = flight.step(.04)
        if before["ground_service"]["stage"] in ("taxi_out", "taxi_in"):
            assert s["grounded"]
            assert hypot(s["north_m"] - before["north_m"], s["east_m"] - before["east_m"]) < .18
            assert abs(turn_delta(before["heading_deg"], s["heading_deg"])) < .55
        if s["ground_service"]["stage"] == stage:
            return s
        before = s
    pytest.fail(f"{stage} timed out at {s['ground_service']}")


def drive_to_target(flight, yaw_ticks=0):
    # A pilot in the test steers to each junction. No time-based tow.
    start = flight.snapshot()
    assert start["ground_service"]["drive"]
    with pytest.raises(ValueError):
        flight.action("ground", "dock")
    for _ in range(30):
        s = flight.step(.04)
        assert s["north_m"] == pytest.approx(start["north_m"])
        assert s["east_m"] == pytest.approx(start["east_m"])
    for _ in range(4000):
        guide = s["ground_service"]["drive"]
        if guide["can_dock"]:
            stop = s["north_m"], s["east_m"]
            heading = s["heading_deg"]
            if yaw_ticks:
                flight.set_input({"right": 1.})
                for _ in range(yaw_ticks):
                    s = flight.step(.04)
                    assert not s["ground_service"]["drive"]["can_dock"]
                    assert (s["north_m"], s["east_m"]) == pytest.approx(stop)
                    carrier = s["ground_service"].get("carrier")
                    if carrier:
                        offset = 180 if carrier["reverse"] else 0
                        assert abs(turn_delta(s["heading_deg"] + offset, carrier["heading_deg"])) < .001
                with pytest.raises(ValueError):
                    flight.action("ground", "dock")
                assert turn_delta(heading, s["heading_deg"]) == pytest.approx(yaw_ticks*.4)
            flight.set_input({})
            s = flight.step(.04)
            for _ in range(15):
                assert flight.step(.04)["heading_deg"] == pytest.approx(s["heading_deg"])
            if flight.skid:
                with pytest.raises(ValueError):
                    flight.action("takeoff")
            flight.action("ground", "dock")
            released = flight.snapshot()
            assert (released["north_m"], released["east_m"], released["heading_deg"]) == pytest.approx((*stop, s["heading_deg"]))
            if "carrier" in released["ground_service"]:
                with pytest.raises(ValueError):
                    flight.action("takeoff")
            return (*stop, s["heading_deg"])
        delta = turn_delta(s["heading_deg"], guide["bearing_deg"])
        reverse = abs(delta) > 90
        error = turn_delta(s["heading_deg"], guide["bearing_deg"] + (180 if reverse else 0))
        drive = min(.7, max(0., (guide["next_m"]-1.)*.23)) if abs(error) < 10 else 0.
        if guide["remaining_m"] <= 1.9:
            drive = error = 0.
        flight.set_input(dict(forward=-drive if reverse else drive, right=error*.35))
        prior = s
        s = flight.step(.04)
        assert s["grounded"] and not s["ground_service"]["drive"]["blocked"]
        assert hypot(s["north_m"]-prior["north_m"], s["east_m"]-prior["east_m"]) <= .161
        assert abs(turn_delta(prior["heading_deg"], s["heading_deg"])) <= .41
    pytest.fail(str(guide))


def test_deck_steers_brakes_reverses_and_rejects_release_during_turns():
    frame = DeckFrame((0., 0., 90.), (1., 1.))
    frame.drive([(0., 0.), (20., 0.)], 90., 2.5)
    frame.advance(4., 1., 0.)
    assert frame.blocked and frame.speed == 0. and 2.9 < frame.stand[1] <= 3.
    frame.advance(1., -1., 0.)
    assert not frame.blocked and frame.speed < 0. and frame.stand[1] < 2.6
    frame.advance(1., 0., -1.)
    assert frame.speed == 0. and frame.stand[2] == pytest.approx(80.)
    frame.drive([(0., 0.), (1., 0.)], 0., 2.5)
    frame.advance(.04, 0., 1.)
    with pytest.raises(ValueError):
        frame.park()
    frame.advance(.04, 0., 0.)
    assert frame.guidance()["can_dock"]


def test_stopped_wheels_take_off_directly_inside_the_drawn_tlof(catalog):
    flight = aircraft(catalog, "kp2a_v04", 0)
    try:
        flight.action("ground", "taxi_out")
        frame = flight.frame
        n, e = frame.line[-1]
        radius = flight.stand.pad["tlof_radius_m"]
        frame.stand = n + radius + .01, e, 113.
        with pytest.raises(ValueError):
            flight.action("takeoff")
        assert not flight.snapshot()["ground_service"]["drive"]["can_dock"]
        frame.stand = n + 4.5, e, 113.
        guide = flight.snapshot()["ground_service"]["drive"]
        assert guide["can_dock"]
        assert guide["dock_radius_m"] == radius
        for axes in ({"forward": 1.}, {"right": 1.}):
            flight.set_input(axes)
            assert not flight.snapshot()["ground_service"]["drive"]["can_dock"]
            with pytest.raises(ValueError):
                flight.action("takeoff")
            flight.clear_input()
        frame.speed = .3
        with pytest.raises(ValueError):
            flight.action("takeoff")
        frame.speed = 0.
        flight.action("pause")
        with pytest.raises(ValueError):
            flight.action("takeoff")
        flight.action("pause")
        assert frame.motion == "drive" and flight.stage == "taxi_out"
        before = frame.stand
        flight.action("takeoff")
        lifted = flight.step(.04)
        assert lifted["ground_service"]["stage"] == "air"
        assert frame.motion is None and frame.stand is None
        assert (lifted["north_m"], lifted["east_m"], lifted["heading_deg"]) == pytest.approx(before, abs=.1)
        for _ in range(250):
            state = flight.step(.04)
        assert not state["grounded"] and state["altitude_m"] > 1.
    finally:
        flight.close()


def test_dock_radius_follows_small_pad_and_arrival_still_requires_parking(catalog):
    flight = aircraft(catalog, "kp2c_v21", 0)
    try:
        flight.stand.pad = dict(flight.stand.pad, tlof_radius_m=4.98)
        flight.action("ground", "taxi_out")
        frame = flight.frame
        n, e = frame.line[-1]
        frame.stand = n, e + 5., 90.
        assert not flight.snapshot()["ground_service"]["drive"]["can_dock"]
        frame.stand = n, e + 4.9, 90.
        assert flight.snapshot()["ground_service"]["drive"]["can_dock"]
        flight.action("ground", "dock")
        flight.action("ground", "taxi_in")
        n, e = frame.line[-1]
        frame.stand = n, e + 3.5, 90.
        assert flight.snapshot()["ground_service"]["drive"]["can_dock"]
        with pytest.raises(ValueError):
            flight.action("takeoff")
        flight.action("ground", "dock")
        assert flight.stage == "service"
    finally:
        flight.close()


def test_gate_to_gate_with_people_and_pack_charge(catalog):
    flight = aircraft(catalog, "kp2a_v04", 2)
    try:
        initial = flight.snapshot()
        gate = catalog["site"]["manual_gate"]
        assert initial["distance_m"] == pytest.approx(gate["distance_m"]) and initial["distance_m"] > 10
        assert initial["ground_service"]["gate"] == gate["gate"]
        assert initial["ground_service"]["on_board"] == 0
        assert flight.instruments()["gate_walks"][gate["vertiport"]]["boarding"]["count"] == 2
        for bad in ["taxi_out", "alight", "charge"]:
            with pytest.raises(ValueError):
                flight.action("ground", bad)
        flight.action("ground", "board")
        with pytest.raises(ValueError):
            flight.action("takeoff")
        flight.action("pause")
        assert flight.step(.04)["time_s"] == initial["time_s"]
        flight.action("pause")
        assert until(flight, "boarded")["ground_service"]["on_board"] == 2
        flight.action("ground", "taxi_out")
        with pytest.raises(ValueError):
            flight.action("takeoff")
        stop = drive_to_target(flight, yaw_ticks=225)
        pad = until(flight, "departure")
        assert (pad["north_m"], pad["east_m"], pad["heading_deg"]) == pytest.approx(stop)
        assert pad["distance_m"] <= 2.
        flight.action("takeoff")
        lift = flight.step(.04)
        assert abs(turn_delta(pad["heading_deg"], lift["heading_deg"])) < .5
        assert abs(lift["distance_m"]-pad["distance_m"]) < .05
        with pytest.raises(ValueError):
            flight.action("ground", "taxi_in")
        for _ in range(25 * 21):
            s = flight.step(.04)
        assert not s["grounded"] and s["phase"] == "flying"
        flight.action("return")
        until(flight, "arrival")
        flight.action("ground", "taxi_in")
        stop = drive_to_target(flight)
        arrived = until(flight, "unload")
        assert (arrived["north_m"], arrived["east_m"], arrived["heading_deg"]) == pytest.approx(stop)
        assert abs(arrived["distance_m"]-initial["distance_m"]) <= 2.
        with pytest.raises(ValueError):
            flight.action("ground", "charge")
        flight.action("ground", "alight")
        walk = flight.step(.04)["ground_service"]["walk"]
        assert walk["path"] == flight.stand.walk(2, door_spec("kp2a"), True, stop)["path"]
        assert "walk" not in flight.step(.04)["ground_service"]
        parked = until(flight, "service")
        assert parked["ground_service"]["on_board"] == 0
        flight.action("ground", "charge")
        for _ in range(250):
            charged = flight.step(.04)
        assert charged["battery_pct"] <= parked["battery_pct"]  # the cable is still on its way (connect_delay_s, 30 s)
        for _ in range(750):
            charged = flight.step(.04)
        assert charged["ground_service"]["plugged"] and charged["battery_pct"] > parked["battery_pct"]
        assert charged["battery_pct"] == pytest.approx(charged["vdt"]["battery"]["soc_pct"], abs=.01)
        with pytest.raises(ValueError):
            flight.action("ground", "next")
        flight.action("ground", "disconnect")
        flight.action("ground", "next")
        assert flight.snapshot()["ground_service"]["stage"] == "gate"
    finally:
        flight.close()


def test_skid_passengers_board_after_locking_before_lifting(catalog):
    flight = aircraft(catalog, "kp2a_v04", 2, "skid")
    try:
        with pytest.raises(ValueError):
            flight.action("ground", "board")
        flight.action("ground", "call_carrier")
        for _ in range(2200):
            p = flight.step(.04)["ground_service"]["carrier"]
            if p["phase"] == "secured":
                break
        assert p["grip"] == 1 and p["lift_m"] == 0
        with pytest.raises(ValueError):
            flight.action("ground", "taxi_out")
        flight.action("ground", "board")
        for _ in range(1800):
            g = flight.step(.04)["ground_service"]
            if g["carrier"]["phase"] == "lift":
                break
            assert g["carrier"]["lift_m"] == 0
        assert g["carrier"]["phase"] == "lift" and g["on_board"] == 2
    finally:
        flight.close()


def test_skid_calls_before_each_transfer_and_never_lifts_under_rotor_power(catalog):
    flight = aircraft(catalog, "kp2a_v04", 0, "skid")
    try:
        bays = {b["equipment"]: b for b in flight.instruments()["gate_carriers"]}
        assert len(bays) == sum(len(homes) for homes in flight.bays.values())

        def position(state):
            pose = state["ground_service"]["carrier"]
            return state["north_m"] + pose["north_m"], state["east_m"] + pose["east_m"]

        for action, goal in (("taxi_out", "departure"), ("taxi_in", "service")):
            with pytest.raises(ValueError):
                flight.action("ground", action)
            flight.action("ground", "call_carrier")
            with pytest.raises(ValueError):
                flight.action("ground", action)
            flight.action("pause")
            parked = flight.snapshot()["ground_service"]["carrier"]
            assert parked == flight.step(.04)["ground_service"]["carrier"]
            flight.action("pause")
            bay = bays[parked["equipment"]]
            home = bay["north_m"], bay["east_m"]
            assert position(flight.snapshot()) == pytest.approx(home)
            last = home
            for _ in range(2500):
                state = flight.step(.04)
                p = state["ground_service"]["carrier"]
                now = position(state)
                assert hypot(now[0]-last[0], now[1]-last[1]) <= MANUAL_SPEEDS.empty_mps * .04 + 1e-6
                last = now
                if p["phase"] == "loaded":
                    break
            assert p["lift_m"] == .18 and p["grip"] == 1.
            with pytest.raises(ValueError):
                flight.action("takeoff")
            flight.action("ground", action)
            assert flight.frame.limit == 3.25
            stop = drive_to_target(flight, yaw_ticks=120)
            until(flight, "carrier")
            with pytest.raises(ValueError):
                flight.action("takeoff")
            last = position(flight.snapshot())
            unlocked = False
            for _ in range(2500):
                state = flight.step(.04)
                assert (state["north_m"], state["east_m"], state["heading_deg"]) == pytest.approx(stop)
                now = position(state)
                assert hypot(now[0]-last[0], now[1]-last[1]) <= MANUAL_SPEEDS.empty_mps * .04 + 1e-6
                last = now
                g = state["ground_service"]
                if g["stage"] == goal and not unlocked:
                    assert g["carrier"]["phase"] == "clear"
                    assert 6. <= flight.carrier.elapsed + 1e-9 < 6.041
                    assert hypot(now[0]-stop[0], now[1]-stop[1]) >= CLEAR_M - .01
                    if not flight.carrier.inbound:
                        with pytest.raises(ValueError, match="복귀"):
                            flight.action("ground", "call_carrier")
                    flight.action("pause")
                    assert flight.step(.04)["ground_service"]["carrier"] == g["carrier"]
                    flight.action("pause")
                    unlocked = True
                if g["carrier"]["phase"] == "parked":
                    break
            assert unlocked and g["stage"] == goal
            p = g["carrier"]
            assert p["phase"] == "parked" and p["lift_m"] == 0
            assert p["equipment"] == bay["equipment"] and last == pytest.approx(home)
    finally:
        flight.close()


@pytest.mark.parametrize("engine", ["python", "vdt_dynamic"])
def test_departure_preserves_pilot_heading_velocity_axes_and_weather(catalog, engine):
    model = next(m for m in catalog["models"] if m["id"] == "kp2a_v04")
    flight = make_flight(catalog["site"], model, PACKAGE, powertrain=engine,
                         wind=check_wind(dict(speed_mps=3, from_deg=270)), service=dict(passengers=0))
    try:
        flight.action("ground", "taxi_out")
        # Place the test on the final metre and make the pilot turn through north.
        frame = flight.frame
        n, e = frame.line[-1]
        frame.stand = n-.4, e+.7, 358.
        flight.set_input(dict(yaw=1.))
        for _ in range(15):
            s = flight.step(.04)
        assert s["heading_deg"] == pytest.approx(4.)
        flight.clear_input()
        parked = flight.step(.04)
        flight.action("ground", "dock")
        flight.action("takeoff")
        s = flight.step(.04)
        assert abs(turn_delta(s["heading_deg"], 4.)) < .5
        assert abs(turn_delta(s["vdt"]["control"]["heading_ref_deg"], 4.)) < .5
        assert abs(turn_delta(s["vdt"]["wind"]["from_deg"], 270.)) < .1
        for key in ("latitude_deg", "longitude_deg"):
            assert abs(s["sensors"]["gps"][key]-parked["sensors"]["gps"][key]) < 1e-6
        flight.action("wind", dict(speed_mps=2, from_deg=45, profile="steady"))
        for _ in range(5):
            s = flight.step(.04)
        assert abs(turn_delta(s["vdt"]["wind"]["from_deg"], 45.)) < .1
        assert frame.to_site(*frame.to_native(1., -3., 2., .7)) == pytest.approx((1., -3., 2., .7))
    finally:
        flight.close()


def test_uncrewed_gate_and_off_pad_landing(catalog):
    with pytest.raises(ValueError):
        aircraft(catalog, "kp2c_v21", 1)
    flight = aircraft(catalog, "kp2c_v21", 0)
    try:
        assert not flight.instruments()["gate_walks"]
        with pytest.raises(ValueError):
            flight.action("ground", "board")
        flight.action("ground", "taxi_out")
        drive_to_target(flight)
        until(flight, "departure")
        flight.action("takeoff")
        # A landing away from either deck does not teleport the aircraft onto a taxiway.
        flight.frame.offset = (500., 500.)
        for _ in range(25 * 14):
            flight.step(.04)
        flight.action("land")
        assert until(flight, "away")["distance_m"] > 500
        with pytest.raises(ValueError):
            flight.action("ground", "taxi_in")
        flight.action("takeoff")
    finally:
        flight.close()


def test_drone_practice_skid_transfer_and_release_without_vehicle_setup():
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models
    from solutions.aam.flight_simulation.mission.manual_gate import PracticeGateFlight
    from solutions.aam.flight_simulation.mission.vertiport_sites import practice_site, practice_ports
    root = Path(__file__).resolve().parents[2]
    ports = practice_ports([root / "data/simulation/examples/seoul_uam/vertiports.json"])
    site = practice_site(ports, "vertiport_vp002")
    profile = next(m for m in practice_models(root) if m["id"] == "kp2a")
    native = AamPractice("kp2a", heading_deg=site["heading_deg"], root=root)
    flight = PracticeGateFlight(native, site, profile, dict(id="free"), service=dict(passengers=2, exterior="skid"))
    try:
        with pytest.raises(ValueError):
            flight.action("takeoff")
        flight.action("ground", "call_carrier")
        for command, phase in (("board", "secured"), ("taxi_out", "loaded")):
            for _ in range(2500):
                if flight.step(.04)["ground_service"]["carrier"]["phase"] == phase:
                    break
            flight.action("ground", command)
        assert flight.snapshot()["ground_service"]["on_board"] == 2
        n, e, yaw = drive_to_target(flight, yaw_ticks=20)
        for _ in range(150):
            state = flight.step(.04)
            if state["ground_service"]["carrier"]["phase"] == "clear":
                break
        assert state["ground_service"]["duration_s"] == 6.
        for _ in range(149):
            state = flight.step(.04)
        with pytest.raises(ValueError):
            flight.action("takeoff")
        ready = until(flight, "departure", 1)
        assert ready["ground_service"]["carrier"]["phase"] == "clear"
        flight.action("takeoff")
        first = flight.step(.04)
        assert hypot(first["north_m"] - n, first["east_m"] - e) < .1
        assert abs(turn_delta(yaw, first["heading_deg"])) < .5
        assert until(flight, "air")["ground_service"]["on_board"] == 2
        for _ in range(200):
            state = flight.step(.04)
        assert not state["grounded"] and state["altitude_m"] > 1.
        pose = state["ground_service"]["carrier"]
        assert pose["phase"] == "clear" and pose["travel_m"] < ready["ground_service"]["carrier"]["travel_m"]
        assert (state["north_m"] + pose["north_m"], state["east_m"] + pose["east_m"]) == pytest.approx(
            flight.carrier.run.at(flight.carrier.elapsed)[0])
        for _ in range(2500):
            if "carrier" not in flight.step(.04)["ground_service"]:
                break
        assert flight.carrier.phase == "parked" and flight.stage == "air"
    finally:
        flight.close()
