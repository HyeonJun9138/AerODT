"""solutions/satellite/mission_simulation/orbit.py: circular orbits, the Sun, sight lines and places on the ground."""
import math

STRICT_NUMBERS = True  # every answer is a double: even the sign of a zero has to stay
EARTH_M = 6378137.0
EPOCH_S = 1795132800.0
CLUSTER = [('SAT-A', 1, 500, 97.401808, 354.591579, 33.677558), ('SAT-B', 1, 500, 97.401808, 354.591579, 38.077558),
           ('SAT-C', 2, 500, 97.401808, 357.091579, 35.277558), ('SAT-D', 2, 500, 97.401808, 357.091579, 39.677558)]


def listed(rows):
    return [dict(zip(('id', 'plane', 'altitude_km', 'inclination_deg', 'raan_deg', 'phase_deg'), row), name=row[0]) for row in rows]


def edges():
    """Where a division by zero, an empty answer or a boundary waits."""
    space, ground = (6928137.0, 0.0, 0.0), (EARTH_M, 0.0, 0.0)
    for fields in ((550e3, math.radians(53), 0.3, 0.1), (-EARTH_M, 1.0, 0.0, 0.0), (-2 * EARTH_M, 1.0, 0.0, 0.0), (500000, 0, 0, 0)):
        for name in ('altitude_m', 'inclination_rad', 'raan_rad', 'phase_rad', 'radius_m', 'mean_motion_rad_s', 'period_s', 'node_rate_rad_s'):
            yield 'property', (name, fields), {}
    for name in ('MU_M3_S2', 'EARTH_RADIUS_M', 'J2', 'EARTH_RATE_RAD_S', 'LIGHT_M_S', 'GRAZING_HEIGHT_M'):
        yield 'constant', (name,), {}
    flat = (550e3, 0.9, 0.3, 0.1)
    for count in (0, 1, 2, 3, 73):
        yield 'ring_points', (flat, EPOCH_S, 0.0, count), {}
    yield 'ring_points', (flat, EPOCH_S, 125.0), {}
    yield 'ring_points', ((-EARTH_M, 0.9, 0.3, 0.1), EPOCH_S, 0.0), {}
    for time in (math.inf, -math.inf, math.nan):  # an angle without end has no sine
        for name in ('earth_fixed_state', 'ring_points'):
            yield name, (flat, EPOCH_S, time), {}
        yield 'inertial_state', (flat, time), {}
        yield 'greenwich_angle', (time,), {}
        yield 'sun_direction_eci', (time,), {}
        yield 'sun_elevation_deg', (36.37, 127.36, time), {}
        yield 'surface_point', (time, 127.36), {}
        yield 'surface_point', (36.37, time), {}
        yield 'ground_distance_m', (36.37, time, 36.37, 127.36), {}
        yield 'property', ('node_rate_rad_s', (550e3, time, 0.0, 0.0)), {}
    yield 'geodetic', ((0.0, 0.0, 0.0),), {}
    for at in ((0.0, 0.0, EARTH_M), (0.0, 0.0, -EARTH_M), (-EARTH_M, 0.0, 0.0), (-EARTH_M, -0.0, 0.0), space):
        yield 'geodetic', (at,), {}
    yield 'elevation_deg', (ground, ground), {}
    yield 'elevation_deg', ((0.0, 0.0, 0.0), space), {}
    yield 'elevation_deg', (ground, space), {}
    yield 'elevation_deg', (ground, (0.0, 0.0, 0.0)), {}
    yield 'elevation_deg', (ground, (-2 * EARTH_M, 0.0, 0.0)), {}
    yield 'line_of_sight', (space, space), {}
    yield 'line_of_sight', (space, (-6928137.0, 0.0, 0.0)), {}
    yield 'line_of_sight', (space, (-6928137.0, 0.0, 0.0), -EARTH_M), {}
    yield 'line_of_sight', (space, (0.0, 6928137.0, 0.0)), {'clearance_m': -2e6}
    # One straight above the other, and the lower one behind the horizon of nothing: the line between them ends before it meets the Earth.
    for above in ((9e6, 0.0, 0.0), (9e6, 1e5, 0.0), (4.2e7, -3e6, 1e6)):
        yield 'line_of_sight', (space, above), {}
        yield 'line_of_sight', (above, space), {}
    yield 'sunlit', (space, (0.0, 1.0, 0.0)), {}
    # Within the Earth's width the side towards the Sun is lit from exactly the middle on.
    for toward in (0.0, -0.0, 0.5, -0.5, 5e-324, -5e-324, 1.0, -1.0):
        yield 'sunlit', ((toward, .9 * EARTH_M, 0.0), (1.0, 0.0, 0.0)), {}
    yield 'sunlit', ((-EARTH_M, EARTH_M, 0.0), (1.0, 0.0, 0.0)), {}
    yield 'sunlit', ((-EARTH_M, math.nextafter(EARTH_M, 1e9), 0.0), (1.0, 0.0, 0.0)), {}
    for pair in ((0, 0, 0, 0), (0, 0, 0, 180), (90, 0, -90, 0), (0, 0, 0, 90), (36.37, 127.36, 36.37, 127.36), (10, -179.9, 10, 179.9)):
        yield 'ground_distance_m', pair, {}
    for planes, per_plane in ((0, 5), (5, 0), (1, 1), (1, 120), (60, 2), (-1, 4)):
        yield 'walker', (550, 53, planes, per_plane), {}
    yield 'walker', (550, 53, 3, 4), {'phasing': 1}
    yield 'walker', (550.5, 97.6, 4, 3, 1.5, 180, 359.9), {}
    yield 'walker', (550, 53, 3, 4), {'raan_spread_deg': -360.0}
    yield 'explicit', ([],), {}
    yield 'explicit', (listed(CLUSTER),), {}
    yield 'explicit', (listed([('X', 3, 550, 0, 360, 360), ('Y', 1, 550, 180, 0, 720), ('Z', 3, 550.0, 90, -10, -1e-20)]),), {}
    for plane in (2.0, 2.7, True, -1.5, 0):
        yield 'explicit', ([{**listed(CLUSTER)[0], 'plane': plane}, *listed(CLUSTER)[1:]],), {}
    for key in ('plane', 'id', 'altitude_km', 'inclination_deg', 'raan_deg', 'phase_deg'):
        orbits = listed(CLUSTER)
        del orbits[2][key]
        yield 'explicit', (orbits,), {}
    shell = {'altitude_km': 550, 'inclination_deg': 53, 'planes': 3, 'per_plane': 10, 'phasing': 1, 'raan_spread_deg': 360,
             'raan_offset_deg': 160, 'layout': 'walker', 'orbits': []}
    yield 'members_of', (shell,), {}
    yield 'members_of', ({**shell, 'layout': 'orbits', 'orbits': listed(CLUSTER)},), {}
    yield 'members_of', ({'layout': 'orbits', 'orbits': listed(CLUSTER[:1])},), {}
    yield 'members_of', ({'layout': 'orbits'},), {}
    yield 'members_of', ({key: value for key, value in shell.items() if key not in ('layout', 'orbits')},), {}
    for key in ('altitude_km', 'inclination_deg', 'planes', 'per_plane', 'phasing', 'raan_spread_deg', 'raan_offset_deg'):
        yield 'members_of', ({name: value for name, value in shell.items() if name != key},), {}
    for index in (0, 8, 9, 98, 99, 119, -1, -5, -12):
        yield 'satellite_id', (index,), {}


def orbit(rng):
    altitude = rng.choice((550e3, 500000, 500 * 1000.0, rng.uniform(300e3, 2000e3), round(rng.uniform(300, 2000), 1) * 1000.0, 35786e3))
    inclination = math.radians(rng.choice((0, 53, 90, 97.401808, 180, rng.uniform(0, 180))))
    return altitude, inclination, rng.choice((0.0, rng.uniform(0, 2 * math.pi))), rng.choice((0.0, math.pi, rng.uniform(0, 2 * math.pi)))


def moment(rng):
    return rng.choice((0.0, 0, 5.0 * rng.randrange(0, 20000), rng.uniform(0, 7 * 86400), 20.0 * rng.randrange(0, 5000), -rng.uniform(0, 4000)))


def epoch(rng):
    return rng.choice((EPOCH_S, 1806890400.0, EPOCH_S + rng.randrange(0, 40000000), rng.uniform(0, 4e9), 1795132800))


def space(rng, height=None):
    """A place some hundred kilometres up, as the models hand it on: rounded to a decimetre or as computed."""
    radius = EARTH_M + (rng.uniform(300e3, 2000e3) if height is None else height)
    latitude, longitude = math.asin(rng.uniform(-1, 1)), rng.uniform(-math.pi, math.pi)
    at = (radius * math.cos(latitude) * math.cos(longitude), radius * math.cos(latitude) * math.sin(longitude), radius * math.sin(latitude))
    return [round(value, 1) for value in at] if rng.random() < .5 else at


def turned(rng, at, angle):
    """The place `angle` further along a circle through `at`."""
    size = math.sqrt(sum(value * value for value in at))
    first = [value / size for value in at]
    other = [rng.gauss(0, 1) for _ in range(3)]
    along = sum(a * b for a, b in zip(first, other))
    other = [b - along * a for a, b in zip(first, other)]
    length = math.sqrt(sum(value * value for value in other))
    return tuple(size * (math.cos(angle) * a + math.sin(angle) * b / length) for a, b in zip(first, other))


def latitude(rng):
    return rng.choice((0, 90, -90, 36.37, 78.23, rng.uniform(-90, 90), round(rng.uniform(-90, 90), 4)))


def longitude(rng):
    return rng.choice((0, 180, -180, 127.36, rng.uniform(-180, 180), round(rng.uniform(-180, 180), 4)))


def shell(rng):
    layout = rng.choice(('walker', 'walker', 'orbits'))
    orbits = [{'id': f'S{index}', 'name': f'S{index}', 'plane': rng.randrange(1, 5), 'altitude_km': rng.choice((500, 550.5, rng.uniform(300, 2000))),
               'inclination_deg': rng.choice((0, 97.401808, 180, rng.uniform(0, 180))), 'raan_deg': rng.choice((0, 360, rng.uniform(0, 360))),
               'phase_deg': rng.choice((0, 360, rng.uniform(0, 360)))} for index in range(rng.randrange(1, 12))]
    return {'altitude_km': rng.choice((550, 500, 1200.5, rng.uniform(300, 2000))), 'inclination_deg': rng.choice((53, 97.6, 90.0, rng.uniform(0, 180))),
            'planes': rng.randrange(1, 9), 'per_plane': rng.randrange(1, 13), 'phasing': rng.choice((0, 1, 2, 7, 60, 0.5, rng.uniform(0, 60))),
            'raan_spread_deg': rng.choice((360, 180, 1, rng.uniform(1, 360))), 'raan_offset_deg': rng.choice((0, 160, 360, rng.uniform(0, 360))),
            'layout': layout, 'orbits': orbits}


def cases(rng, count):
    yield from edges()
    while True:
        for name in ('property', 'inertial_state', 'earth_fixed_state', 'ring_points', 'rotate_to_earth', 'greenwich_angle', 'sun_direction_eci',
                     'geodetic', 'surface_point', 'distance_m', 'elevation_deg', 'line_of_sight', 'line_of_sight', 'grazing', 'sunlit', 'sunlit',
                     'shadow_edge', 'sun_elevation_deg', 'under_the_sun', 'ground_distance_m', 'members_of', 'walker', 'chain'):
            yield name, *arguments(rng, name)


def arguments(rng, name):
    if name == 'property':
        return (rng.choice(('radius_m', 'mean_motion_rad_s', 'period_s', 'node_rate_rad_s')), orbit(rng)), {}
    if name == 'inertial_state':
        return (orbit(rng), moment(rng)), {}
    if name in ('earth_fixed_state', 'chain'):
        return (orbit(rng), epoch(rng), moment(rng)), {}
    if name == 'ring_points':
        return (orbit(rng), epoch(rng), moment(rng)), rng.choice(({}, {'count': rng.randrange(2, 100)}))
    if name == 'rotate_to_earth':
        return (space(rng), rng.uniform(-10, 10)), {}
    if name in ('greenwich_angle', 'sun_direction_eci', 'under_the_sun'):
        return (epoch(rng) + moment(rng),), {}
    if name == 'geodetic':
        return (space(rng, rng.choice((None, 0.0))),), {}
    if name == 'surface_point':
        return (latitude(rng), longitude(rng), *rng.choice(((), (0.0,), (550e3,), (rng.uniform(-100, 9000),)))), {}
    if name == 'distance_m':
        return (space(rng), space(rng)), {}
    if name == 'elevation_deg':
        ground = space(rng, rng.choice((0.0, 0.0, 300.0)))
        return (ground, rng.choice((space(rng), tuple(value * 1.1 for value in ground), tuple(value * -1.1 for value in ground), turned(rng, space(rng), 0.1)))), {}
    if name == 'line_of_sight':
        # Two satellites as far apart as makes their line graze the air, or a little nearer or farther.
        height = rng.uniform(300e3, 2000e3)
        first = space(rng, height)
        graze = 2 * math.acos((EARTH_M + 80e3) / (EARTH_M + height))
        second = turned(rng, first, graze * rng.choice((1.0, 1.0 + rng.gauss(0, 1e-9), rng.uniform(.2, 1.8))))
        if rng.random() < .3:  # one far above the other, or on the ground
            second = tuple(value * rng.choice((rng.uniform(1.0, 6.0), EARTH_M / (EARTH_M + height))) for value in second)
            first, second = rng.choice(((first, second), (second, first)))
        return (first, second, *rng.choice(((), (), (0.0,), (rng.uniform(-1e5, 3e5),)))), {}
    if name == 'grazing':
        return arguments(rng, 'line_of_sight')[0][:2], {}
    if name == 'shadow_edge':
        sun = turned(rng, (1.0, 0.0, 0.0), rng.uniform(0, 3))
        return (turned(rng, sun, math.pi / 2), sun, rng.uniform(1e5, 3e6)), {}
    if name == 'sunlit':
        sun = turned(rng, (1.0, 0.0, 0.0), rng.uniform(0, 3))
        if rng.random() < .5:
            return (space(rng), sun), {}
        # Behind the Earth, close to the edge of its shadow.
        aside = turned(rng, sun, math.pi / 2)
        across, behind = EARTH_M * rng.choice((1.0, 1.0 + rng.gauss(0, 1e-9), rng.uniform(.9, 1.1))), rng.uniform(1e5, 3e6)
        return (tuple(across * a - behind * s for a, s in zip(aside, sun)), sun), {}
    if name == 'sun_elevation_deg':
        return (latitude(rng), longitude(rng), epoch(rng) + moment(rng)), {}
    if name == 'ground_distance_m':
        first = latitude(rng), longitude(rng)
        near = first[0] + rng.gauss(0, 3), first[1] + rng.gauss(0, 3)
        return (*first, *rng.choice(((latitude(rng), longitude(rng)), near, first, (-first[0], first[1] + 180)))), {}
    if name == 'members_of':
        return (shell(rng),), {}
    if name == 'walker':
        given = shell(rng)
        return (given['altitude_km'], given['inclination_deg'], given['planes'], given['per_plane']), rng.choice((
            {}, {'phasing': given['phasing']}, {'raan_spread_deg': given['raan_spread_deg'], 'raan_offset_deg': given['raan_offset_deg']}))
    raise KeyError(name)


def turning_point(answer, low, high):
    """The last number that is answered like `low`: it shows the last bit of what a limit is compared with."""
    first = answer(low)
    if answer(high) == first:
        return first
    while True:
        middle = low + (high - low) / 2
        if not low < middle < high:
            return low
        low, high = (middle, high) if answer(middle) == first else (low, middle)


def run(case):
    from solutions.satellite.mission_simulation import orbit as geometry
    name, given, named = case
    if name == 'constant':
        return getattr(geometry, *given)
    if name == 'grazing':
        return turning_point(lambda clearance_m: geometry.line_of_sight(*given, clearance_m), -EARTH_M, 1e9)
    if name == 'shadow_edge':
        aside, sun, behind = given
        return turning_point(lambda across: geometry.sunlit(tuple(across * a - behind * s for a, s in zip(aside, sun)), sun), .5 * EARTH_M, 2 * EARTH_M)
    if name == 'under_the_sun':
        # Where the Sun stands overhead, and on the other side of the Earth: the sines there go up to one and, rounded, beyond it.
        north, east, _height = geometry.geodetic(geometry.rotate_to_earth(geometry.sun_direction_eci(*given), geometry.greenwich_angle(*given)))
        return geometry.sun_elevation_deg(north, east, *given), geometry.sun_elevation_deg(-north, east + 180.0, *given)
    if name == 'property':
        which, fields = given
        value = getattr(geometry.Orbit(*fields), which)
        return float(value) if which in ('altitude_m', 'inclination_rad', 'raan_rad', 'phase_rad') else value
    if name in ('inertial_state', 'earth_fixed_state', 'ring_points'):
        return getattr(geometry, name)(geometry.Orbit(*given[0]), *given[1:], **named)
    if name == 'chain':
        # As the models use them: one answer is the next one's question.
        flown, epoch_unix_s, seconds = geometry.Orbit(*given[0]), *given[1:]
        fixed, velocity, inertial = geometry.earth_fixed_state(flown, epoch_unix_s, seconds)
        north, east, height = geometry.geodetic(fixed)
        return (fixed, velocity, inertial, north, east, height, geometry.surface_point(north, east, height),
                geometry.elevation_deg(geometry.surface_point(north, east), fixed),
                geometry.sunlit(inertial, geometry.sun_direction_eci(epoch_unix_s + seconds)),
                geometry.sun_elevation_deg(north, east, epoch_unix_s + seconds))
    answer = getattr(geometry, name)(*given, **named)
    if name in ('walker', 'explicit', 'members_of'):
        return [(identifier, plane, slot, (at.altitude_m, at.inclination_rad, at.raan_rad, at.phase_rad))
                for identifier, plane, slot, at in answer]
    return answer
