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


def on_the_way(seen, aircraft, second):
    """What is told of an aircraft from its touchdown until it stands: since when it rolls, who was in its way until then, and the
    robots that came for it."""
    job = aircraft.ground
    if aircraft.phase != 'gate_in' or job is None:
        return
    seen.setdefault('down', second)
    if job.get('equipment'):
        seen.setdefault('robots', {}).setdefault(job['equipment'], second)
    if aircraft.speed_mps > .1:
        seen.setdefault('rolls', second)
    if 'rolls' not in seen and job.get('authority'):
        seen.setdefault('blocked', set()).update(job['authority'].blocked_by)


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
    foreseen, off_m, landed, set_off = [], [], {}, {}
    comes_down, stood, off_s = {}, {}, []
    try:
        for second in range(1, MINUTES*60+1):
            engine.advance_playback(opens+second)
            air = {}
            for aircraft in engine.aircraft.values():
                assert not aircraft.failed, engine.problems
                flight = aircraft.flight and aircraft.flight['flight_id']
                if aircraft.phase == 'gate_out' and aircraft.speed_mps > .1:
                    set_off.setdefault((aircraft.aircraft_id, flight), second)
                if aircraft.airborne:
                    left.add(flight)
                    air[flight] = aircraft
                    waited[flight] = waited.get(flight, 0) + (aircraft.hold is not None)
                    stood[flight] = stood.get(flight, 0) + (aircraft.hold is not None and aircraft.speed_mps < 1.5)
                    if second % 10 == 0 and aircraft.phase in ('descent', 'hold', 'hold_return'):
                        comes_down.setdefault(flight, []).append((second-stood[flight]+engine._remaining_native(aircraft)))
                elif flight in left:
                    if flight not in down:
                        off_s += [due_s-(second-stood[flight]) for due_s in comes_down.get(flight, ())]
                    down.add(flight)
                    on_the_way(landed.setdefault(flight, {}), aircraft, second)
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
    return dict(nearest=nearest, too_near=too_near, left=left, down=down, waited=waited, off_m=sorted(off_m), landed=landed, set_off=set_off,
                off_s=sorted(off_s))


def test_nobody_comes_near_another_and_nobody_waits_for_ever(flown):
    left, down, waited = flown['left'], flown['down'], flown['waited']
    print(f"{len(left)} left, {len(down)} came down, nearest {flown['nearest']:.0f} m, {flown['too_near']} s too near, "
          f"longest wait {max(waited.values())} s")
    assert len(left)+len(down) >= 47 and len(down) >= 17
    assert flown['nearest'] > 30, 'two came too near'
    assert flown['too_near'] < 30, 'seconds with less than 120 m across and 45 m up between two'
    assert max(waited.values()) < 600, 'somebody waits in the air for ever'


def test_who_has_landed_leaves_the_pad_first(flown):
    landed = {flight: seen for flight, seen in flown['landed'].items() if 'rolls' in seen}
    stood = sorted(seen['rolls']-seen['down'] for seen in landed.values())
    print(f'{len(landed)} rolled off their pad after {stood} s')
    assert len(landed) >= 15 and max(stood) < 300
    stuck = [flight for flight, seen in flown['landed'].items() if 'rolls' not in seen and seen.get('down', MINUTES*60) < MINUTES*60-300]
    assert not stuck, f'{stuck} never leave their pad'
    for flight, seen in landed.items():
        late = {one for (one, _), second in flown['set_off'].items()
                if one in seen.get('blocked', ()) and seen['down']+1 < second < seen['rolls']}
        assert not late, f'{late} set out after the touchdown of {flight} and kept it on its pad'
    assert all(len(seen.get('robots', ())) <= 1 for seen in landed.values()), 'the robot was sent home and another one called'


def test_an_arrival_comes_down_when_it_is_foreseen(flown):
    """The order over the deck and the reports on the charge hang on the time that is left. The way through the bay was counted twice
    until 2026-12-28, and arrivals with enough charge were reported as short of it."""
    off_s = flown['off_s']
    low, half, high = (off_s[round(part*(len(off_s)-1))] for part in (.1, .5, .9))
    print(f'{len(off_s)} times until the touchdown: off by {half:.0f} s in the middle, {low:.0f} to {high:.0f} s for eight of ten')
    assert len(off_s) > 300
    assert abs(half) < 30 and low > -60 and high < 60


def test_the_forecast_follows_every_rule_of_the_pilot(flown):
    off_m = flown['off_m']
    half, most, all_ = (off_m[round(part*(len(off_m)-1))] for part in (.5, .9, 1.))
    print(f'{len(off_m)} places {LOOKS_AHEAD_S} s ahead: off by {half:.0f} m in the middle, 90 % within {most:.0f} m, all {all_:.0f} m')
    assert len(off_m) > 500
    assert half < 35 and most < 90 and all_ < 250, 'the way ahead leaves out something that the pilot does'


@pytest.mark.parametrize('beside_m, left_m', [(140., 5.), (140., -20.), (-90., 40.), (60., 300.)])
def test_beside_its_leg_an_aircraft_is_foreseen_from_where_it_is(beside_m, left_m):
    """One that braked on straight past a bend stands beside its leg. It was foreseen at the beginning of the next leg at once,
    140 m away, and went on before somebody had passed."""
    from foundation.native import load
    from solutions.aam.integrated_operations.mission import route_eta
    parts = load('mission_phases')
    east_m = METRES*math.cos(math.radians(37.5))
    at = lambda north, east: (37.5+north/METRES, 127.+east/east_m, 450.)
    route = parts.Route('beside', [parts.Phase('cruise', '', [at(0., -1300.), at(0., 0.)], 60., 40.),
                                   parts.Phase('descent', '', [at(0., 0.), at(400., 130.), at(800., 130.)], 90., 10.)],
                        {}, {}, 'front_tilt1600')
    north, east = -beside_m, -left_m
    way = route_eta.flown_path(route, {}, 150., first_index=0, segment_index=0, position=at(north, east),
                               velocity=[0., 15., 0.], heading=90., tilt_deg=0.)
    places = [(seconds, (place[0]-37.5)*METRES, (place[1]-127.)*east_m) for seconds, place in way]
    assert math.hypot(places[0][1]-north, places[0][2]-east) < 1.
    for before, after in zip(places, places[1:]):
        flown_m = math.hypot(after[1]-before[1], after[2]-before[2])
        assert flown_m <= 18.*(after[0]-before[0])+1., f'{flown_m:.0f} m between {before[0]:.0f} and {after[0]:.0f} s'
    assert math.hypot(places[-1][1]-800., places[-1][2]-130.) < 5., 'it reaches the end of its route'


@pytest.fixture(scope='module')
def closed_pads():
    """Somebody has the turn to land when its pad closes: at one vertiport that one alone, at the other one all of them.

    The third answer is the pads that those had who set out for the first vertiport after that."""
    all_close, one_closes = day.day_file('deck_turns').PORTS
    engine = crowd()
    operators, opens = engine.vertiport_operators, engine.time_s
    cases, before, pads = {one_closes: {}, all_close: {}}, set(), {}
    try:
        for second in range(1, 45*60+1):
            engine.advance_playback(opens+second)
            for aircraft in engine.aircraft.values():
                assert not aircraft.failed, engine.problems
                flight, permit = aircraft.flight, aircraft.clearance
                if flight and flight['destination'] == one_closes:
                    if 'at' not in cases[one_closes]:
                        before.add(flight['flight_id'])
                    elif flight['flight_id'] not in before:
                        pads.setdefault(flight['flight_id'], flight['arrival_fato'])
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
    return cases[one_closes], cases[all_close], pads


def test_a_landing_finds_another_pad_when_its_own_closes(closed_pads):
    case = closed_pads[0]
    print(case)
    assert case['on'] != case['pad'], 'it came down on the closed pad'
    assert case['down']-case['at'] < 300, 'it hung over the closed pad'


def test_nobody_sets_out_for_a_closed_pad_while_another_one_is_open(closed_pads):
    shut, _, pads = closed_pads
    print(shut['pad'], pads)
    assert pads and shut['pad'] not in pads.values()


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


@pytest.mark.parametrize('later_s', [0, 2, 3])
def test_who_comes_round_the_last_corner_waits_for_who_climbs_before_it(later_s):
    """Two flights alone, days/last_corner.py: 21, 30 and 38 m apart before 2026-12-28."""
    scene = day.day_file('last_corner')
    given = scene.given

    def later(arguments):
        arguments = given(arguments)
        climbs = next(flight for flight in arguments['schedule']['flights'] if flight['origin'] == scene.CLIMBS_FROM)
        climbs.update({name: value+later_s for name, value in climbs.items() if name in scene.TIMES})
        return arguments

    scene.given = later
    try:
        engine = day.compose(day.ROOT, scene)
    except (OSError, RuntimeError) as error:
        pytest.skip(f'the flight libraries are not built: {error}')
    opens, nearest = engine.time_s, math.inf
    try:
        for second in range(1, scene.MINUTES*60+1):
            engine.advance_playback(opens+second)
            assert not any(aircraft.failed for aircraft in engine.aircraft.values()), engine.problems
            air = [(one.latitude, one.longitude, one.altitude) for one in engine.aircraft.values() if one.airborne]
            if len(air) == 2:
                nearest = min(nearest, math.hypot(across(*air), air[0][2]-air[1][2]))
    finally:
        engine.close()
    print(f'{nearest:.0f} m')
    assert nearest < 400, 'they do not meet at all'
    assert nearest > 60, 'two came too near'
