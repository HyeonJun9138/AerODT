"""models/uam_operating_profile.py: how fast each part of a flight is flown, as the pilot sets it."""
import math

STRICT_NUMBERS = True  # the settings are saved as JSON and go into hashed plans
NAMES = ('taxi_out_kt', 'taxi_in_kt', 'vertical_speed_fpm', 'landing_vertical_fpm', 'cruise_kt', 'stall_kt', 'transition_factor')
RANGES = {'cruise_kt': (40., 250.), 'stall_kt': (20., 120.), 'transition_factor': (1., 2.), 'vertical_speed_fpm': (100., 1500.),
          'landing_vertical_fpm': (50., 1000.), 'taxi_out_kt': (.5, 20.), 'taxi_in_kt': (.5, 20.)}


def cases(rng, count):
    yield 'constants', ()
    for name in ('defaults', 'transition_speed_kt', 'speeds', 'by_phase', 'describe'):
        yield name, ()
        if name != 'defaults':
            yield from ((name, (values,)) for values in (None, {}, dict(stall_kt=45., transition_factor=1.2), dict(cruise_kt=130.)))
    yield from (('validate', (raw,)) for raw in (None, {}, [], 'not a mapping', 3, True, [('cruise_kt', 120)], {'nonsense': 1}, {'cruise_kt': 45, 'stall_kt': 60},
                                                 {'cruise_kt': 54, 'stall_kt': 45}, {'cruise_kt': 54.000001}, {'cruise_kt': 500, 'nonsense': 1},
                                                 {'nonsense': 1, 'cruise_kt': 500}, {1: 2}, {'stall_kt': 120.}, {'cruise_kt': '120', 'stall_kt': 'fast'}))
    for name, (low, high) in RANGES.items():
        yield from (('validate', ({name: value},)) for value in (low, high, int(low), int(high), low-1e-9, high+1e-9, str(low), f' {high} ', '1_00', '1e2', '', 'x',
                                                                 None, [], {}, True, False, math.nan, math.inf, -math.inf, 'nan', 'inf', 0, 10**30))
    yield 'validate', ({'cruise_kt': 100}, {'cruise_kt': 90., 'stall_kt': 50.}), {}
    yield 'validate', ({'cruise_kt': 100}, {}), {}
    yield 'validate', (None, {'cruise_kt': 90, 'other': 'kept'}), {}
    yield 'validate', ({'taxi_in_kt': 4}, {'other': 1, 'transition_factor': 1.5, 'stall_kt': 30., 'cruise_kt': 100}), {}
    yield 'validate', ({'taxi_in_kt': 4},), {'base': dict(zip(NAMES, (3., 3., 400., 300., 100, 40, 1.5)))}
    # Shown values that lie exactly between two digits: 1.125 m/s, 0.85 kt, 2.625 m/s, 60.5 ft/min, 62.25 m/s, 56.25 kt.
    yield 'describe', (dict(zip(NAMES, (2.186826943263018, .85, 516.7322834645669, 60.5, 121.00442419388699, 45., 1.25))),)
    while True:
        values = {name: rng.choice((rng.uniform(*RANGES[name]), float(rng.randint(math.ceil(RANGES[name][0]), int(RANGES[name][1])))))
                  for name in (NAMES if rng.random() < .8 else rng.sample(NAMES, len(NAMES)))}
        given = {name: rng.choice((rng.uniform(*RANGES[name]), rng.uniform(RANGES[name][0]*.9, RANGES[name][1]*1.1), rng.randint(1, 300)))
                 for name in rng.sample(NAMES, rng.randrange(0, 5))}
        yield rng.choice((('validate', (given,)), ('validate', (given, values)), ('validate', (values,)), ('speeds', (values,)), ('by_phase', (values,)),
                          ('describe', (values,)), ('describe', (dict(values, extra='kept'),)), ('transition_speed_kt', (values,))))


def run(case):
    from models import uam_operating_profile as profile
    name, arguments, *named = case
    if name == 'constants':
        return (profile.SCHEMA_VERSION, profile.KNOT_MPS, profile.FOOT_M, profile.FPM_MPS, profile.DEFAULTS, profile.FIELDS, profile.FIELD_NAMES,
                profile.BY_NAME, profile.OURS, profile.SOURCE, profile.NOT_TAKEN)
    answer = getattr(profile, name)(*arguments, **(named[0] if named else {}))
    if name in ('defaults', 'validate'):
        assert answer is not profile.DEFAULTS and not any(answer is item for item in arguments)
    return answer
