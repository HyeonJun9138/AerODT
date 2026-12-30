"""mission/aam_practice.py with aam_practice_vdt.py and aam_practice_multirotor.py: the practice aircraft, each on its own plant, flown by random commands.

The reference of the multirotor runs with plain loops in place of BLAS (plain_loops.py), as in multirotor_flights.py.

Since 30 December 2026 the stick of the Joby S4, the AMVLab and the air taxi is followed within .18 s and no longer within .45 s
(docs/adr/20261230_hand_flight_clock.md): their five flights were recorded anew for that, the others are as they were."""
import math
from pathlib import Path
import runpy

LOOPS = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'plain_loops.py'))
LOOPS['install'](
    'engine.dynamics.multirotor.airframe', 'engine.dynamics.multirotor.plant', 'engine.dynamics.multirotor.runtime',
    'engine.simulation.control.simple_flight.multirotor_controller', 'engine.simulation.control.simple_flight.wls_allocation')

COMPARE_INPUTS = False
FLOWN = ('kp2a', 'volocity', 'projectairsim_airtaxi', 'joby_s4', 'amvlab_evtol')
STEPS = {'kp2a': .04, 'volocity': .04}
# surface_deg and control_surface_deg are told since 2026-12-30 only (tests/web_live/test_practice_gate.py).
DATED = ('surface_deg', 'control_surface_deg', 'magnetometer')  # the last follows the date of the computer


def wind(rng, high=8.):
    return tuple(rng.uniform(-high, high) for _ in range(2)) + (rng.choice([0., rng.uniform(-1, 1)]),)


def order(rng):
    kind = rng.random()
    if kind < .62:
        return ('fly', [rng.choice([0., rng.uniform(-6, 6)]), rng.choice([0., rng.uniform(-6, 6)]), rng.choice([0., .0005, 2., -2., rng.uniform(-3, 3)]),
                        rng.choice([0., rng.uniform(-15, 15)])], rng.randint(5, 60), rng.choice([.04, .04, .04, .02, .2]))
    if kind < .7:
        bad = [1., 0., 1., 0., .04]
        bad[rng.randrange(5)] = rng.choice([math.nan, math.inf, .0123, 0., -.04, 9.])
        return ('fly', bad[:4], 1, bad[4])
    if kind < .84:
        return ('change_wind', rng.choice([wind(rng), wind(rng), wind(rng), (1., 2.), (math.nan, 0., 0.)]), rng.choice(['steady', 'gust', 'veer', 'storm', 'steady']))
    if kind < .9:
        return ('set_wind', wind(rng))
    return ('observe',)


def cases(rng, count):
    number = 0
    while True:
        craft = FLOWN[number % len(FLOWN)]
        number += 1
        yield dict(craft=craft, heading=rng.uniform(-400, 400), wind=rng.choice([None, wind(rng), wind(rng, 3.)]), profile=rng.choice(['steady', 'steady', 'gust', 'veer', 'storm']),
                   orders=[('fly', [0., 0., 2.5, 0.], 60, .04)] + [order(rng) for _ in range(rng.randint(3, 14))] + [('fly', [0., 0., -2., 3.], 80, .04)])


def valued(value):
    if isinstance(value, dict):
        return {name: valued(item) for name, item in value.items() if name not in DATED}
    if isinstance(value, (list, tuple)):
        return [valued(item) for item in value]
    return float(value) if type(value) is int else value


def blowing(aircraft):
    told = [bool(aircraft.live_wind)]
    for name in ('wind_ned_mps', 'wind_profile') + (('local_wind_ned_mps',) if told[0] else ()):
        try:
            told.append(valued(getattr(aircraft, name)))
        except AttributeError as error:
            told.append(('missing', str(error)))
    return told


def run(case):
    from solutions.aam.flight_simulation.mission import aam_practice
    from solutions.aam.flight_simulation.mission.aam_practice import AamPractice
    aam_practice.CLIMB_MPS = .8  # as in the reference: by hand an air taxi climbs faster since 26 December (docs/adr/20261226_aam_room.md)
    given = {} if case['wind'] is None else dict(wind_ned_mps=case['wind'], wind_profile=case['profile'])
    aircraft = AamPractice(case['craft'], heading_deg=case['heading'], root=Path.cwd(), **given)
    told = [valued(aircraft.observe()), blowing(aircraft)]
    try:
        for name, *rest in case['orders']:
            try:
                if name == 'fly':
                    command, count, seconds = rest
                    for number in range(count):
                        state = aircraft.step(*command, seconds)
                        if number % 10 == 0:
                            told.append(valued(state))
                elif name == 'observe':
                    told.append(valued(aircraft.observe()))
                else:
                    getattr(aircraft, name)(*rest)
            except ValueError as error:
                told.append(str(error))
            told.append(blowing(aircraft))
        told.append(valued(aircraft.observe()))
    finally:
        aircraft.close()
        aircraft.close()
    return told
