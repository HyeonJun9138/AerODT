"""models/uam_alignment.py: the filter's model and the settings an operator may choose."""
import math

STRICT_NUMBERS = True  # the settings are saved and shown as they were given: 2 stays 2 and 2.5 stays 2.5

LIMITS = {'coast_seconds': (0, 5), 'gate_sigma': (3, 8), 'attitude_seconds': (.02, .5), 'max_sigma_m': (3, 100), 'max_alignment_skew_s': (.05, 1)}


def cases(rng, count):
    yield from ('model', 'defaults', 'bounds')
    for value in ({}, None, [], (), 'enabled', 5, [('enabled', True)], {'unknown': 1}, {'enabled': True, 'other': None}, {1: 2}, {'enabled': False},
                  {'enabled': 1}, {'enabled': None}, {'enabled': 'yes'}, {None: 1}, {('enabled',): True}, {'\ud800': 1}, {'enabled': {1}},
                  {'enabled': 0, 'unknown': 1},
                  {'enabled': None, 'coast_seconds': 9}, {'gate_sigma': 9, 'coast_seconds': 9}, {'max_alignment_skew_s': 2, 'enabled': True, 'coast_seconds': 2.}):
        yield value
    for name, (low, high) in LIMITS.items():
        for value in (low, high, float(low), float(high), low - 1e-12, high + 1e-12, math.nextafter(low, -9), math.nextafter(high, 999), -low, 10**30, 2**63,
                      True, False, None, '2', [2], math.nan, math.inf, -math.inf, 0, 1, 5, 3.0, -0., 10**400, -10**400, {2}, b'2', 2j, {'value': 2}, 2**53 + 1):
            yield {name: value}
    while True:
        settings = {}
        for name in rng.sample(list(LIMITS), rng.randrange(6)):
            low, high = LIMITS[name]
            value = rng.uniform(low, high)
            if rng.random() < .1:
                value = rng.choice((low - .1, high + .1, None, True, 'x', math.nan))
            settings[name] = rng.choice((value, value, round(value))) if type(value) is float and math.isfinite(value) else value
        if rng.random() < .4:
            settings['enabled'] = rng.choice((True, False, True, False, 0, None))
        if rng.random() < .05:
            settings['unknown'] = 1
        yield settings


def run(value):
    from models import uam_alignment
    if isinstance(value, str) and value in ('model', 'defaults', 'bounds'):
        return getattr(uam_alignment, value.upper())
    result = uam_alignment.validate(value)
    return result, result is value, result is uam_alignment.DEFAULTS, uam_alignment.DEFAULTS
