"""How long a leg takes and what it costs the battery, by the form of its way. The numbers are worked out by hand."""
import math

import pytest

from models import rotation_estimate

KM = 1 / 111.19492664455873  # degrees of latitude: a kilometre on the sphere the distances are measured on
SURVEYED = dict(takeoff_s=60, landing_s=80, climb_s=46.1, cruise_s=0., descent_s=45.1, air_s=241.2, airborne_reference_s=91.2, surveyed=True)
TEN_KM = (.8, 10., .8, 0, 0)


def shape(*steps):
    """The shape of a way that flies these (kilometres, course) one after the other near the equator, where a degree is a degree."""
    north = east = 0.
    path, places = ['p0'], {'p0': (0., 0.)}
    for n, (length, course) in enumerate(steps, 1):
        north, east = north + length * math.cos(math.radians(course)), east + length * math.sin(math.radians(course))
        path.append(f'p{n}')
        places[f'p{n}'] = north * KM, east * KM
    return rotation_estimate.geometry(path, places)


def flown_s(leg):
    return leg['takeoff_s'] + leg['air_s'] + leg['landing_s']


def test_a_way_is_climbed_cruised_and_descended_along_its_curves():
    assert shape((4, 0), (6, 0), (4, 0)) == pytest.approx((.8, 12.4, .8, 0, 0), abs=1e-4)
    # a turn the pilot rounds off by itself, and one of 60 degrees along a curve of 2 km: two places with 30 degrees each
    assert shape((5, 0), (5, 35)) == pytest.approx((.8, 8.4, .8, 0, 0), abs=1e-3)
    saved = 2 * (2 * math.tan(math.radians(30)) - 2 * 2 * math.tan(math.radians(15)))
    assert shape((5, 0), (5, 60)) == pytest.approx((.8, 8.4 - saved, .8, 0, 0), abs=1e-3)
    # a corner beside a pad, without room for a curve, ends the climb or begins the descent, and there it is too near the pad as
    # well; one far from it does not
    assert shape((2, 0), (6, 90)) == pytest.approx((2., 5.2, .8, 1, 0), abs=1e-3)
    assert shape((6, 0), (2, 90)) == pytest.approx((.8, 5.2, 2., 1, 1), abs=1e-3)
    assert shape((3, 0), (6, 150)) == pytest.approx((.8, 7.4, .8, 1, 0), abs=1e-3)
    # links that end where the climb does are not cut: there is no cruise
    assert shape((.9, 0), (.9, 0)) == pytest.approx((.9, 0., .9, 0, 0), abs=1e-4)
    assert rotation_estimate.geometry(('p0', 'p1'), dict(p0=(0., 0.), p1=(1., 1.))) is None
    assert rotation_estimate.geometry(('p0', 'lost', 'p1'), dict(p0=(0., 0.), p1=(1., 1.))) is None


def test_places_outside_the_criteria_are_counted():
    # 60 degrees after 3 km and 1 km before the next turn of 30: no room for the curve, and the second turn is too near as well
    assert shape((3, 0), (1, 60), (4, 90))[3:] == (1, 1)
    # nothing but a sharp turn: no curve is laid over 120 degrees
    assert shape((8, 0), (8, 150))[3:] == (1, 0)
    # a turn right behind the climb costs nothing, the aircraft is still slow
    assert shape((1.1, 0), (6, 30))[3:] == (0, 0)


def test_the_time_is_that_of_the_phases_and_a_wait_over_the_deck():
    leg = rotation_estimate.estimate(SURVEYED, TEN_KM, 4, 'kp2a_tilt')
    # 60 up, .8 km of climb at 75 s/km, 35 + 10 x 15.6 of cruise, 105 + .8 x 30 down to the deck, 80 + 13 to the pad, 100 of wait
    assert flown_s(leg) == 60 + 60 + 191 + 129 + 93 + rotation_estimate.WAIT_ALLOWANCE_S
    assert (leg['takeoff_s'], leg['climb_s'], leg['descent_s'], leg['landing_s']) == (60, 60., 129., 93)
    # KP-2A does not get onto its wing on two kilometres, the others do; a cabin flies like the airframe whose model it has
    assert flown_s(rotation_estimate.estimate(SURVEYED, (.8, 2., .8, 0, 0), 4, 'kp2a_tilt')) == 60 + 60 + 125 + 129 + 93 + 100
    assert flown_s(rotation_estimate.estimate(SURVEYED, (.8, 2., .8, 0, 0), 4, 'joby_tilt6')) == 60 + 60 + 76 + 129 + 93 + 100
    for seats in (2, 6):
        assert flown_s(rotation_estimate.estimate(SURVEYED, TEN_KM, seats, 'quad_tilt1600')) == 60 + 60 + 215 + 129 + 93 + 100
    # without a cruise nobody has to get onto the wing
    assert flown_s(rotation_estimate.estimate(SURVEYED, (.9, 0., .9, 0, 0), 4, 'kp2a_tilt')) == math.ceil(60 + 67.5 + 132 + 93 + 100)


def test_every_place_outside_the_criteria_takes_time():
    plain = flown_s(rotation_estimate.estimate(SURVEYED, TEN_KM, 4, 'joby_tilt6'))
    assert flown_s(rotation_estimate.estimate(SURVEYED, (.8, 10., .8, 2, 3), 4, 'joby_tilt6')) == plain + 2 * 39 + 3 * 15


def test_a_deck_nobody_has_surveyed_takes_the_median_of_all():
    low = dict(SURVEYED, takeoff_s=13.7, landing_s=22.8)
    del low['surveyed']
    leg = rotation_estimate.estimate(low, TEN_KM, 4, 'kp2a_tilt')
    assert (leg['takeoff_s'], leg['landing_s']) == (65, 100)
    high = rotation_estimate.estimate(dict(low, takeoff_s=150.5, landing_s=270.), TEN_KM, 4, 'kp2a_tilt')
    assert (high['takeoff_s'], high['landing_s']) == (150.5, 270.)


def test_the_battery_holds_the_flight_and_a_longer_wait_on_the_rotors():
    leg = rotation_estimate.estimate(SURVEYED, TEN_KM, 4, 'kp2a_tilt')
    load = (1 + 90 * (4 / (150 / 110) - 2) / 1600) ** 1.5  # a full cabin against the reference load
    used = .8 + load * (.0771 * (flown_s(leg) - 100) - .214 * 11.6)
    wait = load * 320 / 110 * 100 * rotation_estimate.WAIT_IN_PACK_S / 3600
    assert leg['energy_kwh'] == pytest.approx(150 * used / 100)
    assert leg['fixed_kwh'] == pytest.approx(150 * .008)
    assert leg['contingency_pct'] == pytest.approx(wait)
    assert leg['required_pct'] == pytest.approx(20 + used + wait) and 78 < leg['required_pct'] < 79


def test_a_longer_stated_time_stays_and_holds_the_wait_already():
    stated = dict(SURVEYED, air_s=860.)
    leg = rotation_estimate.estimate(stated, TEN_KM, 4, 'kp2a_tilt')
    assert flown_s(leg) == 1000.
    load = (1 + 90 * (4 / (150 / 110) - 2) / 1600) ** 1.5
    assert leg['energy_kwh'] == pytest.approx(1.5 * (.8 + load * (.0771 * 900 - .214 * 11.6)))


def test_a_cabin_without_a_model_flies_like_the_airframe_of_its_pack():
    for seats, model in ((2, 'quad_tilt1600'), (4, 'kp2a_tilt'), (6, 'amvlab_tilt8')):
        named, plain = (rotation_estimate.estimate(SURVEYED, TEN_KM, seats, family) for family in (model, None))
        assert (named['air_s'], named['energy_kwh']) == (plain['air_s'], plain['energy_kwh'])
        assert plain['contingency_pct'] == 0. and plain['required_pct'] < named['required_pct']
