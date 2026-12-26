"""The aerodynamic model of an own design: the table shows what flies, and AVL's values stand where they belong.

What is expected here comes from textbooks (Helmbold's lift slope, the turn between stability and body axes, Munk's table of
ellipsoids) and from differences of the loads that fly, never from the code under test.
"""
import importlib.util
import math
from pathlib import Path
import sys
import threading
from types import SimpleNamespace

import numpy as np
import pytest

from engine.simulation.electric_loads import aero_loads
from foundation.native import load
from models.packages.electric_lab.design import presets, report
from solutions.aam.aircraft_analysis import hangar, trials
from solutions.aam.flight_simulation.mission.flight import DroneFlight

ROOT = Path(__file__).resolve().parents[2]
WINGED = {row["id"]: row["design"] for row in presets() if row["design"]["area_m2"]}
KP2A = WINGED["kp2a"]
RHO = 1.225
model_of = load("aerodynamics").model
# AVL's own answer for the KP-2A of the laboratory at 55.6 m/s, rounded.
FOUND = dict(Alpha=3.77, CLtot=.6206, elevator=1.15, CLa=4.825, e=.988, Cma=-.3079, CYb=-.391, Clb=-.0881, Cnb=.0485, Clp=-.4124,
             Cnp=-.0253, Cmq=-7.325, Clr=.1608, Cnr=-.1121, Cld_aileron=.0047, Cmd_elevator=-.0215, Cnd_rudder=-.00086)


def table(design, block="derivatives", side="formula"):
    return {row["key"]: row[side] for row in model_of(design, RHO)[block]}


def test_formulas_worked_out_by_hand():
    d, seen = KP2A, table(KP2A)
    aspect = d["span_m"]**2/d["area_m2"]
    chord = d["area_m2"]/d["span_m"]
    # Helmbold's lift slope of a straight wing, with the sweep in the aspect ratio.
    slope = 2*math.pi*aspect/(2+math.sqrt(4+(aspect/math.cos(math.radians(d["sweep_deg"])))**2))
    g = report(d)["geometry"]
    ahead = g["arm_m"]/chord            # of the wing before the centre of gravity, in chords
    behind = .44*d["tail_ratio"]*g["tail_arm_m"]/chord
    assert seen["CLa"] == pytest.approx(slope, rel=1e-12)
    assert seen["margin"] == pytest.approx(behind-ahead-.042, rel=1e-12)
    assert seen["Cma"] == pytest.approx(-slope*(behind-ahead-.042), rel=1e-12)
    assert seen["k"] == pytest.approx(1/(math.pi*.81*aspect), rel=1e-12)
    assert seen["CL0"] == pytest.approx(slope*math.radians(d["incidence_deg"]+1.6), rel=1e-12)
    assert (seen["CYb"], seen["Clp"], seen["Cmq"], seen["Clr"], seen["Cnp"]) == (-.30, -.26, -3.7, 0, 0)
    assert seen["Cnb"] == pytest.approx(.54*d["fin_ratio"]) and seen["Cnr"] == pytest.approx(-1.1*d["fin_ratio"])


@pytest.mark.parametrize("found", [None, FOUND], ids=["formula", "avl"])
@pytest.mark.parametrize("name", WINGED)
def test_the_table_is_what_flies(name, found):
    """Every derivative again, from the loads of the flight a little beside a level one."""
    d = dict(WINGED[name], aerodynamics=found) if found else WINGED[name]
    r = report(d, RHO)
    seen = table(d, side="avl" if found else "formula")
    speed, small = 52., 1e-4
    area, span, chord = d["area_m2"], d["span_m"], d["area_m2"]/d["span_m"]
    force_n = .5*RHO*speed**2*area

    def loads(v=0., w=0., p=0., q=0., r_=0.):
        force, moment, lift, drag, _ = aero_loads(d, r, (speed, v, w), (p, q, r_), 0.)
        return np.array([force[1]/force_n, moment[0]/force_n/span, moment[1]/force_n/chord, moment[2]/force_n/span,
                         lift/force_n])

    def slope(key, angle):
        plus, minus = loads(**{key: small}), loads(**{key: -small})
        return (plus-minus)/(2*small*angle)

    side, pitch = slope("v", 1/speed), slope("w", 1/speed)
    assert side[[0, 1, 3]] == pytest.approx([seen["CYb"], seen["Clb"], seen["Cnb"]], rel=1e-5, abs=1e-9)
    assert pitch[[2, 4]] == pytest.approx([seen["Cma"], seen["CLa"]], rel=1e-5)
    roll, nod, turn = (slope(k, length/(2*speed)) for k, length in (("p", span), ("q", chord), ("r_", span)))
    assert roll[[1, 3]] == pytest.approx([seen["Clp"], seen["Cnp"]], rel=1e-6, abs=1e-9)
    assert nod[2] == pytest.approx(seen["Cmq"], rel=1e-6)
    assert turn[[1, 3]] == pytest.approx([seen["Clr"], seen["Cnr"]], rel=1e-6, abs=1e-9)
    assert loads()[2] == pytest.approx(seen["Cm0"], rel=1e-9) and loads()[4] == pytest.approx(seen["CL0"], rel=1e-9)


def test_stability_axes_become_body_axes():
    """AVL's moments about axes along the flight, turned into the aircraft by turning vectors, not by formulas."""
    d = dict(KP2A, aerodynamics=FOUND)
    seen = table(d, side="avl")
    a = math.radians(FOUND["Alpha"])
    # Forward, right, down of the stability axes in body axes: the flight comes from below the nose by the angle of attack.
    turn = np.array([[math.cos(a), 0, -math.sin(a)], [0, 1, 0], [math.sin(a), 0, math.cos(a)]])
    slip = turn @ [FOUND["Clb"], 0, FOUND["Cnb"]]
    assert (seen["Clb"], seen["Cnb"]) == pytest.approx((slip[0], slip[2]), rel=1e-12)
    damping = np.array([[FOUND["Clp"], 0, FOUND["Clr"]], [0, 0, 0], [FOUND["Cnp"], 0, FOUND["Cnr"]]])
    body = turn @ damping @ turn.T
    assert (seen["Clp"], seen["Clr"], seen["Cnp"], seen["Cnr"]) == pytest.approx(
        (body[0, 0], body[0, 2], body[2, 0], body[2, 2]), rel=1e-12)


def test_balance_of_the_lattice_is_kept():
    """At AVL's angle of attack the wing carries AVL's lift, and the elevator's moment holds the rest."""
    d = dict(KP2A, aerodynamics=FOUND)
    a, speed = math.radians(FOUND["Alpha"]), 55.6
    force, moment, lift, drag, alpha = aero_loads(d, report(d, RHO), (speed*math.cos(a), 0, speed*math.sin(a)), (0, 0, 0), 0.)
    force_n = .5*RHO*speed**2*d["area_m2"]
    assert alpha == pytest.approx(a) and lift/force_n == pytest.approx(FOUND["CLtot"], rel=1e-9)
    elevator = FOUND["Cmd_elevator"]*FOUND["elevator"]
    assert moment[1]/force_n/(d["area_m2"]/d["span_m"])+elevator == pytest.approx(0, abs=1e-12)
    # Drag of the lift: the lattice's, and the friction that grows with it.
    c = report(d)["coefficients"]
    aspect = d["span_m"]**2/d["area_m2"]
    assert c["cd0"] == report(KP2A)["coefficients"]["cd0"] and c["cl_max"] == report(KP2A)["coefficients"]["cl_max"]
    assert drag/force_n == pytest.approx(
        c["cd0"]+FOUND["CLtot"]**2*(1/(math.pi*FOUND["e"]*aspect)+.38*c["cd0"]), rel=1e-9)


def test_surfaces_and_curves():
    d = dict(KP2A, aerodynamics=FOUND)
    seen = model_of(d, RHO)
    pressure = .5*RHO*d["cruise_mps"]**2*d["area_m2"]
    rows = {row["key"]: row for row in seen["surfaces"]}
    assert rows["roll"]["formula"] == pytest.approx(pressure*.095*d["span_m"])
    assert rows["roll"]["avl"] == pytest.approx(pressure*d["span_m"]*.0047*20*.8)
    assert rows["pitch"]["avl"] == pytest.approx(pressure*d["area_m2"]/d["span_m"]*.0215*25*.8)
    assert rows["yaw"]["avl"] == pytest.approx(pressure*d["span_m"]*.00086*25*.8)
    for side in ("formula", "avl"):
        curve, terms = seen["curves"][side], table(d, side=side)
        assert curve["alpha_deg"] == list(range(-12, 23)) and {len(v) for v in curve.values()} == {35}
        level = curve["alpha_deg"].index(0)
        assert curve["cl"][level] == pytest.approx(terms["CL0"]) and curve["cm"][level] == pytest.approx(terms["Cm0"])
        assert (curve["cl"][level+1]-curve["cl"][level])*180/math.pi == pytest.approx(terms["CLa"], rel=1e-9)
        assert max(curve["cl"]) <= terms["CLmax"]
    # Level flight goes through the report's own figure at the cruise speed: the friction grows, the drag of the lift falls.
    level, v = seen["level"], d["cruise_mps"]
    assert level["speed_mps"][0] == pytest.approx(report(d)["stall_mps"]) and level["speed_mps"][-1] == pytest.approx(1.25*v)
    for side, r in (("formula", report(KP2A)), ("avl", report(d))):
        c, weight = r["coefficients"], d["mtow_kg"]*9.80665
        def drag(speed):
            q = .5*RHO*speed**2*d["area_m2"]
            return q*(c["cd0"]+c["k"]*(weight/q)**2)
        assert level[side]["drag_n"] == pytest.approx([drag(speed) for speed in level["speed_mps"]], rel=1e-9)
        assert level[side]["power_kw"] == pytest.approx(
            [r["cruise_kw"]*drag(speed)*speed/drag(v)/v for speed in level["speed_mps"]], rel=1e-9)
        figures = table(d, "figures", side)
        assert figures["stall_mps"] == r["stall_mps"] and figures["glide"] == r["glide"]
        assert figures["cruise_kw"] == r["cruise_kw"] and figures["range_km"] == r["range_km"]
        # The flattest glide is where friction and the drag of the lift are the same.
        assert figures["best_glide"] == pytest.approx(max(cl/(c["cd0"]+c["k"]*cl*cl) for cl in np.linspace(.1, 2, 4000)), rel=1e-5)
        # A rate alone, stopped by its own damping: the seconds are inertia over moment per radian and second.
        terms, geometry = table(d, side=side), r["geometry"]
        moment = .5*RHO*v**2*d["area_m2"]
        for name, term, arm, inertia in zip(("roll_s", "pitch_s", "yaw_s"), ("Clp", "Cmq", "Cnr"),
                                            (d["span_m"], geometry["chord_m"], d["span_m"]), geometry["inertia"]):
            assert figures[name] == pytest.approx(inertia/(moment*arm*-terms[term]*arm/(2*v)), rel=1e-9)
    alone = model_of(KP2A, RHO)
    assert alone["level"]["avl"] is None and alone["level"]["formula"] == level["formula"]
    assert alone["curves"]["avl"] is None and all(
        row["avl"] is None for row in alone["derivatives"]+alone["surfaces"]+alone["figures"])
    assert alone["curves"]["formula"] == seen["curves"]["formula"]


@pytest.mark.parametrize("name", [row["id"] for row in presets() if not row["design"]["area_m2"]])
def test_without_a_wing_there_is_nothing_to_find(name):
    d = next(row["design"] for row in presets() if row["id"] == name)
    seen = model_of(d, RHO)
    assert seen["derivatives"] == seen["surfaces"] == [] and seen["curves"] == dict(formula=None, avl=None)
    assert seen["drive_thrust_n"]*len(report(d)["geometry"]["motors"])/d["mtow_kg"]/9.80665 == pytest.approx(
        report(d)["thrust_weight"])
    # Carried by its rotors: the cube of the speed on top of what hovering takes.
    level, r = seen["level"], report(d)
    power, drag, speeds = level["formula"]["power_kw"], level["formula"]["drag_n"], level["speed_mps"]
    assert speeds[0] == drag[0] == 0 and np.interp(d["cruise_mps"], speeds, power) == pytest.approx(r["cruise_kw"], rel=2e-3)
    assert power[-1] == pytest.approx(power[0]+(r["cruise_kw"]-power[0])*1.25**3)
    assert drag[-1] == pytest.approx(.5*RHO*(1.25*d["cruise_mps"])**2*r["drag_area_m2"])
    assert table(d, "figures") == dict(cruise_kw=r["cruise_kw"], range_km=r["range_km"])
    # Values somebody hands in for it all the same change nothing.
    assert report(dict(d, aerodynamics=FOUND)) == report(d)


def test_the_solution_flies_through_a_tuning_and_leaves_no_trace_in_the_answer():
    found = dict(WINGED["mira"], aerodynamics=dict(FOUND, Cma=-.9, Clb=-.09))
    plain, tuned = trials.auto_tune(WINGED["mira"], {}), trials.auto_tune(found, {})
    assert "aerodynamics" not in tuned["design"] and set(tuned["design"]) == set(plain["design"])
    assert tuned["selected"] and tuned["candidates"][tuned["selected"]] != plain["candidates"][tuned["selected"]]
    # The candidate that was chosen flew with AVL's values as well: flown again it gives the very same figures.
    again = trials.trial(dict(tuned["design"], aerodynamics=found["aerodynamics"]), dict(case="mission"))["result"]
    assert tuned["comparisons"][-1]["after"]["energy_wh"] == pytest.approx(again["energy_wh"], rel=1e-9)
    assert trials.trial(tuned["design"], dict(case="mission"))["result"]["energy_wh"] != pytest.approx(again["energy_wh"], rel=1e-6)
    # Another wing has another solution, so a recommendation compares by the formulas.
    assert trials.recommend(found, {})["before"] == trials.recommend(WINGED["mira"], {})["before"]


def _in_the_room(d, wind=(0., 0., 0.), **changed):
    """The design on an open field, held to what the room's own list lets a pilot ask of it."""
    item = dict(id="lab_own", design=d, revision=1, root="lab_own", saved="")
    shelf = SimpleNamespace(listing=lambda: [hangar.describe(item, d)], flown=lambda _: d, get=lambda _: item)
    row = next(iter(hangar.Hangar.drone_models(shelf, {})))
    field = {"id": "open", "origin": {"latitude": 37.5, "longitude": 127., "orthometric_height_m": 20.}, "range_m": 1e5,
             "buildings": [], "ceiling_m": 400.}
    aircraft = hangar.Hangar.drone(shelf, "lab_own", 0., wind)
    return DroneFlight(aircraft, field, dict(row, **changed), {"id": "free", "waypoints": []}, mode="normal")


def _hold(flight, seconds, until=lambda state: False, **sticks):
    flight.set_input({"forward": 0., "right": 0., "climb": 0., "yaw": 0., **sticks})
    seen = []
    for _ in range(round(seconds/.04)):
        seen.append(flight.step(.04))
        if until(seen[-1]):
            break
    return seen


@pytest.mark.parametrize("name,found", [("han", None), ("orion", None), ("kite", None), ("kp2c", None), ("kp2a", None), ("kp2a", FOUND)],
                         ids=["han", "orion", "kite", "kp2c", "kp2a", "kp2a avl"])
def test_a_turn_by_hand_on_the_wing_keeps_the_height(name, found):
    """The whole stick asks for a turn. Without an end to its bank the designs fell out of the air in it."""
    d = dict(WINGED[name], aerodynamics=found) if found else WINGED[name]
    flight, free = _in_the_room(d), _in_the_room(d, wing_bank_deg=90.)
    for each in (flight, free):
        each.action("takeoff")
    # On the rotors nothing holds the turn back.
    low = [[s["heading_deg"] for s in _hold(each, 12, forward=1., right=.5, yaw=1.)] for each in (flight, free)]
    assert low[0] == low[1]
    _hold(flight, 14, climb=1.)
    flight.action("cruise", True)
    assert _hold(flight, 90, lambda s: s["flight_regime"] == "cruise")[-1]["flight_regime"] == "cruise"
    before = _hold(flight, 5)[-1]
    turn = _hold(flight, 20, right=1., yaw=1.)
    assert {(s["phase"], s["flight_regime"]) for s in turn} == {("flying", "cruise")}
    assert min(s["altitude_m"] for s in turn) > before["altitude_m"]-2
    assert max(abs(s["roll_deg"]) for s in turn) < 25
    assert sum((b["heading_deg"]-a["heading_deg"]+180) % 360-180 for a, b in zip(turn, turn[1:])) > 50
    flight.action("cruise", False)             # back to the rotors with the stick still held
    back = _hold(flight, 45, lambda s: s["flight_regime"] == "hover", right=1., yaw=1.)
    assert (back[-1]["phase"], back[-1]["flight_regime"]) == ("flying", "hover")
    assert min(s["altitude_m"] for s in back) > before["altitude_m"]-4 and max(abs(s["roll_deg"]) for s in back) < 30


@pytest.mark.parametrize("name", ["terra", "orion"])
def test_a_climb_on_the_wing_is_as_fast_as_it_says(name):
    """What gives way for rotors at their end held back the climb of these two on the wing as well: 1 of the 3 m/s was left."""
    flight = _in_the_room(WINGED[name])
    flight.action("takeoff")
    _hold(flight, 12)
    _hold(flight, 20, climb=1.)
    flight.action("cruise", True)
    assert _hold(flight, 150, lambda s: s["flight_regime"] == "cruise")[-1]["flight_regime"] == "cruise"
    before = _hold(flight, 45)[-1]
    climb = _hold(flight, 15, climb=1.)
    assert climb[-1]["altitude_m"]-before["altitude_m"] > 40. and climb[-1]["climb_mps"] > 2.8
    assert {(s["phase"], s["flight_regime"]) for s in climb} == {("flying", "cruise")}


def _off(a, b=None):
    b = b or {"north_m": 0., "east_m": 0.}
    return math.hypot(a["north_m"]-b["north_m"], a["east_m"]-b["east_m"])


@pytest.mark.parametrize("name", ["terra", "orion"])
def test_a_heavy_design_turns_its_nose_home_once(name):
    """They have little to stop a turn with: on the way home the nose swung by fifty degrees to either side for as long as they climbed."""
    flight = _in_the_room(WINGED[name], (0., 3., 0.))
    flight.action("takeoff")
    _hold(flight, 12)
    _hold(flight, 12, climb=1.)
    flight.action("cruise", True)
    assert _hold(flight, 150, lambda s: s["flight_regime"] == "cruise")[-1]["flight_regime"] == "cruise"
    _hold(flight, 20)
    flight.action("cruise", False)
    there = _hold(flight, 90, lambda s: s["flight_regime"] == "hover" and s["speed_mps"] < 1.)[-1]
    home = math.degrees(math.atan2(-there["east_m"], -there["north_m"]))
    flight.action("return")
    way = _hold(flight, 60)
    off = [abs((s["heading_deg"]-home+180.) % 360.-180.) for s in way]
    assert way[-1]["phase"] == "return_travel" and way[-1]["speed_mps"] > 40.
    assert max(off[int(30/.04):]) < 15.


@pytest.mark.parametrize("wind", [(15., 0., 0.), (0., 15., 0.), (-15., 0., 0.)], ids=["behind", "side", "ahead"])
def test_a_small_design_stands_lands_and_comes_home_in_the_strongest_wind(wind):
    """15 m/s carried it along at half a metre a second for ever: it never came to rest, never landed and never went home."""
    lands, comes_home = _in_the_room(WINGED["kp2c"], wind), _in_the_room(WINGED["kp2c"], wind)
    for flight in (lands, comes_home):
        flight.action("takeoff")
        _hold(flight, 12, lambda s: s["phase"] == "flying")
        _hold(flight, 5, climb=1.)
    lands.action("land")
    assert _hold(lands, 120, lambda s: s["phase"] == "ready")[-1]["grounded"]
    _hold(comes_home, 6, forward=1.)
    comes_home.action("return")
    home = _hold(comes_home, 300, lambda s: s["phase"] == "ready")[-1]
    assert home["grounded"] and _off(home) < 6.


@pytest.mark.parametrize("speed_mps", [12., 13., 14., 15.])
def test_a_small_design_goes_onto_its_wing_and_turns_on_it_in_a_strong_headwind(speed_mps):
    """Its wing carries it already while it stands in such a wind. Asked to climb with 3 m/s from there it went over its nose, and
    in a turn against the wind it banked twice as steeply as in still air and lost twenty metres."""
    for waits_s in (0., 2., 4.):
        flight = _in_the_room(WINGED["kp2c"], (-speed_mps, 0., 0.))
        flight.action("takeoff")
        _hold(flight, 12, lambda s: s["phase"] == "flying")
        _hold(flight, 3, climb=1.)
        _hold(flight, waits_s)
        flight.action("cruise", True)
        change = _hold(flight, 60, lambda s: s["speed_goal_mps"] and _off(s) > 200.)
        assert min(s["pitch_deg"] for s in change) > -10. and _off(change[-1]) > 200.
        turn = _hold(flight, 50, climb=1., right=1.)
        height = [s["altitude_m"] for s in turn]
        assert max(then-min(height[n:]) for n, then in enumerate(height) if n % 10 == 0) < 5.
        assert max(abs(s["roll_deg"]) for s in turn) < 30


@pytest.mark.parametrize("speed_mps", [11., 12., 15.])
def test_a_small_design_is_not_turned_across_a_strong_wind(speed_mps):
    """Such a wind carries its wing while it stands. Q and E turned it over its nose, or it hung there or sank by twenty metres."""
    flight = _in_the_room(WINGED["kp2c"], (-speed_mps, 0., 0.))
    flight.action("takeoff")
    _hold(flight, 12, lambda s: s["phase"] == "flying")
    before = _hold(flight, 8, climb=1.)[-1]
    turn = _hold(flight, 10, yaw=1.)+_hold(flight, 10, yaw=-1.)
    assert turn[-1]["phase"] == "flying" and min(s["altitude_m"] for s in turn) > before["altitude_m"]-4.
    assert max(max(abs(s["roll_deg"]), abs(s["pitch_deg"])) for s in turn) < 15.


@pytest.mark.parametrize("keys", [dict(climb=1.), dict(climb=1., right=1.)], ids=["climb", "climb and turn"])
def test_a_climb_leaves_the_rotors_what_holds_it_upright(keys):
    """Climb held from T on: the front rotors were at their end, nothing kept the nose up, and it dived. Taken back to its rotors
    from there it hit the ground in still air."""
    flight = _in_the_room(WINGED["han"])
    flight.action("takeoff")
    _hold(flight, 12, lambda s: s["phase"] == "flying")
    _hold(flight, 5, climb=1.)
    flight.action("cruise", True)
    change = _hold(flight, 60, lambda s: s["flight_regime"] == "cruise", **keys)
    flight.action("cruise", False)
    back = _hold(flight, 60, lambda s: s["flight_regime"] == "hover", **keys)
    assert (back[-1]["phase"], back[-1]["flight_regime"]) == ("flying", "hover")
    height = [s["altitude_m"] for s in change+back]
    assert max(then-min(height[n:]) for n, then in enumerate(height) if n % 10 == 0) < 3.
    assert min(s["pitch_deg"] for s in change+back) > -15.


def test_a_push_to_the_side_while_climbing_does_not_set_it_swinging():
    """The rotors of this one have a quarter more to give than it weighs. A second of the arrow keys during a climb set it swinging from
    side to side, wider each time, until it lay on the ground in still air."""
    flight = _in_the_room(WINGED["kp2a"])
    flight.action("takeoff")
    _hold(flight, 12, lambda s: s["phase"] == "flying")
    _hold(flight, 5, climb=1.)
    _hold(flight, 3)
    _hold(flight, 1, climb=1., right=1., forward=-1.)
    swing = _hold(flight, 12, climb=1.)
    assert swing[-1]["phase"] == "flying" and max(max(abs(s["roll_deg"]), abs(s["pitch_deg"])) for s in swing) < 45.
    assert max(max(abs(s["roll_deg"]), abs(s["pitch_deg"])) for s in swing[-50:]) < 5.


@pytest.mark.parametrize("name,found", [("alto", None), ("terra", None), ("kite", None), ("kp2c", None), ("kp2a", FOUND)],
                         ids=["alto", "terra", "kite", "kp2c", "kp2a avl"])
@pytest.mark.parametrize("wind", [(0., 0., 0.), (-6., -7., 0.)], ids=["still", "wind"])
def test_from_far_away_it_comes_home_on_its_wing(name, found, wind):
    """T, away over some kilometres, back to the rotors, and 이륙점 복귀 as the air taxis of the room fly it: over the roofs on the
    way, in minutes and with charge to spare, down to the place it left. On its rotors it took a quarter of an hour."""
    d = dict(WINGED[name], aerodynamics=found) if found else WINGED[name]
    flight = _in_the_room(d, wind)
    figures = next(iter(hangar.Hangar.drone_models(SimpleNamespace(
        listing=lambda: [hangar.describe(dict(id="lab_own", design=d, revision=1, root="lab_own", saved=""), d)], flown=lambda _: d), {})))["hand_cruise"]
    assert figures["slowest_mps"] <= figures["usual_mps"] == d["cruise_mps"] < figures["fastest_mps"]
    flight.action("takeoff")
    _hold(flight, 12, lambda s: s["phase"] == "flying")
    flight.action("cruise", True)
    assert _hold(flight, 150, lambda s: s["flight_regime"] == "cruise")[-1]["flight_regime"] == "cruise"
    away = _hold(flight, 60, forward=1.)          # faster, by the speed through the air
    through_the_air = math.hypot(away[-1]["north_mps"]-wind[0], away[-1]["east_mps"]-wind[1])
    assert figures["usual_mps"] < through_the_air < figures["fastest_mps"]+.5 or name == "terra"
    assert min(s["altitude_m"] for s in away) > 25
    called = _hold(flight, .2)[-1]
    flight.action("cruise", False)
    back = _hold(flight, 60, lambda s: s["flight_regime"] == "hover")[-1]
    assert back["flight_regime"] == "hover" and .5*called["stopping_way_m"] < _off(back, called) < called["stopping_way_m"]+20
    far, before = _off(back), back
    assert far > 1000
    flight.action("return")
    home = _hold(flight, 900, lambda s: s["grounded"])
    assert home[-1]["grounded"] and home[-1]["phase"] == "ready" and home[-1]["impact_mps"] < 1.
    assert _off(home[-1]) < 1.5
    assert home[-1]["time_s"]-before["time_s"] < 150+1.5*far/figures["usual_mps"]+100
    assert "cruise" in {s["flight_regime"] for s in home} and home[-1]["battery_pct"] > 40


@pytest.mark.parametrize("wrong", [dict(CLa=None), dict(CLa=.1), dict(e=0.), dict(Cma=math.inf), dict(Clr="x")])
def test_a_damaged_solution_is_refused(wrong):
    with pytest.raises((ValueError, TypeError, RuntimeError)):
        report(dict(KP2A, aerodynamics={**FOUND, **wrong}))


def runner():
    path = ROOT/"intelligence/training/flight_lab/desain_runner.py"
    spec = importlib.util.spec_from_file_location("desain_runner", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_body_of_the_lattice():
    run = runner()
    # k2 - k1 of the ellipsoids in Munk's table (NACA report 184): transverse less longitudinal apparent mass.
    for fineness, share in ((2, .702-.209), (3, .803-.122), (4, .860-.082), (5, .895-.059), (6, .918-.045), (8, .945-.029)):
        assert run.cross_flow(fineness) == pytest.approx(share, abs=.0015)
    # A ball keeps nothing of it; a body as short as it is wide, or shorter, stays a thin one.
    assert run.cross_flow(1.5) > run.cross_flow(1.1) > run.cross_flow(1.) == run.cross_flow(.2) > 0
    assert run.cross_flow(1.) < .05
    d, r = KP2A, report(KP2A)
    rows = [tuple(map(float, line.split())) for line in run.body_outline(d, r).splitlines()[1:]]
    x, z = zip(*rows)
    nose = rows.index((0., 0.))
    assert max(x) == d["length_m"] == x[0] == x[-1] and list(z[:nose]) == [-v for v in reversed(z[nose+1:])]
    assert max(z) < math.sqrt(d["width_m"]*r["geometry"]["height_m"])/2
    assert (max(z)*2)**2/(d["width_m"]*r["geometry"]["height_m"]) == pytest.approx(
        run.cross_flow(d["length_m"]/math.sqrt(d["width_m"]*r["geometry"]["height_m"])), abs=1e-5)


# ------------------------------------------------------------------------------------------------ on the server

from data.simulation.electric_designs import ElectricDesigns  # noqa: E402
from models.packages.electric_lab.design import design  # noqa: E402
from solutions.aam.aircraft_analysis.aerodynamics import shape_key  # noqa: E402
from solutions.aam.aircraft_design import desain  # noqa: E402
from tests.web_live.test_flight_lab import LAB, client, dashboard  # noqa: E402, F401

def test_a_number_without_room_in_avls_table_is_no_solution(tmp_path, monkeypatch):
    printed = dict(FOUND, **{"Cld01": .0047, "Cmd02": -.0215, "Cnd03": -.00086})

    class Aircraft:
        names, v_cruise = (), 55.
        def __init__(self, folder): pass
        def geometry(self, shape): return [], [], 0.
        def mass_model(self, sections, shift): return dict(cg=0.)
        def avl_text(self, sections, hinges, centre): return ""

        def run_avl(self, folder, *_):
            (Path(folder)/"st.txt").write_text("\n".join(f"  {name} = {value}" for name, value in printed.items()))
            return dict({k+"_z": .5 for k in ("sp", "ph", "dr")}, **{k+"_w": 1. for k in ("sp", "ph", "dr")},
                        coupled=False, roll_tau=.2, spiral=.01)

    monkeypatch.setattr(sys, "path", list(sys.path))
    monkeypatch.setitem(sys.modules, "acgen", SimpleNamespace(Aircraft=Aircraft))
    body = dict(design=KP2A, report=report(KP2A))
    for name in ("room", "stars"):
        (tmp_path/name).mkdir()
    assert runner().lattice(body, tmp_path, tmp_path/"room")["terms"]["Cmq"] == FOUND["Cmq"]
    printed["Cmq"] = "***********"
    assert runner().lattice(body, tmp_path, tmp_path/"stars") is None


@pytest.mark.parametrize("rho", [RHO, .9])
def test_the_elevator_of_the_cruise(rho):
    """From AVL's own balance to the lift of this air: the nose turns, the elevator takes the moment of it away."""
    d = dict(KP2A, aerodynamics=FOUND)
    lift = d["mtow_kg"]*9.80665/(.5*rho*d["cruise_mps"]**2*d["area_m2"])
    turned = (lift - FOUND["CLtot"])/FOUND["CLa"]
    assert model_of(d, rho)["trim_elevator_deg"] == pytest.approx(
        FOUND["elevator"] - FOUND["Cma"]*turned/FOUND["Cmd_elevator"], rel=1e-9)
    assert model_of(KP2A, rho)["trim_elevator_deg"] is None


MODES = dict(short_period=dict(damping=.61, frequency_radps=1.87), phugoid=None,
             dutch_roll=dict(damping=.11, frequency_radps=1.4), roll_s=.39, spiral_per_s=-.02)


@pytest.fixture
def asked(monkeypatch):
    """The installed program answers with FOUND, or with what `asked.answer` holds. Its calls are counted."""
    class Asked(list):
        answer = dict(terms=FOUND, modes=MODES)
    calls = Asked()

    def lattice(d):
        calls.append(d)
        if isinstance(calls.answer, Exception):
            raise calls.answer
        return calls.answer
    monkeypatch.setattr(desain, "installation", lambda: (ROOT, ROOT/"python"))
    monkeypatch.setattr(desain, "lattice", lattice)
    return calls


def test_the_key_is_the_shape():
    base = shape_key(KP2A)
    for name, value in dict(name="Other", skin="#000000", accent="#ffffff", response=1.7, damping=1., velocity_gain=2.,
                            tilt_rate=9.).items():
        assert shape_key(design(dict(KP2A, **{name: value}))) == base, name
    for name, value in dict(span_m=10.4, cg_pct=41., cruise_mps=51., mtow_kg=2000., battery_kwh=150., fin_ratio=.2).items():
        assert shape_key(design(dict(KP2A, **{name: value}))) != base, name
    assert len({shape_key(d) for d in WINGED.values()}) == len(WINGED)


def test_avl_looks_once_and_flies_from_then_on(dashboard, asked):  # noqa: F811
    c = client(dashboard)
    body = dict(design=KP2A)
    before = c.post(LAB+"examine", json=body).json()
    assert before["model"]["source"] == "formula" and before["model"]["reason"] is None and before["model"]["modes"] is None
    first = c.post(LAB+"trial", json=dict(body, options={"case": "transition"})).json()
    found = c.post(LAB+"model", json=body).json()
    assert found["model"]["source"] == "avl" and found["model"]["stamp"] and found["model"]["modes"] == MODES
    assert len(asked) == 1 and "aerodynamics" not in asked[0]
    # Another colour and other settings are the same shape. What it says is what an examination says from now on.
    other = design(dict(KP2A, name="Red", skin="#aa0000", response=1.4))
    again = c.post(LAB+"model", json=dict(design=other)).json()
    assert len(asked) == 1 and again["model"]["stamp"] == found["model"]["stamp"]
    after = c.post(LAB+"examine", json=body).json()
    assert after == found and after["coefficients"]["slope"] == FOUND["CLa"] and after["range_km"] != before["range_km"]
    assert {k: v for k, v in before["coefficients"].items() if k in ("cd0", "cl_max", "ar")} == {
        k: v for k, v in after["coefficients"].items() if k in ("cd0", "cl_max", "ar")}
    second = c.post(LAB+"trial", json=dict(body, options={"case": "transition"})).json()
    assert first["model"] == dict(source="formula", stamp=None)
    assert second["model"] == dict(source="avl", stamp=found["model"]["stamp"]) and second["frames"] != first["frames"]
    # A new process finds it in the store.
    shelf = ElectricDesigns(dashboard.state.controller_server.hangar.records.path)
    assert shelf.aerodynamics([shape_key(KP2A)], desain.LATTICE)[shape_key(KP2A)]["terms"] == FOUND
    assert not shelf.aerodynamics([shape_key(KP2A)], "another engine")
    assert c.post(LAB+"examine", json=dict(design=dict(KP2A, aerodynamics=FOUND))).status_code == 422


def test_the_formulas_stay_where_avl_cannot_help(dashboard, asked, monkeypatch):  # noqa: F811
    c = client(dashboard)
    quad = next(row["design"] for row in presets() if row["id"] == "nori")
    def reason(d):
        answer = c.post(LAB+"model", json=dict(design=d))
        assert answer.status_code == 200 and answer.json()["model"]["source"] == "formula"
        return answer.json()["model"]["reason"]
    assert reason(quad) == "no_wing" and not asked
    asked.answer = None
    assert reason(WINGED["alto"]) == reason(WINGED["alto"]) == "no_trim" and len(asked) == 1
    assert c.post(LAB+"examine", json=dict(design=WINGED["alto"])).json()["model"]["reason"] == "no_trim"
    asked.answer = ValueError("AVL")
    assert reason(WINGED["han"]) == "failed"
    # A balance no wing could fly with is none, and nobody asks for it again.
    asked.answer = dict(terms=dict(FOUND, e=.06, elevator=-97.), modes=MODES)
    count = len(asked)
    assert reason(WINGED["terra"]) == reason(WINGED["terra"]) == "no_trim" and len(asked) == count+1
    refused = c.post(LAB+"examine", json=dict(design=WINGED["terra"])).json()["model"]
    assert (refused["source"], refused["reason"], refused["modes"]) == ("formula", "no_trim", None)
    asked.answer = dict(terms=FOUND, modes=MODES)
    assert c.post(LAB+"model", json=dict(design=WINGED["han"])).json()["model"]["source"] == "avl"
    monkeypatch.setattr(desain, "installation", lambda: None)
    assert reason(WINGED["mira"]) == "no_solver"
    # What was found before stays.
    assert c.post(LAB+"model", json=dict(design=WINGED["han"])).json()["model"]["source"] == "avl"


def test_an_analysis_waits_while_avl_looks_at_a_shape(monkeypatch):
    monkeypatch.setattr(desain, "installation", lambda: (ROOT, ROOT/"python"))
    monkeypatch.setattr(desain, "_solve", lambda *_: [])
    desain._GATE.acquire()
    threading.Timer(.2, desain._GATE.release).start()
    with pytest.raises(ValueError, match="균형점"):
        desain.analyze(KP2A, RHO, False)


def test_results_stay_with_the_shape_and_say_what_they_were_flown_with(dashboard, asked):  # noqa: F811
    c = client(dashboard)
    saved = c.post(LAB+"save", json=dict(design=KP2A)).json()
    def fly(row, d):
        c.post(LAB+"trial", json=dict(id=row["id"], design=d, options=dict(case="transition"))).raise_for_status()
    def results(row):
        return [(r["revision"], r["model"]["source"], r["current"]) for r in c.get(LAB+"designs/"+row["id"]+"/tests").json()]
    fly(saved, KP2A)
    assert results(saved) == [(1, "formula", True)]
    c.post(LAB+"model", json=dict(design=KP2A)).raise_for_status()
    assert results(saved) == [(1, "formula", False)]
    fly(saved, KP2A)
    assert results(saved) == [(1, "avl", True), (1, "formula", False)]
    # New settings: a new revision, whose earlier flights are still there but not its own.
    tuned = design(dict(KP2A, response=1.3))
    second = c.post(LAB+"save", json=dict(design=tuned, id=saved["id"])).json()
    assert results(second) == [(1, "avl", False), (1, "formula", False)]
    fly(second, tuned)
    assert results(second)[0] == (2, "avl", True)
    # Another span is another aircraft.
    wide = design(dict(tuned, span_m=11.))
    third = c.post(LAB+"save", json=dict(design=wide, id=second["id"])).json()
    assert results(third) == []


def test_a_study_belongs_to_the_shape_and_its_model(dashboard, asked):  # noqa: F811
    c = client(dashboard)
    lab = dashboard.state.controller_server.hangar
    lab.controllers.close()  # this test runs the study itself
    saved = c.post(LAB+"save", json=dict(design=KP2A)).json()
    c.post(LAB+"qualify", json=dict(id=saved["id"])).raise_for_status()
    store = lab.controllers.store
    def jobs():
        return [(j["status"], j["model"]["source"], j["current"]) for j in c.get(LAB+"controllers").json()["jobs"]]
    assert jobs() == [("queued", "formula", True)]
    job = store.claim()
    store.fly_with(job, lab.lattices.model(KP2A))
    assert store.update(job, status="done", result={"runs": 320})
    assert jobs() == [("done", "formula", True)]
    tuned = c.post(LAB+"save", json=dict(design=design(dict(KP2A, response=1.3)), id=saved["id"])).json()
    assert jobs() == [("done", "formula", True)]  # its settings were taken
    c.post(LAB+"model", json=dict(design=KP2A)).raise_for_status()
    assert jobs() == [("done", "formula", False)]
    c.post(LAB+"qualify", json=dict(id=tuned["id"])).raise_for_status()
    assert jobs() == [("queued", "avl", True), ("done", "formula", False)]


def test_a_queue_from_before_keeps_its_studies(tmp_path):
    import sqlite3
    from data.simulation.controller_queue import ControllerQueue
    path = tmp_path/"designs.sqlite"
    with sqlite3.connect(path) as db:
        db.execute("""CREATE TABLE controller_study(id TEXT PRIMARY KEY, owner TEXT NOT NULL, aircraft TEXT NOT NULL,
            name TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, created REAL NOT NULL,
            started REAL, touched REAL, lease TEXT, progress TEXT, result TEXT, mail TEXT)""")
        db.execute("INSERT INTO controller_study VALUES('k','o','lab_1','ALTO',1,'done',1,2,3,NULL,NULL,'{}',NULL)")
    db.close()
    for _ in range(2):
        assert [(j["id"], j["model"]) for j in ControllerQueue(path).list_for("o")["jobs"]] == [("k", None)]


def test_a_flight_plan_flies_as_it_was_planned(dashboard, asked):  # noqa: F811
    c = client(dashboard)
    planning = dashboard.state.flight_planning
    saved = c.post(LAB+"save", json=dict(design=WINGED["alto"])).json()
    body = dict(visual_asset_id=saved["id"], from_vertiport="VP001", to_vertiport="VP002", passengers=1)
    def planned():
        answer = c.post("/api/simulation/plans/preview", json=body)
        answer.raise_for_status()
        return answer.json()["plan"]
    token = dashboard.state.controller_server.hangar.owner.set(_owner_of(dashboard, saved["id"]))
    try:
        old = planned()
        assert "aerodynamics" not in old["aircraft"]["electric_visual"]
        c.post(LAB+"model", json=dict(design=WINGED["alto"])).raise_for_status()
        new = planned()
        kept = new["aircraft"]["electric_visual"]["aerodynamics"]
        assert {k: kept[k] for k in FOUND} == FOUND and kept["stamp"]
        # The older plan flies with the formulas although AVL's values are there now.
        assert planning.planned_design(old) == WINGED["alto"]
        assert planning.planned_design(new) == dict(WINGED["alto"], aerodynamics=kept)
        assert new["totals"]["energy_kwh"] != old["totals"]["energy_kwh"]
        assert "aerodynamics" not in c.get("/api/simulation/plans/options").text
    finally:
        dashboard.state.controller_server.hangar.owner.reset(token)


def _owner_of(app, ident):
    import sqlite3
    with sqlite3.connect(app.state.controller_server.hangar.records.path) as db:
        return db.execute("SELECT owner FROM electric_design WHERE id=?", (ident,)).fetchone()[0]


@pytest.mark.skipif(not desain.installation(), reason="DESAIN and AVL are not installed here")
def test_the_installed_avl_finds_the_nine_wings():
    """Pitch against the wind tunnel rule for fuselages (Gilruth and White, NACA report 711), yaw of the KP-2A against the
    tables its flight model was delivered with (Cnb .0435 per radian at ten degrees of slip)."""
    stations, factors = zip((.1, .0030), (.2, .0059), (.3, .00955), (.4, .0145), (.5, .0215), (.6, .031), (.7, .040))
    for name, d in WINGED.items():
        found = desain.lattice(d)["terms"]
        r = report(dict(d, aerodynamics=found))
        c, g = r["coefficients"], r["geometry"]
        assert not r["warnings"] and found["Cnb"] > 0 > max(found["Clb"], found["Clp"], found["Cnr"], found["Cma"])
        body = (np.interp(d["wing_pct"]/100, stations, factors)*math.degrees(1)*d["width_m"]**2*d["length_m"]
                / (d["area_m2"]*g["chord_m"]))
        # The formula without its part for the body, less what the tunnel says of a body.
        rule = report(d)["coefficients"]["sm"]+.042-body/report(d)["coefficients"]["slope"]
        assert c["sm"] == pytest.approx(rule, abs=.06), name
    kp2a = desain.lattice(KP2A)["terms"]
    assert kp2a["Cnb"] == pytest.approx(.0435, abs=.008)
