"""Take-offs and landings over one deck take turns, flown with the flight models.

The pads of a vertiport lie 34 to 48 m apart, so one movement beside another comes too near. Before 2026-12-27 pairs passed each
other within 30 m, and those who waited for each other waited for ever. Who goes first is decided by the ways the pilots will
fly, so these have to tell where everybody really is a while later.
"""
import math
from pathlib import Path
import sys

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import day  # noqa: E402

METRES = 111320.
MINUTES = 50
LOOKS_AHEAD_S = 30


def across(one, other):
    return math.hypot((one[0]-other[0])*METRES, (one[1]-other[1])*METRES*math.cos(math.radians(one[0])))


def told_to_give_way(aircraft):
    told = aircraft.instruction or {}
    return aircraft.hold is not None or bool(told.get('action') or told.get('right_m')) or (told.get('speed_factor') or 1.) < 1.


def way_ahead(engine, aircraft):
    """Where it will be after LOOKS_AHEAD_S when nobody tells it anything, by the forecast."""
    from solutions.aam.integrated_operations.mission import route_eta
    seen = aircraft.telemetry
    way = route_eta.flown_path(
        aircraft.route, engine.pilots.policy, LOOKS_AHEAD_S+10., first_index=aircraft.index,
        segment_index=seen.get('segment_index') or 0, position=(aircraft.latitude, aircraft.longitude, aircraft.altitude),
        velocity=seen['velocity_ned_mps'], heading=aircraft.heading, tilt_deg=seen.get('tilt_deg'))
    for (before_s, before), (after_s, after) in zip(way, way[1:]):
        if before_s <= LOOKS_AHEAD_S < after_s:
            part = (LOOKS_AHEAD_S-before_s)/(after_s-before_s)
            return [a+(b-a)*part for a, b in zip(before, after)]
    return None


def crowd(**psu):
    flown_day = day.day_file('deck_turns')
    if psu:
        flown_day.POLICY = {'psu': psu}
    try:
        return day.compose(day.ROOT, flown_day)
    except (OSError, RuntimeError) as error:
        pytest.skip(f'the flight libraries are not built: {error}')


@pytest.fixture(scope='module')
def flown():
    engine = crowd()
    opens, nearest, too_near, left, down, waited = engine.time_s, math.inf, 0, set(), set(), {}
    foreseen, off_m = [], []
    try:
        for second in range(1, MINUTES*60+1):
            engine.advance_playback(opens+second)
            air = {}
            for aircraft in engine.aircraft.values():
                assert not aircraft.failed, engine.problems
                flight = aircraft.flight and aircraft.flight['flight_id']
                if aircraft.airborne:
                    left.add(flight)
                    air[flight] = aircraft
                    waited[flight] = waited.get(flight, 0) + (aircraft.hold is not None)
                elif flight in left:
                    down.add(flight)
            places = [(one.latitude, one.longitude, one.altitude) for one in air.values()]
            for at, one in enumerate(places):
                for other in places[at+1:]:
                    up, apart = abs(one[2]-other[2]), across(one, other)
                    nearest = min(nearest, math.hypot(apart, up))
                    too_near += up < 45 and apart < 120
            free = {flight for flight, aircraft in air.items() if not told_to_give_way(aircraft)}
            foreseen = [look for look in foreseen if look[0] in free]
            off_m += [across(place, (air[flight].latitude, air[flight].longitude))
                      for flight, due, place in foreseen if due == second]
            foreseen = [look for look in foreseen if look[1] > second]
            if second % 10 == 0:
                for flight in sorted(free):
                    if air[flight].phase in ('climb', 'cruise') and (place := way_ahead(engine, air[flight])):
                        foreseen.append((flight, second+LOOKS_AHEAD_S, place))
    finally:
        engine.close()
    return dict(nearest=nearest, too_near=too_near, left=left, down=down, waited=waited, off_m=sorted(off_m))


def test_nobody_comes_near_another_and_nobody_waits_for_ever(flown):
    left, down, waited = flown['left'], flown['down'], flown['waited']
    print(f"{len(left)} left, {len(down)} came down, nearest {flown['nearest']:.0f} m, {flown['too_near']} s too near, "
          f"longest wait {max(waited.values())} s")
    assert len(left) >= 28 and len(down) >= 19
    assert flown['nearest'] > 30, 'two came too near'
    assert flown['too_near'] < 30, 'seconds with less than 120 m across and 45 m up between two'
    assert max(waited.values()) < 600, 'somebody waits in the air for ever'


def test_the_forecast_follows_every_rule_of_the_pilot(flown):
    off_m = flown['off_m']
    half, most, all_ = (off_m[round(part*(len(off_m)-1))] for part in (.5, .9, 1.))
    print(f'{len(off_m)} places {LOOKS_AHEAD_S} s ahead: off by {half:.0f} m in the middle, 90 % within {most:.0f} m, all {all_:.0f} m')
    assert len(off_m) > 500
    assert half < 35 and most < 90 and all_ < 250, 'the way ahead leaves out something that the pilot does'


@pytest.fixture(scope='module')
def closed_pads():
    """Somebody has the turn to land when its pad closes: at one vertiport that one alone, at the other one all of them."""
    all_close, one_closes = day.day_file('deck_turns').PORTS
    engine = crowd()
    operators, opens = engine.vertiport_operators, engine.time_s
    cases = {one_closes: {}, all_close: {}}
    try:
        for second in range(1, 45*60+1):
            engine.advance_playback(opens+second)
            for aircraft in engine.aircraft.values():
                assert not aircraft.failed, engine.problems
                flight, permit = aircraft.flight, aircraft.clearance
                case = cases.get(flight['destination']) if flight and permit is not None else None
                if case is None:
                    continue
                if not case and aircraft.airborne:
                    aircraft.energy.soc_pct = 100.  # it is the pad that it lacks, not the charge
                    if permit.final_authorized_s is None:
                        continue
                    port, case['flight'], case['pad'], case['at'] = flight['destination'], flight['flight_id'], permit.fato, second
                    for pad in operators.resource_ids(port, 'fato') if port == all_close else [permit.fato]:
                        operators.set_operational_state(port, 'fato', pad, 'maintenance', now_s=engine.time_s)
                elif case and case['flight'] == flight['flight_id'] and not aircraft.airborne and 'down' not in case:
                    case.update(down=second, on=flight['arrival_fato'], charge=aircraft.energy.soc_pct)
            if all('down' in case for case in cases.values()):
                break
    finally:
        engine.close()
    return cases[one_closes], cases[all_close]


def test_a_landing_finds_another_pad_when_its_own_closes(closed_pads):
    case = closed_pads[0]
    print(case)
    assert case['on'] != case['pad'], 'it came down on the closed pad'
    assert case['down']-case['at'] < 300, 'it hung over the closed pad'


def test_with_every_pad_closed_it_lands_before_its_reserve_is_gone(closed_pads):
    case = closed_pads[1]
    print(case)
    assert case['charge'] < 30., 'it did not wait for a pad to open'
    assert case['charge'] > 10., 'it hung there until its charge was all but gone'


def test_they_land_by_the_clock_too():
    """Without predicted times nobody landed that gets its stand after the touchdown: the rule waited for the stand first."""
    engine = crowd(predictive_arrivals=False)
    opens, left = engine.time_s, set()
    try:
        for second in range(1, 30*60+1):
            engine.advance_playback(opens+second)
            air = {aircraft.flight['flight_id'] for aircraft in engine.aircraft.values() if aircraft.airborne}
            if left-air:
                return
            left |= air
    finally:
        engine.close()
    pytest.fail(f'{len(left)} left and nobody came down')
