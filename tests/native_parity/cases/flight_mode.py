"""models/flight_mode.py: whether an aircraft is on its rotors, in transition or on the wing."""
import math

STAGES = ('parked', 'gate_out', 'gate_in', 'charge', 'boarding', 'alighting', 'takeoff', 'climb', 'cruise', 'descent', 'hold_exit',
          'hold', 'hold_return', 'landing', 'manual', '', 'Cruise', 'transition', None)


def cases(rng, count):
    yield 'constants', ()
    yield from (('label', (mode,)) for mode in ('multirotor', 'transition', 'fixed_wing', 'ground', 'other', '', None))
    for stage in STAGES:
        yield from (('tilt_for', (stage, share)) for share in (0, 1, .5, None, 'x', '0.25', ' 1e-1 ', math.nan, math.inf, -math.inf, [], True))
        yield 'tilt_for', (stage,)
        yield 'mode_of', (stage,)
        yield from (('mode_of', (stage, tilt, share)) for tilt in (15., 15, 15.000000001, 75., 74.999999, 90, 0, -5., None, math.nan, 'x', True, [1.])
                    for share in (0., 1., .5))
    while True:
        stage, share = rng.choice(STAGES), rng.choice((rng.random(), rng.uniform(-.5, 1.5)))
        yield rng.choice((('tilt_for', (stage, share)), ('mode_of', (stage, rng.choice((None, rng.uniform(-5, 95))), share))))


def run(case):
    from models import flight_mode
    name, arguments = case
    if name == 'constants':
        return (flight_mode.ROTOR, flight_mode.TRANSITION, flight_mode.WING, flight_mode.GROUND, flight_mode.MODES, flight_mode.LABELS,
                flight_mode.ROTOR_TILT_DEG, flight_mode.WING_TILT_DEG, flight_mode.GROUND_STAGES, flight_mode.STAGE_TILT)
    return getattr(flight_mode, name)(*arguments)
