"""engine/contracts/flight_weather.py: the station weather a flight starts with."""
import math

STRICT_NUMBERS = True  # the sample is saved with the plan, and the plan is hashed
LIMITS = {'temperature_c': (-45, 50), 'pressure_hpa': (650, 1080), 'wind_north_mps': (-12, 12), 'wind_east_mps': (-12, 12),
          'rain_mm_h': (0, 100), 'snow_water_mm_h': (0, 15)}
CALM = dict(version=1, temperature_c=15., pressure_hpa=1013.25, wind_north_mps=0., wind_east_mps=0., rain_mm_h=0., snow_water_mm_h=0.)


def cases(rng, count):
    odd = [None, {}, [], 'calm', 0, 1, {1: 2}, CALM, dict(reversed(CALM.items())), dict(CALM, extra=1)]
    odd += [{key: value for key, value in CALM.items() if key != name} for name in CALM]
    odd += [dict(CALM, version=version) for version in (True, 1., 2, 0, '1', None)]
    odd += [dict(CALM, **{name: value}) for name, limits in LIMITS.items()
            for value in (*limits, *map(float, limits), limits[0]-1e-9, limits[1]+1e-9, True, None, '3', math.nan, math.inf, -math.inf, [1.], 1)]
    # The wind that is allowed as a whole: 12 m/s from any direction.
    odd += [dict(CALM, wind_north_mps=12*math.cos(math.radians(angle)), wind_east_mps=12*math.sin(math.radians(angle))) for angle in range(0, 360, 7)]
    odd += [dict(CALM, wind_north_mps=n, wind_east_mps=e) for n, e in ((12, 0), (12, 1e-6), (12., 1e-5), (-12, -12), (8.5, 8.5), (7.2, 9.6), (7.2, 9.6000000001),
                                                                         (12, 1.5491e-5), (12, 1.5496e-5),  # exactly the limit, 4e-15 m/s more
                                                                         # and on it, where the square root of the squares is not
                                                                         (3.9744487829197985, 11.322709784861013), (3.5603866314240435, 11.459653006745752))]
    for sample in odd:
        yield from ((name, sample) for name in ('normalize', 'fields', 'wire_values'))
    while True:
        sample = dict(CALM, **{name: rng.choice((rng.uniform(low, high), float(rng.randint(low, high)), rng.randint(low, high)))
                               for name, (low, high) in LIMITS.items()})
        if rng.random() < .6:
            sample.update(wind_north_mps=rng.gauss(0, 5), wind_east_mps=rng.gauss(0, 5))
        yield rng.choice(('normalize', 'normalize', 'fields', 'wire_values')), sample


def run(case):
    from engine.contracts import flight_weather
    name, sample = case
    answer = getattr(flight_weather, name)(sample)
    assert answer is None or answer is not sample
    return answer
