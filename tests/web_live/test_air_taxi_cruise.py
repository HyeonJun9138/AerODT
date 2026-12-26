"""에어택시, Joby S4, AMVLab 6인승 and KP2A flown by hand from the pad to the wing and back (flight room, 26 December 2026).

The numbers are those measured when the change was made, with room around them: height kept in the change, bank in a
turn, the way it takes to stand still. Vertical flight itself is held by tests/native_parity (practice_aircraft)."""
import math
from pathlib import Path

import pytest

from solutions.aam.flight_simulation.mission.aam_practice import AamPractice, practice_models
from solutions.aam.flight_simulation.mission.flight import DroneFlight

ROOT = Path(__file__).resolve().parents[2]
FLAT = {"id": "flat", "origin": {"latitude": 37.5, "longitude": 127., "orthometric_height_m": 20.}, "range_m": 100000.,
        "buildings": [], "ceiling_m": 400.}
STEP = .04
# usual, slowest and fastest air speed (m/s), the way T needs to the cruise and back (m), the height it may move (m)
CRAFT = {"projectairsim_airtaxi": (55, 48, 62, 1900, 1500, 1.), "joby_s4": (46, 36, 56, 900, 1000, .5),
         "amvlab_evtol": (40, 34, 48, 700, 950, .5), "kp2a": (59, 48, 64, 700, 1200, .8)}
# What thirty seconds of an arrow turn it by, and its bank (degrees).
TURNS = dict.fromkeys(CRAFT, ((40., 75.), (7., 14.))) | {"kp2a": ((70., 95.), (18., 28.))}
WINDS = {"calm": (0., 0., 0.), "ahead": (-10., 0., 0.), "across": (0., 10., 0.)}


class Hand:
    """A hand on the keys of the room: what it holds for how long, and what came of it."""

    def __init__(self, craft, wind=(0., 0., 0.), *, site=FLAT, scenario="free", mode="normal", profile="steady", figures=None):
        model = next(m for m in practice_models(ROOT) if m["id"] == craft)
        if figures:
            model = dict(model, hand_cruise={**model["hand_cruise"], **figures})
        self.model = model
        self.flight = DroneFlight(AamPractice(craft, heading_deg=0., root=ROOT, wind_ned_mps=wind, wind_profile=profile),
                                  site, model, {"id": scenario, "waypoints": []}, mode=mode)
        self.now = self.flight.step(STEP)

    def fly(self, seconds, until=None, **keys):
        self.flight.set_input({"forward": 0., "right": 0., "climb": 0., "yaw": 0., **keys})
        rows = [self.now]
        for _ in range(round(seconds / STEP)):
            self.now = self.flight.step(STEP)
            rows.append(self.now)
            if until and until(self.now):
                break
        return Rows(rows)

    def take_off(self, climb=6.):
        self.flight.action("takeoff")
        self.fly(40, until=lambda s: s["phase"] == "flying")
        self.fly(climb, climb=1.)

    def to_the_wing(self):
        self.flight.action("cruise", True)
        return self.fly(150, until=lambda s: s["flight_regime"] == "cruise")

    def back(self):
        self.flight.action("cruise", False)
        return self.fly(120, until=lambda s: s["flight_regime"] == "hover")


class Rows(list):
    @property
    def end(self):
        return self[-1]

    @property
    def seconds(self):
        return self[-1]["time_s"] - self[0]["time_s"]

    def span(self, key):
        return min(r[key] for r in self), max(r[key] for r in self)

    def moved(self, key):
        low, high = self.span(key)
        return high - low

    @property
    def way(self):
        return sum(math.hypot(b["north_m"] - a["north_m"], b["east_m"] - a["east_m"]) for a, b in zip(self, self[1:]))

    @property
    def turned(self):
        return sum((b["heading_deg"] - a["heading_deg"] + 180.) % 360. - 180. for a, b in zip(self, self[1:]))


def over_ground(s):
    return math.hypot(s["north_mps"], s["east_mps"])


@pytest.fixture
def hand():
    flown = []

    def start(*args, **options):
        flown.append(Hand(*args, **options))
        return flown[-1]
    yield start
    for one in flown:
        one.flight.close()


@pytest.mark.parametrize("wind", WINDS)
@pytest.mark.parametrize("craft", CRAFT)
def test_the_whole_flight_by_hand_keeps_its_height(hand, craft, wind):
    usual, slowest, fastest, away, stop, moved = CRAFT[craft]
    h = hand(craft, WINDS[wind])
    assert h.model["cruise_supported"] and h.model["cruise_height_m"] == 3.
    h.take_off()
    start = h.now
    # T: straight up on the rotors to 30 m, then away. Nothing is lost on the way, and it says what it does.
    change = h.to_the_wing()
    assert {r["flight_regime"] for r in change[2:-1]} == {"transition_to_cruise"} and not change.end["grounded"]
    assert change.seconds < 90. and change.way < away
    assert change.end["altitude_m"] == pytest.approx(30., abs=1.5)
    top = change.index(max(change, key=lambda r: r["altitude_m"]))
    assert max(r["altitude_m"] for r in change) - min(r["altitude_m"] for r in change[top:]) < 1.5
    assert max(abs(v) for v in change.span("roll_deg")) < 9.
    off_track = max(math.hypot(r["north_m"] - start["north_m"], r["east_m"] - start["east_m"]) for r in change if r["altitude_m"] < 25.)
    # Until T it is flown as before it had a wing: 10 m/s of wind carry a waiting air taxi along at .8 m/s, and the rise ends that.
    assert off_track < 10., "it rises over the place it stands at"
    if craft == "kp2a":  # on its own plant, which knows what its wing carries: at the end of the change most of its weight
        assert change.end["wing_lift_n"] > .6 * h.model["mass_kg"] * 9.81
    else:
        assert change.end["wing_lift_n"] is None, "a lift that nobody measures is not reported as zero"

    # The keys: W to the fastest, let go and it stays; the arrows turn with a bank, up and down four metres a second.
    h.fly(14, forward=1.)
    held = h.fly(8)
    assert held.end["speed_goal_mps"] == pytest.approx(fastest) and held.moved("altitude_m") < moved
    if wind == "calm":
        assert over_ground(held.end) == pytest.approx(fastest, abs=4.)
    (least, most), (flat, steep) = TURNS[craft]
    turn = h.fly(30, right=1.)
    assert least < turn.turned < most and turn.moved("altitude_m") < 1.
    assert flat < max(r["roll_deg"] for r in turn) < steep
    assert -most < h.fly(30, yaw=-1.).turned < 10. - least, "A and Q turn as the left arrow does"
    climb = h.fly(20, climb=1.)
    assert climb.end["altitude_m"] - climb[0]["altitude_m"] == pytest.approx(70., abs=8.)
    assert h.fly(12).end["climb_mps"] == pytest.approx(0., abs=.4)
    h.fly(12, climb=-1.)
    h.fly(12)
    slow = h.fly(25, forward=-1.)
    assert slow.end["speed_goal_mps"] == pytest.approx(slowest), "it never asks for less than carries it"

    # Back: it stops within the way it has said, at the height it had.
    said, height = h.now["stopping_way_m"], h.now["altitude_m"]
    back = h.back()
    assert back.end["flight_regime"] == "hover" and back.way < stop and back.way < said + 100.
    assert back.moved("altitude_m") < moved + .5 and back.end["altitude_m"] == pytest.approx(height, abs=1.)
    assert over_ground(h.fly(15).end) < .5
    h.flight.action("land")
    landing = h.fly(150, until=lambda s: s["phase"] == "ready")
    assert landing.end["grounded"] and landing.end["phase"] == "ready"
    old_rate = -1.45 if craft == "kp2a" else -1.2
    assert min(r["climb_mps"] for r in landing if r["altitude_m"] < 15.) > old_rate, "the last metres as slowly as before"


@pytest.mark.parametrize("craft", CRAFT)
def test_the_way_home_is_flown_on_the_wing(hand, craft):
    h = hand(craft, WINDS["across"])
    h.take_off()
    h.to_the_wing()
    h.fly(20, forward=1.)
    h.fly(12, right=1.)
    far = math.hypot(h.now["north_m"], h.now["east_m"])
    assert far > 1500.
    h.flight.action("return")
    home = h.fly(500, until=lambda s: s["phase"] == "ready")
    assert home.end["grounded"] and math.hypot(home.end["north_m"], home.end["east_m"]) < 3.
    assert any(r["flight_regime"] == "cruise" and r["phase"] == "return_travel" for r in home)
    # Only the straight way home was looked at for roofs and hills: it stays near that line, whatever the wind does.
    away = [r for r in home if r["phase"] == "return_travel" and r["flight_regime"] in ("transition_to_cruise", "cruise")]
    line = math.atan2(away[0]["east_m"], away[0]["north_m"])
    assert max(abs(r["east_m"] * math.cos(line) - r["north_m"] * math.sin(line)) for r in away) < 40.
    assert home.seconds < 360., "at five metres a second it would take " + str(round(far / 5.)) + " s"
    assert min(r["altitude_m"] for r in home if r["flight_regime"] != "hover" and r["phase"] == "return_travel") > 25.


@pytest.mark.parametrize("craft", CRAFT)
def test_by_hand_it_climbs_on_its_rotors_as_fast_as_it_takes_off(hand, craft):
    # With .6 m/s in the usual sensitivity somebody who held W for ten seconds saw nothing happen.
    heights = {}
    for mode in ("cinema", "normal", "sport"):
        h = hand(craft, mode=mode)
        h.take_off(climb=0.)
        h.fly(6)
        assert h.now["altitude_m"] < 4.2, "it still lifts off slowly, and stands low over the pad"
        up = h.fly(10, climb=1.)
        heights[mode] = up.moved("altitude_m")
        steady = [r["climb_mps"] for r in up if r["time_s"] > up[0]["time_s"] + 5.]
        assert max(steady) - min(steady) < .3
        stands = h.fly(12)
        assert max(r["altitude_m"] for r in stands) - stands.end["altitude_m"] < 2. and abs(stands.end["climb_mps"]) < .1
        assert -.8 < h.fly(8, climb=-1.).end["climb_mps"] < -.2, "and the way down is as slow as before"
    assert heights["normal"] == pytest.approx(19.5, abs=2.)
    assert heights["cinema"] == pytest.approx(12., abs=1.5) and heights["sport"] == pytest.approx(26., abs=2.5)


@pytest.mark.parametrize("craft", CRAFT)
def test_with_s_held_from_t_on_it_reaches_the_cruise_too(hand, craft):
    # At its slowest speed a Joby never tilts its rotors all the way: the screen said 천이 중 for the whole flight.
    h = hand(craft)
    h.take_off()
    h.flight.action("cruise", True)
    change = h.fly(90, until=lambda s: s["flight_regime"] == "cruise", forward=-1.)
    assert change.end["flight_regime"] == "cruise" and over_ground(change.end) > CRAFT[craft][1] - 8.
    assert {r["flight_regime"] for r in h.fly(20)} == {"cruise"}


def test_t_is_refused_below_its_height_and_can_be_taken_back(hand):
    h = hand("amvlab_evtol")
    h.flight.action("takeoff")
    h.fly(1.5)
    with pytest.raises(ValueError, match="이륙 후 고도 3 m 이상"):
        h.flight.action("cruise", True)
    h.fly(40, until=lambda s: s["phase"] == "flying")
    h.fly(3, climb=1.)
    h.flight.action("cruise", True)
    assert h.fly(4).end["flight_regime"] == "transition_to_cruise"
    h.flight.action("cruise", False)
    assert h.fly(6).end["flight_regime"] == "hover" and abs(h.now["climb_mps"]) < .3
    h.to_the_wing()
    h.flight.action("cruise", False)
    assert h.fly(5).end["flight_regime"] == "transition_to_hover"
    h.flight.action("cruise", True)
    assert h.fly(40, until=lambda s: s["flight_regime"] == "cruise").end["flight_regime"] == "cruise"


def test_a_wall_ahead_is_climbed_over_and_one_above_the_ceiling_refuses(hand):
    wall = {"label": "벽", "footprint": [[600., -200.], [640., -200.], [640., 200.], [600., 200.]], "height_m": 90.}
    h = hand("joby_s4", site=dict(FLAT, buildings=[wall]))
    h.take_off()
    change = h.to_the_wing()
    assert change.end["altitude_m"] > 100. and change.end["phase"] == "flying"
    over = h.fly(20)
    assert over.end["north_m"] > 660. and over.end["phase"] == "flying"
    low = hand("joby_s4", site=dict(FLAT, buildings=[dict(wall, height_m=620.)], ceiling_m=150.))
    low.take_off()
    with pytest.raises(ValueError, match="진행 방향의 건물이나 지형"):
        low.flight.action("cruise", True)
    assert low.fly(2).end["flight_regime"] == "hover"


def test_it_climbs_by_itself_over_what_stands_in_its_way_also_in_a_turn(hand):
    # Too far away for T to have looked at it.
    ridge = {"label": "능선", "footprint": [[4200., -3000.], [4400., -3000.], [4400., 3000.], [4200., 3000.]], "height_m": 150.}
    h = hand("amvlab_evtol", site=dict(FLAT, buildings=[ridge]))
    h.take_off()
    h.to_the_wing()
    level = h.now["altitude_m"]
    assert level < 40.
    h.fly(8, right=1.)
    way = h.fly(150, until=lambda s: s["north_m"] > 4500. or s["phase"] == "collision")
    assert way.end["phase"] == "flying" and way.end["north_m"] > 4500.
    assert any(r.get("climbs_over") for r in way), "and the panel says why it climbs"
    assert min(r["altitude_m"] for r in way if 4180. < r["north_m"] < 4420.) > 160.
    after = h.fly(10)
    assert after.moved("altitude_m") < 2. and not after.end.get("climbs_over"), "it holds the height it has then"


@pytest.mark.parametrize("blows_to", [90., 270.])
@pytest.mark.parametrize("craft", CRAFT)
def test_in_a_strong_wind_from_the_side_it_lands_and_goes_home_also_before_the_first_t(hand, craft, blows_to):
    # 9 m/s is the strongest wind on the buttons of the room. An aircraft that never stood still never went down and never home.
    wind = (9. * math.cos(math.radians(blows_to)), 9. * math.sin(math.radians(blows_to)), 0.)
    for asked, off in (("land", 60.), ("return", 2.)):
        h = hand(craft, wind)
        h.take_off(8.)
        h.fly(6., forward=1.)
        h.flight.action(asked)
        end = h.fly(200., until=lambda s: s["phase"] == "ready").end
        assert end["grounded"] and end["phase"] == "ready", asked
        assert math.hypot(end["north_m"], end["east_m"]) < off


@pytest.mark.parametrize("turn_s", [0., 7.])
@pytest.mark.parametrize("craft", CRAFT)
def test_a_return_on_the_rotors_from_high_up_is_not_held_beside_the_pad_by_the_wind(hand, craft, turn_s):
    # At 290 m the 12 m/s of the field are far more: it stood two metres beside the pad until its battery was empty.
    h = hand(craft, (0., 12., 0.))
    h.take_off(8.)
    h.flight.action("cruise", True)
    h.fly(2.)
    h.flight.action("cruise", False)
    h.fly(240, until=lambda s: s["altitude_m"] > 290., climb=1.)  # the KP2A climbs slowly there: it has to hold its nose as well
    h.fly(turn_s, yaw=-1.)
    assert h.now["altitude_m"] > 290. and math.hypot(h.now["north_m"], h.now["east_m"]) < 800.
    h.flight.action("return")
    end = h.fly(400, until=lambda s: s["phase"] == "ready").end
    assert end["grounded"] and end["phase"] == "ready" and math.hypot(end["north_m"], end["east_m"]) < 6.


@pytest.mark.parametrize("craft", ["projectairsim_airtaxi", "joby_s4", "amvlab_evtol"])
def test_a_return_before_the_first_t_is_not_held_beside_the_pad_by_a_veering_wind(hand, craft):
    # It never stood still over the pad, so that it never went down: 이륙점 복귀 ended with its battery.
    h = hand(craft, (15., 0., 0.), profile="veer")
    h.take_off(14.)
    h.fly(6., forward=1.)
    h.flight.action("return")
    end = h.fly(300, until=lambda s: s["phase"] == "ready").end
    assert end["grounded"] and math.hypot(end["north_m"], end["east_m"]) < 6.


def rise(where):
    """Ground from the pad outwards, as far as an air taxi gets in two minutes: `where(north_m, east_m)` is its height."""
    half, spacing = 60, 100
    return {"spacing_m": spacing, "half_cells": half,
            "rise_m": [[where(i * spacing, k * spacing) for k in range(-half, half + 1)] for i in range(-half, half + 1)]}


def test_a_landing_asked_for_on_the_wing_ends_in_the_hover_where_the_ground_is_too_high(hand):
    # It comes to a stop half a mile further, over a hill: it went down into it.
    h = hand("joby_s4", site=dict(FLAT, terrain=rise(lambda north, east: 40. if north > 1500. else 0.)))
    h.take_off()
    h.to_the_wing()
    h.fly(60, until=lambda s: s["north_m"] > 1100.)
    h.flight.action("land")
    assert h.now["north_m"] < 1300. and h.now["phase"] in ("flying", "landing")
    stopped = h.fly(90, until=lambda s: s["phase"] != "landing" and s["time_s"] > h.now["time_s"] + 1.).end
    assert stopped["phase"] == "flying" and stopped["stays_for"] == "high_ground" and stopped["north_m"] > 1500.
    assert h.fly(20).moved("altitude_m") < 1. and over_ground(h.now) < .5
    with pytest.raises(ValueError, match="착륙할 수 없습니다"):
        h.flight.action("land")
    h.flight.action("return")
    home = h.fly(500, until=lambda s: s["phase"] == "ready").end
    assert home["grounded"] and math.hypot(home["north_m"], home["east_m"]) < 3. and "stays_for" not in home


@pytest.mark.parametrize("height_m", [570., 640., 840.])
def test_in_front_of_a_mountain_above_its_ceiling_it_goes_back_to_its_rotors(hand, height_m):
    # As north of 광화문광장. The climb over what is ahead ends at the ceiling, so by itself it would go on into the mountain.
    h = hand("joby_s4", site=dict(FLAT, terrain=rise(lambda north, east: height_m if north > 5400. else 0.)))
    h.take_off()
    h.to_the_wing()
    stopped = h.fly(400, until=lambda s: s.get("stays_for") or s["phase"] == "collision").end
    assert stopped["phase"] == "flying" and stopped["stays_for"] == "closed_ahead"
    assert h.fly(90, until=lambda s: s["flight_regime"] == "hover").end["flight_regime"] == "hover"
    waits = h.fly(10).end
    assert waits["phase"] == "flying" and waits["north_m"] < 5300. and over_ground(waits) < .5
    with pytest.raises(ValueError, match="비행 고도 한도"):
        h.flight.action("cruise", True)
    h.fly(16, yaw=1.)
    assert h.to_the_wing().end["flight_regime"] == "cruise" and "stays_for" not in h.now, "and away from it"


@pytest.mark.parametrize("craft", CRAFT)
def test_in_front_of_a_slope_it_cannot_climb_it_stops_too(hand, craft):
    # Lower than its ceiling, and further away than it could look when it left.
    h = hand(craft, site=dict(FLAT, terrain=rise(lambda north, east: 500. if north > 5400. else 0.)))
    h.take_off()
    h.to_the_wing()
    stopped = h.fly(400, until=lambda s: s.get("stays_for") or s["phase"] == "collision").end
    assert stopped["phase"] == "flying" and stopped["stays_for"] == "closed_ahead"
    waits = h.fly(90, until=lambda s: s["flight_regime"] == "hover").end
    assert waits["phase"] == "flying" and waits["flight_regime"] == "hover" and waits["north_m"] < 5300.


@pytest.mark.parametrize("craft", CRAFT)
def test_it_rises_so_high_that_its_climb_does_for_the_hills_further_on(hand, craft):
    h = hand(craft, site=dict(FLAT, terrain=rise(lambda north, east: 300. if north > 2700. else 0.)))
    h.take_off()
    h.flight.action("cruise", True)
    assert h.fly(20).end["climbs_over"], "and the panel says why it only climbs"
    risen = h.fly(120, until=lambda s: s["flight_regime"] == "cruise").end
    assert 230. < risen["altitude_m"] < 310.
    way = h.fly(150, until=lambda s: s["north_m"] > 3500. or s["phase"] == "collision")
    assert way.end["phase"] == "flying" and way.end["north_m"] > 3500. and "stays_for" not in way.end
    assert min(r["altitude_m"] for r in way if r["north_m"] > 2790.) > 310.


@pytest.mark.parametrize("craft", CRAFT)
def test_a_mountain_it_has_to_stop_at_anyway_is_no_reason_to_rise(hand, craft):
    h = hand(craft, site=dict(FLAT, terrain=rise(lambda north, east: 800. if north > 2700. else 0.)))
    h.take_off()
    h.flight.action("cruise", True)
    up = h.fly(60, until=lambda s: over_ground(s) > 4.)
    assert up.end["altitude_m"] < 35. and not any(r.get("climbs_over") for r in up)
    stopped = h.fly(200, until=lambda s: s.get("stays_for") or s["phase"] == "collision").end
    assert stopped["phase"] == "flying" and stopped["stays_for"] == "closed_ahead"
    waits = h.fly(90, until=lambda s: s["flight_regime"] == "hover").end
    assert waits["phase"] == "flying" and waits["flight_regime"] == "hover" and waits["north_m"] < 2600.


@pytest.mark.parametrize("order", ["cruise", "return"])
@pytest.mark.parametrize("craft", CRAFT)
def test_called_back_over_a_rising_ground_it_climbs_on_until_it_has_stopped(hand, craft, order):
    # It used to hold the height it had, and flew into the hill on the way it needs to stop.
    def ground(north, _east=0.):
        return max(0., min(250., (north - 3500.) * .04))
    h = hand(craft, site=dict(FLAT, terrain=rise(ground)))
    h.take_off()
    h.to_the_wing()
    level = h.now["altitude_m"]
    h.fly(300, until=lambda s: s["altitude_m"] > level + 30.)
    h.flight.action(order, *([False] if order == "cruise" else []))
    back = h.fly(120, until=lambda s: s["flight_regime"] == "hover" or s["phase"] == "collision")
    assert back.end["phase"] != "collision" and back.end["flight_regime"] == "hover"
    assert min(r["altitude_m"] - ground(r["north_m"]) for r in back) > 12.
    assert ground(back.end["north_m"]) + 20. < back.end["altitude_m"] < 300.
    assert back.end["altitude_m"] > level + 35., "the hill stood in its way"


def test_the_kp2a_goes_a_long_way_up_with_its_nose_in_the_wind_and_turns_back_at_the_top(hand):
    # Across this wind it cannot hold its nose in a quick climb: slowed down for it, this rise took two minutes.
    h = hand("kp2a", WINDS["across"], site=dict(FLAT, terrain=rise(lambda north, east: 180. if north > 1500. else 0.)))
    h.take_off()
    pointed_deg = h.now["heading_deg"]
    h.flight.action("cruise", True)
    up = h.fly(150, until=lambda s: over_ground(s) > 4.)
    off = [abs((r["heading_deg"] - pointed_deg + 180.) % 360. - 180.) for r in up]
    assert up.end["altitude_m"] > 195. and up.seconds < 85.
    assert off[-1] < 6., "it leaves the way it was pointed"
    assert max(off) > 25.


def test_the_way_home_is_looked_at_again_where_it_has_come_to_a_stop(hand):
    # Asked for beside the tower, stopped behind it, less than 800 m from the pad: home on the rotors, over the tower.
    tower = {"label": "탑", "footprint": [[250., -60.], [290., -60.], [290., 60.], [250., 60.]], "height_m": 180.}
    h = hand("amvlab_evtol", site=dict(FLAT, buildings=[tower]))
    h.take_off()
    h.fly(8, yaw=1.)
    h.to_the_wing()
    h.fly(200, until=lambda s: s["east_m"] > 900.)
    h.fly(300, until=lambda s: math.degrees(math.atan2(s["east_mps"], s["north_mps"])) % 360. > 262., yaw=-1.)
    h.flight.action("return")
    home = h.fly(700, until=lambda s: s["phase"] in ("ready", "collision")).end
    assert home["phase"] == "ready" and math.hypot(home["north_m"], home["east_m"]) < 3.


@pytest.mark.parametrize("speed, blows_to, keys", [(7., 135., {"climb": -1.}), (10., 135., {"right": 1.}), (12., 90., {})],
                         ids=["sinking", "turning", "level"])
@pytest.mark.parametrize("craft", CRAFT)
def test_called_back_at_its_slowest_across_the_wind_it_stops_where_it_said(hand, craft, speed, blows_to, keys):
    # The nose of an AMVLab follows the air. It refused to brake with wind from the side and flew on at 5 to 13 m/s, for minutes.
    h = hand(craft, (speed * math.cos(math.radians(blows_to)), speed * math.sin(math.radians(blows_to)), 0.))
    h.take_off()
    h.to_the_wing()
    h.fly(20, climb=1., forward=-1.)
    h.fly(5, **keys)
    said = h.now["stopping_way_m"]
    back = h.back()
    assert back.end["flight_regime"] == "hover" and back.seconds < 50.
    assert .8 * said < back.way < 1.12 * said
    assert over_ground(h.fly(30).end) < .5, "it leans against the wind until it stands still"


def test_a_change_that_was_refused_leaves_the_flight_as_it_was(hand):
    # The higher ceiling, the lean against the wind and the quicker climb begin with a change that was made, not with the key.
    tower = {"label": "탑", "footprint": [[300., -400.], [340., -400.], [340., 400.], [300., 400.]], "height_m": 620.}
    asked, plain = (hand("amvlab_evtol", WINDS["across"], site=dict(FLAT, buildings=[tower])) for _ in range(2))
    for h in (asked, plain):
        h.take_off()
    with pytest.raises(ValueError, match="비행 고도 한도"):
        asked.flight.action("cruise", True)
    for h in (asked, plain):
        h.fly(60, climb=1.)
        h.fly(30)
        h.flight.action("return")
        h.fly(20)
    assert asked.now == plain.now


def test_an_exercise_stays_in_vertical_flight(hand):
    h = hand("joby_s4", scenario="hover")
    h.take_off()
    with pytest.raises(ValueError, match="자유 비행에서"):
        h.flight.action("cruise", True)
    models = {m["id"]: m for m in practice_models(ROOT)}
    assert all(models[k]["cockpit"] is True for k in (*CRAFT, "volocity")), "each has a seat to look out of"


# ------------------------------------------------------------------- found by some hundred flights by lot, 26 December 2026

def blows(h, speed_mps, from_deg, profile="steady"):
    h.flight.action("wind", {"speed_mps": float(speed_mps), "from_deg": float(from_deg), "profile": profile})


@pytest.mark.parametrize("craft, wind_mps", [("amvlab_evtol", 3.), ("projectairsim_airtaxi", 9.), ("joby_s4", 12.), ("kp2a", 12.)])
def test_its_wing_keeps_the_air_that_a_gust_may_take_from_it(hand, craft, wind_mps):
    # The wind turns from the side to the tail and grows by half within four seconds: the air taxi lost ten metres.
    h = hand(craft, (0., wind_mps, 0.), profile="veer")
    h.take_off()
    h.to_the_wing()
    assert CRAFT[craft][1] + wind_mps < h.now["speed_goal_mps"] <= CRAFT[craft][2]
    flown = h.fly(70)
    slower = h.fly(20, forward=-1.)
    assert slower.end["speed_goal_mps"] > CRAFT[craft][1] + wind_mps, "and no hand makes it slower than that"
    height, ten_s = [r["altitude_m"] for r in flown + slower], round(10. / STEP)
    assert max(then - later for then, later in zip(height, height[ten_s:])) < 7. and min(height) > 19.5
    assert h.back().end["altitude_m"] > height[-1] - 5.


@pytest.mark.parametrize("profile, wind_mps, to_deg, waits_s", [("veer", 6., 90., 0.), ("veer", 9., 90., 10.), ("gust", 12., 180., 16.),
                                                                ("gust", 15., 90., 10.)])
def test_an_amvlab_does_not_leave_into_a_wind_that_makes_it_fall(hand, profile, wind_mps, to_deg, waits_s):
    # While it speeds up from 34 to 40 m/s its elevator and its ailerons are at their ends. A wind that took some of its air just
    # then left the moment of its rotors to nobody: they pushed its nose down, and it fell onto the ground.
    to = math.radians(to_deg)
    h = hand("amvlab_evtol", (wind_mps * math.cos(to), wind_mps * math.sin(to), 0.), profile=profile)
    h.take_off(4.)
    h.fly(2. + waits_s)
    with pytest.raises(ValueError, match="바람 변화가 순항 한계"):
        h.flight.action("cruise", True)


def test_a_steep_fall_is_a_crash_although_it_hardly_moves_over_the_ground(hand):
    # Told that it may leave into every gust and fly slower than its wing carries, an AMVLab falls. It came down with 49 m/s, of
    # which 2 m/s over the ground: that was a landing, and the screen said 이륙 대기.
    to = math.radians(60.)
    h = hand("amvlab_evtol", (15. * math.cos(to), 15. * math.sin(to), 0.), profile="gust", mode="sport",
             figures=dict(slowest_mps=30., usual_mps=36., in_gusts=1.08))
    h.take_off(0.)
    h.fly(3)
    h.flight.action("cruise", True)
    fall = h.fly(110, until=lambda s: s["grounded"] or s["phase"] != "flying", climb=1., right=-1.)
    assert fall[-2]["climb_mps"] < -20. and over_ground(fall[-2]) < 5.
    assert fall.end["phase"] == "collision" and fall.end["obstacle"] == "지면"


@pytest.mark.parametrize("waits_s", [0., 8., 16.])
@pytest.mark.parametrize("craft, profile, wind_mps", [
    ("amvlab_evtol", "veer", 3.), ("amvlab_evtol", "gust", 9.), ("projectairsim_airtaxi", "veer", 9.),
    ("projectairsim_airtaxi", "gust", 15.), ("joby_s4", "veer", 12.), ("kp2a", "veer", 12.)])
def test_no_wind_it_leaves_into_makes_it_fall(hand, craft, profile, wind_mps, waits_s):
    # The gust comes at another moment of the change each time, and the hand asks for all it can from T on.
    for blows_to, keys in ((math.pi / 2, {"climb": 1.}), (math.pi, {"climb": 1., "right": 1.})):
        h = hand(craft, (wind_mps * math.cos(blows_to), wind_mps * math.sin(blows_to), 0.), profile=profile)
        h.take_off(4.)
        h.fly(2. + waits_s)
        h.flight.action("cruise", True)
        top = 0.
        for r in (*h.fly(75, **keys), *h.fly(15), *h.back()):
            top = max(top, r["altitude_m"])
            assert r["altitude_m"] > top - 12. and r["phase"] == "flying"
        assert h.now["flight_regime"] == "hover"


@pytest.mark.parametrize("wind_mps, to_deg", [(0., 0.), (6., 270.), (9., 225.), (15., 270.)])
def test_an_air_taxi_that_turns_from_t_on_speeds_up_all_the_same(hand, wind_mps, to_deg):
    # Its rotors gave their all for the turn, and its nacelles went forward without the speed for it: it came down to the ground.
    to = math.radians(to_deg)
    h = hand("projectairsim_airtaxi", (wind_mps * math.cos(to), wind_mps * math.sin(to), 0.))
    h.take_off(4.)
    h.flight.action("cruise", True)
    way = h.fly(90, right=1.)
    assert way.turned > 90. and way.end["flight_regime"] == "cruise"
    risen = next(i for i, r in enumerate(way) if r["altitude_m"] > 29.)
    assert min(r["altitude_m"] for r in way[risen:]) > 21.


def test_a_return_that_is_cancelled_under_the_ceiling_does_not_leave_it_there(hand):
    # Home it goes at the height it has. From 596 m on that was more than a flight by hand may rise to: it stood there, and the
    # screen said that it climbs over hills and buildings.
    h = hand("joby_s4", site=dict(FLAT, ceiling_m=600.))
    h.take_off()
    h.to_the_wing()
    h.fly(200, until=lambda s: s["altitude_m"] > 588., climb=1.)
    h.fly(8)
    h.flight.action("return")
    assert h.fly(60, until=lambda s: s["phase"] == "return_travel").end["altitude_m"] > 590.
    h.fly(3)
    h.flight.action("cancel_assist")
    away = h.fly(60)
    assert away.end["flight_regime"] == "cruise" and not away.end.get("climbs_over") and over_ground(away.end) > 40.


def test_a_wind_too_gusty_for_its_wing_is_said(hand):
    h = hand("amvlab_evtol", (0., 12., 0.), profile="veer")
    h.take_off()
    with pytest.raises(ValueError, match="바람 변화가 순항 한계"):
        h.flight.action("cruise", True)
    blows(h, 12, 270)
    h.to_the_wing()
    h.fly(10)
    blows(h, 15, 270, "veer")
    waits = h.fly(70, until=lambda s: s["flight_regime"] == "hover")
    assert waits.end["stays_for"] == "gusty_wind" and waits.end["phase"] == "flying"
    assert min(r["altitude_m"] for r in waits) > 20.
    # Home it still comes, on its wing and higher than usual.
    h.fly(10)
    assert math.hypot(h.now["north_m"], h.now["east_m"]) > 800.
    h.flight.action("return")
    home = h.fly(700, until=lambda s: s["phase"] == "ready")
    assert home.end["grounded"] and math.hypot(home.end["north_m"], home.end["east_m"]) < 4.5, "beside the middle of its pad in this wind"
    assert max(r["altitude_m"] for r in home) > 60.


@pytest.mark.parametrize("craft", ["amvlab_evtol", "kp2a"])
def test_a_wind_set_by_hand_does_not_take_the_air_from_a_wing_at_once(hand, craft):
    # From 12 m/s on the nose to 9 m/s from behind in one step: an AMVLab fell by 28 m, to a metre above the ground.
    h = hand(craft, (-12., 0., 0.))
    h.take_off()
    h.to_the_wing()
    h.fly(10)
    blows(h, 9, 180)
    after = h.fly(60)
    assert after.moved("altitude_m") < 5.
    assert after[1]["wind"]["speed_mps"] > 11. and after.end["wind"]["speed_mps"] == pytest.approx(9.)


@pytest.mark.parametrize("blows_to", [60, 300])
def test_a_wind_from_behind_the_beam_does_not_hold_a_kp2a_down(hand, blows_to):
    # Its nose found no way that suited: it hung in the air for minutes and came down on the ground with T still on.
    wind = (15. * math.cos(math.radians(blows_to)), 15. * math.sin(math.radians(blows_to)), 0.)
    h = hand("kp2a", wind, site=dict(FLAT, terrain=rise(lambda north, east: 300. if north > 1500. else 0.)))
    h.take_off(climb=0.)
    h.flight.action("cruise", True)
    up = h.fly(40)
    assert up.end["altitude_m"] > 100. and min(r["altitude_m"] for r in up) > 2.
    away = h.fly(110, until=lambda s: over_ground(s) > 20.)
    assert over_ground(away.end) > 20. and away.end["altitude_m"] > 300.
    assert abs((away.end["heading_deg"] + 180.) % 360. - 180.) < 15., "with its nose where it was"


@pytest.mark.parametrize("craft", ["joby_s4", "amvlab_evtol", "projectairsim_airtaxi"])
def test_it_comes_down_on_the_pad_when_the_wind_has_turned_since(hand, craft):
    # What it had learnt of the first wind pushed it off in the second: they touched the ground up to 34 m beside the pad, or
    # swung over it until the battery was empty.
    h = hand(craft, (0., 12., 0.))
    h.take_off()
    h.to_the_wing()
    h.fly(30)
    h.back()
    h.fly(20)
    h.flight.action("return")
    h.fly(400, until=lambda s: s["phase"] == "return_travel" and math.hypot(s["north_m"], s["east_m"]) < 30.)
    blows(h, 15, 60, "gust")
    home = h.fly(200, until=lambda s: s["phase"] == "ready")
    assert home.end["grounded"] and math.hypot(home.end["north_m"], home.end["east_m"]) < 3.


def test_a_long_way_down_ends_over_the_pad(hand):
    # Nothing holds it there while it sinks fast: the gusts carried a Joby S4 112 m away.
    h = hand("joby_s4", (12., -9., 0.), profile="gust", site=dict(FLAT, return_altitude_m=400.))
    h.take_off()
    h.to_the_wing()
    h.fly(30)
    h.flight.action("return")
    home = h.fly(900, until=lambda s: s["phase"] == "ready")
    assert max(r["altitude_m"] for r in home) > 390.
    assert home.end["grounded"] and math.hypot(home.end["north_m"], home.end["east_m"]) < 3.


def test_the_ground_beside_the_way_home_counts_too(hand):
    # A ridge that comes within 60 m of the straight way, but not onto it.
    def ridge(north, east):
        return 260. if 1500. <= north <= 2600. and east >= 100. else 0.
    h = hand("kp2a", site=dict(FLAT, terrain=rise(ridge)))
    h.take_off()
    h.to_the_wing()
    h.fly(150, until=lambda s: s["north_m"] > 3300.)
    h.back()
    h.fly(5)
    h.flight.action("return")
    home = h.fly(500, until=lambda s: s["phase"] == "ready")
    assert home.end["grounded"]
    past = [r for r in home if 1500. < r["north_m"] < 2600. and r["phase"] == "return_travel"]
    assert past and min(r["altitude_m"] for r in past) > 260.


def test_a_tower_beside_the_place_where_it_brakes_is_flown_over(hand):
    # Called back to its rotors it goes where its nose points, not where the wind from the side had pushed it: into a tower.
    tower = {"label": "탑", "footprint": [[780., -190.], [940., -190.], [940., -110.], [780., -110.]], "height_m": 150.}
    h = hand("kp2a", (0., 14., 0.), site=dict(FLAT, buildings=[tower], terrain=rise(lambda north, east: 0.)))
    h.take_off()
    h.to_the_wing()
    h.fly(150, until=lambda s: s["north_m"] > 3500.)
    h.back()
    h.flight.action("return")
    home = h.fly(500, until=lambda s: s["phase"] in ("ready", "collision"))
    assert home.end["phase"] == "ready"
    assert max(r["altitude_m"] for r in home) > 175.


def test_no_landing_on_a_roof_from_the_wing(hand):
    hall = {"label": "물류센터", "footprint": [[1400., -500.], [2600., -500.], [2600., 500.], [1400., 500.]], "height_m": 18.}
    h = hand("joby_s4", site=dict(FLAT, buildings=[hall]))
    h.take_off()
    h.to_the_wing()
    h.fly(60, until=lambda s: s["north_m"] > 1300.)
    h.flight.action("land")
    stopped = h.fly(90, until=lambda s: s["phase"] != "landing").end
    assert stopped["phase"] == "flying" and stopped["stays_for"] == "roof_below" and stopped["north_m"] > 1400.
    with pytest.raises(ValueError, match="아래에 건물"):
        h.flight.action("land")
    assert h.now["obstacle"] is None
    h.flight.action("return")
    assert h.fly(500, until=lambda s: s["phase"] == "ready").end["grounded"]


def test_t_is_taken_as_soon_as_the_take_off_is_over_in_a_gusty_wind_too(hand):
    # A KP2A that turns its nose there sags by a foot.
    h = hand("kp2a", (9., 0., 0.), profile="veer")
    h.flight.action("takeoff")
    h.fly(40, until=lambda s: s["phase"] == "flying")
    for _ in range(12):
        low = min(r["altitude_m"] for r in h.fly(1., yaw=1.))
    assert low > 2.5
    h.flight.action("cruise", True)
    assert h.now["cruise_requested"] or h.fly(.1).end["cruise_requested"]


@pytest.mark.parametrize("craft", CRAFT)
def test_a_turn_into_a_steep_hill_waits_until_it_can_be_climbed_over(hand, craft):
    # Straight on and along the whole turn the way was free. In the middle of the turn its nose stood in front of the hill, and
    # it flew into the slope, however it climbed and braked.
    hill = rise(lambda north, east: 330. * math.exp(-((north - 1900.) ** 2 + (east - 1100.) ** 2) / (2 * 330. ** 2)))
    for turns_at_m in (500., 800., 1100.):
        h = hand(craft, site=dict(FLAT, terrain=hill))
        h.take_off()
        h.to_the_wing()
        h.fly(60, until=lambda s: s["north_m"] > turns_at_m)
        north, east = h.now["north_m"], h.now["east_m"]
        towards = math.degrees(math.atan2(1100. - east, 1900. - north))
        h.fly(40, until=lambda s: s["heading_deg"] % 360. > towards or s["phase"] == "collision", yaw=1.)
        h.fly(90, until=lambda s: s["phase"] == "collision")
        assert h.now["obstacle"] is None, turns_at_m


@pytest.mark.parametrize("craft, profile", [("amvlab_evtol", "veer"), ("amvlab_evtol", "gust"), ("joby_s4", "veer")])
def test_a_landing_in_a_wind_that_never_lets_it_stand_still_takes_that_place_for_its_pad(hand, craft, profile):
    # It went down only in the moments in which it stood still. That took minutes, and it came down 180 to 260 m away. With
    # the wind on its nose it climbed back again and again, as if it were still coming from the wing.
    h = hand(craft)
    h.take_off()
    h.to_the_wing()
    h.back()
    blows(h, 15, 0, profile)
    h.fly(30, climb=1.)
    h.flight.action("land")
    down = h.fly(200, until=lambda s: s["phase"] == "ready")
    assert down.end["phase"] == "ready"
    assert math.hypot(down.end["north_m"] - down[0]["north_m"], down.end["east_m"] - down[0]["east_m"]) < 20.


@pytest.mark.parametrize("wall_m", [1100., 1400., 1700.])
def test_what_has_to_be_climbed_over_comes_before_a_turn_and_more_speed(hand, wall_m):
    # In the middle of its change the air taxi has its nose down: in a full turn it sank with 4 m/s of climb asked for, and flew
    # into a hill of 110 m from 1000 to 1800 m away.
    hill = rise(lambda north, east: 110. if east > wall_m else 0.)
    h = hand("projectairsim_airtaxi", (0., 9., 0.), site=dict(FLAT, terrain=hill))
    h.take_off()
    h.flight.action("cruise", True)
    h.fly(60, until=lambda s: over_ground(s) > 24.)
    h.fly(60, until=lambda s: 85. < s["heading_deg"] < 180., yaw=1.)
    way = h.fly(90, until=lambda s: s["phase"] == "collision" or s["east_m"] > wall_m + 300.)
    assert way.end["obstacle"] is None and way.end["phase"] == "flying"
    assert way.end["east_m"] > wall_m + 300. and way.end["altitude_m"] > 120.


def test_a_kp2a_that_climbs_on_its_way_keeps_its_nose_there(hand):
    # With the wind from behind the beam it turned into the wind to climb, 48 degrees off its way between the towers of a city.
    h = hand("kp2a", (9. * math.cos(math.radians(61.)), 9. * math.sin(math.radians(61.)), 0.))
    h.take_off()
    h.flight.action("cruise", True)
    h.fly(120, until=lambda s: over_ground(s) > 5.)
    way = h.fly(20, climb=1.)
    assert way.moved("altitude_m") > 40.
    assert max(abs((r["heading_deg"] + 180.) % 360. - 180.) for r in way) < 15.


@pytest.mark.parametrize("called_home", [False, True])
def test_a_kp2a_comes_down_while_its_battery_still_carries_it(hand, called_home):
    # Its rotors feel the voltage. It landed by itself at 4 % like the others, whose battery is an estimate, and fell from 12 %
    # on: onto the ground with 7 m/s, or beside the pad, where the way home never ended.
    h = hand("kp2a")
    h.take_off()
    h.flight.action("cruise", True)
    h.fly(2)
    h.back()
    h.fly(700, until=lambda s: s["battery_pct"] < 24.)
    h.to_the_wing()
    if called_home:
        h.flight.action("return")
    down = h.fly(500, until=lambda s: s["phase"] in ("ready", "collision"), **({} if called_home else {"yaw": .5}))
    assert down.end["phase"] == "ready" and down.end["grounded"]
    assert next(r for r in down if r["phase"] == "landing")["stays_for"] == "low_battery"
    assert min(r["climb_mps"] for r in down if r["altitude_m"] < 2.) > -2.5
    assert down.end["battery_pct"] > 8.


@pytest.mark.parametrize("later_s", [0., 6., 12., 18.])
def test_a_gust_does_not_carry_it_along_the_ground(hand, later_s):
    # Wind of 22 m/s lifts an air taxi that stands on its wheels: still on its way down, it slid 17 m off the pad.
    h = hand("projectairsim_airtaxi")
    h.take_off()
    h.to_the_wing()
    h.back()
    h.flight.action("return")
    h.fly(300, until=lambda s: s["phase"] == "return_descend" and s["altitude_m"] < 12.)
    h.fly(later_s)
    blows(h, 15, 298, "veer")
    down = h.fly(400, until=lambda s: s["phase"] == "ready")
    assert down.end["phase"] == "ready"
    touched = next(r for r in down if r["altitude_m"] < .05)
    assert math.hypot(down.end["north_m"] - touched["north_m"], down.end["east_m"] - touched["east_m"]) < 2.


def test_a_strong_wind_from_the_side_does_not_keep_it_from_going_home():
    """Carried along faster than 2 m/s it counted as still braking, and the way home never began."""
    hand = Hand('projectairsim_airtaxi', wind=(0., 18., 0.), profile='steady')
    hand.take_off(climb=8.)
    hand.fly(30)
    assert over_ground(hand.now) > 2.
    hand.flight.action('return')
    assert hand.fly(120, until=lambda state: state['phase'] == 'return_travel').end['phase'] == 'return_travel'
