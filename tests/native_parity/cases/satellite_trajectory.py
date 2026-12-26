"""engine/live_twin/domains/satellite/trajectory.py: the SGP4 orbit model, the drawn orbit, the satellites of a live tick."""
from datetime import date, timedelta
import itertools
import math
from pathlib import Path
from types import SimpleNamespace

EPOCH_ZERO_S = (2433281.5 - 2440587.5) * 86400  # 1949-12-31, where the epochs of element sets count from
VIEWS = (None, {}, {'lamin': 37.3, 'lamax': 37.8, 'lomin': 126.7, 'lomax': 127.3}, {'lamin': -85., 'lamax': 85., 'lomin': -180., 'lomax': 180.},
         {'lamin': -10, 'lamax': 20, 'lomin': 170, 'lomax': 179}, {'lamin': 60., 'lamax': 89., 'lomin': -30., 'lomax': 40.})
BAD_FIELDS = (dict(NORAD_CAT_ID=0), dict(NORAD_CAT_ID='-5'), dict(NORAD_CAT_ID='A0001'), dict(NORAD_CAT_ID=1000000000), dict(NORAD_CAT_ID=None),
              dict(NORAD_CAT_ID='339999'), dict(NORAD_CAT_ID=340000), dict(NORAD_CAT_ID=999999999), dict(NORAD_CAT_ID=' 77 '), dict(NORAD_CAT_ID=7.9),
              dict(CLASSIFICATION_TYPE='UU'), dict(CLASSIFICATION_TYPE=''), dict(CLASSIFICATION_TYPE=None), dict(CLASSIFICATION_TYPE='S'),
              dict(CLASSIFICATION_TYPE='\ud55c'), dict(CLASSIFICATION_TYPE=5), dict(CLASSIFICATION_TYPE='\xe9'), dict(CLASSIFICATION_TYPE='\x00'),
              dict(OBJECT_ID=''), dict(OBJECT_ID=None), dict(OBJECT_ID='2026-001ABCDEFGHIJ'), dict(OBJECT_ID='20\ud55c\uae00'), dict(OBJECT_ID=[1, 2, 3]),
              dict(OBJECT_ID='20\ud800'), dict(OBJECT_ID='20a\x00b'), dict(OBJECT_ID=2026), dict(OBJECT_ID='\ud80026-001A'), dict(OBJECT_ID='2'),
              dict(EPHEMERIS_TYPE='0'), dict(EPHEMERIS_TYPE=1.7),
              dict(EPHEMERIS_TYPE=None), dict(EPHEMERIS_TYPE=2**31), dict(EPHEMERIS_TYPE=-2**31 - 1), dict(EPHEMERIS_TYPE=2**80),
              dict(ELEMENT_SET_NO=2**40), dict(ELEMENT_SET_NO='999'), dict(ELEMENT_SET_NO='x'), dict(ELEMENT_SET_NO=-1), dict(REV_AT_EPOCH=2**31 - 1),
              dict(REV_AT_EPOCH=2**31), dict(REV_AT_EPOCH=True), dict(EPOCH='2026-09-09'), dict(EPOCH='2026-09-09T00:00:00'), dict(EPOCH=None),
              dict(EPOCH='2026-13-09T00:00:00.0'), dict(EPOCH='1949-12-31T00:00:00.0'), dict(EPOCH='1949-01-31T06:30:00.123456'),
              dict(EPOCH='0001-01-01T00:00:00.0'), dict(EPOCH='1700-01-01T00:00:00.1'), dict(EPOCH='2200-12-31T23:59:59.999999'),
              dict(EPOCH='9999-12-31T23:59:59.999999'), dict(EPOCH='2026-9-9T1:2:3.5'), dict(EPOCH='2026-09-09t10:20:30.25'),
              dict(EPOCH='2026-02-29T00:00:00.0'), dict(EPOCH='2028-02-29T00:00:00.0'), dict(EPOCH='2026-09-09T24:00:00.0'),
              dict(EPOCH='2026-09-09T10:60:00.0'), dict(EPOCH='2026-09-09T10:20:60.0'), dict(EPOCH='2026-09-09T10:20:61.5'),
              dict(EPOCH='2026-09-09T10:20:30.'), dict(EPOCH='2026-09-09T10:20:30.1234567'), dict(EPOCH='2026-09-09T10:20:30.12 '),
              dict(EPOCH='2026-09-00T10:20:30.12'), dict(EPOCH='2026-00-09T10:20:30.12'), dict(EPOCH='202\u0666-09-09T10:20:30.12'),
              dict(EPOCH='2026-09-09T-1:20:30.12'), dict(EPOCH=' 2026-09-09T1:20:30.12'), dict(EPOCH='\ud8002026-09-09T10:20:30.12'),
              dict(EPOCH=20260909), dict(MEAN_MOTION='nan'), dict(MEAN_MOTION=0), dict(MEAN_MOTION=-3.),
              dict(MEAN_MOTION='abc'), dict(MEAN_MOTION=1e-300), dict(MEAN_MOTION=1e300), dict(MEAN_MOTION='inf'), dict(ECCENTRICITY=1.2),
              dict(ECCENTRICITY=-.1), dict(ECCENTRICITY=1), dict(ECCENTRICITY=None), dict(INCLINATION=180.), dict(INCLINATION='1e400'),
              dict(BSTAR='.1'), dict(BSTAR=''), dict(MEAN_ANOMALY='-1e3'), dict(CENTER_NAME='MARS'), dict(ORBIT_REGIME='GEO'),
              dict(OBJECT_NAME=None), dict(OBJECT_NAME=5))
# Days that exist and days that do not, the first and the last year read in C++, one to six decimals.
EPOCHS = ('1900-02-29T00:00:00.0', '2000-02-29T23:59:59.9', '2100-02-29T00:00:00.0', '2100-02-28T12:00:00.05', '2026-04-31T00:00:00.0',
          '2026-12-31T23:59:59.999999', '2026-01-01T00:00:00.000001', '1699-12-31T23:59:59.999999', '1700-01-01T00:00:00.000001',
          '2200-12-31T23:59:59.999999', '2201-01-01T00:00:00.000001', '2026-09-09T10:20:30.1', '2026-09-09T10:20:30.01', '2026-09-09T10:20:30.001',
          '2026-09-09T10:20:30.0001', '2026-09-09T10:20:30.00001', '2026-09-09T10:20:30.000001', '2026-09-09T10:20:59.999999', '2026-09-09T23:59:00.5',
          '2026-09-32T10:20:30.5', '2026-09-09 10:20:30.5', '2026/09/09T10:20:30.5', '2026-09-09T10-20-30.5', '2026-09-09T10:20:30,5', '1949-12-30T23:59:59.5')


def published():
    """The 33 orbits the authors of SGP4 publish to verify a port with: every branch of the model, errors included."""
    import sgp4
    from sgp4.api import Satrec
    lines = [line[:69] for line in (Path(sgp4.__file__).parent / 'SGP4-VER.TLE').read_text().splitlines() if line[:2] in ('1 ', '2 ')]
    for first, second in zip(lines[::2], lines[1::2]):
        sat = Satrec.twoline2rv(first, second)
        yield (sat.satnum, sat.jdsatepoch - 2433281.5 + sat.jdsatepochF, sat.bstar, sat.ndot, sat.nddot, sat.ecco, sat.argpo, sat.inclo, sat.mo,
               sat.no_kozai, sat.nodeo)


def orbit(rng, known):
    """What sgp4init takes after the gravity model and the mode: number, epoch, drag, two rates, e, argument, i, M, n, node."""
    kind = rng.choice(('low', 'low', 'low', 'low', 'sinking', 'grazing', 'half day', 'half day', 'day', 'day', 'transfer', 'any', 'known', 'known'))
    if kind == 'known':
        return rng.choice(known)
    turns, eccentricity, inclination, drag = rng.uniform(11.3, 16.4), rng.choice((0., 1e-4, 1.0000001e-4, rng.uniform(0, .02))), rng.uniform(0, 110), rng.gauss(0, 2e-4)
    if kind == 'sinking':
        turns, eccentricity, drag = rng.uniform(15.8, 17.2), rng.uniform(0, .03), 10 ** rng.uniform(-4, 0)
    elif kind == 'grazing':  # around the perigees where the air of the model changes: 98, 156 and 220 km
        eccentricity = rng.choice((rng.uniform(0, .02), rng.uniform(0, .5)))
        axis = (6378.135 + rng.choice((98, 98, 156, 220)) + rng.uniform(-12, 12)) / (1 - eccentricity)
        turns = 86400 / (2 * math.pi) * math.sqrt(398600.8 / axis ** 3)
    elif kind == 'half day':
        turns, inclination = rng.choice((2.0056, rng.uniform(1.85, 2.15))), rng.choice((55., 63.4, rng.uniform(0, 100)))
        eccentricity = rng.choice((rng.uniform(0, .02), rng.uniform(.48, .76), .5, .65, .7, .715, rng.uniform(.7, .74)))
    elif kind == 'day':
        turns, eccentricity = rng.choice((1.0027, rng.uniform(.79, 1.21))), rng.choice((0., rng.uniform(0, .01), rng.uniform(0, .4)))
        inclination = rng.choice((0., rng.uniform(0, 3.2), rng.uniform(0, 15), 11.459155902616464))
    elif kind == 'transfer':
        turns, eccentricity, inclination = rng.uniform(1.2, 9), rng.uniform(.1, .92), rng.uniform(0, 70)
    elif kind == 'any':
        turns = rng.choice((0., -1., 1e-9, 1e-3, 25., rng.uniform(0, 20), 6.4, 1.2, .8))
        eccentricity = rng.choice((1., .999999, 1.0000001, 1.5, -.0005, -.0011, -.2, rng.uniform(0, 1)))
        inclination = rng.choice((180., 179.99999999, 177.5, 90., 0., -20., rng.uniform(0, 180), 400.))
        drag = rng.choice((0., 1., -1., rng.gauss(0, .1)))
    epoch = rng.choice((float(rng.randrange(8000, 30000)), rng.uniform(20000, 28200), round(rng.uniform(27000, 28200), rng.randrange(1, 13)), rng.uniform(-5, 5)))
    angle = lambda: rng.choice((0., rng.uniform(0, 360), rng.uniform(0, 360), rng.uniform(0, 360)))
    return (rng.randrange(1, 340000), epoch, drag, rng.gauss(0, 1e-9), rng.gauss(0, 1e-13), eccentricity, math.radians(angle()),
            math.radians(inclination), math.radians(angle()), turns * 2 * math.pi / 1440, math.radians(angle()))


def beside(value, steps=2):
    """A number and the doubles next to it."""
    result = [value]
    for direction in (-math.inf, math.inf):
        nearest = value
        for _ in range(steps):
            nearest = math.nextafter(nearest, direction)
            result.append(nearest)
    return result


def crossing(low, high, passed):
    """The first double after `low` for which `passed` answers what it answers at `high`, and those beside it."""
    wanted = passed(high)
    assert passed(low) != wanted
    while low < (middle := low + (high - low) / 2) < high:
        low, high = (low, middle) if passed(middle) == wanted else (middle, high)
    return beside(high)


def thresholds(rng):
    """Orbits a last bit to either side of each number the model decides by. The text of the sgp4 package shows where they lie."""
    from sgp4 import model as text, propagation

    def orbit_of(motion, eccentricity=.001, inclination=.9):
        return (1, 27000., 1e-4, 0., 0., eccentricity, 1. + rng.random(), inclination, 2. + rng.random(), motion, 3. + rng.random())

    def read(elements, minutes=0.):
        sat = text.Satrec()
        sat.sgp4init(text.WGS72, 'i', *elements)
        propagation.sgp4(sat, minutes)
        return sat

    def perigee_km(sat):
        return ((sat.xke / sat.no_unkozai) ** (2 / 3) * (1 - sat.ecco) - 1) * sat.radiusearthkm

    def perturbed_inclination(elements, minutes):
        sat = read(elements, minutes)
        return propagation._dpper(sat, sat.inclo, 'n', sat.em, sat.im, sat.Om, sat.om, sat.mm, 'i')[1]

    # The mean motion: 225 minutes, and the two bands in which an orbit keeps meeting the same places of the earth.
    for low, high, eccentricity, passed in ((.02, .035, .01, lambda sat: sat.method == 'd'), (.003, .004, .01, lambda sat: sat.irez == 1),
                                            (.0045, .006, .01, lambda sat: sat.irez == 1), (.008, .0088, .7, lambda sat: sat.irez == 2),
                                            (.0088, .0095, .6, lambda sat: sat.irez == 2)):
        fixed = orbit_of(None, eccentricity)
        for motion in crossing(low, high, lambda motion: passed(read((*fixed[:9], motion, fixed[10])))):
            yield *fixed[:9], motion, fixed[10]
    # The heights of the perigee at which the air of the model changes.
    for limit, eccentricity in itertools.product((220, 156, 98), (.001, .05)):
        fixed = orbit_of(None, eccentricity)
        for motion in crossing(.05, .08, lambda motion: perigee_km(read((*fixed[:9], motion, fixed[10]))) < limit):
            yield *fixed[:9], motion, fixed[10]
    day, half_day = 1.0027 * 2 * math.pi / 1440, 2.0056 * 2 * math.pi / 1440
    for eccentricity in (*beside(.5), *beside(.65), *beside(.7), *beside(.715)):
        yield orbit_of(half_day, eccentricity, 1.1)
    for eccentricity in (*beside(1e-4), *beside(1e-6), *beside(-.001), *beside(1.)):
        yield orbit_of(.066, eccentricity)
    for inclination in (*beside(5.2359877e-2), *beside(math.pi - 5.2359877e-2), *beside(0.), *beside(math.pi)):
        yield orbit_of(day, .01, inclination)
    for inclination in crossing(math.pi - 1e-5, math.pi, lambda inclination: math.cos(inclination) + 1. > 1.5e-12):
        yield orbit_of(.066, .001, inclination)
        yield orbit_of(day, .001, inclination)
    # Where the sun and the moon carry the inclination over 0.2 rad, at the epoch.
    for motion, eccentricity in ((day, .001), (half_day, .7), (.02, .1)):
        fixed = orbit_of(motion, eccentricity, None)
        for inclination in crossing(.15, .25, lambda inclination: perturbed_inclination((*fixed[:7], inclination, *fixed[8:]), 0.) >= .2):
            yield *fixed[:7], inclination, *fixed[8:]
    # Where they turn it into the opposite direction, and the last inclination before that whose cosine does not count as minus one.
    fixed = orbit_of(day, .001, None)
    perturbed = lambda inclination: perturbed_inclination((*fixed[:7], inclination, *fixed[8:]), 0.)
    for inclination in crossing(math.pi - .01, math.pi + .01, lambda inclination: perturbed(inclination) >= math.pi):
        yield *fixed[:7], inclination, *fixed[8:]
    opposite = crossing(math.pi - .01, math.pi + .01, lambda inclination: perturbed(inclination) >= math.pi)[0]
    for inclination in crossing(math.pi - .01, opposite, lambda inclination: math.cos(perturbed(inclination)) + 1. > 1.5e-12):
        yield *fixed[:7], inclination, *fixed[8:]
    # Kepler's equation gets ten steps at most. These orbits would take eleven to fourteen.
    for shape in ((.985, .29, .985, .003, 9.6e-5, 4.294), (.98, 3.024, .58, -.005, 1.51e-4, 4.546), (.985546, .28973, .9844, .003, 9.643e-5, 4.2923),
                  (.9855, .29, .984, .003, 9.65e-5, 4.292), (.9855, .2899, .9837, .003, 9.65e-5, 4.2924), (.98559, .2902333, .9846, .00299, 9.651e-5, 4.29243)):
        yield (1, 27000., 0., 0., 0., *shape)


def far_orbit(rng, turns, eccentricity):
    """An orbit without drag, which stays up for decades."""
    angle = lambda: rng.uniform(0, 2 * math.pi)
    return 1, 27000., 0., 0., 0., eccentricity, angle(), rng.choice((.02, .3, 1.1)), angle(), turns * 2 * math.pi / 1440, angle()


def endings(rng, known, count):
    """Orbits with the moments between which their answer turns into an error, or one error into another."""
    from sgp4.api import Satrec
    for index in range(count):
        elements = known[index] if index < len(known) else orbit(rng, known)
        sat = Satrec()
        sat.sgp4init(1, 'i', *elements)
        error = lambda days: sat.sgp4(sat.jdsatepoch, sat.jdsatepochF + days)[0]
        reach = rng.choice((3., 40., 4000.)) * rng.choice((1, 1, -1))
        moments = [reach * step / 40 for step in range(41)]
        turns = [pair for pair in zip(moments, moments[1:]) if error(pair[0]) != error(pair[1])]
        for first, second in turns[:4]:
            before = error(first)
            yield elements, [(sat.jdsatepoch, sat.jdsatepochF + days)
                             for days in crossing(min(first, second), max(first, second), lambda days: error(days) == before)]


def message(rng, number, elements=None):
    """One catalogue entry the way CelesTrak sends it."""
    if elements is None:
        turns = rng.choice((rng.uniform(12, 16), rng.uniform(12, 16), 2.0056, 1.0027))
        elements = (turns, rng.uniform(0, .01) if turns > 3 or rng.random() < .5 else rng.uniform(.5, .74), rng.uniform(0, 100))
    text = rng.random() < .3
    fields = dict(OBJECT_NAME=rng.choice(('ISS (ZARYA)', 'STARLINK-1007', 'GPS BIIR-2  (PRN 13)', 'GOES 16', f'TEST-{number}')),
                  OBJECT_ID=f'2026-{number % 1000:03d}A', EPOCH=epoch_text(rng),
                  MEAN_MOTION=elements[0], ECCENTRICITY=elements[1], INCLINATION=elements[2], RA_OF_ASC_NODE=round(rng.uniform(0, 360), 4),
                  ARG_OF_PERICENTER=round(rng.uniform(0, 360), 4), MEAN_ANOMALY=round(rng.uniform(0, 360), 4), EPHEMERIS_TYPE=0, CLASSIFICATION_TYPE='U',
                  NORAD_CAT_ID=number, ELEMENT_SET_NO=999, REV_AT_EPOCH=rng.randrange(99999), BSTAR=rng.gauss(0, 1e-4), MEAN_MOTION_DOT=rng.gauss(0, 1e-5),
                  MEAN_MOTION_DDOT=0)
    if rng.random() < .3:
        fields['ORBIT_REGIME'] = rng.choice(('LEO', 'MEO', 'GEO'))
    return {name: str(value) for name, value in fields.items()} if text else fields


def epoch_text(rng):
    """The days the live cases look at; now and then any day of three centuries, with fewer decimals."""
    clock = f'{rng.randrange(24):02d}:{rng.randrange(60):02d}'
    if rng.random() < .8:
        return f'2026-09-{rng.randrange(1, 12):02d}T{clock}:{rng.uniform(0, 59.9):09.6f}'
    day, decimals = date(rng.choice((rng.randrange(1957, 2070), rng.randrange(1690, 2210))), 1, 1) + timedelta(days=rng.randrange(366)), rng.randrange(1, 7)
    return f'{day.isoformat()}T{clock}:{rng.randrange(60):02d}.{rng.randrange(10 ** decimals):0{decimals}d}'


def cases(rng, count):
    known = list(published())
    elements = known[0]
    for time in (math.nan, math.inf, -math.inf, 0, 1788858054, 1788858054.):
        yield 'states', elements, (time,)
        yield 'package states', elements, (time,)
        yield 'path', elements, (time, time, time)
    yield 'path', elements, (0., 100., math.inf)
    odd = (math.nan, math.inf, -math.inf, 0., 1000)
    for target, start, end in itertools.product(odd, repeat=3):
        yield 'times', target, start, end, 5
    near = elements[1] * 86400 + EPOCH_ZERO_S + 3000.
    for epoch, valid_until in itertools.product((*odd, near - 3000), (*odd, near + 100.5)):
        yield 'path', elements, (epoch, near, valid_until), 9
    for target, start, end, samples in ((100., 0., 1000., 2001), (100, 0, 1000, 2001), (100., 0., 1000., 2000), (100.25, 0., 1000., 2001), (0., 0., 0., 7), (5, 5, 5, 1),
                                        (0., 0., 1e4, 700), (1e9, 1e9 - 100, 1e9 + 100, 181), (1e17, 1e17, 1e17 + 4000, 9), (.1, .1, .6, 2), (.1, .1, .6000000000000001, 2)):
        yield 'times', target, start, end, samples
    for time in (None, 'soon', [1.]):
        yield 'wrong', 'propagate_ecef', elements, (time,)
        yield 'wrong', 'satellite_trajectory', elements, (time, 1., 2.)
    yield 'wrong', 'orbit_summary', None, ()
    for sides in ({}, dict(no_kozai='5'), dict(no_kozai=.06), dict(no_kozai=.06, ecco=.1), dict(no_kozai=.06, inclo=1), dict(no_kozai=True, ecco='.25', inclo=1),
                  dict(no_kozai=.06, ecco='x', inclo=1.), dict(no_kozai=.06, ecco=.1, inclo=None), dict(no_kozai=-1., ecco=None), dict(no_kozai=-.06), dict(no_kozai=1, ecco=0, inclo=0)):
        yield 'shape', sides
    for answer in ((0, (1., 2., 3.), (4., 5., 6.)), (0, (1., math.nan, 3.), (4., 5., 6.)), (0, (1., 2., 3.), (4., 5., math.inf)), (6, (1., 2., 3.), (4., 5., 6.)),
                   (5, (1., 2., 3.), (4., 5., 6.)), (-1, (1., 2., 3.), (4., 5., 6.)), (0, [1, 2, 3], [4, 5, 6])):
        yield 'stand-in', answer, {}, (0., 1788858054.25, -5e9, 43200)
    # The length of the drawn path: an hour without a shape and for a period up to a minute, else one turn, six hours at most.
    for motion in (None, 0., -.06, 7., 2 * math.pi, 6.28, 6.2, .06, 2 * math.pi / 360, .0174, .0175, .001):
        yield 'stand-in', (0, (1., 2., 3.), (4., 5., 6.)), dict(no_kozai=motion, ecco=.1, inclo=1.), (7,)
    yield 'wrong', 'sample_times', None, (1., 2., None, 5)
    for turns in (None, 0, 0., -1., math.nan, math.inf, -math.inf, 1e-9, 1e-159, 1e-161, 1e-300, 1e160, 5, .065, 'absent'):
        shape = dict(ecco=rng.uniform(0, 1), inclo=rng.uniform(-1, 4))
        yield 'shape', shape if turns == 'absent' else dict(shape, no_kozai=turns)
    for bad in BAD_FIELDS:
        yield 'message', dict(message(rng, 1234), **bad)
        yield 'live', [[message(rng, 11), dict(message(rng, 12), **bad), message(rng, 13)]], None, 20., [1788998400. + 60 * step for step in range(2)]
    yield 'live', [[message(rng, number) for number in range(20, 27)]], VIEWS[3], 20., [1788998400. + 5 * step for step in range(9)]
    for text in EPOCHS:
        yield 'message', dict(message(rng, 1234), EPOCH=text)
    # Nobody looks at the view while there is no satellite to compare it with: none, one whose epoch cannot be read or is still to come,
    # one the model has no answer for.
    here = dict(EPOCH='2026-09-09T10:20:30.5', MEAN_MOTION=14.2, ECCENTRICITY=.001)
    payloads = ([], [dict(message(rng, 3), EPOCH='never')], [dict(message(rng, 4), EPOCH='2030-01-01T00:00:00.5')], [dict(message(rng, 5), **here, BSTAR=9e9)],
                [dict(message(rng, 6), EPOCH='2030-01-01T00:00:00.5'), dict(message(rng, 7), **here)], [dict(message(rng, 8), **here)], [message(rng, 9)])
    for payload, sides in itertools.product(payloads, ({}, dict(lamin=37.3), dict(lamin=1, lamax=2, lomin=3), 'north', 5)):
        yield 'live', [payload], sides, 20., [1788998400.]
    for name in message(rng, 5):
        yield 'message', {key: value for key, value in message(rng, 1234).items() if key != name}
    yield 'live', [None, 'text', 5, [], (message(rng, 7),), [None, 5, 'x', {}, message(rng, 9)]], VIEWS[2], 20., [1788998400. + step for step in range(6)]
    for index, elements in enumerate(known):
        epoch = elements[1] * 86400 + EPOCH_ZERO_S
        yield 'model', elements, [(2433281.5 + elements[1], minutes / 1440) for minutes in (0., 120., -120., 360., 720., 719.999, 1440., 1440.001, -1440., 4320., 2880.)]
        yield 'path', elements, (epoch, epoch + rng.uniform(-9e4, 2.6e5), epoch + 259200)
    for elements in thresholds(rng):
        yield 'model', elements, [(2433281.5 + elements[1], days) for days in (0., .4, 1.7, -2.)]
    for elements, moments in endings(rng, known, 200):
        yield 'model', elements, moments
    # Decades in steps of half a day: only then do the small terms of the resonance show.
    for motion, eccentricity in itertools.product((1.0027, 1.0032, .98, 2.0056, 2.0061, 1.97), (.0002, .06, .56, .67, .72)):
        yield 'model', far_orbit(rng, motion, eccentricity), [(2433281.5 + 27000, days) for days in (900., -1100., 7000.25, -20000.)]
    epoch = 27000 * 86400 + EPOCH_ZERO_S
    for motion, days in itertools.product((1.0027, 2.0056), (-9000, -.1, .1, 12000)):
        yield 'path', far_orbit(rng, motion, .7), (epoch, epoch + days * 86400, math.inf)
    # A day ahead and three days old to the second, and just past it; times that are not a number or never come.
    fleet = [(*known[index][:1], 27000. + index % 3, *known[index][2:]) for index in range(12)]
    whole = 27000 * 86400 + EPOCH_ZERO_S
    for target in (whole - 86400, whole, whole + 86400, whole + 2 * 86400, whole + 259200, whole + 259200 + 86400):
        for moment in beside(target, 1):
            yield 'tick', fleet, moment, VIEWS[0], 0.
    for target, some, view in itertools.product((math.nan, math.inf, -math.inf), (fleet, fleet[:1], []), VIEWS[:3]):
        yield 'tick', some, target, view, 3.
    for margin in (math.nan, math.inf, -math.inf, 0, 180.):
        yield 'tick', fleet, whole + 5000., VIEWS[2], margin
    while True:
        yield one(rng, known)


def one(rng, known):
    kind = rng.random()
    elements = orbit(rng, known)
    epoch = elements[1] * 86400 + EPOCH_ZERO_S
    # Days around the epoch, as the twin uses them; a satellite with an old element set stays at its last valid moment.
    when = lambda: epoch + rng.choice((0., rng.uniform(-86400, 259200), rng.uniform(-86400, 259200), 259200., 43200. * rng.randrange(-4, 9),
                                       86400 * rng.uniform(-60, 60)))
    if kind < .3:
        return 'states', elements, tuple(when() for _ in range(6))
    if kind < .31:
        days = [rng.uniform(-9000, 9000) for _ in range(2)]
        return 'model', far_orbit(rng, rng.choice((1.0027, 2.0056)) + rng.uniform(-.01, .01), rng.uniform(0, .75)), [(2433281.5 + 27000, day) for day in days]
    if kind < .5:
        return 'model', elements, [rng.choice(((2433281.5 + math.floor(elements[1]) + rng.randrange(-2, 5), rng.random()), (2433281.5 + elements[1] + rng.uniform(-3, 3), 0.),
                                               (2433281.5 + math.floor(elements[1]), elements[1] % 1 + rng.randrange(-900, 900) / 2))) for _ in range(6)]
    if kind < .54:
        return 'package states', elements, tuple(when() for _ in range(3))
    if kind < .6:
        return 'shape', rng.choice((elements, dict(no_kozai=rng.uniform(0, .08), ecco=rng.uniform(0, 1.1), inclo=rng.uniform(-1, 4))))
    if kind < .7:
        target, span = rng.uniform(0, 2e9), rng.choice((5400., 21600., 3600., 1., 100., 0., -500., rng.uniform(0, 1e5)))
        start = target - span * rng.choice((.25, .25, 0., 1., -.5, 3.))
        return 'times', target, start, start + span * rng.choice((1., 1., .5, .1)), rng.choice((181, 181, 2, 1, 0, -4, 3, 360, 700, 5000))
    if kind < .8:
        target = when()
        return ('path', elements, (epoch, target, epoch + rng.choice((259200., 259200., target - epoch, 0., 50.))), *rng.choice(((), (), (), (2,), (0,), (-9,), (700,), (33,))))
    if kind < .86:
        return 'message', message(rng, rng.randrange(1, 400000))
    if kind < .93:
        fleet = [orbit(rng, known) for _ in range(rng.randrange(0, 9))]
        target = (fleet[0][1] if fleet else 0.) * 86400 + EPOCH_ZERO_S + rng.uniform(-9e4, 3.5e5)
        for index in range(1, len(fleet)):
            if rng.random() < .85:
                near = (target - EPOCH_ZERO_S) / 86400 + rng.uniform(-4, 1.2)
                fleet[index] = (fleet[index][0], near, *fleet[index][2:])
        return 'tick', fleet, target, rng.choice(VIEWS), rng.choice((3., 0., -2., 20))
    catalogues = [[message(rng, rng.randrange(1, 60)) for _ in range(rng.randrange(1, 12))] for _ in range(rng.choice((1, 1, 1, 2)))]
    first, step = 1788912000. + rng.uniform(0, 6e5), rng.choice((1., 1., 5., 60., 600., -3.))
    return 'live', catalogues, rng.choice(VIEWS), rng.choice((20., 20., 5., 0.)), [first + step * index for index in range(rng.randrange(1, 6))]


def run(case):
    from engine.live_twin.domains.satellite import trajectory
    kind, given, *rest = case
    if kind == 'wrong':
        elements, arguments = rest
        try:
            return getattr(trajectory, given)(*([] if elements is None else [model(trajectory, elements)]), *arguments)
        except TypeError:  # the wording is the binding's own
            return 'TypeError'
    if kind == 'times':
        return trajectory.sample_times(given, *rest)
    if kind == 'message':
        return from_message(trajectory, given)
    if kind == 'tick':
        return tick(trajectory, given, *rest)
    if kind == 'live':
        return live(given, *rest)
    if kind == 'stand-in':  # a model that is neither ours nor the package's, and what it is asked
        asked, (shape, times) = [], rest
        other = SimpleNamespace(sgp4=lambda day, fraction: asked.append((type(day).__name__, day, fraction)) or given, **shape)
        return [trajectory.propagate_ecef(other, time) for time in times], trajectory.satellite_trajectory(other, 0., 5e4, 6e4, samples=5), asked
    if kind == 'shape':
        return trajectory.orbit_summary(SimpleNamespace(**given) if isinstance(given, dict) else model(trajectory, given))
    if kind == 'package states':
        sat = model(trajectory, given, package=True)
        return [trajectory.propagate_ecef(sat, time) for time in rest[0]], trajectory.orbit_summary(sat)
    sat = model(trajectory, given)
    if kind == 'states':
        return [trajectory.propagate_ecef(sat, time) for time in rest[0]]
    if kind == 'model':
        return [sat.sgp4(day, fraction) for day, fraction in rest[0]], sat.jdsatepoch, sat.jdsatepochF, sat.no_kozai, sat.ecco, sat.inclo
    arguments, *samples = rest
    return trajectory.satellite_trajectory(sat, *arguments, **({'samples': samples[0]} if samples else {}))


def model(trajectory, elements, package=False):
    """The orbit of raw elements. The reference, and the case of a model that is not ours, use the sgp4 package."""
    if hasattr(trajectory, 'Sgp4Orbit') and not package:
        _, epoch, bstar, _, _, *shape = elements
        return trajectory.Sgp4Orbit(epoch, bstar, *shape)
    from sgp4.api import Satrec
    sat = Satrec()
    sat.sgp4init(1, 'i', *elements)
    return sat


def from_message(trajectory, fields):
    """What the live twin makes of one catalogue entry, or that it leaves the entry out."""
    try:
        number = int(fields['NORAD_CAT_ID'])
        if hasattr(trajectory, 'Sgp4Orbit'):
            sat = trajectory.Sgp4Orbit.from_omm(fields)
        else:
            from sgp4 import omm
            from sgp4.api import Satrec
            sat = Satrec()
            omm.initialize(sat, dict(fields, NORAD_CAT_ID=0) if number > 339999 else fields)
    except (KeyError, ValueError, TypeError, OverflowError, AttributeError):
        return 'left out'
    states = [sat.sgp4(sat.jdsatepoch, sat.jdsatepochF + days) for days in (0., .3, 2.1)]
    return states, [getattr(sat, name) for name in ('jdsatepoch', 'jdsatepochF', 'no_kozai', 'ecco', 'inclo')]


def tick(trajectory, fleet, target, view, margin):
    """All satellites of one moment: what the live twin asks for, one by one in the reference and at once in C++."""
    orbits = [model(trajectory, elements) for elements in fleet]
    if hasattr(trajectory, 'satellite_states'):
        return trajectory.satellite_states(orbits, target, 86400, 259200, view, margin)
    from engine.live_twin.domains.satellite.visibility import over_view
    from foundation.geodesy import from_ecef
    result = []
    for sat in orbits:
        epoch = (sat.jdsatepoch + sat.jdsatepochF - 2440587.5) * 86400
        usable = math.isfinite(epoch) and not epoch - target > 86400
        state = trajectory.propagate_ecef(sat, min(target, epoch + 259200)) if usable else None
        if state is None:
            result.append(None)
            continue
        place = from_ecef(state[0])
        result.append((*state, *place, epoch + 259200) if view is None or over_view(view, *place, margin_deg=margin) else False)
    return result


def live(catalogues, view, sweep_seconds, moments):
    from dataclasses import replace
    from engine.live_twin.composition.state_synchronization import LiveSynchronizer
    records = [SimpleNamespace(format='celestrak_gp', source='celestrak', provenance='cached', received_time=1.7e9, payload=payload) for payload in catalogues]
    twin, entities, result = LiveSynchronizer(view=lambda: view, sweep_seconds=sweep_seconds), (), []
    for index, moment in enumerate(moments):
        entities = twin.synchronize([records[index * len(records) // len(moments)]], moment, previous=entities)
        asked = [*entities[:1], *(replace(entity, entity_id='celestrak:0') for entity in entities[:1])]
        result.append((entities, set(twin._overhead.get('celestrak', ())), [twin.trajectory(entity) for entity in asked]))
    return result
