"""models/sensor_calibration.py: which measurement error rules exist."""


def cases(rng, count):
    yield from ('model', 'profiles', 'stochastic', 'known_bias_v1', '', 'known_bias_v2', 'Stochastic', None, 0, True, 1.5, ['stochastic'],
                ('stochastic',), {'profile': 'stochastic'}, b'stochastic', 'stochastic ', '기지 편향',
                '\ud800', 'stochastic\udfff')
    while True:
        yield ''.join(rng.choice('stochaicknwbv_1') for _ in range(rng.randrange(14)))


def run(value):
    from models import sensor_calibration
    if value == 'model':
        return sensor_calibration.MODEL
    if value == 'profiles':
        return sensor_calibration.PROFILES
    found = sensor_calibration.validate_profile(value)
    return found, found is value
